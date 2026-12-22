package app

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const (
	ShopBatchMaxItems          = 50
	ShopBatchMaxRunningPerUser = 2
	ShopBatchDefaultPageSize   = 20
	ShopBatchMaxPageSize       = 100
	shopBatchMaxTitleRunes     = 200
	shopBatchMaxSKURunes       = 64
	shopBatchMaxDownloadBytes  = 2 << 30
)

// ShopBatchCommonConfig holds shared generation parameters applied to all items in a batch.
type ShopBatchCommonConfig struct {
	Ratio           string `json:"ratio,omitempty"`
	Resolution      string `json:"resolution,omitempty"`
	PromptPrefix    string `json:"promptPrefix,omitempty"`
	PromptSuffix    string `json:"promptSuffix,omitempty"`
	StyleResourceID string `json:"styleResourceId,omitempty"`
}

// ShopBatchItemInput defines one row in a batch image generation request.
type ShopBatchItemInput struct {
	RowIndex         int            `json:"rowIndex"`
	SkuID            string         `json:"skuId,omitempty"`
	ProductName      string         `json:"productName,omitempty"`
	SourceResourceID string         `json:"sourceResourceId,omitempty"`
	Prompt           string         `json:"prompt"`
	Override         map[string]any `json:"override,omitempty"`
}

// CreateShopBatchRequest is the request payload for POST /api/shop/batch/tasks.
type CreateShopBatchRequest struct {
	Title          string                `json:"title"`
	SourceType     string                `json:"sourceType"`
	LogicalModelID string                `json:"logicalModelId,omitempty"`
	ChannelModelID string                `json:"channelModelId,omitempty"`
	CommonConfig   ShopBatchCommonConfig `json:"commonConfig"`
	IdempotencyKey string                `json:"idempotencyKey,omitempty"`
	Items          []ShopBatchItemInput  `json:"items"`
}

// CreateShopBatchResult is returned from POST /api/shop/batch/tasks.
type CreateShopBatchResult struct {
	Batch model.ShopBatchJob    `json:"batch"`
	Items []model.ShopBatchItem `json:"items"`
	Quote CommerceQuoteResult   `json:"quote"`
}

// ShopBatchDetailResult is returned from batch detail/retry/cancel endpoints.
type ShopBatchDetailResult struct {
	Batch model.ShopBatchJob    `json:"batch"`
	Items []model.ShopBatchItem `json:"items"`
}

// ShopBatchListResult is returned from GET /api/shop/batch.
type ShopBatchListResult struct {
	Items []model.ShopBatchJob `json:"items"`
	Total int64                `json:"total"`
}

// ShopBatchDownloadEntry describes one validated image to stream into a batch ZIP archive.
type ShopBatchDownloadEntry struct {
	Filename   string
	ResourceID string
}

