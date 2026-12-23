package model

import "time"

const (
	VideoReplicationStatusDraft     = "draft"
	VideoReplicationStatusPending   = "pending"
	VideoReplicationStatusQueued    = "queued"
	VideoReplicationStatusRunning   = "running"
	VideoReplicationStatusSucceeded = "succeeded"
	VideoReplicationStatusCompleted = "completed"
	VideoReplicationStatusFailed    = "failed"
	VideoReplicationStatusCanceled  = "canceled"
)

// VideoReplicationProject represents a viral video 1:1 product-swap replication project.
type VideoReplicationProject struct {
	ID                   string    `json:"id" gorm:"primaryKey;size:36"`
	UserID               string    `json:"userId" gorm:"size:36;not null;index:idx_vr_proj_user_updated,priority:1"`
	Title                string    `json:"title" gorm:"size:200;not null"`
	SourceType           string    `json:"sourceType" gorm:"size:32;not null;default:'upload'"`
	SourceURL            string    `json:"sourceUrl,omitempty" gorm:"type:text"`
	DouyinItemID         string    `json:"douyinItemId,omitempty" gorm:"size:36;index"`
	SourceResourceID     string    `json:"sourceResourceId,omitempty" gorm:"size:36;index"`
	SourceDurationMs     int64     `json:"sourceDurationMs" gorm:"not null;default:0"`
	SourceSizeBytes      int64     `json:"sourceSizeBytes" gorm:"not null;default:0"`
	ProductName          string    `json:"productName,omitempty" gorm:"size:200"`
	ProductResourcesJSON string    `json:"productResourcesJson,omitempty" gorm:"type:text"`
	PackageText          string    `json:"packageText,omitempty" gorm:"type:text"`
	BriefJSON            string    `json:"briefJson,omitempty" gorm:"type:text"`
	PackageVerified      bool      `json:"packageVerified" gorm:"-"`
	Status               string    `json:"status" gorm:"size:24;not null;default:'draft';index"`
	CreatedAt            time.Time `json:"createdAt"`
	UpdatedAt            time.Time `json:"updatedAt" gorm:"index:idx_vr_proj_user_updated,priority:2"`
}

func (VideoReplicationProject) TableName() string { return "video_replication_projects" }

// VideoReplicationAnalysis records a leased reference-video analysis job.
type VideoReplicationAnalysis struct {
	ID             string     `json:"id" gorm:"primaryKey;size:36"`
	ProjectID      string     `json:"projectId" gorm:"size:36;not null;index"`
	UserID         string     `json:"userId" gorm:"size:36;not null;index"`
	Status         string     `json:"status" gorm:"size:24;not null;default:'queued';index:idx_vr_analysis_status_lease,priority:1"`
	BillingOrderID string     `json:"-" gorm:"size:36;index"`
	ResultJSON     string     `json:"resultJson,omitempty" gorm:"type:text"`
	ErrorCode      string     `json:"errorCode,omitempty" gorm:"size:64"`
	ErrorMessage   string     `json:"errorMessage,omitempty" gorm:"type:text"`
	LeaseOwner     string     `json:"-" gorm:"size:120;index"`
	LeaseExpiresAt *time.Time `json:"-" gorm:"index:idx_vr_analysis_status_lease,priority:2"`
	CreatedAt      time.Time  `json:"createdAt"`
	UpdatedAt      time.Time  `json:"updatedAt"`
	FinishedAt     *time.Time `json:"finishedAt,omitempty"`
}

func (VideoReplicationAnalysis) TableName() string { return "video_replication_analyses" }

// VideoReplicationRun represents one versioned replication execution for a project.
// Active uniqueness per project is enforced by partial unique index idx_video_replication_run_active.
// Callers must populate a UUID for IdempotencyKey when empty so (user_id, idempotency_key) stays unique.
type VideoReplicationRun struct {
	ID                   string     `json:"id" gorm:"primaryKey;size:36"`
	ProjectID            string     `json:"projectId" gorm:"size:36;not null;index"`
	UserID               string     `json:"userId" gorm:"size:36;not null;uniqueIndex:idx_vr_run_idem,priority:1;index"`
	IdempotencyKey       string     `json:"idempotencyKey" gorm:"size:160;not null;uniqueIndex:idx_vr_run_idem,priority:2"`
	Version              int        `json:"version" gorm:"not null;default:1"`
	IsActive             bool       `json:"isActive" gorm:"not null;default:false;index"`
	VoiceID              string     `json:"voiceId,omitempty" gorm:"size:36;index"`
	VideoModelID         string     `json:"videoModelId,omitempty" gorm:"size:64"`
	Status               string     `json:"status" gorm:"size:24;not null;default:'pending';index"`
	SegmentCount         int        `json:"segmentCount" gorm:"not null;default:0"`
	SucceededCount       int        `json:"succeededCount" gorm:"not null;default:0"`
	FailedCount          int        `json:"failedCount" gorm:"not null;default:0"`
	MergedResourceID     string     `json:"mergedResourceId,omitempty" gorm:"size:36;index"`
	ComparisonResourceID string     `json:"comparisonResourceId,omitempty" gorm:"size:36;index"`
	ConfigJSON           string     `json:"configJson,omitempty" gorm:"type:text"`
	ErrorCode            string     `json:"errorCode,omitempty" gorm:"size:64"`
	ErrorMessage         string     `json:"errorMessage,omitempty" gorm:"type:text"`
	CreatedAt            time.Time  `json:"createdAt"`
	UpdatedAt            time.Time  `json:"updatedAt"`
	FinishedAt           *time.Time `json:"finishedAt,omitempty"`
}

