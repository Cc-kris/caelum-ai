package main

import (
	"fmt"
	"strings"

	"yingce/backend/internal/model"

	"gorm.io/gorm"
)

// commerceTableMigrations lists all 31 Caelum Commerce tables in dependency order
// matching database.commerceModels().
func commerceTableMigrations() []tableMigration {
	return []tableMigration{
		// v2: ecommerce_execution_and_batch (3)
		migrateTable[model.EcommerceExecution]("ecommerce_executions"),
		migrateTable[model.ShopBatchJob]("shop_batch_jobs"),
		migrateTable[model.ShopBatchItem]("shop_batch_items"),

		// v3: shop_workflows (2)
		migrateTable[model.ShopWorkflowSubmission]("shop_workflow_submissions"),
		migrateTable[model.ShopWorkflowCatalogState]("shop_workflow_catalog_states"),

		// v6: douyin_hot_center (5) — copied before video_replication_projects which references douyin_item_id.
		migrateTable[model.DouyinHotItem]("douyin_hot_items"),
		migrateTable[model.DouyinHotAnalysis]("douyin_hot_analyses"),
		migrateTable[model.DouyinSyncConfig]("douyin_sync_configs"),
		migrateTable[model.DouyinSyncRun]("douyin_sync_runs"),
		migrateTable[model.DouyinUserBookmark]("douyin_user_bookmarks"),

		// v4: video_replication_and_events (6) — voices before runs; run events reset PG serial sequence after copy.
		migrateTable[model.VideoReplicationVoice]("video_replication_voices"),
		migrateTable[model.VideoReplicationProject]("video_replication_projects"),
		migrateTable[model.VideoReplicationAnalysis]("video_replication_analyses"),
		migrateTable[model.VideoReplicationRun]("video_replication_runs"),
		migrateTable[model.VideoReplicationSegment]("video_replication_segments"),
		migrateTableWithSequenceReset[model.VideoReplicationRunEvent]("video_replication_run_events"),

		// v5: shop_scripts_and_clips (5) — characters before script projects; clip projects before resources/attempts.
		migrateTable[model.ShopScriptCharacter]("shop_script_characters"),
		migrateTable[model.ShopScriptProject]("shop_script_projects"),
		migrateTable[model.ShopClipProject]("shop_clip_projects"),
		migrateTable[model.ShopClipResource]("shop_clip_resources"),
		migrateTable[model.ShopClipAttempt]("shop_clip_attempts"),

		// v7: marketing_workbench (10)
		migrateTable[model.MarketingPlatformConfig]("marketing_platform_configs"),
		migrateTable[model.MarketingModelSetting]("marketing_model_settings"),
		migrateTable[model.MarketingCampaign]("marketing_campaigns"),
		migrateTable[model.MarketingAsset]("marketing_assets"),
		migrateTable[model.MarketingPlatformDraft]("marketing_platform_drafts"),
		migrateTable[model.MarketingDevice]("marketing_devices"),
		migrateTable[model.MarketingDevicePairing]("marketing_device_pairings"),
		migrateTable[model.PublishSchedule]("publish_schedules"),
		migrateTable[model.PublishJob]("publish_jobs"),
		migrateTable[model.PublishJobLog]("publish_job_logs"),
	}
}

func migrateTableWithSequenceReset[T any](name string) tableMigration {
	base := migrateTable[T](name)
	return tableMigration{
		name: base.name,
		run: func(source *gorm.DB, target *gorm.DB, copyRows bool) (int, error) {
			count, err := base.run(source, target, copyRows)
			if err != nil {
				return 0, err
			}
			if copyRows {
				pkColumn, err := primaryKeyColumn[T](target)
				if err != nil {
					return 0, err
				}
				if strings.Contains(pkColumn, ",") {
					return 0, fmt.Errorf("表 %s 使用复合主键 %q，不支持自增序列重置", name, pkColumn)
				}
				if err := resetPostgresSerialSequence(target, name, pkColumn); err != nil {
					return 0, err
				}
			}
			return count, nil
		},
	}
}

// resetPostgresSerialSequence advances a PostgreSQL serial/identity sequence
// after explicit auto-increment primary keys are copied from SQLite, preventing
// primary-key collisions on subsequent inserts.
func resetPostgresSerialSequence(tx *gorm.DB, tableName string, pkColumn string) error {
	if tx.Dialector.Name() != "postgres" {
		return nil
	}
	var seqName string
	if err := tx.Raw("SELECT COALESCE(pg_get_serial_sequence(?, ?), '')", tableName, pkColumn).Scan(&seqName).Error; err != nil {
		return fmt.Errorf("查询表 %s.%s 序列名：%w", tableName, pkColumn, err)
	}
	if seqName == "" {
		return nil
	}
	query := fmt.Sprintf(
		`SELECT setval(pg_get_serial_sequence(?, ?), COALESCE((SELECT MAX("%s") FROM "%s"), 1), (SELECT EXISTS(SELECT 1 FROM "%s")))`,
		pkColumn, tableName, tableName,
	)
	if err := tx.Exec(query, tableName, pkColumn).Error; err != nil {
		return fmt.Errorf("重置表 %s.%s 序列：%w", tableName, pkColumn, err)
	}
	return nil
}
