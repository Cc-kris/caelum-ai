package repository

import (
	"encoding/json"
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"yingce/backend/internal/model"
)

var ErrVideoReplicationProjectActive = errors.New("video replication project has active work")

// VideoReplicationRunFilter controls pagination when listing runs for admin monitoring.
type VideoReplicationTaskFilter struct {
	Status   string
	Kind     string
	UserID   string
	Keyword  string
	Page     int
	PageSize int
}

// VideoReplicationOverviewCounts summarizes key video replication table counts.
type VideoReplicationOverviewCounts struct {
	Projects       int64 `json:"projects"`
	Analyses       int64 `json:"analyses"`
	ActiveAnalyses int64 `json:"activeAnalyses"`
	Runs           int64 `json:"runs"`
	ActiveRuns     int64 `json:"activeRuns"`
	PendingSegs    int64 `json:"pendingSegments"`
	RunningSegs    int64 `json:"runningSegments"`
	Voices         int64 `json:"voices"`
}

// IsVideoReplicationUniqueError reports whether err is a unique-constraint violation
// across SQLite and PostgreSQL.
func IsVideoReplicationUniqueError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique constraint") ||
		strings.Contains(msg, "duplicate key") ||
		strings.Contains(msg, "idx_vr_run_idem") ||
		strings.Contains(msg, "idx_video_replication_run_active") ||
		strings.Contains(msg, "idx_vr_seg_active") ||
		strings.Contains(msg, "idx_vr_seg_version")
}

// --- Projects ---

func (r *Repository) CreateVideoReplicationProject(project *model.VideoReplicationProject) error {
	return r.db.Create(project).Error
}

func (r *Repository) VideoReplicationProjectForUser(userID, id string) (*model.VideoReplicationProject, error) {
	var project model.VideoReplicationProject
	err := r.db.Where("id = ? AND user_id = ?", id, userID).First(&project).Error
	if err != nil {
		return nil, err
	}
	return &project, nil
}

func (r *Repository) VideoReplicationProjectByID(id string) (*model.VideoReplicationProject, error) {
	var project model.VideoReplicationProject
	err := r.db.Where("id = ?", id).First(&project).Error
	if err != nil {
		return nil, err
	}
	return &project, nil
}

func (r *Repository) ListVideoReplicationProjectsForUser(userID string, page, pageSize int) ([]model.VideoReplicationProject, int64, error) {
	if page < 1 {
		page = 1
	}
	if pageSize < 1 || pageSize > 100 {
		pageSize = 20
	}
	q := r.db.Model(&model.VideoReplicationProject{}).Where("user_id = ?", userID)
	var total int64
	if err := q.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var items []model.VideoReplicationProject
	err := q.Order("updated_at desc, id desc").
		Offset((page - 1) * pageSize).
		Limit(pageSize).
		Find(&items).Error
	return items, total, err
}

func (r *Repository) UpdateVideoReplicationProjectForUser(userID, id string, updates map[string]any) (*model.VideoReplicationProject, error) {
	if len(updates) == 0 {
		return r.VideoReplicationProjectForUser(userID, id)
	}
	res := r.db.Model(&model.VideoReplicationProject{}).
		Where("id = ? AND user_id = ?", id, userID).
		Updates(updates)
	if res.Error != nil {
		return nil, res.Error
	}
	if res.RowsAffected == 0 {
		return nil, gorm.ErrRecordNotFound
	}
	return r.VideoReplicationProjectForUser(userID, id)
}

func (r *Repository) LockVideoReplicationProject(userID, id string) (*model.VideoReplicationProject, error) {
	var project model.VideoReplicationProject
	err := r.db.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND user_id = ?", id, userID).First(&project).Error
	return &project, err
}

// Keep old orders and leases addressable for reconciliation, but retire their results.
func (r *Repository) RetireVideoReplicationAnalyses(userID, projectID string) error {
	q := r.db.Model(&model.VideoReplicationAnalysis{}).Where("user_id = ? AND project_id = ?", userID, projectID)
	var count int64
	if err := q.Session(&gorm.Session{}).Where("status IN ?", []string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}).Count(&count).Error; err != nil {
		return err
	}
	if count > 0 {
		return ErrVideoReplicationProjectActive
	}
	return q.Update("error_code", "source_replaced").Error
}

