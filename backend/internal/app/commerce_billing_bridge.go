package app

import (
	"fmt"
	"math"
	"strings"

	"yingce/backend/internal/model"
)

// CommerceQuoteRequest describes a pre-flight quote check for any commerce
// generation action (batch images, ecommerce execution, video replication, etc.).
type CommerceQuoteRequest struct {
	UserID         string         `json:"-"`
	Capability     string         `json:"capability"` // image | video | text | audio
	LogicalModelID string         `json:"logicalModelId"`
	ChannelModelID string         `json:"channelModelId"`
	Scene          string         `json:"scene"`
	Units          int            `json:"units"`
	Params         map[string]any `json:"params"`
}

// CommerceQuoteResult reports unit/total microcredits and whether the user's
// applicable capability pool + general pool can cover the action.
type CommerceSegmentQuote struct {
	useVideoReference bool
	SegmentIndex      int    `json:"segmentIndex"`
	VideoModelID      string `json:"videoModelId"`
	DurationMs        int64  `json:"durationMs"`
	UnitMicrocredits  int64  `json:"unitMicrocredits"`
}

type CommerceQuoteResult struct {
	UnitMicrocredits  int64                  `json:"unitMicrocredits"`
	TotalMicrocredits int64                  `json:"totalMicrocredits"`
	TaskCount         int                    `json:"taskCount"`
	OutputCount       int                    `json:"outputCount"`
	CapabilityPool    string                 `json:"capabilityPool,omitempty"`
	Sufficient        bool                   `json:"sufficient"`
	AvailableCredits  int64                  `json:"availableMicrocredits"`
	SegmentQuotes     []CommerceSegmentQuote `json:"segmentQuotes,omitempty"`
}

