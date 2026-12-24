package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"maps"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/videocompare"
	"yingce/backend/internal/videoparser"
)

const (
	VideoReplicationMaxDurationMs         int64 = 120_000
	VideoReplicationMaxSizeBytes          int64 = 500 << 20
	VideoReplicationMinSegments                 = 1
	VideoReplicationMaxSegments                 = 15
	VideoReplicationVoiceMinDurationMs    int64 = 5_000
	VideoReplicationVoiceMaxDurationMs    int64 = 30_000
	VideoReplicationVoiceMaxSizeBytes     int64 = 10 << 20
	VideoReplicationParserTimeout               = 30 * time.Second
	VideoReplicationAnalysisLeaseDuration       = 60 * time.Second
	VideoReplicationAnalysisRenewInterval       = 20 * time.Second
	VideoReplicationWorkerPollInterval          = 2 * time.Second
	VideoReplicationOCRTimeout                  = 30 * time.Second
	VideoReplicationMergeTimeout                = 3 * time.Minute
	videoReplicationMaxTitleRunes               = 200
)

// VideoReplicationParseLinkRequest is the body for POST /api/video-replication/parse-link.
type VideoReplicationParseLinkRequest struct {
	URL string `json:"url"`
}

// VideoReplicationParseLinkResult is returned after safely downloading and importing a link.
type VideoReplicationParseLinkResult struct {
	Platform   string          `json:"platform"`
	Title      string          `json:"title"`
	CoverURL   string          `json:"coverUrl,omitempty"`
	DurationMs int64           `json:"durationMs"`
	SizeBytes  int64           `json:"sizeBytes"`
	Resource   *model.Resource `json:"resource"`
}

// CreateVideoReplicationProjectRequest is the body for POST /api/video-replication/projects.
type CreateVideoReplicationProjectRequest struct {
	Title              string   `json:"title"`
	SourceType         string   `json:"sourceType,omitempty"`
	SourceURL          string   `json:"sourceUrl,omitempty"`
	DouyinItemID       string   `json:"douyinItemId,omitempty"`
	SourceResourceID   string   `json:"sourceResourceId,omitempty"`
	SourceDurationMs   int64    `json:"sourceDurationMs,omitempty"`
	SourceSizeBytes    int64    `json:"sourceSizeBytes,omitempty"`
	ProductName        string   `json:"productName,omitempty"`
	ProductResourceIDs []string `json:"productResourceIds,omitempty"`
	PackageText        string   `json:"packageText,omitempty"`
	BriefJSON          string   `json:"briefJson,omitempty"`
}

// UpdateVideoReplicationProjectRequest is the body for PATCH /api/video-replication/projects/:id.
type UpdateVideoReplicationProjectRequest struct {
	Title              *string  `json:"title,omitempty"`
	ProductName        *string  `json:"productName,omitempty"`
	ProductResourceIDs []string `json:"productResourceIds,omitempty"`
	PackageText        *string  `json:"packageText,omitempty"`
	BriefJSON          *string  `json:"briefJson,omitempty"`
	SourceResourceID   *string  `json:"sourceResourceId,omitempty"`
	SourceURL          *string  `json:"sourceUrl,omitempty"`
	SourceType         *string  `json:"sourceType,omitempty"`
	DurationMs         *int64   `json:"durationMs,omitempty"`
	FileSize           *int64   `json:"fileSize,omitempty"`
	SourceDurationMs   *int64   `json:"sourceDurationMs,omitempty"`
	SourceSizeBytes    *int64   `json:"sourceSizeBytes,omitempty"`
	PackageVerified    *bool    `json:"packageVerified,omitempty"`
}

// VideoReplicationProjectListResult is returned by GET /api/video-replication/projects.
type VideoReplicationProjectListResult struct {
	Items []model.VideoReplicationProject `json:"items"`
	Total int64                           `json:"total"`
}

// VideoReplicationProjectDetail is returned by GET /api/video-replication/projects/:id.
type VideoReplicationProjectDetail struct {
	Project  model.VideoReplicationProject    `json:"project"`
	Analyses []model.VideoReplicationAnalysis `json:"analyses"`
	Runs     []model.VideoReplicationRun      `json:"runs"`
}

// StartVideoReplicationAnalysisRequest is the body for POST /api/video-replication/projects/:id/analyze.
type StartVideoReplicationAnalysisRequest struct {
	ModelID string `json:"modelId,omitempty"`
	Prompt  string `json:"prompt,omitempty"`
}

// OCRVideoReplicationPackageRequest is the body for POST /api/video-replication/projects/:id/ocr-package.
type OCRVideoReplicationPackageRequest struct {
	ResourceID string `json:"resourceId"`
	Save       bool   `json:"save,omitempty"`
}

// VideoReplicationOCRResult is returned by POST /api/video-replication/projects/:id/ocr-package.
type VideoReplicationOCRResult struct {
	OCRAvailable bool   `json:"ocrAvailable"`
	Text         string `json:"text"`
	Message      string `json:"message,omitempty"`
}

// VideoReplicationSegmentInput defines one segment in a run quote or creation request.
type VideoReplicationSegmentInput struct {
	SegmentIndex        int            `json:"segmentIndex"`
	Prompt              string         `json:"prompt"`
	ScriptText          string         `json:"scriptText,omitempty"`
	StartMs             int64          `json:"startMs,omitempty"`
	EndMs               int64          `json:"endMs,omitempty"`
	DurationMs          int64          `json:"durationMs,omitempty"`
	ReferenceResourceID string         `json:"referenceResourceId,omitempty"`
	ProductResourceID   string         `json:"productResourceId,omitempty"`
	PadProductImage     bool           `json:"padProductImage,omitempty"`
	AudioResourceID     string         `json:"audioResourceId,omitempty"`
	VideoModelID        string         `json:"videoModelId,omitempty"`
	Params              map[string]any `json:"params,omitempty"`
}

// VideoReplicationRunQuoteRequest is the body for POST /api/video-replication/projects/:id/runs/quote.
type VideoReplicationRunQuoteRequest struct {
	VideoModelID string                         `json:"videoModelId"`
	VoiceID      string                         `json:"voiceId,omitempty"`
	Segments     []VideoReplicationSegmentInput `json:"segments"`
}

// CreateVideoReplicationRunRequest is the body for POST /api/video-replication/projects/:id/runs.
type CreateVideoReplicationRunRequest struct {
	QuotedTotalMicrocredits int64                          `json:"quotedTotalMicrocredits,omitempty"`
	IdempotencyKey          string                         `json:"idempotencyKey,omitempty"`
	VoiceID                 string                         `json:"voiceId,omitempty"`
	VideoModelID            string                         `json:"videoModelId"`
	Segments                []VideoReplicationSegmentInput `json:"segments"`
	Config                  map[string]any                 `json:"config,omitempty"`
}

// RegenerateSegmentRequest is the body for POST /api/video-replication/runs/:runId/segments/:segIdx/regenerate.
type RegenerateSegmentRequest struct {
	Prompt              string         `json:"prompt,omitempty"`
	ScriptText          string         `json:"scriptText,omitempty"`
	VideoModelID        string         `json:"videoModelId,omitempty"`
	DurationMs          int64          `json:"durationMs,omitempty"`
	ReferenceResourceID string         `json:"referenceResourceId,omitempty"`
	ProductResourceID   string         `json:"productResourceId,omitempty"`
	PadProductImage     bool           `json:"padProductImage,omitempty"`
	Params              map[string]any `json:"params,omitempty"`
}

// ActivateSegmentRequest is the body for PUT /api/video-replication/runs/:runId/segments/:segIdx/activate.
type ActivateSegmentRequest struct {
	Version int `json:"version"`
}

// MergeVideoReplicationRunRequest is the body for POST /api/video-replication/runs/:runId/merge.
type MergeVideoReplicationRunRequest struct {
	Layout     string `json:"layout,omitempty"` // side_by_side | top_bottom
	LeftLabel  string `json:"leftLabel,omitempty"`
	RightLabel string `json:"rightLabel,omitempty"`
}

// VideoReplicationRunDetail wraps a run and its segments.
type VideoReplicationRunDetail struct {
	Run              model.VideoReplicationRun       `json:"run"`
	Segments         []model.VideoReplicationSegment `json:"segments"`
	Quote            *CommerceQuoteResult            `json:"quote,omitempty"`
	Reused           bool                            `json:"reused,omitempty"`
	MergeStatus      string                          `json:"mergeStatus,omitempty"`
	ComparisonStatus string                          `json:"comparisonStatus,omitempty"`
	ComparisonError  string                          `json:"comparisonError,omitempty"`
}

// VideoReplicationCancelResult reports cancellation and refund counts.
type VideoReplicationCancelResult struct {
	Run                     model.VideoReplicationRun       `json:"run"`
	Segments                []model.VideoReplicationSegment `json:"segments"`
	CanceledPendingCount    int64                           `json:"canceledPendingCount"`
	CanceledDispatchedCount int                             `json:"canceledDispatchedCount"`
	VideoAgentCancelReceipt
}

// CreateVideoReplicationVoiceRequest is the body for POST /api/video-replication/voices.
type CreateVideoReplicationVoiceRequest struct {
	Name             string `json:"name"`
	Provider         string `json:"provider,omitempty"`
	ProviderVoiceID  string `json:"providerVoiceId,omitempty"`
	SampleResourceID string `json:"sampleResourceId"`
	DurationMs       int64  `json:"durationMs,omitempty"`
	SizeBytes        int64  `json:"sizeBytes,omitempty"`
	ConsentConfirmed bool   `json:"consentConfirmed"`
	MetadataJSON     string `json:"metadataJson,omitempty"`
}

// --- In-process SSE wakeup hub backed by DB video_replication_run_events ---

type vrEventHub struct {
	mu   sync.RWMutex
	subs map[string]map[chan struct{}]struct{}
}

func (h *vrEventHub) subscribe(runID string) (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	h.mu.Lock()
	if h.subs == nil {
		h.subs = make(map[string]map[chan struct{}]struct{})
	}
	set := h.subs[runID]
	if set == nil {
		set = make(map[chan struct{}]struct{})
		h.subs[runID] = set
	}
	set[ch] = struct{}{}
	h.mu.Unlock()
	return ch, func() {
		h.mu.Lock()
		if set := h.subs[runID]; set != nil {
			delete(set, ch)
			if len(set) == 0 {
				delete(h.subs, runID)
			}
		}
		h.mu.Unlock()
	}
}

