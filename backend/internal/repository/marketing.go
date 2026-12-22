package repository

import (
	"errors"
	"strings"
	"time"

	"yingce/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// EnsureMarketingPlatformConfigs idempotently seeds default platform configs
// without overwriting admin-edited availability, sort order, or rules.
func (r *Repository) EnsureMarketingPlatformConfigs(defaults []model.MarketingPlatformConfig) error {
	if len(defaults) == 0 {
		return nil
	}
	now := time.Now()
	rows := make([]model.MarketingPlatformConfig, len(defaults))
	for i, item := range defaults {
		if item.ID == "" {
			item.ID = newRepositoryID()
		}
		if item.CreatedAt.IsZero() {
			item.CreatedAt = now
		}
		if item.UpdatedAt.IsZero() {
			item.UpdatedAt = now
		}
		rows[i] = item
	}
	return r.db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "platform_key"}},
		DoNothing: true,
	}).Create(&rows).Error
}

func (r *Repository) ListMarketingPlatformConfigs(enabledOnly bool) ([]model.MarketingPlatformConfig, error) {
	query := r.db.Model(&model.MarketingPlatformConfig{})
	if enabledOnly {
		query = query.Where("enabled = ?", true)
	}
	var items []model.MarketingPlatformConfig
	err := query.Order("sort_order asc, platform_key asc").Find(&items).Error
	return items, err
}

func (r *Repository) GetMarketingPlatformConfig(platformKey string) (*model.MarketingPlatformConfig, error) {
	var item model.MarketingPlatformConfig
	err := r.db.First(&item, "platform_key = ?", strings.TrimSpace(platformKey)).Error
	if err != nil {
		return nil, err
	}
	return &item, nil
}

func (r *Repository) UpsertMarketingPlatformConfig(cfg *model.MarketingPlatformConfig) error {
	if cfg == nil {
		return errors.New("平台配置为空")
	}
	now := time.Now()
	var existing model.MarketingPlatformConfig
	err := r.db.First(&existing, "platform_key = ?", strings.TrimSpace(cfg.PlatformKey)).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		if cfg.ID == "" {
			cfg.ID = newRepositoryID()
		}
		if cfg.CreatedAt.IsZero() {
			cfg.CreatedAt = now
		}
		cfg.UpdatedAt = now
		return r.db.Create(cfg).Error
	}
	if err != nil {
		return err
	}
	updates := map[string]any{
		"enabled":    cfg.Enabled,
		"sort_order": cfg.SortOrder,
		"updated_at": now,
	}
	if name := strings.TrimSpace(cfg.Name); name != "" {
		updates["name"] = name
	}
	if strings.TrimSpace(cfg.RulesJSON) != "" {
		updates["rules_json"] = cfg.RulesJSON
	}
	if err := r.db.Model(&model.MarketingPlatformConfig{}).Where("id = ?", existing.ID).Updates(updates).Error; err != nil {
		return err
	}
	return r.db.First(cfg, "id = ?", existing.ID).Error
}

func (r *Repository) GetMarketingModelSetting(scope string) (*model.MarketingModelSetting, error) {
	var setting model.MarketingModelSetting
	err := r.db.First(&setting, "scope = ?", strings.TrimSpace(scope)).Error
	if err != nil {
		return nil, err
	}
	return &setting, nil
}

func (r *Repository) UpsertMarketingModelSetting(setting *model.MarketingModelSetting) error {
	if setting == nil {
		return errors.New("营销模型设置为空")
	}
	now := time.Now()
	var existing model.MarketingModelSetting
	err := r.db.First(&existing, "scope = ?", strings.TrimSpace(setting.Scope)).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		if setting.ID == "" {
			setting.ID = newRepositoryID()
		}
		if setting.CreatedAt.IsZero() {
			setting.CreatedAt = now
		}
		setting.UpdatedAt = now
		return r.db.Create(setting).Error
	}
	if err != nil {
		return err
	}
	updates := map[string]any{
		"copy_model_id":  setting.CopyModelID,
		"cover_model_id": setting.CoverModelID,
		"config_json":    setting.ConfigJSON,
		"updated_by":     setting.UpdatedBy,
		"updated_at":     now,
	}
	if err := r.db.Model(&model.MarketingModelSetting{}).Where("id = ?", existing.ID).Updates(updates).Error; err != nil {
		return err
	}
	return r.db.First(setting, "id = ?", existing.ID).Error
}

func (r *Repository) CreateMarketingCampaign(campaign *model.MarketingCampaign) error {
	if campaign == nil {
		return errors.New("营销主题包为空")
	}
	now := time.Now()
	if campaign.ID == "" {
		campaign.ID = newRepositoryID()
	}
	if campaign.CreatedAt.IsZero() {
		campaign.CreatedAt = now
	}
	campaign.UpdatedAt = now
	return r.db.Create(campaign).Error
}

func (r *Repository) GetMarketingCampaign(id string) (*model.MarketingCampaign, error) {
	var campaign model.MarketingCampaign
	err := r.db.First(&campaign, "id = ?", strings.TrimSpace(id)).Error
	if err != nil {
		return nil, err
	}
	return &campaign, nil
}

