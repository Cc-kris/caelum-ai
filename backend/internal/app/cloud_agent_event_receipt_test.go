package app

import (
	"encoding/json"
	"strings"
	"testing"
)

// modelListEventFixture 复刻生产目录的体量分布：单次 video 查询 52 个模型，
// 每个模型带价格档、能力规格与默认参数（实测 payload 约 137KB，超过单事件上限）。
func modelListEventFixture() map[string]any {
	models := make([]any, 0, 52)
	for index := 0; index < 52; index++ {
		tiers := make([]any, 0, 12)
		for tier := 0; tier < 12; tier++ {
			tiers = append(tiers, map[string]any{
				"selector":   map[string]any{"vquality": "1080p", "size": "16:9"},
				"resolution": "1080p", "videoSeconds": 0, "billingMode": "per_second", "priceCurrency": "CNY",
				"unitPriceMicrocredits": 28000000, "priceCredits": "28",
				"inputTokenPriceMicrocredits": 0, "inputPriceCredits": "0",
				"outputTokenPriceMicrocredits": 0, "outputPriceCredits": "0",
				"cachedTokenPriceMicrocredits": 0, "cachedPriceCredits": "0",
				"cacheWriteTokenPriceMicrocredits": 0, "cacheWritePriceCredits": "0",
			})
		}
		models = append(models, map[string]any{
			"name":       "video-model-" + strings.Repeat("x", 8),
			"capability": "video",
			"selection":  map[string]any{"logicalModelId": "LMODEL_000025"},
			"priceLabel": "按渠道规格计费",
			"priceTiers": tiers,
			"options": map[string]any{
				"version": 1, "capability": "video", "operations": []any{"text_to_video", "image_to_video"},
				"inputs":  map[string]any{"image": map[string]any{"min": 0, "max": 1}},
				"options": map[string]any{"size": map[string]any{"values": []any{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9"}}, "videoSeconds": map[string]any{"min": 1, "max": 15, "step": 1}, "vquality": map[string]any{"values": []any{"1080p", "480p", "720p"}}},
			},
			"profiles":            []any{map[string]any{"id": "p1", "operations": []any{"text_to_video"}}, map[string]any{"id": "p2", "operations": []any{"image_to_video"}}},
			"defaults":            map[string]any{"size": "16:9", "videoSeconds": 6, "vquality": "480p"},
			"generationArguments": map[string]any{"logicalModelId": "LMODEL_000025", "mode": "video"},
		})
	}
	return map[string]any{
		"source": "catalog", "models": models, "intent": map[string]any{"capability": "video"},
		"pricingUnit": "credits", "pricingScale": CreditScale,
		"pricingGuidance":    "所有价格字段 unitPriceMicrocredits 和 Token 单价均为微积分；1 积分 = 1,000,000 微积分。",
		"generationGuidance": "复制 generationArguments，补 prompt 和 referenceNodeIds 即可。",
	}
}

func TestModelListEventReceiptKeepsSelectionUnderEventLimit(t *testing.T) {
	fields := modelListEventFixture()
	full, err := json.Marshal(map[string]any{"toolName": "model_list", "callId": "call", "arguments": `{"mode":"video","referenceNodeIds":[]}`, "result": fields})
	if err != nil {
		t.Fatal(err)
	}
	if len(full) <= cloudAgentEventPayloadLimit {
		t.Fatalf("fixture must reproduce the oversized payload, got %d bytes", len(full))
	}
	receipt := cloudAgentModelListEventReceipt(fields)
	models := creationMaps(receipt["models"])
	if len(models) != 52 {
		t.Fatalf("receipt dropped models: %d", len(models))
	}
	for _, item := range models {
		selection, _ := item["selection"].(map[string]any)
		if stringValue(selection["logicalModelId"]) != "LMODEL_000025" {
			t.Fatalf("receipt lost selection: %v", item)
		}
		if _, exists := item["priceTiers"]; exists {
			t.Fatal("receipt must not duplicate price tiers")
		}
	}
	payload := map[string]any{"toolName": "model_list", "callId": "call", "arguments": `{"mode":"video","referenceNodeIds":[]}`, "result": receipt}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) > cloudAgentEventPayloadLimit {
		t.Fatalf("receipt still exceeds the event limit: %d bytes", len(raw))
	}
	if cloudAgentBoundToolEvent(payload) {
		t.Fatal("slim model_list receipt should not need the fallback trim")
	}
}

func TestBoundToolEventTrimsOversizedResultInsteadOfFailing(t *testing.T) {
	fields := modelListEventFixture()
	payload := map[string]any{
		"toolName": "model_list", "callId": "call",
		"arguments": `{"mode":"video","referenceNodeIds":[]}`,
		"result":    fields,
		"text":      "工具执行成功",
	}
	if !cloudAgentBoundToolEvent(payload) {
		t.Fatal("oversized payload must be trimmed")
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) > cloudAgentEventPayloadLimit {
		t.Fatalf("trimmed payload still exceeds the event limit: %d bytes", len(raw))
	}
	if payload["resultTruncated"] != true {
		t.Fatal("trim must be marked on the event")
	}
	receipt, ok := payload["result"].(map[string]any)
	if !ok {
		t.Fatalf("trim must keep a bounded receipt, got %T", payload["result"])
	}
	// 体积最小的字段优先保留，所以选型提示与 guidance 不会被先丢掉。
	if stringValue(receipt["source"]) != "catalog" {
		t.Fatalf("small fields should survive the trim: %v", receipt)
	}
	if dropped, _ := payload["resultDroppedKeys"].([]string); !containsString(dropped, "models") {
		t.Fatalf("oversized models array must be reported as dropped: %v", dropped)
	}
}

func TestBoundToolEventDropsResultWhenUnsalvageable(t *testing.T) {
	payload := map[string]any{"toolName": "workspace_read", "callId": "call", "arguments": strings.Repeat("x", 32000)}
	payload["result"] = map[string]any{"nodeId": "n1", "text": strings.Repeat("y", 100000)}
	if !cloudAgentBoundToolEvent(payload) {
		t.Fatal("oversized payload must be trimmed")
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) > cloudAgentEventPayloadLimit {
		t.Fatalf("payload still exceeds the event limit: %d bytes", len(raw))
	}
	if _, exists := payload["result"]; exists {
		t.Fatal("unsalvageable payload must drop result entirely")
	}
}
