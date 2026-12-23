package repository

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

// ShopWorkSelfExclude identifies the work row currently being deleted so it does
// not block itself during reference protection checks.
type ShopWorkSelfExclude struct {
	SourceType string
	ID         string
}

// ShopVideoReplicationRunRow enriches a VideoReplicationRun with its parent project title.
type ShopVideoReplicationRunRow struct {
	model.VideoReplicationRun
	ProjectTitle string
}

func (r *Repository) ListAllEcommerceProjectsForUser(userID string) ([]model.EcommerceProject, error) {
	var rows []model.EcommerceProject
	err := r.db.Where("user_id = ?", userID).Order("created_at desc, id desc").Find(&rows).Error
	return rows, err
}

func (r *Repository) ListAllShopImageExecutionsForUser(userID string) ([]model.EcommerceExecution, error) {
	var rows []model.EcommerceExecution
	err := r.db.Where("user_id = ? AND source_module = ?", userID, "shop_image").
		Order("created_at desc, id desc").
		Find(&rows).Error
	return rows, err
}

func (r *Repository) ListAllShopBatchJobsForUser(userID string) ([]model.ShopBatchJob, error) {
	var rows []model.ShopBatchJob
	err := r.db.Where("user_id = ?", userID).Order("created_at desc, id desc").Find(&rows).Error
	return rows, err
}

func (r *Repository) ListAllVideoReplicationRunsForUser(userID string) ([]ShopVideoReplicationRunRow, error) {
	var runs []model.VideoReplicationRun
	if err := r.db.Where("user_id = ? AND (merged_resource_id <> '' OR comparison_resource_id <> '')", userID).Order("created_at desc, id desc").Find(&runs).Error; err != nil {
		return nil, err
	}
	titles := make(map[string]string, len(runs))
	if len(runs) > 0 {
		ids := make([]string, 0, len(runs))
		seen := make(map[string]struct{}, len(runs))
		for _, run := range runs {
			if _, ok := seen[run.ProjectID]; !ok && run.ProjectID != "" {
				seen[run.ProjectID] = struct{}{}
				ids = append(ids, run.ProjectID)
			}
		}
		if len(ids) > 0 {
			var projects []struct {
				ID    string
				Title string
			}
			if err := r.db.Model(&model.VideoReplicationProject{}).
				Select("id, title").
				Where("user_id = ? AND id IN ?", userID, ids).
				Scan(&projects).Error; err != nil {
				return nil, err
			}
			for _, p := range projects {
				titles[p.ID] = p.Title
			}
		}
	}
	out := make([]ShopVideoReplicationRunRow, len(runs))
	for i, run := range runs {
		out[i] = ShopVideoReplicationRunRow{
			VideoReplicationRun: run,
			ProjectTitle:        titles[run.ProjectID],
		}
	}
	return out, nil
}

func (r *Repository) ListAllShopClipProjectsForUser(userID string) ([]model.ShopClipProject, error) {
	var rows []model.ShopClipProject
	err := r.db.Where("user_id = ?", userID).Order("created_at desc, id desc").Find(&rows).Error
	return rows, err
}

func (r *Repository) EcommerceExecutionForUser(userID, id string) (*model.EcommerceExecution, error) {
	var row model.EcommerceExecution
	if err := r.db.First(&row, "id = ? AND user_id = ?", id, userID).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

func (r *Repository) DeleteEcommerceExecutionForUser(userID, id string) error {
	res := r.db.Where("id = ? AND user_id = ?", id, userID).Delete(&model.EcommerceExecution{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func (r *Repository) DeleteSingleEcommerceProjectForUser(userID, id string) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		var project model.EcommerceProject
		if err := tx.First(&project, "id = ? AND user_id = ?", id, userID).Error; err != nil {
			return err
		}
		if err := tx.Where("project_id = ? AND user_id = ?", id, userID).Delete(&model.EcommerceRound{}).Error; err != nil {
			return err
		}
		if err := tx.Where("project_id = ? AND user_id = ?", id, userID).Delete(&model.EcommerceCreativeRecommendation{}).Error; err != nil {
			return err
		}
		res := tx.Where("id = ? AND user_id = ?", id, userID).Delete(&model.EcommerceProject{})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		return nil
	})
}

func (r *Repository) DeleteShopBatchJobForUser(userID, id string) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		var job model.ShopBatchJob
		if err := tx.First(&job, "id = ? AND user_id = ?", id, userID).Error; err != nil {
			return err
		}
		if err := tx.Where("batch_id = ? AND user_id = ?", id, userID).Delete(&model.ShopBatchItem{}).Error; err != nil {
			return err
		}
		res := tx.Where("id = ? AND user_id = ?", id, userID).Delete(&model.ShopBatchJob{})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		return nil
	})
}

