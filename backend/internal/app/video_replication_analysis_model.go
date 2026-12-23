package app

import (
	"context"
	"encoding/base64"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func (s *Service) runVideoReplicationAnalysisModel(ctx context.Context, userID, requestedModel, system, prompt string, images []string, out any) error {
	if s.videoReplicationAnalysisRunner != nil {
		return s.videoReplicationAnalysisRunner(ctx, userID, requestedModel, system, prompt, images, out)
	}
	settings := s.loadVideoAgentSettings()
	modelID := strings.TrimSpace(requestedModel)
	if modelID == "" {
		modelID = strings.TrimSpace(settings.AnalysisLogicalModelID)
	}
	cfg := ecommerceConfig()
	if modelID != "" {
		ref := EcommerceAgentModelRef{LogicalModelID: modelID}
		resolved, err := s.ecommerceConfiguredTextFor(userID, cfg, ref, "视频分析")
		if err != nil {
			return err
		}
		cfg = resolved
	} else {
		setting, err := s.EcommerceAgentSetting()
		if err == nil && (setting.LogicalModelID != "" || setting.ChannelModelID != "") {
			resolved, resolveErr := s.ecommerceConfiguredTextFor(userID, cfg, setting.planningRef(), "视频分析")
			if resolveErr != nil {
				return resolveErr
			}
			cfg = resolved
		} else {
			resolved, resolveErr := s.ecommerceConfiguredText(userID, cfg)
			if resolveErr != nil {
				return resolveErr
			}
			cfg = resolved
		}
	}
	return s.ecommerceChatJSON(ctx, cfg, "video-replication-analysis", system, prompt, images, out)
}

func (s *Service) videoReplicationAnalysisFrames(ctx context.Context, userID, resourceID string) ([]string, error) {
	if strings.TrimSpace(resourceID) == "" {
		return nil, nil
	}
	ffmpeg, err := exec.LookPath(firstNonEmpty(strings.TrimSpace(os.Getenv("CANVAS_FFMPEG_PATH")), "ffmpeg"))
	if err != nil {
		return nil, fmt.Errorf("分析参考视频需要 ffmpeg 抽帧：%w", err)
	}
	dir, err := os.MkdirTemp("", "caelum-vr-analysis-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	videoPath := filepath.Join(dir, "reference.mp4")
	if err := s.downloadResourceToLocalFile(userID, resourceID, videoPath); err != nil {
		return nil, err
	}
	pattern := filepath.Join(dir, "frame-%02d.jpg")
	cmd := exec.CommandContext(ctx, ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", videoPath, "-vf", "fps=1/5,scale=960:-1", "-frames:v", "6", "-q:v", "4", pattern)
	if output, err := cmd.CombinedOutput(); err != nil {
		return nil, fmt.Errorf("参考视频抽帧失败：%s", strings.TrimSpace(string(output)))
	}
	paths, err := filepath.Glob(filepath.Join(dir, "frame-*.jpg"))
	if err != nil {
		return nil, err
	}
	images := make([]string, 0, len(paths))
	for _, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		images = append(images, "data:image/jpeg;base64,"+base64.StdEncoding.EncodeToString(data))
	}
	if len(images) == 0 {
		return nil, fmt.Errorf("参考视频未能抽取出可供分析的画面")
	}
	return images, nil
}
