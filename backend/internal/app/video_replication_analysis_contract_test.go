package app

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestVideoReplicationAnalysisUsesInjectedModelOutput(t *testing.T) {
	svc, _, _, user := newVideoReplicationTestService(t)
	project, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "model analysis", SourceResourceID: videoTestResource(t, svc, user.ID, 8), SourceDurationMs: 8000, ProductName: "coffee"})
	if err != nil {
		t.Fatal(err)
	}
	var called atomic.Bool
	svc.videoReplicationAnalysisRunner = func(_ context.Context, userID, modelID, system, prompt string, images []string, out any) error {
		called.Store(true)
		if userID != user.ID || modelID != "selected-analysis-model" || len(images) != 6 || system == "" || prompt == "" {
			t.Errorf("analysis model call missing context: user=%q system=%q prompt=%q", userID, system, prompt)
		}
		return json.Unmarshal([]byte(`{"segments":[{"index":0,"startMs":0,"endMs":4000,"shotType":"detail","cameraMove":"push","action":"pour","scriptText":"fresh coffee","prompt":"A close-up of coffee pouring","sellingPoint":"aroma"},{"index":1,"startMs":4000,"endMs":8000,"shotType":"hero","cameraMove":"orbit","action":"show package","scriptText":"rich aroma","prompt":"Show the coffee package clearly","sellingPoint":"quality"}]}`), out)
	}
	analysis, err := svc.StartVideoReplicationAnalysis(context.Background(), user.ID, project.ID, StartVideoReplicationAnalysisRequest{ModelID: "selected-analysis-model"})
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		current, loadErr := svc.repo.VideoReplicationAnalysisForUser(user.ID, analysis.ID)
		if loadErr != nil {
			t.Fatal(loadErr)
		}
		if current.Status == model.VideoReplicationStatusSucceeded {
			if !called.Load() {
				t.Fatal("analysis model runner was not called")
			}
			var result struct {
				Segments []struct {
					Prompt       string `json:"prompt"`
					SellingPoint string `json:"sellingPoint"`
				} `json:"suggestedSegments"`
			}
			if err := json.Unmarshal([]byte(current.ResultJSON), &result); err != nil {
				t.Fatal(err)
			}
			if len(result.Segments) != 2 || result.Segments[0].Prompt != "A close-up of coffee pouring" || result.Segments[1].SellingPoint != "quality" {
				t.Fatalf("analysis result did not preserve model output: %+v", result.Segments)
			}
			return
		}
		if current.Status == model.VideoReplicationStatusFailed {
			t.Fatalf("analysis failed: %s %s", current.ErrorCode, current.ErrorMessage)
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("analysis did not finish before timeout")
}
