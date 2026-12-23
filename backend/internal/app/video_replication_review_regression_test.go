package app

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image/jpeg"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestVideoReplicationQuoteUsesCeiledDurationAndReferenceWindow(t *testing.T) {
	svc, db, _, user := newVideoReplicationTestService(t)
	features := defaultFeatureAvailability()
	features.VideoReplicationEnabled = true
	features.CreditsEnabled = true
	saveAdmissionFeatures(t, svc, features)
	if err := db.Model(&model.ChannelModel{}).Where("id = ?", "cm-vid").Updates(map[string]any{
		"billing_mode":            "per_second",
		"unit_price_microcredits": 10,
		"reference_video_billing": true,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-vid").Updates(map[string]any{
		"billing_mode":                            "per_second",
		"unit_price_microcredits":                 10,
		"reference_video_unit_price_microcredits": 20,
		"price_configured":                        true,
	}).Error; err != nil {
		t.Fatal(err)
	}

	input := map[string]any{"resolution": "1080p", "priceTierId": "tier-vid"}
	config := map[string]any{"vquality": "720p", "priceTierId": "old-tier"}
	applyCommerceQuoteAliases("video", input, config)
	if config["vquality"] != "1080p" || config["priceTierId"] != "tier-vid" {
		t.Fatalf("top-level quote aliases did not override previous config: %#v", config)
	}

	project, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{
		Title: "reference window quote", SourceResourceID: videoTestResource(t, svc, user.ID, 8),
	})
	if err != nil {
		t.Fatal(err)
	}
	quote, err := svc.QuoteVideoReplicationRun(user.ID, project.ID, VideoReplicationRunQuoteRequest{Segments: []VideoReplicationSegmentInput{{
		SegmentIndex: 0, Prompt: "short output", VideoModelID: "lm-video-commerce", DurationMs: 5001, StartMs: 2000, EndMs: 4000,
		Params: map[string]any{"resolution": "1080p", "priceTierId": "tier-vid", "config": map[string]any{"size": "16:9", "vquality": "720p"}},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	if len(quote.SegmentQuotes) != 1 || quote.SegmentQuotes[0].DurationMs != 5001 {
		t.Fatalf("quoted duration = %+v", quote.SegmentQuotes)
	}
	directParams := map[string]any{
		"durationMs": int64(5001), "videoSeconds": "6", "priceTierId": "tier-vid",
		"resolution": "1080p", "referenceVideos": []any{map[string]any{"storageKey": "resource:" + project.SourceResourceID, "durationMs": int64(2000)}},
		"config": map[string]any{"size": "16:9", "vquality": "720p", "priceTierId": "tier-vid"},
	}
	direct, err := svc.QuoteCommerceAction(CommerceQuoteRequest{UserID: user.ID, Capability: "video", LogicalModelID: "lm-video-commerce", Scene: "video_replication", Params: directParams})
	if err != nil {
		t.Fatal(err)
	}
	if quote.TotalMicrocredits != direct.TotalMicrocredits {
		t.Fatalf("segment quote = %d, direct quote for ceil(5001ms)=6 output seconds and a 2000ms reference window = %d", quote.TotalMicrocredits, direct.TotalMicrocredits)
	}
	withoutReference := map[string]any{"durationMs": int64(5001), "videoSeconds": "6", "priceTierId": "tier-vid", "config": map[string]any{"videoSeconds": "6", "priceTierId": "tier-vid"}}
	base, err := svc.QuoteCommerceAction(CommerceQuoteRequest{UserID: user.ID, Capability: "video", LogicalModelID: "lm-video-commerce", Scene: "video_replication", Params: withoutReference})
	if err != nil {
		t.Fatal(err)
	}
	if quote.TotalMicrocredits <= base.TotalMicrocredits {
		t.Fatalf("reference window was not included in quote: with=%d without=%d", quote.TotalMicrocredits, base.TotalMicrocredits)
	}
}

func TestVideoReplicationAnalysisRejectsMissingSourceAndSamplesVideoTail(t *testing.T) {
	svc, db, _, user := newVideoReplicationTestService(t)
	features := defaultFeatureAvailability()
	features.VideoReplicationEnabled = true
	features.CreditsEnabled = true
	saveAdmissionFeatures(t, svc, features)
	project, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "missing source", SourceDurationMs: 8000})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.StartVideoReplicationAnalysis(t.Context(), user.ID, project.ID, StartVideoReplicationAnalysisRequest{ModelID: "selected-analysis-model"})
	assertAppErrorStatus(t, err, 400)
	var analyses, orders int64
	if err := db.Model(&model.VideoReplicationAnalysis{}).Where("project_id = ?", project.ID).Count(&analyses).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.BillingOrder{}).Where("user_id = ?", user.ID).Count(&orders).Error; err != nil {
		t.Fatal(err)
	}
	if analyses != 0 || orders != 0 {
		t.Fatalf("missing source created chargeable analysis state: analyses=%d orders=%d", analyses, orders)
	}

	for _, tool := range []string{"ffmpeg", "ffprobe"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("requires %s to verify full-duration sampling: %v", tool, err)
		}
	}
	videoPath := filepath.Join(t.TempDir(), "tail-color.mp4")
	filter := "color=red:s=160x90:r=10:d=30,drawbox=color=blue:t=fill:enable='gte(t,27)'"
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", filter, "-c:v", "libx264", videoPath).CombinedOutput(); err != nil {
		t.Fatalf("generate tail-marker video: %s: %v", out, err)
	}
	resource, err := svc.uploadLocalMP4Resource(t.Context(), user.ID, videoPath, "tail-marker.mp4")
	if err != nil {
		t.Fatal(err)
	}
	frames, err := svc.videoReplicationAnalysisFrames(t.Context(), user.ID, resource.ID, 30_000)
	if err != nil {
		t.Fatal(err)
	}
	if len(frames) != 6 {
		t.Fatalf("sample count = %d, want six frames spanning the full source", len(frames))
	}
	encoded := strings.TrimPrefix(frames[len(frames)-1], "data:image/jpeg;base64,")
	jpegBytes, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatal(err)
	}
	lastFrame, err := jpeg.Decode(bytes.NewReader(jpegBytes))
	if err != nil {
		t.Fatal(err)
	}
	r, g, b, _ := lastFrame.At(lastFrame.Bounds().Dx()/2, lastFrame.Bounds().Dy()/2).RGBA()
	if b <= r || b <= g {
		t.Fatalf("last sample missed the blue video tail: rgb=(%d,%d,%d)", r>>8, g>>8, b>>8)
	}
}

