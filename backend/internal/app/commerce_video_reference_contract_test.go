package app

import (
	"context"
	"encoding/json"
	"strconv"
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

func TestCommerceVideoDispatchCutsReferenceWindowBeforeSubmission(t *testing.T) {
	svc, _, _, user := newVideoReplicationTestService(t)
	sourceID := videoTestResource(t, svc, user.ID, 8)
	item := &repository.CommercePendingItem{
		Kind:                repository.CommercePendingVideoSegment,
		Mode:                "video",
		UserID:              user.ID,
		LogicalModelID:      "lm-video-commerce",
		ReferenceResourceID: sourceID,
		DurationMs:          5001,
		StartMs:             2000,
		EndMs:               4000,
		Prompt:              "reference window contract",
		ParamsJSON:          `{"config":{"size":"16:9","vquality":"720p"}}`,
	}
	request, err := svc.prepareCommerceDispatch(context.Background(), item)
	if err != nil {
		t.Fatal(err)
	}
	refs, ok := request.Input["referenceVideos"].([]any)
	if !ok || len(refs) != 1 {
		t.Fatalf("referenceVideos = %#v", request.Input["referenceVideos"])
	}
	ref, ok := refs[0].(map[string]any)
	if !ok {
		t.Fatalf("reference video = %#v", refs[0])
	}
	cutID := strings.TrimPrefix(ref["storageKey"].(string), "resource:")
	if cutID == sourceID || cutID == "" {
		t.Fatalf("dispatch still uses original resource: %#v", ref)
	}
	resource, err := svc.repo.ResourceForUser(user.ID, cutID)
	if err != nil {
		t.Fatal(err)
	}
	probe, err := svc.probeStoredResourceMedia(context.Background(), resource)
	if err != nil {
		t.Fatal(err)
	}
	if probe.DurationMs < 1900 || probe.DurationMs > 2100 {
		t.Fatalf("cut duration = %dms, want the requested 2000ms window", probe.DurationMs)
	}
	if got := strconv.FormatInt(videoReferenceDuration(item.StartMs, item.EndMs, item.DurationMs), 10); got != "2000" || ref["durationMs"] != int64(2000) {
		t.Fatalf("reference billing duration = %#v, helper duration = %s", ref["durationMs"], got)
	}
	config, _ := request.Input["config"].(map[string]any)
	if config["videoSeconds"] != "6" {
		t.Fatalf("generated video duration = %#v, want ceil(5001ms)=6 seconds", config["videoSeconds"])
	}
}

func containsReferenceID(raw []byte, id string) bool { return strings.Contains(string(raw), id) }
