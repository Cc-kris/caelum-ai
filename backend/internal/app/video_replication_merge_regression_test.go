package app

import (
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestVideoReplicationMergeSkipsDisabledComparisonAndClearsFailedOutput(t *testing.T) {
	svc, db, admin, user := newVideoReplicationTestService(t)
	sourceID := videoTestResource(t, svc, user.ID, 5)
	project, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "comparison status", SourceResourceID: sourceID})
	if err != nil {
		t.Fatal(err)
	}
	run, err := svc.CreateVideoReplicationRun(user.ID, project.ID, CreateVideoReplicationRunRequest{
		VideoModelID: "lm-video-commerce",
		Segments:     []VideoReplicationSegmentInput{{SegmentIndex: 0, Prompt: "output", DurationMs: 5000, VideoModelID: "lm-video-commerce"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	finished := time.Now().UTC()
	if err := db.Model(&model.VideoReplicationSegment{}).Where("id = ?", run.Segments[0].ID).Updates(map[string]any{
		"status": model.VideoReplicationStatusSucceeded, "output_resource_id": sourceID, "finished_at": finished,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.VideoReplicationRun{}).Where("id = ?", run.Run.ID).Updates(map[string]any{
		"status": model.VideoReplicationStatusSucceeded, "finished_at": finished,
	}).Error; err != nil {
		t.Fatal(err)
	}

	settings := svc.loadVideoAgentSettings()
	settings.ComparisonExportEnabled = false
	if _, err := svc.AdminUpdateVideoAgentSettings(admin, settings); err != nil {
		t.Fatal(err)
	}
	merged, err := svc.MergeVideoReplicationRun(t.Context(), user.ID, run.Run.ID, MergeVideoReplicationRunRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if merged.ComparisonStatus != "skipped" || merged.Run.ComparisonResourceID != "" {
		t.Fatalf("disabled comparison result = status %q resource %q", merged.ComparisonStatus, merged.Run.ComparisonResourceID)
	}

	settings = svc.loadVideoAgentSettings()
	settings.ComparisonExportEnabled = true
	if _, err := svc.AdminUpdateVideoAgentSettings(admin, settings); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.VideoReplicationRun{}).Where("id = ?", run.Run.ID).Update("comparison_resource_id", "stale-comparison-resource").Error; err != nil {
		t.Fatal(err)
	}
	merged, err = svc.MergeVideoReplicationRun(t.Context(), user.ID, run.Run.ID, MergeVideoReplicationRunRequest{Layout: "not-a-layout"})
	if err != nil {
		t.Fatal(err)
	}
	if merged.ComparisonStatus != "failed" || merged.ComparisonError == "" || merged.Run.ComparisonResourceID != "" {
		t.Fatalf("failed comparison retained stale output or omitted error: status=%q error=%q resource=%q", merged.ComparisonStatus, merged.ComparisonError, merged.Run.ComparisonResourceID)
	}
}