func (h *vrEventHub) notify(runID string) {
	h.mu.RLock()
	set := h.subs[runID]
	for ch := range set {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
	h.mu.RUnlock()
}

// SubscribeVideoReplicationRunEvents registers a wakeup signal for SSE streaming.
func (s *Service) SubscribeVideoReplicationRunEvents(runID string) (<-chan struct{}, func()) {
	return s.commerce.vrEvents.subscribe(runID)
}

// AppendVideoReplicationEvent persists a strictly monotonic event row and notifies SSE listeners.
func (s *Service) AppendVideoReplicationEvent(runID, userID, eventType string, segIdx *int, payload any) (*model.VideoReplicationRunEvent, error) {
	payloadJSON := "{}"
	if payload != nil {
		if raw, err := json.Marshal(payload); err == nil {
			payloadJSON = string(raw)
		}
	}
	ev := &model.VideoReplicationRunEvent{
		RunID:        runID,
		UserID:       userID,
		EventType:    eventType,
		SegmentIndex: segIdx,
		PayloadJSON:  payloadJSON,
		CreatedAt:    time.Now().UTC(),
	}
	if err := s.repo.AppendVideoReplicationRunEvent(ev); err != nil {
		return nil, err
	}
	s.commerce.vrEvents.notify(runID)
	return ev, nil
}

// VideoReplicationRunEventsAfter enforces ownership and returns events with id > afterID.
func (s *Service) VideoReplicationRunEventsAfter(userID, runID string, afterID uint64, limit int) (*model.VideoReplicationRun, []model.VideoReplicationRunEvent, error) {
	run, err := s.repo.VideoReplicationRunForUser(strings.TrimSpace(userID), strings.TrimSpace(runID))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil, NotFound("复刻任务不存在")
		}
		return nil, nil, err
	}
	events, err := s.repo.ListVideoReplicationRunEventsAfter(run.ID, afterID, limit)
	if err != nil {
		return nil, nil, err
	}
	return run, events, nil
}

// --- Background Worker (hooked in commerce_runtime.go) ---

func (s *Service) startVideoReplicationWorker(ctx context.Context) {
	if s == nil {
		return
	}
	s.initCommerceServices()
	_ = ctx
	s.runWorkerLoop(func(loopCtx context.Context) {
		ticker := time.NewTicker(VideoReplicationWorkerPollInterval)
		defer ticker.Stop()
		for {
			if s.commerce.draining.Load() || s.IsDraining() {
				return
			}
			s.reconcileActiveVideoReplicationRuns()
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
			}
		}
	})
}

func (s *Service) reconcileActiveVideoReplicationRuns() {
	if s == nil || s.repo == nil {
		return
	}
	ids, err := s.repo.ActiveVideoReplicationRunIDs(50)
	if err != nil || len(ids) == 0 {
		return
	}
	for _, runID := range ids {
		run, err := s.repo.VideoReplicationRunByID(runID)
		if err != nil || run == nil {
			continue
		}
		_, _, _ = s.syncVideoReplicationRunStatus(run.UserID, run.ID)
	}
}

// --- 3:1 Lossless Padding Helper ---

// PadImageToThreeToOne losslessly pads a PNG/JPEG image onto a pure-white 3:1
// aspect-ratio canvas without cropping, shrinking, or distorting the original product.
func PadImageToThreeToOne(data []byte) ([]byte, int, int, error) {
	if len(data) == 0 {
		return nil, 0, 0, BadAuthRequest("图片内容为空")
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, 0, 0, BadAuthRequest("无法解码商品参考图，仅支持 PNG/JPEG")
	}
	bounds := src.Bounds()
	w := bounds.Dx()
	h := bounds.Dy()
	if w <= 0 || h <= 0 {
		return nil, 0, 0, BadAuthRequest("图片尺寸无效")
	}
	targetW, targetH := w, h
	if w < h*3 {
		targetW = h * 3
	} else if w > h*3 {
		targetH = (w + 2) / 3
		targetW = targetH * 3
	}
	canvas := image.NewRGBA(image.Rect(0, 0, targetW, targetH))
	draw.Draw(canvas, canvas.Bounds(), &image.Uniform{C: color.White}, image.Point{}, draw.Src)
	offsetX := (targetW - w) / 2
	offsetY := (targetH - h) / 2
	dstRect := image.Rect(offsetX, offsetY, offsetX+w, offsetY+h)
	draw.Draw(canvas, dstRect, src, bounds.Min, draw.Over)

	var out bytes.Buffer
	if err := png.Encode(&out, canvas); err != nil {
		return nil, 0, 0, fmt.Errorf("编码 3:1 补白图失败：%w", err)
	}
	return out.Bytes(), targetW, targetH, nil
}

// PadVideoReplicationImageResource reads an owned image resource, losslessly pads
// it to 3:1 when needed, persists the result as a new Resource, and returns its ID.
func (s *Service) PadVideoReplicationImageResource(userID, resourceID string) (string, error) {
	resource, body, err := s.OpenResource(userID, resourceID)
	if err != nil {
		return "", err
	}
	defer body.Close()
	raw, err := io.ReadAll(io.LimitReader(body, 25<<20))
	if err != nil {
		return "", err
	}
	padded, w, h, err := PadImageToThreeToOne(raw)
	if err != nil {
		return "", err
	}
	if resource != nil && resource.Width == w && resource.Height == h && math.Abs(float64(w)/float64(h)-3.0) < 0.01 {
		return resource.ID, nil
	}
	saved, err := s.UploadResourceFile(
		userID,
		"product-padded-3x1.png",
		int64(len(padded)),
		"image",
		w,
		h,
		0,
		bytes.NewReader(padded),
		"vr-pad3x1:"+resourceID,
	)
	if err != nil {
		return "", err
	}
	return saved.ID, nil
}

// --- Link Parsing ---

// ParseVideoReplicationLink parses a video share/direct link with a 30s timeout and
// SSRF-protected outbound proxy, validates duration <= 120s and size <= 500MB, and
// imports the video into the user's Resource store.
func (s *Service) ParseVideoReplicationLink(ctx context.Context, userID, rawURL string) (*VideoReplicationParseLinkResult, error) {
	if err := s.RequireFeature(FeatureVideoReplication); err != nil {
		return nil, err
	}
	if !s.loadVideoAgentSettings().LinkParsingEnabled {
		return nil, BadAuthRequest("后台已关闭视频链接解析")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return nil, BadAuthRequest("请提供视频链接")
	}
	chromiumPath := commerceChromiumPath()
	parser := videoparser.NewParser(chromiumPath, VideoReplicationParserTimeout)
	parsed, err := parser.ParseAndDownload(ctx, rawURL, VideoReplicationMaxSizeBytes)
	if err != nil {
		if errors.Is(err, videoparser.ErrChromiumUnavailable) {
			appErr := NewAppError(http.StatusBadRequest, err.Error())
			appErr.Reason = ErrorReason("CHROMIUM_NOT_CONFIGURED")
			return nil, appErr
		}
		return nil, BadAuthRequest(err.Error())
	}
	if parsed == nil || strings.TrimSpace(parsed.LocalPath) == "" {
		return nil, BadAuthRequest("未能下载有效视频文件")
	}
	tmpDir := filepath.Dir(parsed.LocalPath)
	defer os.RemoveAll(tmpDir)

	info, err := os.Stat(parsed.LocalPath)
	if err != nil {
		return nil, err
	}
	if info.Size() > VideoReplicationMaxSizeBytes {
		return nil, BadAuthRequest("参考视频体积超过 500MB 上限")
	}

	durationMs := int64(parsed.DurationSec) * 1000
	var width, height int
	if probe, probeErr := probeMediaFile(ctx, parsed.LocalPath); probeErr == nil {
		if probe.DurationMs > 0 {
			durationMs = probe.DurationMs
		}
		width, height = probe.Width, probe.Height
	}
	maxDurationMs, _ := effectiveVideoReplicationLimits(s.loadVideoAgentSettings())
	if durationMs > maxDurationMs {
		return nil, BadAuthRequest("参考视频时长超过当前上限，请裁剪后重试")
	}

	file, err := os.Open(parsed.LocalPath)
	if err != nil {
		return nil, err
	}
	defer file.Close()

	fileName := strings.TrimSpace(parsed.Title)
	if fileName == "" {
		fileName = "reference.mp4"
	} else if !strings.HasSuffix(strings.ToLower(fileName), ".mp4") {
		fileName = truncateRunes(fileName, 80) + ".mp4"
	}
	resource, err := s.UploadResourceFile(userID, fileName, info.Size(), "video", width, height, durationMs, file)
	if err != nil {
		return nil, err
	}
	return &VideoReplicationParseLinkResult{
		Platform:   parsed.Platform,
		Title:      parsed.Title,
		CoverURL:   parsed.CoverURL,
		DurationMs: durationMs,
		SizeBytes:  info.Size(),
		Resource:   resource,
	}, nil
}

// --- Projects ---

func (s *Service) CreateVideoReplicationProject(userID string, req CreateVideoReplicationProjectRequest) (*model.VideoReplicationProject, error) {
	if err := s.RequireFeature(FeatureVideoReplication); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}

	maxDurationMs, _ := effectiveVideoReplicationLimits(s.loadVideoAgentSettings())
	sourceDurationMs := req.SourceDurationMs
	sourceSizeBytes := req.SourceSizeBytes
	if sourceDurationMs < 0 || sourceSizeBytes < 0 {
		return nil, BadAuthRequest("参考视频时长或大小不能为负数")
	}
	if sourceDurationMs > maxDurationMs {
		return nil, BadAuthRequest("参考视频时长超过 120 秒上限")
	}
	if sourceSizeBytes > VideoReplicationMaxSizeBytes {
		return nil, BadAuthRequest("参考视频大小超过 500MB 上限")
	}

	sourceResourceID := strings.TrimSpace(req.SourceResourceID)
	if sourceResourceID != "" {
		res, err := s.repo.ResourceForUser(userID, sourceResourceID)
		if err != nil || res == nil {
			return nil, NotFound("参考视频资源不存在或无权访问")
		}
		if res.Size > VideoReplicationMaxSizeBytes {
			return nil, BadAuthRequest("参考视频大小超过 500MB 上限")
		}
		if res.Size > 0 {
			sourceSizeBytes = res.Size
		}
		if res.DurationMs > 0 {
			sourceDurationMs = res.DurationMs
		}
		if probe, probeErr := s.probeStoredResourceMedia(context.Background(), res); probeErr == nil {
			if probe.DurationMs > 0 {
				sourceDurationMs = probe.DurationMs
			}
		}
		if sourceDurationMs > maxDurationMs {
			return nil, BadAuthRequest("参考视频时长超过 120 秒上限")
		}
	}

	productIDs := make([]string, 0, len(req.ProductResourceIDs))
	for _, id := range req.ProductResourceIDs {
		trimmed := strings.TrimSpace(id)
		if trimmed == "" {
			continue
		}
		if _, err := s.repo.ResourceForUser(userID, trimmed); err != nil {
			return nil, NotFound("商品参考图不存在或无权访问：" + trimmed)
		}
		productIDs = append(productIDs, trimmed)
	}
	productJSON := ""
	if len(productIDs) > 0 {
		if raw, err := json.Marshal(productIDs); err == nil {
			productJSON = string(raw)
		}
	}

	sourceType := strings.TrimSpace(req.SourceType)
	if sourceType == "" {
		sourceType = "upload"
	}
	title := strings.TrimSpace(req.Title)
	if title == "" {
		if name := strings.TrimSpace(req.ProductName); name != "" {
			title = name + " 复刻项目"
		} else {
			title = "视频 1:1 复刻项目"
		}
	}
	now := time.Now().UTC()
	project := &model.VideoReplicationProject{
		ID:                   newID(),
		UserID:               userID,
		Title:                truncateRunes(title, videoReplicationMaxTitleRunes),
		SourceType:           sourceType,
		SourceURL:            strings.TrimSpace(req.SourceURL),
		DouyinItemID:         strings.TrimSpace(req.DouyinItemID),
		SourceResourceID:     sourceResourceID,
		SourceDurationMs:     sourceDurationMs,
		SourceSizeBytes:      sourceSizeBytes,
		ProductName:          truncateRunes(strings.TrimSpace(req.ProductName), 200),
		ProductResourcesJSON: productJSON,
		PackageText:          strings.TrimSpace(req.PackageText),
		BriefJSON:            strings.TrimSpace(req.BriefJSON),
		Status:               model.VideoReplicationStatusDraft,
		CreatedAt:            now,
		UpdatedAt:            now,
	}
	if err := s.repo.CreateVideoReplicationProject(project); err != nil {
		return nil, err
	}
	exposeVideoReplicationProjectMetadata(project)
	return project, nil
}

