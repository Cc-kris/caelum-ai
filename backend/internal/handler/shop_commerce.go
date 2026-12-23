package handler

import (
	"bytes"
	"mime"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"yingce/backend/internal/service"
)

func registerShopCommerceRoutes(api *gin.RouterGroup, svc *service.Service) {
	// 统一报价（只读、已豁免只读存储守卫）
	api.POST("/shop/quote", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
		var req service.CommerceQuoteRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, service.BadAuthRequest("报价请求参数无效"))
			return
		}
		result, err := svc.QuoteShopCommerce(user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	// 商业生图 5 模式任务创建与记录
	api.POST("/shop/image/tasks", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 128<<10)
		var req service.ShopImageTaskRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, service.BadAuthRequest("生图任务参数无效"))
			return
		}
		result, err := svc.CreateShopImageTasks(user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	api.GET("/shop/image/records", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
		pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "24"))
		result, err := svc.ShopImageRecords(user.ID, c.Query("mode"), page, pageSize)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, result)
	})

	// 详情页：联网调研（无 Key 自动降级）、5~15 屏规划、批量生成、单屏重绘、无缝长图导出
	api.POST("/shop/detail/research", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 128<<10)
		var req service.ShopDetailResearchRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, service.BadAuthRequest("卖点调研参数无效"))
			return
		}
		result, err := svc.ResearchShopDetail(c.Request.Context(), user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	api.POST("/shop/detail/plan", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
		var req service.ShopDetailPlanRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, service.BadAuthRequest("详情页规划参数无效"))
			return
		}
		result, err := svc.PlanShopDetail(user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	api.GET("/shop/detail/projects/:id/executions", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := svc.ListShopDetailExecutions(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, result)
	})

	api.POST("/shop/detail/projects/:id/generate", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
		var req service.ShopDetailGenerateRequest
		if c.Request.ContentLength > 0 {
			if err := c.ShouldBindJSON(&req); err != nil {
				failService(c, service.BadAuthRequest("详情页生成参数无效"))
				return
			}
		}
		result, err := svc.GenerateShopDetailProject(user.ID, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	api.POST("/shop/detail/pages/:pageId/regenerate", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
		var req service.ShopDetailRegenerateRequest
		if c.Request.ContentLength > 0 {
			if err := c.ShouldBindJSON(&req); err != nil {
				failService(c, service.BadAuthRequest("单屏重绘参数无效"))
				return
			}
		}
		result, err := svc.RegenerateShopDetailPage(user.ID, c.Param("pageId"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	api.POST("/shop/detail/export/long-image", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
		var req service.ShopDetailLongImageRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, service.BadAuthRequest("长图导出参数无效"))
			return
		}
		var buf bytes.Buffer
		contentType, filename, width, height, err := svc.ExportDetailLongImage(c.Request.Context(), user.ID, req, &buf)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Content-Type", contentType)
		c.Header("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
		c.Header("Cache-Control", "private, no-store")
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("X-Stitched-Width", strconv.Itoa(width))
		c.Header("X-Stitched-Height", strconv.Itoa(height))
		c.Data(http.StatusOK, contentType, buf.Bytes())
	})

	// 封面工作室：内置安全区与模板 + 草稿 CRUD
	api.GET("/shop/covers/templates", func(c *gin.Context) {
		if _, err := currentUser(c, svc); err != nil {
			failService(c, err)
			return
		}
		ok(c, svc.ShopCoverTemplates())
	})

	api.GET("/shop/covers/drafts", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
		pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "24"))
		result, err := svc.ListShopCoverDrafts(user.ID, page, pageSize)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, result)
	})

	api.GET("/shop/covers/drafts/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		draft, err := svc.GetShopCoverDraft(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, draft)
	})

	api.POST("/shop/covers/drafts", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 512<<10)
		var req service.ShopCoverDraftRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, service.BadAuthRequest("封面草稿参数无效"))
			return
		}
		draft, err := svc.CreateShopCoverDraft(user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, draft)
	})

	api.PUT("/shop/covers/drafts/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 512<<10)
		var req service.ShopCoverDraftRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, service.BadAuthRequest("封面草稿参数无效"))
			return
		}
		draft, err := svc.UpdateShopCoverDraft(user.ID, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, draft)
	})

	api.DELETE("/shop/covers/drafts/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteShopCoverDraft(user.ID, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"deleted": true})
	})
}
