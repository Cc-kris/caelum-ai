package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/outbound"
	"yingce/backend/internal/repository"

	"gorm.io/gorm"
)

const (
	// ReasonDouyinMediaExpired indicates an upstream Douyin media link returned 403/404/410 or is missing.
	ReasonDouyinMediaExpired ErrorReason = "DOUYIN_MEDIA_EXPIRED"

	douyinDefaultEndpoint     = "https://api.sandbase.ai/v1/api/douyin/billboard/hot-total-video-list"
	douyinSyncCheckInterval   = time.Minute
	douyinSyncLockTTL         = 5 * time.Minute
	douyinSyncHTTPTimeout     = 20 * time.Second
	douyinCoverHTTPTimeout    = 20 * time.Second
	douyinMediaHTTPTimeout    = 3 * time.Minute
	douyinMaxResponseBytes    = 5 << 20
	douyinMaxCoverBytes       = 10 << 20
	douyinDefaultIntervalMins = 60
	douyinMinIntervalMins     = 5
	douyinMaxIntervalMins     = 7 * 24 * 60
	douyinDefaultMaxItems     = 50
	douyinMaxItemsLimit       = 200
	douyinDefaultCategory     = "hot-total"
	douyinSystemResourceOwner = "system"
)

var douyinByteRangePattern = regexp.MustCompile(`^bytes=([0-9]+-[0-9]*|-[0-9]+)$`)

// DouyinHotListFilter represents query parameters for listing public Douyin hot items.
type DouyinHotListFilter struct {
	Category string
	Period   string
	Sort     string
	Query    string
	Page     int
	PageSize int
}

// DouyinHotItemView enriches a hot item with user-scoped bookmark status.
type DouyinHotItemView struct {
	model.DouyinHotItem
	Bookmarked bool `json:"bookmarked"`
}

// DouyinHotListResult is the paginated response for GET /api/douyin/hot.
type DouyinHotListResult struct {
	Items    []DouyinHotItemView `json:"items"`
	Total    int64               `json:"total"`
	Page     int                 `json:"page"`
	PageSize int                 `json:"pageSize"`
}

// DouyinBookmarkResult is returned by POST /api/douyin/hot/:id/bookmark.
type DouyinBookmarkResult struct {
	ItemID     string `json:"itemId"`
	Bookmarked bool   `json:"bookmarked"`
}

// DouyinSyncConfigInput defines one editable category sync config item.
type DouyinSyncConfigInput struct {
	Category        string `json:"category"`
	Label           string `json:"label"`
	Enabled         bool   `json:"enabled"`
	IntervalMinutes int    `json:"intervalMinutes"`
	MaxItems        int    `json:"maxItems"`
	ParamsJSON      string `json:"paramsJson"`
}

// DouyinAdminConfigUpdateInput is the request body for PUT /api/admin/douyin/config.
type DouyinAdminConfigUpdateInput struct {
	Categories []DouyinSyncConfigInput `json:"categories"`
}

// DouyinAdminConfigView is the response payload for GET/PUT /api/admin/douyin/config.
type DouyinAdminConfigView struct {
	SandbaseConfigured bool                     `json:"sandbaseConfigured"`
	Categories         []model.DouyinSyncConfig `json:"categories"`
}

// DouyinSyncRequest is the request body for POST /api/admin/douyin/sync.
type DouyinSyncRequest struct {
	Category string `json:"category"`
}

// DouyinSyncResult summarizes a manual sync trigger.
type DouyinSyncResult struct {
	Skipped bool                  `json:"skipped"`
	Reason  string                `json:"reason,omitempty"`
	Runs    []model.DouyinSyncRun `json:"runs"`
}

// DouyinSyncRunListResult is the paginated response for GET /api/admin/douyin/runs.
type DouyinSyncRunListResult struct {
	Items    []model.DouyinSyncRun `json:"items"`
	Total    int64                 `json:"total"`
	Page     int                   `json:"page"`
	PageSize int                   `json:"pageSize"`
}

