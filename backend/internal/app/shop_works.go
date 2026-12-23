package app

import (
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const (
	ShopWorkSourceEcommerce        = "ecommerce"
	ShopWorkSourceImage            = "shop_image"
	ShopWorkSourceDetail           = "shop_detail"
	ShopWorkSourceBatch            = "shop_batch"
	ShopWorkSourceCover            = "shop_cover"
	ShopWorkSourceVideoReplication = "video_replication"
	ShopWorkSourceClip             = "shop_clip"

	shopWorksDefaultPageSize = 24
	shopWorksMaxPageSize     = 100
	shopActiveJobsLimit      = 20
)

type ShopWorksFilter struct {
	Type     string
	Query    string
	Page     int
	PageSize int
	Limit    int
}

type ShopWorkItem struct {
	ID                   string    `json:"id"`
	SourceType           string    `json:"sourceType"`
	WorkType             string    `json:"workType"`
	Title                string    `json:"title"`
	Status               string    `json:"status,omitempty"`
	ResourceID           string    `json:"resourceId,omitempty"`
	ThumbnailURL         string    `json:"thumbnailUrl,omitempty"`
	BatchID              string    `json:"batchId,omitempty"`
	TotalCount           int       `json:"totalCount,omitempty"`
	SucceededCount       int       `json:"succeededCount,omitempty"`
	FailedCount          int       `json:"failedCount,omitempty"`
	MergedResourceID     string    `json:"mergedResourceId,omitempty"`
	ComparisonResourceID string    `json:"comparisonResourceId,omitempty"`
	DurationMs           int64     `json:"durationMs,omitempty"`
	Href                 string    `json:"href,omitempty"`
	CreatedAt            time.Time `json:"createdAt"`
	UpdatedAt            time.Time `json:"updatedAt"`
}

type ShopWorksPage struct {
	Items    []ShopWorkItem `json:"items"`
	Total    int64          `json:"total"`
	Page     int            `json:"page"`
	PageSize int            `json:"pageSize"`
	HasMore  bool           `json:"hasMore"`
}

type SaveWorksToAssetsRequest struct {
	ResourceIDs []string `json:"resourceIds"`
	FolderID    string   `json:"folderId,omitempty"`
}

type SaveWorksToAssetsItem struct {
	ResourceID string `json:"resourceId"`
	AssetID    string `json:"assetId"`
	Created    bool   `json:"created"`
}

type SaveWorksToAssetsResult struct {
	Items         []SaveWorksToAssetsItem `json:"items"`
	CreatedCount  int                     `json:"createdCount"`
	ExistingCount int                     `json:"existingCount"`
}

type ShopActiveTaskItem struct {
	ID        string    `json:"id"`
	ProjectID string    `json:"projectId,omitempty"`
	Type      string    `json:"type"`
	Title     string    `json:"title"`
	Status    string    `json:"status"`
	Progress  int       `json:"progress"`
	Stage     string    `json:"stage,omitempty"`
	Href      string    `json:"href"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type ShopActiveJobItem struct {
	ID        string    `json:"id"`
	ProjectID string    `json:"projectId,omitempty"`
	Title     string    `json:"title"`
	Kind      string    `json:"kind"`
	SubKind   string    `json:"subKind,omitempty"`
	Status    string    `json:"status"`
	Progress  int       `json:"progress"`
	Href      string    `json:"href"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type ShopActiveJobsResult struct {
	Tasks             []ShopActiveTaskItem `json:"tasks"`
	VideoReplications []ShopActiveJobItem  `json:"videoReplications"`
	ShopClips         []ShopActiveJobItem  `json:"shopClips"`
	TotalActive       int                  `json:"totalActive"`
}

func shopResourceFileURL(resourceID string) string {
	id := strings.TrimSpace(resourceID)
	if id == "" {
		return ""
	}
	return "/api/resources/" + id + "/file"
}

func normalizeShopWorkTypeFilter(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "all":
		return "all"
	case "image", "shop_image":
		return "image"
	case "detail", "shop_detail":
		return "detail"
	case "batch", "shop_batch":
		return "batch"
	case "cover", "covers", "shop_cover", "shop_covers":
		return "cover"
	case "replication", "video_replication", "video":
		return "replication"
	case "clip", "shop_clip", "smart_clip":
		return "clip"
	case "ecommerce":
		return "ecommerce"
	default:
		return strings.ToLower(strings.TrimSpace(raw))
	}
}

// ListShopWorks aggregates all 7 commerce work sources ordered by created_at DESC.
// Batch jobs collapse to 1 card (with batchId and succeededCount). Video replication
// runs expose only merged_resource_id and comparison_resource_id (never segments).
func (s *Service) ListShopWorks(userID string, filter ShopWorksFilter) (*ShopWorksPage, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}

	typeFilter := normalizeShopWorkTypeFilter(filter.Type)
	query := strings.ToLower(strings.TrimSpace(filter.Query))
	page := filter.Page
	if page < 1 {
		page = 1
	}
	pageSize := filter.PageSize
	if pageSize <= 0 {
		pageSize = shopWorksDefaultPageSize
	}
	if pageSize > shopWorksMaxPageSize {
		pageSize = shopWorksMaxPageSize
	}
	if filter.Limit > 0 {
		limit := filter.Limit
		if limit > shopWorksMaxPageSize {
			limit = shopWorksMaxPageSize
		}
		page = 1
		pageSize = limit
	}

	var items []ShopWorkItem

	if typeFilter == "all" || typeFilter == "ecommerce" || typeFilter == "detail" || typeFilter == "cover" {
		projects, err := s.repo.ListAllEcommerceProjectsForUser(userID)
		if err != nil {
			return nil, err
		}
		for _, p := range projects {
			mod := strings.ToLower(strings.TrimSpace(p.SourceModule))
			var sourceType, workType, href string
			switch mod {
			case shopDetailSourceModule:
				sourceType, workType = ShopWorkSourceDetail, "detail"
				href = "/shop/detail?projectId=" + p.ID
			case shopCoversSourceModule, "shop_cover":
				sourceType, workType = ShopWorkSourceCover, "cover"
				href = "/shop/covers?draftId=" + p.ID
			default:
				sourceType, workType = ShopWorkSourceEcommerce, "ecommerce"
				href = "/ecommerce?projectId=" + p.ID
			}
			if typeFilter != "all" && typeFilter != workType {
				continue
			}
			items = append(items, ShopWorkItem{
				ID:           p.ID,
				SourceType:   sourceType,
				WorkType:     workType,
				Title:        firstNonEmpty(strings.TrimSpace(p.Name), "未命名电商项目"),
				Status:       p.Status,
				ResourceID:   strings.TrimSpace(p.CoverResourceID),
				ThumbnailURL: shopResourceFileURL(p.CoverResourceID),
				Href:         href,
				CreatedAt:    p.CreatedAt,
				UpdatedAt:    p.UpdatedAt,
			})
		}
	}

	if typeFilter == "all" || typeFilter == "image" {
		execs, err := s.repo.ListAllShopImageExecutionsForUser(userID)
		if err != nil {
			return nil, err
		}
		for _, ex := range execs {
			title := firstNonEmpty(truncateRunes(strings.TrimSpace(ex.Prompt), 40), "商拍生图")
			items = append(items, ShopWorkItem{
				ID:           ex.ID,
				SourceType:   ShopWorkSourceImage,
				WorkType:     "image",
				Title:        title,
				Status:       ex.Status,
				ResourceID:   strings.TrimSpace(ex.ResourceID),
				ThumbnailURL: shopResourceFileURL(ex.ResourceID),
				Href:         "/shop/image?executionId=" + ex.ID,
				CreatedAt:    ex.CreatedAt,
				UpdatedAt:    ex.UpdatedAt,
			})
		}
	}

	if typeFilter == "all" || typeFilter == "batch" {
		batches, err := s.repo.ListAllShopBatchJobsForUser(userID)
		if err != nil {
			return nil, err
		}
		for _, b := range batches {
			items = append(items, ShopWorkItem{
				ID:             b.ID,
				SourceType:     ShopWorkSourceBatch,
				WorkType:       "batch",
				Title:          firstNonEmpty(strings.TrimSpace(b.Title), "批量生图批次"),
				Status:         b.Status,
				BatchID:        b.ID,
				TotalCount:     b.TotalCount,
				SucceededCount: b.SucceededCount,
				FailedCount:    b.FailedCount,
				Href:           "/shop/batch?batchId=" + b.ID,
				CreatedAt:      b.CreatedAt,
				UpdatedAt:      b.UpdatedAt,
			})
		}
	}

	if typeFilter == "all" || typeFilter == "replication" {
		runs, err := s.repo.ListAllVideoReplicationRunsForUser(userID)
		if err != nil {
			return nil, err
		}
		resourceIDs := make([]string, 0, len(runs))
		for _, row := range runs {
			resourceID := strings.TrimSpace(row.MergedResourceID)
			if resourceID == "" {
				resourceID = strings.TrimSpace(row.ComparisonResourceID)
			}
			if resourceID != "" {
				resourceIDs = append(resourceIDs, resourceID)
			}
		}
		resourceDurations := make(map[string]int64, len(resourceIDs))
		if len(resourceIDs) > 0 {
			resources, err := s.repo.ResourcesForUserIDs(userID, resourceIDs)
			if err != nil {
				return nil, err
			}
			for _, resource := range resources {
				resourceDurations[resource.ID] = resource.DurationMs
			}
		}
		for _, row := range runs {
			mergedID := strings.TrimSpace(row.MergedResourceID)
			compID := strings.TrimSpace(row.ComparisonResourceID)
			primaryRes := mergedID
			if primaryRes == "" {
				primaryRes = compID
			}
			title := firstNonEmpty(strings.TrimSpace(row.ProjectTitle), "视频复刻成片")
			items = append(items, ShopWorkItem{
				ID:                   row.ID,
				SourceType:           ShopWorkSourceVideoReplication,
				WorkType:             "replication",
				Title:                title,
				Status:               row.Status,
				ResourceID:           primaryRes,
				ThumbnailURL:         shopResourceFileURL(primaryRes),
				MergedResourceID:     mergedID,
				ComparisonResourceID: compID,
				DurationMs:           resourceDurations[primaryRes],
				Href:                 "/shop/video?projectId=" + row.ProjectID + "&runId=" + row.ID,
				CreatedAt:            row.CreatedAt,
				UpdatedAt:            row.UpdatedAt,
			})
		}
	}

	if typeFilter == "all" || typeFilter == "clip" {
		clips, err := s.repo.ListAllShopClipProjectsForUser(userID)
		if err != nil {
			return nil, err
		}
		for _, clip := range clips {
			items = append(items, ShopWorkItem{
				ID:           clip.ID,
				SourceType:   ShopWorkSourceClip,
				WorkType:     "clip",
				Title:        firstNonEmpty(strings.TrimSpace(clip.Title), "抖音成片"),
				Status:       clip.Status,
				ResourceID:   strings.TrimSpace(clip.OutputResourceID),
				ThumbnailURL: shopResourceFileURL(clip.OutputResourceID),
				DurationMs:   clip.TotalDurationMs,
				Href:         "/shop/works?clipId=" + clip.ID,
				CreatedAt:    clip.CreatedAt,
				UpdatedAt:    clip.UpdatedAt,
			})
		}
	}

	if query != "" {
		filtered := make([]ShopWorkItem, 0, len(items))
		for _, item := range items {
			if strings.Contains(strings.ToLower(item.Title), query) ||
				strings.Contains(strings.ToLower(item.ID), query) ||
				strings.Contains(strings.ToLower(item.Status), query) ||
				strings.Contains(strings.ToLower(item.SourceType), query) {
				filtered = append(filtered, item)
			}
		}
		items = filtered
	}

	sort.Slice(items, func(i, j int) bool {
		if !items[i].CreatedAt.Equal(items[j].CreatedAt) {
			return items[i].CreatedAt.After(items[j].CreatedAt)
		}
		return items[i].ID > items[j].ID
	})

	total := int64(len(items))
	start := (page - 1) * pageSize
	if start >= len(items) {
		return &ShopWorksPage{
			Items:    []ShopWorkItem{},
			Total:    total,
			Page:     page,
			PageSize: pageSize,
			HasMore:  false,
		}, nil
	}
	end := start + pageSize
	if end > len(items) {
		end = len(items)
	}
	return &ShopWorksPage{
		Items:    items[start:end],
		Total:    total,
		Page:     page,
		PageSize: pageSize,
		HasMore:  int64(end) < total,
	}, nil
}

