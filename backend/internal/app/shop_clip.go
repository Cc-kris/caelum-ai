package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"
	"yingce/backend/internal/cliprender"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const (
	ReasonWhisperNotConfigured ErrorReason = "WHISPER_NOT_CONFIGURED"
	ReasonWhisperUpstreamError ErrorReason = "WHISPER_UPSTREAM_ERROR"

	shopClipWorkerPollInterval = 1 * time.Second
	shopClipLeaseDuration      = 10 * time.Second
	shopClipLeaseRenewInterval = 2 * time.Second
	shopClipWhisperTimeout     = 60 * time.Second
	shopClipDefaultPageSize    = 20
	shopClipMaxPageSize        = 100
	shopClipMaxTitleRunes      = 200
)

type ShopClipResourceInput struct {
	ResourceID  string `json:"resourceId"`
	Kind        string `json:"kind,omitempty"`
	SortOrder   int    `json:"sortOrder,omitempty"`
	TrimStartMs int64  `json:"trimStartMs,omitempty"`
	TrimEndMs   int64  `json:"trimEndMs,omitempty"`
	DurationMs  int64  `json:"durationMs,omitempty"`
	CaptionText string `json:"captionText,omitempty"`
	ParamsJSON  string `json:"paramsJson,omitempty"`
}

type ShopClipProjectInput struct {
	Title         string                  `json:"title"`
	BgmResourceID *string                 `json:"bgmResourceId,omitempty"`
	ClearBgm      bool                    `json:"clearBgm,omitempty"`
	SubtitlesJSON string                  `json:"subtitlesJson,omitempty"`
	ConfigJSON    string                  `json:"configJson,omitempty"`
	Resources     []ShopClipResourceInput `json:"resources"`
}

func shopClipBgmInput(resourceID *string, clear bool) string {
	if clear || resourceID == nil {
		return ""
	}
	return strings.TrimSpace(*resourceID)
}

func shopClipBgmWasCleared(resourceID *string, clear bool) bool {
	return clear || (resourceID != nil && strings.TrimSpace(*resourceID) == "")
}

func clearShopClipConfigBgm(raw string) string {
	var config map[string]json.RawMessage
	if json.Unmarshal([]byte(strings.TrimSpace(raw)), &config) != nil || config == nil {
		return strings.TrimSpace(raw)
	}
	delete(config, "bgmResourceId")
	cleaned, err := json.Marshal(config)
	if err != nil {
		return strings.TrimSpace(raw)
	}
	return string(cleaned)
}

func isWhisperNoAudioStreamError(err error) bool {
	if err == nil {
		return false
	}
	detail := strings.ToLower(err.Error())
	for _, marker := range []string{
		"does not contain any stream",
		"matches no streams",
		"does not contain an audio stream",
		"no audio stream",
	} {
		if strings.Contains(detail, marker) {
			return true
		}
	}
	return false
}

type ShopClipProjectDetail struct {
	Project       model.ShopClipProject    `json:"project"`
	Resources     []model.ShopClipResource `json:"resources"`
	LatestAttempt *model.ShopClipAttempt   `json:"latestAttempt,omitempty"`
}

type ShopClipProjectListResult struct {
	Items    []model.ShopClipProject `json:"items"`
	Total    int64                   `json:"total"`
	Page     int                     `json:"page"`
	PageSize int                     `json:"pageSize"`
}

type ShopClipTranscribeRequest struct {
	ResourceID string `json:"resourceId,omitempty"`
	Language   string `json:"language,omitempty"`
}

type ShopClipTranscribeResult struct {
	Segments []timelineTranscriptionSegment `json:"segments"`
	SRT      string                         `json:"srt"`
	Language string                         `json:"language"`
}

type ShopClipRenderConfig struct {
	AspectMode          string                         `json:"aspectMode,omitempty"`
	Subtitles           []cliprender.SubtitleCue       `json:"subtitles,omitempty"`
	FlowerTexts         []cliprender.FlowerTextOverlay `json:"flowerTexts,omitempty"`
	VoiceVolume         *float64                       `json:"voiceVolume,omitempty"`
	BGMVolume           *float64                       `json:"bgmVolume,omitempty"`
	AIComplianceEnabled *bool                          `json:"aiComplianceEnabled,omitempty"`
	AIComplianceText    string                         `json:"aiComplianceText,omitempty"`
	BgmResourceID       *string                        `json:"bgmResourceId,omitempty"`
	ClearBgm            bool                           `json:"clearBgm,omitempty"`
}

