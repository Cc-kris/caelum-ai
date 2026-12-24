package app

import (
	"context"
	"encoding/base64"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

func videoReplicationAnalysisConfig() ecommerceProviderConfig {
	cfg := ecommerceConfig()
	if strings.TrimSpace(os.Getenv("TEXT_TIMEOUT_MS")) == "" {
		cfg.TextTimeout = max(cfg.TextTimeout, 180*time.Second)
	}
	return cfg
}

func (s *Service) runVideoReplicationAnalysisModel(ctx context.Context, userID, requestedModel, system, prompt string, images []string, out any) error {
	if len(images) == 0 {
		return fmt.Errorf("缺少分析参考画面")
	}
	if s.videoReplicationAnalysisRunner != nil {
		return s.videoReplicationAnalysisRunner(ctx, userID, requestedModel, system, prompt, images, out)
	}
	settings := s.loadVideoAgentSettings()
	modelID := strings.TrimSpace(requestedModel)
	if modelID == "" {
		modelID = strings.TrimSpace(settings.AnalysisLogicalModelID)
	}
	cfg := videoReplicationAnalysisConfig()
	if modelID != "" {
		ref := EcommerceAgentModelRef{LogicalModelID: modelID}
		resolved, err := s.ecommerceConfiguredTextFor(userID, cfg, ref, "视频分析")
		if err != nil {
			return err
		}
		cfg = resolved
	} else {
		setting, err := s.EcommerceAgentSetting()
		if err != nil {
			return err
		}
		ref := setting.visionRef()
		if ref.LogicalModelID != "" || ref.ChannelModelID != "" {
			resolved, resolveErr := s.ecommerceConfiguredTextFor(userID, cfg, ref, "视频分析")
			if resolveErr != nil {
				return resolveErr
			}
			cfg = resolved
		} else {
			if cfg.Mode != "live" || (strings.TrimSpace(cfg.TextKey) == "" && cfg.TextProvider == nil) || strings.TrimSpace(os.Getenv("TEXT_MODEL")) == "" {
				return fmt.Errorf("未配置可用的视频分析模型")
			}
			if err := cfg.validate(); err != nil {
				return err
			}
		}
	}
	return s.ecommerceChatJSON(ctx, cfg, "video-replication-analysis", system, prompt, images, out)
}

func (s *Service) videoReplicationAnalysisFrames(ctx context.Context, userID, resourceID string, durationMs int64) ([]string, error) {
	if strings.TrimSpace(resourceID) == "" || durationMs <= 0 {
		return nil, fmt.Errorf("缺少有效参考视频")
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
	info, err := probeMediaFile(ctx, videoPath)
	if err != nil || info.DurationMs != durationMs || info.Width <= 0 {
		return nil, fmt.Errorf("参考视频真实时长与项目不一致，请重新选择")
	}
	// Seek to the middle of each sixth so the final sample covers the source tail.
	for i := 0; i < 6; i++ {
		at := float64(durationMs) * float64(2*i+1) / 12000
		path := filepath.Join(dir, fmt.Sprintf("frame-%02d.jpg", i))
		cmd := exec.CommandContext(ctx, ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "file", "-ss", fmt.Sprintf("%.6f", at), "-i", videoPath, "-vf", "scale=960:-1", "-frames:v", "1", "-q:v", "4", path)
		if err := cmd.Run(); err != nil {
			return nil, fmt.Errorf("参考视频抽帧失败：%w", err)
		}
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
