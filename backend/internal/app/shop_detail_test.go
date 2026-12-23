package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func seedShopTestImageResource(t *testing.T, s *Service, db *gorm.DB, userID, id string, width, height int, fill color.RGBA) model.Resource {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetRGBA(x, y, fill)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	objectKey := "users/" + userID + "/image/" + id + ".png"
	fullPath := filepath.Join(s.dataDir, "resources", filepath.FromSlash(objectKey))
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
		t.Fatalf("mkdir resource dir: %v", err)
	}
	if err := os.WriteFile(fullPath, buf.Bytes(), 0o644); err != nil {
		t.Fatalf("write resource file: %v", err)
	}
	res := model.Resource{
		ID:        id,
		UserID:    userID,
		Kind:      "image",
		MimeType:  "image/png",
		Status:    model.ResourceStatusReady,
		Provider:  "local",
		ObjectKey: objectKey,
		Size:      int64(buf.Len()),
		Width:     width,
		Height:    height,
	}
	if err := db.Create(&res).Error; err != nil {
		t.Fatalf("create resource row: %v", err)
	}
	return res
}

func setupShopTestService(t *testing.T) (*Service, *gorm.DB) {
	t.Helper()
	s, db, _, _ := ecommerceCreationTestService(t)
	if err := db.AutoMigrate(
		&model.EcommerceExecution{},
		&model.ShopBatchJob{},
		&model.ShopBatchItem{},
		&model.VideoReplicationSegment{},
		&model.CreditAccount{},
		&model.CreditLedgerEntry{},
		&model.BillingOrder{},
		&model.ChannelModelPriceTier{},
		&model.UserGroup{},
		&model.Resource{},
	); err != nil {
		t.Fatal(err)
	}
	seedCommerceAdmissionModels(t, db)
	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.EcommerceVideoEnabled = true
	features.ImageWorkbenchEnabled = false // Must stay decoupled from native toolbox switches.
	features.VideoWorkbenchEnabled = false
	features.CreditsEnabled = false
	saveAdmissionFeatures(t, s, features)
	return s, db
}