// DouyinBlockItemInput is the request body for PATCH /api/admin/douyin/items/:id/block.
type DouyinBlockItemInput struct {
	Blocked bool `json:"blocked"`
}

// DouyinMediaStream wraps either a locally cached resource stream (supports http.ServeContent)
// or a proxied upstream HTTP response.
type DouyinMediaStream struct {
	LocalResource *model.Resource
	LocalFile     *os.File
	LocalStream   *ResourceStream
	ProxyResponse *http.Response
}

// Close releases underlying file handles or HTTP response bodies.
func (ms *DouyinMediaStream) Close() {
	if ms == nil {
		return
	}
	if ms.LocalFile != nil {
		_ = ms.LocalFile.Close()
		ms.LocalFile = nil
	}
	if ms.LocalStream != nil && ms.LocalStream.Body != nil {
		_ = ms.LocalStream.Body.Close()
		ms.LocalStream = nil
	}
	if ms.ProxyResponse != nil && ms.ProxyResponse.Body != nil {
		_ = ms.ProxyResponse.Body.Close()
		ms.ProxyResponse = nil
	}
}

func sandbaseAPIKey() string {
	return strings.TrimSpace(os.Getenv("SANDBASE_API_KEY"))
}

func sandbaseEndpoint() string {
	if raw := strings.TrimSpace(os.Getenv("SANDBASE_URL")); raw != "" {
		return raw
	}
	return douyinDefaultEndpoint
}

func sanitizeDouyinErrorMessage(msg string) string {
	cleaned := strings.TrimSpace(msg)
	if key := sandbaseAPIKey(); key != "" {
		cleaned = strings.ReplaceAll(cleaned, key, "[REDACTED]")
	}
	return cleaned
}

func newDouyinMediaExpiredError(message string) *AppError {
	if strings.TrimSpace(message) == "" {
		message = "原视频链接已过期或不可访问，请重新同步榜单或查看源作品"
	}
	err := NewAppError(http.StatusGone, message)
	err.Reason = ReasonDouyinMediaExpired
	return err
}

// startDouyinSyncWorker starts the periodic Sandbase sync loop when SANDBASE_API_KEY is configured.
// When empty, it logs an info message once and exits cleanly without affecting other modules.
func (s *Service) startDouyinSyncWorker(ctx context.Context) {
	if s == nil {
		return
	}
	s.initCommerceServices()
	if sandbaseAPIKey() == "" {
		if s.commerce.douyinSkipLogged.CompareAndSwap(false, true) {
			slog.Info("douyin sync worker skipped: SANDBASE_API_KEY not configured")
		}
		return
	}
	_ = ctx
	s.runWorkerLoop(func(loopCtx context.Context) {
		ticker := time.NewTicker(douyinSyncCheckInterval)
		defer ticker.Stop()
		for {
			if s.commerce.draining.Load() || s.IsDraining() {
				return
			}
			s.runDueDouyinSyncs(loopCtx)
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
			}
		}
	})
}

func (s *Service) runDueDouyinSyncs(ctx context.Context) {
	if s == nil || s.repo == nil || sandbaseAPIKey() == "" {
		return
	}
	configs, err := s.repo.ListDouyinSyncConfigs()
	if err != nil {
		slog.Warn("douyin sync config load failed", "error", err)
		return
	}
	now := time.Now()
	for _, cfg := range configs {
		if ctx.Err() != nil || s.commerce.draining.Load() || s.IsDraining() {
			return
		}
		if !cfg.Enabled || !isDouyinSyncDue(cfg, now) {
			continue
		}
		if _, err := s.syncDouyinCategory(ctx, cfg, "scheduled"); err != nil {
			var appErr *AppError
			if errors.As(err, &appErr) && appErr.Status == http.StatusConflict {
				continue
			}
			slog.Warn("douyin scheduled sync failed", "category", cfg.Category, "error", sanitizeDouyinErrorMessage(err.Error()))
		}
	}
}

