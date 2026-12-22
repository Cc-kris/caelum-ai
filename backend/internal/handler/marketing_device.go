package handler

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"yingce/backend/internal/model"
	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

// RegisterMarketingDeviceRoutes registers pairing code generation, extension
// ZIP download, and extension Bearer-authenticated device endpoints (CE-026).
// GET /api/marketing/devices and DELETE /api/marketing/devices/:id are already
// mounted in RegisterMarketingRoutes.
func RegisterMarketingDeviceRoutes(api *gin.RouterGroup, svc *service.Service) {
	mktRead := api.Group("/marketing")
	mktWrite := api.Group("/marketing", RequireFeature(svc, service.FeatureMarketingWorkbench))

	// Main-site Cookie endpoints.
	mktWrite.POST("/devices/pairing-code", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		res, err := svc.CreateMarketingDevicePairingCode(user.ID)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, res)
	})

	mktRead.GET("/extension/download", func(c *gin.Context) {
		if _, err := currentUser(c, svc); err != nil {
			failService(c, err)
			return
		}
		serveMarketingExtensionBundle(c)
	})

	// Extension Bearer endpoints (CORS managed exclusively by applyMarketingDeviceCORS).
	dev := api.Group("/marketing/device")

	dev.POST("/pair", func(c *gin.Context) {
		var req service.MarketingDevicePairRequest
		if err := decodeAgentJSON(c, &req, 16<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("配对请求格式无效"))
			return
		}
		res, err := svc.PairMarketingDevice(req)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, res)
	})

	dev.GET("/jobs/poll", func(c *gin.Context) {
		device, err := authenticateMarketingDevice(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		res, err := svc.PollMarketingDeviceJobs(device)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, res)
	})

	dev.POST("/jobs/:id/claim", func(c *gin.Context) {
		device, err := authenticateMarketingDevice(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		res, err := svc.ClaimMarketingDeviceJob(device, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, res)
	})

	dev.POST("/jobs/:id/ack", func(c *gin.Context) {
		device, err := authenticateMarketingDevice(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.MarketingDeviceJobAckRequest
		if err := decodeAgentJSON(c, &req, 16<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("ack 请求格式无效"))
			return
		}
		res, err := svc.AckMarketingDeviceJob(device, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, res)
	})

	dev.POST("/jobs/:id/report", func(c *gin.Context) {
		device, err := authenticateMarketingDevice(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.MarketingDeviceJobReportRequest
		if err := decodeAgentJSON(c, &req, 64<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("report 请求格式无效"))
			return
		}
		res, err := svc.ReportMarketingDeviceJob(device, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, res)
	})

	dev.GET("/media/:resourceId", func(c *gin.Context) {
		serveMarketingDeviceMedia(c, svc)
	})
}

func authenticateMarketingDevice(c *gin.Context, svc *service.Service) (*model.MarketingDevice, error) {
	if c == nil || c.Request == nil {
		return nil, service.Unauthorized("缺少设备访问令牌")
	}
	authHeader := strings.TrimSpace(c.GetHeader("Authorization"))
	if authHeader == "" {
		return nil, service.Unauthorized("缺少设备访问令牌")
	}
	parts := strings.SplitN(authHeader, " ", 2)
	if len(parts) != 2 || !strings.EqualFold(strings.TrimSpace(parts[0]), "Bearer") {
		return nil, service.Unauthorized("设备访问令牌格式无效")
	}
	token := strings.TrimSpace(parts[1])
	if token == "" {
		return nil, service.Unauthorized("缺少设备访问令牌")
	}
	return svc.AuthenticateMarketingDeviceToken(token)
}

func serveMarketingDeviceMedia(c *gin.Context, svc *service.Service) {
	device, err := authenticateMarketingDevice(c, svc)
	if err != nil {
		failService(c, err)
		return
	}
	stream, err := svc.OpenMarketingDeviceMedia(device, c.Param("resourceId"), c.GetHeader("Range"))
	if err != nil {
		failService(c, err)
		return
	}
	if stream == nil || stream.Body == nil || stream.Resource == nil {
		fail(c, http.StatusServiceUnavailable, errors.New("媒体资源流不可用"))
		return
	}
	defer stream.Body.Close()

	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	mimeType := strings.TrimSpace(stream.Resource.MimeType)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	if stream.ContentRange != "" {
		c.Header("Content-Range", stream.ContentRange)
	}
	if stream.AcceptRanges != "" {
		c.Header("Accept-Ranges", stream.AcceptRanges)
	}
	if seeker, isSeeker := stream.Body.(io.ReadSeeker); isSeeker {
		c.Header("Content-Type", mimeType)
		http.ServeContent(c.Writer, c.Request, stream.Resource.ID, stream.Resource.UpdatedAt, seeker)
		return
	}
	status := stream.StatusCode
	if status == 0 {
		status = http.StatusOK
	}
	if c.Request.Method == http.MethodHead {
		c.Header("Content-Type", mimeType)
		if stream.ContentLength >= 0 {
			c.Header("Content-Length", strconv.FormatInt(stream.ContentLength, 10))
		}
		c.Status(status)
		return
	}
	c.DataFromReader(status, stream.ContentLength, mimeType, stream.Body, nil)
}
