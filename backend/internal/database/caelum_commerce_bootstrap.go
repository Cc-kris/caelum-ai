package database

import (
	"errors"
	"fmt"
	"time"

	"yingce/backend/internal/model"

	"gorm.io/gorm"
)

type commerceSchemaMigration schemaMigration

func (commerceSchemaMigration) TableName() string { return "caelum_commerce_schema_migrations" }

// commerceModels 返回全部 31 个电商/工作流/复刻/剧本/成片/抖音/营销新增持久化模型指针，
// 供 database.Models() 与 migrate-sqlite-postgres 复用。
func commerceModels() []any {
	return []any{
		// v2: ecommerce_execution_and_batch (3)
		&model.EcommerceExecution{},
		&model.ShopBatchJob{},
		&model.ShopBatchItem{},
		// v3: shop_workflows (2)
		&model.ShopWorkflowSubmission{},
		&model.ShopWorkflowCatalogState{},
		// v4: video_replication_and_events (6)
		&model.VideoReplicationProject{},
		&model.VideoReplicationAnalysis{},
		&model.VideoReplicationRun{},
		&model.VideoReplicationSegment{},
		&model.VideoReplicationRunEvent{},
		&model.VideoReplicationVoice{},
		// v5: shop_scripts_and_clips (5)
		&model.ShopScriptProject{},
		&model.ShopScriptCharacter{},
		&model.ShopClipProject{},
		&model.ShopClipResource{},
		&model.ShopClipAttempt{},
		// v6: douyin_hot_center (5)
		&model.DouyinHotItem{},
		&model.DouyinHotAnalysis{},
		&model.DouyinSyncConfig{},
		&model.DouyinSyncRun{},
		&model.DouyinUserBookmark{},
		// v7: marketing_workbench (10)
		&model.MarketingPlatformConfig{},
		&model.MarketingModelSetting{},
		&model.MarketingCampaign{},
		&model.MarketingAsset{},
		&model.MarketingPlatformDraft{},
		&model.MarketingDevice{},
		&model.MarketingDevicePairing{},
		&model.PublishSchedule{},
		&model.PublishJob{},
		&model.PublishJobLog{},
	}
}

// caelumCommerceMigrations 维护独立电商扩展迁移序列（v1~v7），
// 不占用上游 schema_migrations 或 yingce_schema_migrations 版本号。
var caelumCommerceMigrations = []migration{
	{
		version:  1,
		name:     "pose_library_kind_and_index",
		checksum: "sha256:caelum-commerce-v1-pose-library-kind-and-index-20261222",
		apply:    migrateCommerceV1PoseLibraryKindAndIndex,
	},
	{
		version:  2,
		name:     "ecommerce_execution_and_batch",
		checksum: "sha256:caelum-commerce-v2-ecommerce-execution-and-batch-20261222",
		apply:    migrateCommerceV2EcommerceExecutionAndBatch,
	},
	{
		version:  3,
		name:     "shop_workflows",
		checksum: "sha256:caelum-commerce-v3-shop-workflows-20261222",
		apply:    migrateCommerceV3ShopWorkflows,
	},
	{
		version:  4,
		name:     "video_replication_and_events",
		checksum: "sha256:caelum-commerce-v4-video-replication-and-events-20261222",
		apply:    migrateCommerceV4VideoReplicationAndEvents,
	},
	{
		version:  5,
		name:     "shop_scripts_and_clips",
		checksum: "sha256:caelum-commerce-v5-shop-scripts-and-clips-20261222",
		apply:    migrateCommerceV5ShopScriptsAndClips,
	},
	{
		version:  6,
		name:     "douyin_hot_center",
		checksum: "sha256:caelum-commerce-v6-douyin-hot-center-20261222",
		apply:    migrateCommerceV6DouyinHotCenter,
	},
	{
		version:  7,
		name:     "marketing_workbench",
		checksum: "sha256:caelum-commerce-v7-marketing-workbench-20261222",
		apply:    migrateCommerceV7MarketingWorkbench,
	},
}

