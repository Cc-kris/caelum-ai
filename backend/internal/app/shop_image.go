package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"yingce/backend/internal/model"
)

const (
	shopImageSourceModule = "shop_image"

	ShopImageModeChat       = "chat"
	ShopImageModeThreeView  = "three_view"
	ShopImageModeTryon      = "tryon"
	ShopImageModeBackground = "background"
	ShopImageModePattern    = "pattern"
)

var shopThreeViewAngles = []struct {
	label  string
	prompt string
}{
	{label: "front", prompt: "正视图（Front view），平视居中构图，完整展示商品正面结构、轮廓与材质细节，干净棚拍光线，保持主体特征一致。"},
	{label: "side", prompt: "侧视图（Side profile view），90度正侧面构图，清晰展示商品厚度、侧面曲线与边缘工艺，干净棚拍光线，保持主体特征一致。"},
	{label: "back", prompt: "背视图（Back view），完整背面平视构图，准确呈现背部结构与收口细节，干净棚拍光线，保持主体特征一致。"},
}

type ShopImageTaskRequest struct {
	Mode                 string   `json:"mode"`
	ProductResourceIDs   []string `json:"productResourceIds"`
	ModelResourceID      string   `json:"modelResourceId,omitempty"`
	GarmentResourceIDs   []string `json:"garmentResourceIds,omitempty"`
	BackgroundResourceID string   `json:"backgroundResourceId,omitempty"`
	Prompt               string   `json:"prompt"`
	NegativePrompt       string   `json:"negativePrompt,omitempty"`
	LogicalModelID       string   `json:"logicalModelId"`
	ChannelModelID       string   `json:"channelModelId,omitempty"`
	Ratio                string   `json:"ratio"`
	Resolution           string   `json:"resolution"`
	Count                int      `json:"count"`
	ProjectID            string   `json:"projectId,omitempty"`
	IdempotencyKey       string   `json:"idempotencyKey"`
}

type ShopImageTaskResult struct {
	Mode              string                     `json:"mode"`
	Count             int                        `json:"count"`
	Executions        []model.EcommerceExecution `json:"executions"`
	UnitMicrocredits  int64                      `json:"unitMicrocredits"`
	TotalMicrocredits int64                      `json:"totalMicrocredits"`
	Sufficient        bool                       `json:"sufficient"`
	Replayed          bool                       `json:"replayed,omitempty"`
}

type ShopImageRecordPage struct {
	Records  []model.EcommerceExecution `json:"records"`
	Total    int64                      `json:"total"`
	Page     int                        `json:"page"`
	PageSize int                        `json:"pageSize"`
}

// QuoteShopCommerce exposes the shared commerce billing bridge quote for /api/shop/quote.
func (s *Service) QuoteShopCommerce(userID string, req CommerceQuoteRequest) (CommerceQuoteResult, error) {
	req.UserID = strings.TrimSpace(userID)
	return s.QuoteCommerceAction(req)
}

