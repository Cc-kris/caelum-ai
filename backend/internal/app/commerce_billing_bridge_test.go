package app

import (
	"testing"

	"yingce/backend/internal/model"
)

func TestCommerceBillingQuoteSufficiency(t *testing.T) {
	s, db, _, _ := ecommerceCreationTestService(t)
	if err := db.AutoMigrate(
		&model.CreditAccount{},
		&model.CreditLedgerEntry{},
		&model.BillingOrder{},
		&model.ChannelModelPriceTier{},
		&model.UserGroup{},
	); err != nil {
		t.Fatal(err)
	}
	seedCommerceAdmissionModels(t, db)

	features := defaultFeatureAvailability()
	features.CreditsEnabled = true
	saveAdmissionFeatures(t, s, features)

	// Configure image fixed price = 1_000_000 and video per_second = 500_000.
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-img").Updates(map[string]any{
		"billing_mode":            "fixed_request",
		"unit_price_microcredits": 1_000_000,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ChannelModel{}).Where("id = ?", "cm-vid").Updates(map[string]any{
		"billing_mode": "per_second",
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-vid").Updates(map[string]any{
		"billing_mode":            "per_second",
		"unit_price_microcredits": 500_000,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Credit account: general 500k + image-only 3_000k = 3_500k for image, only 500k for video.
	if err := db.Save(&model.CreditAccount{
		ID:                         model.PersonalCreditAccountID("user"),
		Kind:                       model.CreditAccountPersonal,
		UserID:                     "user",
		AvailableMicrocredits:      500_000,
		ImageAvailableMicrocredits: 3_000_000,
		VideoAvailableMicrocredits: 0,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Image quote: 3 units * 1_000_000 = 3_000_000 <= 3_500_000 -> sufficient!
	imgQuote, err := s.QuoteCommerceAction(CommerceQuoteRequest{
		UserID:         "user",
		Capability:     "image",
		ChannelModelID: "cm-img",
		Scene:          "shop_batch",
		Units:          3,
		Params:         map[string]any{"size": "1024x1024"},
	})
	if err != nil {
		t.Fatalf("image QuoteCommerceAction() error = %v", err)
	}
	if imgQuote.UnitMicrocredits != 1_000_000 || imgQuote.TotalMicrocredits != 3_000_000 {
		t.Fatalf("image quote = %+v, want unit=1000000 total=3000000", imgQuote)
	}
	if imgQuote.CapabilityPool != model.RedeemCapabilityImage || imgQuote.AvailableCredits != 3_500_000 || !imgQuote.Sufficient {
		t.Fatalf("image pool check = %+v, want pool=image available=3500000 sufficient=true", imgQuote)
	}

	// Image quote exceeding balance: 4 units = 4_000_000 > 3_500_000 -> insufficient!
	imgOver, err := s.QuoteCommerceAction(CommerceQuoteRequest{
		UserID:         "user",
		Capability:     "image",
		ChannelModelID: "cm-img",
		Scene:          "shop_batch",
		Units:          4,
		Params:         map[string]any{"size": "1024x1024"},
	})
	if err != nil {
		t.Fatalf("image over QuoteCommerceAction() error = %v", err)
	}
	if imgOver.Sufficient || imgOver.TotalMicrocredits != 4_000_000 {
		t.Fatalf("image over quote = %+v, want sufficient=false total=4000000", imgOver)
	}

	// Video quote: image-only pool MUST NOT count toward video!
	// 1 unit * (4s * 500_000) = 2_000_000 > 500_000 -> insufficient!
	vidQuote, err := s.QuoteCommerceAction(CommerceQuoteRequest{
		UserID:         "user",
		Capability:     "video",
		ChannelModelID: "cm-vid",
		Scene:          "video_replication",
		Units:          1,
		Params:         map[string]any{"durationSeconds": 4},
	})
	if err != nil {
		t.Fatalf("video QuoteCommerceAction() error = %v", err)
	}
	if vidQuote.UnitMicrocredits != 2_000_000 || vidQuote.TotalMicrocredits != 2_000_000 {
		t.Fatalf("video quote = %+v, want unit=2000000 total=2000000", vidQuote)
	}
	if vidQuote.CapabilityPool != model.RedeemCapabilityVideo || vidQuote.AvailableCredits != 500_000 || vidQuote.Sufficient {
		t.Fatalf("video pool check = %+v, want pool=video available=500000 sufficient=false", vidQuote)
	}
}
