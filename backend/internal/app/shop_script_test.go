package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
)

func shopScriptStringPtr(value string) *string { return &value }

func shopScriptSkillIDsPtr(ids ...string) *[]string { return &ids }

func setupShopScriptTestService(t *testing.T) (*Service, *gorm.DB) {
	t.Helper()
	s, db, _, _ := ecommerceCreationTestService(t)
	t.Setenv("REDIS_URL", "")
	coordinator, err := platform.NewCoordinator("sqlite")
	if err != nil {
		t.Fatal(err)
	}
	s.coordinator = coordinator
	s.platform = platform.New(s.repo, coordinator, platformHost{svc: s})
	if err := db.AutoMigrate(
		&model.ShopScriptCharacter{},
		&model.ShopScriptProject{},
		&model.CreditAccount{},
		&model.CreditLedgerEntry{},
		&model.BillingOrder{},
		&model.ApiCallLog{},
		&model.ChannelModelPriceTier{},
		&model.UserGroup{},
		&model.StorageLocation{},
		&model.Resource{},
	); err != nil {
		t.Fatal(err)
	}
	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.EcommerceVideoEnabled = true
	features.CreditsEnabled = false
	saveAdmissionFeatures(t, s, features)
	return s, db
}

func TestShopScriptCatalogLoads33SkillsAnd16Methods(t *testing.T) {
	s, db := setupShopScriptTestService(t)

	// Default catalog: 33 skills + 16 director methods, all enabled.
	cat, err := s.GetShopScriptCatalog()
	if err != nil {
		t.Fatalf("GetShopScriptCatalog() error = %v", err)
	}
	if len(cat.Skills) != 33 || cat.TotalSkills != 33 {
		t.Fatalf("catalog skills = %d (total=%d), want 33", len(cat.Skills), cat.TotalSkills)
	}
	if len(cat.DirectorMethods) != 16 || cat.TotalDirectorMethods != 16 {
		t.Fatalf("catalog directorMethods = %d (total=%d), want 16", len(cat.DirectorMethods), cat.TotalDirectorMethods)
	}
	for _, sk := range cat.Skills {
		if sk.ID == "" || sk.Name == "" || sk.Instructions == "" || !sk.Enabled {
			t.Fatalf("invalid skill entry: %+v", sk)
		}
	}
	for _, dm := range cat.DirectorMethods {
		if dm.ID == "" || dm.Label == "" || dm.Instructions == "" || !dm.Enabled {
			t.Fatalf("invalid director method entry: %+v", dm)
		}
	}
	if len(cat.Formats) == 0 {
		t.Fatal("expected viraldirector formats to be included in catalog")
	}

	// Admin override disables two skills and one director method, and customizes hook-lab.
	disabled := false
	overrides := ShopScriptKnowledgeOverrides{
		DisabledSkills:          []string{"ab", "skill:sales-script"},
		DisabledDirectorMethods: []string{"wuxia"},
		Skills: map[string]ShopScriptKnowledgeOverride{
			"hook-lab": {Content: "自定义 Hook 指导内容"},
		},
		DirectorMethods: map[string]ShopScriptKnowledgeOverride{
			"drama-ad": {Enabled: &disabled},
		},
	}
	encoded, err := json.Marshal(overrides)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       CommerceVideoKnowledgeOverridesKey,
		ValueJSON: string(encoded),
	}); err != nil {
		t.Fatal(err)
	}

	filtered, err := s.GetShopScriptCatalog()
	if err != nil {
		t.Fatalf("filtered GetShopScriptCatalog() error = %v", err)
	}
	if len(filtered.Skills) != 31 || filtered.TotalSkills != 33 {
		t.Fatalf("filtered skills = %d (total=%d), want 31 (total=33)", len(filtered.Skills), filtered.TotalSkills)
	}
	if len(filtered.DirectorMethods) != 14 || filtered.TotalDirectorMethods != 16 {
		t.Fatalf("filtered directorMethods = %d (total=%d), want 14 (total=16)", len(filtered.DirectorMethods), filtered.TotalDirectorMethods)
	}
	foundCustom := false
	for _, sk := range filtered.Skills {
		if sk.ID == "ab" || sk.ID == "sales-script" {
			t.Fatalf("disabled skill %s should be filtered out", sk.ID)
		}
		if sk.ID == "hook-lab" {
			if !sk.Customized || sk.Instructions != "自定义 Hook 指导内容" {
				t.Fatalf("expected customized hook-lab, got %+v", sk)
			}
			foundCustom = true
		}
	}
	if !foundCustom {
		t.Fatal("hook-lab missing from filtered catalog")
	}
	for _, dm := range filtered.DirectorMethods {
		if dm.ID == "wuxia" || dm.ID == "drama-ad" {
			t.Fatalf("disabled director method %s should be filtered out", dm.ID)
		}
	}

	// The dedicated shop-script key takes precedence over the legacy shared key.
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       CommerceShopScriptKnowledgeOverridesKey,
		ValueJSON: `{"disabledSkills":["hook-lab"]}`,
	}); err != nil {
		t.Fatal(err)
	}
	priority, err := s.GetShopScriptCatalog()
	if err != nil {
		t.Fatalf("priority GetShopScriptCatalog() error = %v", err)
	}
	if len(priority.Skills) != 32 || priority.TotalSkills != 33 || len(priority.DirectorMethods) != 16 {
		t.Fatalf("dedicated key did not take precedence: skills=%d total=%d methods=%d", len(priority.Skills), priority.TotalSkills, len(priority.DirectorMethods))
	}
	for _, skill := range priority.Skills {
		if skill.ID == "hook-lab" {
			t.Fatal("dedicated shop-script override should disable hook-lab")
		}
	}

	// Malformed override JSON must not crash catalog loading and is logged.
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       CommerceShopScriptKnowledgeOverridesKey,
		ValueJSON: "{not-valid-json",
	}); err != nil {
		t.Fatal(err)
	}
	malformedDedicated, err := s.GetShopScriptCatalog()
	if err != nil {
		t.Fatalf("malformed dedicated override GetShopScriptCatalog() error = %v", err)
	}
	if len(malformedDedicated.Skills) != 33 || len(malformedDedicated.DirectorMethods) != 16 {
		t.Fatalf("expected full catalog fallback on malformed dedicated JSON, got skills=%d methods=%d", len(malformedDedicated.Skills), len(malformedDedicated.DirectorMethods))
	}
	if err := db.Where("key = ?", CommerceShopScriptKnowledgeOverridesKey).Delete(&model.SystemSetting{}).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       CommerceVideoKnowledgeOverridesKey,
		ValueJSON: "{not-valid-json",
	}); err != nil {
		t.Fatal(err)
	}
	fallback, err := s.GetShopScriptCatalog()
	if err != nil {
		t.Fatalf("malformed override GetShopScriptCatalog() error = %v", err)
	}
	if len(fallback.Skills) != 33 || len(fallback.DirectorMethods) != 16 {
		t.Fatalf("expected full catalog fallback on malformed JSON, got skills=%d methods=%d", len(fallback.Skills), len(fallback.DirectorMethods))
	}
}

