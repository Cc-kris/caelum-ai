package app

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"yingce/backend/internal/repository"
)

func normalizeVideoSegmentParams(input, config map[string]any, duration int64) {
	seconds := strconv.Itoa(int((duration + 999) / 1000))
	input["durationMs"], input["videoSeconds"], config["videoSeconds"] = duration, seconds, seconds
	applyCommerceQuoteAliases("video", input, config)
	config["videoSeconds"] = seconds
	input["config"] = config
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
	if item.Kind != repository.CommercePendingVideoSegment || item.ReferenceResourceID == "" || item.EndMs <= item.StartMs {
		return s.buildCommerceDispatchTaskRequest(item)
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
		return s.buildCommerceDispatchTaskRequest(item)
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
	derived := *item
	derived.ReferenceResourceID = resource.ID
	return s.buildCommerceDispatchTaskRequest(&derived)
}
