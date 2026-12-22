package handler

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"yingce/backend/internal/service"
)

// RegisterShopWorksRoutes mounts the unified commerce works library and topbar
// active jobs endpoints (CE-044). All routes require an authenticated user and
// enforce ownership inside the service layer.
func RegisterShopWorksRoutes(api *gin.RouterGroup, svc *service.Service) {
	api.GET("/shop/works", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
		pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "24"))
		limit, _ := strconv.Atoi(c.DefaultQuery("limit", "0"))
		result, err := svc.ListShopWorks(user.ID, service.ShopWorksFilter{
			Type:     c.Query("type"),
			Query:    c.Query("q"),
			Page:     page,
			PageSize: pageSize,
			Limit:    limit,
		})
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, result)
	})

	api.DELETE("/shop/works/:sourceType/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteShopWork(user.ID, c.Param("sourceType"), c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"deleted": true})
	})

	api.POST("/shop/works/save-to-assets", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
		var req service.SaveWorksToAssetsRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, service.BadAuthRequest("转存资产库参数无效"))
			return
		}
		result, err := svc.SaveShopWorksToAssets(user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	api.GET("/shop/active-jobs", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := svc.ShopActiveJobs(user.ID)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, result)
	})
}