func (r *Repository) DeleteVideoReplicationProjectForUser(userID, id string) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		if _, err := New(tx).LockVideoReplicationProject(userID, id); err != nil {
			return err
		}
		var activeAnalyses int64
		if err := tx.Model(&model.VideoReplicationAnalysis{}).Where("project_id = ? AND user_id = ? AND status IN ?", id, userID, []string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}).Count(&activeAnalyses).Error; err != nil {
			return err
		}
		var activeRuns int64
		if err := tx.Model(&model.VideoReplicationRun{}).Where("project_id = ? AND user_id = ? AND status IN ?", id, userID, []string{model.VideoReplicationStatusPending, model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}).Count(&activeRuns).Error; err != nil {
			return err
		}
		if activeAnalyses > 0 || activeRuns > 0 {
			return ErrVideoReplicationProjectActive
		}
		analysisOrders := tx.Model(&model.VideoReplicationAnalysis{}).Select("billing_order_id").Where("project_id = ? AND user_id = ?", id, userID)
		segmentOrders := tx.Model(&model.VideoReplicationSegment{}).Select("billing_order_id").Where("project_id = ? AND user_id = ?", id, userID)
		var outstanding int64
		if err := tx.Model(&model.BillingOrder{}).Where("status IN ? AND (id IN (?) OR id IN (?))", []string{string(model.BillingStatusReserved), string(model.BillingStatusUncertain)}, analysisOrders, segmentOrders).Count(&outstanding).Error; err != nil {
			return err
		}
		if outstanding > 0 {
			return ErrVideoReplicationProjectActive
		}
		var runIDs []string
		if err := tx.Model(&model.VideoReplicationRun{}).
			Where("project_id = ? AND user_id = ?", id, userID).
			Pluck("id", &runIDs).Error; err != nil {
			return err
		}
		if len(runIDs) > 0 {
			if err := tx.Where("run_id IN ?", runIDs).Delete(&model.VideoReplicationRunEvent{}).Error; err != nil {
				return err
			}
			if err := tx.Where("run_id IN ?", runIDs).Delete(&model.VideoReplicationSegment{}).Error; err != nil {
				return err
			}
			if err := tx.Where("id IN ?", runIDs).Delete(&model.VideoReplicationRun{}).Error; err != nil {
				return err
			}
		}
		if err := tx.Where("project_id = ? AND user_id = ?", id, userID).Delete(&model.VideoReplicationAnalysis{}).Error; err != nil {
			return err
		}
		return tx.Where("id = ? AND user_id = ?", id, userID).Delete(&model.VideoReplicationProject{}).Error
	})
}

func (r *Repository) VideoAgentOrderIDs(userID, taskID string) ([]string, error) {
	var ids []string
	err := r.db.Model(&model.BillingOrder{}).Where("user_id = ? AND task_id = ?", userID, taskID).Pluck("id", &ids).Error
	return ids, err
}

// --- Analyses ---

func (r *Repository) CreateVideoReplicationAnalysis(analysis *model.VideoReplicationAnalysis) error {
	return r.db.Create(analysis).Error
}

func (r *Repository) VideoReplicationAnalysisForUser(userID, id string) (*model.VideoReplicationAnalysis, error) {
	var analysis model.VideoReplicationAnalysis
	err := r.db.Where("id = ? AND user_id = ?", id, userID).First(&analysis).Error
	if err != nil {
		return nil, err
	}
	return &analysis, nil
}

func (r *Repository) VideoReplicationAnalysisByID(id string) (*model.VideoReplicationAnalysis, error) {
	var analysis model.VideoReplicationAnalysis
	err := r.db.Where("id = ?", id).First(&analysis).Error
	if err != nil {
		return nil, err
	}
	return &analysis, nil
}

func (r *Repository) ListVideoReplicationAnalysesForProject(userID, projectID string) ([]model.VideoReplicationAnalysis, error) {
	var items []model.VideoReplicationAnalysis
	err := r.db.Where("user_id = ? AND project_id = ? AND COALESCE(error_code, '') <> ?", userID, projectID, "source_replaced").
		Order("created_at desc, id desc").
		Find(&items).Error
	return items, err
}

func (r *Repository) UpdateVideoReplicationAnalysisState(id string, expectedStatuses []string, updates map[string]any) (bool, error) {
	q := r.db.Model(&model.VideoReplicationAnalysis{}).Where("id = ?", id)
	if len(expectedStatuses) > 0 {
		q = q.Where("status IN ?", expectedStatuses)
	}
	res := q.Updates(updates)
	return res.RowsAffected > 0, res.Error
}

func (r *Repository) RenewVideoReplicationAnalysisLease(id, owner string, expiresAt time.Time) (bool, error) {
	res := r.db.Model(&model.VideoReplicationAnalysis{}).
		Where("id = ? AND lease_owner = ? AND status IN ?",
			id, owner, []string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}).
		Updates(map[string]any{
			"lease_expires_at": expiresAt,
			"updated_at":       time.Now(),
		})
	return res.RowsAffected > 0, res.Error
}

