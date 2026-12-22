package handler

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"yingce/backend/internal/service"
)

// RegisterShopClipRoutes mounts the Douyin direct-publish packaging routes (CE-044).
// Writes, transcription, and render triggers are gated by FeatureShopClip;
// read and cancel routes check currentUser and ownership only.
func RegisterShopClipRoutes(api *gin.RouterGroup, svc *service.Service) {
	read := api.Group("/shop/clips")
	write := api.Group("/shop/clips", RequireFeature(svc, service.FeatureShopClip))

	read.GET("", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
		pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "20"))
		result, err := svc.ListShopClipProjects(user.ID, page, pageSize)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, result)
	})

	read.GET("/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		detail, err := svc.GetShopClipProject(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, detail)
	})

	write.POST("", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
		var input service.ShopClipProjectInput
		if err := c.ShouldBindJSON(&input); err != nil {
			failService(c, service.BadAuthRequest("成片工程参数无效"))
			return
		}
		detail, err := svc.CreateShopClipProject(user.ID, input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, detail)
	})

	write.PUT("/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
		var input service.ShopClipProjectInput
		if err := c.ShouldBindJSON(&input); err != nil {
			failService(c, service.BadAuthRequest("成片工程参数无效"))
			return
		}
		detail, err := svc.UpdateShopClipProject(user.ID, c.Param("id"), input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, detail)
	})

	write.DELETE("/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteShopClipProject(user.ID, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"deleted": true})
	})

	write.POST("/:id/transcribe", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
		var req service.ShopClipTranscribeRequest
		if c.Request.ContentLength > 0 {
			if err := c.ShouldBindJSON(&req); err != nil {
				failService(c, service.BadAuthRequest("字幕转写参数无效"))
				return
			}
		}
		result, err := svc.TranscribeShopClip(c.Request.Context(), user.ID, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	write.POST("/:id/render", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
		var req service.ShopClipRenderConfig
		if c.Request.ContentLength > 0 {
			if err := c.ShouldBindJSON(&req); err != nil {
				failService(c, service.BadAuthRequest("成片渲染参数无效"))
				return
			}
		}
		attempt, err := svc.RenderShopClip(user.ID, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, attempt)
	})

	read.GET("/:id/attempts/:attemptId", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		attempt, err := svc.GetShopClipAttempt(user.ID, c.Param("id"), c.Param("attemptId"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, attempt)
	})

	read.POST("/:id/attempts/:attemptId/cancel", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		attempt, err := svc.CancelShopClipAttempt(user.ID, c.Param("id"), c.Param("attemptId"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, attempt)
	})
}