func TestShopImageTryonValidation(t *testing.T) {
	s, db := setupShopTestService(t)

	seedShopTestImageResource(t, s, db, "user", "res-model-1", 100, 100, color.RGBA{200, 100, 100, 255})
	seedShopTestImageResource(t, s, db, "user", "res-garment-1", 100, 100, color.RGBA{100, 200, 100, 255})
	seedShopTestImageResource(t, s, db, "user", "res-prod-1", 100, 100, color.RGBA{100, 100, 200, 255})

	// Missing modelResourceId -> 400 naming modelResourceId slot.
	_, err := s.CreateShopImageTasks("user", ShopImageTaskRequest{
		Mode:               ShopImageModeTryon,
		GarmentResourceIDs: []string{"res-garment-1"},
		ChannelModelID:     "cm-img",
		Count:              1,
		IdempotencyKey:     "tryon-missing-model",
	})
	var appErr *AppError
	if !errors.As(err, &appErr) || appErr.Status != 400 || !strings.Contains(appErr.Message, "modelResourceId") {
		t.Fatalf("missing modelResourceId error = %#v, want 400 mentioning modelResourceId", err)
	}

	// Empty garmentResourceIds -> 400 naming garmentResourceIds slot.
	_, err = s.CreateShopImageTasks("user", ShopImageTaskRequest{
		Mode:               ShopImageModeTryon,
		ModelResourceID:    "res-model-1",
		GarmentResourceIDs: nil,
		ChannelModelID:     "cm-img",
		Count:              1,
		IdempotencyKey:     "tryon-missing-garment",
	})
	if !errors.As(err, &appErr) || appErr.Status != 400 || !strings.Contains(appErr.Message, "garmentResourceIds") {
		t.Fatalf("empty garmentResourceIds error = %#v, want 400 mentioning garmentResourceIds", err)
	}

	// Valid tryon -> enqueues pending ecommerce_executions.
	res, err := s.CreateShopImageTasks("user", ShopImageTaskRequest{
		Mode:               ShopImageModeTryon,
		ModelResourceID:    "res-model-1",
		GarmentResourceIDs: []string{"res-garment-1"},
		ChannelModelID:     "cm-img",
		Prompt:             "棚拍极简风格",
		Ratio:              "3:4",
		Resolution:         "2K",
		Count:              2,
		IdempotencyKey:     "tryon-valid-key",
	})
	if err != nil {
		t.Fatalf("valid tryon error = %v", err)
	}
	if res.Count != 2 || len(res.Executions) != 2 {
		t.Fatalf("tryon count = %d len = %d, want 2", res.Count, len(res.Executions))
	}
	for _, exec := range res.Executions {
		if exec.Status != model.EcommerceExecutionStatusPending {
			t.Fatalf("execution status = %s, want pending", exec.Status)
		}
		if exec.Mode != ShopImageModeTryon || exec.SourceModule != shopImageSourceModule {
			t.Fatalf("execution mode/module = (%s, %s), want (tryon, shop_image)", exec.Mode, exec.SourceModule)
		}
	}

	// Idempotent replay returns existing executions without duplicating rows.
	replay, err := s.CreateShopImageTasks("user", ShopImageTaskRequest{
		Mode:               ShopImageModeTryon,
		ModelResourceID:    "res-model-1",
		GarmentResourceIDs: []string{"res-garment-1"},
		ChannelModelID:     "cm-img",
		Count:              2,
		IdempotencyKey:     "tryon-valid-key",
	})
	if err != nil {
		t.Fatalf("replay tryon error = %v", err)
	}
	if !replay.Replayed || replay.Count != 2 {
		t.Fatalf("expected idempotent replay with count=2, got %+v", replay)
	}

	// Three-view always emits 3 executions (front/side/back).
	tv, err := s.CreateShopImageTasks("user", ShopImageTaskRequest{
		Mode:               ShopImageModeThreeView,
		ProductResourceIDs: []string{"res-prod-1"},
		ChannelModelID:     "cm-img",
		Count:              1,
		IdempotencyKey:     "three-view-1",
	})
	if err != nil {
		t.Fatalf("three_view error = %v", err)
	}
	if tv.Count != 3 || !strings.Contains(tv.Executions[0].Prompt, "正视图") || !strings.Contains(tv.Executions[1].Prompt, "侧视图") || !strings.Contains(tv.Executions[2].Prompt, "背视图") {
		t.Fatalf("unexpected three_view result: %+v", tv)
	}

	// Pattern rejects count > 2.
	_, err = s.CreateShopImageTasks("user", ShopImageTaskRequest{
		Mode:               ShopImageModePattern,
		ProductResourceIDs: []string{"res-prod-1"},
		ChannelModelID:     "cm-img",
		Count:              3,
		IdempotencyKey:     "pattern-too-many",
	})
	if !errors.As(err, &appErr) || appErr.Status != 400 {
		t.Fatalf("pattern count=3 error = %#v, want 400", err)
	}

	// Records filter returns only tryon records.
	records, err := s.ShopImageRecords("user", ShopImageModeTryon, 1, 24)
	if err != nil {
		t.Fatalf("ShopImageRecords error = %v", err)
	}
	if records.Total != 2 || len(records.Records) != 2 {
		t.Fatalf("tryon records total = %d len = %d, want 2", records.Total, len(records.Records))
	}
}

