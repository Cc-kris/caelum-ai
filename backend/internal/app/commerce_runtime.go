package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const (
	commerceDefaultVideoAnalysisConcurrency = 2
	commerceDefaultClipRenderConcurrency    = 2
	commerceMinConcurrency                  = 1
	commerceMaxConcurrency                  = 4
	commerceDispatchInterval                = 1500 * time.Millisecond
	commerceDispatchMaxPerUserRound         = 3
	commerceDispatchUserScanLimit           = 50
	commerceDispatchLockTTL                 = 15 * time.Second
	commerceDrainTimeout                    = 90 * time.Second
	commerceDrainKillGrace                  = 2 * time.Second
)

var (
	errCommerceDraining = errors.New("电商运行时正在停机排空，暂不接收新任务")
)

// CommerceEnvHealth reports availability of optional local/external tools used
// by commerce workflows (video replication, clip rendering, browser extraction).
type CommerceEnvHealth struct {
	FFmpegReady    bool   `json:"ffmpegReady"`
	FFprobeReady   bool   `json:"ffprobeReady"`
	ChromiumReady  bool   `json:"chromiumReady"`
	Python3Ready   bool   `json:"python3Ready"`
	TesseractReady bool   `json:"tesseractReady"`
	WhisperReady   bool   `json:"whisperReady"`
	SandbaseReady  bool   `json:"sandbaseReady"`
	WebSearchReady bool   `json:"webSearchReady"`
	CheckedAt      string `json:"checkedAt"`
}

// commerceState stores isolated concurrency semaphores, tracked active jobs,
// dispatch wakeup channel, health probe snapshot, and drain state.
type commerceState struct {
	mu               sync.Mutex
	initialized      bool
	draining         atomic.Bool
	videoAnalysisSem chan struct{}
	clipRenderSem    chan struct{}
	dispatchWakeCh   chan struct{}
	clipWakeCh       chan struct{}
	activeCancels    map[string]context.CancelFunc
	activeJobsWg     sync.WaitGroup
	healthMu         sync.RWMutex
	healthProbe      CommerceEnvHealth
	tempDir          string
	douyinSkipLogged atomic.Bool
	douyinSyncMu     sync.Mutex
	douyinSyncBusy   map[string]bool
	vrEvents         vrEventHub
}

func envClampedInt(key string, fallback int, minVal int, maxVal int) int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(raw)
	if err != nil {
		return fallback
	}
	if parsed < minVal {
		return minVal
	}
	if parsed > maxVal {
		return maxVal
	}
	return parsed
}

// initCommerceServices initializes isolated semaphores, wake channel, and cancel registry.
func (s *Service) initCommerceServices() {
	if s == nil {
		return
	}
	s.commerce.mu.Lock()
	defer s.commerce.mu.Unlock()
	if s.commerce.initialized {
		return
	}
	videoConc := envClampedInt("CANVAS_VIDEO_ANALYSIS_CONCURRENCY", commerceDefaultVideoAnalysisConcurrency, commerceMinConcurrency, commerceMaxConcurrency)
	clipConc := envClampedInt("CANVAS_CLIP_RENDER_CONCURRENCY", commerceDefaultClipRenderConcurrency, commerceMinConcurrency, commerceMaxConcurrency)
	s.commerce.videoAnalysisSem = make(chan struct{}, videoConc)
	s.commerce.clipRenderSem = make(chan struct{}, clipConc)
	s.commerce.dispatchWakeCh = make(chan struct{}, 1)
	s.commerce.clipWakeCh = make(chan struct{}, 1)
	s.commerce.activeCancels = make(map[string]context.CancelFunc)
	s.commerce.douyinSyncBusy = make(map[string]bool)
	s.commerce.initialized = true
}

func (s *Service) startCommerceWorkers(ctx context.Context) {
	if s == nil || ctx == nil {
		return
	}
	s.initCommerceServices()
	if err := s.BootstrapCommerceRuntime(ctx); err != nil {
		slog.Warn("commerce runtime bootstrap failed", "error", err)
	}
	s.startCommerceDispatchWorker(ctx)
	s.startVideoReplicationWorker(ctx)
	s.startShopClipWorker(ctx)
	s.startDouyinSyncWorker(ctx)
	s.startMarketingScheduleWorker(ctx)
}

