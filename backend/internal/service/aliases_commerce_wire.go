package service

import "yingce/backend/internal/app"

// 本文件是 Caelum Commerce 扩展域在 service 包层的统一别名聚合入口。
//
// CE-014 已在原生文件中完成以下导出（此处不重复声明，避免符号冲突）：
//   - aliases_consts.go: FeatureVideoReplication、FeatureShopWorkflows、
//     FeatureShopClip、FeatureDouyinHot、FeatureMarketingWorkbench
//   - aliases_types.go: CommerceFeatureAvailabilityPatch
//   - *Service（aliases_types.go 中 type Service = app.Service）自动继承
//     PatchCommerceFeatureAvailability、StartCommerceWorkers、
//     BeginCommerceDrain、DrainCommerceWorkers 等方法。
//
// Phase 3~5 新增的电商工作流、视频复刻、剧本、成片、抖音热点与营销工作台
// 请求/响应类型、常量与包级函数统一在本文件追加再导出，避免继续修改
// 原生 aliases_consts.go 与 aliases_types.go。

// CE-020: 电商画布工作流（120 套官方清单、克隆与用户投稿审核）
const (
	ShopWorkflowSourceOfficial      = app.ShopWorkflowSourceOfficial
	ShopWorkflowSourceSubmission    = app.ShopWorkflowSourceSubmission
	ShopWorkflowSubmissionPrefix    = app.ShopWorkflowSubmissionPrefix
	ShopWorkflowReviewActionApprove = app.ShopWorkflowReviewActionApprove
	ShopWorkflowReviewActionReject  = app.ShopWorkflowReviewActionReject
	ShopWorkflowReviewActionOffline = app.ShopWorkflowReviewActionOffline
)

type (
	ShopWorkflowListFilter        = app.ShopWorkflowListFilter
	ShopWorkflowItem              = app.ShopWorkflowItem
	ShopWorkflowCategoryFacet     = app.ShopWorkflowCategoryFacet
	ShopWorkflowListResult        = app.ShopWorkflowListResult
	ShopWorkflowCloneResult       = app.ShopWorkflowCloneResult
	ShopWorkflowSubmitInput       = app.ShopWorkflowSubmitInput
	AdminShopWorkflowCatalogPatch = app.AdminShopWorkflowCatalogPatch
	AdminShopWorkflowReviewInput  = app.AdminShopWorkflowReviewInput
	AdminShopWorkflowOverview     = app.AdminShopWorkflowOverview
)

// CE-033: 批量生图请求/响应类型与常量
const (
	ShopBatchMaxItems          = app.ShopBatchMaxItems
	ShopBatchMaxRunningPerUser = app.ShopBatchMaxRunningPerUser
)

type (
	ShopBatchCommonConfig  = app.ShopBatchCommonConfig
	ShopBatchItemInput     = app.ShopBatchItemInput
	CreateShopBatchRequest = app.CreateShopBatchRequest
	CreateShopBatchResult  = app.CreateShopBatchResult
	ShopBatchDetailResult  = app.ShopBatchDetailResult
	ShopBatchListResult    = app.ShopBatchListResult
	ShopBatchDownloadEntry = app.ShopBatchDownloadEntry
)

// CE-032: 商业报价、商业生图 5 模式、详情页调研/规划/重绘/长图导出、封面工作室
type (
	CommerceQuoteRequest          = app.CommerceQuoteRequest
	CommerceQuoteResult           = app.CommerceQuoteResult
	ShopImageTaskRequest          = app.ShopImageTaskRequest
	ShopImageTaskResult           = app.ShopImageTaskResult
	ShopImageRecordPage           = app.ShopImageRecordPage
	ShopDetailResearchRequest     = app.ShopDetailResearchRequest
	ShopDetailResearchResult      = app.ShopDetailResearchResult
	ShopDetailPlanRequest         = app.ShopDetailPlanRequest
	ShopDetailPlanResult          = app.ShopDetailPlanResult
	ShopDetailGenerateRequest     = app.ShopDetailGenerateRequest
	ShopDetailGenerateResult      = app.ShopDetailGenerateResult
	ShopDetailExecutionListResult = app.ShopDetailExecutionListResult
	CommerceWebSearchStatus       = app.CommerceWebSearchStatus
	CommerceReadinessComponent    = app.CommerceReadinessComponent
	CommerceAgentReadiness        = app.CommerceAgentReadiness
	ShopDetailRegenerateRequest   = app.ShopDetailRegenerateRequest
	ShopDetailRegenerateResult    = app.ShopDetailRegenerateResult
	ShopDetailLongImageRequest    = app.ShopDetailLongImageRequest
	ShopCoverSafeArea             = app.ShopCoverSafeArea
	ShopCoverLayerPreset          = app.ShopCoverLayerPreset
	ShopCoverTemplate             = app.ShopCoverTemplate
	ShopCoverTemplatesResponse    = app.ShopCoverTemplatesResponse
	ShopCoverDraftRequest         = app.ShopCoverDraftRequest
	ShopCoverDraftPage            = app.ShopCoverDraftPage
)

