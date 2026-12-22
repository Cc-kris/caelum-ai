package repository

import (
	"errors"
	"time"

	"yingce/backend/internal/model"

	"gorm.io/gorm"
)

// CreateShopScriptCharacter persists a new host/presenter character owned by its UserID.
func (r *Repository) CreateShopScriptCharacter(character *model.ShopScriptCharacter) error {
	return r.db.Create(character).Error
}

// ListShopScriptCharacters returns all script characters owned by userID, most recently updated first.
func (r *Repository) ListShopScriptCharacters(userID string) ([]model.ShopScriptCharacter, error) {
	var items []model.ShopScriptCharacter
	if err := r.db.Where("user_id = ?", userID).
		Order("updated_at desc, id desc").
		Find(&items).Error; err != nil {
		return nil, err
	}
	return items, nil
}

// ShopScriptCharacterForUser loads a single script character owned by userID.
func (r *Repository) ShopScriptCharacterForUser(userID, id string) (*model.ShopScriptCharacter, error) {
	var item model.ShopScriptCharacter
	if err := r.db.Where("id = ? AND user_id = ?", id, userID).First(&item).Error; err != nil {
		return nil, err
	}
	return &item, nil
}

// UpdateShopScriptCharacter updates mutable fields of a user-owned character.
func (r *Repository) UpdateShopScriptCharacter(character *model.ShopScriptCharacter) error {
	result := r.db.Model(&model.ShopScriptCharacter{}).
		Where("id = ? AND user_id = ?", character.ID, character.UserID).
		Updates(map[string]any{
			"name":               character.Name,
			"persona":            character.Persona,
			"tone":               character.Tone,
			"avatar_resource_id": character.AvatarResourceID,
			"voice_id":           character.VoiceID,
			"metadata_json":      character.MetadataJSON,
			"updated_at":         character.UpdatedAt,
		})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

// DeleteShopScriptCharacter deletes a user-owned character and detaches any
// referencing script projects by clearing character_id while preserving their
// character_snapshot_json text persona snapshot.
func (r *Repository) DeleteShopScriptCharacter(userID, id string) (int64, error) {
	var detached int64
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var existing model.ShopScriptCharacter
		if err := tx.Select("id").Where("id = ? AND user_id = ?", id, userID).First(&existing).Error; err != nil {
			return err
		}
		detachRes := tx.Model(&model.ShopScriptProject{}).
			Where("user_id = ? AND character_id = ?", userID, id).
			Updates(map[string]any{
				"character_id": "",
				"updated_at":   time.Now(),
			})
		if detachRes.Error != nil {
			return detachRes.Error
		}
		detached = detachRes.RowsAffected
		delRes := tx.Where("id = ? AND user_id = ?", id, userID).Delete(&model.ShopScriptCharacter{})
		if delRes.Error != nil {
			return delRes.Error
		}
		if delRes.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return detached, nil
}

// CreateShopScriptProject persists a new structured script project owned by its UserID.
func (r *Repository) CreateShopScriptProject(project *model.ShopScriptProject) error {
	return r.db.Create(project).Error
}

// ListShopScriptProjects returns a paginated list of script projects owned by userID.
func (r *Repository) ListShopScriptProjects(userID string, limit, offset int) ([]model.ShopScriptProject, int64, error) {
	var total int64
	query := r.db.Model(&model.ShopScriptProject{}).Where("user_id = ?", userID)
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var items []model.ShopScriptProject
	if err := query.Order("updated_at desc, id desc").Limit(limit).Offset(offset).Find(&items).Error; err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

// ShopScriptProjectForUser loads a single script project owned by userID.
func (r *Repository) ShopScriptProjectForUser(userID, id string) (*model.ShopScriptProject, error) {
	var item model.ShopScriptProject
	if err := r.db.Where("id = ? AND user_id = ?", id, userID).First(&item).Error; err != nil {
		return nil, err
	}
	return &item, nil
}

// UpdateShopScriptProject updates mutable fields of a user-owned script project.
func (r *Repository) UpdateShopScriptProject(project *model.ShopScriptProject) error {
	result := r.db.Model(&model.ShopScriptProject{}).
		Where("id = ? AND user_id = ?", project.ID, project.UserID).
		Updates(map[string]any{
			"title":                   project.Title,
			"product_info_json":       project.ProductInfoJSON,
			"director_method":         project.DirectorMethod,
			"selected_skills_json":    project.SelectedSkillsJSON,
			"character_id":            project.CharacterID,
			"character_snapshot_json": project.CharacterSnapshotJSON,
			"shots_json":              project.ShotsJSON,
			"total_duration_sec":      project.TotalDurationSec,
			"status":                  project.Status,
			"updated_at":              project.UpdatedAt,
		})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

// DeleteShopScriptProject removes a user-owned script project.
func (r *Repository) DeleteShopScriptProject(userID, id string) error {
	result := r.db.Where("id = ? AND user_id = ?", id, userID).Delete(&model.ShopScriptProject{})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

// ShopScriptErrNotFound reports whether err represents a missing user-owned script record.
func ShopScriptErrNotFound(err error) bool {
	return errors.Is(err, gorm.ErrRecordNotFound)
}
