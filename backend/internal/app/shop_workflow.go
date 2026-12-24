package app

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

//go:embed shop_workflow_catalog.json
var builtinShopWorkflowCatalogJSON []byte

const (
	ShopWorkflowSourceOfficial   = "official"
	ShopWorkflowSourceSubmission = "submission"
	ShopWorkflowSubmissionPrefix = "sub:"

	ShopWorkflowReviewActionApprove = "approve"
	ShopWorkflowReviewActionReject  = "reject"
	ShopWorkflowReviewActionOffline = "offline"

	shopWorkflowTitleMaxRunes       = 160
	shopWorkflowCategoryMaxRunes    = 64
	shopWorkflowDescriptionMaxRunes = 1000
	shopWorkflowReviewNoteMaxRunes  = 500
	shopWorkflowTagMaxCount         = 12
	shopWorkflowTagMaxRunes         = 32
	shopWorkflowMaxNodes            = 200
)

type officialShopWorkflowTemplate struct {
	Key               string           `json:"key"`
	Title             string           `json:"title"`
	Category          string           `json:"category"`
	Tags              []string         `json:"tags"`
	Description       string           `json:"description"`
	CoverURL          string           `json:"coverUrl"`
	CoverThumbnailURL string           `json:"coverThumbnailUrl"`
	Requirements      []string         `json:"requirements"`
	Limitation        string           `json:"limitation"`
	SortOrder         int              `json:"sortOrder"`
	Nodes             []map[string]any `json:"nodes"`
	Connections       []map[string]any `json:"connections"`
}

var (
	officialShopWorkflowOnce  sync.Once
	officialShopWorkflowList  []officialShopWorkflowTemplate
	officialShopWorkflowIndex map[string]officialShopWorkflowTemplate
	officialShopWorkflowErr   error
)

func loadOfficialShopWorkflowCatalog() ([]officialShopWorkflowTemplate, map[string]officialShopWorkflowTemplate, error) {
	officialShopWorkflowOnce.Do(func() {
		var rows []officialShopWorkflowTemplate
		if err := json.Unmarshal(builtinShopWorkflowCatalogJSON, &rows); err != nil {
			officialShopWorkflowErr = fmt.Errorf("parse shop_workflow_catalog.json: %w", err)
			return
		}
		index := make(map[string]officialShopWorkflowTemplate, len(rows))
		for _, row := range rows {
			if row.Key == "" {
				officialShopWorkflowErr = fmt.Errorf("official shop workflow entry has empty key")
				return
			}
			if _, dup := index[row.Key]; dup {
				officialShopWorkflowErr = fmt.Errorf("duplicate official shop workflow key %q", row.Key)
				return
			}
			index[row.Key] = row
		}
		officialShopWorkflowList = rows
		officialShopWorkflowIndex = index
	})
	return officialShopWorkflowList, officialShopWorkflowIndex, officialShopWorkflowErr
}

type ShopWorkflowListFilter struct {
	Category string `json:"category"`
	Query    string `json:"q"`
	Page     int    `json:"page"`
	PageSize int    `json:"pageSize"`
}