// CreateShopBatch validates limits, checks idempotency and credit balance via
// QuoteCommerceAction, persists the batch job and items atomically, and signals
// the bounded commerce dispatcher without blocking.
func (s *Service) CreateShopBatch(userID string, req CreateShopBatchRequest) (*CreateShopBatchResult, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	if err := s.RequireFeature(FeatureEcommerce); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}

	sourceType := strings.ToLower(strings.TrimSpace(req.SourceType))
	switch sourceType {
	case model.ShopBatchSourceImages, model.ShopBatchSourceCSV, model.ShopBatchSourceXLSX:
	default:
		return nil, BadAuthRequest("不支持的批量来源类型，仅支持 images、csv 或 xlsx")
	}

	if len(req.Items) < 1 || len(req.Items) > ShopBatchMaxItems {
		return nil, BadAuthRequest("批量生图单次提交数量须在 1 到 50 条之间")
	}

	idempotencyKey := strings.TrimSpace(req.IdempotencyKey)
	if idempotencyKey == "" {
		idempotencyKey = newID()
	} else if len(idempotencyKey) > 160 {
		return nil, BadAuthRequest("幂等键过长")
	}

	if existing, err := s.repo.ShopBatchJobByIdempotencyKey(userID, idempotencyKey); err == nil && existing != nil {
		return s.loadExistingShopBatchResult(userID, existing.ID)
	} else if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}

	// Reconcile any stale running batches before enforcing the per-user cap so
	// completed batches release their slot immediately even without polling GET.
	s.syncRunningShopBatchesForUser(userID)
	runningCount, err := s.repo.RunningShopBatchCountForUser(userID)
	if err != nil {
		return nil, err
	}
	if runningCount >= ShopBatchMaxRunningPerUser {
		return nil, RateLimited(repository.ErrShopBatchConcurrencyLimit.Error())
	}

	logicalModelID := strings.TrimSpace(req.LogicalModelID)
	channelModelID := strings.TrimSpace(req.ChannelModelID)
	if logicalModelID == "" && channelModelID == "" {
		return nil, BadAuthRequest("请选择生图模型")
	}

	styleResourceID := strings.TrimSpace(req.CommonConfig.StyleResourceID)
	if styleResourceID != "" {
		if _, err := s.repo.ResourceForUser(userID, styleResourceID); err != nil {
			return nil, NotFound("风格参考图不存在或不可用")
		}
	}

	commonConfig := ShopBatchCommonConfig{
		Ratio:           strings.TrimSpace(req.CommonConfig.Ratio),
		Resolution:      strings.TrimSpace(req.CommonConfig.Resolution),
		PromptPrefix:    strings.TrimSpace(req.CommonConfig.PromptPrefix),
		PromptSuffix:    strings.TrimSpace(req.CommonConfig.PromptSuffix),
		StyleResourceID: styleResourceID,
	}

	// Check if caller omitted rowIndex across all items; if so, assign sequential indices.
	allZeroRowIndex := len(req.Items) > 1
	for _, item := range req.Items {
		if item.RowIndex != 0 {
			allZeroRowIndex = false
			break
		}
	}

	seenRows := make(map[int]struct{}, len(req.Items))
	normalizedPrompts := make([]string, len(req.Items))
	normalizedRows := make([]int, len(req.Items))
	normalizedOverrides := make([]string, len(req.Items))
	for i, item := range req.Items {
		rowIndex := item.RowIndex
		if allZeroRowIndex {
			rowIndex = i
		}
		if rowIndex < 0 {
			return nil, BadAuthRequest(fmt.Sprintf("第 %d 行 rowIndex 不能为负数", i+1))
		}
		if _, dup := seenRows[rowIndex]; dup {
			return nil, BadAuthRequest(fmt.Sprintf("rowIndex %d 重复", rowIndex))
		}
		seenRows[rowIndex] = struct{}{}
		normalizedRows[i] = rowIndex

		sourceResourceID := strings.TrimSpace(item.SourceResourceID)
		if sourceResourceID != "" {
			if _, err := s.repo.ResourceForUser(userID, sourceResourceID); err != nil {
				return nil, NotFound(fmt.Sprintf("第 %d 行商品原图不存在或不可用", rowIndex))
			}
		}

		prompt := joinShopBatchPrompt(commonConfig.PromptPrefix, item.Prompt, commonConfig.PromptSuffix)
		if prompt == "" {
			return nil, BadAuthRequest(fmt.Sprintf("第 %d 行缺少提示词", rowIndex))
		}
		normalizedPrompts[i] = prompt

		if len(item.Override) > 0 {
			raw, marshalErr := json.Marshal(item.Override)
			if marshalErr != nil {
				return nil, BadAuthRequest(fmt.Sprintf("第 %d 行覆盖参数格式无效", rowIndex))
			}
			normalizedOverrides[i] = string(raw)
		}
	}

	quoteParams := map[string]any{}
	if commonConfig.Ratio != "" {
		quoteParams["ratio"] = commonConfig.Ratio
		quoteParams["size"] = commonConfig.Ratio
	}
	if commonConfig.Resolution != "" {
		quoteParams["resolution"] = commonConfig.Resolution
		quoteParams["imageResolution"] = commonConfig.Resolution
	}

	quote, err := s.QuoteCommerceAction(CommerceQuoteRequest{
		UserID:         userID,
		Capability:     "image",
		LogicalModelID: logicalModelID,
		ChannelModelID: channelModelID,
		Scene:          "shop_batch",
		Units:          len(req.Items),
		Params:         quoteParams,
	})
	if err != nil {
		return nil, err
	}
	if !quote.Sufficient {
		return nil, insufficientCreditsAppError(quote)
	}

	commonConfigMap := map[string]any{}
	if commonConfig.Ratio != "" {
		commonConfigMap["ratio"] = commonConfig.Ratio
		commonConfigMap["size"] = commonConfig.Ratio
	}
	if commonConfig.Resolution != "" {
		commonConfigMap["resolution"] = commonConfig.Resolution
		commonConfigMap["imageResolution"] = commonConfig.Resolution
	}
	if commonConfig.PromptPrefix != "" {
		commonConfigMap["promptPrefix"] = commonConfig.PromptPrefix
	}
	if commonConfig.PromptSuffix != "" {
		commonConfigMap["promptSuffix"] = commonConfig.PromptSuffix
	}
	if commonConfig.StyleResourceID != "" {
		commonConfigMap["styleResourceId"] = commonConfig.StyleResourceID
	}
	commonConfigJSON := ""
	if len(commonConfigMap) > 0 {
		raw, marshalErr := json.Marshal(commonConfigMap)
		if marshalErr != nil {
			return nil, marshalErr
		}
		commonConfigJSON = string(raw)
	}

	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = fmt.Sprintf("批量生图（%d张）", len(req.Items))
	}
	title = truncateRunes(title, shopBatchMaxTitleRunes)

	now := time.Now()
	job := model.ShopBatchJob{
		ID:                    newID(),
		UserID:                userID,
		IdempotencyKey:        idempotencyKey,
		Title:                 title,
		SourceType:            sourceType,
		LogicalModelID:        logicalModelID,
		ChannelModelID:        channelModelID,
		CommonConfigJSON:      commonConfigJSON,
		Status:                model.ShopBatchStatusRunning,
		TotalCount:            len(req.Items),
		EstimatedMicrocredits: quote.TotalMicrocredits,
		CreatedAt:             now,
		UpdatedAt:             now,
	}

	items := make([]model.ShopBatchItem, len(req.Items))
	for i, input := range req.Items {
		items[i] = model.ShopBatchItem{
			ID:               newID(),
			BatchID:          job.ID,
			UserID:           userID,
			RowIndex:         normalizedRows[i],
			SkuID:            truncateRunes(strings.TrimSpace(input.SkuID), 120),
			ProductName:      truncateRunes(strings.TrimSpace(input.ProductName), 200),
			SourceResourceID: strings.TrimSpace(input.SourceResourceID),
			Prompt:           normalizedPrompts[i],
			OverrideJSON:     normalizedOverrides[i],
			Status:           model.EcommerceExecutionStatusPending,
			UnitMicrocredits: quote.UnitMicrocredits,
			CreatedAt:        now.Add(time.Duration(i) * time.Nanosecond),
			UpdatedAt:        now,
		}
	}

	saved, reused, err := s.repo.CreateShopBatch(&job, items, ShopBatchMaxRunningPerUser)
	if err != nil {
		if errors.Is(err, repository.ErrShopBatchConcurrencyLimit) {
			return nil, RateLimited(err.Error())
		}
		if repository.IsShopBatchUniqueError(err) {
			if existing, lookupErr := s.repo.ShopBatchJobByIdempotencyKey(userID, idempotencyKey); lookupErr == nil && existing != nil {
				return s.loadExistingShopBatchResult(userID, existing.ID)
			}
		}
		return nil, err
	}
	if reused {
		return s.loadExistingShopBatchResult(userID, saved.ID)
	}

	s.WakeCommerceDispatch()
	return &CreateShopBatchResult{
		Batch: *saved,
		Items: items,
		Quote: quote,
	}, nil
}