// DeleteShopWork verifies ownership and blocks deletion with HTTP 409 + reference
// list when any work resource is referenced by canvases, marketing schedules,
// assets, or other projects. Physical files are never deleted.
func (s *Service) DeleteShopWork(userID, sourceType, id string) error {
	if s == nil || s.repo == nil {
		return BadAuthRequest("服务未初始化")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return Unauthorized("请先登录")
	}
	sourceType = strings.ToLower(strings.TrimSpace(sourceType))
	id = strings.TrimSpace(id)
	if id == "" {
		return BadAuthRequest("作品 ID 不能为空")
	}

	resourceIDSet := map[string]struct{}{}
	addRes := func(rid string) {
		if trimmed := strings.TrimSpace(rid); trimmed != "" {
			resourceIDSet[trimmed] = struct{}{}
		}
	}

	var deleteFn func() error

	switch sourceType {
	case ShopWorkSourceEcommerce, ShopWorkSourceDetail, ShopWorkSourceCover:
		proj, err := s.repo.EcommerceProject(userID, id)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return NotFound("作品不存在或无权删除")
			}
			return err
		}
		if sourceType == ShopWorkSourceDetail && proj.SourceModule != shopDetailSourceModule {
			return NotFound("作品不存在或无权删除")
		}
		if sourceType == ShopWorkSourceCover && proj.SourceModule != shopCoversSourceModule {
			return NotFound("作品不存在或无权删除")
		}
		if sourceType == ShopWorkSourceEcommerce && (proj.SourceModule == shopDetailSourceModule || proj.SourceModule == shopCoversSourceModule) {
			return NotFound("作品不存在或无权删除")
		}
		addRes(proj.CoverResourceID)
		_ = collectOwnedAssetDocumentReferences(proj.DraftJSON, resourceIDSet)
		_ = collectOwnedAssetDocumentReferences(proj.PlanJSON, resourceIDSet)
		deleteFn = func() error { return s.repo.DeleteSingleEcommerceProjectForUser(userID, id) }

	case ShopWorkSourceImage:
		execRow, err := s.repo.EcommerceExecutionForUser(userID, id)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return NotFound("作品不存在或无权删除")
			}
			return err
		}
		addRes(execRow.ResourceID)
		deleteFn = func() error { return s.repo.DeleteEcommerceExecutionForUser(userID, id) }

	case ShopWorkSourceBatch:
		_, err := s.repo.ShopBatchJobForUser(userID, id)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return NotFound("批次作品不存在或无权删除")
			}
			return err
		}
		batchItems, err := s.repo.ShopBatchItems(id)
		if err != nil {
			return err
		}
		for _, item := range batchItems {
			addRes(item.OutputResourceID)
		}
		deleteFn = func() error { return s.repo.DeleteShopBatchJobForUser(userID, id) }

	case ShopWorkSourceVideoReplication:
		run, err := s.repo.VideoReplicationRunForUser(userID, id)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return NotFound("复刻作品不存在或无权删除")
			}
			return err
		}
		addRes(run.MergedResourceID)
		addRes(run.ComparisonResourceID)
		deleteFn = func() error { return s.repo.DeleteVideoReplicationRunForUser(userID, id) }

	case ShopWorkSourceClip:
		clip, err := s.repo.ShopClipProjectForUser(userID, id)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return NotFound("成片作品不存在或无权删除")
			}
			return err
		}
		addRes(clip.OutputResourceID)
		addRes(clip.BgmResourceID)
		clipRes, err := s.repo.ShopClipResources(id)
		if err != nil {
			return err
		}
		for _, cr := range clipRes {
			addRes(cr.ResourceID)
		}
		deleteFn = func() error { return s.repo.DeleteShopClipProjectForUser(userID, id) }

	default:
		return BadAuthRequest("不支持的作品来源类型")
	}

	candidateIDs := sortedReferenceIDs(resourceIDSet)
	if len(candidateIDs) > 0 {
		refs, err := s.collectShopWorkDeleteReferences(userID, candidateIDs, repository.ShopWorkSelfExclude{
			SourceType: sourceType,
			ID:         id,
		})
		if err != nil {
			return err
		}
		if len(refs) > 0 {
			return &AppError{
				Status:  http.StatusConflict,
				Code:    CodeConflict,
				Reason:  ReasonConflict,
				Message: "该作品关联的资源仍被其他业务引用，请先解除引用后再删除",
				Details: map[string]any{"references": refs},
			}
		}
	}

	return deleteFn()
}

