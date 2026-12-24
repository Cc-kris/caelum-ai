package app

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
	"yingce/backend/internal/repository"
)

const videoReferencePolicyKey = "_useVideoReference"

func normalizeVideoSegmentParams(input, config map[string]any, duration int64) {
	input["mode"] = "video"
	seconds := strconv.Itoa(int((duration + 999) / 1000))
	input["durationMs"], input["videoSeconds"], config["videoSeconds"] = duration, seconds, seconds
	applyCommerceQuoteAliases("video", input, config)
	config["videoSeconds"] = seconds
	input["config"] = config
}

// Probe the same complete intent and eligible routes as resolveLogicalModel,
// without picking a weighted route or treating a lookup error as a downgrade.
func (s *Service) canRouteVideoReference(userID, modelID string, input map[string]any) (bool, error) {
	if input["referenceVideos"] == nil {
		return false, nil
	}
	normalized, err := normalizeTaskInput(input)
	if err != nil {
		return false, err
	}
	access, err := s.userGroupAccess(userID)
	if err != nil {
		return false, err
	}
	catalog, err := s.routeCatalogSnapshot()
	if err != nil {
		return false, err
	}
	logical, ok := catalog.Models[strings.TrimSpace(modelID)]
	if !ok {
		return false, BadAuthRequest("所选模型不可用")
	}
	intent := ModelRequestIntentFromTaskInput(normalized, "canvas_video", "")
	intent = resolveModelRequestIntent(logical.ProductSpec, intent, logical.Defaults)
	if intent.Inputs["video"] == 0 || !MatchCapability(logical.ProductSpec, intent).Matched {
		return false, nil
	}
	return len(s.eligibleLogicalRoutes(access, logical.Routes, intent, nil, logical.Model.PricePolicy == "channel")) > 0, nil
}

// Require the selected plugin's actual request builder to put a probe video on
// the wire. Capability declarations alone can overstate template support.
func (s *Service) channelRouteTransportsVideoReference(channelModel model.ChannelModel) bool {
	return s.channelRouteTransportsVideoReferenceForIntent(channelModel, ModelRequestIntent{
		Capability: "video",
		Inputs:     map[string]int{"video": 1},
	})
}

func (s *Service) channelRouteTransportsVideoReferenceForIntent(channelModel model.ChannelModel, intent ModelRequestIntent) bool {
	registry := s.protocolRegistry()
	release, err := selectModelRelease(registry, string(channelModel.Protocol), channelModel.ProtocolRelease)
	if err != nil || release.Registry == nil {
		return false
	}
	return protocolRegistryTransportsVideoReference(release.Registry, channelModel, intent)
}

func protocolRegistryTransportsVideoReference(registry *protocol.Registry, channelModel model.ChannelModel, intent ModelRequestIntent) bool {
	for _, kind := range []string{"video", "image", "audio"} {
		if intent.Inputs[kind] > 64 {
			return false
		}
	}
	adapter, ok := registry.Resolve(string(channelModel.Protocol))
	if !ok {
		return false
	}
	metadata := adapter.Metadata()
	for _, parameter := range metadata.Parameters {
		if strings.EqualFold(strings.TrimSpace(parameter.Name), "videos") && strings.EqualFold(strings.TrimSpace(parameter.Mapping), "unsupported") {
			return false
		}
	}
	// Mirror uploadProtocolMedia without issuing any upstream requests.
	var uploadKinds []string
	if uploader, ok := adapter.(protocol.MediaUploadAdapter); ok {
		uploadKinds = uploader.UploadKinds()
	}
	makeReferences := func(kind string, count int) []protocol.MediaReference {
		count = max(count, 0)
		mimeType, extension := "video/mp4", ".mp4"
		switch kind {
		case "image":
			mimeType, extension = "image/png", ".png"
		case "audio":
			mimeType, extension = "audio/mpeg", ".mp3"
		}
		refs := make([]protocol.MediaReference, 0, count)
		for i := range count {
			id := fmt.Sprintf("video-reference-transport-probe-%s-%02d", kind, i)
			ref := protocol.MediaReference{
				ID: id, URL: "https://probe.invalid/" + id + extension,
				Kind: kind, Role: "reference_" + kind, MIMEType: mimeType, Name: "reference" + extension, Order: i,
			}
			if slices.Contains(uploadKinds, kind) {
				ref.Metadata = map[string]any{protocol.MediaUploadIDKey: fmt.Sprintf("probe-upload-%s-%02d", kind, i+1)}
			}
			refs = append(refs, ref)
		}
		return refs
	}
	videos := makeReferences("video", max(intent.Inputs["video"], 1))
	images := makeReferences("image", intent.Inputs["image"])
	audios := makeReferences("audio", intent.Inputs["audio"])
	duration, _ := strconv.Atoi(strings.TrimSpace(stringValue(intent.Options["videoSeconds"])))
	if duration <= 0 {
		duration = 5
	}
	request := protocol.GenerationRequest{
		Capability:    protocol.CapabilityVideo,
		Model:         firstNonEmpty(strings.TrimSpace(channelModel.ProviderModelKey), strings.TrimSpace(channelModel.ModelKey)),
		Prompt:        "video reference transport probe",
		Operation:     intent.Operation,
		Duration:      duration,
		AspectRatio:   firstNonEmpty(stringValue(intent.Options["size"]), "16:9"),
		Resolution:    stringValue(intent.Options["vquality"]),
		Quality:       stringValue(intent.Options["quality"]),
		GenerateAudio: parseBool(stringValue(intent.Options["videoGenerateAudio"]), false),
		Watermark:     parseBool(stringValue(intent.Options["videoWatermark"]), false),
		Images:        images,
		Videos:        videos,
		Audios:        audios,
		Inputs:        append(append(append([]protocol.MediaReference{}, images...), videos...), audios...),
	}
	request.Output = protocol.OutputOptions{
		Duration: duration, AspectRatio: request.AspectRatio, Resolution: request.Resolution,
		Quality: request.Quality, GenerateAudio: request.GenerateAudio, Watermark: request.Watermark,
	}
	spec, err := adapter.BuildCreate(context.Background(), protocol.RequestContext{Request: request})
	if err != nil {
		return false
	}
	encoded, err := json.Marshal(spec)
	if err != nil {
		return false
	}
	wire := string(encoded)
	for _, ref := range videos {
		uploadID, _ := ref.Metadata[protocol.MediaUploadIDKey].(string)
		if !strings.Contains(wire, ref.URL) && !strings.Contains(wire, ref.ID) && (uploadID == "" || !strings.Contains(wire, uploadID)) {
			return false
		}
	}
	return true
}