func (s *Service) ListVideoReplicationProjects(userID string, page, pageSize int) (*VideoReplicationProjectListResult, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	items, total, err := s.repo.ListVideoReplicationProjectsForUser(userID, page, pageSize)
	if err != nil {
		return nil, err
	}
	for index := range items {
		exposeVideoReplicationProjectMetadata(&items[index])
	}
	return &VideoReplicationProjectListResult{Items: items, Total: total}, nil
}

func (s *Service) GetVideoReplicationProject(userID, projectID string) (*VideoReplicationProjectDetail, error) {
	userID = strings.TrimSpace(userID)
	projectID = strings.TrimSpace(projectID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	project, err := s.repo.VideoReplicationProjectForUser(userID, projectID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻项目不存在")
		}
		return nil, err
	}
	exposeVideoReplicationProjectMetadata(project)
	analyses, err := s.repo.ListVideoReplicationAnalysesForProject(userID, project.ID)
	if err != nil {
		return nil, err
	}
	runs, err := s.repo.ListVideoReplicationRunsForProject(userID, project.ID)
	if err != nil {
		return nil, err
	}
	return &VideoReplicationProjectDetail{
		Project:  *project,
		Analyses: analyses,
		Runs:     runs,
	}, nil
}

func (s *Service) UpdateVideoReplicationProject(userID, projectID string, req UpdateVideoReplicationProjectRequest) (*model.VideoReplicationProject, error) {
	if err := s.RequireFeature(FeatureVideoReplication); err != nil {
		return nil, err
	}
	current, err := s.repo.VideoReplicationProjectForUser(userID, projectID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻项目不存在")
		}
		return nil, err
	}
	updates := map[string]any{"updated_at": time.Now().UTC()}
	resourceID := current.SourceResourceID
	if req.SourceResourceID != nil {
		resourceID = strings.TrimSpace(*req.SourceResourceID)
		updates["source_resource_id"] = resourceID
	}
	if req.SourceURL != nil {
		updates["source_url"] = strings.TrimSpace(*req.SourceURL)
	}
	if req.SourceType != nil {
		updates["source_type"] = strings.TrimSpace(*req.SourceType)
	}
	duration := current.SourceDurationMs
	if req.DurationMs != nil {
		duration = *req.DurationMs
	}
	if req.SourceDurationMs != nil {
		duration = *req.SourceDurationMs
	}
	size := current.SourceSizeBytes
	if req.FileSize != nil {
		size = *req.FileSize
	}
	if req.SourceSizeBytes != nil {
		size = *req.SourceSizeBytes
	}
	if duration < 0 || size < 0 {
		return nil, BadAuthRequest("参考视频时长或大小不能为负数")
	}
	maxDuration, _ := effectiveVideoReplicationLimits(s.loadVideoAgentSettings())
	if req.SourceResourceID == nil && duration > maxDuration {
		return nil, BadAuthRequest("参考视频时长超过当前上限")
	}
	if size > VideoReplicationMaxSizeBytes {
		return nil, BadAuthRequest("参考视频大小超过 500MB 上限")
	}
	if req.SourceResourceID != nil && resourceID != "" {
		resource, resourceErr := s.repo.ResourceForUser(userID, resourceID)
		if resourceErr != nil || resource == nil {
			return nil, NotFound("参考视频资源不存在或无权访问")
		}
		if resource.Size > VideoReplicationMaxSizeBytes {
			return nil, BadAuthRequest("参考视频大小超过 500MB 上限")
		}
		probe, err := s.probeStoredResourceMedia(context.Background(), resource)
		if err != nil || probe.DurationMs <= 0 || probe.Width <= 0 {
			return nil, BadAuthRequest("无法确认参考视频真实时长")
		}
		duration = probe.DurationMs
		if duration > maxDuration {
			return nil, BadAuthRequest("参考视频时长超过当前上限")
		}
		if resource.Size > 0 {
			size = resource.Size
		}
	}
	if req.SourceResourceID != nil && resourceID == "" {
		duration, size = 0, 0
	}
	updates["source_duration_ms"] = duration
	updates["source_size_bytes"] = size
	brief := current.BriefJSON
	if req.BriefJSON != nil {
		brief = strings.TrimSpace(*req.BriefJSON)
		if brief != "" && !json.Valid([]byte(brief)) {
			return nil, BadAuthRequest("briefJson 必须是合法 JSON")
		}
		updates["brief_json"] = brief
	}
	if req.PackageText != nil {
		updates["package_text"] = strings.TrimSpace(*req.PackageText)
	}
	if req.PackageVerified != nil || req.PackageText != nil {
		raw, err := setVideoReplicationPackageVerified(brief, req.PackageVerified != nil && *req.PackageVerified)
		if err != nil {
			return nil, BadAuthRequest("briefJson 必须是合法 JSON 对象")
		}
		updates["brief_json"] = raw
	}
	if req.Title != nil {
		t := strings.TrimSpace(*req.Title)
		if t == "" {
			return nil, BadAuthRequest("项目标题不能为空")
		}
		updates["title"] = truncateRunes(t, videoReplicationMaxTitleRunes)
	}
	if req.ProductName != nil {
		updates["product_name"] = truncateRunes(strings.TrimSpace(*req.ProductName), 200)
	}
	if req.ProductResourceIDs != nil {
		clean := make([]string, 0, len(req.ProductResourceIDs))
		for _, id := range req.ProductResourceIDs {
			trimmed := strings.TrimSpace(id)
			if trimmed == "" {
				continue
			}
			if _, err := s.repo.ResourceForUser(userID, trimmed); err != nil {
				return nil, NotFound("商品参考图不存在或无权访问：" + trimmed)
			}
			clean = append(clean, trimmed)
		}
		raw, _ := json.Marshal(clean)
		updates["product_resources_json"] = string(raw)
	}
	var updated *model.VideoReplicationProject
	err = s.repo.Transaction(func(tx *repository.Repository) error {
		if req.SourceResourceID != nil {
			locked, err := tx.LockVideoReplicationProject(userID, projectID)
			if err != nil {
				return err
			}
			if locked.SourceResourceID != resourceID {
				if err := tx.RetireVideoReplicationAnalyses(userID, projectID); err != nil {
					return err
				}
			}
		}
		var updateErr error
		updated, updateErr = tx.UpdateVideoReplicationProjectForUser(userID, projectID, updates)
		return updateErr
	})
	if errors.Is(err, repository.ErrVideoReplicationProjectActive) {
		return nil, NewAppError(http.StatusConflict, "请先结束当前分析再更换参考片")
	}
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻项目不存在")
		}
		return nil, err
	}
	exposeVideoReplicationProjectMetadata(updated)
	return updated, nil
}

func (s *Service) DeleteVideoReplicationProject(userID, projectID string) error {
	if err := s.repo.DeleteVideoReplicationProjectForUser(userID, projectID); err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return NotFound("复刻项目不存在")
		}
		if errors.Is(err, repository.ErrVideoReplicationProjectActive) {
			return NewAppError(http.StatusConflict, "项目存在进行中的任务或尚未结清的账单，暂时不能删除")
		}
		return err
	}
	return nil
}

// --- Analysis (configurable fee + videoAnalysisSem + 60s lease renewal) ---

