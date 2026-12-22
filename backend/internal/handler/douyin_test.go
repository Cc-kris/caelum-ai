package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/auth"
	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestDouyinRoutesFeatureGateMediaAndAdmin(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Setenv("SANDBASE_API_KEY", "")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")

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
	for _, row := range []any{
		&model.User{ID: "admin-1", Username: "admin-1", Role: model.UserRoleAdmin, Status: model.UserStatusActive},
		&model.User{ID: "user-1", Username: "user-1", Role: model.UserRoleUser, Status: model.UserStatusActive},
		&model.AuthSession{ID: "sess-admin", UserID: "admin-1", TokenHash: auth.HashToken("admin-token"), ExpiresAt: time.Now().Add(time.Hour)},
		&model.AuthSession{ID: "sess-user", UserID: "user-1", TokenHash: auth.HashToken("user-token"), ExpiresAt: time.Now().Add(time.Hour)},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}

	dataDir := t.TempDir()
	svc := service.New(repository.New(db), dataDir)
	t.Cleanup(func() { _ = svc.Close() })

	router := gin.New()
	RegisterCaelumCommerceRoutes(router.Group("/api"), svc)

	doReq := func(method, path, cookieVal, body string, headers map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if cookieVal != "" {
			req.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: cookieVal})
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		out := httptest.NewRecorder()
		router.ServeHTTP(out, req)
		return out
	}

	// Unauthenticated -> 401; feature disabled -> 403.
	if out := doReq(http.MethodGet, "/api/douyin/hot", "", "", nil); out.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated /douyin/hot status=%d, want 401", out.Code)
	}
	if out := doReq(http.MethodGet, "/api/douyin/hot", "sess-user.user-token", "", nil); out.Code != http.StatusForbidden {
		t.Fatalf("feature-disabled /douyin/hot status=%d, want 403: %s", out.Code, out.Body.String())
	}

	// Enable FeatureDouyinHot.
	enabled := true
	if _, err := svc.PatchCommerceFeatureAvailability(
		&model.User{ID: "admin-1", Role: model.UserRoleAdmin},
		service.CommerceFeatureAvailabilityPatch{DouyinHotEnabled: &enabled},
	); err != nil {
		t.Fatal(err)
	}

	// Seed an expired remote item and a locally cached video item.
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	}))
	t.Cleanup(upstream.Close)

	now := time.Now().UTC()
	objKey := "douyin-videos/test-range.mp4"
	fullPath := filepath.Join(dataDir, "resources", filepath.FromSlash(objKey))
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("ABCDEFGHIJ"), 0o600); err != nil {
		t.Fatal(err)
	}
	localRes := &model.Resource{
		ID:        "res-dy-local",
		UserID:    "system",
		Kind:      "video",
		Status:    model.ResourceStatusReady,
		Provider:  "local",
		ObjectKey: objKey,
		MimeType:  "video/mp4",
		Size:      10,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := db.Create(localRes).Error; err != nil {
		t.Fatal(err)
	}
	for _, row := range []any{
		&model.DouyinHotItem{ID: "item-exp", ExternalID: "e-exp", Category: "beauty", Title: "过期视频", VideoURL: upstream.URL + "/exp.mp4", PublishedAt: &now, CreatedAt: now, UpdatedAt: now},
		&model.DouyinHotItem{ID: "item-loc", ExternalID: "e-loc", Category: "beauty", Title: "缓存视频", CachedVideoResourceID: localRes.ID, PublishedAt: &now, CreatedAt: now, UpdatedAt: now},
		&model.DouyinHotAnalysis{ID: "an-loc", ItemID: "item-loc", Summary: "拆解测试", Status: "ready", CreatedAt: now, UpdatedAt: now},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}

	// GET /api/douyin/hot/:id/media (expired upstream 403 -> HTTP 410 DOUYIN_MEDIA_EXPIRED)
	expOut := doReq(http.MethodGet, "/api/douyin/hot/item-exp/media", "sess-user.user-token", "", nil)
	if expOut.Code != http.StatusGone {
		t.Fatalf("expired media status=%d, want 410: %s", expOut.Code, expOut.Body.String())
	}
	var expEnv struct {
		Reason string `json:"reason"`
	}
	if err := json.Unmarshal(expOut.Body.Bytes(), &expEnv); err != nil {
		t.Fatal(err)
	}
	if expEnv.Reason != string(service.ReasonDouyinMediaExpired) {
		t.Fatalf("expired media reason=%q, want %q", expEnv.Reason, service.ReasonDouyinMediaExpired)
	}

	// GET /api/douyin/hot/:id/media (local cached resource + Range -> HTTP 206)
	rangeOut := doReq(http.MethodGet, "/api/douyin/hot/item-loc/media", "sess-user.user-token", "", map[string]string{"Range": "bytes=2-5"})
	if rangeOut.Code != http.StatusPartialContent || rangeOut.Body.String() != "CDEF" {
		t.Fatalf("local range media status=%d body=%q, want 206 CDEF", rangeOut.Code, rangeOut.Body.String())
	}

	// GET /api/douyin/hot/:id/analysis
	anOut := doReq(http.MethodGet, "/api/douyin/hot/item-loc/analysis", "sess-user.user-token", "", nil)
	if anOut.Code != http.StatusOK {
		t.Fatalf("analysis status=%d, want 200: %s", anOut.Code, anOut.Body.String())
	}

	// POST /api/douyin/hot/:id/bookmark
	bmOut := doReq(http.MethodPost, "/api/douyin/hot/item-loc/bookmark", "sess-user.user-token", "", nil)
	if bmOut.Code != http.StatusOK || !strings.Contains(bmOut.Body.String(), `"bookmarked":true`) {
		t.Fatalf("bookmark status=%d body=%s", bmOut.Code, bmOut.Body.String())
	}

	// Admin routes reject non-admin with 403.
	if out := doReq(http.MethodGet, "/api/admin/douyin/config", "sess-user.user-token", "", nil); out.Code != http.StatusForbidden {
		t.Fatalf("non-admin /admin/douyin/config status=%d, want 403", out.Code)
	}
	if out := doReq(http.MethodPatch, "/api/admin/douyin/items/item-loc/block", "sess-user.user-token", `{"blocked":true}`, nil); out.Code != http.StatusForbidden {
		t.Fatalf("non-admin block status=%d, want 403", out.Code)
	}

	// Admin config returns sandbaseConfigured=false cleanly.
	cfgOut := doReq(http.MethodGet, "/api/admin/douyin/config", "sess-admin.admin-token", "", nil)
	if cfgOut.Code != http.StatusOK || !strings.Contains(cfgOut.Body.String(), `"sandbaseConfigured":false`) {
		t.Fatalf("admin config status=%d body=%s", cfgOut.Code, cfgOut.Body.String())
	}

	// Admin block hides item from list without deleting row.
	blkOut := doReq(http.MethodPatch, "/api/admin/douyin/items/item-loc/block", "sess-admin.admin-token", `{"blocked":true}`, nil)
	if blkOut.Code != http.StatusOK {
		t.Fatalf("admin block status=%d body=%s", blkOut.Code, blkOut.Body.String())
	}
	listOut := doReq(http.MethodGet, "/api/douyin/hot?period=24h", "sess-user.user-token", "", nil)
	if listOut.Code != http.StatusOK || strings.Contains(listOut.Body.String(), "item-loc") {
		t.Fatalf("blocked item appeared in /api/douyin/hot: status=%d body=%s", listOut.Code, listOut.Body.String())
	}
}
