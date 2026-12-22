package handler

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

// RegisterDouyinRoutes registers user and admin routes for the Douyin Hot Center (CE-023).
func RegisterDouyinRoutes(api *gin.RouterGroup, svc *service.Service) {
	// 前台路由统一受登录态与 FeatureDouyinHot 功能开关门禁保护。
	douyin := api.Group("/douyin", RequireFeature(svc, service.FeatureDouyinHot))

	douyin.GET("/hot", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, pageSize, err := parsePaginationQuery(c, 20)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		result, err := svc.ListDouyinHotItems(user.ID, service.DouyinHotListFilter{
			Category: strings.TrimSpace(c.Query("category")),
			Period:   strings.TrimSpace(c.Query("period")),
			Sort:     strings.TrimSpace(c.Query("sort")),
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

	douyin.GET("/hot/:id/analysis", func(c *gin.Context) {
		analysis, err := svc.GetDouyinHotAnalysis(c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, analysis)
	})

	douyin.GET("/hot/:id/media", func(c *gin.Context) {
		stream, err := svc.OpenDouyinHotMedia(c.Request.Context(), c.Param("id"), c.GetHeader("Range"))
		if err != nil {
			failService(c, err)
			return
		}
		defer stream.Close()
		writeDouyinMediaStream(c, stream)
	})

	douyin.POST("/hot/:id/bookmark", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := svc.ToggleDouyinBookmark(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	// 后台管理路由：登录态 + 管理员角色校验（由 service.RequireAdmin 强校验）。
	admin := api.Group("/admin/douyin")

	admin.GET("/config", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		view, err := svc.AdminGetDouyinConfig(user)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, view)
	})

	admin.PUT("/config", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.DouyinAdminConfigUpdateInput
		if err := decodeAgentJSON(c, &input, 64<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("同步配置请求格式无效"))
			return
		}
		view, err := svc.AdminUpdateDouyinConfig(user, input)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, view)
	})

	admin.POST("/sync", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.DouyinSyncRequest
		if c.Request.ContentLength > 0 {
			if err := decodeAgentJSON(c, &req, 16<<10); err != nil {
				fail(c, http.StatusBadRequest, errors.New("同步请求格式无效"))
				return
			}
		}
		result, err := svc.AdminTriggerDouyinSync(c.Request.Context(), user, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	admin.GET("/runs", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, pageSize, err := parsePaginationQuery(c, 20)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		result, err := svc.AdminListDouyinSyncRuns(user, page, pageSize)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, result)
	})

	admin.PATCH("/items/:id/block", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.DouyinBlockItemInput
		if err := decodeAgentJSON(c, &input, 4<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("屏蔽请求格式无效"))
			return
		}
		item, err := svc.AdminSetDouyinItemBlocked(user, c.Param("id"), input.Blocked)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, item)
	})
}

func writeDouyinMediaStream(c *gin.Context, stream *service.DouyinMediaStream) {
	c.Header("Cache-Control", "private, max-age=300")
	c.Header("X-Content-Type-Options", "nosniff")

	if stream.LocalFile != nil && stream.LocalResource != nil {
		mimeType := strings.TrimSpace(stream.LocalResource.MimeType)
		if mimeType == "" {
			mimeType = "video/mp4"
		}
		c.Header("Content-Type", mimeType)
		http.ServeContent(c.Writer, c.Request, stream.LocalResource.ID, stream.LocalResource.UpdatedAt, stream.LocalFile)
		return
	}

	if stream.LocalStream != nil && stream.LocalResource != nil {
		ls := stream.LocalStream
		mimeType := strings.TrimSpace(stream.LocalResource.MimeType)
		if mimeType == "" {
			mimeType = "video/mp4"
		}
		if ls.ContentRange != "" {
			c.Header("Content-Range", ls.ContentRange)
		}
		if ls.AcceptRanges != "" {
			c.Header("Accept-Ranges", ls.AcceptRanges)
		}
		if seeker, isSeeker := ls.Body.(io.ReadSeeker); isSeeker {
			c.Header("Content-Type", mimeType)
			http.ServeContent(c.Writer, c.Request, stream.LocalResource.ID, stream.LocalResource.UpdatedAt, seeker)
			return
		}
		status := ls.StatusCode
		if status == 0 {
			status = http.StatusOK
		}
		c.DataFromReader(status, ls.ContentLength, mimeType, ls.Body, nil)
		return
	}

	if stream.ProxyResponse != nil {
		resp := stream.ProxyResponse
		mimeType := strings.TrimSpace(resp.Header.Get("Content-Type"))
		if mimeType == "" {
			mimeType = "video/mp4"
		}
		c.Header("Content-Type", mimeType)
		if cr := resp.Header.Get("Content-Range"); cr != "" {
			c.Header("Content-Range", cr)
		}
		if ar := resp.Header.Get("Accept-Ranges"); ar != "" {
			c.Header("Accept-Ranges", ar)
		}
		if cl := resp.Header.Get("Content-Length"); cl != "" {
			c.Header("Content-Length", cl)
		} else if resp.ContentLength >= 0 {
			c.Header("Content-Length", strconv.FormatInt(resp.ContentLength, 10))
		}
		status := resp.StatusCode
		if status == 0 {
			status = http.StatusOK
		}
		c.Status(status)
		if c.Request.Method != http.MethodHead {
			_, _ = io.Copy(c.Writer, resp.Body)
		}
	}
}
