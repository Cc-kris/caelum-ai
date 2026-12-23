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

func TestShopWorkflowRoutesFeatureGateAndAdmin(t *testing.T) {
	gin.SetMode(gin.TestMode)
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

	svc := service.New(repository.New(db), t.TempDir())
	t.Cleanup(func() { _ = svc.Close() })

	router := gin.New()
	api := router.Group("/api")
	RegisterCaelumCommerceRoutes(api, svc)

	doReq := func(method, path, cookieVal, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if cookieVal != "" {
			req.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: cookieVal})
		}
		out := httptest.NewRecorder()
		router.ServeHTTP(out, req)
		return out
	}

	// Feature disabled by default -> 403 on user endpoints, 401 when unauthenticated.
	if out := doReq(http.MethodGet, "/api/shop/workflows", "", ""); out.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated list status=%d, want 401", out.Code)
	}
	if out := doReq(http.MethodGet, "/api/shop/workflows", "sess-user.user-token", ""); out.Code != http.StatusForbidden {
		t.Fatalf("feature-disabled list status=%d, want 403: %s", out.Code, out.Body.String())
	}

	// Enable FeatureShopWorkflows via admin commerce patch.
	enabled := true
	if _, err := svc.PatchCommerceFeatureAvailability(
		&model.User{ID: "admin-1", Role: model.UserRoleAdmin},
		service.CommerceFeatureAvailabilityPatch{ShopWorkflowsEnabled: &enabled},
	); err != nil {
		t.Fatal(err)
	}

	// User can list 120 official workflows.
	listOut := doReq(http.MethodGet, "/api/shop/workflows?page=1&pageSize=24", "sess-user.user-token", "")
	if listOut.Code != http.StatusOK {
		t.Fatalf("list status=%d, want 200: %s", listOut.Code, listOut.Body.String())
	}
	var listEnv struct {
		Code int                            `json:"code"`
		Data service.ShopWorkflowListResult `json:"data"`
	}
	if err := json.Unmarshal(listOut.Body.Bytes(), &listEnv); err != nil {
		t.Fatal(err)
	}
	if listEnv.Code != 0 || listEnv.Data.Total != 120 || len(listEnv.Data.Items) != 24 {
		t.Fatalf("unexpected list response: %+v", listEnv)
	}

	// User can clone an official workflow.
	cloneOut := doReq(http.MethodPost, "/api/shop/workflows/image-skincare-stone/clone", "sess-user.user-token", "")
	if cloneOut.Code != http.StatusOK {
		t.Fatalf("clone status=%d, want 200: %s", cloneOut.Code, cloneOut.Body.String())
	}
	var cloneEnv struct {
		Code int                             `json:"code"`
		Data service.ShopWorkflowCloneResult `json:"data"`
	}
	if err := json.Unmarshal(cloneOut.Body.Bytes(), &cloneEnv); err != nil {
		t.Fatal(err)
	}
	if cloneEnv.Code != 0 || cloneEnv.Data.CanvasProjectID == "" {
		t.Fatalf("unexpected clone response: %+v", cloneEnv)
	}

	// Admin endpoints enforce admin role.
	if out := doReq(http.MethodGet, "/api/admin/shop/workflows", "sess-user.user-token", ""); out.Code != http.StatusForbidden {
		t.Fatalf("non-admin overview status=%d, want 403", out.Code)
	}
	adminOut := doReq(http.MethodGet, "/api/admin/shop/workflows", "sess-admin.admin-token", "")
	if adminOut.Code != http.StatusOK {
		t.Fatalf("admin overview status=%d, want 200: %s", adminOut.Code, adminOut.Body.String())
	}
}

func TestShopWorkflowCoverHTTPDoesNotExposeResourceID(t *testing.T) {
	gin.SetMode(gin.TestMode)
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
	if err := database.MigrateSchema(db); err != nil {
		t.Fatal(err)
	}

	admin := &model.User{ID: "admin-cover", Username: "admin-cover", Role: model.UserRoleAdmin, Status: model.UserStatusActive}
	user := &model.User{ID: "user-cover", Username: "user-cover", Role: model.UserRoleUser, Status: model.UserStatusActive}
	for _, row := range []any{admin, user,
		&model.AuthSession{ID: "session-cover-user", UserID: user.ID, TokenHash: auth.HashToken("cover-user-token"), ExpiresAt: time.Now().Add(time.Hour)},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}

	dataDir := t.TempDir()
	svc := service.New(repository.New(db), dataDir)
	t.Cleanup(func() { _ = svc.Close() })
	if _, err := svc.UpdateFeatureAvailability(admin, service.FeatureAvailability{ShopWorkflowsEnabled: true}); err != nil {
		t.Fatal(err)
	}

	objectKey := "users/user-cover/image/workflow-cover.png"
	fullPath := filepath.Join(dataDir, "resources", filepath.FromSlash(objectKey))
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("cover-image"), 0o640); err != nil {
		t.Fatal(err)
	}
	resourceID := "private-cover-resource"
	if err := db.Create(&model.Resource{ID: resourceID, UserID: user.ID, Kind: "image", MimeType: "image/png", Status: model.ResourceStatusReady, Provider: "local", ObjectKey: objectKey, Size: 11}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ShopWorkflowSubmission{ID: "approved-cover-http", UserID: user.ID, Title: "已审核模板", Category: "general", CoverResourceID: resourceID, Status: model.ShopWorkflowStatusApproved}).Error; err != nil {
		t.Fatal(err)
	}

	router := gin.New()
	RegisterShopWorkflowRoutes(router.Group("/api"), svc)
	request := func(path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: "session-cover-user.cover-user-token"})
		out := httptest.NewRecorder()
		router.ServeHTTP(out, req)
		return out
	}

	out := request("/api/shop/workflows/submissions/approved-cover-http/cover")
	if out.Code != http.StatusOK || out.Body.String() != "cover-image" {
		t.Fatalf("cover response status=%d body=%q", out.Code, out.Body.String())
	}
	if strings.Contains(out.Body.String(), resourceID) {
		t.Fatalf("cover bytes exposed resource ID: %q", out.Body.String())
	}

	accessOut := request("/api/shop/workflows/submissions/approved-cover-http/cover?access=1")
	if accessOut.Code != http.StatusBadRequest || strings.Contains(accessOut.Body.String(), resourceID) || strings.Contains(accessOut.Body.String(), `"resourceId"`) {
		t.Fatalf("cover access response status=%d body=%q", accessOut.Code, accessOut.Body.String())
	}
}
