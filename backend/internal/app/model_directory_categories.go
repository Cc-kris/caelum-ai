package app

import (
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

type AdminModelDirectoryCategory struct {
	model.ModelDirectoryCategory
	ModelCount int64 `json:"modelCount"`
}

type ModelDirectoryCategoryRequest struct {
	ID          string `json:"id"`
	ParentID    string `json:"parentId"`
	Name        string `json:"name"`
	Icon        string `json:"icon"`
	Description string `json:"description"`
	SortOrder   int    `json:"sortOrder"`
}

type ModelDirectoryCategoryDeleteResult struct {
	DeletedCategoryIDs   []string `json:"deletedCategoryIds"`
	UnassignedModelCount int64    `json:"unassignedModelCount"`
}

type ModelDirectoryCategoryOrderItem struct {
	ID        string `json:"id"`
	SortOrder int    `json:"sortOrder"`
}

type ModelDirectoryCategoryOrderRequest struct {
	Items []ModelDirectoryCategoryOrderItem `json:"items"`
}

type BatchLogicalModelDirectoryRequest struct {
	ModelIDs            []string `json:"modelIds"`
	DirectoryCategoryID *string  `json:"directoryCategoryId"`
}

type BatchLogicalModelDirectoryResult struct {
	UpdatedCount int64    `json:"updatedCount"`
	SkippedIDs   []string `json:"skippedIds"`
}

func (s *Service) AdminModelDirectoryCategories(actor *model.User) ([]AdminModelDirectoryCategory, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	return s.adminModelDirectoryCategories()
}

func (s *Service) adminModelDirectoryCategories() ([]AdminModelDirectoryCategory, error) {
	items, err := s.repo.ModelDirectoryCategories()
	if err != nil {
		return nil, err
	}
	counts, err := s.repo.ModelDirectoryCategoryModelCounts()
	if err != nil {
		return nil, err
	}
	result := make([]AdminModelDirectoryCategory, 0, len(items))
	for _, item := range items {
		result = append(result, AdminModelDirectoryCategory{
			ModelDirectoryCategory: item,
			ModelCount:             counts[item.ID],
		})
	}
	return result, nil
}

func normalizeModelDirectoryCategoryFields(req ModelDirectoryCategoryRequest) (parentID, name, icon, description string, err error) {
	name = strings.TrimSpace(req.Name)
	if name == "" || len([]rune(name)) > 80 {
		return "", "", "", "", BadAuthRequest("目录名称不能为空且不能超过80个字符")
	}
	icon = strings.TrimSpace(req.Icon)
	if len([]rune(icon)) > 80 {
		return "", "", "", "", BadAuthRequest("目录图标不能超过80个字符")
	}
	description = strings.TrimSpace(req.Description)
	if len([]rune(description)) > 200 {
		return "", "", "", "", BadAuthRequest("目录简介不能超过200个字符")
	}
	parentID = strings.TrimSpace(req.ParentID)
	return parentID, name, icon, description, nil
}

func mapModelDirectoryMutationError(err error) error {
	switch {
	case errors.Is(err, repository.ErrModelDirectoryNotFound), errors.Is(err, gorm.ErrRecordNotFound):
		return BadAuthRequest("目录不存在")
	case errors.Is(err, repository.ErrModelDirectoryParentNotFound):
		return BadAuthRequest("上级目录不存在")
	case errors.Is(err, repository.ErrModelDirectorySelfParent):
		return BadAuthRequest("目录不能设为自身的上级")
	case errors.Is(err, repository.ErrModelDirectoryDepthExceeded):
		return BadAuthRequest("目录最多支持两级")
	case errors.Is(err, repository.ErrModelDirectoryHasChildrenOnMove):
		return BadAuthRequest("包含子目录的一级目录不能移动到其他目录下")
	default:
		return err
	}
}

func (s *Service) CreateAdminModelDirectoryCategory(actor *model.User, req ModelDirectoryCategoryRequest) (*AdminModelDirectoryCategory, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	parentID, name, icon, description, err := normalizeModelDirectoryCategoryFields(req)
	if err != nil {
		return nil, err
	}
	id, err := s.repo.NextPrefixedID("MDIR")
	if err != nil {
		return nil, err
	}
	now := time.Now()
	item := model.ModelDirectoryCategory{
		ID:          id,
		ParentID:    parentID,
		Name:        name,
		Icon:        icon,
		Description: description,
		SortOrder:   req.SortOrder,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if err := s.repo.CreateModelDirectoryCategory(&item); err != nil {
		return nil, mapModelDirectoryMutationError(err)
	}
	s.invalidateRouteCatalog()
	return &AdminModelDirectoryCategory{
		ModelDirectoryCategory: item,
		ModelCount:             0,
	}, nil
}

func (s *Service) UpdateAdminModelDirectoryCategory(actor *model.User, id string, req ModelDirectoryCategoryRequest) (*AdminModelDirectoryCategory, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, BadAuthRequest("目录 ID 不能为空")
	}
	parentID, name, icon, description, err := normalizeModelDirectoryCategoryFields(req)
	if err != nil {
		return nil, err
	}
	if parentID != "" && parentID == id {
		return nil, BadAuthRequest("目录不能设为自身的上级")
	}
	item := model.ModelDirectoryCategory{
		ID:          id,
		ParentID:    parentID,
		Name:        name,
		Icon:        icon,
		Description: description,
		SortOrder:   req.SortOrder,
		UpdatedAt:   time.Now(),
	}
	updated, modelCount, err := s.repo.UpdateModelDirectoryCategory(&item)
	if err != nil {
		return nil, mapModelDirectoryMutationError(err)
	}
	s.invalidateRouteCatalog()
	return &AdminModelDirectoryCategory{
		ModelDirectoryCategory: updated,
		ModelCount:             modelCount,
	}, nil
}

func (s *Service) SaveAdminModelDirectoryCategory(actor *model.User, req ModelDirectoryCategoryRequest) (*AdminModelDirectoryCategory, error) {
	if id := strings.TrimSpace(req.ID); id != "" {
		return s.UpdateAdminModelDirectoryCategory(actor, id, req)
	}
	return s.CreateAdminModelDirectoryCategory(actor, req)
}

func (s *Service) DeleteAdminModelDirectoryCategory(actor *model.User, id string) (*ModelDirectoryCategoryDeleteResult, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, BadAuthRequest("目录不存在")
	}
	deletedIDs, unassignedCount, err := s.repo.DeleteModelDirectoryCategoryCascade(id, time.Now())
	if err != nil {
		return nil, mapModelDirectoryMutationError(err)
	}
	if deletedIDs == nil {
		deletedIDs = []string{}
	}
	s.invalidateRouteCatalog()
	return &ModelDirectoryCategoryDeleteResult{
		DeletedCategoryIDs:   deletedIDs,
		UnassignedModelCount: unassignedCount,
	}, nil
}

