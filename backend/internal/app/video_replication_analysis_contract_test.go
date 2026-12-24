package app

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func TestVideoReplicationAnalysisTimeout(t *testing.T) {
	t.Setenv("TEXT_TIMEOUT_MS", "")
	if got := videoReplicationAnalysisConfig().TextTimeout; got < 180*time.Second {
		t.Fatalf("default analysis timeout = %v", got)
	}
	if got := ecommerceConfig().TextTimeout; got != time.Minute {
		t.Fatalf("ordinary commerce timeout changed to %v", got)
	}
	for raw, want := range map[string]time.Duration{"25000": 25 * time.Second, "240000": 4 * time.Minute} {
		t.Setenv("TEXT_TIMEOUT_MS", raw)
		if got := videoReplicationAnalysisConfig().TextTimeout; got != want {
			t.Fatalf("explicit timeout %s: got %v, want %v", raw, got, want)
		}
	}
}

func TestVideoReplicationAnalysisLeaseCoversLongInference(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		db := newSQLiteTestDB(t)
		if err := db.AutoMigrate(&model.VideoReplicationAnalysis{}); err != nil {
			t.Fatal(err)
		}
		s := &Service{repo: repository.New(db)}
		row := &model.VideoReplicationAnalysis{ID: "analysis", UserID: "user", LeaseOwner: "worker", Status: model.VideoReplicationStatusQueued,
			LeaseExpiresAt: ptr(time.Now().UTC().Add(VideoReplicationAnalysisLeaseDuration))}
		if err := s.repo.CreateVideoReplicationAnalysis(row); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		go s.renewVideoAnalysisLease(ctx, row.ID, row.LeaseOwner)
		for _, status := range []string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning} {
			if err := db.Model(row).Update("status", status).Error; err != nil {
				t.Fatal(err)
			}
			for range 4 {
				time.Sleep(55 * time.Second)
				if expired, err := s.repo.ExpireOrphanedVideoReplicationAnalyses(time.Now().UTC()); err != nil || len(expired) != 0 {
					t.Fatalf("live %s analysis expired: %+v, err=%v", status, expired, err)
				}
			}
		}
		cancel()
		synctest.Wait()
		time.Sleep(VideoReplicationAnalysisLeaseDuration + time.Second)
		if expired, err := s.repo.ExpireOrphanedVideoReplicationAnalyses(time.Now().UTC()); err != nil || len(expired) != 1 {
			t.Fatalf("stopped worker retained lease: %+v, err=%v", expired, err)
		}
	})
}

func TestExecuteVideoReplicationAnalysisRenewsWhileQueuedAndJoinsHeartbeat(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		db := newSQLiteTestDB(t)
		if err := db.AutoMigrate(&model.VideoReplicationAnalysis{}); err != nil {
			t.Fatal(err)
		}
		s := &Service{repo: repository.New(db)}
		s.initCommerceServices()
		for range cap(s.commerce.videoAnalysisSem) {
			s.commerce.videoAnalysisSem <- struct{}{}
		}
		row := &model.VideoReplicationAnalysis{
			ID: "analysis-waiting", UserID: "user", LeaseOwner: "worker", Status: model.VideoReplicationStatusQueued,
			LeaseExpiresAt: ptr(time.Now().UTC().Add(VideoReplicationAnalysisLeaseDuration)),
		}
		if err := s.repo.CreateVideoReplicationAnalysis(row); err != nil {
			t.Fatal(err)
		}
		// Pause the fifth heartbeat after releasing the SQLite connection so
		// cancellation can finish its own DB update independently of the join.
		blocked := make(chan context.Context, 1)
		resume := make(chan struct{})
		var ticks atomic.Int32
		if err := db.Callback().Update().After("gorm:commit_or_rollback_transaction").Register("test:hold_heartbeat", func(tx *gorm.DB) {
			updates, _ := tx.Statement.Dest.(map[string]any)
			if updates["lease_expires_at"] != nil && ticks.Add(1) == 5 {
				blocked <- tx.Statement.Context
				<-resume
			}
		}); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		done := make(chan error, 1)
		go func() {
			done <- s.executeVideoReplicationAnalysis(ctx, row.ID, row.LeaseOwner,
				&model.VideoReplicationProject{ID: "project", SourceDurationMs: 8000}, StartVideoReplicationAnalysisRequest{})
		}()
		synctest.Wait()
		for range 4 {
			time.Sleep(VideoReplicationAnalysisRenewInterval)
			synctest.Wait()
			current, err := s.repo.VideoReplicationAnalysisByID(row.ID)
			if err != nil {
				t.Fatal(err)
			}
			if current.Status != model.VideoReplicationStatusQueued || current.LeaseExpiresAt == nil || !current.LeaseExpiresAt.After(time.Now().UTC().Add(VideoReplicationAnalysisLeaseDuration-time.Second)) {
				t.Fatalf("analysis lost its lease while waiting for a slot: status=%s expires=%v now=%v", current.Status, current.LeaseExpiresAt, time.Now().UTC())
			}
		}
		time.Sleep(VideoReplicationAnalysisRenewInterval)
		synctest.Wait()
		select {
		case tickCtx := <-blocked:
			deadline, ok := tickCtx.Deadline()
			if !ok || time.Until(deadline) != 5*time.Second {
				t.Errorf("renewal DB deadline = %v", deadline)
			}
			cancel()
			synctest.Wait()
			if tickCtx.Err() != context.Canceled || len(done) != 0 {
				t.Errorf("expected canceled DB context and waiting entrypoint, got %v, returned=%v", tickCtx.Err(), len(done) != 0)
			}
		default:
			t.Error("expected a pending lease renewal")
			cancel()
		}
		close(resume)
		synctest.Wait()
		select {
		case err := <-done:
			if err != context.Canceled {
				t.Fatalf("execute error = %v, want context cancellation", err)
			}
		case <-time.After(time.Second):
			t.Fatal("execute did not return after cancellation")
		}
		current, err := s.repo.VideoReplicationAnalysisByID(row.ID)
		if err != nil || current.Status != model.VideoReplicationStatusCanceled || current.LeaseExpiresAt != nil {
			t.Fatalf("analysis cancellation state = %+v, err=%v", current, err)
		}
		// The entrypoint only returns after the renewal goroutine has observed
		// cancellation; advancing another tick must not extend any lease.
		time.Sleep(VideoReplicationAnalysisRenewInterval * 2)
		synctest.Wait()
		current, err = s.repo.VideoReplicationAnalysisByID(row.ID)
		if err != nil || current.Status != model.VideoReplicationStatusCanceled || current.LeaseExpiresAt != nil || ticks.Load() != 5 {
			t.Fatalf("analysis changed after execute returned: %+v, ticks=%d, err=%v", current, ticks.Load(), err)
		}
	})
}

