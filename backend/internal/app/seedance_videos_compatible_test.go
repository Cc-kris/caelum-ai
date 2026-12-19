package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestSeedanceVideosCompatibleReferenceContent(t *testing.T) {
	allowLoopbackProviderTest(t)
	center, err := newPluginRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var downloads atomic.Int32
	const image = "https://media.example/reference.jpg"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		t.Log(r.Method, r.URL.Path)
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/videos":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			refs, _ := body["image_urls"].([]any)
			if body["seconds"] != float64(5) || body["size"] != "1280x720" || len(refs) != 1 || refs[0] != image || body["duration"] != nil {
				t.Errorf("unexpected create body: %+v", body)
			}
			_, _ = w.Write([]byte(`{"id":"job1","status":"queued"}`))
		case "GET /v1/videos/job1":
			_, _ = w.Write([]byte(`{"object":"video","id":"job1","status":"completed","progress":100}`))
		case "GET /v1/videos/job1/content":
			downloads.Add(1)
			if r.Header.Get("Accept") != "video/mp4" {
				t.Error("missing MP4 accept header")
			}
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write([]byte("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"))
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL + "/v1", APIKey: "test", Model: "seedance2.0-fast-ci-j", APIFormat: "openai", InterfaceType: "seedance-videos-compatible", Size: "16:9", VQuality: "720p", VideoSeconds: "5"}
	ctx, cancel := context.WithTimeout(withProtocolRegistry(t.Context(), center.registrySnapshot()), 15*time.Second)
	defer cancel()
	policy := fastVideoPollPolicy()
	result, err := runVideoTaskWithPolicy(ctx, canvasGenerationInput{Mode: "video", Prompt: "a clip", Config: config, ReferenceImages: []providerMedia{{URL: image, Type: "image", MimeType: "image/jpeg"}}}, &policy)
	if err != nil {
		t.Fatal(err)
	}
	if result["mode"] != "video" || downloads.Load() != 1 {
		t.Fatalf("result=%v downloads=%d", result, downloads.Load())
	}
}
