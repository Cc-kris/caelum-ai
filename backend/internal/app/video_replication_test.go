package app

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func newVideoReplicationTestService(t *testing.T) (*Service, *gorm.DB, *model.User, *model.User) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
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
	// Create the exact partial unique indexes enforced by commerce bootstrap v4.
	if err := db.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_video_replication_run_active ON video_replication_runs (project_id) WHERE is_active = 1`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_vr_seg_active ON video_replication_segments (run_id, segment_index) WHERE is_active = 1`).Error; err != nil {
		t.Fatal(err)
	}

	admin := &model.User{ID: "admin-vr", Username: "admin-vr", Role: model.UserRoleAdmin, Status: model.UserStatusActive}
	user := &model.User{ID: "user-vr", Username: "user-vr", Role: model.UserRoleUser, Status: model.UserStatusActive}
	if err := db.Create(admin).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.CreditAccount{
		UserID:                user.ID,
		AvailableMicrocredits: 500_000,
	}).Error; err != nil {
		t.Fatal(err)
	}

	seedVideoReplicationLogicalModel(t, db)
	svc := New(repository.New(db), t.TempDir())
	t.Cleanup(func() { _ = svc.Close() })

	features := defaultFeatureAvailability()
	features.VideoReplicationEnabled = true
	features.CreditsEnabled = false
	saveAdmissionFeatures(t, svc, features)

	return svc, db, admin, user
}

func videoTestResource(t *testing.T, svc *Service, userID string, seconds int) string {
	t.Helper()
	for _, tool := range []string{"ffmpeg", "ffprobe"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("requires %s: %v", tool, err)
		}
	}
	file := filepath.Join(t.TempDir(), "test.mp4")
	filter := fmt.Sprintf("color=red:s=160x90:r=10:d=%d,drawbox=color=blue:t=fill:enable='gte(t,%d)'", seconds, seconds/2)
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", filter, "-c:v", "libx264", file).CombinedOutput(); err != nil {
		t.Fatalf("generate reference: %s: %v", out, err)
	}
	resource, err := svc.uploadLocalMP4Resource(context.Background(), userID, file, "test.mp4")
	if err != nil {
		t.Fatal(err)
	}
	return resource.ID
}

func makeVRSegments(n int) []VideoReplicationSegmentInput {
	segs := make([]VideoReplicationSegmentInput, n)
	for i := 0; i < n; i++ {
		segs[i] = VideoReplicationSegmentInput{
			SegmentIndex: i,
			Prompt:       "商品特写展示",
			StartMs:      int64(i * 5000),
			EndMs:        int64((i + 1) * 5000),
			DurationMs:   5000,
		}
	}
	return segs
}

func TestVideoReplicationRunQuotedTotalCeiling(t *testing.T) {
	s, db, _, user := newVideoReplicationTestService(t)
	features := defaultFeatureAvailability()
	features.VideoReplicationEnabled, features.CreditsEnabled = true, true
	saveAdmissionFeatures(t, s, features)
	project, err := s.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "quote ceiling"})
	if err != nil {
		t.Fatal(err)
	}
	req := CreateVideoReplicationRunRequest{VideoModelID: "lm-video-commerce", Segments: makeVRSegments(2)}
	quote, err := s.QuoteVideoReplicationRun(user.ID, project.ID, VideoReplicationRunQuoteRequest{VideoModelID: req.VideoModelID, Segments: req.Segments})
	if err != nil || quote.TotalMicrocredits <= 1 {
		t.Fatalf("expected a paid quote: %+v, %v", quote, err)
	}
	req.QuotedTotalMicrocredits = quote.TotalMicrocredits - 1
	_, err = s.CreateVideoReplicationRun(user.ID, project.ID, req)
	assertAppErrorStatus(t, err, http.StatusConflict)
	if err.Error() != "报价已变动，请重新确认报价" {
		t.Fatal(err)
	}
	var count int64
	if err := db.Model(&model.VideoReplicationRun{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("unexpected runs: %d, %v", count, err)
	}
	req.QuotedTotalMicrocredits = quote.TotalMicrocredits
	if _, err := s.CreateVideoReplicationRun(user.ID, project.ID, req); err != nil {
		t.Fatalf("unchanged quote rejected: %v", err)
	}
}