func (s *Service) loadExistingShopBatchResult(userID, batchID string) (*CreateShopBatchResult, error) {
	detail, err := s.GetShopBatch(userID, batchID)
	if err != nil {
		return nil, err
	}
	var unit int64
	if detail.Batch.TotalCount > 0 {
		unit = detail.Batch.EstimatedMicrocredits / int64(detail.Batch.TotalCount)
	}
	return &CreateShopBatchResult{
		Batch: detail.Batch,
		Items: detail.Items,
		Quote: CommerceQuoteResult{
			UnitMicrocredits:  unit,
			TotalMicrocredits: detail.Batch.EstimatedMicrocredits,
			TaskCount:         detail.Batch.TotalCount,
			OutputCount:       detail.Batch.TotalCount,
			CapabilityPool:    model.RedeemCapabilityImage,
			Sufficient:        true,
		},
	}, nil
}

// GetShopBatch reconciles underlying task terminal states and returns the batch with all items.
func (s *Service) GetShopBatch(userID, batchID string) (*ShopBatchDetailResult, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	userID = strings.TrimSpace(userID)
	batchID = strings.TrimSpace(batchID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	if batchID == "" {
		return nil, BadAuthRequest("缺少批次 ID")
	}
	job, items, err := s.syncShopBatchStatus(userID, batchID)
	if err != nil {
		return nil, err
	}
	return &ShopBatchDetailResult{Batch: *job, Items: items}, nil
}

// ListShopBatches returns paginated batches owned by userID after reconciling any running ones.
func (s *Service) ListShopBatches(userID string, page, pageSize int) (*ShopBatchListResult, error) {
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
	if pageSize < 1 {
		pageSize = ShopBatchDefaultPageSize
	}
	if pageSize > ShopBatchMaxPageSize {
		pageSize = ShopBatchMaxPageSize
	}
	jobs, total, err := s.repo.ListShopBatchJobs(userID, page, pageSize)
	if err != nil {
		return nil, err
	}
	for i := range jobs {
		if jobs[i].Status == model.ShopBatchStatusRunning {
			if synced, _, syncErr := s.syncShopBatchStatus(userID, jobs[i].ID); syncErr == nil && synced != nil {
				jobs[i] = *synced
			}
		}
	}
	return &ShopBatchListResult{Items: jobs, Total: total}, nil
}

// RetryFailedShopBatchItems resets only status="failed" items back to "pending",
// moves the batch back to "running", and wakes the bounded dispatcher.
func (s *Service) RetryFailedShopBatchItems(userID, batchID string) (*ShopBatchDetailResult, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	if err := s.RequireFeature(FeatureEcommerce); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	batchID = strings.TrimSpace(batchID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	if batchID == "" {
		return nil, BadAuthRequest("缺少批次 ID")
	}
	// Reconcile first so newly failed tasks are eligible for retry immediately.
	if _, _, err := s.syncShopBatchStatus(userID, batchID); err != nil {
		return nil, err
	}
	s.syncRunningShopBatchesForUser(userID)
	resetCount, err := s.repo.RetryFailedShopBatchItems(userID, batchID, ShopBatchMaxRunningPerUser, time.Now())
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("批量任务不存在")
		}
		if errors.Is(err, repository.ErrShopBatchConcurrencyLimit) {
			return nil, RateLimited(err.Error())
		}
		return nil, err
	}
	if resetCount == 0 {
		return nil, BadAuthRequest("当前批次没有可重试的失败项")
	}
	s.WakeCommerceDispatch()
	job, items, err := s.syncShopBatchStatus(userID, batchID)
	if err != nil {
		return nil, err
	}
	return &ShopBatchDetailResult{Batch: *job, Items: items}, nil
}

