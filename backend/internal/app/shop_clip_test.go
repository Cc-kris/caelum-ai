package app

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func newShopClipTestService(t *testing.T) (*Service, *gorm.DB, *model.User, *model.User) {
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
	if err := db.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_video_replication_run_active ON video_replication_runs (project_id) WHERE is_active = 1`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_vr_seg_active ON video_replication_segments (run_id, segment_index) WHERE is_active = 1`).Error; err != nil {
		t.Fatal(err)
	}

	owner := &model.User{ID: "user-clip-1", Username: "clip-owner", Role: model.UserRoleUser, Status: model.UserStatusActive}
	other := &model.User{ID: "user-clip-2", Username: "clip-other", Role: model.UserRoleUser, Status: model.UserStatusActive}
	if err := db.Create(owner).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(other).Error; err != nil {
		t.Fatal(err)
	}

	svc := New(repository.New(db), t.TempDir())
	t.Cleanup(func() { _ = svc.Close() })

	features := defaultFeatureAvailability()
	features.ShopClipEnabled = true
	features.EcommerceEnabled = true
	features.VideoReplicationEnabled = true
	features.CreditsEnabled = false
	saveAdmissionFeatures(t, svc, features)

	return svc, db, owner, other
}

func minimalWavBytes() []byte {
	var buf bytes.Buffer
	// Minimal 16kHz mono 16-bit PCM WAV header with 3200 zero samples (0.2s).
	const dataSize = 3200 * 2
	buf.WriteString("RIFF")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(36+dataSize))
	buf.WriteString("WAVEfmt ")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))     // PCM
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))     // mono
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16000)) // sample rate
	_ = binary.Write(&buf, binary.LittleEndian, uint32(32000)) // byte rate
	_ = binary.Write(&buf, binary.LittleEndian, uint16(2))     // block align
	_ = binary.Write(&buf, binary.LittleEndian, uint16(16))    // bits per sample
	buf.WriteString("data")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(dataSize))
	buf.Write(make([]byte, dataSize))
	return buf.Bytes()
}

func TestShopClipTranscribeMissingWhisperReturns503(t *testing.T) {
	svc, _, owner, _ := newShopClipTestService(t)

	wav := minimalWavBytes()
	audioRes, err := svc.UploadResourceFile(owner.ID, "voice.wav", int64(len(wav)), "audio", 0, 0, 200, bytes.NewReader(wav))
	if err != nil {
		t.Fatalf("upload wav resource failed: %v", err)
	}

	detail, err := svc.CreateShopClipProject(owner.ID, ShopClipProjectInput{
		Title: "口播直发成片",
		Resources: []ShopClipResourceInput{
			{ResourceID: audioRes.ID, Kind: "video", DurationMs: 5000},
		},
	})
	if err != nil {
		t.Fatalf("create clip project failed: %v", err)
	}

	// 1. Missing CANVAS_WHISPER_BASE_URL -> 503 WHISPER_NOT_CONFIGURED
	t.Setenv(whisperLangEnv, "")
	_, err = svc.TranscribeShopClip(context.Background(), owner.ID, detail.Project.ID, ShopClipTranscribeRequest{
		ResourceID: audioRes.ID,
		Language:   "zh",
	})
	var appErr *AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *AppError, got %T: %v", err, err)
	}
	if appErr.Status != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", appErr.Status)
	}
	if appErr.Reason != ReasonWhisperNotConfigured {
		t.Fatalf("reason = %q, want %q", appErr.Reason, ReasonWhisperNotConfigured)
	}

	// 2. Upstream 5xx -> 502 WHISPER_UPSTREAM_ERROR
	badServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte("whisper crashed"))
	}))
	defer badServer.Close()
	t.Setenv(whisperLangEnv, badServer.URL)
	_, err = svc.TranscribeShopClip(context.Background(), owner.ID, detail.Project.ID, ShopClipTranscribeRequest{
		ResourceID: audioRes.ID,
		Language:   "zh",
	})
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *AppError for 5xx, got %T: %v", err, err)
	}
	if appErr.Status != http.StatusBadGateway {
		t.Fatalf("upstream 5xx status = %d, want 502", appErr.Status)
	}
	if appErr.Reason != ReasonWhisperUpstreamError {
		t.Fatalf("upstream 5xx reason = %q, want %q", appErr.Reason, ReasonWhisperUpstreamError)
	}

	// 3. Valid upstream response -> parsed segments + SRT
	okServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/inference" {
			t.Errorf("unexpected whisper path: %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"language":"zh","segments":[{"start":0.0,"end":2.5,"text":"欢迎来到直播间"},{"start":2.5,"end":5.0,"text":"今天这款超划算"}]}`))
	}))
	defer okServer.Close()
	t.Setenv(whisperLangEnv, okServer.URL)
	txRes, err := svc.TranscribeShopClip(context.Background(), owner.ID, detail.Project.ID, ShopClipTranscribeRequest{
		ResourceID: audioRes.ID,
		Language:   "zh",
	})
	if err != nil {
		t.Fatalf("expected transcribe success, got %v", err)
	}
	if len(txRes.Segments) != 2 || txRes.Segments[0].EndMs != 2500 || txRes.Language != "zh" {
		t.Fatalf("unexpected transcribe result: %+v", txRes)
	}
	if txRes.SRT == "" {
		t.Fatal("expected non-empty SRT output")
	}
}