type shopClipAttemptSnapshot struct {
	AspectMode          string                         `json:"aspectMode"`
	Subtitles           []cliprender.SubtitleCue       `json:"subtitles,omitempty"`
	FlowerTexts         []cliprender.FlowerTextOverlay `json:"flowerTexts,omitempty"`
	VoiceVolume         float64                        `json:"voiceVolume"`
	BGMVolume           float64                        `json:"bgmVolume"`
	AIComplianceEnabled bool                           `json:"aiComplianceEnabled"`
	AIComplianceText    string                         `json:"aiComplianceText,omitempty"`
	BgmResourceID       string                         `json:"bgmResourceId,omitempty"`
	Resources           []model.ShopClipResource       `json:"resources"`
}

func shopClipJobKey(attemptID string) string {
	return "shop-clip:" + strings.TrimSpace(attemptID)
}

func (s *Service) wakeShopClipWorker() {
	if s == nil {
		return
	}
	s.initCommerceServices()
	if s.commerce.draining.Load() {
		return
	}
	select {
	case s.commerce.clipWakeCh <- struct{}{}:
	default:
	}
}

func (s *Service) cancelShopClipJob(attemptID string) {
	if s == nil {
		return
	}
	key := shopClipJobKey(attemptID)
	s.commerce.mu.Lock()
	cancel := s.commerce.activeCancels[key]
	s.commerce.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func normalizeShopClipResources(userID, projectID string, inputs []ShopClipResourceInput) ([]model.ShopClipResource, int64, error) {
	if len(inputs) > cliprender.DouyinMaxClips {
		return nil, 0, BadAuthRequest(fmt.Sprintf("最多支持 %d 段视频拼接", cliprender.DouyinMaxClips))
	}
	now := time.Now().UTC()
	out := make([]model.ShopClipResource, 0, len(inputs))
	var totalMs int64
	for i, in := range inputs {
		resID := strings.TrimSpace(in.ResourceID)
		if resID == "" {
			return nil, 0, BadAuthRequest(fmt.Sprintf("第 %d 段缺少 resourceId", i+1))
		}
		if in.TrimStartMs < 0 {
			return nil, 0, BadAuthRequest(fmt.Sprintf("第 %d 段起始时间不能为负数", i+1))
		}
		if in.TrimEndMs > 0 && in.TrimEndMs < in.TrimStartMs {
			return nil, 0, BadAuthRequest(fmt.Sprintf("第 %d 段结束时间不能小于起始时间", i+1))
		}
		dur := in.DurationMs
		if dur <= 0 && in.TrimEndMs > in.TrimStartMs {
			dur = in.TrimEndMs - in.TrimStartMs
		}
		if dur < 0 {
			return nil, 0, BadAuthRequest(fmt.Sprintf("第 %d 段时长无效", i+1))
		}
		totalMs += dur
		sortOrder := in.SortOrder
		if sortOrder == 0 {
			sortOrder = i
		}
		kind := strings.TrimSpace(in.Kind)
		if kind == "" {
			kind = "video"
		}
		out = append(out, model.ShopClipResource{
			ID:          newID(),
			ProjectID:   projectID,
			UserID:      userID,
			ResourceID:  resID,
			Kind:        kind,
			SortOrder:   sortOrder,
			TrimStartMs: in.TrimStartMs,
			TrimEndMs:   in.TrimEndMs,
			DurationMs:  dur,
			CaptionText: strings.TrimSpace(in.CaptionText),
			ParamsJSON:  strings.TrimSpace(in.ParamsJSON),
			CreatedAt:   now,
			UpdatedAt:   now,
		})
	}
	if totalMs > cliprender.DouyinMaxTotalDurationMs {
		return nil, 0, BadAuthRequest(fmt.Sprintf("成片总时长不能超过 %d 秒", cliprender.DouyinMaxTotalDurationMs/1000))
	}
	return out, totalMs, nil
}

func (s *Service) ListShopClipProjects(userID string, page, pageSize int) (*ShopClipProjectListResult, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	if page < 1 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = shopClipDefaultPageSize
	}
	if pageSize > shopClipMaxPageSize {
		pageSize = shopClipMaxPageSize
	}
	items, total, err := s.repo.ListShopClipProjectsForUser(userID, page, pageSize)
	if err != nil {
		return nil, err
	}
	return &ShopClipProjectListResult{
		Items:    items,
		Total:    total,
		Page:     page,
		PageSize: pageSize,
	}, nil
}