func (r *Repository) DeleteVideoReplicationRunForUser(userID, id string) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		var run model.VideoReplicationRun
		if err := tx.First(&run, "id = ? AND user_id = ?", id, userID).Error; err != nil {
			return err
		}
		if err := tx.Where("run_id = ? AND user_id = ?", id, userID).Delete(&model.VideoReplicationRunEvent{}).Error; err != nil {
			return err
		}
		if err := tx.Where("run_id = ? AND user_id = ?", id, userID).Delete(&model.VideoReplicationSegment{}).Error; err != nil {
			return err
		}
		res := tx.Where("id = ? AND user_id = ?", id, userID).Delete(&model.VideoReplicationRun{})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		return nil
	})
}

// ActiveTasksForUser returns queued/running general generation tasks owned by userID.
func (r *Repository) ActiveTasksForUser(userID string, limit int) ([]model.Task, error) {
	if limit <= 0 {
		limit = 20
	}
	var rows []model.Task
	err := r.db.Where("user_id = ? AND status IN ?", userID, []model.TaskStatus{model.TaskStatusQueued, model.TaskStatusRunning}).
		Order("updated_at desc, id desc").
		Limit(limit).
		Find(&rows).Error
	return rows, err
}

// ActiveVideoReplicationAnalysesForUser returns queued/running analyses and their parent project titles.
func (r *Repository) ActiveVideoReplicationAnalysesForUser(userID string, limit int) ([]model.VideoReplicationAnalysis, map[string]string, error) {
	if limit <= 0 {
		limit = 20
	}
	var rows []model.VideoReplicationAnalysis
	err := r.db.Where("user_id = ? AND status IN ?", userID, []string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}).
		Order("updated_at desc, id desc").
		Limit(limit).
		Find(&rows).Error
	if err != nil {
		return nil, nil, err
	}
	titles, err := r.videoReplicationProjectTitles(userID, extractVRAnalysisProjectIDs(rows))
	return rows, titles, err
}

// ActiveVideoReplicationRunsForUser returns queued/running runs and their parent project titles.
func (r *Repository) ActiveVideoReplicationRunsForUser(userID string, limit int) ([]model.VideoReplicationRun, map[string]string, error) {
	if limit <= 0 {
		limit = 20
	}
	var rows []model.VideoReplicationRun
	err := r.db.Where("user_id = ? AND status IN ?", userID, []string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}).
		Order("updated_at desc, id desc").
		Limit(limit).
		Find(&rows).Error
	if err != nil {
		return nil, nil, err
	}
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ProjectID)
	}
	titles, err := r.videoReplicationProjectTitles(userID, ids)
	return rows, titles, err
}

func extractVRAnalysisProjectIDs(rows []model.VideoReplicationAnalysis) []string {
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ProjectID)
	}
	return ids
}