func isDouyinSyncDue(cfg model.DouyinSyncConfig, now time.Time) bool {
	if cfg.LastSyncedAt == nil || cfg.LastSyncedAt.IsZero() {
		return true
	}
	interval := cfg.IntervalMinutes
	if interval < douyinMinIntervalMins {
		interval = douyinDefaultIntervalMins
	}
	return !cfg.LastSyncedAt.Add(time.Duration(interval) * time.Minute).After(now)
}

func (s *Service) acquireDouyinCategoryLock(ctx context.Context, category string) (func(), bool, error) {
	s.initCommerceServices()
	lockKey := "douyin:sync:" + category
	var distRelease func()
	if s.coordinator != nil {
		release, acquired, err := s.coordinator.Acquire(ctx, lockKey, 1, douyinSyncLockTTL)
		if err != nil {
			return nil, false, err
		}
		if !acquired {
			return nil, false, nil
		}
		distRelease = release
	}
	s.commerce.douyinSyncMu.Lock()
	if s.commerce.douyinSyncBusy[category] {
		s.commerce.douyinSyncMu.Unlock()
		if distRelease != nil {
			distRelease()
		}
		return nil, false, nil
	}
	s.commerce.douyinSyncBusy[category] = true
	s.commerce.douyinSyncMu.Unlock()

	return func() {
		s.commerce.douyinSyncMu.Lock()
		delete(s.commerce.douyinSyncBusy, category)
		s.commerce.douyinSyncMu.Unlock()
		if distRelease != nil {
			distRelease()
		}
	}, true, nil
}

// ListDouyinHotItems returns unblocked hot items with pagination, period/sort/keyword filters,
// and user-scoped bookmark flags.
func (s *Service) ListDouyinHotItems(userID string, filter DouyinHotListFilter) (*DouyinHotListResult, error) {
	page := filter.Page
	if page < 1 {
		page = 1
	}
	pageSize := filter.PageSize
	if pageSize < 1 {
		pageSize = 20
	}
	if pageSize > 100 {
		pageSize = 100
	}
	period := strings.ToLower(strings.TrimSpace(filter.Period))
	switch period {
	case "", "24h", "7d", "30d":
	default:
		return nil, BadAuthRequest("period 仅支持 24h、7d 或 30d")
	}
	sortBy := strings.ToLower(strings.TrimSpace(filter.Sort))
	switch sortBy {
	case "", "sales", "digg", "latest":
	default:
		return nil, BadAuthRequest("sort 仅支持 sales、digg 或 latest")
	}

	items, total, err := s.repo.ListPublicDouyinHotItems(repository.DouyinHotItemListFilter{
		Category: filter.Category,
		Period:   period,
		Sort:     sortBy,
		Query:    filter.Query,
		Page:     page,
		PageSize: pageSize,
	}, time.Now())
	if err != nil {
		return nil, err
	}

	ids := make([]string, 0, len(items))
	for i := range items {
		ids = append(ids, items[i].ID)
	}
	bookmarkedMap, err := s.repo.DouyinBookmarkedItemIDs(userID, ids)
	if err != nil {
		return nil, err
	}

	views := make([]DouyinHotItemView, len(items))
	for i := range items {
		views[i] = DouyinHotItemView{
			DouyinHotItem: items[i],
			Bookmarked:    bookmarkedMap[items[i].ID],
		}
	}
	return &DouyinHotListResult{
		Items:    views,
		Total:    total,
		Page:     page,
		PageSize: pageSize,
	}, nil
}

// GetDouyinHotItem loads a single hot item by ID regardless of blocked status
// so video replication projects referencing douyin_item_id stay readable.
func (s *Service) GetDouyinHotItem(id string) (*model.DouyinHotItem, error) {
	item, err := s.repo.GetDouyinHotItem(id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("爆款视频不存在")
		}
		return nil, err
	}
	return item, nil
}

// GetDouyinHotAnalysis returns the structured breakdown analysis report for a hot item.
func (s *Service) GetDouyinHotAnalysis(id string) (*model.DouyinHotAnalysis, error) {
	item, err := s.GetDouyinHotItem(id)
	if err != nil {
		return nil, err
	}
	analysis, err := s.repo.GetDouyinHotAnalysisByItemID(item.ID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("拆解报告尚未生成")
		}
		return nil, err
	}
	return analysis, nil
}

