package repository

import (
	"encoding/json"
	"errors"
	"sort"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

var ErrCommerceBindingLost = errors.New("commerce dispatch binding lost")

type CommercePendingKind string

const (
	CommercePendingShopBatch     CommercePendingKind = "shop_batch"
	CommercePendingEcommerceExec CommercePendingKind = "ecommerce_execution"
	CommercePendingVideoSegment  CommercePendingKind = "video_replication_segment"
)

// CommercePendingItem captures a claimed pending commerce work item across the
// three queue tables so the bounded dispatcher can submit it through CreateTask.
type CommercePendingItem struct {
	Kind                CommercePendingKind
	ID                  string
	UserID              string
	ProjectID           string
	BatchID             string
	RunID               string
	SegmentIndex        int
	UnitMicrocredits    int64
	Mode                string
	Prompt              string
	NegativePrompt      string
	LogicalModelID      string
	ChannelModelID      string
	Ratio               string
	Resolution          string
	SourceResourceID    string
	ReferenceResourceID string
	PaddedResourceID    string
	InputResourcesJSON  string
	ParamsJSON          string
	OverrideJSON        string
	CommonConfigJSON    string
	DurationMs          int64
	StartMs             int64
	EndMs               int64
	VoiceID             string
	ScriptText          string
	AudioResourceID     string
	CreatedAt           time.Time
}

type commercePendingUserRow struct {
	UserID    string
	CreatedAt time.Time
}

// Include runs whose segment transaction committed but whose aggregate/event
// transaction did not. Only active versions determine the aggregate.
func (r *Repository) VideoRunsNeedingMediaSync(after string, limit int) ([]model.VideoReplicationRun, error) {
	var rows []model.VideoReplicationRun
	err := r.db.Raw(`
		SELECT v.id, v.user_id FROM video_replication_runs v
		JOIN video_replication_segments s ON s.run_id = v.id AND s.user_id = v.user_id
		JOIN tasks t ON t.id = s.task_id AND t.user_id = s.user_id
		WHERE v.id > ? AND v.status <> 'canceled' AND s.task_id <> '' AND t.status = 'succeeded'
		  AND (s.status IN ('pending','queued','running','failed')
		       OR (s.status = 'succeeded' AND COALESCE(s.output_resource_id, '') = ''))
		UNION
		SELECT v.id, v.user_id FROM video_replication_runs v
		JOIN video_replication_segments s ON s.run_id = v.id AND s.user_id = v.user_id AND s.is_active
		WHERE v.id > ? AND v.status <> 'canceled'
		GROUP BY v.id, v.user_id, v.succeeded_count, v.failed_count, v.segment_count, v.status
		HAVING COUNT(*) <> v.segment_count
		    OR COUNT(*) FILTER (WHERE s.status IN ('succeeded','completed')) <> v.succeeded_count
		    OR COUNT(*) FILTER (WHERE s.status = 'failed') <> v.failed_count
		    OR (COUNT(*) FILTER (WHERE s.status IN ('pending','queued','running')) > 0 AND v.status <> CASE
		        WHEN COUNT(*) FILTER (WHERE s.status IN ('queued','running')) > 0 THEN 'running'
		        ELSE 'pending' END)
		    OR (COUNT(*) FILTER (WHERE s.status IN ('pending','queued','running')) = 0 AND v.status <> (CASE
		        WHEN COUNT(*) FILTER (WHERE s.status IN ('succeeded','completed')) = COUNT(*) THEN 'succeeded'
		        WHEN COUNT(*) FILTER (WHERE s.status = 'canceled') > 0 AND COUNT(*) FILTER (WHERE s.status IN ('succeeded','completed','failed')) = 0 THEN 'canceled'
		        WHEN COUNT(*) FILTER (WHERE s.status = 'canceled') > 0 AND COUNT(*) FILTER (WHERE s.status = 'failed') = 0 THEN 'canceled'
		        WHEN COUNT(*) FILTER (WHERE s.status = 'failed') > 0 THEN 'failed'
		        ELSE 'completed' END))
		ORDER BY 1 LIMIT ?`, after, after, limit).Scan(&rows).Error
	return rows, err
}

func (r *Repository) EcommerceTasksNeedingMediaSync(after string, limit int) ([]model.Task, error) {
	var rows []model.Task
	err := r.db.Table("ecommerce_executions e").Select("t.id, t.user_id, t.type, t.status, t.result_json, t.completed_at").
		Joins("JOIN tasks t ON t.id = e.task_id AND t.user_id = e.user_id").
		Where("e.task_id > ? AND t.status = ?", after, model.TaskStatusSucceeded).
		Where("e.status IN ('pending','queued','running','failed') OR (e.status = 'succeeded' AND COALESCE(e.resource_id, '') = '')").
		Order("e.task_id").Limit(limit).Scan(&rows).Error
	return rows, err
}

func parseCommerceTimestamp(raw any) time.Time {
	switch value := raw.(type) {
	case time.Time:
		return value
	case string:
		for _, layout := range []string{
			time.RFC3339Nano,
			time.RFC3339,
			"2006-01-02 15:04:05.999999999-07:00",
			"2006-01-02 15:04:05.999999999Z07:00",
			"2006-01-02 15:04:05.999999999",
			"2006-01-02 15:04:05-07:00",
			"2006-01-02 15:04:05",
		} {
			if parsed, err := time.Parse(layout, value); err == nil {
				return parsed
			}
		}
	case []byte:
		return parseCommerceTimestamp(string(value))
	}
	return time.Time{}
}

// PendingCommerceUserIDs returns distinct users with pending commerce work
// ordered FIFO by each user's earliest pending item across all three tables.
func (r *Repository) PendingCommerceUserIDs(limit int) ([]string, error) {
	if limit <= 0 {
		limit = 50
	}
	earliest := make(map[string]time.Time)
	scanQuery := func(q *gorm.DB) error {
		rows, err := q.Rows()
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var userID string
			var rawCreatedAt any
			if err := rows.Scan(&userID, &rawCreatedAt); err != nil {
				return err
			}
			if userID == "" {
				continue
			}
			ts := parseCommerceTimestamp(rawCreatedAt)
			prev, exists := earliest[userID]
			if !exists || ts.Before(prev) {
				earliest[userID] = ts
			}
		}
		return rows.Err()
	}

	if err := scanQuery(r.db.Model(&model.ShopBatchItem{}).
		Select("user_id, MIN(created_at)").
		Where("status = ?", model.EcommerceExecutionStatusPending).
		Group("user_id")); err != nil {
		return nil, err
	}
	if err := scanQuery(r.db.Model(&model.EcommerceExecution{}).
		Select("user_id, MIN(created_at)").
		Where("status = ?", model.EcommerceExecutionStatusPending).
		Group("user_id")); err != nil {
		return nil, err
	}
	if err := scanQuery(r.db.Model(&model.VideoReplicationSegment{}).
		Select("user_id, MIN(created_at)").
		Where("status = ? AND is_active = ?", model.VideoReplicationStatusPending, true).
		Group("user_id")); err != nil {
		return nil, err
	}

	if len(earliest) == 0 {
		return nil, nil
	}
	ordered := make([]commercePendingUserRow, 0, len(earliest))
	for userID, createdAt := range earliest {
		ordered = append(ordered, commercePendingUserRow{UserID: userID, CreatedAt: createdAt})
	}
	sort.Slice(ordered, func(i, j int) bool {
		if ordered[i].CreatedAt.Equal(ordered[j].CreatedAt) {
			return ordered[i].UserID < ordered[j].UserID
		}
		return ordered[i].CreatedAt.Before(ordered[j].CreatedAt)
	})
	if len(ordered) > limit {
		ordered = ordered[:limit]
	}
	result := make([]string, len(ordered))
	for i, row := range ordered {
		result[i] = row.UserID
	}
	return result, nil
}

