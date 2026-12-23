package handler

import (
	"errors"
	"net/http"
	"strings"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

func RegisterShopWorkflowRoutes(api *gin.RouterGroup, svc *service.Service) {
	// 前台工作流广场路由统一受 FeatureShopWorkflows 开关门禁保护。
	shop := api.Group("/shop/workflows", RequireFeature(svc, service.FeatureShopWorkflows))
	shop.GET("", func(c *gin.Context) {
		page, pageSize, err := parsePaginationQuery(c, 24)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		result, err := svc.ListShopWorkflows(service.ShopWorkflowListFilter{
			Category: strings.TrimSpace(c.Query("category")),
			Query:    strings.TrimSpace(c.Query("q")),
			Page:     page,
			PageSize: pageSize,
		})
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	shop.POST("/:key/clone", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := svc.CloneShopWorkflow(user, c.Param("key"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	shop.POST("/submissions", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.ShopWorkflowSubmitInput
		if err := decodeAgentJSON(c, &input, 64<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("投稿请求格式无效"))
			return
		}
		row, err := svc.SubmitShopWorkflow(user, input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, row)
	})

	shop.GET("/my-submissions", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		rows, err := svc.MyShopWorkflowSubmissions(user)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, gin.H{"items": rows})
	})

	shop.GET("/submissions/:id/cover", func(c *gin.Context) {
		if c.Query("access") == "1" {
			fail(c, http.StatusBadRequest, errors.New("工作流封面仅支持图片流读取"))
			return
		}
		var actor *model.User
		if user, err := svc.CurrentUser(sessionCookie(c)); err == nil {
			actor = user
		}
		variant := assets.ResourceVariant(strings.TrimSpace(c.Query("variant")))
		if variant == "" {
			variant = assets.VariantOriginal
		}
		if variant != assets.VariantOriginal && variant != assets.VariantThumbnail {
			fail(c, http.StatusBadRequest, errors.New("封面变体无效"))
			return
		}
		delivery, err := svc.PrepareShopWorkflowSubmissionCover(actor, c.Param("id"), variant, c.GetHeader("Range"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		serveResourceDelivery(c, delivery, "private, no-store", "inline")
	})

	shop.GET("/submissions/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		row, err := svc.GetShopWorkflowSubmission(user, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, row)
	})

	// 后台管理路由：鉴权 + 管理员校验。
	admin := api.Group("/admin/shop/workflows")
	admin.GET("", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		overview, err := svc.AdminListShopWorkflows(user)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, overview)
	})

	admin.PATCH("/catalog/:key", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var patch service.AdminShopWorkflowCatalogPatch
		if err := decodeAgentJSON(c, &patch, 16<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("模板配置请求格式无效"))
			return
		}
		item, err := svc.AdminUpdateShopWorkflowCatalog(user, c.Param("key"), patch)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, item)
	})

	admin.POST("/submissions/:id/review", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.AdminShopWorkflowReviewInput
		if err := decodeAgentJSON(c, &input, 16<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("审核请求格式无效"))
			return
		}
		row, err := svc.AdminReviewShopWorkflowSubmission(user, c.Param("id"), input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, row)
	})
}