// ToggleDouyinBookmark toggles a user's bookmark on a hot item.
func (s *Service) ToggleDouyinBookmark(userID string, itemID string) (*DouyinBookmarkResult, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	item, err := s.GetDouyinHotItem(itemID)
	if err != nil {
		return nil, err
	}
	bookmarked, err := s.repo.ToggleDouyinBookmark(userID, item.ID, newID(), time.Now().UTC())
	if err != nil {
		return nil, err
	}
	return &DouyinBookmarkResult{
		ItemID:     item.ID,
		Bookmarked: bookmarked,
	}, nil
}

// OpenDouyinHotMedia serves a hot video from local cached resource storage when available,
// or proxies the remote video_url through internal/outbound while forwarding Range headers.
// Upstream 403/404/410 responses map to HTTP 410 with reason DOUYIN_MEDIA_EXPIRED.
func (s *Service) OpenDouyinHotMedia(ctx context.Context, id string, rangeHeader string) (*DouyinMediaStream, error) {
	item, err := s.GetDouyinHotItem(id)
	if err != nil {
		return nil, err
	}
	rangeHeader = strings.TrimSpace(rangeHeader)
	if rangeHeader != "" && (len(rangeHeader) > 64 || !douyinByteRangePattern.MatchString(rangeHeader)) {
		return nil, NewAppError(http.StatusRequestedRangeNotSatisfiable, "不支持该播放范围")
	}

	if resID := strings.TrimSpace(item.CachedVideoResourceID); resID != "" {
		if stream, cacheErr := s.openDouyinCachedVideo(resID, rangeHeader); cacheErr == nil && stream != nil {
			return stream, nil
		}
	}

	videoURL := strings.TrimSpace(item.VideoURL)
	if videoURL == "" {
		return nil, newDouyinMediaExpiredError("原视频链接缺失，请重新同步榜单或查看源作品")
	}
	parsed, err := outbound.ValidateOutboundURL(videoURL)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, BadAuthRequest("视频地址无效")
	}
	outbound.ApplyDefaultOutboundHeaders(req)
	if rangeHeader != "" {
		req.Header.Set("Range", rangeHeader)
	}
	client := outbound.OutboundHTTPClient(douyinMediaHTTPTimeout)
	resp, err := client.Do(req)
	if err != nil {
		return nil, WrapAppError(http.StatusBadGateway, "暂时无法读取视频，请稍后重试", err)
	}
	if resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone {
		_ = resp.Body.Close()
		return nil, newDouyinMediaExpiredError("原视频链接已过期，请重新同步榜单或查看源作品")
	}
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
		_ = resp.Body.Close()
		return nil, NewAppError(http.StatusBadGateway, fmt.Sprintf("视频上游返回异常状态 %d", resp.StatusCode))
	}
	return &DouyinMediaStream{ProxyResponse: resp}, nil
}

func (s *Service) openDouyinCachedVideo(resourceID string, rangeHeader string) (*DouyinMediaStream, error) {
	resource, err := s.repo.Resource(resourceID)
	if err != nil || resource == nil || resource.Status != model.ResourceStatusReady {
		return nil, errors.New("cached video unavailable")
	}
	resource.Provider = normalizedResourceProvider(resource.Provider)
	if resource.Provider == "local" {
		filePath := s.resourceObjectPath(resource.ObjectKey)
		f, openErr := os.Open(filePath)
		if openErr != nil {
			return nil, openErr
		}
		return &DouyinMediaStream{LocalResource: resource, LocalFile: f}, nil
	}
	stream, err := s.openResourceRange(resource.UserID, resource, rangeHeader)
	if err != nil {
		return nil, err
	}
	return &DouyinMediaStream{LocalResource: resource, LocalStream: stream}, nil
}

