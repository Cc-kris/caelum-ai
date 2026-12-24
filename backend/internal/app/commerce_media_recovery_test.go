package app

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func TestMediaTaskProjectCommerceOwnership(t *testing.T) {
	s, db, other, user := newVideoReplicationTestService(t)
	project := &model.VideoReplicationProject{ID: "replication", UserID: user.ID}
	if err := db.Create(project).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.EcommerceProject{ID: "shop", UserID: user.ID}).Error; err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"", "shop", project.ID} {
		if linked, err := s.mediaTaskProject(&model.Task{UserID: user.ID, ProjectID: id}); err != nil || linked != "" {
			t.Fatalf("project %q linked to %q: %v", id, linked, err)
		}
	}
	assertMissing := func(userID string) {
		t.Helper()
		_, err := s.mediaTaskProject(&model.Task{UserID: userID, ProjectID: project.ID})
		var appErr *AppError
		if !errors.As(err, &appErr) || appErr.Status != 404 || appErr.Message != "任务所属画布或项目已不存在" {
			t.Fatalf("expected project not found, got %v", err)
		}
	}
	assertMissing(other.ID)
	if err := s.repo.DeleteVideoReplicationProjectForUser(user.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	assertMissing(user.ID)
}

func TestVideoReplicationRecoverTaskMediaRegistersAndNotifies(t *testing.T) {
	s, db, _, user := newVideoReplicationTestService(t)
	project := &model.VideoReplicationProject{ID: "vr-project", UserID: user.ID}
	run := &model.VideoReplicationRun{ID: "vr-run", ProjectID: project.ID, UserID: user.ID, Status: model.VideoReplicationStatusFailed, FailedCount: 1}
	seg := &model.VideoReplicationSegment{ID: "seg", RunID: run.ID, ProjectID: project.ID, UserID: user.ID, TaskID: "recovered-video", IsActive: true,
		Status: model.VideoReplicationStatusFailed, ErrorCode: "task_failed", ErrorMessage: "register"}
	for _, row := range []any{project, run, seg} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	wake, unsubscribe := s.SubscribeVideoReplicationRunEvents(run.ID)
	defer unsubscribe()
	task := recoverCommerceMedia(t, s, db, user.ID, project.ID, seg.TaskID, "video", nil)
	select {
	case <-wake:
	default:
		t.Fatal("recovery did not wake SSE subscribers")
	}
	stored, events, err := s.VideoReplicationRunEventsAfter(user.ID, run.ID, 0, 10)
	if err != nil || stored.Status != model.VideoReplicationStatusSucceeded || stored.SucceededCount != 1 || stored.FailedCount != 0 {
		t.Fatalf("run after recovery = %+v, err=%v", stored, err)
	}
	if len(events) != 2 || events[0].EventType != "segment.succeeded" || events[1].EventType != "run.succeeded" {
		t.Fatalf("recovery events = %+v", events)
	}
	got, err := s.repo.ActiveVideoReplicationSegment(run.ID, 0)
	if err != nil || got.Status != model.VideoReplicationStatusSucceeded || got.OutputResourceID != "saved-video" || got.ErrorCode != "" || got.ErrorMessage != "" || got.FinishedAt == nil || !got.FinishedAt.Equal(*task.CompletedAt) {
		t.Fatalf("segment after recovery = %+v, err=%v", got, err)
	}
	if _, err := s.GetVideoReplicationRun(user.ID, run.ID); err != nil {
		t.Fatal(err)
	}
	if more, err := s.repo.ListVideoReplicationRunEventsAfter(run.ID, events[1].ID, 10); err != nil || len(more) != 0 {
		t.Fatalf("repeated sync emitted events: %+v, err=%v", more, err)
	}
}

func TestCommerceExecutionAdminRecoverTaskMedia(t *testing.T) {
	s, db, admin, user := newVideoReplicationTestService(t)
	project := &model.EcommerceProject{ID: "shop", UserID: user.ID}
	exec := &model.EcommerceExecution{ID: "exec", UserID: user.ID, ProjectID: project.ID, TaskID: "recovered-image",
		Status: model.EcommerceExecutionStatusFailed, ErrorCode: "task_failed", ErrorMessage: "register"}
	if err := db.Create(project).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(exec).Error; err != nil {
		t.Fatal(err)
	}
	task := recoverCommerceMedia(t, s, db, user.ID, project.ID, exec.TaskID, "image", admin)
	got, err := s.repo.EcommerceExecutionByID(user.ID, exec.ID)
	if err != nil || got.Status != model.EcommerceExecutionStatusSucceeded || got.ResourceID != "saved-image" || got.ErrorCode != "" || got.ErrorMessage != "" || got.FinishedAt == nil || !got.FinishedAt.Equal(*task.CompletedAt) {
		t.Fatalf("execution after recovery = %+v, err=%v", got, err)
	}
}