// QuoteCommerceAction resolves real model pricing (including UserGroup
// multiplier, image billing, video token/reference billing) and checks the
// user's capability pool + general wallet balance without creating a task.
func (s *Service) QuoteCommerceAction(req CommerceQuoteRequest) (CommerceQuoteResult, error) {
	if s == nil || s.repo == nil {
		return CommerceQuoteResult{}, BadAuthRequest("计费服务未初始化")
	}
	userID := strings.TrimSpace(req.UserID)
	if userID == "" {
		return CommerceQuoteResult{}, BadAuthRequest("缺少用户标识")
	}
	capability := normalizeCapability(req.Capability)
	switch capability {
	case "image", "video", "text", "audio":
	default:
		return CommerceQuoteResult{}, BadAuthRequest("不支持的计费能力：" + strings.TrimSpace(req.Capability))
	}
	units := req.Units
	if units <= 0 {
		units = 1
	}

	available, capabilityPool, err := s.commerceAvailableCredits(userID, capability)
	if err != nil {
		return CommerceQuoteResult{}, err
	}
	creditsEnabled, err := s.FeatureEnabled(FeatureCredits)
	if err != nil {
		return CommerceQuoteResult{}, err
	}
	input, err := normalizeTaskInput(req.Params)
	if err != nil {
		return CommerceQuoteResult{}, err
	}
	input["mode"] = capability
	config, _ := input["config"].(map[string]any)
	if config == nil {
		config = map[string]any{}
	}
	applyCommerceQuoteAliases(capability, input, config)
	input["config"] = config

	taskType := commerceTaskTypeForCapability(capability)
	scene := firstNonEmpty(strings.TrimSpace(req.Scene), taskType)
	task := model.Task{
		ID:        "quote",
		UserID:    userID,
		Type:      taskType,
		Operation: scene,
	}

	logicalModelID := strings.TrimSpace(req.LogicalModelID)
	channelModelID := strings.TrimSpace(req.ChannelModelID)
	if logicalModelID == "" && channelModelID != "" {
		cm, cmErr := s.repo.ChannelModel(channelModelID)
		if cmErr != nil {
			return CommerceQuoteResult{}, InvalidModelSelection("指定的渠道模型不存在")
		}
		config["channelId"] = cm.ChannelID
		config["model"] = cm.ModelKey
		input["config"] = config
	}

	routed, resolvedInput, err := s.resolveTaskModelSelection(userID, input, logicalModelID, taskType, "", logicalModelID != "")
	if err != nil {
		return CommerceQuoteResult{}, err
	}
	if logicalModelID != "" && (routed == nil || routed.LogicalModel.Capability != capability) {
		return CommerceQuoteResult{}, InvalidModelSelection("所选逻辑模型能力不匹配")
	}
	if !creditsEnabled {
		return CommerceQuoteResult{
			UnitMicrocredits:  0,
			TotalMicrocredits: 0,
			TaskCount:         units,
			OutputCount:       units,
			CapabilityPool:    capabilityPool,
			Sufficient:        true,
			AvailableCredits:  available,
		}, nil
	}

	if routed != nil {
		task.LogicalModelID = routed.LogicalModel.ID
		task.LogicalModelRevisionID = routed.Revision.ID
		task.RouteID = routed.Route.ID
		task.ChannelModelID = routed.ChannelModel.ID
		task.Model = routed.LogicalModel.Code
		task.Provider = "managed"
	}

	order, err := s.quoteCommerceBillingOrder(userID, &task, resolvedInput, capability, scene)
	if err != nil {
		return CommerceQuoteResult{}, err
	}
	if order == nil {
		return CommerceQuoteResult{
			TaskCount:        units,
			OutputCount:      units,
			CapabilityPool:   capabilityPool,
			Sufficient:       true,
			AvailableCredits: available,
		}, nil
	}

	unitMicrocredits := order.AmountMicrocredits
	if unitMicrocredits > 0 && int64(units) > math.MaxInt64/unitMicrocredits {
		return CommerceQuoteResult{}, BadAuthRequest("计费报价超出范围")
	}
	totalMicrocredits := unitMicrocredits * int64(units)
	outputCount := units
	if order.ImageMaxOutputImages > 0 {
		outputCount = int(order.ImageMaxOutputImages) * units
	}

	return CommerceQuoteResult{
		UnitMicrocredits:  unitMicrocredits,
		TotalMicrocredits: totalMicrocredits,
		TaskCount:         units,
		OutputCount:       outputCount,
		CapabilityPool:    capabilityPool,
		Sufficient:        available >= totalMicrocredits,
		AvailableCredits:  available,
	}, nil
}

func (s *Service) quoteCommerceBillingOrder(userID string, task *model.Task, input map[string]any, capability string, scene string) (*model.BillingOrder, error) {
	if task.LogicalModelID != "" {
		logicalModel, err := s.repo.LogicalModel(task.LogicalModelID)
		if err != nil {
			return nil, BadAuthRequest("所选模型计费配置已失效，请重新选择")
		}
		switch logicalModel.PricePolicy {
		case "unified":
			return s.newLogicalModelBillingOrder(userID, task, input)
		case "channel":
		default:
			return nil, BadAuthRequest("逻辑模型计价策略无效，仅支持 unified 或 channel")
		}
		channelModel, err := s.repo.ChannelModel(task.ChannelModelID)
		if err != nil {
			return nil, BadAuthRequest("所选模型供应线路已更新，请重新选择")
		}
		config, _ := input["config"].(map[string]any)
		priceTierID, _ := config["priceTierId"].(string)
		intent := ModelRequestIntentFromTaskInput(input, task.Type, task.Operation)
		return s.newBillingOrderWithPriceTier(userID, task.ID, "quote:"+newID(), channelModel.ChannelID, channelModel.ModelKey, capability, scene, requestedBillingQuantity(capability, config), estimateTaskBillingTokens(input, capability), strings.TrimSpace(priceTierID), intent)
	}
	config, _ := input["config"].(map[string]any)
	channelID := strings.TrimSpace(stringValue(config["channelId"]))
	modelKey := strings.TrimPrefix(strings.TrimSpace(stringValue(config["model"])), "models/")
	priceTierID, _ := config["priceTierId"].(string)
	intent := ModelRequestIntentFromTaskInput(input, task.Type, task.Operation)
	// Quotes use estimateTaskBillingTokens (recorded duration / fallback estimate)
	// so pre-flight checks stay read-only without spawning ffprobe.
	return s.newBillingOrderWithPriceTier(userID, task.ID, "quote:"+newID(), channelID, modelKey, capability, scene, requestedBillingQuantity(capability, config), estimateTaskBillingTokens(input, capability), strings.TrimSpace(priceTierID), intent)
}