// --- Runs ---

func (r *Repository) VideoReplicationRunByIdempotencyKey(userID, key string) (*model.VideoReplicationRun, error) {
	var run model.VideoReplicationRun
	err := r.db.Where("user_id = ? AND idempotency_key = ?", userID, key).First(&run).Error
	if err != nil {
		return nil, err
	}
	return &run, nil
}

func (r *Repository) VideoReplicationRunForUser(userID, runID string) (*model.VideoReplicationRun, error) {
	var run model.VideoReplicationRun
	err := r.db.Where("id = ? AND user_id = ?", runID, userID).First(&run).Error
	if err != nil {
		return nil, err
	}
	return &run, nil
}

func (r *Repository) VideoReplicationRunByID(runID string) (*model.VideoReplicationRun, error) {
	var run model.VideoReplicationRun
	err := r.db.Where("id = ?", runID).First(&run).Error
	if err != nil {
		return nil, err
	}
	return &run, nil
}

func (r *Repository) ListVideoReplicationRunsForProject(userID, projectID string) ([]model.VideoReplicationRun, error) {
	var runs []model.VideoReplicationRun
	err := r.db.Where("user_id = ? AND project_id = ?", userID, projectID).
		Order("version desc, created_at desc").
		Find(&runs).Error
	return runs, err
}

func (r *Repository) CountActiveVideoReplicationRunsForUser(userID string) (int64, error) {
	var count int64
	err := r.db.Model(&model.VideoReplicationRun{}).Where("user_id = ? AND status IN ?", userID, []string{model.VideoReplicationStatusPending, model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}).Count(&count).Error
	return count, err
}

func (r *Repository) ActiveVideoReplicationRunIDs(limit int) ([]string, error) {
	if limit <= 0 {
		limit = 50
	}
	var ids []string
	err := r.db.Model(&model.VideoReplicationRun{}).
		Where("status IN ?", []string{model.VideoReplicationStatusPending, model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}).
		Order("updated_at asc").
		Limit(limit).
		Pluck("id", &ids).Error
	return ids, err
}

var ErrVideoRunLimit = errors.New("video replication concurrency limit reached")
var ErrVideoVersionChanged = errors.New("active segment version changed")

type VideoRunLimits struct {
	Concurrent, Segments int
	DurationMs           int64
}

// Serialize admissions for the same owner across projects, including reactivation.
func lockVideoOwner(tx *gorm.DB, userID string) error {
	return tx.Clauses(clause.Locking{Strength: "UPDATE"}).Select("id").First(&model.User{}, "id = ?", userID).Error
}

func checkVideoAdmission(tx *gorm.DB, userID string, limit int) error {
	count, err := New(tx).CountActiveVideoReplicationRunsForUser(userID)
	if err != nil {
		return err
	}
	if count >= int64(limit) {
		return ErrVideoRunLimit
	}
	return nil
}

func videoEvent(tx *gorm.DB, runID, userID, kind string, idx *int, payload any) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return tx.Create(&model.VideoReplicationRunEvent{RunID: runID, UserID: userID, EventType: kind, SegmentIndex: idx, PayloadJSON: string(raw), CreatedAt: time.Now().UTC()}).Error
}

func segmentEvent(tx *gorm.DB, seg model.VideoReplicationSegment, kind string) error {
	return videoEvent(tx, seg.RunID, seg.UserID, kind, &seg.SegmentIndex, map[string]any{"segmentIndex": seg.SegmentIndex, "version": seg.Version, "segmentId": seg.ID, "taskId": seg.TaskID, "status": seg.Status, "outputResourceId": seg.OutputResourceID, "error": seg.ErrorMessage, "unitMicrocredits": seg.UnitMicrocredits})
}

func (r *Repository) SaveVideoMerge(run *model.VideoReplicationRun, active []model.VideoReplicationSegment, updates, payload map[string]any) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&model.VideoReplicationRun{}, "id = ? AND user_id = ?", run.ID, run.UserID).Error; err != nil {
			return err
		}
		current, err := New(tx).ListActiveVideoReplicationSegments(run.ID)
		if err != nil {
			return err
		}
		if len(current) != len(active) {
			return ErrVideoVersionChanged
		}
		for i, seg := range current {
			if seg.ID != active[i].ID || seg.OutputResourceID != active[i].OutputResourceID {
				return ErrVideoVersionChanged
			}
		}
		if err := tx.Model(&model.VideoReplicationRun{}).Where("id = ?", run.ID).Updates(updates).Error; err != nil {
			return err
		}
		return videoEvent(tx, run.ID, run.UserID, "run.merged", nil, payload)
	})
}

