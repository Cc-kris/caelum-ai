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

// CE-033 批量生图请求/响应类型与常量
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
