package app

import (
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestCommerceRuntimeRetriesCanceledVideoReplicationRefunds(t *testing.T) {
	svc, db, _, user := newVideoReplicationTestService(t)
	project, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "refund retry", SourceDurationMs: 10_000})
	if err != nil {
		t.Fatal(err)
	}
	analysisOrder := &model.BillingOrder{ID: "retry-analysis-order", UserID: user.ID, TaskID: "retry-analysis", IdempotencyKey: "retry-analysis-idem", Scene: "video_replication_analysis", Capability: "video", BillingMode: "fixed_request", AmountMicrocredits: 1000, Status: model.BillingStatusReserved}
	if err := svc.repo.ReserveBillingOrder(analysisOrder); err != nil {
		t.Fatal(err)
	}
	analysis := &model.VideoReplicationAnalysis{ID: "retry-analysis", ProjectID: project.ID, UserID: user.ID, Status: model.VideoReplicationStatusCanceled, BillingOrderID: analysisOrder.ID, CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC()}
	if err := svc.repo.CreateVideoReplicationAnalysis(analysis); err != nil {
		t.Fatal(err)
	}

	run, err := svc.CreateVideoReplicationRun(user.ID, project.ID, CreateVideoReplicationRunRequest{VideoModelID: "lm-video-commerce", Segments: makeVRSegments(1)})
	if err != nil {
		t.Fatal(err)
	}
	segmentOrder := &model.BillingOrder{ID: "retry-segment-order", UserID: user.ID, TaskID: "retry-segment", IdempotencyKey: "retry-segment-idem", Scene: "video_replication", Capability: "video", BillingMode: "fixed_request", AmountMicrocredits: 1000, Status: model.BillingStatusReserved}
	if err := svc.repo.ReserveBillingOrder(segmentOrder); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	if err := db.Model(&model.VideoReplicationRun{}).Where("id = ?", run.Run.ID).Update("status", model.VideoReplicationStatusCanceled).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.VideoReplicationSegment{}).Where("id = ?", run.Segments[0].ID).Updates(map[string]any{
		"status": model.VideoReplicationStatusCanceled, "billing_order_id": segmentOrder.ID, "updated_at": now,
	}).Error; err != nil {
		t.Fatal(err)
	}

	svc.recoverVideoAnalysisLeases()
	for _, id := range []string{analysisOrder.ID, segmentOrder.ID} {
		order, err := svc.repo.BillingOrder(id)
		if err != nil {
			t.Fatal(err)
		}
		if order.Status != model.BillingStatusRefunded {
			t.Fatalf("retry did not refund %s: status=%s", id, order.Status)
		}
	}
}