// CreateVideoReplicationRunWithSegments atomically creates a run, switches it to
// active using two-step updates (preventing idx_video_replication_run_active conflicts),
// and inserts all initial segments with is_active=true.
func (r *Repository) CreateVideoReplicationRunWithSegments(run *model.VideoReplicationRun, segments []model.VideoReplicationSegment, initialEvent *model.VideoReplicationRunEvent, limit int) (*model.VideoReplicationRun, bool, error) {
	var created *model.VideoReplicationRun
	reused := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := lockVideoOwner(tx, run.UserID); err != nil {
			return err
		}
		var existing model.VideoReplicationRun
		res := tx.Where("user_id = ? AND idempotency_key = ?", run.UserID, run.IdempotencyKey).Limit(1).Find(&existing)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 1 {
			created = &existing
			reused = true
			return nil
		}

		if err := checkVideoAdmission(tx, run.UserID, limit); err != nil {
			return err
		}
		if _, err := New(tx).LockVideoReplicationProject(run.UserID, run.ProjectID); err != nil {
			return err
		}
		var maxVer int
		if err := tx.Model(&model.VideoReplicationRun{}).
			Where("project_id = ?", run.ProjectID).
			Select("COALESCE(MAX(version), 0)").
			Scan(&maxVer).Error; err != nil {
			return err
		}
		run.Version = maxVer + 1
		// Insert with is_active=false first, then perform two-step active switch.
		run.IsActive = false
		if err := tx.Create(run).Error; err != nil {
			return err
		}
		if err := switchActiveRunTx(tx, run.ProjectID, run.ID); err != nil {
			return err
		}
		run.IsActive = true

		if len(segments) > 0 {
			for i := range segments {
				segments[i].RunID = run.ID
				segments[i].ProjectID = run.ProjectID
				segments[i].UserID = run.UserID
				if segments[i].Version <= 0 {
					segments[i].Version = 1
				}
				segments[i].IsActive = true
			}
			if err := tx.Create(&segments).Error; err != nil {
				return err
			}
		}

		if initialEvent != nil {
			initialEvent.RunID = run.ID
			initialEvent.UserID = run.UserID
			if initialEvent.CreatedAt.IsZero() {
				initialEvent.CreatedAt = time.Now().UTC()
			}
			if err := tx.Create(initialEvent).Error; err != nil {
				return err
			}
		}

		copyRun := *run
		created = &copyRun
		return nil
	})
	return created, reused, err
}

// SwitchActiveVideoReplicationRun atomically moves the single active run marker
// for a project using a strict two-step update so partial unique index
// idx_video_replication_run_active never collides.
func (r *Repository) SwitchActiveVideoReplicationRun(projectID, targetRunID string) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		return switchActiveRunTx(tx, projectID, targetRunID)
	})
}

func switchActiveRunTx(tx *gorm.DB, projectID, targetRunID string) error {
	var exists int64
	if err := tx.Model(&model.VideoReplicationRun{}).
		Where("project_id = ? AND id = ?", projectID, targetRunID).
		Count(&exists).Error; err != nil {
		return err
	}
	if exists == 0 {
		return gorm.ErrRecordNotFound
	}
	if err := tx.Model(&model.VideoReplicationRun{}).
		Where("project_id = ? AND is_active = ?", projectID, true).
		Update("is_active", false).Error; err != nil {
		return err
	}
	return tx.Model(&model.VideoReplicationRun{}).
		Where("project_id = ? AND id = ?", projectID, targetRunID).
		Updates(map[string]any{
			"is_active":  true,
			"updated_at": time.Now(),
		}).Error
}

// --- Segments ---

func (r *Repository) VideoSegmentRunIDForTask(userID, taskID string) (string, error) {
	var runID string
	err := r.db.Model(&model.VideoReplicationSegment{}).
		Where("user_id = ? AND task_id = ?", userID, taskID).
		Limit(1).Pluck("run_id", &runID).Error
	return runID, err
}

func (r *Repository) ListVideoReplicationSegments(runID string) ([]model.VideoReplicationSegment, error) {
	var segs []model.VideoReplicationSegment
	err := r.db.Where("run_id = ?", runID).
		Order("segment_index asc, version asc").
		Find(&segs).Error
	return segs, err
}

