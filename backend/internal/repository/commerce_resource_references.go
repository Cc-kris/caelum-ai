package repository

import (
	"encoding/json"
	"slices"
	"strings"

	"gorm.io/gorm"
	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
)

const commerceResourceChunkSize = 400

// CommerceResourceReferences scans all commerce, shop workflow, video replication,
// script, clip, Douyin hot library, and marketing tables for references to resourceIDs.
// VideoReplicationRunEvent.payload_json is intentionally excluded: it is an
// append-only audit log, not a live ownership/reference document.
// Passing an empty userID scans across all users (used by admin/orphan checks).
func (r *Repository) CommerceResourceReferences(userID string, resourceIDs []string) ([]ResourceDirectReference, []ResourceReferenceDocument, error) {
	return r.CommerceResourceReferencesExcluding(userID, resourceIDs, ShopWorkSelfExclude{})
}

// CommerceResourceReferencesExcluding behaves like CommerceResourceReferences while
// optionally skipping the work row currently being deleted.
func (r *Repository) CommerceResourceReferencesExcluding(userID string, resourceIDs []string, exclude ShopWorkSelfExclude) ([]ResourceDirectReference, []ResourceReferenceDocument, error) {
	normalized := normalizeCommerceResourceIDs(resourceIDs)
	if len(normalized) == 0 {
		return nil, nil, nil
	}
	if !r.hasAnyCommerceTable() {
		return nil, nil, nil
	}
	userID = strings.TrimSpace(userID)
	wanted := make(map[string]struct{}, len(normalized))
	for _, id := range normalized {
		wanted[id] = struct{}{}
	}

	var direct []ResourceDirectReference
	var docs []ResourceReferenceDocument

	// Direct-column queries chunked for SQLite/PostgreSQL parameter limits.
	for start := 0; start < len(normalized); start += commerceResourceChunkSize {
		end := min(start+commerceResourceChunkSize, len(normalized))
		chunk := normalized[start:end]

		chunkDirect, err := r.commerceDirectReferencesChunk(userID, chunk, exclude)
		if err != nil {
			return nil, nil, err
		}
		direct = append(direct, chunkDirect...)
	}

	// JSON document queries (parsed by callers via assets.DocumentReferencedIDs).
	docDirect, docList, err := r.commerceDocumentReferences(userID, wanted, exclude)
	if err != nil {
		return nil, nil, err
	}
	direct = append(direct, docDirect...)
	docs = append(docs, docList...)

	return direct, docs, nil
}