// CreateShopImageTasks validates inputs for the 5 shop image modes, quotes the
// unit/total cost, enqueues pending ecommerce_executions rows, and wakes the
// bounded dispatcher so jobs never collide with ActiveTaskLimit=5.
func (s *Service) CreateShopImageTasks(userID string, req ShopImageTaskRequest) (*ShopImageTaskResult, error) {
	if err := s.RequireFeature(FeatureEcommerce); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}

	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	productIDs := compactTrimmedIDs(req.ProductResourceIDs)
	modelID := strings.TrimSpace(req.ModelResourceID)
	garmentIDs := compactTrimmedIDs(req.GarmentResourceIDs)
	backgroundID := strings.TrimSpace(req.BackgroundResourceID)
	prompt := strings.TrimSpace(req.Prompt)
	baseKey := strings.TrimSpace(req.IdempotencyKey)

	if len(baseKey) > 120 {
		return nil, BadAuthRequest("幂等键过长")
	}
	if len(prompt) > 4000 {
		return nil, BadAuthRequest("提示词不能超过 4000 字符")
	}

	count := req.Count
	if count == 0 {
		count = 1
	}

	var inputResources []map[string]any
	switch mode {
	case ShopImageModeChat:
		if len(productIDs) < 1 || len(productIDs) > 5 {
			return nil, BadAuthRequest("对话生图模式需要 1 到 5 张参考图（productResourceIds）")
		}
		if count < 1 || count > 4 {
			return nil, BadAuthRequest("对话生图模式生成数量须为 1 到 4")
		}
		if prompt == "" {
			return nil, BadAuthRequest("请输入生成描述（prompt）")
		}
		for _, id := range productIDs {
			inputResources = append(inputResources, map[string]any{"storageKey": "resource:" + id, "role": "product"})
		}

	case ShopImageModeThreeView:
		if len(productIDs) != 1 {
			return nil, BadAuthRequest("三视图模式须提供且仅提供 1 张输入图（productResourceIds）")
		}
		// Three-view always emits front, side, and back slots.
		count = 3
		inputResources = append(inputResources, map[string]any{"storageKey": "resource:" + productIDs[0], "role": "product"})

	case ShopImageModeTryon:
		if modelID == "" {
			return nil, BadAuthRequest("换装模式缺少必填模特图槽位（modelResourceId）")
		}
		if len(garmentIDs) < 1 {
			return nil, BadAuthRequest("换装模式缺少必填服装图槽位（garmentResourceIds）")
		}
		if len(garmentIDs) > 3 {
			return nil, BadAuthRequest("换装模式最多支持 3 张服装图（garmentResourceIds）")
		}
		if count < 1 || count > 4 {
			return nil, BadAuthRequest("换装模式生成数量须为 1 到 4")
		}
		inputResources = append(inputResources, map[string]any{"storageKey": "resource:" + modelID, "role": "model"})
		for _, id := range garmentIDs {
			inputResources = append(inputResources, map[string]any{"storageKey": "resource:" + id, "role": "garment"})
		}
		for _, id := range productIDs {
			inputResources = append(inputResources, map[string]any{"storageKey": "resource:" + id, "role": "product"})
		}

	case ShopImageModeBackground:
		if len(productIDs) != 1 {
			return nil, BadAuthRequest("换背景模式须提供且仅提供 1 张商品图（productResourceIds）")
		}
		if backgroundID == "" && prompt == "" {
			return nil, BadAuthRequest("换背景模式须提供背景描述（prompt）或背景参考图（backgroundResourceId）")
		}
		if count < 1 || count > 4 {
			return nil, BadAuthRequest("换背景模式生成数量须为 1 到 4")
		}
		inputResources = append(inputResources, map[string]any{"storageKey": "resource:" + productIDs[0], "role": "product"})
		if backgroundID != "" {
			inputResources = append(inputResources, map[string]any{"storageKey": "resource:" + backgroundID, "role": "background"})
		}

	case ShopImageModePattern:
		if len(productIDs) != 1 {
			return nil, BadAuthRequest("印花提取模式须提供且仅提供 1 张实拍图（productResourceIds）")
		}
		if count < 1 || count > 2 {
			return nil, BadAuthRequest("印花提取模式生成数量须为 1 到 2")
		}
		inputResources = append(inputResources, map[string]any{"storageKey": "resource:" + productIDs[0], "role": "pattern_source"})

	default:
		return nil, BadAuthRequest("不支持的商业生图模式：" + strings.TrimSpace(req.Mode))
	}

	if projectID := strings.TrimSpace(req.ProjectID); projectID != "" {
		if _, err := s.repo.EcommerceProject(userID, projectID); err != nil {
			return nil, NotFound("关联的电商项目不存在")
		}
	}

	if err := s.verifyOwnedImageResources(userID, uniqueResourceIDsFromRefs(inputResources)); err != nil {
		return nil, err
	}

	if baseKey != "" {
		existing, err := s.repo.EcommerceExecutionsByIdempotencyPrefix(userID, baseKey)
		if err != nil {
			return nil, err
		}
		if len(existing) > 0 {
			var unit int64
			for _, row := range existing {
				if row.UnitMicrocredits > unit {
					unit = row.UnitMicrocredits
				}
			}
			return &ShopImageTaskResult{
				Mode:              mode,
				Count:             len(existing),
				Executions:        existing,
				UnitMicrocredits:  unit,
				TotalMicrocredits: unit * int64(len(existing)),
				Sufficient:        true,
				Replayed:          true,
			}, nil
		}
	}

	quoteParams := map[string]any{}
	if ratio := strings.TrimSpace(req.Ratio); ratio != "" {
		quoteParams["ratio"] = ratio
	}
	if resolution := strings.TrimSpace(req.Resolution); resolution != "" {
		quoteParams["resolution"] = resolution
	}
	quote, err := s.QuoteCommerceAction(CommerceQuoteRequest{
		UserID:         userID,
		Capability:     "image",
		LogicalModelID: strings.TrimSpace(req.LogicalModelID),
		ChannelModelID: strings.TrimSpace(req.ChannelModelID),
		Scene:          "shop_image_" + mode,
		Units:          count,
		Params:         quoteParams,
	})
	if err != nil {
		return nil, err
	}
	if !quote.Sufficient {
		return nil, NewAppError(http.StatusPaymentRequired, "积分不足，请先充值后再发起生成")
	}

	if baseKey == "" {
		baseKey = newID()
	}
	inputResourcesJSON, err := json.Marshal(inputResources)
	if err != nil {
		return nil, err
	}

	now := time.Now()
	execs := make([]model.EcommerceExecution, 0, count)
	for i := 0; i < count; i++ {
		itemPrompt := composeShopImagePrompt(mode, prompt, i)
		cfg := map[string]any{}
		if ratio := strings.TrimSpace(req.Ratio); ratio != "" {
			cfg["size"] = ratio
		}
		applyShopImageResolutionConfig(cfg, req.Resolution)
		params := map[string]any{
			"mode":            "image",
			"shopImageMode":   mode,
			"slotIndex":       i,
			"referenceImages": inputResources,
			"config":          cfg,
		}
		if mode == ShopImageModeThreeView && i < len(shopThreeViewAngles) {
			params["viewAngle"] = shopThreeViewAngles[i].label
		}
		paramsJSON, err := json.Marshal(params)
		if err != nil {
			return nil, err
		}
		execs = append(execs, model.EcommerceExecution{
			ID:                 newID(),
			UserID:             userID,
			ProjectID:          strings.TrimSpace(req.ProjectID),
			SourceModule:       shopImageSourceModule,
			Mode:               mode,
			LogicalModelID:     strings.TrimSpace(req.LogicalModelID),
			ChannelModelID:     strings.TrimSpace(req.ChannelModelID),
			Prompt:             itemPrompt,
			NegativePrompt:     strings.TrimSpace(req.NegativePrompt),
			Ratio:              strings.TrimSpace(req.Ratio),
			Resolution:         strings.TrimSpace(req.Resolution),
			InputResourcesJSON: string(inputResourcesJSON),
			ParamsJSON:         string(paramsJSON),
			IdempotencyKey:     fmt.Sprintf("%s:%d", baseKey, i),
			Status:             model.EcommerceExecutionStatusPending,
			UnitMicrocredits:   quote.UnitMicrocredits,
			CreatedAt:          now.Add(time.Duration(i) * time.Millisecond),
			UpdatedAt:          now,
		})
	}

	if err := s.repo.CreateEcommerceExecutions(execs); err != nil {
		return nil, err
	}
	s.WakeCommerceDispatch()

	return &ShopImageTaskResult{
		Mode:              mode,
		Count:             len(execs),
		Executions:        execs,
		UnitMicrocredits:  quote.UnitMicrocredits,
		TotalMicrocredits: quote.TotalMicrocredits,
		Sufficient:        quote.Sufficient,
	}, nil
}

