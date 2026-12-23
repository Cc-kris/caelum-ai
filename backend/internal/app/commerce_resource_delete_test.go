package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func writeLocalResourceFile(t *testing.T, dataDir, objectKey string) string {
	t.Helper()
	fullPath := filepath.Join(dataDir, "resources", filepath.FromSlash(objectKey))
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fullPath, []byte("media-bytes"), 0o640); err != nil {
		t.Fatal(err)
	}
	return fullPath
}

func TestCommerceResourceDeleteBlockedWhenReferencedByVideoReplicationOrMarketing(t *testing.T) {
	cases := []struct {
		name      string
		wantText  string
		setupRefs func(t *testing.T, resID string, dbCreate func(any))
	}{
		{
			name:     "video replication project source",
			wantText: "视频复刻项目「口红复刻」",
			setupRefs: func(t *testing.T, resID string, dbCreate func(any)) {
				dbCreate(&model.VideoReplicationProject{
					ID: "vr-proj-1", UserID: "user-1", Title: "口红复刻", SourceResourceID: resID, Status: model.VideoReplicationStatusCompleted,
				})
			},
		},
		{
			name:     "video replication product_resources_json bare array",
			wantText: "视频复刻项目「面霜复刻」",
			setupRefs: func(t *testing.T, resID string, dbCreate func(any)) {
				dbCreate(&model.VideoReplicationProject{
					ID: "vr-proj-2", UserID: "user-1", Title: "面霜复刻", ProductResourcesJSON: `["` + resID + `"]`, Status: model.VideoReplicationStatusCompleted,
				})
			},
		},
		{
			name:     "video replication segment padded_resource_id",
			wantText: "视频复刻分镜",
			setupRefs: func(t *testing.T, resID string, dbCreate func(any)) {
				dbCreate(&model.VideoReplicationSegment{
					ID: "vr-seg-1", RunID: "vr-run-1", ProjectID: "vr-proj-3", UserID: "user-1",
					SegmentIndex: 0, Version: 1, IsActive: true, PaddedResourceID: resID, Status: model.VideoReplicationStatusCompleted,
				})
			},
		},
		{
			name:     "marketing asset",
			wantText: "营销排期素材「双十一上新」",
			setupRefs: func(t *testing.T, resID string, dbCreate func(any)) {
				dbCreate(&model.MarketingCampaign{ID: "camp-1", UserID: "user-1", Title: "双十一上新", Status: "draft"})
				dbCreate(&model.MarketingAsset{ID: "mkt-asset-1", CampaignID: "camp-1", UserID: "user-1", ResourceID: resID, Kind: "image"})
			},
		},
		{
			name:     "marketing platform draft cover",
			wantText: "营销排期封面「小红书种草」",
			setupRefs: func(t *testing.T, resID string, dbCreate func(any)) {
				dbCreate(&model.MarketingPlatformDraft{ID: "draft-1", CampaignID: "camp-2", PlatformKey: "xiaohongshu", UserID: "user-1", Title: "小红书种草", CoverResourceID: resID})
			},
		},
		{
			name:     "shop batch item source",
			wantText: "批量生图「防晒霜」",
			setupRefs: func(t *testing.T, resID string, dbCreate func(any)) {
				dbCreate(&model.ShopBatchItem{ID: "batch-item-1", BatchID: "batch-1", UserID: "user-1", RowIndex: 0, ProductName: "防晒霜", SourceResourceID: resID, Status: "succeeded"})
			},
		},
		{
			name:     "shop clip bgm",
			wantText: "抖音成片背景音「开箱视频」",
			setupRefs: func(t *testing.T, resID string, dbCreate func(any)) {
				dbCreate(&model.ShopClipProject{ID: "clip-1", UserID: "user-1", Title: "开箱视频", BgmResourceID: resID, Status: "completed"})
			},
		},
		{
			name:     "shop script character avatar",
			wantText: "电商脚本角色「美妆主播」",
			setupRefs: func(t *testing.T, resID string, dbCreate func(any)) {
				dbCreate(&model.ShopScriptCharacter{ID: "char-1", UserID: "user-1", Name: "美妆主播", AvatarResourceID: resID})
			},
		},
		{
			name:     "douyin hot item cover (global)",
			wantText: "抖音爆款库「爆款精华」",
			setupRefs: func(t *testing.T, resID string, dbCreate func(any)) {
				dbCreate(&model.DouyinHotItem{ID: "dy-1", ExternalID: "ext-1", Category: "beauty", Title: "爆款精华", CoverResourceID: resID})
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			svc, db, dataDir := newResourceDeletionTestService(t)
			resID := "res-commerce-block"
			assetID := "asset-commerce-block"
			objectKey := "users/user-1/image/commerce-block.png"
			filePath := writeLocalResourceFile(t, dataDir, objectKey)

			dbCreate := func(v any) {
				if err := db.Create(v).Error; err != nil {
					t.Fatalf("create %T: %v", v, err)
				}
			}
			dbCreate(&model.Resource{ID: resID, UserID: "user-1", Provider: "local", ObjectKey: objectKey, Status: model.ResourceStatusReady})
			dbCreate(&model.Asset{ID: assetID, UserID: "user-1", Title: "电商引用素材", Status: model.AssetVersionStatusConfirmed, PayloadJSON: `{"storageKey":"resource:` + resID + `"}`})
			tc.setupRefs(t, resID, dbCreate)

			err := svc.DeleteUserAsset("user-1", assetID)
			if err == nil {
				t.Fatalf("expected DeleteUserAsset to be blocked for %s", tc.name)
			}
			if !strings.Contains(err.Error(), tc.wantText) {
				t.Fatalf("DeleteUserAsset() error = %q, want substring %q", err.Error(), tc.wantText)
			}
			if _, statErr := os.Stat(filePath); statErr != nil {
				t.Fatalf("physical file should remain untouched: %v", statErr)
			}
			var resCount, assetCount, jobCount int64
			db.Model(&model.Resource{}).Where("id = ?", resID).Count(&resCount)
			db.Model(&model.Asset{}).Where("id = ?", assetID).Count(&assetCount)
			db.Model(&model.ResourceDeletionJob{}).Count(&jobCount)
			if resCount != 1 || assetCount != 1 || jobCount != 0 {
				t.Fatalf("blocked delete modified rows: resource=%d asset=%d jobs=%d", resCount, assetCount, jobCount)
			}
		})
	}
}