func (r *Repository) ListMarketingCampaigns(userID string, status string, queryText string, limit int, offset int) ([]model.MarketingCampaign, int64, error) {
	query := r.db.Model(&model.MarketingCampaign{}).Where("user_id = ?", strings.TrimSpace(userID))
	if s := strings.TrimSpace(status); s != "" {
		query = query.Where("status = ?", s)
	}
	if kw := strings.TrimSpace(queryText); kw != "" {
		pattern := "%" + strings.ToLower(kw) + "%"
		query = query.Where("lower(title) LIKE ? OR lower(product_summary) LIKE ?", pattern, pattern)
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var items []model.MarketingCampaign
	err := query.Order("updated_at desc, id desc").Limit(limit).Offset(offset).Find(&items).Error
	return items, total, err
}

func (r *Repository) UpdateMarketingCampaign(campaign *model.MarketingCampaign) error {
	if campaign == nil {
		return errors.New("营销主题包为空")
	}
	campaign.UpdatedAt = time.Now()
	result := r.db.Model(&model.MarketingCampaign{}).
		Where("id = ? AND user_id = ?", campaign.ID, campaign.UserID).
		Updates(map[string]any{
			"title":           campaign.Title,
			"product_summary": campaign.ProductSummary,
			"source_json":     campaign.SourceJSON,
			"status":          campaign.Status,
			"updated_at":      campaign.UpdatedAt,
		})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func (r *Repository) DeleteMarketingCampaign(id string, userID string) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		result := tx.Where("id = ? AND user_id = ?", strings.TrimSpace(id), strings.TrimSpace(userID)).
			Delete(&model.MarketingCampaign{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		if err := tx.Where("campaign_id = ?", strings.TrimSpace(id)).Delete(&model.MarketingAsset{}).Error; err != nil {
			return err
		}
		return tx.Where("campaign_id = ?", strings.TrimSpace(id)).Delete(&model.MarketingPlatformDraft{}).Error
	})
}

func (r *Repository) ListMarketingAssets(campaignID string) ([]model.MarketingAsset, error) {
	var items []model.MarketingAsset
	err := r.db.Where("campaign_id = ?", strings.TrimSpace(campaignID)).
		Order("sort_order asc, created_at asc, id asc").
		Find(&items).Error
	return items, err
}

func (r *Repository) ListMarketingAssetsByCampaignIDs(campaignIDs []string) ([]model.MarketingAsset, error) {
	if len(campaignIDs) == 0 {
		return []model.MarketingAsset{}, nil
	}
	var items []model.MarketingAsset
	err := r.db.Where("campaign_id IN ?", campaignIDs).
		Order("campaign_id asc, sort_order asc, created_at asc, id asc").
		Find(&items).Error
	return items, err
}

func (r *Repository) ReplaceMarketingAssets(campaignID string, userID string, assets []model.MarketingAsset) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("campaign_id = ? AND user_id = ?", strings.TrimSpace(campaignID), strings.TrimSpace(userID)).
			Delete(&model.MarketingAsset{}).Error; err != nil {
			return err
		}
		if len(assets) == 0 {
			return nil
		}
		now := time.Now()
		for i := range assets {
			if assets[i].ID == "" {
				assets[i].ID = newRepositoryID()
			}
			assets[i].CampaignID = strings.TrimSpace(campaignID)
			assets[i].UserID = strings.TrimSpace(userID)
			if assets[i].Kind == "" {
				assets[i].Kind = "image"
			}
			if assets[i].CreatedAt.IsZero() {
				assets[i].CreatedAt = now
			}
		}
		return tx.Create(&assets).Error
	})
}

func (r *Repository) GetMarketingPlatformDraft(campaignID string, platformKey string) (*model.MarketingPlatformDraft, error) {
	var draft model.MarketingPlatformDraft
	err := r.db.First(&draft, "campaign_id = ? AND platform_key = ?", strings.TrimSpace(campaignID), strings.TrimSpace(platformKey)).Error
	if err != nil {
		return nil, err
	}
	return &draft, nil
}

func (r *Repository) GetMarketingPlatformDraftByID(id string) (*model.MarketingPlatformDraft, error) {
	var draft model.MarketingPlatformDraft
	err := r.db.First(&draft, "id = ?", strings.TrimSpace(id)).Error
	if err != nil {
		return nil, err
	}
	return &draft, nil
}

func (r *Repository) ListMarketingPlatformDrafts(campaignID string) ([]model.MarketingPlatformDraft, error) {
	var items []model.MarketingPlatformDraft
	err := r.db.Where("campaign_id = ?", strings.TrimSpace(campaignID)).
		Order("platform_key asc").
		Find(&items).Error
	return items, err
}

func (r *Repository) ListMarketingPlatformDraftsByCampaignIDs(campaignIDs []string) ([]model.MarketingPlatformDraft, error) {
	if len(campaignIDs) == 0 {
		return []model.MarketingPlatformDraft{}, nil
	}
	var items []model.MarketingPlatformDraft
	err := r.db.Where("campaign_id IN ?", campaignIDs).
		Order("campaign_id asc, platform_key asc").
		Find(&items).Error
	return items, err
}