// ShopImageRecords lists paginated commercial image generation records for userID.
func (s *Service) ShopImageRecords(userID, mode string, page, pageSize int) (*ShopImageRecordPage, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	mode = strings.ToLower(strings.TrimSpace(mode))
	if mode != "" {
		switch mode {
		case ShopImageModeChat, ShopImageModeThreeView, ShopImageModeTryon, ShopImageModeBackground, ShopImageModePattern:
		default:
			return nil, BadAuthRequest("不支持的商业生图模式筛选：" + mode)
		}
	}
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 24
	}
	if pageSize > 100 {
		pageSize = 100
	}
	rows, total, err := s.repo.EcommerceExecutionPage(userID, shopImageSourceModule, mode, page, pageSize)
	if err != nil {
		return nil, err
	}
	if err := s.syncShopImageExecutionRows(userID, rows); err != nil {
		return nil, err
	}
	return &ShopImageRecordPage{
		Records:  rows,
		Total:    total,
		Page:     page,
		PageSize: pageSize,
	}, nil
}

func composeShopImagePrompt(mode, basePrompt string, slotIndex int) string {
	switch mode {
	case ShopImageModeThreeView:
		if slotIndex >= 0 && slotIndex < len(shopThreeViewAngles) {
			if basePrompt == "" {
				return shopThreeViewAngles[slotIndex].prompt
			}
			return basePrompt + "；" + shopThreeViewAngles[slotIndex].prompt
		}
	case ShopImageModeTryon:
		constraint := "虚拟试穿换装：严格保持模特面部特征、身材比例与姿态不变，自然贴合服装版型、材质垂感与光影阴影。"
		if basePrompt == "" {
			return constraint
		}
		return basePrompt + "；" + constraint
	case ShopImageModeBackground:
		constraint := "商业换背景：完整保留商品主体轮廓、颜色与细节，匹配新场景透视、接触阴影与环境反射光。"
		if basePrompt == "" {
			return constraint
		}
		return basePrompt + "；" + constraint
	case ShopImageModePattern:
		constraint := "印花与纹理提取：去透视畸变与褶皱反光，输出高清平铺无缝图案素材，保留原始色彩与笔触细节。"
		if basePrompt == "" {
			return constraint
		}
		return basePrompt + "；" + constraint
	}
	return basePrompt
}