func (s *Service) StartVideoReplicationAnalysis(ctx context.Context, userID, projectID string, req StartVideoReplicationAnalysisRequest) (*model.VideoReplicationAnalysis, error) {
	if err := s.RequireFeature(FeatureVideoReplication); err != nil {
		return nil, err
	}
	project, err := s.repo.VideoReplicationProjectForUser(userID, projectID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻项目不存在")
		}
		return nil, err
	}
	if strings.TrimSpace(project.SourceResourceID) == "" {
		return nil, BadAuthRequest("请先上传参考视频")
	}
	maxDurationMs, _ := effectiveVideoReplicationLimits(s.loadVideoAgentSettings())
	if project.SourceDurationMs > maxDurationMs {
		return nil, BadAuthRequest("参考视频时长超过当前上限")
	}

	settings := s.loadVideoAgentSettings()
	fee := settings.AnalysisFeeMicrocredits
	var billingOrderID string
	analysisID := newID()

	creditsEnabled, err := s.FeatureEnabled(FeatureCredits)
	if err != nil {
		return nil, err
	}
	var order *model.BillingOrder
	if fee > 0 && creditsEnabled {
		order = &model.BillingOrder{
			ID:                 newID(),
			UserID:             userID,
			TaskID:             analysisID,
			IdempotencyKey:     "vr-analysis:" + analysisID,
			Scene:              "video_replication_analysis",
			Capability:         "video",
			BillingMode:        "fixed_request",
			AmountMicrocredits: fee,
			Status:             model.BillingStatusReserved,
		}
		billingOrderID = order.ID
	}

	now := time.Now().UTC()
	leaseOwner := fmt.Sprintf("vr-analysis-%s", analysisID)
	leaseExpires := now.Add(VideoReplicationAnalysisLeaseDuration)
	analysis := &model.VideoReplicationAnalysis{
		ID:             analysisID,
		ProjectID:      project.ID,
		UserID:         userID,
		Status:         model.VideoReplicationStatusQueued,
		BillingOrderID: billingOrderID,
		LeaseOwner:     leaseOwner,
		LeaseExpiresAt: &leaseExpires,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	err = s.repo.Transaction(func(tx *repository.Repository) error {
		locked, err := tx.LockVideoReplicationProject(userID, project.ID)
		if err != nil {
			return err
		}
		if locked.SourceResourceID != project.SourceResourceID {
			return NewAppError(http.StatusConflict, "参考视频已更换，请重新分析")
		}
		if order != nil {
			if err := tx.ReserveBillingOrder(order); err != nil {
				return err
			}
		}
		return tx.CreateVideoReplicationAnalysis(analysis)
	})
	if err != nil {
		if isInsufficientBalanceError(err) {
			appErr := NewAppError(402, "积分不足，无法启动视频分析")
			appErr.Reason = ErrorReason("INSUFFICIENT_CREDITS")
			return nil, appErr
		}
		return nil, err
	}
	jobKey := "vr-analysis:" + analysis.ID
	go func() {
		err := s.runTrackedCommerceProcess(context.Background(), jobKey, func(jobCtx context.Context) error {
			return s.executeVideoReplicationAnalysis(jobCtx, analysis.ID, leaseOwner, project, req)
		})
		if err != nil && !errors.Is(err, context.Canceled) {
			slog.Warn("video replication analysis ended with error", "analysisId", analysis.ID, "error", err)
		}
	}()

	return analysis, nil
}

func (s *Service) renewVideoAnalysisLease(ctx context.Context, analysisID, leaseOwner string) {
	ticker := time.NewTicker(VideoReplicationAnalysisRenewInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			tickCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			ok, err := s.repo.WithContext(tickCtx).RenewVideoReplicationAnalysisLease(analysisID, leaseOwner, time.Now().UTC().Add(VideoReplicationAnalysisLeaseDuration))
			cancel()
			if err != nil {
				slog.Warn("analysis lease renewal failed", "analysisId", analysisID, "error", err)
			} else if !ok {
				return
			}
		}
	}
}

func (s *Service) executeVideoReplicationAnalysis(ctx context.Context, analysisID, leaseOwner string, project *model.VideoReplicationProject, req StartVideoReplicationAnalysisRequest) error {
	// Waiting behind a long inference can itself exceed the initial lease.
	leaseCtx, stopRenewing := context.WithCancel(ctx)
	renewDone := make(chan struct{})
	go func() {
		defer close(renewDone)
		s.renewVideoAnalysisLease(leaseCtx, analysisID, leaseOwner)
	}()
	defer func() {
		stopRenewing()
		<-renewDone
	}()

	release, err := s.acquireVideoAnalysisSlot(ctx)
	if err != nil {
		s.failAndRefundAnalysis(analysisID, "canceled", "分析已取消")
		return err
	}
	defer release()

	now := time.Now().UTC()
	expires := now.Add(VideoReplicationAnalysisLeaseDuration)
	updated, err := s.repo.UpdateVideoReplicationAnalysisState(
		analysisID,
		[]string{model.VideoReplicationStatusQueued},
		map[string]any{
			"status":           model.VideoReplicationStatusRunning,
			"lease_owner":      leaseOwner,
			"lease_expires_at": expires,
			"updated_at":       now,
		},
	)
	if err != nil || !updated {
		return err
	}

	if ctx.Err() != nil {
		s.failAndRefundAnalysis(analysisID, "canceled", "分析已取消")
		return ctx.Err()
	}

	settings := s.loadVideoAgentSettings()
	durationMs := project.SourceDurationMs
	if durationMs <= 0 {
		err := errors.New("参考视频时长未知")
		s.failAndRefundAnalysis(analysisID, "invalid_duration", err.Error())
		return err
	}
	maxDuration := int64(settings.MaxDurationSec) * 1000
	if maxDuration <= 0 {
		maxDuration = VideoReplicationMaxDurationMs
	}
	if durationMs > maxDuration {
		err := fmt.Errorf("参考视频时长超过当前分析上限 %d 秒", settings.MaxDurationSec)
		s.failAndRefundAnalysis(analysisID, "duration_limit", err.Error())
		return err
	}
	type analysisShot struct {
		Index        int    `json:"index"`
		StartMs      int64  `json:"startMs"`
		EndMs        int64  `json:"endMs"`
		ShotType     string `json:"shotType"`
		CameraMove   string `json:"cameraMove"`
		Action       string `json:"action"`
		ScriptText   string `json:"scriptText"`
		Prompt       string `json:"prompt"`
		SellingPoint string `json:"sellingPoint"`
	}
	var response struct {
		Segments []analysisShot `json:"segments"`
	}
	system := strings.TrimSpace(settings.AnalysisSystemPrompt)
	if system == "" {
		system = "你是短视频分镜分析师。根据参考视频时长和商品信息生成真实可执行的复刻镜头清单，只输出 JSON 对象，格式为 {\"segments\":[{\"index\":0,\"startMs\":0,\"endMs\":5000,\"shotType\":\"\",\"cameraMove\":\"\",\"action\":\"\",\"scriptText\":\"\",\"prompt\":\"\",\"sellingPoint\":\"\"}]}。分段连续覆盖视频且每段时长大于 0。"
	}
	knowledge := s.videoReplicationAnalysisKnowledgeText()
	userPrompt := fmt.Sprintf("参考视频时长：%d 毫秒\n商品：%s\n商品文案：%s\n补充要求：%s\n模型知识：%s\n请给出不超过 %d 段、严格覆盖总时长的分镜。", durationMs, project.ProductName, project.PackageText, req.Prompt, knowledge, settings.MaxSegments)
	frames, frameErr := s.videoReplicationAnalysisFrames(ctx, project.UserID, project.SourceResourceID, durationMs)
	if frameErr != nil {
		s.failAndRefundAnalysis(analysisID, "analysis_reference_failed", frameErr.Error())
		return frameErr
	}
	cfgErr := s.runVideoReplicationAnalysisModel(ctx, project.UserID, req.ModelID, system, userPrompt, frames, &response)
	if cfgErr != nil {
		modelErr := fmt.Errorf("视频复刻分析模型不可用或调用失败：%w", cfgErr)
		s.failAndRefundAnalysis(analysisID, "analysis_model_failed", modelErr.Error())
		return modelErr
	}
	if len(response.Segments) < 1 || len(response.Segments) > settings.MaxSegments {
		err := fmt.Errorf("分析模型返回分段数 %d，超出 1 到 %d 段范围", len(response.Segments), settings.MaxSegments)
		s.failAndRefundAnalysis(analysisID, "invalid_analysis_output", err.Error())
		return err
	}
	segments := make([]map[string]any, len(response.Segments))
	var previousEnd int64
	for i, seg := range response.Segments {
		if seg.Index != i || seg.StartMs != previousEnd || seg.EndMs <= seg.StartMs || seg.EndMs > durationMs || strings.TrimSpace(seg.Prompt) == "" {
			err := fmt.Errorf("分析模型返回无效镜头清单（第 %d 段边界或内容错误）", i+1)
			s.failAndRefundAnalysis(analysisID, "invalid_analysis_output", err.Error())
			return err
		}
		previousEnd = seg.EndMs
		segments[i] = map[string]any{"segmentIndex": seg.Index, "index": seg.Index, "startMs": seg.StartMs, "endMs": seg.EndMs, "durationMs": seg.EndMs - seg.StartMs, "shotType": seg.ShotType, "cameraMove": seg.CameraMove, "action": seg.Action, "scriptText": seg.ScriptText, "prompt": seg.Prompt, "sellingPoint": seg.SellingPoint}
	}
	if previousEnd != durationMs {
		err := errors.New("分析模型返回的镜头总时长与参考视频不一致")
		s.failAndRefundAnalysis(analysisID, "invalid_analysis_output", err.Error())
		return err
	}
	resultPayload := map[string]any{"projectId": project.ID, "sourceDurationMs": durationMs, "recommendedModel": strings.TrimSpace(req.ModelID), "knowledgeApplied": knowledge != "", "packageText": project.PackageText, "suggestedSegments": segments, "analyzedAt": time.Now().UTC().Format(time.RFC3339)}
	resultJSON, _ := json.Marshal(resultPayload)
	finished := time.Now().UTC()
	applied, err := s.repo.UpdateVideoReplicationAnalysisState(
		analysisID,
		[]string{model.VideoReplicationStatusRunning},
		map[string]any{
			"status":           model.VideoReplicationStatusSucceeded,
			"result_json":      string(resultJSON),
			"lease_expires_at": nil,
			"finished_at":      finished,
			"updated_at":       finished,
		},
	)
	if err != nil {
		s.failAndRefundAnalysis(analysisID, "analysis_save_failed", err.Error())
		return err
	}
	if applied {
		analysis, getErr := s.repo.VideoReplicationAnalysisByID(analysisID)
		if getErr != nil {
			return getErr
		}
		if analysis.BillingOrderID != "" {
			return s.taskBilling().SettleBilling(analysis.BillingOrderID, "vr-analysis:"+analysisID)
		}
	}
	return nil
}

func (s *Service) failAndRefundAnalysis(analysisID, errCode, errMsg string) {
	now := time.Now().UTC()
	status := model.VideoReplicationStatusFailed
	if errCode == "canceled" {
		status = model.VideoReplicationStatusCanceled
	}
	applied, updateErr := s.repo.UpdateVideoReplicationAnalysisState(
		analysisID,
		[]string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning},
		map[string]any{
			"status":           status,
			"error_code":       errCode,
			"error_message":    truncateRunes(errMsg, 500),
			"lease_expires_at": nil,
			"finished_at":      now,
			"updated_at":       now,
		},
	)
	if updateErr != nil {
		slog.Error("analysis state update failed; lease recovery required", "analysisId", analysisID, "error", updateErr)
		return
	}
	if applied {
		analysis, err := s.repo.VideoReplicationAnalysisByID(analysisID)
		if err == nil && analysis.BillingOrderID != "" {
			err = s.taskBilling().RefundBilling(analysis.BillingOrderID, "视频复刻分析失败，自动退款")
		}
		if err != nil {
			slog.Warn("analysis refund pending retry", "analysisId", analysisID, "error", err)
		}
	}
}

