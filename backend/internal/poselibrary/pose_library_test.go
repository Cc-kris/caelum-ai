package poselibrary

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

type stubAdminGate struct{}

func (stubAdminGate) RequireAdmin(user *model.User) error {
	if user == nil || user.Role != model.UserRoleAdmin {
		return kernel.Forbidden("需要管理员权限")
	}
	return nil
}

func (stubAdminGate) AppendAudit(*model.User, string, string, string, string, any) error {
	return nil
}

func newPoseLibraryTestService(t *testing.T) (*Service, *gorm.DB, string) {
	t.Helper()
	dir := t.TempDir()
	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "pose.db")), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.PoseLibrarySource{}, &model.PoseLibraryItem{}); err != nil {
		t.Fatal(err)
	}
	return New(repository.New(db), dir, stubAdminGate{}), db, dir
}

func testPNGBytes(t *testing.T, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	for y := 0; y < 16; y++ {
		for x := 0; x < 16; x++ {
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func assertBadRequest(t *testing.T, err error) {
	t.Helper()
	if err == nil {
		t.Fatal("expected 400 error, got nil")
	}
	var appErr *kernel.AppError
	if !errors.As(err, &appErr) || appErr.Status != 400 {
		t.Fatalf("expected 400 *kernel.AppError, got %T: %v", err, err)
	}
}

func TestPoseLibraryDualKindIsolation(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want string
		ok   bool
	}{
		{"", LibraryPose, true},
		{"   ", LibraryPose, true},
		{"pose", LibraryPose, true},
		{"POSE", LibraryPose, true},
		{"garment", LibraryGarment, true},
		{" Garment ", LibraryGarment, true},
		{"invalid", "", false},
		{"poses", "", false},
	} {
		got, err := NormalizeLibrary(tc.raw)
		if tc.ok {
			if err != nil || got != tc.want {
				t.Fatalf("NormalizeLibrary(%q) = (%q, %v), want (%q, nil)", tc.raw, got, err, tc.want)
			}
		} else {
			assertBadRequest(t, err)
		}
	}

	svc, db, dir := newPoseLibraryTestService(t)
	admin := &model.User{ID: "admin-1", Role: model.UserRoleAdmin}
	user := &model.User{ID: "user-1", Role: model.UserRoleUser}
	pngData := testPNGBytes(t, color.RGBA{R: 120, G: 160, B: 200, A: 255})

	poseItem, err := svc.CreateCustomItem(admin, CreateItemRequest{
		Name: "站姿示例", Category: "站姿", Angle: "正面", Data: pngData,
	})
	if err != nil {
		t.Fatalf("create pose item: %v", err)
	}
	if poseItem.Library != LibraryPose || poseItem.SourceKey != SourceCustom {
		t.Fatalf("unexpected pose item metadata: library=%q source=%q", poseItem.Library, poseItem.SourceKey)
	}
	if _, err := os.Stat(filepath.Join(dir, libraryDirName, poseItem.ID, "image.png")); err != nil {
		t.Fatalf("pose image missing at expected path: %v", err)
	}

	garmentItem, err := svc.CreateCustomItem(admin, CreateItemRequest{
		Library: LibraryGarment, Name: "针织开衫", Category: "上衣", Angle: "正面", Data: pngData,
	})
	if err != nil {
		t.Fatalf("create garment item: %v", err)
	}
	if garmentItem.Library != LibraryGarment || garmentItem.SourceKey != SourceCustomGarment {
		t.Fatalf("unexpected garment item metadata: library=%q source=%q", garmentItem.Library, garmentItem.SourceKey)
	}
	if _, err := os.Stat(filepath.Join(dir, libraryDirName, garmentItem.ID, "image.png")); err != nil {
		t.Fatalf("garment image missing at expected path: %v", err)
	}

	if _, err := svc.CreateCustomItem(admin, CreateItemRequest{
		Library: "invalid", Name: "bad", Data: pngData,
	}); err == nil {
		t.Fatal("expected error for invalid library on create")
	} else {
		assertBadRequest(t, err)
	}

	// Default catalog (empty library) returns only pose items.
	defaultCatalog, err := svc.Catalog(user, CatalogQuery{})
	if err != nil {
		t.Fatalf("default catalog: %v", err)
	}
	if defaultCatalog.Total != 1 || len(defaultCatalog.Poses) != 1 || defaultCatalog.Poses[0].Name != "站姿示例" || defaultCatalog.Poses[0].Library != LibraryPose {
		t.Fatalf("default catalog leaked garment or missed pose: %+v", defaultCatalog)
	}
	if len(defaultCatalog.Facets.Categories) != 1 || defaultCatalog.Facets.Categories[0].Name != "站姿" {
		t.Fatalf("default catalog facets leaked garment: %+v", defaultCatalog.Facets)
	}

	// Garment catalog returns only garment items.
	garmentCatalog, err := svc.Catalog(user, CatalogQuery{Library: LibraryGarment})
	if err != nil {
		t.Fatalf("garment catalog: %v", err)
	}
	if garmentCatalog.Total != 1 || len(garmentCatalog.Poses) != 1 || garmentCatalog.Poses[0].Name != "针织开衫" || garmentCatalog.Poses[0].Library != LibraryGarment {
		t.Fatalf("garment catalog leaked pose or missed garment: %+v", garmentCatalog)
	}
	if len(garmentCatalog.Facets.Categories) != 1 || garmentCatalog.Facets.Categories[0].Name != "上衣" {
		t.Fatalf("garment catalog facets leaked pose: %+v", garmentCatalog.Facets)
	}

	// Invalid catalog library returns 400.
	_, err = svc.Catalog(user, CatalogQuery{Library: "invalid"})
	assertBadRequest(t, err)

	// Admin list isolation.
	defaultAdmin, err := svc.AdminList(admin, AdminQuery{})
	if err != nil {
		t.Fatalf("default admin list: %v", err)
	}
	if defaultAdmin.Total != 1 || defaultAdmin.Stats.Total != 1 || defaultAdmin.Items[0].ID != poseItem.ID {
		t.Fatalf("default admin list mismatch: %+v", defaultAdmin)
	}
	if len(defaultAdmin.Sources) != 1 || defaultAdmin.Sources[0].Library != LibraryPose {
		t.Fatalf("default admin sources mismatch: %+v", defaultAdmin.Sources)
	}

	garmentAdmin, err := svc.AdminList(admin, AdminQuery{Library: LibraryGarment})
	if err != nil {
		t.Fatalf("garment admin list: %v", err)
	}
	if garmentAdmin.Total != 1 || garmentAdmin.Stats.Total != 1 || garmentAdmin.Items[0].ID != garmentItem.ID {
		t.Fatalf("garment admin list mismatch: %+v", garmentAdmin)
	}
	if len(garmentAdmin.Sources) != 1 || garmentAdmin.Sources[0].Library != LibraryGarment {
		t.Fatalf("garment admin sources mismatch: %+v", garmentAdmin.Sources)
	}

	_, err = svc.AdminList(admin, AdminQuery{Library: "invalid"})
	assertBadRequest(t, err)

	// Import pack persists library into source and items, and rejects cross-library source key collision.
	packJSON, err := json.Marshal(map[string]any{
		"format":  PackFormat,
		"version": 1,
		"source": map[string]any{
			"key":  "garment-pack-a",
			"name": "服装示例包",
		},
		"items": []map[string]any{
			{
				"key":      "g1",
				"group":    "g1",
				"system":   "女装",
				"category": "裙装",
				"name":     "百褶裙",
				"angle":    "正面",
				"image":    "https://example.com/g1.png",
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	imported, err := svc.Import(admin, ImportRequest{
		Library: LibraryGarment,
		Data:    packJSON,
		Systems: []string{"女装"},
	})
	if err != nil {
		t.Fatalf("import garment pack: %v", err)
	}
	if imported.Source.Library != LibraryGarment || imported.Created != 1 {
		t.Fatalf("unexpected import result: %+v", imported)
	}
	var storedSource model.PoseLibrarySource
	if err := db.First(&storedSource, "key = ?", "garment-pack-a").Error; err != nil {
		t.Fatal(err)
	}
	if storedSource.Library != LibraryGarment {
		t.Fatalf("stored source library = %q, want %q", storedSource.Library, LibraryGarment)
	}
	var storedItem model.PoseLibraryItem
	if err := db.First(&storedItem, "source_key = ? AND external_key = ?", "garment-pack-a", "g1").Error; err != nil {
		t.Fatal(err)
	}
	if storedItem.Library != LibraryGarment {
		t.Fatalf("stored item library = %q, want %q", storedItem.Library, LibraryGarment)
	}
	// Importing same source key into pose must be rejected with 400.
	_, err = svc.Import(admin, ImportRequest{
		Library: LibraryPose,
		Data:    packJSON,
		Systems: []string{"女装"},
	})
	assertBadRequest(t, err)

	// Invalid library on import/sync/bulk returns 400.
	_, err = svc.Import(admin, ImportRequest{Library: "invalid", Data: packJSON, Systems: []string{"女装"}})
	assertBadRequest(t, err)
	_, err = svc.SyncImages(context.Background(), admin, SyncRequest{Library: "invalid"})
	assertBadRequest(t, err)
	_, err = svc.Bulk(admin, BulkRequest{Library: "invalid", Action: "disable", System: "站点自建"})
	assertBadRequest(t, err)

	// SyncImages scoped by library does not requeue or count other library's failed items.
	if err := db.Model(&model.PoseLibraryItem{}).Where("id = ?", storedItem.ID).Update("status", model.PoseLibraryStatusFailed).Error; err != nil {
		t.Fatal(err)
	}
	poseSync, err := svc.SyncImages(context.Background(), admin, SyncRequest{Library: LibraryPose, RetryFailed: true})
	if err != nil {
		t.Fatalf("pose sync: %v", err)
	}
	if poseSync.Stats.Failed != 0 || poseSync.Processed != 0 {
		t.Fatalf("pose sync touched garment items: %+v", poseSync)
	}
	if err := db.First(&storedItem, "id = ?", storedItem.ID).Error; err != nil {
		t.Fatal(err)
	}
	if storedItem.Status != model.PoseLibraryStatusFailed {
		t.Fatalf("garment item status was modified by pose sync: %q", storedItem.Status)
	}

	// Bulk by system scoped to garment must leave pose item enabled.
	bulkRes, err := svc.Bulk(admin, BulkRequest{Library: LibraryGarment, Action: "disable", System: "站点自建"})
	if err != nil {
		t.Fatalf("bulk disable garment: %v", err)
	}
	if bulkRes.Affected != 1 {
		t.Fatalf("expected 1 garment item disabled, got %d", bulkRes.Affected)
	}
	poseCheck, err := svc.adminItem(poseItem.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !poseCheck.Enabled {
		t.Fatal("pose item was disabled by garment bulk operation")
	}

	// Re-enable garment item for ImagesForUse check.
	if _, err := svc.Bulk(admin, BulkRequest{Library: LibraryGarment, Action: "enable", System: "站点自建"}); err != nil {
		t.Fatal(err)
	}
	sources, err := svc.ImagesForUse(user, []string{poseItem.ID, garmentItem.ID})
	if err != nil {
		t.Fatalf("ImagesForUse: %v", err)
	}
	if len(sources) != 2 {
		t.Fatalf("expected 2 use sources, got %d", len(sources))
	}
	if sources[0].Item.Library != LibraryPose || !strings.HasPrefix(sources[0].FileName, "姿势-") {
		t.Fatalf("unexpected pose use source: lib=%q file=%q", sources[0].Item.Library, sources[0].FileName)
	}
	if sources[1].Item.Library != LibraryGarment || !strings.HasPrefix(sources[1].FileName, "服装-") {
		t.Fatalf("unexpected garment use source: lib=%q file=%q", sources[1].Item.Library, sources[1].FileName)
	}
}
