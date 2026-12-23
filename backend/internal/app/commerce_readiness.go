package app

import (
	"os"
	"os/exec"
	"strings"
	"time"

	"yingce/backend/internal/model"
)

type CommerceWebSearchStatus struct {
	VolcConfigured  bool `json:"volcConfigured"`
	BraveConfigured bool `json:"braveConfigured"`
}

type CommerceReadinessComponent struct {
	Status   string `json:"status"`
	Provider string `json:"provider,omitempty"`
	ModelID  string `json:"modelId,omitempty"`
}

type CommerceAgentReadiness struct {
	CheckedAt        string                     `json:"checkedAt"`
	VolcSearch       CommerceReadinessComponent `json:"volcSearch"`
	BraveSearch      CommerceReadinessComponent `json:"braveSearch"`
	VisionModel      CommerceReadinessComponent `json:"visionModel"`
	PromotionChannel CommerceReadinessComponent `json:"promotionChannel"`
	PremiumChannel   CommerceReadinessComponent `json:"premiumChannel"`
}

func ResolveCommerceWhisperBaseURL() string {
	return strings.TrimSpace(os.Getenv("CANVAS_WHISPER_BASE_URL"))
}

func ResolveCommerceChromiumPath() string {
	for _, key := range []string{"CANVAS_CHROMIUM_PATH", "CANVAS_VIDEO_PARSER_CHROMIUM", "CHROME_BIN", "CHROMIUM_PATH"} {
		if value := strings.TrimSpace(os.Getenv(key)); value != "" {
			return value
		}
	}
	for _, name := range []string{"chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome"} {
		if path, err := exec.LookPath(name); err == nil {
			return path
		}
	}
	return ""
}

func ResolveCommerceFFmpegPath() string {
	if value := strings.TrimSpace(os.Getenv("CANVAS_FFMPEG_PATH")); value != "" {
		return value
	}
	path, err := exec.LookPath("ffmpeg")
	if err != nil {
		return ""
	}
	return path
}

func ResolveCommerceWebSearchStatus() CommerceWebSearchStatus {
	return CommerceWebSearchStatus{
		VolcConfigured:  strings.TrimSpace(os.Getenv("VOLC_WEB_SEARCH_API_KEY")) != "",
		BraveConfigured: strings.TrimSpace(os.Getenv("BRAVE_SEARCH_API_KEY")) != "",
	}
}

func ResolveCommerceSandbaseConfigured() bool {
	return strings.TrimSpace(os.Getenv("SANDBASE_API_KEY")) != ""
}

func commerceReadinessComponent(status bool, provider, modelID string) CommerceReadinessComponent {
	component := CommerceReadinessComponent{Status: "missing", Provider: provider}
	if status {
		component.Status = "configured"
	}
	component.ModelID = strings.TrimSpace(modelID)
	return component
}

func commerceConfiguredChannelComponent(channel string) CommerceReadinessComponent {
	channel = strings.ToLower(strings.TrimSpace(channel))
	channelID := strings.TrimSpace(os.Getenv("ECOMMERCE_" + strings.ToUpper(channel) + "_CHANNEL_ID"))
	modelID := firstNonEmpty(
		strings.TrimSpace(os.Getenv("ECOMMERCE_"+strings.ToUpper(channel)+"_MODEL_ID")),
		strings.TrimSpace(os.Getenv("ECOMMERCE_"+strings.ToUpper(channel)+"_MODEL")),
	)
	return commerceReadinessComponent(channelID != "", "channel", modelID)
}

func (s *Service) CommerceAgentReadiness(actor *model.User) (*CommerceAgentReadiness, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	search := ResolveCommerceWebSearchStatus()
	result := &CommerceAgentReadiness{
		CheckedAt:        time.Now().UTC().Format(time.RFC3339),
		VolcSearch:       commerceReadinessComponent(search.VolcConfigured, "volc", ""),
		BraveSearch:      commerceReadinessComponent(search.BraveConfigured, "brave", ""),
		PromotionChannel: commerceConfiguredChannelComponent("promotion"),
		PremiumChannel:   commerceConfiguredChannelComponent("premium"),
	}
	if setting, err := s.EcommerceAgentSetting(); err == nil {
		ref := setting.visionRef()
		modelID := firstNonEmpty(ref.ChannelModelID, ref.LogicalModelID, ref.ModelKey)
		result.VisionModel = commerceReadinessComponent(modelID != "", "model", modelID)
	} else {
		result.VisionModel = commerceReadinessComponent(false, "model", "")
	}
	return result, nil
}
