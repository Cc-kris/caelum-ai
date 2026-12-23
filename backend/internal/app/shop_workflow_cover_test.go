package app

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
)

func TestShopWorkflowSubmissionCoverVisibilityAndStream(t *testing.T) {
	svc, db := newShopWorkflowTestService(t)
	objectKey := "users/user-a/image/workflow-cover.png"
	fullPath := filepath.Join(svc.dataDir, "resources", filepath.FromSlash(objectKey))
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("cover-image"), 0o640); err != nil {
		t.Fatal(err)
	}
	resource := &model.Resource{ID: "workflow-cover-resource", UserID: "user-a", Kind: "image", MimeType: "image/png", Status: model.ResourceStatusReady, Provider: "local", ObjectKey: objectKey, Size: 11}
	if err := db.Create(resource).Error; err != nil {
		t.Fatal(err)
	}
	approved := &model.ShopWorkflowSubmission{ID: "approved-cover", UserID: "user-a", Title: "已审核模板", Category: "general", CoverResourceID: resource.ID, SnapshotJSON: `{"nodes":[]}`, Status: model.ShopWorkflowStatusApproved}
	pending := &model.ShopWorkflowSubmission{ID: "pending-cover", UserID: "user-a", Title: "待审核模板", Category: "general", CoverResourceID: resource.ID, SnapshotJSON: `{"nodes":[]}`, Status: model.ShopWorkflowStatusPending}
	if err := db.Create(approved).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(pending).Error; err != nil {
		t.Fatal(err)
	}

	publicItem := buildSubmissionShopWorkflowItem(*approved, false)
	if publicItem.CoverURL != "/api/shop/workflows/submissions/approved-cover/cover" || !strings.HasSuffix(publicItem.CoverThumbnailURL, "?variant=thumbnail") {
		t.Fatalf("public cover URLs = %q / %q", publicItem.CoverURL, publicItem.CoverThumbnailURL)
	}
	publicSubmission, err := svc.GetShopWorkflowSubmission(&model.User{ID: "user-b", Role: model.UserRoleUser}, approved.ID)
	if err != nil {
		t.Fatalf("approved public submission: %v", err)
	}
	if publicSubmission.CoverResourceID != "" {
		t.Fatalf("public submission leaked private resource ID %q", publicSubmission.CoverResourceID)
	}

	delivery, err := svc.PrepareShopWorkflowSubmissionCover(nil, approved.ID, assets.VariantOriginal, "")
	if err != nil {
		t.Fatalf("anonymous approved cover: %v", err)
	}
	body, err := io.ReadAll(delivery.Stream.Body)
	_ = delivery.Stream.Body.Close()
	if err != nil || string(body) != "cover-image" {
		t.Fatalf("cover body = %q, err=%v", body, err)
	}
	if _, err := svc.PrepareShopWorkflowSubmissionCover(nil, pending.ID, assets.VariantOriginal, ""); err == nil {
		t.Fatal("anonymous pending cover should be hidden")
	}
	if _, err := svc.PrepareShopWorkflowSubmissionCover(&model.User{ID: "user-b", Role: model.UserRoleUser}, pending.ID, assets.VariantOriginal, ""); err == nil {
		t.Fatal("other user's pending cover should be hidden")
	}
	if _, err := svc.PrepareShopWorkflowSubmissionCover(&model.User{ID: "user-a", Role: model.UserRoleUser}, pending.ID, assets.VariantOriginal, ""); err != nil {
		t.Fatalf("owner pending cover: %v", err)
	}
	if delivery.Access.ResourceID != "" {
		t.Fatalf("cover delivery leaked resource ID: %q", delivery.Access.ResourceID)
	}

	videoResource := &model.Resource{ID: "workflow-cover-video", UserID: "user-a", Kind: "video", MimeType: "video/mp4", Status: model.ResourceStatusReady, Provider: "local", ObjectKey: "users/user-a/video/workflow-cover.mp4"}
	if err := db.Create(videoResource).Error; err != nil {
		t.Fatal(err)
	}
	videoSubmission := &model.ShopWorkflowSubmission{ID: "video-cover", UserID: "user-a", Title: "视频封面", Category: "general", CoverResourceID: videoResource.ID, Status: model.ShopWorkflowStatusApproved}
	if err := db.Create(videoSubmission).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.PrepareShopWorkflowSubmissionCover(nil, videoSubmission.ID, assets.VariantOriginal, ""); err == nil {
		t.Fatal("non-image cover should be rejected")
	}
}