func addColumnAndBackfill(tx *gorm.DB, dst any, fieldName string, columnName string, defaultVal any) error {
	if !tx.Migrator().HasTable(dst) {
		return nil
	}
	if !tx.Migrator().HasColumn(dst, fieldName) {
		if err := tx.Migrator().AddColumn(dst, fieldName); err != nil {
			return fmt.Errorf("新增列 %T.%s：%w", dst, fieldName, err)
		}
	}
	if defaultVal == nil {
		return nil
	}
	if strVal, ok := defaultVal.(string); ok {
		return tx.Model(dst).
			Where(fmt.Sprintf("%s IS NULL OR %s = ''", columnName, columnName)).
			UpdateColumn(columnName, strVal).Error
	}
	return tx.Model(dst).
		Where(fmt.Sprintf("%s IS NULL", columnName)).
		UpdateColumn(columnName, defaultVal).Error
}

func createActiveUniqueIndex(tx *gorm.DB, indexName string, table string, cols string) error {
	predicate := "is_active = 1"
	if tx.Dialector.Name() == "postgres" {
		predicate = "is_active = true"
	}
	stmt := fmt.Sprintf("CREATE UNIQUE INDEX IF NOT EXISTS %s ON %s (%s) WHERE %s", indexName, table, cols, predicate)
	if err := tx.Exec(stmt).Error; err != nil {
		return fmt.Errorf("创建部分唯一索引 %s：%w", indexName, err)
	}
	return nil
}

func migrateCommerceV1PoseLibraryKindAndIndex(tx *gorm.DB) error {
	if err := addColumnAndBackfill(tx, &model.PoseLibrarySource{}, "Library", "library", "pose"); err != nil {
		return err
	}
	if err := addColumnAndBackfill(tx, &model.PoseLibraryItem{}, "Library", "library", "pose"); err != nil {
		return err
	}
	if tx.Migrator().HasTable(&model.PoseLibrarySource{}) {
		if err := tx.Exec("CREATE INDEX IF NOT EXISTS idx_pose_library_sources_library ON pose_library_sources (library)").Error; err != nil {
			return fmt.Errorf("创建索引 idx_pose_library_sources_library：%w", err)
		}
	}
	if tx.Migrator().HasTable(&model.PoseLibraryItem{}) {
		if err := tx.Exec("CREATE INDEX IF NOT EXISTS idx_pose_library_items_visible_lib ON pose_library_items (library, enabled, status, system)").Error; err != nil {
			return fmt.Errorf("创建索引 idx_pose_library_items_visible_lib：%w", err)
		}
	}
	return nil
}

func migrateCommerceV2EcommerceExecutionAndBatch(tx *gorm.DB) error {
	if err := addColumnAndBackfill(tx, &model.EcommerceProject{}, "SourceModule", "source_module", "ecommerce"); err != nil {
		return err
	}
	if err := addColumnAndBackfill(tx, &model.EcommerceProject{}, "CoverResourceID", "cover_resource_id", nil); err != nil {
		return err
	}
	if tx.Migrator().HasTable(&model.EcommerceProject{}) {
		if err := tx.Exec("CREATE INDEX IF NOT EXISTS idx_ecommerce_projects_source_module ON ecommerce_projects (source_module)").Error; err != nil {
			return fmt.Errorf("创建索引 idx_ecommerce_projects_source_module：%w", err)
		}
	}
	if err := addColumnAndBackfill(tx, &model.EcommerceAgentRun{}, "SourceModule", "source_module", "ecommerce"); err != nil {
		return err
	}
	if err := addColumnAndBackfill(tx, &model.EcommerceAgentRun{}, "SearchUsed", "search_used", false); err != nil {
		return err
	}
	return tx.AutoMigrate(
		&model.EcommerceExecution{},
		&model.ShopBatchJob{},
		&model.ShopBatchItem{},
	)
}

func migrateCommerceV3ShopWorkflows(tx *gorm.DB) error {
	return tx.AutoMigrate(
		&model.ShopWorkflowSubmission{},
		&model.ShopWorkflowCatalogState{},
	)
}

