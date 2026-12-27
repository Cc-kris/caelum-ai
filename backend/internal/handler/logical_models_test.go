package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"yingce/backend/internal/auth"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/service"
)

func TestModelDirectoryAndLogicalModelHTTPContract(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(
		&model.IDSequence{},
		&model.User{},
		&model.AuthSession{},
		&model.UserGroup{},
		&model.UserGroupChannel{},
		&model.SystemSetting{},
		&model.AdminAuditEvent{},
		&model.ChannelWebsite{},
		&model.ChannelProtocolSelection{},
		&model.ModelChannel{},
		&model.ChannelModel{},
		&model.ChannelModelPriceTier{},
		&model.ModelDirectoryCategory{},
		&model.LogicalModel{},
		&model.LogicalModelRevision{},
		&model.LogicalModelRoute{},
		&model.Task{},
	); err != nil {
		t.Fatal(err)
	}
	admin := &model.User{ID: "admin", Username: "admin", Email: "admin@example.invalid", Role: model.UserRoleAdmin, Status: model.UserStatusActive}
	user := &model.User{ID: "user", Username: "user", Email: "user@example.invalid", Role: model.UserRoleUser, Status: model.UserStatusActive}
	for _, u := range []*model.User{admin, user} {
		if err := db.Create(u).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.AuthSession{ID: u.ID, UserID: u.ID, TokenHash: auth.HashToken("mdir-test"), ExpiresAt: time.Now().Add(time.Hour)}).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Create(&model.SystemSetting{Key: "feature_availability", ValueJSON: `{"frontendModelsEnabled":true}`}).Error; err != nil {
		t.Fatal(err)
	}

	svc := service.New(repository.New(db), t.TempDir())
	router := gin.New()
	api := router.Group("/api")
	RegisterLogicalModelRoutes(api, svc)
	RegisterModelCatalogRoutes(api, svc)
	registerAdminChannelRoutes(api, svc)

	callAs := func(role, method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if role != "" {
			r.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: role + ".mdir-test"})
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	call := func(method, path, body string) *httptest.ResponseRecorder {
		return callAs("admin", method, path, body)
	}

	// 0. Non-admin (403) & unauthenticated (401) guard across ALL new admin endpoints
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/admin/model-directory/categories", ""},
		{http.MethodPost, "/api/admin/model-directory/categories", `{"name":"越权目录"}`},
		{http.MethodPut, "/api/admin/model-directory/categories/order", `{"items":[{"id":"x","sortOrder":1}]}`},
		{http.MethodPatch, "/api/admin/model-directory/categories/x", `{"name":"越权编辑"}`},
		{http.MethodDelete, "/api/admin/model-directory/categories/x", ""},
		{http.MethodPatch, "/api/admin/logical-models/directory", `{"modelIds":["m"],"directoryCategoryId":""}`},
	} {
		if w := callAs("", tc.method, tc.path, tc.body); w.Code != http.StatusUnauthorized {
			t.Fatalf("unauth %s %s status=%d body=%s", tc.method, tc.path, w.Code, w.Body.String())
		}
		if w := callAs("user", tc.method, tc.path, tc.body); w.Code != http.StatusForbidden {
			t.Fatalf("non-admin %s %s status=%d body=%s", tc.method, tc.path, w.Code, w.Body.String())
		}
	}

	// Whitespace PATCH id must return 400 and never create a category
	if w := call(http.MethodPatch, "/api/admin/model-directory/categories/%20", `{"name":"空格ID"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("whitespace PATCH id status=%d body=%s", w.Code, w.Body.String())
	}

	// 1. Create root & child categories
	w := call(http.MethodPost, "/api/admin/model-directory/categories", `{"name":"图像模型","icon":"img","description":"主目录","sortOrder":20}`)
	if w.Code != http.StatusOK {
		t.Fatalf("create root status=%d body=%s", w.Code, w.Body.String())
	}
	var createRootResp struct {
		Code int `json:"code"`
		Data struct {
			Category service.AdminModelDirectoryCategory `json:"category"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &createRootResp); err != nil {
		t.Fatal(err)
	}
	root := createRootResp.Data.Category
	if root.ID == "" || root.Description != "主目录" || root.ModelCount != 0 {
		t.Fatalf("unexpected root response: %#v", root)
	}

	w = call(http.MethodPost, "/api/admin/model-directory/categories", `{"parentId":"`+root.ID+`","name":"Flux","icon":"flux","description":"写实子目录","sortOrder":10}`)
	if w.Code != http.StatusOK {
		t.Fatalf("create child status=%d body=%s", w.Code, w.Body.String())
	}
	var createChildResp struct {
		Data struct {
			Category service.AdminModelDirectoryCategory `json:"category"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &createChildResp); err != nil {
		t.Fatal(err)
	}
	child := createChildResp.Data.Category

	// 2. PUT /api/admin/model-directory/categories/order (verifies route precedence before /:id + duplicate rejection)
	if w := call(http.MethodPut, "/api/admin/model-directory/categories/order", `{"items":[{"id":"`+root.ID+`","sortOrder":1},{"id":"`+root.ID+`","sortOrder":2}]}`); w.Code != http.StatusBadRequest {
		t.Fatalf("duplicate reorder id expected 400, got status=%d body=%s", w.Code, w.Body.String())
	}
	w = call(http.MethodPut, "/api/admin/model-directory/categories/order", `{"items":[{"id":"`+root.ID+`","sortOrder":1},{"id":"`+child.ID+`","sortOrder":2}]}`)
	if w.Code != http.StatusOK {
		t.Fatalf("reorder status=%d body=%s", w.Code, w.Body.String())
	}
	var reorderResp struct {
		Data struct {
			Categories []service.AdminModelDirectoryCategory `json:"categories"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &reorderResp); err != nil {
		t.Fatal(err)
	}
	if len(reorderResp.Data.Categories) != 2 || reorderResp.Data.Categories[0].ID != root.ID || reorderResp.Data.Categories[0].SortOrder != 1 {
		t.Fatalf("unexpected reorder payload: %#v", reorderResp.Data.Categories)
	}

	// 3. Seed channel + channel model + logical model
	channel := model.ModelChannel{ID: "ch-http", UserID: admin.ID, Scope: model.ChannelScopeSystem, Enabled: true, Name: "HTTP渠道", BaseURL: "https://example.invalid/v1", APIKey: "k", APIFormat: "openai", ModelsJSON: `[]`}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	cm, err := svc.SaveAdminChannelModel(admin, channel.ID, "", service.ChannelModelRequest{
		ModelKey:         "gpt-http",
		Capability:       "text",
		Protocol:         string(model.ChannelInterfaceChatCompletion),
		CapabilityConfig: service.DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceChatCompletion), "gpt-http"),
		PriceTiers:       []service.ChannelModelPriceTierRequest{{BillingMode: "fixed_request", PriceConfigured: true, UnitPriceMicrocredits: 100}},
	})
	if err != nil {
		t.Fatal(err)
	}
	spec, err := service.CapabilitySpecFromModelCapabilityConfig(service.DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceChatCompletion), "gpt-http"), "text")
	if err != nil {
		t.Fatal(err)
	}
	lm, err := svc.SaveAdminLogicalModel(admin, "", service.LogicalModelRequest{
		Code:           "http-model",
		Name:           "HTTP 前台模型",
		Capability:     "text",
		Enabled:        true,
		PricePolicy:    "channel",
		BillingMode:    "fixed_request",
		CapabilitySpec: spec,
		DefaultOptions: map[string]any{},
		Routes:         []service.LogicalRouteRequest{{ChannelModelID: cm.ID, Enabled: true, Priority: 100, Weight: 100}},
	})
	if err != nil {
		t.Fatal(err)
	}

	// 4. PATCH /api/admin/logical-models/directory (verifies route precedence + P1-5 tightened contract)
	for _, badBody := range []string{
		`{"modelIds":["` + lm.ID + `"]}`,
		`{"modelIds":["` + lm.ID + `"],"directoryCategoryId":null}`,
		`{"modelIds":["MISSING_MODEL"],"directoryCategoryId":"` + child.ID + `"}`,
	} {
		if w := call(http.MethodPatch, "/api/admin/logical-models/directory", badBody); w.Code != http.StatusBadRequest {
			t.Fatalf("bad batch directory body=%s expected 400, got status=%d body=%s", badBody, w.Code, w.Body.String())
		}
	}
	w = call(http.MethodPatch, "/api/admin/logical-models/directory", `{"modelIds":["`+lm.ID+`","MISSING_MODEL"],"directoryCategoryId":"`+child.ID+`"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("batch directory status=%d body=%s", w.Code, w.Body.String())
	}
	var batchResp struct {
		Data service.BatchLogicalModelDirectoryResult `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &batchResp); err != nil {
		t.Fatal(err)
	}
	if batchResp.Data.UpdatedCount != 1 || len(batchResp.Data.SkippedIDs) != 1 || batchResp.Data.SkippedIDs[0] != "MISSING_MODEL" {
		t.Fatalf("unexpected batchResp: %#v", batchResp.Data)
	}
	// Verify zero-skip case serializes skippedIds as [] (not null)
	w = call(http.MethodPatch, "/api/admin/logical-models/directory", `{"modelIds":["`+lm.ID+`"],"directoryCategoryId":"`+child.ID+`"}`)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"skippedIds":[]`) {
		t.Fatalf("zero-skip batch directory expected skippedIds:[], got status=%d body=%s", w.Code, w.Body.String())
	}

	// 5. GET /api/model-catalog returns displayGroups, displayGroupOrder, and directoryParentId
	w = call(http.MethodGet, "/api/model-catalog", "")
	if w.Code != http.StatusOK {
		t.Fatalf("model-catalog status=%d body=%s", w.Code, w.Body.String())
	}
	var catalogResp struct {
		Data service.ModelCatalogResponse `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &catalogResp); err != nil {
		t.Fatal(err)
	}
	if string(catalogResp.Data.Source) != "logical" || len(catalogResp.Data.DisplayGroups) != 2 || len(catalogResp.Data.DisplayGroupOrder) != 2 {
		t.Fatalf("unexpected catalog: %#v", catalogResp.Data)
	}
	if len(catalogResp.Data.Models) != 1 || catalogResp.Data.Models[0].DirectoryCategoryID != child.ID || catalogResp.Data.Models[0].DirectoryParentID != root.ID {
		t.Fatalf("unexpected catalog models: %#v", catalogResp.Data.Models)
	}

	// 6. DELETE /api/admin/channels/:id returns 400 when channel model is referenced by active logical model (Issue #64)
	w = call(http.MethodDelete, "/api/admin/channels/"+channel.ID, "")
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "该系统渠道下仍有渠道模型被前台模型或进行中的任务使用") {
		t.Fatalf("DELETE channel expected 400 in-use, got status=%d body=%s", w.Code, w.Body.String())
	}

	// 7. DELETE /api/admin/model-directory/categories/:id cascades & returns deletedCategoryIds + unassignedModelCount
	w = call(http.MethodDelete, "/api/admin/model-directory/categories/"+root.ID, "")
	if w.Code != http.StatusOK {
		t.Fatalf("delete category status=%d body=%s", w.Code, w.Body.String())
	}
	var delResp struct {
		Data struct {
			OK                   bool     `json:"ok"`
			DeletedCategoryIDs   []string `json:"deletedCategoryIds"`
			UnassignedModelCount int64    `json:"unassignedModelCount"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &delResp); err != nil {
		t.Fatal(err)
	}
	if !delResp.Data.OK || len(delResp.Data.DeletedCategoryIDs) != 2 || delResp.Data.UnassignedModelCount != 1 {
		t.Fatalf("unexpected delete response: %#v", delResp.Data)
	}
	// 8. PATCH deleted category returns 400 and does NOT resurrect it
	if w := call(http.MethodPatch, "/api/admin/model-directory/categories/"+root.ID, `{"name":"复活失败"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("PATCH deleted category expected 400, got status=%d body=%s", w.Code, w.Body.String())
	}
}