func (s *Service) collectShopWorkDeleteReferences(userID string, resourceIDs []string, exclude repository.ShopWorkSelfExclude) ([]AdminResourceReferenceView, error) {
	idSet := make(map[string]struct{}, len(resourceIDs))
	for _, id := range resourceIDs {
		idSet[id] = struct{}{}
	}
	snapshot, err := s.repo.ResourceReferenceSnapshot(userID, "", resourceIDs)
	if err != nil {
		return nil, err
	}

	seen := make(map[string]struct{})
	refs := make([]AdminResourceReferenceView, 0)
	appendRef := func(kind, id, title string) {
		key := kind + "\x00" + id
		if _, ok := seen[key]; ok {
			return
		}
		seen[key] = struct{}{}
		refs = append(refs, AdminResourceReferenceView{Kind: kind, ID: id, Title: title})
	}

	for _, ref := range snapshot.Direct {
		if _, ok := idSet[ref.ResourceID]; !ok {
			continue
		}
		if isExcludedShopWorkRef(ref.Kind, ref.ID, exclude) {
			continue
		}
		if ref.Kind == "任务" && !ref.BlocksAssetDelete() {
			continue
		}
		appendRef(ref.Kind, ref.ID, ref.Title)
	}
	for _, doc := range snapshot.Documents {
		if isExcludedShopWorkRef(doc.Kind, doc.ID, exclude) {
			continue
		}
		switch doc.TaskStatus {
		case model.TaskStatusSucceeded, model.TaskStatusFailed, model.TaskStatusCancelled:
			if doc.Kind == "任务日志" || doc.Kind == "任务结果" {
				continue
			}
			if doc.Kind == "任务" {
				doc.SecondaryJSON = ""
			}
		}
		if documentReferencesResources(doc.PrimaryJSON, idSet) || documentReferencesResources(doc.SecondaryJSON, idSet) {
			appendRef(doc.Kind, doc.ID, doc.Title)
		}
	}

	sort.Slice(refs, func(i, j int) bool {
		if refs[i].Kind != refs[j].Kind {
			return refs[i].Kind < refs[j].Kind
		}
		return refs[i].ID < refs[j].ID
	})
	return refs, nil
}

