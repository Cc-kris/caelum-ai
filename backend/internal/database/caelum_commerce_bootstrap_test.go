package database

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"

	"gorm.io/gorm"
)

func openCommerceBootstrapTestDB(t *testing.T, name string) *gorm.DB {
	t.Helper()
	db, err := Open(Config{
		Driver: "sqlite",
		DSN:    fmt.Sprintf("file:commerce-bootstrap-%s?mode=memory&cache=shared", name),
	})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	return db
}

func withTestCommerceMigrations(t *testing.T, items []migration) {
	t.Helper()
	original := caelumCommerceMigrations
	caelumCommerceMigrations = items
	t.Cleanup(func() { caelumCommerceMigrations = original })
}

func sampleCommerceMigrations(applyCount *int) []migration {
	return []migration{
		{
			version:  1,
			name:     "commerce_test_v1",
			checksum: "sha256:commerce-test-v1",
			apply: func(tx *gorm.DB) error {
				if applyCount != nil {
					*applyCount++
				}
				return tx.Exec("CREATE TABLE IF NOT EXISTS commerce_bootstrap_probe_v1 (id INTEGER PRIMARY KEY)").Error
			},
		},
		{
			version:  2,
			name:     "commerce_test_v2",
			checksum: "sha256:commerce-test-v2",
			apply: func(tx *gorm.DB) error {
				if applyCount != nil {
					*applyCount++
				}
				return tx.Exec("CREATE TABLE IF NOT EXISTS commerce_bootstrap_probe_v2 (id INTEGER PRIMARY KEY)").Error
			},
		},
	}
}

func TestCaelumCommerceBootstrapEmptyDB(t *testing.T) {
	t.Run("default_empty_registry", func(t *testing.T) {
		db := openCommerceBootstrapTestDB(t, "empty-default")
		if err := MigrateSchema(db); err != nil {
			t.Fatalf("MigrateSchema() error = %v", err)
		}
		if !db.Migrator().HasTable(&commerceSchemaMigration{}) {
			t.Fatal("expected caelum_commerce_schema_migrations table to be created")
		}
		status, err := ReadSchemaStatus(db)
		if err != nil {
			t.Fatalf("ReadSchemaStatus() error = %v", err)
		}
		expectedYingce := int64(len(yingceSchemaMigrations))
		expectedCommerce := int64(len(caelumCommerceMigrations))
		if !status.Ready ||
			status.Current != CurrentSchemaVersion ||
			status.Expected != CurrentSchemaVersion ||
			status.YingceCurrent != expectedYingce ||
			status.YingceExpected != expectedYingce ||
			status.CommerceCurrent != expectedCommerce ||
			status.CommerceExpected != expectedCommerce {
			t.Fatalf("unexpected schema status: %+v", status)
		}
	})

	t.Run("populated_registry", func(t *testing.T) {
		applied := 0
		withTestCommerceMigrations(t, sampleCommerceMigrations(&applied))
		db := openCommerceBootstrapTestDB(t, "empty-populated")
		if err := MigrateSchema(db); err != nil {
			t.Fatalf("MigrateSchema() error = %v", err)
		}
		if applied != 2 {
			t.Fatalf("expected 2 commerce migrations applied, got %d", applied)
		}
		if !db.Migrator().HasTable("commerce_bootstrap_probe_v1") || !db.Migrator().HasTable("commerce_bootstrap_probe_v2") {
			t.Fatal("expected commerce probe tables to exist")
		}
		status, err := ReadSchemaStatus(db)
		if err != nil {
			t.Fatalf("ReadSchemaStatus() error = %v", err)
		}
		if !status.Ready ||
			status.Current != CurrentSchemaVersion ||
			status.YingceCurrent != int64(len(yingceSchemaMigrations)) ||
			status.CommerceCurrent != 2 ||
			status.CommerceExpected != 2 {
			t.Fatalf("unexpected schema status: %+v", status)
		}
	})
}