// UpsertMarketingPlatformDraft creates a new draft at version 1 or updates an
// existing (campaign_id, platform_key) draft while incrementing version.
func (r *Repository) UpsertMarketingPlatformDraft(draft *model.MarketingPlatformDraft) (*model.MarketingPlatformDraft, error) {
	if draft == nil {
		return nil, errors.New("平台草稿为空")
	}
	var out model.MarketingPlatformDraft
	err := r.db.Transaction(func(tx *gorm.DB) error {
		now := time.Now()
		var existing model.MarketingPlatformDraft
		lookupErr := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&existing, "campaign_id = ? AND platform_key = ?", strings.TrimSpace(draft.CampaignID), strings.TrimSpace(draft.PlatformKey)).Error
		if errors.Is(lookupErr, gorm.ErrRecordNotFound) {
			created := *draft
			if created.ID == "" {
				created.ID = newRepositoryID()
			}
			created.Version = 1
			created.CreatedAt = now
			created.UpdatedAt = now
			if err := tx.Create(&created).Error; err != nil {
				return err
			}
			out = created
			return nil
		}
		if lookupErr != nil {
			return lookupErr
		}
		nextVersion := existing.Version + 1
		if nextVersion < 1 {
			nextVersion = 1
		}
		updates := map[string]any{
			"title":             draft.Title,
			"content":           draft.Content,
			"tags_json":         draft.TagsJSON,
			"cover_resource_id": draft.CoverResourceID,
			"extra_json":        draft.ExtraJSON,
			"version":           nextVersion,
			"updated_at":        now,
		}
		if err := tx.Model(&model.MarketingPlatformDraft{}).Where("id = ?", existing.ID).Updates(updates).Error; err != nil {
			return err
		}
		return tx.First(&out, "id = ?", existing.ID).Error
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

func (r *Repository) CreateMarketingDevice(device *model.MarketingDevice) error {
	if device == nil {
		return errors.New("设备记录为空")
	}
	now := time.Now()
	if device.ID == "" {
		device.ID = newRepositoryID()
	}
	if device.Status == "" {
		device.Status = model.MarketingDeviceStatusActive
	}
	if device.CreatedAt.IsZero() {
		device.CreatedAt = now
	}
	device.UpdatedAt = now
	return r.db.Create(device).Error
}

func (r *Repository) GetMarketingDevice(id string) (*model.MarketingDevice, error) {
	var device model.MarketingDevice
	err := r.db.First(&device, "id = ?", strings.TrimSpace(id)).Error
	if err != nil {
		return nil, err
	}
	return &device, nil
}

func (r *Repository) GetMarketingDeviceByTokenHash(tokenHash string) (*model.MarketingDevice, error) {
	var device model.MarketingDevice
	err := r.db.First(&device, "token_hash = ?", strings.TrimSpace(tokenHash)).Error
	if err != nil {
		return nil, err
	}
	return &device, nil
}

func (r *Repository) ListMarketingDevicesByUser(userID string) ([]model.MarketingDevice, error) {
	var items []model.MarketingDevice
	err := r.db.Where("user_id = ?", strings.TrimSpace(userID)).
		Order("updated_at desc, id desc").
		Find(&items).Error
	return items, err
}

func (r *Repository) ListMarketingDevicesAdmin(status string, queryText string, limit int, offset int) ([]model.MarketingDevice, int64, error) {
	query := r.db.Model(&model.MarketingDevice{})
	if s := strings.TrimSpace(status); s != "" {
		query = query.Where("status = ?", s)
	}
	if kw := strings.TrimSpace(queryText); kw != "" {
		pattern := "%" + strings.ToLower(kw) + "%"
		query = query.Where("lower(device_name) LIKE ? OR lower(browser_info) LIKE ? OR lower(user_id) LIKE ?", pattern, pattern, pattern)
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var items []model.MarketingDevice
	err := query.Order("updated_at desc, id desc").Limit(limit).Offset(offset).Find(&items).Error
	return items, total, err
}

func (r *Repository) UpdateMarketingDevice(device *model.MarketingDevice) error {
	if device == nil {
		return errors.New("设备记录为空")
	}
	device.UpdatedAt = time.Now()
	return r.db.Save(device).Error
}

func (r *Repository) TouchMarketingDeviceHeartbeat(id string, at time.Time) error {
	return r.db.Model(&model.MarketingDevice{}).
		Where("id = ? AND status = ?", strings.TrimSpace(id), model.MarketingDeviceStatusActive).
		Updates(map[string]any{
			"last_seen_at": &at,
			"updated_at":   at,
		}).Error
}

// RevokeMarketingDevice marks a device revoked while keeping historical
// schedule/job references intact.
func (r *Repository) RevokeMarketingDevice(id string, now time.Time) (*model.MarketingDevice, error) {
	var device model.MarketingDevice
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&device, "id = ?", strings.TrimSpace(id)).Error; err != nil {
			return err
		}
		if err := tx.Model(&model.MarketingDevice{}).Where("id = ?", device.ID).Updates(map[string]any{
			"status":     model.MarketingDeviceStatusRevoked,
			"revoked_at": &now,
			"updated_at": now,
		}).Error; err != nil {
			return err
		}
		return tx.First(&device, "id = ?", device.ID).Error
	})
	if err != nil {
		return nil, err
	}
	return &device, nil
}

func (r *Repository) CreateMarketingDevicePairing(pairing *model.MarketingDevicePairing) error {
	if pairing == nil {
		return errors.New("设备配对码记录为空")
	}
	now := time.Now()
	if pairing.ID == "" {
		pairing.ID = newRepositoryID()
	}
	if pairing.Status == "" {
		pairing.Status = model.MarketingPairingStatusPending
	}
	if pairing.CreatedAt.IsZero() {
		pairing.CreatedAt = now
	}
	pairing.UpdatedAt = now
	return r.db.Create(pairing).Error
}

