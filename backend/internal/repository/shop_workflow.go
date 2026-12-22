package repository

import (
	"errors"

	"yingce/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (r *Repository) ShopWorkflowCatalogStates() ([]model.ShopWorkflowCatalogState, error) {
	rows := make([]model.ShopWorkflowCatalogState, 0)
	err := r.db.Find(&rows).Error
	return rows, err
}

func (r *Repository) ShopWorkflowCatalogStateByKey(key string) (*model.ShopWorkflowCatalogState, error) {
	var row model.ShopWorkflowCatalogState
	if err := r.db.First(&row, "workflow_key = ?", key).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

func (r *Repository) SaveShopWorkflowCatalogStateWithAudit(row *model.ShopWorkflowCatalogState, audit *model.AdminAuditEvent) error {
	return r.Transaction(func(tx *Repository) error {
		updates := map[string]any{
			"enabled":           row.Enabled,
			"featured":          row.Featured,
			"sort_order":        row.SortOrder,
			"override_category": row.OverrideCategory,
			"updated_by":        row.UpdatedBy,
			"updated_at":        row.UpdatedAt,
		}
		res := tx.db.Model(&model.ShopWorkflowCatalogState{}).
			Where("workflow_key = ?", row.WorkflowKey).
			Updates(updates)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			// Use Select("*") so GORM persists bool false instead of falling back to gorm default:true.
			if err := tx.db.Select("*").Create(row).Error; err != nil {
				return err
			}
		}
		if audit != nil {
			if err := tx.AppendAdminAudit(audit); err != nil {
				return err
			}
		}
		return nil
	})
}

func (r *Repository) IncrementShopWorkflowCatalogUseCount(key string, defaults model.ShopWorkflowCatalogState) error {
	return r.Transaction(func(tx *Repository) error {
		defaults.WorkflowKey = key
		defaults.UseCount = 0
		if err := tx.db.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "workflow_key"}},
			DoNothing: true,
		}).Create(&defaults).Error; err != nil {
			return err
		}
		return tx.db.Model(&model.ShopWorkflowCatalogState{}).
			Where("workflow_key = ?", key).
			UpdateColumn("use_count", gorm.Expr("use_count + 1")).Error
	})
}

func (r *Repository) CreateShopWorkflowSubmission(row *model.ShopWorkflowSubmission) error {
	return r.db.Create(row).Error
}

func (r *Repository) ShopWorkflowSubmissionByID(id string) (*model.ShopWorkflowSubmission, error) {
	var row model.ShopWorkflowSubmission
	if err := r.db.First(&row, "id = ?", id).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

func (r *Repository) ShopWorkflowSubmissionsByUser(userID string) ([]model.ShopWorkflowSubmission, error) {
	rows := make([]model.ShopWorkflowSubmission, 0)
	err := r.db.Where("user_id = ?", userID).
		Order("created_at DESC, id DESC").
		Find(&rows).Error
	return rows, err
}

func (r *Repository) ShopWorkflowSubmissionsByStatus(status string) ([]model.ShopWorkflowSubmission, error) {
	rows := make([]model.ShopWorkflowSubmission, 0)
	err := r.db.Where("status = ?", status).
		Order("featured DESC, sort_order ASC, updated_at DESC, id DESC").
		Find(&rows).Error
	return rows, err
}

func (r *Repository) ShopWorkflowSubmissionsAll() ([]model.ShopWorkflowSubmission, error) {
	rows := make([]model.ShopWorkflowSubmission, 0)
	err := r.db.Order("created_at DESC, id DESC").Find(&rows).Error
	return rows, err
}

func (r *Repository) IncrementShopWorkflowSubmissionUseCount(id string) (bool, error) {
	res := r.db.Model(&model.ShopWorkflowSubmission{}).
		Where("id = ? AND status = ?", id, model.ShopWorkflowStatusApproved).
		UpdateColumn("use_count", gorm.Expr("use_count + 1"))
	return res.RowsAffected == 1, res.Error
}

// ReviewShopWorkflowSubmissionWithAudit updates submission review fields only when
// the row is still in one of expectedStatuses, and writes admin_audit_events atomically.
func (r *Repository) ReviewShopWorkflowSubmissionWithAudit(id string, expectedStatuses []string, updates map[string]any, audit *model.AdminAuditEvent) (bool, error) {
	var updated bool
	err := r.Transaction(func(tx *Repository) error {
		query := tx.db.Model(&model.ShopWorkflowSubmission{}).Where("id = ?", id)
		if len(expectedStatuses) > 0 {
			query = query.Where("status IN ?", expectedStatuses)
		}
		res := query.Updates(updates)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			var existing model.ShopWorkflowSubmission
			if err := tx.db.Select("id").First(&existing, "id = ?", id).Error; errors.Is(err, gorm.ErrRecordNotFound) {
				return gorm.ErrRecordNotFound
			} else if err != nil {
				return err
			}
			return nil
		}
		updated = true
		if audit != nil {
			if err := tx.AppendAdminAudit(audit); err != nil {
				return err
			}
		}
		return nil
	})
	return updated, err
}
