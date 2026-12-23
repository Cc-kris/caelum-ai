package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

const vrSSEHeartbeatInterval = 15 * time.Second
const vrSSEPollInterval = 750 * time.Millisecond

// RegisterVideoReplicationRoutes mounts all CE-042 video replication routes.
// Write/generate endpoints enforce FeatureVideoReplication in service; history
// reads, SSE replay, and owner-verified comparison downloads stay read-only.
func RegisterVideoReplicationRoutes(api *gin.RouterGroup, svc *service.Service) {
	vr := api.Group("/video-replication")

	vr.GET("/models", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := svc.VideoReplicationModels(user.ID)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, result)
	})
	vr.GET("/capabilities", func(c *gin.Context) {
		if _, err := currentUser(c, svc); err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, svc.VideoReplicationCapabilities())
	})

	vr.POST("/parse-link", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.VideoReplicationParseLinkRequest
		if err := decodeAgentJSON(c, &req, 16<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("请求格式无效"))
			return
		}
		result, err := svc.ParseVideoReplicationLink(c.Request.Context(), user.ID, req.URL)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	vr.GET("/projects", func(c *gin.Context) {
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
		result, err := svc.ListVideoReplicationProjects(user.ID, page, pageSize)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, result)
	})

	vr.POST("/projects", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.CreateVideoReplicationProjectRequest
		if err := decodeAgentJSON(c, &req, 256<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("请求格式无效"))
			return
		}
		project, err := svc.CreateVideoReplicationProject(user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, project)
	})

	vr.GET("/projects/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		detail, err := svc.GetVideoReplicationProject(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, detail)
	})

	vr.PATCH("/projects/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.UpdateVideoReplicationProjectRequest
		if err := decodeAgentJSON(c, &req, 256<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("请求格式无效"))
			return
		}
		updated, err := svc.UpdateVideoReplicationProject(user.ID, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, updated)
	})

	vr.DELETE("/projects/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteVideoReplicationProject(user.ID, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"deleted": true})
	})

	vr.POST("/projects/:id/analyze", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.StartVideoReplicationAnalysisRequest
		if c.Request.ContentLength > 0 {
			if err := decodeAgentJSON(c, &req, 64<<10); err != nil {
				fail(c, http.StatusBadRequest, errors.New("请求格式无效"))
				return
			}
		}
		analysis, err := svc.StartVideoReplicationAnalysis(c.Request.Context(), user.ID, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, analysis)
	})

	vr.POST("/analyses/:id/cancel", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		analysis, err := svc.CancelVideoReplicationAnalysis(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, analysis)
	})

	vr.POST("/projects/:id/ocr-package", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.OCRVideoReplicationPackageRequest
		if err := decodeAgentJSON(c, &req, 16<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("请求格式无效"))
			return
		}
		result, err := svc.OCRVideoReplicationPackage(c.Request.Context(), user.ID, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	vr.POST("/projects/:id/runs/quote", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.VideoReplicationRunQuoteRequest
		if err := decodeAgentJSON(c, &req, 256<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("请求格式无效"))
			return
		}
		quote, err := svc.QuoteVideoReplicationRun(user.ID, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, quote)
	})

	vr.POST("/projects/:id/runs", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.CreateVideoReplicationRunRequest
		if err := decodeAgentJSON(c, &req, 512<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("请求格式无效"))
			return
		}
		detail, err := svc.CreateVideoReplicationRun(user.ID, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, detail)
	})

	vr.GET("/runs/:runId", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		detail, err := svc.GetVideoReplicationRun(user.ID, c.Param("runId"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, detail)
	})

	vr.POST("/runs/:runId/cancel", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		res, err := svc.CancelVideoReplicationRun(c.Request.Context(), user.ID, c.Param("runId"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, res)
	})

	vr.GET("/runs/:runId/events", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		after, err := taskTextEventCursor(c)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		runID := c.Param("runId")
		run, events, err := svc.VideoReplicationRunEventsAfter(user.ID, runID, uint64(after), 200)
		if err != nil {
			failService(c, err)
			return
		}
		streamVideoReplicationRunEvents(c, svc, user.ID, runID, uint64(after), run.Status, events)
	})

	vr.POST("/runs/:runId/segments/:segIdx/regenerate", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		segIdx, err := strconv.Atoi(c.Param("segIdx"))
		if err != nil || segIdx < 0 {
			fail(c, http.StatusBadRequest, errors.New("segIdx 必须是非负整数"))
			return
		}
		var req service.RegenerateSegmentRequest
		if c.Request.ContentLength > 0 {
			if err := decodeAgentJSON(c, &req, 128<<10); err != nil {
				fail(c, http.StatusBadRequest, errors.New("请求格式无效"))
				return
			}
		}
		seg, err := svc.RegenerateVideoReplicationSegment(user.ID, c.Param("runId"), segIdx, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, seg)
	})

	vr.PUT("/runs/:runId/segments/:segIdx/activate", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		segIdx, err := strconv.Atoi(c.Param("segIdx"))
		if err != nil || segIdx < 0 {
			fail(c, http.StatusBadRequest, errors.New("segIdx 必须是非负整数"))
			return
		}
		var req service.ActivateSegmentRequest
		if err := decodeAgentJSON(c, &req, 8<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("请求格式无效"))
			return
		}
		seg, err := svc.ActivateVideoReplicationSegmentVersion(user.ID, c.Param("runId"), segIdx, req.Version)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, seg)
	})

	vr.POST("/runs/:runId/merge", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.MergeVideoReplicationRunRequest
		if c.Request.ContentLength > 0 {
			if err := decodeAgentJSON(c, &req, 16<<10); err != nil {
				fail(c, http.StatusBadRequest, errors.New("请求格式无效"))
				return
			}
		}
		detail, err := svc.MergeVideoReplicationRun(c.Request.Context(), user.ID, c.Param("runId"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, detail)
	})

	vr.GET("/runs/:runId/comparison-download", func(c *gin.Context) {
		serveVideoComparisonDownload(c, svc)
	})

	// Voices
	vr.GET("/voices", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		items, err := svc.ListVideoReplicationVoices(user.ID)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, gin.H{"items": items})
	})

	vr.POST("/voices", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.CreateVideoReplicationVoiceRequest
		if err := decodeAgentJSON(c, &req, 32<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("请求格式无效"))
			return
		}
		voice, err := svc.CreateVideoReplicationVoice(user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, voice)
	})

	vr.DELETE("/voices/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteVideoReplicationVoice(user.ID, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"deleted": true})
	})

	// Admin video-agent routes
	admin := api.Group("/admin/video-agent")

	admin.GET("/overview", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		res, err := svc.AdminVideoAgentOverview(user)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, res)
	})

	admin.GET("/settings", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		res, err := svc.AdminGetVideoAgentSettings(user)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, res)
	})

	admin.PUT("/settings", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.VideoAgentSettings
		if err := decodeAgentJSON(c, &req, 64<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("设置请求格式无效"))
			return
		}
		res, err := svc.AdminUpdateVideoAgentSettings(user, req)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, res)
	})

	admin.GET("/knowledge", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		items, err := svc.AdminListVideoAgentKnowledge(user, c.Query("kind"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, gin.H{"items": items})
	})

	admin.PATCH("/knowledge", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.VideoKnowledgePatchInput
		if err := decodeAgentJSON(c, &req, 128<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("知识库更新请求格式无效"))
			return
		}
		items, err := svc.AdminPatchVideoAgentKnowledge(user, req)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, gin.H{"items": items})
	})

	admin.GET("/tasks", func(c *gin.Context) {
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
		res, err := svc.AdminListVideoAgentTasks(user, strings.TrimSpace(c.Query("status")), c.Query("kind"), c.Query("userId"), c.Query("keyword"), page, pageSize)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, res)
	})

	admin.GET("/tasks/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := svc.AdminGetVideoAgentTask(user, c.Query("kind"), c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, result)
	})

	admin.POST("/tasks/:id/cancel", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		kind := strings.TrimSpace(c.Query("kind"))
		res, err := svc.AdminCancelVideoAgentTask(c.Request.Context(), user, kind, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, res)
	})
}