func TestCommerceResourceDeleteJSONReferences(t *testing.T) {
	const raw = `{"nested":{"resourceId":"res-json"}}`
	for _, tc := range []struct {
		column, reason string
		row            any
	}{
		{"shop_clip_resources.params_json", "抖音成片素材参数", &model.ShopClipResource{ID: "clip", ProjectID: "p", UserID: "user-1", ResourceID: "other", ParamsJSON: raw}},
		{"shop_script_characters.metadata_json", "电商脚本角色", &model.ShopScriptCharacter{ID: "char", UserID: "user-1", MetadataJSON: raw}},
		{"video_replication_voices.metadata_json", "视频复刻音色", &model.VideoReplicationVoice{ID: "voice", UserID: "user-1", MetadataJSON: raw}},
		{"marketing_campaigns.source_json", "营销活动来源", &model.MarketingCampaign{ID: "campaign", UserID: "user-1", SourceJSON: raw}},
		{"marketing_assets.metadata_json", "营销排期素材", &model.MarketingAsset{ID: "ma", CampaignID: "campaign", UserID: "user-1", ResourceID: "other", MetadataJSON: raw}},
		{"marketing_platform_drafts.extra_json", "营销平台草稿", &model.MarketingPlatformDraft{ID: "draft", CampaignID: "campaign", UserID: "user-1", ExtraJSON: raw}},
	} {
		t.Run(tc.column, func(t *testing.T) {
			svc, db, dir := newResourceDeletionTestService(t)
			key := "users/user-1/image/json.png"
			path := writeLocalResourceFile(t, dir, key)
			for _, row := range []any{
				&model.Resource{ID: "res-json", UserID: "user-1", Provider: "local", ObjectKey: key, Status: model.ResourceStatusReady},
				&model.Asset{ID: "a", UserID: "user-1", Status: model.AssetVersionStatusConfirmed, PayloadJSON: `{"storageKey":"resource:res-json"}`}, tc.row,
			} {
				if err := db.Create(row).Error; err != nil {
					t.Fatal(err)
				}
			}
			if err := svc.DeleteUserAsset("user-1", "a"); err == nil || !strings.Contains(err.Error(), tc.reason) {
				t.Fatalf("ordinary delete: %v", err)
			}
			if _, err := os.Stat(path); err != nil {
				t.Fatal(err)
			}
			if err := svc.PurgeUserAsset("user-1", "a"); err != nil {
				t.Fatalf("historical reference blocked purge: %v", err)
			}
			svc.drainResourceDeletionJobs(16)
			if _, err := os.Stat(path); !os.IsNotExist(err) {
				t.Fatalf("expected physical deletion, stat: %v", err)
			}
		})
	}
}