func (VideoReplicationRun) TableName() string { return "video_replication_runs" }

// VideoReplicationSegment represents one versioned segment in a replication run.
// Active uniqueness per (run_id, segment_index) is enforced by partial unique index idx_vr_seg_active.
type VideoReplicationSegment struct {
	ID                  string     `json:"id" gorm:"primaryKey;size:36"`
	RunID               string     `json:"runId" gorm:"size:36;not null;uniqueIndex:idx_vr_seg_version,priority:1;index"`
	ProjectID           string     `json:"projectId" gorm:"size:36;not null;index"`
	UserID              string     `json:"userId" gorm:"size:36;not null;index"`
	SegmentIndex        int        `json:"segmentIndex" gorm:"not null;uniqueIndex:idx_vr_seg_version,priority:2"`
	Version             int        `json:"version" gorm:"not null;default:1;uniqueIndex:idx_vr_seg_version,priority:3"`
	IsActive            bool       `json:"isActive" gorm:"not null;default:false;index"`
	TaskID              string     `json:"taskId,omitempty" gorm:"size:36;index"`
	BillingOrderID      string     `json:"-" gorm:"size:36;index"`
	VideoModelID        string     `json:"videoModelId,omitempty" gorm:"size:64"`
	Prompt              string     `json:"prompt,omitempty" gorm:"type:text"`
	ScriptText          string     `json:"scriptText,omitempty" gorm:"type:text"`
	StartMs             int64      `json:"startMs" gorm:"not null;default:0"`
	EndMs               int64      `json:"endMs" gorm:"not null;default:0"`
	DurationMs          int64      `json:"durationMs" gorm:"not null;default:0"`
	ReferenceResourceID string     `json:"referenceResourceId,omitempty" gorm:"size:36;index"`
	PaddedResourceID    string     `json:"paddedResourceId,omitempty" gorm:"size:36;index"`
	OutputResourceID    string     `json:"outputResourceId,omitempty" gorm:"size:36;index"`
	AudioResourceID     string     `json:"audioResourceId,omitempty" gorm:"size:36;index"`
	ParamsJSON          string     `json:"paramsJson,omitempty" gorm:"type:text"`
	Status              string     `json:"status" gorm:"size:24;not null;default:'pending';index"`
	UnitMicrocredits    int64      `json:"unitMicrocredits" gorm:"not null;default:0"`
	ErrorCode           string     `json:"errorCode,omitempty" gorm:"size:64"`
	ErrorMessage        string     `json:"errorMessage,omitempty" gorm:"type:text"`
	CreatedAt           time.Time  `json:"createdAt"`
	UpdatedAt           time.Time  `json:"updatedAt"`
	FinishedAt          *time.Time `json:"finishedAt,omitempty"`
}

func (VideoReplicationSegment) TableName() string { return "video_replication_segments" }

// VideoReplicationRunEvent stores append-only events whose auto-increment ID serves
// as the strictly monotonic SSE replay cursor (seq).
type VideoReplicationRunEvent struct {
	ID           uint64    `json:"id" gorm:"primaryKey;autoIncrement"`
	RunID        string    `json:"runId" gorm:"size:36;not null;index:idx_vr_run_events_run_id,priority:1"`
	UserID       string    `json:"userId" gorm:"size:36;not null;index"`
	EventType    string    `json:"eventType" gorm:"size:64;not null;index"`
	SegmentIndex *int      `json:"segmentIndex,omitempty"`
	PayloadJSON  string    `json:"payloadJson" gorm:"type:text;not null"`
	CreatedAt    time.Time `json:"createdAt" gorm:"not null"`
}

func (VideoReplicationRunEvent) TableName() string { return "video_replication_run_events" }

// VideoReplicationVoice stores user-owned or cloned voice profiles for replication.
type VideoReplicationVoice struct {
	ID               string     `json:"id" gorm:"primaryKey;size:36"`
	UserID           string     `json:"userId" gorm:"size:36;not null;index"`
	Name             string     `json:"name" gorm:"size:120;not null"`
	Provider         string     `json:"provider,omitempty" gorm:"size:48"`
	ProviderVoiceID  string     `json:"providerVoiceId,omitempty" gorm:"size:160"`
	SampleResourceID string     `json:"sampleResourceId,omitempty" gorm:"size:36;index"`
	DurationMs       int64      `json:"durationMs" gorm:"not null;default:0"`
	ConsentConfirmed bool       `json:"consentConfirmed" gorm:"not null;default:false"`
	ConsentAt        *time.Time `json:"consentAt,omitempty"`
	MetadataJSON     string     `json:"metadataJson,omitempty" gorm:"type:text"`
	Status           string     `json:"status" gorm:"size:24;not null;default:'ready';index"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
}

func (VideoReplicationVoice) TableName() string { return "video_replication_voices" }
