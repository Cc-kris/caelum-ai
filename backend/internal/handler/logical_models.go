package handler

import (
	"errors"
	"net/http"

	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

func RegisterLogicalModelRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.GET("/admin/model-directory/categories", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		items, err := svc.AdminModelDirectoryCategories(actor)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"categories": items})
	})
	r.POST("/admin/model-directory/categories", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.ModelDirectoryCategoryRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, errors.New("目录参数格式错误"))
			return
		}
		req.ID = ""
		item, err := svc.SaveAdminModelDirectoryCategory(actor, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"category": item})
	})
	r.PUT("/admin/model-directory/categories/order", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.ModelDirectoryCategoryOrderRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, errors.New("目录排序参数格式错误"))
			return
		}
		items, err := svc.ReorderAdminModelDirectoryCategories(actor, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"categories": items})
	})
	r.PATCH("/admin/model-directory/categories/:id", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.ModelDirectoryCategoryRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, errors.New("目录参数格式错误"))
			return
		}
		req.ID = c.Param("id")
		item, err := svc.SaveAdminModelDirectoryCategory(actor, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"category": item})
	})
	r.DELETE("/admin/model-directory/categories/:id", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := svc.DeleteAdminModelDirectoryCategory(actor, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{
			"ok":                   true,
			"deletedCategoryIds":   result.DeletedCategoryIDs,
			"unassignedModelCount": result.UnassignedModelCount,
		})
	})
	r.GET("/models", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		models, err := svc.PublicLogicalModelsForUser(user, nil)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"models": models})
	})
	r.POST("/models/available", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var intent service.ModelRequestIntent
		if err := c.ShouldBindJSON(&intent); err != nil {
			fail(c, http.StatusBadRequest, errors.New("模型能力请求格式错误"))
			return
		}
		models, err := svc.PublicLogicalModelsForUser(user, &intent)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"models": models})
	})
	r.POST("/models/:id/quote", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var intent service.ModelRequestIntent
		if err := c.ShouldBindJSON(&intent); err != nil {
			fail(c, http.StatusBadRequest, errors.New("模型报价请求格式错误"))
			return
		}
		quote, err := svc.QuoteLogicalModel(user.ID, c.Param("id"), intent)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"quote": quote})
	})
	r.GET("/admin/logical-models", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		models, err := svc.AdminLogicalModels(actor)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"models": models})
	})
	r.POST("/admin/logical-models", func(c *gin.Context) {
		saveAdminLogicalModel(c, svc, "")
	})
	r.PATCH("/admin/logical-models/directory", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.BatchLogicalModelDirectoryRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, errors.New("批量归组参数格式错误"))
			return
		}
		updatedCount, err := svc.BatchUpdateAdminLogicalModelsDirectory(actor, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"updatedCount": updatedCount})
	})
	r.PATCH("/admin/logical-models/:id", func(c *gin.Context) {
		saveAdminLogicalModel(c, svc, c.Param("id"))
	})
	r.DELETE("/admin/logical-models/:id", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteAdminLogicalModel(actor, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"ok": true})
	})
	r.POST("/admin/logical-models/:id/simulate", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var intent service.ModelRequestIntent
		if err := c.ShouldBindJSON(&intent); err != nil {
			fail(c, http.StatusBadRequest, errors.New("路由模拟请求格式错误"))
			return
		}
		result, err := svc.SimulateLogicalModelRoute(actor, c.Param("id"), intent)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
}

func saveAdminLogicalModel(c *gin.Context, svc *service.Service, id string) {
	actor, err := currentUser(c, svc)
	if err != nil {
		failService(c, err)
		return
	}
	var req service.LogicalModelRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, errors.New("前台模型参数格式错误"))
		return
	}
	item, err := svc.SaveAdminLogicalModel(actor, id, req)
	if err != nil {
		failService(c, err)
		return
	}
	ok(c, gin.H{"model": item})
}