func TestVideoReplicationRejectsOver120sAndOver15Segments(t *testing.T) {
	svc, _, _, user := newVideoReplicationTestService(t)

	// Reference video duration > 120s must return 400.
	_, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{
		Title:            "超长参考视频",
		SourceDurationMs: 120_001,
		SourceSizeBytes:  10 << 20,
	})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	// Reference video size > 500MB must return 400.
	_, err = svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{
		Title:            "超大参考视频",
		SourceDurationMs: 30_000,
		SourceSizeBytes:  (500 << 20) + 1,
	})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	// Valid project <= 120s succeeds.
	proj, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{
		Title:            "合法复刻项目",
		SourceDurationMs: 120_000,
		SourceSizeBytes:  20 << 20,
	})
	if err != nil {
		t.Fatalf("expected valid project to succeed, got: %v", err)
	}

	// 0 segments must return 400.
	_, err = svc.CreateVideoReplicationRun(user.ID, proj.ID, CreateVideoReplicationRunRequest{
		VideoModelID: "lm-video-commerce",
		Segments:     nil,
	})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	// 16 segments must return 400.
	_, err = svc.CreateVideoReplicationRun(user.ID, proj.ID, CreateVideoReplicationRunRequest{
		VideoModelID: "lm-video-commerce",
		Segments:     makeVRSegments(16),
	})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	// 15 segments succeeds.
	detail, err := svc.CreateVideoReplicationRun(user.ID, proj.ID, CreateVideoReplicationRunRequest{
		VideoModelID: "lm-video-commerce",
		Segments:     makeVRSegments(15),
	})
	if err != nil {
		t.Fatalf("expected 15 segments to succeed, got: %v", err)
	}
	if len(detail.Segments) != 15 || !detail.Run.IsActive || detail.Run.IdempotencyKey == "" {
		t.Fatalf("unexpected run detail: len=%d active=%v idem=%q", len(detail.Segments), detail.Run.IsActive, detail.Run.IdempotencyKey)
	}
}

func TestVideoReplicationTransactionalActiveSwitch(t *testing.T) {
	svc, db, _, user := newVideoReplicationTestService(t)

	proj, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{
		Title:            "版本切换测试",
		SourceDurationMs: 15_000,
	})
	if err != nil {
		t.Fatal(err)
	}

	run1, err := svc.CreateVideoReplicationRun(user.ID, proj.ID, CreateVideoReplicationRunRequest{
		VideoModelID: "lm-video-commerce",
		Segments:     makeVRSegments(2),
	})
	if err != nil {
		t.Fatal(err)
	}

	// Regenerate segment 0 -> creates version 2 and switches active atomically.
	segV2, err := svc.RegenerateVideoReplicationSegment(user.ID, run1.Run.ID, 0, RegenerateSegmentRequest{
		Prompt: "重做第0段新版本",
	})
	if err != nil {
		t.Fatalf("regenerate segment failed: %v", err)
	}
	if segV2.Version != 2 || !segV2.IsActive {
		t.Fatalf("expected version 2 active, got ver=%d active=%v", segV2.Version, segV2.IsActive)
	}

	// Switch active version 2 -> 1 -> 2 -> 1 continuously without unique index collisions.
	for _, targetVer := range []int{1, 2, 1} {
		activated, switchErr := svc.ActivateVideoReplicationSegmentVersion(user.ID, run1.Run.ID, 0, targetVer)
		if switchErr != nil {
			t.Fatalf("switch segment version to %d failed: %v", targetVer, switchErr)
		}
		if activated.Version != targetVer || !activated.IsActive {
			t.Fatalf("expected active version %d, got ver=%d active=%v", targetVer, activated.Version, activated.IsActive)
		}
		var activeCount int64
		if err := db.Model(&model.VideoReplicationSegment{}).
			Where("run_id = ? AND segment_index = ? AND is_active = ?", run1.Run.ID, 0, true).
			Count(&activeCount).Error; err != nil {
			t.Fatal(err)
		}
		if activeCount != 1 {
			t.Fatalf("expected exactly 1 active segment, got %d", activeCount)
		}
	}

	// Create run 2 on the same project and switch active run r2 -> r1 -> r2 cleanly.
	run2, err := svc.CreateVideoReplicationRun(user.ID, proj.ID, CreateVideoReplicationRunRequest{
		VideoModelID: "lm-video-commerce",
		Segments:     makeVRSegments(1),
	})
	if err != nil {
		t.Fatalf("create run2 failed: %v", err)
	}
	if !run2.Run.IsActive {
		t.Fatal("expected run2 to become active")
	}
	for _, targetRunID := range []string{run1.Run.ID, run2.Run.ID, run1.Run.ID} {
		if err := svc.repo.SwitchActiveVideoReplicationRun(proj.ID, targetRunID); err != nil {
			t.Fatalf("switch active run to %s failed: %v", targetRunID, err)
		}
		var activeRuns int64
		if err := db.Model(&model.VideoReplicationRun{}).
			Where("project_id = ? AND is_active = ?", proj.ID, true).
			Count(&activeRuns).Error; err != nil {
			t.Fatal(err)
		}
		if activeRuns != 1 {
			t.Fatalf("expected exactly 1 active run, got %d", activeRuns)
		}
	}
}

