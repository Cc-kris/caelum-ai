package handler

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

// RegisterMarketingRoutes registers main-site and admin routes for the
// multi-platform marketing publish workbench (CE-025).
// Extension device endpoints (/api/marketing/device/*) belong to CE-026.
func RegisterMarketingRoutes(api *gin.RouterGroup, svc *service.Service) {
	mktRead := api.Group("/marketing")
	mktWrite := api.Group("/marketing", RequireFeature(svc, service.FeatureMarketingWorkbench))

	// Read routes & device unbind remain accessible to the owner even when
	// FeatureMarketingWorkbench is disabled.
	mktRead.GET("/platforms", func(c *gin.Context) {
		if _, err := currentUser(c, svc); err != nil {
			failService(c, err)
			return
		}
		enabledOnly := !strings.EqualFold(strings.TrimSpace(c.Query("includeDisabled")), "true")
		items, err := svc.ListMarketingPlatforms(enabledOnly)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"items": items})
	})

	mktRead.GET("/campaigns", func(c *gin.Context) {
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
		result, err := svc.ListMarketingCampaigns(
			user.ID,
			strings.TrimSpace(c.Query("status")),
			strings.TrimSpace(c.Query("q")),
			page,
			pageSize,
		)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	mktRead.GET("/campaigns/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		detail, err := svc.GetMarketingCampaign(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, detail)
	})

	mktWrite.POST("/campaigns", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.MarketingCampaignInput
		if err := decodeAgentJSON(c, &input, 256<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("主题包请求格式无效"))
			return
		}
		detail, err := svc.CreateMarketingCampaign(user.ID, input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, detail)
	})

	mktWrite.PUT("/campaigns/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.MarketingCampaignInput
		if err := decodeAgentJSON(c, &input, 256<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("主题包更新请求格式无效"))
			return
		}
		detail, err := svc.UpdateMarketingCampaign(user.ID, c.Param("id"), input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, detail)
	})

	mktWrite.DELETE("/campaigns/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteMarketingCampaign(user.ID, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"deleted": true})
	})

	mktWrite.PUT("/campaigns/:id/drafts/:platformKey", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.MarketingDraftInput
		if err := decodeAgentJSON(c, &input, 256<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("平台草稿请求格式无效"))
			return
		}
		draft, err := svc.UpsertMarketingPlatformDraft(user.ID, c.Param("id"), c.Param("platformKey"), input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, draft)
	})

	mktWrite.POST("/campaigns/:id/adapt", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.MarketingAdaptRequest
		if err := decodeAgentJSON(c, &req, 32<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("AI 改编请求格式无效"))
			return
		}
		result, err := svc.AdaptMarketingCampaign(c.Request.Context(), user.ID, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	mktRead.GET("/devices", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		items, err := svc.ListMarketingDevices(user.ID)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, gin.H{"items": items})
	})

	mktRead.DELETE("/devices/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteMarketingDevice(user.ID, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"revoked": true})
	})

	mktRead.GET("/schedules", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, pageSize, err := parsePaginationQuery(c, 50)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		from, err := parseOptionalRFC3339(c.Query("from"))
		if err != nil {
			fail(c, http.StatusBadRequest, errors.New("from 时间格式无效"))
			return
		}
		to, err := parseOptionalRFC3339(c.Query("to"))
		if err != nil {
			fail(c, http.StatusBadRequest, errors.New("to 时间格式无效"))
			return
		}
		result, err := svc.ListPublishSchedules(
			user.ID,
			strings.TrimSpace(c.Query("status")),
			strings.TrimSpace(c.Query("platformKey")),
			from,
			to,
			page,
			pageSize,
		)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	mktRead.GET("/schedules/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		schedule, err := svc.GetPublishSchedule(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, schedule)
	})

	mktWrite.POST("/schedules", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.PublishScheduleCreateInput
		if err := decodeAgentJSON(c, &input, 128<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("排期请求格式无效"))
			return
		}
		schedule, err := svc.CreatePublishSchedule(user.ID, input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, schedule)
	})

	mktWrite.PUT("/schedules/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.PublishScheduleUpdateInput
		if err := decodeAgentJSON(c, &input, 128<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("排期更新请求格式无效"))
			return
		}
		schedule, err := svc.UpdatePublishSchedule(user.ID, c.Param("id"), input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, schedule)
	})

	mktWrite.DELETE("/schedules/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeletePublishSchedule(user.ID, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"deleted": true})
	})

	mktRead.GET("/schedules/:id/jobs", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := svc.ListPublishScheduleJobs(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	mktWrite.POST("/jobs/:id/retry", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.PublishJobRetryInput
		if c.Request.ContentLength > 0 {
			if err := decodeAgentJSON(c, &input, 16<<10); err != nil {
				fail(c, http.StatusBadRequest, errors.New("重试请求格式无效"))
				return
			}
		}
		result, err := svc.RetryPublishJob(user.ID, c.Param("id"), input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	// Admin marketing management routes (enforced by RequireAdmin inside service).
	admin := api.Group("/admin/marketing")

	admin.GET("/settings", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		view, err := svc.AdminGetMarketingSettings(user)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, view)
	})

	admin.PUT("/settings", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.AdminMarketingSettingsInput
		if err := decodeAgentJSON(c, &input, 128<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("营销配置请求格式无效"))
			return
		}
		view, err := svc.AdminUpdateMarketingSettings(user, input)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, view)
	})

	admin.GET("/devices", func(c *gin.Context) {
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
		result, err := svc.AdminListMarketingDevices(
			user,
			strings.TrimSpace(c.Query("status")),
			strings.TrimSpace(c.Query("q")),
			page,
			pageSize,
		)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, result)
	})

	admin.DELETE("/devices/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.AdminDeleteMarketingDevice(user, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"revoked": true})
	})
}

func parseOptionalRFC3339(raw string) (*time.Time, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	if ts, err := time.Parse(time.RFC3339, trimmed); err == nil {
		return &ts, nil
	}
	if ts, err := time.Parse("2006-01-02", trimmed); err == nil {
		return &ts, nil
	}
	return nil, errors.New("invalid timestamp")
}