// CE-023: 抖音爆款视频中心
const (
	ReasonDouyinMediaExpired = app.ReasonDouyinMediaExpired
)

type (
	DouyinHotListFilter          = app.DouyinHotListFilter
	DouyinHotItemView            = app.DouyinHotItemView
	DouyinHotListResult          = app.DouyinHotListResult
	DouyinBookmarkResult         = app.DouyinBookmarkResult
	DouyinSyncConfigInput        = app.DouyinSyncConfigInput
	DouyinAdminConfigUpdateInput = app.DouyinAdminConfigUpdateInput
	DouyinAdminConfigView        = app.DouyinAdminConfigView
	DouyinSyncRequest            = app.DouyinSyncRequest
	DouyinSyncResult             = app.DouyinSyncResult
	DouyinSyncRunListResult      = app.DouyinSyncRunListResult
	DouyinBlockItemInput         = app.DouyinBlockItemInput
	DouyinMediaStream            = app.DouyinMediaStream
)

// CE-043: 电商带货剧本（33 技能 + 16 导演法、角色音色与分镜工程持久化）
const (
	CommerceVideoKnowledgeOverridesKey = app.CommerceVideoKnowledgeOverridesKey
	ShopScriptModeGenerate             = app.ShopScriptModeGenerate
	ShopScriptModePolishShot           = app.ShopScriptModePolishShot
	ShopScriptStatusDraft              = app.ShopScriptStatusDraft
	ShopScriptStatusGenerated          = app.ShopScriptStatusGenerated
)

type (
	ShopScriptSkill              = app.ShopScriptSkill
	ShopScriptDirectorMethod     = app.ShopScriptDirectorMethod
	ShopScriptFormatSummary      = app.ShopScriptFormatSummary
	ShopScriptCatalog            = app.ShopScriptCatalog
	ShopScriptKnowledgeOverrides = app.ShopScriptKnowledgeOverrides
	ShopScriptKnowledgeOverride  = app.ShopScriptKnowledgeOverride
	ShopScriptCharacterInput     = app.ShopScriptCharacterInput
	ShopScriptCharacterSnapshot  = app.ShopScriptCharacterSnapshot
	ShopScriptProductInfo        = app.ShopScriptProductInfo
	ShopScriptShot               = app.ShopScriptShot
	ShopScriptProjectInput       = app.ShopScriptProjectInput
	ShopScriptProjectListResult  = app.ShopScriptProjectListResult
	ShopScriptTokenUsage         = app.ShopScriptTokenUsage
	ShopScriptGenerateRequest    = app.ShopScriptGenerateRequest
	ShopScriptGenerateResult     = app.ShopScriptGenerateResult
	ShopScriptStreamEvent        = app.ShopScriptStreamEvent
)

// CE-025: 多平台营销发布工作台
const (
	MarketingSettingScopeGlobal = app.MarketingSettingScopeGlobal
)

type (
	MarketingPlatformRules         = app.MarketingPlatformRules
	MarketingAssetInput            = app.MarketingAssetInput
	MarketingCampaignInput         = app.MarketingCampaignInput
	MarketingCampaignDetail        = app.MarketingCampaignDetail
	MarketingCampaignListResult    = app.MarketingCampaignListResult
	MarketingDraftInput            = app.MarketingDraftInput
	MarketingAdaptRequest          = app.MarketingAdaptRequest
	MarketingAdaptResult           = app.MarketingAdaptResult
	PublishScheduleCreateInput     = app.PublishScheduleCreateInput
	PublishScheduleUpdateInput     = app.PublishScheduleUpdateInput
	PublishScheduleListResult      = app.PublishScheduleListResult
	PublishScheduleJobsResult      = app.PublishScheduleJobsResult
	PublishJobRetryInput           = app.PublishJobRetryInput
	PublishJobRetryResult          = app.PublishJobRetryResult
	AdminMarketingPlatformPatch    = app.AdminMarketingPlatformPatch
	AdminMarketingSettingsView     = app.AdminMarketingSettingsView
	AdminMarketingSettingsInput    = app.AdminMarketingSettingsInput
	AdminMarketingDeviceListResult = app.AdminMarketingDeviceListResult
	MarketingScheduleTickStats     = app.MarketingScheduleTickStats
)

// CE-042: 视频 1:1 复刻核心与后台配置
const (
	VideoReplicationMaxDurationMs      = app.VideoReplicationMaxDurationMs
	VideoReplicationMaxSizeBytes       = app.VideoReplicationMaxSizeBytes
	VideoReplicationMinSegments        = app.VideoReplicationMinSegments
	VideoReplicationMaxSegments        = app.VideoReplicationMaxSegments
	VideoReplicationVoiceMinDurationMs = app.VideoReplicationVoiceMinDurationMs
	VideoReplicationVoiceMaxDurationMs = app.VideoReplicationVoiceMaxDurationMs
	VideoReplicationVoiceMaxSizeBytes  = app.VideoReplicationVoiceMaxSizeBytes
)