// ClaimNextPendingCommerceItemForUser atomically transitions the user's oldest
// pending item across shop_batch_items, ecommerce_executions, and active
// video_replication_segments from pending to queued via DB CAS.
func (r *Repository) ClaimNextPendingCommerceItemForUser(userID string) (*CommercePendingItem, error) {
	if userID == "" {
		return nil, nil
	}
	var claimed *CommercePendingItem
	err := r.db.Transaction(func(tx *gorm.DB) error {
		type candidate struct {
			kind      CommercePendingKind
			createdAt time.Time
			batch     *model.ShopBatchItem
			exec      *model.EcommerceExecution
			seg       *model.VideoReplicationSegment
		}
		var best *candidate
		consider := func(c candidate) {
			if best == nil || c.createdAt.Before(best.createdAt) {
				copy := c
				best = &copy
			}
		}

		var batchItem model.ShopBatchItem
		res := tx.Where("user_id = ? AND status = ?", userID, model.EcommerceExecutionStatusPending).
			Order("created_at asc, id asc").Limit(1).Find(&batchItem)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 1 {
			consider(candidate{kind: CommercePendingShopBatch, createdAt: batchItem.CreatedAt, batch: &batchItem})
		}

		var execItem model.EcommerceExecution
		res = tx.Where("user_id = ? AND status = ?", userID, model.EcommerceExecutionStatusPending).
			Order("created_at asc, id asc").Limit(1).Find(&execItem)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 1 {
			consider(candidate{kind: CommercePendingEcommerceExec, createdAt: execItem.CreatedAt, exec: &execItem})
		}

		var segItem model.VideoReplicationSegment
		res = tx.Where("user_id = ? AND status = ? AND is_active = ?", userID, model.VideoReplicationStatusPending, true).
			Order("created_at asc, id asc").Limit(1).Find(&segItem)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 1 {
			consider(candidate{kind: CommercePendingVideoSegment, createdAt: segItem.CreatedAt, seg: &segItem})
		}

		if best == nil {
			return nil
		}
		now := time.Now()
		switch best.kind {
		case CommercePendingShopBatch:
			upd := tx.Model(&model.ShopBatchItem{}).
				Where("id = ? AND status = ?", best.batch.ID, model.EcommerceExecutionStatusPending).
				Updates(map[string]any{"status": model.EcommerceExecutionStatusQueued, "updated_at": now})
			if upd.Error != nil {
				return upd.Error
			}
			if upd.RowsAffected != 1 {
				return nil
			}
			var job model.ShopBatchJob
			_ = tx.First(&job, "id = ?", best.batch.BatchID).Error
			claimed = &CommercePendingItem{
				Kind:             CommercePendingShopBatch,
				ID:               best.batch.ID,
				UserID:           best.batch.UserID,
				BatchID:          best.batch.BatchID,
				Prompt:           best.batch.Prompt,
				LogicalModelID:   job.LogicalModelID,
				ChannelModelID:   job.ChannelModelID,
				SourceResourceID: best.batch.SourceResourceID,
				OverrideJSON:     best.batch.OverrideJSON,
				CommonConfigJSON: job.CommonConfigJSON,
				CreatedAt:        best.batch.CreatedAt,
			}
		case CommercePendingEcommerceExec:
			upd := tx.Model(&model.EcommerceExecution{}).
				Where("id = ? AND status = ?", best.exec.ID, model.EcommerceExecutionStatusPending).
				Updates(map[string]any{"status": model.EcommerceExecutionStatusQueued, "updated_at": now})
			if upd.Error != nil {
				return upd.Error
			}
			if upd.RowsAffected != 1 {
				return nil
			}
			claimed = &CommercePendingItem{
				Kind:               CommercePendingEcommerceExec,
				ID:                 best.exec.ID,
				UserID:             best.exec.UserID,
				ProjectID:          best.exec.ProjectID,
				Mode:               best.exec.Mode,
				Prompt:             best.exec.Prompt,
				NegativePrompt:     best.exec.NegativePrompt,
				LogicalModelID:     best.exec.LogicalModelID,
				ChannelModelID:     best.exec.ChannelModelID,
				Ratio:              best.exec.Ratio,
				Resolution:         best.exec.Resolution,
				InputResourcesJSON: best.exec.InputResourcesJSON,
				ParamsJSON:         best.exec.ParamsJSON,
				CreatedAt:          best.exec.CreatedAt,
			}
		case CommercePendingVideoSegment:
			upd := tx.Model(&model.VideoReplicationSegment{}).
				Where("id = ? AND status = ?", best.seg.ID, model.VideoReplicationStatusPending).
				Updates(map[string]any{"status": model.VideoReplicationStatusQueued, "updated_at": now})
			if upd.Error != nil {
				return upd.Error
			}
			if upd.RowsAffected != 1 {
				return nil
			}
			var run model.VideoReplicationRun
			if err := tx.Select("voice_id").Where("id = ? AND user_id = ?", best.seg.RunID, best.seg.UserID).First(&run).Error; err != nil {
				return err
			}
			claimed = &CommercePendingItem{
				VoiceID:             run.VoiceID,
				Kind:                CommercePendingVideoSegment,
				ID:                  best.seg.ID,
				UserID:              best.seg.UserID,
				ProjectID:           best.seg.ProjectID,
				RunID:               best.seg.RunID,
				SegmentIndex:        best.seg.SegmentIndex,
				UnitMicrocredits:    best.seg.UnitMicrocredits,
				Mode:                "video",
				Prompt:              best.seg.Prompt,
				LogicalModelID:      best.seg.VideoModelID,
				ReferenceResourceID: best.seg.ReferenceResourceID,
				PaddedResourceID:    best.seg.PaddedResourceID,
				ParamsJSON:          best.seg.ParamsJSON,
				DurationMs:          best.seg.DurationMs,
				StartMs:             best.seg.StartMs,
				EndMs:               best.seg.EndMs,
				ScriptText:          best.seg.ScriptText,
				AudioResourceID:     best.seg.AudioResourceID,
				CreatedAt:           best.seg.CreatedAt,
			}
		}
		if claimed != nil {
			if err := appendCommerceVideoSegmentEvent(tx, claimed, "segment.queued", map[string]any{"segmentIndex": claimed.SegmentIndex, "status": model.VideoReplicationStatusQueued}); err != nil {
				return err
			}
		}
		return nil
	})
	return claimed, err
}

