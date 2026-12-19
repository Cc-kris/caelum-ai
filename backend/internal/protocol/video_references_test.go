package protocol

import (
	"context"
	"reflect"
	"strings"
	"testing"
)

func TestVideoReferencesWithTopLevelPrompt(t *testing.T) {
	rule := VideoReferenceContract{Layout: "input-media-top-prompt", Token: "@参考图{n}"}
	request := GenerationRequest{Prompt: "参考图1起身", Images: []MediaReference{{ID: "actor", URL: "actor.png", Role: "reference_image"}}}
	input := map[string]any{"prompt": "独立的嵌套字段", "media": []any{
		map[string]any{"type": "reference_audio", "url": "voice.mp3"},
		map[string]any{"type": "reference_image", "url": "actor.png"},
	}}
	body := map[string]any{"prompt": request.Prompt, "input": input}
	bound, err := rule.Bind(request, &RequestSpec{Body: body})
	if err != nil || bound.Tokens["actor"] != "@参考图1" {
		t.Fatalf("reference binding=%v err=%v", bound.Tokens, err)
	}
	bound.Set("@参考图1起身")
	if body["prompt"] != "@参考图1起身" || input["prompt"] != "独立的嵌套字段" {
		t.Fatalf("wrong prompt slot: %v", body)
	}
}

func TestVideoReferencesWithMetadataImages(t *testing.T) {
	rule := VideoReferenceContract{Layout: "metadata-reference-images", Token: "参考图{n}"}
	request := GenerationRequest{Prompt: "角色走入场景", Images: []MediaReference{
		{ID: "actor", URL: "actor.png", Order: 1}, {ID: "scene", URL: "scene.png", Order: 2},
	}}
	metadata := map[string]any{"referenceImages": []any{"scene.png", "actor.png"}}
	body := map[string]any{"prompt": request.Prompt, "metadata": metadata}
	bound, err := rule.Bind(request, &RequestSpec{Body: body})
	if err != nil || bound.Tokens["scene"] != "参考图1" || bound.Tokens["actor"] != "参考图2" {
		t.Fatalf("reference binding=%v err=%v", bound.Tokens, err)
	}
	bound.Set("参考图2走入参考图1")
	if body["prompt"] != "参考图2走入参考图1" || metadata["prompt"] != nil {
		t.Fatalf("wrong prompt slot: %v", body)
	}
}

func TestIndexedVideoReferenceSlots(t *testing.T) {
	rule := VideoReferenceContract{Layout: "indexed-images", Token: "@图片{n}"}
	request := GenerationRequest{Prompt: "参考图1和参考图2", Images: []MediaReference{{ID: "one", URL: "one.png"}, {ID: "two", URL: "two.png"}}}
	body := map[string]any{"prompt": request.Prompt, "ref_image_1": "one.png", "ref_image_0": "two.png", "ref_audio_0": "audio.mp3", "first_frame": "frame.png"}
	spec := RequestSpec{Body: body}
	prompt, err := rule.Bind(request, &spec)
	if err != nil || prompt.Tokens["two"] != "@图片1" || prompt.Tokens["one"] != "@图片2" {
		t.Fatalf("wire order = %v, %v", prompt.Tokens, err)
	}
	delete(body, "ref_image_0")
	if _, err := rule.Bind(request, &spec); err == nil || !strings.Contains(err.Error(), "ref_image_0") {
		t.Fatalf("gap in indexed keys was accepted: %v", err)
	}
}

func TestSeedanceVideosCompatibleBindsModelSpecificImageSlots(t *testing.T) {
	adapter := officialPackageAdapter(t, "seedance-videos-compatible.yingce-plugin", "seedance-videos-compatible")
	images := []MediaReference{
		{ID: "scene", URL: "https://cdn.example/scene.png", Order: 2},
		{ID: "actor", URL: "https://cdn.example/actor.png", Order: 1},
	}
	for _, test := range []struct {
		model, field  string
		want          []any
		first, second string
	}{
		{
			model: "seedance2.0-fast-ci-j", field: "image_urls",
			want:  []any{"https://cdn.example/actor.png", "https://cdn.example/scene.png"},
			first: "actor", second: "scene",
		},
		{
			model: "seedance2.0-mini", field: "images",
			want:  []any{"https://cdn.example/scene.png", "https://cdn.example/actor.png"},
			first: "scene", second: "actor",
		},
	} {
		t.Run(test.model, func(t *testing.T) {
			request := GenerationRequest{
				Model: test.model, Prompt: "参考图1和参考图2", InterfaceType: "seedance-videos-compatible",
				Images: images,
			}
			spec, err := adapter.BuildCreate(context.Background(), RequestContext{Request: request})
			if err != nil {
				t.Fatal(err)
			}
			body := manifestTestBody(t, spec)
			got, ok := body[test.field].([]any)
			if !ok || !reflect.DeepEqual(got, test.want) {
				t.Fatalf("wire %s = %#v, want %#v", test.field, body[test.field], test.want)
			}
			otherField := "images"
			if test.field == "images" {
				otherField = "image_urls"
			}
			if body[otherField] != nil {
				t.Fatalf("unexpected wire field %s = %#v", otherField, body[otherField])
			}
			bound, err := adapter.Metadata().VideoReferences.Bind(request, &spec)
			if err != nil {
				t.Fatal(err)
			}
			if bound.Tokens[test.first] != "参考图1" || bound.Tokens[test.second] != "参考图2" {
				t.Fatalf("bound slots = %#v, want %s at slot 1 and %s at slot 2", bound.Tokens, test.first, test.second)
			}
			if test.model == "seedance2.0-fast-ci-j" {
				duplicateBody := make(map[string]any, len(body)+1)
				for key, value := range body {
					duplicateBody[key] = value
				}
				duplicateBody["images"] = got
				duplicateSpec := spec
				duplicateSpec.Body = duplicateBody
				if _, err := adapter.Metadata().VideoReferences.Bind(request, &duplicateSpec); err == nil {
					t.Fatal("ambiguous duplicate image fields were accepted")
				}
			}
		})
	}
}