func (s *Service) StartCommerceWorkers(ctx context.Context) { s.startCommerceWorkers(ctx) }

func (s *Service) BeginCommerceDrain() { s.beginCommerceDrain() }

func (s *Service) DrainCommerceWorkers(ctx context.Context) error { return s.drainCommerceWorkers(ctx) }

func (s *Service) beginCommerceDrain() {
	if s == nil {
		return
	}
	s.commerce.draining.Store(true)
}

func (s *Service) drainCommerceWorkers(ctx context.Context) error {
	if s == nil {
		return nil
	}
	s.beginCommerceDrain()
	parent := ctx
	if parent == nil {
		parent = context.Background()
	}
	drainCtx, cancel := context.WithTimeout(parent, commerceDrainTimeout)
	defer cancel()

	done := make(chan struct{})
	go func() {
		s.commerce.activeJobsWg.Wait()
		close(done)
	}()

	select {
	case <-done:
		return nil
	case <-drainCtx.Done():
		s.cancelAllCommerceJobs()
		// Allow a short grace window so killed process groups can be reaped cleanly.
		grace := time.NewTimer(commerceDrainKillGrace)
		defer grace.Stop()
		select {
		case <-done:
		case <-grace.C:
		}
		return drainCtx.Err()
	}
}

func (s *Service) cancelAllCommerceJobs() {
	s.commerce.mu.Lock()
	cancels := make([]context.CancelFunc, 0, len(s.commerce.activeCancels))
	for _, fn := range s.commerce.activeCancels {
		if fn != nil {
			cancels = append(cancels, fn)
		}
	}
	s.commerce.mu.Unlock()
	for _, fn := range cancels {
		fn()
	}
}

// WakeCommerceDispatch nudges the bounded dispatcher to run a round immediately.
func (s *Service) WakeCommerceDispatch() {
	if s == nil {
		return
	}
	s.initCommerceServices()
	if s.commerce.draining.Load() {
		return
	}
	select {
	case s.commerce.dispatchWakeCh <- struct{}{}:
	default:
	}
}

// acquireVideoAnalysisSlot reserves one slot from the video analysis semaphore pool.
func (s *Service) acquireVideoAnalysisSlot(ctx context.Context) (func(), error) {
	s.initCommerceServices()
	return acquireCommerceSemSlot(ctx, s.commerce.videoAnalysisSem)
}

// acquireClipRenderSlot reserves one slot from the clip render semaphore pool.
func (s *Service) acquireClipRenderSlot(ctx context.Context) (func(), error) {
	s.initCommerceServices()
	return acquireCommerceSemSlot(ctx, s.commerce.clipRenderSem)
}