func (r *Repository) commerceDirectReferencesChunk(userID string, resourceIDs []string, exclude ShopWorkSelfExclude) ([]ResourceDirectReference, error) {
	var direct []ResourceDirectReference

	// 1. Ecommerce projects cover_resource_id.
	var ecomProjects []model.EcommerceProject
	q := applyCommerceUserScope(r.db.Select("id", "name", "cover_resource_id"), "user_id", userID).
		Where("cover_resource_id IN ?", resourceIDs)
	if err := q.Find(&ecomProjects).Error; err != nil {
		return nil, err
	}
	for _, row := range ecomProjects {
		if (exclude.SourceType == "ecommerce" || exclude.SourceType == "detail" || exclude.SourceType == "cover") && exclude.ID == row.ID {
			continue
		}
		if row.CoverResourceID != "" && slices.Contains(resourceIDs, row.CoverResourceID) {
			direct = append(direct, ResourceDirectReference{Kind: "电商项目", ID: row.ID, Title: row.Name, ResourceID: row.CoverResourceID})
		}
	}

	// 2. Ecommerce executions resource_id.
	var execs []model.EcommerceExecution
	q = applyCommerceUserScope(r.db.Select("id", "mode", "resource_id"), "user_id", userID).
		Where("resource_id IN ?", resourceIDs)
	if err := q.Find(&execs).Error; err != nil {
		return nil, err
	}
	for _, row := range execs {
		if exclude.SourceType == "shop_image" && exclude.ID == row.ID {
			continue
		}
		direct = append(direct, ResourceDirectReference{Kind: "电商生图", ID: row.ID, Title: row.Mode, ResourceID: row.ResourceID})
	}

	// 3. Shop batch items (source_resource_id, output_resource_id).
	var batchItems []model.ShopBatchItem
	q = applyCommerceUserScope(r.db.Select("batch_id", "product_name", "source_resource_id", "output_resource_id"), "user_id", userID).
		Where("source_resource_id IN ? OR output_resource_id IN ?", resourceIDs, resourceIDs)
	if err := q.Find(&batchItems).Error; err != nil {
		return nil, err
	}
	for _, row := range batchItems {
		if exclude.SourceType == "shop_batch" && exclude.ID == row.BatchID {
			continue
		}
		if row.SourceResourceID != "" && slices.Contains(resourceIDs, row.SourceResourceID) {
			direct = append(direct, ResourceDirectReference{Kind: "批量生图", ID: row.BatchID, Title: row.ProductName, ResourceID: row.SourceResourceID})
		}
		if row.OutputResourceID != "" && slices.Contains(resourceIDs, row.OutputResourceID) {
			direct = append(direct, ResourceDirectReference{Kind: "批量生图", ID: row.BatchID, Title: row.ProductName, ResourceID: row.OutputResourceID})
		}
	}

	// 4. Shop workflow submissions cover_resource_id.
	// Pending and approved submissions protect public/review-bound templates across owners.
	var wfSubs []model.ShopWorkflowSubmission
	q = r.db.Select("id", "title", "cover_resource_id").Where("cover_resource_id IN ?", resourceIDs)
	if userID != "" {
		q = q.Where("user_id = ? OR status IN ?", userID, []string{model.ShopWorkflowStatusPending, model.ShopWorkflowStatusApproved})
	}
	if err := q.Find(&wfSubs).Error; err != nil {
		return nil, err
	}
	for _, row := range wfSubs {
		direct = append(direct, ResourceDirectReference{Kind: "电商工作流封面", ID: row.ID, Title: row.Title, ResourceID: row.CoverResourceID})
	}

	// 5. Video replication projects source_resource_id.
	var vrProjects []model.VideoReplicationProject
	q = applyCommerceUserScope(r.db.Select("id", "title", "source_resource_id"), "user_id", userID).
		Where("source_resource_id IN ?", resourceIDs)
	if err := q.Find(&vrProjects).Error; err != nil {
		return nil, err
	}
	for _, row := range vrProjects {
		direct = append(direct, ResourceDirectReference{Kind: "视频复刻项目", ID: row.ID, Title: row.Title, ResourceID: row.SourceResourceID})
	}

	// 6. Video replication runs (merged_resource_id, comparison_resource_id).
	var vrRuns []model.VideoReplicationRun
	q = applyCommerceUserScope(r.db.Select("id", "project_id", "merged_resource_id", "comparison_resource_id"), "user_id", userID).
		Where("merged_resource_id IN ? OR comparison_resource_id IN ?", resourceIDs, resourceIDs)
	if err := q.Find(&vrRuns).Error; err != nil {
		return nil, err
	}
	for _, row := range vrRuns {
		if exclude.SourceType == "video_replication" && exclude.ID == row.ID {
			continue
		}
		if row.MergedResourceID != "" && slices.Contains(resourceIDs, row.MergedResourceID) {
			direct = append(direct, ResourceDirectReference{Kind: "视频复刻成片", ID: row.ID, Title: row.ProjectID, ResourceID: row.MergedResourceID})
		}
		if row.ComparisonResourceID != "" && slices.Contains(resourceIDs, row.ComparisonResourceID) {
			direct = append(direct, ResourceDirectReference{Kind: "视频复刻对比片", ID: row.ID, Title: row.ProjectID, ResourceID: row.ComparisonResourceID})
		}
	}

	// 7. Video replication segments (reference, padded, output, audio).
	var vrSegs []model.VideoReplicationSegment
	q = applyCommerceUserScope(
		r.db.Select("run_id", "project_id", "reference_resource_id", "padded_resource_id", "output_resource_id", "audio_resource_id"),
		"user_id", userID,
	).Where("reference_resource_id IN ? OR padded_resource_id IN ? OR output_resource_id IN ? OR audio_resource_id IN ?",
		resourceIDs, resourceIDs, resourceIDs, resourceIDs)
	if err := q.Find(&vrSegs).Error; err != nil {
		return nil, err
	}
	for _, row := range vrSegs {
		if exclude.SourceType == "video_replication" && exclude.ID == row.RunID {
			continue
		}
		for _, rid := range []string{row.ReferenceResourceID, row.PaddedResourceID, row.OutputResourceID, row.AudioResourceID} {
			if rid != "" && slices.Contains(resourceIDs, rid) {
				direct = append(direct, ResourceDirectReference{Kind: "视频复刻分镜", ID: row.RunID, Title: row.ProjectID, ResourceID: rid})
			}
		}
	}

	// 8. Video replication voices sample_resource_id.
	var vrVoices []model.VideoReplicationVoice
	q = applyCommerceUserScope(r.db.Select("id", "name", "sample_resource_id"), "user_id", userID).
		Where("sample_resource_id IN ?", resourceIDs)
	if err := q.Find(&vrVoices).Error; err != nil {
		return nil, err
	}
	for _, row := range vrVoices {
		direct = append(direct, ResourceDirectReference{Kind: "视频复刻音色", ID: row.ID, Title: row.Name, ResourceID: row.SampleResourceID})
	}

	// 9. Shop script characters avatar_resource_id.
	var scriptChars []model.ShopScriptCharacter
	q = applyCommerceUserScope(r.db.Select("id", "name", "avatar_resource_id"), "user_id", userID).
		Where("avatar_resource_id IN ?", resourceIDs)
	if err := q.Find(&scriptChars).Error; err != nil {
		return nil, err
	}
	for _, row := range scriptChars {
		direct = append(direct, ResourceDirectReference{Kind: "电商脚本角色", ID: row.ID, Title: row.Name, ResourceID: row.AvatarResourceID})
	}

	// 10. Shop clip projects (bgm_resource_id, output_resource_id).
	var clipProjects []model.ShopClipProject
	q = applyCommerceUserScope(r.db.Select("id", "title", "bgm_resource_id", "output_resource_id"), "user_id", userID).
		Where("bgm_resource_id IN ? OR output_resource_id IN ?", resourceIDs, resourceIDs)
	if err := q.Find(&clipProjects).Error; err != nil {
		return nil, err
	}
	for _, row := range clipProjects {
		if exclude.SourceType == "shop_clip" && exclude.ID == row.ID {
			continue
		}
		if row.BgmResourceID != "" && slices.Contains(resourceIDs, row.BgmResourceID) {
			direct = append(direct, ResourceDirectReference{Kind: "抖音成片背景音", ID: row.ID, Title: row.Title, ResourceID: row.BgmResourceID})
		}
		if row.OutputResourceID != "" && slices.Contains(resourceIDs, row.OutputResourceID) {
			direct = append(direct, ResourceDirectReference{Kind: "抖音成片", ID: row.ID, Title: row.Title, ResourceID: row.OutputResourceID})
		}
	}

	// 11. Shop clip resources resource_id.
	var clipResources []model.ShopClipResource
	q = applyCommerceUserScope(r.db.Select("project_id", "kind", "resource_id"), "user_id", userID).
		Where("resource_id IN ?", resourceIDs)
	if err := q.Find(&clipResources).Error; err != nil {
		return nil, err
	}
	for _, row := range clipResources {
		if exclude.SourceType == "shop_clip" && exclude.ID == row.ProjectID {
			continue
		}
		direct = append(direct, ResourceDirectReference{Kind: "抖音成片素材", ID: row.ProjectID, Title: row.Kind, ResourceID: row.ResourceID})
	}

	// 12. Shop clip attempts output_resource_id.
	var clipAttempts []model.ShopClipAttempt
	q = applyCommerceUserScope(r.db.Select("project_id", "status", "output_resource_id"), "user_id", userID).
		Where("output_resource_id IN ?", resourceIDs)
	if err := q.Find(&clipAttempts).Error; err != nil {
		return nil, err
	}
	for _, row := range clipAttempts {
		if exclude.SourceType == "shop_clip" && exclude.ID == row.ProjectID {
			continue
		}
		direct = append(direct, ResourceDirectReference{Kind: "抖音成片渲染", ID: row.ProjectID, Title: row.Status, ResourceID: row.OutputResourceID})
	}

	// 13. Douyin hot items (global table, no user_id column).
	var hotItems []model.DouyinHotItem
	if err := r.db.Select("id", "title", "cover_resource_id", "cached_video_resource_id").
		Where("cover_resource_id IN ? OR cached_video_resource_id IN ?", resourceIDs, resourceIDs).
		Find(&hotItems).Error; err != nil {
		return nil, err
	}
	for _, row := range hotItems {
		if row.CoverResourceID != "" && slices.Contains(resourceIDs, row.CoverResourceID) {
			direct = append(direct, ResourceDirectReference{Kind: "抖音爆款库", ID: row.ID, Title: row.Title, ResourceID: row.CoverResourceID})
		}
		if row.CachedVideoResourceID != "" && slices.Contains(resourceIDs, row.CachedVideoResourceID) {
			direct = append(direct, ResourceDirectReference{Kind: "抖音爆款库", ID: row.ID, Title: row.Title, ResourceID: row.CachedVideoResourceID})
		}
	}

	// 14. Marketing assets resource_id.
	var mktAssets []struct {
		CampaignID string
		ResourceID string
		Title      string
	}
	q = r.db.Table("marketing_assets").
		Select("marketing_assets.campaign_id, marketing_assets.resource_id, COALESCE(marketing_campaigns.title, '') AS title").
		Joins("LEFT JOIN marketing_campaigns ON marketing_campaigns.id = marketing_assets.campaign_id AND marketing_campaigns.user_id = marketing_assets.user_id").
		Where("marketing_assets.resource_id IN ?", resourceIDs)
	q = applyCommerceUserScope(q, "marketing_assets.user_id", userID)
	if err := q.Scan(&mktAssets).Error; err != nil {
		return nil, err
	}
	for _, row := range mktAssets {
		direct = append(direct, ResourceDirectReference{Kind: "营销排期素材", ID: row.CampaignID, Title: row.Title, ResourceID: row.ResourceID})
	}

	// 15. Marketing platform drafts cover_resource_id.
	var mktDrafts []model.MarketingPlatformDraft
	q = applyCommerceUserScope(r.db.Select("campaign_id", "title", "cover_resource_id"), "user_id", userID).
		Where("cover_resource_id IN ?", resourceIDs)
	if err := q.Find(&mktDrafts).Error; err != nil {
		return nil, err
	}
	for _, row := range mktDrafts {
		direct = append(direct, ResourceDirectReference{Kind: "营销排期封面", ID: row.CampaignID, Title: row.Title, ResourceID: row.CoverResourceID})
	}

	return direct, nil
}

