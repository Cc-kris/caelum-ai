package service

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

import "yingce/backend/internal/app"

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