// CancelShopBatch cancels all pending items in a single transaction (zero tasks,
// zero charge) and cancels all queued/running items that already have a task_id
// via CancelTask to trigger automatic refunds.
func (s *Service) CancelShopBatch(ctx context.Context, userID, batchID string) (*ShopBatchDetailResult, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	userID = strings.TrimSpace(userID)
	batchID = strings.TrimSpace(batchID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	if batchID == "" {
		return nil, BadAuthRequest("缺少批次 ID")
	}
	if ctx == nil {
		ctx = context.Background()
	}

	// Reconcile first so tasks that already reached a terminal state aren't canceled unnecessarily.
	if _, _, err := s.syncShopBatchStatus(userID, batchID); err != nil {
		return nil, err
	}

	now := time.Now()
	dispatched, err := s.repo.CancelPendingShopBatchItems(userID, batchID, now)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("批量任务不存在")
		}
		return nil, err
	}

	for _, item := range dispatched {
		taskID := strings.TrimSpace(item.TaskID)
		if taskID == "" {
			continue
		}
		if _, cancelErr := s.CancelTask(ctx, userID, taskID); cancelErr != nil {
			slog.Warn("shop batch cancel task warning", "batchId", batchID, "itemId", item.ID, "taskId", taskID, "error", cancelErr)
			continue
		}
		_, _ = s.repo.UpdateShopBatchItemState(
			item.ID,
			[]string{model.EcommerceExecutionStatusQueued, model.EcommerceExecutionStatusRunning},
			map[string]any{
				"status":        model.EcommerceExecutionStatusCanceled,
				"error_code":    "canceled",
				"error_message": "用户已停止批次",
				"finished_at":   time.Now(),
				"updated_at":    time.Now(),
			},
		)
	}

	job, items, err := s.syncShopBatchStatus(userID, batchID)
	if err != nil {
		return nil, err
	}
	return &ShopBatchDetailResult{Batch: *job, Items: items}, nil
}

