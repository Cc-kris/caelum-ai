package model

import "time"

const (
	MarketingScheduleStatusDraft               = "draft"
	MarketingScheduleStatusScheduled           = "scheduled"
	MarketingScheduleStatusWaitingDevice       = "waiting_device"
	MarketingScheduleStatusDispatched          = "dispatched"
	MarketingScheduleStatusAwaitingUserConfirm = "awaiting_user_confirm"
	MarketingScheduleStatusPublished           = "published"
	MarketingScheduleStatusFailed              = "failed"
	MarketingScheduleStatusExpired             = "expired"
	MarketingScheduleStatusCanceled            = "canceled"

	MarketingDeviceStatusActive  = "active"
	MarketingDeviceStatusRevoked = "revoked"

	MarketingPairingStatusPending  = "pending"
	MarketingPairingStatusConsumed = "consumed"
	MarketingPairingStatusExpired  = "expired"

	PublishJobStatusPending             = "pending"
	PublishJobStatusClaimed             = "claimed"
	PublishJobStatusPublishing          = "publishing"
	PublishJobStatusAwaitingUserConfirm = "awaiting_user_confirm"
	PublishJobStatusPublished           = "published"
	PublishJobStatusFailed              = "failed"
	PublishJobStatusExpired             = "expired"
	PublishJobStatusCanceled            = "canceled"

	DeviceOfflineGracePeriod = 30 * time.Minute
	UserConfirmGracePeriod   = 15 * time.Minute
)