func (s *Service) commerceAvailableCredits(userID string, capability string) (int64, string, error) {
	account, err := s.repo.CreditAccount(userID)
	if err != nil {
		return 0, "", err
	}
	if account == nil {
		return 0, commerceCapabilityPool(capability), nil
	}
	general := max(account.AvailableMicrocredits, int64(0))
	switch capability {
	case model.RedeemCapabilityImage:
		return general + max(account.ImageAvailableMicrocredits, int64(0)), model.RedeemCapabilityImage, nil
	case model.RedeemCapabilityVideo:
		return general + max(account.VideoAvailableMicrocredits, int64(0)), model.RedeemCapabilityVideo, nil
	default:
		return general, "", nil
	}
}

func commerceCapabilityPool(capability string) string {
	switch capability {
	case model.RedeemCapabilityImage:
		return model.RedeemCapabilityImage
	case model.RedeemCapabilityVideo:
		return model.RedeemCapabilityVideo
	default:
		return ""
	}
}

func commerceTaskTypeForCapability(capability string) string {
	switch capability {
	case "image":
		return "canvas_image"
	case "video":
		return "canvas_video"
	case "audio":
		return "canvas_audio"
	default:
		return "canvas_text"
	}
}

func applyCommerceQuoteAliases(capability string, input map[string]any, config map[string]any) {
	copyAliases := func(dstKey string, srcKeys ...string) {
		for _, srcKey := range srcKeys {
			if raw, ok := input[srcKey]; ok && raw != nil {
				if text := strings.TrimSpace(fmt.Sprint(raw)); text != "" && text != "<nil>" {
					config[dstKey] = text
					return
				}
			}
		}
	}
	switch capability {
	case "image":
		copyAliases("size", "size", "ratio")
		copyAliases("quality", "quality")
		copyAliases("imageResolution", "imageResolution", "resolution")
		copyAliases("count", "count")
	case "video":
		copyAliases("priceTierId", "priceTierId")
		copyAliases("size", "size", "ratio")
		copyAliases("vquality", "vquality", "resolution")
		copyAliases("videoSeconds", "videoSeconds", "durationSeconds")
		if strings.TrimSpace(stringValue(config["videoSeconds"])) == "" {
			if ms, ok := parsePositiveInt64(input["durationMs"]); ok {
				config["videoSeconds"] = fmt.Sprintf("%d", (ms+999)/1000)
			}
		}
	case "audio":
		copyAliases("audioSeconds", "audioSeconds", "durationSeconds")
		if strings.TrimSpace(stringValue(config["audioSeconds"])) == "" {
			if ms, ok := parsePositiveInt64(input["durationMs"]); ok {
				config["audioSeconds"] = fmt.Sprintf("%d", (ms+999)/1000)
			}
		}
	}
}

func parsePositiveInt64(raw any) (int64, bool) {
	if raw == nil {
		return 0, false
	}
	var value int64
	switch typed := raw.(type) {
	case float64:
		value = int64(typed)
	case int64:
		value = typed
	case int:
		value = int64(typed)
	default:
		if _, err := fmt.Sscanf(strings.TrimSpace(fmt.Sprint(raw)), "%d", &value); err != nil {
			return 0, false
		}
	}
	return value, value > 0
}
