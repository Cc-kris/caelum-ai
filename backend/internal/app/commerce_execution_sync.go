package app

import (
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func commerceExecutionStateFromTask(task *model.Task) (string, string, string, string, *time.Time) {
	if task == nil {
		return "", "", "", "", nil
	}
	finishedAt := task.CompletedAt
	switch task.Status {
	case model.TaskStatusRunning:
		return model.EcommerceExecutionStatusRunning, "", "", "", nil
	case model.TaskStatusSucceeded:
		if finishedAt == nil {
			now := time.Now().UTC()
			finishedAt = &now
		}
		if capabilityFromTaskType(task.Type) == "video" {
			return model.EcommerceExecutionStatusSucceeded, extractTaskVideoResourceID(task.ResultJSON), "", "", finishedAt
		}
		return model.EcommerceExecutionStatusSucceeded, extractTaskImageResourceID(task.ResultJSON), "", "", finishedAt
	case model.TaskStatusFailed:
		message := strings.TrimSpace(task.Error)
		if message == "" {
			message = "任务执行失败"
		}
		code := "task_failed"
		if strings.Contains(message, "积分不足") {
			code = "insufficient_credits"
		}
		return model.EcommerceExecutionStatusFailed, "", code, message, finishedAt
	case model.TaskStatusCancelled:
		message := strings.TrimSpace(task.Error)
		if message == "" {
			message = "任务已取消"
		}
		return model.EcommerceExecutionStatusCanceled, "", "canceled", message, finishedAt
	default:
		return "", "", "", "", nil
	}
}

func (s *Service) syncCommerceExecutionFromTask(task *model.Task) error {
	if s == nil || s.repo == nil || task == nil || strings.TrimSpace(task.UserID) == "" || strings.TrimSpace(task.ID) == "" {
		return nil
	}
	status, resourceID, errorCode, errorMessage, finishedAt := commerceExecutionStateFromTask(task)
	if status == "" {
		return nil
	}
	_, err := s.repo.SyncEcommerceExecutionFromTask(task.UserID, task.ID, status, resourceID, errorCode, errorMessage, finishedAt)
	return err
}

// A worker can advance the task before BindCommercePendingTask links the execution.
// Re-read the durable state after binding instead of replaying CreateTask's snapshot.
func (s *Service) syncCommerceExecutionByTaskID(taskID string) error {
	taskID = strings.TrimSpace(taskID)
	if s == nil || s.repo == nil || taskID == "" {
		return nil
	}
	task, err := s.repo.Task(taskID)
	if err != nil {
		return err
	}
	return s.syncCommerceExecutionFromTask(task)
}

func (s *Service) syncShopImageExecutionRows(userID string, rows []model.EcommerceExecution) error {
	for i := range rows {
		row := &rows[i]
		if row.TaskID == "" || row.Status == model.EcommerceExecutionStatusCanceled ||
			(row.Status == model.EcommerceExecutionStatusSucceeded && row.ResourceID != "") {
			continue
		}
		task, err := s.repo.TaskForUser(userID, row.TaskID)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			continue
		}
		if err != nil {
			return err
		}
		status, resourceID, errorCode, errorMessage, finishedAt := commerceExecutionStateFromTask(task)
		if row.Status == model.EcommerceExecutionStatusFailed && (status != model.EcommerceExecutionStatusSucceeded || resourceID == "") {
			continue
		}
		if status == "" || (row.Status == status && resourceID == "") {
			continue
		}
		changed, err := s.repo.SyncEcommerceExecutionFromTask(userID, row.TaskID, status, resourceID, errorCode, errorMessage, finishedAt)
		if err != nil {
			return err
		}
		// A concurrent worker can win the conditional update. Return the durable
		// row, including its actual timestamp, rather than replaying a stale task.
		stored, err := s.repo.EcommerceExecutionByID(userID, row.ID)
		if err != nil {
			return err
		}
		if changed || stored.Status != row.Status || stored.ResourceID != row.ResourceID {
			*row = *stored
		}
	}
	return nil
}