func (r *Repository) ListActiveVideoReplicationSegments(runID string) ([]model.VideoReplicationSegment, error) {
	var segs []model.VideoReplicationSegment
	err := r.db.Where("run_id = ? AND is_active = ?", runID, true).
		Order("segment_index asc").
		Find(&segs).Error
	return segs, err
}

func (r *Repository) VideoReplicationSegmentByVersion(runID string, segIdx, version int) (*model.VideoReplicationSegment, error) {
	var seg model.VideoReplicationSegment
	err := r.db.Where("run_id = ? AND segment_index = ? AND version = ?", runID, segIdx, version).First(&seg).Error
	if err != nil {
		return nil, err
	}
	return &seg, nil
}

func (r *Repository) ActiveVideoReplicationSegment(runID string, segIdx int) (*model.VideoReplicationSegment, error) {
	var seg model.VideoReplicationSegment
	err := r.db.Where("run_id = ? AND segment_index = ? AND is_active = ?", runID, segIdx, true).First(&seg).Error
	if err != nil {
		return nil, err
	}
	return &seg, nil
}

// Apply the task snapshot and its event together; stale snapshots cannot undo cancellation.
func (r *Repository) SyncVideoSegment(seg model.VideoReplicationSegment, previous string) (bool, error) {
	applied := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if seg.Status == model.VideoReplicationStatusFailed {
			// Serialize a failed snapshot with recovery's update of the same task.
			var task model.Task
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Select("status").Where("id = ? AND user_id = ?", seg.TaskID, seg.UserID).First(&task).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return nil
				}
				return err
			}
			if task.Status != model.TaskStatusFailed {
				return nil
			}
		}
		query := tx.Model(&model.VideoReplicationSegment{}).
			Where("id = ? AND user_id = ? AND run_id = ? AND task_id = ?", seg.ID, seg.UserID, seg.RunID, seg.TaskID)
		if seg.Status == model.VideoReplicationStatusSucceeded {
			// Success wins over a concurrent progress/failure write, but never
			// over cancellation, a new task binding or an existing result.
			query = query.Where(`status IN ? OR (status = ? AND (output_resource_id = '' OR output_resource_id IS NULL))`,
				[]string{model.VideoReplicationStatusPending, model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning, model.VideoReplicationStatusFailed}, model.VideoReplicationStatusSucceeded)
		} else {
			query = query.Where("status = ?", previous)
		}
		res := query.Updates(map[string]any{"status": seg.Status, "error_code": seg.ErrorCode, "error_message": seg.ErrorMessage, "output_resource_id": seg.OutputResourceID, "finished_at": seg.FinishedAt, "updated_at": seg.UpdatedAt})
		if res.Error != nil || res.RowsAffected == 0 {
			return res.Error
		}
		applied = true
		return segmentEvent(tx, seg, "segment."+seg.Status)
	})
	return applied && err == nil, err
}

func prepareVideoVersion(tx *gorm.DB, userID, runID string) (*model.VideoReplicationRun, error) {
	if err := lockVideoOwner(tx, userID); err != nil {
		return nil, err
	}
	var run model.VideoReplicationRun
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&run, "id = ? AND user_id = ?", runID, userID).Error; err != nil {
		return nil, err
	}
	return &run, nil
}

func activateVideoVersion(tx *gorm.DB, run *model.VideoReplicationRun, seg *model.VideoReplicationSegment, limits VideoRunLimits, kind string) error {
	if err := switchActiveSegmentTx(tx, seg.RunID, seg.SegmentIndex, seg.Version); err != nil {
		return err
	}
	active, err := New(tx).ListActiveVideoReplicationSegments(seg.RunID)
	if err != nil {
		return err
	}
	remaining := limits.DurationMs
	for _, item := range active {
		if len(active) > limits.Segments || item.DurationMs <= 0 || item.DurationMs > remaining {
			return ErrVideoSegmentLimit
		}
		remaining -= item.DurationMs
	}
	updates := map[string]any{"merged_resource_id": "", "comparison_resource_id": "", "updated_at": time.Now().UTC()}
	if videoActive(seg.Status) {
		if !videoActive(run.Status) {
			if err := checkVideoAdmission(tx, run.UserID, limits.Concurrent); err != nil {
				return err
			}
		}
		updates["status"] = model.VideoReplicationStatusRunning
		updates["finished_at"] = nil
	}
	if err := tx.Model(&model.VideoReplicationRun{}).Where("id = ?", run.ID).Updates(updates).Error; err != nil {
		return err
	}
	seg.IsActive = true
	return segmentEvent(tx, *seg, kind)
}

var ErrVideoSegmentLimit = errors.New("video segment count or total duration exceeds limit")