func (s *Service) GetShopClipProject(userID, projectID string) (*ShopClipProjectDetail, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	project, err := s.repo.ShopClipProjectForUser(userID, strings.TrimSpace(projectID))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("成片工程不存在")
		}
		return nil, err
	}
	resources, err := s.repo.ShopClipResources(project.ID)
	if err != nil {
		return nil, err
	}
	latest, err := s.repo.LatestShopClipAttemptForProject(userID, project.ID)
	if err != nil {
		return nil, err
	}
	return &ShopClipProjectDetail{
		Project:       *project,
		Resources:     resources,
		LatestAttempt: latest,
	}, nil
}

func (s *Service) CreateShopClipProject(userID string, input ShopClipProjectInput) (*ShopClipProjectDetail, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	if err := s.RequireFeature(FeatureShopClip); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	title := strings.TrimSpace(input.Title)
	if title == "" {
		return nil, BadAuthRequest("请输入成片工程标题")
	}
	if utf8.RuneCountInString(title) > shopClipMaxTitleRunes {
		return nil, BadAuthRequest("成片工程标题不能超过 200 字符")
	}
	projectID := newID()
	resources, totalMs, err := normalizeShopClipResources(userID, projectID, input.Resources)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	project := &model.ShopClipProject{
		ID:              projectID,
		UserID:          userID,
		Title:           title,
		BgmResourceID:   shopClipBgmInput(input.BgmResourceID, input.ClearBgm),
		SubtitlesJSON:   strings.TrimSpace(input.SubtitlesJSON),
		ConfigJSON:      strings.TrimSpace(input.ConfigJSON),
		TotalDurationMs: totalMs,
		Status:          "draft",
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	if err := s.repo.CreateShopClipProject(project, resources); err != nil {
		return nil, err
	}
	return &ShopClipProjectDetail{
		Project:   *project,
		Resources: resources,
	}, nil
}

func (s *Service) UpdateShopClipProject(userID, projectID string, input ShopClipProjectInput) (*ShopClipProjectDetail, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	if err := s.RequireFeature(FeatureShopClip); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	projectID = strings.TrimSpace(projectID)
	now := time.Now().UTC()
	updates := map[string]any{"updated_at": now}
	if title := strings.TrimSpace(input.Title); title != "" {
		if utf8.RuneCountInString(title) > shopClipMaxTitleRunes {
			return nil, BadAuthRequest("成片工程标题不能超过 200 字符")
		}
		updates["title"] = title
	}
	if input.ClearBgm || input.BgmResourceID != nil {
		updates["bgm_resource_id"] = shopClipBgmInput(input.BgmResourceID, input.ClearBgm)
		if shopClipBgmWasCleared(input.BgmResourceID, input.ClearBgm) {
			configJSON := input.ConfigJSON
			if strings.TrimSpace(configJSON) == "" {
				project, err := s.repo.ShopClipProjectForUser(userID, projectID)
				if err != nil {
					if errors.Is(err, gorm.ErrRecordNotFound) {
						return nil, NotFound("成片工程不存在")
					}
					return nil, err
				}
				configJSON = project.ConfigJSON
			}
			updates["config_json"] = clearShopClipConfigBgm(configJSON)
		}
	}
	if input.SubtitlesJSON != "" {
		updates["subtitles_json"] = strings.TrimSpace(input.SubtitlesJSON)
	}
	if input.ConfigJSON != "" && !shopClipBgmWasCleared(input.BgmResourceID, input.ClearBgm) {
		updates["config_json"] = strings.TrimSpace(input.ConfigJSON)
	}
	replaceResources := input.Resources != nil
	var resources []model.ShopClipResource
	if replaceResources {
		var totalMs int64
		var err error
		resources, totalMs, err = normalizeShopClipResources(userID, projectID, input.Resources)
		if err != nil {
			return nil, err
		}
		updates["total_duration_ms"] = totalMs
	}
	updated, err := s.repo.UpdateShopClipProjectForUser(userID, projectID, updates, replaceResources, resources)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("成片工程不存在")
		}
		return nil, err
	}
	if !replaceResources {
		resources, err = s.repo.ShopClipResources(projectID)
		if err != nil {
			return nil, err
		}
	}
	latest, _ := s.repo.LatestShopClipAttemptForProject(userID, projectID)
	return &ShopClipProjectDetail{
		Project:       *updated,
		Resources:     resources,
		LatestAttempt: latest,
	}, nil
}

