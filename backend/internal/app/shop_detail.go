package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	imagedraw "image/draw"
	"image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/outbound"
	"yingce/backend/internal/repository"
)

const (
	shopDetailSourceModule = "shop_detail"
	shopDetailMinPages     = 5
	shopDetailMaxPages     = 15

	shopDetailLongImageMaxCount  = 15
	shopDetailLongImageMaxBytes  = 10 << 20
	shopDetailLongImageMaxHeight = 32000

	shopDetailSearchTimeout = 6 * time.Second
)

type ShopDetailResearchRequest struct {
	ProjectID     string   `json:"projectId,omitempty"`
	ProductName   string   `json:"productName"`
	SellingPoints string   `json:"sellingPoints"`
	Category      string   `json:"category"`
	Platform      string   `json:"platform"`
	Language      string   `json:"language"`
	ResourceIDs   []string `json:"resourceIds,omitempty"`
}

type ShopDetailResearchResult struct {
	SearchUsed       bool     `json:"searchUsed"`
	SearchProvider   string   `json:"searchProvider"` // "volc" | "brave" | "local_fallback"
	Highlights       []string `json:"highlights"`
	PainPoints       []string `json:"painPoints"`
	CompetitorAngles []string `json:"competitorAngles"`
	KnowledgeRefs    []string `json:"knowledgeRefs,omitempty"`
}

type ShopDetailPlanRequest struct {
	ProjectID           string                    `json:"projectId,omitempty"`
	ProductName         string                    `json:"productName,omitempty"`
	SellingPoints       string                    `json:"sellingPoints,omitempty"`
	Category            string                    `json:"category,omitempty"`
	Platform            string                    `json:"platform,omitempty"`
	Language            string                    `json:"language,omitempty"`
	PageCount           int                       `json:"pageCount"`
	ResearchContext     *ShopDetailResearchResult `json:"researchContext,omitempty"`
	ReferenceResourceID string                    `json:"referenceResourceId,omitempty"`
	ResourceIDs         []string                  `json:"resourceIds,omitempty"`
	LogicalModelID      string                    `json:"logicalModelId,omitempty"`
	ChannelModelID      string                    `json:"channelModelId,omitempty"`
	Ratio               string                    `json:"ratio,omitempty"`
	Resolution          string                    `json:"resolution,omitempty"`
	Style               string                    `json:"style,omitempty"`
	Instruction         string                    `json:"instruction,omitempty"`
}

type ShopDetailPlanResult struct {
	Project *model.EcommerceProject   `json:"project"`
	Pages   []model.EcommercePlanTask `json:"pages"`
}

type ShopDetailGenerateRequest struct {
	LogicalModelID string `json:"logicalModelId,omitempty"`
	ChannelModelID string `json:"channelModelId,omitempty"`
	Ratio          string `json:"ratio,omitempty"`
	Resolution     string `json:"resolution,omitempty"`
	IdempotencyKey string `json:"idempotencyKey,omitempty"`
}

type ShopDetailGenerateResult struct {
	ProjectID         string                     `json:"projectId"`
	Executions        []model.EcommerceExecution `json:"executions"`
	UnitMicrocredits  int64                      `json:"unitMicrocredits"`
	TotalMicrocredits int64                      `json:"totalMicrocredits"`
	Sufficient        bool                       `json:"sufficient"`
}

type ShopDetailExecutionListResult struct {
	Executions []model.EcommerceExecution `json:"executions"`
}

type ShopDetailRegenerateRequest struct {
	ProjectID      string `json:"projectId,omitempty"`
	Prompt         string `json:"prompt,omitempty"`
	Copy           string `json:"copy,omitempty"`
	KeepLayout     bool   `json:"keepLayout,omitempty"`
	LogicalModelID string `json:"logicalModelId,omitempty"`
	ChannelModelID string `json:"channelModelId,omitempty"`
	Ratio          string `json:"ratio,omitempty"`
	Resolution     string `json:"resolution,omitempty"`
	IdempotencyKey string `json:"idempotencyKey,omitempty"`
}

type ShopDetailRegenerateResult struct {
	ProjectID        string                   `json:"projectId"`
	Page             model.EcommercePlanTask  `json:"page"`
	Execution        model.EcommerceExecution `json:"execution"`
	BillingOrderID   string                   `json:"billingOrderId,omitempty"`
	UnitMicrocredits int64                    `json:"unitMicrocredits"`
}

type ShopDetailLongImageRequest struct {
	ResourceIDs []string `json:"resourceIds"`
	Width       int      `json:"width"`  // 750 | 790 | 1464
	Format      string   `json:"format"` // "png" | "jpeg"
}

type shopDetailDraftPayload struct {
	ProductName         string                    `json:"productName"`
	SellingPoints       string                    `json:"sellingPoints"`
	Category            string                    `json:"category"`
	Platform            string                    `json:"platform"`
	Language            string                    `json:"language"`
	PageCount           int                       `json:"pageCount"`
	ReferenceResourceID string                    `json:"referenceResourceId,omitempty"`
	ResourceIDs         []string                  `json:"resourceIds,omitempty"`
	LogicalModelID      string                    `json:"logicalModelId,omitempty"`
	ChannelModelID      string                    `json:"channelModelId,omitempty"`
	Ratio               string                    `json:"ratio,omitempty"`
	Resolution          string                    `json:"resolution,omitempty"`
	Style               string                    `json:"style,omitempty"`
	Instruction         string                    `json:"instruction,omitempty"`
	ResearchContext     *ShopDetailResearchResult `json:"researchContext,omitempty"`
}

