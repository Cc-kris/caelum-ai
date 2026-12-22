package handler

import (
	"fmt"
	"log/slog"
	"mime"
	"net/http"
	"strconv"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

// RegisterShopBatchRoutes mounts the batch image generation routes (CE-033).
// Write operations enforce FeatureEcommerce inside service; read, cancel, and
// download endpoints enforce currentUser and batch ownership.
func RegisterShopBatchRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.POST("/shop/batch/tasks", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 512<<10)
		var req service.CreateShopBatchRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		result, err := svc.CreateShopBatch(user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	r.GET("/shop/batch", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
		pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "20"))
		result, err := svc.ListShopBatches(user.ID, page, pageSize)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, result)
	})

	r.GET("/shop/batch/:batchId", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := svc.GetShopBatch(user.ID, c.Param("batchId"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, result)
	})

	r.POST("/shop/batch/:batchId/retry-failed", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := svc.RetryFailedShopBatchItems(user.ID, c.Param("batchId"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	r.POST("/shop/batch/:batchId/cancel", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := svc.CancelShopBatch(c.Request.Context(), user.ID, c.Param("batchId"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	r.GET("/shop/batch/:batchId/download", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		batchID := c.Param("batchId")
		entries, err := svc.PrepareShopBatchDownload(user.ID, batchID)
		if err != nil {
			failService(c, err)
			return
		}
		safeBatchID := assets.ValidID(batchID)
		if safeBatchID == "" {
			safeBatchID = "export"
		}
		c.Header("Content-Type", "application/zip")
		c.Header("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": fmt.Sprintf("shop-batch-%s.zip", safeBatchID)}))
		c.Header("Cache-Control", "private, no-store")
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("X-Accel-Buffering", "no")
		c.Status(http.StatusOK)
		c.Writer.Flush()
		if err := svc.WriteShopBatchDownload(c.Request.Context(), user.ID, entries, c.Writer); err != nil {
			slog.Warn("shop batch download interrupted", "batchId", safeBatchID, "error", err)
		}
	})
}
