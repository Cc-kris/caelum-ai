package app

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func newDouyinTestService(t *testing.T) (*Service, *gorm.DB, *model.User, *model.User) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })

	if err := db.AutoMigrate(database.Models()...); err != nil {
		t.Fatal(err)
	}

	admin := &model.User{ID: "admin-dy", Username: "admin-dy", Role: model.UserRoleAdmin, Status: model.UserStatusActive}
	user := &model.User{ID: "user-dy", Username: "user-dy", Role: model.UserRoleUser, Status: model.UserStatusActive}
	if err := db.Create(admin).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatal(err)
	}

	svc := New(repository.New(db), t.TempDir())
	t.Cleanup(func() { _ = svc.Close() })
	return svc, db, admin, user
}

func TestDouyinSyncSkippedWithoutKey(t *testing.T) {
	t.Setenv("SANDBASE_API_KEY", "")
	svc, _, admin, user := newDouyinTestService(t)

	// Worker startup with empty key skips cleanly without panic or background spinning.
	svc.startDouyinSyncWorker(context.Background())
	// Calling again should remain a clean no-op.
	svc.startDouyinSyncWorker(context.Background())

	cfg, err := svc.AdminGetDouyinConfig(admin)
	if err != nil {
		t.Fatalf("AdminGetDouyinConfig failed: %v", err)
	}
	if cfg.SandbaseConfigured {
		t.Fatal("expected sandbaseConfigured=false when SANDBASE_API_KEY is empty")
	}

	runs, err := svc.AdminListDouyinSyncRuns(admin, 1, 20)
	if err != nil {
		t.Fatalf("AdminListDouyinSyncRuns failed: %v", err)
	}
	if runs.Total != 0 || len(runs.Items) != 0 {
		t.Fatalf("expected zero runs, got total=%d len=%d", runs.Total, len(runs.Items))
	}

	syncRes, err := svc.AdminTriggerDouyinSync(context.Background(), admin, DouyinSyncRequest{})
	if err != nil {
		t.Fatalf("AdminTriggerDouyinSync failed: %v", err)
	}
	if !syncRes.Skipped {
		t.Fatal("expected manual sync to be skipped when SANDBASE_API_KEY is empty")
	}

	listRes, err := svc.ListDouyinHotItems(user.ID, DouyinHotListFilter{Page: 1, PageSize: 20})
	if err != nil {
		t.Fatalf("ListDouyinHotItems failed: %v", err)
	}
	if listRes.Total != 0 || len(listRes.Items) != 0 {
		t.Fatalf("expected empty hot list, got %+v", listRes)
	}

	// Non-admin must be rejected.
	_, err = svc.AdminGetDouyinConfig(user)
	assertAppErrorStatus(t, err, http.StatusForbidden)
}