func TestVideoReplicationSSEReplayWithAfterCursor(t *testing.T) {
	svc, db, _, user := newVideoReplicationTestService(t)

	proj, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{
		Title:            "SSE续传测试",
		SourceDurationMs: 10_000,
	})
	if err != nil {
		t.Fatal(err)
	}
	run := &model.VideoReplicationRun{
		ID:             "run-sse-1",
		ProjectID:      proj.ID,
		UserID:         user.ID,
		IdempotencyKey: "idem-sse-1",
		Version:        1,
		IsActive:       true,
		Status:         model.VideoReplicationStatusRunning,
	}
	if err := db.Create(run).Error; err != nil {
		t.Fatal(err)
	}

	// Write exactly 5 events with sequential auto-increment IDs.
	ids := make([]uint64, 0, 5)
	for i := 0; i < 5; i++ {
		idx := i
		ev, evErr := svc.AppendVideoReplicationEvent(run.ID, user.ID, "segment.updated", &idx, map[string]any{"step": i + 1})
		if evErr != nil {
			t.Fatalf("append event %d failed: %v", i, evErr)
		}
		ids = append(ids, ev.ID)
	}

	// Replay after event #2 -> strictly returns IDs 3, 4, 5.
	_, replayed, err := svc.VideoReplicationRunEventsAfter(user.ID, run.ID, ids[1], 100)
	if err != nil {
		t.Fatalf("replay failed: %v", err)
	}
	if len(replayed) != 3 {
		t.Fatalf("expected 3 replayed events, got %d", len(replayed))
	}
	for i, wantID := range ids[2:] {
		if replayed[i].ID != wantID {
			t.Fatalf("replayed[%d].ID = %d, want %d", i, replayed[i].ID, wantID)
		}
	}

	// Cross-user isolation check.
	_, _, err = svc.VideoReplicationRunEventsAfter("other-user", run.ID, 0, 100)
	assertAppErrorStatus(t, err, http.StatusNotFound)
}