func TestVideoReplicationProjectPatchAndReferenceReplacement(t *testing.T) {
	svc, _, _, user := newVideoReplicationTestService(t)
	firstID := videoTestResource(t, svc, user.ID, 8)
	secondID := videoTestResource(t, svc, user.ID, 12)
	project, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "patch contract", SourceResourceID: firstID})
	if err != nil {
		t.Fatal(err)
	}
	old := &model.VideoReplicationAnalysis{ID: "old-source-analysis", UserID: user.ID, ProjectID: project.ID, Status: model.VideoReplicationStatusSucceeded, ResultJSON: `{"suggestedSegments":[{"prompt":"stale"}]}`, CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC()}
	if err := svc.repo.CreateVideoReplicationAnalysis(old); err != nil {
		t.Fatal(err)
	}
	brief, verified, newResource, forgedDuration := `{"offer":"fresh coffee"}`, true, secondID, int64(1)
	updated, err := svc.UpdateVideoReplicationProject(user.ID, project.ID, UpdateVideoReplicationProjectRequest{
		BriefJSON: &brief, PackageVerified: &verified, SourceResourceID: &newResource, SourceDurationMs: &forgedDuration,
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated.SourceDurationMs != 12_000 {
		t.Fatalf("replacement duration = %d, want probed 12000ms rather than client value", updated.SourceDurationMs)
	}
	var metadata map[string]any
	if err := json.Unmarshal([]byte(updated.BriefJSON), &metadata); err != nil {
		t.Fatal(err)
	}
	if metadata["offer"] != "fresh coffee" || metadata["packageVerified"] != true {
		t.Fatalf("brief and package verification clobbered each other: %#v", metadata)
	}
	analyses, err := svc.repo.ListVideoReplicationAnalysesForProject(user.ID, project.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(analyses) != 0 {
		t.Fatalf("analysis from old reference remains associated: %+v", analyses)
	}

	nullBrief, notVerified := "null", false
	updated, err = svc.UpdateVideoReplicationProject(user.ID, project.ID, UpdateVideoReplicationProjectRequest{BriefJSON: &nullBrief, PackageVerified: &notVerified})
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(updated.BriefJSON), &metadata); err != nil {
		t.Fatal(err)
	}
	if metadata["packageVerified"] != false {
		t.Fatalf("package verification was not preserved for null brief: %#v", metadata)
	}
}

func TestVideoReplicationDeleteProtectsOutstandingRefundOrder(t *testing.T) {
	svc, db, _, user := newVideoReplicationTestService(t)
	project, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "outstanding refund", SourceDurationMs: 10_000})
	if err != nil {
		t.Fatal(err)
	}
	detail, err := svc.CreateVideoReplicationRun(user.ID, project.ID, CreateVideoReplicationRunRequest{VideoModelID: "lm-video-commerce", Segments: makeVRSegments(1)})
	if err != nil {
		t.Fatal(err)
	}
	order := &model.BillingOrder{ID: "vr-open-refund", UserID: user.ID, TaskID: "vr-open-refund-task", Scene: "video_replication", Capability: "video", BillingMode: "fixed_request", Status: model.BillingStatusUncertain}
	if err := db.Create(order).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.VideoReplicationRun{}).Where("id = ?", detail.Run.ID).Update("status", model.VideoReplicationStatusCanceled).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.VideoReplicationSegment{}).Where("id = ?", detail.Segments[0].ID).Updates(map[string]any{"status": model.VideoReplicationStatusCanceled, "billing_order_id": order.ID}).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.DeleteVideoReplicationProject(user.ID, project.ID); err == nil {
		t.Fatal("project with an uncertain billing order was deleted")
	}
	if _, err := svc.repo.VideoReplicationProjectForUser(user.ID, project.ID); err != nil {
		t.Fatalf("project was removed despite outstanding billing order: %v", err)
	}
}