func (r *Repository) commerceDocumentReferences(userID string, wanted map[string]struct{}, exclude ShopWorkSelfExclude) ([]ResourceDirectReference, []ResourceReferenceDocument, error) {
	var direct []ResourceDirectReference
	var docs []ResourceReferenceDocument

	// Video replication projects: product_resources_json (supports both []string and object JSON) + brief_json.
	var vrProjects []model.VideoReplicationProject
	q := applyCommerceUserScope(r.db.Select("id", "title", "product_resources_json", "brief_json"), "user_id", userID).
		Where("(product_resources_json IS NOT NULL AND product_resources_json <> '') OR (brief_json IS NOT NULL AND brief_json <> '')")
	if err := q.Find(&vrProjects).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range vrProjects {
		if raw := strings.TrimSpace(row.ProductResourcesJSON); raw != "" {
			if bareIDs, ok := parseJSONStringArray(raw); ok {
				for _, rid := range bareIDs {
					if _, exists := wanted[rid]; exists {
						direct = append(direct, ResourceDirectReference{Kind: "视频复刻项目", ID: row.ID, Title: row.Title, ResourceID: rid})
					}
				}
			} else {
				docs = append(docs, ResourceReferenceDocument{Kind: "视频复刻项目", ID: row.ID, Title: row.Title, PrimaryJSON: raw})
			}
		}
		if raw := strings.TrimSpace(row.BriefJSON); raw != "" {
			docs = append(docs, ResourceReferenceDocument{Kind: "视频复刻项目", ID: row.ID, Title: row.Title, PrimaryJSON: raw})
		}
	}

	// Video replication analysis results and voice metadata can carry resource IDs
	// produced by asynchronous providers.
	var vrAnalyses []model.VideoReplicationAnalysis
	q = applyCommerceUserScope(r.db.Select("id", "project_id", "result_json"), "user_id", userID).
		Where("result_json IS NOT NULL AND result_json <> ''")
	if err := q.Find(&vrAnalyses).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range vrAnalyses {
		docs = append(docs, ResourceReferenceDocument{Kind: "视频复刻分析结果", ID: row.ID, Title: row.ProjectID, PrimaryJSON: row.ResultJSON})
	}

	var vrVoices []model.VideoReplicationVoice
	q = applyCommerceUserScope(r.db.Select("id", "name", "metadata_json"), "user_id", userID).
		Where("metadata_json IS NOT NULL AND metadata_json <> ''")
	if err := q.Find(&vrVoices).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range vrVoices {
		docs = append(docs, ResourceReferenceDocument{Kind: "视频复刻音色", ID: row.ID, Title: row.Name, PrimaryJSON: row.MetadataJSON})
	}

	// Shop workflow submissions: snapshot_json.
	var wfSubs []model.ShopWorkflowSubmission
	q = r.db.Select("id", "title", "snapshot_json").Where("snapshot_json IS NOT NULL AND snapshot_json <> ''")
	if userID != "" {
		q = q.Where("user_id = ? OR status IN ?", userID, []string{model.ShopWorkflowStatusPending, model.ShopWorkflowStatusApproved})
	}
	if err := q.Find(&wfSubs).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range wfSubs {
		docs = append(docs, ResourceReferenceDocument{Kind: "电商工作流模板", ID: row.ID, Title: row.Title, PrimaryJSON: row.SnapshotJSON})
	}

	// Ecommerce executions: input_resources_json, params_json.
	var execs []model.EcommerceExecution
	q = applyCommerceUserScope(r.db.Select("id", "mode", "input_resources_json", "params_json"), "user_id", userID).
		Where("(input_resources_json IS NOT NULL AND input_resources_json <> '') OR (params_json IS NOT NULL AND params_json <> '')")
	if err := q.Find(&execs).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range execs {
		if exclude.SourceType == "shop_image" && exclude.ID == row.ID {
			continue
		}
		docs = append(docs, ResourceReferenceDocument{Kind: "电商生图", ID: row.ID, Title: row.Mode, PrimaryJSON: row.InputResourcesJSON, SecondaryJSON: row.ParamsJSON})
	}

	// Shop batch jobs: common_config_json.
	var batchJobs []model.ShopBatchJob
	q = applyCommerceUserScope(r.db.Select("id", "title", "common_config_json"), "user_id", userID).
		Where("common_config_json IS NOT NULL AND common_config_json <> ''")
	if err := q.Find(&batchJobs).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range batchJobs {
		if exclude.SourceType == "shop_batch" && exclude.ID == row.ID {
			continue
		}
		docs = append(docs, ResourceReferenceDocument{Kind: "批量生图任务", ID: row.ID, Title: row.Title, PrimaryJSON: row.CommonConfigJSON})
	}

	// Shop batch items: override_json.
	var batchItems []model.ShopBatchItem
	q = applyCommerceUserScope(r.db.Select("batch_id", "product_name", "override_json"), "user_id", userID).
		Where("override_json IS NOT NULL AND override_json <> ''")
	if err := q.Find(&batchItems).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range batchItems {
		if exclude.SourceType == "shop_batch" && exclude.ID == row.BatchID {
			continue
		}
		docs = append(docs, ResourceReferenceDocument{Kind: "批量生图", ID: row.BatchID, Title: row.ProductName, PrimaryJSON: row.OverrideJSON})
	}

	// Video replication runs: config_json.
	var vrRuns []model.VideoReplicationRun
	q = applyCommerceUserScope(r.db.Select("id", "project_id", "config_json"), "user_id", userID).
		Where("config_json IS NOT NULL AND config_json <> ''")
	if err := q.Find(&vrRuns).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range vrRuns {
		if exclude.SourceType == "video_replication" && exclude.ID == row.ID {
			continue
		}
		docs = append(docs, ResourceReferenceDocument{Kind: "视频复刻任务", ID: row.ID, Title: row.ProjectID, PrimaryJSON: row.ConfigJSON})
	}

	// Video replication segments: params_json.
	var vrSegs []model.VideoReplicationSegment
	q = applyCommerceUserScope(r.db.Select("run_id", "project_id", "params_json"), "user_id", userID).
		Where("params_json IS NOT NULL AND params_json <> ''")
	if err := q.Find(&vrSegs).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range vrSegs {
		if exclude.SourceType == "video_replication" && exclude.ID == row.RunID {
			continue
		}
		docs = append(docs, ResourceReferenceDocument{Kind: "视频复刻分镜", ID: row.RunID, Title: row.ProjectID, PrimaryJSON: row.ParamsJSON})
	}

	// Shop script projects: product_info_json, character_snapshot_json, shots_json.
	var scriptProjects []model.ShopScriptProject
	q = applyCommerceUserScope(r.db.Select("id", "title", "product_info_json", "selected_skills_json", "character_snapshot_json", "shots_json"), "user_id", userID).
		Where("(product_info_json IS NOT NULL AND product_info_json <> '') OR (selected_skills_json IS NOT NULL AND selected_skills_json <> '') OR (character_snapshot_json IS NOT NULL AND character_snapshot_json <> '') OR (shots_json IS NOT NULL AND shots_json <> '')")
	if err := q.Find(&scriptProjects).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range scriptProjects {
		if row.CharacterSnapshotJSON != "" || row.ShotsJSON != "" {
			docs = append(docs, ResourceReferenceDocument{Kind: "电商脚本", ID: row.ID, Title: row.Title, PrimaryJSON: row.CharacterSnapshotJSON, SecondaryJSON: row.ShotsJSON})
		}
		if row.ProductInfoJSON != "" {
			docs = append(docs, ResourceReferenceDocument{Kind: "电商脚本", ID: row.ID, Title: row.Title, PrimaryJSON: row.ProductInfoJSON})
		}
		if row.SelectedSkillsJSON != "" {
			docs = append(docs, ResourceReferenceDocument{Kind: "电商脚本技能", ID: row.ID, Title: row.Title, PrimaryJSON: row.SelectedSkillsJSON})
		}
	}

	var scriptCharacters []model.ShopScriptCharacter
	q = applyCommerceUserScope(r.db.Select("id", "name", "metadata_json"), "user_id", userID).
		Where("metadata_json IS NOT NULL AND metadata_json <> ''")
	if err := q.Find(&scriptCharacters).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range scriptCharacters {
		docs = append(docs, ResourceReferenceDocument{Kind: "电商脚本角色", ID: row.ID, Title: row.Name, PrimaryJSON: row.MetadataJSON})
	}

	// Shop clip projects: config_json.
	var clipProjects []model.ShopClipProject
	q = applyCommerceUserScope(r.db.Select("id", "title", "config_json"), "user_id", userID).
		Where("config_json IS NOT NULL AND config_json <> ''")
	if err := q.Find(&clipProjects).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range clipProjects {
		if exclude.SourceType == "shop_clip" && exclude.ID == row.ID {
			continue
		}
		docs = append(docs, ResourceReferenceDocument{Kind: "抖音成片配置", ID: row.ID, Title: row.Title, PrimaryJSON: row.ConfigJSON})
	}

	var clipResources []model.ShopClipResource
	q = applyCommerceUserScope(r.db.Select("id", "project_id", "params_json"), "user_id", userID).
		Where("params_json IS NOT NULL AND params_json <> ''")
	if err := q.Find(&clipResources).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range clipResources {
		if exclude.SourceType == "shop_clip" && exclude.ID == row.ProjectID {
			continue
		}
		docs = append(docs, ResourceReferenceDocument{Kind: "抖音成片素材参数", ID: row.ID, Title: row.ProjectID, PrimaryJSON: row.ParamsJSON})
	}

	// Shop clip attempts: config_snapshot_json.
	var clipAttempts []model.ShopClipAttempt
	q = applyCommerceUserScope(r.db.Select("project_id", "status", "config_snapshot_json"), "user_id", userID).
		Where("config_snapshot_json IS NOT NULL AND config_snapshot_json <> ''")
	if err := q.Find(&clipAttempts).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range clipAttempts {
		if exclude.SourceType == "shop_clip" && exclude.ID == row.ProjectID {
			continue
		}
		docs = append(docs, ResourceReferenceDocument{Kind: "抖音成片渲染", ID: row.ProjectID, Title: row.Status, PrimaryJSON: row.ConfigSnapshotJSON})
	}

	var campaigns []model.MarketingCampaign
	q = applyCommerceUserScope(r.db.Select("id", "title", "source_json"), "user_id", userID).
		Where("source_json IS NOT NULL AND source_json <> ''")
	if err := q.Find(&campaigns).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range campaigns {
		docs = append(docs, ResourceReferenceDocument{Kind: "营销活动来源", ID: row.ID, Title: row.Title, PrimaryJSON: row.SourceJSON})
	}

	var marketingAssets []model.MarketingAsset
	q = applyCommerceUserScope(r.db.Select("campaign_id", "metadata_json"), "user_id", userID).
		Where("metadata_json <> ''")
	if err := q.Find(&marketingAssets).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range marketingAssets {
		docs = append(docs, ResourceReferenceDocument{Kind: "营销排期素材", ID: row.CampaignID, PrimaryJSON: row.MetadataJSON})
	}

	var drafts []model.MarketingPlatformDraft
	q = applyCommerceUserScope(r.db.Select("campaign_id", "title", "extra_json"), "user_id", userID).
		Where("extra_json <> ''")
	if err := q.Find(&drafts).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range drafts {
		docs = append(docs, ResourceReferenceDocument{Kind: "营销平台草稿", ID: row.CampaignID, Title: row.Title, PrimaryJSON: row.ExtraJSON})
	}

	// Marketing publish schedules: payload_json.
	var schedules []model.PublishSchedule
	q = applyCommerceUserScope(r.db.Select("id", "platform_key", "payload_json"), "user_id", userID).
		Where("payload_json IS NOT NULL AND payload_json <> ''")
	if err := q.Find(&schedules).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range schedules {
		docs = append(docs, ResourceReferenceDocument{Kind: "营销排期", ID: row.ID, Title: row.PlatformKey, PrimaryJSON: row.PayloadJSON})
		for _, rid := range extractMarketingPayloadResourceIDs(row.PayloadJSON, wanted) {
			direct = append(direct, ResourceDirectReference{Kind: "营销排期", ID: row.ID, Title: row.PlatformKey, ResourceID: rid})
		}
	}

	// Marketing publish jobs: payload_json.
	var jobs []model.PublishJob
	q = applyCommerceUserScope(r.db.Select("id", "platform_key", "payload_json"), "user_id", userID).
		Where("payload_json IS NOT NULL AND payload_json <> ''")
	if err := q.Find(&jobs).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range jobs {
		docs = append(docs, ResourceReferenceDocument{Kind: "营销发布任务", ID: row.ID, Title: row.PlatformKey, PrimaryJSON: row.PayloadJSON})
		for _, rid := range extractMarketingPayloadResourceIDs(row.PayloadJSON, wanted) {
			direct = append(direct, ResourceDirectReference{Kind: "营销发布任务", ID: row.ID, Title: row.PlatformKey, ResourceID: rid})
		}
	}

	return direct, docs, nil
}