func TestVideoReplicationAnalysisUsesInjectedModelOutput(t *testing.T) {
	svc, _, _, user := newVideoReplicationTestService(t)
	project, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "model analysis", SourceResourceID: videoTestResource(t, svc, user.ID, 8), SourceDurationMs: 8000, ProductName: "coffee"})
	if err != nil {
		t.Fatal(err)
	}
	var called atomic.Bool
	svc.videoReplicationAnalysisRunner = func(_ context.Context, userID, modelID, system, prompt string, images []string, out any) error {
		called.Store(true)
		if userID != user.ID || modelID != "selected-analysis-model" || len(images) != 6 || system == "" || prompt == "" {
			t.Errorf("analysis model call missing context: user=%q system=%q prompt=%q", userID, system, prompt)
		}
		return json.Unmarshal([]byte(`{"segments":[{"index":0,"startMs":0,"endMs":4000,"shotType":"detail","cameraMove":"push","action":"pour","scriptText":"fresh coffee","prompt":"A close-up of coffee pouring","sellingPoint":"aroma"},{"index":1,"startMs":4000,"endMs":8000,"shotType":"hero","cameraMove":"orbit","action":"show package","scriptText":"rich aroma","prompt":"Show the coffee package clearly","sellingPoint":"quality"}]}`), out)
	}
	analysis, err := svc.StartVideoReplicationAnalysis(context.Background(), user.ID, project.ID, StartVideoReplicationAnalysisRequest{ModelID: "selected-analysis-model"})
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		current, loadErr := svc.repo.VideoReplicationAnalysisForUser(user.ID, analysis.ID)
		if loadErr != nil {
			t.Fatal(loadErr)
		}
		if current.Status == model.VideoReplicationStatusSucceeded {
			if !called.Load() {
				t.Fatal("analysis model runner was not called")
			}
			var result struct {
				Segments []struct {
					Prompt       string `json:"prompt"`
					SellingPoint string `json:"sellingPoint"`
				} `json:"suggestedSegments"`
			}
			if err := json.Unmarshal([]byte(current.ResultJSON), &result); err != nil {
				t.Fatal(err)
			}
			if len(result.Segments) != 2 || result.Segments[0].Prompt != "A close-up of coffee pouring" || result.Segments[1].SellingPoint != "quality" {
				t.Fatalf("analysis result did not preserve model output: %+v", result.Segments)
			}
			return
		}
		if current.Status == model.VideoReplicationStatusFailed {
			t.Fatalf("analysis failed: %s %s", current.ErrorCode, current.ErrorMessage)
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("analysis did not finish before timeout")
}
