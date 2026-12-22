package app

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestCommerceRuntimeConcurrencyEnvClamp(t *testing.T) {
	t.Setenv("CANVAS_VIDEO_ANALYSIS_CONCURRENCY", "99")
	t.Setenv("CANVAS_CLIP_RENDER_CONCURRENCY", "0")
	svc := &Service{}
	svc.initCommerceServices()
	if got := cap(svc.commerce.videoAnalysisSem); got != 4 {
		t.Fatalf("videoAnalysisSem cap = %d, want 4", got)
	}
	if got := cap(svc.commerce.clipRenderSem); got != 1 {
		t.Fatalf("clipRenderSem cap = %d, want 1", got)
	}

	t.Setenv("CANVAS_VIDEO_ANALYSIS_CONCURRENCY", "")
	t.Setenv("CANVAS_CLIP_RENDER_CONCURRENCY", "invalid")
	svc2 := &Service{}
	svc2.initCommerceServices()
	if got := cap(svc2.commerce.videoAnalysisSem); got != 2 {
		t.Fatalf("default videoAnalysisSem cap = %d, want 2", got)
	}
	if got := cap(svc2.commerce.clipRenderSem); got != 2 {
		t.Fatalf("default clipRenderSem cap = %d, want 2", got)
	}
}

func TestCommerceDispatchRespectsActiveTaskLimit(t *testing.T) {
	s, db, _, _ := ecommerceCreationTestService(t)
	if err := db.AutoMigrate(
		&model.ShopBatchJob{},
		&model.ShopBatchItem{},
		&model.EcommerceExecution{},
		&model.VideoReplicationSegment{},
	); err != nil {
		t.Fatal(err)
	}
	seedCommerceAdmissionModels(t, db)

	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.EcommerceVideoEnabled = true
	features.ShopWorkflowsEnabled = true
	features.VideoReplicationEnabled = true
	features.ImageWorkbenchEnabled = false
	features.VideoWorkbenchEnabled = false
	features.CreditsEnabled = false
	saveAdmissionFeatures(t, s, features)

	// Explicitly confirm ActiveTaskLimit=5.
	policy, err := s.RuntimePolicy()
	if err != nil {
		t.Fatal(err)
	}
	if policy.Task.ActiveTaskLimit != 5 {
		t.Fatalf("expected default ActiveTaskLimit=5, got %d", policy.Task.ActiveTaskLimit)
	}

	// Pre-seed 1 running task so budget = min(max(5 - 1 - 1, 0), 3) = 3.
	if err := db.Create(&model.Task{
		ID:     "existing-running-1",
		UserID: "user",
		Type:   "canvas_image",
		Status: model.TaskStatusRunning,
		Prompt: "existing task",
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Seed 10 pending items across all three commerce queues.
	base := time.Now().Add(-10 * time.Minute)
	batchJob := model.ShopBatchJob{
		ID:               "batch-1",
		UserID:           "user",
		IdempotencyKey:   "batch-idem-1",
		Title:            "Batch 1",
		SourceType:       model.ShopBatchSourceImages,
		CommonConfigJSON: `{"channelId":"channel","model":"image-test","size":"1024x1024"}`,
		Status:           model.ShopBatchStatusRunning,
		TotalCount:       4,
	}
	if err := db.Create(&batchJob).Error; err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 4; i++ {
		if err := db.Create(&model.ShopBatchItem{
			ID:        fmt.Sprintf("batch-item-%d", i),
			BatchID:   batchJob.ID,
			UserID:    "user",
			RowIndex:  i,
			Prompt:    fmt.Sprintf("batch prompt %d", i),
			Status:    model.EcommerceExecutionStatusPending,
			CreatedAt: base.Add(time.Duration(i) * time.Second),
		}).Error; err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 3; i++ {
		if err := db.Create(&model.EcommerceExecution{
			ID:             fmt.Sprintf("exec-item-%d", i),
			UserID:         "user",
			Mode:           "image",
			Prompt:         fmt.Sprintf("exec prompt %d", i),
			ParamsJSON:     `{"config":{"channelId":"channel","model":"image-test","size":"1024x1024"}}`,
			IdempotencyKey: fmt.Sprintf("exec-idem-%d", i),
			Status:         model.EcommerceExecutionStatusPending,
			CreatedAt:      base.Add(time.Duration(10+i) * time.Second),
		}).Error; err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 3; i++ {
		if err := db.Create(&model.VideoReplicationSegment{
			ID:           fmt.Sprintf("seg-item-%d", i),
			RunID:        "run-1",
			ProjectID:    "proj-1",
			UserID:       "user",
			SegmentIndex: i,
			Version:      1,
			IsActive:     true,
			Prompt:       fmt.Sprintf("seg prompt %d", i),
			ParamsJSON:   `{"config":{"channelId":"channel","model":"video-test"}}`,
			Status:       model.VideoReplicationStatusPending,
			CreatedAt:    base.Add(time.Duration(20+i) * time.Second),
		}).Error; err != nil {
			t.Fatal(err)
		}
	}
	// Inactive historical version must not be dispatched.
	if err := db.Create(&model.VideoReplicationSegment{
		ID:           "seg-inactive",
		RunID:        "run-1",
		ProjectID:    "proj-1",
		UserID:       "user",
		SegmentIndex: 0,
		Version:      2,
		IsActive:     false,
		Prompt:       "stale inactive segment",
		ParamsJSON:   `{"config":{"channelId":"channel","model":"video-test"}}`,
		Status:       model.VideoReplicationStatusPending,
		CreatedAt:    base.Add(-time.Hour),
	}).Error; err != nil {
		t.Fatal(err)
	}

	dispatched := s.dispatchCommerceBatch(context.Background())
	if dispatched != 3 {
		t.Fatalf("first round dispatched = %d, want 3", dispatched)
	}

	active, err := s.repo.ActiveTaskCountForUser("user")
	if err != nil {
		t.Fatal(err)
	}
	if active != 4 {
		t.Fatalf("active tasks after round 1 = %d, want 4", active)
	}

	var queuedBatch []model.ShopBatchItem
	if err := db.Where("status = ?", model.EcommerceExecutionStatusQueued).Find(&queuedBatch).Error; err != nil {
		t.Fatal(err)
	}
	if len(queuedBatch) != 3 {
		t.Fatalf("queued batch items = %d, want 3", len(queuedBatch))
	}
	for _, item := range queuedBatch {
		if item.TaskID == "" {
			t.Fatalf("queued item %s missing task_id", item.ID)
		}
	}

	// Second round while 4 tasks are active: budget = 5 - 1 - 4 = 0.
	if got := s.dispatchCommerceBatch(context.Background()); got != 0 {
		t.Fatalf("second round dispatched = %d, want 0 when headroom exhausted", got)
	}

	// Inactive segment remains untouched.
	var inactive model.VideoReplicationSegment
	if err := db.First(&inactive, "id = ?", "seg-inactive").Error; err != nil {
		t.Fatal(err)
	}
	if inactive.Status != model.VideoReplicationStatusPending {
		t.Fatalf("inactive segment status = %s, want pending", inactive.Status)
	}

	// Drain stops any further claiming immediately even if headroom opens up.
	if err := db.Model(&model.Task{}).Where("user_id = ?", "user").Update("status", model.TaskStatusSucceeded).Error; err != nil {
		t.Fatal(err)
	}
	s.BeginCommerceDrain()
	if got := s.dispatchCommerceBatch(context.Background()); got != 0 {
		t.Fatalf("dispatched while draining = %d, want 0", got)
	}
}

func TestCommerceDispatchMarksInsufficientCreditsFailed(t *testing.T) {
	s, db, _, _ := ecommerceCreationTestService(t)
	if err := db.AutoMigrate(
		&model.ShopBatchJob{},
		&model.ShopBatchItem{},
		&model.EcommerceExecution{},
		&model.VideoReplicationSegment{},
		&model.CreditAccount{},
		&model.CreditLedgerEntry{},
		&model.BillingOrder{},
		&model.ChannelModelPriceTier{},
	); err != nil {
		t.Fatal(err)
	}
	seedCommerceAdmissionModels(t, db)
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-img").Updates(map[string]any{
		"unit_price_microcredits": 500_000,
	}).Error; err != nil {
		t.Fatal(err)
	}
	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.CreditsEnabled = true
	saveAdmissionFeatures(t, s, features)

	if err := db.Save(&model.CreditAccount{
		ID:                    model.PersonalCreditAccountID("user"),
		Kind:                  model.CreditAccountPersonal,
		UserID:                "user",
		AvailableMicrocredits: 100_000,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.EcommerceExecution{
		ID:             "exec-low-bal",
		UserID:         "user",
		Mode:           "image",
		Prompt:         "needs more credits",
		ParamsJSON:     `{"config":{"channelId":"channel","model":"image-test","size":"1024x1024"}}`,
		IdempotencyKey: "exec-low-bal-idem",
		Status:         model.EcommerceExecutionStatusPending,
	}).Error; err != nil {
		t.Fatal(err)
	}

	if got := s.dispatchCommerceBatch(context.Background()); got != 0 {
		t.Fatalf("dispatched = %d, want 0", got)
	}
	var updated model.EcommerceExecution
	if err := db.First(&updated, "id = ?", "exec-low-bal").Error; err != nil {
		t.Fatal(err)
	}
	if updated.Status != model.EcommerceExecutionStatusFailed {
		t.Fatalf("status = %s, want failed", updated.Status)
	}
	if updated.ErrorCode != "insufficient_credits" || !strings.Contains(updated.ErrorMessage, "积分不足") {
		t.Fatalf("error = (%s, %q), want insufficient_credits", updated.ErrorCode, updated.ErrorMessage)
	}
}

func TestCommerceBootstrapCleansOrphanedAnalysisAndRefunds(t *testing.T) {
	s, db, _, _ := ecommerceCreationTestService(t)
	if err := db.AutoMigrate(
		&model.VideoReplicationAnalysis{},
		&model.ShopClipAttempt{},
		&model.CreditAccount{},
		&model.CreditLedgerEntry{},
		&model.BillingOrder{},
	); err != nil {
		t.Fatal(err)
	}

	// Prepare temp root with stale caelum dirs and an unrelated dir to keep.
	tempRoot := t.TempDir()
	s.commerce.tempDir = tempRoot
	staleChrome := filepath.Join(tempRoot, "caelum-chromium-stale")
	staleClip := filepath.Join(tempRoot, "caelum-clip-stale")
	keepDir := filepath.Join(tempRoot, "unrelated-dir")
	for _, dir := range []string{staleChrome, staleClip, keepDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	// Seed reserved billing order and personal credit account.
	account := model.CreditAccount{
		ID:                    model.PersonalCreditAccountID("user"),
		Kind:                  model.CreditAccountPersonal,
		UserID:                "user",
		AvailableMicrocredits: 200_000,
		ReservedMicrocredits:  300_000,
	}
	if err := db.Save(&account).Error; err != nil {
		t.Fatal(err)
	}
	order := model.BillingOrder{
		ID:                         "order-orphan-1",
		UserID:                     "user",
		BillingAccountID:           account.ID,
		IdempotencyKey:             "vr-analysis-orphan-1",
		ChannelID:                  "channel",
		Model:                      "video-test",
		Capability:                 "video",
		Scene:                      "video_replication_analysis",
		BillingMode:                "fixed_request",
		AmountMicrocredits:         300_000,
		ReservedAmountMicrocredits: 300_000,
		Status:                     model.BillingStatusReserved,
	}
	if err := db.Create(&order).Error; err != nil {
		t.Fatal(err)
	}

	past := time.Now().Add(-5 * time.Minute)
	future := time.Now().Add(5 * time.Minute)
	if err := db.Create(&model.VideoReplicationAnalysis{
		ID:             "analysis-expired",
		ProjectID:      "proj-1",
		UserID:         "user",
		Status:         model.VideoReplicationStatusRunning,
		BillingOrderID: order.ID,
		LeaseOwner:     "dead-worker",
		LeaseExpiresAt: &past,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.VideoReplicationAnalysis{
		ID:             "analysis-live",
		ProjectID:      "proj-1",
		UserID:         "user",
		Status:         model.VideoReplicationStatusRunning,
		LeaseOwner:     "live-worker",
		LeaseExpiresAt: &future,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ShopClipAttempt{
		ID:             "clip-expired",
		ProjectID:      "clip-proj-1",
		UserID:         "user",
		Status:         model.ShopClipAttemptStatusRunning,
		LeaseOwner:     "dead-worker",
		LeaseExpiresAt: &past,
	}).Error; err != nil {
		t.Fatal(err)
	}

	if err := s.BootstrapCommerceRuntime(context.Background()); err != nil {
		t.Fatalf("BootstrapCommerceRuntime() error = %v", err)
	}

	if _, err := os.Stat(staleChrome); !os.IsNotExist(err) {
		t.Fatalf("stale chromium dir still exists: %v", err)
	}
	if _, err := os.Stat(staleClip); !os.IsNotExist(err) {
		t.Fatalf("stale clip dir still exists: %v", err)
	}
	if _, err := os.Stat(keepDir); err != nil {
		t.Fatalf("unrelated dir should remain: %v", err)
	}

	var expiredAnalysis model.VideoReplicationAnalysis
	if err := db.First(&expiredAnalysis, "id = ?", "analysis-expired").Error; err != nil {
		t.Fatal(err)
	}
	if expiredAnalysis.Status != model.VideoReplicationStatusFailed {
		t.Fatalf("expired analysis status = %s, want failed", expiredAnalysis.Status)
	}
	var liveAnalysis model.VideoReplicationAnalysis
	if err := db.First(&liveAnalysis, "id = ?", "analysis-live").Error; err != nil {
		t.Fatal(err)
	}
	if liveAnalysis.Status != model.VideoReplicationStatusRunning {
		t.Fatalf("live analysis status = %s, want running", liveAnalysis.Status)
	}

	var refundedOrder model.BillingOrder
	if err := db.First(&refundedOrder, "id = ?", order.ID).Error; err != nil {
		t.Fatal(err)
	}
	if refundedOrder.Status != model.BillingStatusRefunded {
		t.Fatalf("billing order status = %s, want refunded", refundedOrder.Status)
	}
	var updatedAccount model.CreditAccount
	if err := db.First(&updatedAccount, "id = ?", account.ID).Error; err != nil {
		t.Fatal(err)
	}
	if updatedAccount.AvailableMicrocredits != 500_000 || updatedAccount.ReservedMicrocredits != 0 {
		t.Fatalf("account = (avail=%d, reserved=%d), want (500000, 0)", updatedAccount.AvailableMicrocredits, updatedAccount.ReservedMicrocredits)
	}

	var expiredClip model.ShopClipAttempt
	if err := db.First(&expiredClip, "id = ?", "clip-expired").Error; err != nil {
		t.Fatal(err)
	}
	if expiredClip.Status != model.ShopClipAttemptStatusFailed {
		t.Fatalf("expired clip attempt status = %s, want failed", expiredClip.Status)
	}

	// Async health probe completes with CheckedAt timestamp.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if s.CommerceEnvHealth().CheckedAt != "" {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("async CommerceEnvHealth probe did not populate CheckedAt")
}

func TestCommerceDrainTimeoutKillsProcessGroup(t *testing.T) {
	svc := &Service{}
	svc.initCommerceServices()

	pgidCh := make(chan int, 1)
	childPidCh := make(chan int, 1)
	doneCh := make(chan error, 1)

	go func() {
		doneCh <- svc.runTrackedCommerceProcess(context.Background(), "hang-job", func(ctx context.Context) error {
			cmd := exec.Command("sh", "-c", "sleep 60 & echo $!; wait")
			prepareCommerceProcessGroup(cmd)
			stdout, err := cmd.StdoutPipe()
			if err != nil {
				return err
			}
			if err := cmd.Start(); err != nil {
				return err
			}
			pgid, err := syscall.Getpgid(cmd.Process.Pid)
			if err != nil {
				pgid = cmd.Process.Pid
			}
			pgidCh <- pgid
			scanner := bufio.NewScanner(stdout)
			if scanner.Scan() {
				if pid, parseErr := strconv.Atoi(strings.TrimSpace(scanner.Text())); parseErr == nil {
					childPidCh <- pid
				}
			}
			return waitCommerceCommand(ctx, cmd)
		})
	}()

	var pgid, childPid int
	select {
	case pgid = <-pgidCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for subprocess pgid")
	}
	select {
	case childPid = <-childPidCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for grandchild pid")
	}

	start := time.Now()
	stopCtx, stopCancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer stopCancel()
	stopErr := svc.StopWorker(stopCtx)
	elapsed := time.Since(start)
	if !errors.Is(stopErr, context.DeadlineExceeded) {
		t.Fatalf("StopWorker() error = %v, want context.DeadlineExceeded", stopErr)
	}
	if elapsed > 3*time.Second {
		t.Fatalf("StopWorker() took %v, expected prompt drain timeout kill", elapsed)
	}

	// Verify tracked goroutine exited cleanly after SIGKILL.
	select {
	case <-doneCh:
	case <-time.After(2 * time.Second):
		t.Fatal("tracked commerce process goroutine did not exit after drain kill")
	}

	// Verify both the process group and grandchild process are gone.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		groupErr := syscall.Kill(-pgid, 0)
		childErr := syscall.Kill(childPid, 0)
		if errors.Is(groupErr, syscall.ESRCH) && errors.Is(childErr, syscall.ESRCH) {
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("process group %d or grandchild %d still alive after drain kill", pgid, childPid)
}
