package repository

import (
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

type ModelDirectoryCategoryOrderUpdate struct {
	ID        string
	SortOrder int
}

func (r *Repository) ModelDirectoryCategories() ([]model.ModelDirectoryCategory, error) {
	if !r.db.Migrator().HasTable(&model.ModelDirectoryCategory{}) {
		return []model.ModelDirectoryCategory{}, nil
	}
	items := make([]model.ModelDirectoryCategory, 0)
	err := r.db.Order("sort_order ASC, created_at ASC, id ASC").Find(&items).Error
	return items, err
}

func (r *Repository) ModelDirectoryCategory(id string) (model.ModelDirectoryCategory, error) {
	var item model.ModelDirectoryCategory
	err := r.db.First(&item, "id = ?", id).Error
	return item, err
}

func (r *Repository) SaveModelDirectoryCategory(item *model.ModelDirectoryCategory) error {
	return r.db.Save(item).Error
}

func (r *Repository) DeleteModelDirectoryCategory(id string) error {
	return r.db.Delete(&model.ModelDirectoryCategory{}, "id = ?", id).Error
}

func (r *Repository) ModelDirectoryCategoryUsage(id string) (children int64, models int64, err error) {
	if err = r.db.Model(&model.ModelDirectoryCategory{}).Where("parent_id = ?", id).Count(&children).Error; err != nil {
		return
	}
	if !r.db.Migrator().HasTable(&model.LogicalModel{}) {
		return
	}
	err = r.db.Model(&model.LogicalModel{}).Where("directory_category_id = ? AND archived_at IS NULL", id).Count(&models).Error
	return
}

func (r *Repository) ModelDirectoryCategoryModelCounts() (map[string]int64, error) {
	if !r.db.Migrator().HasTable(&model.LogicalModel{}) {
		return map[string]int64{}, nil
	}
	var rows []struct {
		DirectoryCategoryID string
		Count               int64
	}
	if err := r.db.Model(&model.LogicalModel{}).
		Select("directory_category_id, count(*) as count").
		Where("archived_at IS NULL AND directory_category_id <> ''").
		Group("directory_category_id").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	result := make(map[string]int64, len(rows))
	for _, row := range rows {
		result[row.DirectoryCategoryID] = row.Count
	}
	return result, nil
}

// DeleteModelDirectoryCategoryCascade 在单一事务中删除目录及其全部子目录，
// 并将关联的前台模型解绑回落为未分类，避免留下悬空目录引用。
func (r *Repository) DeleteModelDirectoryCategoryCascade(id string, now time.Time) ([]string, int64, error) {
	var deletedIDs []string
	var unassignedModelCount int64
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var target model.ModelDirectoryCategory
		if err := tx.First(&target, "id = ?", id).Error; err != nil {
			return err
		}
		var childIDs []string
		if err := tx.Model(&model.ModelDirectoryCategory{}).
			Where("parent_id = ?", id).
			Order("sort_order ASC, created_at ASC, id ASC").
			Pluck("id", &childIDs).Error; err != nil {
			return err
		}
		deletedIDs = append([]string{id}, childIDs...)
		if tx.Migrator().HasTable(&model.LogicalModel{}) {
			if err := tx.Model(&model.LogicalModel{}).
				Where("archived_at IS NULL AND directory_category_id IN ?", deletedIDs).
				Count(&unassignedModelCount).Error; err != nil {
				return err
			}
			if err := tx.Model(&model.LogicalModel{}).
				Where("directory_category_id IN ?", deletedIDs).
				Updates(map[string]any{
					"directory_category_id": "",
					"updated_at":            now,
				}).Error; err != nil {
				return err
			}
		}
		return tx.Where("id IN ?", deletedIDs).Delete(&model.ModelDirectoryCategory{}).Error
	})
	if err != nil {
		return nil, 0, err
	}
	return deletedIDs, unassignedModelCount, nil
}

func (r *Repository) ReorderModelDirectoryCategories(items []ModelDirectoryCategoryOrderUpdate, now time.Time) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		for _, item := range items {
			var existing model.ModelDirectoryCategory
			if err := tx.Select("id").First(&existing, "id = ?", item.ID).Error; err != nil {
				return err
			}
			if err := tx.Model(&model.ModelDirectoryCategory{}).
				Where("id = ?", item.ID).
				Updates(map[string]any{
					"sort_order": item.SortOrder,
					"updated_at": now,
				}).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

func (r *Repository) BatchUpdateLogicalModelsDirectory(modelIDs []string, directoryCategoryID string, now time.Time) (int64, error) {
	var updatedCount int64
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if directoryCategoryID != "" {
			var category model.ModelDirectoryCategory
			if err := tx.Select("id").First(&category, "id = ?", directoryCategoryID).Error; err != nil {
				return err
			}
		}
		result := tx.Model(&model.LogicalModel{}).
			Where("id IN ? AND archived_at IS NULL", modelIDs).
			Updates(map[string]any{
				"directory_category_id": directoryCategoryID,
				"updated_at":            now,
			})
		if result.Error != nil {
			return result.Error
		}
		updatedCount = result.RowsAffected
		return nil
	})
	return updatedCount, err
}
