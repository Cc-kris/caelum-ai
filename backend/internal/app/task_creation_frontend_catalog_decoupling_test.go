package app

import (
	"encoding/json"
	"testing"

	"yingce/backend/internal/model"
)

// 前台模型开关只决定目录展示来源，绝不是任务准入条件。
// 调用方（云 Agent、工作台）从逻辑模型目录拿到 logicalModelId 后，
// 即使运营把前台目录切回系统渠道，也必须能继续下单，否则整条生成链路被卡死。
func TestResolveTaskModelSelectionKeepsExplicitLogicalModelWhenFrontendCatalogOff(t *testing.T) {
	svc, db, _, channelModel, profile := newVideoTokenQuoteFixture(t)
	spec, err := CapabilitySpecFromModelCapabilityConfig(profile, "video")
	if err != nil {
		t.Fatal(err)
	}
	specJSON, err := json.Marshal(spec)
	if err != nil {
		t.Fatal(err)
	}
	logical := model.LogicalModel{
		ID: "logical-catalog-off", Code: "catalog-off-video", Capability: "video", Enabled: true,
		ActiveRevisionID: "catalog-off-revision", PricePolicy: "unified", BillingMode: "token", OutputPriceMicrocredits: 16_000_000,
	}
	revision := model.LogicalModelRevision{
		ID: logical.ActiveRevisionID, LogicalModelID: logical.ID, Version: 1, CapabilitySpecJSON: string(specJSON),
		DefaultOptionsJSON: `{"vquality":"480p","size":"16:9","videoSeconds":5,"videoGenerateAudio":true}`,
	}
	route := model.LogicalModelRoute{ID: "catalog-off-route", LogicalModelRevisionID: revision.ID, ChannelModelID: channelModel.ID, Enabled: true, Weight: 1}
	for _, row := range []any{&logical, &revision, &route} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}

	routed, input, err := svc.resolveTaskModelSelection(
		testGroupUserID(svc),
		map[string]any{"mode": "video", "config": map[string]any{}},
		logical.ID, "canvas_video", "",
		false, // 前台模型目录已关闭
	)
	if err != nil {
		t.Fatalf("前台目录关闭时显式 logicalModelId 被拒绝：%v", err)
	}
	if routed == nil || routed.ChannelModel.ChannelID != channelModel.ChannelID {
		t.Fatalf("没有路由到逻辑模型的渠道：%#v", routed)
	}
	if config, ok := input["config"].(map[string]any); !ok || config["channelModelKey"] != channelModel.ModelKey {
		t.Fatalf("未把路由结果写回任务输入：%#v", input)
	}
}

// 显式系统渠道请求必须继续走系统目录校验，不能被逻辑模型分支抢走；
// 而且开关关闭与否都要照常下单——开关只影响目录展示，不影响准入。
func TestResolveTaskModelSelectionResolvesSystemChannelWhileFrontendCatalogOff(t *testing.T) {
	profile := DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceGrokImage), "grok-image")
	svc, _, channel, channelModel := createSystemChannelSelectionFixture(t, "image", model.ChannelInterfaceGrokImage, profile, []model.ChannelModelPriceTier{
		newSelectionPriceTier("tier-1k", `{"operation":"text_to_image","imageResolution":"1k"}`, "provider-image-1k", "fixed_request"),
	})

	routed, input, err := svc.resolveTaskModelSelection(
		testGroupUserID(svc),
		map[string]any{
			"mode":              "image",
			"config":            map[string]any{"channelId": channel.ID, "model": channelModel.ModelKey},
			"capabilityOptions": map[string]any{"imageResolution": "1k", "size": "1:1"},
		},
		"", "canvas_image", "image", false,
	)
	if err != nil {
		t.Fatalf("前台目录关闭时显式系统渠道被拒绝：%v", err)
	}
	if routed != nil {
		t.Fatalf("显式系统渠道不应走逻辑路由：%#v", routed)
	}
	if config, ok := input["config"].(map[string]any); !ok || config["channelId"] != channel.ID {
		t.Fatalf("系统渠道选择没有被保留：%#v", input)
	}
}