func isExcludedShopWorkRef(kind, id string, exclude repository.ShopWorkSelfExclude) bool {
	if exclude.ID == "" || id != exclude.ID {
		return false
	}
	switch exclude.SourceType {
	case ShopWorkSourceEcommerce, ShopWorkSourceDetail, ShopWorkSourceCover:
		return kind == "电商项目"
	case ShopWorkSourceImage:
		return kind == "电商生图"
	case ShopWorkSourceBatch:
		return kind == "批量生图" || kind == "批量生图任务"
	case ShopWorkSourceVideoReplication:
		return kind == "视频复刻成片" || kind == "视频复刻对比片" || kind == "视频复刻分镜" || kind == "视频复刻任务"
	case ShopWorkSourceClip:
		return kind == "抖音成片背景音" || kind == "抖音成片" || kind == "抖音成片素材" || kind == "抖音成片渲染" || kind == "抖音成片配置"
	default:
		return false
	}
}

// SaveShopWorksToAssets idempotently creates Asset catalog references pointing
// to existing owned Resources without copying physical files or charging quota.
func (s *Service) SaveShopWorksToAssets(userID string, req SaveWorksToAssetsRequest) (*SaveWorksToAssetsResult, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	ids := uniqueNonemptyStrings(req.ResourceIDs)
	if len(ids) == 0 {
		return nil, BadAuthRequest("请至少选择一个资源")
	}
	if len(ids) > 50 {
		return nil, BadAuthRequest("单次最多转存 50 个资源")
	}
	folderID := strings.TrimSpace(req.FolderID)
	if folderID != "" {
		if _, err := s.repo.AssetFolderForUser(userID, folderID); err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, BadAuthRequest("目标资产文件夹不存在")
			}
			return nil, err
		}
	}
	resources, err := s.repo.ResourcesForUserIDs(userID, ids)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]model.Resource, len(resources))
	for _, res := range resources {
		byID[res.ID] = res
	}
	for _, id := range ids {
		if _, ok := byID[id]; !ok {
			return nil, NotFound(fmt.Sprintf("资源不存在或无权访问：%s", id))
		}
	}

	result := &SaveWorksToAssetsResult{
		Items: make([]SaveWorksToAssetsItem, 0, len(ids)),
	}
	for _, id := range ids {
		res := byID[id]
		assetID, created, err := s.repo.EnsureResourceAssetReference(userID, &res, folderID, newID(), newID())
		if err != nil {
			return nil, err
		}
		if created {
			result.CreatedCount++
		} else {
			result.ExistingCount++
		}
		result.Items = append(result.Items, SaveWorksToAssetsItem{
			ResourceID: id,
			AssetID:    assetID,
			Created:    created,
		})
	}
	return result, nil
}

