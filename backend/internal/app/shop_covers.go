package app

import (
	"encoding/json"
	"errors"
	"strings"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const shopCoversSourceModule = "shop_covers"

// ShopCoverSafeArea describes UI-safe margins for a specific commerce/social platform.
type ShopCoverSafeArea struct {
	ID           string  `json:"id"`
	Platform     string  `json:"platform"`
	Label        string  `json:"label"`
	Ratio        string  `json:"ratio"`
	Width        int     `json:"width"`
	Height       int     `json:"height"`
	TopInset     float64 `json:"topInset"`
	BottomInset  float64 `json:"bottomInset"`
	LeftInset    float64 `json:"leftInset"`
	RightInset   float64 `json:"rightInset"`
	WarningNotes string  `json:"warningNotes"`
}

// ShopCoverLayerPreset defines a starter layer inside a cover template.
type ShopCoverLayerPreset struct {
	ID      string  `json:"id"`
	Type    string  `json:"type"` // "background" | "image" | "text" | "badge"
	Label   string  `json:"label"`
	Text    string  `json:"text,omitempty"`
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	Width   float64 `json:"width"`
	Height  float64 `json:"height"`
	ZIndex  int     `json:"zIndex"`
	Visible bool    `json:"visible"`
}

// ShopCoverTemplate defines a built-in commercial cover layout template.
type ShopCoverTemplate struct {
	ID          string                 `json:"id"`
	Name        string                 `json:"name"`
	Category    string                 `json:"category"`
	Platform    string                 `json:"platform"`
	Ratio       string                 `json:"ratio"`
	SafeAreaID  string                 `json:"safeAreaId"`
	Description string                 `json:"description"`
	Layers      []ShopCoverLayerPreset `json:"layers"`
}

type ShopCoverTemplatesResponse struct {
	SafeAreas []ShopCoverSafeArea `json:"safeAreas"`
	Templates []ShopCoverTemplate `json:"templates"`
}

type ShopCoverDraftRequest struct {
	Name            string          `json:"name"`
	Status          string          `json:"status,omitempty"`
	CoverResourceID string          `json:"coverResourceId,omitempty"`
	Draft           json.RawMessage `json:"draft"`
	Layers          json.RawMessage `json:"layers,omitempty"`
	Revision        int64           `json:"revision,omitempty"`
}

type ShopCoverDraftPage struct {
	Drafts   []model.EcommerceProject `json:"drafts"`
	Total    int64                    `json:"total"`
	Page     int                      `json:"page"`
	PageSize int                      `json:"pageSize"`
}

// ShopCoverTemplates returns built-in platform safe-area presets and starter templates.
func (s *Service) ShopCoverTemplates() ShopCoverTemplatesResponse {
	safeAreas := []ShopCoverSafeArea{
		{
			ID:           "taobao-1x1",
			Platform:     "taobao",
			Label:        "淘宝/天猫主图 1:1",
			Ratio:        "1:1",
			Width:        800,
			Height:       800,
			TopInset:     0.06,
			BottomInset:  0.14,
			LeftInset:    0.06,
			RightInset:   0.06,
			WarningNotes: "底部预留促销腰带与价格角标安全区。",
		},
		{
			ID:           "taobao-3x4",
			Platform:     "taobao",
			Label:        "淘宝/天猫竖版主图 3:4",
			Ratio:        "3:4",
			Width:        750,
			Height:       1000,
			TopInset:     0.06,
			BottomInset:  0.14,
			LeftInset:    0.06,
			RightInset:   0.06,
			WarningNotes: "核心商品与主标题控制在中间 75% 区域内。",
		},
		{
			ID:           "douyin-3x4",
			Platform:     "douyin",
			Label:        "抖音小店商品卡 3:4",
			Ratio:        "3:4",
			Width:        750,
			Height:       1000,
			TopInset:     0.08,
			BottomInset:  0.16,
			LeftInset:    0.06,
			RightInset:   0.08,
			WarningNotes: "避免重要卖点被商品卡底部价格与活动标签遮挡。",
		},
		{
			ID:           "douyin-9x16",
			Platform:     "douyin",
			Label:        "抖音短视频封面 9:16",
			Ratio:        "9:16",
			Width:        1080,
			Height:       1920,
			TopInset:     0.12,
			BottomInset:  0.22,
			LeftInset:    0.08,
			RightInset:   0.14,
			WarningNotes: "右侧预留点赞评论图标区，底部预留文案标题区。",
		},
		{
			ID:           "xiaohongshu-3x4",
			Platform:     "xiaohongshu",
			Label:        "小红书笔记封面 3:4",
			Ratio:        "3:4",
			Width:        1242,
			Height:       1660,
			TopInset:     0.06,
			BottomInset:  0.10,
			LeftInset:    0.06,
			RightInset:   0.06,
			WarningNotes: "保持标题高对比与留白呼吸感，适配双列瀑布流。",
		},
		{
			ID:           "pinduoduo-1x1",
			Platform:     "pinduoduo",
			Label:        "拼多多主图 1:1",
			Ratio:        "1:1",
			Width:        800,
			Height:       800,
			TopInset:     0.05,
			BottomInset:  0.16,
			LeftInset:    0.05,
			RightInset:   0.05,
			WarningNotes: "预留底部百亿补贴/活动角标位置。",
		},
		{
			ID:           "jd-1x1",
			Platform:     "jd",
			Label:        "京东主图 1:1",
			Ratio:        "1:1",
			Width:        800,
			Height:       800,
			TopInset:     0.06,
			BottomInset:  0.14,
			LeftInset:    0.06,
			RightInset:   0.06,
			WarningNotes: "主体居中占比建议 60%-75%。",
		},
		{
			ID:           "amazon-1x1",
			Platform:     "amazon",
			Label:        "亚马逊主图 1:1",
			Ratio:        "1:1",
			Width:        1600,
			Height:       1600,
			TopInset:     0.075,
			BottomInset:  0.075,
			LeftInset:    0.075,
			RightInset:   0.075,
			WarningNotes: "首图建议纯白背景，商品占比不低于 85%。",
		},
	}

	templates := []ShopCoverTemplate{
		{
			ID:          "tpl-clean-hero-1x1",
			Name:        "极简高质感主图",
			Category:    "main_image",
			Platform:    "taobao",
			Ratio:       "1:1",
			SafeAreaID:  "taobao-1x1",
			Description: "柔和棚拍留白布局，突出商品主体与一句核心卖点。",
			Layers: []ShopCoverLayerPreset{
				{ID: "bg", Type: "background", Label: "纯色背景", X: 0, Y: 0, Width: 1, Height: 1, ZIndex: 0, Visible: true},
				{ID: "hero", Type: "image", Label: "商品主体", X: 0.14, Y: 0.18, Width: 0.72, Height: 0.64, ZIndex: 1, Visible: true},
				{ID: "title", Type: "text", Label: "主标题", Text: "核心卖点短标题", X: 0.08, Y: 0.07, Width: 0.84, Height: 0.10, ZIndex: 2, Visible: true},
				{ID: "badge", Type: "badge", Label: "角标标签", Text: "新品上市", X: 0.08, Y: 0.78, Width: 0.24, Height: 0.07, ZIndex: 3, Visible: true},
			},
		},
		{
			ID:          "tpl-xhs-magazine-3x4",
			Name:        "杂志感种草封面",
			Category:    "social_cover",
			Platform:    "xiaohongshu",
			Ratio:       "3:4",
			SafeAreaID:  "xiaohongshu-3x4",
			Description: "适合小红书种草双列流的居中大字报与产品实拍搭配。",
			Layers: []ShopCoverLayerPreset{
				{ID: "bg", Type: "background", Label: "氛围背景", X: 0, Y: 0, Width: 1, Height: 1, ZIndex: 0, Visible: true},
				{ID: "hero", Type: "image", Label: "主图素材", X: 0.08, Y: 0.24, Width: 0.84, Height: 0.62, ZIndex: 1, Visible: true},
				{ID: "title", Type: "text", Label: "大标题", Text: "高颜值好物推荐", X: 0.08, Y: 0.07, Width: 0.84, Height: 0.12, ZIndex: 2, Visible: true},
				{ID: "subtitle", Type: "text", Label: "副标题", Text: "真实场景体验 · 细节拉满", X: 0.12, Y: 0.18, Width: 0.76, Height: 0.05, ZIndex: 3, Visible: true},
			},
		},
		{
			ID:          "tpl-douyin-promo-3x4",
			Name:        "抖音爆款卖点卡",
			Category:    "promo_cover",
			Platform:    "douyin",
			Ratio:       "3:4",
			SafeAreaID:  "douyin-3x4",
			Description: "强对比卖点卡片结构，兼顾底部价格标签安全区。",
			Layers: []ShopCoverLayerPreset{
				{ID: "bg", Type: "background", Label: "渐变背景", X: 0, Y: 0, Width: 1, Height: 1, ZIndex: 0, Visible: true},
				{ID: "hero", Type: "image", Label: "产品特写", X: 0.10, Y: 0.22, Width: 0.80, Height: 0.56, ZIndex: 1, Visible: true},
				{ID: "title", Type: "text", Label: "利益点标题", Text: "下单立享品质好物", X: 0.08, Y: 0.09, Width: 0.84, Height: 0.10, ZIndex: 2, Visible: true},
				{ID: "badge", Type: "badge", Label: "卖点标签", Text: "精选好物", X: 0.08, Y: 0.78, Width: 0.28, Height: 0.06, ZIndex: 3, Visible: true},
			},
		},
		{
			ID:          "tpl-video-cover-9x16",
			Name:        "竖版短视频封面",
			Category:    "video_cover",
			Platform:    "douyin",
			Ratio:       "9:16",
			SafeAreaID:  "douyin-9x16",
			Description: "适配 9:16 竖屏播放器，避开右侧交互区与底部标题区。",
			Layers: []ShopCoverLayerPreset{
				{ID: "bg", Type: "background", Label: "视频抽帧背景", X: 0, Y: 0, Width: 1, Height: 1, ZIndex: 0, Visible: true},
				{ID: "title", Type: "text", Label: "钩子标题", Text: "3 秒看懂核心亮点", X: 0.09, Y: 0.16, Width: 0.74, Height: 0.14, ZIndex: 1, Visible: true},
				{ID: "hero", Type: "image", Label: "商品贴片", X: 0.14, Y: 0.36, Width: 0.68, Height: 0.34, ZIndex: 2, Visible: true},
			},
		},
		{
			ID:          "tpl-global-white-1x1",
			Name:        "跨境合规白底主图",
			Category:    "cross_border",
			Platform:    "amazon",
			Ratio:       "1:1",
			SafeAreaID:  "amazon-1x1",
			Description: "纯白底居中规范布局，符合跨境平台首图审核要求。",
			Layers: []ShopCoverLayerPreset{
				{ID: "bg", Type: "background", Label: "纯白底", X: 0, Y: 0, Width: 1, Height: 1, ZIndex: 0, Visible: true},
				{ID: "hero", Type: "image", Label: "商品主体", X: 0.075, Y: 0.075, Width: 0.85, Height: 0.85, ZIndex: 1, Visible: true},
			},
		},
	}

	return ShopCoverTemplatesResponse{
		SafeAreas: safeAreas,
		Templates: templates,
	}
}

// ListShopCoverDrafts lists cover studio drafts stored in ecommerce_projects with source_module="shop_covers".
func (s *Service) ListShopCoverDrafts(userID string, page, pageSize int) (*ShopCoverDraftPage, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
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
	rows, total, err := s.repo.EcommerceProjectsBySourceModule(userID, shopCoversSourceModule, page, pageSize)
	if err != nil {
		return nil, err
	}
	return &ShopCoverDraftPage{
		Drafts:   rows,
		Total:    total,
		Page:     page,
		PageSize: pageSize,
	}, nil
}

// GetShopCoverDraft fetches a single cover studio draft owned by userID.
func (s *Service) GetShopCoverDraft(userID, id string) (*model.EcommerceProject, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	row, err := s.repo.EcommerceProjectBySourceModule(userID, shopCoversSourceModule, strings.TrimSpace(id))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("封面草稿不存在")
	}
	return row, err
}