func (s *Service) ReorderAdminModelDirectoryCategories(actor *model.User, req ModelDirectoryCategoryOrderRequest) ([]AdminModelDirectoryCategory, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	if len(req.Items) == 0 {
		return nil, BadAuthRequest("目录排序列表不能为空")
	}
	updates := make([]repository.ModelDirectoryCategoryOrderUpdate, 0, len(req.Items))
	seen := make(map[string]bool, len(req.Items))
	for _, raw := range req.Items {
		id := strings.TrimSpace(raw.ID)
		if id == "" {
			return nil, BadAuthRequest("目录 ID 不能为空")
		}
		if seen[id] {
			return nil, BadAuthRequest("目录排序列表包含重复目录")
		}
		seen[id] = true
		updates = append(updates, repository.ModelDirectoryCategoryOrderUpdate{
			ID:        id,
			SortOrder: raw.SortOrder,
		})
	}
	if err := s.repo.ReorderModelDirectoryCategories(updates, time.Now()); err != nil {
		return nil, mapModelDirectoryMutationError(err)
	}
	s.invalidateRouteCatalog()
	return s.adminModelDirectoryCategories()
}

func (s *Service) BatchUpdateAdminLogicalModelsDirectory(actor *model.User, req BatchLogicalModelDirectoryRequest) (*BatchLogicalModelDirectoryResult, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	if req.DirectoryCategoryID == nil {
		return nil, BadAuthRequest("请提供目标目录（传空字符串表示移回未分类）")
	}
	seen := make(map[string]bool, len(req.ModelIDs))
	modelIDs := make([]string, 0, len(req.ModelIDs))
	for _, raw := range req.ModelIDs {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		modelIDs = append(modelIDs, id)
	}
	if len(modelIDs) == 0 {
		return nil, BadAuthRequest("请选择至少一个前台模型")
	}
	categoryID := strings.TrimSpace(*req.DirectoryCategoryID)
	updatedCount, skippedIDs, err := s.repo.BatchUpdateLogicalModelsDirectory(modelIDs, categoryID, time.Now())
	if errors.Is(err, repository.ErrModelDirectoryNotFound) || errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, BadAuthRequest("所选目录不存在")
	}
	if err != nil {
		return nil, err
	}
	if updatedCount == 0 {
		return nil, BadAuthRequest("未找到可更新的前台模型")
	}
	if skippedIDs == nil {
		skippedIDs = []string{}
	}
	s.invalidateRouteCatalog()
	return &BatchLogicalModelDirectoryResult{
		UpdatedCount: updatedCount,
		SkippedIDs:   skippedIDs,
	}, nil
}

