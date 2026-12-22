package repository

import (
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

var (
	// ErrShopBatchConcurrencyLimit indicates a user already has the maximum
	// allowed number of concurrently running batch image jobs.
	ErrShopBatchConcurrencyLimit = errors.New("同时最多运行 2 个批量生图任务，请等待已有批次完成")
)

// CreateShopBatch atomically inserts a ShopBatchJob and its items while
// enforcing the idempotency check and per-user running batch limit inside the
// same transaction.
func (r *Repository) CreateShopBatch(job *model.ShopBatchJob, items []model.ShopBatchItem, maxRunning int) (*model.ShopBatchJob, bool, error) {
	var existing *model.ShopBatchJob
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var found model.ShopBatchJob
		lookup := tx.Where("user_id = ? AND idempotency_key = ?", job.UserID, job.IdempotencyKey).First(&found)
		if lookup.Error == nil {
			existing = &found
			return nil
		}
		if !errors.Is(lookup.Error, gorm.ErrRecordNotFound) {
			return lookup.Error
		}
		if maxRunning > 0 {
			var running int64
			if err := tx.Model(&model.ShopBatchJob{}).
				Where("user_id = ? AND status = ?", job.UserID, model.ShopBatchStatusRunning).
				Count(&running).Error; err != nil {
				return err
			}
			if running >= int64(maxRunning) {
				return ErrShopBatchConcurrencyLimit
			}
		}
		if err := tx.Create(job).Error; err != nil {
			return err
		}
		if len(items) > 0 {
			if err := tx.CreateInBatches(&items, 50).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	if existing != nil {
		return existing, true, nil
	}
	return job, false, nil
}

// ShopBatchJobByIdempotencyKey finds an existing batch job for the user by idempotency key.
func (r *Repository) ShopBatchJobByIdempotencyKey(userID, idempotencyKey string) (*model.ShopBatchJob, error) {
	var job model.ShopBatchJob
	if err := r.db.Where("user_id = ? AND idempotency_key = ?", userID, idempotencyKey).First(&job).Error; err != nil {
		return nil, err
	}
	return &job, nil
}

// ShopBatchJobForUser loads a batch job owned by userID.
func (r *Repository) ShopBatchJobForUser(userID, batchID string) (*model.ShopBatchJob, error) {
	var job model.ShopBatchJob
	if err := r.db.Where("id = ? AND user_id = ?", batchID, userID).First(&job).Error; err != nil {
		return nil, err
	}
	return &job, nil
}

// ShopBatchItems lists all items of a batch ordered by row index.
func (r *Repository) ShopBatchItems(batchID string) ([]model.ShopBatchItem, error) {
	var items []model.ShopBatchItem
	if err := r.db.Where("batch_id = ?", batchID).Order("row_index asc, id asc").Find(&items).Error; err != nil {
		return nil, err
	}
	return items, nil
}

// ListShopBatchJobs returns a paginated list of batch jobs owned by userID.
func (r *Repository) ListShopBatchJobs(userID string, page, pageSize int) ([]model.ShopBatchJob, int64, error) {
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	}
	query := r.db.Model(&model.ShopBatchJob{}).Where("user_id = ?", userID)
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var items []model.ShopBatchJob
	if err := query.Order("created_at desc, id desc").
		Offset((page - 1) * pageSize).
		Limit(pageSize).
		Find(&items).Error; err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

// RunningShopBatchCountForUser counts currently running batch jobs for userID.
func (r *Repository) RunningShopBatchCountForUser(userID string) (int64, error) {
	var count int64
	if err := r.db.Model(&model.ShopBatchJob{}).
		Where("user_id = ? AND status = ?", userID, model.ShopBatchStatusRunning).
		Count(&count).Error; err != nil {
		return 0, err
	}
	return count, nil
}

// RunningShopBatchIDsForUser returns IDs of all running batch jobs for userID.
func (r *Repository) RunningShopBatchIDsForUser(userID string) ([]string, error) {
	var ids []string
	if err := r.db.Model(&model.ShopBatchJob{}).
		Where("user_id = ? AND status = ?", userID, model.ShopBatchStatusRunning).
		Order("created_at asc, id asc").
		Pluck("id", &ids).Error; err != nil {
		return nil, err
	}
	return ids, nil
}

// TasksByIDsForUser loads multiple tasks belonging to userID in one query.
func (r *Repository) TasksByIDsForUser(userID string, taskIDs []string) (map[string]model.Task, error) {
	result := make(map[string]model.Task, len(taskIDs))
	if len(taskIDs) == 0 {
		return result, nil
	}
	var tasks []model.Task
	if err := r.db.Where("user_id = ? AND id IN ?", userID, taskIDs).Find(&tasks).Error; err != nil {
		return nil, err
	}
	for _, task := range tasks {
		result[task.ID] = task
	}
	return result, nil
}

// UpdateShopBatchItemState performs a status-guarded update on a batch item.
func (r *Repository) UpdateShopBatchItemState(itemID string, expectedStatuses []string, updates map[string]any) (bool, error) {
	if itemID == "" || len(updates) == 0 {
		return false, nil
	}
	query := r.db.Model(&model.ShopBatchItem{}).Where("id = ?", itemID)
	if len(expectedStatuses) > 0 {
		query = query.Where("status IN ?", expectedStatuses)
	}
	res := query.Updates(updates)
	if res.Error != nil {
		return false, res.Error
	}
	return res.RowsAffected == 1, nil
}

// RecomputeShopBatchJob aggregates item statuses onto the parent ShopBatchJob
// inside a transaction and transitions it to a terminal status once no active
// items remain.
func (r *Repository) RecomputeShopBatchJob(batchID string, now time.Time) (*model.ShopBatchJob, error) {
	var updated *model.ShopBatchJob
	err := r.db.Transaction(func(tx *gorm.DB) error {
		job, err := recomputeShopBatchJobTx(tx, batchID, now)
		if err != nil {
			return err
		}
		updated = job
		return nil
	})
	return updated, err
}

func recomputeShopBatchJobTx(tx *gorm.DB, batchID string, now time.Time) (*model.ShopBatchJob, error) {
	var job model.ShopBatchJob
	if err := tx.First(&job, "id = ?", batchID).Error; err != nil {
		return nil, err
	}
	var items []model.ShopBatchItem
	if err := tx.Select("status, unit_microcredits").Where("batch_id = ?", batchID).Find(&items).Error; err != nil {
		return nil, err
	}
	var activeCount, succeededCount, failedCount, canceledCount int
	var chargedMicrocredits int64
	for _, item := range items {
		switch item.Status {
		case model.EcommerceExecutionStatusPending, model.EcommerceExecutionStatusQueued, model.EcommerceExecutionStatusRunning:
			activeCount++
		case model.EcommerceExecutionStatusSucceeded:
			succeededCount++
			if item.UnitMicrocredits > 0 {
				chargedMicrocredits += item.UnitMicrocredits
			}
		case model.EcommerceExecutionStatusFailed:
			failedCount++
		case model.EcommerceExecutionStatusCanceled:
			canceledCount++
		}
	}
	totalCount := len(items)
	status := deriveShopBatchStatus(activeCount, totalCount, succeededCount, failedCount, canceledCount)
	var finishedAt *time.Time
	if status != model.ShopBatchStatusRunning {
		if job.FinishedAt != nil {
			ts := *job.FinishedAt
			finishedAt = &ts
		} else {
			ts := now
			finishedAt = &ts
		}
	}
	errorMessage := job.ErrorMessage
	if status == model.ShopBatchStatusRunning || status == model.ShopBatchStatusCompleted {
		errorMessage = ""
	}
	updates := map[string]any{
		"total_count":          totalCount,
		"succeeded_count":      succeededCount,
		"failed_count":         failedCount,
		"canceled_count":       canceledCount,
		"charged_microcredits": chargedMicrocredits,
		"status":               status,
		"finished_at":          finishedAt,
		"error_message":        errorMessage,
	}
	changed := job.TotalCount != totalCount ||
		job.SucceededCount != succeededCount ||
		job.FailedCount != failedCount ||
		job.CanceledCount != canceledCount ||
		job.ChargedMicrocredits != chargedMicrocredits ||
		job.Status != status ||
		job.ErrorMessage != errorMessage ||
		(job.FinishedAt == nil) != (finishedAt == nil)
	if changed {
		updates["updated_at"] = now
		if err := tx.Model(&model.ShopBatchJob{}).Where("id = ?", batchID).Updates(updates).Error; err != nil {
			return nil, err
		}
		job.TotalCount = totalCount
		job.SucceededCount = succeededCount
		job.FailedCount = failedCount
		job.CanceledCount = canceledCount
		job.ChargedMicrocredits = chargedMicrocredits
		job.Status = status
		job.FinishedAt = finishedAt
		job.ErrorMessage = errorMessage
		job.UpdatedAt = now
	}
	return &job, nil
}

func deriveShopBatchStatus(activeCount, totalCount, succeededCount, failedCount, canceledCount int) string {
	if activeCount > 0 {
		return model.ShopBatchStatusRunning
	}
	if totalCount == 0 {
		return model.ShopBatchStatusCanceled
	}
	if succeededCount == totalCount {
		return model.ShopBatchStatusCompleted
	}
	if failedCount > 0 && succeededCount > 0 {
		return model.ShopBatchStatusPartialFailed
	}
	if canceledCount > 0 && failedCount == 0 {
		return model.ShopBatchStatusCanceled
	}
	if failedCount == totalCount {
		return model.ShopBatchStatusFailed
	}
	return model.ShopBatchStatusCanceled
}

// RetryFailedShopBatchItems resets only status="failed" items in the batch back
// to "pending", sets the parent batch back to "running", and enforces the
// per-user running batch limit when transitioning a non-running batch back to running.
func (r *Repository) RetryFailedShopBatchItems(userID, batchID string, maxRunning int, now time.Time) (int64, error) {
	var resetCount int64
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var job model.ShopBatchJob
		if err := tx.Where("id = ? AND user_id = ?", batchID, userID).First(&job).Error; err != nil {
			return err
		}
		var failedCount int64
		if err := tx.Model(&model.ShopBatchItem{}).
			Where("batch_id = ? AND user_id = ? AND status = ?", batchID, userID, model.EcommerceExecutionStatusFailed).
			Count(&failedCount).Error; err != nil {
			return err
		}
		if failedCount == 0 {
			return nil
		}
		if maxRunning > 0 && job.Status != model.ShopBatchStatusRunning {
			var running int64
			if err := tx.Model(&model.ShopBatchJob{}).
				Where("user_id = ? AND status = ? AND id <> ?", userID, model.ShopBatchStatusRunning, batchID).
				Count(&running).Error; err != nil {
				return err
			}
			if running >= int64(maxRunning) {
				return ErrShopBatchConcurrencyLimit
			}
		}
		res := tx.Model(&model.ShopBatchItem{}).
			Where("batch_id = ? AND user_id = ? AND status = ?", batchID, userID, model.EcommerceExecutionStatusFailed).
			Updates(map[string]any{
				"status":             model.EcommerceExecutionStatusPending,
				"task_id":            "",
				"billing_order_id":   "",
				"output_resource_id": "",
				"error_code":         "",
				"error_message":      "",
				"finished_at":        nil,
				"updated_at":         now,
			})
		if res.Error != nil {
			return res.Error
		}
		resetCount = res.RowsAffected
		if resetCount > 0 {
			if _, err := recomputeShopBatchJobTx(tx, batchID, now); err != nil {
				return err
			}
		}
		return nil
	})
	return resetCount, err
}