func TestCaelumCommerceBootstrapIdempotent(t *testing.T) {
	applied := 0
	withTestCommerceMigrations(t, sampleCommerceMigrations(&applied))
	db := openCommerceBootstrapTestDB(t, "idempotent")
	if err := MigrateSchema(db); err != nil {
		t.Fatalf("first MigrateSchema() error = %v", err)
	}
	if applied != 2 {
		t.Fatalf("expected 2 migrations on first run, got %d", applied)
	}
	if err := MigrateSchema(db); err != nil {
		t.Fatalf("second MigrateSchema() error = %v", err)
	}
	if applied != 2 {
		t.Fatalf("expected migrations not to re-run on second MigrateSchema, got %d", applied)
	}
	var count int64
	if err := db.Model(&commerceSchemaMigration{}).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("expected 2 commerce migration records, got %d", count)
	}
}

func TestCaelumCommerceBootstrapChecksumMismatch(t *testing.T) {
	withTestCommerceMigrations(t, sampleCommerceMigrations(nil))
	db := openCommerceBootstrapTestDB(t, "checksum-mismatch")
	if err := MigrateSchema(db); err != nil {
		t.Fatalf("MigrateSchema() error = %v", err)
	}
	if err := db.Model(&commerceSchemaMigration{}).
		Where("version = ?", 1).
		Update("checksum", "sha256:tampered").Error; err != nil {
		t.Fatal(err)
	}
	err := RequireSchemaVersion(db)
	if err == nil {
		t.Fatal("expected RequireSchemaVersion to reject tampered commerce checksum")
	}
	if !strings.Contains(err.Error(), "校验和不一致") {
		t.Fatalf("expected checksum mismatch error, got: %v", err)
	}
	err = MigrateSchema(db)
	if err == nil || !strings.Contains(err.Error(), "校验和不一致") {
		t.Fatalf("expected MigrateSchema to reject tampered commerce checksum, got: %v", err)
	}
}

func TestCaelumCommerceBootstrapMissingTable(t *testing.T) {
	db := openCommerceBootstrapTestDB(t, "missing-table")
	if err := MigrateSchema(db); err != nil {
		t.Fatalf("baseline MigrateSchema() error = %v", err)
	}
	if err := db.Migrator().DropTable(&commerceSchemaMigration{}); err != nil {
		t.Fatalf("drop commerce ledger table: %v", err)
	}

	withTestCommerceMigrations(t, sampleCommerceMigrations(nil))

	status, err := ReadSchemaStatus(db)
	if err != nil {
		t.Fatalf("ReadSchemaStatus() error = %v", err)
	}
	if status.Ready {
		t.Fatalf("expected Ready=false when commerce ledger table is missing, got %+v", status)
	}
	if status.CommerceCurrent != 0 || status.CommerceExpected != 2 {
		t.Fatalf("expected commerce status 0/2, got %d/%d", status.CommerceCurrent, status.CommerceExpected)
	}

	err = RequireSchemaVersion(db)
	if err == nil {
		t.Fatal("expected RequireSchemaVersion to fail when commerce ledger table is missing")
	}
	if !strings.Contains(err.Error(), "电商扩展数据库迁移尚未完成，请先执行 migrate-schema up") {
		t.Fatalf("unexpected error message: %v", err)
	}

	if err := MigrateSchema(db); err != nil {
		t.Fatalf("upgrade MigrateSchema() error = %v", err)
	}
	if err := RequireSchemaVersion(db); err != nil {
		t.Fatalf("RequireSchemaVersion() after upgrade error = %v", err)
	}
}

func TestCaelumCommerceBootstrapMissingIntermediateVersion(t *testing.T) {
	withTestCommerceMigrations(t, sampleCommerceMigrations(nil))
	db := openCommerceBootstrapTestDB(t, "missing-intermediate")
	if err := MigrateSchema(db); err != nil {
		t.Fatalf("MigrateSchema() error = %v", err)
	}
	if err := db.Exec("DELETE FROM caelum_commerce_schema_migrations WHERE version = 1").Error; err != nil {
		t.Fatal(err)
	}
	err := RequireSchemaVersion(db)
	if err == nil {
		t.Fatal("expected RequireSchemaVersion to reject missing intermediate commerce migration")
	}
	if !strings.Contains(err.Error(), "电商数据库缺少迁移记录 1") {
		t.Fatalf("unexpected error message: %v", err)
	}
}

