package repository

import (
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

// CreateEcommerceExecution inserts one pending commerce execution record.
func (r *Repository) CreateEcommerceExecution(exec *model.EcommerceExecution) error {
	return r.db.Create(exec).Error
}

// CreateEcommerceExecutions atomically inserts a batch of commerce execution records.
func (r *Repository) CreateEcommerceExecutions(execs []model.EcommerceExecution) error {
	if len(execs) == 0 {
		return nil
	}
	return r.db.Transaction(func(tx *gorm.DB) error {
		return tx.Create(&execs).Error
	})
}

// EcommerceExecutionByID returns a single execution row owned by userID.
func (r *Repository) EcommerceExecutionByID(userID, id string) (*model.EcommerceExecution, error) {
	var row model.EcommerceExecution
	if err := r.db.Where("user_id = ? AND id = ?", userID, id).First(&row).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

// EcommerceExecutionsByIdempotencyPrefix returns executions belonging to userID
// matching either the exact idempotency key or the "{key}:%" batch prefix.
func (r *Repository) EcommerceExecutionsByIdempotencyPrefix(userID, key string) ([]model.EcommerceExecution, error) {
	key = strings.TrimSpace(key)
	if key == "" {
		return nil, nil
	}
	var rows []model.EcommerceExecution
	err := r.db.Where("user_id = ? AND (idempotency_key = ? OR idempotency_key LIKE ?)", userID, key, key+":%").
		Order("created_at asc, id asc").
		Find(&rows).Error
	return rows, err
}

// EcommerceExecutionPage returns paginated execution records filtered by optional
// sourceModule and mode.
func (r *Repository) EcommerceExecutionPage(userID, sourceModule, mode string, page, pageSize int) ([]model.EcommerceExecution, int64, error) {
	rows := make([]model.EcommerceExecution, 0)
	query := r.db.Model(&model.EcommerceExecution{}).Where("user_id = ?", userID)
	if sourceModule = strings.TrimSpace(sourceModule); sourceModule != "" {
		query = query.Where("source_module = ?", sourceModule)
	}
	if mode = strings.TrimSpace(mode); mode != "" {
		query = query.Where("mode = ?", mode)
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	offset := (page - 1) * pageSize
	if offset < 0 {
		offset = 0
	}
	err := query.Order("created_at desc, id desc").Limit(pageSize).Offset(offset).Find(&rows).Error
	return rows, total, err
}

// EcommerceProjectsBySourceModule returns paginated projects owned by userID for a
// specific source module (for example "shop_detail" or "shop_covers").
func (r *Repository) EcommerceProjectsBySourceModule(userID, sourceModule string, page, pageSize int) ([]model.EcommerceProject, int64, error) {
	rows := make([]model.EcommerceProject, 0)
	query := r.db.Model(&model.EcommerceProject{}).Where("user_id = ? AND source_module = ?", userID, sourceModule)
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	offset := (page - 1) * pageSize
	if offset < 0 {
		offset = 0
	}
	err := query.Order("updated_at desc, id desc").Limit(pageSize).Offset(offset).Find(&rows).Error
	return rows, total, err
}

// EcommerceProjectBySourceModule loads one project owned by userID matching sourceModule.
func (r *Repository) EcommerceProjectBySourceModule(userID, sourceModule, id string) (*model.EcommerceProject, error) {
	var row model.EcommerceProject
	if err := r.db.Where("user_id = ? AND source_module = ? AND id = ?", userID, sourceModule, id).First(&row).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

// SaveEcommerceProjectSnapshot updates a project row with optimistic revision check.
func (r *Repository) SaveEcommerceProjectSnapshot(project *model.EcommerceProject, expectedRevision int64) error {
	if project == nil {
		return errors.New("ecommerce project is nil")
	}
	return r.db.Transaction(func(tx *gorm.DB) error {
		stored, err := lockEcommerceProject(tx, project.UserID, project.ID)
		if err != nil {
			return err
		}
		if stored.Revision != expectedRevision {
			return ErrEcommerceRoundConflict
		}
		updates := map[string]any{
			"name":              project.Name,
			"status":            project.Status,
			"draft_json":        project.DraftJSON,
			"plan_json":         project.PlanJSON,
			"cover_resource_id": project.CoverResourceID,
			"revision":          expectedRevision + 1,
		}
		if project.SourceModule != "" {
			updates["source_module"] = project.SourceModule
		}
		res := tx.Model(&model.EcommerceProject{}).
			Where("id = ? AND user_id = ? AND revision = ?", project.ID, project.UserID, expectedRevision).
			Updates(updates)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return ErrEcommerceRoundConflict
		}
		project.Revision = expectedRevision + 1
		return nil
	})
}

// DeleteEcommerceProjectBySourceModule removes one owned project belonging to sourceModule.
func (r *Repository) DeleteEcommerceProjectBySourceModule(userID, sourceModule, id string) (bool, error) {
	res := r.db.Where("user_id = ? AND source_module = ? AND id = ?", userID, sourceModule, id).
		Delete(&model.EcommerceProject{})
	return res.RowsAffected > 0, res.Error
}

// EcommerceProjectsForDetailLookup lists recent user projects for pageId lookup.
func (r *Repository) EcommerceProjectsForDetailLookup(userID string, limit int) ([]model.EcommerceProject, error) {
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	rows := make([]model.EcommerceProject, 0)
	err := r.db.Where("user_id = ? AND source_module IN ?", userID, []string{"shop_detail", "ecommerce"}).
		Order("updated_at desc, id desc").
		Limit(limit).
		Find(&rows).Error
	return rows, err
}

// EcommerceExecutionsByProject returns execution rows belonging to userID and projectID.
func (r *Repository) EcommerceExecutionsByProject(userID, projectID string) ([]model.EcommerceExecution, error) {
	rows := make([]model.EcommerceExecution, 0)
	err := r.db.Where("user_id = ? AND project_id = ?", userID, projectID).
		Order("created_at desc, id desc").
		Find(&rows).Error
	return rows, err
}

// SyncEcommerceExecutionFromTask mirrors the durable Task state onto the linked
// ordinary ecommerce execution. Terminal states are monotonic so a late running
// observation cannot reopen a completed execution.
func (r *Repository) SyncEcommerceExecutionFromTask(userID, taskID, status, resourceID, errorCode, errorMessage string, finishedAt *time.Time) (bool, error) {
	activeStatuses := []string{
		model.EcommerceExecutionStatusPending,
		model.EcommerceExecutionStatusQueued,
		model.EcommerceExecutionStatusRunning,
	}
	resourceID = strings.TrimSpace(resourceID)
	query := r.db.Model(&model.EcommerceExecution{}).
		Where("user_id = ? AND task_id = ?", userID, taskID)
	if status == model.EcommerceExecutionStatusSucceeded && resourceID != "" {
		// A failed save can be recovered on the same task, never on a canceled execution.
		activeStatuses = append(activeStatuses, model.EcommerceExecutionStatusFailed)
		query = query.Where("status IN ? OR (status = ? AND (resource_id = '' OR resource_id IS NULL))", activeStatuses, model.EcommerceExecutionStatusSucceeded)
	} else {
		query = query.Where("status IN ? AND status <> ?", activeStatuses, status)
	}
	updates := map[string]any{
		"status":        status,
		"updated_at":    time.Now(),
		"error_code":    errorCode,
		"error_message": errorMessage,
	}
	if status == model.EcommerceExecutionStatusSucceeded {
		if resourceID != "" {
			updates["resource_id"] = resourceID
		}
		updates["finished_at"] = finishedAt
	} else if status == model.EcommerceExecutionStatusFailed || status == model.EcommerceExecutionStatusCanceled {
		updates["finished_at"] = finishedAt
	} else {
		updates["finished_at"] = nil
	}
	result := query.Updates(updates)
	return result.RowsAffected == 1, result.Error
}
