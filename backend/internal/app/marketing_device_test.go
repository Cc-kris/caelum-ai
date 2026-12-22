package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func seedLocalTestResource(t *testing.T, svc *Service, dbResource func(*model.Resource), userID, id, mimeType string, content []byte) *model.Resource {
	t.Helper()
	objectKey := id + ".bin"
	fullPath := svc.resourceObjectPath(objectKey)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, content, 0o600); err != nil {
		t.Fatal(err)
	}
	res := &model.Resource{
		ID:        id,
		UserID:    userID,
		Kind:      "video",
		Status:    model.ResourceStatusReady,
		Provider:  "local",
		ObjectKey: objectKey,
		MimeType:  mimeType,
		Size:      int64(len(content)),
	}
	dbResource(res)
	return res
}

func TestMarketingDevicePairOneTimeAndLimit5(t *testing.T) {
	svc, db, _, owner, _ := newMarketingTestService(t)

	// 1. Pairing code format: 8 uppercase chars excluding 0/O/1/I, TTL ~5m.
	pairCode, err := svc.CreateMarketingDevicePairingCode(owner.ID)
	if err != nil {
		t.Fatalf("CreateMarketingDevicePairingCode() error = %v", err)
	}
	if len(pairCode.Code) != 8 {
		t.Fatalf("pairing code length = %d, want 8 (%q)", len(pairCode.Code), pairCode.Code)
	}
	if strings.ContainsAny(pairCode.Code, "0O1I") {
		t.Fatalf("pairing code %q contains ambiguous character (0/O/1/I)", pairCode.Code)
	}
	if ttl := time.Until(pairCode.ExpiresAt); ttl < 4*time.Minute || ttl > 6*time.Minute {
		t.Fatalf("pairing code TTL = %v, want ~5m", ttl)
	}

	// 2. Two concurrent pair attempts with the SAME code: exactly 1 succeeds, 1 fails with 400 "配对码已使用".
	type outcome struct {
		res *MarketingDevicePairResult
		err error
	}
	outcomes := make([]outcome, 2)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			res, pairErr := svc.PairMarketingDevice(MarketingDevicePairRequest{
				Code:             strings.ToLower(pairCode.Code),
				DeviceName:       "并发测试设备",
				BrowserInfo:      "Google Chrome",
				ExtensionVersion: "1.0.0",
			})
			outcomes[idx] = outcome{res: res, err: pairErr}
		}(i)
	}
	close(start)
	wg.Wait()

	var okCount, usedCount int
	var firstToken, firstDeviceID string
	for _, out := range outcomes {
		if out.err == nil && out.res != nil {
			okCount++
			firstToken = out.res.DeviceToken
			firstDeviceID = out.res.DeviceID
			continue
		}
		if isHTTPStatus(out.err, http.StatusBadRequest) && strings.Contains(out.err.Error(), "配对码已使用") {
			usedCount++
		} else {
			t.Fatalf("unexpected concurrent pair error: %v", out.err)
		}
	}
	if okCount != 1 || usedCount != 1 {
		t.Fatalf("concurrent pair counts = ok:%d used:%d, want ok:1 used:1", okCount, usedCount)
	}
	if firstToken == "" {
		t.Fatal("expected non-empty plaintext deviceToken on pairing")
	}

	// Verify DB stores ONLY SHA-256 hex digest, never the plaintext token.
	stored, err := svc.repo.GetMarketingDevice(firstDeviceID)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(firstToken))
	wantHash := hex.EncodeToString(sum[:])
	if stored.TokenHash != wantHash {
		t.Fatalf("stored tokenHash = %q, want sha256 hex %q", stored.TokenHash, wantHash)
	}
	if stored.TokenHash == firstToken {
		t.Fatal("plaintext device token must never be stored in DB")
	}

	// 3. Pair 4 more devices (total 5 active) -> all succeed.
	for i := 2; i <= MaxActiveDevicesPerUser; i++ {
		code, err := svc.CreateMarketingDevicePairingCode(owner.ID)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := svc.PairMarketingDevice(MarketingDevicePairRequest{
			Code:       code.Code,
			DeviceName: "设备 #" + string(rune('0'+i)),
		}); err != nil {
			t.Fatalf("pairing device #%d failed unexpectedly: %v", i, err)
		}
	}

	// 4. 6th device must be rejected.
	sixthCode, err := svc.CreateMarketingDevicePairingCode(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.PairMarketingDevice(MarketingDevicePairRequest{
		Code:       sixthCode.Code,
		DeviceName: "第 6 台超限设备",
	}); !isHTTPStatus(err, http.StatusBadRequest) {
		t.Fatalf("6th device pair error = %v, want 400", err)
	}

	// Verify rejected 6th attempt rolled back cleanly and kept 5 active devices.
	var activeCount int64
	if err := db.Model(&model.MarketingDevice{}).
		Where("user_id = ? AND status = ?", owner.ID, model.MarketingDeviceStatusActive).
		Count(&activeCount).Error; err != nil {
		t.Fatal(err)
	}
	if activeCount != MaxActiveDevicesPerUser {
		t.Fatalf("active device count = %d, want %d", activeCount, MaxActiveDevicesPerUser)
	}
	sixthPairing, err := svc.repo.GetMarketingDevicePairingByCode(sixthCode.Code)
	if err != nil {
		t.Fatal(err)
	}
	if sixthPairing.Status != model.MarketingPairingStatusPending {
		t.Fatalf("6th pairing status = %q, want pending after rollback", sixthPairing.Status)
	}

	// 5. Revoking one device frees a slot, allowing a new device to pair.
	if err := svc.DeleteMarketingDevice(owner.ID, firstDeviceID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.PairMarketingDevice(MarketingDevicePairRequest{
		Code:       sixthCode.Code,
		DeviceName: "替补设备",
	}); err != nil {
		t.Fatalf("pairing after revoking slot failed: %v", err)
	}
}

func TestMarketingDeviceRevokeImmediate401(t *testing.T) {
	svc, db, _, owner, _ := newMarketingTestService(t)

	pairCode, err := svc.CreateMarketingDevicePairingCode(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	paired, err := svc.PairMarketingDevice(MarketingDevicePairRequest{
		Code:       pairCode.Code,
		DeviceName: "待吊销设备",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Seed active token auth sanity check.
	dev, err := svc.AuthenticateMarketingDeviceToken(paired.DeviceToken)
	if err != nil || dev.ID != paired.DeviceID {
		t.Fatalf("AuthenticateMarketingDeviceToken before revoke = (%v, %v), want active device", dev, err)
	}

	// Verify expired token also returns 401.
	expCode, _ := svc.CreateMarketingDevicePairingCode(owner.ID)
	expPaired, err := svc.PairMarketingDevice(MarketingDevicePairRequest{Code: expCode.Code, DeviceName: "过期设备"})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.MarketingDevice{}).
		Where("id = ?", expPaired.DeviceID).
		Update("token_expires_at", time.Now().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AuthenticateMarketingDeviceToken(expPaired.DeviceToken); !isHTTPStatus(err, http.StatusUnauthorized) {
		t.Fatalf("expired token error = %v, want 401", err)
	}

	// Revoke primary device -> immediate 401!
	if err := svc.DeleteMarketingDevice(owner.ID, paired.DeviceID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AuthenticateMarketingDeviceToken(paired.DeviceToken); !isHTTPStatus(err, http.StatusUnauthorized) {
		t.Fatalf("revoked token error = %v, want 401", err)
	}

	// Even with a nil device passed to service methods, all reject with 401.
	if _, err := svc.PollMarketingDeviceJobs(nil); !isHTTPStatus(err, http.StatusUnauthorized) {
		t.Fatalf("poll nil device = %v, want 401", err)
	}
	if _, err := svc.ClaimMarketingDeviceJob(nil, "job-1"); !isHTTPStatus(err, http.StatusUnauthorized) {
		t.Fatalf("claim nil device = %v, want 401", err)
	}
	if _, err := svc.OpenMarketingDeviceMedia(nil, "res-1", ""); !isHTTPStatus(err, http.StatusUnauthorized) {
		t.Fatalf("media nil device = %v, want 401", err)
	}
}

func TestMarketingDeviceMediaScopeIsolation(t *testing.T) {
	svc, db, _, owner, other := newMarketingTestService(t)

	pairCode, err := svc.CreateMarketingDevicePairingCode(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	paired, err := svc.PairMarketingDevice(MarketingDevicePairRequest{
		Code:       pairCode.Code,
		DeviceName: "媒体鉴权测试设备",
	})
	if err != nil {
		t.Fatal(err)
	}
	device, err := svc.repo.GetMarketingDevice(paired.DeviceID)
	if err != nil {
		t.Fatal(err)
	}

	createRes := func(r *model.Resource) {
		if err := db.Create(r).Error; err != nil {
			t.Fatal(err)
		}
	}
	allowedPayload := []byte("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-VIDEO")
	allowedRes := seedLocalTestResource(t, svc, createRes, owner.ID, "res-mkt-allowed", "video/mp4", allowedPayload)
	coverRes := seedLocalTestResource(t, svc, createRes, owner.ID, "res-mkt-cover", "image/png", []byte("PNG-COVER-BYTES"))
	unscopedRes := seedLocalTestResource(t, svc, createRes, owner.ID, "res-mkt-unscoped", "video/mp4", []byte("SECRET-SAME-USER-VIDEO"))
	otherUserRes := seedLocalTestResource(t, svc, createRes, other.ID, "res-mkt-other-user", "video/mp4", []byte("OTHER-USER-VIDEO"))

	campaign, err := svc.CreateMarketingCampaign(owner.ID, MarketingCampaignInput{
		Title: "媒体绑定主题包",
		Assets: []MarketingAssetInput{
			{ResourceID: allowedRes.ID, Kind: "video", SortOrder: 0},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpsertMarketingPlatformDraft(owner.ID, campaign.ID, "douyin", MarketingDraftInput{
		Title:           "抖音测试",
		Content:         "正文",
		CoverResourceID: coverRes.ID,
	}); err != nil {
		t.Fatal(err)
	}
	sched := &model.PublishSchedule{
		ID:          newID(),
		UserID:      owner.ID,
		CampaignID:  campaign.ID,
		PlatformKey: "douyin",
		DeviceID:    device.ID,
		Status:      model.MarketingScheduleStatusDispatched,
		ScheduledAt: time.Now(),
	}
	if err := db.Create(sched).Error; err != nil {
		t.Fatal(err)
	}
	job := &model.PublishJob{
		ID:          newID(),
		ScheduleID:  sched.ID,
		UserID:      owner.ID,
		DeviceID:    device.ID,
		CampaignID:  campaign.ID,
		PlatformKey: "douyin",
		Status:      model.PublishJobStatusPending,
		Attempt:     1,
	}
	if err := db.Create(job).Error; err != nil {
		t.Fatal(err)
	}

	// 1. Asset linked to active job campaign -> allowed & seekable stream.
	stream, err := svc.OpenMarketingDeviceMedia(device, allowedRes.ID, "")
	if err != nil {
		t.Fatalf("OpenMarketingDeviceMedia(allowed asset) error = %v", err)
	}
	defer stream.Body.Close()
	if _, ok := stream.Body.(io.ReadSeeker); !ok {
		t.Fatal("expected local resource stream to implement io.ReadSeeker for HTTP Range 206")
	}
	gotBytes, err := io.ReadAll(stream.Body)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(gotBytes, allowedPayload) {
		t.Fatalf("stream bytes mismatch: got %q, want %q", gotBytes, allowedPayload)
	}

	// 2. Draft cover_resource_id linked to active job (campaign, platform) -> allowed.
	coverStream, err := svc.OpenMarketingDeviceMedia(device, coverRes.ID, "")
	if err != nil {
		t.Fatalf("OpenMarketingDeviceMedia(cover) error = %v", err)
	}
	_ = coverStream.Body.Close()

	// 3. Same user's resource NOT referenced by any active job -> 403.
	if _, err := svc.OpenMarketingDeviceMedia(device, unscopedRes.ID, ""); !isHTTPStatus(err, http.StatusForbidden) {
		t.Fatalf("OpenMarketingDeviceMedia(unscoped same-user) error = %v, want 403", err)
	}

	// 4. Another user's resource -> 403.
	if _, err := svc.OpenMarketingDeviceMedia(device, otherUserRes.ID, ""); !isHTTPStatus(err, http.StatusForbidden) {
		t.Fatalf("OpenMarketingDeviceMedia(other user) error = %v, want 403", err)
	}

	// 5. After job finishes (published), asset access is immediately revoked -> 403.
	if err := db.Model(&model.PublishJob{}).Where("id = ?", job.ID).Update("status", model.PublishJobStatusPublished).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.OpenMarketingDeviceMedia(device, allowedRes.ID, ""); !isHTTPStatus(err, http.StatusForbidden) {
		t.Fatalf("OpenMarketingDeviceMedia(after job published) error = %v, want 403", err)
	}
}

func TestMarketingDeviceClaimCAS(t *testing.T) {
	svc, db, _, owner, _ := newMarketingTestService(t)

	pairCode, err := svc.CreateMarketingDevicePairingCode(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	paired, err := svc.PairMarketingDevice(MarketingDevicePairRequest{
		Code:       pairCode.Code,
		DeviceName: "CAS 并发测试设备",
	})
	if err != nil {
		t.Fatal(err)
	}
	device, err := svc.repo.GetMarketingDevice(paired.DeviceID)
	if err != nil {
		t.Fatal(err)
	}

	campaign, err := svc.CreateMarketingCampaign(owner.ID, MarketingCampaignInput{Title: "CAS 测试"})
	if err != nil {
		t.Fatal(err)
	}
	sched := &model.PublishSchedule{
		ID:          newID(),
		UserID:      owner.ID,
		CampaignID:  campaign.ID,
		PlatformKey: "douyin",
		DeviceID:    device.ID,
		Status:      model.MarketingScheduleStatusDispatched,
		ScheduledAt: time.Now(),
	}
	if err := db.Create(sched).Error; err != nil {
		t.Fatal(err)
	}
	job := &model.PublishJob{
		ID:          newID(),
		ScheduleID:  sched.ID,
		UserID:      owner.ID,
		DeviceID:    device.ID,
		CampaignID:  campaign.ID,
		PlatformKey: "douyin",
		Status:      model.PublishJobStatusPending,
		Attempt:     1,
		PayloadJSON: `{"title":"CAS 标题","content":"正文内容","tags":["防晒","护肤"]}`,
	}
	if err := db.Create(job).Error; err != nil {
		t.Fatal(err)
	}

	// Poll is strictly read-only: job stays pending after poll.
	pollRes, err := svc.PollMarketingDeviceJobs(device)
	if err != nil {
		t.Fatalf("PollMarketingDeviceJobs() error = %v", err)
	}
	if len(pollRes.Jobs) != 1 || pollRes.Jobs[0].JobID != job.ID || pollRes.Jobs[0].Platform != "douyin" {
		t.Fatalf("unexpected poll result: %+v", pollRes)
	}
	if pollRes.Jobs[0].Title != "CAS 标题" || len(pollRes.Jobs[0].Hashtags) != 2 {
		t.Fatalf("unexpected poll job fields: %+v", pollRes.Jobs[0])
	}
	checkPending, _ := svc.repo.GetPublishJob(job.ID)
	if checkPending.Status != model.PublishJobStatusPending {
		t.Fatalf("poll mutated job status to %q", checkPending.Status)
	}

	// Two concurrent claims: exactly 1 succeeds, 1 returns 409 Conflict.
	type claimOutcome struct {
		res *MarketingDeviceJobClaimResult
		err error
	}
	results := make([]claimOutcome, 2)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			res, claimErr := svc.ClaimMarketingDeviceJob(device, job.ID)
			results[idx] = claimOutcome{res: res, err: claimErr}
		}(i)
	}
	close(start)
	wg.Wait()

	var okCount, conflictCount int
	for _, r := range results {
		if r.err == nil && r.res != nil {
			okCount++
			if r.res.Job.Status != model.PublishJobStatusClaimed || r.res.Job.Attempt != 2 {
				t.Fatalf("claimed job = %+v, want status=claimed attempt=2", r.res.Job)
			}
			continue
		}
		if isHTTPStatus(r.err, http.StatusConflict) {
			conflictCount++
		} else {
			t.Fatalf("unexpected concurrent claim error: %v", r.err)
		}
	}
	if okCount != 1 || conflictCount != 1 {
		t.Fatalf("concurrent claim counts = ok:%d conflict:%d, want ok:1 conflict:1", okCount, conflictCount)
	}

	// Ack -> awaiting_user_confirm sets confirm_expires_at = NOW() + 15m.
	ackRes, err := svc.AckMarketingDeviceJob(device, job.ID, MarketingDeviceJobAckRequest{
		Status:  model.PublishJobStatusAwaitingUserConfirm,
		Step:    "filled_form",
		Message: "表单已填充，等待人工确认",
	})
	if err != nil {
		t.Fatalf("AckMarketingDeviceJob() error = %v", err)
	}
	if ackRes.ConfirmExpiresAt == nil {
		t.Fatal("expected confirmExpiresAt on awaiting_user_confirm ack")
	}
	if d := time.Until(*ackRes.ConfirmExpiresAt); d < 14*time.Minute || d > 16*time.Minute {
		t.Fatalf("confirmExpiresAt window = %v, want ~15m", d)
	}
	schedAfterAck, _ := svc.repo.GetPublishSchedule(sched.ID)
	if schedAfterAck.Status != model.MarketingScheduleStatusAwaitingUserConfirm || schedAfterAck.ConfirmExpiresAt == nil {
		t.Fatalf("schedule after ack = %+v, want awaiting_user_confirm with confirmExpiresAt", schedAfterAck)
	}

	// Report -> published updates job, schedule, and logs.
	reportRes, err := svc.ReportMarketingDeviceJob(device, job.ID, MarketingDeviceJobReportRequest{
		Status:       model.PublishJobStatusPublished,
		PublishedURL: "https://creator.douyin.com/item/12345",
		Logs: []MarketingDeviceJobReportLog{
			{Level: "info", Step: "submit", Message: "用户已点击发布"},
		},
	})
	if err != nil {
		t.Fatalf("ReportMarketingDeviceJob() error = %v", err)
	}
	if reportRes.Job.Status != model.PublishJobStatusPublished || reportRes.Job.CompletedAt == nil {
		t.Fatalf("job after report = %+v, want published with completedAt", reportRes.Job)
	}
	schedAfterReport, _ := svc.repo.GetPublishSchedule(sched.ID)
	if schedAfterReport.Status != model.MarketingScheduleStatusPublished || schedAfterReport.PublishedURL != "https://creator.douyin.com/item/12345" {
		t.Fatalf("schedule after report = %+v, want published with url", schedAfterReport)
	}
	logs, err := svc.repo.ListPublishJobLogsByJob(job.ID)
	if err != nil || len(logs) < 4 {
		t.Fatalf("expected >=4 job logs (claim, ack, custom log, report), got %d err=%v", len(logs), err)
	}
}