func appendCommerceVideoSegmentEvent(tx *gorm.DB, item *CommercePendingItem, eventType string, payload any) error {
	if item == nil || item.Kind != CommercePendingVideoSegment || item.RunID == "" {
		return nil
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return tx.Create(&model.VideoReplicationRunEvent{RunID: item.RunID, UserID: item.UserID, EventType: eventType, SegmentIndex: &item.SegmentIndex, PayloadJSON: string(raw), CreatedAt: time.Now().UTC()}).Error
}

func commercePendingModel(kind CommercePendingKind) any {
	switch kind {
	case CommercePendingShopBatch:
		return &model.ShopBatchItem{}
	case CommercePendingEcommerceExec:
		return &model.EcommerceExecution{}
	case CommercePendingVideoSegment:
		return &model.VideoReplicationSegment{}
	default:
		return nil
	}
}

// BindCommercePendingTask writes task_id and billing_order_id after CreateTask succeeds.
func (r *Repository) BindCommercePendingTask(item *CommercePendingItem, taskID string, billingOrderID string) error {
	if item == nil {
		return nil
	}
	target := commercePendingModel(item.Kind)
	if target == nil {
		return nil
	}
	return r.db.Transaction(func(tx *gorm.DB) error {
		res := tx.Model(target).
			Where("id = ? AND status = ? AND (task_id = '' OR task_id IS NULL)", item.ID, model.EcommerceExecutionStatusQueued).
			Updates(map[string]any{"task_id": taskID, "billing_order_id": billingOrderID, "updated_at": time.Now()})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return ErrCommerceBindingLost
		}
		return appendCommerceVideoSegmentEvent(tx, item, "segment.bound", map[string]any{"segmentIndex": item.SegmentIndex, "taskId": taskID, "billingOrderId": billingOrderID, "status": model.VideoReplicationStatusQueued})
	})
}