func (r *Repository) GetMarketingDevicePairingByCode(code string) (*model.MarketingDevicePairing, error) {
	var pairing model.MarketingDevicePairing
	err := r.db.First(&pairing, "code = ?", strings.TrimSpace(code)).Error
	if err != nil {
		return nil, err
	}
	return &pairing, nil
}

func (r *Repository) ConsumeMarketingDevicePairing(id string, deviceID string, now time.Time) error {
	result := r.db.Model(&model.MarketingDevicePairing{}).
		Where("id = ? AND status = ? AND expires_at >= ?", strings.TrimSpace(id), model.MarketingPairingStatusPending, now).
		Updates(map[string]any{
			"status":      model.MarketingPairingStatusConsumed,
			"device_id":   strings.TrimSpace(deviceID),
			"consumed_at": &now,
			"updated_at":  now,
		})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func (r *Repository) ExpirePendingMarketingDevicePairings(now time.Time) (int64, error) {
	result := r.db.Model(&model.MarketingDevicePairing{}).
		Where("status = ? AND expires_at < ?", model.MarketingPairingStatusPending, now).
		Updates(map[string]any{
			"status":     model.MarketingPairingStatusExpired,
			"updated_at": now,
		})
	return result.RowsAffected, result.Error
}

func (r *Repository) CreatePublishSchedule(schedule *model.PublishSchedule) error {
	if schedule == nil {
		return errors.New("发布排期为空")
	}
	now := time.Now()
	if schedule.ID == "" {
		schedule.ID = newRepositoryID()
	}
	if schedule.Status == "" {
		schedule.Status = model.MarketingScheduleStatusScheduled
	}
	if schedule.CreatedAt.IsZero() {
		schedule.CreatedAt = now
	}
	schedule.UpdatedAt = now
	return r.db.Create(schedule).Error
}

func (r *Repository) GetPublishSchedule(id string) (*model.PublishSchedule, error) {
	var schedule model.PublishSchedule
	err := r.db.First(&schedule, "id = ?", strings.TrimSpace(id)).Error
	if err != nil {
		return nil, err
	}
	return &schedule, nil
}

func (r *Repository) ListPublishSchedules(userID string, status string, platformKey string, from *time.Time, to *time.Time, limit int, offset int) ([]model.PublishSchedule, int64, error) {
	query := r.db.Model(&model.PublishSchedule{}).Where("user_id = ?", strings.TrimSpace(userID))
	if s := strings.TrimSpace(status); s != "" {
		query = query.Where("status = ?", s)
	}
	if p := strings.TrimSpace(platformKey); p != "" {
		query = query.Where("platform_key = ?", p)
	}
	if from != nil && !from.IsZero() {
		query = query.Where("scheduled_at >= ?", *from)
	}
	if to != nil && !to.IsZero() {
		query = query.Where("scheduled_at <= ?", *to)
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var items []model.PublishSchedule
	err := query.Order("scheduled_at asc, id asc").Limit(limit).Offset(offset).Find(&items).Error
	return items, total, err
}

func (r *Repository) UpdatePublishSchedule(schedule *model.PublishSchedule) error {
	if schedule == nil {
		return errors.New("发布排期为空")
	}
	schedule.UpdatedAt = time.Now()
	result := r.db.Model(&model.PublishSchedule{}).
		Where("id = ? AND user_id = ?", schedule.ID, schedule.UserID).
		Updates(map[string]any{
			"draft_id":           schedule.DraftID,
			"platform_key":       schedule.PlatformKey,
			"device_id":          schedule.DeviceID,
			"status":             schedule.Status,
			"scheduled_at":       schedule.ScheduledAt,
			"grace_expires_at":   schedule.GraceExpiresAt,
			"confirm_expires_at": schedule.ConfirmExpiresAt,
			"published_at":       schedule.PublishedAt,
			"published_url":      schedule.PublishedURL,
			"error_message":      schedule.ErrorMessage,
			"payload_json":       schedule.PayloadJSON,
			"updated_at":         schedule.UpdatedAt,
		})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func (r *Repository) DeletePublishSchedule(id string, userID string) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		result := tx.Where("id = ? AND user_id = ?", strings.TrimSpace(id), strings.TrimSpace(userID)).
			Delete(&model.PublishSchedule{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		var jobIDs []string
		if err := tx.Model(&model.PublishJob{}).Where("schedule_id = ?", strings.TrimSpace(id)).Pluck("id", &jobIDs).Error; err != nil {
			return err
		}
		if len(jobIDs) > 0 {
			if err := tx.Where("job_id IN ?", jobIDs).Delete(&model.PublishJobLog{}).Error; err != nil {
				return err
			}
		}
		if err := tx.Where("schedule_id = ?", strings.TrimSpace(id)).Delete(&model.PublishJobLog{}).Error; err != nil {
			return err
		}
		return tx.Where("schedule_id = ?", strings.TrimSpace(id)).Delete(&model.PublishJob{}).Error
	})
}

func (r *Repository) ListDuePublishSchedules(now time.Time, limit int) ([]model.PublishSchedule, error) {
	var items []model.PublishSchedule
	err := r.db.Where("status = ? AND scheduled_at <= ?", model.MarketingScheduleStatusScheduled, now).
		Order("scheduled_at asc, id asc").
		Limit(limit).
		Find(&items).Error
	return items, err
}

func (r *Repository) ListWaitingDeviceSchedules(limit int) ([]model.PublishSchedule, error) {
	var items []model.PublishSchedule
	err := r.db.Where("status = ?", model.MarketingScheduleStatusWaitingDevice).
		Order("grace_expires_at asc, scheduled_at asc, id asc").
		Limit(limit).
		Find(&items).Error
	return items, err
}

func (r *Repository) ListExpiredConfirmSchedules(now time.Time, limit int) ([]model.PublishSchedule, error) {
	var items []model.PublishSchedule
	err := r.db.Where("status = ? AND confirm_expires_at IS NOT NULL AND confirm_expires_at < ?", model.MarketingScheduleStatusAwaitingUserConfirm, now).
		Order("confirm_expires_at asc, id asc").
		Limit(limit).
		Find(&items).Error
	return items, err
}

// TransitionScheduleToWaitingDevice atomically moves a due scheduled row into
// waiting_device with the calculated grace window deadline and writes an audit log.
func (r *Repository) TransitionScheduleToWaitingDevice(scheduleID string, graceExpiresAt time.Time, message string, now time.Time) (bool, error) {
	changed := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&model.PublishSchedule{}).
			Where("id = ? AND status = ?", strings.TrimSpace(scheduleID), model.MarketingScheduleStatusScheduled).
			Updates(map[string]any{
				"status":           model.MarketingScheduleStatusWaitingDevice,
				"grace_expires_at": &graceExpiresAt,
				"error_message":    message,
				"updated_at":       now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return nil
		}
		changed = true
		return tx.Create(&model.PublishJobLog{
			ID:         newRepositoryID(),
			JobID:      "",
			ScheduleID: strings.TrimSpace(scheduleID),
			Level:      "warn",
			Step:       "waiting_device",
			Message:    message,
			CreatedAt:  now,
		}).Error
	})
	return changed, err
}