// CancelPendingShopBatchItems marks all pending items canceled (0 tasks created,
// 0 charge) inside one transaction and returns queued/running items that have a
// bound task_id so the caller can invoke CancelTask and trigger refunds.
func (r *Repository) CancelPendingShopBatchItems(userID, batchID string, now time.Time) ([]model.ShopBatchItem, error) {
	var dispatched []model.ShopBatchItem
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var job model.ShopBatchJob
		if err := tx.Where("id = ? AND user_id = ?", batchID, userID).First(&job).Error; err != nil {
			return err
		}
		if err := tx.Model(&model.ShopBatchItem{}).
			Where("batch_id = ? AND user_id = ? AND status = ?", batchID, userID, model.EcommerceExecutionStatusPending).
			Updates(map[string]any{
				"status":        model.EcommerceExecutionStatusCanceled,
				"error_code":    "canceled",
				"error_message": "用户已停止批次",
				"finished_at":   now,
				"updated_at":    now,
			}).Error; err != nil {
			return err
		}
		if err := tx.Where(
			"batch_id = ? AND user_id = ? AND status IN ? AND task_id <> ''",
			batchID,
			userID,
			[]string{model.EcommerceExecutionStatusQueued, model.EcommerceExecutionStatusRunning},
		).Order("row_index asc, id asc").Find(&dispatched).Error; err != nil {
			return err
		}
		if _, err := recomputeShopBatchJobTx(tx, batchID, now); err != nil {
			return err
		}
		return nil
	})
	return dispatched, err
}

// IsUniqueConstraintError reports whether err is a SQLite or PostgreSQL unique violation.
func IsShopBatchUniqueError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique constraint") ||
		strings.Contains(msg, "duplicate key") ||
		strings.Contains(msg, "duplicated key")
}
