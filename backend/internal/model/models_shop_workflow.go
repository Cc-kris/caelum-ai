package model

import "time"

const (
	ShopWorkflowStatusPending  = "pending"
	ShopWorkflowStatusApproved = "approved"
	ShopWorkflowStatusRejected = "rejected"
	ShopWorkflowStatusOffline  = "offline"
)

// ShopWorkflowSubmission stores a user-submitted commerce workflow template with
// a sanitized snapshot JSON so approved clones never leak private resources.
type ShopWorkflowSubmission struct {
	ID                   string     `json:"id" gorm:"primaryKey;size:36"`
	UserID               string     `json:"userId" gorm:"size:36;not null;index:idx_shop_wf_sub_user_created,priority:1"`
	CanvasProjectID      string     `json:"canvasProjectId,omitempty" gorm:"size:36;index"`
	Title                string     `json:"title" gorm:"size:160;not null"`
	Category             string     `json:"category" gorm:"size:64;not null;index"`
	TagsJSON             string     `json:"tagsJson,omitempty" gorm:"type:text"`
	Description          string     `json:"description,omitempty" gorm:"type:text"`
	CoverResourceID      string     `json:"coverResourceId,omitempty" gorm:"size:36;index"`
	SnapshotJSON         string     `json:"snapshotJson" gorm:"type:text;not null"`
	PublicAssetsApproved bool       `json:"publicAssetsApproved" gorm:"not null;default:false"`
	Status               string     `json:"status" gorm:"size:24;not null;default:'pending';index:idx_shop_wf_sub_status_featured,priority:1"`
	Featured             bool       `json:"featured" gorm:"not null;default:false;index:idx_shop_wf_sub_status_featured,priority:2"`
	SortOrder            int        `json:"sortOrder" gorm:"not null;default:0"`
	UseCount             int64      `json:"useCount" gorm:"not null;default:0"`
	ReviewNote           string     `json:"reviewNote,omitempty" gorm:"type:text"`
	ReviewedBy           string     `json:"reviewedBy,omitempty" gorm:"size:36"`
	ReviewedAt           *time.Time `json:"reviewedAt,omitempty"`
	CreatedAt            time.Time  `json:"createdAt" gorm:"index:idx_shop_wf_sub_user_created,priority:2"`
	UpdatedAt            time.Time  `json:"updatedAt"`
}

func (ShopWorkflowSubmission) TableName() string { return "shop_workflow_submissions" }

// ShopWorkflowCatalogState stores admin overrides and clone counters for built-in
// official commerce workflow templates.
type ShopWorkflowCatalogState struct {
	WorkflowKey      string    `json:"workflowKey" gorm:"primaryKey;size:120"`
	Enabled          bool      `json:"enabled" gorm:"not null;default:true;index"`
	Featured         bool      `json:"featured" gorm:"not null;default:false;index"`
	SortOrder        int       `json:"sortOrder" gorm:"not null;default:0;index"`
	OverrideCategory string    `json:"overrideCategory,omitempty" gorm:"size:64"`
	UseCount         int64     `json:"useCount" gorm:"not null;default:0"`
	UpdatedBy        string    `json:"updatedBy,omitempty" gorm:"size:36"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
}

func (ShopWorkflowCatalogState) TableName() string { return "shop_workflow_catalog_states" }
