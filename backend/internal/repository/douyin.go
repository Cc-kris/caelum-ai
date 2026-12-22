package repository

import (
	"errors"
	"strings"
	"time"

	"yingce/backend/internal/model"

	"gorm.io/gorm"
)

// DouyinHotItemListFilter defines list/filter/sort parameters for douyin_hot_items queries.
type DouyinHotItemListFilter struct {
	Category       string
	Period         string
	Sort           string
	Query          string
	Page           int
	PageSize       int
	IncludeBlocked bool
}

// ListPublicDouyinHotItems returns unblocked hot items matching filter criteria.
// Public list queries always enforce WHERE blocked = false.
func (r *Repository) ListPublicDouyinHotItems(filter DouyinHotItemListFilter, now time.Time) ([]model.DouyinHotItem, int64, error) {
	filter.IncludeBlocked = false
	return r.listDouyinHotItems(filter, now)
}

// ListDouyinHotItemsAdmin returns hot items including blocked rows when IncludeBlocked is true.
func (r *Repository) ListDouyinHotItemsAdmin(filter DouyinHotItemListFilter, now time.Time) ([]model.DouyinHotItem, int64, error) {
	return r.listDouyinHotItems(filter, now)
}

func (r *Repository) listDouyinHotItems(filter DouyinHotItemListFilter, now time.Time) ([]model.DouyinHotItem, int64, error) {
	if now.IsZero() {
		now = time.Now()
	}
	page := filter.Page
	if page < 1 {
		page = 1
	}
	pageSize := filter.PageSize
	if pageSize < 1 {
		pageSize = 20
	}
	if pageSize > 100 {
		pageSize = 100
	}

	db := r.db.Model(&model.DouyinHotItem{})
	if !filter.IncludeBlocked {
		db = db.Where("blocked = ?", false)
	}
	if category := strings.TrimSpace(filter.Category); category != "" {
		db = db.Where("category = ?", category)
	}
	if cutoff := douyinPeriodCutoff(filter.Period, now); cutoff != nil {
		db = db.Where("published_at >= ?", *cutoff)
	}
	if q := strings.TrimSpace(filter.Query); q != "" {
		pattern := "%" + escapeLike(strings.ToLower(q)) + "%"
		db = db.Where(`(LOWER(title) LIKE ? ESCAPE '\' OR LOWER(author_name) LIKE ? ESCAPE '\')`, pattern, pattern)
	}

	var total int64
	if err := db.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	orderClause := "sales_score DESC, published_at DESC, id ASC"
	switch strings.ToLower(strings.TrimSpace(filter.Sort)) {
	case "digg":
		orderClause = "digg_count DESC, published_at DESC, id ASC"
	case "latest":
		orderClause = "published_at DESC, sales_score DESC, id ASC"
	case "sales", "":
		orderClause = "sales_score DESC, published_at DESC, id ASC"
	}

	var items []model.DouyinHotItem
	offset := (page - 1) * pageSize
	if err := db.Order(orderClause).Offset(offset).Limit(pageSize).Find(&items).Error; err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

func douyinPeriodCutoff(period string, now time.Time) *time.Time {
	var d time.Duration
	switch strings.ToLower(strings.TrimSpace(period)) {
	case "24h":
		d = 24 * time.Hour
	case "7d":
		d = 7 * 24 * time.Hour
	case "30d":
		d = 30 * 24 * time.Hour
	default:
		return nil
	}
	cutoff := now.Add(-d)
	return &cutoff
}

// GetDouyinHotItem returns a hot item by primary key regardless of blocked state
// so existing video replication projects referencing douyin_item_id remain readable.
func (r *Repository) GetDouyinHotItem(id string) (*model.DouyinHotItem, error) {
	var item model.DouyinHotItem
	if err := r.db.First(&item, "id = ?", strings.TrimSpace(id)).Error; err != nil {
		return nil, err
	}
	return &item, nil
}

// UpsertDouyinHotItem inserts or updates a hot item keyed by external_id while preserving
// local ID, blocked state, and cached resource IDs on existing rows.
func (r *Repository) UpsertDouyinHotItem(item *model.DouyinHotItem) (*model.DouyinHotItem, bool, error) {
	if item == nil {
		return nil, false, errors.New("douyin hot item is nil")
	}
	var saved model.DouyinHotItem
	created := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var existing model.DouyinHotItem
		lookupErr := tx.Where("external_id = ?", item.ExternalID).First(&existing).Error
		if errors.Is(lookupErr, gorm.ErrRecordNotFound) {
			if err := tx.Create(item).Error; err != nil {
				return err
			}
			saved = *item
			created = true
			return nil
		}
		if lookupErr != nil {
			return lookupErr
		}
		updates := map[string]any{
			"category":          item.Category,
			"title":             item.Title,
			"author_name":       item.AuthorName,
			"author_avatar_url": item.AuthorAvatarURL,
			"video_url":         item.VideoURL,
			"cover_url":         item.CoverURL,
			"duration_ms":       item.DurationMs,
			"sales_score":       item.SalesScore,
			"digg_count":        item.DiggCount,
			"comment_count":     item.CommentCount,
			"share_count":       item.ShareCount,
			"raw_json":          item.RawJSON,
			"published_at":      item.PublishedAt,
			"synced_at":         item.SyncedAt,
			"updated_at":        item.UpdatedAt,
		}
		if item.CoverResourceID != "" && existing.CoverResourceID == "" {
			updates["cover_resource_id"] = item.CoverResourceID
		}
		if item.CachedVideoResourceID != "" && existing.CachedVideoResourceID == "" {
			updates["cached_video_resource_id"] = item.CachedVideoResourceID
		}
		if err := tx.Model(&model.DouyinHotItem{}).Where("id = ?", existing.ID).Updates(updates).Error; err != nil {
			return err
		}
		return tx.First(&saved, "id = ?", existing.ID).Error
	})
	if err != nil {
		return nil, false, err
	}
	return &saved, created, nil
}