func TestShopScriptCatalogReadsLegacyKnowledgeOverrideKey(t *testing.T) {
	s, _ := setupShopScriptTestService(t)
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       CommerceVideoKnowledgeOverridesKey,
		ValueJSON: `{"disabledSkills":["hook-lab"]}`,
	}); err != nil {
		t.Fatal(err)
	}

	catalog, err := s.GetShopScriptCatalog()
	if err != nil {
		t.Fatalf("GetShopScriptCatalog() with legacy key error = %v", err)
	}
	if len(catalog.Skills) != 32 || catalog.TotalSkills != 33 {
		t.Fatalf("legacy override was not applied: skills=%d total=%d", len(catalog.Skills), catalog.TotalSkills)
	}
	for _, skill := range catalog.Skills {
		if skill.ID == "hook-lab" {
			t.Fatal("legacy override should disable hook-lab")
		}
	}
}

func TestShopScriptBillingFailureUncertainClassificationMatrix(t *testing.T) {
	tests := []struct {
		name string
		err  error
		want bool
	}{
		{name: "gateway timeout 504", err: providerHTTPError{StatusCode: http.StatusGatewayTimeout}, want: true},
		{name: "timeout 524", err: providerHTTPError{StatusCode: 524}, want: true},
		{name: "bad gateway 502", err: providerHTTPError{StatusCode: http.StatusBadGateway}, want: false},
		{name: "service unavailable 503", err: providerHTTPError{StatusCode: http.StatusServiceUnavailable}, want: false},
		{name: "bad request 400", err: providerHTTPError{StatusCode: http.StatusBadRequest}, want: false},
		{name: "rate limited 429", err: providerHTTPError{StatusCode: http.StatusTooManyRequests}, want: false},
		{name: "EOF", err: io.EOF, want: true},
		{name: "deadline exceeded", err: context.DeadlineExceeded, want: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := shopScriptBillingFailureUncertain(tt.err); got != tt.want {
				t.Fatalf("shopScriptBillingFailureUncertain(%v) = %v, want %v", tt.err, got, tt.want)
			}
		})
	}
}