// SyncShopBatchStatus reconciles underlying Task terminal states back onto
// shop_batch_items and recomputes the parent ShopBatchJob counters and status.
func (s *Service) SyncShopBatchStatus(userID, batchID string) (*ShopBatchDetailResult, error) {
	return s.GetShopBatch(userID, batchID)
}

func (s *Service) syncRunningShopBatchesForUser(userID string) {
	ids, err := s.repo.RunningShopBatchIDsForUser(userID)
	if err != nil {
		return
	}
	for _, id := range ids {
		_, _, _ = s.syncShopBatchStatus(userID, id)
	}
}

func (s *Service) syncShopBatchStatus(userID, batchID string) (*model.ShopBatchJob, []model.ShopBatchItem, error) {
	job, err := s.repo.ShopBatchJobForUser(userID, batchID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil, NotFound("批量任务不存在")
		}
		return nil, nil, err
	}
	items, err := s.repo.ShopBatchItems(batchID)
	if err != nil {
		return nil, nil, err
	}

	taskIDSet := make(map[string]struct{})
	for _, item := range items {
		taskID := strings.TrimSpace(item.TaskID)
		if taskID == "" {
			continue
		}
		if item.Status == model.EcommerceExecutionStatusPending ||
			item.Status == model.EcommerceExecutionStatusQueued ||
			item.Status == model.EcommerceExecutionStatusRunning ||
			(item.Status == model.EcommerceExecutionStatusSucceeded && item.OutputResourceID == "") {
			taskIDSet[taskID] = struct{}{}
		}
	}

	if len(taskIDSet) > 0 {
		taskIDs := make([]string, 0, len(taskIDSet))
		for id := range taskIDSet {
			taskIDs = append(taskIDs, id)
		}
		tasks, taskErr := s.repo.TasksByIDsForUser(userID, taskIDs)
		if taskErr != nil {
			return nil, nil, taskErr
		}
		now := time.Now()
		for i := range items {
			item := &items[i]
			task, ok := tasks[strings.TrimSpace(item.TaskID)]
			if !ok {
				continue
			}
			switch task.Status {
			case model.TaskStatusRunning:
				if item.Status == model.EcommerceExecutionStatusQueued {
					if applied, updErr := s.repo.UpdateShopBatchItemState(
						item.ID,
						[]string{model.EcommerceExecutionStatusQueued},
						map[string]any{"status": model.EcommerceExecutionStatusRunning, "updated_at": now},
					); updErr == nil && applied {
						item.Status = model.EcommerceExecutionStatusRunning
						item.UpdatedAt = now
					}
				}
			case model.TaskStatusSucceeded:
				resourceID := extractTaskImageResourceID(task.ResultJSON)
				if item.Status == model.EcommerceExecutionStatusSucceeded {
					if item.OutputResourceID == "" && resourceID != "" {
						if applied, updErr := s.repo.UpdateShopBatchItemState(
							item.ID,
							[]string{model.EcommerceExecutionStatusSucceeded},
							map[string]any{"output_resource_id": resourceID, "updated_at": now},
						); updErr == nil && applied {
							item.OutputResourceID = resourceID
							item.UpdatedAt = now
						}
					}
					continue
				}
				finishedAt := now
				if task.CompletedAt != nil {
					finishedAt = *task.CompletedAt
				}
				if applied, updErr := s.repo.UpdateShopBatchItemState(
					item.ID,
					[]string{model.EcommerceExecutionStatusPending, model.EcommerceExecutionStatusQueued, model.EcommerceExecutionStatusRunning},
					map[string]any{
						"status":             model.EcommerceExecutionStatusSucceeded,
						"output_resource_id": resourceID,
						"error_code":         "",
						"error_message":      "",
						"finished_at":        finishedAt,
						"updated_at":         now,
					},
				); updErr == nil && applied {
					item.Status = model.EcommerceExecutionStatusSucceeded
					item.OutputResourceID = resourceID
					item.ErrorCode = ""
					item.ErrorMessage = ""
					item.FinishedAt = &finishedAt
					item.UpdatedAt = now
				}
			case model.TaskStatusFailed:
				if item.Status == model.EcommerceExecutionStatusFailed ||
					item.Status == model.EcommerceExecutionStatusSucceeded ||
					item.Status == model.EcommerceExecutionStatusCanceled {
					continue
				}
				finishedAt := now
				if task.CompletedAt != nil {
					finishedAt = *task.CompletedAt
				}
				errMsg := strings.TrimSpace(task.Error)
				if errMsg == "" {
					errMsg = "任务执行失败"
				}
				errCode := "task_failed"
				if strings.Contains(errMsg, "积分不足") {
					errCode = "insufficient_credits"
				}
				if applied, updErr := s.repo.UpdateShopBatchItemState(
					item.ID,
					[]string{model.EcommerceExecutionStatusPending, model.EcommerceExecutionStatusQueued, model.EcommerceExecutionStatusRunning},
					map[string]any{
						"status":        model.EcommerceExecutionStatusFailed,
						"error_code":    errCode,
						"error_message": errMsg,
						"finished_at":   finishedAt,
						"updated_at":    now,
					},
				); updErr == nil && applied {
					item.Status = model.EcommerceExecutionStatusFailed
					item.ErrorCode = errCode
					item.ErrorMessage = errMsg
					item.FinishedAt = &finishedAt
					item.UpdatedAt = now
				}
			case model.TaskStatusCancelled:
				if item.Status == model.EcommerceExecutionStatusCanceled ||
					item.Status == model.EcommerceExecutionStatusSucceeded ||
					item.Status == model.EcommerceExecutionStatusFailed {
					continue
				}
				finishedAt := now
				if task.CompletedAt != nil {
					finishedAt = *task.CompletedAt
				}
				errMsg := strings.TrimSpace(task.Error)
				if errMsg == "" {
					errMsg = "任务已取消"
				}
				if applied, updErr := s.repo.UpdateShopBatchItemState(
					item.ID,
					[]string{model.EcommerceExecutionStatusPending, model.EcommerceExecutionStatusQueued, model.EcommerceExecutionStatusRunning},
					map[string]any{
						"status":        model.EcommerceExecutionStatusCanceled,
						"error_code":    "canceled",
						"error_message": errMsg,
						"finished_at":   finishedAt,
						"updated_at":    now,
					},
				); updErr == nil && applied {
					item.Status = model.EcommerceExecutionStatusCanceled
					item.ErrorCode = "canceled"
					item.ErrorMessage = errMsg
					item.FinishedAt = &finishedAt
					item.UpdatedAt = now
				}
			}
		}
	}

	recomputed, err := s.repo.RecomputeShopBatchJob(batchID, time.Now())
	if err != nil {
		return nil, nil, err
	}
	if recomputed != nil {
		job = recomputed
	}
	return job, items, nil
}

