package model

import "time"

// DouyinHotItem stores a synchronized trending Douyin commerce video.
// Blocking sets Blocked=true rather than deleting so existing replications remain readable.
type DouyinHotItem struct {
	ID                    string     `json:"id" gorm:"primaryKey;size:36"`
	ExternalID            string     `json:"externalId" gorm:"size:120;not null;uniqueIndex:idx_douyin_hot_external"`
	Category              string     `json:"category" gorm:"size:64;not null;index:idx_douyin_hot_list,priority:2"`
	Title                 string     `json:"title" gorm:"size:500;not null"`
	AuthorName            string     `json:"authorName,omitempty" gorm:"size:160"`
	AuthorAvatarURL       string     `json:"authorAvatarUrl,omitempty" gorm:"size:800"`
	VideoURL              string     `json:"videoUrl,omitempty" gorm:"type:text"`
	CoverURL              string     `json:"coverUrl,omitempty" gorm:"type:text"`
	CoverResourceID       string     `json:"coverResourceId,omitempty" gorm:"size:36;index"`
	CachedVideoResourceID string     `json:"cachedVideoResourceId,omitempty" gorm:"size:36;index"`
	DurationMs            int64      `json:"durationMs" gorm:"not null;default:0"`
	SalesScore            float64    `json:"salesScore" gorm:"not null;default:0;index"`
	DiggCount             int64      `json:"diggCount" gorm:"not null;default:0;index"`
	CommentCount          int64      `json:"commentCount" gorm:"not null;default:0"`
	ShareCount            int64      `json:"shareCount" gorm:"not null;default:0"`
	Blocked               bool       `json:"blocked" gorm:"not null;default:false;index:idx_douyin_hot_list,priority:1"`
	RawJSON               string     `json:"rawJson,omitempty" gorm:"type:text"`
	PublishedAt           *time.Time `json:"publishedAt,omitempty" gorm:"index:idx_douyin_hot_list,priority:3"`
	SyncedAt              *time.Time `json:"syncedAt,omitempty"`
	CreatedAt             time.Time  `json:"createdAt"`
	UpdatedAt             time.Time  `json:"updatedAt"`
}

func (DouyinHotItem) TableName() string { return "douyin_hot_items" }

// DouyinHotAnalysis stores the structured breakdown report for a DouyinHotItem.
type DouyinHotAnalysis struct {
	ID                string    `json:"id" gorm:"primaryKey;size:36"`
	ItemID            string    `json:"itemId" gorm:"size:36;not null;uniqueIndex"`
	Summary           string    `json:"summary,omitempty" gorm:"type:text"`
	HooksJSON         string    `json:"hooksJson,omitempty" gorm:"type:text"`
	ScriptOutlineJSON string    `json:"scriptOutlineJson,omitempty" gorm:"type:text"`
	MetricsJSON       string    `json:"metricsJson,omitempty" gorm:"type:text"`
	RawJSON           string    `json:"rawJson,omitempty" gorm:"type:text"`
	Status            string    `json:"status" gorm:"size:24;not null;default:'ready';index"`
	CreatedAt         time.Time `json:"createdAt"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

func (DouyinHotAnalysis) TableName() string { return "douyin_hot_analyses" }

// DouyinSyncConfig configures scheduled sync frequency for a Douyin hot category.
type DouyinSyncConfig struct {
	ID              string     `json:"id" gorm:"primaryKey;size:36"`
	Category        string     `json:"category" gorm:"size:64;not null;uniqueIndex"`
	Label           string     `json:"label,omitempty" gorm:"size:120"`
	Enabled         bool       `json:"enabled" gorm:"not null;default:true;index"`
	IntervalMinutes int        `json:"intervalMinutes" gorm:"not null;default:60"`
	MaxItems        int        `json:"maxItems" gorm:"not null;default:50"`
	ParamsJSON      string     `json:"paramsJson,omitempty" gorm:"type:text"`
	LastSyncedAt    *time.Time `json:"lastSyncedAt,omitempty"`
	CreatedAt       time.Time  `json:"createdAt"`
	UpdatedAt       time.Time  `json:"updatedAt"`
}

func (DouyinSyncConfig) TableName() string { return "douyin_sync_configs" }

// DouyinSyncRun records a single scheduled or manual Douyin sync execution log.
type DouyinSyncRun struct {
	ID            string     `json:"id" gorm:"primaryKey;size:36"`
	Category      string     `json:"category,omitempty" gorm:"size:64;index"`
	TriggerType   string     `json:"triggerType" gorm:"size:24;not null;default:'scheduled'"`
	Status        string     `json:"status" gorm:"size:24;not null;default:'running';index"`
	FetchedCount  int        `json:"fetchedCount" gorm:"not null;default:0"`
	UpsertedCount int        `json:"upsertedCount" gorm:"not null;default:0"`
	ErrorMessage  string     `json:"errorMessage,omitempty" gorm:"type:text"`
	StartedAt     time.Time  `json:"startedAt" gorm:"index"`
	FinishedAt    *time.Time `json:"finishedAt,omitempty"`
	CreatedAt     time.Time  `json:"createdAt"`
}

func (DouyinSyncRun) TableName() string { return "douyin_sync_runs" }

// DouyinUserBookmark tracks which hot items a user bookmarked.
type DouyinUserBookmark struct {
	ID        string    `json:"id" gorm:"primaryKey;size:36"`
	UserID    string    `json:"userId" gorm:"size:36;not null;uniqueIndex:idx_douyin_bookmark_user_item,priority:1;index"`
	ItemID    string    `json:"itemId" gorm:"size:36;not null;uniqueIndex:idx_douyin_bookmark_user_item,priority:2;index"`
	CreatedAt time.Time `json:"createdAt"`
}

func (DouyinUserBookmark) TableName() string { return "douyin_user_bookmarks" }