func TestShopClipExplicitlyClearBGM(t *testing.T) {
	svc, db, owner, _ := newShopClipTestService(t)
	bgm := "bgm-resource"
	detail, err := svc.CreateShopClipProject(owner.ID, ShopClipProjectInput{
		Title:         "可清除背景音",
		BgmResourceID: &bgm,
		ConfigJSON:    `{"bgmResourceId":"bgm-config-resource","aspectMode":"crop"}`,
		Resources:     []ShopClipResourceInput{{ResourceID: "video-resource", DurationMs: 5000}},
	})
	if err != nil {
		t.Fatal(err)
	}
	empty := ""
	updated, err := svc.UpdateShopClipProject(owner.ID, detail.Project.ID, ShopClipProjectInput{BgmResourceID: &empty})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Project.BgmResourceID != "" {
		t.Fatalf("project BGM remains %q after explicit clear", updated.Project.BgmResourceID)
	}
	if strings.Contains(updated.Project.ConfigJSON, "bgmResourceId") {
		t.Fatalf("project config retained stale BGM after update clear: %s", updated.Project.ConfigJSON)
	}

	attempt, err := svc.RenderShopClip(owner.ID, detail.Project.ID, ShopClipRenderConfig{})
	if err != nil {
		t.Fatal(err)
	}
	var snapshot shopClipAttemptSnapshot
	if err := json.Unmarshal([]byte(attempt.ConfigSnapshotJSON), &snapshot); err != nil {
		t.Fatal(err)
	}
	if snapshot.BgmResourceID != "" {
		t.Fatalf("render snapshot revived BGM after update clear: %q", snapshot.BgmResourceID)
	}
	var persisted model.ShopClipProject
	if err := db.First(&persisted, "id = ?", detail.Project.ID).Error; err != nil {
		t.Fatal(err)
	}
	if persisted.BgmResourceID != "" {
		t.Fatalf("database BGM remains %q after update clear", persisted.BgmResourceID)
	}
	if strings.Contains(persisted.ConfigJSON, "bgmResourceId") {
		t.Fatalf("database config retained stale BGM after update clear: %s", persisted.ConfigJSON)
	}

	renderProject, err := svc.CreateShopClipProject(owner.ID, ShopClipProjectInput{
		Title:         "渲染清除背景音",
		BgmResourceID: &bgm,
		ConfigJSON:    `{"bgmResourceId":"bgm-config-resource","aspectMode":"crop"}`,
		Resources:     []ShopClipResourceInput{{ResourceID: "video-resource-2", DurationMs: 5000}},
	})
	if err != nil {
		t.Fatal(err)
	}
	attempt, err = svc.RenderShopClip(owner.ID, renderProject.Project.ID, ShopClipRenderConfig{ClearBgm: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(attempt.ConfigSnapshotJSON), &snapshot); err != nil {
		t.Fatal(err)
	}
	if snapshot.BgmResourceID != "" {
		t.Fatalf("render snapshot BGM remains %q after clearBgm", snapshot.BgmResourceID)
	}
	persisted = model.ShopClipProject{}
	if err := db.First(&persisted, "id = ?", renderProject.Project.ID).Error; err != nil {
		t.Fatal(err)
	}
	if persisted.BgmResourceID != "" {
		t.Fatalf("database BGM remains %q after render clearBgm", persisted.BgmResourceID)
	}
	if strings.Contains(persisted.ConfigJSON, "bgmResourceId") {
		t.Fatalf("project config retained stale BGM after render clear: %s", persisted.ConfigJSON)
	}
}

func TestShopClipWhisperNoAudioStreamErrorClassification(t *testing.T) {
	if !isWhisperNoAudioStreamError(errors.New("Output file does not contain any stream")) {
		t.Fatal("expected no-audio-stream ffmpeg error to be classified as skippable")
	}
	if isWhisperNoAudioStreamError(errors.New("音频预处理依赖未安装（需要 ffmpeg）")) {
		t.Fatal("expected missing ffmpeg to remain a fatal preprocessing error")
	}
	if isWhisperNoAudioStreamError(errors.New("音频预处理失败（ffmpeg）: No such file or directory")) {
		t.Fatal("expected missing input file to remain a fatal preprocessing error")
	}
}

func TestShopClipWorkerWaitsForSlotBeforeClaimingAttempt(t *testing.T) {
	svc, db, owner, _ := newShopClipTestService(t)
	project, err := svc.CreateShopClipProject(owner.ID, ShopClipProjectInput{Title: "排队等待槽位", Resources: []ShopClipResourceInput{{ResourceID: "video-resource", DurationMs: 5000}}})
	if err != nil {
		t.Fatal(err)
	}
	attempt, err := svc.RenderShopClip(owner.ID, project.Project.ID, ShopClipRenderConfig{})
	if err != nil {
		t.Fatal(err)
	}
	svc.initCommerceServices()
	for len(svc.commerce.clipRenderSem) < cap(svc.commerce.clipRenderSem) {
		svc.commerce.clipRenderSem <- struct{}{}
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		svc.dispatchNextShopClipAttempts(ctx)
	}()
	time.Sleep(25 * time.Millisecond)
	var queued model.ShopClipAttempt
	if err := db.First(&queued, "id = ?", attempt.ID).Error; err != nil {
		t.Fatal(err)
	}
	if queued.Status != model.ShopClipAttemptStatusQueued {
		t.Fatalf("attempt claimed before render slot became available: status=%s", queued.Status)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("worker did not stop after slot wait was canceled")
	}
}

func TestShopClipExpiredLeaseFailsAttemptAndProject(t *testing.T) {
	_, db, owner, _ := newShopClipTestService(t)
	now := time.Now().UTC()
	if err := db.Create(&model.ShopClipProject{ID: "expired-project", UserID: owner.ID, Title: "失效租约", Status: "rendering"}).Error; err != nil {
		t.Fatal(err)
	}
	expires := now.Add(-time.Second)
	if err := db.Create(&model.ShopClipAttempt{ID: "expired-attempt", ProjectID: "expired-project", UserID: owner.ID, Status: model.ShopClipAttemptStatusRunning, LeaseOwner: "dead-worker", LeaseExpiresAt: &expires}).Error; err != nil {
		t.Fatal(err)
	}
	count, err := repository.New(db).FailExpiredShopClipAttempts(now)
	if err != nil || count != 1 {
		t.Fatalf("recovered expired attempts = %d, err=%v; want 1", count, err)
	}
	var attempt model.ShopClipAttempt
	var project model.ShopClipProject
	if err := db.First(&attempt, "id = ?", "expired-attempt").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.First(&project, "id = ?", "expired-project").Error; err != nil {
		t.Fatal(err)
	}
	if attempt.Status != model.ShopClipAttemptStatusFailed || project.Status != "failed" {
		t.Fatalf("expired lease state attempt=%s project=%s; want failed/failed", attempt.Status, project.Status)
	}
}

func TestShopClipTranscribeAllProjectResourcesWithOffsets(t *testing.T) {
	svc, _, owner, _ := newShopClipTestService(t)
	wav := minimalWavBytes()
	first, err := svc.UploadResourceFile(owner.ID, "first.wav", int64(len(wav)), "audio", 0, 0, 5000, bytes.NewReader(wav))
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.UploadResourceFile(owner.ID, "second.wav", int64(len(wav)), "audio", 0, 0, 7000, bytes.NewReader(wav))
	if err != nil {
		t.Fatal(err)
	}
	project, err := svc.CreateShopClipProject(owner.ID, ShopClipProjectInput{Title: "多段转写", Resources: []ShopClipResourceInput{
		{ResourceID: first.ID, Kind: "audio", DurationMs: 5000},
		{ResourceID: second.ID, Kind: "audio", DurationMs: 7000},
	}})
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		if calls == 1 {
			_, _ = w.Write([]byte(`{"language":"zh","segments":[{"start":0.5,"end":1.0,"text":"第一段"}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"language":"zh","segments":[{"start":1.0,"end":1.5,"text":"第二段"}]}`))
	}))
	defer server.Close()
	t.Setenv(whisperLangEnv, server.URL)
	result, err := svc.TranscribeShopClip(context.Background(), owner.ID, project.Project.ID, ShopClipTranscribeRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if calls != 2 || len(result.Segments) != 2 || result.Segments[1].StartMs != 6000 {
		t.Fatalf("transcription calls=%d segments=%+v; want second segment offset to 6000ms", calls, result.Segments)
	}
}