func (s *Service) CancelVideoReplicationAnalysis(userID, analysisID string) (*model.VideoReplicationAnalysis, error) {
	analysis, err := s.repo.VideoReplicationAnalysisForUser(userID, analysisID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("分析任务不存在")
		}
		return nil, err
	}
	return s.cancelVideoAnalysis(analysis, nil)
}

func (s *Service) cancelVideoAnalysis(analysis *model.VideoReplicationAnalysis, receipt *VideoAgentCancelReceipt) (*model.VideoReplicationAnalysis, error) {
	now := time.Now().UTC()
	applied, err := s.repo.UpdateVideoReplicationAnalysisState(
		analysis.ID,
		[]string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning},
		map[string]any{
			"status":           model.VideoReplicationStatusCanceled,
			"error_code":       "canceled",
			"error_message":    "用户已取消分析",
			"lease_expires_at": nil,
			"finished_at":      now,
			"updated_at":       now,
		},
	)
	if err != nil {
		return nil, err
	}
	if applied {
		if receipt != nil {
			receipt.TerminatedCount++
		}
		s.commerce.mu.Lock()
		cancelFn := s.commerce.activeCancels["vr-analysis:"+analysis.ID]
		s.commerce.mu.Unlock()
		if cancelFn != nil {
			cancelFn()
		}
	}
	if applied && analysis.BillingOrderID != "" {
		if refundErr := s.taskBilling().RefundBilling(analysis.BillingOrderID, "用户取消视频复刻分析，自动退款"); refundErr != nil {
			slog.Warn("video replication analysis refund warning", "analysisId", analysis.ID, "orderId", analysis.BillingOrderID, "error", refundErr)
		}
	}
	return s.repo.VideoReplicationAnalysisForUser(analysis.UserID, analysis.ID)
}

// --- OCR (graceful fallback when tesseract binary is absent) ---

func (s *Service) OCRVideoReplicationPackage(ctx context.Context, userID, projectID string, req OCRVideoReplicationPackageRequest) (*VideoReplicationOCRResult, error) {
	if err := s.RequireFeature(FeatureVideoReplication); err != nil {
		return nil, err
	}
	project, err := s.repo.VideoReplicationProjectForUser(userID, projectID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻项目不存在")
		}
		return nil, err
	}
	if !s.loadVideoAgentSettings().OCREnabled {
		return nil, BadAuthRequest("后台已关闭包装 OCR")
	}
	tesseractBin, err := exec.LookPath("tesseract")
	if err != nil || strings.TrimSpace(tesseractBin) == "" {
		return &VideoReplicationOCRResult{
			OCRAvailable: false,
			Text:         "",
			Message:      "服务器未安装 Tesseract OCR，请手动填写包装文字",
		}, nil
	}
	resourceID := strings.TrimSpace(req.ResourceID)
	if resourceID == "" {
		return nil, BadAuthRequest("请提供需要识别的包装图片 resourceId")
	}
	_, body, err := s.OpenResource(userID, resourceID)
	if err != nil {
		return nil, NotFound("包装图片不存在或无权访问")
	}
	defer body.Close()

	tmpDir, err := os.MkdirTemp("", "caelum-ocr-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)
	inputPath := filepath.Join(tmpDir, "package.img")
	f, err := os.OpenFile(inputPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	if _, err := io.Copy(f, io.LimitReader(body, 20<<20)); err != nil {
		_ = f.Close()
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}

	if ctx == nil {
		ctx = context.Background()
	}
	ocrCtx, cancel := context.WithTimeout(ctx, VideoReplicationOCRTimeout)
	defer cancel()
	cmd := exec.CommandContext(ocrCtx, tesseractBin, inputPath, "stdout", "-l", "chi_sim+eng")
	prepareCommerceProcessGroup(cmd)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return &VideoReplicationOCRResult{
			OCRAvailable: false,
			Text:         "",
			Message:      "OCR 执行失败，请手动填写包装文字",
		}, nil
	}
	if err := waitCommerceCommand(ocrCtx, cmd); err != nil {
		return &VideoReplicationOCRResult{
			OCRAvailable: false,
			Text:         "",
			Message:      "OCR 识别失败或超时，请手动填写包装文字",
		}, nil
	}
	text := strings.TrimSpace(stdout.String())
	if req.Save && text != "" {
		briefJSON, briefErr := setVideoReplicationPackageVerified(project.BriefJSON, false)
		if briefErr != nil {
			return nil, briefErr
		}
		if _, updateErr := s.repo.UpdateVideoReplicationProjectForUser(userID, projectID, map[string]any{
			"package_text": text,
			"brief_json":   briefJSON,
			"updated_at":   time.Now().UTC(),
		}); updateErr != nil {
			return nil, updateErr
		}
	}
	return &VideoReplicationOCRResult{
		OCRAvailable: true,
		Text:         text,
	}, nil
}

// --- Runs & Segments ---

func validateVideoReplicationSegments(segs []VideoReplicationSegmentInput) error {
	return validateVideoReplicationSegmentsLimit(segs, VideoReplicationMaxSegments)
}

func validateVideoReplicationSegmentsLimit(segs []VideoReplicationSegmentInput, maxSegments int) error {
	if maxSegments <= 0 || maxSegments > VideoReplicationMaxSegments {
		maxSegments = VideoReplicationMaxSegments
	}
	if len(segs) < VideoReplicationMinSegments || len(segs) > maxSegments {
		return BadAuthRequest(fmt.Sprintf("复刻分段数量必须在 %d 到 %d 段之间", VideoReplicationMinSegments, maxSegments))
	}
	seen := make(map[int]struct{}, len(segs))
	for i, seg := range segs {
		idx := seg.SegmentIndex
		if idx < 0 {
			return BadAuthRequest(fmt.Sprintf("第 %d 段 segmentIndex 不能为负数", i+1))
		}
		if _, dup := seen[idx]; dup {
			return BadAuthRequest(fmt.Sprintf("segmentIndex %d 重复", idx))
		}
		seen[idx] = struct{}{}
	}
	return nil
}

func videoRunLimits(settings VideoAgentSettings) repository.VideoRunLimits {
	duration, count := effectiveVideoReplicationLimits(settings)
	return repository.VideoRunLimits{Concurrent: settings.MaxConcurrentRunsPerUser, Segments: count, DurationMs: duration}
}
func videoRunError(err error) error {
	switch {
	case errors.Is(err, repository.ErrVideoRunLimit):
		return NewAppError(http.StatusConflict, "已达到每用户并发复刻任务上限")
	case errors.Is(err, repository.ErrVideoSegmentLimit):
		return BadAuthRequest("分段数量或总时长超过当前上限")
	case errors.Is(err, repository.ErrVideoVersionChanged):
		return NewAppError(http.StatusConflict, "分段版本已更换，请刷新后重试")
	}
	return err
}

func (s *Service) quoteVideoReplicationSegments(userID string, segments []VideoReplicationSegmentInput, defaultModelID, projectReferenceID, voiceID string) (*CommerceQuoteResult, error) {
	settings := s.loadVideoAgentSettings()
	if err := validateVideoReplicationSegmentsLimit(segments, settings.MaxSegments); err != nil {
		return nil, err
	}
	remaining, _ := effectiveVideoReplicationLimits(settings)
	var voice *model.VideoReplicationVoice
	if voiceID != "" {
		var err error
		voice, err = s.repo.VideoReplicationVoiceForUser(userID, voiceID)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("指定的音色不存在或无权访问")
		}
		if err != nil {
			return nil, err
		}
	}
	result := &CommerceQuoteResult{TaskCount: len(segments), OutputCount: len(segments), Sufficient: true}
	referenceDurations := map[string]int64{}
	for _, segment := range segments {
		modelID := strings.TrimSpace(segment.VideoModelID)
		if modelID == "" {
			modelID = strings.TrimSpace(defaultModelID)
		}
		if modelID == "" {
			modelID = settings.DefaultVideoModelID
		}
		if modelID == "" {
			return nil, BadAuthRequest("请选择视频生成模型")
		}
		if !settings.allowsVideoModel(modelID) {
			return nil, BadAuthRequest("所选视频模型未列入后台白名单")
		}
		duration := segment.DurationMs
		if duration <= 0 && segment.EndMs > segment.StartMs {
			duration = segment.EndMs - segment.StartMs
		}
		if duration <= 0 {
			return nil, BadAuthRequest(fmt.Sprintf("第 %d 段必须提供有效时长", segment.SegmentIndex))
		}
		if duration > remaining {
			return nil, BadAuthRequest("复刻总时长超过当前上限")
		}
		remaining -= duration
		if segment.StartMs < 0 || segment.EndMs < 0 || ((segment.StartMs != 0 || segment.EndMs != 0) && segment.EndMs <= segment.StartMs) || segment.EndMs > int64(settings.MaxDurationSec)*1000 {
			return nil, BadAuthRequest("参考片段时间窗无效")
		}
		params := map[string]any{}
		maps.Copy(params, segment.Params)
		delete(params, videoReferencePolicyKey)
		delete(params, "metadata")
		config := map[string]any{}
		nested, _ := params["config"].(map[string]any)
		maps.Copy(config, nested)
		normalizeVideoSegmentParams(params, config, duration)
		referenceID := firstNonEmpty(strings.TrimSpace(segment.ReferenceResourceID), strings.TrimSpace(projectReferenceID))
		var fullDuration int64
		if referenceID != "" {
			var ok bool
			fullDuration, ok = referenceDurations[referenceID]
			if !ok {
				var err error
				fullDuration, err = s.videoReferenceSourceDuration(userID, referenceID)
				if err != nil {
					return nil, err
				}
				referenceDurations[referenceID] = fullDuration
			}
			if segment.EndMs > fullDuration {
				return nil, BadAuthRequest("参考片段时间窗超出参考视频真实时长")
			}
		}
		applyVideoSegmentReference(params, referenceID, fullDuration, segment.StartMs, segment.EndMs)
		productID := strings.TrimSpace(segment.ProductResourceID)
		if productID != "" {
			params["referenceImages"] = []any{map[string]any{"storageKey": "resource:" + productID}}
		}
		applyCommerceAudioReference(params, config, segment.AudioResourceID, voice)
		useVideo, err := s.canRouteVideoReference(userID, modelID, params)
		if err != nil {
			return nil, err
		}
		if !useVideo {
			clearVideoSegmentReference(params)
		}
		quote, err := s.QuoteCommerceAction(CommerceQuoteRequest{UserID: userID, Capability: "video", LogicalModelID: modelID, Scene: "video_replication", Units: 1, Params: params})
		if err != nil {
			return nil, err
		}
		if cap := settings.ModelConfigs[modelID].MaxSegmentMicrocredits; cap > 0 && quote.TotalMicrocredits > cap {
			return nil, BadAuthRequest(fmt.Sprintf("第 %d 段报价超过该模型的单段额度上限", segment.SegmentIndex))
		}
		result.SegmentQuotes = append(result.SegmentQuotes, CommerceSegmentQuote{SegmentIndex: segment.SegmentIndex, VideoModelID: modelID, DurationMs: duration, UnitMicrocredits: quote.TotalMicrocredits, useVideoReference: useVideo})
		if quote.TotalMicrocredits > math.MaxInt64-result.TotalMicrocredits {
			return nil, BadAuthRequest("分段总价超出范围")
		}
		result.TotalMicrocredits += quote.TotalMicrocredits
		result.AvailableCredits = quote.AvailableCredits
		result.CapabilityPool = quote.CapabilityPool
		result.Sufficient = result.Sufficient && quote.Sufficient
	}
	if len(result.SegmentQuotes) > 0 {
		result.UnitMicrocredits = result.TotalMicrocredits / int64(len(result.SegmentQuotes))
		result.Sufficient = result.AvailableCredits >= result.TotalMicrocredits
	}
	return result, nil
}