func (s *Service) DeleteShopClipProject(userID, projectID string) error {
	if s == nil || s.repo == nil {
		return BadAuthRequest("服务未初始化")
	}
	if err := s.RequireFeature(FeatureShopClip); err != nil {
		return err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return Unauthorized("请先登录")
	}
	err := s.repo.DeleteShopClipProjectForUser(userID, strings.TrimSpace(projectID))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("成片工程不存在")
	}
	return err
}

// TranscribeShopClip extracts audio and calls CANVAS_WHISPER_BASE_URL.
// Returns 503 WHISPER_NOT_CONFIGURED when unconfigured and 502 WHISPER_UPSTREAM_ERROR
// on upstream timeout/5xx so the frontend can offer manual subtitle paste fallback.
func (s *Service) TranscribeShopClip(ctx context.Context, userID, projectID string, req ShopClipTranscribeRequest) (*ShopClipTranscribeResult, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	if err := s.RequireFeature(FeatureShopClip); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	project, err := s.repo.ShopClipProjectForUser(userID, strings.TrimSpace(projectID))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("成片工程不存在")
		}
		return nil, err
	}

	baseURL := strings.TrimSpace(os.Getenv(whisperLangEnv))
	if baseURL == "" {
		return nil, &AppError{
			Status:  http.StatusServiceUnavailable,
			Code:    CodeUnavailable,
			Reason:  ReasonWhisperNotConfigured,
			Message: "语音转写服务未配置（CANVAS_WHISPER_BASE_URL），请手动粘贴字幕继续渲染",
		}
	}

	resourceIDs := make([]string, 0, 1)
	resourceDurations := make(map[string]int64)
	if targetResID := strings.TrimSpace(req.ResourceID); targetResID != "" {
		resourceIDs = append(resourceIDs, targetResID)
	} else {
		resources, err := s.repo.ShopClipResources(project.ID)
		if err != nil {
			return nil, err
		}
		for _, clipResource := range resources {
			kind := strings.ToLower(strings.TrimSpace(clipResource.Kind))
			if kind == "video" || kind == "audio" {
				resourceID := strings.TrimSpace(clipResource.ResourceID)
				resourceIDs = append(resourceIDs, resourceID)
				durationMs := clipResource.DurationMs
				if durationMs <= 0 && clipResource.TrimEndMs > clipResource.TrimStartMs {
					durationMs = clipResource.TrimEndMs - clipResource.TrimStartMs
				}
				resourceDurations[resourceID] = durationMs
			}
		}
		if len(resourceIDs) == 0 {
			return nil, BadAuthRequest("请先添加至少一段视频或音频素材")
		}
	}

	if ctx == nil {
		ctx = context.Background()
	}
	txCtx, cancel := context.WithTimeout(ctx, shopClipWhisperTimeout)
	defer cancel()

	client := &whisperClient{
		baseURL: strings.TrimRight(baseURL, "/"),
		http:    &http.Client{Timeout: shopClipWhisperTimeout},
	}
	var allSegments []timelineTranscriptionSegment
	var language string
	var offsetMs int64
	for resourceIndex, resourceID := range resourceIDs {
		resource, reader, err := s.OpenResource(userID, resourceID)
		if err != nil || reader == nil || resource == nil {
			return nil, NotFound("无法读取待转写媒体资源")
		}
		durationMs := resourceDurations[resourceID]
		if durationMs <= 0 {
			durationMs = resource.DurationMs
		}
		if !isTranscribableMime(resource.MimeType) {
			_ = reader.Close()
			if strings.TrimSpace(req.ResourceID) != "" {
				return nil, BadAuthRequest("仅支持音视频文件转写")
			}
			offsetMs += durationMs
			continue
		}

		var wavPath string
		var cleanup func()
		if _, lookErr := exec.LookPath("ffmpeg"); lookErr != nil && strings.HasPrefix(strings.ToLower(resource.MimeType), "audio/wav") {
			tmpDir, mkErr := os.MkdirTemp("", "caelum-clip-wav-*")
			if mkErr != nil {
				_ = reader.Close()
				return nil, mkErr
			}
			cleanup = func() { _ = os.RemoveAll(tmpDir) }
			wavPath = filepath.Join(tmpDir, "audio.wav")
			f, crErr := os.Create(wavPath)
			if crErr == nil {
				_, crErr = io.Copy(f, reader)
				if closeErr := f.Close(); crErr == nil {
					crErr = closeErr
				}
			}
			_ = reader.Close()
			if crErr != nil {
				cleanup()
				return nil, crErr
			}
		} else {
			wavPath, cleanup, err = prepareWhisperWav(txCtx, reader, resource.MimeType)
			_ = reader.Close()
			if err != nil {
				if isWhisperNoAudioStreamError(err) {
					offsetMs += durationMs
					continue
				}
				return nil, fmt.Errorf("第 %d 段素材音频预处理失败: %w", resourceIndex+1, err)
			}
		}
		segments, segmentLanguage, txErr := client.transcribe(txCtx, wavPath, req.Language)
		if cleanup != nil {
			cleanup()
		}
		if txErr != nil {
			if strings.Contains(txErr.Error(), "未识别出语音内容") {
				offsetMs += durationMs
				continue
			}
			return nil, &AppError{
				Status: http.StatusBadGateway, Code: CodeBadGateway, Reason: ReasonWhisperUpstreamError,
				Message: "语音转写服务暂不可用，请手动粘贴字幕继续渲染", Cause: txErr,
			}
		}
		if language == "" {
			language = segmentLanguage
		}
		for i := range segments {
			segments[i].StartMs += offsetMs
			segments[i].EndMs += offsetMs
		}
		allSegments = append(allSegments, segments...)
		if durationMs <= 0 {
			for _, segment := range segments {
				if segment.EndMs-offsetMs > durationMs {
					durationMs = segment.EndMs - offsetMs
				}
			}
		}
		if durationMs > 0 {
			offsetMs += durationMs
		}
	}
	if len(allSegments) == 0 {
		return nil, BadAuthRequest("所选素材未识别出语音内容")
	}

	return &ShopClipTranscribeResult{
		Segments: allSegments,
		SRT:      buildTimelineSRT(allSegments),
		Language: language,
	}, nil
}