func TestVideoReplicationExplicitSegmentModelsNeedNoGlobalDefault(t *testing.T) {
	svc, _, admin, user := newVideoReplicationTestService(t)
	settings := svc.loadVideoAgentSettings()
	settings.DefaultVideoModelID = ""
	settings.MaxConcurrentRunsPerUser = 1
	if _, err := svc.AdminUpdateVideoAgentSettings(admin, settings); err != nil {
		t.Fatal(err)
	}
	project, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "explicit model", SourceDurationMs: 10_000})
	if err != nil {
		t.Fatal(err)
	}
	segments := makeVRSegments(2)
	for i := range segments {
		segments[i].VideoModelID = "lm-video-commerce"
	}
	if _, err := svc.CreateVideoReplicationRun(user.ID, project.ID, CreateVideoReplicationRunRequest{Segments: segments}); err != nil {
		t.Fatalf("explicit per-segment models should not require a global default: %v", err)
	}
	secondProject, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "concurrency limit", SourceDurationMs: 10_000})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CreateVideoReplicationRun(user.ID, secondProject.ID, CreateVideoReplicationRunRequest{Segments: segments}); err == nil {
		t.Fatal("a second active run exceeded the transactional per-user limit")
	}
	tooLong := makeVRSegments(2)
	for i := range tooLong {
		tooLong[i].VideoModelID = "lm-video-commerce"
		tooLong[i].DurationMs = 70_000
	}
	if _, err := svc.QuoteVideoReplicationRun(user.ID, secondProject.ID, VideoReplicationRunQuoteRequest{Segments: tooLong}); err == nil {
		t.Fatal("quote accepted segments whose summed duration exceeds the project limit")
	}
	if _, err := svc.QuoteCommerceAction(CommerceQuoteRequest{UserID: user.ID, Capability: "video", LogicalModelID: "does-not-exist", Scene: "video_replication"}); err == nil {
		t.Fatal("unknown logical model was accepted with credits disabled")
	}
	if _, err := svc.QuoteCommerceAction(CommerceQuoteRequest{UserID: user.ID, Capability: "image", LogicalModelID: "lm-video-commerce", Scene: "video_replication"}); err == nil {
		t.Fatal("logical model with a mismatched capability was accepted with credits disabled")
	}
}
