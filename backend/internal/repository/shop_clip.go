package repository

import (
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"yingce/backend/internal/model"
)

// ErrShopClipAttemptBusy indicates the project already has a queued or running render attempt.
var ErrShopClipAttemptBusy = errors.New("当前成片工程已有排队或渲染中的任务")

var shopClipActiveAttemptStatuses = []string{
	model.ShopClipAttemptStatusQueued,
	model.ShopClipAttemptStatusRunning,
}

func (r *Repository) CreateShopClipProject(project *model.ShopClipProject, resources []model.ShopClipResource) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(project).Error; err != nil {
			return err
		}
		if len(resources) > 0 {
			if err := tx.Create(&resources).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

func (r *Repository) ShopClipProjectForUser(userID, id string) (*model.ShopClipProject, error) {
	var project model.ShopClipProject
	if err := r.db.First(&project, "id = ? AND user_id = ?", id, userID).Error; err != nil {
		return nil, err
	}
	return &project, nil
}

func (r *Repository) ShopClipProjectByID(id string) (*model.ShopClipProject, error) {
	var project model.ShopClipProject
	if err := r.db.First(&project, "id = ?", id).Error; err != nil {
		return nil, err
	}
	return &project, nil
}

func (r *Repository) ShopClipResources(projectID string) ([]model.ShopClipResource, error) {
	var rows []model.ShopClipResource
	if err := r.db.Where("project_id = ?", projectID).Order("sort_order asc, created_at asc").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *Repository) ListShopClipProjectsForUser(userID string, page, pageSize int) ([]model.ShopClipProject, int64, error) {
	query := r.db.Model(&model.ShopClipProject{}).Where("user_id = ?", userID)
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var items []model.ShopClipProject
	offset := (page - 1) * pageSize
	if offset < 0 {
		offset = 0
	}
	if err := query.Order("updated_at desc, id desc").Offset(offset).Limit(pageSize).Find(&items).Error; err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

func (r *Repository) UpdateShopClipProjectForUser(userID, id string, updates map[string]any, replaceResources bool, resources []model.ShopClipResource) (*model.ShopClipProject, error) {
	var updated model.ShopClipProject
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var project model.ShopClipProject
		q := tx.Where("id = ? AND user_id = ?", id, userID)
		if r.Dialect() == "postgres" {
			q = q.Clauses(clause.Locking{Strength: "UPDATE"})
		}
		if err := q.First(&project).Error; err != nil {
			return err
		}
		if len(updates) > 0 {
			if err := tx.Model(&model.ShopClipProject{}).Where("id = ? AND user_id = ?", id, userID).Updates(updates).Error; err != nil {
				return err
			}
		}
		if replaceResources {
			if err := tx.Where("project_id = ? AND user_id = ?", id, userID).Delete(&model.ShopClipResource{}).Error; err != nil {
				return err
			}
			if len(resources) > 0 {
				if err := tx.Create(&resources).Error; err != nil {
					return err
				}
			}
		}
		return tx.First(&updated, "id = ? AND user_id = ?", id, userID).Error
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

func (r *Repository) DeleteShopClipProjectForUser(userID, id string) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		var project model.ShopClipProject
		if err := tx.First(&project, "id = ? AND user_id = ?", id, userID).Error; err != nil {
			return err
		}
		if err := tx.Where("project_id = ? AND user_id = ?", id, userID).Delete(&model.ShopClipAttempt{}).Error; err != nil {
			return err
		}
		if err := tx.Where("project_id = ? AND user_id = ?", id, userID).Delete(&model.ShopClipResource{}).Error; err != nil {
			return err
		}
		res := tx.Where("id = ? AND user_id = ?", id, userID).Delete(&model.ShopClipProject{})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		return nil
	})
}

// CreateShopClipAttemptIfIdle atomically enforces a single active (queued/running)
// render attempt per project and updates the project status to rendering.
func (r *Repository) CreateShopClipAttemptIfIdle(attempt *model.ShopClipAttempt) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		var project model.ShopClipProject
		q := tx.Where("id = ? AND user_id = ?", attempt.ProjectID, attempt.UserID)
		if r.Dialect() == "postgres" {
			q = q.Clauses(clause.Locking{Strength: "UPDATE"})
		}
		if err := q.First(&project).Error; err != nil {
			return err
		}
		var active int64
		if err := tx.Model(&model.ShopClipAttempt{}).
			Where("project_id = ? AND status IN ?", attempt.ProjectID, shopClipActiveAttemptStatuses).
			Count(&active).Error; err != nil {
			return err
		}
		if active > 0 {
			return ErrShopClipAttemptBusy
		}
		if err := tx.Create(attempt).Error; err != nil {
			return err
		}
		return tx.Model(&model.ShopClipProject{}).
			Where("id = ? AND user_id = ?", attempt.ProjectID, attempt.UserID).
			Updates(map[string]any{
				"status":     "rendering",
				"updated_at": attempt.UpdatedAt,
			}).Error
	})
}

