package model

import "time"

const (
	ShopBatchSourceImages = "images"
	ShopBatchSourceCSV    = "csv"
	ShopBatchSourceXLSX   = "xlsx"

	ShopBatchStatusPending       = "pending"
	ShopBatchStatusRunning       = "running"
	ShopBatchStatusCompleted     = "completed"
	ShopBatchStatusPartialFailed = "partial_failed"
	ShopBatchStatusFailed        = "failed"
	ShopBatchStatusCanceled      = "canceled"

	EcommerceExecutionStatusPending   = "pending"
	EcommerceExecutionStatusQueued    = "queued"
	EcommerceExecutionStatusRunning   = "running"
	EcommerceExecutionStatusSucceeded = "succeeded"
	EcommerceExecutionStatusFailed    = "failed"
	EcommerceExecutionStatusCanceled  = "canceled"
)

// EcommerceExecution records a single queued/dispatched commerce image execution
// item so batch dispatchers can respect ActiveTaskLimit without failing callers.
type EcommerceExecution struct {
	ID                 string     `json:"id" gorm:"primaryKey;size:36"`
	UserID             string     `json:"userId" gorm:"size:36;not null;index;index:idx_ecommerce_exec_user_status,priority:1"`
	ProjectID          string     `json:"projectId,omitempty" gorm:"size:36;index"`
	RoundID            string     `json:"roundId,omitempty" gorm:"size:64;index"`
	PageID             string     `json:"pageId,omitempty" gorm:"size:64;index"`
	SourceModule       string     `json:"sourceModule" gorm:"size:32;not null;default:'ecommerce';index"`
	Mode               string     `json:"mode,omitempty" gorm:"size:32;index"`
	TaskID             string     `json:"taskId,omitempty" gorm:"size:36;index"`
	BillingOrderID     string     `json:"-" gorm:"size:36;index"`
	ResourceID         string     `json:"resourceId,omitempty" gorm:"size:36;index"`
	LogicalModelID     string     `json:"logicalModelId,omitempty" gorm:"size:64"`
	ChannelModelID     string     `json:"channelModelId,omitempty" gorm:"size:64"`
	Prompt             string     `json:"prompt,omitempty" gorm:"type:text"`
	NegativePrompt     string     `json:"negativePrompt,omitempty" gorm:"type:text"`
	Ratio              string     `json:"ratio,omitempty" gorm:"size:24"`
	Resolution         string     `json:"resolution,omitempty" gorm:"size:24"`
	InputResourcesJSON string     `json:"inputResourcesJson,omitempty" gorm:"type:text"`
	ParamsJSON         string     `json:"paramsJson,omitempty" gorm:"type:text"`
	IdempotencyKey     string     `json:"idempotencyKey,omitempty" gorm:"size:160;index"`
	Status             string     `json:"status" gorm:"size:24;not null;default:'pending';index;index:idx_ecommerce_exec_user_status,priority:2"`
	ErrorCode          string     `json:"errorCode,omitempty" gorm:"size:64"`
	ErrorMessage       string     `json:"errorMessage,omitempty" gorm:"type:text"`
	UnitMicrocredits   int64      `json:"unitMicrocredits" gorm:"not null;default:0"`
	CreatedAt          time.Time  `json:"createdAt"`
	UpdatedAt          time.Time  `json:"updatedAt"`
	FinishedAt         *time.Time `json:"finishedAt,omitempty"`
}

func (EcommerceExecution) TableName() string { return "ecommerce_executions" }

// ShopBatchJob represents a batch image generation job.
// SourceType supports "images", "csv", and "xlsx".
type ShopBatchJob struct {
	ID                    string     `json:"id" gorm:"primaryKey;size:36"`
	UserID                string     `json:"userId" gorm:"size:36;not null;uniqueIndex:idx_shop_batch_job_idem,priority:1;index:idx_shop_batch_job_user_status,priority:1"`
	IdempotencyKey        string     `json:"idempotencyKey" gorm:"size:160;not null;uniqueIndex:idx_shop_batch_job_idem,priority:2"`
	Title                 string     `json:"title" gorm:"size:200;not null"`
	SourceType            string     `json:"sourceType" gorm:"size:16;not null;default:'images'"`
	LogicalModelID        string     `json:"logicalModelId,omitempty" gorm:"size:64"`
	ChannelModelID        string     `json:"channelModelId,omitempty" gorm:"size:64"`
	CommonConfigJSON      string     `json:"commonConfigJson,omitempty" gorm:"type:text"`
	Status                string     `json:"status" gorm:"size:24;not null;default:'running';index:idx_shop_batch_job_user_status,priority:2"`
	TotalCount            int        `json:"totalCount" gorm:"not null;default:0"`
	SucceededCount        int        `json:"succeededCount" gorm:"not null;default:0"`
	FailedCount           int        `json:"failedCount" gorm:"not null;default:0"`
	CanceledCount         int        `json:"canceledCount" gorm:"not null;default:0"`
	EstimatedMicrocredits int64      `json:"estimatedMicrocredits" gorm:"not null;default:0"`
	ChargedMicrocredits   int64      `json:"chargedMicrocredits" gorm:"not null;default:0"`
	ErrorMessage          string     `json:"errorMessage,omitempty" gorm:"type:text"`
	CreatedAt             time.Time  `json:"createdAt" gorm:"index"`
	UpdatedAt             time.Time  `json:"updatedAt"`
	FinishedAt            *time.Time `json:"finishedAt,omitempty"`
}

func (ShopBatchJob) TableName() string { return "shop_batch_jobs" }

// ShopBatchItem is a single SKU row inside a ShopBatchJob.
type ShopBatchItem struct {
	ID               string     `json:"id" gorm:"primaryKey;size:36"`
	BatchID          string     `json:"batchId" gorm:"size:36;not null;uniqueIndex:idx_shop_batch_item_row,priority:1;index:idx_shop_batch_item_batch_status,priority:1"`
	UserID           string     `json:"userId" gorm:"size:36;not null;index"`
	RowIndex         int        `json:"rowIndex" gorm:"not null;uniqueIndex:idx_shop_batch_item_row,priority:2"`
	SkuID            string     `json:"skuId,omitempty" gorm:"size:120;index"`
	ProductName      string     `json:"productName,omitempty" gorm:"size:200"`
	SourceResourceID string     `json:"sourceResourceId,omitempty" gorm:"size:36;index"`
	OutputResourceID string     `json:"outputResourceId,omitempty" gorm:"size:36;index"`
	TaskID           string     `json:"taskId,omitempty" gorm:"size:36;index"`
	BillingOrderID   string     `json:"-" gorm:"size:36;index"`
	Prompt           string     `json:"prompt,omitempty" gorm:"type:text"`
	OverrideJSON     string     `json:"overrideJson,omitempty" gorm:"type:text"`
	Status           string     `json:"status" gorm:"size:24;not null;default:'pending';index;index:idx_shop_batch_item_batch_status,priority:2"`
	ErrorCode        string     `json:"errorCode,omitempty" gorm:"size:64"`
	ErrorMessage     string     `json:"errorMessage,omitempty" gorm:"type:text"`
	UnitMicrocredits int64      `json:"unitMicrocredits" gorm:"not null;default:0"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
	FinishedAt       *time.Time `json:"finishedAt,omitempty"`
}

func (ShopBatchItem) TableName() string { return "shop_batch_items" }