func TestShopScriptUsesVideoAgentScriptLogicalModel(t *testing.T) {
	s, db := setupShopScriptTestService(t)
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	if err := db.Model(&model.ModelChannel{}).Where("id = ?", "channel").Updates(map[string]any{
		"base_url":   "http://127.0.0.1:1",
		"api_format": "openai",
		"enabled":    true,
	}).Error; err != nil {
		t.Fatal(err)
	}

	if err := db.Create(&model.ChannelModel{
		ID:                   "cm-video-script",
		ChannelID:            "channel",
		ModelKey:             "gpt-video-script",
		Capability:           "text",
		Protocol:             model.ChannelInterfaceType("chat-completion"),
		CapabilityConfigJSON: mustEncodeModelCapabilityConfig(t, DefaultModelCapabilityConfigForModel("chat-completion", "gpt-video-script")),
		Enabled:              true,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       commerceVideoAgentSettingsKey,
		ValueJSON: `{"scriptLogicalModelId":"logical-video-script"}`,
	}); err != nil {
		t.Fatal(err)
	}

	textSpec := CapabilitySpec{Capability: "text"}
	s.routeCatalogTTL = time.Hour
	s.routeCatalog = &routeCatalogSnapshot{
		LoadedAt:       time.Now(),
		CatalogVersion: s.currentRouteCatalogVersion(),
		Models: map[string]cachedLogicalModel{
			"logical-video-script": {
				Model:       model.LogicalModel{ID: "logical-video-script", Capability: "text", Enabled: true, PricePolicy: "unified"},
				Revision:    model.LogicalModelRevision{ID: "revision-video-script", LogicalModelID: "logical-video-script", Version: 1},
				ProductSpec: textSpec,
				Routes: []cachedLogicalRoute{{
					Route:          model.LogicalModelRoute{ID: "route-video-script", Enabled: true, Weight: 1},
					CapabilitySpec: textSpec,
					ChannelModel:   model.ChannelModel{ID: "cm-video-script", ChannelID: "channel", ModelKey: "gpt-video-script", Capability: "text", Enabled: true},
				}},
			},
		},
	}

	plan := &shopScriptResolvedGeneration{}
	if err := s.resolveShopScriptModel("user", ShopScriptGenerateRequest{}, plan); err != nil {
		t.Fatalf("resolveShopScriptModel() error = %v", err)
	}
	if plan.logicalModelID != "logical-video-script" || plan.channelModelID != "cm-video-script" {
		t.Fatalf("video Agent script model was not selected: logical=%q channel=%q", plan.logicalModelID, plan.channelModelID)
	}

	// An unavailable video Agent logical model safely falls back to the
	// administrator's ecommerce planning model.
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       commerceVideoAgentSettingsKey,
		ValueJSON: `{"scriptLogicalModelId":"logical-unavailable"}`,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       ecommerceAgentSettingKey,
		ValueJSON: `{"logicalModelId":"","channelModelId":"cm-video-script","channelId":"channel","modelKey":"gpt-video-script"}`,
	}); err != nil {
		t.Fatal(err)
	}
	fallbackPlan := &shopScriptResolvedGeneration{}
	if err := s.resolveShopScriptModel("user", ShopScriptGenerateRequest{}, fallbackPlan); err != nil {
		t.Fatalf("resolveShopScriptModel() with unavailable video model error = %v", err)
	}
	if fallbackPlan.channelModelID != "cm-video-script" || fallbackPlan.modelKey != "gpt-video-script" {
		t.Fatalf("expected ecommerce planning model fallback, got channel=%q model=%q logical=%q", fallbackPlan.channelModelID, fallbackPlan.modelKey, fallbackPlan.logicalModelID)
	}
}

func TestShopScriptCharacterAndProjectCRUD(t *testing.T) {
	s, _ := setupShopScriptTestService(t)

	// Disable sales-script so we verify invalid/disabled skill IDs are safely filtered.
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       CommerceVideoKnowledgeOverridesKey,
		ValueJSON: `{"disabledSkills":["sales-script"]}`,
	}); err != nil {
		t.Fatal(err)
	}

	// 1. Create character.
	ch, err := s.CreateShopScriptCharacter("user", ShopScriptCharacterInput{
		Name:             "林小夏",
		Persona:          "护肤成分控闺蜜，说话接地气不夸大",
		Tone:             "轻松亲切",
		AvatarResourceID: "res-avatar-1",
		VoiceID:          "voice-01",
	})
	if err != nil {
		t.Fatalf("CreateShopScriptCharacter() error = %v", err)
	}
	if ch.ID == "" || ch.Name != "林小夏" || ch.VoiceID != "voice-01" {
		t.Fatalf("unexpected character: %+v", ch)
	}

	// Other user cannot update or delete.
	if _, err := s.UpdateShopScriptCharacter("other-user", ch.ID, ShopScriptCharacterInput{Name: "越权修改"}); err == nil {
		t.Fatal("expected ownership error when updating another user's character")
	}
	if _, err := s.DeleteShopScriptCharacter("other-user", ch.ID); err == nil {
		t.Fatal("expected ownership error when deleting another user's character")
	}

	// 2. Update character.
	ch, err = s.UpdateShopScriptCharacter("user", ch.ID, ShopScriptCharacterInput{
		Name:             "林小夏 Pro",
		Persona:          "成分解析主播，先给可见证据再讲感受",
		Tone:             "专业温柔",
		AvatarResourceID: "res-avatar-2",
		VoiceID:          "voice-02",
	})
	if err != nil {
		t.Fatalf("UpdateShopScriptCharacter() error = %v", err)
	}
	listChars, err := s.ListShopScriptCharacters("user")
	if err != nil || len(listChars) != 1 || listChars[0].Name != "林小夏 Pro" {
		t.Fatalf("ListShopScriptCharacters() = %+v, err=%v", listChars, err)
	}

	// 3. Create project referencing character and containing mixed valid/disabled/unknown skills.
	proj, err := s.CreateShopScriptProject("user", ShopScriptProjectInput{
		Title:            "保湿面霜带货剧本",
		DirectorMethod:   "creator-talking",
		SelectedSkillIDs: []string{"hook-lab", "sales-script", "nonexistent-skill", "storyboard"},
		CharacterID:      ch.ID,
		ProductInfo: &ShopScriptProductInfo{
			Name:          "神经酰胺保湿面霜",
			Category:      "护肤",
			SellingPoints: []string{"质地轻薄", "无香精"},
		},
		Shots: []ShopScriptShot{
			{Index: 1, Title: "钩子", DurationSec: 2.5, Dialogue: "换季卡粉先别急着换粉底"},
			{Index: 2, Title: "质地演示", DurationSec: 4, Dialogue: "看我手背推开这一层"},
			{Index: 3, Title: "收口", DurationSec: 3.5, Dialogue: "适合偏干肌早晚薄涂"},
		},
	})
	if err != nil {
		t.Fatalf("CreateShopScriptProject() error = %v", err)
	}
	if proj.TotalDurationSec != 10 {
		t.Fatalf("TotalDurationSec = %d, want 10", proj.TotalDurationSec)
	}
	if proj.CharacterID != ch.ID || !strings.Contains(proj.CharacterSnapshotJSON, "林小夏 Pro") {
		t.Fatalf("expected character snapshot on project, got id=%q snap=%q", proj.CharacterID, proj.CharacterSnapshotJSON)
	}
	var savedSkills []string
	if err := json.Unmarshal([]byte(proj.SelectedSkillsJSON), &savedSkills); err != nil {
		t.Fatal(err)
	}
	if strings.Join(savedSkills, ",") != "hook-lab,storyboard" {
		t.Fatalf("savedSkills = %v, want [hook-lab storyboard]", savedSkills)
	}

	// 4. Other user cannot view/update/delete project.
	if _, err := s.GetShopScriptProject("other-user", proj.ID); err == nil {
		t.Fatal("expected ownership error when reading another user's project")
	}

	// 5. Update project shots and verify totalDurationSec recomputes.
	updatedProj, err := s.UpdateShopScriptProject("user", proj.ID, ShopScriptProjectInput{
		Title:       "保湿面霜带货剧本 V2",
		CharacterID: ch.ID,
		Shots: []ShopScriptShot{
			{Index: 1, DurationSec: 3},
			{Index: 2, DurationSec: 6},
			{Index: 3, DurationSec: 6},
		},
	})
	if err != nil {
		t.Fatalf("UpdateShopScriptProject() error = %v", err)
	}
	if updatedProj.TotalDurationSec != 15 {
		t.Fatalf("updated TotalDurationSec = %d, want 15", updatedProj.TotalDurationSec)
	}

	// 6. Delete character MUST succeed, detach character_id on project, and preserve snapshot!
	detached, err := s.DeleteShopScriptCharacter("user", ch.ID)
	if err != nil {
		t.Fatalf("DeleteShopScriptCharacter() error = %v", err)
	}
	if detached != 1 {
		t.Fatalf("detached = %d, want 1", detached)
	}
	afterDelete, err := s.GetShopScriptProject("user", proj.ID)
	if err != nil {
		t.Fatalf("GetShopScriptProject() after char delete error = %v", err)
	}
	if afterDelete.CharacterID != "" {
		t.Fatalf("CharacterID = %q, want empty string after character deletion", afterDelete.CharacterID)
	}
	if !strings.Contains(afterDelete.CharacterSnapshotJSON, "林小夏 Pro") || !strings.Contains(afterDelete.CharacterSnapshotJSON, "成分解析主播") {
		t.Fatalf("expected text persona snapshot preserved after character deletion, got %q", afterDelete.CharacterSnapshotJSON)
	}

	// 7. Project list + delete.
	listResp, err := s.ListShopScriptProjects("user", 1, 10)
	if err != nil || listResp.Total != 1 || len(listResp.Items) != 1 {
		t.Fatalf("ListShopScriptProjects() = %+v, err=%v", listResp, err)
	}
	if err := s.DeleteShopScriptProject("user", proj.ID); err != nil {
		t.Fatalf("DeleteShopScriptProject() error = %v", err)
	}
	if _, err := s.GetShopScriptProject("user", proj.ID); err == nil {
		t.Fatal("expected error fetching deleted project")
	}
}