// RollbackCommercePendingItem transitions a claimed queued item back to pending.
func (r *Repository) RollbackCommercePendingItem(item *CommercePendingItem) error {
	if item == nil {
		return nil
	}
	target := commercePendingModel(item.Kind)
	if target == nil {
		return nil
	}
	return r.db.Model(target).
		Where("id = ? AND status = ? AND (task_id = '' OR task_id IS NULL)", item.ID, model.EcommerceExecutionStatusQueued).
		Updates(map[string]any{
			"status":     model.EcommerceExecutionStatusPending,
			"updated_at": time.Now(),
		}).Error
}

// FailCommercePendingItem marks a claimed item as failed with a readable error.
func (r *Repository) FailCommercePendingItem(item *CommercePendingItem, errorCode string, errorMessage string) error {
	if item == nil {
		return nil
	}
	target := commercePendingModel(item.Kind)
	if target == nil {
		return nil
	}
	now := time.Now()
	return r.db.Transaction(func(tx *gorm.DB) error {
		res := tx.Model(target).Where("id = ? AND status = ? AND (task_id = '' OR task_id IS NULL)", item.ID, model.EcommerceExecutionStatusQueued).Updates(map[string]any{"status": model.EcommerceExecutionStatusFailed, "error_code": errorCode, "error_message": errorMessage, "finished_at": now, "updated_at": now})
		if res.Error != nil || res.RowsAffected == 0 {
			return res.Error
		}
		return appendCommerceVideoSegmentEvent(tx, item, "segment.failed", map[string]any{"segmentIndex": item.SegmentIndex, "errorCode": errorCode, "errorMessage": errorMessage, "status": model.VideoReplicationStatusFailed})
	})
}

