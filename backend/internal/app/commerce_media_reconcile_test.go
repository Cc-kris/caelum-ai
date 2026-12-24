package app

import (
	"fmt"
	"testing"

	"yingce/backend/internal/model"
)

func TestCommerceMediaReconcileCursorSkipsUnrepairablePage(t *testing.T) {
	s, db, _, user := newVideoReplicationTestService(t)
	for i := range 51 {
		id := fmt.Sprintf("task-%02d", i)
		result := `{}`
		if i == 50 {
			result = `{"video":{"resourceId":"last"}}`
		}
		for _, row := range []any{
			&model.Task{ID: id, UserID: user.ID, Type: "canvas_video", Status: model.TaskStatusSucceeded, ResultJSON: result},
			&model.EcommerceExecution{ID: id, UserID: user.ID, TaskID: id, Status: "failed"},
		} {
			if err := db.Create(row).Error; err != nil {
				t.Fatal(err)
			}
		}
	}
	var cursor commerceMediaSyncCursor
	s.reconcileCommerceMedia(t.Context(), &cursor)
	if cursor.taskID != "task-49" {
		t.Fatalf("cursor stopped at %q", cursor.taskID)
	}
	s.reconcileCommerceMedia(t.Context(), &cursor)
	if row, err := s.repo.EcommerceExecutionByID(user.ID, "task-50"); err != nil || row.ResourceID != "last" || cursor.taskID != "" {
		t.Fatalf("last execution: %+v, cursor=%+v, %v", row, cursor, err)
	}
	if err := db.Model(&model.Task{}).Where("id = ?", "task-00").Update("result_json", `{"video":{"resourceId":"first"}}`).Error; err != nil {
		t.Fatal(err)
	}
	s.reconcileCommerceMedia(t.Context(), &cursor)
	if row, err := s.repo.EcommerceExecutionByID(user.ID, "task-00"); err != nil || row.ResourceID != "first" {
		t.Fatalf("first execution not retried: %+v, %v", row, err)
	}
}

func TestCommerceMediaReconcileMissedTerminalAndRunEventFailure(t *testing.T) {
	s, db, other, user := newVideoReplicationTestService(t)
	run := model.VideoReplicationRun{ID: "missed", UserID: user.ID, Status: "failed", FailedCount: 1}
	if err := db.Create(&run).Error; err != nil {
		t.Fatal(err)
	}
	for i, status := range []string{"pending", "queued", "running", "failed", "succeeded"} {
		for _, row := range []any{
			&model.Task{ID: status, UserID: user.ID, Type: "canvas_video", Status: model.TaskStatusSucceeded, ResultJSON: `{"video":{"resourceId":"restored"}}`},
			&model.VideoReplicationSegment{ID: status, RunID: run.ID, UserID: user.ID, TaskID: status, SegmentIndex: i, IsActive: true, Status: status},
			&model.EcommerceExecution{ID: status, UserID: user.ID, TaskID: status, Status: status},
		} {
			if err := db.Create(row).Error; err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, row := range []any{
		&model.VideoReplicationSegment{ID: "old", RunID: run.ID, Version: 2, UserID: user.ID, Status: "failed"},
		&model.EcommerceExecution{ID: "other", UserID: other.ID, TaskID: "failed", Status: "failed"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	// Interrupt only the aggregate transaction after the individual segments commit.
	if err := db.Exec(`CREATE TRIGGER reject_run_event BEFORE INSERT ON video_replication_run_events
		WHEN NEW.event_type = 'run.succeeded' BEGIN SELECT RAISE(ABORT, 'temporary failure'); END`).Error; err != nil {
		t.Fatal(err)
	}
	var cursor commerceMediaSyncCursor
	s.reconcileCommerceMedia(t.Context(), &cursor)
	stored, events, err := s.VideoReplicationRunEventsAfter(user.ID, run.ID, 0, 10)
	if err != nil || stored.Status != "failed" || len(events) != 5 {
		t.Fatalf("expected committed segment events and rolled back run: %+v, %+v, %v", stored, events, err)
	}
	for i, status := range []string{"pending", "queued", "running", "failed", "succeeded"} {
		seg, err := s.repo.ActiveVideoReplicationSegment(run.ID, i)
		if err != nil || seg.Status != "succeeded" || seg.OutputResourceID != "restored" {
			t.Fatalf("segment %s: %+v, %v", status, seg, err)
		}
		exec, err := s.repo.EcommerceExecutionByID(user.ID, status)
		if err != nil || exec.Status != "succeeded" || exec.ResourceID != "restored" {
			t.Fatalf("execution %s: %+v, %v", status, exec, err)
		}
	}
	if exec, err := s.repo.EcommerceExecutionByID(other.ID, "other"); err != nil || exec.Status != "failed" {
		t.Fatalf("cross-user execution: %+v, %v", exec, err)
	}
	if err := db.Exec("DROP TRIGGER reject_run_event").Error; err != nil {
		t.Fatal(err)
	}
	s.reconcileCommerceMedia(t.Context(), &cursor)
	s.reconcileCommerceMedia(t.Context(), &cursor)
	stored, events, err = s.VideoReplicationRunEventsAfter(user.ID, run.ID, 0, 10)
	if err != nil || stored.Status != "succeeded" || stored.SucceededCount != 5 || stored.FailedCount != 0 || len(events) != 6 || events[5].EventType != "run.succeeded" {
		t.Fatalf("run did not converge exactly once: %+v, %+v, %v", stored, events, err)
	}
}

func TestCommerceMediaReconcileStaleActiveRun(t *testing.T) {
	s, db, _, user := newVideoReplicationTestService(t)
	run := model.VideoReplicationRun{ID: "stale-active", UserID: user.ID, Status: "failed", SegmentCount: 1}
	for _, row := range []any{
		&run,
		&model.Task{ID: "active-task", UserID: user.ID, Type: "canvas_video", Status: model.TaskStatusRunning},
		&model.VideoReplicationSegment{ID: "active-segment", RunID: run.ID, UserID: user.ID, TaskID: "active-task", IsActive: true, Status: "running"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	var cursor commerceMediaSyncCursor
	s.reconcileCommerceMedia(t.Context(), &cursor)
	stored, err := s.repo.VideoReplicationRunForUser(user.ID, run.ID)
	if err != nil || stored.Status != "running" {
		t.Fatalf("stale active run was not reconciled: %+v, %v", stored, err)
	}
}