func TestCommerceResourceDeletePurgeAfterRunVersionSwitch(t *testing.T) {
	svc, db, dir := newResourceDeletionTestService(t)
	key := "users/user-1/video/segment.mp4"
	path := writeLocalResourceFile(t, dir, key)
	for _, row := range []any{
		&model.Resource{ID: "segment-video", UserID: "user-1", Provider: "local", ObjectKey: key, Status: model.ResourceStatusReady},
		&model.Asset{ID: "a", UserID: "user-1", Status: model.AssetVersionStatusConfirmed, PayloadJSON: `{"storageKey":"resource:segment-video"}`},
		&model.VideoReplicationProject{ID: "p", UserID: "user-1", Status: model.VideoReplicationStatusRunning},
		&model.VideoReplicationRun{ID: "old", UserID: "user-1", ProjectID: "p", IdempotencyKey: "old", IsActive: true, Status: model.VideoReplicationStatusRunning},
		&model.VideoReplicationRun{ID: "new", UserID: "user-1", ProjectID: "p", IdempotencyKey: "new", Version: 2, Status: model.VideoReplicationStatusCompleted},
		&model.VideoReplicationSegment{ID: "seg", UserID: "user-1", ProjectID: "p", RunID: "old", IsActive: true, Status: model.VideoReplicationStatusSucceeded, OutputResourceID: "segment-video"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := svc.repo.SwitchActiveVideoReplicationRun("p", "new"); err != nil {
		t.Fatal(err)
	}
	old, err := svc.repo.VideoReplicationRunForUser("user-1", "old")
	if err != nil || old.IsActive || old.Status != model.VideoReplicationStatusRunning {
		t.Fatalf("old run = %+v, err=%v", old, err)
	}
	if err := svc.PurgeUserAsset("user-1", "a"); err == nil || !strings.Contains(err.Error(), "已完成分镜") {
		t.Fatalf("purge running version: %v", err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.VideoReplicationRun{}).Where("id = ?", "old").Update("status", model.VideoReplicationStatusCompleted).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.PurgeUserAsset("user-1", "a"); err != nil {
		t.Fatalf("purge completed version: %v", err)
	}
}

func TestCommerceResourceDeletePurgeBlockedForApprovedShopWorkflowTemplate(t *testing.T) {
	type purgeCase struct {
		name      string
		wantBlock bool
		wantText  string
		setupRefs func(resID string, dbCreate func(any))
	}
	cases := []purgeCase{
		{
			name:      "approved workflow cover",
			wantBlock: true,
			wantText:  "已上架电商工作流封面「护肤爆款模板」",
			setupRefs: func(resID string, dbCreate func(any)) {
				dbCreate(&model.ShopWorkflowSubmission{
					ID: "wf-1", UserID: "user-1", Title: "护肤爆款模板", Category: "skincare",
					CoverResourceID: resID, SnapshotJSON: `{"nodes":[]}`, Status: model.ShopWorkflowStatusApproved,
				})
			},
		},
		{
			name:      "pending workflow snapshot bare productResourceId",
			wantBlock: true,
			wantText:  "待审核电商工作流模板「新品主图模板」",
			setupRefs: func(resID string, dbCreate func(any)) {
				dbCreate(&model.ShopWorkflowSubmission{
					ID: "wf-2", UserID: "other-user", Title: "新品主图模板", Category: "general",
					SnapshotJSON: `{"nodes":[{"data":{"productResourceId":"` + resID + `"}}]}`, Status: model.ShopWorkflowStatusPending,
				})
			},
		},
		{
			name:      "running video replication project source",
			wantBlock: true,
			wantText:  "进行中的视频复刻项目「进行中复刻」",
			setupRefs: func(resID string, dbCreate func(any)) {
				dbCreate(&model.VideoReplicationProject{
					ID: "vr-active-proj", UserID: "user-1", Title: "进行中复刻", SourceResourceID: resID, Status: model.VideoReplicationStatusRunning,
				})
				dbCreate(&model.VideoReplicationRun{
					ID: "vr-active-run", ProjectID: "vr-active-proj", UserID: "user-1", IdempotencyKey: "k-active-1",
					IsActive: true, Status: model.VideoReplicationStatusRunning,
				})
			},
		},
		{
			name:      "running shop clip attempt resource",
			wantBlock: true,
			wantText:  "进行中的抖音成片项目",
			setupRefs: func(resID string, dbCreate func(any)) {
				dbCreate(&model.ShopClipProject{ID: "clip-active-proj", UserID: "user-1", Title: "渲染中成片", Status: "draft"})
				dbCreate(&model.ShopClipResource{ID: "clip-res-1", ProjectID: "clip-active-proj", UserID: "user-1", ResourceID: resID, Kind: "video"})
				dbCreate(&model.ShopClipAttempt{ID: "clip-att-1", ProjectID: "clip-active-proj", UserID: "user-1", Status: model.ShopClipAttemptStatusRunning})
			},
		},
		{
			name:      "pending publish_jobs payload",
			wantBlock: true,
			wantText:  "待发布或发布中的营销任务",
			setupRefs: func(resID string, dbCreate func(any)) {
				dbCreate(&model.PublishJob{
					ID: "pub-job-1", ScheduleID: "sched-1", UserID: "user-1", DeviceID: "dev-1",
					PlatformKey: "douyin", Status: model.PublishJobStatusPending,
					PayloadJSON: `{"coverResourceId":"` + resID + `"}`,
				})
			},
		},
		{
			name:      "pending publish_jobs linked marketing asset",
			wantBlock: true,
			wantText:  "待发布或发布中的营销任务",
			setupRefs: func(resID string, dbCreate func(any)) {
				dbCreate(&model.MarketingCampaign{ID: "camp-active", UserID: "user-1", Title: "发布中活动"})
				dbCreate(&model.MarketingAsset{ID: "mkt-asset-active", CampaignID: "camp-active", UserID: "user-1", ResourceID: resID})
				dbCreate(&model.PublishJob{
					ID: "pub-job-2", ScheduleID: "sched-2", UserID: "user-1", DeviceID: "dev-1",
					CampaignID: "camp-active", PlatformKey: "xiaohongshu", Status: model.PublishJobStatusPublishing,
				})
			},
		},
		{
			name:      "rejected workflow submission does not block purge",
			wantBlock: false,
			setupRefs: func(resID string, dbCreate func(any)) {
				dbCreate(&model.ShopWorkflowSubmission{
					ID: "wf-rejected", UserID: "user-1", Title: "已驳回模板", Category: "general",
					CoverResourceID: resID, SnapshotJSON: `{"nodes":[]}`, Status: model.ShopWorkflowStatusRejected,
				})
			},
		},
		{
			name:      "completed video replication run does not block purge",
			wantBlock: false,
			setupRefs: func(resID string, dbCreate func(any)) {
				dbCreate(&model.VideoReplicationProject{
					ID: "vr-done-proj", UserID: "user-1", Title: "已完成复刻", SourceResourceID: resID, Status: model.VideoReplicationStatusCompleted,
				})
				dbCreate(&model.VideoReplicationRun{
					ID: "vr-done-run", ProjectID: "vr-done-proj", UserID: "user-1", IdempotencyKey: "k-done-1",
					IsActive: true, Status: model.VideoReplicationStatusCompleted,
				})
			},
		},
		{
			name:      "failed batch with a pending item protects shared style",
			wantBlock: true,
			wantText:  "进行中的批量生图任务「待处理批次」",
			setupRefs: func(resID string, create func(any)) {
				create(&model.ShopBatchJob{
					ID: "job", UserID: "user-1", IdempotencyKey: "job", Title: "待处理批次", Status: model.ShopBatchStatusFailed,
					CommonConfigJSON: `{"styleResourceId":"` + resID + `"}`,
				})
				create(&model.ShopBatchItem{
					ID: "item", BatchID: "job", UserID: "user-1", Status: model.ShopBatchStatusPending,
				})
			},
		},
		{
			name: "historical execution JSON does not block purge",
			setupRefs: func(resID string, create func(any)) {
				create(&model.EcommerceExecution{ID: "exec", UserID: "user-1", Status: model.EcommerceExecutionStatusSucceeded, ParamsJSON: `{"resourceId":"` + resID + `"}`})
			},
		},
	}
	for _, status := range []string{model.ShopBatchStatusPending, model.ShopBatchStatusRunning, model.ShopBatchStatusCompleted} {
		cases = append(cases, purgeCase{"batch without items: " + status, status != model.ShopBatchStatusCompleted, "进行中的批量生图任务", func(resID string, create func(any)) {
			create(&model.ShopBatchJob{ID: "job", UserID: "user-1", IdempotencyKey: "job", Status: status, CommonConfigJSON: `{"styleResourceId":"` + resID + `"}`})
		}})
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			svc, db, dataDir := newResourceDeletionTestService(t)
			resID := "res-purge-case"
			assetID := "asset-purge-case"
			objectKey := "users/user-1/image/purge-case.png"
			filePath := writeLocalResourceFile(t, dataDir, objectKey)

			dbCreate := func(v any) {
				if err := db.Create(v).Error; err != nil {
					t.Fatalf("create %T: %v", v, err)
				}
			}
			dbCreate(&model.Resource{ID: resID, UserID: "user-1", Provider: "local", ObjectKey: objectKey, Status: model.ResourceStatusReady})
			dbCreate(&model.Asset{ID: assetID, UserID: "user-1", Title: "强删测试素材", Status: model.AssetVersionStatusConfirmed, PayloadJSON: `{"storageKey":"resource:` + resID + `"}`})
			tc.setupRefs(resID, dbCreate)

			err := svc.PurgeUserAsset("user-1", assetID)
			if tc.wantBlock {
				if err == nil {
					t.Fatalf("expected PurgeUserAsset to be blocked for %s", tc.name)
				}
				if !strings.Contains(err.Error(), tc.wantText) {
					t.Fatalf("PurgeUserAsset() error = %q, want substring %q", err.Error(), tc.wantText)
				}
				if _, statErr := os.Stat(filePath); statErr != nil {
					t.Fatalf("physical file should remain untouched: %v", statErr)
				}
				var resCount int64
				db.Model(&model.Resource{}).Where("id = ?", resID).Count(&resCount)
				if resCount != 1 {
					t.Fatalf("blocked purge deleted resource row: count=%d", resCount)
				}
			} else if err != nil {
				t.Fatalf("expected PurgeUserAsset to succeed for %s, got: %v", tc.name, err)
			}
		})
	}
}

func TestCommerceProtectedResourceIDsCoversActiveRunBatchAndJSONDocuments(t *testing.T) {
	svc, db, _ := newResourceDeletionTestService(t)
	create := func(value any) {
		t.Helper()
		if err := db.Create(value).Error; err != nil {
			t.Fatalf("create %T: %v", value, err)
		}
	}
	resourceIDs := []string{
		"res-segment-reference", "res-segment-padded", "res-segment-output", "res-segment-audio", "res-segment-param",
		"res-batch-style", "res-analysis-json", "res-voice-json", "res-skills-json", "res-character-json", "res-clip-json", "res-campaign-json",
	}
	create(&model.VideoReplicationRun{
		ID: "vr-active-success-run", ProjectID: "vr-active-success-project", UserID: "user-1", IdempotencyKey: "vr-active-success-key",
		IsActive: true, Status: model.VideoReplicationStatusRunning,
	})
	create(&model.VideoReplicationSegment{
		ID: "vr-active-success-segment", RunID: "vr-active-success-run", ProjectID: "vr-active-success-project", UserID: "user-1",
		SegmentIndex: 0, Version: 1, IsActive: true, Status: model.VideoReplicationStatusSucceeded,
		ReferenceResourceID: resourceIDs[0], PaddedResourceID: resourceIDs[1], OutputResourceID: resourceIDs[2], AudioResourceID: resourceIDs[3],
		ParamsJSON: `{"storageKey":"resource:` + resourceIDs[4] + `"}`,
	})
	create(&model.ShopBatchItem{
		ID: "active-batch-item", BatchID: "active-batch-job", UserID: "user-1", RowIndex: 0, Status: model.ShopBatchStatusRunning,
	})
	create(&model.ShopBatchJob{
		ID: "active-batch-job", UserID: "user-1", IdempotencyKey: "active-batch-key", Title: "活跃批量任务", Status: model.ShopBatchStatusRunning,
		CommonConfigJSON: `{"styleResourceId":"` + resourceIDs[5] + `"}`,
	})
	create(&model.VideoReplicationAnalysis{ID: "analysis-json", ProjectID: "vr-project", UserID: "user-1", Status: model.VideoReplicationStatusCompleted, ResultJSON: `{"storageKey":"resource:` + resourceIDs[6] + `"}`})
	create(&model.VideoReplicationVoice{ID: "voice-json", UserID: "user-1", Name: "JSON音色", MetadataJSON: `{"resourceId":"` + resourceIDs[7] + `"}`})
	create(&model.ShopScriptProject{ID: "script-json", UserID: "user-1", Title: "JSON脚本", SelectedSkillsJSON: `{"storageKey":"resource:` + resourceIDs[8] + `"}`})
	create(&model.ShopScriptCharacter{ID: "character-json", UserID: "user-1", Name: "JSON角色", MetadataJSON: `{"resourceId":"` + resourceIDs[9] + `"}`})
	create(&model.ShopClipResource{ID: "clip-json", ProjectID: "clip-project", UserID: "user-1", ResourceID: "unrelated", ParamsJSON: `{"storageKey":"resource:` + resourceIDs[10] + `"}`})
	create(&model.MarketingCampaign{ID: "campaign-json", UserID: "user-1", Title: "JSON营销", SourceJSON: `{"resourceId":"` + resourceIDs[11] + `"}`})

	protected, err := svc.repo.CommerceProtectedResourceIDs("user-1", resourceIDs)
	if err != nil {
		t.Fatalf("CommerceProtectedResourceIDs() error = %v", err)
	}
	for _, resourceID := range resourceIDs[:6] {
		if protected[resourceID] == "" {
			t.Fatalf("resource %s was not protected: %#v", resourceID, protected)
		}
	}
	for _, resourceID := range resourceIDs[6:] {
		if protected[resourceID] != "" {
			t.Fatalf("historical JSON unexpectedly blocked purge: %s", resourceID)
		}
	}

	_, documents, err := svc.repo.CommerceResourceReferences("user-1", resourceIDs[6:])
	if err != nil {
		t.Fatalf("CommerceResourceReferences() error = %v", err)
	}
	seen := map[string]bool{}
	for _, document := range documents {
		wanted := make(map[string]struct{}, len(resourceIDs)-6)
		for _, id := range resourceIDs[6:] {
			wanted[id] = struct{}{}
		}
		for resourceID := range assets.DocumentReferencedIDs(document.PrimaryJSON, wanted) {
			seen[resourceID] = true
		}
		for resourceID := range assets.DocumentReferencedIDs(document.SecondaryJSON, wanted) {
			seen[resourceID] = true
		}
	}
	for _, resourceID := range resourceIDs[6:] {
		if !seen[resourceID] {
			t.Fatalf("JSON resource %s was absent from reference documents: %#v", resourceID, documents)
		}
	}
}

func TestOrphanResourceWorkerPreservesCommerceResources(t *testing.T) {
	svc, db, dataDir := newResourceDeletionTestService(t)
	old := time.Now().Add(-48 * time.Hour)

	protectedIDs := []string{
		"res-ecom-exec",
		"res-batch-out",
		"res-wf-cover",
		"res-vr-product",
		"res-vr-seg-ref",
		"res-vr-voice",
		"res-script-avatar",
		"res-clip-attempt-out",
		"res-douyin-video",
		"res-mkt-asset",
		"res-pub-job-cover",
	}
	orphanID := "res-true-orphan"

	allCandidates := make([]model.Resource, 0, len(protectedIDs)+1)
	filePaths := make(map[string]string, len(protectedIDs)+1)
	for _, id := range append(append([]string{}, protectedIDs...), orphanID) {
		key := "users/user-1/media/" + id + ".bin"
		filePaths[id] = writeLocalResourceFile(t, dataDir, key)
		res := model.Resource{
			ID: id, UserID: "user-1", Provider: "local", ObjectKey: key,
			Status: model.ResourceStatusReady, CreatedAt: old, UpdatedAt: old,
		}
		if err := db.Create(&res).Error; err != nil {
			t.Fatal(err)
		}
		allCandidates = append(allCandidates, res)
	}

	records := []any{
		&model.EcommerceExecution{ID: "exec-1", UserID: "user-1", SourceModule: "ecommerce", ResourceID: "res-ecom-exec", Status: model.EcommerceExecutionStatusSucceeded},
		&model.ShopBatchItem{ID: "bi-1", BatchID: "b-1", UserID: "user-1", RowIndex: 0, OutputResourceID: "res-batch-out", Status: "succeeded"},
		&model.ShopWorkflowSubmission{ID: "wf-orphan-test", UserID: "user-1", Title: "公开模板", Category: "general", CoverResourceID: "res-wf-cover", SnapshotJSON: `{"nodes":[]}`, Status: model.ShopWorkflowStatusApproved},
		&model.VideoReplicationProject{ID: "vr-p-orphan", UserID: "user-1", Title: "复刻商品", ProductResourcesJSON: `["res-vr-product"]`, Status: "draft"},
		&model.VideoReplicationSegment{ID: "vr-s-orphan", RunID: "vr-r-orphan", ProjectID: "vr-p-orphan", UserID: "user-1", SegmentIndex: 0, Version: 1, IsActive: true, ReferenceResourceID: "res-vr-seg-ref", Status: "pending"},
		&model.VideoReplicationVoice{ID: "vr-v-orphan", UserID: "user-1", Name: "克隆音色", SampleResourceID: "res-vr-voice", Status: "ready"},
		&model.ShopScriptCharacter{ID: "sc-orphan", UserID: "user-1", Name: "主播角色", AvatarResourceID: "res-script-avatar"},
		&model.ShopClipAttempt{ID: "ca-orphan", ProjectID: "cp-orphan", UserID: "user-1", OutputResourceID: "res-clip-attempt-out", Status: model.ShopClipAttemptStatusSucceeded},
		&model.DouyinHotItem{ID: "dy-orphan", ExternalID: "ext-orphan", Category: "beauty", Title: "爆款视频", CachedVideoResourceID: "res-douyin-video"},
		&model.MarketingAsset{ID: "ma-orphan", CampaignID: "mc-orphan", UserID: "user-1", ResourceID: "res-mkt-asset", Kind: "image"},
		&model.PublishJob{ID: "pj-orphan", ScheduleID: "ps-orphan", UserID: "user-1", DeviceID: "dev-1", PlatformKey: "douyin", Status: model.PublishJobStatusPublished, PayloadJSON: `{"coverResourceId":"res-pub-job-cover"}`},
	}
	for _, rec := range records {
		if err := db.Create(rec).Error; err != nil {
			t.Fatalf("create %T: %v", rec, err)
		}
	}

	if err := svc.cleanupDetachedUserResources("user-1", allCandidates); err != nil {
		t.Fatalf("cleanupDetachedUserResources() error = %v", err)
	}
	svc.drainResourceDeletionJobs(16)

	for _, id := range protectedIDs {
		var count int64
		if err := db.Model(&model.Resource{}).Where("id = ?", id).Count(&count).Error; err != nil {
			t.Fatal(err)
		}
		if count != 1 {
			t.Fatalf("commerce-referenced resource %s was mistakenly removed by orphan worker", id)
		}
		if _, err := os.Stat(filePaths[id]); err != nil {
			t.Fatalf("commerce-referenced physical file %s was mistakenly deleted: %v", id, err)
		}
	}

	var orphanCount int64
	if err := db.Model(&model.Resource{}).Where("id = ?", orphanID).Count(&orphanCount).Error; err != nil {
		t.Fatal(err)
	}
	if orphanCount != 0 {
		t.Fatalf("unreferenced orphan resource %s should have been deleted, count=%d", orphanID, orphanCount)
	}
	if _, err := os.Stat(filePaths[orphanID]); !os.IsNotExist(err) {
		t.Fatalf("unreferenced orphan physical file should have been removed: %v", err)
	}
}

func TestCommerceResourceReferencesEmptyUserIDScansAllUsers(t *testing.T) {
	_, db, _ := newResourceDeletionTestService(t)
	if err := db.Create(&model.MarketingAsset{ID: "ma-u1", CampaignID: "c1", UserID: "user-a", ResourceID: "res-a", Kind: "image"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ShopWorkflowSubmission{ID: "wf-u2", UserID: "user-b", Title: "模板B", Category: "general", CoverResourceID: "res-b", SnapshotJSON: `{"nodes":[]}`, Status: model.ShopWorkflowStatusApproved}).Error; err != nil {
		t.Fatal(err)
	}
	repo := repository.New(db)
	direct, _, err := repo.CommerceResourceReferences("", []string{"res-a", "res-b"})
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, ref := range direct {
		found[ref.ResourceID] = true
	}
	if !found["res-a"] || !found["res-b"] {
		t.Fatalf("expected empty userID scan to find both users' references, got %#v", direct)
	}
	protected, err := repo.CommerceProtectedResourceIDs("", []string{"res-a", "res-b"})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := protected["res-b"]; !ok {
		t.Fatalf("expected empty userID protected scan to include approved workflow cover res-b, got %#v", protected)
	}
}