func TestShopClipSingleActiveAttemptLockAndCancel(t *testing.T) {
	svc, db, owner, other := newShopClipTestService(t)

	// 1. > 10 segments rejected with 400.
	eleven := make([]ShopClipResourceInput, 11)
	for i := range eleven {
		eleven[i] = ShopClipResourceInput{ResourceID: "res-x", DurationMs: 1000}
	}
	_, err := svc.CreateShopClipProject(owner.ID, ShopClipProjectInput{Title: "超段数", Resources: eleven})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	// 2. Total duration > 180s rejected with 400.
	_, err = svc.CreateShopClipProject(owner.ID, ShopClipProjectInput{
		Title: "超180秒",
		Resources: []ShopClipResourceInput{
			{ResourceID: "res-1", DurationMs: 100_000},
			{ResourceID: "res-2", DurationMs: 80_001},
		},
	})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	// 3. Valid project (<=10 clips, <=180s).
	detail, err := svc.CreateShopClipProject(owner.ID, ShopClipProjectInput{
		Title: "抖音直发工程",
		Resources: []ShopClipResourceInput{
			{ResourceID: "res-1", DurationMs: 90_000},
			{ResourceID: "res-2", DurationMs: 90_000},
		},
	})
	if err != nil {
		t.Fatalf("create valid clip project failed: %v", err)
	}
	if detail.Project.TotalDurationMs != 180_000 {
		t.Fatalf("totalDurationMs = %d, want 180000", detail.Project.TotalDurationMs)
	}

	// 4. First render creates queued attempt.
	att1, err := svc.RenderShopClip(owner.ID, detail.Project.ID, ShopClipRenderConfig{AspectMode: "blur_bg"})
	if err != nil {
		t.Fatalf("first render failed: %v", err)
	}
	if att1.Status != model.ShopClipAttemptStatusQueued {
		t.Fatalf("att1 status = %q, want queued", att1.Status)
	}

	// 5. Second concurrent render rejected with 409 Conflict.
	_, err = svc.RenderShopClip(owner.ID, detail.Project.ID, ShopClipRenderConfig{AspectMode: "crop"})
	assertAppErrorStatus(t, err, http.StatusConflict)

	// 6. Cross-user read/cancel must return 404.
	_, err = svc.GetShopClipAttempt(other.ID, detail.Project.ID, att1.ID)
	assertAppErrorStatus(t, err, http.StatusNotFound)
	_, err = svc.CancelShopClipAttempt(other.ID, detail.Project.ID, att1.ID)
	assertAppErrorStatus(t, err, http.StatusNotFound)

	// 7. Register an active cancel hook to verify immediate cancellation propagation.
	canceled := false
	svc.initCommerceServices()
	svc.commerce.mu.Lock()
	svc.commerce.activeCancels[shopClipJobKey(att1.ID)] = func() { canceled = true }
	svc.commerce.mu.Unlock()

	// Disable FeatureShopClip -> cancel MUST still succeed (no feature gate on cancel/read).
	features := defaultFeatureAvailability()
	features.ShopClipEnabled = false
	saveAdmissionFeatures(t, svc, features)

	gotCanceled, err := svc.CancelShopClipAttempt(owner.ID, detail.Project.ID, att1.ID)
	if err != nil {
		t.Fatalf("cancel attempt failed when feature disabled: %v", err)
	}
	if gotCanceled.Status != model.ShopClipAttemptStatusCanceled {
		t.Fatalf("status after cancel = %q, want canceled", gotCanceled.Status)
	}
	if !canceled {
		t.Fatal("expected cancel hook to be invoked immediately")
	}

	// Re-enable feature; now a new render attempt can be created because the lock is released.
	features.ShopClipEnabled = true
	saveAdmissionFeatures(t, svc, features)
	att2, err := svc.RenderShopClip(owner.ID, detail.Project.ID, ShopClipRenderConfig{AspectMode: "solid_title"})
	if err != nil {
		t.Fatalf("expected second render after cancel to succeed, got %v", err)
	}
	if att2.ID == att1.ID {
		t.Fatal("expected new attempt ID")
	}

	// Verify DB row reflects canceled state for att1 and queued for att2.
	var stored1 model.ShopClipAttempt
	if err := db.First(&stored1, "id = ?", att1.ID).Error; err != nil {
		t.Fatal(err)
	}
	if stored1.Status != model.ShopClipAttemptStatusCanceled || stored1.FinishedAt == nil {
		t.Fatalf("att1 DB state unexpected: %+v", stored1)
	}
}