// UpdateDouyinHotItemBlocked flips the blocked flag without deleting the row.
func (r *Repository) UpdateDouyinHotItemBlocked(id string, blocked bool, updatedAt time.Time) (*model.DouyinHotItem, error) {
	id = strings.TrimSpace(id)
	var item model.DouyinHotItem
	err := r.db.Transaction(func(tx *gorm.DB) error {
		res := tx.Model(&model.DouyinHotItem{}).Where("id = ?", id).Updates(map[string]any{
			"blocked":    blocked,
			"updated_at": updatedAt,
		})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		return tx.First(&item, "id = ?", id).Error
	})
	if err != nil {
		return nil, err
	}
	return &item, nil
}

// UpdateDouyinHotItemCoverResource stores the locally cached cover resource ID.
func (r *Repository) UpdateDouyinHotItemCoverResource(id string, resourceID string, updatedAt time.Time) error {
	return r.db.Model(&model.DouyinHotItem{}).Where("id = ?", strings.TrimSpace(id)).Updates(map[string]any{
		"cover_resource_id": strings.TrimSpace(resourceID),
		"updated_at":        updatedAt,
	}).Error
}

// UpdateDouyinHotItemCachedVideoResource stores the locally cached video resource ID.
func (r *Repository) UpdateDouyinHotItemCachedVideoResource(id string, resourceID string, updatedAt time.Time) error {
	return r.db.Model(&model.DouyinHotItem{}).Where("id = ?", strings.TrimSpace(id)).Updates(map[string]any{
		"cached_video_resource_id": strings.TrimSpace(resourceID),
		"updated_at":               updatedAt,
	}).Error
}

// GetDouyinHotAnalysisByItemID retrieves the analysis report for a hot item.
func (r *Repository) GetDouyinHotAnalysisByItemID(itemID string) (*model.DouyinHotAnalysis, error) {
	var analysis model.DouyinHotAnalysis
	if err := r.db.First(&analysis, "item_id = ?", strings.TrimSpace(itemID)).Error; err != nil {
		return nil, err
	}
	return &analysis, nil
}

// UpsertDouyinHotAnalysis creates or updates the analysis report for a hot item.
func (r *Repository) UpsertDouyinHotAnalysis(analysis *model.DouyinHotAnalysis) error {
	if analysis == nil {
		return errors.New("douyin hot analysis is nil")
	}
	return r.db.Transaction(func(tx *gorm.DB) error {
		var existing model.DouyinHotAnalysis
		err := tx.First(&existing, "item_id = ?", analysis.ItemID).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return tx.Create(analysis).Error
		}
		if err != nil {
			return err
		}
		return tx.Model(&model.DouyinHotAnalysis{}).Where("id = ?", existing.ID).Updates(map[string]any{
			"summary":             analysis.Summary,
			"hooks_json":          analysis.HooksJSON,
			"script_outline_json": analysis.ScriptOutlineJSON,
			"metrics_json":        analysis.MetricsJSON,
			"raw_json":            analysis.RawJSON,
			"status":              analysis.Status,
			"updated_at":          analysis.UpdatedAt,
		}).Error
	})
}