func TestDouyinListFilterAndBlockIsolation(t *testing.T) {
	svc, db, admin, user := newDouyinTestService(t)
	now := time.Now().UTC()
	t12h := now.Add(-12 * time.Hour)
	t5d := now.Add(-5 * 24 * time.Hour)
	t20d := now.Add(-20 * 24 * time.Hour)
	t45d := now.Add(-45 * 24 * time.Hour)

	items := []model.DouyinHotItem{
		{ID: "dy-1", ExternalID: "ext-1", Category: "beauty", Title: "春季保湿面霜爆款测评", AuthorName: "小美护肤", SalesScore: 950, DiggCount: 1200, PublishedAt: &t12h, CreatedAt: now, UpdatedAt: now},
		{ID: "dy-2", ExternalID: "ext-2", Category: "beauty", Title: "精华液开箱推荐 100%", AuthorName: "美妆达人", SalesScore: 700, DiggCount: 5400, PublishedAt: &t5d, CreatedAt: now, UpdatedAt: now},
		{ID: "dy-3", ExternalID: "ext-3", Category: "digital", Title: "降噪耳机对比评测", AuthorName: "数码老张", SalesScore: 880, DiggCount: 3100, PublishedAt: &t20d, CreatedAt: now, UpdatedAt: now},
		{ID: "dy-4", ExternalID: "ext-4", Category: "digital", Title: "旧款充电宝合集", AuthorName: "数码小王", SalesScore: 999, DiggCount: 9999, PublishedAt: &t45d, CreatedAt: now, UpdatedAt: now},
	}
	for i := range items {
		if err := db.Create(&items[i]).Error; err != nil {
			t.Fatal(err)
		}
	}

	analysis := &model.DouyinHotAnalysis{
		ID:        "an-1",
		ItemID:    "dy-1",
		Summary:   "前3秒痛点切入，节奏紧凑",
		HooksJSON: `["痛点对比","结果前置"]`,
		Status:    "ready",
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := db.Create(analysis).Error; err != nil {
		t.Fatal(err)
	}

	// Simulate an existing video replication project referencing dy-1.
	repl := &model.VideoReplicationProject{
		ID:           "vr-1",
		UserID:       user.ID,
		Title:        "复刻保湿面霜视频",
		SourceType:   "douyin",
		DouyinItemID: "dy-1",
		Status:       "draft",
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	if err := db.Create(repl).Error; err != nil {
		t.Fatal(err)
	}

	// Period filters
	res24h, err := svc.ListDouyinHotItems(user.ID, DouyinHotListFilter{Period: "24h"})
	if err != nil || res24h.Total != 1 || res24h.Items[0].ID != "dy-1" {
		t.Fatalf("period=24h got err=%v total=%d items=%+v", err, res24h.Total, res24h.Items)
	}
	res7d, err := svc.ListDouyinHotItems(user.ID, DouyinHotListFilter{Period: "7d"})
	if err != nil || res7d.Total != 2 {
		t.Fatalf("period=7d got err=%v total=%d", err, res7d.Total)
	}
	res30d, err := svc.ListDouyinHotItems(user.ID, DouyinHotListFilter{Period: "30d"})
	if err != nil || res30d.Total != 3 {
		t.Fatalf("period=30d got err=%v total=%d", err, res30d.Total)
	}

	// Sort modes
	resSales, err := svc.ListDouyinHotItems(user.ID, DouyinHotListFilter{Period: "30d", Sort: "sales"})
	if err != nil || resSales.Items[0].ID != "dy-1" || resSales.Items[1].ID != "dy-3" {
		t.Fatalf("sort=sales unexpected order: err=%v items=%+v", err, resSales.Items)
	}
	resDigg, err := svc.ListDouyinHotItems(user.ID, DouyinHotListFilter{Period: "30d", Sort: "digg"})
	if err != nil || resDigg.Items[0].ID != "dy-2" || resDigg.Items[1].ID != "dy-3" {
		t.Fatalf("sort=digg unexpected order: err=%v items=%+v", err, resDigg.Items)
	}
	resLatest, err := svc.ListDouyinHotItems(user.ID, DouyinHotListFilter{Period: "30d", Sort: "latest"})
	if err != nil || resLatest.Items[0].ID != "dy-1" || resLatest.Items[1].ID != "dy-2" {
		t.Fatalf("sort=latest unexpected order: err=%v items=%+v", err, resLatest.Items)
	}

	// Category & keyword literal escaping
	resCat, err := svc.ListDouyinHotItems(user.ID, DouyinHotListFilter{Category: "beauty", Query: "100%"})
	if err != nil || resCat.Total != 1 || resCat.Items[0].ID != "dy-2" {
		t.Fatalf("category+literal query got err=%v total=%d", err, resCat.Total)
	}

	// Bookmark toggle isolation
	bm, err := svc.ToggleDouyinBookmark(user.ID, "dy-1")
	if err != nil || !bm.Bookmarked {
		t.Fatalf("expected bookmark=true, got %+v err=%v", bm, err)
	}
	resUser, _ := svc.ListDouyinHotItems(user.ID, DouyinHotListFilter{Period: "24h"})
	if !resUser.Items[0].Bookmarked {
		t.Fatal("expected user's bookmark flag to be true")
	}
	resAdmin, _ := svc.ListDouyinHotItems(admin.ID, DouyinHotListFilter{Period: "24h"})
	if resAdmin.Items[0].Bookmarked {
		t.Fatal("expected other user's bookmark flag to remain false")
	}

	// Block dy-1: MUST disappear from public list, MUST remain readable by ID & replication project.
	blockedItem, err := svc.AdminSetDouyinItemBlocked(admin, "dy-1", true)
	if err != nil || !blockedItem.Blocked {
		t.Fatalf("AdminSetDouyinItemBlocked failed: %+v err=%v", blockedItem, err)
	}
	afterBlock, err := svc.ListDouyinHotItems(user.ID, DouyinHotListFilter{Period: "24h"})
	if err != nil || afterBlock.Total != 0 {
		t.Fatalf("blocked item leaked into public list: err=%v total=%d", err, afterBlock.Total)
	}
	var savedRepl model.VideoReplicationProject
	if err := db.First(&savedRepl, "id = ?", "vr-1").Error; err != nil {
		t.Fatalf("replication project lookup failed after block: %v", err)
	}
	linkedItem, err := svc.GetDouyinHotItem(savedRepl.DouyinItemID)
	if err != nil || linkedItem.ID != "dy-1" || !linkedItem.Blocked {
		t.Fatalf("expected linked blocked item to stay readable by ID: item=%+v err=%v", linkedItem, err)
	}
	gotAnalysis, err := svc.GetDouyinHotAnalysis("dy-1")
	if err != nil || gotAnalysis.Summary == "" {
		t.Fatalf("expected analysis report to stay readable: %+v err=%v", gotAnalysis, err)
	}
	// Upsert by external_id must preserve blocked=true and existing ID.
	upserted, created, err := svc.repo.UpsertDouyinHotItem(&model.DouyinHotItem{
		ID:         "new-id-should-be-ignored",
		ExternalID: "ext-1",
		Category:   "beauty",
		Title:      "更新后的标题",
		SalesScore: 9999,
		UpdatedAt:  time.Now().UTC(),
	})
	if err != nil || created || upserted.ID != "dy-1" || !upserted.Blocked {
		t.Fatalf("upsert failed to preserve ID/blocked: created=%v item=%+v err=%v", created, upserted, err)
	}
}

func TestDouyinMediaProxyExpired(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	svc, db, _, _ := newDouyinTestService(t)

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/forbidden.mp4":
			w.WriteHeader(http.StatusForbidden)
		case "/notfound.mp4":
			w.WriteHeader(http.StatusNotFound)
		case "/gone.mp4":
			w.WriteHeader(http.StatusGone)
		case "/ok.mp4":
			data := []byte("0123456789abcdef")
			if r.Header.Get("Range") == "bytes=0-3" {
				w.Header().Set("Content-Type", "video/mp4")
				w.Header().Set("Accept-Ranges", "bytes")
				w.Header().Set("Content-Range", "bytes 0-3/16")
				w.WriteHeader(http.StatusPartialContent)
				_, _ = w.Write(data[:4])
				return
			}
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(data)
		}
	}))
	t.Cleanup(upstream.Close)

	now := time.Now().UTC()
	for _, tc := range []struct {
		id   string
		path string
	}{
		{"dy-403", "/forbidden.mp4"},
		{"dy-404", "/notfound.mp4"},
		{"dy-410", "/gone.mp4"},
	} {
		row := model.DouyinHotItem{
			ID:         tc.id,
			ExternalID: "ext-" + tc.id,
			Category:   "beauty",
			Title:      "expired test",
			VideoURL:   upstream.URL + tc.path,
			CreatedAt:  now,
			UpdatedAt:  now,
		}
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
		_, err := svc.OpenDouyinHotMedia(context.Background(), tc.id, "")
		var appErr *AppError
		if !errors.As(err, &appErr) {
			t.Fatalf("%s: expected *AppError, got %T (%v)", tc.id, err, err)
		}
		if appErr.Status != http.StatusGone || appErr.Reason != ReasonDouyinMediaExpired {
			t.Fatalf("%s: got status=%d reason=%q, want 410 %q", tc.id, appErr.Status, appErr.Reason, ReasonDouyinMediaExpired)
		}
	}

	// Range forwarding works against healthy upstream.
	okItem := model.DouyinHotItem{
		ID:         "dy-ok",
		ExternalID: "ext-ok",
		Category:   "beauty",
		Title:      "range ok",
		VideoURL:   upstream.URL + "/ok.mp4",
		CreatedAt:  now,
		UpdatedAt:  now,
	}
	if err := db.Create(&okItem).Error; err != nil {
		t.Fatal(err)
	}
	stream, err := svc.OpenDouyinHotMedia(context.Background(), "dy-ok", "bytes=0-3")
	if err != nil {
		t.Fatalf("OpenDouyinHotMedia range failed: %v", err)
	}
	defer stream.Close()
	if stream.ProxyResponse == nil || stream.ProxyResponse.StatusCode != http.StatusPartialContent {
		t.Fatalf("expected proxied 206, got %+v", stream.ProxyResponse)
	}
	body, _ := io.ReadAll(stream.ProxyResponse.Body)
	if string(body) != "0123" {
		t.Fatalf("range body = %q, want 0123", string(body))
	}

	// Local cached resource takes precedence over expired remote URL.
	objKey := "douyin-videos/cached.mp4"
	fullPath := filepath.Join(svc.dataDir, "resources", filepath.FromSlash(objKey))
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("cached-mp4-data"), 0o600); err != nil {
		t.Fatal(err)
	}
	res := &model.Resource{
		ID:        "res-cached-1",
		UserID:    douyinSystemResourceOwner,
		Kind:      "video",
		Status:    model.ResourceStatusReady,
		Provider:  "local",
		ObjectKey: objKey,
		MimeType:  "video/mp4",
		Size:      int64(len("cached-mp4-data")),
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := db.Create(res).Error; err != nil {
		t.Fatal(err)
	}
	cachedItem := model.DouyinHotItem{
		ID:                    "dy-cached",
		ExternalID:            "ext-cached",
		Category:              "beauty",
		Title:                 "cached ok",
		VideoURL:              upstream.URL + "/forbidden.mp4",
		CachedVideoResourceID: res.ID,
		CreatedAt:             now,
		UpdatedAt:             now,
	}
	if err := db.Create(&cachedItem).Error; err != nil {
		t.Fatal(err)
	}
	cachedStream, err := svc.OpenDouyinHotMedia(context.Background(), "dy-cached", "")
	if err != nil {
		t.Fatalf("expected cached video to bypass expired URL: %v", err)
	}
	defer cachedStream.Close()
	if cachedStream.LocalFile == nil || cachedStream.LocalResource == nil || cachedStream.LocalResource.ID != res.ID {
		t.Fatalf("expected LocalFile stream for cached resource, got %+v", cachedStream)
	}
}