// AdminGetDouyinConfig returns whether SANDBASE_API_KEY is configured and all category sync configs.
func (s *Service) AdminGetDouyinConfig(actor *model.User) (*DouyinAdminConfigView, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	configs, err := s.repo.ListDouyinSyncConfigs()
	if err != nil {
		return nil, err
	}
	return &DouyinAdminConfigView{
		SandbaseConfigured: sandbaseAPIKey() != "",
		Categories:         configs,
	}, nil
}

// AdminUpdateDouyinConfig validates and persists category sync settings.
func (s *Service) AdminUpdateDouyinConfig(actor *model.User, input DouyinAdminConfigUpdateInput) (*DouyinAdminConfigView, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	seen := make(map[string]struct{}, len(input.Categories))
	rows := make([]model.DouyinSyncConfig, 0, len(input.Categories))
	for _, item := range input.Categories {
		category := strings.TrimSpace(item.Category)
		if category == "" || len(category) > 64 {
			return nil, BadAuthRequest("category 不能为空且长度不能超过 64")
		}
		if _, dup := seen[category]; dup {
			return nil, BadAuthRequest("category 不能重复：" + category)
		}
		seen[category] = struct{}{}
		interval := item.IntervalMinutes
		if interval <= 0 {
			interval = douyinDefaultIntervalMins
		}
		if interval < douyinMinIntervalMins {
			interval = douyinMinIntervalMins
		}
		if interval > douyinMaxIntervalMins {
			interval = douyinMaxIntervalMins
		}
		maxItems := item.MaxItems
		if maxItems <= 0 {
			maxItems = douyinDefaultMaxItems
		}
		if maxItems > douyinMaxItemsLimit {
			maxItems = douyinMaxItemsLimit
		}
		paramsJSON := strings.TrimSpace(item.ParamsJSON)
		if paramsJSON != "" && !json.Valid([]byte(paramsJSON)) {
			return nil, BadAuthRequest("paramsJson 必须是合法 JSON：" + category)
		}
		rows = append(rows, model.DouyinSyncConfig{
			ID:              newID(),
			Category:        category,
			Label:           strings.TrimSpace(item.Label),
			Enabled:         item.Enabled,
			IntervalMinutes: interval,
			MaxItems:        maxItems,
			ParamsJSON:      paramsJSON,
			CreatedAt:       now,
			UpdatedAt:       now,
		})
	}
	saved, err := s.repo.SaveDouyinSyncConfigs(rows)
	if err != nil {
		return nil, err
	}
	return &DouyinAdminConfigView{
		SandbaseConfigured: sandbaseAPIKey() != "",
		Categories:         saved,
	}, nil
}

// AdminListDouyinSyncRuns returns paginated sync execution logs.
func (s *Service) AdminListDouyinSyncRuns(actor *model.User, page int, pageSize int) (*DouyinSyncRunListResult, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	}
	if pageSize > 100 {
		pageSize = 100
	}
	runs, total, err := s.repo.ListDouyinSyncRuns(page, pageSize)
	if err != nil {
		return nil, err
	}
	return &DouyinSyncRunListResult{
		Items:    runs,
		Total:    total,
		Page:     page,
		PageSize: pageSize,
	}, nil
}

// AdminSetDouyinItemBlocked updates only the blocked flag so referencing replications stay intact.
func (s *Service) AdminSetDouyinItemBlocked(actor *model.User, id string, blocked bool) (*model.DouyinHotItem, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	item, err := s.repo.UpdateDouyinHotItemBlocked(id, blocked, time.Now().UTC())
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("爆款视频不存在")
		}
		return nil, err
	}
	return item, nil
}

