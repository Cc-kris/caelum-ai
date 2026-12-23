package handler

import (
	"net/http"

	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

// RegisterCaelumCommerceRoutes 注册 Caelum Commerce 扩展域的全部 HTTP 路由挂接点。
//
// 本文件作为单一聚合入口，使 api.go 仅保留一行薄钩子调用；后续 Phase 3~5
// 新增的 8 组业务域路由均在此处按顺序挂载。
func RegisterCaelumCommerceRoutes(api *gin.RouterGroup, svc *service.Service) {
	// 1. 管理员局部更新电商功能开关（保持其他原生开关不变）
	api.PATCH("/admin/settings/features/commerce", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if _, err := svc.AdminFeatureAvailability(user); err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16<<10)
		var patch service.CommerceFeatureAvailabilityPatch
		if err := c.ShouldBindJSON(&patch); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		setting, err := svc.PatchCommerceFeatureAvailability(user, patch)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"features": setting})
	})

	api.GET("/admin/ecommerce/agent-readiness", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		readiness, err := svc.CommerceAgentReadiness(user)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, readiness)
	})

	// 2. Phase 3~5 业务域路由挂接：
	//    - 组 1：电商工作台与批量调度（/shop/*）
	registerShopCommerceRoutes(api, svc)
	RegisterShopBatchRoutes(api, svc)
	//    - 组 2：店铺工作流（/shop/workflows/*、/admin/shop/workflows/*）
	RegisterShopWorkflowRoutes(api, svc)
	//    - 组 3：视频复刻（/video-replication/*）与后台视频 Agent 配置（/admin/video-agent/*）
	RegisterVideoReplicationRoutes(api, svc)
	//    - 组 4：电商剧本与角色（/shop/script/*）
	RegisterShopScriptRoutes(api, svc)
	//    - 组 5：电商作品库、活跃作业与抖音直发成片（/shop/works/*, /shop/active-jobs, /shop/clips/*）
	RegisterShopWorksRoutes(api, svc)
	RegisterShopClipRoutes(api, svc)
	//    - 组 6：抖音热点中心（/douyin/*）
	//    - 组 7：营销工作台与设备分发（/marketing/*, /marketing/device/*）
	//    - 组 8：管理端电商/抖音/营销扩展配置（/admin/shop/*, /admin/douyin/*, /admin/marketing/*）
	RegisterDouyinRoutes(api, svc)
	RegisterMarketingRoutes(api, svc)
	RegisterMarketingDeviceRoutes(api, svc)
}
