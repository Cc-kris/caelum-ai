package app

import (
	"context"
	"encoding/json"
	"image/color"
	"strconv"
	"strings"
	"testing"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func TestCommerceVideoDispatchKeepsReferenceMediaTypesSeparate(t *testing.T) {
	svc, _, _, _ := newVideoReplicationTestService(t)
	item := &repository.CommercePendingItem{
		Kind:                repository.CommercePendingVideoSegment,
		Mode:                "video",
		LogicalModelID:      "lm-video-commerce",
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

func TestVideoReplicationTextAndImageOnlyModelSkipsVideoReference(t *testing.T) {
	s, db, _, user := newVideoReplicationTestService(t)
	const modelID = "lm-video-commerce"
	var revision model.LogicalModelRevision
	if err := db.First(&revision, "logical_model_id = ?", modelID).Error; err != nil {
		t.Fatal(err)
	}
	spec, err := DecodeCapabilitySpec(revision.CapabilitySpecJSON)
	if err != nil {
		t.Fatal(err)
	}
	spec.Operations = []string{"text_to_video", "image_to_video"}
	delete(spec.Inputs, "video")
	raw, err := json.Marshal(spec)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&revision).Update("capability_spec_json", string(raw)).Error; err != nil {
		t.Fatal(err)
	}
	s.invalidateRouteCatalog()
	project, err := s.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{
		Title: "text and image only", SourceResourceID: videoTestResource(t, s, user.ID, 4),
	})
	if err != nil {
		t.Fatal(err)
	}
	segment := VideoReplicationSegmentInput{VideoModelID: modelID, Prompt: "coffee", DurationMs: 5000, StartMs: 500, EndMs: 4001}
	quote := func() error {
		_, err := s.QuoteVideoReplicationRun(user.ID, project.ID, VideoReplicationRunQuoteRequest{Segments: []VideoReplicationSegmentInput{segment}})
		return err
	}
	if err := quote(); err == nil || !strings.Contains(err.Error(), "超出参考视频真实时长") {
		t.Fatalf("invalid window must fail even when video input is disabled: %v", err)
	}
	segment.EndMs = 2500
	segment.ReferenceResourceID = "missing"
	if err := quote(); err == nil || !strings.Contains(err.Error(), "参考视频资源不存在") {
		t.Fatalf("missing reference must fail: %v", err)
	}
	segment.ReferenceResourceID = ""
	if err := quote(); err != nil {
		t.Fatalf("text-only quote: %v", err)
	}
	product := seedShopTestImageResource(t, s, db, user.ID, "product", 64, 64, color.RGBA{A: 255})
	segment.ProductResourceID = product.ID
	segment.Params = map[string]any{"referenceVideos": []any{map[string]any{"storageKey": "resource:stale"}}, "referenceVideoStartMs": 1, "referenceVideoEndMs": 2}
	if _, err := s.CreateVideoReplicationRun(user.ID, project.ID, CreateVideoReplicationRunRequest{Segments: []VideoReplicationSegmentInput{segment}}); err != nil {
		t.Fatalf("image and prompt run: %v", err)
	}
	item, err := s.repo.ClaimNextPendingCommerceItemForUser(user.ID)
	if err != nil || item == nil || item.ReferenceResourceID != project.SourceResourceID {
		t.Fatalf("source must remain on the segment: %+v, err=%v", item, err)
	}
	t.Setenv("CANVAS_FFMPEG_PATH", "must-not-cut-the-reference")
	request, err := s.prepareCommerceDispatch(context.Background(), item)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"referenceVideos", "referenceVideoStartMs", "referenceVideoEndMs"} {
		if _, ok := request.Input[key]; ok {
			t.Fatalf("unexpected %s in dispatch: %#v", key, request.Input)
		}
	}
	images, _ := json.Marshal(request.Input["referenceImages"])
	if !containsReferenceID(images, product.ID) || request.Prompt != segment.Prompt || request.ProjectID != project.ID {
		t.Fatalf("dispatch lost product, prompt or project: %+v", request)
	}
}

func containsReferenceID(raw []byte, id string) bool { return strings.Contains(string(raw), id) }