// AdminTriggerDouyinSync manually triggers a sync for one category or all enabled categories.
// When SANDBASE_API_KEY is unset it returns Skipped=true with no error.
func (s *Service) AdminTriggerDouyinSync(ctx context.Context, actor *model.User, req DouyinSyncRequest) (*DouyinSyncResult, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	if sandbaseAPIKey() == "" {
		return &DouyinSyncResult{
			Skipped: true,
			Reason:  "SANDBASE_API_KEY 未配置，已跳过外部同步",
			Runs:    []model.DouyinSyncRun{},
		}, nil
	}

	var targets []model.DouyinSyncConfig
	category := strings.TrimSpace(req.Category)
	if category != "" {
		cfg, err := s.repo.GetDouyinSyncConfigByCategory(category)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			targets = []model.DouyinSyncConfig{{
				Category:        category,
				Enabled:         true,
				IntervalMinutes: douyinDefaultIntervalMins,
				MaxItems:        douyinDefaultMaxItems,
			}}
		} else if err != nil {
			return nil, err
		} else {
			targets = []model.DouyinSyncConfig{*cfg}
		}
	} else {
		configs, err := s.repo.ListDouyinSyncConfigs()
		if err != nil {
			return nil, err
		}
		for _, cfg := range configs {
			if cfg.Enabled {
				targets = append(targets, cfg)
			}
		}
		if len(targets) == 0 {
			targets = []model.DouyinSyncConfig{{
				Category:        douyinDefaultCategory,
				Enabled:         true,
				IntervalMinutes: douyinDefaultIntervalMins,
				MaxItems:        douyinDefaultMaxItems,
			}}
		}
	}

	runs := make([]model.DouyinSyncRun, 0, len(targets))
	for _, cfg := range targets {
		run, err := s.syncDouyinCategory(ctx, cfg, "manual")
		if err != nil {
			return nil, err
		}
		if run != nil {
			runs = append(runs, *run)
		}
	}
	return &DouyinSyncResult{Skipped: false, Runs: runs}, nil
}

func (s *Service) syncDouyinCategory(ctx context.Context, cfg model.DouyinSyncConfig, triggerType string) (*model.DouyinSyncRun, error) {
	category := strings.TrimSpace(cfg.Category)
	if category == "" {
		category = douyinDefaultCategory
	}
	release, acquired, err := s.acquireDouyinCategoryLock(ctx, category)
	if err != nil {
		return nil, WrapAppError(http.StatusInternalServerError, "获取同步锁失败", err)
	}
	if !acquired {
		conflict := NewAppError(http.StatusConflict, "该类目正在同步中，请稍后重试")
		conflict.Retryable = true
		return nil, conflict
	}
	defer release()

	startedAt := time.Now().UTC()
	run := &model.DouyinSyncRun{
		ID:          newID(),
		Category:    category,
		TriggerType: triggerType,
		Status:      "running",
		StartedAt:   startedAt,
		CreatedAt:   startedAt,
	}
	if err := s.repo.CreateDouyinSyncRun(run); err != nil {
		return nil, err
	}

	fetchedItems, fetchErr := s.fetchSandbaseCategoryItems(ctx, cfg)
	if fetchErr != nil {
		safeErr := sanitizeDouyinErrorMessage(fetchErr.Error())
		finishedAt := time.Now().UTC()
		_ = s.repo.FinishDouyinSyncRun(run.ID, "failed", 0, 0, safeErr, finishedAt)
		run.Status = "failed"
		run.ErrorMessage = safeErr
		run.FinishedAt = &finishedAt
		return run, nil
	}

	upserted := 0
	now := time.Now().UTC()
	for i := range fetchedItems {
		item := fetchedItems[i]
		item.ID = newID()
		item.Category = category
		item.SyncedAt = &now
		item.CreatedAt = now
		item.UpdatedAt = now
		saved, _, upsertErr := s.repo.UpsertDouyinHotItem(&item)
		if upsertErr != nil {
			slog.Warn("douyin item upsert failed", "category", category, "externalId", item.ExternalID, "error", upsertErr)
			continue
		}
		upserted++
		if saved.CoverResourceID == "" && strings.TrimSpace(saved.CoverURL) != "" {
			if coverResID, coverErr := s.cacheDouyinCoverResource(ctx, saved.CoverURL, saved.ExternalID); coverErr != nil {
				slog.Warn("douyin cover cache failed", "itemId", saved.ID, "error", sanitizeDouyinErrorMessage(coverErr.Error()))
			} else if coverResID != "" {
				_ = s.repo.UpdateDouyinHotItemCoverResource(saved.ID, coverResID, time.Now().UTC())
			}
		}
	}

	finishedAt := time.Now().UTC()
	_ = s.repo.UpdateDouyinSyncConfigLastSynced(category, finishedAt)
	_ = s.repo.FinishDouyinSyncRun(run.ID, "succeeded", len(fetchedItems), upserted, "", finishedAt)
	run.Status = "succeeded"
	run.FetchedCount = len(fetchedItems)
	run.UpsertedCount = upserted
	run.FinishedAt = &finishedAt
	return run, nil
}

