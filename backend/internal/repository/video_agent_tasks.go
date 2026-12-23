package repository

import (
	"strings"

	"yingce/backend/internal/model"
)

func (r *Repository) ShopClipAttemptByID(id string) (*model.ShopClipAttempt, error) {
	var attempt model.ShopClipAttempt
	if err := r.db.First(&attempt, "id = ?", id).Error; err != nil {
		return nil, err
	}
	return &attempt, nil
}

func (r *Repository) AdminListVideoAgentClips(filter VideoReplicationTaskFilter) ([]model.ShopClipAttempt, int64, error) {
	page, pageSize := filter.Page, filter.PageSize
	if page < 1 {
		page = 1
	}
	if pageSize < 1 || pageSize > 100 {
		pageSize = 20
	}
	q := r.db.Model(&model.ShopClipAttempt{})
	if status := strings.TrimSpace(filter.Status); status != "" {
		q = q.Where("status = ?", status)
	}
	if userID := strings.TrimSpace(filter.UserID); userID != "" {
		q = q.Where("user_id = ?", userID)
	}
	if keyword := strings.TrimSpace(filter.Keyword); keyword != "" {
		q = q.Where("id LIKE ? OR project_id LIKE ?", "%"+keyword+"%", "%"+keyword+"%")
	}
	var total int64
	if err := q.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var items []model.ShopClipAttempt
	err := q.Order("updated_at desc, id desc").Offset((page - 1) * pageSize).Limit(pageSize).Find(&items).Error
	return items, total, err
}
