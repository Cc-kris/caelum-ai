package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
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

func TestStorageReadOnlyExemptCommerceRoutes(t *testing.T) {
	exempt := []string{
		"/api/shop/quote",
		"/api/shop/detail/export/long-image",
		"/api/shop/batch/:batchId/cancel",
		"/api/video-replication/projects/:id/runs/quote",
		"/api/video-replication/runs/:runId/cancel",
		"/api/video-replication/analyses/:id/cancel",
		"/api/shop/clips/:id/attempts/:attemptId/cancel",
	}
	for _, route := range exempt {
		if !storageReadOnlyExempt(http.MethodPost, route) {
			t.Fatalf("expected POST %s to be exempt from storage read-only guard", route)
		}
	}

	nonExempt := []string{
		"/api/shop/batch",
		"/api/video-replication/projects",
		"/api/shop/clips/:id/render",
		"/api/marketing/campaigns",
	}
	for _, route := range nonExempt {
		if storageReadOnlyExempt(http.MethodPost, route) {
			t.Fatalf("expected POST %s NOT to be exempt from storage read-only guard", route)
		}
	}
}

func TestCommerceFeaturePatchHandler(t *testing.T) {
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

	doPatch := func(cookieVal, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPatch, "/api/admin/settings/features/commerce", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if cookieVal != "" {
			req.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: cookieVal})
		}
		out := httptest.NewRecorder()
		router.ServeHTTP(out, req)
		return out
	}

	if out := doPatch("", `{"ecommerceEnabled":true}`); out.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status=%d, want 401: %s", out.Code, out.Body.String())
	}

	if out := doPatch("sess-user.user-token", `{"ecommerceEnabled":true}`); out.Code != http.StatusForbidden {
		t.Fatalf("non-admin status=%d, want 403: %s", out.Code, out.Body.String())
	}

	if out := doPatch("sess-admin.admin-token", `{invalid`); out.Code != http.StatusBadRequest {
		t.Fatalf("invalid json status=%d, want 400: %s", out.Code, out.Body.String())
	}

	type envelope struct {
		Code int `json:"code"`
		Data struct {
			Features struct {
				ShortDramaEnabled         bool `json:"shortDramaEnabled"`
				TaskCenterEnabled         bool `json:"taskCenterEnabled"`
				EcommerceEnabled          bool `json:"ecommerceEnabled"`
				VideoReplicationEnabled   bool `json:"videoReplicationEnabled"`
				DouyinHotEnabled          bool `json:"douyinHotEnabled"`
				MarketingWorkbenchEnabled bool `json:"marketingWorkbenchEnabled"`
			} `json:"features"`
		} `json:"data"`
		Msg string `json:"msg"`
	}

	out := doPatch("sess-admin.admin-token", `{"videoReplicationEnabled":true,"douyinHotEnabled":true}`)
	if out.Code != http.StatusOK {
		t.Fatalf("first patch status=%d, want 200: %s", out.Code, out.Body.String())
	}
	var resp envelope
	if err := json.Unmarshal(out.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Code != 0 || resp.Msg != "ok" {
		t.Fatalf("unexpected envelope: %+v", resp)
	}
	if !resp.Data.Features.VideoReplicationEnabled || !resp.Data.Features.DouyinHotEnabled {
		t.Fatalf("expected videoReplication & douyinHot enabled, got %+v", resp.Data.Features)
	}
	if !resp.Data.Features.ShortDramaEnabled || !resp.Data.Features.TaskCenterEnabled || resp.Data.Features.EcommerceEnabled || resp.Data.Features.MarketingWorkbenchEnabled {
		t.Fatalf("partial patch unexpectedly altered sibling flags: %+v", resp.Data.Features)
	}

	out2 := doPatch("sess-admin.admin-token", `{"videoReplicationEnabled":false}`)
	if out2.Code != http.StatusOK {
		t.Fatalf("second patch status=%d, want 200: %s", out2.Code, out2.Body.String())
	}
	var resp2 envelope
	if err := json.Unmarshal(out2.Body.Bytes(), &resp2); err != nil {
		t.Fatal(err)
	}
	if resp2.Data.Features.VideoReplicationEnabled {
		t.Fatalf("expected videoReplication disabled, got %+v", resp2.Data.Features)
	}
	if !resp2.Data.Features.DouyinHotEnabled || !resp2.Data.Features.ShortDramaEnabled {
		t.Fatalf("second partial patch did not preserve other flags: %+v", resp2.Data.Features)
	}
}