func buildShopClipAttemptSnapshot(project *model.ShopClipProject, resources []model.ShopClipResource, req ShopClipRenderConfig) (shopClipAttemptSnapshot, error) {
	snap := shopClipAttemptSnapshot{
		AspectMode:          "crop",
		VoiceVolume:         1.0,
		BGMVolume:           0.35,
		AIComplianceEnabled: true,
		AIComplianceText:    cliprender.DefaultAIComplianceText,
		BgmResourceID:       strings.TrimSpace(project.BgmResourceID),
		Resources:           resources,
	}
	if raw := strings.TrimSpace(project.ConfigJSON); raw != "" {
		var saved ShopClipRenderConfig
		if err := json.Unmarshal([]byte(raw), &saved); err == nil {
			applyShopClipRenderConfig(&snap, saved)
		}
	}
	if strings.TrimSpace(project.BgmResourceID) == "" {
		snap.BgmResourceID = ""
	}
	if raw := strings.TrimSpace(project.SubtitlesJSON); raw != "" && len(snap.Subtitles) == 0 {
		var cues []cliprender.SubtitleCue
		if err := json.Unmarshal([]byte(raw), &cues); err == nil {
			snap.Subtitles = cues
		}
	}
	applyShopClipRenderConfig(&snap, req)
	return snap, nil
}

func applyShopClipRenderConfig(snap *shopClipAttemptSnapshot, cfg ShopClipRenderConfig) {
	if m := strings.TrimSpace(cfg.AspectMode); m != "" {
		snap.AspectMode = m
	}
	if cfg.Subtitles != nil {
		snap.Subtitles = cfg.Subtitles
	}
	if cfg.FlowerTexts != nil {
		snap.FlowerTexts = cfg.FlowerTexts
	}
	if cfg.VoiceVolume != nil {
		snap.VoiceVolume = *cfg.VoiceVolume
	}
	if cfg.BGMVolume != nil {
		snap.BGMVolume = *cfg.BGMVolume
	}
	if cfg.AIComplianceEnabled != nil {
		snap.AIComplianceEnabled = *cfg.AIComplianceEnabled
	}
	if strings.TrimSpace(cfg.AIComplianceText) != "" {
		snap.AIComplianceText = strings.TrimSpace(cfg.AIComplianceText)
	}
	if cfg.ClearBgm {
		snap.BgmResourceID = ""
	} else if cfg.BgmResourceID != nil {
		snap.BgmResourceID = strings.TrimSpace(*cfg.BgmResourceID)
	}
}