func (r *Repository) ShopClipAttemptForUser(userID, projectID, attemptID string) (*model.ShopClipAttempt, error) {
	var attempt model.ShopClipAttempt
	if err := r.db.First(&attempt, "id = ? AND project_id = ? AND user_id = ?", attemptID, projectID, userID).Error; err != nil {
		return nil, err
	}
	return &attempt, nil
}

func (r *Repository) LatestShopClipAttemptForProject(userID, projectID string) (*model.ShopClipAttempt, error) {
	var attempt model.ShopClipAttempt
	err := r.db.Where("user_id = ? AND project_id = ?", userID, projectID).
		Order("created_at desc, id desc").
		First(&attempt).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &attempt, nil
}

// ClaimNextQueuedShopClipAttempt atomically leases one queued render attempt.
func (r *Repository) ClaimNextQueuedShopClipAttempt(owner string, leaseExpiresAt time.Time) (*model.ShopClipAttempt, error) {
	now := time.Now().UTC()
	var candidates []model.ShopClipAttempt
	if err := r.db.Where("status = ?", model.ShopClipAttemptStatusQueued).
		Order("created_at asc, id asc").
		Limit(5).
		Find(&candidates).Error; err != nil {
		return nil, err
	}
	for _, candidate := range candidates {
		res := r.db.Model(&model.ShopClipAttempt{}).
			Where("id = ? AND status = ?", candidate.ID, model.ShopClipAttemptStatusQueued).
			Updates(map[string]any{
				"status":           model.ShopClipAttemptStatusRunning,
				"lease_owner":      owner,
				"lease_expires_at": leaseExpiresAt,
				"updated_at":       now,
			})
		if res.Error != nil {
			return nil, res.Error
		}
		if res.RowsAffected == 1 {
			candidate.Status = model.ShopClipAttemptStatusRunning
			candidate.LeaseOwner = owner
			exp := leaseExpiresAt
			candidate.LeaseExpiresAt = &exp
			candidate.UpdatedAt = now
			return &candidate, nil
		}
	}
	return nil, nil
}

// FailExpiredShopClipAttempts releases abandoned leases and the parent project lock.
func (r *Repository) FailExpiredShopClipAttempts(now time.Time) (int64, error) {
	var expired []model.ShopClipAttempt
	if err := r.db.Where("status = ? AND lease_expires_at IS NOT NULL AND lease_expires_at < ?", model.ShopClipAttemptStatusRunning, now).
		Find(&expired).Error; err != nil {
		return 0, err
	}
	var count int64
	for _, attempt := range expired {
		err := r.db.Transaction(func(tx *gorm.DB) error {
			res := tx.Model(&model.ShopClipAttempt{}).
				Where("id = ? AND lease_owner = ? AND status = ? AND lease_expires_at < ?", attempt.ID, attempt.LeaseOwner, model.ShopClipAttemptStatusRunning, now).
				Updates(map[string]any{
					"status":           model.ShopClipAttemptStatusFailed,
					"lease_expires_at": nil,
					"finished_at":      now,
					"updated_at":       now,
					"error_code":       "lease_expired",
					"error_message":    "渲染任务租约已过期",
				})
			if res.Error != nil || res.RowsAffected == 0 {
				return res.Error
			}
			count++
			return tx.Model(&model.ShopClipProject{}).
				Where("id = ? AND user_id = ?", attempt.ProjectID, attempt.UserID).
				Updates(map[string]any{"status": "failed", "updated_at": now}).Error
		})
		if err != nil {
			return count, err
		}
	}
	return count, nil
}

// RenewShopClipAttemptLease extends lease_expires_at while the attempt is still owned and running.
func (r *Repository) RenewShopClipAttemptLease(attemptID, owner string, leaseExpiresAt time.Time) (bool, error) {
	res := r.db.Model(&model.ShopClipAttempt{}).
		Where("id = ? AND lease_owner = ? AND status = ?", attemptID, owner, model.ShopClipAttemptStatusRunning).
		Updates(map[string]any{
			"lease_expires_at": leaseExpiresAt,
			"updated_at":       time.Now().UTC(),
		})
	return res.RowsAffected == 1, res.Error
}

// UpdateShopClipAttemptProgress writes clamped progress (0..100) for the active lease owner.
func (r *Repository) UpdateShopClipAttemptProgress(attemptID, owner string, progress int) error {
	if progress < 0 {
		progress = 0
	}
	if progress > 100 {
		progress = 100
	}
	return r.db.Model(&model.ShopClipAttempt{}).
		Where("id = ? AND lease_owner = ? AND status = ?", attemptID, owner, model.ShopClipAttemptStatusRunning).
		Updates(map[string]any{
			"progress":   progress,
			"updated_at": time.Now().UTC(),
		}).Error
}