func indexModelDirectoryCategories(categories []model.ModelDirectoryCategory) map[string]model.ModelDirectoryCategory {
	byID := make(map[string]model.ModelDirectoryCategory, len(categories))
	for _, category := range categories {
		byID[category.ID] = category
	}
	return byID
}

func applyLogicalModelDirectoryMetadata(target *PublicLogicalModel, categoryByID map[string]model.ModelDirectoryCategory) {
	if target == nil {
		return
	}
	target.DirectoryCategoryName = ""
	target.DirectoryCategoryIcon = ""
	target.DirectoryParentID = ""
	target.DirectoryParentName = ""
	target.DirectoryParentIcon = ""
	category, ok := categoryByID[target.DirectoryCategoryID]
	if !ok {
		target.DirectoryCategoryID = ""
		return
	}
	target.DirectoryCategoryID = category.ID
	target.DirectoryCategoryName = category.Name
	target.DirectoryCategoryIcon = category.Icon
	if category.ParentID != "" {
		if parent, parentOK := categoryByID[category.ParentID]; parentOK {
			target.DirectoryParentID = parent.ID
			target.DirectoryParentName = parent.Name
			target.DirectoryParentIcon = parent.Icon
		}
	}
}

func buildPublicModelDirectoryGroups(categories []model.ModelDirectoryCategory) ([]PublicModelDirectoryGroup, []string) {
	if len(categories) == 0 {
		return nil, nil
	}
	roots := make([]model.ModelDirectoryCategory, 0, len(categories))
	rootByID := make(map[string]model.ModelDirectoryCategory, len(categories))
	childrenByParent := make(map[string][]model.ModelDirectoryCategory)
	for _, category := range categories {
		if category.ParentID == "" {
			roots = append(roots, category)
			rootByID[category.ID] = category
			continue
		}
		childrenByParent[category.ParentID] = append(childrenByParent[category.ParentID], category)
	}
	groups := make([]PublicModelDirectoryGroup, 0, len(categories))
	order := make([]string, 0, len(categories))
	seenOrder := make(map[string]bool, len(categories))
	appendOrder := func(label string) {
		label = strings.TrimSpace(label)
		if label == "" || seenOrder[label] {
			return
		}
		seenOrder[label] = true
		order = append(order, label)
	}
	for _, root := range roots {
		groups = append(groups, PublicModelDirectoryGroup{
			ID:          root.ID,
			Name:        root.Name,
			Icon:        root.Icon,
			Description: root.Description,
			SortOrder:   root.SortOrder,
		})
		appendOrder(root.Name)
		for _, child := range childrenByParent[root.ID] {
			groups = append(groups, PublicModelDirectoryGroup{
				ID:          child.ID,
				ParentID:    root.ID,
				Name:        child.Name,
				Icon:        child.Icon,
				Description: child.Description,
				SortOrder:   child.SortOrder,
			})
			appendOrder(strings.TrimSpace(root.Name) + " / " + strings.TrimSpace(child.Name))
		}
	}
	for _, category := range categories {
		if category.ParentID == "" {
			continue
		}
		if _, hasRoot := rootByID[category.ParentID]; hasRoot {
			continue
		}
		groups = append(groups, PublicModelDirectoryGroup{
			ID:          category.ID,
			ParentID:    category.ParentID,
			Name:        category.Name,
			Icon:        category.Icon,
			Description: category.Description,
			SortOrder:   category.SortOrder,
		})
		appendOrder(category.Name)
	}
	return groups, order
}