type ShopWorkflowItem struct {
	Key               string    `json:"key"`
	Source            string    `json:"source"`
	SubmissionID      string    `json:"submissionId,omitempty"`
	Title             string    `json:"title"`
	Category          string    `json:"category"`
	OriginalCategory  string    `json:"originalCategory,omitempty"`
	Tags              []string  `json:"tags"`
	Description       string    `json:"description"`
	CoverURL          string    `json:"coverUrl,omitempty"`
	CoverThumbnailURL string    `json:"coverThumbnailUrl,omitempty"`
	Requirements      []string  `json:"requirements,omitempty"`
	Limitation        string    `json:"limitation,omitempty"`
	Enabled           bool      `json:"enabled"`
	Featured          bool      `json:"featured"`
	SortOrder         int       `json:"sortOrder"`
	UseCount          int64     `json:"useCount"`
	NodeCount         int       `json:"nodeCount"`
	Status            string    `json:"status"`
	AuthorUserID      string    `json:"authorUserId,omitempty"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

type ShopWorkflowCategoryFacet struct {
	Category string `json:"category"`
	Count    int    `json:"count"`
}

type ShopWorkflowListResult struct {
	Items      []ShopWorkflowItem          `json:"items"`
	Total      int                         `json:"total"`
	Page       int                         `json:"page"`
	PageSize   int                         `json:"pageSize"`
	Categories []ShopWorkflowCategoryFacet `json:"categories"`
}

type ShopWorkflowCloneResult struct {
	CanvasProjectID string `json:"canvasProjectId"`
}

type ShopWorkflowSubmitInput struct {
	CanvasProjectID      string   `json:"canvasProjectId"`
	Title                string   `json:"title"`
	Category             string   `json:"category"`
	Tags                 []string `json:"tags"`
	Description          string   `json:"description"`
	CoverResourceID      string   `json:"coverResourceId"`
	PublicAssetsApproved bool     `json:"publicAssetsApproved"`
}

type AdminShopWorkflowCatalogPatch struct {
	Enabled          *bool   `json:"enabled"`
	Featured         *bool   `json:"featured"`
	SortOrder        *int    `json:"sortOrder"`
	OverrideCategory *string `json:"overrideCategory"`
}

type AdminShopWorkflowReviewInput struct {
	Action     string `json:"action"`
	ReviewNote string `json:"reviewNote"`
}

type AdminShopWorkflowOverview struct {
	Catalog     []ShopWorkflowItem             `json:"catalog"`
	Submissions []model.ShopWorkflowSubmission `json:"submissions"`
	Categories  []ShopWorkflowCategoryFacet    `json:"categories"`
	Total       int                            `json:"total"`
	Pending     int                            `json:"pending"`
}

func shopWorkflowSubmissionKey(id string) string {
	return ShopWorkflowSubmissionPrefix + id
}

func buildOfficialShopWorkflowItem(tpl officialShopWorkflowTemplate, state *model.ShopWorkflowCatalogState, includeAdmin bool) ShopWorkflowItem {
	item := ShopWorkflowItem{
		Key:               tpl.Key,
		Source:            ShopWorkflowSourceOfficial,
		Title:             tpl.Title,
		Category:          tpl.Category,
		Tags:              cloneStringSlice(tpl.Tags),
		Description:       tpl.Description,
		CoverURL:          tpl.CoverURL,
		CoverThumbnailURL: tpl.CoverThumbnailURL,
		Requirements:      cloneStringSlice(tpl.Requirements),
		Limitation:        tpl.Limitation,
		Enabled:           true,
		Featured:          false,
		SortOrder:         tpl.SortOrder,
		UseCount:          0,
		NodeCount:         len(tpl.Nodes),
		Status:            "published",
	}
	if includeAdmin {
		item.OriginalCategory = tpl.Category
	}
	if state != nil {
		item.Enabled = state.Enabled
		item.Featured = state.Featured
		item.SortOrder = state.SortOrder
		item.UseCount = state.UseCount
		if strings.TrimSpace(state.OverrideCategory) != "" {
			item.Category = strings.TrimSpace(state.OverrideCategory)
		}
		if !state.Enabled {
			item.Status = model.ShopWorkflowStatusOffline
		}
		item.UpdatedAt = state.UpdatedAt
	}
	return item
}

func buildSubmissionShopWorkflowItem(sub model.ShopWorkflowSubmission, includeAdmin bool) ShopWorkflowItem {
	tags := decodeShopWorkflowTags(sub.TagsJSON)
	item := ShopWorkflowItem{
		Key:          shopWorkflowSubmissionKey(sub.ID),
		Source:       ShopWorkflowSourceSubmission,
		SubmissionID: sub.ID,
		Title:        sub.Title,
		Category:     sub.Category,
		Tags:         tags,
		Description:  sub.Description,
		Enabled:      sub.Status == model.ShopWorkflowStatusApproved,
		Featured:     sub.Featured,
		SortOrder:    sub.SortOrder,
		UseCount:     sub.UseCount,
		NodeCount:    countSnapshotNodes(sub.SnapshotJSON),
		Status:       sub.Status,
		UpdatedAt:    sub.UpdatedAt,
	}
	if strings.TrimSpace(sub.CoverResourceID) != "" {
		base := "/api/shop/workflows/submissions/" + url.PathEscape(sub.ID) + "/cover"
		item.CoverURL = base
		item.CoverThumbnailURL = base + "?variant=thumbnail"
	}
	if includeAdmin {
		item.AuthorUserID = sub.UserID
	}
	return item
}

func cloneStringSlice(in []string) []string {
	if len(in) == 0 {
		return []string{}
	}
	out := make([]string, len(in))
	copy(out, in)
	return out
}

func decodeShopWorkflowTags(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return []string{}
	}
	var tags []string
	if err := json.Unmarshal([]byte(raw), &tags); err != nil {
		return []string{}
	}
	return tags
}

func countSnapshotNodes(raw string) int {
	var doc struct {
		Nodes []json.RawMessage `json:"nodes"`
	}
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		return 0
	}
	return len(doc.Nodes)
}

func sortShopWorkflowItems(items []ShopWorkflowItem) {
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].Featured != items[j].Featured {
			return items[i].Featured
		}
		if items[i].SortOrder != items[j].SortOrder {
			return items[i].SortOrder < items[j].SortOrder
		}
		if !items[i].UpdatedAt.Equal(items[j].UpdatedAt) {
			return items[i].UpdatedAt.After(items[j].UpdatedAt)
		}
		return items[i].Key < items[j].Key
	})
}

func buildShopWorkflowCategoryFacets(items []ShopWorkflowItem) []ShopWorkflowCategoryFacet {
	counts := make(map[string]int)
	for _, item := range items {
		cat := strings.TrimSpace(item.Category)
		if cat == "" {
			continue
		}
		counts[cat]++
	}
	facets := make([]ShopWorkflowCategoryFacet, 0, len(counts))
	for cat, count := range counts {
		facets = append(facets, ShopWorkflowCategoryFacet{Category: cat, Count: count})
	}
	sort.Slice(facets, func(i, j int) bool {
		if facets[i].Count != facets[j].Count {
			return facets[i].Count > facets[j].Count
		}
		return facets[i].Category < facets[j].Category
	})
	return facets
}

func matchesShopWorkflowQuery(item ShopWorkflowItem, q string) bool {
	if q == "" {
		return true
	}
	needle := strings.ToLower(q)
	if strings.Contains(strings.ToLower(item.Title), needle) ||
		strings.Contains(strings.ToLower(item.Description), needle) ||
		strings.Contains(strings.ToLower(item.Category), needle) ||
		strings.Contains(strings.ToLower(item.Key), needle) {
		return true
	}
	for _, tag := range item.Tags {
		if strings.Contains(strings.ToLower(tag), needle) {
			return true
		}
	}
	return false
}

func (s *Service) ListShopWorkflows(filter ShopWorkflowListFilter) (ShopWorkflowListResult, error) {
	catalog, _, err := loadOfficialShopWorkflowCatalog()
	if err != nil {
		return ShopWorkflowListResult{}, err
	}
	states, err := s.repo.ShopWorkflowCatalogStates()
	if err != nil {
		return ShopWorkflowListResult{}, err
	}
	stateByKey := make(map[string]*model.ShopWorkflowCatalogState, len(states))
	for i := range states {
		stateByKey[states[i].WorkflowKey] = &states[i]
	}
	approved, err := s.repo.ShopWorkflowSubmissionsByStatus(model.ShopWorkflowStatusApproved)
	if err != nil {
		return ShopWorkflowListResult{}, err
	}

	all := make([]ShopWorkflowItem, 0, len(catalog)+len(approved))
	for _, tpl := range catalog {
		item := buildOfficialShopWorkflowItem(tpl, stateByKey[tpl.Key], false)
		if !item.Enabled {
			continue
		}
		all = append(all, item)
	}
	for _, sub := range approved {
		all = append(all, buildSubmissionShopWorkflowItem(sub, false))
	}

	categories := buildShopWorkflowCategoryFacets(all)
	catFilter := strings.TrimSpace(filter.Category)
	if catFilter == "all" {
		catFilter = ""
	}
	query := strings.TrimSpace(filter.Query)

	filtered := make([]ShopWorkflowItem, 0, len(all))
	for _, item := range all {
		if catFilter != "" && item.Category != catFilter {
			continue
		}
		if !matchesShopWorkflowQuery(item, query) {
			continue
		}
		filtered = append(filtered, item)
	}
	sortShopWorkflowItems(filtered)

	page := filter.Page
	if page <= 0 {
		page = 1
	}
	pageSize := filter.PageSize
	if pageSize <= 0 {
		pageSize = 24
	}
	if pageSize > 100 {
		pageSize = 100
	}
	total := len(filtered)
	start := (page - 1) * pageSize
	if start >= total {
		return ShopWorkflowListResult{
			Items:      []ShopWorkflowItem{},
			Total:      total,
			Page:       page,
			PageSize:   pageSize,
			Categories: categories,
		}, nil
	}
	end := start + pageSize
	if end > total {
		end = total
	}
	return ShopWorkflowListResult{
		Items:      filtered[start:end],
		Total:      total,
		Page:       page,
		PageSize:   pageSize,
		Categories: categories,
	}, nil
}

func normalizeShopWorkflowTags(tags []string) ([]string, error) {
	seen := make(map[string]struct{}, len(tags))
	out := make([]string, 0, len(tags))
	for _, raw := range tags {
		tag := strings.TrimSpace(raw)
		if tag == "" {
			continue
		}
		if utf8.RuneCountInString(tag) > shopWorkflowTagMaxRunes {
			return nil, BadAuthRequest(fmt.Sprintf("单个标签不能超过 %d 个字符", shopWorkflowTagMaxRunes))
		}
		if _, dup := seen[tag]; dup {
			continue
		}
		seen[tag] = struct{}{}
		out = append(out, tag)
		if len(out) > shopWorkflowTagMaxCount {
			return nil, BadAuthRequest(fmt.Sprintf("标签最多只能设置 %d 个", shopWorkflowTagMaxCount))
		}
	}
	return out, nil
}

var shopWorkflowForbiddenMetaKeys = map[string]struct{}{
	"resourceid":        {},
	"storagekey":        {},
	"assetid":           {},
	"assetids":          {},
	"assets":            {},
	"attachments":       {},
	"url":               {},
	"src":               {},
	"sourceurl":         {},
	"thumbnailurl":      {},
	"previewurl":        {},
	"videourl":          {},
	"audiourl":          {},
	"posterurl":         {},
	"imageurl":          {},
	"imageurls":         {},
	"referenceimages":   {},
	"filekey":           {},
	"downloadurl":       {},
	"signedurl":         {},
	"ownerid":           {},
	"userid":            {},
	"projectid":         {},
	"taskid":            {},
	"generationkey":     {},
	"videoprojectid":    {},
	"videotaskid":       {},
	"apikey":            {},
	"cookie":            {},
	"cookies":           {},
	"authorization":     {},
	"accesstoken":       {},
	"refreshtoken":      {},
	"secret":            {},
	"coverresourceid":   {},
	"resultresourceid":  {},
	"resultresourceids": {},
	"inputresourceids":  {},
}

func isPrivateResourceString(v string) bool {
	trimmed := strings.TrimSpace(strings.ToLower(v))
	if trimmed == "" {
		return false
	}
	return strings.HasPrefix(trimmed, "resource:") ||
		strings.Contains(trimmed, "/api/resources/") ||
		strings.Contains(trimmed, "/resources/") && strings.Contains(trimmed, "/file")
}

func sanitizeShopWorkflowValue(v any) any {
	switch typed := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(typed))
		for k, val := range typed {
			if _, banned := shopWorkflowForbiddenMetaKeys[strings.ToLower(strings.TrimSpace(k))]; banned {
				continue
			}
			sanitized := sanitizeShopWorkflowValue(val)
			if sanitized == nil {
				continue
			}
			out[k] = sanitized
		}
		return out
	case []any:
		out := make([]any, 0, len(typed))
		for _, item := range typed {
			sanitized := sanitizeShopWorkflowValue(item)
			if sanitized == nil {
				continue
			}
			out = append(out, sanitized)
		}
		return out
	case string:
		if isPrivateResourceString(typed) {
			return nil
		}
		return typed
	default:
		return typed
	}
}

func sanitizeShopWorkflowMetadata(nodeType string, raw map[string]any) map[string]any {
	out := make(map[string]any)
	if raw != nil {
		for k, v := range raw {
			lk := strings.ToLower(strings.TrimSpace(k))
			if _, banned := shopWorkflowForbiddenMetaKeys[lk]; banned {
				continue
			}
			if nodeType != "text" && lk == "content" {
				continue
			}
			if lk == "sampleurl" {
				if s, ok := v.(string); ok && strings.HasPrefix(strings.TrimSpace(s), "/commerce-workflows/") {
					out[k] = strings.TrimSpace(s)
				}
				continue
			}
			sanitized := sanitizeShopWorkflowValue(v)
			if sanitized == nil {
				continue
			}
			out[k] = sanitized
		}
	}
	if nodeType != "text" {
		out["placeholder"] = true
	}
	return out
}

func sanitizeShopWorkflowSnapshot(rawPayload string) (string, int, error) {
	var doc map[string]any
	if err := json.Unmarshal([]byte(rawPayload), &doc); err != nil || doc == nil {
		return "", 0, BadAuthRequest("源画布文档格式无效，无法生成工作流快照")
	}
	rawNodes, _ := doc["nodes"].([]any)
	if len(rawNodes) == 0 {
		return "", 0, BadAuthRequest("源画布没有可投稿的节点")
	}
	if len(rawNodes) > shopWorkflowMaxNodes {
		return "", 0, BadAuthRequest(fmt.Sprintf("工作流节点数量不能超过 %d 个", shopWorkflowMaxNodes))
	}

	nodes := make([]map[string]any, 0, len(rawNodes))
	validIDs := make(map[string]struct{}, len(rawNodes))
	for _, entry := range rawNodes {
		node, ok := entry.(map[string]any)
		if !ok {
			continue
		}
		id, _ := node["id"].(string)
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, dup := validIDs[id]; dup {
			continue
		}
		nodeType, _ := node["type"].(string)
		nodeType = strings.TrimSpace(nodeType)
		if nodeType == "" {
			nodeType = "image"
		}
		clean := map[string]any{
			"id":   id,
			"type": nodeType,
		}
		if title, ok := node["title"].(string); ok && strings.TrimSpace(title) != "" {
			clean["title"] = strings.TrimSpace(title)
		}
		if pos, ok := node["position"].(map[string]any); ok {
			x, _ := pos["x"].(float64)
			y, _ := pos["y"].(float64)
			clean["position"] = map[string]any{"x": x, "y": y}
		} else {
			x, _ := node["x"].(float64)
			y, _ := node["y"].(float64)
			clean["position"] = map[string]any{"x": x, "y": y}
		}
		if w, ok := node["width"].(float64); ok && w > 0 {
			clean["width"] = w
		}
		if h, ok := node["height"].(float64); ok && h > 0 {
			clean["height"] = h
		}
		if gid, ok := node["groupId"].(string); ok && strings.TrimSpace(gid) != "" {
			clean["groupId"] = strings.TrimSpace(gid)
		}
		metaRaw, _ := node["metadata"].(map[string]any)
		clean["metadata"] = sanitizeShopWorkflowMetadata(nodeType, metaRaw)
		if nodeType == "text" {
			if c, ok := node["content"].(string); ok && !isPrivateResourceString(c) {
				if meta, ok := clean["metadata"].(map[string]any); ok {
					if _, exists := meta["content"]; !exists {
						meta["content"] = c
					}
				}
			}
		}
		nodes = append(nodes, clean)
		validIDs[id] = struct{}{}
	}
	if len(nodes) == 0 {
		return "", 0, BadAuthRequest("源画布没有有效的可投稿节点")
	}

	rawConns, _ := doc["connections"].([]any)
	conns := make([]map[string]any, 0, len(rawConns))
	for _, entry := range rawConns {
		edge, ok := entry.(map[string]any)
		if !ok {
			continue
		}
		from, _ := edge["fromNodeId"].(string)
		to, _ := edge["toNodeId"].(string)
		from, to = strings.TrimSpace(from), strings.TrimSpace(to)
		if from == "" || to == "" || from == to {
			continue
		}
		if _, ok := validIDs[from]; !ok {
			continue
		}
		if _, ok := validIDs[to]; !ok {
			continue
		}
		id, _ := edge["id"].(string)
		id = strings.TrimSpace(id)
		if id == "" {
			id = from + "->" + to
		}
		conns = append(conns, map[string]any{
			"id":         id,
			"fromNodeId": from,
			"toNodeId":   to,
		})
	}

	snapshotBytes, err := json.Marshal(map[string]any{
		"nodes":       nodes,
		"connections": conns,
	})
	if err != nil {
		return "", 0, err
	}
	return string(snapshotBytes), len(nodes), nil
}

func (s *Service) SubmitShopWorkflow(user *model.User, input ShopWorkflowSubmitInput) (*model.ShopWorkflowSubmission, error) {
	if user == nil {
		return nil, Unauthorized("请先登录")
	}
	canvasID := strings.TrimSpace(input.CanvasProjectID)
	if canvasID == "" {
		return nil, BadAuthRequest("请选择要投稿的画布项目")
	}
	title := strings.TrimSpace(input.Title)
	if title == "" || utf8.RuneCountInString(title) > shopWorkflowTitleMaxRunes {
		return nil, BadAuthRequest(fmt.Sprintf("工作流标题不能为空且不能超过 %d 个字符", shopWorkflowTitleMaxRunes))
	}
	category := strings.TrimSpace(input.Category)
	if category == "" || utf8.RuneCountInString(category) > shopWorkflowCategoryMaxRunes {
		return nil, BadAuthRequest(fmt.Sprintf("工作流分类不能为空且不能超过 %d 个字符", shopWorkflowCategoryMaxRunes))
	}
	description := strings.TrimSpace(input.Description)
	if utf8.RuneCountInString(description) > shopWorkflowDescriptionMaxRunes {
		return nil, BadAuthRequest(fmt.Sprintf("工作流简介不能超过 %d 个字符", shopWorkflowDescriptionMaxRunes))
	}
	tags, err := normalizeShopWorkflowTags(input.Tags)
	if err != nil {
		return nil, err
	}
	coverID := strings.TrimSpace(input.CoverResourceID)
	if !input.PublicAssetsApproved && coverID != "" {
		return nil, BadAuthRequest("未勾选公开素材授权时不允许携带私有封面资源 ID")
	}
	if coverID != "" {
		if _, err := s.repo.ResourceForUser(user.ID, coverID); err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, BadAuthRequest("封面资源不存在或无权使用")
			}
			return nil, err
		}
	}

	project, err := s.repo.CanvasProjectForUser(user.ID, canvasID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("画布项目不存在或无权访问")
		}
		return nil, err
	}

	snapshotJSON, _, err := sanitizeShopWorkflowSnapshot(project.PayloadJSON)
	if err != nil {
		return nil, err
	}
	tagsJSON, err := json.Marshal(tags)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	row := &model.ShopWorkflowSubmission{
		ID:                   uuid.NewString(),
		UserID:               user.ID,
		CanvasProjectID:      project.ID,
		Title:                title,
		Category:             category,
		TagsJSON:             string(tagsJSON),
		Description:          description,
		CoverResourceID:      coverID,
		SnapshotJSON:         snapshotJSON,
		PublicAssetsApproved: input.PublicAssetsApproved,
		Status:               model.ShopWorkflowStatusPending,
		CreatedAt:            now,
		UpdatedAt:            now,
	}
	if err := s.repo.CreateShopWorkflowSubmission(row); err != nil {
		return nil, err
	}
	return row, nil
}

func (s *Service) MyShopWorkflowSubmissions(user *model.User) ([]model.ShopWorkflowSubmission, error) {
	if user == nil {
		return nil, Unauthorized("请先登录")
	}
	return s.repo.ShopWorkflowSubmissionsByUser(user.ID)
}

func (s *Service) GetShopWorkflowSubmission(user *model.User, id string) (*model.ShopWorkflowSubmission, error) {
	if user == nil {
		return nil, Unauthorized("请先登录")
	}
	sub, err := s.repo.ShopWorkflowSubmissionByID(strings.TrimSpace(id))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("工作流投稿不存在")
		}
		return nil, err
	}
	if sub.Status != model.ShopWorkflowStatusApproved {
		if sub.UserID != user.ID && s.RequireAdmin(user) != nil {
			return nil, NotFound("工作流投稿不存在")
		}
	} else if sub.UserID != user.ID && s.RequireAdmin(user) != nil {
		// Public consumers receive the proxy URL through the catalog, never the
		// owner's private resource ID.
		copy := *sub
		copy.CoverResourceID = ""
		sub = &copy
	}
	return sub, nil
}

// PrepareShopWorkflowSubmissionCover authorizes a submission cover and opens it
// through the server-owned resource stream. Approved covers are public; other
// statuses require the owner or an administrator.
func (s *Service) PrepareShopWorkflowSubmissionCover(actor *model.User, id string, variant assets.ResourceVariant, rangeHeader string) (*ResourceDelivery, error) {
	sub, err := s.repo.ShopWorkflowSubmissionByID(strings.TrimSpace(id))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("工作流投稿不存在")
		}
		return nil, err
	}
	if strings.TrimSpace(sub.CoverResourceID) == "" {
		return nil, NotFound("工作流投稿没有封面")
	}
	if sub.Status != model.ShopWorkflowStatusApproved {
		if actor == nil || (actor.ID != sub.UserID && s.RequireAdmin(actor) != nil) {
			return nil, NotFound("工作流投稿不存在")
		}
	}
	resource, err := s.repo.ResourceForUser(sub.UserID, sub.CoverResourceID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("工作流封面资源不存在")
		}
		return nil, err
	}
	if resource.Kind != "image" {
		return nil, BadAuthRequest("工作流封面必须是图片资源")
	}
	if resource.Status != model.ResourceStatusReady {
		return nil, NewAppError(http.StatusConflict, "工作流封面尚未就绪")
	}
	streamResource := resource
	actualVariant := assets.VariantOriginal
	if variant == assets.VariantThumbnail {
		actualVariant, _ = assets.ThumbnailVariant(resource)
		if actualVariant == assets.VariantThumbnail {
			thumbnail := *resource
			thumbnail.ObjectKey = assets.ThumbnailObjectKey(resource.ObjectKey)
			thumbnail.MimeType = resource.ThumbnailMimeType
			thumbnail.Size = resource.ThumbnailSize
			thumbnail.Width = resource.ThumbnailWidth
			thumbnail.Height = resource.ThumbnailHeight
			streamResource = &thumbnail
		}
	}
	stream, err := s.openResourceRange(sub.UserID, streamResource, rangeHeader)
	if err != nil {
		return nil, err
	}
	return &ResourceDelivery{
		Resource: stream.Resource,
		Stream:   stream,
		Access: &assets.ResourceAccess{
			// The cover endpoint streams bytes and must never serialize the owner's
			// private resource identifier, including access=1 diagnostic branches.
			ResourceID:       "",
			RequestedVariant: variant,
			ActualVariant:    actualVariant,
			Delivery:         assets.DeliveryProxy,
			Revision:         resource.ETag,
		},
	}, nil
}

func instantiateClonedCanvasPayload(projectID string, title string, sourceKey string, rawNodes []map[string]any, rawConns []map[string]any, now time.Time) (string, error) {
	nodeIDMap := make(map[string]string, len(rawNodes))
	groupIDMap := make(map[string]string)
	clonedNodes := make([]map[string]any, 0, len(rawNodes))

	for _, node := range rawNodes {
		oldID, _ := node["id"].(string)
		newID := uuid.NewString()
		if oldID != "" {
			nodeIDMap[oldID] = newID
		}
		copyNode := make(map[string]any, len(node))
		for k, v := range node {
			switch strings.ToLower(strings.TrimSpace(k)) {
			case "id", "resourceid", "storagekey", "taskid", "generationkey", "videoprojectid", "videotaskid":
				continue
			case "groupid":
				if gid, ok := v.(string); ok && strings.TrimSpace(gid) != "" {
					mapped, exists := groupIDMap[gid]
					if !exists {
						mapped = uuid.NewString()
						groupIDMap[gid] = mapped
					}
					copyNode["groupId"] = mapped
				}
			case "metadata":
				nodeType, _ := node["type"].(string)
				metaMap, _ := v.(map[string]any)
				copyNode["metadata"] = sanitizeShopWorkflowMetadata(nodeType, metaMap)
			default:
				copyNode[k] = sanitizeShopWorkflowValue(v)
			}
		}
		copyNode["id"] = newID
		clonedNodes = append(clonedNodes, copyNode)
	}

	// Frame slots point to nodes independently of edges and may reference later nodes.
	for _, node := range clonedNodes {
		if node["type"] != "video" {
			continue
		}
		meta, _ := node["metadata"].(map[string]any)
		for _, field := range []string{"videoStartFrameNodeId", "videoEndFrameNodeId"} {
			oldID, _ := meta[field].(string)
			if newID, ok := nodeIDMap[oldID]; ok {
				meta[field] = newID
			} else {
				delete(meta, field)
			}
		}
	}

	clonedConns := make([]map[string]any, 0, len(rawConns))
	for _, edge := range rawConns {
		fromOld, _ := edge["fromNodeId"].(string)
		toOld, _ := edge["toNodeId"].(string)
		fromNew := nodeIDMap[fromOld]
		toNew := nodeIDMap[toOld]
		if fromNew == "" || toNew == "" || fromNew == toNew {
			continue
		}
		clonedConns = append(clonedConns, map[string]any{
			"id":         uuid.NewString(),
			"fromNodeId": fromNew,
			"toNodeId":   toNew,
		})
	}

	doc := map[string]any{
		"id":                projectID,
		"title":             title,
		"source":            "shop_workflow",
		"sourceWorkflowKey": sourceKey,
		"nodes":             clonedNodes,
		"connections":       clonedConns,
		"updatedAt":         now,
	}
	encoded, err := json.Marshal(doc)
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

func (s *Service) CloneShopWorkflow(user *model.User, key string) (ShopWorkflowCloneResult, error) {
	if user == nil {
		return ShopWorkflowCloneResult{}, Unauthorized("请先登录")
	}
	key = strings.TrimSpace(key)
	if key == "" {
		return ShopWorkflowCloneResult{}, NotFound("工作流模板不存在")
	}
	now := time.Now().UTC()
	projectID := uuid.NewString()

	if strings.HasPrefix(key, ShopWorkflowSubmissionPrefix) {
		subID := strings.TrimPrefix(key, ShopWorkflowSubmissionPrefix)
		sub, err := s.repo.ShopWorkflowSubmissionByID(subID)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ShopWorkflowCloneResult{}, NotFound("工作流模板不存在或已下架")
			}
			return ShopWorkflowCloneResult{}, err
		}
		if sub.Status != model.ShopWorkflowStatusApproved {
			return ShopWorkflowCloneResult{}, NotFound("工作流模板不存在或已下架")
		}
		sanitized, _, err := sanitizeShopWorkflowSnapshot(sub.SnapshotJSON)
		if err != nil {
			return ShopWorkflowCloneResult{}, err
		}
		var doc struct {
			Nodes       []map[string]any `json:"nodes"`
			Connections []map[string]any `json:"connections"`
		}
		if err := json.Unmarshal([]byte(sanitized), &doc); err != nil {
			return ShopWorkflowCloneResult{}, err
		}
		payload, err := instantiateClonedCanvasPayload(projectID, sub.Title, key, doc.Nodes, doc.Connections, now)
		if err != nil {
			return ShopWorkflowCloneResult{}, err
		}
		project := model.CanvasProject{
			ID:          projectID,
			UserID:      user.ID,
			Title:       sub.Title,
			PayloadJSON: payload,
			Revision:    0,
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		if err := s.repo.UpsertCanvasProject(&project); err != nil {
			return ShopWorkflowCloneResult{}, err
		}
		if _, err := s.repo.IncrementShopWorkflowSubmissionUseCount(sub.ID); err != nil {
			return ShopWorkflowCloneResult{}, err
		}
		return ShopWorkflowCloneResult{CanvasProjectID: project.ID}, nil
	}

	_, index, err := loadOfficialShopWorkflowCatalog()
	if err != nil {
		return ShopWorkflowCloneResult{}, err
	}
	tpl, ok := index[key]
	if !ok {
		return ShopWorkflowCloneResult{}, NotFound("工作流模板不存在")
	}
	state, err := s.repo.ShopWorkflowCatalogStateByKey(key)
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return ShopWorkflowCloneResult{}, err
	}
	if err == nil && !state.Enabled {
		return ShopWorkflowCloneResult{}, NotFound("工作流模板不存在或已下架")
	}

	payload, err := instantiateClonedCanvasPayload(projectID, tpl.Title, tpl.Key, tpl.Nodes, tpl.Connections, now)
	if err != nil {
		return ShopWorkflowCloneResult{}, err
	}
	project := model.CanvasProject{
		ID:          projectID,
		UserID:      user.ID,
		Title:       tpl.Title,
		PayloadJSON: payload,
		Revision:    0,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if err := s.repo.UpsertCanvasProject(&project); err != nil {
		return ShopWorkflowCloneResult{}, err
	}
	defaults := model.ShopWorkflowCatalogState{
		WorkflowKey: tpl.Key,
		Enabled:     true,
		Featured:    false,
		SortOrder:   tpl.SortOrder,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if err := s.repo.IncrementShopWorkflowCatalogUseCount(tpl.Key, defaults); err != nil {
		return ShopWorkflowCloneResult{}, err
	}
	return ShopWorkflowCloneResult{CanvasProjectID: project.ID}, nil
}

func (s *Service) AdminListShopWorkflows(actor *model.User) (AdminShopWorkflowOverview, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return AdminShopWorkflowOverview{}, err
	}
	catalog, _, err := loadOfficialShopWorkflowCatalog()
	if err != nil {
		return AdminShopWorkflowOverview{}, err
	}
	states, err := s.repo.ShopWorkflowCatalogStates()
	if err != nil {
		return AdminShopWorkflowOverview{}, err
	}
	stateByKey := make(map[string]*model.ShopWorkflowCatalogState, len(states))
	for i := range states {
		stateByKey[states[i].WorkflowKey] = &states[i]
	}
	submissions, err := s.repo.ShopWorkflowSubmissionsAll()
	if err != nil {
		return AdminShopWorkflowOverview{}, err
	}
	items := make([]ShopWorkflowItem, 0, len(catalog))
	for _, tpl := range catalog {
		items = append(items, buildOfficialShopWorkflowItem(tpl, stateByKey[tpl.Key], true))
	}
	sortShopWorkflowItems(items)
	pending := 0
	for _, sub := range submissions {
		if sub.Status == model.ShopWorkflowStatusPending {
			pending++
		}
	}
	return AdminShopWorkflowOverview{
		Catalog:     items,
		Submissions: submissions,
		Categories:  buildShopWorkflowCategoryFacets(items),
		Total:       len(items),
		Pending:     pending,
	}, nil
}

func (s *Service) AdminUpdateShopWorkflowCatalog(actor *model.User, key string, patch AdminShopWorkflowCatalogPatch) (ShopWorkflowItem, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return ShopWorkflowItem{}, err
	}
	key = strings.TrimSpace(key)
	_, index, err := loadOfficialShopWorkflowCatalog()
	if err != nil {
		return ShopWorkflowItem{}, err
	}
	tpl, ok := index[key]
	if !ok {
		return ShopWorkflowItem{}, NotFound("官方工作流模板不存在")
	}

	now := time.Now().UTC()
	state := model.ShopWorkflowCatalogState{
		WorkflowKey: tpl.Key,
		Enabled:     true,
		Featured:    false,
		SortOrder:   tpl.SortOrder,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if existing, err := s.repo.ShopWorkflowCatalogStateByKey(tpl.Key); err == nil {
		state = *existing
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return ShopWorkflowItem{}, err
	}

	if patch.Enabled != nil {
		state.Enabled = *patch.Enabled
	}
	if patch.Featured != nil {
		state.Featured = *patch.Featured
	}
	if patch.SortOrder != nil {
		if *patch.SortOrder < 0 || *patch.SortOrder > 1_000_000 {
			return ShopWorkflowItem{}, BadAuthRequest("排序值必须在 0 到 1000000 之间")
		}
		state.SortOrder = *patch.SortOrder
	}
	if patch.OverrideCategory != nil {
		cat := strings.TrimSpace(*patch.OverrideCategory)
		if utf8.RuneCountInString(cat) > shopWorkflowCategoryMaxRunes {
			return ShopWorkflowItem{}, BadAuthRequest(fmt.Sprintf("分类名不能超过 %d 个字符", shopWorkflowCategoryMaxRunes))
		}
		state.OverrideCategory = cat
	}
	state.UpdatedBy = actor.ID
	state.UpdatedAt = now

	audit, err := newAdminAuditEvent(
		actor,
		"shop_workflow.catalog.update",
		"shop_workflow_catalog",
		tpl.Key,
		fmt.Sprintf("更新官方电商工作流配置：%s", tpl.Key),
		map[string]any{
			"enabled":          state.Enabled,
			"featured":         state.Featured,
			"sortOrder":        state.SortOrder,
			"overrideCategory": state.OverrideCategory,
		},
	)
	if err != nil {
		return ShopWorkflowItem{}, err
	}
	if err := s.repo.SaveShopWorkflowCatalogStateWithAudit(&state, audit); err != nil {
		return ShopWorkflowItem{}, err
	}
	return buildOfficialShopWorkflowItem(tpl, &state, true), nil
}

func (s *Service) AdminReviewShopWorkflowSubmission(actor *model.User, id string, input AdminShopWorkflowReviewInput) (*model.ShopWorkflowSubmission, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	id = strings.TrimSpace(id)
	action := strings.TrimSpace(strings.ToLower(input.Action))
	note := strings.TrimSpace(input.ReviewNote)
	if utf8.RuneCountInString(note) > shopWorkflowReviewNoteMaxRunes {
		return nil, BadAuthRequest(fmt.Sprintf("审核备注不能超过 %d 个字符", shopWorkflowReviewNoteMaxRunes))
	}

	var nextStatus string
	var allowedFrom []string
	var summaryPrefix string
	switch action {
	case ShopWorkflowReviewActionApprove:
		nextStatus = model.ShopWorkflowStatusApproved
		allowedFrom = []string{model.ShopWorkflowStatusPending, model.ShopWorkflowStatusRejected, model.ShopWorkflowStatusOffline}
		summaryPrefix = "审核通过电商工作流投稿"
	case ShopWorkflowReviewActionReject:
		if note == "" {
			return nil, BadAuthRequest("驳回工作流投稿时必须填写原因")
		}
		nextStatus = model.ShopWorkflowStatusRejected
		allowedFrom = []string{model.ShopWorkflowStatusPending}
		summaryPrefix = "驳回电商工作流投稿"
	case ShopWorkflowReviewActionOffline:
		nextStatus = model.ShopWorkflowStatusOffline
		allowedFrom = []string{model.ShopWorkflowStatusApproved}
		summaryPrefix = "下架电商工作流投稿"
	default:
		return nil, BadAuthRequest("审核动作仅支持 approve、reject 或 offline")
	}

	existing, err := s.repo.ShopWorkflowSubmissionByID(id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("工作流投稿不存在")
		}
		return nil, err
	}

	now := time.Now().UTC()
	updates := map[string]any{
		"status":      nextStatus,
		"review_note": note,
		"reviewed_by": actor.ID,
		"reviewed_at": now,
		"updated_at":  now,
	}
	audit, err := newAdminAuditEvent(
		actor,
		"shop_workflow.submission."+action,
		"shop_workflow_submission",
		existing.ID,
		fmt.Sprintf("%s：%s", summaryPrefix, existing.Title),
		map[string]any{
			"previousStatus": existing.Status,
			"nextStatus":     nextStatus,
			"reviewNote":     note,
		},
	)
	if err != nil {
		return nil, err
	}

	updated, err := s.repo.ReviewShopWorkflowSubmissionWithAudit(existing.ID, allowedFrom, updates, audit)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("工作流投稿不存在")
		}
		return nil, err
	}
	if !updated {
		return nil, kernel.NewAppError(http.StatusConflict, "当前投稿状态不允许执行该审核操作，请刷新后重试")
	}
	return s.repo.ShopWorkflowSubmissionByID(existing.ID)
}
