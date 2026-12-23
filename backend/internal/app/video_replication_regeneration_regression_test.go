package app

import (
	"encoding/json"
	"testing"

	"yingce/backend/internal/model"
)

func TestVideoReplicationRegenerationQuotesMergedParameters(t *testing.T) {
	svc, _, _, user := newVideoReplicationTestService(t)
	project, err := svc.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "regenerate params", SourceDurationMs: 5000})
	if err != nil {
		t.Fatal(err)
	}
	run, err := svc.CreateVideoReplicationRun(user.ID, project.ID, CreateVideoReplicationRunRequest{
		VideoModelID: "lm-video-commerce",
		Segments: []VideoReplicationSegmentInput{{
			SegmentIndex: 0, Prompt: "original prompt", DurationMs: 5000, VideoModelID: "lm-video-commerce",
			Params: map[string]any{"config": map[string]any{"size": "16:9", "vquality": "720p", "priceTierId": "tier-vid", "styleProfile": "preserve-me"}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	updated, err := svc.RegenerateVideoReplicationSegment(user.ID, run.Run.ID, 0, RegenerateSegmentRequest{
		VideoModelID: "lm-video-commerce", DurationMs: 6000, Params: map[string]any{"resolution": "1080p", "size": "9:16"},
	})
	if err != nil {
		t.Fatal(err)
	}
	var params map[string]any
	if err := json.Unmarshal([]byte(updated.ParamsJSON), &params); err != nil {
		t.Fatal(err)
	}
	config, _ := params["config"].(map[string]any)
	if params["resolution"] != "1080p" || params["size"] != "9:16" || config["styleProfile"] != "preserve-me" || config["priceTierId"] != "tier-vid" {
		t.Fatalf("regenerated parameters did not merge old settings with overrides: %#v", params)
	}
	if _, exists := config["vquality"]; exists {
		t.Fatalf("stale resolution remained in quote config after override: %#v", config)
	}
	if updated.DurationMs != 6000 || updated.VideoModelID != "lm-video-commerce" || updated.Status != model.VideoReplicationStatusPending {
		t.Fatalf("regenerated segment did not preserve the quoted model and duration: %+v", updated)
	}
}