func TestShopScriptGenerateBillingSettleAndRefund(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")

	var (
		mu             sync.Mutex
		lastBody       string
		responseStatus = http.StatusOK
		responseMode   = "json" // json | sse | bad_json | connection_reset
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		bodyBytes, _ := io.ReadAll(r.Body)
		mu.Lock()
		lastBody = string(bodyBytes)
		status := responseStatus
		mode := responseMode
		mu.Unlock()

		if mode == "connection_reset" {
			hijacker, ok := w.(http.Hijacker)
			if ok {
				conn, _, hijackErr := hijacker.Hijack()
				if hijackErr == nil {
					_ = conn.Close()
				}
			}
			return
		}
		if status != http.StatusOK {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"error":{"message":"upstream failure"}}`))
			return
		}
		if mode == "bad_json" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"id":"chatcmpl-bad","choices":[{"message":{"content":"not-json-at-all"}}],"usage":{"prompt_tokens":50,"completion_tokens":10}}`))
			return
		}
		if mode == "sse" {
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			chunks := []string{
				`{"shot":{"index":2,"title":"润色后的第二镜","durationSec":5,"shotSize":"特写","camera":"缓推","visual":"质地延展","action":"指尖轻推","dialogue":"你看这一下就化开了","audio":"轻柔环境音","productFocus":"乳霜纹理"}}`,
			}
			for _, part := range []string{chunks[0][:40], chunks[0][40:]} {
				payload, _ := json.Marshal(map[string]any{
					"id":      "chatcmpl-sse",
					"choices": []any{map[string]any{"delta": map[string]any{"content": part}}},
				})
				_, _ = fmt.Fprintf(w, "data: %s\n\n", payload)
				if flusher != nil {
					flusher.Flush()
				}
			}
			usagePayload := `{"id":"chatcmpl-sse","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":60}}`
			_, _ = fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", usagePayload)
			if flusher != nil {
				flusher.Flush()
			}
			return
		}

		content := `{"title":"咖啡机30秒种草","shots":[{"index":1,"title":"开场钩子","durationSec":3,"shotSize":"近景","camera":"固定","visual":"咖啡萃取油脂特写","action":"按下萃取键","dialogue":"早八三分钟喝上现磨","audio":"萃取声"},{"index":2,"title":"口感收尾","durationSec":5,"shotSize":"中景","camera":"缓拉","visual":"主角接杯轻抿","action":"拿起杯子喝一口","dialogue":"油脂厚实还不占台面","audio":"环境声"}]}`
		resp := map[string]any{
			"id":      "chatcmpl-ok",
			"choices": []any{map[string]any{"message": map[string]any{"content": content}}},
			"usage":   map[string]any{"prompt_tokens": 120, "completion_tokens": 80},
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(resp)
	}))
	defer srv.Close()

	s, db := setupShopScriptTestService(t)
	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.EcommerceVideoEnabled = true
	features.CreditsEnabled = true
	saveAdmissionFeatures(t, s, features)

	// Point channel "channel" at the mock OpenAI server and seed a token-billed text model.
	if err := db.Model(&model.ModelChannel{}).Where("id = ?", "channel").Updates(map[string]any{
		"base_url":   srv.URL,
		"api_format": "openai",
		"api_key":    "test-key",
		"enabled":    true,
	}).Error; err != nil {
		t.Fatal(err)
	}
	textCap := mustEncodeModelCapabilityConfig(t, DefaultModelCapabilityConfigForModel("chat-completion", "gpt-script-test"))
	if err := db.Create(&model.ChannelModel{
		ID:                           "cm-text-script",
		ChannelID:                    "channel",
		ModelKey:                     "gpt-script-test",
		Capability:                   "text",
		Protocol:                     model.ChannelInterfaceType("chat-completion"),
		CapabilityConfigJSON:         textCap,
		BillingMode:                  "token",
		InputTokenPriceMicrocredits:  10_000_000, // 10 credits per 1M input tokens
		OutputTokenPriceMicrocredits: 20_000_000, // 20 credits per 1M output tokens
		PriceConfigured:              true,
		Enabled:                      true,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ChannelModelPriceTier{
		ID:                           "tier-text-script",
		ChannelModelID:               "cm-text-script",
		SelectorKey:                  "{}",
		SelectorJSON:                 "{}",
		BillingMode:                  "token",
		InputTokenPriceMicrocredits:  10_000_000,
		OutputTokenPriceMicrocredits: 20_000_000,
		PriceConfigured:              true,
		Enabled:                      true,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Disable one skill to assert generation ignores it cleanly without crashing.
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{
		Key:       CommerceVideoKnowledgeOverridesKey,
		ValueJSON: `{"disabledSkills":["ab"]}`,
	}); err != nil {
		t.Fatal(err)
	}

	// Create a character to verify persona snapshot injection.
	ch, err := s.CreateShopScriptCharacter("user", ShopScriptCharacterInput{
		Name:    "阿泽",
		Persona: "爱喝美式的上班族主播",
		Tone:    "干脆真实",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Subtest A: insufficient credits -> 402 without calling upstream.
	if err := db.Save(&model.CreditAccount{
		ID:                    model.PersonalCreditAccountID("user"),
		Kind:                  model.CreditAccountPersonal,
		UserID:                "user",
		AvailableMicrocredits: 1,
	}).Error; err != nil {
		t.Fatal(err)
	}
	_, err = s.GenerateShopScript(context.Background(), "user", ShopScriptGenerateRequest{
		ChannelModelID:  "cm-text-script",
		MaxOutputTokens: 2048,
		ProductInfo:     ShopScriptProductInfo{Name: "半自动咖啡机"},
	})
	var appErr *AppError
	if !errors.As(err, &appErr) || appErr.Status != http.StatusPaymentRequired || string(appErr.Reason) != "INSUFFICIENT_CREDITS" {
		t.Fatalf("insufficient credits err = %v, want 402 INSUFFICIENT_CREDITS", err)
	}

	// Grant ample balance for remaining subtests.
	const initialBalance int64 = 10_000_000
	if err := db.Model(&model.CreditAccount{}).Where("user_id = ?", "user").Updates(map[string]any{
		"available_microcredits": initialBalance,
		"reserved_microcredits":  0,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Subtest B: Sync generate -> pre-charge, settle actual usage, refund difference, persist project.
	genRes, err := s.GenerateShopScript(context.Background(), "user", ShopScriptGenerateRequest{
		Title:             "咖啡机脚本",
		DirectorMethod:    "creator-talking",
		Format:            "talking-sell",
		SelectedSkillIDs:  shopScriptSkillIDsPtr("hook-lab", "ab", "missing-skill"),
		CharacterID:       shopScriptStringPtr(ch.ID),
		ChannelModelID:    "cm-text-script",
		TargetDurationSec: 30,
		MaxOutputTokens:   2048,
		ProductInfo: ShopScriptProductInfo{
			Name:          "小台半自动咖啡机",
			Category:      "咖啡机",
			SellingPoints: []string{"15Bar稳定萃取", "机身窄不占地"},
		},
	})
	if err != nil {
		t.Fatalf("GenerateShopScript() error = %v", err)
	}
	if genRes.Project == nil || genRes.TotalDurationSec != 8 || genRes.Project.TotalDurationSec != 8 || len(genRes.Shots) != 2 {
		t.Fatalf("unexpected generate result: %+v", genRes)
	}
	if strings.Join(genRes.UsedSkills, ",") != "hook-lab" || strings.Join(genRes.IgnoredSkills, ",") != "ab,missing-skill" {
		t.Fatalf("unexpected skills used=%v ignored=%v", genRes.UsedSkills, genRes.IgnoredSkills)
	}
	mu.Lock()
	captured := lastBody
	mu.Unlock()
	if !strings.Contains(captured, "15Bar稳定萃取") || !strings.Contains(captured, "爱喝美式的上班族主播") || !strings.Contains(captured, "达人口播") {
		t.Fatalf("expected prompt to include product, persona, and director method; body=%s", captured)
	}

	order, err := s.repo.BillingOrder(genRes.BillingOrderID)
	if err != nil {
		t.Fatal(err)
	}
	if order.Status != model.BillingStatusSettled {
		t.Fatalf("billing order status = %s, want settled", order.Status)
	}
	if order.InputTokens != 120 || order.OutputTokens != 80 {
		t.Fatalf("billing order tokens = in:%d out:%d, want 120/80", order.InputTokens, order.OutputTokens)
	}
	if order.ReservedAmountMicrocredits <= order.ActualAmountMicrocredits || order.RefundedAmountMicrocredits != order.ReservedAmountMicrocredits-order.ActualAmountMicrocredits {
		t.Fatalf("expected refund difference, got reserved=%d actual=%d refunded=%d", order.ReservedAmountMicrocredits, order.ActualAmountMicrocredits, order.RefundedAmountMicrocredits)
	}
	acctAfterGen, err := s.repo.CreditAccount("user")
	if err != nil {
		t.Fatal(err)
	}
	if acctAfterGen.ReservedMicrocredits != 0 || acctAfterGen.AvailableMicrocredits != initialBalance-order.ActualAmountMicrocredits {
		t.Fatalf("account after settle = avail:%d reserved:%d, want avail:%d reserved:0", acctAfterGen.AvailableMicrocredits, acctAfterGen.ReservedMicrocredits, initialBalance-order.ActualAmountMicrocredits)
	}

	// Subtest B2: full generate mode honors explicit empty skill and character
	// selections when updating an existing project.
	emptySkillsForGenerate := []string{}
	emptyCharacterForGenerate := ""
	clearedGenerate, err := s.GenerateShopScript(context.Background(), "user", ShopScriptGenerateRequest{
		ProjectID:        genRes.Project.ID,
		Mode:             ShopScriptModeGenerate,
		SelectedSkillIDs: &emptySkillsForGenerate,
		CharacterID:      &emptyCharacterForGenerate,
		ClearCharacter:   true,
		ChannelModelID:   "cm-text-script",
		MaxOutputTokens:  1024,
	})
	if err != nil {
		t.Fatalf("GenerateShopScript() explicit clear error = %v", err)
	}
	if clearedGenerate.Project.CharacterID != "" || clearedGenerate.Project.CharacterSnapshotJSON != "" {
		t.Fatalf("generate mode did not clear character snapshot: %+v", clearedGenerate.Project)
	}
	var generateClearedSkills []string
	if err := json.Unmarshal([]byte(clearedGenerate.Project.SelectedSkillsJSON), &generateClearedSkills); err != nil || len(generateClearedSkills) != 0 {
		t.Fatalf("generate mode did not clear skill snapshot: json=%q skills=%v err=%v", clearedGenerate.Project.SelectedSkillsJSON, generateClearedSkills, err)
	}

	// Subtest C: SSE Stream single-shot polish (passes ONLY target shot + adjacent context).
	fourShotsProj, err := s.CreateShopScriptProject("user", ShopScriptProjectInput{
		Title: "四镜润色测试",
		Shots: []ShopScriptShot{
			{Index: 1, Title: "前镜ZERO", DurationSec: 2, Visual: "MARKER_SHOT_0"},
			{Index: 2, Title: "目标镜ONE", DurationSec: 3, Visual: "MARKER_SHOT_1"},
			{Index: 3, Title: "后镜TWO", DurationSec: 4, Visual: "MARKER_SHOT_2"},
			{Index: 4, Title: "远离镜THREE", DurationSec: 6, Visual: "MARKER_SHOT_3_EXCLUDED"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	responseMode = "sse"
	responseStatus = http.StatusOK
	mu.Unlock()

	shotIdx := 1
	var deltas strings.Builder
	startedMeta := false
	polishRes, err := s.StreamShopScript(
		context.Background(),
		"user",
		ShopScriptGenerateRequest{
			ProjectID:       fourShotsProj.ID,
			Mode:            ShopScriptModePolishShot,
			ShotIndex:       &shotIdx,
			Instruction:     "口播更自然简洁",
			ChannelModelID:  "cm-text-script",
			MaxOutputTokens: 1024,
		},
		func(meta map[string]any) { startedMeta = true },
		func(chunk string) { deltas.WriteString(chunk) },
	)
	if err != nil {
		t.Fatalf("StreamShopScript(polish_shot) error = %v", err)
	}
	if !startedMeta || deltas.Len() == 0 {
		t.Fatalf("expected SSE meta and deltas, started=%v deltaLen=%d", startedMeta, deltas.Len())
	}
	if polishRes.PolishedShot == nil || polishRes.PolishedShot.Title != "润色后的第二镜" || polishRes.TotalDurationSec != 17 {
		t.Fatalf("unexpected polish result: %+v", polishRes)
	}
	mu.Lock()
	polishPrompt := lastBody
	mu.Unlock()
	if !strings.Contains(polishPrompt, "MARKER_SHOT_0") || !strings.Contains(polishPrompt, "MARKER_SHOT_1") || !strings.Contains(polishPrompt, "MARKER_SHOT_2") {
		t.Fatalf("expected adjacent shots 0,1,2 in polish prompt, got %s", polishPrompt)
	}
	if strings.Contains(polishPrompt, "MARKER_SHOT_3_EXCLUDED") {
		t.Fatalf("polish prompt must NOT include non-adjacent shot 3, got %s", polishPrompt)
	}
	polishOrder, err := s.repo.BillingOrder(polishRes.BillingOrderID)
	if err != nil || polishOrder.Status != model.BillingStatusSettled || polishOrder.RefundedAmountMicrocredits <= 0 {
		t.Fatalf("unexpected polish billing order: %+v err=%v", polishOrder, err)
	}

	// Subtest D: explicit empty skill and character selections clear the old snapshots.
	emptySkills := []string{}
	emptyCharacter := ""
	clearRes, err := s.StreamShopScript(
		context.Background(),
		"user",
		ShopScriptGenerateRequest{
			ProjectID:        genRes.Project.ID,
			Mode:             ShopScriptModePolishShot,
			ShotIndex:        &shotIdx,
			SelectedSkillIDs: &emptySkills,
			CharacterID:      &emptyCharacter,
			ChannelModelID:   "cm-text-script",
			MaxOutputTokens:  1024,
		},
		nil,
		nil,
	)
	if err != nil {
		t.Fatalf("explicit clear StreamShopScript() error = %v", err)
	}
	if clearRes.Project.CharacterID != "" || clearRes.Project.CharacterSnapshotJSON != "" {
		t.Fatalf("explicit character clear was not persisted: %+v", clearRes.Project)
	}
	var clearedSkills []string
	if err := json.Unmarshal([]byte(clearRes.Project.SelectedSkillsJSON), &clearedSkills); err != nil || len(clearedSkills) != 0 {
		t.Fatalf("explicit skill clear was not persisted: json=%q skills=%v err=%v", clearRes.Project.SelectedSkillsJSON, clearedSkills, err)
	}

	// Subtest E: project insert failure -> full refund and unchanged balance.
	acctBeforeSaveFailure, err := s.repo.CreditAccount("user")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE TRIGGER fail_shop_script_insert BEFORE INSERT ON shop_script_projects BEGIN SELECT RAISE(ABORT, 'injected project save failure'); END`).Error; err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	responseMode = "json"
	responseStatus = http.StatusOK
	mu.Unlock()
	_, err = s.GenerateShopScript(context.Background(), "user", ShopScriptGenerateRequest{
		ChannelModelID:  "cm-text-script",
		MaxOutputTokens: 1024,
		ProductInfo:     ShopScriptProductInfo{Name: "保存失败测试商品"},
	})
	if err == nil {
		t.Fatal("expected error when project insert fails")
	}
	if err := db.Exec(`DROP TRIGGER fail_shop_script_insert`).Error; err != nil {
		t.Fatal(err)
	}
	var saveFailureOrder model.BillingOrder
	if err := db.Order("created_at desc, id desc").First(&saveFailureOrder).Error; err != nil {
		t.Fatal(err)
	}
	if saveFailureOrder.Status != model.BillingStatusRefunded || saveFailureOrder.RefundedAmountMicrocredits != saveFailureOrder.ReservedAmountMicrocredits {
		t.Fatalf("expected full refund after project insert failure, got %+v", saveFailureOrder)
	}
	acctAfterSaveFailure, err := s.repo.CreditAccount("user")
	if err != nil {
		t.Fatal(err)
	}
	if acctAfterSaveFailure.AvailableMicrocredits != acctBeforeSaveFailure.AvailableMicrocredits || acctAfterSaveFailure.ReservedMicrocredits != acctBeforeSaveFailure.ReservedMicrocredits {
		t.Fatalf("balance changed after project insert failure: before=%+v after=%+v", acctBeforeSaveFailure, acctAfterSaveFailure)
	}

	// Subtest F: project update failure during polish -> full refund and unchanged balance.
	acctBeforeUpdateFailure, err := s.repo.CreditAccount("user")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE TRIGGER fail_shop_script_update BEFORE UPDATE ON shop_script_projects BEGIN SELECT RAISE(ABORT, 'injected project update failure'); END`).Error; err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	responseMode = "sse"
	responseStatus = http.StatusOK
	mu.Unlock()
	_, err = s.StreamShopScript(
		context.Background(),
		"user",
		ShopScriptGenerateRequest{
			ProjectID:       fourShotsProj.ID,
			Mode:            ShopScriptModePolishShot,
			ShotIndex:       &shotIdx,
			ChannelModelID:  "cm-text-script",
			MaxOutputTokens: 1024,
		},
		nil,
		nil,
	)
	if err == nil {
		t.Fatal("expected error when project update fails")
	}
	if err := db.Exec(`DROP TRIGGER fail_shop_script_update`).Error; err != nil {
		t.Fatal(err)
	}
	var updateFailureOrder model.BillingOrder
	if err := db.Order("created_at desc, id desc").First(&updateFailureOrder).Error; err != nil {
		t.Fatal(err)
	}
	if updateFailureOrder.Status != model.BillingStatusRefunded || updateFailureOrder.RefundedAmountMicrocredits != updateFailureOrder.ReservedAmountMicrocredits {
		t.Fatalf("expected full refund after project update failure, got %+v", updateFailureOrder)
	}
	acctAfterUpdateFailure, err := s.repo.CreditAccount("user")
	if err != nil {
		t.Fatal(err)
	}
	if acctAfterUpdateFailure.AvailableMicrocredits != acctBeforeUpdateFailure.AvailableMicrocredits || acctAfterUpdateFailure.ReservedMicrocredits != acctBeforeUpdateFailure.ReservedMicrocredits {
		t.Fatalf("balance changed after project update failure: before=%+v after=%+v", acctBeforeUpdateFailure, acctAfterUpdateFailure)
	}

	// Subtest G: Upstream HTTP 500 -> full refund!
	acctBeforeFail, _ := s.repo.CreditAccount("user")
	mu.Lock()
	responseMode = "json"
	responseStatus = http.StatusInternalServerError
	mu.Unlock()

	_, err = s.GenerateShopScript(context.Background(), "user", ShopScriptGenerateRequest{
		ChannelModelID:  "cm-text-script",
		MaxOutputTokens: 1024,
		ProductInfo:     ShopScriptProductInfo{Name: "失败测试商品"},
	})
	if err == nil {
		t.Fatal("expected error on upstream HTTP 500")
	}
	var failOrder model.BillingOrder
	if err := db.Order("created_at desc, id desc").First(&failOrder).Error; err != nil {
		t.Fatal(err)
	}
	if failOrder.Status != model.BillingStatusRefunded || failOrder.RefundedAmountMicrocredits != failOrder.ReservedAmountMicrocredits {
		t.Fatalf("expected full refund on upstream 500, got %+v", failOrder)
	}
	acctAfterFail, _ := s.repo.CreditAccount("user")
	if acctAfterFail.AvailableMicrocredits != acctBeforeFail.AvailableMicrocredits || acctAfterFail.ReservedMicrocredits != 0 {
		t.Fatalf("balance not restored after upstream 500: before=%+v after=%+v", acctBeforeFail, acctAfterFail)
	}

	// Subtest E: Malformed JSON output -> 400 and full refund!
	mu.Lock()
	responseMode = "bad_json"
	responseStatus = http.StatusOK
	mu.Unlock()

	_, err = s.GenerateShopScript(context.Background(), "user", ShopScriptGenerateRequest{
		ChannelModelID:  "cm-text-script",
		MaxOutputTokens: 1024,
		ProductInfo:     ShopScriptProductInfo{Name: "格式错误测试商品"},
	})
	if err == nil {
		t.Fatal("expected error on malformed JSON response")
	}
	var badOrder model.BillingOrder
	if err := db.Order("created_at desc, id desc").First(&badOrder).Error; err != nil {
		t.Fatal(err)
	}
	if badOrder.Status != model.BillingStatusRefunded || badOrder.RefundedAmountMicrocredits != badOrder.ReservedAmountMicrocredits {
		t.Fatalf("expected full refund on malformed JSON, got %+v", badOrder)
	}
	acctAfterBad, _ := s.repo.CreditAccount("user")
	if acctAfterBad.AvailableMicrocredits != acctBeforeFail.AvailableMicrocredits || acctAfterBad.ReservedMicrocredits != 0 {
		t.Fatalf("balance not restored after malformed JSON: before=%+v after=%+v", acctBeforeFail, acctAfterBad)
	}

	// Subtest I: an upstream 524 leaves billing uncertain and keeps the reservation.
	acctBefore524, _ := s.repo.CreditAccount("user")
	mu.Lock()
	responseMode = "json"
	responseStatus = 524
	mu.Unlock()
	_, err = s.GenerateShopScript(context.Background(), "user", ShopScriptGenerateRequest{
		ChannelModelID:  "cm-text-script",
		MaxOutputTokens: 1024,
		ProductInfo:     ShopScriptProductInfo{Name: "524测试商品"},
	})
	if err == nil {
		t.Fatal("expected error on upstream HTTP 524")
	}
	var uncertain524Order model.BillingOrder
	if err := db.Order("created_at desc, id desc").First(&uncertain524Order).Error; err != nil {
		t.Fatal(err)
	}
	if uncertain524Order.Status != model.BillingStatusUncertain {
		t.Fatalf("expected uncertain billing on upstream 524, got %+v", uncertain524Order)
	}
	acctAfter524, _ := s.repo.CreditAccount("user")
	if acctAfter524.AvailableMicrocredits+acctAfter524.ReservedMicrocredits != acctBefore524.AvailableMicrocredits+acctBefore524.ReservedMicrocredits || acctAfter524.ReservedMicrocredits <= acctBefore524.ReservedMicrocredits {
		t.Fatalf("524 should preserve total balance and keep reservation frozen: before=%+v after=%+v", acctBefore524, acctAfter524)
	}

	// Subtest J: a connection interruption also leaves billing uncertain.
	acctBeforeReset, _ := s.repo.CreditAccount("user")
	mu.Lock()
	responseMode = "connection_reset"
	responseStatus = http.StatusOK
	mu.Unlock()
	_, err = s.GenerateShopScript(context.Background(), "user", ShopScriptGenerateRequest{
		ChannelModelID:  "cm-text-script",
		MaxOutputTokens: 1024,
		ProductInfo:     ShopScriptProductInfo{Name: "连接中断测试商品"},
	})
	if err == nil {
		t.Fatal("expected error on connection interruption")
	}
	var uncertainResetOrder model.BillingOrder
	if err := db.Order("created_at desc, id desc").First(&uncertainResetOrder).Error; err != nil {
		t.Fatal(err)
	}
	if uncertainResetOrder.Status != model.BillingStatusUncertain {
		t.Fatalf("expected uncertain billing on connection interruption, got %+v", uncertainResetOrder)
	}
	acctAfterReset, _ := s.repo.CreditAccount("user")
	if acctAfterReset.AvailableMicrocredits+acctAfterReset.ReservedMicrocredits != acctBeforeReset.AvailableMicrocredits+acctBeforeReset.ReservedMicrocredits || acctAfterReset.ReservedMicrocredits <= acctBeforeReset.ReservedMicrocredits {
		t.Fatalf("connection interruption should preserve total balance and keep reservation frozen: before=%+v after=%+v", acctBeforeReset, acctAfterReset)
	}
}
