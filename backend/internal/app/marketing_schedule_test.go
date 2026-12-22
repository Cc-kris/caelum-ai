package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func newMarketingTestService(t *testing.T) (*Service, *gorm.DB, *model.User, *model.User, *model.User) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open("file:"+newID()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })

	if err := db.AutoMigrate(database.Models()...); err != nil {
		t.Fatal(err)
	}

	admin := &model.User{ID: "admin-mkt", Username: "admin-mkt", Role: model.UserRoleAdmin, Status: model.UserStatusActive}
	owner := &model.User{ID: "owner-mkt", Username: "owner-mkt", Role: model.UserRoleUser, Status: model.UserStatusActive}
	other := &model.User{ID: "other-mkt", Username: "other-mkt", Role: model.UserRoleUser, Status: model.UserStatusActive}
	for _, u := range []*model.User{admin, owner, other} {
		if err := db.Create(u).Error; err != nil {
			t.Fatal(err)
		}
	}

	svc := New(repository.New(db), t.TempDir())
	t.Cleanup(func() { _ = svc.Close() })
	if err := svc.EnsureMarketingPlatforms(); err != nil {
		t.Fatal(err)
	}
	return svc, db, admin, owner, other
}

func seedMarketingCampaignAndDevice(t *testing.T, svc *Service, db *gorm.DB, userID string, lastSeenAt *time.Time, status string) (*MarketingCampaignDetail, *model.MarketingDevice) {
	t.Helper()
	campaign, err := svc.CreateMarketingCampaign(userID, MarketingCampaignInput{
		Title:          "夏季防晒精华推广包",
		ProductSummary: "SPF50+ 清爽不粘腻，适合通勤与户外。",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpsertMarketingPlatformDraft(userID, campaign.ID, "douyin", MarketingDraftInput{
		Title:   "夏天防晒不踩雷",
		Content: "通勤实测清爽不泛白，3 秒成膜。",
		Tags:    []string{"#防晒", "护肤测评"},
	}); err != nil {
		t.Fatal(err)
	}
	device := &model.MarketingDevice{
		ID:             newID(),
		UserID:         userID,
		DeviceName:     "主力办公浏览器",
		TokenHash:      newID() + "hash",
		TokenExpiresAt: time.Now().Add(30 * 24 * time.Hour),
		LastSeenAt:     lastSeenAt,
		Status:         status,
	}
	if err := db.Create(device).Error; err != nil {
		t.Fatal(err)
	}
	return campaign, device
}

func TestMarketingScheduleOfflineExpiresAfter30m(t *testing.T) {
	svc, db, _, owner, _ := newMarketingTestService(t)
	base := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	staleSeen := base.Add(-10 * time.Minute)
	campaign, device := seedMarketingCampaignAndDevice(t, svc, db, owner.ID, &staleSeen, model.MarketingDeviceStatusActive)

	schedule, err := svc.CreatePublishSchedule(owner.ID, PublishScheduleCreateInput{
		CampaignID:  campaign.ID,
		PlatformKey: "douyin",
		DeviceID:    device.ID,
		ScheduledAt: base,
	})
	if err != nil {
		t.Fatalf("CreatePublishSchedule() error = %v", err)
	}

	// Step A: due at T+0 with offline device -> enters waiting_device (grace = T+30m), zero jobs created.
	stats1 := svc.runMarketingScheduleTick(context.Background(), base)
	if stats1.MovedToWaitingDevice != 1 || stats1.DispatchedFromScheduled != 0 {
		t.Fatalf("tick1 stats = %+v, want MovedToWaitingDevice=1 DispatchedFromScheduled=0", stats1)
	}

	afterWait, err := svc.repo.GetPublishSchedule(schedule.ID)
	if err != nil {
		t.Fatal(err)
	}
	if afterWait.Status != model.MarketingScheduleStatusWaitingDevice {
		t.Fatalf("schedule status after tick1 = %q, want %q", afterWait.Status, model.MarketingScheduleStatusWaitingDevice)
	}
	wantGrace := base.Add(model.DeviceOfflineGracePeriod)
	if afterWait.GraceExpiresAt == nil || !afterWait.GraceExpiresAt.Equal(wantGrace) {
		t.Fatalf("graceExpiresAt = %v, want %v", afterWait.GraceExpiresAt, wantGrace)
	}

	// Also verify Step C expires awaiting_user_confirm schedules & pending device pairings.
	confirmExp := base.Add(20 * time.Minute)
	confirmSched := &model.PublishSchedule{
		ID:               newID(),
		UserID:           owner.ID,
		CampaignID:       campaign.ID,
		PlatformKey:      "xiaohongshu",
		DeviceID:         device.ID,
		Status:           model.MarketingScheduleStatusAwaitingUserConfirm,
		ScheduledAt:      base,
		ConfirmExpiresAt: &confirmExp,
	}
	if err := db.Create(confirmSched).Error; err != nil {
		t.Fatal(err)
	}
	confirmJob := &model.PublishJob{
		ID:          newID(),
		ScheduleID:  confirmSched.ID,
		UserID:      owner.ID,
		DeviceID:    device.ID,
		CampaignID:  campaign.ID,
		PlatformKey: "xiaohongshu",
		Status:      model.PublishJobStatusAwaitingUserConfirm,
		Attempt:     1,
	}
	if err := db.Create(confirmJob).Error; err != nil {
		t.Fatal(err)
	}
	pairing := &model.MarketingDevicePairing{
		ID:        newID(),
		UserID:    owner.ID,
		Code:      "EXP123",
		Status:    model.MarketingPairingStatusPending,
		ExpiresAt: base.Add(5 * time.Minute),
	}
	if err := db.Create(pairing).Error; err != nil {
		t.Fatal(err)
	}

	// Device comes back online ONLY AFTER 30m grace window (T+30m+1s): MUST still expire and NEVER create a publish_job!
	lateOnline := base.Add(model.DeviceOfflineGracePeriod + time.Second)
	if err := svc.repo.TouchMarketingDeviceHeartbeat(device.ID, lateOnline); err != nil {
		t.Fatal(err)
	}

	stats2 := svc.runMarketingScheduleTick(context.Background(), lateOnline)
	if stats2.ExpiredOffline != 1 || stats2.DispatchedFromWaiting != 0 {
		t.Fatalf("tick2 stats = %+v, want ExpiredOffline=1 DispatchedFromWaiting=0", stats2)
	}
	if stats2.ExpiredConfirm != 1 || stats2.ExpiredPairings != 1 {
		t.Fatalf("tick2 step C stats = %+v, want ExpiredConfirm=1 ExpiredPairings=1", stats2)
	}

	afterExpire, err := svc.repo.GetPublishSchedule(schedule.ID)
	if err != nil {
		t.Fatal(err)
	}
	if afterExpire.Status != model.MarketingScheduleStatusExpired {
		t.Fatalf("schedule status after expiry = %q, want %q", afterExpire.Status, model.MarketingScheduleStatusExpired)
	}
	if !strings.Contains(afterExpire.ErrorMessage, "离线超过 30 分钟") {
		t.Fatalf("unexpected errorMessage = %q", afterExpire.ErrorMessage)
	}

	jobs, err := svc.repo.ListPublishJobsBySchedule(schedule.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(jobs) != 0 {
		t.Fatalf("expected ZERO publish_jobs for expired offline schedule, got %d", len(jobs))
	}

	logs, err := svc.repo.ListPublishJobLogsBySchedule(schedule.ID)
	if err != nil {
		t.Fatal(err)
	}
	foundExpireLog := false
	for _, l := range logs {
		if strings.Contains(l.Message, marketingOfflineExpiredMessage) {
			foundExpireLog = true
			break
		}
	}
	if !foundExpireLog {
		t.Fatalf("expected expiry audit log containing %q, got %+v", marketingOfflineExpiredMessage, logs)
	}

	// Verify awaiting_user_confirm schedule & job expired, and pairing expired.
	gotConfirm, err := svc.repo.GetPublishSchedule(confirmSched.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotConfirm.Status != model.MarketingScheduleStatusExpired {
		t.Fatalf("confirm schedule status = %q, want expired", gotConfirm.Status)
	}
	gotConfirmJob, err := svc.repo.GetPublishJob(confirmJob.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotConfirmJob.Status != model.PublishJobStatusExpired {
		t.Fatalf("confirm job status = %q, want expired", gotConfirmJob.Status)
	}
	gotPairing, err := svc.repo.GetMarketingDevicePairingByCode("EXP123")
	if err != nil {
		t.Fatal(err)
	}
	if gotPairing.Status != model.MarketingPairingStatusExpired {
		t.Fatalf("pairing status = %q, want expired", gotPairing.Status)
	}
}

func TestMarketingScheduleWakesWithinGrace(t *testing.T) {
	svc, db, _, owner, _ := newMarketingTestService(t)
	base := time.Date(2026, 12, 22, 11, 0, 0, 0, time.UTC)
	staleSeen := base.Add(-15 * time.Minute)
	campaign, device := seedMarketingCampaignAndDevice(t, svc, db, owner.ID, &staleSeen, model.MarketingDeviceStatusActive)

	schedule, err := svc.CreatePublishSchedule(owner.ID, PublishScheduleCreateInput{
		CampaignID:  campaign.ID,
		PlatformKey: "douyin",
		DeviceID:    device.ID,
		ScheduledAt: base,
	})
	if err != nil {
		t.Fatal(err)
	}

	// T+0: offline -> waiting_device.
	stats1 := svc.runMarketingScheduleTick(context.Background(), base)
	if stats1.MovedToWaitingDevice != 1 {
		t.Fatalf("tick1 stats = %+v, want MovedToWaitingDevice=1", stats1)
	}

	// T+5m: still offline -> stays waiting_device, no jobs.
	stats2 := svc.runMarketingScheduleTick(context.Background(), base.Add(5*time.Minute))
	if stats2.DispatchedFromWaiting != 0 || stats2.ExpiredOffline != 0 {
		t.Fatalf("tick2 stats = %+v, want no transition", stats2)
	}

	// T+10m: device comes back online within the 30-minute grace period -> dispatches!
	wakeTime := base.Add(10 * time.Minute)
	if err := svc.repo.TouchMarketingDeviceHeartbeat(device.ID, wakeTime); err != nil {
		t.Fatal(err)
	}
	stats3 := svc.runMarketingScheduleTick(context.Background(), wakeTime)
	if stats3.DispatchedFromWaiting != 1 {
		t.Fatalf("tick3 stats = %+v, want DispatchedFromWaiting=1", stats3)
	}

	gotSched, err := svc.repo.GetPublishSchedule(schedule.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotSched.Status != model.MarketingScheduleStatusDispatched {
		t.Fatalf("schedule status = %q, want dispatched", gotSched.Status)
	}

	// Duplicate tick must not create another publish_job.
	stats4 := svc.runMarketingScheduleTick(context.Background(), wakeTime.Add(30*time.Second))
	if stats4.DispatchedFromWaiting != 0 || stats4.DispatchedFromScheduled != 0 {
		t.Fatalf("tick4 duplicate stats = %+v, want 0", stats4)
	}
	jobs, err := svc.repo.ListPublishJobsBySchedule(schedule.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(jobs) != 1 || jobs[0].Status != model.PublishJobStatusPending {
		t.Fatalf("expected 1 pending job, got %+v", jobs)
	}
}

func TestMarketingAdaptBillingSettleAndRefund(t *testing.T) {
	var shouldFail atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		if shouldFail.Load() {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":{"message":"upstream boom"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": "chatcmpl-mkt-1",
			"choices": []map[string]any{
				{
					"message": map[string]any{
						"content": `{"drafts":{"douyin":{"title":"通勤防晒实测","content":"3秒成膜清爽不泛白，户外通勤一整天。","tags":["#防晒","#夏季护肤"]},"xiaohongshu":{"title":"不粘腻防晒分享","content":"质地轻薄像乳液，上脸不搓泥，适合日常通勤。","tags":["防晒功课","通勤护肤"]}}}`,
					},
				},
			},
			"usage": map[string]any{
				"prompt_tokens":     100,
				"completion_tokens": 200,
			},
		})
	}))
	defer srv.Close()

	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")

	svc, db, admin, owner, _ := newMarketingTestService(t)
	features := defaultFeatureAvailability()
	features.CreditsEnabled = true
	features.MarketingWorkbenchEnabled = true
	saveAdmissionFeatures(t, svc, features)

	// Seed managed channel + token-billed text channel model.
	channel := model.ModelChannel{
		ID:        "ch-mkt-text",
		Scope:     model.ChannelScopeSystem,
		Name:      "营销测试文本渠道",
		BaseURL:   srv.URL,
		APIKey:    "test-only-key",
		APIFormat: "openai",
		Enabled:   true,
	}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	textCap := mustEncodeModelCapabilityConfig(t, DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceChatCompletion), "mkt-copy-v1"))
	cm := model.ChannelModel{
		ID:                           "cm-mkt-text",
		ChannelID:                    channel.ID,
		ModelKey:                     "mkt-copy-v1",
		DisplayName:                  "营销文案模型",
		Capability:                   "text",
		Protocol:                     model.ChannelInterfaceChatCompletion,
		CapabilityConfigJSON:         textCap,
		Enabled:                      true,
		PriceConfigured:              true,
		BillingMode:                  "token",
		InputTokenPriceMicrocredits:  10_000_000, // 10 microcredits/input token
		OutputTokenPriceMicrocredits: 20_000_000, // 20 microcredits/output token
	}
	if err := db.Create(&cm).Error; err != nil {
		t.Fatal(err)
	}
	tier := model.ChannelModelPriceTier{
		ID:                           "tier-mkt-text",
		ChannelModelID:               cm.ID,
		SelectorKey:                  "{}",
		SelectorJSON:                 "{}",
		BillingMode:                  "token",
		PriceConfigured:              true,
		InputTokenPriceMicrocredits:  10_000_000,
		OutputTokenPriceMicrocredits: 20_000_000,
		Enabled:                      true,
	}
	if err := db.Create(&tier).Error; err != nil {
		t.Fatal(err)
	}

	// Admin sets copy_model_id via AdminUpdateMarketingSettings.
	if _, err := svc.AdminUpdateMarketingSettings(admin, AdminMarketingSettingsInput{
		CopyModelID: cm.ID,
	}); err != nil {
		t.Fatalf("AdminUpdateMarketingSettings() error = %v", err)
	}

	const initialBalance int64 = 100_000
	if err := db.Save(&model.CreditAccount{
		ID:                    model.PersonalCreditAccountID(owner.ID),
		Kind:                  model.CreditAccountPersonal,
		UserID:                owner.ID,
		AvailableMicrocredits: initialBalance,
	}).Error; err != nil {
		t.Fatal(err)
	}

	campaign, err := svc.CreateMarketingCampaign(owner.ID, MarketingCampaignInput{
		Title:          "轻薄防晒乳",
		ProductSummary: "SPF50+ PA++++，通勤不搓泥",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Case 1: Successful adaptation settles actual usage (100*10 + 200*20 = 5_000) and refunds difference!
	adaptRes, err := svc.AdaptMarketingCampaign(context.Background(), owner.ID, campaign.ID, MarketingAdaptRequest{
		Platforms: []string{"douyin", "xiaohongshu"},
	})
	if err != nil {
		t.Fatalf("AdaptMarketingCampaign(success) error = %v", err)
	}
	if len(adaptRes.Drafts) != 2 {
		t.Fatalf("expected 2 drafts, got %d", len(adaptRes.Drafts))
	}
	if adaptRes.Drafts[0].Version != 1 || adaptRes.Drafts[1].Version != 1 {
		t.Fatalf("expected draft version 1, got %+v", adaptRes.Drafts)
	}
	wantActual := int64(100*10 + 200*20)
	if adaptRes.ActualMicrocredits != wantActual {
		t.Fatalf("actualMicrocredits = %d, want %d", adaptRes.ActualMicrocredits, wantActual)
	}
	if adaptRes.RefundedMicrocredits <= 0 {
		t.Fatalf("expected positive refund difference, got %d (quoted=%d actual=%d)", adaptRes.RefundedMicrocredits, adaptRes.QuotedMicrocredits, adaptRes.ActualMicrocredits)
	}
	if adaptRes.QuotedMicrocredits-adaptRes.ActualMicrocredits != adaptRes.RefundedMicrocredits {
		t.Fatalf("refund mismatch: quoted=%d actual=%d refunded=%d", adaptRes.QuotedMicrocredits, adaptRes.ActualMicrocredits, adaptRes.RefundedMicrocredits)
	}

	accountAfterSuccess, err := svc.repo.CreditAccount(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	if accountAfterSuccess.AvailableMicrocredits != initialBalance-wantActual || accountAfterSuccess.ReservedMicrocredits != 0 {
		t.Fatalf("account after success = avail:%d reserved:%d, want avail:%d reserved:0",
			accountAfterSuccess.AvailableMicrocredits, accountAfterSuccess.ReservedMicrocredits, initialBalance-wantActual)
	}

	// Second adapt increments draft version to 2.
	adaptRes2, err := svc.AdaptMarketingCampaign(context.Background(), owner.ID, campaign.ID, MarketingAdaptRequest{
		Platforms: []string{"douyin"},
	})
	if err != nil {
		t.Fatalf("AdaptMarketingCampaign(second) error = %v", err)
	}
	if adaptRes2.Drafts[0].Version != 2 {
		t.Fatalf("expected draft version 2 after re-adapt, got %d", adaptRes2.Drafts[0].Version)
	}

	// Case 2: Upstream failure triggers FULL refund and leaves balance unchanged!
	accountBeforeFail, err := svc.repo.CreditAccount(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	shouldFail.Store(true)
	_, err = svc.AdaptMarketingCampaign(context.Background(), owner.ID, campaign.ID, MarketingAdaptRequest{
		Platforms: []string{"bilibili"},
	})
	if err == nil {
		t.Fatalf("expected error on upstream failure")
	}

	accountAfterFail, err := svc.repo.CreditAccount(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	if accountAfterFail.AvailableMicrocredits != accountBeforeFail.AvailableMicrocredits || accountAfterFail.ReservedMicrocredits != 0 {
		t.Fatalf("account after failure = avail:%d reserved:%d, want avail:%d reserved:0",
			accountAfterFail.AvailableMicrocredits, accountAfterFail.ReservedMicrocredits, accountBeforeFail.AvailableMicrocredits)
	}

	var orders []model.BillingOrder
	if err := db.Order("created_at desc").Find(&orders).Error; err != nil {
		t.Fatal(err)
	}
	if len(orders) != 3 {
		t.Fatalf("expected 3 billing orders, got %d", len(orders))
	}
	if orders[0].Status != model.BillingStatusRefunded || orders[0].RefundedAmountMicrocredits != orders[0].ReservedAmountMicrocredits {
		t.Fatalf("failed order = %+v, want fully refunded", orders[0])
	}
}

func TestMarketingCampaignAndDeviceOwnership(t *testing.T) {
	svc, db, admin, owner, other := newMarketingTestService(t)

	// Verify 9 default platforms initialized idempotently.
	platforms, err := svc.ListMarketingPlatforms(false)
	if err != nil {
		t.Fatal(err)
	}
	if len(platforms) != 9 {
		t.Fatalf("expected 9 default platforms, got %d", len(platforms))
	}
	if err := svc.EnsureMarketingPlatforms(); err != nil {
		t.Fatal(err)
	}
	platformsAgain, _ := svc.ListMarketingPlatforms(false)
	if len(platformsAgain) != 9 {
		t.Fatalf("EnsureMarketingPlatforms was not idempotent, got %d", len(platformsAgain))
	}

	now := time.Now()
	campaign, activeDev := seedMarketingCampaignAndDevice(t, svc, db, owner.ID, &now, model.MarketingDeviceStatusActive)
	_, revokedDev := seedMarketingCampaignAndDevice(t, svc, db, owner.ID, &now, model.MarketingDeviceStatusRevoked)
	_, otherDev := seedMarketingCampaignAndDevice(t, svc, db, other.ID, &now, model.MarketingDeviceStatusActive)

	// Cross-user campaign read/update/delete denied with 403.
	if _, err := svc.GetMarketingCampaign(other.ID, campaign.ID); !isHTTPStatus(err, http.StatusForbidden) {
		t.Fatalf("other user GetMarketingCampaign error = %v, want 403", err)
	}
	if err := svc.DeleteMarketingCampaign(other.ID, campaign.ID); !isHTTPStatus(err, http.StatusForbidden) {
		t.Fatalf("other user DeleteMarketingCampaign error = %v, want 403", err)
	}

	// Upsert draft increments version.
	d1, err := svc.UpsertMarketingPlatformDraft(owner.ID, campaign.ID, "bilibili", MarketingDraftInput{
		Title:   "第一版标题",
		Content: "第一版正文",
		Tags:    []string{"#数码", "测评"},
	})
	if err != nil || d1.Version != 1 {
		t.Fatalf("draft v1 = %+v err=%v", d1, err)
	}
	d2, err := svc.UpsertMarketingPlatformDraft(owner.ID, campaign.ID, "bilibili", MarketingDraftInput{
		Title:   "第二版标题",
		Content: "第二版正文",
		Tags:    []string{"数码"},
	})
	if err != nil || d2.Version != 2 {
		t.Fatalf("draft v2 = %+v err=%v", d2, err)
	}

	// Schedule creation device validation.
	if _, err := svc.CreatePublishSchedule(owner.ID, PublishScheduleCreateInput{
		CampaignID:  campaign.ID,
		PlatformKey: "douyin",
		DeviceID:    "",
		ScheduledAt: now.Add(time.Hour),
	}); !isHTTPStatus(err, http.StatusBadRequest) {
		t.Fatalf("missing deviceId error = %v, want 400", err)
	}
	if _, err := svc.CreatePublishSchedule(owner.ID, PublishScheduleCreateInput{
		CampaignID:  campaign.ID,
		PlatformKey: "douyin",
		DeviceID:    revokedDev.ID,
		ScheduledAt: now.Add(time.Hour),
	}); !isHTTPStatus(err, http.StatusBadRequest) {
		t.Fatalf("revoked device error = %v, want 400", err)
	}
	if _, err := svc.CreatePublishSchedule(owner.ID, PublishScheduleCreateInput{
		CampaignID:  campaign.ID,
		PlatformKey: "douyin",
		DeviceID:    otherDev.ID,
		ScheduledAt: now.Add(time.Hour),
	}); !isHTTPStatus(err, http.StatusForbidden) {
		t.Fatalf("other user device error = %v, want 403", err)
	}

	// Valid schedule + dispatch + retry creates attempt 2.
	sched, err := svc.CreatePublishSchedule(owner.ID, PublishScheduleCreateInput{
		CampaignID:  campaign.ID,
		PlatformKey: "douyin",
		DeviceID:    activeDev.ID,
		ScheduledAt: now.Add(-time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}
	svc.runMarketingScheduleTick(context.Background(), now)
	jobsRes, err := svc.ListPublishScheduleJobs(owner.ID, sched.ID)
	if err != nil || len(jobsRes.Jobs) != 1 {
		t.Fatalf("jobsRes = %+v err=%v", jobsRes, err)
	}
	retryRes, err := svc.RetryPublishJob(owner.ID, jobsRes.Jobs[0].ID, PublishJobRetryInput{})
	if err != nil {
		t.Fatalf("RetryPublishJob error = %v", err)
	}
	if retryRes.Mode != model.MarketingScheduleStatusDispatched || retryRes.Job == nil || retryRes.Job.Attempt != 2 {
		t.Fatalf("retryRes = %+v, want dispatched attempt=2", retryRes)
	}

	// Owner cannot unbind another user's device; admin endpoints reject non-admin.
	if err := svc.DeleteMarketingDevice(owner.ID, otherDev.ID); !isHTTPStatus(err, http.StatusForbidden) {
		t.Fatalf("other device unbind error = %v, want 403", err)
	}
	if _, err := svc.AdminGetMarketingSettings(owner); !isHTTPStatus(err, http.StatusForbidden) {
		t.Fatalf("non-admin settings error = %v, want 403", err)
	}
	if _, err := svc.AdminListMarketingDevices(admin, "", "", 1, 20); err != nil {
		t.Fatalf("admin list devices error = %v", err)
	}
	if err := svc.AdminDeleteMarketingDevice(admin, activeDev.ID); err != nil {
		t.Fatalf("admin revoke device error = %v", err)
	}
	revokedCheck, _ := svc.repo.GetMarketingDevice(activeDev.ID)
	if revokedCheck.Status != model.MarketingDeviceStatusRevoked {
		t.Fatalf("expected revoked status, got %q", revokedCheck.Status)
	}
}

func isHTTPStatus(err error, want int) bool {
	if err == nil {
		return false
	}
	var appErr *AppError
	if errors.As(err, &appErr) {
		return appErr.Status == want
	}
	var authErr *AuthError
	if errors.As(err, &authErr) {
		return authErr.Status == want
	}
	return false
}
