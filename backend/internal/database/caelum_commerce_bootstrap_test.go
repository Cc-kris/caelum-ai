package database

import (
	"fmt"
	"strings"
	"testing"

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