func videoActive(status string) bool {
	return status == model.VideoReplicationStatusPending || status == model.VideoReplicationStatusQueued || status == model.VideoReplicationStatusRunning
}

// SwitchActiveVideoReplicationSegment performs a strict two-step transaction to
// switch which version is active for (runID, segIdx) without violating
// partial unique index idx_vr_seg_active.
func (r *Repository) SwitchActiveVideoReplicationSegment(userID, runID string, segIdx, targetVersion int, limits VideoRunLimits) (*model.VideoReplicationSegment, error) {
	var activated model.VideoReplicationSegment
	err := r.db.Transaction(func(tx *gorm.DB) error {
		run, err := prepareVideoVersion(tx, userID, runID)
		if err != nil {
			return err
		}
		if err := tx.Where("run_id = ? AND segment_index = ? AND version = ?", runID, segIdx, targetVersion).
			First(&activated).Error; err != nil {
			return err
		}
		return activateVideoVersion(tx, run, &activated, limits, "segment.activated")
	})
	if err != nil {
		return nil, err
	}
	return &activated, nil
}

func switchActiveSegmentTx(tx *gorm.DB, runID string, segIdx, targetVersion int) error {
	if err := tx.Model(&model.VideoReplicationSegment{}).
		Where("run_id = ? AND segment_index = ? AND is_active = ?", runID, segIdx, true).
		Update("is_active", false).Error; err != nil {
		return err
	}
	return tx.Model(&model.VideoReplicationSegment{}).
		Where("run_id = ? AND segment_index = ? AND version = ?", runID, segIdx, targetVersion).
		Updates(map[string]any{
			"is_active":  true,
			"updated_at": time.Now(),
		}).Error
}

// CreateRegeneratedVideoReplicationSegment appends a new version for (runID, segIdx)
// and activates it via the two-step transaction so the bounded dispatcher can pick it up.
func (r *Repository) CreateRegeneratedVideoReplicationSegment(seg *model.VideoReplicationSegment, previousID string, limits VideoRunLimits) (*model.VideoReplicationSegment, error) {
	err := r.db.Transaction(func(tx *gorm.DB) error {
		run, err := prepareVideoVersion(tx, seg.UserID, seg.RunID)
		if err != nil {
			return err
		}
		current, err := New(tx).ActiveVideoReplicationSegment(seg.RunID, seg.SegmentIndex)
		if err != nil {
			return err
		}
		if current.ID != previousID {
			return ErrVideoVersionChanged
		}
		var maxVer int
		if err := tx.Model(&model.VideoReplicationSegment{}).
			Where("run_id = ? AND segment_index = ?", seg.RunID, seg.SegmentIndex).
			Select("COALESCE(MAX(version), 0)").
			Scan(&maxVer).Error; err != nil {
			return err
		}
		seg.Version = maxVer + 1
		seg.IsActive = false
		if err := tx.Create(seg).Error; err != nil {
			return err
		}
		return activateVideoVersion(tx, run, seg, limits, "segment.regenerated")
	})
	if err != nil {
		return nil, err
	}
	return seg, nil
}

// Binding and cancellation compete on the same queued, unbound row. A lost
// CAS must use the newly committed task ID, never the pre-update snapshot.
func (r *Repository) CancelPendingVideoReplicationSegments(userID, runID string, now time.Time) ([]model.VideoReplicationSegment, []model.VideoReplicationSegment, error) {
	var canceled, bound []model.VideoReplicationSegment
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var run model.VideoReplicationRun
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&run, "id = ? AND user_id = ?", runID, userID).Error; err != nil {
			return err
		}
		var segments []model.VideoReplicationSegment
		if err := tx.Where("run_id = ? AND user_id = ? AND status IN ?", runID, userID, []string{"pending", "queued", "running"}).Order("segment_index, version").Find(&segments).Error; err != nil {
			return err
		}
		for _, seg := range segments {
			if seg.TaskID == "" {
				res := tx.Model(&model.VideoReplicationSegment{}).Where("id = ? AND status IN ? AND (task_id = '' OR task_id IS NULL)", seg.ID, []string{"pending", "queued"}).Updates(map[string]any{"status": model.VideoReplicationStatusCanceled, "error_code": "canceled", "error_message": "用户已取消复刻任务", "finished_at": now, "updated_at": now})
				if res.Error != nil {
					return res.Error
				}
				if res.RowsAffected == 1 {
					canceled = append(canceled, seg)
					seg.Status = model.VideoReplicationStatusCanceled
					if err := segmentEvent(tx, seg, "segment.canceled"); err != nil {
						return err
					}
					continue
				}
				var latest model.VideoReplicationSegment
				if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&latest, "id = ?", seg.ID).Error; err != nil {
					return err
				}
				seg = latest
			}
			if videoActive(seg.Status) {
				bound = append(bound, seg)
			}
		}
		return nil
	})
	return canceled, bound, err
}