// ResearchShopDetail gathers product selling points, pain points, and competitor
// angles. It tries VOLC_WEB_SEARCH_API_KEY, then BRAVE_SEARCH_API_KEY, and
// silently falls back to the built-in KB01-KB10 library without erroring when
// keys are absent or upstream search fails/times out.
func (s *Service) ResearchShopDetail(ctx context.Context, userID string, req ShopDetailResearchRequest) (*ShopDetailResearchResult, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	productName := strings.TrimSpace(req.ProductName)
	if productName == "" {
		return nil, BadAuthRequest("请输入商品名称（productName）")
	}
	if len([]rune(productName)) > 160 {
		return nil, BadAuthRequest("商品名称不能超过 160 字符")
	}
	if projectID := strings.TrimSpace(req.ProjectID); projectID != "" {
		if _, err := s.repo.EcommerceProject(userID, projectID); err != nil {
			return nil, NotFound("关联的电商项目不存在")
		}
	}
	if resourceIDs := compactTrimmedIDs(req.ResourceIDs); len(resourceIDs) > 0 {
		if err := s.verifyOwnedImageResources(userID, resourceIDs); err != nil {
			return nil, err
		}
	}

	category := strings.TrimSpace(req.Category)
	platform := strings.TrimSpace(req.Platform)
	if platform == "" {
		platform = "taobao"
	}
	language := strings.TrimSpace(req.Language)
	if language == "" {
		language = "zh-CN"
	}
	sellingPoints := strings.TrimSpace(req.SellingPoints)

	query := strings.TrimSpace(strings.Join([]string{productName, category, sellingPoints, "电商详情页 卖点 痛点"}, " "))
	snippets, provider, searchUsed := s.searchShopDetailWeb(ctx, query)

	kbRefs, kbHints := matchBuiltinDetailKnowledge(category, productName, sellingPoints)
	if !searchUsed {
		generated, err := s.researchShopDetailWithTextModel(ctx, userID, productName, sellingPoints, category, platform, language, kbHints, kbRefs)
		if err != nil {
			return nil, err
		}
		if generated != nil {
			generated.SearchUsed = false
			generated.SearchProvider = "local_fallback"
			if len(generated.KnowledgeRefs) == 0 {
				generated.KnowledgeRefs = kbRefs
			}
			return generated, nil
		}
	}
	result := synthesizeShopDetailResearch(productName, sellingPoints, category, platform, snippets, kbHints, kbRefs)
	result.SearchUsed = searchUsed
	result.SearchProvider = provider
	return result, nil
}

func (s *Service) researchShopDetailWithTextModel(ctx context.Context, userID, productName, sellingPoints, category, platform, language string, kbHints, kbRefs []string) (*ShopDetailResearchResult, error) {
	cfg := ecommerceConfig()
	if cfg.Mode == "live" && cfg.TextKey == "" {
		resolved, err := s.ecommerceConfiguredText(userID, cfg)
		if err != nil {
			return nil, nil
		}
		cfg = resolved
	}
	if cfg.TextKey == "" && cfg.TextProvider == nil {
		return nil, nil
	}

	const maxResearchOutputTokens = 768
	cfg.TextMaxOutputTokens = maxResearchOutputTokens
	prompt := fmt.Sprintf("为商品详情页生成研究结果。只返回 JSON，不要 Markdown，字段必须是 highlights、painPoints、competitorAngles，每个字段是 2 到 5 条简洁中文字符串。商品：%s；卖点：%s；类目：%s；平台：%s；语言：%s；内置知识提示：%s；知识引用：%s。不得虚构具体品牌、销量、检测或法规结论。", productName, sellingPoints, category, platform, language, strings.Join(kbHints, "；"), strings.Join(kbRefs, "、"))
	const system = "你是电商详情页研究助手。严格输出可解析 JSON，内容必须基于用户商品参数和给定内置知识，不能把推测写成事实。"
	const scene = "shop_detail_research"
	credits, err := s.FeatureEnabled(FeatureCredits)
	if err != nil {
		return nil, err
	}
	var order *model.BillingOrder
	if credits {
		provider := cfg.TextProvider
		if provider == nil {
			// Direct endpoints may only use a price for the same upstream model.
			lookup := cfg
			lookup.TextKey = ""
			resolved, err := s.ecommerceConfiguredText(userID, lookup)
			if err != nil || resolved.TextProvider == nil || resolved.TextModel != cfg.TextModel {
				return nil, nil
			}
			provider = resolved.TextProvider
		}
		estimate := tokenBillingEstimate{InputTokens: estimatedTokens([]byte(system + "\n\n" + prompt)), OutputTokens: maxResearchOutputTokens}
		order, err = s.newBillingOrderWithPriceTier(userID, "", "shop-detail-research:"+newID(), provider.ChannelID, provider.ChannelModelKey, "text", scene, 1, estimate, "")
		if err != nil {
			return nil, err
		}
		order.ChargeLimitSet = true
		order.ChargeLimitMicrocredits = order.AmountMicrocredits
		if err := s.repo.ReserveBillingOrder(order); err != nil {
			if errors.Is(err, repository.ErrInsufficientCredits) {
				available, _, balanceErr := s.commerceAvailableCredits(userID, "text")
				if balanceErr != nil {
					return nil, balanceErr
				}
				return nil, insufficientCreditsAppError(CommerceQuoteResult{TotalMicrocredits: order.AmountMicrocredits, AvailableCredits: available})
			}
			return nil, err
		}
		if err := s.repo.MarkBillingRunning(order.ID); err != nil {
			return nil, errors.Join(err, s.repo.RefundBillingOrder(order.ID, "详情页调研启动失败"))
		}
		analytics := providerAnalyticsContext{Service: s, Billing: s.taskBilling(), UserID: userID, ChannelID: order.ChannelID, Model: order.Model,
			BillingOrderID: order.ID, BillingMode: order.BillingMode, Capability: "text", Operation: scene, RequestKind: "create"}
		if cfg.TextProvider != nil {
			if channel, err := s.SystemChannel(order.ChannelID); err == nil && channel != nil {
				analytics.ProxyURL = channel.ProxyURL
			}
		}
		ctx = context.WithValue(ctx, providerAnalyticsKey{}, analytics)
	}

	var generated ShopDetailResearchResult
	runErr := s.ecommerceChatJSON(ctx, cfg, "shop-detail-research", system, prompt, nil, &generated)
	generated.Highlights = compactStrings(generated.Highlights, 5)
	generated.PainPoints = compactStrings(generated.PainPoints, 5)
	generated.CompetitorAngles = compactStrings(generated.CompetitorAngles, 5)
	if runErr != nil || len(generated.Highlights) == 0 || len(generated.PainPoints) == 0 || len(generated.CompetitorAngles) == 0 {
		if order != nil {
			if runErr != nil && billingFailureUncertain(runErr) {
				return nil, s.repo.MarkBillingUncertain(order.ID, "详情页调研上游调用结果不确定，待核对")
			}
			if err := s.repo.RefundBillingOrder(order.ID, "详情页调研失败或返回内容无效"); err != nil {
				return nil, errors.Join(err, s.repo.MarkBillingUncertain(order.ID, "详情页调研退款失败，待核对"))
			}
		}
		return nil, nil
	}
	if order != nil {
		if err := s.repo.SettleBillingOrder(order.ID, ""); err != nil {
			return nil, errors.Join(err, s.repo.MarkBillingUncertain(order.ID, "详情页调研结算失败或缺少上游用量，待核对"))
		}
	}
	generated.KnowledgeRefs = kbRefs
	return &generated, nil
}