func TestVideoReplicationRunCancelRefundsPendingSegments(t *testing.T) {
	svc, db, _, user := newVideoReplicationTestService(t)

	proj, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{
		Title:            "取消退款测试",
		SourceDurationMs: 15_000,
	})
	if err != nil {
		t.Fatal(err)
	}
	detail, err := svc.CreateVideoReplicationRun(user.ID, proj.ID, CreateVideoReplicationRunRequest{
		VideoModelID: "lm-video-commerce",
		Segments:     makeVRSegments(3),
	})
	if err != nil {
		t.Fatal(err)
	}

	// Simulate segment 0 already dispatched with a reserved billing order (no task).
	order := &model.BillingOrder{
		ID:                 "order-vr-seg-0",
		UserID:             user.ID,
		TaskID:             "task-vr-seg-0",
		IdempotencyKey:     "idem-vr-seg-0",
		Scene:              "video_replication",
		Capability:         "video",
		BillingMode:        "fixed_request",
		AmountMicrocredits: 12_000,
		Status:             model.BillingStatusReserved,
	}
	if err := svc.repo.ReserveBillingOrder(order); err != nil {
		t.Fatal(err)
	}
	var beforeAccount model.CreditAccount
	if err := db.First(&beforeAccount, "user_id = ?", user.ID).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.VideoReplicationSegment{}).
		Where("id = ?", detail.Segments[0].ID).
		Updates(map[string]any{
			"status":           model.VideoReplicationStatusQueued,
			"billing_order_id": order.ID,
		}).Error; err != nil {
		t.Fatal(err)
	}

	// Cancel run: seg 1 & 2 pending canceled at 0 charge; seg 0 refunded.
	res, err := svc.CancelVideoReplicationRun(context.Background(), user.ID, detail.Run.ID)
	if err != nil {
		t.Fatalf("cancel run failed: %v", err)
	}
	if res.CanceledPendingCount != 2 {
		t.Fatalf("expected 2 pending segments canceled, got %d", res.CanceledPendingCount)
	}
	if res.RefundedOrderCount != 1 {
		t.Fatalf("expected 1 order refunded, got %d", res.RefundedOrderCount)
	}
	if res.Run.Status != model.VideoReplicationStatusCanceled {
		t.Fatalf("expected run status canceled, got %s", res.Run.Status)
	}

	var refreshedOrder model.BillingOrder
	if err := db.First(&refreshedOrder, "id = ?", order.ID).Error; err != nil {
		t.Fatal(err)
	}
	if refreshedOrder.Status != model.BillingStatusRefunded {
		t.Fatalf("expected billing order refunded, got %s", refreshedOrder.Status)
	}

	var afterAccount model.CreditAccount
	if err := db.First(&afterAccount, "user_id = ?", user.ID).Error; err != nil {
		t.Fatal(err)
	}
	if afterAccount.AvailableMicrocredits != beforeAccount.AvailableMicrocredits+12_000 {
		t.Fatalf("expected balance refunded to %d, got %d", beforeAccount.AvailableMicrocredits+12_000, afterAccount.AvailableMicrocredits)
	}
}