// RecomputeVideoReplicationRun tallies active segment statuses onto the parent run.
func (r *Repository) RecomputeVideoReplicationRun(runID string, now time.Time) (*model.VideoReplicationRun, error) {
	var run model.VideoReplicationRun
	err := r.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", runID).First(&run).Error; err != nil {
			return err
		}
		var segs []model.VideoReplicationSegment
		if err := tx.Where("run_id = ? AND is_active = ?", runID, true).Find(&segs).Error; err != nil {
			return err
		}
		var succeeded, failed, canceled, active int
		for _, seg := range segs {
			switch seg.Status {
			case model.VideoReplicationStatusSucceeded, model.VideoReplicationStatusCompleted:
				succeeded++
			case model.VideoReplicationStatusFailed:
				failed++
			case model.VideoReplicationStatusCanceled:
				canceled++
			default:
				active++
			}
		}
		total := len(segs)
		status := run.Status
		var finishedAt *time.Time = run.FinishedAt
		if active > 0 {
			if status == model.VideoReplicationStatusPending || status == model.VideoReplicationStatusQueued {
				hasRunning := false
				for _, seg := range segs {
					if seg.Status == model.VideoReplicationStatusQueued || seg.Status == model.VideoReplicationStatusRunning {
						hasRunning = true
						break
					}
				}
				if hasRunning {
					status = model.VideoReplicationStatusRunning
				} else {
					status = model.VideoReplicationStatusPending
				}
			} else if status != model.VideoReplicationStatusCanceled {
				status = model.VideoReplicationStatusRunning
			}
			finishedAt = nil
		} else if total > 0 {
			switch {
			case succeeded == total:
				status = model.VideoReplicationStatusSucceeded
			case canceled > 0 && succeeded == 0 && failed == 0:
				status = model.VideoReplicationStatusCanceled
			case canceled > 0 && succeeded < total && failed == 0:
				status = model.VideoReplicationStatusCanceled
			case failed > 0:
				status = model.VideoReplicationStatusFailed
			default:
				status = model.VideoReplicationStatusCompleted
			}
			if finishedAt == nil {
				t := now
				finishedAt = &t
			}
		}
		updates := map[string]any{
			"segment_count":   total,
			"succeeded_count": succeeded,
			"failed_count":    failed,
			"status":          status,
			"finished_at":     finishedAt,
			"updated_at":      now,
		}
		if err := tx.Model(&model.VideoReplicationRun{}).Where("id = ?", runID).Updates(updates).Error; err != nil {
			return err
		}
		if status != run.Status {
			if err := videoEvent(tx, run.ID, run.UserID, "run."+status, nil, map[string]any{"status": status, "succeededCount": succeeded, "failedCount": failed, "canceledCount": canceled}); err != nil {
				return err
			}
		}
		run.SegmentCount = total
		run.SucceededCount = succeeded
		run.FailedCount = failed
		run.Status = status
		run.FinishedAt = finishedAt
		run.UpdatedAt = now
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &run, nil
}

// --- Events (SSE replay cursor) ---

func (r *Repository) AppendVideoReplicationRunEvent(ev *model.VideoReplicationRunEvent) error {
	if ev.CreatedAt.IsZero() {
		ev.CreatedAt = time.Now().UTC()
	}
	if strings.TrimSpace(ev.PayloadJSON) == "" {
		ev.PayloadJSON = "{}"
	}
	return r.db.Create(ev).Error
}

func (r *Repository) ListVideoReplicationRunEventsAfter(runID string, afterID uint64, limit int) ([]model.VideoReplicationRunEvent, error) {
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	var events []model.VideoReplicationRunEvent
	err := r.db.Where("run_id = ? AND id > ?", runID, afterID).
		Order("id asc").
		Limit(limit).
		Find(&events).Error
	return events, err
}

// --- Voices ---

func (r *Repository) CreateVideoReplicationVoice(voice *model.VideoReplicationVoice) error {
	return r.db.Create(voice).Error
}

func (r *Repository) VideoReplicationVoiceForUser(userID, id string) (*model.VideoReplicationVoice, error) {
	var voice model.VideoReplicationVoice
	err := r.db.Where("id = ? AND user_id = ?", id, userID).First(&voice).Error
	if err != nil {
		return nil, err
	}
	return &voice, nil
}