// RenderShopClip validates bounds (<=10 clips, <=180s), atomically locks a single
// active render attempt per project (returning 409 if busy), and wakes the worker.
func (s *Service) RenderShopClip(userID, projectID string, req ShopClipRenderConfig) (*model.ShopClipAttempt, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	if err := s.RequireFeature(FeatureShopClip); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	project, err := s.repo.ShopClipProjectForUser(userID, strings.TrimSpace(projectID))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("成片工程不存在")
		}
		return nil, err
	}
	if shopClipBgmWasCleared(req.BgmResourceID, req.ClearBgm) {
		project, err = s.repo.UpdateShopClipProjectForUser(userID, project.ID, map[string]any{
			"bgm_resource_id": "",
			"config_json":     clearShopClipConfigBgm(project.ConfigJSON),
			"updated_at":      time.Now().UTC(),
		}, false, nil)
		if err != nil {
			return nil, err
		}
	}
	resources, err := s.repo.ShopClipResources(project.ID)
	if err != nil {
		return nil, err
	}
	if len(resources) == 0 {
		return nil, BadAuthRequest("至少需要 1 段视频素材")
	}
	if len(resources) > cliprender.DouyinMaxClips {
		return nil, BadAuthRequest(fmt.Sprintf("最多支持 %d 段视频拼接", cliprender.DouyinMaxClips))
	}

	var totalMs int64
	specClips := make([]cliprender.ClipInput, len(resources))
	for i, res := range resources {
		dur := res.DurationMs
		if dur <= 0 && res.TrimEndMs > res.TrimStartMs {
			dur = res.TrimEndMs - res.TrimStartMs
		}
		if dur <= 0 {
			return nil, BadAuthRequest(fmt.Sprintf("第 %d 段视频时长必须大于 0", i+1))
		}
		totalMs += dur
		specClips[i] = cliprender.ClipInput{
			Path:       "placeholder.mp4",
			StartMs:    res.TrimStartMs,
			DurationMs: dur,
		}
	}
	if totalMs > cliprender.DouyinMaxTotalDurationMs {
		return nil, BadAuthRequest(fmt.Sprintf("成片总时长不能超过 %d 秒", cliprender.DouyinMaxTotalDurationMs/1000))
	}

	snap, err := buildShopClipAttemptSnapshot(project, resources, req)
	if err != nil {
		return nil, err
	}
	validateSpec := cliprender.ClipRenderSpec{
		Clips:               specClips,
		AspectMode:          snap.AspectMode,
		Subtitles:           snap.Subtitles,
		FlowerTexts:         snap.FlowerTexts,
		VoiceVolume:         snap.VoiceVolume,
		BGMVolume:           snap.BGMVolume,
		AIComplianceEnabled: snap.AIComplianceEnabled,
		AIComplianceText:    snap.AIComplianceText,
		OutputPath:          "out.mp4",
	}
	if _, err := cliprender.ValidateDouyinSpec(validateSpec); err != nil {
		return nil, BadAuthRequest(err.Error())
	}

	snapJSON, err := json.Marshal(snap)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	attempt := &model.ShopClipAttempt{
		ID:                 newID(),
		ProjectID:          project.ID,
		UserID:             userID,
		Status:             model.ShopClipAttemptStatusQueued,
		Progress:           0,
		ConfigSnapshotJSON: string(snapJSON),
		CreatedAt:          now,
		UpdatedAt:          now,
	}
	if err := s.repo.CreateShopClipAttemptIfIdle(attempt); err != nil {
		if errors.Is(err, repository.ErrShopClipAttemptBusy) {
			return nil, &AppError{
				Status:  http.StatusConflict,
				Code:    CodeConflict,
				Reason:  ReasonConflict,
				Message: "当前成片工程已有排队或渲染中的任务，请等待完成或取消后重试",
			}
		}
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("成片工程不存在")
		}
		return nil, err
	}
	s.wakeShopClipWorker()
	return attempt, nil
}

func (s *Service) GetShopClipAttempt(userID, projectID, attemptID string) (*model.ShopClipAttempt, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	attempt, err := s.repo.ShopClipAttemptForUser(userID, strings.TrimSpace(projectID), strings.TrimSpace(attemptID))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("渲染任务不存在")
		}
		return nil, err
	}
	return attempt, nil
}

// CancelShopClipAttempt cancels the attempt in DB and immediately cancels its
// tracked context so FFmpeg receives SIGKILL on its process group.
func (s *Service) CancelShopClipAttempt(userID, projectID, attemptID string) (*model.ShopClipAttempt, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	attemptID = strings.TrimSpace(attemptID)
	attempt, _, err := s.repo.CancelShopClipAttemptForUser(userID, strings.TrimSpace(projectID), attemptID, time.Now().UTC())
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("渲染任务不存在")
		}
		return nil, err
	}
	s.cancelShopClipJob(attemptID)
	return attempt, nil
}

