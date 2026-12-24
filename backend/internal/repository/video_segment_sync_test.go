package repository

import (
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestVideoSegmentSyncPostgres(t *testing.T) {
	db := newBillingTerminalDB(t, "postgres")
	if err := db.AutoMigrate(&model.Task{}, &model.VideoReplicationRun{}, &model.VideoReplicationSegment{}, &model.VideoReplicationRunEvent{}, &model.EcommerceExecution{}); err != nil {
		t.Fatal(err)
	}
	r := New(db)
	task := model.Task{ID: "video", UserID: "owner", Status: model.TaskStatusFailed}
	run := model.VideoReplicationRun{ID: "run", UserID: task.UserID, Status: "failed"}
	seg := model.VideoReplicationSegment{ID: "seg", UserID: task.UserID, RunID: run.ID, TaskID: task.ID, IsActive: true, Status: "running"}
	for _, row := range []any{&task, &run, &seg, &model.EcommerceExecution{ID: "exec", UserID: task.UserID, TaskID: task.ID, Status: "failed"}} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	tx := db.Begin()
	defer tx.Rollback()
	if err := tx.Model(&task).Update("status", model.TaskStatusSucceeded).Error; err != nil {
		t.Fatal(err)
	}
	stale := seg
	stale.Status = "failed"
	type result struct {
		applied bool
		err     error
	}
	results := make(chan result, 2)
	syncSegment := func(snapshot model.VideoReplicationSegment, previous string) {
		applied, err := r.SyncVideoSegment(snapshot, previous)
		results <- result{applied, err}
	}
	var ownerPID int
	if err := tx.Raw(`SELECT pg_backend_pid()`).Scan(&ownerPID).Error; err != nil {
		t.Fatal(err)
	}
	go syncSegment(stale, "running")
	// Commit only once PostgreSQL confirms a second connection is waiting on
	// this transaction. Merely starting the goroutine does not prove contention.
	deadline := time.Now().Add(5 * time.Second)
	for {
		var blocked bool
		if err := db.Raw(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
			WHERE ? = ANY(pg_blocking_pids(pid)))`, ownerPID).Scan(&blocked).Error; err != nil {
			t.Fatal(err)
		}
		if blocked {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("stale segment write did not wait for the recovery transaction")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := tx.Commit().Error; err != nil {
		t.Fatal(err)
	}
	if got := <-results; got.err != nil || got.applied {
		t.Fatalf("stale failure after recovery: %+v", got)
	}
	if runs, err := r.VideoRunsNeedingMediaSync("", 10); err != nil || len(runs) != 1 || runs[0].ID != run.ID {
		t.Fatalf("missed segment: %+v, %v", runs, err)
	}
	if tasks, err := r.EcommerceTasksNeedingMediaSync("", 10); err != nil || len(tasks) != 1 || tasks[0].ID != task.ID {
		t.Fatalf("missed execution: %+v, %v", tasks, err)
	}
	if err := db.Model(&seg).Updates(map[string]any{"status": "succeeded", "output_resource_id": nil}).Error; err != nil {
		t.Fatal(err)
	}
	seg.Status, seg.OutputResourceID = "succeeded", "resource"
	go syncSegment(seg, "succeeded")
	go syncSegment(seg, "succeeded")
	a, b := <-results, <-results
	if a.err != nil || b.err != nil || a.applied == b.applied {
		t.Fatalf("expected a single successful backfill: %+v, %+v", a, b)
	}
	if runs, err := r.VideoRunsNeedingMediaSync("", 10); err != nil || len(runs) != 1 {
		t.Fatalf("missed aggregate: %+v, %v", runs, err)
	}
	if _, err := r.RecomputeVideoReplicationRun(run.ID, time.Now()); err != nil {
		t.Fatal(err)
	}
	if events, err := r.ListVideoReplicationRunEventsAfter(run.ID, 0, 10); err != nil || len(events) != 2 || events[0].EventType != "segment.succeeded" || events[1].EventType != "run.succeeded" {
		t.Fatalf("events: %+v, %v", events, err)
	}
}