// DispatchPublishSchedule atomically transitions a schedule from one of
// fromStatuses to dispatched and inserts the corresponding pending publish_job.
func (r *Repository) DispatchPublishSchedule(scheduleID string, fromStatuses []string, job *model.PublishJob, message string, now time.Time) (bool, error) {
	if job == nil {
		return false, errors.New("发布任务为空")
	}
	dispatched := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&model.PublishSchedule{}).
			Where("id = ? AND status IN ?", strings.TrimSpace(scheduleID), fromStatuses).
			Updates(map[string]any{
				"status":        model.MarketingScheduleStatusDispatched,
				"error_message": "",
				"updated_at":    now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return nil
		}
		created := *job
		if created.ID == "" {
			created.ID = newRepositoryID()
		}
		created.ScheduleID = strings.TrimSpace(scheduleID)
		created.Status = model.PublishJobStatusPending
		if created.Attempt <= 0 {
			created.Attempt = 1
		}
		created.CreatedAt = now
		created.UpdatedAt = now
		if err := tx.Create(&created).Error; err != nil {
			return err
		}
		*job = created
		if err := tx.Create(&model.PublishJobLog{
			ID:         newRepositoryID(),
			JobID:      created.ID,
			ScheduleID: created.ScheduleID,
			Level:      "info",
			Step:       "dispatch",
			Message:    message,
			CreatedAt:  now,
		}).Error; err != nil {
			return err
		}
		dispatched = true
		return nil
	})
	return dispatched, err
}

// ExpirePublishSchedule atomically expires a schedule in fromStatus and logs
// the reason without creating any publish_job.
func (r *Repository) ExpirePublishSchedule(scheduleID string, fromStatus string, reason string, now time.Time) (bool, error) {
	expired := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&model.PublishSchedule{}).
			Where("id = ? AND status = ?", strings.TrimSpace(scheduleID), strings.TrimSpace(fromStatus)).
			Updates(map[string]any{
				"status":        model.MarketingScheduleStatusExpired,
				"error_message": reason,
				"updated_at":    now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return nil
		}
		if fromStatus == model.MarketingScheduleStatusAwaitingUserConfirm {
			if err := tx.Model(&model.PublishJob{}).
				Where("schedule_id = ? AND status = ?", strings.TrimSpace(scheduleID), model.PublishJobStatusAwaitingUserConfirm).
				Updates(map[string]any{
					"status":        model.PublishJobStatusExpired,
					"error_message": reason,
					"completed_at":  &now,
					"updated_at":    now,
				}).Error; err != nil {
				return err
			}
		}
		if err := tx.Create(&model.PublishJobLog{
			ID:         newRepositoryID(),
			JobID:      "",
			ScheduleID: strings.TrimSpace(scheduleID),
			Level:      "warn",
			Step:       "expired",
			Message:    reason,
			CreatedAt:  now,
		}).Error; err != nil {
			return err
		}
		expired = true
		return nil
	})
	return expired, err
}

func (r *Repository) CreatePublishJob(job *model.PublishJob) error {
	if job == nil {
		return errors.New("发布任务为空")
	}
	now := time.Now()
	if job.ID == "" {
		job.ID = newRepositoryID()
	}
	if job.Status == "" {
		job.Status = model.PublishJobStatusPending
	}
	if job.CreatedAt.IsZero() {
		job.CreatedAt = now
	}
	job.UpdatedAt = now
	return r.db.Create(job).Error
}

func (r *Repository) GetPublishJob(id string) (*model.PublishJob, error) {
	var job model.PublishJob
	err := r.db.First(&job, "id = ?", strings.TrimSpace(id)).Error
	if err != nil {
		return nil, err
	}
	return &job, nil
}