// startShopClipWorker polls queued ShopClipAttempt rows and executes them through
// clipRenderSem + runTrackedCommerceProcess with 2-second lease renewals.
func (s *Service) startShopClipWorker(ctx context.Context) {
	if s == nil {
		return
	}
	s.initCommerceServices()
	_ = ctx
	s.runWorkerLoop(func(loopCtx context.Context) {
		ticker := time.NewTicker(shopClipWorkerPollInterval)
		defer ticker.Stop()
		recoveryStop := make(chan struct{})
		recoveryDone := make(chan struct{})
		go func() {
			defer close(recoveryDone)
			recoveryTicker := time.NewTicker(shopClipLeaseRenewInterval)
			defer recoveryTicker.Stop()
			for {
				select {
				case <-loopCtx.Done():
					return
				case <-recoveryStop:
					return
				case <-recoveryTicker.C:
					if _, err := s.repo.FailExpiredShopClipAttempts(time.Now().UTC()); err != nil {
						slog.Warn("shop clip expired lease recovery failed", "error", err)
					}
				}
			}
		}()
		defer func() {
			close(recoveryStop)
			<-recoveryDone
		}()
		for {
			if s.commerce.draining.Load() || s.IsDraining() {
				return
			}
			s.dispatchNextShopClipAttempts(loopCtx)
			select {
			case <-loopCtx.Done():
				return
			case <-s.commerce.clipWakeCh:
			case <-ticker.C:
			}
		}
	})
}

func (s *Service) dispatchNextShopClipAttempts(loopCtx context.Context) {
	if s == nil || s.repo == nil || s.commerce.draining.Load() || s.IsDraining() {
		return
	}
	owner := s.workerLeaseOwner("shop-clip")
	for {
		if loopCtx.Err() != nil || s.commerce.draining.Load() || s.IsDraining() {
			return
		}
		releaseSlot, err := s.acquireClipRenderSlot(loopCtx)
		if err != nil {
			return
		}
		attempt, err := s.repo.ClaimNextQueuedShopClipAttempt(owner, time.Now().UTC().Add(shopClipLeaseDuration))
		if err != nil {
			releaseSlot()
			slog.Warn("shop clip claim failed", "error", err)
			return
		}
		if attempt == nil {
			releaseSlot()
			return
		}
		att := *attempt
		go func() {
			defer releaseSlot()
			if runErr := s.runTrackedCommerceProcess(loopCtx, shopClipJobKey(att.ID), func(jobCtx context.Context) error {
				return s.executeShopClipAttempt(jobCtx, owner, &att)
			}); runErr != nil && !errors.Is(runErr, context.Canceled) {
				slog.Warn("shop clip attempt execution ended", "attemptId", att.ID, "error", runErr)
			}
		}()
	}
}

func (s *Service) workerLeaseOwner(prefix string) string {
	host, _ := os.Hostname()
	if host == "" {
		host = "local"
	}
	return fmt.Sprintf("%s:%s:%d", prefix, host, os.Getpid())
}