func compactStrings(values []string, limit int) []string {
	out := make([]string, 0, min(len(values), limit))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		out = append(out, value)
		if len(out) >= limit {
			break
		}
	}
	return out
}

func (s *Service) searchShopDetailWeb(ctx context.Context, query string) ([]string, string, bool) {
	if ctx == nil {
		ctx = context.Background()
	}
	query = strings.TrimSpace(query)
	if query == "" {
		return nil, "local_fallback", false
	}

	// Priority 1: Volcengine Web Search
	if volcKey := strings.TrimSpace(os.Getenv("VOLC_WEB_SEARCH_API_KEY")); volcKey != "" {
		snippets, err := callVolcWebSearch(ctx, volcKey, query)
		if err == nil && len(snippets) > 0 {
			return snippets, "volc", true
		}
		if err != nil {
			slog.Debug("shop detail volc web search fallback", "reason", "upstream_unavailable")
		}
	}

	// Priority 2: Brave Search
	if braveKey := strings.TrimSpace(os.Getenv("BRAVE_SEARCH_API_KEY")); braveKey != "" {
		snippets, err := callBraveWebSearch(ctx, braveKey, query)
		if err == nil && len(snippets) > 0 {
			return snippets, "brave", true
		}
		if err != nil {
			slog.Debug("shop detail brave web search fallback", "reason", "upstream_unavailable")
		}
	}

	return nil, "local_fallback", false
}