func (r *Repository) ListPublishJobsBySchedule(scheduleID string) ([]model.PublishJob, error) {
	var items []model.PublishJob
	err := r.db.Where("schedule_id = ?", strings.TrimSpace(scheduleID)).
		Order("created_at desc, id desc").
		Find(&items).Error
	return items, err
}

func (r *Repository) MaxPublishJobAttempt(scheduleID string) (int, error) {
	var maxAttempt int
	err := r.db.Model(&model.PublishJob{}).
		Where("schedule_id = ?", strings.TrimSpace(scheduleID)).
		Select("COALESCE(MAX(attempt), 0)").
		Scan(&maxAttempt).Error
	return maxAttempt, err
}

func (r *Repository) UpdatePublishJob(job *model.PublishJob) error {
	if job == nil {
		return errors.New("发布任务为空")
	}
	job.UpdatedAt = time.Now()
	return r.db.Save(job).Error
}

func (r *Repository) AppendPublishJobLog(entry *model.PublishJobLog) error {
	if entry == nil {
		return errors.New("发布任务日志为空")
	}
	if entry.ID == "" {
		entry.ID = newRepositoryID()
	}
	if entry.Level == "" {
		entry.Level = "info"
	}
	if entry.CreatedAt.IsZero() {
		entry.CreatedAt = time.Now()
	}
	return r.db.Create(entry).Error
}

func (r *Repository) ListPublishJobLogsByJob(jobID string) ([]model.PublishJobLog, error) {
	var items []model.PublishJobLog
	err := r.db.Where("job_id = ?", strings.TrimSpace(jobID)).
		Order("created_at asc, id asc").
		Find(&items).Error
	return items, err
}

func (r *Repository) ListPublishJobLogsBySchedule(scheduleID string) ([]model.PublishJobLog, error) {
	var items []model.PublishJobLog
	err := r.db.Where("schedule_id = ?", strings.TrimSpace(scheduleID)).
		Order("created_at asc, id asc").
		Find(&items).Error
	return items, err
}

var (
	ErrMarketingPairingInvalid      = errors.New("配对码无效")
	ErrMarketingPairingUsed         = errors.New("配对码已使用")
	ErrMarketingPairingExpired      = errors.New("配对码已过期")
	ErrMarketingDeviceLimitExceeded = errors.New("活跃设备数量已达上限")
	ErrPublishJobClaimConflict      = errors.New("发布作业已被认领或状态不可认领")
	ErrPublishJobStateConflict      = errors.New("发布作业状态已变更")
)

const MaxActiveMarketingDevicesPerUser = 5

func (r *Repository) CountActiveMarketingDevicesByUser(userID string, now time.Time) (int64, error) {
	var count int64
	err := r.db.Model(&model.MarketingDevice{}).
		Where("user_id = ? AND status = ? AND token_expires_at > ?", strings.TrimSpace(userID), model.MarketingDeviceStatusActive, now).
		Count(&count).Error
	return count, err
}

// PairMarketingDeviceAtomically consumes a pending pairing code once, checks
// the per-user active device limit, and creates the MarketingDevice row in a
// single database transaction.
func (r *Repository) PairMarketingDeviceAtomically(code string, maxActive int, now time.Time, device *model.MarketingDevice) (*model.MarketingDevice, error) {
	if device == nil {
		return nil, errors.New("设备记录为空")
	}
	if maxActive <= 0 {
		maxActive = MaxActiveMarketingDevicesPerUser
	}
	var created model.MarketingDevice
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var pairing model.MarketingDevicePairing
		findErr := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&pairing, "code = ?", strings.TrimSpace(code)).Error
		if errors.Is(findErr, gorm.ErrRecordNotFound) {
			return ErrMarketingPairingInvalid
		}
		if findErr != nil {
			return findErr
		}
		switch pairing.Status {
		case model.MarketingPairingStatusConsumed:
			return ErrMarketingPairingUsed
		case model.MarketingPairingStatusExpired:
			return ErrMarketingPairingExpired
		case model.MarketingPairingStatusPending:
			if !pairing.ExpiresAt.After(now) {
				_ = tx.Model(&model.MarketingDevicePairing{}).
					Where("id = ? AND status = ?", pairing.ID, model.MarketingPairingStatusPending).
					Updates(map[string]any{
						"status":     model.MarketingPairingStatusExpired,
						"updated_at": now,
					}).Error
				return ErrMarketingPairingExpired
			}
		default:
			return ErrMarketingPairingUsed
		}

		deviceID := strings.TrimSpace(device.ID)
		if deviceID == "" {
			deviceID = newRepositoryID()
		}
		consumeRes := tx.Model(&model.MarketingDevicePairing{}).
			Where("id = ? AND status = ? AND expires_at > ?", pairing.ID, model.MarketingPairingStatusPending, now).
			Updates(map[string]any{
				"status":      model.MarketingPairingStatusConsumed,
				"device_id":   deviceID,
				"consumed_at": &now,
				"updated_at":  now,
			})
		if consumeRes.Error != nil {
			return consumeRes.Error
		}
		if consumeRes.RowsAffected != 1 {
			var latest model.MarketingDevicePairing
			if err := tx.First(&latest, "id = ?", pairing.ID).Error; err == nil {
				if latest.Status == model.MarketingPairingStatusExpired || !latest.ExpiresAt.After(now) {
					return ErrMarketingPairingExpired
				}
			}
			return ErrMarketingPairingUsed
		}

		var activeCount int64
		if err := tx.Model(&model.MarketingDevice{}).
			Where("user_id = ? AND status = ? AND token_expires_at > ?", pairing.UserID, model.MarketingDeviceStatusActive, now).
			Count(&activeCount).Error; err != nil {
			return err
		}
		if activeCount >= int64(maxActive) {
			return ErrMarketingDeviceLimitExceeded
		}

		row := *device
		row.ID = deviceID
		row.UserID = pairing.UserID
		row.Status = model.MarketingDeviceStatusActive
		row.LastSeenAt = &now
		row.CreatedAt = now
		row.UpdatedAt = now
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		created = row
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &created, nil
}