func compactTrimmedIDs(ids []string) []string {
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		trimmed := strings.TrimSpace(id)
		if trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func uniqueResourceIDsFromRefs(refs []map[string]any) []string {
	seen := make(map[string]struct{}, len(refs))
	out := make([]string, 0, len(refs))
	for _, ref := range refs {
		key := strings.TrimPrefix(strings.TrimSpace(stringValue(ref["storageKey"])), "resource:")
		if key == "" {
			continue
		}
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, key)
	}
	return out
}

func applyShopImageResolutionConfig(cfg map[string]any, resolution string) string {
	r := strings.TrimSpace(resolution)
	if r == "" {
		return ""
	}
	switch strings.ToLower(r) {
	case "auto", "low", "medium", "high":
		q := strings.ToLower(r)
		cfg["quality"] = q
		return q
	default:
		cfg["imageResolution"] = r
		return ""
	}
}

func (s *Service) verifyOwnedImageResources(userID string, resourceIDs []string) error {
	for _, id := range resourceIDs {
		resource, err := s.repo.ResourceForUser(userID, id)
		if err != nil || resource == nil || resource.Kind != "image" || resource.Status != model.ResourceStatusReady {
			return BadAuthRequest("引用的图片资源不存在、无权访问或尚未就绪：" + id)
		}
	}
	return nil
}