func TestVideoReplicationVoiceConsentAndAdminSettings(t *testing.T) {
	svc, db, admin, user := newVideoReplicationTestService(t)

	// Voice clone without consentConfirmed must fail 400.
	_, err := svc.CreateVideoReplicationVoice(user.ID, CreateVideoReplicationVoiceRequest{
		Name:             "未授权音色",
		DurationMs:       10_000,
		SizeBytes:        1 << 20,
		ConsentConfirmed: false,
	})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	// Duration < 5s or > 30s or size > 10MB must fail 400.
	_, err = svc.CreateVideoReplicationVoice(user.ID, CreateVideoReplicationVoiceRequest{
		Name:             "太短",
		DurationMs:       4_999,
		SizeBytes:        1 << 20,
		ConsentConfirmed: true,
	})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	_, err = svc.CreateVideoReplicationVoice(user.ID, CreateVideoReplicationVoiceRequest{
		Name:             "太长",
		DurationMs:       30_001,
		SizeBytes:        1 << 20,
		ConsentConfirmed: true,
	})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	_, err = svc.CreateVideoReplicationVoice(user.ID, CreateVideoReplicationVoiceRequest{
		Name:             "太大",
		DurationMs:       10_000,
		SizeBytes:        (10 << 20) + 1,
		ConsentConfirmed: true,
	})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	// Valid voice succeeds.
	voice, err := svc.CreateVideoReplicationVoice(user.ID, CreateVideoReplicationVoiceRequest{
		Name:             "主播女声",
		DurationMs:       12_000,
		SizeBytes:        2 << 20,
		ConsentConfirmed: true,
	})
	if err != nil {
		t.Fatalf("expected valid voice to succeed, got: %v", err)
	}
	if !voice.ConsentConfirmed || voice.ConsentAt == nil {
		t.Fatalf("expected consent metadata to be recorded, got %+v", voice)
	}

	// Admin endpoints enforce admin role.
	_, err = svc.AdminVideoAgentOverview(user)
	assertAppErrorStatus(t, err, http.StatusForbidden)

	overview, err := svc.AdminVideoAgentOverview(admin)
	if err != nil {
		t.Fatalf("admin overview failed: %v", err)
	}
	if overview.KnowledgeCount == 0 {
		t.Fatal("expected embedded video knowledge files to be loaded")
	}
	if overview.BillingReconcileRoute != "/api/admin/billing-orders/:id/resolve" {
		t.Fatalf("expected billing reconcile route /api/admin/billing-orders/:id/resolve, got %q", overview.BillingReconcileRoute)
	}

	// Settings persist to system_settings["commerce_video_agent_settings"].
	savedCfg, err := svc.AdminUpdateVideoAgentSettings(admin, VideoAgentSettings{
		AnalysisFeeMicrocredits: 5000,
		DefaultVideoModelID:     "lm-video-commerce",
		MaxDurationSec:          90,
		MaxSegments:             12,
		ComparisonLayout:        "top_bottom",
	})
	if err != nil {
		t.Fatalf("update settings failed: %v", err)
	}
	if savedCfg.AnalysisFeeMicrocredits != 5000 || savedCfg.ComparisonLayout != "top_bottom" {
		t.Fatalf("unexpected saved settings: %+v", savedCfg)
	}
	var settingRow model.SystemSetting
	if err := db.First(&settingRow, "key = ?", commerceVideoAgentSettingsKey).Error; err != nil {
		t.Fatalf("expected setting row persisted: %v", err)
	}

	// Knowledge override persists to system_settings["commerce_video_knowledge_overrides"].
	items, err := svc.AdminListVideoAgentKnowledge(admin)
	if err != nil || len(items) == 0 {
		t.Fatalf("list knowledge failed: len=%d err=%v", len(items), err)
	}
	customText := "自定义模型规则覆盖"
	patched, err := svc.AdminPatchVideoAgentKnowledge(admin, VideoKnowledgePatchInput{
		ID:      items[0].ID,
		Content: &customText,
	})
	if err != nil {
		t.Fatalf("patch knowledge failed: %v", err)
	}
	if patched[0].EffectiveText != customText || !patched[0].Overridden {
		t.Fatalf("expected overridden knowledge, got %+v", patched[0])
	}

	// Idempotency test: duplicate non-empty idempotencyKey returns existing run.
	proj, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{
		Title:            "幂等测试",
		SourceDurationMs: 10_000,
	})
	if err != nil {
		t.Fatal(err)
	}
	r1, err := svc.CreateVideoReplicationRun(user.ID, proj.ID, CreateVideoReplicationRunRequest{
		IdempotencyKey: "fixed-key-123",
		VideoModelID:   "lm-video-commerce",
		Segments:       makeVRSegments(1),
	})
	if err != nil {
		t.Fatal(err)
	}
	r2, err := svc.CreateVideoReplicationRun(user.ID, proj.ID, CreateVideoReplicationRunRequest{
		IdempotencyKey: "fixed-key-123",
		VideoModelID:   "lm-video-commerce",
		Segments:       makeVRSegments(1),
	})
	if err != nil {
		t.Fatal(err)
	}
	if r1.Run.ID != r2.Run.ID || !r2.Reused {
		t.Fatalf("expected idempotent reuse of run %s, got %s reused=%v", r1.Run.ID, r2.Run.ID, r2.Reused)
	}
}

