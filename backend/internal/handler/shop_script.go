package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

// RegisterShopScriptRoutes mounts the e-commerce script studio routes (CE-043).
// Read-only catalog/history routes only require an authenticated user; create,
// update, delete, generate, and polish routes are gated by FeatureEcommerceVideo.
func RegisterShopScriptRoutes(api *gin.RouterGroup, svc *service.Service) {
	read := api.Group("/shop/script")
	write := api.Group("/shop/script", RequireFeature(svc, service.FeatureEcommerceVideo))

	// Catalog (33 embedded studio skills + 16 director methods + admin overrides).
	read.GET("/catalog", func(c *gin.Context) {
		if _, err := currentUser(c, svc); err != nil {
			failService(c, err)
			return
		}
		catalog, err := svc.GetShopScriptCatalog()
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, catalog)
	})

	// Characters (host persona & optional voice binding).
	read.GET("/characters", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		items, err := svc.ListShopScriptCharacters(user.ID)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, gin.H{"items": items})
	})

	write.POST("/characters", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.ShopScriptCharacterInput
		if err := decodeAgentJSON(c, &input, 64<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("角色请求格式无效"))
			return
		}
		item, err := svc.CreateShopScriptCharacter(user.ID, input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, item)
	})

	write.PUT("/characters/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.ShopScriptCharacterInput
		if err := decodeAgentJSON(c, &input, 64<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("角色请求格式无效"))
			return
		}
		item, err := svc.UpdateShopScriptCharacter(user.ID, c.Param("id"), input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, item)
	})

	write.DELETE("/characters/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		detached, err := svc.DeleteShopScriptCharacter(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"deleted": true, "detachedProjects": detached})
	})

	// Projects (structured storyboard script persistence).
	read.GET("/projects", func(c *gin.Context) {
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
		result, err := svc.ListShopScriptProjects(user.ID, page, pageSize)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, result)
	})

	read.GET("/projects/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		item, err := svc.GetShopScriptProject(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		ok(c, item)
	})

	write.POST("/projects", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.ShopScriptProjectInput
		if err := decodeAgentJSON(c, &input, 512<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("剧本请求格式无效"))
			return
		}
		item, err := svc.CreateShopScriptProject(user.ID, input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, item)
	})

	write.PUT("/projects/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var input service.ShopScriptProjectInput
		if err := decodeAgentJSON(c, &input, 512<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("剧本请求格式无效"))
			return
		}
		item, err := svc.UpdateShopScriptProject(user.ID, c.Param("id"), input)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, item)
	})

	write.DELETE("/projects/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteShopScriptProject(user.ID, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"deleted": true})
	})

	// Synchronous JSON script generation / single-shot polish.
	// The service DTO preserves omitted fields separately from explicit [] / ""
	// so callers can clear inherited skills and character snapshots.
	write.POST("/generate", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.ShopScriptGenerateRequest
		if err := decodeAgentJSON(c, &req, 512<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("剧本生成请求格式无效"))
			return
		}
		result, err := svc.GenerateShopScript(c.Request.Context(), user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})

	// SSE streaming script generation / single-shot polish.
	write.POST("/generate/stream", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.ShopScriptGenerateRequest
		if err := decodeAgentJSON(c, &req, 512<<10); err != nil {
			fail(c, http.StatusBadRequest, errors.New("剧本生成请求格式无效"))
			return
		}
		flusher, okFlusher := c.Writer.(http.Flusher)
		if !okFlusher {
			fail(c, http.StatusInternalServerError, errors.New("当前响应不支持 SSE 流式输出"))
			return
		}

		streamStarted := false
		writeSSE := func(event string, payload any) {
			encoded, err := json.Marshal(payload)
			if err != nil {
				return
			}
			_, _ = fmt.Fprintf(c.Writer, "event: %s\ndata: %s\n\n", event, encoded)
			flusher.Flush()
		}

		result, err := svc.StreamShopScript(
			c.Request.Context(),
			user.ID,
			req,
			func(meta map[string]any) {
				streamStarted = true
				c.Header("Content-Type", "text/event-stream; charset=utf-8")
				c.Header("Cache-Control", "no-cache, no-store, no-transform")
				c.Header("Connection", "keep-alive")
				c.Header("X-Accel-Buffering", "no")
				c.Status(http.StatusOK)
				writeSSE("meta", meta)
			},
			func(chunk string) {
				if chunk == "" || !streamStarted {
					return
				}
				writeSSE("delta", gin.H{"text": chunk})
			},
		)
		if err != nil {
			if !streamStarted {
				failService(c, err)
				return
			}
			msg := strings.TrimSpace(err.Error())
			if msg == "" {
				msg = "剧本生成失败"
			}
			writeSSE("error", gin.H{"code": http.StatusInternalServerError, "msg": msg})
			return
		}
		writeSSE("done", result)
	})
}
