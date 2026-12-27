package repository

import (
	"errors"
	"slices"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

const modelDirectoryWriteLockKey = "model-directory-categories:write"

var (
	ErrModelDirectoryNotFound          = errors.New("目录不存在")
	ErrModelDirectoryParentNotFound    = errors.New("上级目录不存在")
	ErrModelDirectorySelfParent        = errors.New("目录不能设为自身的上级")
	ErrModelDirectoryDepthExceeded     = errors.New("目录最多支持两级")
	ErrModelDirectoryHasChildrenOnMove = errors.New("包含子目录的一级目录不能移动到其他目录下")
)

type ModelDirectoryCategoryOrderUpdate struct {
	ID        string
	SortOrder int
}

// lockModelDirectoryWrite 串行化目录树结构变更与模型目录绑定事务，
// 防止并发移动成环、越过两级限制或删除与归组竞态。
func (r *Repository) lockModelDirectoryWrite(tx *gorm.DB) error {
	switch tx.Dialector.Name() {
	case "postgres":
		return tx.Exec("SELECT pg_advisory_xact_lock(hashtext(?)::bigint)", modelDirectoryWriteLockKey).Error
	case "sqlite":
		// SQLite 没有咨询锁，在读之前先以空范围写语句升级为写事务，避免双读后双写竞态。
		return tx.Exec("UPDATE model_directory_categories SET updated_at = updated_at WHERE 1 = 0").Error
	default:
		return gorm.ErrInvalidData
	}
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

func (r *Repository) CreateModelDirectoryCategory(item *model.ModelDirectoryCategory) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		if err := r.lockModelDirectoryWrite(tx); err != nil {
			return err
		}
		if item.ParentID != "" {
			if item.ParentID == item.ID {
				return ErrModelDirectorySelfParent
			}
			var parent model.ModelDirectoryCategory
			if err := tx.First(&parent, "id = ?", item.ParentID).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return ErrModelDirectoryParentNotFound
				}
				return err
			}
			if parent.ParentID != "" {
				return ErrModelDirectoryDepthExceeded
			}
		}
		return tx.Create(item).Error
	})
}

func (r *Repository) UpdateModelDirectoryCategory(item *model.ModelDirectoryCategory) (model.ModelDirectoryCategory, int64, error) {
	var updated model.ModelDirectoryCategory
	var modelCount int64
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := r.lockModelDirectoryWrite(tx); err != nil {
			return err
		}
		var existing model.ModelDirectoryCategory
		if err := tx.First(&existing, "id = ?", item.ID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrModelDirectoryNotFound
			}
			return err
		}
		if item.ParentID != "" {
			if item.ParentID == item.ID {
				return ErrModelDirectorySelfParent
			}
			var parent model.ModelDirectoryCategory
			if err := tx.First(&parent, "id = ?", item.ParentID).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return ErrModelDirectoryParentNotFound
				}
				return err
			}
			if parent.ParentID != "" {
				return ErrModelDirectoryDepthExceeded
			}
		}
		if existing.ParentID == "" && item.ParentID != "" {
			var children int64
			if err := tx.Model(&model.ModelDirectoryCategory{}).Where("parent_id = ?", item.ID).Count(&children).Error; err != nil {
				return err
			}
			if children > 0 {
				return ErrModelDirectoryHasChildrenOnMove
			}
		}
		result := tx.Model(&model.ModelDirectoryCategory{}).
			Where("id = ?", item.ID).
			Updates(map[string]any{
				"parent_id":   item.ParentID,
				"name":        item.Name,
				"icon":        item.Icon,
				"description": item.Description,
				"sort_order":  item.SortOrder,
				"updated_at":  item.UpdatedAt,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrModelDirectoryNotFound
		}
		if err := tx.Model(&model.LogicalModel{}).
			Where("directory_category_id = ? AND archived_at IS NULL", item.ID).
			Count(&modelCount).Error; err != nil {
			return err
		}
		return tx.First(&updated, "id = ?", item.ID).Error
	})
	return updated, modelCount, err
}

func (r *Repository) ModelDirectoryCategoryUsage(id string) (children int64, models int64, err error) {
	if err = r.db.Model(&model.ModelDirectoryCategory{}).Where("parent_id = ?", id).Count(&children).Error; err != nil {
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

// DeleteModelDirectoryCategoryCascade 在单一受锁事务中删除目录及其全部子目录，
// 并将关联的前台模型解绑回落为未分类，避免留下悬空目录引用。
func (r *Repository) DeleteModelDirectoryCategoryCascade(id string, now time.Time) ([]string, int64, error) {
	var deletedIDs []string
	var unassignedModelCount int64
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := r.lockModelDirectoryWrite(tx); err != nil {
			return err
		}
		var target model.ModelDirectoryCategory
		if err := tx.First(&target, "id = ?", id).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrModelDirectoryNotFound
			}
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
		return tx.Where("id IN ?", deletedIDs).Delete(&model.ModelDirectoryCategory{}).Error
	})
	if err != nil {
		return nil, 0, err
	}
	return deletedIDs, unassignedModelCount, nil
}

func (r *Repository) ReorderModelDirectoryCategories(items []ModelDirectoryCategoryOrderUpdate, now time.Time) error {
	ordered := slices.Clone(items)
	slices.SortFunc(ordered, func(a, b ModelDirectoryCategoryOrderUpdate) int {
		return strings.Compare(a.ID, b.ID)
	})
	return r.db.Transaction(func(tx *gorm.DB) error {
		if err := r.lockModelDirectoryWrite(tx); err != nil {
			return err
		}
		for _, item := range ordered {
			result := tx.Model(&model.ModelDirectoryCategory{}).
				Where("id = ?", item.ID).
				Updates(map[string]any{
					"sort_order": item.SortOrder,
					"updated_at": now,
				})
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != 1 {
				return ErrModelDirectoryNotFound
			}
		}
		return nil
	})
}

func (r *Repository) BatchUpdateLogicalModelsDirectory(modelIDs []string, directoryCategoryID string, now time.Time) (int64, []string, error) {
	var updatedCount int64
	skippedIDs := make([]string, 0)
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := r.lockModelDirectoryWrite(tx); err != nil {
			return err
		}
		if directoryCategoryID != "" {
			var category model.ModelDirectoryCategory
			if err := tx.Select("id").First(&category, "id = ?", directoryCategoryID).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return ErrModelDirectoryNotFound
				}
				return err
			}
		}
		var activeIDs []string
		if err := tx.Model(&model.LogicalModel{}).
			Where("id IN ? AND archived_at IS NULL", modelIDs).
			Pluck("id", &activeIDs).Error; err != nil {
			return err
		}
		activeSet := make(map[string]bool, len(activeIDs))
		for _, id := range activeIDs {
			activeSet[id] = true
		}
		for _, id := range modelIDs {
			if !activeSet[id] {
				skippedIDs = append(skippedIDs, id)
			}
		}
		if len(activeIDs) == 0 {
			updatedCount = 0
			return nil
		}
		result := tx.Model(&model.LogicalModel{}).
			Where("id IN ? AND archived_at IS NULL", activeIDs).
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
	return updatedCount, skippedIDs, err
}