func (s *Service) QuoteVideoReplicationRun(userID, projectID string, req VideoReplicationRunQuoteRequest) (*CommerceQuoteResult, error) {
	project, err := s.repo.VideoReplicationProjectForUser(userID, projectID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻项目不存在")
		}
		return nil, err
	}
	voiceID := firstNonEmpty(strings.TrimSpace(req.VoiceID), s.loadVideoAgentSettings().DefaultVoiceID)
	return s.quoteVideoReplicationSegments(userID, req.Segments, req.VideoModelID, project.SourceResourceID, voiceID)
}

func (s *Service) CreateVideoReplicationRun(userID, projectID string, req CreateVideoReplicationRunRequest) (*VideoReplicationRunDetail, error) {
	if err := s.RequireFeature(FeatureVideoReplication); err != nil {
		return nil, err
	}
	project, err := s.repo.VideoReplicationProjectForUser(userID, projectID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻项目不存在")
		}
		return nil, err
	}
	if err := validateVideoReplicationSegmentsLimit(req.Segments, s.loadVideoAgentSettings().MaxSegments); err != nil {
		return nil, err
	}

	idempotencyKey := strings.TrimSpace(req.IdempotencyKey)
	if idempotencyKey == "" {
		idempotencyKey = newID()
	} else if len(idempotencyKey) > 160 {
		return nil, BadAuthRequest("幂等键过长")
	}

	if existing, err := s.repo.VideoReplicationRunByIdempotencyKey(userID, idempotencyKey); err == nil && existing != nil {
		detail, loadErr := s.GetVideoReplicationRun(userID, existing.ID)
		if loadErr != nil {
			return nil, loadErr
		}
		detail.Reused = true
		return detail, nil
	}
	settings := s.loadVideoAgentSettings()
	videoModelID := firstNonEmpty(strings.TrimSpace(req.VideoModelID), settings.DefaultVideoModelID)
	voiceID := strings.TrimSpace(req.VoiceID)
	if voiceID == "" {
		voiceID = settings.DefaultVoiceID
	}
	quote, err := s.quoteVideoReplicationSegments(userID, req.Segments, videoModelID, project.SourceResourceID, voiceID)
	if err != nil {
		return nil, err
	}
	if req.QuotedTotalMicrocredits > 0 && quote.TotalMicrocredits > req.QuotedTotalMicrocredits {
		return nil, NewAppError(http.StatusConflict, "报价已变动，请重新确认报价")
	}
	if !quote.Sufficient {
		return nil, insufficientCreditsAppError(*quote)
	}

	allZeroIdx := len(req.Segments) > 1
	for _, seg := range req.Segments {
		if seg.SegmentIndex != 0 {
			allZeroIdx = false
			break
		}
	}

	now := time.Now().UTC()
	runID := newID()
	configJSON := ""
	if len(req.Config) > 0 {
		if raw, err := json.Marshal(req.Config); err == nil {
			configJSON = string(raw)
		}
	}

	run := &model.VideoReplicationRun{
		ID:             runID,
		ProjectID:      project.ID,
		UserID:         userID,
		IdempotencyKey: idempotencyKey,
		VoiceID:        voiceID,
		VideoModelID:   videoModelID,
		Status:         model.VideoReplicationStatusPending,
		SegmentCount:   len(req.Segments),
		ConfigJSON:     configJSON,
		CreatedAt:      now,
		UpdatedAt:      now,
	}

	segments := make([]model.VideoReplicationSegment, len(req.Segments))
	for i, input := range req.Segments {
		idx := input.SegmentIndex
		if allZeroIdx {
			idx = i
		}
		segModel := quote.SegmentQuotes[i].VideoModelID
		dur := quote.SegmentQuotes[i].DurationMs
		params := map[string]any{}
		for k, v := range input.Params {
			params[k] = v
		}
		paddedResourceID := ""
		if productID := strings.TrimSpace(input.ProductResourceID); productID != "" {
			if input.PadProductImage {
				paddedID, padErr := s.PadVideoReplicationImageResource(userID, productID)
				if padErr != nil {
					return nil, padErr
				}
				paddedResourceID = paddedID
				params["referenceImages"] = []any{map[string]any{"storageKey": "resource:" + paddedID}}
			} else {
				params["referenceImages"] = []any{map[string]any{"storageKey": "resource:" + productID}}
			}
		}
		params[videoReferencePolicyKey] = quote.SegmentQuotes[i].useVideoReference
		paramsJSON, err := json.Marshal(params)
		if err != nil {
			return nil, err
		}
		segments[i] = model.VideoReplicationSegment{
			ID:                  newID(),
			RunID:               runID,
			ProjectID:           project.ID,
			UserID:              userID,
			SegmentIndex:        idx,
			Version:             1,
			IsActive:            true,
			VideoModelID:        segModel,
			Prompt:              strings.TrimSpace(input.Prompt),
			ScriptText:          strings.TrimSpace(input.ScriptText),
			StartMs:             input.StartMs,
			EndMs:               input.EndMs,
			DurationMs:          dur,
			ReferenceResourceID: firstNonEmpty(strings.TrimSpace(input.ReferenceResourceID), project.SourceResourceID),
			PaddedResourceID:    paddedResourceID,
			AudioResourceID:     strings.TrimSpace(input.AudioResourceID),
			ParamsJSON:          string(paramsJSON),
			Status:              model.VideoReplicationStatusPending,
			UnitMicrocredits:    quote.SegmentQuotes[i].UnitMicrocredits,
			CreatedAt:           now.Add(time.Duration(i) * time.Nanosecond),
			UpdatedAt:           now,
		}
	}

	evPayload, _ := json.Marshal(map[string]any{
		"runId":        runID,
		"segmentCount": len(segments),
		"status":       run.Status,
	})
	initialEvent := &model.VideoReplicationRunEvent{
		EventType:   "run.created",
		PayloadJSON: string(evPayload),
		CreatedAt:   now,
	}

	savedRun, reused, err := s.repo.CreateVideoReplicationRunWithSegments(run, segments, initialEvent, settings.MaxConcurrentRunsPerUser)
	if err != nil {
		if repository.IsVideoReplicationUniqueError(err) {
			if existing, lookupErr := s.repo.VideoReplicationRunByIdempotencyKey(userID, idempotencyKey); lookupErr == nil && existing != nil {
				detail, loadErr := s.GetVideoReplicationRun(userID, existing.ID)
				if loadErr != nil {
					return nil, loadErr
				}
				detail.Reused = true
				return detail, nil
			}
		}
		return nil, videoRunError(err)
	}
	if reused {
		detail, loadErr := s.GetVideoReplicationRun(userID, savedRun.ID)
		if loadErr != nil {
			return nil, loadErr
		}
		detail.Reused = true
		return detail, nil
	}
	s.commerce.vrEvents.notify(savedRun.ID)
	s.WakeCommerceDispatch()
	return &VideoReplicationRunDetail{
		Run:      *savedRun,
		Segments: segments,
		Quote:    quote,
	}, nil
}

func (s *Service) GetVideoReplicationRun(userID, runID string) (*VideoReplicationRunDetail, error) {
	run, segs, err := s.syncVideoReplicationRunStatus(userID, runID)
	if err != nil {
		return nil, err
	}
	return &VideoReplicationRunDetail{
		Run:      *run,
		Segments: segs,
	}, nil
}

// Failed runs are no longer polled. Wake them from the persisted task binding,
// not from request metadata, when a worker finishes a media recovery.
func (s *Service) syncRecoveredVideoSegment(task *model.Task) error {
	runID, err := s.repo.VideoSegmentRunIDForTask(task.UserID, task.ID)
	if err != nil || runID == "" {
		return err
	}
	_, _, err = s.syncVideoReplicationRunStatus(task.UserID, runID)
	return err
}

func (s *Service) syncVideoReplicationRunStatus(userID, runID string) (*model.VideoReplicationRun, []model.VideoReplicationSegment, error) {
	run, err := s.repo.VideoReplicationRunForUser(userID, runID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil, NotFound("复刻任务不存在")
		}
		return nil, nil, err
	}
	segs, err := s.repo.ListVideoReplicationSegments(run.ID)
	if err != nil {
		return nil, nil, err
	}
	ids := make([]string, 0, len(segs))
	for _, seg := range segs {
		if seg.TaskID != "" && (seg.Status == model.VideoReplicationStatusPending || seg.Status == model.VideoReplicationStatusQueued || seg.Status == model.VideoReplicationStatusRunning ||
			seg.Status == model.VideoReplicationStatusFailed || (seg.Status == model.VideoReplicationStatusSucceeded && seg.OutputResourceID == "")) {
			ids = append(ids, seg.TaskID)
		}
	}
	if len(ids) > 0 {
		tasks, err := s.repo.TasksByIDsForUser(userID, ids)
		if err != nil {
			return nil, nil, err
		}
		now := time.Now().UTC()
		for _, seg := range segs {
			task, ok := tasks[seg.TaskID]
			if !ok {
				continue
			}
			previous := seg.Status
			backfill := previous == model.VideoReplicationStatusFailed || (previous == model.VideoReplicationStatusSucceeded && seg.OutputResourceID == "")
			if previous != model.VideoReplicationStatusPending && previous != model.VideoReplicationStatusQueued && previous != model.VideoReplicationStatusRunning && !(backfill && task.Status == model.TaskStatusSucceeded) {
				continue
			}
			seg.UpdatedAt = now
			switch task.Status {
			case model.TaskStatusRunning:
				if previous != model.VideoReplicationStatusPending && previous != model.VideoReplicationStatusQueued {
					continue
				}
				seg.Status = model.VideoReplicationStatusRunning
			case model.TaskStatusSucceeded:
				seg.OutputResourceID = extractTaskVideoResourceID(task.ResultJSON)
				if seg.OutputResourceID == "" {
					continue
				}
				seg.Status, seg.ErrorCode, seg.ErrorMessage = model.VideoReplicationStatusSucceeded, "", ""
			case model.TaskStatusFailed:
				seg.Status, seg.ErrorCode, seg.ErrorMessage = model.VideoReplicationStatusFailed, "task_failed", firstNonEmpty(strings.TrimSpace(task.Error), "分段视频生成失败")
			case model.TaskStatusCancelled:
				seg.Status, seg.ErrorCode, seg.ErrorMessage = model.VideoReplicationStatusCanceled, "canceled", firstNonEmpty(strings.TrimSpace(task.Error), "分段任务已取消")
			default:
				continue
			}
			if isTerminalVideoReplicationStatus(seg.Status) {
				seg.FinishedAt = task.CompletedAt
				if seg.FinishedAt == nil {
					seg.FinishedAt = &now
				}
			}
			applied, err := s.repo.SyncVideoSegment(seg, previous)
			if err != nil {
				return nil, nil, err
			}
			if applied {
				s.commerce.vrEvents.notify(run.ID)
			}
		}
	}
	recomputed, err := s.repo.RecomputeVideoReplicationRun(run.ID, time.Now().UTC())
	if err != nil {
		return nil, nil, err
	}
	if recomputed.Status != run.Status {
		s.commerce.vrEvents.notify(run.ID)
	}
	run = recomputed
	refreshed, err := s.repo.ListVideoReplicationSegments(run.ID)
	if err != nil {
		return nil, nil, err
	}
	return run, refreshed, nil
}