// CreateShopCoverDraft creates a cover studio project in ecommerce_projects.
func (s *Service) CreateShopCoverDraft(userID string, req ShopCoverDraftRequest) (*model.EcommerceProject, error) {
	if err := s.RequireFeature(FeatureEcommerce); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "未命名封面草稿"
	}
	if len([]rune(name)) > 160 {
		return nil, BadAuthRequest("封面草稿名称不能超过 160 个字符")
	}
	coverID := strings.TrimSpace(req.CoverResourceID)
	if coverID != "" {
		if err := s.verifyOwnedImageResources(userID, []string{coverID}); err != nil {
			return nil, err
		}
	}
	draftJSON, err := normalizeShopJSON(req.Draft, "{}")
	if err != nil {
		return nil, BadAuthRequest("draft 必须是合法 JSON")
	}
	layersJSON, err := normalizeShopJSON(req.Layers, "{}")
	if err != nil {
		return nil, BadAuthRequest("layers 必须是合法 JSON")
	}
	status := strings.TrimSpace(req.Status)
	if status == "" {
		status = "draft"
	}
	project := &model.EcommerceProject{
		ID:              newID(),
		UserID:          userID,
		Name:            name,
		Status:          status,
		SourceModule:    shopCoversSourceModule,
		CoverResourceID: coverID,
		DraftJSON:       draftJSON,
		PlanJSON:        layersJSON,
		ActiveRoundID:   newID(),
		Revision:        1,
	}
	if err := s.repo.CreateEcommerceProject(project); err != nil {
		return nil, err
	}
	return project, nil
}