// ListDouyinSyncConfigs returns all category sync configs ordered by category.
func (r *Repository) ListDouyinSyncConfigs() ([]model.DouyinSyncConfig, error) {
	var rows []model.DouyinSyncConfig
	if err := r.db.Order("category ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// GetDouyinSyncConfigByCategory loads a single category sync config.
func (r *Repository) GetDouyinSyncConfigByCategory(category string) (*model.DouyinSyncConfig, error) {
	var row model.DouyinSyncConfig
	if err := r.db.First(&row, "category = ?", strings.TrimSpace(category)).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

// SaveDouyinSyncConfigs upserts category sync configs by category key.
func (r *Repository) SaveDouyinSyncConfigs(configs []model.DouyinSyncConfig) ([]model.DouyinSyncConfig, error) {
	err := r.db.Transaction(func(tx *gorm.DB) error {
		for _, cfg := range configs {
			var existing model.DouyinSyncConfig
			lookupErr := tx.First(&existing, "category = ?", cfg.Category).Error
			if errors.Is(lookupErr, gorm.ErrRecordNotFound) {
				if err := tx.Create(&cfg).Error; err != nil {
					return err
				}
				continue
			}
			if lookupErr != nil {
				return lookupErr
			}
			if err := tx.Model(&model.DouyinSyncConfig{}).Where("id = ?", existing.ID).Updates(map[string]any{
				"label":            cfg.Label,
				"enabled":          cfg.Enabled,
				"interval_minutes": cfg.IntervalMinutes,
				"max_items":        cfg.MaxItems,
				"params_json":      cfg.ParamsJSON,
				"updated_at":       cfg.UpdatedAt,
			}).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return r.ListDouyinSyncConfigs()
}

// UpdateDouyinSyncConfigLastSynced records the last successful sync timestamp for a category.
func (r *Repository) UpdateDouyinSyncConfigLastSynced(category string, syncedAt time.Time) error {
	return r.db.Model(&model.DouyinSyncConfig{}).Where("category = ?", strings.TrimSpace(category)).Updates(map[string]any{
		"last_synced_at": syncedAt,
		"updated_at":     syncedAt,
	}).Error
}

// CreateDouyinSyncRun inserts a new sync run log entry.
func (r *Repository) CreateDouyinSyncRun(run *model.DouyinSyncRun) error {
	return r.db.Create(run).Error
}

// FinishDouyinSyncRun finalizes a sync run log entry with status and counts.
func (r *Repository) FinishDouyinSyncRun(id string, status string, fetchedCount int, upsertedCount int, errMsg string, finishedAt time.Time) error {
	return r.db.Model(&model.DouyinSyncRun{}).Where("id = ?", strings.TrimSpace(id)).Updates(map[string]any{
		"status":         status,
		"fetched_count":  fetchedCount,
		"upserted_count": upsertedCount,
		"error_message":  errMsg,
		"finished_at":    finishedAt,
	}).Error
}

// ListDouyinSyncRuns returns paginated sync runs ordered newest first.
func (r *Repository) ListDouyinSyncRuns(page int, pageSize int) ([]model.DouyinSyncRun, int64, error) {
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	}
	if pageSize > 100 {
		pageSize = 100
	}
	db := r.db.Model(&model.DouyinSyncRun{})
	var total int64
	if err := db.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var runs []model.DouyinSyncRun
	if err := db.Order("started_at DESC, id DESC").Offset((page - 1) * pageSize).Limit(pageSize).Find(&runs).Error; err != nil {
		return nil, 0, err
	}
	return runs, total, nil
}

// DouyinBookmarkedItemIDs returns the subset of itemIDs bookmarked by userID.
func (r *Repository) DouyinBookmarkedItemIDs(userID string, itemIDs []string) (map[string]bool, error) {
	result := make(map[string]bool)
	userID = strings.TrimSpace(userID)
	if userID == "" || len(itemIDs) == 0 {
		return result, nil
	}
	var rows []model.DouyinUserBookmark
	if err := r.db.Select("item_id").Where("user_id = ? AND item_id IN ?", userID, itemIDs).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		result[row.ItemID] = true
	}
	return result, nil
}

// ToggleDouyinBookmark toggles a user's bookmark for an item and returns the new state.
func (r *Repository) ToggleDouyinBookmark(userID string, itemID string, newID string, now time.Time) (bool, error) {
	bookmarked := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var existing model.DouyinUserBookmark
		lookupErr := tx.Where("user_id = ? AND item_id = ?", userID, itemID).First(&existing).Error
		if lookupErr == nil {
			if err := tx.Delete(&existing).Error; err != nil {
				return err
			}
			bookmarked = false
			return nil
		}
		if !errors.Is(lookupErr, gorm.ErrRecordNotFound) {
			return lookupErr
		}
		row := model.DouyinUserBookmark{
			ID:        newID,
			UserID:    userID,
			ItemID:    itemID,
			CreatedAt: now,
		}
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		bookmarked = true
		return nil
	})
	if err != nil {
		return false, err
	}
	return bookmarked, nil
}