// PrepareShopBatchDownload validates all succeeded item resources and builds
// sanitized, deduplicated "{skuId}_{rowIndex}.png" ZIP entry names before
// writing HTTP response headers.
func (s *Service) PrepareShopBatchDownload(userID, batchID string) ([]ShopBatchDownloadEntry, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	userID = strings.TrimSpace(userID)
	batchID = strings.TrimSpace(batchID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	if batchID == "" {
		return nil, BadAuthRequest("缺少批次 ID")
	}

	_, items, err := s.syncShopBatchStatus(userID, batchID)
	if err != nil {
		return nil, err
	}

	entries := make([]ShopBatchDownloadEntry, 0, len(items))
	usedNames := make(map[string]int, len(items))
	var totalBytes int64
	for _, item := range items {
		if item.Status != model.EcommerceExecutionStatusSucceeded {
			continue
		}
		resourceID := strings.TrimSpace(item.OutputResourceID)
		if resourceID == "" {
			continue
		}
		resource, resErr := s.repo.ResourceForUser(userID, resourceID)
		if resErr != nil || resource == nil || resource.Status != model.ResourceStatusReady {
			continue
		}
		totalBytes += resource.Size
		if totalBytes > shopBatchMaxDownloadBytes {
			return nil, BadAuthRequest("本次下载超过2GB，请分批导出")
		}
		entries = append(entries, ShopBatchDownloadEntry{
			Filename:   buildShopBatchZipFilename(item.SkuID, item.RowIndex, usedNames),
			ResourceID: resource.ID,
		})
	}
	if len(entries) == 0 {
		return nil, BadAuthRequest("当前批次暂无可导出的成功图片")
	}
	return entries, nil
}

// WriteShopBatchDownload streams validated batch output images into a ZIP writer.
func (s *Service) WriteShopBatchDownload(ctx context.Context, userID string, entries []ShopBatchDownloadEntry, out io.Writer) error {
	archive := zip.NewWriter(out)
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		writer, err := archive.CreateHeader(&zip.FileHeader{
			Name:   entry.Filename,
			Method: zip.Store,
		})
		if err != nil {
			return err
		}
		_, body, err := s.OpenResource(userID, entry.ResourceID)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(writer, body)
		closeErr := body.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
		if err := archive.Flush(); err != nil {
			return err
		}
	}
	return archive.Close()
}