func TestVideoReplicationAdminCancelReceiptsMatchPersistedTransitions(t *testing.T) {
	svc, db, admin, user := newVideoReplicationTestService(t)
	analysisOrder := &model.BillingOrder{ID: "admin-analysis-refunded", UserID: user.ID, TaskID: "admin-analysis", IdempotencyKey: "admin-analysis-idem", Scene: "video_replication_analysis", Capability: "video", Status: model.BillingStatusRefunded}
	if err := db.Create(analysisOrder).Error; err != nil {
		t.Fatal(err)
	}
	analysis := &model.VideoReplicationAnalysis{ID: "admin-analysis", ProjectID: "admin-analysis-project", UserID: user.ID, Status: model.VideoReplicationStatusQueued, BillingOrderID: analysisOrder.ID, CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC()}
	if err := db.Create(analysis).Error; err != nil {
		t.Fatal(err)
	}
	analysisReceipt, err := svc.AdminCancelVideoAgentTask(t.Context(), admin, "analysis", analysis.ID)
	if err != nil {
		t.Fatal(err)
	}
	if analysisReceipt.TerminatedCount != 1 || analysisReceipt.RefundedOrderCount != 1 || analysisReceipt.CancelFailedCount != 0 {
		t.Fatalf("analysis receipt = %+v", analysisReceipt)
	}

	project, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "admin run cancel", SourceDurationMs: 5000})
	if err != nil {
		t.Fatal(err)
	}
	run, err := svc.CreateVideoReplicationRun(user.ID, project.ID, CreateVideoReplicationRunRequest{VideoModelID: "lm-video-commerce", Segments: makeVRSegments(1)})
	if err != nil {
		t.Fatal(err)
	}
	runReceipt, err := svc.AdminCancelVideoAgentTask(t.Context(), admin, "run", run.Run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if runReceipt.TerminatedCount != 1 || runReceipt.CancelPendingCount != 0 {
		t.Fatalf("run receipt = %+v", runReceipt)
	}

	clipProject := &model.ShopClipProject{ID: "admin-clip-project", UserID: user.ID, Title: "clip receipt", Status: "running", CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC()}
	if err := db.Create(clipProject).Error; err != nil {
		t.Fatal(err)
	}
	activeOrder := &model.BillingOrder{ID: "admin-clip-uncertain", UserID: user.ID, TaskID: "admin-clip", IdempotencyKey: "admin-clip-idem", Scene: "shop_clip", Capability: "video", Status: model.BillingStatusUncertain}
	if err := db.Create(activeOrder).Error; err != nil {
		t.Fatal(err)
	}
	activeClip := &model.ShopClipAttempt{ID: "admin-clip", ProjectID: clipProject.ID, UserID: user.ID, Status: model.ShopClipAttemptStatusRunning, CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC()}
	if err := db.Create(activeClip).Error; err != nil {
		t.Fatal(err)
	}
	clipReceipt, err := svc.AdminCancelVideoAgentTask(t.Context(), admin, "clip", activeClip.ID)
	if err != nil {
		t.Fatal(err)
	}
	if clipReceipt.TerminatedCount != 1 || clipReceipt.UncertainOrderCount != 1 || clipReceipt.CancelFailedCount != 0 {
		t.Fatalf("active clip receipt = %+v", clipReceipt)
	}

	terminalProject := &model.ShopClipProject{ID: "admin-terminal-project", UserID: user.ID, Title: "terminal clip receipt", Status: "completed", CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC()}
	if err := db.Create(terminalProject).Error; err != nil {
		t.Fatal(err)
	}
	terminalOrder := &model.BillingOrder{ID: "admin-terminal-refunded", UserID: user.ID, TaskID: "admin-terminal-clip", IdempotencyKey: "admin-terminal-clip-idem", Scene: "shop_clip", Capability: "video", Status: model.BillingStatusRefunded}
	if err := db.Create(terminalOrder).Error; err != nil {
		t.Fatal(err)
	}
	terminalClip := &model.ShopClipAttempt{ID: "admin-terminal-clip", ProjectID: terminalProject.ID, UserID: user.ID, Status: model.ShopClipAttemptStatusSucceeded, CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC()}
	if err := db.Create(terminalClip).Error; err != nil {
		t.Fatal(err)
	}
	terminalReceipt, err := svc.AdminCancelVideoAgentTask(t.Context(), admin, "clip", terminalClip.ID)
	if err != nil {
		t.Fatal(err)
	}
	if terminalReceipt.TerminatedCount != 0 || terminalReceipt.RefundedOrderCount != 1 {
		t.Fatalf("terminal clip receipt claimed a transition that did not happen: %+v", terminalReceipt)
	}
}

func TestVideoReplicationSettingsPreserveExplicitlyDisabledSwitches(t *testing.T) {
	svc, _, admin, _ := newVideoReplicationTestService(t)
	settings := svc.loadVideoAgentSettings()
	settings.MaxConcurrentRunsPerUser = 0
	settings.LinkParsingEnabled = false
	settings.OCREnabled = false
	settings.VoiceCloningEnabled = false
	settings.ComparisonExportEnabled = false
	if _, err := svc.AdminUpdateVideoAgentSettings(admin, settings); err != nil {
		t.Fatal(err)
	}
	saved := svc.loadVideoAgentSettings()
	if saved.MaxConcurrentRunsPerUser < 1 || saved.LinkParsingEnabled || saved.OCREnabled || saved.VoiceCloningEnabled || saved.ComparisonExportEnabled {
		t.Fatalf("settings update changed explicit false switches or kept an invalid concurrency bound: %+v", saved)
	}
}
