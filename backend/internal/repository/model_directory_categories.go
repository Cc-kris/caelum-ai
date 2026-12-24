package repository

import (
	"yingce/backend/internal/model"
)

func (r *Repository) ModelDirectoryCategories() ([]model.ModelDirectoryCategory, error) {
	if !r.db.Migrator().HasTable(&model.ModelDirectoryCategory{}) {
		return nil, nil
	}
	var items []model.ModelDirectoryCategory
	err := r.db.Order("sort_order ASC, created_at ASC").Find(&items).Error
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
	err = r.db.Model(&model.LogicalModel{}).Where("directory_category_id = ? AND archived_at IS NULL", id).Count(&models).Error
	return
}