func (r *Repository) videoReplicationProjectTitles(userID string, projectIDs []string) (map[string]string, error) {
	titles := make(map[string]string, len(projectIDs))
	if len(projectIDs) == 0 {
		return titles, nil
	}
	seen := make(map[string]struct{}, len(projectIDs))
	unique := make([]string, 0, len(projectIDs))
	for _, id := range projectIDs {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; !ok {
			seen[id] = struct{}{}
			unique = append(unique, id)
		}
	}
	if len(unique) == 0 {
		return titles, nil
	}
	var projects []struct {
		ID    string
		Title string
	}
	if err := r.db.Model(&model.VideoReplicationProject{}).
		Select("id, title").
		Where("user_id = ? AND id IN ?", userID, unique).
		Scan(&projects).Error; err != nil {
		return nil, err
	}
	for _, p := range projects {
		titles[p.ID] = p.Title
	}
	return titles, nil
}

// ShopWorkAssetID deterministically derives a per-(user, resource) asset catalog ID
// so repeated save-to-assets calls are strictly idempotent without copying physical files.
func ShopWorkAssetID(userID, resourceID string) string {
	sum := sha256.Sum256([]byte(userID + "\x00" + resourceID))
	return "sa-" + hex.EncodeToString(sum[:12])
}

// EnsureResourceAssetReference creates an Asset + AssetVersion + AssetRepresentation
// referencing an existing owned Resource without duplicating the Resource or file bytes.
// Returns (assetID, created, err).
func (r *Repository) EnsureResourceAssetReference(userID string, resource *model.Resource, folderID, versionID, repID string) (string, bool, error) {
	assetID := ShopWorkAssetID(userID, resource.ID)
	var created bool
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var existing model.Asset
		err := tx.First(&existing, "id = ? AND user_id = ?", assetID, userID).Error
		if err == nil {
			created = false
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}

		now := time.Now().UTC()
		kind := strings.ToLower(strings.TrimSpace(resource.Kind))
		if kind == "" {
			kind = "image"
		}
		title := strings.TrimSpace(path.Base(resource.ObjectKey))
		if title == "" || title == "." || title == "/" {
			title = resource.ID
		}
		payloadMap := map[string]any{
			"id":         assetID,
			"kind":       kind,
			"title":      title,
			"storageKey": "resource:" + resource.ID,
			"resourceId": resource.ID,
			"mimeType":   resource.MimeType,
			"width":      resource.Width,
			"height":     resource.Height,
			"durationMs": resource.DurationMs,
			"source":     "shop-works",
			"createdAt":  now.Format(time.RFC3339Nano),
			"updatedAt":  now.Format(time.RFC3339Nano),
		}
		if folderID != "" {
			payloadMap["folderId"] = folderID
		}
		payloadBytes, err := json.Marshal(payloadMap)
		if err != nil {
			return err
		}
		asset := model.Asset{
			CreatedBy:        userID,
			ID:               assetID,
			UserID:           userID,
			FolderID:         folderID,
			Kind:             kind,
			Category:         model.AssetCategoryMaterial,
			Status:           model.AssetVersionStatusConfirmed,
			PrimaryVersionID: versionID,
			Title:            title,
			PayloadJSON:      string(payloadBytes),
			CreatedAt:        now,
			UpdatedAt:        now,
		}
		if err := tx.Create(&asset).Error; err != nil {
			return err
		}
		defBytes, err := json.Marshal(map[string]any{"storageKey": "resource:" + resource.ID, "resourceId": resource.ID})
		if err != nil {
			return err
		}
		version := model.AssetVersion{
			ID:             versionID,
			AssetID:        assetID,
			Version:        1,
			Status:         model.AssetVersionStatusConfirmed,
			DefinitionJSON: string(defBytes),
			CreatedAt:      now,
			UpdatedAt:      now,
		}
		if err := tx.Create(&version).Error; err != nil {
			return err
		}
		mediaType := strings.TrimSpace(resource.MimeType)
		if mediaType == "" {
			mediaType = kind
		}
		rep := model.AssetRepresentation{
			ID:             repID,
			AssetVersionID: versionID,
			ResourceID:     resource.ID,
			MediaType:      mediaType,
			Role:           "primary",
			MetadataJSON:   "{}",
			CreatedAt:      now,
		}
		if err := tx.Create(&rep).Error; err != nil {
			return err
		}
		created = true
		return nil
	})
	return assetID, created, err
}