func TestCaelumCommerceV1ToV7FullMigration(t *testing.T) {
	models := commerceModels()
	if len(models) != 31 {
		t.Fatalf("expected commerceModels() to return 31 models, got %d", len(models))
	}
	if len(caelumCommerceMigrations) != 7 {
		t.Fatalf("expected 7 commerce migrations (v1~v7), got %d", len(caelumCommerceMigrations))
	}

	t.Run("full_migration_and_idempotency", func(t *testing.T) {
		db := openCommerceBootstrapTestDB(t, "v1-v7-full")
		if err := MigrateSchema(db); err != nil {
			t.Fatalf("first MigrateSchema() error = %v", err)
		}
		if err := MigrateSchema(db); err != nil {
			t.Fatalf("second MigrateSchema() error = %v", err)
		}

		expectedTables := []string{
			// v2 (3)
			"ecommerce_executions",
			"shop_batch_jobs",
			"shop_batch_items",
			// v3 (2)
			"shop_workflow_submissions",
			"shop_workflow_catalog_states",
			// v4 (6)
			"video_replication_projects",
			"video_replication_analyses",
			"video_replication_runs",
			"video_replication_segments",
			"video_replication_run_events",
			"video_replication_voices",
			// v5 (5)
			"shop_script_projects",
			"shop_script_characters",
			"shop_clip_projects",
			"shop_clip_resources",
			"shop_clip_attempts",
			// v6 (5)
			"douyin_hot_items",
			"douyin_hot_analyses",
			"douyin_sync_configs",
			"douyin_sync_runs",
			"douyin_user_bookmarks",
			// v7 (10)
			"marketing_platform_configs",
			"marketing_model_settings",
			"marketing_campaigns",
			"marketing_assets",
			"marketing_platform_drafts",
			"marketing_devices",
			"marketing_device_pairings",
			"publish_schedules",
			"publish_jobs",
			"publish_job_logs",
		}
		for _, table := range expectedTables {
			if !db.Migrator().HasTable(table) {
				t.Errorf("expected table %q to exist", table)
			}
		}

		for _, idx := range []struct {
			table any
			name  string
		}{
			{&model.PoseLibraryItem{}, "idx_pose_library_items_visible_lib"},
			{&model.VideoReplicationRun{}, "idx_video_replication_run_active"},
			{&model.VideoReplicationSegment{}, "idx_vr_seg_active"},
			{&model.VideoReplicationRun{}, "idx_vr_run_idem"},
		} {
			if !db.Migrator().HasIndex(idx.table, idx.name) {
				t.Errorf("expected index %q on %T to exist", idx.name, idx.table)
			}
		}

		// Verify video_replication_run_events.id is auto-incrementing uint64 cursor.
		ev1 := model.VideoReplicationRunEvent{RunID: "r1", UserID: "u1", EventType: "queued", PayloadJSON: "{}", CreatedAt: time.Now().UTC()}
		ev2 := model.VideoReplicationRunEvent{RunID: "r1", UserID: "u1", EventType: "running", PayloadJSON: "{}", CreatedAt: time.Now().UTC()}
		if err := db.Create(&ev1).Error; err != nil {
			t.Fatalf("create event 1: %v", err)
		}
		if err := db.Create(&ev2).Error; err != nil {
			t.Fatalf("create event 2: %v", err)
		}
		if ev1.ID == 0 || ev2.ID <= ev1.ID {
			t.Fatalf("expected strictly monotonic event IDs, got %d then %d", ev1.ID, ev2.ID)
		}

		status, err := ReadSchemaStatus(db)
		if err != nil {
			t.Fatalf("ReadSchemaStatus() error = %v", err)
		}
		if !status.Ready || status.CommerceCurrent != 7 || status.CommerceExpected != 7 {
			t.Fatalf("unexpected schema status: %+v", status)
		}
	})

	t.Run("legacy_existing_tables_backfill", func(t *testing.T) {
		db := openCommerceBootstrapTestDB(t, "v1-v7-legacy-backfill")
		// Simulate pre-commerce legacy schemas without the new columns.
		legacyDDL := []string{
			`CREATE TABLE pose_library_sources (key varchar(64) PRIMARY KEY, name varchar(120) NOT NULL)`,
			`CREATE TABLE pose_library_items (id varchar(36) PRIMARY KEY, source_key varchar(64) NOT NULL, external_key varchar(160) NOT NULL, system varchar(80) NOT NULL, enabled numeric NOT NULL, status varchar(16) NOT NULL)`,
			`CREATE TABLE ecommerce_projects (id varchar(36) PRIMARY KEY, user_id varchar(36) NOT NULL, name varchar(160) NOT NULL, status varchar(32) NOT NULL, draft_json text NOT NULL, plan_json text NOT NULL)`,
			`CREATE TABLE ecommerce_agent_runs (id varchar(36) PRIMARY KEY, user_id varchar(36) NOT NULL, idempotency_key varchar(160) NOT NULL)`,
			`INSERT INTO pose_library_sources (key, name) VALUES ('src-1', 'Legacy Source')`,
			`INSERT INTO pose_library_items (id, source_key, external_key, system, enabled, status) VALUES ('item-1', 'src-1', 'ext-1', 'body', 1, 'ready')`,
			`INSERT INTO ecommerce_projects (id, user_id, name, status, draft_json, plan_json) VALUES ('proj-1', 'u1', 'Legacy', 'draft', '{}', '{}')`,
			`INSERT INTO ecommerce_agent_runs (id, user_id, idempotency_key) VALUES ('run-1', 'u1', 'idem-1')`,
		}
		for _, stmt := range legacyDDL {
			if err := db.Exec(stmt).Error; err != nil {
				t.Fatalf("exec legacy DDL %q: %v", stmt, err)
			}
		}

		if err := migrateCaelumCommerceSchema(db); err != nil {
			t.Fatalf("migrateCaelumCommerceSchema() error = %v", err)
		}

		var srcLib, itemLib, projMod, runMod string
		var runSearchUsed bool
		if err := db.Raw(`SELECT library FROM pose_library_sources WHERE key = 'src-1'`).Scan(&srcLib).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Raw(`SELECT library FROM pose_library_items WHERE id = 'item-1'`).Scan(&itemLib).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Raw(`SELECT source_module FROM ecommerce_projects WHERE id = 'proj-1'`).Scan(&projMod).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Raw(`SELECT source_module FROM ecommerce_agent_runs WHERE id = 'run-1'`).Scan(&runMod).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Raw(`SELECT search_used FROM ecommerce_agent_runs WHERE id = 'run-1'`).Scan(&runSearchUsed).Error; err != nil {
			t.Fatal(err)
		}
		if srcLib != "pose" || itemLib != "pose" {
			t.Fatalf("expected legacy pose library backfill 'pose', got source=%q item=%q", srcLib, itemLib)
		}
		if projMod != "ecommerce" || runMod != "ecommerce" || runSearchUsed {
			t.Fatalf("unexpected ecommerce backfill: proj=%q run=%q searchUsed=%v", projMod, runMod, runSearchUsed)
		}
		if !db.Migrator().HasColumn(&model.EcommerceProject{}, "CoverResourceID") {
			t.Fatal("expected ecommerce_projects.cover_resource_id to be added")
		}
		if !db.Migrator().HasIndex(&model.PoseLibraryItem{}, "idx_pose_library_items_visible_lib") {
			t.Fatal("expected idx_pose_library_items_visible_lib index to be created")
		}

		// Force empty string row and verify re-running v1 backfills it as well.
		if err := db.Exec(`UPDATE pose_library_items SET library = '' WHERE id = 'item-1'`).Error; err != nil {
			t.Fatal(err)
		}
		if err := migrateCommerceV1PoseLibraryKindAndIndex(db); err != nil {
			t.Fatal(err)
		}
		itemLib = ""
		if err := db.Raw(`SELECT library FROM pose_library_items WHERE id = 'item-1'`).Scan(&itemLib).Error; err != nil {
			t.Fatal(err)
		}
		if itemLib != "pose" {
			t.Fatalf("expected empty library backfilled to 'pose', got %q", itemLib)
		}
	})
}