// MarketingPlatformConfig stores rules and availability for a supported publish platform.
type MarketingPlatformConfig struct {
	ID          string    `json:"id" gorm:"primaryKey;size:36"`
	PlatformKey string    `json:"platformKey" gorm:"size:48;not null;uniqueIndex"`
	Name        string    `json:"name" gorm:"size:80;not null"`
	Enabled     bool      `json:"enabled" gorm:"not null;default:true;index"`
	SortOrder   int       `json:"sortOrder" gorm:"not null;default:0"`
	RulesJSON   string    `json:"rulesJson,omitempty" gorm:"type:text"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

func (MarketingPlatformConfig) TableName() string { return "marketing_platform_configs" }

// MarketingModelSetting stores admin-configured copy/cover generation models per scope.
type MarketingModelSetting struct {
	ID           string    `json:"id" gorm:"primaryKey;size:36"`
	Scope        string    `json:"scope" gorm:"size:64;not null;uniqueIndex"`
	CopyModelID  string    `json:"copyModelId,omitempty" gorm:"size:64"`
	CoverModelID string    `json:"coverModelId,omitempty" gorm:"size:64"`
	ConfigJSON   string    `json:"configJson,omitempty" gorm:"type:text"`
	UpdatedBy    string    `json:"updatedBy,omitempty" gorm:"size:36"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

func (MarketingModelSetting) TableName() string { return "marketing_model_settings" }

// MarketingCampaign groups assets and per-platform drafts for a multi-platform publish.
type MarketingCampaign struct {
	ID             string    `json:"id" gorm:"primaryKey;size:36"`
	UserID         string    `json:"userId" gorm:"size:36;not null;index:idx_mkt_campaign_user_updated,priority:1"`
	Title          string    `json:"title" gorm:"size:200;not null"`
	ProductSummary string    `json:"productSummary,omitempty" gorm:"type:text"`
	SourceJSON     string    `json:"sourceJson,omitempty" gorm:"type:text"`
	Status         string    `json:"status" gorm:"size:24;not null;default:'draft';index"`
	CreatedAt      time.Time `json:"createdAt"`
	UpdatedAt      time.Time `json:"updatedAt" gorm:"index:idx_mkt_campaign_user_updated,priority:2"`
}

func (MarketingCampaign) TableName() string { return "marketing_campaigns" }

// MarketingAsset links a Resource into a MarketingCampaign.
type MarketingAsset struct {
	ID           string    `json:"id" gorm:"primaryKey;size:36"`
	CampaignID   string    `json:"campaignId" gorm:"size:36;not null;index"`
	UserID       string    `json:"userId" gorm:"size:36;not null;index"`
	ResourceID   string    `json:"resourceId" gorm:"size:36;not null;index"`
	Kind         string    `json:"kind" gorm:"size:24;not null;default:'image'"`
	SortOrder    int       `json:"sortOrder" gorm:"not null;default:0"`
	MetadataJSON string    `json:"metadataJson,omitempty" gorm:"type:text"`
	CreatedAt    time.Time `json:"createdAt"`
}

func (MarketingAsset) TableName() string { return "marketing_assets" }

// MarketingPlatformDraft stores platform-adapted copy, tags, and cover for a campaign.
type MarketingPlatformDraft struct {
	ID              string    `json:"id" gorm:"primaryKey;size:36"`
	CampaignID      string    `json:"campaignId" gorm:"size:36;not null;uniqueIndex:idx_mkt_draft_campaign_platform,priority:1"`
	PlatformKey     string    `json:"platformKey" gorm:"size:48;not null;uniqueIndex:idx_mkt_draft_campaign_platform,priority:2"`
	UserID          string    `json:"userId" gorm:"size:36;not null;index"`
	Title           string    `json:"title,omitempty" gorm:"size:300"`
	Content         string    `json:"content,omitempty" gorm:"type:text"`
	TagsJSON        string    `json:"tagsJson,omitempty" gorm:"type:text"`
	CoverResourceID string    `json:"coverResourceId,omitempty" gorm:"size:36;index"`
	ExtraJSON       string    `json:"extraJson,omitempty" gorm:"type:text"`
	Version         int       `json:"version" gorm:"not null;default:1"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

func (MarketingPlatformDraft) TableName() string { return "marketing_platform_drafts" }

// MarketingDevice represents a paired browser extension instance.
// Only the SHA-256 hex digest of the bearer token is stored in TokenHash.
type MarketingDevice struct {
	ID               string     `json:"id" gorm:"primaryKey;size:36"`
	UserID           string     `json:"userId" gorm:"size:36;not null;index:idx_mkt_device_user_status,priority:1"`
	DeviceName       string     `json:"deviceName" gorm:"size:160;not null"`
	BrowserInfo      string     `json:"browserInfo,omitempty" gorm:"size:240"`
	ExtensionVersion string     `json:"extensionVersion,omitempty" gorm:"size:48"`
	TokenHash        string     `json:"-" gorm:"size:64;not null;uniqueIndex"`
	TokenExpiresAt   time.Time  `json:"tokenExpiresAt" gorm:"not null;index"`
	LastSeenAt       *time.Time `json:"lastSeenAt,omitempty" gorm:"index"`
	Status           string     `json:"status" gorm:"size:24;not null;default:'active';index:idx_mkt_device_user_status,priority:2"`
	RevokedAt        *time.Time `json:"revokedAt,omitempty"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
}

func (MarketingDevice) TableName() string { return "marketing_devices" }

// MarketingDevicePairing stores a one-time short-lived device pairing code.
type MarketingDevicePairing struct {
	ID         string     `json:"id" gorm:"primaryKey;size:36"`
	UserID     string     `json:"userId" gorm:"size:36;not null;index"`
	Code       string     `json:"code" gorm:"size:16;not null;uniqueIndex"`
	DeviceID   string     `json:"deviceId,omitempty" gorm:"size:36;index"`
	Status     string     `json:"status" gorm:"size:24;not null;default:'pending';index:idx_mkt_pairing_status_exp,priority:1"`
	ExpiresAt  time.Time  `json:"expiresAt" gorm:"not null;index:idx_mkt_pairing_status_exp,priority:2"`
	ConsumedAt *time.Time `json:"consumedAt,omitempty"`
	CreatedAt  time.Time  `json:"createdAt"`
	UpdatedAt  time.Time  `json:"updatedAt"`
}

func (MarketingDevicePairing) TableName() string { return "marketing_device_pairings" }

// PublishSchedule tracks a scheduled multi-platform publish bound to a target device.
// GraceExpiresAt enforces the 30-minute offline grace window before expiring.
type PublishSchedule struct {
	ID               string     `json:"id" gorm:"primaryKey;size:36"`
	UserID           string     `json:"userId" gorm:"size:36;not null;index:idx_pub_sched_user_time,priority:1"`
	CampaignID       string     `json:"campaignId" gorm:"size:36;not null;index"`
	DraftID          string     `json:"draftId,omitempty" gorm:"size:36;index"`
	PlatformKey      string     `json:"platformKey" gorm:"size:48;not null;index"`
	DeviceID         string     `json:"deviceId" gorm:"size:36;not null;index"`
	Status           string     `json:"status" gorm:"size:32;not null;default:'scheduled';index:idx_pub_sched_status_time,priority:1"`
	ScheduledAt      time.Time  `json:"scheduledAt" gorm:"not null;index:idx_pub_sched_user_time,priority:2;index:idx_pub_sched_status_time,priority:2"`
	GraceExpiresAt   *time.Time `json:"graceExpiresAt,omitempty" gorm:"index"`
	ConfirmExpiresAt *time.Time `json:"confirmExpiresAt,omitempty" gorm:"index"`
	PublishedAt      *time.Time `json:"publishedAt,omitempty"`
	PublishedURL     string     `json:"publishedUrl,omitempty" gorm:"type:text"`
	ErrorMessage     string     `json:"errorMessage,omitempty" gorm:"type:text"`
	PayloadJSON      string     `json:"payloadJson,omitempty" gorm:"type:text"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
}

func (PublishSchedule) TableName() string { return "publish_schedules" }

// PublishJob is a single device-executable publish task dispatched from a PublishSchedule.
type PublishJob struct {
	ID           string     `json:"id" gorm:"primaryKey;size:36"`
	ScheduleID   string     `json:"scheduleId" gorm:"size:36;not null;index"`
	UserID       string     `json:"userId" gorm:"size:36;not null;index"`
	DeviceID     string     `json:"deviceId" gorm:"size:36;not null;index:idx_pub_job_device_status,priority:1"`
	CampaignID   string     `json:"campaignId,omitempty" gorm:"size:36;index"`
	PlatformKey  string     `json:"platformKey" gorm:"size:48;not null;index"`
	Status       string     `json:"status" gorm:"size:32;not null;default:'pending';index:idx_pub_job_device_status,priority:2"`
	Attempt      int        `json:"attempt" gorm:"not null;default:0"`
	PayloadJSON  string     `json:"payloadJson,omitempty" gorm:"type:text"`
	PublishedURL string     `json:"publishedUrl,omitempty" gorm:"type:text"`
	ErrorMessage string     `json:"errorMessage,omitempty" gorm:"type:text"`
	ClaimedAt    *time.Time `json:"claimedAt,omitempty"`
	CompletedAt  *time.Time `json:"completedAt,omitempty"`
	CreatedAt    time.Time  `json:"createdAt"`
	UpdatedAt    time.Time  `json:"updatedAt"`
}

func (PublishJob) TableName() string { return "publish_jobs" }

// PublishJobLog stores structured execution logs for a PublishJob.
type PublishJobLog struct {
	ID          string    `json:"id" gorm:"primaryKey;size:36"`
	JobID       string    `json:"jobId" gorm:"size:36;not null;index"`
	ScheduleID  string    `json:"scheduleId,omitempty" gorm:"size:36;index"`
	Level       string    `json:"level" gorm:"size:16;not null;default:'info'"`
	Step        string    `json:"step,omitempty" gorm:"size:64"`
	Message     string    `json:"message,omitempty" gorm:"type:text"`
	PayloadJSON string    `json:"payloadJson,omitempty" gorm:"type:text"`
	CreatedAt   time.Time `json:"createdAt" gorm:"not null"`
}

func (PublishJobLog) TableName() string { return "publish_job_logs" }