func isTerminalVideoReplicationStatus(status string) bool {
	switch status {
	case model.VideoReplicationStatusSucceeded, model.VideoReplicationStatusCompleted, model.VideoReplicationStatusFailed, model.VideoReplicationStatusCanceled:
		return true
	default:
		return false
	}
}

func extractTaskVideoResourceID(resultJSON string) string {
	trimmed := strings.TrimSpace(resultJSON)
	if trimmed == "" {
		return ""
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(trimmed), &parsed); err == nil {
		for _, key := range []string{"videos", "outputs"} {
			if arr, ok := parsed[key].([]any); ok && len(arr) > 0 {
				if id := extractResourceIDFromEntry(arr[0]); id != "" {
					return id
				}
			}
		}
		if vid, ok := parsed["video"]; ok {
			if id := extractResourceIDFromEntry(vid); id != "" {
				return id
			}
		}
	}
	return extractTaskImageResourceID(resultJSON)
}

// CancelVideoReplicationRun cancels all pending segments (zero charge) and cancels
// any dispatched tasks / refunds any unsettled segment billing orders.
func (s *Service) CancelVideoReplicationRun(ctx context.Context, userID, runID string) (*VideoReplicationCancelResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if _, _, err := s.syncVideoReplicationRunStatus(userID, runID); err != nil {
		return nil, err
	}
	canceled, bound, err := s.repo.CancelPendingVideoReplicationSegments(userID, runID, time.Now().UTC())
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻任务不存在")
		}
		return nil, err
	}
	receipt := VideoAgentCancelReceipt{TerminatedCount: len(canceled), FailedItems: []string{}}
	var pending int64
	for _, seg := range canceled {
		if seg.Status == model.VideoReplicationStatusPending {
			pending++
		}
		if seg.BillingOrderID != "" {
			if err := s.taskBilling().RefundBilling(seg.BillingOrderID, "用户取消未绑定复刻分段，自动退款"); err != nil {
				slog.Warn("video replication pending refund failed", "runId", runID, "segmentId", seg.ID, "orderId", seg.BillingOrderID, "error", err)
			}
		}
	}
	for _, seg := range bound {
		if seg.TaskID == "" {
			receipt.fail(seg.ID, "未找到已绑定任务")
			continue
		}
		task, cancelErr := s.taskLifecycle().cancelTaskWithIntent(context.WithoutCancel(ctx), userID, seg.TaskID, model.TaskCancellationIntent{Source: model.TaskCancellationParentCancelled, ActorID: userID})
		if cancelErr != nil {
			receipt.fail(seg.ID, cancelErr.Error())
			continue
		}
		if task.Status != model.TaskStatusCancelled {
			receipt.CancelPendingCount++
			continue
		}
		previous := seg.Status
		now := time.Now().UTC()
		seg.Status = model.VideoReplicationStatusCanceled
		seg.ErrorCode = "canceled"
		seg.ErrorMessage = "用户已取消复刻任务"
		seg.FinishedAt = &now
		seg.UpdatedAt = now
		applied, err := s.repo.SyncVideoSegment(seg, previous)
		if err != nil {
			return nil, err
		}
		if applied {
			receipt.TerminatedCount++
		}
	}
	s.commerce.vrEvents.notify(runID)
	run, segs, err := s.syncVideoReplicationRunStatus(userID, runID)
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(segs))
	for _, seg := range segs {
		ids = append(ids, seg.BillingOrderID)
	}
	s.includeVideoCancelBilling(&receipt, ids)
	return &VideoReplicationCancelResult{Run: *run, Segments: segs, CanceledPendingCount: pending, CanceledDispatchedCount: receipt.TerminatedCount - int(pending), VideoAgentCancelReceipt: receipt}, nil
}

// RegenerateVideoReplicationSegment creates a new version for a single segment,
// quotes/checks balance ONLY for that single segment, switches it active via a
// two-step transaction, and wakes the bounded dispatcher.
func (s *Service) RegenerateVideoReplicationSegment(userID, runID string, segIdx int, req RegenerateSegmentRequest) (*model.VideoReplicationSegment, error) {
	if err := s.RequireFeature(FeatureVideoReplication); err != nil {
		return nil, err
	}
	run, err := s.repo.VideoReplicationRunForUser(userID, runID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻任务不存在")
		}
		return nil, err
	}
	prev, err := s.repo.ActiveVideoReplicationSegment(run.ID, segIdx)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("指定的分段不存在")
		}
		return nil, err
	}
	videoModelID := firstNonEmpty(strings.TrimSpace(req.VideoModelID), prev.VideoModelID, run.VideoModelID)
	if videoModelID == "" {
		return nil, BadAuthRequest("缺少视频生成模型")
	}
	duration := req.DurationMs
	if duration <= 0 {
		duration = prev.DurationMs
	}
	referenceID := firstNonEmpty(strings.TrimSpace(req.ReferenceResourceID), prev.ReferenceResourceID)
	params := map[string]any{}
	mergeJSONObject(params, prev.ParamsJSON)
	config, _ := params["config"].(map[string]any)
	if config == nil {
		config = map[string]any{}
	}
	for alias, key := range map[string]string{"resolution": "vquality", "vquality": "vquality", "ratio": "size", "size": "size", "priceTierId": "priceTierId"} {
		if _, ok := req.Params[alias]; ok {
			delete(config, key)
			delete(params, key)
		}
	}
	maps.Copy(params, req.Params)
	if overrides, ok := req.Params["config"].(map[string]any); ok {
		maps.Copy(config, overrides)
	}
	params["config"] = config
	paddedResourceID := prev.PaddedResourceID
	if productID := strings.TrimSpace(req.ProductResourceID); productID != "" {
		if req.PadProductImage {
			paddedResourceID, err = s.PadVideoReplicationImageResource(userID, productID)
			if err != nil {
				return nil, err
			}
			productID = paddedResourceID
		} else {
			paddedResourceID = ""
		}
		params["referenceImages"] = []any{map[string]any{"storageKey": "resource:" + productID}}
	}
	if _, exists := req.Params["referenceImages"]; exists && strings.TrimSpace(req.ProductResourceID) == "" {
		paddedResourceID = ""
	}
	if referenceID != "" {
		delete(params, "referenceVideos")
	}
	quote, err := s.quoteVideoReplicationSegments(userID, []VideoReplicationSegmentInput{{
		SegmentIndex:        segIdx,
		VideoModelID:        videoModelID,
		DurationMs:          duration,
		StartMs:             prev.StartMs,
		EndMs:               prev.EndMs,
		ReferenceResourceID: referenceID,
		AudioResourceID:     prev.AudioResourceID,
		Params:              params,
	}}, videoModelID, "", run.VoiceID)
	if err != nil {
		return nil, err
	}
	if !quote.Sufficient {
		return nil, insufficientCreditsAppError(*quote)
	}
	params[videoReferencePolicyKey] = quote.SegmentQuotes[0].useVideoReference
	paramsJSON := ""
	if raw, marshalErr := json.Marshal(params); marshalErr != nil {
		return nil, marshalErr
	} else {
		paramsJSON = string(raw)
	}

	now := time.Now().UTC()
	nextSeg := &model.VideoReplicationSegment{
		ID:                  newID(),
		RunID:               run.ID,
		ProjectID:           run.ProjectID,
		UserID:              userID,
		SegmentIndex:        segIdx,
		VideoModelID:        videoModelID,
		Prompt:              firstNonEmpty(strings.TrimSpace(req.Prompt), prev.Prompt),
		ScriptText:          firstNonEmpty(strings.TrimSpace(req.ScriptText), prev.ScriptText),
		StartMs:             prev.StartMs,
		EndMs:               prev.EndMs,
		DurationMs:          duration,
		ReferenceResourceID: referenceID,
		PaddedResourceID:    paddedResourceID,
		AudioResourceID:     prev.AudioResourceID,
		ParamsJSON:          paramsJSON,
		Status:              model.VideoReplicationStatusPending,
		UnitMicrocredits:    quote.SegmentQuotes[0].UnitMicrocredits,
		CreatedAt:           now,
		UpdatedAt:           now,
	}
	saved, err := s.repo.CreateRegeneratedVideoReplicationSegment(nextSeg, prev.ID, videoRunLimits(s.loadVideoAgentSettings()))
	if err != nil {
		return nil, videoRunError(err)
	}
	s.commerce.vrEvents.notify(run.ID)
	s.WakeCommerceDispatch()
	return saved, nil
}

// ActivateVideoReplicationSegmentVersion switches the single active version for
// (runID, segIdx) using a strict two-step transaction.
func (s *Service) ActivateVideoReplicationSegmentVersion(userID, runID string, segIdx, targetVersion int) (*model.VideoReplicationSegment, error) {
	if targetVersion <= 0 {
		return nil, BadAuthRequest("version 必须为正整数")
	}
	run, err := s.repo.VideoReplicationRunForUser(userID, runID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻任务不存在")
		}
		return nil, err
	}
	activated, err := s.repo.SwitchActiveVideoReplicationSegment(userID, run.ID, segIdx, targetVersion, videoRunLimits(s.loadVideoAgentSettings()))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("指定的分段版本不存在")
		}
		return nil, videoRunError(err)
	}
	s.commerce.vrEvents.notify(run.ID)
	return activated, nil
}