func callVolcWebSearch(ctx context.Context, apiKey, query string) ([]string, error) {
	endpoint := strings.TrimSpace(os.Getenv("VOLC_WEB_SEARCH_ENDPOINT"))
	if endpoint == "" {
		endpoint = "https://ark.cn-beijing.volces.com/api/v3/web_search"
	}
	if _, err := outbound.ValidateOutboundURL(endpoint); err != nil {
		return nil, err
	}
	body, err := json.Marshal(map[string]any{
		"query": query,
		"count": 5,
	})
	if err != nil {
		return nil, err
	}
	callCtx, cancel := context.WithTimeout(ctx, shopDetailSearchTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(callCtx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+apiKey)
	outbound.ApplyDefaultOutboundHeaders(req)

	client := outbound.OutboundHTTPClient(shopDetailSearchTimeout)
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("volc web search status %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	if err != nil {
		return nil, err
	}
	var payload struct {
		Results []struct {
			Title   string `json:"title"`
			Snippet string `json:"snippet"`
			Summary string `json:"summary"`
		} `json:"results"`
		Data struct {
			Items []struct {
				Title   string `json:"title"`
				Snippet string `json:"snippet"`
				Summary string `json:"summary"`
			} `json:"items"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, err
	}
	snippets := make([]string, 0, 5)
	for _, r := range payload.Results {
		if text := firstNonEmpty(strings.TrimSpace(r.Snippet), strings.TrimSpace(r.Summary), strings.TrimSpace(r.Title)); text != "" {
			snippets = append(snippets, text)
		}
	}
	for _, item := range payload.Data.Items {
		if text := firstNonEmpty(strings.TrimSpace(item.Snippet), strings.TrimSpace(item.Summary), strings.TrimSpace(item.Title)); text != "" {
			snippets = append(snippets, text)
		}
	}
	return snippets, nil
}

func callBraveWebSearch(ctx context.Context, apiKey, query string) ([]string, error) {
	endpoint := strings.TrimSpace(os.Getenv("BRAVE_SEARCH_ENDPOINT"))
	if endpoint == "" {
		endpoint = "https://api.search.brave.com/res/v1/web/search"
	}
	parsed, err := url.Parse(endpoint)
	if err != nil {
		return nil, err
	}
	params := parsed.Query()
	params.Set("q", query)
	params.Set("count", "5")
	parsed.RawQuery = params.Encode()
	if _, err := outbound.ValidateOutboundURL(parsed.String()); err != nil {
		return nil, err
	}

	callCtx, cancel := context.WithTimeout(ctx, shopDetailSearchTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(callCtx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-Subscription-Token", apiKey)
	outbound.ApplyDefaultOutboundHeaders(req)

	client := outbound.OutboundHTTPClient(shopDetailSearchTimeout)
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("brave search status %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	if err != nil {
		return nil, err
	}
	var payload struct {
		Web struct {
			Results []struct {
				Title       string `json:"title"`
				Description string `json:"description"`
			} `json:"results"`
		} `json:"web"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, err
	}
	snippets := make([]string, 0, len(payload.Web.Results))
	for _, r := range payload.Web.Results {
		if text := firstNonEmpty(strings.TrimSpace(r.Description), strings.TrimSpace(r.Title)); text != "" {
			snippets = append(snippets, text)
		}
	}
	return snippets, nil
}

func matchBuiltinDetailKnowledge(category, productName, sellingPoints string) ([]string, []string) {
	entries := ecommerceBuiltinKnowledgeEntries()
	catKey := strings.ToLower(strings.TrimSpace(category))
	searchText := strings.ToLower(productName + " " + category + " " + sellingPoints)

	categoryMap := map[string]string{
		"母婴": "maternal", "奶瓶": "maternal", "婴儿": "maternal", "maternal": "maternal",
		"数码": "tech", "耳机": "tech", "3c": "tech", "tech": "tech", "电子": "tech",
		"家电": "appliance", "智能家电": "appliance", "appliance": "appliance",
		"美妆": "beauty", "护肤": "beauty", "beauty": "beauty",
		"服装": "apparel", "女装": "apparel", "男装": "apparel", "服饰": "apparel", "鞋": "apparel", "apparel": "apparel",
		"家居": "home", "家具": "home", "home": "home",
		"食品": "food", "饮品": "food", "food": "food",
		"运动": "sport", "健身": "sport", "sport": "sport",
		"宠物": "pet", "pet": "pet",
	}
	resolvedCat := catKey
	for kw, mapped := range categoryMap {
		if strings.Contains(catKey, kw) || strings.Contains(searchText, kw) {
			resolvedCat = mapped
			break
		}
	}

	refs := make([]string, 0, 4)
	hints := make([]string, 0, 4)
	for _, entry := range entries {
		domain := strings.ToUpper(strings.TrimSpace(entry.KnowledgeDomain))
		if domain < "KB01" || domain > "KB10" || len(domain) != 4 {
			continue
		}
		if resolvedCat != "" && strings.EqualFold(entry.Category, resolvedCat) {
			refs = append(refs, entry.ID)
			if len(hints) < 3 {
				hints = append(hints, extractKnowledgeGuidance(entry.ContentJSON, entry.Title))
			}
			continue
		}
		if len(refs) < 3 && (domain == "KB02" || domain == "KB04" || domain == "KB10") {
			refs = append(refs, entry.ID)
			hints = append(hints, extractKnowledgeGuidance(entry.ContentJSON, entry.Title))
		}
	}
	return refs, hints
}

func extractKnowledgeGuidance(contentJSON, fallback string) string {
	var parsed map[string]any
	if json.Unmarshal([]byte(contentJSON), &parsed) == nil {
		if g := strings.TrimSpace(stringValue(parsed["guidance"])); g != "" {
			runes := []rune(g)
			if len(runes) > 120 {
				return string(runes[:120]) + "…"
			}
			return g
		}
	}
	return strings.TrimSpace(fallback)
}

func synthesizeShopDetailResearch(productName, sellingPoints, category, platform string, snippets, kbHints, kbRefs []string) *ShopDetailResearchResult {
	points := splitSellingPoints(sellingPoints)
	highlights := make([]string, 0, 6)
	for _, pt := range points {
		highlights = append(highlights, fmt.Sprintf("核心卖点：%s", pt))
		if len(highlights) >= 4 {
			break
		}
	}
	if len(highlights) == 0 {
		highlights = append(highlights,
			fmt.Sprintf("%s外观结构与材质质感实拍聚焦", productName),
			fmt.Sprintf("针对%s人群的高频使用场景代入", firstNonEmpty(category, "目标")),
		)
	}
	for _, snip := range snippets {
		if len(highlights) >= 6 {
			break
		}
		highlights = append(highlights, snip)
	}

	painPoints := []string{
		fmt.Sprintf("选购%s时担心实物与图片差异、材质或做工细节不透明", productName),
		"缺少直观的使用场景与尺寸比例参考，难以判断是否适合自己",
		"规格参数与售后保障信息分散，决策成本较高",
	}
	if len(kbHints) > 0 {
		painPoints = append(painPoints, "行业认知要点："+kbHints[0])
	}

	competitorAngles := []string{
		fmt.Sprintf("针对 %s 平台视觉习惯强化首屏利益锚点与信息层级", platform),
		"用细节微距与真实使用动作替代空洞修饰词，提升可信度",
		"通过结构化参数表与场景对照，缩短用户下单决策链路",
	}
	if len(snippets) > 1 {
		competitorAngles = append(competitorAngles, "参考检索趋势："+snippets[1])
	}

	return &ShopDetailResearchResult{
		Highlights:       highlights,
		PainPoints:       painPoints,
		CompetitorAngles: competitorAngles,
		KnowledgeRefs:    kbRefs,
	}
}

func splitSellingPoints(raw string) []string {
	replacer := strings.NewReplacer("；", "\n", ";", "\n", "，", "\n", ",", "\n", "、", "\n")
	lines := strings.Split(replacer.Replace(raw), "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

// PlanShopDetail validates 5..15 pages, builds a structured detail narrative plan,
// and persists the project and pages in ecommerce_projects.
func (s *Service) PlanShopDetail(userID string, req ShopDetailPlanRequest) (*ShopDetailPlanResult, error) {
	if err := s.RequireFeature(FeatureEcommerce); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	if req.PageCount < shopDetailMinPages || req.PageCount > shopDetailMaxPages {
		return nil, BadAuthRequest("详情页屏数须在 5 到 15 屏之间")
	}

	refID := strings.TrimSpace(req.ReferenceResourceID)
	resIDs := compactTrimmedIDs(req.ResourceIDs)
	checkIDs := append([]string{}, resIDs...)
	if refID != "" {
		checkIDs = append(checkIDs, refID)
	}
	if len(checkIDs) > 0 {
		if err := s.verifyOwnedImageResources(userID, checkIDs); err != nil {
			return nil, err
		}
	}

	var project *model.EcommerceProject
	var err error
	projectID := strings.TrimSpace(req.ProjectID)
	if projectID != "" {
		project, err = s.repo.EcommerceProject(userID, projectID)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("详情页项目不存在")
		}
		if err != nil {
			return nil, err
		}
	}

	productName := strings.TrimSpace(req.ProductName)
	if productName == "" && project != nil {
		productName = strings.TrimSpace(project.Name)
	}
	if productName == "" {
		productName = "未命名商品详情页"
	}
	platform := firstNonEmpty(strings.TrimSpace(req.Platform), "taobao")
	language := firstNonEmpty(strings.TrimSpace(req.Language), "zh-CN")
	ratio := firstNonEmpty(strings.TrimSpace(req.Ratio), "3:4")
	resolution := strings.TrimSpace(req.Resolution)

	pages := buildShopDetailPlanPages(productName, req, platform, language, ratio, resolution)
	plan := model.EcommercePlan{
		ProductSummary: productName,
		VisualStrategy: firstNonEmpty(strings.TrimSpace(req.Style), "真实棚拍质感与清晰信息层级"),
		QualityChecks:  []string{"保持商品外观与原始实拍一致", "严禁虚构未经确认的参数或认证", "控制每屏单焦点信息密度"},
		Images:         pages,
	}
	draft := shopDetailDraftPayload{
		ProductName:         productName,
		SellingPoints:       strings.TrimSpace(req.SellingPoints),
		Category:            strings.TrimSpace(req.Category),
		Platform:            platform,
		Language:            language,
		PageCount:           req.PageCount,
		ReferenceResourceID: refID,
		ResourceIDs:         resIDs,
		LogicalModelID:      strings.TrimSpace(req.LogicalModelID),
		ChannelModelID:      strings.TrimSpace(req.ChannelModelID),
		Ratio:               ratio,
		Resolution:          resolution,
		Style:               strings.TrimSpace(req.Style),
		Instruction:         strings.TrimSpace(req.Instruction),
		ResearchContext:     req.ResearchContext,
	}
	draftRaw, err := json.Marshal(draft)
	if err != nil {
		return nil, err
	}
	planRaw, err := json.Marshal(plan)
	if err != nil {
		return nil, err
	}

	if project == nil {
		project = &model.EcommerceProject{
			ID:            newID(),
			UserID:        userID,
			Name:          productName,
			Status:        "planned",
			SourceModule:  shopDetailSourceModule,
			DraftJSON:     string(draftRaw),
			PlanJSON:      string(planRaw),
			ActiveRoundID: newID(),
			Revision:      1,
		}
		if err := s.repo.CreateEcommerceProject(project); err != nil {
			return nil, err
		}
	} else {
		project.Name = productName
		project.Status = "planned"
		if project.SourceModule == "" {
			project.SourceModule = shopDetailSourceModule
		}
		project.DraftJSON = string(draftRaw)
		project.PlanJSON = string(planRaw)
		if err := s.repo.SaveEcommerceProjectSnapshot(project, project.Revision); err != nil {
			return nil, err
		}
	}

	return &ShopDetailPlanResult{
		Project: project,
		Pages:   pages,
	}, nil
}

func buildShopDetailPlanPages(productName string, req ShopDetailPlanRequest, platform, language, ratio, resolution string) []model.EcommercePlanTask {
	blueprints := []struct {
		imageType   string
		goal        string
		theme       string
		composition string
		copyHint    string
	}{
		{"hero_banner", "首屏价值锚点", "第一眼抓住核心卖点与品牌调性", "商品居中大图，上方主标题留白区", fmt.Sprintf("%s｜核心亮点一屏看懂", productName)},
		{"pain_point", "痛点共鸣", "直击选购与日常使用中的核心困扰", "左右对比或问题场景视觉化构图", "还在为这些问题困扰？"},
		{"core_feature", "核心卖点 1", "聚焦首要差异化功能与价值", "特写主体搭配简洁图标说明", "看得见的核心升级"},
		{"detail_craft", "材质与工艺细节", "用微距纹理建立品质信任感", "局部微距斜侧构图，强化质感", "细节见真章，匠心工艺呈现"},
		{"usage_scene", "真实使用场景", "代入目标人群高频生活画面", "自然光环境实景中景构图", "轻松融入日常每一刻"},
		{"core_feature", "核心卖点 2", "展示辅助体验优化与人性化设计", "分格卡片式信息排版", "贴心设计，使用更顺手"},
		{"comparison", "对比优势", "直观呈现升级前后或常规方案差异", "简洁双栏对照结构", "选对方案，体验更胜一筹"},
		{"usage_scene", "多场景适配", "拓展家庭、通勤、礼赠等使用面", "三宫格或拼贴场景展示", "多场景自如切换"},
		{"spec_table", "规格与参数", "结构化呈现外观尺寸与已知参数", "线框图与整洁参数清单", "规格清晰，放心选购"},
		{"trust_badge", "品质与售后保障", "降低下单顾虑，提升转化信心", "简洁徽章图标与服务说明", "安心之选，品质保障"},
		{"unboxing", "包装与清单", "提前建立开箱预期", "俯拍整洁陈列构图", "精致包装，所见即所得"},
		{"faq_guide", "常见问题与护理", "解答高频疑问，减少咨询压力", "问答卡片式纵向排版", "常见问题一览"},
		{"styling_combo", "搭配推荐", "提供组合使用或选购建议", "主次搭配景深构图", "搭配使用体验更完整"},
		{"brand_story", "品牌与设计理念", "强化品牌辨识度与审美调性", "大留白杂志风构图", "专注品质，源自用心"},
		{"cta_closing", "尾屏行动引导", "收束全文，促进立即选购", "商品全家福配收尾主标题", fmt.Sprintf("立即体验 %s", productName)},
	}

	highlights := []string{}
	if req.ResearchContext != nil {
		highlights = append(highlights, req.ResearchContext.Highlights...)
	}
	pages := make([]model.EcommercePlanTask, 0, req.PageCount)
	for i := 0; i < req.PageCount; i++ {
		bp := blueprints[i%len(blueprints)]
		copyText := bp.copyHint
		if i == 2 && len(highlights) > 0 {
			copyText = highlights[0]
		} else if i == 5 && len(highlights) > 1 {
			copyText = highlights[1]
		}
		prompt := fmt.Sprintf("商业电商详情页第 %d 屏（%s），商品：%s。构图：%s。主题：%s。风格：%s。画面纯净无乱码。",
			i+1, bp.goal, productName, bp.composition, bp.theme, firstNonEmpty(strings.TrimSpace(req.Style), "高端商业摄影"))
		if strings.TrimSpace(req.Instruction) != "" {
			prompt += " 补充要求：" + strings.TrimSpace(req.Instruction)
		}
		pages = append(pages, model.EcommercePlanTask{
			ID:             newID(),
			ImageType:      bp.imageType,
			Platform:       platform,
			Language:       language,
			Goal:           bp.goal,
			Theme:          bp.theme,
			Composition:    bp.composition,
			MainVisual:     fmt.Sprintf("%s %s 视觉主体", productName, bp.goal),
			Copy:           copyText,
			Lighting:       "柔和自然侧光，还原真实材质色泽",
			Fidelity:       "严格保持商品轮廓、颜色与真实细节一致",
			Prompt:         prompt,
			NegativePrompt: "水印, 变形, 错别字, 模糊, 低清晰度, 虚构认证标识",
			ImageModel:     firstNonEmpty(strings.TrimSpace(req.LogicalModelID), strings.TrimSpace(req.ChannelModelID)),
			Ratio:          ratio,
			Resolution:     resolution,
		})
	}
	return pages
}

// ListShopDetailExecutions validates project ownership, reconciles linked Task
// states, and returns the execution history used by the detail page.
func (s *Service) ListShopDetailExecutions(userID, projectID string) (*ShopDetailExecutionListResult, error) {
	userID = strings.TrimSpace(userID)
	projectID = strings.TrimSpace(projectID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	if projectID == "" {
		return nil, BadAuthRequest("缺少详情页项目 ID")
	}
	if _, err := s.repo.EcommerceProject(userID, projectID); err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("详情页项目不存在")
		}
		return nil, err
	}
	rows, err := s.repo.EcommerceExecutionsByProject(userID, projectID)
	if err != nil {
		return nil, err
	}
	if err := s.syncShopImageExecutionRows(userID, rows); err != nil {
		return nil, err
	}
	return &ShopDetailExecutionListResult{Executions: rows}, nil
}

// GenerateShopDetailProject enqueues 5..15 pending ecommerce_executions for a planned
// detail page project and wakes the bounded dispatcher.
func (s *Service) GenerateShopDetailProject(userID, projectID string, req ShopDetailGenerateRequest) (*ShopDetailGenerateResult, error) {
	if err := s.RequireFeature(FeatureEcommerce); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	project, err := s.repo.EcommerceProject(userID, strings.TrimSpace(projectID))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("详情页项目不存在")
	}
	if err != nil {
		return nil, err
	}
	var plan model.EcommercePlan
	if err := json.Unmarshal([]byte(project.PlanJSON), &plan); err != nil || len(plan.Images) < shopDetailMinPages || len(plan.Images) > shopDetailMaxPages {
		return nil, BadAuthRequest("详情页计划无效，请先生成 5 到 15 屏规划")
	}
	var draft shopDetailDraftPayload
	_ = json.Unmarshal([]byte(project.DraftJSON), &draft)

	logicalModelID := firstNonEmpty(strings.TrimSpace(req.LogicalModelID), strings.TrimSpace(draft.LogicalModelID))
	channelModelID := firstNonEmpty(strings.TrimSpace(req.ChannelModelID), strings.TrimSpace(draft.ChannelModelID))
	ratio := firstNonEmpty(strings.TrimSpace(req.Ratio), strings.TrimSpace(draft.Ratio), "3:4")
	resolution := firstNonEmpty(strings.TrimSpace(req.Resolution), strings.TrimSpace(draft.Resolution))

	quote, err := s.QuoteCommerceAction(CommerceQuoteRequest{
		UserID:         userID,
		Capability:     "image",
		LogicalModelID: logicalModelID,
		ChannelModelID: channelModelID,
		Scene:          "shop_detail_generate",
		Units:          len(plan.Images),
		Params:         map[string]any{"ratio": ratio, "resolution": resolution},
	})
	if err != nil {
		return nil, err
	}
	if !quote.Sufficient {
		return nil, NewAppError(http.StatusPaymentRequired, "积分不足，请先充值后再发起批量生成")
	}

	inputRefs := buildDetailInputRefs(draft.ReferenceResourceID, draft.ResourceIDs)
	inputRefsJSON, _ := json.Marshal(inputRefs)
	baseKey := firstNonEmpty(strings.TrimSpace(req.IdempotencyKey), newID())
	now := time.Now()
	execs := make([]model.EcommerceExecution, 0, len(plan.Images))
	for i, page := range plan.Images {
		pageRatio := firstNonEmpty(strings.TrimSpace(page.Ratio), ratio)
		pageRes := firstNonEmpty(strings.TrimSpace(page.Resolution), resolution)
		cfg := map[string]any{"size": pageRatio}
		rowRes := applyShopImageResolutionConfig(cfg, pageRes)
		params := map[string]any{
			"mode":            "image",
			"pageIndex":       i,
			"pageId":          page.ID,
			"referenceImages": inputRefs,
			"config":          cfg,
		}
		paramsJSON, _ := json.Marshal(params)
		execs = append(execs, model.EcommerceExecution{
			ID:                 newID(),
			UserID:             userID,
			ProjectID:          project.ID,
			PageID:             page.ID,
			SourceModule:       shopDetailSourceModule,
			Mode:               "image",
			LogicalModelID:     logicalModelID,
			ChannelModelID:     channelModelID,
			Prompt:             strings.TrimSpace(page.Prompt),
			NegativePrompt:     strings.TrimSpace(page.NegativePrompt),
			Ratio:              pageRatio,
			Resolution:         rowRes,
			InputResourcesJSON: string(inputRefsJSON),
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
	project.Status = "generating"
	_ = s.repo.SaveEcommerceProjectSnapshot(project, project.Revision)
	s.WakeCommerceDispatch()

	return &ShopDetailGenerateResult{
		ProjectID:         project.ID,
		Executions:        execs,
		UnitMicrocredits:  quote.UnitMicrocredits,
		TotalMicrocredits: quote.TotalMicrocredits,
		Sufficient:        quote.Sufficient,
	}, nil
}

// RegenerateShopDetailPage creates exactly 1 pending execution for a single detail
// page (so dispatching creates 1 task and 1 billing order without billing sibling pages).
func (s *Service) RegenerateShopDetailPage(userID, pageID string, req ShopDetailRegenerateRequest) (*ShopDetailRegenerateResult, error) {
	if err := s.RequireFeature(FeatureEcommerce); err != nil {
		return nil, err
	}
	userID = strings.TrimSpace(userID)
	pageID = strings.TrimSpace(pageID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	if pageID == "" {
		return nil, BadAuthRequest("缺少详情屏 ID（pageId）")
	}

	project, plan, pageIdx, err := s.locateShopDetailPage(userID, strings.TrimSpace(req.ProjectID), pageID)
	if err != nil {
		return nil, err
	}
	var draft shopDetailDraftPayload
	_ = json.Unmarshal([]byte(project.DraftJSON), &draft)

	page := plan.Images[pageIdx]
	if prompt := strings.TrimSpace(req.Prompt); prompt != "" {
		page.Prompt = prompt
		page.ManualPrompt = true
	}
	if copyText := strings.TrimSpace(req.Copy); copyText != "" {
		page.Copy = copyText
	}
	if req.KeepLayout && !strings.Contains(page.Prompt, "保持原有版式") {
		page.Prompt = strings.TrimSpace(page.Prompt + "；保持原有版式结构与图文分区不变。")
	}

	logicalModelID := firstNonEmpty(strings.TrimSpace(req.LogicalModelID), strings.TrimSpace(draft.LogicalModelID))
	channelModelID := firstNonEmpty(strings.TrimSpace(req.ChannelModelID), strings.TrimSpace(draft.ChannelModelID))
	ratio := firstNonEmpty(strings.TrimSpace(req.Ratio), strings.TrimSpace(page.Ratio), strings.TrimSpace(draft.Ratio), "3:4")
	resolution := firstNonEmpty(strings.TrimSpace(req.Resolution), strings.TrimSpace(page.Resolution), strings.TrimSpace(draft.Resolution))
	page.Ratio = ratio
	page.Resolution = resolution

	quote, err := s.QuoteCommerceAction(CommerceQuoteRequest{
		UserID:         userID,
		Capability:     "image",
		LogicalModelID: logicalModelID,
		ChannelModelID: channelModelID,
		Scene:          "shop_detail_regenerate",
		Units:          1,
		Params:         map[string]any{"ratio": ratio, "resolution": resolution},
	})
	if err != nil {
		return nil, err
	}
	if !quote.Sufficient {
		return nil, NewAppError(http.StatusPaymentRequired, "积分不足，请先充值后再重绘该屏")
	}

	inputRefs := buildDetailInputRefs(draft.ReferenceResourceID, draft.ResourceIDs)
	inputRefsJSON, _ := json.Marshal(inputRefs)
	cfg := map[string]any{"size": ratio}
	rowRes := applyShopImageResolutionConfig(cfg, resolution)
	params := map[string]any{
		"mode":            "image",
		"pageIndex":       pageIdx,
		"pageId":          page.ID,
		"keepLayout":      req.KeepLayout,
		"referenceImages": inputRefs,
		"config":          cfg,
	}
	paramsJSON, _ := json.Marshal(params)

	exec := model.EcommerceExecution{
		ID:                 newID(),
		UserID:             userID,
		ProjectID:          project.ID,
		PageID:             page.ID,
		SourceModule:       shopDetailSourceModule,
		Mode:               "image",
		LogicalModelID:     logicalModelID,
		ChannelModelID:     channelModelID,
		Prompt:             strings.TrimSpace(page.Prompt),
		NegativePrompt:     strings.TrimSpace(page.NegativePrompt),
		Ratio:              ratio,
		Resolution:         rowRes,
		InputResourcesJSON: string(inputRefsJSON),
		ParamsJSON:         string(paramsJSON),
		IdempotencyKey:     firstNonEmpty(strings.TrimSpace(req.IdempotencyKey), newID()),
		Status:             model.EcommerceExecutionStatusPending,
		UnitMicrocredits:   quote.UnitMicrocredits,
		CreatedAt:          time.Now(),
		UpdatedAt:          time.Now(),
	}
	if err := s.repo.CreateEcommerceExecution(&exec); err != nil {
		return nil, err
	}

	plan.Images[pageIdx] = page
	if updatedPlan, marshalErr := json.Marshal(plan); marshalErr == nil {
		project.PlanJSON = string(updatedPlan)
		_ = s.repo.SaveEcommerceProjectSnapshot(project, project.Revision)
	}
	s.WakeCommerceDispatch()

	return &ShopDetailRegenerateResult{
		ProjectID:        project.ID,
		Page:             page,
		Execution:        exec,
		UnitMicrocredits: quote.UnitMicrocredits,
	}, nil
}

func (s *Service) locateShopDetailPage(userID, projectID, pageID string) (*model.EcommerceProject, *model.EcommercePlan, int, error) {
	if projectID != "" {
		project, err := s.repo.EcommerceProject(userID, projectID)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil, -1, NotFound("详情页项目不存在")
		}
		if err != nil {
			return nil, nil, -1, err
		}
		var plan model.EcommercePlan
		if json.Unmarshal([]byte(project.PlanJSON), &plan) == nil {
			for i, p := range plan.Images {
				if p.ID == pageID {
					return project, &plan, i, nil
				}
			}
		}
		return nil, nil, -1, NotFound("未找到指定的详情屏")
	}

	projects, err := s.repo.EcommerceProjectsForDetailLookup(userID, 200)
	if err != nil {
		return nil, nil, -1, err
	}
	for i := range projects {
		var plan model.EcommercePlan
		if json.Unmarshal([]byte(projects[i].PlanJSON), &plan) != nil {
			continue
		}
		for idx, p := range plan.Images {
			if p.ID == pageID {
				return &projects[i], &plan, idx, nil
			}
		}
	}
	return nil, nil, -1, NotFound("未找到指定的详情屏")
}

func buildDetailInputRefs(refID string, resourceIDs []string) []map[string]any {
	seen := map[string]struct{}{}
	refs := make([]map[string]any, 0, len(resourceIDs)+1)
	add := func(id, role string) {
		id = strings.TrimSpace(id)
		if id == "" {
			return
		}
		if _, ok := seen[id]; ok {
			return
		}
		seen[id] = struct{}{}
		refs = append(refs, map[string]any{"storageKey": "resource:" + id, "role": role})
	}
	add(refID, "reference")
	for _, id := range resourceIDs {
		add(id, "product")
	}
	return refs
}

// ExportDetailLongImage verifies ownership of each image via OpenResource (max 15,
// <=10MB each, target width 750|790|1464, total height <=32000px), scales each
// proportionally with golang.org/x/image/draw, stitches them seamlessly vertically
// with zero borders, and writes the PNG/JPEG stream to out (0 credits).
func (s *Service) ExportDetailLongImage(ctx context.Context, userID string, req ShopDetailLongImageRequest, out io.Writer) (string, string, int, int, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return "", "", 0, 0, Unauthorized("请先登录")
	}
	resourceIDs := compactTrimmedIDs(req.ResourceIDs)
	if len(resourceIDs) == 0 {
		return "", "", 0, 0, BadAuthRequest("请至少选择 1 张图片")
	}
	if len(resourceIDs) > shopDetailLongImageMaxCount {
		return "", "", 0, 0, BadAuthRequest("长图拼接最多支持 15 张图片")
	}
	targetWidth := req.Width
	switch targetWidth {
	case 750, 790, 1464:
	default:
		return "", "", 0, 0, BadAuthRequest("长图目标宽度仅支持 750、790 或 1464 像素")
	}
	format := strings.ToLower(strings.TrimSpace(req.Format))
	if format == "" {
		format = "png"
	}
	if format != "png" && format != "jpeg" {
		return "", "", 0, 0, BadAuthRequest("导出格式仅支持 png 或 jpeg")
	}

	type imagePlanItem struct {
		id           string
		scaledHeight int
	}
	items := make([]imagePlanItem, 0, len(resourceIDs))
	totalHeight := 0

	// Pass 1: validate ownership, size limit, image headers, and total stitched height.
	for _, id := range resourceIDs {
		if err := ctx.Err(); err != nil {
			return "", "", 0, 0, err
		}
		res, body, err := s.OpenResource(userID, id)
		if err != nil {
			return "", "", 0, 0, err
		}
		if res.Kind != "image" || res.Status != model.ResourceStatusReady {
			_ = body.Close()
			return "", "", 0, 0, BadAuthRequest("仅支持拼接已就绪的图片资源：" + id)
		}
		if res.Size > shopDetailLongImageMaxBytes {
			_ = body.Close()
			return "", "", 0, 0, BadAuthRequest("单张图片大小不能超过 10MB：" + id)
		}
		cfg, _, cfgErr := image.DecodeConfig(io.LimitReader(body, shopDetailLongImageMaxBytes+1))
		_ = body.Close()
		if cfgErr != nil || cfg.Width <= 0 || cfg.Height <= 0 {
			return "", "", 0, 0, BadAuthRequest("无法解析图片尺寸：" + id)
		}
		scaledH := int(math.Round(float64(cfg.Height) * float64(targetWidth) / float64(cfg.Width)))
		if scaledH < 1 {
			scaledH = 1
		}
		totalHeight += scaledH
		if totalHeight > shopDetailLongImageMaxHeight {
			return "", "", 0, 0, BadAuthRequest("拼接后长图总高度超过 32000px 上限，请减少图片数量或降低宽度")
		}
		items = append(items, imagePlanItem{id: id, scaledHeight: scaledH})
	}

	canvas := image.NewRGBA(image.Rect(0, 0, targetWidth, totalHeight))
	if format == "jpeg" {
		imagedraw.Draw(canvas, canvas.Bounds(), &image.Uniform{C: color.White}, image.Point{}, imagedraw.Src)
	}

	// Pass 2: decode one image at a time and scale seamlessly into its vertical slot.
	yOffset := 0
	for _, item := range items {
		if err := ctx.Err(); err != nil {
			return "", "", 0, 0, err
		}
		_, body, err := s.OpenResource(userID, item.id)
		if err != nil {
			return "", "", 0, 0, err
		}
		data, readErr := io.ReadAll(io.LimitReader(body, shopDetailLongImageMaxBytes+1))
		_ = body.Close()
		if readErr != nil {
			return "", "", 0, 0, readErr
		}
		if int64(len(data)) > shopDetailLongImageMaxBytes {
			return "", "", 0, 0, BadAuthRequest("单张图片大小不能超过 10MB：" + item.id)
		}
		src, _, decErr := image.Decode(bytes.NewReader(data))
		if decErr != nil {
			return "", "", 0, 0, BadAuthRequest("无法解码图片内容：" + item.id)
		}
		dstRect := image.Rect(0, yOffset, targetWidth, yOffset+item.scaledHeight)
		xdraw.CatmullRom.Scale(canvas, dstRect, src, src.Bounds(), xdraw.Src, nil)
		yOffset += item.scaledHeight
	}

	if format == "jpeg" {
		if err := jpeg.Encode(out, canvas, &jpeg.Options{Quality: 92}); err != nil {
			return "", "", 0, 0, err
		}
		return "image/jpeg", fmt.Sprintf("detail-long-%d.jpg", targetWidth), targetWidth, totalHeight, nil
	}
	if err := png.Encode(out, canvas); err != nil {
		return "", "", 0, 0, err
	}
	return "image/png", fmt.Sprintf("detail-long-%d.png", targetWidth), targetWidth, totalHeight, nil
}