func clearVideoSegmentReference(input map[string]any) {
	delete(input, "referenceVideos")
	delete(input, "referenceVideoStartMs")
	delete(input, "referenceVideoEndMs")
}

func applyVideoSegmentReference(input map[string]any, referenceID string, duration, start, end int64) {
	if referenceID != "" {
		clearVideoSegmentReference(input)
		ref := map[string]any{"storageKey": "resource:" + referenceID}
		if duration > 0 {
			ref["durationMs"] = videoReferenceDuration(start, end, duration)
		}
		input["referenceVideos"] = []any{ref}
		if end > start {
			input["referenceVideoStartMs"] = start
			input["referenceVideoEndMs"] = end
		}
	}
}

func (s *Service) videoReferenceSourceDuration(userID, referenceID string) (int64, error) {
	resource, err := s.repo.ResourceForUser(userID, referenceID)
	if err != nil || resource == nil {
		return 0, NotFound("参考视频资源不存在或无权访问")
	}
	info, err := s.probeStoredResourceMedia(context.Background(), resource)
	if err != nil || info.DurationMs <= 0 || info.Width <= 0 {
		return 0, BadAuthRequest("无法确认参考视频真实时长")
	}
	return info.DurationMs, nil
}

func videoReferenceDuration(start, end, duration int64) int64 {
	if end > start {
		return end - start
	}
	return duration
}

// Reference billing probes the stored file, not the requested time window.
// Never fall back to the complete source if a cut fails.
func (s *Service) prepareCommerceDispatch(ctx context.Context, item *repository.CommercePendingItem) (CreateTaskRequest, error) {
	request, err := s.buildCommerceDispatchTaskRequest(item)
	if err != nil || item.Kind != repository.CommercePendingVideoSegment || item.ReferenceResourceID == "" || item.EndMs <= item.StartMs || request.Input["referenceVideos"] == nil {
		return request, err
	}
	start := item.StartMs
	duration := videoReferenceDuration(start, item.EndMs, item.DurationMs)
	if start < 0 || duration <= 0 || duration > VideoReplicationMaxDurationMs || start > VideoReplicationMaxDurationMs-duration {
		return CreateTaskRequest{}, BadAuthRequest("参考片段时间窗无效")
	}
	ctx, cancel := context.WithTimeout(ctx, VideoReplicationMergeTimeout)
	defer cancel()
	dir, err := os.MkdirTemp("", "caelum-vr-reference-*")
	if err != nil {
		return CreateTaskRequest{}, err
	}
	defer os.RemoveAll(dir)
	src := filepath.Join(dir, "source.mp4")
	if err := s.downloadResourceToLocalFile(item.UserID, item.ReferenceResourceID, src); err != nil {
		return CreateTaskRequest{}, err
	}
	info, err := probeMediaFile(ctx, src)
	if err != nil || info.Width <= 0 || info.DurationMs < start+duration {
		return CreateTaskRequest{}, BadAuthRequest("无法确认参考片段时长或时间窗超出源视频")
	}
	if start == 0 && duration == info.DurationMs {
		return request, nil
	}
	out := filepath.Join(dir, "segment.mp4")
	bin := firstNonEmpty(strings.TrimSpace(os.Getenv("CANVAS_FFMPEG_PATH")), "ffmpeg")
	cmd := exec.CommandContext(ctx, bin, "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "file", "-ss", fmt.Sprintf("%dms", start), "-i", src, "-t", fmt.Sprintf("%dms", duration), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", out)
	if err := cmd.Run(); err != nil {
		return CreateTaskRequest{}, fmt.Errorf("参考视频裁切失败：%w", err)
	}
	cut, err := probeMediaFile(ctx, out)
	if err != nil || cut.Width <= 0 || cut.DurationMs <= 0 || cut.DurationMs > duration || duration-cut.DurationMs > 100 {
		return CreateTaskRequest{}, BadAuthRequest("裁切结果与参考时间窗不符")
	}
	resource, err := s.uploadLocalMP4Resource(ctx, item.UserID, out, "replication-reference.mp4")
	if err != nil {
		return CreateTaskRequest{}, err
	}
	request.Input["referenceVideos"] = []any{map[string]any{"storageKey": "resource:" + resource.ID, "durationMs": duration}}
	return request, nil
}
