package app

import (
	"context"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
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
	firstRunningUpdatedAt := stored.UpdatedAt
	if changed, err := svc.repo.SyncEcommerceExecutionFromTask(task.UserID, task.ID, model.EcommerceExecutionStatusRunning, "", "", "", nil); err != nil || changed {
		t.Fatalf("unchanged running sync changed=%v err=%v", changed, err)
	}
	if err := db.First(&stored, "id = ?", exec.ID).Error; err != nil {
		t.Fatal(err)
	}
	if !stored.UpdatedAt.Equal(firstRunningUpdatedAt) {
		t.Fatalf("unchanged running sync changed UpdatedAt: before=%v after=%v", firstRunningUpdatedAt, stored.UpdatedAt)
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

func TestCommerceExecutionSyncAfterLateBinding(t *testing.T) {
	for _, want := range []string{model.EcommerceExecutionStatusRunning, model.EcommerceExecutionStatusSucceeded} {
		t.Run(want, func(t *testing.T) {
			svc, db := setupShopTestService(t)
			exec := &model.EcommerceExecution{ID: "late-exec", UserID: "user", SourceModule: "shop_image", Status: model.EcommerceExecutionStatusQueued}
			task := &model.Task{ID: "early-task", UserID: exec.UserID, Type: "image", Status: model.TaskStatusQueued}
			if err := db.Create(exec).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Create(task).Error; err != nil {
				t.Fatal(err)
			}
			claimed, err := svc.repo.ClaimNextTask("early-worker", time.Minute)
			if err != nil || claimed == nil || claimed.ID != task.ID || claimed.Status != model.TaskStatusRunning {
				t.Fatalf("claim: task=%+v err=%v", claimed, err)
			}
			if want == model.EcommerceExecutionStatusSucceeded {
				completed := time.Now().UTC()
				claimed.Status = model.TaskStatusSucceeded
				claimed.ResultJSON = `{"images":[{"resourceId":"early-result"}]}`
				claimed.CompletedAt = &completed
				if err := db.Save(claimed).Error; err != nil {
					t.Fatal(err)
				}
			}
			if err := svc.syncCommerceExecutionFromTask(claimed); err != nil {
				t.Fatal(err)
			}
			item := &repository.CommercePendingItem{Kind: repository.CommercePendingEcommerceExec, ID: exec.ID, UserID: exec.UserID}
			if err := svc.repo.BindCommercePendingTask(item, task.ID, task.BillingOrderID); err != nil {
				t.Fatal(err)
			}
			if err := svc.syncCommerceExecutionByTaskID(task.ID); err != nil {
				t.Fatal(err)
			}
			stored, err := svc.repo.EcommerceExecutionByID(exec.UserID, exec.ID)
			if err != nil {
				t.Fatal(err)
			}
			if stored.TaskID != task.ID || stored.Status != want {
				t.Fatalf("execution after binding = %+v, want %s", stored, want)
			}
			if want == model.EcommerceExecutionStatusSucceeded && (stored.ResourceID != "early-result" || stored.FinishedAt == nil || !stored.FinishedAt.Equal(*claimed.CompletedAt)) {
				t.Fatalf("missing task result or completion time: %+v", stored)
			}
		})
	}
}

func TestCommerceExecutionSyncWorkerClaimAndReadConsistency(t *testing.T) {
	svc, db := setupShopTestService(t)
	svc.activeCancels = make(map[string]context.CancelFunc)
	exec := &model.EcommerceExecution{
		ID: "commerce-exec-claim", UserID: "user", ProjectID: "detail-project", TaskID: "task-claim",
		SourceModule: "shop_image", Status: model.EcommerceExecutionStatusQueued,
	}
	task := &model.Task{ID: "task-claim", UserID: "user", ProjectID: "detail-project", Type: "image", Status: model.TaskStatusQueued}
	if err := db.Create(exec).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(task).Error; err != nil {
		t.Fatal(err)
	}
	claimed, err := svc.repo.ClaimNextTask("worker-claim", time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if claimed == nil || claimed.Status != model.TaskStatusRunning {
		t.Fatalf("claimed task = %+v", claimed)
	}
	if err := db.Model(&model.Task{}).Where("id = ?", task.ID).Updates(map[string]any{
		"status": model.TaskStatusCancelled, "error": "test cancellation",
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.taskWorker().processClaimedTask(claimed, nil); err != nil {
		t.Fatalf("worker claim processing: %v", err)
	}
	var stored model.EcommerceExecution
	if err := db.First(&stored, "id = ?", exec.ID).Error; err != nil {
		t.Fatal(err)
	}
	if stored.Status != model.EcommerceExecutionStatusRunning {
		t.Fatalf("claimed execution = %+v", stored)
	}

	queryExec := &model.EcommerceExecution{ID: "commerce-exec-query", UserID: "user", TaskID: "task-query", SourceModule: "shop_image", Status: model.EcommerceExecutionStatusQueued}
	queryTask := &model.Task{ID: "task-query", UserID: "user", Type: "image", Status: model.TaskStatusRunning}
	if err := db.Create(queryExec).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(queryTask).Error; err != nil {
		t.Fatal(err)
	}
	page, err := svc.ShopImageRecords("user", "", 1, 24)
	if err != nil {
		t.Fatalf("running query reconciliation: %v", err)
	}
	if len(page.Records) != 2 || page.Records[0].ID != queryExec.ID {
		t.Fatalf("unexpected records: %+v", page.Records)
	}
	queryRows := page.Records
	var queried model.EcommerceExecution
	if err := db.First(&queried, "id = ?", queryExec.ID).Error; err != nil {
		t.Fatal(err)
	}
	if queryRows[0].Status != model.EcommerceExecutionStatusRunning || !queryRows[0].UpdatedAt.Equal(queried.UpdatedAt) {
		t.Fatalf("running query returned stale state: result=%+v stored=%+v", queryRows[0], queried)
	}

	terminalUpdatedAt := time.Now().UTC().Add(-time.Hour)
	if err := db.Model(&model.EcommerceExecution{}).Where("id = ?", exec.ID).Updates(map[string]any{
		"status": model.EcommerceExecutionStatusSucceeded, "resource_id": "resource-final", "updated_at": terminalUpdatedAt,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.First(&stored, "id = ?", exec.ID).Error; err != nil {
		t.Fatal(err)
	}
	beforeRead := stored.UpdatedAt
	rows := []model.EcommerceExecution{stored}
	if err := svc.syncShopImageExecutionRows("user", rows); err != nil {
		t.Fatalf("read reconciliation: %v", err)
	}
	if rows[0].Status != model.EcommerceExecutionStatusSucceeded || rows[0].ResourceID != "resource-final" || !rows[0].UpdatedAt.Equal(beforeRead) {
		t.Fatalf("read reopened or rewrote terminal row: %+v before=%v", rows[0], beforeRead)
	}
	if err := db.First(&stored, "id = ?", exec.ID).Error; err != nil {
		t.Fatal(err)
	}
	if !stored.UpdatedAt.Equal(beforeRead) {
		t.Fatalf("read changed durable UpdatedAt: before=%v after=%v", beforeRead, stored.UpdatedAt)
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