func streamVideoReplicationRunEvents(c *gin.Context, svc *service.Service, userID, runID string, cursor uint64, initialStatus string, initialEvents []model.VideoReplicationRunEvent) {
	c.Header("Content-Type", "text/event-stream; charset=utf-8")
	c.Header("Cache-Control", "no-cache, no-transform")
	c.Header("Connection", "keep-alive")
	c.Header("X-Accel-Buffering", "no")
	c.Status(http.StatusOK)

	if _, err := fmt.Fprint(c.Writer, ": connected\n\n"); err != nil {
		return
	}
	c.Writer.Flush()

	writeEvent := func(ev model.VideoReplicationRunEvent) bool {
		payload := map[string]any{
			"id":           ev.ID,
			"runId":        ev.RunID,
			"eventType":    ev.EventType,
			"segmentIndex": ev.SegmentIndex,
			"payload":      json.RawMessage(ev.PayloadJSON),
			"createdAt":    ev.CreatedAt,
		}
		if !json.Valid([]byte(ev.PayloadJSON)) {
			payload["payload"] = ev.PayloadJSON
		}
		data, err := json.Marshal(payload)
		if err != nil {
			return true
		}
		if _, err := fmt.Fprintf(c.Writer, "id: %d\nevent: %s\ndata: %s\n\n", ev.ID, ev.EventType, data); err != nil {
			return false
		}
		c.Writer.Flush()
		return true
	}

	isTerminal := func(status string) bool {
		switch status {
		case "succeeded", "completed", "failed", "canceled":
			return true
		default:
			return false
		}
	}

	for _, ev := range initialEvents {
		if !writeEvent(ev) {
			return
		}
		if ev.ID > cursor {
			cursor = ev.ID
		}
	}
	if isTerminal(initialStatus) && c.Query("follow") != "1" {
		for {
			_, more, err := svc.VideoReplicationRunEventsAfter(userID, runID, cursor, 200)
			if err != nil {
				return
			}
			for _, ev := range more {
				if !writeEvent(ev) {
					return
				}
				if ev.ID > cursor {
					cursor = ev.ID
				}
			}
			if len(more) < 200 {
				break
			}
		}
		return
	}

	wakeCh, unsubscribe := svc.SubscribeVideoReplicationRunEvents(runID)
	defer unsubscribe()

	pollTicker := time.NewTicker(vrSSEPollInterval)
	heartbeatTicker := time.NewTicker(vrSSEHeartbeatInterval)
	defer pollTicker.Stop()
	defer heartbeatTicker.Stop()

	for {
		select {
		case <-c.Request.Context().Done():
			return
		case <-heartbeatTicker.C:
			if _, err := fmt.Fprint(c.Writer, ": heartbeat\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		case <-wakeCh:
		case <-pollTicker.C:
		}
		run, batch, err := svc.VideoReplicationRunEventsAfter(userID, runID, cursor, 200)
		if err != nil {
			return
		}
		for _, ev := range batch {
			if !writeEvent(ev) {
				return
			}
			if ev.ID > cursor {
				cursor = ev.ID
			}
		}
		if run != nil && isTerminal(run.Status) && len(batch) == 0 {
			return
		}
	}
}