type (
	VideoReplicationParseLinkRequest     = app.VideoReplicationParseLinkRequest
	VideoReplicationParseLinkResult      = app.VideoReplicationParseLinkResult
	CreateVideoReplicationProjectRequest = app.CreateVideoReplicationProjectRequest
	UpdateVideoReplicationProjectRequest = app.UpdateVideoReplicationProjectRequest
	VideoReplicationProjectListResult    = app.VideoReplicationProjectListResult
	VideoReplicationProjectDetail        = app.VideoReplicationProjectDetail
	StartVideoReplicationAnalysisRequest = app.StartVideoReplicationAnalysisRequest
	OCRVideoReplicationPackageRequest    = app.OCRVideoReplicationPackageRequest
	VideoReplicationOCRResult            = app.VideoReplicationOCRResult
	VideoReplicationSegmentInput         = app.VideoReplicationSegmentInput
	VideoReplicationRunQuoteRequest      = app.VideoReplicationRunQuoteRequest
	CreateVideoReplicationRunRequest     = app.CreateVideoReplicationRunRequest
	RegenerateSegmentRequest             = app.RegenerateSegmentRequest
	ActivateSegmentRequest               = app.ActivateSegmentRequest
	MergeVideoReplicationRunRequest      = app.MergeVideoReplicationRunRequest
	VideoReplicationRunDetail            = app.VideoReplicationRunDetail
	VideoReplicationCancelResult         = app.VideoReplicationCancelResult
	CreateVideoReplicationVoiceRequest   = app.CreateVideoReplicationVoiceRequest
	VideoAgentSettings                   = app.VideoAgentSettings
	VideoKnowledgeItem                   = app.VideoKnowledgeItem
	VideoKnowledgeOverride               = app.VideoKnowledgeOverride
	VideoKnowledgePatchInput             = app.VideoKnowledgePatchInput
	VideoAgentOverview                   = app.VideoAgentOverview
	VideoAgentTasksResult                = app.VideoAgentTasksResult
)

// CE-026: 浏览器扩展设备配对与发布作业执行 API
const (
	MaxActiveDevicesPerUser = app.MaxActiveDevicesPerUser
	PairingCodeTTL          = app.PairingCodeTTL
	DeviceTokenTTL          = app.DeviceTokenTTL
)

type (
	MarketingPairingCodeResult      = app.MarketingPairingCodeResult
	MarketingDevicePairRequest      = app.MarketingDevicePairRequest
	MarketingDevicePairResult       = app.MarketingDevicePairResult
	MarketingDeviceJobView          = app.MarketingDeviceJobView
	MarketingDevicePollResult       = app.MarketingDevicePollResult
	MarketingDeviceJobClaimResult   = app.MarketingDeviceJobClaimResult
	MarketingDeviceJobAckRequest    = app.MarketingDeviceJobAckRequest
	MarketingDeviceJobAckResult     = app.MarketingDeviceJobAckResult
	MarketingDeviceJobReportLog     = app.MarketingDeviceJobReportLog
	MarketingDeviceJobReportRequest = app.MarketingDeviceJobReportRequest
	MarketingDeviceJobReportResult  = app.MarketingDeviceJobReportResult
)

// CE-044: 统一电商作品库聚合、顶栏活跃作业与抖音直发成片包装
const (
	ReasonWhisperNotConfigured     = app.ReasonWhisperNotConfigured
	ReasonWhisperUpstreamError     = app.ReasonWhisperUpstreamError
	ShopWorkSourceEcommerce        = app.ShopWorkSourceEcommerce
	ShopWorkSourceImage            = app.ShopWorkSourceImage
	ShopWorkSourceDetail           = app.ShopWorkSourceDetail
	ShopWorkSourceBatch            = app.ShopWorkSourceBatch
	ShopWorkSourceCover            = app.ShopWorkSourceCover
	ShopWorkSourceVideoReplication = app.ShopWorkSourceVideoReplication
	ShopWorkSourceClip             = app.ShopWorkSourceClip
)

type (
	ShopWorksFilter           = app.ShopWorksFilter
	ShopWorkItem              = app.ShopWorkItem
	ShopWorksPage             = app.ShopWorksPage
	SaveWorksToAssetsRequest  = app.SaveWorksToAssetsRequest
	SaveWorksToAssetsItem     = app.SaveWorksToAssetsItem
	SaveWorksToAssetsResult   = app.SaveWorksToAssetsResult
	ShopActiveTaskItem        = app.ShopActiveTaskItem
	ShopActiveJobItem         = app.ShopActiveJobItem
	ShopActiveJobsResult      = app.ShopActiveJobsResult
	ShopClipResourceInput     = app.ShopClipResourceInput
	ShopClipProjectInput      = app.ShopClipProjectInput
	ShopClipProjectDetail     = app.ShopClipProjectDetail
	ShopClipProjectListResult = app.ShopClipProjectListResult
	ShopClipTranscribeRequest = app.ShopClipTranscribeRequest
	ShopClipTranscribeResult  = app.ShopClipTranscribeResult
	ShopClipRenderConfig      = app.ShopClipRenderConfig
)
