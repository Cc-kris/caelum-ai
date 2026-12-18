package protocol

import (
	"context"
	"testing"
)

// xai-grok-images 的 create 路径是 /v1/images/generations，但插件用 aspect_ratio
// 字段承载 request.aspectRatio（比例值 3:4）。完整公共字段补全不能按前缀把
// 比例当成 OpenAI 像素尺寸拒掉。
func TestGrokImagesAspectRatioReachesCreate(t *testing.T) {
	adapter := officialPackageAdapter(t, "xai-grok-images.yingce-plugin", "grok-image")
	request := GenerationRequest{
		Capability:    CapabilityImage,
		Model:         "grok-imagine-image-2.0",
		Prompt:        "a cat",
		AspectRatio:   "3:4",
		ImageCount:    1,
		ImageParameters: map[string]any{
			"size": "3:4",
		},
	}
	spec, err := adapter.BuildCreate(context.Background(), RequestContext{Request: request})
	if err != nil {
		t.Fatalf("grok create rejected ratio: %v", err)
	}
	body, ok := spec.Body.(map[string]any)
	if !ok {
		t.Fatalf("body type %T", spec.Body)
	}
	if body["aspect_ratio"] != "3:4" {
		t.Fatalf("aspect_ratio = %v, want 3:4 (body=%v)", body["aspect_ratio"], body)
	}
	if _, exists := body["size"]; exists {
		t.Fatalf("size must not be sent to grok: %v", body)
	}
}

// 真正只认像素 size 的 OpenAI 协议仍要在比例值上失败。
func TestOpenAIPixelEndpointStillRejectsRatio(t *testing.T) {
	a := mappingTestAdapter(ManifestOperation{Method: "POST", Path: "/v1/images/generations", ContentType: "application/json", Body: map[string]any{"model": map[string]any{"$ref": "request.model"}}}, CapabilityImage)
	r := GenerationRequest{Capability: CapabilityImage, Model: "fixture", AspectRatio: "3:4", ImageParameters: map[string]any{"size": "3:4"}}
	if _, err := a.BuildCreate(context.Background(), RequestContext{Request: r}); err == nil {
		t.Fatal("ratio must still fail on a pixel-size endpoint without aspectRatio mapping")
	}
}