func TestShopDetailResearchUsesTextModelWithoutSearchKeys(t *testing.T) {
	s, _ := setupShopTestService(t)
	t.Setenv("VOLC_WEB_SEARCH_API_KEY", "")
	t.Setenv("BRAVE_SEARCH_API_KEY", "")
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var requested map[string]any
		if r.URL.Path != "/chat/completions" {
			t.Errorf("path = %q", r.URL.Path)
		}
		if err := json.NewDecoder(r.Body).Decode(&requested); err != nil {
			t.Errorf("decode request: %v", err)
		}
		if requested["max_tokens"] != float64(768) {
			t.Errorf("max_tokens = %v, want 768", requested["max_tokens"])
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"highlights\":[\"耐热使用\",\"易清洗\"],\"painPoints\":[\"担心奶嘴难清洁\"],\"competitorAngles\":[\"突出宽口易清洗\"]}"}}]}`))
	}))
	defer upstream.Close()
	t.Setenv("AI_MODE", "live")
	t.Setenv("TEXT_BASE_URL", upstream.URL)
	t.Setenv("TEXT_API_KEY", "test-key")
	t.Setenv("TEXT_MODEL", "test-text")

	result, err := s.ResearchShopDetail(context.Background(), "user", ShopDetailResearchRequest{
		ProductName: "PPSU奶瓶", SellingPoints: "耐热、宽口", Category: "母婴", Platform: "taobao", Language: "zh-CN",
	})
	if err != nil {
		t.Fatalf("ResearchShopDetail() error = %v", err)
	}
	if result.SearchUsed || result.SearchProvider != "local_fallback" || len(result.Highlights) != 2 || len(result.PainPoints) != 1 || len(result.CompetitorAngles) != 1 {
		t.Fatalf("research = %+v", result)
	}
}

func TestShopDetailResearchBilling(t *testing.T) {
	t.Setenv("VOLC_WEB_SEARCH_API_KEY", "")
	t.Setenv("BRAVE_SEARCH_API_KEY", "")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	t.Setenv("AI_MODE", "live")
	const initial = 1000000
	for _, tc := range []struct {
		name   string
		direct bool
		status model.BillingStatus
	}{
		{"configured", false, model.BillingStatusSettled},
		{"direct", true, model.BillingStatusSettled},
		{"failure", false, model.BillingStatusRefunded},
		{"invalid response", true, model.BillingStatusRefunded},
		{"missing usage", false, model.BillingStatusUncertain},
		{"insufficient", false, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, db := setupShopScriptTestService(t)
			features := defaultFeatureAvailability()
			features.EcommerceEnabled, features.CreditsEnabled = true, true
			saveAdmissionFeatures(t, s, features)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.status == "" {
					t.Error("called upstream with insufficient balance")
				}
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body["max_tokens"] != float64(768) {
					t.Errorf("max_tokens=%v, err=%v", body["max_tokens"], err)
				}
				var order model.BillingOrder
				if err := db.First(&order, "user_id = ? AND scene = ?", "user", "shop_detail_research").Error; err != nil || order.Status != model.BillingStatusRunning || order.ReservedAmountMicrocredits <= 0 || !order.ChargeLimitSet || order.ChargeLimitMicrocredits != order.ReservedAmountMicrocredits {
					t.Errorf("missing precharge: %+v err=%v", order, err)
				}
				if tc.name == "failure" {
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				content := `{"highlights":["model highlight"],"painPoints":["pain"],"competitorAngles":["angle"]}`
				if tc.name == "invalid response" {
					content = `{"highlights":[" "]}`
				}
				response := map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": content}}}}
				if tc.status != model.BillingStatusUncertain {
					response["usage"] = map[string]int{"prompt_tokens": 120, "completion_tokens": 80}
				}
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(response)
			}))
			defer upstream.Close()
			t.Setenv("TEXT_API_KEY", "")
			if tc.direct {
				t.Setenv("TEXT_API_KEY", "fixture")
				t.Setenv("TEXT_BASE_URL", upstream.URL)
				t.Setenv("TEXT_MODEL", "gpt-detail")
			}
			if err := db.Model(&model.ModelChannel{}).Where("id = ?", "channel").Updates(map[string]any{"base_url": upstream.URL, "api_format": "openai", "api_key": "fixture", "enabled": true}).Error; err != nil {
				t.Fatal(err)
			}
			profile := DefaultModelCapabilityConfigForModel("chat-completion", "gpt-detail")
			profile.Text.References.MaxImages = 1
			balance := int64(initial)
			if tc.status == "" {
				balance = 1
			}
			for _, row := range []any{
				&model.ChannelModel{ID: "cm-detail", ChannelID: "channel", ModelKey: "gpt-detail", Capability: "text", Protocol: model.ChannelInterfaceChatCompletion, CapabilityConfigJSON: mustEncodeModelCapabilityConfig(t, profile), BillingMode: "token", InputTokenPriceMicrocredits: 10000000, OutputTokenPriceMicrocredits: 20000000, PriceConfigured: true, Enabled: true},
				&model.ChannelModelPriceTier{ID: "tier-detail", ChannelModelID: "cm-detail", SelectorKey: "{}", SelectorJSON: "{}", BillingMode: "token", InputTokenPriceMicrocredits: 10000000, OutputTokenPriceMicrocredits: 20000000, PriceConfigured: true, Enabled: true},
			} {
				if err := db.Create(row).Error; err != nil {
					t.Fatal(err)
				}
			}
			if err := db.Model(&model.CreditAccount{}).Where("user_id = ?", "user").Updates(map[string]any{
				"available_microcredits": balance,
				"reserved_microcredits":  0,
			}).Error; err != nil {
				t.Fatal(err)
			}
			if err := s.repo.SaveSystemSetting(&model.SystemSetting{Key: ecommerceAgentSettingKey, ValueJSON: `{"channelModelId":"cm-detail","channelId":"channel","modelKey":"gpt-detail"}`}); err != nil {
				t.Fatal(err)
			}
			result, err := s.ResearchShopDetail(context.Background(), "user", ShopDetailResearchRequest{ProductName: "奶瓶"})
			if tc.status == "" {
				var appErr *AppError
				if !errors.As(err, &appErr) || appErr.Status != http.StatusPaymentRequired {
					t.Fatalf("expected 402, got %v", err)
				}
				return
			}
			if (err != nil) != (tc.status == model.BillingStatusUncertain) {
				t.Fatalf("research err=%v", err)
			}
			var orders []model.BillingOrder
			if err := db.Find(&orders).Error; err != nil || len(orders) != 1 || orders[0].Status != tc.status {
				t.Fatalf("orders=%+v, err=%v", orders, err)
			}
			order := orders[0]
			account, err := s.repo.CreditAccount("user")
			if err != nil {
				t.Fatal(err)
			}
			switch tc.status {
			case model.BillingStatusSettled:
				const cost = 120*10 + 80*20
				if result.Highlights[0] != "model highlight" || order.InputTokens != 120 || order.OutputTokens != 80 || order.RefundedAmountMicrocredits != order.ReservedAmountMicrocredits-cost || account.AvailableMicrocredits != initial-cost || account.ReservedMicrocredits != 0 {
					t.Fatalf("settlement: %+v, %+v", order, account)
				}
			case model.BillingStatusRefunded:
				if result == nil || len(result.Highlights) == 0 || result.Highlights[0] == "model highlight" || order.RefundedAmountMicrocredits != order.ReservedAmountMicrocredits || account.AvailableMicrocredits != initial || account.ReservedMicrocredits != 0 {
					t.Fatalf("refund: %+v, %+v", order, account)
				}
			case model.BillingStatusUncertain:
				if account.ReservedMicrocredits != order.ReservedAmountMicrocredits {
					t.Fatalf("lost reservation: %+v", account)
				}
			}
		})
	}
}

func TestShopDetailResearchLocalFallback(t *testing.T) {
	s, _ := setupShopTestService(t)
	t.Setenv("VOLC_WEB_SEARCH_API_KEY", "")
	t.Setenv("BRAVE_SEARCH_API_KEY", "")

	res, err := s.ResearchShopDetail(context.Background(), "user", ShopDetailResearchRequest{
		ProductName:   "PPSU 宽口径婴儿奶瓶",
		SellingPoints: "耐高温材质；防胀气奶嘴；清晰刻度",
		Category:      "母婴",
		Platform:      "taobao",
		Language:      "zh-CN",
	})
	if err != nil {
		t.Fatalf("ResearchShopDetail() without keys error = %v", err)
	}
	if res.SearchUsed {
		t.Fatalf("expected searchUsed=false, got true")
	}
	if res.SearchProvider != "local_fallback" {
		t.Fatalf("searchProvider = %q, want local_fallback", res.SearchProvider)
	}
	if len(res.Highlights) == 0 || len(res.PainPoints) == 0 || len(res.CompetitorAngles) == 0 {
		t.Fatalf("expected non-empty research sections, got %+v", res)
	}

	// Also confirm plan works directly with fallback research output.
	plan, err := s.PlanShopDetail("user", ShopDetailPlanRequest{
		ProductName:     "PPSU 宽口径婴儿奶瓶",
		Category:        "母婴",
		Platform:        "taobao",
		Language:        "zh-CN",
		PageCount:       5,
		ResearchContext: res,
	})
	if err != nil {
		t.Fatalf("PlanShopDetail() error = %v", err)
	}
	if len(plan.Pages) != 5 {
		t.Fatalf("planned pages = %d, want 5", len(plan.Pages))
	}
}

func TestShopDetailLongImageStitch(t *testing.T) {
	s, db := setupShopTestService(t)

	red := color.RGBA{220, 40, 40, 255}
	green := color.RGBA{40, 200, 60, 255}
	blue := color.RGBA{40, 90, 220, 255}

	// 3 test PNGs of differing sizes, scaled to width 750:
	// 500x200 -> 750x300
	// 750x150 -> 750x150
	// 1500x400 -> 750x200
	// Total height = 650.
	seedShopTestImageResource(t, s, db, "user", "img-1", 500, 200, red)
	seedShopTestImageResource(t, s, db, "user", "img-2", 750, 150, green)
	seedShopTestImageResource(t, s, db, "user", "img-3", 1500, 400, blue)
	seedShopTestImageResource(t, s, db, "other", "img-foreign", 500, 200, red)

	var out bytes.Buffer
	contentType, filename, w, h, err := s.ExportDetailLongImage(context.Background(), "user", ShopDetailLongImageRequest{
		ResourceIDs: []string{"img-1", "img-2", "img-3"},
		Width:       750,
		Format:      "png",
	}, &out)
	if err != nil {
		t.Fatalf("ExportDetailLongImage() error = %v", err)
	}
	if contentType != "image/png" || !strings.HasSuffix(filename, ".png") {
		t.Fatalf("unexpected contentType/filename: %s / %s", contentType, filename)
	}
	if w != 750 || h != 650 {
		t.Fatalf("stitched dims = %dx%d, want 750x650", w, h)
	}
	decoded, err := png.Decode(bytes.NewReader(out.Bytes()))
	if err != nil {
		t.Fatalf("decode stitched png: %v", err)
	}
	bounds := decoded.Bounds()
	if bounds.Dx() != 750 || bounds.Dy() != 650 {
		t.Fatalf("decoded png bounds = %dx%d, want 750x650", bounds.Dx(), bounds.Dy())
	}
	// Verify seamless colors inside each vertical band.
	r1, g1, b1, _ := decoded.At(375, 100).RGBA()
	r2, g2, b2, _ := decoded.At(375, 375).RGBA()
	r3, g3, b3, _ := decoded.At(375, 550).RGBA()
	if !(r1 > g1 && r1 > b1) {
		t.Fatalf("band 1 expected red, got rgba(%d,%d,%d)", r1>>8, g1>>8, b1>>8)
	}
	if !(g2 > r2 && g2 > b2) {
		t.Fatalf("band 2 expected green, got rgba(%d,%d,%d)", r2>>8, g2>>8, b2>>8)
	}
	if !(b3 > r3 && b3 > g3) {
		t.Fatalf("band 3 expected blue, got rgba(%d,%d,%d)", r3>>8, g3>>8, b3>>8)
	}

	// Unsupported width -> 400.
	var appErr *AppError
	if _, _, _, _, err := s.ExportDetailLongImage(context.Background(), "user", ShopDetailLongImageRequest{
		ResourceIDs: []string{"img-1"},
		Width:       600,
		Format:      "png",
	}, &bytes.Buffer{}); !errors.As(err, &appErr) || appErr.Status != 400 {
		t.Fatalf("unsupported width error = %#v, want 400", err)
	}

	// Exceeding 32000px total height -> 400.
	seedShopTestImageResource(t, s, db, "user", "img-tall", 100, 3000, red)
	tallIDs := make([]string, 0, 2)
	for i := 0; i < 2; i++ {
		tallIDs = append(tallIDs, "img-tall")
	}
	if _, _, _, _, err := s.ExportDetailLongImage(context.Background(), "user", ShopDetailLongImageRequest{
		ResourceIDs: tallIDs,
		Width:       750,
		Format:      "png",
	}, &bytes.Buffer{}); !errors.As(err, &appErr) || appErr.Status != 400 {
		t.Fatalf("height > 32000 error = %#v, want 400", err)
	}

	// Foreign resource ownership check fails.
	if _, _, _, _, err := s.ExportDetailLongImage(context.Background(), "user", ShopDetailLongImageRequest{
		ResourceIDs: []string{"img-foreign"},
		Width:       750,
		Format:      "png",
	}, &bytes.Buffer{}); err == nil {
		t.Fatal("expected ownership error for foreign image resource")
	}
}

func TestShopDetailSinglePageRegenerateBilling(t *testing.T) {
	s, db := setupShopTestService(t)

	// Enable credits so a real single BillingOrder is reserved upon dispatch.
	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.CreditsEnabled = true
	features.ImageWorkbenchEnabled = false
	saveAdmissionFeatures(t, s, features)

	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-img").Updates(map[string]any{
		"billing_mode":            "fixed_request",
		"unit_price_microcredits": 250_000,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Save(&model.CreditAccount{
		ID:                    model.PersonalCreditAccountID("user"),
		Kind:                  model.CreditAccountPersonal,
		UserID:                "user",
		AvailableMicrocredits: 2_000_000,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Reject pageCount outside 5..15.
	var appErr *AppError
	if _, err := s.PlanShopDetail("user", ShopDetailPlanRequest{ProductName: "测试商品", PageCount: 4}); !errors.As(err, &appErr) || appErr.Status != 400 {
		t.Fatalf("pageCount=4 error = %#v, want 400", err)
	}
	if _, err := s.PlanShopDetail("user", ShopDetailPlanRequest{ProductName: "测试商品", PageCount: 16}); !errors.As(err, &appErr) || appErr.Status != 400 {
		t.Fatalf("pageCount=16 error = %#v, want 400", err)
	}

	plan, err := s.PlanShopDetail("user", ShopDetailPlanRequest{
		ProductName:    "无线降噪耳机",
		Category:       "数码",
		Platform:       "taobao",
		Language:       "zh-CN",
		PageCount:      5,
		ChannelModelID: "cm-img",
		Ratio:          "1024x1024",
	})
	if err != nil {
		t.Fatalf("PlanShopDetail error = %v", err)
	}
	targetPage := plan.Pages[2]

	regen, err := s.RegenerateShopDetailPage("user", targetPage.ID, ShopDetailRegenerateRequest{
		ProjectID:  plan.Project.ID,
		Prompt:     "重绘第三屏特写",
		Copy:       "升级降噪体验",
		KeepLayout: true,
	})
	if err != nil {
		t.Fatalf("RegenerateShopDetailPage error = %v", err)
	}
	if regen.UnitMicrocredits != 250_000 {
		t.Fatalf("unitMicrocredits = %d, want 250000", regen.UnitMicrocredits)
	}
	if !strings.Contains(regen.Execution.Prompt, "保持原有版式") {
		t.Fatalf("expected keepLayout constraint in prompt, got %q", regen.Execution.Prompt)
	}

	// Only 1 pending execution row must exist for the entire project.
	var execCount int64
	if err := db.Model(&model.EcommerceExecution{}).Where("user_id = ? AND project_id = ?", "user", plan.Project.ID).Count(&execCount).Error; err != nil {
		t.Fatal(err)
	}
	if execCount != 1 {
		t.Fatalf("ecommerce_executions count = %d, want 1", execCount)
	}

	// Dispatch the single execution -> strictly 1 task and 1 billing order!
	dispatched := s.dispatchCommerceBatch(context.Background())
	if dispatched != 1 {
		var row model.EcommerceExecution
		_ = db.First(&row, "id = ?", regen.Execution.ID).Error
		t.Fatalf("dispatched = %d, want 1 (exec status=%s code=%s msg=%q)", dispatched, row.Status, row.ErrorCode, row.ErrorMessage)
	}
	var taskCount, orderCount int64
	if err := db.Model(&model.Task{}).Where("user_id = ? AND project_id = ?", "user", plan.Project.ID).Count(&taskCount).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.BillingOrder{}).Where("user_id = ?", "user").Count(&orderCount).Error; err != nil {
		t.Fatal(err)
	}
	if taskCount != 1 || orderCount != 1 {
		t.Fatalf("taskCount=%d orderCount=%d, want (1, 1)", taskCount, orderCount)
	}
}

func TestShopCoversTemplatesAndDrafts(t *testing.T) {
	s, _ := setupShopTestService(t)

	templates := s.ShopCoverTemplates()
	if len(templates.SafeAreas) == 0 || len(templates.Templates) == 0 {
		t.Fatalf("expected non-empty safeAreas and templates, got %+v", templates)
	}
	raw, _ := json.Marshal(templates)
	lower := strings.ToLower(string(raw))
	if strings.Contains(lower, "meiye") || strings.Contains(string(raw), "美业") {
		t.Fatalf("cover templates contain forbidden brand strings: %s", string(raw))
	}

	created, err := s.CreateShopCoverDraft("user", ShopCoverDraftRequest{
		Name:   "夏季主图封面",
		Draft:  json.RawMessage(`{"platform":"xiaohongshu","ratio":"3:4"}`),
		Layers: json.RawMessage(`[{"id":"l1","type":"text","text":"新品上新"}]`),
	})
	if err != nil {
		t.Fatalf("CreateShopCoverDraft error = %v", err)
	}
	if created.SourceModule != shopCoversSourceModule || created.Revision != 1 {
		t.Fatalf("unexpected created draft: %+v", created)
	}

	// Foreign user cannot read or delete.
	if _, err := s.GetShopCoverDraft("other", created.ID); err == nil {
		t.Fatal("expected foreign user get draft to fail")
	}
	if err := s.DeleteShopCoverDraft("other", created.ID); err == nil {
		t.Fatal("expected foreign user delete draft to fail")
	}

	list, err := s.ListShopCoverDrafts("user", 1, 24)
	if err != nil {
		t.Fatalf("ListShopCoverDrafts error = %v", err)
	}
	if list.Total != 1 || len(list.Drafts) != 1 || list.Drafts[0].ID != created.ID {
		t.Fatalf("unexpected draft list: %+v", list)
	}

	updated, err := s.UpdateShopCoverDraft("user", created.ID, ShopCoverDraftRequest{
		Name:     "夏季主图封面 V2",
		Revision: created.Revision,
		Layers:   json.RawMessage(`[{"id":"l1","type":"text","text":"爆款热卖"}]`),
	})
	if err != nil {
		t.Fatalf("UpdateShopCoverDraft error = %v", err)
	}
	if updated.Revision != 2 || updated.Name != "夏季主图封面 V2" {
		t.Fatalf("unexpected updated draft: %+v", updated)
	}

	// Stale revision conflicts.
	if _, err := s.UpdateShopCoverDraft("user", created.ID, ShopCoverDraftRequest{
		Name:     "stale",
		Revision: 1,
	}); err == nil {
		t.Fatal("expected optimistic revision conflict")
	}

	if err := s.DeleteShopCoverDraft("user", created.ID); err != nil {
		t.Fatalf("DeleteShopCoverDraft error = %v", err)
	}
	if _, err := s.GetShopCoverDraft("user", created.ID); err == nil {
		t.Fatal("expected deleted draft to return not found")
	}
}