// CommerceProtectedResourceIDs returns resources that must NOT be physically purged
// even when purge=true:
//   - pending/approved shop_workflow_submissions covers and template snapshots (global)
//   - in-progress video replication runs/segments/projects/voices
//   - in-progress shop clip attempts/projects/resources
//   - pending/active marketing publish_jobs and publish_schedules (and linked campaign assets/covers)
//   - in-progress ecommerce executions and shop batch items
//   - global douyin_hot_items cached covers and videos
//
// Passing an empty userID scans across all users. The returned map maps resourceID -> reason.
func (r *Repository) CommerceProtectedResourceIDs(userID string, resourceIDs []string) (map[string]string, error) {
	protected := map[string]string{}
	normalized := normalizeCommerceResourceIDs(resourceIDs)
	if len(normalized) == 0 {
		return protected, nil
	}
	if !r.hasAnyCommerceTable() {
		return protected, nil
	}
	userID = strings.TrimSpace(userID)
	wanted := make(map[string]struct{}, len(normalized))
	for _, id := range normalized {
		wanted[id] = struct{}{}
	}
	record := func(id, reason string) {
		if id == "" {
			return
		}
		if _, ok := wanted[id]; !ok {
			return
		}
		if _, exists := protected[id]; !exists {
			protected[id] = reason
		}
	}

	// 1. Pending/approved shop workflow submissions (public/review-bound, always global).
	var wfSubs []model.ShopWorkflowSubmission
	if err := r.db.Select("id", "title", "status", "cover_resource_id", "snapshot_json").
		Where("status IN ?", []string{model.ShopWorkflowStatusPending, model.ShopWorkflowStatusApproved}).
		Find(&wfSubs).Error; err != nil {
		return nil, err
	}
	for _, sub := range wfSubs {
		statusLabel := "待审核"
		if sub.Status == model.ShopWorkflowStatusApproved {
			statusLabel = "已上架"
		}
		title := strings.TrimSpace(sub.Title)
		if title == "" {
			title = sub.ID
		}
		if sub.CoverResourceID != "" {
			record(sub.CoverResourceID, statusLabel+"电商工作流封面「"+title+"」")
		}
		if strings.TrimSpace(sub.SnapshotJSON) != "" {
			for rid := range assets.DocumentReferencedIDs(sub.SnapshotJSON, wanted) {
				record(rid, statusLabel+"电商工作流模板「"+title+"」")
			}
		}
	}

	activeVRStatuses := []string{
		model.VideoReplicationStatusPending,
		model.VideoReplicationStatusQueued,
		model.VideoReplicationStatusRunning,
	}
	activeClipStatuses := []string{
		model.ShopClipAttemptStatusQueued,
		model.ShopClipAttemptStatusRunning,
	}
	activePublishJobStatuses := []string{
		model.PublishJobStatusPending,
		model.PublishJobStatusClaimed,
		model.PublishJobStatusPublishing,
		model.PublishJobStatusAwaitingUserConfirm,
	}
	activeScheduleStatuses := []string{
		model.MarketingScheduleStatusScheduled,
		model.MarketingScheduleStatusWaitingDevice,
		model.MarketingScheduleStatusDispatched,
		model.MarketingScheduleStatusAwaitingUserConfirm,
	}
	activeExecStatuses := []string{
		model.EcommerceExecutionStatusPending,
		model.EcommerceExecutionStatusQueued,
		model.EcommerceExecutionStatusRunning,
	}

	// 2. Active video replication runs, projects, analyses, voices, and segments.
	var activeRuns []model.VideoReplicationRun
	if err := applyCommerceUserScope(r.db.Select("id", "project_id", "voice_id", "merged_resource_id", "comparison_resource_id", "config_json"), "user_id", userID).
		Where("status IN ?", activeVRStatuses).
		Find(&activeRuns).Error; err != nil {
		return nil, err
	}
	activeVRProjectIDs := map[string]struct{}{}
	activeVoiceIDs := map[string]struct{}{}
	activeVRRunIDs := map[string]struct{}{}
	for _, run := range activeRuns {
		// Switching the displayed version does not stop an older run from merging segments.
		activeVRRunIDs[run.ID] = struct{}{}
		if run.ProjectID != "" {
			activeVRProjectIDs[run.ProjectID] = struct{}{}
		}
		if run.VoiceID != "" {
			activeVoiceIDs[run.VoiceID] = struct{}{}
		}
		record(run.MergedResourceID, "进行中的视频复刻任务")
		record(run.ComparisonResourceID, "进行中的视频复刻任务")
		if strings.TrimSpace(run.ConfigJSON) != "" {
			for rid := range assets.DocumentReferencedIDs(run.ConfigJSON, wanted) {
				record(rid, "进行中的视频复刻任务")
			}
		}
	}

	var activeAnalyses []model.VideoReplicationAnalysis
	if err := applyCommerceUserScope(r.db.Select("project_id"), "user_id", userID).
		Where("status IN ?", activeVRStatuses).
		Find(&activeAnalyses).Error; err != nil {
		return nil, err
	}
	for _, a := range activeAnalyses {
		if a.ProjectID != "" {
			activeVRProjectIDs[a.ProjectID] = struct{}{}
		}
	}
	if len(activeVRProjectIDs) > 0 {
		var projects []model.VideoReplicationProject
		if err := applyCommerceUserScope(r.db.Select("id", "title", "source_resource_id", "product_resources_json", "brief_json"), "user_id", userID).
			Where("id IN ?", sortedKeySlice(activeVRProjectIDs)).
			Find(&projects).Error; err != nil {
			return nil, err
		}
		for _, proj := range projects {
			reason := "进行中的视频复刻项目"
			if title := strings.TrimSpace(proj.Title); title != "" {
				reason += "「" + title + "」"
			}
			record(proj.SourceResourceID, reason)
			if raw := strings.TrimSpace(proj.ProductResourcesJSON); raw != "" {
				if bareIDs, ok := parseJSONStringArray(raw); ok {
					for _, rid := range bareIDs {
						record(rid, reason)
					}
				} else {
					for rid := range assets.DocumentReferencedIDs(raw, wanted) {
						record(rid, reason)
					}
				}
			}
			if strings.TrimSpace(proj.BriefJSON) != "" {
				for rid := range assets.DocumentReferencedIDs(proj.BriefJSON, wanted) {
					record(rid, reason)
				}
			}
		}
	}
	if len(activeVoiceIDs) > 0 {
		var voices []model.VideoReplicationVoice
		if err := applyCommerceUserScope(r.db.Select("id", "name", "sample_resource_id"), "user_id", userID).
			Where("id IN ?", sortedKeySlice(activeVoiceIDs)).
			Find(&voices).Error; err != nil {
			return nil, err
		}
		for _, voice := range voices {
			reason := "进行中的视频复刻音色"
			if name := strings.TrimSpace(voice.Name); name != "" {
				reason += "「" + name + "」"
			}
			record(voice.SampleResourceID, reason)
		}
	}

	var activeSegs []model.VideoReplicationSegment
	activeSegQuery := applyCommerceUserScope(
		r.db.Select("run_id", "is_active", "status", "reference_resource_id", "padded_resource_id", "output_resource_id", "audio_resource_id", "params_json"),
		"user_id", userID,
	)
	if len(activeVRRunIDs) > 0 {
		activeSegQuery = activeSegQuery.Where("(status IN ? OR (run_id IN ? AND is_active = ? AND status = ?))", activeVRStatuses, sortedKeySlice(activeVRRunIDs), true, model.VideoReplicationStatusSucceeded)
	} else {
		activeSegQuery = activeSegQuery.Where("status IN ?", activeVRStatuses)
	}
	if err := activeSegQuery.Find(&activeSegs).Error; err != nil {
		return nil, err
	}
	for _, seg := range activeSegs {
		reason := "进行中的视频复刻分镜"
		if seg.Status == model.VideoReplicationStatusSucceeded && seg.IsActive {
			reason = "活跃视频复刻任务中的已完成分镜"
		}
		for _, rid := range []string{seg.ReferenceResourceID, seg.PaddedResourceID, seg.OutputResourceID, seg.AudioResourceID} {
			record(rid, reason)
		}
		if strings.TrimSpace(seg.ParamsJSON) != "" {
			for rid := range assets.DocumentReferencedIDs(seg.ParamsJSON, wanted) {
				record(rid, reason)
			}
		}
	}

	// 3. Active shop clip attempts, projects, and resources.
	var activeAttempts []model.ShopClipAttempt
	if err := applyCommerceUserScope(r.db.Select("project_id", "output_resource_id", "config_snapshot_json"), "user_id", userID).
		Where("status IN ?", activeClipStatuses).
		Find(&activeAttempts).Error; err != nil {
		return nil, err
	}
	activeClipProjectIDs := map[string]struct{}{}
	for _, att := range activeAttempts {
		if att.ProjectID != "" {
			activeClipProjectIDs[att.ProjectID] = struct{}{}
		}
		record(att.OutputResourceID, "进行中的抖音成片渲染任务")
		if strings.TrimSpace(att.ConfigSnapshotJSON) != "" {
			for rid := range assets.DocumentReferencedIDs(att.ConfigSnapshotJSON, wanted) {
				record(rid, "进行中的抖音成片渲染任务")
			}
		}
	}
	var activeClipProjects []model.ShopClipProject
	qClip := applyCommerceUserScope(r.db.Select("id", "title", "bgm_resource_id", "output_resource_id", "config_json"), "user_id", userID)
	if len(activeClipProjectIDs) > 0 {
		qClip = qClip.Where("status IN ? OR id IN ?", activeClipStatuses, sortedKeySlice(activeClipProjectIDs))
	} else {
		qClip = qClip.Where("status IN ?", activeClipStatuses)
	}
	if err := qClip.Find(&activeClipProjects).Error; err != nil {
		return nil, err
	}
	for _, proj := range activeClipProjects {
		activeClipProjectIDs[proj.ID] = struct{}{}
		reason := "进行中的抖音成片项目"
		if title := strings.TrimSpace(proj.Title); title != "" {
			reason += "「" + title + "」"
		}
		record(proj.BgmResourceID, reason)
		record(proj.OutputResourceID, reason)
		if strings.TrimSpace(proj.ConfigJSON) != "" {
			for rid := range assets.DocumentReferencedIDs(proj.ConfigJSON, wanted) {
				record(rid, reason)
			}
		}
	}
	if len(activeClipProjectIDs) > 0 {
		var clipRes []model.ShopClipResource
		if err := applyCommerceUserScope(r.db.Select("resource_id"), "user_id", userID).
			Where("project_id IN ?", sortedKeySlice(activeClipProjectIDs)).
			Find(&clipRes).Error; err != nil {
			return nil, err
		}
		for _, cr := range clipRes {
			record(cr.ResourceID, "进行中的抖音成片项目")
		}
	}

	// 4. Active/pending marketing publish jobs and schedules (plus linked campaign assets/covers).
	activeCampaignReasons := map[string]string{}
	activeDraftReasons := map[string]string{}

	var activeJobs []model.PublishJob
	if err := applyCommerceUserScope(r.db.Select("id", "campaign_id", "platform_key", "payload_json"), "user_id", userID).
		Where("status IN ?", activePublishJobStatuses).
		Find(&activeJobs).Error; err != nil {
		return nil, err
	}
	for _, job := range activeJobs {
		reason := "待发布或发布中的营销任务"
		if job.CampaignID != "" {
			if _, ok := activeCampaignReasons[job.CampaignID]; !ok {
				activeCampaignReasons[job.CampaignID] = reason
			}
		}
		if strings.TrimSpace(job.PayloadJSON) != "" {
			for rid := range assets.DocumentReferencedIDs(job.PayloadJSON, wanted) {
				record(rid, reason)
			}
			for _, rid := range extractMarketingPayloadResourceIDs(job.PayloadJSON, wanted) {
				record(rid, reason)
			}
		}
	}

	var activeSchedules []model.PublishSchedule
	if err := applyCommerceUserScope(r.db.Select("id", "campaign_id", "draft_id", "platform_key", "payload_json"), "user_id", userID).
		Where("status IN ?", activeScheduleStatuses).
		Find(&activeSchedules).Error; err != nil {
		return nil, err
	}
	for _, sched := range activeSchedules {
		reason := "待发布或发布中的营销排期"
		if sched.CampaignID != "" {
			if _, ok := activeCampaignReasons[sched.CampaignID]; !ok {
				activeCampaignReasons[sched.CampaignID] = reason
			}
		}
		if sched.DraftID != "" {
			if _, ok := activeDraftReasons[sched.DraftID]; !ok {
				activeDraftReasons[sched.DraftID] = reason
			}
		}
		if strings.TrimSpace(sched.PayloadJSON) != "" {
			for rid := range assets.DocumentReferencedIDs(sched.PayloadJSON, wanted) {
				record(rid, reason)
			}
			for _, rid := range extractMarketingPayloadResourceIDs(sched.PayloadJSON, wanted) {
				record(rid, reason)
			}
		}
	}
	if len(activeCampaignReasons) > 0 {
		campaignIDs := sortedReasonKeys(activeCampaignReasons)
		var mktAssets []model.MarketingAsset
		if err := applyCommerceUserScope(r.db.Select("campaign_id", "resource_id"), "user_id", userID).
			Where("campaign_id IN ?", campaignIDs).
			Find(&mktAssets).Error; err != nil {
			return nil, err
		}
		for _, a := range mktAssets {
			record(a.ResourceID, activeCampaignReasons[a.CampaignID])
		}
		var mktDrafts []model.MarketingPlatformDraft
		if err := applyCommerceUserScope(r.db.Select("campaign_id", "cover_resource_id"), "user_id", userID).
			Where("campaign_id IN ? AND cover_resource_id <> ''", campaignIDs).
			Find(&mktDrafts).Error; err != nil {
			return nil, err
		}
		for _, d := range mktDrafts {
			record(d.CoverResourceID, activeCampaignReasons[d.CampaignID])
		}
	}
	if len(activeDraftReasons) > 0 {
		draftIDs := sortedReasonKeys(activeDraftReasons)
		var mktDrafts []model.MarketingPlatformDraft
		if err := applyCommerceUserScope(r.db.Select("id", "cover_resource_id"), "user_id", userID).
			Where("id IN ? AND cover_resource_id <> ''", draftIDs).
			Find(&mktDrafts).Error; err != nil {
			return nil, err
		}
		for _, d := range mktDrafts {
			record(d.CoverResourceID, activeDraftReasons[d.ID])
		}
	}

	// 5. Active ecommerce executions and shop batch items.
	var activeExecs []model.EcommerceExecution
	if err := applyCommerceUserScope(r.db.Select("resource_id", "input_resources_json", "params_json"), "user_id", userID).
		Where("status IN ?", activeExecStatuses).
		Find(&activeExecs).Error; err != nil {
		return nil, err
	}
	for _, ex := range activeExecs {
		record(ex.ResourceID, "进行中的电商生图任务")
		if strings.TrimSpace(ex.InputResourcesJSON) != "" {
			for rid := range assets.DocumentReferencedIDs(ex.InputResourcesJSON, wanted) {
				record(rid, "进行中的电商生图任务")
			}
		}
		if strings.TrimSpace(ex.ParamsJSON) != "" {
			for rid := range assets.DocumentReferencedIDs(ex.ParamsJSON, wanted) {
				record(rid, "进行中的电商生图任务")
			}
		}
	}

	var activeBatchItems []model.ShopBatchItem
	if err := applyCommerceUserScope(r.db.Select("batch_id", "source_resource_id", "output_resource_id", "override_json"), "user_id", userID).
		Where("status IN ?", activeExecStatuses).
		Find(&activeBatchItems).Error; err != nil {
		return nil, err
	}
	activeBatchIDs := map[string]struct{}{}
	for _, item := range activeBatchItems {
		if item.BatchID != "" {
			activeBatchIDs[item.BatchID] = struct{}{}
		}
		record(item.SourceResourceID, "进行中的批量生图任务")
		record(item.OutputResourceID, "进行中的批量生图任务")
		if strings.TrimSpace(item.OverrideJSON) != "" {
			for rid := range assets.DocumentReferencedIDs(item.OverrideJSON, wanted) {
				record(rid, "进行中的批量生图任务")
			}
		}
	}

	// Protect shared inputs before dispatch and while any item outlives its job.
	jobQuery := applyCommerceUserScope(r.db.Select("id", "title", "common_config_json"), "user_id", userID)
	activeJobStatuses := []string{model.ShopBatchStatusPending, model.ShopBatchStatusRunning}
	if len(activeBatchIDs) > 0 {
		jobQuery = jobQuery.Where("(status IN ? OR id IN ?)", activeJobStatuses, sortedKeySlice(activeBatchIDs))
	} else {
		jobQuery = jobQuery.Where("status IN ?", activeJobStatuses)
	}
	var activeBatchJobs []model.ShopBatchJob
	if err := jobQuery.Find(&activeBatchJobs).Error; err != nil {
		return nil, err
	}
	for _, job := range activeBatchJobs {
		reason := "进行中的批量生图任务"
		if title := strings.TrimSpace(job.Title); title != "" {
			reason += "「" + title + "」"
		}
		for rid := range assets.DocumentReferencedIDs(job.CommonConfigJSON, wanted) {
			record(rid, reason)
		}
	}

	// 6. Global Douyin hot library cached media.
	for start := 0; start < len(normalized); start += commerceResourceChunkSize {
		end := min(start+commerceResourceChunkSize, len(normalized))
		chunk := normalized[start:end]
		var hotItems []model.DouyinHotItem
		if err := r.db.Select("id", "title", "cover_resource_id", "cached_video_resource_id").
			Where("cover_resource_id IN ? OR cached_video_resource_id IN ?", chunk, chunk).
			Find(&hotItems).Error; err != nil {
			return nil, err
		}
		for _, item := range hotItems {
			reason := "抖音爆款库"
			if title := strings.TrimSpace(item.Title); title != "" {
				reason += "「" + title + "」"
			}
			record(item.CoverResourceID, reason)
			record(item.CachedVideoResourceID, reason)
		}
	}

	return protected, nil
}