// UpdateShopCoverDraft updates an existing cover studio draft with optimistic revision checking.
func (s *Service) UpdateShopCoverDraft(userID, id string, req ShopCoverDraftRequest) (*model.EcommerceProject, error) {
	if err := s.RequireFeature(FeatureEcommerce); err != nil {
		return nil, err
	}
	existing, err := s.GetShopCoverDraft(userID, id)
	if err != nil {
		return nil, err
	}
	if name := strings.TrimSpace(req.Name); name != "" {
		if len([]rune(name)) > 160 {
			return nil, BadAuthRequest("封面草稿名称不能超过 160 个字符")
		}
		existing.Name = name
	}
	if status := strings.TrimSpace(req.Status); status != "" {
		existing.Status = status
	}
	if req.CoverResourceID != "" {
		coverID := strings.TrimSpace(req.CoverResourceID)
		if err := s.verifyOwnedImageResources(userID, []string{coverID}); err != nil {
			return nil, err
		}
		existing.CoverResourceID = coverID
	}
	if len(req.Draft) > 0 {
		draftJSON, err := normalizeShopJSON(req.Draft, "{}")
		if err != nil {
			return nil, BadAuthRequest("draft 必须是合法 JSON")
		}
		existing.DraftJSON = draftJSON
	}
	if len(req.Layers) > 0 {
		layersJSON, err := normalizeShopJSON(req.Layers, "{}")
		if err != nil {
			return nil, BadAuthRequest("layers 必须是合法 JSON")
		}
		existing.PlanJSON = layersJSON
	}
	expectedRev := existing.Revision
	if req.Revision > 0 {
		expectedRev = req.Revision
	}
	if err := s.repo.SaveEcommerceProjectSnapshot(existing, expectedRev); err != nil {
		if errors.Is(err, repository.ErrEcommerceRoundConflict) {
			return nil, creationConflict("封面草稿已在其他窗口更新，请刷新后重试")
		}
		return nil, err
	}
	return existing, nil
}

// DeleteShopCoverDraft removes an owned cover studio draft.
func (s *Service) DeleteShopCoverDraft(userID, id string) error {
	if err := s.RequireFeature(FeatureEcommerce); err != nil {
		return err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return Unauthorized("请先登录")
	}
	deleted, err := s.repo.DeleteEcommerceProjectBySourceModule(userID, shopCoversSourceModule, strings.TrimSpace(id))
	if err != nil {
		return err
	}
	if !deleted {
		return NotFound("封面草稿不存在")
	}
	return nil
}

func normalizeShopJSON(raw json.RawMessage, fallback string) (string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return fallback, nil
	}
	if !json.Valid([]byte(trimmed)) {
		return "", errors.New("invalid json")
	}
	return trimmed, nil
}