func (s *Service) executeShopClipAttempt(parentCtx context.Context, owner string, attempt *model.ShopClipAttempt) error {
	renderCtx, cancelRender := context.WithCancel(parentCtx)
	defer cancelRender()

	stopRenew := make(chan struct{})
	defer close(stopRenew)
	go func() {
		ticker := time.NewTicker(shopClipLeaseRenewInterval)
		defer ticker.Stop()
		for {
			select {
			case <-stopRenew:
				return
			case <-renderCtx.Done():
				return
			case <-ticker.C:
				ok, err := s.repo.RenewShopClipAttemptLease(attempt.ID, owner, time.Now().UTC().Add(shopClipLeaseDuration))
				if err != nil {
					slog.Warn("shop clip lease renew failed", "attemptId", attempt.ID, "error", err)
					continue
				}
				if !ok {
					cancelRender()
					return
				}
			}
		}
	}()

	var snap shopClipAttemptSnapshot
	if err := json.Unmarshal([]byte(attempt.ConfigSnapshotJSON), &snap); err != nil {
		_, _ = s.repo.FinishShopClipAttempt(attempt.ID, owner, model.ShopClipAttemptStatusFailed, "", "invalid_snapshot", "渲染配置快照损坏", time.Now().UTC())
		return err
	}

	tempRoot := strings.TrimSpace(s.commerce.tempDir)
	tmpDir, err := os.MkdirTemp(tempRoot, "caelum-clip-*")
	if err != nil {
		_, _ = s.repo.FinishShopClipAttempt(attempt.ID, owner, model.ShopClipAttemptStatusFailed, "", "temp_dir_error", "创建渲染临时目录失败", time.Now().UTC())
		return err
	}
	defer os.RemoveAll(tmpDir)

	specClips := make([]cliprender.ClipInput, 0, len(snap.Resources))
	for i, res := range snap.Resources {
		if renderCtx.Err() != nil {
			_, _ = s.repo.FinishShopClipAttempt(attempt.ID, owner, model.ShopClipAttemptStatusCanceled, "", "", "", time.Now().UTC())
			return renderCtx.Err()
		}
		localPath := filepath.Join(tmpDir, fmt.Sprintf("clip_%d.mp4", i))
		if err := s.downloadResourceToLocalFile(attempt.UserID, res.ResourceID, localPath); err != nil {
			_, _ = s.repo.FinishShopClipAttempt(attempt.ID, owner, model.ShopClipAttemptStatusFailed, "", "resource_read_error", "读取片段素材失败", time.Now().UTC())
			return err
		}
		hasAudio, _ := probeHasAudioStream(renderCtx, localPath)
		dur := res.DurationMs
		if dur <= 0 && res.TrimEndMs > res.TrimStartMs {
			dur = res.TrimEndMs - res.TrimStartMs
		}
		specClips = append(specClips, cliprender.ClipInput{
			Path:       localPath,
			StartMs:    res.TrimStartMs,
			DurationMs: dur,
			HasAudio:   hasAudio,
		})
	}

	bgmPath := ""
	if bgmID := strings.TrimSpace(snap.BgmResourceID); bgmID != "" {
		localBGM := filepath.Join(tmpDir, "bgm.audio")
		if err := s.downloadResourceToLocalFile(attempt.UserID, bgmID, localBGM); err != nil {
			_, _ = s.repo.FinishShopClipAttempt(attempt.ID, owner, model.ShopClipAttemptStatusFailed, "", "bgm_read_error", "读取背景音乐素材失败", time.Now().UTC())
			return err
		}
		bgmPath = localBGM
	}

	ffmpegBin := strings.TrimSpace(os.Getenv("CANVAS_FFMPEG_PATH"))
	if ffmpegBin == "" {
		ffmpegBin, err = exec.LookPath("ffmpeg")
	}
	if err != nil {
		_, _ = s.repo.FinishShopClipAttempt(attempt.ID, owner, model.ShopClipAttemptStatusFailed, "", "ffmpeg_unavailable", "未安装 ffmpeg，无法执行成片渲染", time.Now().UTC())
		return err
	}

	outputPath := filepath.Join(tmpDir, "douyin-output.mp4")
	spec := cliprender.ClipRenderSpec{
		Clips:               specClips,
		AspectMode:          snap.AspectMode,
		Subtitles:           snap.Subtitles,
		FlowerTexts:         snap.FlowerTexts,
		BGMPath:             bgmPath,
		VoiceVolume:         snap.VoiceVolume,
		BGMVolume:           snap.BGMVolume,
		AIComplianceEnabled: snap.AIComplianceEnabled,
		AIComplianceText:    snap.AIComplianceText,
		OutputPath:          outputPath,
	}

	renderErr := cliprender.RenderDouyinClip(renderCtx, ffmpegBin, spec, func(percent int) {
		_ = s.repo.UpdateShopClipAttemptProgress(attempt.ID, owner, percent)
	})
	if renderErr != nil {
		if errors.Is(renderErr, context.Canceled) || renderCtx.Err() != nil {
			_, _ = s.repo.FinishShopClipAttempt(attempt.ID, owner, model.ShopClipAttemptStatusCanceled, "", "", "", time.Now().UTC())
			return context.Canceled
		}
		_, _ = s.repo.FinishShopClipAttempt(attempt.ID, owner, model.ShopClipAttemptStatusFailed, "", "render_failed", renderErr.Error(), time.Now().UTC())
		return renderErr
	}

	outputRes, err := s.uploadLocalMP4Resource(renderCtx, attempt.UserID, outputPath, "douyin-clip.mp4")
	if err != nil {
		_, _ = s.repo.FinishShopClipAttempt(attempt.ID, owner, model.ShopClipAttemptStatusFailed, "", "upload_failed", "保存成片资源失败", time.Now().UTC())
		return err
	}
	_, err = s.repo.FinishShopClipAttempt(attempt.ID, owner, model.ShopClipAttemptStatusSucceeded, outputRes.ID, "", "", time.Now().UTC())
	return err
}