func migrateCommerceV4VideoReplicationAndEvents(tx *gorm.DB) error {
	if err := tx.AutoMigrate(
		&model.VideoReplicationProject{},
		&model.VideoReplicationAnalysis{},
		&model.VideoReplicationRun{},
		&model.VideoReplicationSegment{},
		&model.VideoReplicationRunEvent{},
		&model.VideoReplicationVoice{},
	); err != nil {
		return err
	}
	if err := createActiveUniqueIndex(tx, "idx_video_replication_run_active", "video_replication_runs", "project_id"); err != nil {
		return err
	}
	return createActiveUniqueIndex(tx, "idx_vr_seg_active", "video_replication_segments", "run_id, segment_index")
}

func migrateCommerceV5ShopScriptsAndClips(tx *gorm.DB) error {
	return tx.AutoMigrate(
		&model.ShopScriptProject{},
		&model.ShopScriptCharacter{},
		&model.ShopClipProject{},
		&model.ShopClipResource{},
		&model.ShopClipAttempt{},
	)
}

func migrateCommerceV6DouyinHotCenter(tx *gorm.DB) error {
	return tx.AutoMigrate(
		&model.DouyinHotItem{},
		&model.DouyinHotAnalysis{},
		&model.DouyinSyncConfig{},
		&model.DouyinSyncRun{},
		&model.DouyinUserBookmark{},
	)
}

func migrateCommerceV7MarketingWorkbench(tx *gorm.DB) error {
	return tx.AutoMigrate(
		&model.MarketingPlatformConfig{},
		&model.MarketingModelSetting{},
		&model.MarketingCampaign{},
		&model.MarketingAsset{},
		&model.MarketingPlatformDraft{},
		&model.MarketingDevice{},
		&model.MarketingDevicePairing{},
		&model.PublishSchedule{},
		&model.PublishJob{},
		&model.PublishJobLog{},
	)
}

func migrateCaelumCommerceSchema(tx *gorm.DB) error {
	if err := tx.AutoMigrate(&commerceSchemaMigration{}); err != nil {
		return fmt.Errorf("初始化电商迁移记录：%w", err)
	}
	for _, item := range caelumCommerceMigrations {
		var record commerceSchemaMigration
		err := tx.First(&record, "version = ?", item.version).Error
		if err == nil {
			if err := validateMigrationRecord(schemaMigration(record), item); err != nil {
				return err
			}
			continue
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return fmt.Errorf("读取电商迁移 %d：%w", item.version, err)
		}
		if err := item.apply(tx); err != nil {
			return fmt.Errorf("执行电商迁移 %d（%s）：%w", item.version, item.name, err)
		}
		applied := commerceSchemaMigration{
			Version:   item.version,
			Name:      item.name,
			Checksum:  item.checksum,
			AppliedAt: time.Now().UTC(),
		}
		if err := tx.Create(&applied).Error; err != nil {
			return fmt.Errorf("记录电商迁移 %d：%w", item.version, err)
		}
	}
	return nil
}

func readCaelumCommerceSchemaStatus(db *gorm.DB) (current int64, expected int64, ready bool, err error) {
	expected = int64(len(caelumCommerceMigrations))
	if !db.Migrator().HasTable(&commerceSchemaMigration{}) {
		return 0, expected, expected == 0, nil
	}
	if err := db.Model(&commerceSchemaMigration{}).Select("COALESCE(MAX(version), 0)").Scan(&current).Error; err != nil {
		return 0, expected, false, fmt.Errorf("读取电商数据库结构版本：%w", err)
	}
	var count int64
	if err := db.Model(&commerceSchemaMigration{}).Count(&count).Error; err != nil {
		return current, expected, false, fmt.Errorf("读取电商数据库迁移数量：%w", err)
	}
	if count > expected {
		return current, expected, false, fmt.Errorf("电商数据库迁移记录数量异常：当前 %d，程序期望 %d", count, expected)
	}
	for _, item := range caelumCommerceMigrations {
		var row commerceSchemaMigration
		if err := db.First(&row, "version = ?", item.version).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				if item.version <= current {
					return current, expected, false, fmt.Errorf("电商数据库缺少迁移记录 %d（%s）", item.version, item.name)
				}
				continue
			}
			return current, expected, false, fmt.Errorf("读取电商迁移 %d：%w", item.version, err)
		}
		if err := validateMigrationRecord(schemaMigration(row), item); err != nil {
			return current, expected, false, err
		}
	}
	if count != expected {
		return current, expected, false, nil
	}
	return current, expected, true, nil
}