func TestShopWorksAggregationGranularityAndDeleteProtection(t *testing.T) {
	svc, db, owner, other := newShopClipTestService(t)

	base := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)

	// Seed resources owned by owner.
	resClip := &model.Resource{ID: "res-clip-out", UserID: owner.ID, Kind: "video", MimeType: "video/mp4", Size: 1024, ObjectKey: "k/clip.mp4", Provider: "local", CreatedAt: base}
	resMerged := &model.Resource{ID: "res-vr-merged", UserID: owner.ID, Kind: "video", MimeType: "video/mp4", Size: 2048, ObjectKey: "k/merged.mp4", Provider: "local", DurationMs: 30_000, CreatedAt: base}
	resComp := &model.Resource{ID: "res-vr-comp", UserID: owner.ID, Kind: "video", MimeType: "video/mp4", Size: 2048, ObjectKey: "k/comp.mp4", Provider: "local", CreatedAt: base}
	resSeg := &model.Resource{ID: "res-vr-seg", UserID: owner.ID, Kind: "video", MimeType: "video/mp4", Size: 512, ObjectKey: "k/seg.mp4", Provider: "local", CreatedAt: base}
	resImg := &model.Resource{ID: "res-shop-img", UserID: owner.ID, Kind: "image", MimeType: "image/png", Size: 512, ObjectKey: "k/img.png", Provider: "local", CreatedAt: base}
	for _, r := range []*model.Resource{resClip, resMerged, resComp, resSeg, resImg} {
		if err := db.Create(r).Error; err != nil {
			t.Fatal(err)
		}
	}

	// 1. ecommerce
	if err := db.Create(&model.EcommerceProject{ID: "wk-ecom", UserID: owner.ID, Name: "电商项目A", Status: "draft", SourceModule: "ecommerce", DraftJSON: "{}", PlanJSON: "{}", CreatedAt: base.Add(1 * time.Minute), UpdatedAt: base.Add(1 * time.Minute)}).Error; err != nil {
		t.Fatal(err)
	}
	// 2. shop_image
	if err := db.Create(&model.EcommerceExecution{ID: "wk-img", UserID: owner.ID, SourceModule: "shop_image", Mode: "tryon", Prompt: "试穿主图", ResourceID: resImg.ID, Status: "succeeded", CreatedAt: base.Add(2 * time.Minute), UpdatedAt: base.Add(2 * time.Minute)}).Error; err != nil {
		t.Fatal(err)
	}
	// 3. shop_detail
	if err := db.Create(&model.EcommerceProject{ID: "wk-detail", UserID: owner.ID, Name: "详情页方案B", Status: "completed", SourceModule: "shop_detail", DraftJSON: "{}", PlanJSON: "{}", CreatedAt: base.Add(3 * time.Minute), UpdatedAt: base.Add(3 * time.Minute)}).Error; err != nil {
		t.Fatal(err)
	}
	// 4. shop_batch (1 job with 3 items -> MUST collapse to 1 card!)
	if err := db.Create(&model.ShopBatchJob{ID: "wk-batch", UserID: owner.ID, IdempotencyKey: "idem-b1", Title: "春季上新批次", SourceType: "csv", Status: "completed", TotalCount: 3, SucceededCount: 2, FailedCount: 1, CreatedAt: base.Add(4 * time.Minute), UpdatedAt: base.Add(4 * time.Minute)}).Error; err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		if err := db.Create(&model.ShopBatchItem{ID: "bi-" + string(rune('1'+i)), BatchID: "wk-batch", UserID: owner.ID, RowIndex: i + 1, Status: "succeeded", CreatedAt: base}).Error; err != nil {
			t.Fatal(err)
		}
	}
	// 5. shop_cover
	if err := db.Create(&model.EcommerceProject{ID: "wk-cover", UserID: owner.ID, Name: "封面草稿C", Status: "draft", SourceModule: "shop_covers", DraftJSON: "{}", PlanJSON: "{}", CreatedAt: base.Add(5 * time.Minute), UpdatedAt: base.Add(5 * time.Minute)}).Error; err != nil {
		t.Fatal(err)
	}
	// 6. video_replication (1 run with 2 intermediate segments -> MUST only expose merged/comparison!)
	if err := db.Create(&model.VideoReplicationProject{ID: "vr-p1", UserID: owner.ID, Title: "爆款复刻D", Status: "completed", CreatedAt: base.Add(6 * time.Minute), UpdatedAt: base.Add(6 * time.Minute)}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.VideoReplicationRun{ID: "wk-vr", ProjectID: "vr-p1", UserID: owner.ID, IdempotencyKey: "vr-idem-1", Version: 1, IsActive: true, Status: "completed", SegmentCount: 2, SucceededCount: 2, MergedResourceID: resMerged.ID, ComparisonResourceID: resComp.ID, CreatedAt: base.Add(6 * time.Minute), UpdatedAt: base.Add(6 * time.Minute)}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.VideoReplicationSegment{ID: "vr-seg-1", RunID: "wk-vr", ProjectID: "vr-p1", UserID: owner.ID, SegmentIndex: 0, Version: 1, IsActive: true, OutputResourceID: resSeg.ID, Status: "succeeded"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.VideoReplicationRun{ID: "wk-vr-empty", ProjectID: "vr-p1", UserID: owner.ID, IdempotencyKey: "vr-idem-empty", Version: 2, IsActive: false, Status: "failed", CreatedAt: base.Add(8 * time.Minute), UpdatedAt: base.Add(8 * time.Minute)}).Error; err != nil {
		t.Fatal(err)
	}
	// 7. shop_clip (newest)
	if err := db.Create(&model.ShopClipProject{ID: "wk-clip", UserID: owner.ID, Title: "抖音成片E", OutputResourceID: resClip.ID, TotalDurationMs: 15_000, Status: "completed", CreatedAt: base.Add(7 * time.Minute), UpdatedAt: base.Add(7 * time.Minute)}).Error; err != nil {
		t.Fatal(err)
	}

	// Another user's work must not leak.
	if err := db.Create(&model.ShopClipProject{ID: "wk-other", UserID: other.ID, Title: "他人成片", Status: "completed", CreatedAt: base.Add(99 * time.Minute), UpdatedAt: base.Add(99 * time.Minute)}).Error; err != nil {
		t.Fatal(err)
	}

	page, err := svc.ListShopWorks(owner.ID, ShopWorksFilter{Type: "all", Page: 1, PageSize: 24})
	if err != nil {
		t.Fatalf("ListShopWorks failed: %v", err)
	}
	if page.Total != 7 || len(page.Items) != 7 {
		t.Fatalf("total/len = %d/%d, want 7/7", page.Total, len(page.Items))
	}
	// Ordered by created_at DESC: clip -> vr -> cover -> batch -> detail -> image -> ecommerce.
	wantOrder := []string{"wk-clip", "wk-vr", "wk-cover", "wk-batch", "wk-detail", "wk-img", "wk-ecom"}
	for i, wantID := range wantOrder {
		if page.Items[i].ID != wantID {
			t.Fatalf("item[%d].ID = %q, want %q", i, page.Items[i].ID, wantID)
		}
	}
	if page.Items[3].BatchID != "wk-batch" || page.Items[3].SucceededCount != 2 {
		t.Fatalf("batch card unexpected: %+v", page.Items[3])
	}
	if page.Items[1].MergedResourceID != resMerged.ID || page.Items[1].ComparisonResourceID != resComp.ID {
		t.Fatalf("video replication card unexpected: %+v", page.Items[1])
	}
	if page.Items[1].DurationMs != resMerged.DurationMs {
		t.Fatalf("replication durationMs = %d, want merged resource duration %d", page.Items[1].DurationMs, resMerged.DurationMs)
	}
	for _, item := range page.Items {
		if item.ID == "wk-vr-empty" {
			t.Fatal("replication run without merged/comparison output must not enter works")
		}
	}

	// Limit=6 works for /shop home.
	limited, err := svc.ListShopWorks(owner.ID, ShopWorksFilter{Limit: 6})
	if err != nil || len(limited.Items) != 6 || !limited.HasMore {
		t.Fatalf("limit=6 unexpected: len=%d hasMore=%v err=%v", len(limited.Items), limited.HasMore, err)
	}

	// Filter by type=batch and q search.
	onlyBatch, err := svc.ListShopWorks(owner.ID, ShopWorksFilter{Type: "batch", Query: "春季"})
	if err != nil || onlyBatch.Total != 1 || onlyBatch.Items[0].ID != "wk-batch" {
		t.Fatalf("batch filter unexpected: %+v err=%v", onlyBatch, err)
	}

	// save-to-assets is idempotent and creates 0 extra Resource rows.
	var resCountBefore int64
	db.Model(&model.Resource{}).Count(&resCountBefore)
	save1, err := svc.SaveShopWorksToAssets(owner.ID, SaveWorksToAssetsRequest{ResourceIDs: []string{resClip.ID, resClip.ID}})
	if err != nil {
		t.Fatalf("save-to-assets 1 failed: %v", err)
	}
	if save1.CreatedCount != 1 || save1.ExistingCount != 0 {
		t.Fatalf("save1 unexpected: %+v", save1)
	}
	save2, err := svc.SaveShopWorksToAssets(owner.ID, SaveWorksToAssetsRequest{ResourceIDs: []string{resClip.ID}})
	if err != nil {
		t.Fatalf("save-to-assets 2 failed: %v", err)
	}
	if save2.CreatedCount != 0 || save2.ExistingCount != 1 || save2.Items[0].AssetID != save1.Items[0].AssetID {
		t.Fatalf("save2 not idempotent: %+v", save2)
	}
	var resCountAfter int64
	db.Model(&model.Resource{}).Count(&resCountAfter)
	if resCountAfter != resCountBefore {
		t.Fatalf("save-to-assets duplicated Resource rows: before=%d after=%d", resCountBefore, resCountAfter)
	}

	// Delete protection: referenced by marketing_assets & asset catalog -> 409 with references list.
	if err := db.Create(&model.MarketingCampaign{ID: "mc-1", UserID: owner.ID, Title: "618主推"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.MarketingAsset{ID: "ma-1", CampaignID: "mc-1", UserID: owner.ID, ResourceID: resClip.ID, Kind: "video"}).Error; err != nil {
		t.Fatal(err)
	}
	err = svc.DeleteShopWork(owner.ID, ShopWorkSourceClip, "wk-clip")
	var appErr *AppError
	if !errors.As(err, &appErr) || appErr.Status != http.StatusConflict {
		t.Fatalf("expected 409 conflict for referenced clip, got %v", err)
	}
	if appErr.Details["references"] == nil {
		t.Fatalf("expected reference list in details, got %+v", appErr.Details)
	}
	// Resource and clip project must still exist.
	var stillClip model.ShopClipProject
	if err := db.First(&stillClip, "id = ?", "wk-clip").Error; err != nil {
		t.Fatalf("referenced clip was mistakenly deleted: %v", err)
	}
	var stillRes model.Resource
	if err := db.First(&stillRes, "id = ?", resClip.ID).Error; err != nil {
		t.Fatalf("referenced resource was mistakenly deleted: %v", err)
	}

	// Unreferenced work can be deleted cleanly (and cross-user delete returns 404).
	assertAppErrorStatus(t, svc.DeleteShopWork(other.ID, ShopWorkSourceBatch, "wk-batch"), http.StatusNotFound)
	if err := svc.DeleteShopWork(owner.ID, ShopWorkSourceBatch, "wk-batch"); err != nil {
		t.Fatalf("unreferenced delete failed: %v", err)
	}
	var gone int64
	db.Model(&model.ShopBatchJob{}).Where("id = ?", "wk-batch").Count(&gone)
	if gone != 0 {
		t.Fatalf("expected wk-batch to be deleted")
	}
}

func TestShopActiveJobsThreeSectionAggregate(t *testing.T) {
	svc, db, owner, other := newShopClipTestService(t)
	now := time.Now().UTC()

	// Section 1: general tasks (1 queued, 1 running, 1 succeeded, 1 other user)
	if err := db.Create(&model.Task{ID: "t-q", UserID: owner.ID, Type: "canvas_image", Status: model.TaskStatusQueued, Prompt: "主图任务", Progress: 10, UpdatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Task{ID: "t-r", UserID: owner.ID, Type: "canvas_video", Status: model.TaskStatusRunning, Prompt: "视频任务", Progress: 55, UpdatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Task{ID: "t-done", UserID: owner.ID, Type: "canvas_image", Status: model.TaskStatusSucceeded, Prompt: "已完成"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Task{ID: "t-other", UserID: other.ID, Type: "canvas_image", Status: model.TaskStatusRunning, Prompt: "他人任务"}).Error; err != nil {
		t.Fatal(err)
	}

	// Section 2: video replication (1 running analysis + 1 queued run + 1 completed run)
	if err := db.Create(&model.VideoReplicationProject{ID: "vr-act-p", UserID: owner.ID, Title: "复刻主推款", Status: "running"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.VideoReplicationAnalysis{ID: "vra-1", ProjectID: "vr-act-p", UserID: owner.ID, Status: model.VideoReplicationStatusRunning, UpdatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.VideoReplicationRun{ID: "vrr-1", ProjectID: "vr-act-p", UserID: owner.ID, IdempotencyKey: "k1", Version: 1, Status: model.VideoReplicationStatusQueued, SegmentCount: 4, SucceededCount: 1, UpdatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.VideoReplicationRun{ID: "vrr-done", ProjectID: "vr-act-p", UserID: owner.ID, IdempotencyKey: "k2", Version: 2, Status: model.VideoReplicationStatusCompleted, UpdatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}

	// Section 3: shop clips (1 running attempt + 1 failed attempt)
	if err := db.Create(&model.ShopClipProject{ID: "cp-act", UserID: owner.ID, Title: "直发包装视频", Status: "rendering"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ShopClipAttempt{ID: "cpa-1", ProjectID: "cp-act", UserID: owner.ID, Status: model.ShopClipAttemptStatusRunning, Progress: 68, UpdatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ShopClipAttempt{ID: "cpa-fail", ProjectID: "cp-act", UserID: owner.ID, Status: model.ShopClipAttemptStatusFailed, Progress: 20, UpdatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}

	res, err := svc.ShopActiveJobs(owner.ID)
	if err != nil {
		t.Fatalf("ShopActiveJobs failed: %v", err)
	}
	if len(res.Tasks) != 2 {
		t.Fatalf("tasks = %d, want 2", len(res.Tasks))
	}
	if len(res.VideoReplications) != 2 {
		t.Fatalf("videoReplications = %d, want 2", len(res.VideoReplications))
	}
	if len(res.ShopClips) != 1 || res.ShopClips[0].Progress != 68 || res.ShopClips[0].Title != "直发包装视频" {
		t.Fatalf("shopClips unexpected: %+v", res.ShopClips)
	}
	if res.TotalActive != 5 {
		t.Fatalf("totalActive = %d, want 5", res.TotalActive)
	}
}