// ShopActiveJobs aggregates queued/running general tasks, video replication
// analyses/runs, and shop clip attempts in parallel for the top-nav popover.
func (s *Service) ShopActiveJobs(userID string) (*ShopActiveJobsResult, error) {
	if s == nil || s.repo == nil {
		return nil, BadAuthRequest("服务未初始化")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}

	var (
		wg       sync.WaitGroup
		tasks    []model.Task
		tasksErr error

		vrAnalyses []model.VideoReplicationAnalysis
		vrATitles  map[string]string
		vrRuns     []model.VideoReplicationRun
		vrRTitles  map[string]string
		vrErr      error
		clips      []model.ShopClipAttempt
		clipTitles map[string]string
		clipErr    error
	)

	wg.Add(3)
	go func() {
		defer wg.Done()
		tasks, tasksErr = s.repo.ActiveTasksForUser(userID, shopActiveJobsLimit)
	}()
	go func() {
		defer wg.Done()
		var errA, errR error
		vrAnalyses, vrATitles, errA = s.repo.ActiveVideoReplicationAnalysesForUser(userID, shopActiveJobsLimit)
		vrRuns, vrRTitles, errR = s.repo.ActiveVideoReplicationRunsForUser(userID, shopActiveJobsLimit)
		if errA != nil {
			vrErr = errA
		} else if errR != nil {
			vrErr = errR
		}
	}()
	go func() {
		defer wg.Done()
		clips, clipTitles, clipErr = s.repo.ActiveShopClipAttemptsForUser(userID, shopActiveJobsLimit)
	}()
	wg.Wait()

	if tasksErr != nil {
		return nil, tasksErr
	}
	if vrErr != nil {
		return nil, vrErr
	}
	if clipErr != nil {
		return nil, clipErr
	}

	out := &ShopActiveJobsResult{
		Tasks:             make([]ShopActiveTaskItem, 0, len(tasks)),
		VideoReplications: make([]ShopActiveJobItem, 0, len(vrAnalyses)+len(vrRuns)),
		ShopClips:         make([]ShopActiveJobItem, 0, len(clips)),
	}

	for _, t := range tasks {
		out.Tasks = append(out.Tasks, ShopActiveTaskItem{
			ID:        t.ID,
			ProjectID: t.ProjectID,
			Type:      t.Type,
			Title:     firstNonEmpty(truncateRunes(strings.TrimSpace(t.Prompt), 40), t.Type, "生成任务"),
			Status:    string(t.Status),
			Progress:  t.Progress,
			Stage:     t.Stage,
			Href:      "/tasks?taskId=" + t.ID,
			UpdatedAt: t.UpdatedAt,
		})
	}
	for _, a := range vrAnalyses {
		out.VideoReplications = append(out.VideoReplications, ShopActiveJobItem{
			ID:        a.ID,
			ProjectID: a.ProjectID,
			Title:     firstNonEmpty(vrATitles[a.ProjectID], "视频复刻分析"),
			Kind:      "replication",
			SubKind:   "analysis",
			Status:    a.Status,
			Progress:  0,
			Href:      "/shop/video?projectId=" + a.ProjectID,
			UpdatedAt: a.UpdatedAt,
		})
	}
	for _, r := range vrRuns {
		progress := 0
		if r.SegmentCount > 0 {
			progress = (r.SucceededCount * 100) / r.SegmentCount
		}
		out.VideoReplications = append(out.VideoReplications, ShopActiveJobItem{
			ID:        r.ID,
			ProjectID: r.ProjectID,
			Title:     firstNonEmpty(vrRTitles[r.ProjectID], "视频复刻生成"),
			Kind:      "replication",
			SubKind:   "run",
			Status:    r.Status,
			Progress:  progress,
			Href:      "/shop/video?projectId=" + r.ProjectID + "&runId=" + r.ID,
			UpdatedAt: r.UpdatedAt,
		})
	}
	for _, c := range clips {
		out.ShopClips = append(out.ShopClips, ShopActiveJobItem{
			ID:        c.ID,
			ProjectID: c.ProjectID,
			Title:     firstNonEmpty(clipTitles[c.ProjectID], "抖音成片渲染"),
			Kind:      "smart_clip",
			Status:    c.Status,
			Progress:  c.Progress,
			Href:      "/shop/works?clipId=" + c.ProjectID,
			UpdatedAt: c.UpdatedAt,
		})
	}

	sort.Slice(out.VideoReplications, func(i, j int) bool {
		return out.VideoReplications[i].UpdatedAt.After(out.VideoReplications[j].UpdatedAt)
	})
	out.TotalActive = len(out.Tasks) + len(out.VideoReplications) + len(out.ShopClips)
	return out, nil
}
