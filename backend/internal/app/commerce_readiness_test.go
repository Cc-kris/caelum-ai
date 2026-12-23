package app

import (
	"encoding/json"
	"strings"
	"testing"

	"yingce/backend/internal/model"
)

func TestCommerceReadinessResolvesToolsWithoutExposingSecrets(t *testing.T) {
	t.Setenv("CANVAS_CHROMIUM_PATH", "/opt/chrome/chrome")
	t.Setenv("CANVAS_FFMPEG_PATH", "/opt/ffmpeg")
	t.Setenv("CANVAS_WHISPER_BASE_URL", "http://whisper.internal")
	t.Setenv("VOLC_WEB_SEARCH_API_KEY", "volc-secret-value")
	t.Setenv("BRAVE_SEARCH_API_KEY", "brave-secret-value")
	t.Setenv("SANDBASE_API_KEY", "sandbase-secret-value")
	t.Setenv("ECOMMERCE_PROMOTION_CHANNEL_ID", "promotion-channel")
	t.Setenv("ECOMMERCE_PROMOTION_MODEL_ID", "promotion-model")

	if ResolveCommerceChromiumPath() != "/opt/chrome/chrome" || ResolveCommerceFFmpegPath() != "/opt/ffmpeg" || ResolveCommerceWhisperBaseURL() != "http://whisper.internal" {
		t.Fatal("configured tool path or Whisper URL was not resolved")
	}
	search := ResolveCommerceWebSearchStatus()
	if !search.VolcConfigured || !search.BraveConfigured || !ResolveCommerceSandbaseConfigured() {
		t.Fatalf("configured tool status = %+v", search)
	}

	svc, _ := setupShopTestService(t)
	admin := &model.User{ID: "admin-user", Role: model.UserRoleAdmin}
	readiness, err := svc.CommerceAgentReadiness(admin)
	if err != nil {
		t.Fatalf("CommerceAgentReadiness() error = %v", err)
	}
	if readiness.PromotionChannel.Status != "configured" || readiness.PromotionChannel.ModelID != "promotion-model" || readiness.VolcSearch.Status != "configured" {
		t.Fatalf("readiness = %+v", readiness)
	}
	encoded, err := json.Marshal(readiness)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"volc-secret-value", "brave-secret-value", "sandbase-secret-value"} {
		if strings.Contains(string(encoded), secret) {
			t.Fatalf("readiness leaked a configured secret: %s", secret)
		}
	}
	if _, err := svc.CommerceAgentReadiness(&model.User{ID: "regular-user", Role: model.UserRoleUser}); err == nil {
		t.Fatal("non-admin readiness request should be rejected")
	}
}