func (r *Repository) CanceledVideoReplicationSegmentsWithOpenOrders(limit int) ([]model.VideoReplicationSegment, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	var items []model.VideoReplicationSegment
	err := r.db.Model(&model.VideoReplicationSegment{}).
		Joins("JOIN billing_orders ON billing_orders.id = video_replication_segments.billing_order_id").
		Where("video_replication_segments.status = ? AND (video_replication_segments.task_id = '' OR video_replication_segments.task_id IS NULL) AND billing_orders.status = ?", model.VideoReplicationStatusCanceled, model.BillingStatusReserved).
		Order("video_replication_segments.updated_at asc").Limit(limit).Find(&items).Error
	return items, err
}

// FailedVideoReplicationAnalysesWithReservedOrders returns failed analyses whose refund remains pending.
func (r *Repository) FailedVideoReplicationAnalysesWithReservedOrders(limit int) ([]model.VideoReplicationAnalysis, error) {
	if limit < 1 || limit > 500 {
		limit = 100
	}
	var items []model.VideoReplicationAnalysis
	err := r.db.Model(&model.VideoReplicationAnalysis{}).
		Joins("JOIN billing_orders ON billing_orders.id = video_replication_analyses.billing_order_id").
		Where("video_replication_analyses.status IN ? AND billing_orders.status = ?", []string{model.VideoReplicationStatusFailed, model.VideoReplicationStatusCanceled}, model.BillingStatusReserved).
		Order("video_replication_analyses.updated_at asc").Limit(limit).Find(&items).Error
	return items, err
}

// ExpireOrphanedVideoReplicationAnalyses transitions expired queued/running
// analysis leases to failed via per-row CAS and returns only the rows
// transitioned by this call so billing refunds run exactly once.
func (r *Repository) ExpireOrphanedVideoReplicationAnalyses(now time.Time) ([]model.VideoReplicationAnalysis, error) {
	var expired []model.VideoReplicationAnalysis
	if err := r.db.Where("status IN ? AND lease_expires_at IS NOT NULL AND lease_expires_at < ?",
		[]string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}, now).
		Find(&expired).Error; err != nil {
		return nil, err
	}
	if len(expired) == 0 {
		return nil, nil
	}
	transitioned := make([]model.VideoReplicationAnalysis, 0, len(expired))
	for _, row := range expired {
		res := r.db.Model(&model.VideoReplicationAnalysis{}).
			Where("id = ? AND status IN ? AND lease_expires_at IS NOT NULL AND lease_expires_at < ?",
				row.ID, []string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}, now).
			Updates(map[string]any{
				"status":        model.VideoReplicationStatusFailed,
				"error_code":    "lease_expired",
				"error_message": "视频复刻分析租约已过期，后台自动回收",
				"finished_at":   now,
				"updated_at":    now,
			})
		if res.Error != nil {
			return transitioned, res.Error
		}
		if res.RowsAffected == 1 {
			row.Status = model.VideoReplicationStatusFailed
			transitioned = append(transitioned, row)
		}
	}
	return transitioned, nil
}

// ExpireOrphanedShopClipAttempts transitions expired queued/running clip render
// attempts to failed and returns the affected row count.
func (r *Repository) ExpireOrphanedShopClipAttempts(now time.Time) (int64, error) {
	res := r.db.Model(&model.ShopClipAttempt{}).
		Where("status IN ? AND lease_expires_at IS NOT NULL AND lease_expires_at < ?",
			[]string{model.ShopClipAttemptStatusQueued, model.ShopClipAttemptStatusRunning}, now).
		Updates(map[string]any{
			"status":        model.ShopClipAttemptStatusFailed,
			"error_code":    "lease_expired",
			"error_message": "渲染租约已过期，服务启动时自动回收",
			"finished_at":   now,
			"updated_at":    now,
		})
	return res.RowsAffected, res.Error
}