func acquireCommerceSemSlot(ctx context.Context, sem chan struct{}) (func(), error) {
	if ctx == nil {
		ctx = context.Background()
	}
	select {
	case sem <- struct{}{}:
		var once sync.Once
		return func() {
			once.Do(func() { <-sem })
		}, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// runTrackedCommerceProcess registers a commerce job with activeJobsWg and
// activeCancels so graceful drain can wait for or force-cancel it.
func (s *Service) runTrackedCommerceProcess(ctx context.Context, jobKey string, fn func(context.Context) error) error {
	if s == nil || fn == nil {
		return nil
	}
	s.initCommerceServices()
	if ctx == nil {
		ctx = context.Background()
	}
	key := strings.TrimSpace(jobKey)
	if key == "" {
		key = newID()
	}
	jobCtx, cancel := context.WithCancel(ctx)
	s.commerce.mu.Lock()
	if s.commerce.draining.Load() {
		s.commerce.mu.Unlock()
		cancel()
		return errCommerceDraining
	}
	s.commerce.activeJobsWg.Add(1)
	s.commerce.activeCancels[key] = cancel
	s.commerce.mu.Unlock()

	defer func() {
		cancel()
		s.commerce.mu.Lock()
		delete(s.commerce.activeCancels, key)
		s.commerce.mu.Unlock()
		s.commerce.activeJobsWg.Done()
	}()
	return fn(jobCtx)
}

// prepareCommerceProcessGroup isolates a child command in its own process group
// so cancel/timeout signals terminate the entire subprocess tree.
func prepareCommerceProcessGroup(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setpgid = true
}

// killCommerceProcessGroup sends SIGKILL to the entire process group of cmd.
func killCommerceProcessGroup(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	pid := cmd.Process.Pid
	if pid <= 0 {
		return nil
	}
	pgid, err := syscall.Getpgid(pid)
	if err != nil {
		pgid = pid
	}
	err = syscall.Kill(-pgid, syscall.SIGKILL)
	if errors.Is(err, syscall.ESRCH) {
		return nil
	}
	return err
}

// waitCommerceCommand waits for an already-started process group command and
// sends SIGKILL to -pgid immediately if ctx is canceled or times out.
func waitCommerceCommand(ctx context.Context, cmd *exec.Cmd) error {
	if cmd == nil {
		return nil
	}
	waitCh := make(chan error, 1)
	go func() {
		waitCh <- cmd.Wait()
	}()
	select {
	case err := <-waitCh:
		return err
	case <-ctx.Done():
		_ = killCommerceProcessGroup(cmd)
		<-waitCh
		return ctx.Err()
	}
}

// CommerceEnvHealth returns the latest cached environment probe snapshot.
func (s *Service) CommerceEnvHealth() CommerceEnvHealth {
	if s == nil {
		return CommerceEnvHealth{}
	}
	s.commerce.healthMu.RLock()
	defer s.commerce.healthMu.RUnlock()
	return s.commerce.healthProbe
}

func commerceChromiumPath() string {
	return firstNonEmpty(strings.TrimSpace(os.Getenv("CANVAS_CHROMIUM_PATH")), strings.TrimSpace(os.Getenv("CANVAS_VIDEO_PARSER_CHROMIUM")), strings.TrimSpace(os.Getenv("CHROME_BIN")))
}

func probeCommerceEnvHealth() CommerceEnvHealth {
	hasAnyCmd := func(names ...string) bool {
		for _, name := range names {
			if strings.TrimSpace(name) == "" {
				continue
			}
			if _, err := exec.LookPath(name); err == nil {
				return true
			}
		}
		return false
	}
	hasAnyEnv := func(keys ...string) bool {
		for _, key := range keys {
			if strings.TrimSpace(os.Getenv(key)) != "" {
				return true
			}
		}
		return false
	}
	chromium := commerceChromiumPath()
	chromiumReady := hasAnyCmd(chromium)
	if chromium == "" {
		chromiumReady = hasAnyCmd("chromium", "chromium-browser", "google-chrome", "google-chrome-stable")
	}
	return CommerceEnvHealth{
		FFmpegReady:    hasAnyCmd(firstNonEmpty(strings.TrimSpace(os.Getenv("CANVAS_FFMPEG_PATH")), "ffmpeg")),
		FFprobeReady:   hasAnyCmd("ffprobe"),
		ChromiumReady:  chromiumReady,
		Python3Ready:   hasAnyCmd("python3"),
		TesseractReady: hasAnyCmd("tesseract"),
		WhisperReady:   hasAnyEnv("CANVAS_WHISPER_BASE_URL"),
		SandbaseReady:  hasAnyEnv("SANDBASE_API_KEY"),
		WebSearchReady: hasAnyEnv("VOLC_WEB_SEARCH_API_KEY", "BRAVE_SEARCH_API_KEY"),
		CheckedAt:      time.Now().UTC().Format(time.RFC3339),
	}
}

// BootstrapCommerceRuntime cleans stale temporary directories, starts an async
// environment probe, and recovers expired analysis/clip leases (with refunds).
func (s *Service) BootstrapCommerceRuntime(ctx context.Context) error {
	if s == nil {
		return nil
	}
	s.initCommerceServices()

	tempRoot := strings.TrimSpace(s.commerce.tempDir)
	if tempRoot == "" {
		tempRoot = "/tmp"
	}
	if err := cleanupCommerceTempDirs(tempRoot); err != nil {
		slog.Warn("commerce temp dir cleanup warning", "dir", tempRoot, "error", err)
	}

	go func() {
		health := probeCommerceEnvHealth()
		s.commerce.healthMu.Lock()
		s.commerce.healthProbe = health
		s.commerce.healthMu.Unlock()
	}()

	if s.repo == nil {
		return nil
	}
	if err := s.EnsureMarketingPlatforms(); err != nil {
		slog.Warn("marketing default platforms seed failed", "error", err)
	}
	now := time.Now()
	expiredAnalyses, err := s.repo.ExpireOrphanedVideoReplicationAnalyses(now)
	if err != nil {
		return fmt.Errorf("回收过期视频复刻分析租约失败：%w", err)
	}
	for _, analysis := range expiredAnalyses {
		orderID := strings.TrimSpace(analysis.BillingOrderID)
		if orderID == "" {
			continue
		}
		if refundErr := s.taskBilling().RefundBilling(orderID, "视频复刻分析租约过期，服务启动时自动回收并退款"); refundErr != nil {
			slog.Warn("commerce orphaned analysis refund failed", "analysisId", analysis.ID, "orderId", orderID, "error", refundErr)
		}
	}
	expiredClips, err := s.repo.ExpireOrphanedShopClipAttempts(now)
	if err != nil {
		return fmt.Errorf("回收过期剪辑渲染租约失败：%w", err)
	}
	if len(expiredAnalyses) > 0 || expiredClips > 0 {
		slog.Info("commerce orphan leases recovered", "analyses", len(expiredAnalyses), "clipAttempts", expiredClips)
	}
	_ = ctx
	return nil
}

func cleanupCommerceTempDirs(root string) error {
	entries, err := os.ReadDir(root)
	if err != nil {
		return err
	}
	var errs []error
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasPrefix(name, "caelum-chromium-") && !strings.HasPrefix(name, "caelum-clip-") {
			continue
		}
		if entry.Type()&os.ModeSymlink != 0 || !entry.IsDir() {
			continue
		}
		target := filepath.Join(root, name)
		if removeErr := os.RemoveAll(target); removeErr != nil {
			errs = append(errs, removeErr)
		}
	}
	return errors.Join(errs...)
}

// startCommerceDispatchWorker registers the bounded FIFO batch/segment dispatcher loop.
func (s *Service) startCommerceDispatchWorker(ctx context.Context) {
	if s == nil {
		return
	}
	s.initCommerceServices()
	_ = ctx
	s.runWorkerLoop(func(loopCtx context.Context) {
		recovery := time.NewTicker(VideoReplicationAnalysisRenewInterval)
		defer recovery.Stop()
		var cursor commerceMediaSyncCursor
		s.recoverVideoAnalysisLeases()
		s.reconcileCommerceMedia(loopCtx, &cursor)
		ticker := time.NewTicker(commerceDispatchInterval)
		defer ticker.Stop()
		for {
			if s.commerce.draining.Load() || s.IsDraining() {
				return
			}
			s.dispatchCommerceBatch(loopCtx)
			select {
			case <-loopCtx.Done():
				return
			case <-recovery.C:
				s.recoverVideoAnalysisLeases()
				s.reconcileCommerceMedia(loopCtx, &cursor)
			case <-s.commerce.dispatchWakeCh:
			case <-ticker.C:
			}
		}
	})
}

// Advance past unrepairable results (e.g. no resource yet) so they cannot
// permanently occupy a whole page. Restart each scan after its last page.
type commerceMediaSyncCursor struct{ runID, taskID string }

func (s *Service) reconcileCommerceMedia(ctx context.Context, cursor *commerceMediaSyncCursor) {
	const limit = 50
	repo := s.repo.WithContext(ctx)
	runs, err := repo.VideoRunsNeedingMediaSync(cursor.runID, limit)
	if err != nil {
		slog.Warn("commerce video recovery scan failed", "error", err)
	} else {
		cursor.runID = ""
		for _, run := range runs {
			if ctx.Err() != nil || s.commerce.draining.Load() {
				return
			}
			if _, _, err := s.syncVideoReplicationRunStatus(run.UserID, run.ID); err != nil {
				slog.Warn("commerce video recovery sync failed", "runId", run.ID, "error", err)
			}
		}
		if len(runs) == limit {
			cursor.runID = runs[limit-1].ID
		}
	}
	tasks, err := repo.EcommerceTasksNeedingMediaSync(cursor.taskID, limit)
	if err != nil {
		slog.Warn("commerce execution recovery scan failed", "error", err)
		return
	}
	cursor.taskID = ""
	for i := range tasks {
		if ctx.Err() != nil || s.commerce.draining.Load() {
			return
		}
		if err := s.syncCommerceExecutionFromTask(&tasks[i]); err != nil {
			slog.Warn("commerce execution recovery sync failed", "taskId", tasks[i].ID, "error", err)
		}
	}
	if len(tasks) == limit {
		cursor.taskID = tasks[limit-1].ID
	}
}

func (s *Service) recoverVideoAnalysisLeases() {
	if s == nil || s.repo == nil {
		return
	}
	expired, err := s.repo.ExpireOrphanedVideoReplicationAnalyses(time.Now().UTC())
	if err != nil {
		slog.Warn("commerce analysis lease recovery failed", "error", err)
		return
	}
	for _, item := range expired {
		if item.BillingOrderID != "" {
			if err := s.taskBilling().RefundBilling(item.BillingOrderID, "视频复刻分析租约过期，后台周期回收并退款"); err != nil {
				slog.Warn("commerce orphaned analysis refund failed", "analysisId", item.ID, "orderId", item.BillingOrderID, "error", err)
			}
		}
	}
	segments, segmentErr := s.repo.CanceledVideoReplicationSegmentsWithOpenOrders(100)
	if segmentErr != nil {
		slog.Warn("commerce pending segment refund scan failed", "error", segmentErr)
	} else {
		for _, seg := range segments {
			if refundErr := s.taskBilling().RefundBilling(seg.BillingOrderID, "视频复刻分段取消退款重试"); refundErr != nil {
				slog.Warn("commerce segment refund retry failed", "segmentId", seg.ID, "orderId", seg.BillingOrderID, "error", refundErr)
			}
		}
	}
	retries, err := s.repo.FailedVideoReplicationAnalysesWithReservedOrders(100)
	if err != nil {
		slog.Warn("commerce pending analysis refund scan failed", "error", err)
		return
	}
	for _, item := range retries {
		if err := s.taskBilling().RefundBilling(item.BillingOrderID, "视频复刻分析退款重试"); err != nil {
			slog.Warn("commerce analysis refund retry failed", "analysisId", item.ID, "orderId", item.BillingOrderID, "error", err)
		}
	}
}

// dispatchCommerceBatch executes one bounded FIFO scheduling round across all
// pending commerce queues while reserving headroom below ActiveTaskLimit.
func (s *Service) dispatchCommerceBatch(ctx context.Context) int {
	if s == nil || s.repo == nil || s.commerce.draining.Load() || s.IsDraining() {
		return 0
	}
	if ctx == nil {
		ctx = context.Background()
	}
	policy, err := s.RuntimePolicy()
	if err != nil {
		slog.Warn("commerce dispatch runtime policy load failed", "error", err)
		return 0
	}
	userIDs, err := s.repo.PendingCommerceUserIDs(commerceDispatchUserScanLimit)
	if err != nil {
		slog.Warn("commerce dispatch scan pending users failed", "error", err)
		return 0
	}
	dispatched := 0
	for _, userID := range userIDs {
		if ctx.Err() != nil || s.commerce.draining.Load() || s.IsDraining() {
			break
		}
		dispatched += s.dispatchCommerceUserRound(ctx, userID, policy.Task.ActiveTaskLimit)
	}
	return dispatched
}

func (s *Service) dispatchCommerceUserRound(ctx context.Context, userID string, activeTaskLimit int) int {
	if s.coordinator != nil {
		release, acquired, err := s.coordinator.Acquire(ctx, "commerce:dispatch:"+userID, 1, commerceDispatchLockTTL)
		if err != nil {
			slog.Warn("commerce dispatch lock failed", "userId", userID, "error", err)
			return 0
		}
		if !acquired {
			return 0
		}
		defer release()
	}
	active, err := s.repo.ActiveTaskCountForUser(userID)
	if err != nil {
		slog.Warn("commerce dispatch active task count failed", "userId", userID, "error", err)
		return 0
	}
	budget := activeTaskLimit - 1 - int(active)
	if budget <= 0 {
		return 0
	}
	if budget > commerceDispatchMaxPerUserRound {
		budget = commerceDispatchMaxPerUserRound
	}

	dispatched := 0
	for i := 0; i < budget; i++ {
		if ctx.Err() != nil || s.commerce.draining.Load() || s.IsDraining() {
			break
		}
		item, err := s.repo.ClaimNextPendingCommerceItemForUser(userID)
		if err != nil {
			slog.Warn("commerce dispatch claim failed", "userId", userID, "error", err)
			break
		}
		if item == nil {
			break
		}
		req, buildErr := s.prepareCommerceDispatch(ctx, item)
		// Clipping may outlive a whitelist or spending limit change.
		if buildErr == nil && item.Kind == repository.CommercePendingVideoSegment {
			req.videoSegmentChargeLimit, buildErr = s.videoSegmentDispatchLimit(req.LogicalModelID, item.UnitMicrocredits)
		}
		if buildErr != nil {
			if failErr := s.repo.FailCommercePendingItem(item, "invalid_request", buildErr.Error()); failErr != nil {
				slog.Warn("commerce dispatch fail mark error", "itemId", item.ID, "error", failErr)
			}
			continue
		}
		task, createErr := s.CreateTask(userID, req)
		if createErr != nil {
			if isActiveTaskLimitError(createErr) {
				if rbErr := s.repo.RollbackCommercePendingItem(item); rbErr != nil {
					slog.Warn("commerce dispatch rollback failed", "itemId", item.ID, "error", rbErr)
				}
				break
			}
			code := "dispatch_failed"
			if isInsufficientBalanceError(createErr) {
				code = "insufficient_credits"
			}
			if failErr := s.repo.FailCommercePendingItem(item, code, createErr.Error()); failErr != nil {
				slog.Warn("commerce dispatch fail mark error", "itemId", item.ID, "error", failErr)
			}
			continue
		}
		if bindErr := s.repo.BindCommercePendingTask(item, task.ID, task.BillingOrderID); bindErr != nil {
			slog.Warn("commerce dispatch bind task failed", "itemId", item.ID, "taskId", task.ID, "error", bindErr)
			if _, cancelErr := s.taskLifecycle().cancelTaskWithIntent(context.WithoutCancel(ctx), userID, task.ID, model.TaskCancellationIntent{Source: model.TaskCancellationParentCancelled, ActorID: userID}); cancelErr != nil {
				slog.Error("commerce unbound task cancellation failed", "itemId", item.ID, "taskId", task.ID, "error", cancelErr)
			} else if !errors.Is(bindErr, repository.ErrCommerceBindingLost) {
				if err := s.repo.FailCommercePendingItem(item, "binding_failed", "任务绑定失败，已取消"); err != nil {
					slog.Error("commerce binding failure persistence failed", "itemId", item.ID, "error", err)
				}
			}
			continue
		}
		if item.Kind == repository.CommercePendingEcommerceExec {
			if syncErr := s.syncCommerceExecutionByTaskID(task.ID); syncErr != nil {
				slog.Warn("commerce execution post-bind sync failed", "itemId", item.ID, "taskId", task.ID, "error", syncErr)
			}
		}
		dispatched++
	}
	return dispatched
}

func (s *Service) videoSegmentDispatchLimit(modelID string, quoted int64) (*int64, error) {
	settings, err := s.loadVideoAgentSettingsStrict()
	if err != nil {
		return nil, err
	}
	if !settings.allowsVideoModel(modelID) {
		return nil, BadAuthRequest("所选视频模型未列入后台白名单")
	}
	if cap := settings.ModelConfigs[modelID].MaxSegmentMicrocredits; cap > 0 {
		quoted = min(quoted, cap)
	}
	return &quoted, nil
}

func (s *Service) buildCommerceDispatchTaskRequest(item *repository.CommercePendingItem) (CreateTaskRequest, error) {
	if item == nil {
		return CreateTaskRequest{}, errors.New("调度项为空")
	}
	mode := strings.ToLower(strings.TrimSpace(item.Mode))
	if mode == "" {
		if item.Kind == repository.CommercePendingVideoSegment {
			mode = "video"
		} else {
			mode = "image"
		}
	}
	taskType := "canvas_image"
	switch mode {
	case "video":
		taskType = "canvas_video"
	case "audio":
		taskType = "canvas_audio"
	case "text":
		taskType = "canvas_text"
	}

	feature := FeatureEcommerce
	switch item.Kind {
	case repository.CommercePendingShopBatch:
		feature = FeatureEcommerce
	case repository.CommercePendingVideoSegment:
		feature = FeatureVideoReplication
	case repository.CommercePendingEcommerceExec:
		if mode == "video" {
			feature = FeatureEcommerceVideo
		} else {
			feature = FeatureEcommerce
		}
	}

	input := map[string]any{
		"mode":   mode,
		"prompt": strings.TrimSpace(item.Prompt),
	}
	config := map[string]any{}
	mergeJSONObject(config, item.CommonConfigJSON)
	mergeJSONObject(config, item.OverrideJSON)
	mergeJSONObject(input, item.ParamsJSON)
	if existingCfg, ok := input["config"].(map[string]any); ok {
		maps.Copy(config, existingCfg)
	}

	if item.NegativePrompt != "" {
		config["negativePrompt"] = item.NegativePrompt
	}
	if item.Ratio != "" && stringValue(config["size"]) == "" {
		config["size"] = item.Ratio
	}
	if item.Resolution != "" {
		if mode == "video" && stringValue(config["vquality"]) == "" {
			config["vquality"] = item.Resolution
		} else if mode == "image" && stringValue(config["quality"]) == "" {
			config["quality"] = item.Resolution
		}
	}
	if item.Kind == repository.CommercePendingVideoSegment {
		normalizeVideoSegmentParams(input, config, item.DurationMs)
	} else if item.DurationMs > 0 && mode == "video" && stringValue(config["videoSeconds"]) == "" {
		secs := (item.DurationMs + 999) / 1000
		if secs > 0 {
			config["videoSeconds"] = strconv.FormatInt(secs, 10)
		}
	}

	logicalModelID := strings.TrimSpace(item.LogicalModelID)
	if logicalModelID == "" && strings.TrimSpace(item.ChannelModelID) != "" {
		cm, err := s.repo.ChannelModel(strings.TrimSpace(item.ChannelModelID))
		if err != nil {
			return CreateTaskRequest{}, fmt.Errorf("未找到指定的渠道模型：%w", err)
		}
		config["channelId"] = cm.ChannelID
		config["model"] = cm.ModelKey
	}
	imageID := strings.TrimSpace(item.SourceResourceID)
	if strings.TrimSpace(item.PaddedResourceID) != "" {
		imageID = strings.TrimSpace(item.PaddedResourceID)
	}
	if imageID != "" {
		input["referenceImages"] = []any{map[string]any{"storageKey": "resource:" + imageID}}
	}
	var voice *model.VideoReplicationVoice
	if item.VoiceID != "" {
		var err error
		voice, err = s.repo.VideoReplicationVoiceForUser(item.UserID, item.VoiceID)
		if err != nil {
			return CreateTaskRequest{}, err
		}
	}
	applyCommerceAudioReference(input, config, item.AudioResourceID, voice)
	var segmentLimit *int64
	if item.Kind == repository.CommercePendingVideoSegment {
		useVideo, ok := input[videoReferencePolicyKey].(bool)
		delete(input, videoReferencePolicyKey)
		if !ok {
			return CreateTaskRequest{}, BadAuthRequest("缺少分段参考视频策略，请重新报价")
		}
		var err error
		segmentLimit, err = s.videoSegmentDispatchLimit(logicalModelID, item.UnitMicrocredits)
		if err != nil {
			return CreateTaskRequest{}, err
		}
		if useVideo {
			refDuration := item.EndMs - item.StartMs
			if item.ReferenceResourceID != "" && item.EndMs <= item.StartMs {
				refDuration, err = s.videoReferenceSourceDuration(item.UserID, item.ReferenceResourceID)
				if err != nil {
					return CreateTaskRequest{}, err
				}
			}
			applyVideoSegmentReference(input, item.ReferenceResourceID, refDuration, item.StartMs, item.EndMs)
			supported, err := s.canRouteVideoReference(item.UserID, logicalModelID, input)
			if err != nil {
				return CreateTaskRequest{}, err
			}
			if !supported {
				return CreateTaskRequest{}, BadAuthRequest("报价所需的参考视频线路不可用，请重新报价")
			}
		} else {
			clearVideoSegmentReference(input)
		}
	}
	if strings.TrimSpace(item.ScriptText) != "" {
		input["scriptText"] = item.ScriptText
	}
	if strings.TrimSpace(item.InputResourcesJSON) != "" {
		var resources []any
		if err := json.Unmarshal([]byte(item.InputResourcesJSON), &resources); err == nil && len(resources) > 0 {
			if _, exists := input["referenceImages"]; !exists && mode == "image" {
				input["referenceImages"] = resources
			}
		}
	}
	input["config"] = config
	input["metadata"] = map[string]any{
		"source":     "commerce-dispatch",
		"itemKind":   string(item.Kind),
		"itemId":     item.ID,
		"batchId":    item.BatchID,
		"runId":      item.RunID,
		"projectId":  item.ProjectID,
		"ecommerce":  item.Kind == repository.CommercePendingEcommerceExec,
		"commerceId": item.ID,
	}

	return CreateTaskRequest{
		videoSegmentChargeLimit: segmentLimit,
		commerceFeature:         feature,
		ProjectID:               item.ProjectID,
		Type:                    taskType,
		Prompt:                  strings.TrimSpace(item.Prompt),
		LogicalModelID:          logicalModelID,
		Input:                   input,
	}, nil
}

func applyCommerceAudioReference(input, config map[string]any, audioID string, voice *model.VideoReplicationVoice) {
	audioID = strings.TrimSpace(audioID)
	if voice != nil {
		config["voiceId"] = firstNonEmpty(voice.ProviderVoiceID, voice.ID)
		audioID = firstNonEmpty(audioID, voice.SampleResourceID)
	}
	if audioID != "" {
		input["referenceAudios"] = []any{map[string]any{"storageKey": "resource:" + audioID}}
	}
}

func mergeJSONObject(dst map[string]any, raw string) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(trimmed), &parsed); err != nil {
		return
	}
	maps.Copy(dst, parsed)
}

func isActiveTaskLimitError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, repository.ErrActiveTaskLimit) {
		return true
	}
	msg := err.Error()
	return strings.Contains(msg, "同时排队或运行的任务最多") || strings.Contains(msg, "同时进行的任务数已达上限")
}

func isInsufficientBalanceError(err error) bool {
	if err == nil {
		return false
	}
	var poolErr *repository.InsufficientPoolCreditsError
	if errors.As(err, &poolErr) || errors.Is(err, repository.ErrInsufficientCredits) {
		return true
	}
	return strings.Contains(err.Error(), "积分不足")
}