func TestCaelumCommercePartialUniqueIndexes(t *testing.T) {
	db := openCommerceBootstrapTestDB(t, "partial-unique-indexes")
	if err := migrateCaelumCommerceSchema(db); err != nil {
		t.Fatalf("migrateCaelumCommerceSchema() error = %v", err)
	}

	// video_replication_runs: multiple is_active=false allowed for same project_id.
	inactiveRuns := []model.VideoReplicationRun{
		{ID: "run-inact-1", ProjectID: "proj-1", UserID: "u1", IdempotencyKey: "k1", Version: 1, IsActive: false, Status: "failed"},
		{ID: "run-inact-2", ProjectID: "proj-1", UserID: "u1", IdempotencyKey: "k2", Version: 2, IsActive: false, Status: "canceled"},
	}
	for i := range inactiveRuns {
		if err := db.Create(&inactiveRuns[i]).Error; err != nil {
			t.Fatalf("expected inactive run %d to succeed, got error: %v", i+1, err)
		}
	}

	// First is_active=true succeeds.
	activeRun1 := model.VideoReplicationRun{ID: "run-act-1", ProjectID: "proj-1", UserID: "u1", IdempotencyKey: "k3", Version: 3, IsActive: true, Status: "running"}
	if err := db.Create(&activeRun1).Error; err != nil {
		t.Fatalf("expected first active run to succeed, got error: %v", err)
	}

	// Second is_active=true for same project_id must fail unique index.
	activeRun2 := model.VideoReplicationRun{ID: "run-act-2", ProjectID: "proj-1", UserID: "u1", IdempotencyKey: "k4", Version: 4, IsActive: true, Status: "running"}
	if err := db.Create(&activeRun2).Error; err == nil {
		t.Fatal("expected second active run for same project_id to be rejected by idx_video_replication_run_active")
	}

	// Duplicate (user_id, idempotency_key) must fail idx_vr_run_idem even when inactive.
	dupIdem := model.VideoReplicationRun{ID: "run-dup-idem", ProjectID: "proj-2", UserID: "u1", IdempotencyKey: "k1", Version: 1, IsActive: false, Status: "pending"}
	if err := db.Create(&dupIdem).Error; err == nil {
		t.Fatal("expected duplicate (user_id, idempotency_key) to be rejected by idx_vr_run_idem")
	}

	// video_replication_segments: multiple is_active=false allowed for same (run_id, segment_index).
	inactiveSegs := []model.VideoReplicationSegment{
		{ID: "seg-inact-1", RunID: "run-act-1", ProjectID: "proj-1", UserID: "u1", SegmentIndex: 0, Version: 1, IsActive: false, Status: "failed"},
		{ID: "seg-inact-2", RunID: "run-act-1", ProjectID: "proj-1", UserID: "u1", SegmentIndex: 0, Version: 2, IsActive: false, Status: "canceled"},
	}
	for i := range inactiveSegs {
		if err := db.Create(&inactiveSegs[i]).Error; err != nil {
			t.Fatalf("expected inactive segment %d to succeed, got error: %v", i+1, err)
		}
	}

	// First is_active=true segment succeeds.
	activeSeg1 := model.VideoReplicationSegment{ID: "seg-act-1", RunID: "run-act-1", ProjectID: "proj-1", UserID: "u1", SegmentIndex: 0, Version: 3, IsActive: true, Status: "succeeded"}
	if err := db.Create(&activeSeg1).Error; err != nil {
		t.Fatalf("expected first active segment to succeed, got error: %v", err)
	}

	// Second is_active=true for same (run_id, segment_index) must fail unique index.
	activeSeg2 := model.VideoReplicationSegment{ID: "seg-act-2", RunID: "run-act-1", ProjectID: "proj-1", UserID: "u1", SegmentIndex: 0, Version: 4, IsActive: true, Status: "running"}
	if err := db.Create(&activeSeg2).Error; err == nil {
		t.Fatal("expected second active segment for same (run_id, segment_index) to be rejected by idx_vr_seg_active")
	}

	// Different segment_index with is_active=true on same run succeeds.
	otherSeg := model.VideoReplicationSegment{ID: "seg-act-other", RunID: "run-act-1", ProjectID: "proj-1", UserID: "u1", SegmentIndex: 1, Version: 1, IsActive: true, Status: "pending"}
	if err := db.Create(&otherSeg).Error; err != nil {
		t.Fatalf("expected active segment on different segment_index to succeed, got error: %v", err)
	}
}