func TestCommerceExecutionAndVideoReplicationRecoveryGuards(t *testing.T) {
	s, db, _, user := newVideoReplicationTestService(t)
	run := &model.VideoReplicationRun{ID: "read-sync", UserID: user.ID, Status: model.VideoReplicationStatusFailed}
	if err := db.Create(run).Error; err != nil {
		t.Fatal(err)
	}
	const output = `{"video":{"resourceId":"recovered"}}`
	cases := []struct {
		id, before string
		taskStatus model.TaskStatus
		result     string
		want       string
	}{
		{"canceled", "canceled", model.TaskStatusSucceeded, output, "canceled"},
		{"no-resource", "failed", model.TaskStatusSucceeded, `{"video":{"url":"https://example.invalid"}}`, "failed"},
		{"retrying", "failed", model.TaskStatusRunning, output, "failed"},
		{"late-failure", "succeeded", model.TaskStatusFailed, "", "succeeded"},
		{"backfill", "succeeded", model.TaskStatusSucceeded, output, "succeeded"},
		{"recovered", "failed", model.TaskStatusSucceeded, output, "succeeded"},
	}
	rows := make([]model.EcommerceExecution, len(cases))
	for i, tc := range cases {
		task := &model.Task{ID: tc.id, UserID: user.ID, Type: "canvas_video", Status: tc.taskStatus, ResultJSON: tc.result}
		seg := &model.VideoReplicationSegment{ID: tc.id, UserID: user.ID, RunID: run.ID, TaskID: task.ID, SegmentIndex: i, IsActive: true, Status: tc.before}
		rows[i] = model.EcommerceExecution{ID: tc.id, UserID: user.ID, TaskID: task.ID, Status: tc.before}
		for _, row := range []any{task, seg, &rows[i]} {
			if err := db.Create(row).Error; err != nil {
				t.Fatal(err)
			}
		}
		if tc.want != "succeeded" || tc.taskStatus != model.TaskStatusSucceeded {
			if err := s.syncCommerceExecutionFromTask(task); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := s.syncShopImageExecutionRows(user.ID, rows); err != nil {
		t.Fatal(err)
	}
	_, segs, err := s.syncVideoReplicationRunStatus(user.ID, run.ID)
	if err != nil || len(segs) != len(cases) {
		t.Fatalf("segments=%d, err=%v", len(segs), err)
	}
	for i, tc := range cases {
		stored, err := s.repo.EcommerceExecutionByID(user.ID, tc.id)
		if err != nil {
			t.Fatal(err)
		}
		wantID := ""
		if tc.want == "succeeded" && tc.taskStatus == model.TaskStatusSucceeded {
			wantID = "recovered"
			if segs[i].FinishedAt == nil || stored.FinishedAt == nil {
				t.Errorf("%s: missing fallback completion time", tc.id)
			}
		}
		if segs[i].Status != tc.want || rows[i].Status != tc.want || stored.Status != tc.want || segs[i].OutputResourceID != wantID || stored.ResourceID != wantID || rows[i].ResourceID != wantID {
			t.Errorf("%s: segment=%+v, read=%+v, stored=%+v", tc.id, segs[i], rows[i], stored)
		}
	}
}

// Resume from the durable upload, with no URL or staged file to fall back to.
func recoverCommerceMedia(t *testing.T, s *Service, db *gorm.DB, userID, projectID, taskID, mode string, admin *model.User) *model.Task {
	t.Helper()
	resource := &model.Resource{ID: "saved-" + mode, UserID: userID, Kind: mode, Status: model.ResourceStatusReady, UploadKey: mediaUploadKey(taskID, 0)}
	task := &model.Task{ID: taskID, UserID: userID, ProjectID: projectID, Type: "canvas_" + mode, Status: model.TaskStatusRunning,
		InputJSON: `{"mode":"` + mode + `"}`, LeaseOwner: "original", LeaseExpiresAt: ptr(time.Now().Add(time.Minute)), RouteRun: 1}
	if err := db.Create(resource).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(task).Error; err != nil {
		t.Fatal(err)
	}
	checkpoint := &mediaCheckpoint{Mode: mode, StartedAt: time.Now(), Items: []mediaCheckpointItem{{ResourceID: resource.ID}}}
	if err := s.saveMediaCheckpoint(task, checkpoint, "register"); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(task).Updates(map[string]any{"status": model.TaskStatusFailed, "lease_owner": "", "lease_expires_at": nil}).Error; err != nil {
		t.Fatal(err)
	}
	var err error
	if admin == nil {
		_, err = s.RecoverTaskMedia(userID, taskID)
	} else {
		log := &model.ApiCallLog{ID: "failed-save", TaskID: taskID, UserID: userID, RequestKind: "register"}
		if err := db.Create(log).Error; err != nil {
			t.Fatal(err)
		}
		_, err = s.AdminRecoverTaskMedia(admin, log.ID, "")
	}
	if err != nil {
		t.Fatal(err)
	}
	claimed, err := s.repo.ClaimNextTask("recovery", time.Minute)
	if err != nil || claimed == nil || claimed.ID != taskID {
		t.Fatalf("claim: %v, err=%v", claimed, err)
	}
	result, err := s.resumeTaskMedia(context.Background(), claimed)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.finishTaskMediaRecovery(claimed, result, nil); err != nil {
		t.Fatal(err)
	}
	asset, err := s.repo.AssetForUser(userID, generationMediaAssetID(taskID, 0))
	if err != nil || !strings.Contains(asset.PayloadJSON, "resource:"+resource.ID) || strings.Contains(asset.PayloadJSON, "projectIds") {
		t.Fatalf("expected user-only asset, got %+v, err=%v", asset, err)
	}
	return claimed
}