func (r *Repository) TouchMarketingDeviceHeartbeatAndRenew(id string, now time.Time, tokenExpiresAt time.Time) error {
	return r.db.Model(&model.MarketingDevice{}).
		Where("id = ? AND status = ? AND token_expires_at > ?", strings.TrimSpace(id), model.MarketingDeviceStatusActive, now).
		Updates(map[string]any{
			"last_seen_at":     &now,
			"token_expires_at": tokenExpiresAt,
			"updated_at":       now,
		}).Error
}

func (r *Repository) ListPendingPublishJobsForDevice(deviceID string, userID string, limit int) ([]model.PublishJob, error) {
	if limit <= 0 {
		limit = 20
	}
	var items []model.PublishJob
	err := r.db.Where("device_id = ? AND user_id = ? AND status = ?",
		strings.TrimSpace(deviceID), strings.TrimSpace(userID), model.PublishJobStatusPending).
		Order("created_at asc, id asc").
		Limit(limit).
		Find(&items).Error
	return items, err
}

func (r *Repository) ListActivePublishJobsForDevice(deviceID string, userID string) ([]model.PublishJob, error) {
	activeStatuses := []string{
		model.PublishJobStatusPending,
		model.PublishJobStatusClaimed,
		model.PublishJobStatusPublishing,
		model.PublishJobStatusAwaitingUserConfirm,
	}
	var items []model.PublishJob
	err := r.db.Where("device_id = ? AND user_id = ? AND status IN ?",
		strings.TrimSpace(deviceID), strings.TrimSpace(userID), activeStatuses).
		Find(&items).Error
	return items, err
}

// ClaimPublishJobCAS atomically claims a pending job bound to deviceID.
// When RowsAffected is 0, ErrPublishJobClaimConflict is returned (HTTP 409).
func (r *Repository) ClaimPublishJobCAS(jobID string, deviceID string, now time.Time) (*model.PublishJob, error) {
	var claimed model.PublishJob
	err := r.db.Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&model.PublishJob{}).
			Where("id = ? AND device_id = ? AND status = ?",
				strings.TrimSpace(jobID), strings.TrimSpace(deviceID), model.PublishJobStatusPending).
			Updates(map[string]any{
				"status":     model.PublishJobStatusClaimed,
				"claimed_at": &now,
				"attempt":    gorm.Expr("attempt + 1"),
				"updated_at": now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrPublishJobClaimConflict
		}
		if err := tx.First(&claimed, "id = ?", strings.TrimSpace(jobID)).Error; err != nil {
			return err
		}
		return tx.Create(&model.PublishJobLog{
			ID:         newRepositoryID(),
			JobID:      claimed.ID,
			ScheduleID: claimed.ScheduleID,
			Level:      "info",
			Step:       "claim",
			Message:    "扩展设备已原子认领发布任务",
			CreatedAt:  now,
		}).Error
	})
	if err != nil {
		return nil, err
	}
	return &claimed, nil
}