// --- Merge & Side-by-Side Comparison ---

func (s *Service) MergeVideoReplicationRun(ctx context.Context, userID, runID string, req MergeVideoReplicationRunRequest) (*VideoReplicationRunDetail, error) {
	if err := s.RequireFeature(FeatureVideoReplication); err != nil {
		return nil, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	run, _, err := s.syncVideoReplicationRunStatus(userID, runID)
	if err != nil {
		return nil, err
	}
	project, err := s.repo.VideoReplicationProjectForUser(userID, run.ProjectID)
	if err != nil {
		return nil, NotFound("关联项目不存在")
	}
	activeSegs, err := s.repo.ListActiveVideoReplicationSegments(run.ID)
	if err != nil {
		return nil, err
	}
	if len(activeSegs) == 0 {
		return nil, BadAuthRequest("当前任务没有可合成的活跃分段")
	}
	for _, seg := range activeSegs {
		if strings.TrimSpace(seg.OutputResourceID) == "" {
			return nil, BadAuthRequest(fmt.Sprintf("分段 %d 尚未生成完成，无法合片", seg.SegmentIndex+1))
		}
	}

	ffmpegBin, err := exec.LookPath(firstNonEmpty(strings.TrimSpace(os.Getenv("CANVAS_FFMPEG_PATH")), "ffmpeg"))
	if err != nil {
		return nil, BadAuthRequest("服务器未安装 ffmpeg，无法合片")
	}

	tmpDir, err := os.MkdirTemp("", "caelum-vr-merge-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)

	var listBuf strings.Builder
	for i, seg := range activeSegs {
		segPath := filepath.Join(tmpDir, fmt.Sprintf("seg-%03d.mp4", i))
		if err := s.downloadResourceToLocalFile(userID, seg.OutputResourceID, segPath); err != nil {
			return nil, fmt.Errorf("读取分段 %d 资源失败：%w", seg.SegmentIndex+1, err)
		}
		escaped := strings.ReplaceAll(segPath, `'`, `'\''`)
		listBuf.WriteString("file '")
		listBuf.WriteString(escaped)
		listBuf.WriteString("'\n")
	}
	concatFile := filepath.Join(tmpDir, "concat.txt")
	if err := os.WriteFile(concatFile, []byte(listBuf.String()), 0o600); err != nil {
		return nil, err
	}
	mergedPath := filepath.Join(tmpDir, "merged.mp4")

	mergeCtx, cancel := context.WithTimeout(ctx, VideoReplicationMergeTimeout)
	defer cancel()
	cmd := exec.CommandContext(mergeCtx, ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-nostdin", "-y",
		"-f", "concat", "-safe", "0", "-protocol_whitelist", "file", "-i", concatFile,
		"-c", "copy", "-movflags", "+faststart", mergedPath,
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		// Re-encode fallback if segment codecs/parameters differ.
		reencode := exec.CommandContext(mergeCtx, ffmpegBin,
			"-hide_banner", "-loglevel", "error", "-nostdin", "-y",
			"-f", "concat", "-safe", "0", "-protocol_whitelist", "file", "-i", concatFile,
			"-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
			"-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", mergedPath,
		)
		if out2, err2 := reencode.CombinedOutput(); err2 != nil {
			return nil, fmt.Errorf("合片失败：%s / %s", strings.TrimSpace(string(out)), strings.TrimSpace(string(out2)))
		}
	}

	mergedRes, err := s.uploadLocalMP4Resource(mergeCtx, userID, mergedPath, "replication-merged.mp4")
	if err != nil {
		return nil, err
	}

	updates := map[string]any{
		"merged_resource_id":     mergedRes.ID,
		"comparison_resource_id": "",
		"updated_at":             time.Now().UTC(),
	}

	comparisonStatus := "skipped"
	comparisonError := ""
	settings := s.loadVideoAgentSettings()
	if settings.ComparisonExportEnabled && strings.TrimSpace(project.SourceResourceID) != "" {
		comparisonStatus = "failed"
		refPath := filepath.Join(tmpDir, "reference.mp4")
		if downloadErr := s.downloadResourceToLocalFile(userID, project.SourceResourceID, refPath); downloadErr != nil {
			comparisonError = downloadErr.Error()
		} else {
			compPath := filepath.Join(tmpDir, "comparison.mp4")
			layout := firstNonEmpty(strings.TrimSpace(req.Layout), settings.ComparisonLayout, videocompare.LayoutSideBySide)
			compErr := videocompare.RenderComparison(mergeCtx, ffmpegBin, videocompare.CompareOptions{LeftPath: refPath, RightPath: mergedPath, OutputPath: compPath, Layout: layout, LeftLabel: strings.TrimSpace(req.LeftLabel), RightLabel: strings.TrimSpace(req.RightLabel)})
			if compErr != nil {
				comparisonError = compErr.Error()
			} else if compRes, upErr := s.uploadLocalMP4Resource(mergeCtx, userID, compPath, "replication-comparison.mp4"); upErr != nil {
				comparisonError = upErr.Error()
			} else {
				updates["comparison_resource_id"] = compRes.ID
				comparisonStatus = "succeeded"
			}
		}
	}
	if err := s.repo.SaveVideoMerge(run, activeSegs, updates, map[string]any{
		"mergedResourceId":     mergedRes.ID,
		"comparisonResourceId": updates["comparison_resource_id"],
		"comparisonStatus":     comparisonStatus,
		"comparisonError":      comparisonError,
	}); err != nil {
		return nil, videoRunError(err)
	}
	s.commerce.vrEvents.notify(run.ID)
	detail, detailErr := s.GetVideoReplicationRun(userID, run.ID)
	if detailErr != nil {
		return nil, detailErr
	}
	detail.MergeStatus = "succeeded"
	detail.ComparisonStatus = comparisonStatus
	detail.ComparisonError = comparisonError
	return detail, nil
}

func (s *Service) downloadResourceToLocalFile(userID, resourceID, dstPath string) error {
	_, body, err := s.OpenResource(userID, resourceID)
	if err != nil {
		return err
	}
	defer body.Close()
	f, err := os.OpenFile(dstPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(f, io.LimitReader(body, VideoReplicationMaxSizeBytes))
	closeErr := f.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

func (s *Service) uploadLocalMP4Resource(ctx context.Context, userID, localPath, fileName string) (*model.Resource, error) {
	info, err := os.Stat(localPath)
	if err != nil {
		return nil, err
	}
	var w, h int
	var dur int64
	if probe, err := probeMediaFile(ctx, localPath); err == nil {
		w, h, dur = probe.Width, probe.Height, probe.DurationMs
	}
	f, err := os.Open(localPath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return s.UploadResourceFile(userID, fileName, info.Size(), "video", w, h, dur, f)
}

// OpenVideoComparisonDownload opens the owner's side-by-side comparison MP4 with Range support.
func (s *Service) OpenVideoComparisonDownload(userID, runID, rangeHeader string) (*ResourceStream, error) {
	if !s.loadVideoAgentSettings().ComparisonExportEnabled {
		return nil, BadAuthRequest("后台已关闭并排对比片导出")
	}
	run, err := s.repo.VideoReplicationRunForUser(userID, runID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻任务不存在")
		}
		return nil, err
	}
	compID := strings.TrimSpace(run.ComparisonResourceID)
	if compID == "" {
		return nil, NotFound("对比视频尚未生成")
	}
	return s.OpenResourceRange(userID, compID, rangeHeader)
}

// --- Voices (consentConfirmed=true, 5~30s, <=10MB) ---

func (s *Service) ListVideoReplicationVoices(userID string) ([]model.VideoReplicationVoice, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	return s.repo.ListVideoReplicationVoicesForUser(userID)
}

func (s *Service) CreateVideoReplicationVoice(userID string, req CreateVideoReplicationVoiceRequest) (*model.VideoReplicationVoice, error) {
	if err := s.RequireFeature(FeatureVideoReplication); err != nil {
		return nil, err
	}
	if !s.loadVideoAgentSettings().VoiceCloningEnabled {
		return nil, BadAuthRequest("后台已关闭音色克隆")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	if !req.ConsentConfirmed {
		return nil, BadAuthRequest("克隆声音必须勾选并确认本人授权（consentConfirmed=true）")
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return nil, BadAuthRequest("音色名称不能为空")
	}

	durationMs := req.DurationMs
	sizeBytes := req.SizeBytes
	sampleID := strings.TrimSpace(req.SampleResourceID)
	if sampleID != "" {
		res, err := s.repo.ResourceForUser(userID, sampleID)
		if err != nil || res == nil {
			return nil, NotFound("音色样本文件不存在或无权访问")
		}
		if res.Size > 0 {
			sizeBytes = res.Size
		}
		if res.DurationMs > 0 {
			durationMs = res.DurationMs
		}
	}
	if sizeBytes > VideoReplicationVoiceMaxSizeBytes {
		return nil, BadAuthRequest("音色样本大小不能超过 10MB")
	}
	if durationMs < VideoReplicationVoiceMinDurationMs || durationMs > VideoReplicationVoiceMaxDurationMs {
		return nil, BadAuthRequest("音色样本时长必须在 5 到 30 秒之间")
	}
	if strings.TrimSpace(req.MetadataJSON) != "" && !json.Valid([]byte(req.MetadataJSON)) {
		return nil, BadAuthRequest("metadataJson 必须是合法 JSON")
	}
	now := time.Now().UTC()
	consentAt := now
	voice := &model.VideoReplicationVoice{
		ID:               newID(),
		UserID:           userID,
		Name:             truncateRunes(name, 120),
		Provider:         strings.TrimSpace(req.Provider),
		ProviderVoiceID:  strings.TrimSpace(req.ProviderVoiceID),
		SampleResourceID: sampleID,
		DurationMs:       durationMs,
		ConsentConfirmed: true,
		ConsentAt:        &consentAt,
		MetadataJSON:     strings.TrimSpace(req.MetadataJSON),
		Status:           "ready",
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	if err := s.repo.CreateVideoReplicationVoice(voice); err != nil {
		return nil, err
	}
	return voice, nil
}

func (s *Service) DeleteVideoReplicationVoice(userID, voiceID string) error {
	if err := s.repo.DeleteVideoReplicationVoiceForUser(userID, voiceID); err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return NotFound("音色不存在")
		}
		return err
	}
	return nil
}