func (r *Repository) hasAnyCommerceTable() bool {
	return r.db.Migrator().HasTable(&model.EcommerceExecution{}) ||
		r.db.Migrator().HasTable(&model.VideoReplicationProject{}) ||
		r.db.Migrator().HasTable(&model.MarketingAsset{}) ||
		r.db.Migrator().HasTable(&model.ShopWorkflowSubmission{})
}

// extractMarketingPayloadResourceIDs extracts marketing-specific mediaResourceId/videoResourceId
// fields from publish job/schedule payloads without registering mediaResourceId globally
// (which collides with external Jimeng import metadata).
func extractMarketingPayloadResourceIDs(raw string, wanted map[string]struct{}) []string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
		return nil
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(trimmed), &payload); err != nil {
		return nil
	}
	var out []string
	var walk func(any)
	walk = func(node any) {
		switch typed := node.(type) {
		case map[string]any:
			for k, v := range typed {
				if k == "mediaResourceId" || k == "videoResourceId" {
					if s, ok := v.(string); ok {
						id := strings.TrimSpace(s)
						if _, match := wanted[id]; match {
							out = append(out, id)
						}
					}
					continue
				}
				walk(v)
			}
		case []any:
			for _, item := range typed {
				walk(item)
			}
		}
	}
	walk(payload)
	return out
}

func applyCommerceUserScope(query *gorm.DB, column, userID string) *gorm.DB {
	if userID != "" {
		return query.Where(column+" = ?", userID)
	}
	return query
}

func normalizeCommerceResourceIDs(resourceIDs []string) []string {
	if len(resourceIDs) == 0 {
		return nil
	}
	out := make([]string, 0, len(resourceIDs))
	seen := make(map[string]struct{}, len(resourceIDs))
	for _, raw := range resourceIDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func parseJSONStringArray(raw string) ([]string, bool) {
	raw = strings.TrimSpace(raw)
	if !strings.HasPrefix(raw, "[") {
		return nil, false
	}
	var out []string
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil, false
	}
	return out, true
}

func sortedKeySlice(values map[string]struct{}) []string {
	out := make([]string, 0, len(values))
	for k := range values {
		out = append(out, k)
	}
	slices.Sort(out)
	return out
}

func sortedReasonKeys(values map[string]string) []string {
	out := make([]string, 0, len(values))
	for k := range values {
		out = append(out, k)
	}
	slices.Sort(out)
	return out
}