func TestDouyinManualSyncAndConcurrencyLock(t *testing.T) {
	const secretKey = "sb-super-secret-do-not-leak-xyz"
	t.Setenv("SANDBASE_API_KEY", secretKey)
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	svc, db, admin, _ := newDouyinTestService(t)

	// Minimal valid 1x1 PNG bytes.
	pngBytes := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
		0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
		0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
		0x42, 0x60, 0x82,
	}

	var serverURL string
	failMode := false
	mockServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/cover.png" {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(pngBytes)
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+secretKey {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if failMode {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte("echo " + secretKey))
			return
		}
		resp := map[string]any{
			"code": 0,
			"outputs": []any{
				map[string]any{
					"data": map[string]any{
						"code": 0,
						"data": map[string]any{
							"objs": []any{
								map[string]any{
									"id":          "740001",
									"title":       "爆款精华液实测",
									"nick":        "官方测评号",
									"cover":       serverURL + "/cover.png",
									"item_url":    serverURL + "/video.mp4",
									"sales_score": 888,
									"likes":       1234,
									"create_time": time.Now().UTC().Unix(),
								},
							},
						},
					},
				},
			},
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(resp)
	}))
	t.Cleanup(mockServer.Close)
	serverURL = mockServer.URL
	t.Setenv("SANDBASE_URL", mockServer.URL+"/sync")

	// Save config and run manual sync.
	cfgView, err := svc.AdminUpdateDouyinConfig(admin, DouyinAdminConfigUpdateInput{
		Categories: []DouyinSyncConfigInput{{Category: "beauty", Label: "美妆护肤", Enabled: true, IntervalMinutes: 30, MaxItems: 20}},
	})
	if err != nil || !cfgView.SandbaseConfigured || len(cfgView.Categories) != 1 {
		t.Fatalf("AdminUpdateDouyinConfig unexpected result: %+v err=%v", cfgView, err)
	}

	syncRes, err := svc.AdminTriggerDouyinSync(context.Background(), admin, DouyinSyncRequest{Category: "beauty"})
	if err != nil {
		t.Fatalf("AdminTriggerDouyinSync failed: %v", err)
	}
	if syncRes.Skipped || len(syncRes.Runs) != 1 || syncRes.Runs[0].Status != "succeeded" || syncRes.Runs[0].UpsertedCount != 1 {
		t.Fatalf("unexpected sync result: %+v", syncRes)
	}

	var syncedItem model.DouyinHotItem
	if err := db.First(&syncedItem, "external_id = ?", "740001").Error; err != nil {
		t.Fatalf("expected upserted item: %v", err)
	}
	if syncedItem.CoverResourceID == "" {
		t.Fatal("expected cover image to be downloaded and stored in cover_resource_id")
	}

	// Simulate lock held -> concurrent manual trigger returns 409.
	release, acquired, err := svc.acquireDouyinCategoryLock(context.Background(), "beauty")
	if err != nil || !acquired {
		t.Fatalf("failed to acquire test lock: acquired=%v err=%v", acquired, err)
	}
	_, lockErr := svc.AdminTriggerDouyinSync(context.Background(), admin, DouyinSyncRequest{Category: "beauty"})
	release()
	assertAppErrorStatus(t, lockErr, http.StatusConflict)

	// Upstream error must be recorded cleanly without leaking secret key.
	failMode = true
	failRes, err := svc.AdminTriggerDouyinSync(context.Background(), admin, DouyinSyncRequest{Category: "beauty"})
	if err != nil || len(failRes.Runs) != 1 || failRes.Runs[0].Status != "failed" {
		t.Fatalf("expected failed run log, got %+v err=%v", failRes, err)
	}
	if strings.Contains(failRes.Runs[0].ErrorMessage, secretKey) {
		t.Fatal("SANDBASE_API_KEY leaked in sync run error message")
	}
}
