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

func TestMarketingRoutesFeatureGateAndAdmin(t *testing.T) {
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
		&model.User{ID: "admin-m", Username: "admin-m", Role: model.UserRoleAdmin, Status: model.UserStatusActive},
		&model.User{ID: "user-m", Username: "user-m", Role: model.UserRoleUser, Status: model.UserStatusActive},
		&model.AuthSession{ID: "sess-admin-m", UserID: "admin-m", TokenHash: auth.HashToken("admin-mkt-token"), ExpiresAt: time.Now().Add(time.Hour)},
		&model.AuthSession{ID: "sess-user-m", UserID: "user-m", TokenHash: auth.HashToken("user-mkt-token"), ExpiresAt: time.Now().Add(time.Hour)},
		&model.MarketingDevice{ID: "dev-user-1", UserID: "user-m", DeviceName: "Owner Browser", TokenHash: "hash-dev-1", TokenExpiresAt: time.Now().Add(24 * time.Hour), Status: model.MarketingDeviceStatusActive},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}

	svc := service.New(repository.New(db), t.TempDir())
	t.Cleanup(func() { _ = svc.Close() })

	router := gin.New()
	RegisterCaelumCommerceRoutes(router.Group("/api"), svc)

	doReq := func(method, path, token, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: token})
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}

	const adminCookie = "sess-admin-m.admin-mkt-token"
	const userCookie = "sess-user-m.user-mkt-token"

	// Disable marketingWorkbenchEnabled explicitly via admin patch endpoint.
	disabled := false
	patchBody, _ := json.Marshal(service.CommerceFeatureAvailabilityPatch{MarketingWorkbenchEnabled: &disabled})
	if rec := doReq(http.MethodPatch, "/api/admin/settings/features/commerce", adminCookie, string(patchBody)); rec.Code != http.StatusOK {
		t.Fatalf("disable feature patch = %d body=%s", rec.Code, rec.Body.String())
	}

	// Read routes & device unbind remain accessible when feature is disabled.
	for _, path := range []string{"/api/marketing/platforms", "/api/marketing/campaigns", "/api/marketing/schedules", "/api/marketing/devices"} {
		if rec := doReq(http.MethodGet, path, userCookie, ""); rec.Code != http.StatusOK {
			t.Fatalf("GET %s while disabled = %d body=%s", path, rec.Code, rec.Body.String())
		}
	}
	if rec := doReq(http.MethodDelete, "/api/marketing/devices/dev-user-1", userCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("DELETE device while disabled = %d body=%s", rec.Code, rec.Body.String())
	}

	// Write routes return 403 when feature is disabled.
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/marketing/campaigns", `{"title":"test"}`},
		{http.MethodPost, "/api/marketing/schedules", `{"campaignId":"c1","platformKey":"douyin","deviceId":"dev-user-1","scheduledAt":"2026-12-22T12:00:00Z"}`},
		{http.MethodPost, "/api/marketing/campaigns/c1/adapt", `{"platforms":["douyin"]}`},
		{http.MethodPost, "/api/marketing/jobs/j1/retry", `{}`},
	} {
		if rec := doReq(tc.method, tc.path, userCookie, tc.body); rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s while disabled = %d body=%s, want 403", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// Admin endpoints enforce admin role.
	if rec := doReq(http.MethodGet, "/api/admin/marketing/settings", userCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("non-admin GET settings = %d, want 403", rec.Code)
	}
	if rec := doReq(http.MethodGet, "/api/admin/marketing/settings", adminCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("admin GET settings = %d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doReq(http.MethodGet, "/api/admin/marketing/devices", adminCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("admin GET devices = %d body=%s", rec.Code, rec.Body.String())
	}
}
