package app

import (
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestCommerceExecutionSyncMirrorsTaskTerminalState(t *testing.T) {
	svc, db := setupShopTestService(t)
	exec := &model.EcommerceExecution{
		ID: "commerce-exec-sync", UserID: "user", ProjectID: "detail-project", TaskID: "task-sync",
		SourceModule: "shop_detail", Status: model.EcommerceExecutionStatusQueued,
	}
	if err := db.Create(exec).Error; err != nil {
		t.Fatal(err)
	}
	started := time.Now().UTC().Add(-time.Minute)
	task := &model.Task{
		ID: "task-sync", UserID: "user", ProjectID: "detail-project", Type: "image", Status: model.TaskStatusRunning,
		StartedAt: &started,
	}
	if err := db.Create(task).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.syncCommerceExecutionFromTask(task); err != nil {
		t.Fatalf("running sync: %v", err)
	}
	var stored model.EcommerceExecution
	if err := db.First(&stored, "id = ?", exec.ID).Error; err != nil {
		t.Fatal(err)
	}
	if stored.Status != model.EcommerceExecutionStatusRunning || stored.FinishedAt != nil {
		t.Fatalf("running execution = %+v", stored)
	}

	completed := time.Now().UTC()
	task.Status = model.TaskStatusSucceeded
	task.ResultJSON = `{"images":[{"resourceId":"resource-succeeded"}]}`
	task.CompletedAt = &completed
	if err := svc.syncCommerceExecutionFromTask(task); err != nil {
		t.Fatalf("success sync: %v", err)
	}
	if err := db.First(&stored, "id = ?", exec.ID).Error; err != nil {
		t.Fatal(err)
	}
	if stored.Status != model.EcommerceExecutionStatusSucceeded || stored.ResourceID != "resource-succeeded" || stored.FinishedAt == nil {
		t.Fatalf("succeeded execution = %+v", stored)
	}

	task.Status = model.TaskStatusRunning
	task.CompletedAt = nil
	if err := svc.syncCommerceExecutionFromTask(task); err != nil {
		t.Fatalf("late running sync: %v", err)
	}
	if err := db.First(&stored, "id = ?", exec.ID).Error; err != nil {
		t.Fatal(err)
	}
	if stored.Status != model.EcommerceExecutionStatusSucceeded || stored.ResourceID != "resource-succeeded" {
		t.Fatalf("late running reopened execution = %+v", stored)
	}
}

func TestCommerceExecutionSyncMapsTaskFailureAndCancellation(t *testing.T) {
	svc, db := setupShopTestService(t)
	for _, item := range []struct {
		id     string
		taskID string
		status model.TaskStatus
		err    string
		want   string
		code   string
	}{
		{id: "commerce-exec-failed", taskID: "task-failed", status: model.TaskStatusFailed, err: "上游失败", want: model.EcommerceExecutionStatusFailed, code: "task_failed"},
		{id: "commerce-exec-canceled", taskID: "task-canceled", status: model.TaskStatusCancelled, err: "", want: model.EcommerceExecutionStatusCanceled, code: "canceled"},
	} {
		exec := &model.EcommerceExecution{ID: item.id, UserID: "user", TaskID: item.taskID, SourceModule: "shop_image", Status: model.EcommerceExecutionStatusRunning}
		if err := db.Create(exec).Error; err != nil {
			t.Fatal(err)
		}
		completed := time.Now().UTC()
		task := &model.Task{ID: item.taskID, UserID: "user", Type: "image", Status: item.status, Error: item.err, CompletedAt: &completed}
		if err := db.Create(task).Error; err != nil {
			t.Fatal(err)
		}
		if err := svc.syncCommerceExecutionFromTask(task); err != nil {
			t.Fatalf("%s sync: %v", item.want, err)
		}
		var stored model.EcommerceExecution
		if err := db.First(&stored, "id = ?", item.id).Error; err != nil {
			t.Fatal(err)
		}
		if stored.Status != item.want || stored.ErrorCode != item.code || stored.FinishedAt == nil {
			t.Fatalf("%s execution = %+v", item.want, stored)
		}
	}
}
