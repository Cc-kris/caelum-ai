package app

import (
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

type ModelDirectoryCategoryRequest struct {
	ID        string `json:"id"`
	ParentID  string `json:"parentId"`
	Name      string `json:"name"`
	Icon      string `json:"icon"`
	SortOrder int    `json:"sortOrder"`
}

func (s *Service) AdminModelDirectoryCategories(actor *model.User) ([]model.ModelDirectoryCategory, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	return s.repo.ModelDirectoryCategories()
}

func (s *Service) SaveAdminModelDirectoryCategory(actor *model.User, req ModelDirectoryCategoryRequest) (*model.ModelDirectoryCategory, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len([]rune(name)) > 80 {
		return nil, BadAuthRequest("目录名称不能为空且不能超过80个字符")
	}
	parentID := strings.TrimSpace(req.ParentID)
	id := strings.TrimSpace(req.ID)
	if parentID != "" && parentID == id {
		return nil, BadAuthRequest("目录不能设为自身的上级")
	}
	if parentID != "" {
		parent, err := s.repo.ModelDirectoryCategory(parentID)
		if err != nil {
			return nil, BadAuthRequest("上级目录不存在")
		}
		if parent.ParentID != "" {
			return nil, BadAuthRequest("目录最多支持两级")
		}
	}
	var item model.ModelDirectoryCategory
	if id != "" {
		var err error
		item, err = s.repo.ModelDirectoryCategory(id)
		if err != nil {
			return nil, BadAuthRequest("目录不存在")
		}
		if item.ParentID == "" && parentID != "" {
			return nil, BadAuthRequest("一级目录不能移动到其他目录下")
		}
	} else {
		var err error
		id, err = s.repo.NextPrefixedID("MDIR")
		if err != nil {
			return nil, err
		}
		item = model.ModelDirectoryCategory{ID: id, CreatedAt: time.Now()}
	}
	item.ParentID, item.Name, item.Icon, item.SortOrder, item.UpdatedAt = parentID, name, strings.TrimSpace(req.Icon), req.SortOrder, time.Now()
	if err := s.repo.SaveModelDirectoryCategory(&item); err != nil {
		return nil, err
	}
	return &item, nil
}

func (s *Service) DeleteAdminModelDirectoryCategory(actor *model.User, id string) error {
	if err := s.RequireAdmin(actor); err != nil {
		return err
	}
	if _, err := s.repo.ModelDirectoryCategory(id); err != nil {
		return BadAuthRequest("目录不存在")
	}
	children, models, err := s.repo.ModelDirectoryCategoryUsage(id)
	if err != nil {
		return err
	}
	if children > 0 || models > 0 {
		return BadAuthRequest("目录仍被子目录或前台模型使用，无法删除")
	}
	if err := s.repo.DeleteModelDirectoryCategory(id); err != nil && err != gorm.ErrRecordNotFound {
		return err
	}
	return nil
}