func TestMultipartVideoReferenceSlotsKeepHistoricalFileOrder(t *testing.T) {
	rule := VideoReferenceContract{Layout: "multipart-references", Token: "参考图{n}"}
	request := GenerationRequest{
		Prompt: "参考图1和参考图2",
		Images: []MediaReference{
			{ID: "actor", URL: "https://cdn.example/actor.png"},
			{ID: "scene", URL: "https://cdn.example/scene.png"},
		},
	}
	spec := RequestSpec{
		ContentType: "multipart/form-data",
		Body:        map[string]any{"prompt": request.Prompt},
		Files: []RequestFilePart{
			{Name: "input_reference", Reference: MediaReference{ID: "actor", URL: "https://cdn.example/actor.png"}},
			{Name: "input_reference[]", Reference: MediaReference{ID: "scene", URL: "https://cdn.example/scene.png"}},
		},
	}
	bound, err := rule.Bind(request, &spec)
	if err != nil || bound.Tokens["actor"] != "参考图1" || bound.Tokens["scene"] != "参考图2" {
		t.Fatalf("historical multipart slots = %#v, %v", bound.Tokens, err)
	}
}

// 上游网关只接受 JSON，参考图必须走 body.image_urls 数组（multipart 一律 400）。
func TestOpenAIVideoReferenceModes(t *testing.T) {
	adapter := officialPackageAdapter(t, "openai-videos.yingce-plugin", "newapi")
	images := []MediaReference{
		{ID: "image-b", URL: "https://cdn.example.com/b.png", Order: 2},
		{ID: "image-a", URL: "https://cdn.example.com/a.png", Order: 1},
	}
	for _, entry := range []struct {
		operation string
		count     int
		invalid   bool
	}{
		{"text_to_video", 0, false}, {"text_to_video", 1, true},
		{"", 1, false}, {"image_to_video", 1, false},
		{"", 2, true}, {"image_to_video", 2, true},
		{"reference_to_video", 1, false}, {"reference_to_video", 2, false},
	} {
		request := GenerationRequest{Model: "video", Prompt: "prompt", Operation: entry.operation, Images: images[:entry.count]}
		spec, err := adapter.BuildCreate(context.Background(), RequestContext{Request: request})
		if (err != nil) != entry.invalid {
			t.Fatalf("operation %q count %d: %v", entry.operation, entry.count, err)
		}
		if entry.invalid {
			continue
		}
		if spec.ContentType != "application/json" || len(spec.Files) != 0 {
			t.Fatalf("operation %q count %d: contentType=%q files=%d, want JSON without parts",
				entry.operation, entry.count, spec.ContentType, len(spec.Files))
		}
		body := manifestTestBody(t, spec)
		want := make([]any, 0, entry.count)
		for index := entry.count - 1; index >= 0; index-- {
			want = append(want, images[index].URL)
		}
		got, _ := body["image_urls"].([]any)
		if entry.count == 0 && body["image_urls"] == nil {
			continue
		}
		if len(got) != len(want) {
			t.Fatalf("operation %q: image_urls = %#v, want %#v", entry.operation, body["image_urls"], want)
		}
		for index := range want {
			if got[index] != want[index] {
				t.Errorf("operation %q: image_urls[%d] = %#v, want %#v", entry.operation, index, got[index], want[index])
			}
		}
	}
}

func TestAutoDLU30UsesOrderedImageAndAudioSlots(t *testing.T) {
	adapter := officialPackageAdapter(t, "autodl-comfyui.yingce-plugin", "autodl-comfyui")
	request := GenerationRequest{
		Model: "minimax_h3_zm_u30", Prompt: "参考图1", Operation: "image_to_video",
		Images: []MediaReference{{ID: "subject", Role: "reference_image", URL: "subject.png", Order: 2}, {ID: "frame", Role: "first_frame", URL: "frame.png", Order: 1}},
		Audios: []MediaReference{{URL: "voice.mp3"}},
	}
	spec, err := adapter.BuildCreate(context.Background(), RequestContext{Request: request})
	if err != nil {
		t.Fatal(err)
	}
	body := spec.Body.(map[string]any)
	if body["ref_image_0"] != "frame.png" || body["ref_image_1"] != "subject.png" || body["ref_audio_0"] != "voice.mp3" {
		t.Fatalf("U30 image/audio fields: %v", body)
	}
	prompt, err := adapter.Metadata().VideoReferences.Bind(request, &spec)
	if err != nil || prompt.Tokens["subject"] != "@图片2" {
		t.Fatalf("subject should occupy slot 2: %v, %v", prompt.Tokens, err)
	}
}