// SanitizeShopBatchSKU removes path separators, parent-directory traversals,
// control characters, and reserved filename characters from a SKU identifier.
func SanitizeShopBatchSKU(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if r < 0x20 || r == 0x7f {
			continue
		}
		switch r {
		case '/', '\\', ':', '*', '?', '"', '<', '>', '|':
			continue
		default:
			b.WriteRune(r)
		}
	}
	cleaned := b.String()
	for strings.Contains(cleaned, "..") {
		cleaned = strings.ReplaceAll(cleaned, "..", "")
	}
	cleaned = strings.TrimSpace(cleaned)
	cleaned = strings.Trim(cleaned, "._")
	cleaned = truncateRunes(cleaned, shopBatchMaxSKURunes)
	if cleaned == "" {
		return "sku"
	}
	return cleaned
}

func buildShopBatchZipFilename(skuID string, rowIndex int, used map[string]int) string {
	base := fmt.Sprintf("%s_%d", SanitizeShopBatchSKU(skuID), rowIndex)
	name := base + ".png"
	if count := used[name]; count > 0 {
		for {
			count++
			candidate := fmt.Sprintf("%s_%d.png", base, count)
			if used[candidate] == 0 {
				used[name] = count
				name = candidate
				break
			}
		}
	}
	used[name] = 1
	return name
}

func extractTaskImageResourceID(resultJSON string) string {
	trimmed := strings.TrimSpace(resultJSON)
	if trimmed == "" {
		return ""
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(trimmed), &parsed); err == nil {
		if images, ok := parsed["images"].([]any); ok && len(images) > 0 {
			if id := extractResourceIDFromEntry(images[0]); id != "" {
				return id
			}
		}
		if img, ok := parsed["image"]; ok {
			if id := extractResourceIDFromEntry(img); id != "" {
				return id
			}
		}
		if id := extractResourceIDFromEntry(parsed); id != "" {
			return id
		}
	}
	refs, err := assets.CollectDocumentResourceReferences(trimmed)
	if err == nil {
		for _, ref := range refs {
			if ref.ResourceID != "" {
				return ref.ResourceID
			}
		}
	}
	return ""
}

func extractResourceIDFromEntry(raw any) string {
	switch value := raw.(type) {
	case string:
		return assets.ResourceID(value)
	case map[string]any:
		if id := assets.ValidID(stringValue(value["resourceId"])); id != "" {
			return id
		}
		if id := assets.ResourceID(stringValue(value["storageKey"])); id != "" {
			return id
		}
		if id := assets.ResourceID(stringValue(value["url"])); id != "" {
			return id
		}
	}
	return ""
}

func joinShopBatchPrompt(prefix, main, suffix string) string {
	parts := make([]string, 0, 3)
	for _, p := range []string{prefix, main, suffix} {
		if t := strings.TrimSpace(p); t != "" {
			parts = append(parts, t)
		}
	}
	return strings.Join(parts, " ")
}

func insufficientCreditsAppError(quote CommerceQuoteResult) *AppError {
	err := NewAppError(http.StatusPaymentRequired, "积分不足")
	err.Code = http.StatusPaymentRequired
	err.Reason = ErrorReason("INSUFFICIENT_CREDITS")
	err.Details = map[string]any{
		"requiredMicrocredits":  quote.TotalMicrocredits,
		"availableMicrocredits": quote.AvailableCredits,
	}
	return err
}