func (r *Repository) ListVideoReplicationVoicesForUser(userID string) ([]model.VideoReplicationVoice, error) {
	var voices []model.VideoReplicationVoice
	err := r.db.Where("user_id = ?", userID).
		Order("created_at desc, id desc").
		Find(&voices).Error
	return voices, err
}

func (r *Repository) DeleteVideoReplicationVoiceForUser(userID, id string) error {
	res := r.db.Where("id = ? AND user_id = ?", id, userID).Delete(&model.VideoReplicationVoice{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

// --- Admin Queries ---

func (r *Repository) VideoReplicationOverviewCounts() (VideoReplicationOverviewCounts, error) {
	var c VideoReplicationOverviewCounts
	if err := r.db.Model(&model.VideoReplicationProject{}).Count(&c.Projects).Error; err != nil {
		return c, err
	}
	if err := r.db.Model(&model.VideoReplicationAnalysis{}).Count(&c.Analyses).Error; err != nil {
		return c, err
	}
	if err := r.db.Model(&model.VideoReplicationAnalysis{}).
		Where("status IN ?", []string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}).
		Count(&c.ActiveAnalyses).Error; err != nil {
		return c, err
	}
	if err := r.db.Model(&model.VideoReplicationRun{}).Count(&c.Runs).Error; err != nil {
		return c, err
	}
	if err := r.db.Model(&model.VideoReplicationRun{}).
		Where("status IN ?", []string{model.VideoReplicationStatusPending, model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}).
		Count(&c.ActiveRuns).Error; err != nil {
		return c, err
	}
	if err := r.db.Model(&model.VideoReplicationSegment{}).
		Where("is_active = ? AND status = ?", true, model.VideoReplicationStatusPending).
		Count(&c.PendingSegs).Error; err != nil {
		return c, err
	}
	if err := r.db.Model(&model.VideoReplicationSegment{}).
		Where("is_active = ? AND status IN ?", true, []string{model.VideoReplicationStatusQueued, model.VideoReplicationStatusRunning}).
		Count(&c.RunningSegs).Error; err != nil {
		return c, err
	}
	if err := r.db.Model(&model.VideoReplicationVoice{}).Count(&c.Voices).Error; err != nil {
		return c, err
	}
	return c, nil
}

func (r *Repository) AdminListVideoReplicationRuns(filter VideoReplicationTaskFilter) ([]model.VideoReplicationRun, int64, error) {
	page := filter.Page
	if page < 1 {
		page = 1
	}
	pageSize := filter.PageSize
	if pageSize < 1 || pageSize > 100 {
		pageSize = 20
	}
	q := r.db.Model(&model.VideoReplicationRun{})
	if status := strings.TrimSpace(filter.Status); status != "" {
		q = q.Where("status = ?", status)
	}
	if userID := strings.TrimSpace(filter.UserID); userID != "" {
		q = q.Where("user_id = ?", userID)
	}
	if keyword := strings.TrimSpace(filter.Keyword); keyword != "" {
		q = q.Where("id LIKE ? OR project_id LIKE ?", "%"+keyword+"%", "%"+keyword+"%")
	}
	var total int64
	if err := q.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var items []model.VideoReplicationRun
	err := q.Order("updated_at desc, id desc").
		Offset((page - 1) * pageSize).
		Limit(pageSize).
		Find(&items).Error
	return items, total, err
}

func (r *Repository) AdminListVideoReplicationAnalyses(filter VideoReplicationTaskFilter) ([]model.VideoReplicationAnalysis, int64, error) {
	page := filter.Page
	if page < 1 {
		page = 1
	}
	pageSize := filter.PageSize
	if pageSize < 1 || pageSize > 100 {
		pageSize = 20
	}
	q := r.db.Model(&model.VideoReplicationAnalysis{})
	if status := strings.TrimSpace(filter.Status); status != "" {
		q = q.Where("status = ?", status)
	}
	if userID := strings.TrimSpace(filter.UserID); userID != "" {
		q = q.Where("user_id = ?", userID)
	}
	if keyword := strings.TrimSpace(filter.Keyword); keyword != "" {
		q = q.Where("id LIKE ? OR project_id LIKE ?", "%"+keyword+"%", "%"+keyword+"%")
	}
	var total int64
	if err := q.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var items []model.VideoReplicationAnalysis
	err := q.Order("updated_at desc, id desc").
		Offset((page - 1) * pageSize).
		Limit(pageSize).
		Find(&items).Error
	return items, total, err
}