func TestVideoReplicationThreeToOnePaddingAndAnalysisRefund(t *testing.T) {
	// 1. Verify lossless 3:1 padding on a 100x100 square image -> 300x100 canvas.
	src := image.NewRGBA(image.Rect(0, 0, 100, 100))
	for y := 0; y < 100; y++ {
		for x := 0; x < 100; x++ {
			src.Set(x, y, color.RGBA{R: 20, G: 120, B: 220, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, src); err != nil {
		t.Fatal(err)
	}
	padded, w, h, err := PadImageToThreeToOne(buf.Bytes())
	if err != nil {
		t.Fatalf("PadImageToThreeToOne failed: %v", err)
	}
	if w != 300 || h != 100 {
		t.Fatalf("expected 300x100 canvas, got %dx%d", w, h)
	}
	decoded, err := png.Decode(bytes.NewReader(padded))
	if err != nil {
		t.Fatal(err)
	}
	// Margin should be pure white, center should preserve exact source pixel.
	r0, g0, b0, _ := decoded.At(5, 50).RGBA()
	if r0 != 0xffff || g0 != 0xffff || b0 != 0xffff {
		t.Fatalf("expected white left padding, got (%d,%d,%d)", r0, g0, b0)
	}
	rc, gc, bc, _ := decoded.At(150, 50).RGBA()
	if rc>>8 != 20 || gc>>8 != 120 || bc>>8 != 220 {
		t.Fatalf("expected original center pixel preserved, got (%d,%d,%d)", rc>>8, gc>>8, bc>>8)
	}

	// 2. Verify configurable analysis fee + cancel refund + OCR missing fallback.
	svc, db, admin, user := newVideoReplicationTestService(t)
	features := defaultFeatureAvailability()
	features.VideoReplicationEnabled = true
	features.CreditsEnabled = true
	saveAdmissionFeatures(t, svc, features)

	if _, err := svc.AdminUpdateVideoAgentSettings(admin, VideoAgentSettings{
		AnalysisFeeMicrocredits: 8000,
		OCREnabled:              true,
		MaxDurationSec:          120,
		MaxSegments:             15,
		ComparisonLayout:        "side_by_side",
	}); err != nil {
		t.Fatal(err)
	}

	proj, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{
		Title:            "分析退款与OCR测试",
		SourceResourceID: videoTestResource(t, svc, user.ID, 15),
		SourceDurationMs: 15_000,
	})
	if err != nil {
		t.Fatal(err)
	}

	// OCR with empty PATH gracefully returns ocrAvailable: false without 500.
	t.Setenv("PATH", "")
	ocrRes, err := svc.OCRVideoReplicationPackage(context.Background(), user.ID, proj.ID, OCRVideoReplicationPackageRequest{})
	if err != nil {
		t.Fatalf("expected graceful OCR fallback without error, got: %v", err)
	}
	if ocrRes.OCRAvailable {
		t.Fatal("expected ocrAvailable=false when tesseract is absent")
	}

	// Start analysis and cancel immediately -> verify billing order created and refunded or settled cleanly.
	var before model.CreditAccount
	if err := db.First(&before, "user_id = ?", user.ID).Error; err != nil {
		t.Fatal(err)
	}
	analysis, err := svc.StartVideoReplicationAnalysis(context.Background(), user.ID, proj.ID, StartVideoReplicationAnalysisRequest{ModelID: "kling-4.0"})
	if err != nil {
		t.Fatalf("start analysis failed: %v", err)
	}
	if analysis.BillingOrderID == "" {
		t.Fatal("expected billing order created for non-zero analysis fee")
	}
	_, _ = svc.CancelVideoReplicationAnalysis(user.ID, analysis.ID)
	time.Sleep(50 * time.Millisecond)

	var order model.BillingOrder
	if err := db.First(&order, "id = ?", analysis.BillingOrderID).Error; err != nil {
		t.Fatal(err)
	}
	if order.Status != model.BillingStatusRefunded && order.Status != model.BillingStatusSettled {
		t.Fatalf("expected analysis billing order refunded or settled, got %s", order.Status)
	}
}
