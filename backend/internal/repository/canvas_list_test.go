package repository

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestListCanvasProjectsWithKeyword(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "canvas-list.db")), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.CanvasProject{}); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	seed := []model.CanvasProject{
		{ID: "c1", UserID: "owner", Title: "Summer Sale Campaign", PayloadJSON: `{}`, UpdatedAt: now},
		{ID: "c2", UserID: "owner", Title: "100% Cotton Promo", PayloadJSON: `{}`, UpdatedAt: now.Add(-time.Minute)},
		{ID: "c3", UserID: "owner", Title: "SKU_A1 Hero Banner", PayloadJSON: `{}`, UpdatedAt: now.Add(-2 * time.Minute)},
		{ID: "c4", UserID: "owner", Title: "SKU X1 Hero Banner", PayloadJSON: `{}`, UpdatedAt: now.Add(-3 * time.Minute)},
		{ID: "c5", UserID: "owner", Title: `Backslash \ Lookbook`, PayloadJSON: `{}`, UpdatedAt: now.Add(-4 * time.Minute)},
		{ID: "c6", UserID: "owner", Title: strings.Repeat("a", 100) + "TAIL", PayloadJSON: `{}`, UpdatedAt: now.Add(-5 * time.Minute)},
		{ID: "c-other", UserID: "other-user", Title: "Summer Sale 100% Secret", PayloadJSON: `{}`, UpdatedAt: now},
	}
	for _, row := range seed {
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
	}
	repo := New(db)

	cases := []struct {
		name    string
		keyword string
		wantIDs []string
	}{
		{name: "ordinary substring", keyword: "Campaign", wantIDs: []string{"c1"}},
		{name: "case insensitive and trimmed", keyword: "  summer sale  ", wantIDs: []string{"c1"}},
		{name: "percent escaped", keyword: "%", wantIDs: []string{"c2"}},
		{name: "literal percent phrase", keyword: "100%", wantIDs: []string{"c2"}},
		{name: "underscore escaped", keyword: "sku_a1", wantIDs: []string{"c3"}},
		{name: "backslash escaped", keyword: `\`, wantIDs: []string{"c5"}},
		{name: "empty returns owner only", keyword: "   ", wantIDs: []string{"c1", "c2", "c3", "c4", "c5", "c6"}},
		{name: "no match", keyword: "nonexistent", wantIDs: []string{}},
		{name: "truncated to 100 runes", keyword: strings.Repeat("a", 100) + "UNMATCHED", wantIDs: []string{"c6"}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			projects, total, err := repo.UserCanvasProjectsPage("owner", 1, 20, "", tc.keyword, "updated")
			if err != nil {
				t.Fatalf("UserCanvasProjectsPage(%q) error: %v", tc.keyword, err)
			}
			if total != int64(len(tc.wantIDs)) || len(projects) != len(tc.wantIDs) {
				got := make([]string, 0, len(projects))
				for _, p := range projects {
					got = append(got, p.ID)
				}
				t.Fatalf("keyword %q: got %v (total=%d), want %v", tc.keyword, got, total, tc.wantIDs)
			}
			for i, wantID := range tc.wantIDs {
				if projects[i].ID != wantID {
					t.Fatalf("keyword %q index %d: got %s, want %s", tc.keyword, i, projects[i].ID, wantID)
				}
			}
		})
	}
}