func (s *Service) fetchSandbaseCategoryItems(ctx context.Context, cfg model.DouyinSyncConfig) ([]model.DouyinHotItem, error) {
	apiKey := sandbaseAPIKey()
	if apiKey == "" {
		return nil, errors.New("SANDBASE_API_KEY not configured")
	}
	endpoint := sandbaseEndpoint()
	parsedURL, err := outbound.ValidateOutboundURL(endpoint)
	if err != nil {
		return nil, fmt.Errorf("SandBase 地址校验失败：%s", sanitizeDouyinErrorMessage(err.Error()))
	}

	maxItems := cfg.MaxItems
	if maxItems <= 0 {
		maxItems = douyinDefaultMaxItems
	}
	if maxItems > 50 {
		maxItems = 50
	}
	payload := map[string]any{
		"page":      1,
		"page_size": maxItems,
		"sub_type":  1001,
		"tags":      []string{},
		"keyword":   "",
	}
	if rawParams := strings.TrimSpace(cfg.ParamsJSON); rawParams != "" {
		var overrides map[string]any
		if json.Unmarshal([]byte(rawParams), &overrides) == nil {
			for k, v := range overrides {
				payload[k] = v
			}
		}
	}
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, errors.New("序列化同步请求失败")
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, parsedURL.String(), bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, errors.New("构造同步请求失败")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+apiKey)
	outbound.ApplyDefaultOutboundHeaders(req)

	client := outbound.OutboundHTTPClient(douyinSyncHTTPTimeout)
	resp, err := client.Do(req)
	if err != nil {
		return nil, errors.New("连接 SandBase 失败或超时")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("SandBase HTTP %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, douyinMaxResponseBytes))
	if err != nil {
		return nil, errors.New("读取 SandBase 响应失败")
	}
	return parseSandbaseHotItems(raw, cfg.Category)
}

type sandbaseEnvelope struct {
	Code    *int `json:"code"`
	Outputs []struct {
		Data struct {
			Code *int `json:"code"`
			Data struct {
				Objs []sandbaseVideoObj `json:"objs"`
			} `json:"data"`
		} `json:"data"`
	} `json:"outputs"`
}

type sandbaseVideoObj struct {
	ID           string  `json:"id"`
	Title        string  `json:"title"`
	Nick         string  `json:"nick"`
	Avatar       string  `json:"avatar"`
	ItemURL      string  `json:"item_url"`
	VideoURL     string  `json:"video_url"`
	Cover        string  `json:"cover"`
	Duration     int64   `json:"duration"`
	DurationMs   int64   `json:"duration_ms"`
	Plays        float64 `json:"plays"`
	SalesScore   float64 `json:"sales_score"`
	Likes        int64   `json:"likes"`
	DiggCount    int64   `json:"digg_count"`
	Comments     int64   `json:"comments"`
	CommentCount int64   `json:"comment_count"`
	Shares       int64   `json:"shares"`
	ShareCount   int64   `json:"share_count"`
	CreateTime   int64   `json:"create_time"`
}

func parseSandbaseHotItems(raw []byte, category string) ([]model.DouyinHotItem, error) {
	var env sandbaseEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, errors.New("SandBase 响应格式异常")
	}
	if env.Code != nil && *env.Code != 0 && *env.Code != 200 {
		return nil, fmt.Errorf("SandBase code %d", *env.Code)
	}
	if len(env.Outputs) == 0 || env.Outputs[0].Data.Code == nil {
		return nil, errors.New("SandBase 响应缺少 outputs")
	}
	if *env.Outputs[0].Data.Code != 0 {
		return nil, fmt.Errorf("SandBase 业务错误 %d", *env.Outputs[0].Data.Code)
	}
	objs := env.Outputs[0].Data.Data.Objs
	items := make([]model.DouyinHotItem, 0, len(objs))
	for _, obj := range objs {
		extID := strings.TrimSpace(obj.ID)
		if extID == "" {
			continue
		}
		videoURL := strings.TrimSpace(obj.ItemURL)
		if videoURL == "" {
			videoURL = strings.TrimSpace(obj.VideoURL)
		}
		durationMs := obj.DurationMs
		if durationMs <= 0 && obj.Duration > 0 {
			durationMs = obj.Duration
		}
		salesScore := obj.SalesScore
		if salesScore <= 0 && obj.Plays > 0 {
			salesScore = obj.Plays
		}
		diggCount := obj.DiggCount
		if diggCount <= 0 && obj.Likes > 0 {
			diggCount = obj.Likes
		}
		commentCount := obj.CommentCount
		if commentCount <= 0 && obj.Comments > 0 {
			commentCount = obj.Comments
		}
		shareCount := obj.ShareCount
		if shareCount <= 0 && obj.Shares > 0 {
			shareCount = obj.Shares
		}
		var publishedAt *time.Time
		if obj.CreateTime > 0 {
			ts := time.Unix(obj.CreateTime, 0).UTC()
			publishedAt = &ts
		}
		rawObj, _ := json.Marshal(obj)
		items = append(items, model.DouyinHotItem{
			ExternalID:      extID,
			Category:        category,
			Title:           strings.TrimSpace(obj.Title),
			AuthorName:      strings.TrimSpace(obj.Nick),
			AuthorAvatarURL: strings.TrimSpace(obj.Avatar),
			VideoURL:        videoURL,
			CoverURL:        strings.TrimSpace(obj.Cover),
			DurationMs:      durationMs,
			SalesScore:      salesScore,
			DiggCount:       diggCount,
			CommentCount:    commentCount,
			ShareCount:      shareCount,
			RawJSON:         string(rawObj),
			PublishedAt:     publishedAt,
		})
	}
	return items, nil
}

