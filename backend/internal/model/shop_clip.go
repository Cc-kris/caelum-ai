package model

import "time"

const (
	ShopClipAttemptStatusQueued    = "queued"
	ShopClipAttemptStatusRunning   = "running"
	ShopClipAttemptStatusSucceeded = "succeeded"
	ShopClipAttemptStatusFailed    = "failed"
	ShopClipAttemptStatusCanceled  = "canceled"
)

// ShopClipProject represents a Douyin direct-publish video packaging project.
type ShopClipProject struct {
	ID               string    `json:"id" gorm:"primaryKey;size:36"`
	UserID           string    `json:"userId" gorm:"size:36;not null;index:idx_shop_clip_proj_user_updated,priority:1"`
	Title            string    `json:"title" gorm:"size:200;not null"`
	BgmResourceID    string    `json:"bgmResourceId,omitempty" gorm:"size:36;index"`
	OutputResourceID string    `json:"outputResourceId,omitempty" gorm:"size:36;index"`
	SubtitlesJSON    string    `json:"subtitlesJson,omitempty" gorm:"type:text"`
	ConfigJSON       string    `json:"configJson,omitempty" gorm:"type:text"`
	TotalDurationMs  int64     `json:"totalDurationMs" gorm:"not null;default:0"`
	Status           string    `json:"status" gorm:"size:24;not null;default:'draft';index"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt" gorm:"index:idx_shop_clip_proj_user_updated,priority:2"`
}

func (ShopClipProject) TableName() string { return "shop_clip_projects" }

// ShopClipResource binds an ordered media segment to a ShopClipProject.
type ShopClipResource struct {
	ID          string    `json:"id" gorm:"primaryKey;size:36"`
	ProjectID   string    `json:"projectId" gorm:"size:36;not null;index:idx_shop_clip_res_proj_order,priority:1"`
	UserID      string    `json:"userId" gorm:"size:36;not null;index"`
	ResourceID  string    `json:"resourceId" gorm:"size:36;not null;index"`
	Kind        string    `json:"kind" gorm:"size:24;not null;default:'video'"`
	SortOrder   int       `json:"sortOrder" gorm:"not null;default:0;index:idx_shop_clip_res_proj_order,priority:2"`
	TrimStartMs int64     `json:"trimStartMs" gorm:"not null;default:0"`
	TrimEndMs   int64     `json:"trimEndMs" gorm:"not null;default:0"`
	DurationMs  int64     `json:"durationMs" gorm:"not null;default:0"`
	CaptionText string    `json:"captionText,omitempty" gorm:"type:text"`
	ParamsJSON  string    `json:"paramsJson,omitempty" gorm:"type:text"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

func (ShopClipResource) TableName() string { return "shop_clip_resources" }

// ShopClipAttempt tracks a leased FFmpeg rendering attempt for a ShopClipProject.
type ShopClipAttempt struct {
	ID                 string     `json:"id" gorm:"primaryKey;size:36"`
	ProjectID          string     `json:"projectId" gorm:"size:36;not null;index:idx_shop_clip_att_proj_status,priority:1"`
	UserID             string     `json:"userId" gorm:"size:36;not null;index"`
	Status             string     `json:"status" gorm:"size:24;not null;default:'queued';index:idx_shop_clip_att_proj_status,priority:2;index:idx_shop_clip_att_status_lease,priority:1"`
	Progress           int        `json:"progress" gorm:"not null;default:0"`
	OutputResourceID   string     `json:"outputResourceId,omitempty" gorm:"size:36;index"`
	ConfigSnapshotJSON string     `json:"configSnapshotJson,omitempty" gorm:"type:text"`
	ErrorCode          string     `json:"errorCode,omitempty" gorm:"size:64"`
	ErrorMessage       string     `json:"errorMessage,omitempty" gorm:"type:text"`
	LeaseOwner         string     `json:"-" gorm:"size:120;index"`
	LeaseExpiresAt     *time.Time `json:"-" gorm:"index:idx_shop_clip_att_status_lease,priority:2"`
	CreatedAt          time.Time  `json:"createdAt"`
	UpdatedAt          time.Time  `json:"updatedAt"`
	FinishedAt         *time.Time `json:"finishedAt,omitempty"`
}

func (ShopClipAttempt) TableName() string { return "shop_clip_attempts" }