// AckPublishJob updates an active claimed/publishing job status and, when
// awaiting_user_confirm, sets confirm_expires_at on the linked schedule.
func (r *Repository) AckPublishJob(jobID string, deviceID string, status string, confirmExpiresAt *time.Time, step string, message string, now time.Time) (*model.PublishJob, error) {
	allowedFrom := []string{
		model.PublishJobStatusClaimed,
		model.PublishJobStatusPublishing,
		model.PublishJobStatusAwaitingUserConfirm,
	}
	var updated model.PublishJob
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&updated, "id = ?", strings.TrimSpace(jobID)).Error; err != nil {
			return err
		}
		if updated.DeviceID != strings.TrimSpace(deviceID) {
			return gorm.ErrRecordNotFound
		}
		result := tx.Model(&model.PublishJob{}).
			Where("id = ? AND device_id = ? AND status IN ?",
				updated.ID, strings.TrimSpace(deviceID), allowedFrom).
			Updates(map[string]any{
				"status":     status,
				"updated_at": now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrPublishJobStateConflict
		}
		if status == model.PublishJobStatusAwaitingUserConfirm && updated.ScheduleID != "" {
			schedUpdates := map[string]any{
				"status":             model.MarketingScheduleStatusAwaitingUserConfirm,
				"confirm_expires_at": confirmExpiresAt,
				"updated_at":         now,
			}
			if err := tx.Model(&model.PublishSchedule{}).
				Where("id = ? AND status NOT IN ?", updated.ScheduleID, []string{
					model.MarketingScheduleStatusPublished,
					model.MarketingScheduleStatusFailed,
					model.MarketingScheduleStatusExpired,
					model.MarketingScheduleStatusCanceled,
				}).
				Updates(schedUpdates).Error; err != nil {
				return err
			}
		}
		logStep := strings.TrimSpace(step)
		if logStep == "" {
			logStep = status
		}
		if err := tx.Create(&model.PublishJobLog{
			ID:         newRepositoryID(),
			JobID:      updated.ID,
			ScheduleID: updated.ScheduleID,
			Level:      "info",
			Step:       logStep,
			Message:    strings.TrimSpace(message),
			CreatedAt:  now,
		}).Error; err != nil {
			return err
		}
		return tx.First(&updated, "id = ?", updated.ID).Error
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

// ReportPublishJob records the final outcome (published or failed) for a job,
// updates its parent schedule, and appends execution logs atomically.
func (r *Repository) ReportPublishJob(jobID string, deviceID string, status string, publishedURL string, errorMessage string, logs []model.PublishJobLog, now time.Time) (*model.PublishJob, error) {
	terminalStatuses := []string{
		model.PublishJobStatusPublished,
		model.PublishJobStatusFailed,
		model.PublishJobStatusExpired,
		model.PublishJobStatusCanceled,
	}
	var updated model.PublishJob
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			First(&updated, "id = ?", strings.TrimSpace(jobID)).Error; err != nil {
			return err
		}
		if updated.DeviceID != strings.TrimSpace(deviceID) {
			return gorm.ErrRecordNotFound
		}
		jobUpdates := map[string]any{
			"status":       status,
			"completed_at": &now,
			"updated_at":   now,
		}
		if status == model.PublishJobStatusPublished {
			jobUpdates["published_url"] = strings.TrimSpace(publishedURL)
			jobUpdates["error_message"] = ""
		} else {
			jobUpdates["error_message"] = strings.TrimSpace(errorMessage)
		}
		result := tx.Model(&model.PublishJob{}).
			Where("id = ? AND device_id = ? AND status NOT IN ?",
				updated.ID, strings.TrimSpace(deviceID), terminalStatuses).
			Updates(jobUpdates)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrPublishJobStateConflict
		}

		if updated.ScheduleID != "" {
			schedUpdates := map[string]any{
				"status":             status,
				"confirm_expires_at": nil,
				"updated_at":         now,
			}
			if status == model.PublishJobStatusPublished {
				schedUpdates["published_at"] = &now
				schedUpdates["published_url"] = strings.TrimSpace(publishedURL)
				schedUpdates["error_message"] = ""
			} else {
				schedUpdates["error_message"] = strings.TrimSpace(errorMessage)
			}
			if err := tx.Model(&model.PublishSchedule{}).
				Where("id = ? AND status NOT IN ?", updated.ScheduleID, []string{
					model.MarketingScheduleStatusPublished,
					model.MarketingScheduleStatusCanceled,
				}).
				Updates(schedUpdates).Error; err != nil {
				return err
			}
		}

		for _, entry := range logs {
			row := entry
			if row.ID == "" {
				row.ID = newRepositoryID()
			}
			row.JobID = updated.ID
			row.ScheduleID = updated.ScheduleID
			if row.Level == "" {
				row.Level = "info"
			}
			if row.CreatedAt.IsZero() {
				row.CreatedAt = now
			}
			if err := tx.Create(&row).Error; err != nil {
				return err
			}
		}

		summaryLevel := "info"
		summaryMsg := "扩展已回传发布成功"
		if status == model.PublishJobStatusFailed {
			summaryLevel = "error"
			summaryMsg = strings.TrimSpace(errorMessage)
			if summaryMsg == "" {
				summaryMsg = "扩展回传发布失败"
			}
		}
		if err := tx.Create(&model.PublishJobLog{
			ID:         newRepositoryID(),
			JobID:      updated.ID,
			ScheduleID: updated.ScheduleID,
			Level:      summaryLevel,
			Step:       "report_" + status,
			Message:    summaryMsg,
			CreatedAt:  now,
		}).Error; err != nil {
			return err
		}
		return tx.First(&updated, "id = ?", updated.ID).Error
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

// HasMarketingAssetInCampaigns checks whether resourceID belongs to any of the
// specified campaign IDs owned by userID.
func (r *Repository) HasMarketingAssetInCampaigns(userID string, campaignIDs []string, resourceID string) (bool, error) {
	if len(campaignIDs) == 0 || strings.TrimSpace(resourceID) == "" {
		return false, nil
	}
	var count int64
	err := r.db.Model(&model.MarketingAsset{}).
		Where("user_id = ? AND campaign_id IN ? AND resource_id = ?",
			strings.TrimSpace(userID), campaignIDs, strings.TrimSpace(resourceID)).
		Count(&count).Error
	return count > 0, err
}

// HasMarketingDraftCover checks whether resourceID is the cover of a specific
// (campaign_id, platform_key) draft owned by userID.
func (r *Repository) HasMarketingDraftCover(userID string, campaignID string, platformKey string, resourceID string) (bool, error) {
	if strings.TrimSpace(campaignID) == "" || strings.TrimSpace(platformKey) == "" || strings.TrimSpace(resourceID) == "" {
		return false, nil
	}
	var count int64
	err := r.db.Model(&model.MarketingPlatformDraft{}).
		Where("user_id = ? AND campaign_id = ? AND platform_key = ? AND cover_resource_id = ?",
			strings.TrimSpace(userID), strings.TrimSpace(campaignID), strings.TrimSpace(platformKey), strings.TrimSpace(resourceID)).
		Count(&count).Error
	return count > 0, err
}