// FinishShopClipAttempt transitions a leased active attempt to a terminal state
// and mirrors output_resource_id onto the parent project on success.
func (r *Repository) FinishShopClipAttempt(attemptID, owner, status, outputResourceID, errCode, errMsg string, now time.Time) (bool, error) {
	var transitioned bool
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var attempt model.ShopClipAttempt
		if err := tx.First(&attempt, "id = ?", attemptID).Error; err != nil {
			return err
		}
		if attempt.Status != model.ShopClipAttemptStatusRunning && attempt.Status != model.ShopClipAttemptStatusQueued {
			return nil
		}
		if owner != "" && attempt.LeaseOwner != "" && attempt.LeaseOwner != owner {
			return nil
		}
		updates := map[string]any{
			"status":           status,
			"lease_expires_at": nil,
			"finished_at":      now,
			"updated_at":       now,
		}
		if status == model.ShopClipAttemptStatusSucceeded {
			updates["progress"] = 100
			if outputResourceID != "" {
				updates["output_resource_id"] = outputResourceID
			}
			updates["error_code"] = ""
			updates["error_message"] = ""
		} else {
			if errCode != "" {
				updates["error_code"] = errCode
			}
			if errMsg != "" {
				updates["error_message"] = errMsg
			}
		}
		res := tx.Model(&model.ShopClipAttempt{}).
			Where("id = ? AND status IN ?", attemptID, shopClipActiveAttemptStatuses).
			Updates(updates)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return nil
		}
		transitioned = true
		projUpdates := map[string]any{
			"updated_at": now,
		}
		switch status {
		case model.ShopClipAttemptStatusSucceeded:
			projUpdates["status"] = "completed"
			if outputResourceID != "" {
				projUpdates["output_resource_id"] = outputResourceID
			}
		case model.ShopClipAttemptStatusCanceled:
			projUpdates["status"] = "canceled"
		default:
			projUpdates["status"] = "failed"
		}
		return tx.Model(&model.ShopClipProject{}).
			Where("id = ? AND user_id = ?", attempt.ProjectID, attempt.UserID).
			Updates(projUpdates).Error
	})
	return transitioned, err
}

// CancelShopClipAttemptForUser marks a queued/running attempt owned by userID as canceled.
func (r *Repository) CancelShopClipAttemptForUser(userID, projectID, attemptID string, now time.Time) (*model.ShopClipAttempt, bool, error) {
	var out model.ShopClipAttempt
	var transitioned bool
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.First(&out, "id = ? AND project_id = ? AND user_id = ?", attemptID, projectID, userID).Error; err != nil {
			return err
		}
		if out.Status != model.ShopClipAttemptStatusQueued && out.Status != model.ShopClipAttemptStatusRunning {
			return nil
		}
		res := tx.Model(&model.ShopClipAttempt{}).
			Where("id = ? AND project_id = ? AND user_id = ? AND status IN ?", attemptID, projectID, userID, shopClipActiveAttemptStatuses).
			Updates(map[string]any{
				"status":           model.ShopClipAttemptStatusCanceled,
				"lease_expires_at": nil,
				"finished_at":      now,
				"updated_at":       now,
			})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 1 {
			transitioned = true
			out.Status = model.ShopClipAttemptStatusCanceled
			out.LeaseExpiresAt = nil
			out.FinishedAt = &now
			out.UpdatedAt = now
			if err := tx.Model(&model.ShopClipProject{}).
				Where("id = ? AND user_id = ?", projectID, userID).
				Updates(map[string]any{
					"status":     "canceled",
					"updated_at": now,
				}).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	return &out, transitioned, nil
}

// ActiveShopClipAttemptsForUser returns active clip attempts and their parent project titles.
func (r *Repository) ActiveShopClipAttemptsForUser(userID string, limit int) ([]model.ShopClipAttempt, map[string]string, error) {
	if limit <= 0 {
		limit = 20
	}
	var attempts []model.ShopClipAttempt
	if err := r.db.Where("user_id = ? AND status IN ?", userID, shopClipActiveAttemptStatuses).
		Order("updated_at desc, id desc").
		Limit(limit).
		Find(&attempts).Error; err != nil {
		return nil, nil, err
	}
	titles := make(map[string]string, len(attempts))
	if len(attempts) == 0 {
		return attempts, titles, nil
	}
	ids := make([]string, 0, len(attempts))
	seen := make(map[string]struct{}, len(attempts))
	for _, a := range attempts {
		if id := strings.TrimSpace(a.ProjectID); id != "" {
			if _, ok := seen[id]; !ok {
				seen[id] = struct{}{}
				ids = append(ids, id)
			}
		}
	}
	if len(ids) > 0 {
		var projects []struct {
			ID    string
			Title string
		}
		if err := r.db.Model(&model.ShopClipProject{}).
			Select("id, title").
			Where("user_id = ? AND id IN ?", userID, ids).
			Scan(&projects).Error; err != nil {
			return nil, nil, err
		}
		for _, p := range projects {
			titles[p.ID] = p.Title
		}
	}
	return attempts, titles, nil
}