func (s *Service) cacheDouyinCoverResource(ctx context.Context, rawCoverURL string, externalID string) (string, error) {
	parsed, err := outbound.ValidateOutboundURL(rawCoverURL)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return "", err
	}
	outbound.ApplyDefaultOutboundHeaders(req)
	client := outbound.OutboundHTTPClient(douyinCoverHTTPTimeout)
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("cover HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, douyinMaxCoverBytes+1))
	if err != nil {
		return "", err
	}
	if len(data) == 0 || len(data) > douyinMaxCoverBytes {
		return "", errors.New("cover size invalid")
	}
	mimeType := http.DetectContentType(data)
	ext := ".jpg"
	switch mimeType {
	case "image/png":
		ext = ".png"
	case "image/webp":
		ext = ".webp"
	case "image/gif":
		ext = ".gif"
	}
	resID := newID()
	objectKey := filepath.ToSlash(filepath.Join("douyin-covers", externalID+"-"+resID+ext))
	fullPath := filepath.Join(s.dataDir, "resources", filepath.FromSlash(objectKey))
	if err := writeLocalResourceObject(fullPath, bytes.NewReader(data)); err != nil {
		return "", err
	}
	now := time.Now().UTC()
	resource := &model.Resource{
		ID:        resID,
		UserID:    douyinSystemResourceOwner,
		Kind:      "image",
		Status:    model.ResourceStatusReady,
		Provider:  "local",
		ObjectKey: objectKey,
		MimeType:  mimeType,
		Size:      int64(len(data)),
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := s.repo.CreateResource(resource); err != nil {
		_ = os.Remove(fullPath)
		return "", err
	}
	return resource.ID, nil
}
