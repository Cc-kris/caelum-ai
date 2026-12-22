package main

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func newTestCORSRouter(t *testing.T, allowedOrigins string) *gin.Engine {
	t.Helper()
	t.Setenv("CANVAS_CORS_ORIGINS", allowedOrigins)
	middleware, err := cors()
	if err != nil {
		t.Fatal(err)
	}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(middleware)
	r.GET("/api/marketing/device/jobs/poll", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"auth": c.GetHeader("Authorization")}})
	})
	r.POST("/api/marketing/device/jobs/poll", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"auth": c.GetHeader("Authorization")}})
	})
	r.POST("/api/marketing/device/pair", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"code": 0})
	})
	r.GET("/api/auth/me", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"code": 0})
	})
	return r
}

func TestMarketingDeviceCORS(t *testing.T) {
	router := newTestCORSRouter(t, "https://app.example.com")

	t.Run("chrome extension allowed on device poll without credentials header", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/marketing/device/jobs/poll", nil)
		req.Header.Set("Origin", "chrome-extension://abc")
		out := httptest.NewRecorder()
		router.ServeHTTP(out, req)
		if out.Code != http.StatusOK {
			t.Fatalf("status=%d, want 200: %s", out.Code, out.Body.String())
		}
		if got := out.Header().Get("Access-Control-Allow-Origin"); got != "chrome-extension://abc" {
			t.Fatalf("ACAO=%q, want chrome-extension://abc", got)
		}
		if got := out.Header().Get("Access-Control-Allow-Credentials"); got != "" {
			t.Fatalf("ACAC=%q, must be empty on /api/marketing/device/*", got)
		}
		if got := out.Header().Get("Vary"); !strings.Contains(got, "Origin") {
			t.Fatalf("Vary=%q, want Origin", got)
		}
		if got := out.Header().Get("Access-Control-Expose-Headers"); !strings.Contains(got, "Content-Range") || !strings.Contains(got, "Accept-Ranges") || !strings.Contains(got, "Content-Length") {
			t.Fatalf("Expose-Headers=%q missing range headers", got)
		}
	})

	t.Run("chrome extension rejected on main site auth route", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
		req.Header.Set("Origin", "chrome-extension://abc")
		out := httptest.NewRecorder()
		router.ServeHTTP(out, req)
		if out.Code != http.StatusForbidden {
			t.Fatalf("status=%d, want 403: %s", out.Code, out.Body.String())
		}
	})

	t.Run("evil origin rejected on device pair", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/marketing/device/pair", nil)
		req.Header.Set("Origin", "https://evil.com")
		out := httptest.NewRecorder()
		router.ServeHTTP(out, req)
		if out.Code != http.StatusForbidden {
			t.Fatalf("status=%d, want 403: %s", out.Code, out.Body.String())
		}
		if got := out.Header().Get("Access-Control-Allow-Credentials"); got != "" {
			t.Fatalf("ACAC=%q, must be empty", got)
		}
	})

	t.Run("malformed extension origins rejected on device endpoint", func(t *testing.T) {
		for _, badOrigin := range []string{"chrome-extension://", "chrome-extension://abc/evil", "moz-extension://"} {
			req := httptest.NewRequest(http.MethodPost, "/api/marketing/device/pair", nil)
			req.Header.Set("Origin", badOrigin)
			out := httptest.NewRecorder()
			router.ServeHTTP(out, req)
			if out.Code != http.StatusForbidden {
				t.Fatalf("origin=%q status=%d, want 403", badOrigin, out.Code)
			}
		}
	})

	t.Run("options preflight returns 204 with Authorization and Range", func(t *testing.T) {
		for _, origin := range []string{"chrome-extension://abc", "moz-extension://xyz", ""} {
			req := httptest.NewRequest(http.MethodOptions, "/api/marketing/device/media/123", nil)
			if origin != "" {
				req.Header.Set("Origin", origin)
			}
			out := httptest.NewRecorder()
			router.ServeHTTP(out, req)
			if out.Code != http.StatusNoContent {
				t.Fatalf("origin=%q status=%d, want 204", origin, out.Code)
			}
			allowHeaders := out.Header().Get("Access-Control-Allow-Headers")
			if !strings.Contains(allowHeaders, "Authorization") || !strings.Contains(allowHeaders, "Range") {
				t.Fatalf("origin=%q Access-Control-Allow-Headers=%q missing Authorization/Range", origin, allowHeaders)
			}
			if got := out.Header().Get("Access-Control-Allow-Credentials"); got != "" {
				t.Fatalf("origin=%q ACAC=%q, must be empty", origin, got)
			}
		}
	})

	t.Run("no origin non-browser request passes through to bearer auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/marketing/device/jobs/poll", nil)
		req.Header.Set("Authorization", "Bearer dev-token")
		out := httptest.NewRecorder()
		router.ServeHTTP(out, req)
		if out.Code != http.StatusOK {
			t.Fatalf("status=%d, want 200: %s", out.Code, out.Body.String())
		}
		if !strings.Contains(out.Body.String(), "Bearer dev-token") {
			t.Fatalf("body=%s, bearer header did not reach handler", out.Body.String())
		}
		if got := out.Header().Get("Access-Control-Allow-Credentials"); got != "" {
			t.Fatalf("ACAC=%q, must be empty", got)
		}
	})
}

func TestHandleCommerceCLI(t *testing.T) {
	if handled, err := handleCommerceCLI(nil); handled || err != nil {
		t.Fatalf("empty args: handled=%v err=%v, want false/nil", handled, err)
	}
	if handled, err := handleCommerceCLI([]string{"serve"}); handled || err != nil {
		t.Fatalf("unknown cmd: handled=%v err=%v, want false/nil", handled, err)
	}

	tmpDir := t.TempDir()
	t.Setenv("CANVAS_BACKEND_DATA_DIR", tmpDir)
	t.Setenv("CANVAS_DATABASE_DRIVER", "sqlite")
	t.Setenv("DATABASE_URL", filepath.Join(tmpDir, "commerce-cli.db"))

	if handled, err := handleCommerceCLI([]string{"commerce-health"}); !handled || err == nil {
		t.Fatalf("commerce-health on unmigrated db: handled=%v err=%v, want true/non-nil", handled, err)
	}
	if handled, err := handleCommerceCLI([]string{"marketing-migrate"}); !handled || err != nil {
		t.Fatalf("marketing-migrate: handled=%v err=%v, want true/nil", handled, err)
	}
	if handled, err := handleCommerceCLI([]string{"douyin-migrate"}); !handled || err != nil {
		t.Fatalf("douyin-migrate: handled=%v err=%v, want true/nil", handled, err)
	}
	if handled, err := handleCommerceCLI([]string{"commerce-health"}); !handled || err != nil {
		t.Fatalf("commerce-health after migrate: handled=%v err=%v, want true/nil", handled, err)
	}
}
