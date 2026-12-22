package handler

import (
	"archive/zip"
	"bytes"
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

func TestMarketingDeviceHTTPFlowsAndRange206(t *testing.T) {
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

	dataDir := t.TempDir()
	for _, row := range []any{
		&model.User{ID: "admin-md", Username: "admin-md", Role: model.UserRoleAdmin, Status: model.UserStatusActive},
		&model.User{ID: "owner-md", Username: "owner-md", Role: model.UserRoleUser, Status: model.UserStatusActive},
		&model.AuthSession{ID: "sess-admin-md", UserID: "admin-md", TokenHash: auth.HashToken("admin-md-tok"), ExpiresAt: time.Now().Add(time.Hour)},
		&model.AuthSession{ID: "sess-owner-md", UserID: "owner-md", TokenHash: auth.HashToken("owner-md-tok"), ExpiresAt: time.Now().Add(time.Hour)},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}

	svc := service.New(repository.New(db), dataDir)
	t.Cleanup(func() { _ = svc.Close() })

	router := gin.New()
	RegisterCaelumCommerceRoutes(router.Group("/api"), svc)

	const adminCookie = "sess-admin-md.admin-md-tok"
	const ownerCookie = "sess-owner-md.owner-md-tok"

	doCookie := func(method, path, cookie, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: cookie})
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}

	doBearer := func(method, path, token, body string, extraHeaders map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		for k, v := range extraHeaders {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}

	// 1. Extension ZIP download returns valid application/zip containing manifest.json.
	zipRec := doCookie(http.MethodGet, "/api/marketing/extension/download", ownerCookie, "")
	if zipRec.Code != http.StatusOK {
		t.Fatalf("GET /extension/download = %d body=%s", zipRec.Code, zipRec.Body.String())
	}
	if ct := zipRec.Header().Get("Content-Type"); !strings.Contains(ct, "application/zip") {
		t.Fatalf("extension Content-Type = %q, want application/zip", ct)
	}
	zr, err := zip.NewReader(bytes.NewReader(zipRec.Body.Bytes()), int64(zipRec.Body.Len()))
	if err != nil {
		t.Fatalf("extension download is not a valid zip: %v", err)
	}
	hasManifest := false
	for _, f := range zr.File {
		if f.Name == "manifest.json" || strings.HasSuffix(f.Name, "/manifest.json") {
			hasManifest = true
			break
		}
	}
	if !hasManifest {
		t.Fatal("extension zip missing manifest.json")
	}

	// 2. Pairing code endpoint respects FeatureMarketingWorkbench gate.
	disabled := false
	patchOff, _ := json.Marshal(service.CommerceFeatureAvailabilityPatch{MarketingWorkbenchEnabled: &disabled})
	if rec := doCookie(http.MethodPatch, "/api/admin/settings/features/commerce", adminCookie, string(patchOff)); rec.Code != http.StatusOK {
		t.Fatalf("disable feature = %d", rec.Code)
	}
	if rec := doCookie(http.MethodPost, "/api/marketing/devices/pairing-code", ownerCookie, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("pairing-code while disabled = %d, want 403", rec.Code)
	}
	enabled := true
	patchOn, _ := json.Marshal(service.CommerceFeatureAvailabilityPatch{MarketingWorkbenchEnabled: &enabled})
	if rec := doCookie(http.MethodPatch, "/api/admin/settings/features/commerce", adminCookie, string(patchOn)); rec.Code != http.StatusOK {
		t.Fatalf("enable feature = %d", rec.Code)
	}

	// 3. Generate pairing code and pair device.
	codeRec := doCookie(http.MethodPost, "/api/marketing/devices/pairing-code", ownerCookie, "")
	if codeRec.Code != http.StatusOK {
		t.Fatalf("POST /pairing-code = %d body=%s", codeRec.Code, codeRec.Body.String())
	}
	var codeEnv struct {
		Code int `json:"code"`
		Data struct {
			Code      string `json:"code"`
			ExpiresAt string `json:"expiresAt"`
		} `json:"data"`
	}
	if err := json.Unmarshal(codeRec.Body.Bytes(), &codeEnv); err != nil || codeEnv.Code != 0 || len(codeEnv.Data.Code) != 8 {
		t.Fatalf("unexpected pairing-code body: %s (err=%v)", codeRec.Body.String(), err)
	}

	pairBody, _ := json.Marshal(map[string]string{
		"code":             codeEnv.Data.Code,
		"deviceName":       "HTTP Test Chrome",
		"browserInfo":      "Chrome 130",
		"extensionVersion": "1.0.0",
	})
	pairRec := doBearer(http.MethodPost, "/api/marketing/device/pair", "", string(pairBody), nil)
	if pairRec.Code != http.StatusOK {
		t.Fatalf("POST /device/pair = %d body=%s", pairRec.Code, pairRec.Body.String())
	}
	var pairEnv struct {
		Code int `json:"code"`
		Data struct {
			DeviceID    string `json:"deviceId"`
			DeviceToken string `json:"deviceToken"`
			ExpiresAt   string `json:"expiresAt"`
		} `json:"data"`
	}
	if err := json.Unmarshal(pairRec.Body.Bytes(), &pairEnv); err != nil || pairEnv.Data.DeviceToken == "" {
		t.Fatalf("unexpected pair body: %s (err=%v)", pairRec.Body.String(), err)
	}
	deviceID := pairEnv.Data.DeviceID
	deviceToken := pairEnv.Data.DeviceToken

	// 2nd pair with same code -> 400 "配对码已使用".
	dupPair := doBearer(http.MethodPost, "/api/marketing/device/pair", "", string(pairBody), nil)
	if dupPair.Code != http.StatusBadRequest || !strings.Contains(dupPair.Body.String(), "配对码已使用") {
		t.Fatalf("duplicate pair = %d body=%s, want 400 配对码已使用", dupPair.Code, dupPair.Body.String())
	}

	// 4. Seed local media resources & active publish job.
	videoData := []byte("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-RANGE-TEST-PAYLOAD")
	writeRes := func(id, mimeType string, content []byte) {
		key := id + ".mp4"
		full := filepath.Join(dataDir, "resources", key)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, content, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.Resource{
			ID:        id,
			UserID:    "owner-md",
			Kind:      "video",
			Status:    model.ResourceStatusReady,
			Provider:  "local",
			ObjectKey: key,
			MimeType:  mimeType,
			Size:      int64(len(content)),
		}).Error; err != nil {
			t.Fatal(err)
		}
	}
	writeRes("res-http-job", "video/mp4", videoData)
	writeRes("res-http-other", "video/mp4", []byte("FORBIDDEN-RESOURCE"))

	campaign := &model.MarketingCampaign{ID: "camp-http-1", UserID: "owner-md", Title: "HTTP 营销测试", Status: "ready"}
	if err := db.Create(campaign).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.MarketingAsset{
		ID: "asset-http-1", CampaignID: campaign.ID, UserID: "owner-md", ResourceID: "res-http-job", Kind: "video",
	}).Error; err != nil {
		t.Fatal(err)
	}
	sched := &model.PublishSchedule{
		ID: "sched-http-1", UserID: "owner-md", CampaignID: campaign.ID, PlatformKey: "douyin",
		DeviceID: deviceID, Status: model.MarketingScheduleStatusDispatched, ScheduledAt: time.Now(),
	}
	if err := db.Create(sched).Error; err != nil {
		t.Fatal(err)
	}
	job := &model.PublishJob{
		ID: "job-http-1", ScheduleID: sched.ID, UserID: "owner-md", DeviceID: deviceID,
		CampaignID: campaign.ID, PlatformKey: "douyin", Status: model.PublishJobStatusPending, Attempt: 1,
		PayloadJSON: `{"title":"视频标题","content":"视频描述","tags":["护肤"]}`,
	}
	if err := db.Create(job).Error; err != nil {
		t.Fatal(err)
	}

	// 5. Media HTTP Range 206 for job-bound resource & 403 for unscoped resource.
	rangeRec := doBearer(http.MethodGet, "/api/marketing/device/media/res-http-job", deviceToken, "", map[string]string{
		"Range": "bytes=0-9",
	})
	if rangeRec.Code != http.StatusPartialContent {
		t.Fatalf("Range media request = %d body=%s, want 206", rangeRec.Code, rangeRec.Body.String())
	}
	if cr := rangeRec.Header().Get("Content-Range"); !strings.HasPrefix(cr, "bytes 0-9/") {
		t.Fatalf("Content-Range = %q, want bytes 0-9/*", cr)
	}
	if rangeRec.Body.String() != "0123456789" {
		t.Fatalf("Range body = %q, want 0123456789", rangeRec.Body.String())
	}

	forbiddenRec := doBearer(http.MethodGet, "/api/marketing/device/media/res-http-other", deviceToken, "", nil)
	if forbiddenRec.Code != http.StatusForbidden {
		t.Fatalf("unscoped media request = %d body=%s, want 403", forbiddenRec.Code, forbiddenRec.Body.String())
	}

	// 6. Poll -> Claim (200 then 409) -> Ack -> Report (string logs supported!).
	pollRec := doBearer(http.MethodGet, "/api/marketing/device/jobs/poll", deviceToken, "", nil)
	if pollRec.Code != http.StatusOK || !strings.Contains(pollRec.Body.String(), `"jobId":"job-http-1"`) {
		t.Fatalf("poll = %d body=%s", pollRec.Code, pollRec.Body.String())
	}
	claim1 := doBearer(http.MethodPost, "/api/marketing/device/jobs/job-http-1/claim", deviceToken, "", nil)
	if claim1.Code != http.StatusOK {
		t.Fatalf("claim1 = %d body=%s, want 200", claim1.Code, claim1.Body.String())
	}
	claim2 := doBearer(http.MethodPost, "/api/marketing/device/jobs/job-http-1/claim", deviceToken, "", nil)
	if claim2.Code != http.StatusConflict {
		t.Fatalf("claim2 = %d body=%s, want 409", claim2.Code, claim2.Body.String())
	}
	ackRec := doBearer(http.MethodPost, "/api/marketing/device/jobs/job-http-1/ack", deviceToken,
		`{"status":"awaiting_user_confirm","step":"filled","message":"待用户点击发布"}`, nil)
	if ackRec.Code != http.StatusOK || !strings.Contains(ackRec.Body.String(), `"confirmExpiresAt"`) {
		t.Fatalf("ack = %d body=%s", ackRec.Code, ackRec.Body.String())
	}
	reportRec := doBearer(http.MethodPost, "/api/marketing/device/jobs/job-http-1/report", deviceToken,
		`{"status":"published","publishedUrl":"https://creator.douyin.com/v/999","logs":["步骤1完成","已发布"]}`, nil)
	if reportRec.Code != http.StatusOK {
		t.Fatalf("report = %d body=%s, want 200", reportRec.Code, reportRec.Body.String())
	}

	// 7. Revoke device via main-site DELETE -> immediate 401 on poll/claim/media.
	if rec := doCookie(http.MethodDelete, "/api/marketing/devices/"+deviceID, ownerCookie, ""); rec.Code != http.StatusOK {
		t.Fatalf("DELETE device = %d body=%s", rec.Code, rec.Body.String())
	}
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/marketing/device/jobs/poll"},
		{http.MethodPost, "/api/marketing/device/jobs/job-http-1/claim"},
		{http.MethodGet, "/api/marketing/device/media/res-http-job"},
	} {
		rec := doBearer(tc.method, tc.path, deviceToken, "", nil)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("after revoke %s %s = %d body=%s, want 401", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}
}
