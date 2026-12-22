package main

import (
	"testing"
	"time"

	"yingce/backend/internal/database"
	"yingce/backend/internal/model"

	"gorm.io/gorm"
)

func TestCommerceTableMigrationsCountAndCoverage(t *testing.T) {
	items := commerceTableMigrations()
	if len(items) != 31 {
		t.Fatalf("expected 31 commerce table migrations, got %d", len(items))
	}
	db, err := database.Open(database.Config{Driver: "sqlite", DSN: "file:commerce-coverage?mode=memory&cache=shared"})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if err := verifyMigrationCoverage(db); err != nil {
		t.Fatalf("verifyMigrationCoverage() error = %v", err)
	}
}

func TestValidateTargetTableNamesAllowsSystemMigrationTables(t *testing.T) {
	list := migrations()
	tables := make([]string, 0, len(list)+3)
	for _, m := range list {
		tables = append(tables, m.name)
	}
	tables = append(tables,
		"schema_migrations",
		"yingce_schema_migrations",
		"caelum_commerce_schema_migrations",
	)
	if err := validateTargetTableNames(tables); err != nil {
		t.Fatalf("expected system migration tables to be allowed, got error: %v", err)
	}
	withExtra := append(append([]string(nil), tables...), "unexpected_rogue_table")
	if err := validateTargetTableNames(withExtra); err == nil {
		t.Fatal("expected unexpected extra table to fail validation")
	}
	if err := validateTargetTableNames(tables[1:]); err == nil {
		t.Fatal("expected missing business table to fail validation")
	}
}

func TestCommerceMigrationDependencyOrder(t *testing.T) {
	positions := make(map[string]int, len(migrations()))
	for i, m := range migrations() {
		positions[m.name] = i
	}
	deps := [][2]string{
		{"users", "ecommerce_executions"},
		{"ecommerce_projects", "ecommerce_executions"},
		{"ecommerce_rounds", "ecommerce_executions"},
		{"tasks", "ecommerce_executions"},
		{"billing_orders", "ecommerce_executions"},
		{"resources", "ecommerce_executions"},
		{"users", "shop_batch_jobs"},
		{"shop_batch_jobs", "shop_batch_items"},
		{"users", "shop_workflow_submissions"},
		{"canvas_projects", "shop_workflow_submissions"},
		{"resources", "douyin_hot_items"},
		{"douyin_hot_items", "douyin_hot_analyses"},
		{"douyin_hot_items", "douyin_user_bookmarks"},
		{"douyin_hot_items", "video_replication_projects"},
		{"video_replication_voices", "video_replication_runs"},
		{"video_replication_projects", "video_replication_analyses"},
		{"video_replication_projects", "video_replication_runs"},
		{"video_replication_runs", "video_replication_segments"},
		{"video_replication_runs", "video_replication_run_events"},
		{"video_replication_voices", "shop_script_characters"},
		{"shop_script_characters", "shop_script_projects"},
		{"shop_clip_projects", "shop_clip_resources"},
		{"shop_clip_projects", "shop_clip_attempts"},
		{"users", "marketing_campaigns"},
		{"marketing_campaigns", "marketing_assets"},
		{"marketing_campaigns", "marketing_platform_drafts"},
		{"marketing_devices", "marketing_device_pairings"},
		{"marketing_devices", "publish_schedules"},
		{"marketing_platform_drafts", "publish_schedules"},
		{"publish_schedules", "publish_jobs"},
		{"publish_jobs", "publish_job_logs"},
	}
	for _, dep := range deps {
		parent, okParent := positions[dep[0]]
		child, okChild := positions[dep[1]]
		if !okParent || !okChild || parent >= child {
			t.Errorf("migration must copy %s (pos %d, ok=%v) before %s (pos %d, ok=%v)", dep[0], parent, okParent, dep[1], child, okChild)
		}
	}
}

func TestVideoReplicationRunEventsMigration(t *testing.T) {
	open := func() *gorm.DB {
		t.Helper()
		db, err := database.Open(database.Config{Driver: "sqlite", DSN: t.TempDir() + "/vr-events.db"})
		if err != nil {
			t.Fatal(err)
		}
		conn, err := db.DB()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = conn.Close() })
		if err := db.AutoMigrate(&model.VideoReplicationRunEvent{}); err != nil {
			t.Fatal(err)
		}
		return db
	}
	source, target := open(), open()
	segIdx := 2
	now := time.Now().UTC().Truncate(time.Microsecond)
	events := []model.VideoReplicationRunEvent{
		{ID: 10, RunID: "run-1", UserID: "user-1", EventType: "run.started", PayloadJSON: `{"step":"init"}`, CreatedAt: now},
		{ID: 25, RunID: "run-1", UserID: "user-1", EventType: "segment.done", SegmentIndex: &segIdx, PayloadJSON: `{"ok":true}`, CreatedAt: now.Add(time.Second)},
	}
	if err := source.Create(&events).Error; err != nil {
		t.Fatal(err)
	}
	count, err := migrateTableWithSequenceReset[model.VideoReplicationRunEvent]("video_replication_run_events").run(source, target, true)
	if err != nil || count != len(events) {
		t.Fatalf("run events migration: count=%d, err=%v", count, err)
	}
}
