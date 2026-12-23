package app

import (
	"encoding/json"
	"strings"
	"testing"

	"yingce/backend/internal/repository"
)

func TestCommerceVideoDispatchKeepsReferenceMediaTypesSeparate(t *testing.T) {
	svc := &Service{}
	item := &repository.CommercePendingItem{
		Kind:                repository.CommercePendingVideoSegment,
		Mode:                "video",
		LogicalModelID:      "video-model",
		ReferenceResourceID: "source-video",
		PaddedResourceID:    "padded-product-image",
		DurationMs:          5000,
		StartMs:             1000,
		EndMs:               3000,
	}
	request, err := svc.buildCommerceDispatchTaskRequest(item)
	if err != nil {
		t.Fatal(err)
	}
	videos, ok := request.Input["referenceVideos"].([]any)
	if !ok || len(videos) != 1 {
		t.Fatalf("referenceVideos = %#v", request.Input["referenceVideos"])
	}
	videoJSON, _ := json.Marshal(videos)
	if !containsReferenceID(videoJSON, "source-video") || containsReferenceID(videoJSON, "padded-product-image") {
		t.Fatalf("referenceVideos mixed reference image: %s", videoJSON)
	}
	images, ok := request.Input["referenceImages"].([]any)
	if !ok || len(images) != 1 {
		t.Fatalf("referenceImages = %#v", request.Input["referenceImages"])
	}
	imageJSON, _ := json.Marshal(images)
	if !containsReferenceID(imageJSON, "padded-product-image") || containsReferenceID(imageJSON, "source-video") {
		t.Fatalf("referenceImages mixed reference video: %s", imageJSON)
	}
	if request.Input["referenceVideoStartMs"] != int64(1000) || request.Input["referenceVideoEndMs"] != int64(3000) {
		t.Fatalf("reference video window = (%v, %v)", request.Input["referenceVideoStartMs"], request.Input["referenceVideoEndMs"])
	}
}

func containsReferenceID(raw []byte, id string) bool { return strings.Contains(string(raw), id) }
