package app

import (
	"context"
	"encoding/json"
	"fmt"
	"image/color"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
	"yingce/backend/internal/repository"
)

func TestVideoReferenceTransportUsesBuiltProtocolRequest(t *testing.T) {
	s := &Service{}
	cases := []struct {
		protocol model.ChannelInterfaceType
		want     bool
	}{
		{protocol: model.ChannelInterfaceNewAPIVideo, want: false},
		{protocol: model.ChannelInterfaceNewAPIChannel1, want: true},
		{protocol: model.ChannelInterfaceNewAPIChannel2, want: true},
		{protocol: model.ChannelInterfaceVolcengineArkVideo, want: true},
	}
	for _, test := range cases {
		t.Run(string(test.protocol), func(t *testing.T) {
			got := s.channelRouteTransportsVideoReference(model.ChannelModel{
				Protocol: test.protocol,
				ModelKey: "probe-model",
			})
			if got != test.want {
				t.Fatalf("video-reference transport = %v, want %v", got, test.want)
			}
		})
	}
}

func TestVideoReferenceTransportOfficialManifests(t *testing.T) {
	for _, tc := range []struct {
		pkg, provider string
		want          bool
	}{
		{"coolhs-wan3-relay", "coolhs-wan3-relay", true},
		{"openai-videos", "newapi", false},
	} {
		t.Run(tc.pkg, func(t *testing.T) {
			data, err := os.ReadFile(filepath.Join("..", "..", "..", "plugin-packages", tc.pkg, "manifest.json"))
			if err != nil {
				t.Fatal(err)
			}
			adapter, err := protocol.LoadManifest(data)
			if err != nil {
				t.Fatal(err)
			}
			if adapter.Metadata().ID != tc.provider {
				t.Fatalf("unexpected provider: %s", adapter.Metadata().ID)
			}
			registry, err := protocol.NewRegistry(adapter)
			if err != nil {
				t.Fatal(err)
			}
			cm := model.ChannelModel{Protocol: model.ChannelInterfaceType(tc.provider), ModelKey: "wan3"}
			intent := ModelRequestIntent{Capability: "video", Inputs: map[string]int{"image": 1, "video": 2, "audio": 1}, Options: map[string]any{"videoSeconds": 5, "vquality": "720p"}}
			if got := protocolRegistryTransportsVideoReference(registry, cm, intent); got != tc.want {
				t.Fatalf("video transport = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestVideoReferenceProtocolFiltersBeforePriorityAndRetry(t *testing.T) {
	registry, err := protocol.NewRegistry()
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		id    string
		field string
	}{
		{id: "test-video-template-omits-videos"},
		{id: "test-video-template-sends-videos", field: `,"videos":"request.videos"`},
	} {
		manifest := fmt.Sprintf(`{"apiVersion":"yingce.plugin/v1","id":%q,"version":"1.0.0","name":"Test","author":"Test","documentation":"# Test","contributes":{"providers":[{"id":%q,"label":"Test","capabilities":["video"],"scopes":["canvas"],"create":{"method":"POST","path":"/tasks","fields":{"model":"request.model","prompt":"request.prompt"%s}},"poll":{"method":"GET","path":"/tasks/{{taskId}}"},"response":{"taskIdPaths":["id"],"statusPaths":["status"],"resultPaths":["video_url"],"resultKind":"video"}}]}}`, test.id, test.id, test.field)
		if err := registry.RegisterManifest([]byte(manifest)); err != nil {
			t.Fatal(err)
		}
	}
	s := &Service{pluginRuntime: &pluginRuntime{registry: registry}}
	capability := CapabilitySpec{Version: 1, Capability: "video", Inputs: map[string]InputConstraint{"video": {Max: 2}}}
	intent := ModelRequestIntent{Capability: "video", Inputs: map[string]int{"video": 1}}
	routes := []cachedLogicalRoute{
		{Route: model.LogicalModelRoute{ID: "bad-high", Enabled: true, Weight: 1, Priority: 20}, ChannelModel: model.ChannelModel{ID: "bad", ChannelID: "bad-channel", Protocol: model.ChannelInterfaceType("test-video-template-omits-videos"), ModelKey: "bad"}, CapabilitySpec: capability},
		{Route: model.LogicalModelRoute{ID: "good-low", Enabled: true, Weight: 1, Priority: 1}, ChannelModel: model.ChannelModel{ID: "good", ChannelID: "good-channel", Protocol: model.ChannelInterfaceType("test-video-template-sends-videos"), ModelKey: "good"}, CapabilitySpec: capability},
	}
	eligible := s.eligibleLogicalRoutes(nil, routes, intent, nil, false)
	if len(eligible) != 1 || eligible[0].Route.ID != "good-low" {
		t.Fatalf("unsupported high-priority template survived routing: %+v", eligible)
	}
	if retry := s.eligibleLogicalRoutes(nil, routes, intent, map[string]bool{"good-low": true}, false); len(retry) != 0 {
		t.Fatalf("retry reused or selected a route without video transport: %+v", retry)
	}
	withoutReference := intent
	withoutReference.Inputs = map[string]int{}
	if ordinary := s.eligibleLogicalRoutes(nil, routes, withoutReference, nil, false); len(ordinary) != 2 || ordinary[0].Route.ID != "bad-high" {
		t.Fatalf("video-only transport filter changed ordinary video routing: %+v", ordinary)
	}
}

func TestBoundTaskDispatchChecksPinnedVideoProtocol(t *testing.T) {
	for _, test := range []struct {
		name  string
		field string
		want  bool
	}{
		{name: "template omits videos", want: false},
		{name: "template carries videos", field: `,"videos":"request.videos"`, want: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			s, db, _, user := newVideoReplicationTestService(t)
			const providerID = "test-pinned-video-provider"
			const digest = "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
			manifest := fmt.Sprintf(`{"apiVersion":"yingce.plugin/v1","id":%q,"version":"1.0.0","name":"Test","author":"Test","documentation":"# Test","contributes":{"providers":[{"id":%q,"label":"Test","capabilities":["video"],"scopes":["canvas"],"create":{"method":"POST","path":"/tasks","fields":{"model":"request.model"%s}},"poll":{"method":"GET","path":"/tasks/{{taskId}}"},"response":{"taskIdPaths":["id"],"statusPaths":["status"],"resultPaths":["video_url"],"resultKind":"video"}}]}}`, providerID, providerID, test.field)
			adapter, err := protocol.LoadManifest([]byte(manifest))
			if err != nil {
				t.Fatal(err)
			}
			registry, err := protocol.NewRegistry()
			if err != nil {
				t.Fatal(err)
			}
			if err := registry.RegisterRelease("test-plugin", "1.0.0", digest, true, true, []protocol.Adapter{adapter}, nil); err != nil {
				t.Fatal(err)
			}
			s.pluginRuntime = &pluginRuntime{registry: registry}
			if err := db.Model(&model.ChannelModel{}).Where("id = ?", "cm-vid").Updates(map[string]any{
				"protocol": providerID, "protocol_release": digest,
			}).Error; err != nil {
				t.Fatal(err)
			}
			binding, err := json.Marshal(taskProtocolBinding{
				Digest: digest, ProviderID: providerID, ChannelID: "channel", ChannelModelID: "cm-vid",
				UpstreamModel: "doubao-seedance-2-5", Capability: "video",
			})
			if err != nil {
				t.Fatal(err)
			}
			task := &model.Task{
				ID: "bound-video", UserID: user.ID, Type: "canvas_video", LogicalModelID: "lm-video-commerce",
				LogicalModelRevisionID: "lmr-video-commerce-1", RouteID: "route-video-commerce-1", ChannelModelID: "cm-vid",
				ProtocolBindingJSON: string(binding),
				InputJSON:           `{"mode":"video","referenceVideos":[{"url":"https://media.example/reference.mp4"}],"metadata":{"videoEditOperation":"reference_to_video"}}`,
			}
			_, err = s.routedModelForTaskSelection(task)
			if (err == nil) != test.want {
				t.Fatalf("pinned route dispatch error = %v, want success=%v", err, test.want)
			}
		})
	}
}

func TestCommerceVideoDispatchKeepsReferenceMediaTypesSeparate(t *testing.T) {
	svc, _, _, user := newVideoReplicationTestService(t)
	item := &repository.CommercePendingItem{
		UserID:              user.ID,
		ParamsJSON:          `{"_useVideoReference":true}`,
		Kind:                repository.CommercePendingVideoSegment,
		Mode:                "video",
		LogicalModelID:      "lm-video-commerce",
		ReferenceResourceID: "source-video",
		PaddedResourceID:    "padded-product-image",
		DurationMs:          5000,
		StartMs:             1000,
		EndMs:               3000,
	}
	request, err := svc.buildCommerceDispatchTaskRequest(item)
	if err != nil {
		t.Fatal(err)
	}
	videos, ok := request.Input["referenceVideos"].([]any)
	if !ok || len(videos) != 1 {
		t.Fatalf("referenceVideos = %#v", request.Input["referenceVideos"])
	}
	videoJSON, _ := json.Marshal(videos)
	if !containsReferenceID(videoJSON, "source-video") || containsReferenceID(videoJSON, "padded-product-image") {
		t.Fatalf("referenceVideos mixed reference image: %s", videoJSON)
	}
	images, ok := request.Input["referenceImages"].([]any)
	if !ok || len(images) != 1 {
		t.Fatalf("referenceImages = %#v", request.Input["referenceImages"])
	}
	imageJSON, _ := json.Marshal(images)
	if !containsReferenceID(imageJSON, "padded-product-image") || containsReferenceID(imageJSON, "source-video") {
		t.Fatalf("referenceImages mixed reference video: %s", imageJSON)
	}
	if request.Input["referenceVideoStartMs"] != int64(1000) || request.Input["referenceVideoEndMs"] != int64(3000) {
		t.Fatalf("reference video window = (%v, %v)", request.Input["referenceVideoStartMs"], request.Input["referenceVideoEndMs"])
	}
}

func TestCommerceVideoDispatchCutsReferenceWindowBeforeSubmission(t *testing.T) {
	svc, _, _, user := newVideoReplicationTestService(t)
	sourceID := videoTestResource(t, svc, user.ID, 8)
	item := &repository.CommercePendingItem{
		Kind:                repository.CommercePendingVideoSegment,
		Mode:                "video",
		UserID:              user.ID,
		LogicalModelID:      "lm-video-commerce",
		ReferenceResourceID: sourceID,
		DurationMs:          5001,
		StartMs:             2000,
		EndMs:               4000,
		Prompt:              "reference window contract",
		ParamsJSON:          `{"_useVideoReference":true,"config":{"size":"16:9","vquality":"720p"}}`,
	}
	request, err := svc.prepareCommerceDispatch(context.Background(), item)
	if err != nil {
		t.Fatal(err)
	}
	refs, ok := request.Input["referenceVideos"].([]any)
	if !ok || len(refs) != 1 {
		t.Fatalf("referenceVideos = %#v", request.Input["referenceVideos"])
	}
	ref, ok := refs[0].(map[string]any)
	if !ok {
		t.Fatalf("reference video = %#v", refs[0])
	}
	cutID := strings.TrimPrefix(ref["storageKey"].(string), "resource:")
	if cutID == sourceID || cutID == "" {
		t.Fatalf("dispatch still uses original resource: %#v", ref)
	}
	resource, err := svc.repo.ResourceForUser(user.ID, cutID)
	if err != nil {
		t.Fatal(err)
	}
	probe, err := svc.probeStoredResourceMedia(context.Background(), resource)
	if err != nil {
		t.Fatal(err)
	}
	if probe.DurationMs < 1900 || probe.DurationMs > 2100 {
		t.Fatalf("cut duration = %dms, want the requested 2000ms window", probe.DurationMs)
	}
	if got := strconv.FormatInt(videoReferenceDuration(item.StartMs, item.EndMs, item.DurationMs), 10); got != "2000" || ref["durationMs"] != int64(2000) {
		t.Fatalf("reference billing duration = %#v, helper duration = %s", ref["durationMs"], got)
	}
	config, _ := request.Input["config"].(map[string]any)
	if config["videoSeconds"] != "6" {
		t.Fatalf("generated video duration = %#v, want ceil(5001ms)=6 seconds", config["videoSeconds"])
	}
}

func TestVideoReplicationTextAndImageOnlyModelSkipsVideoReference(t *testing.T) {
	s, db, _, user := newVideoReplicationTestService(t)
	const modelID = "lm-video-commerce"
	var revision model.LogicalModelRevision
	if err := db.First(&revision, "logical_model_id = ?", modelID).Error; err != nil {
		t.Fatal(err)
	}
	spec, err := DecodeCapabilitySpec(revision.CapabilitySpecJSON)
	if err != nil {
		t.Fatal(err)
	}
	spec.Operations = []string{"text_to_video", "image_to_video"}
	delete(spec.Inputs, "video")
	raw, err := json.Marshal(spec)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&revision).Update("capability_spec_json", string(raw)).Error; err != nil {
		t.Fatal(err)
	}
	s.invalidateRouteCatalog()
	project, err := s.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{
		Title: "text and image only", SourceResourceID: videoTestResource(t, s, user.ID, 4),
	})
	if err != nil {
		t.Fatal(err)
	}
	segment := VideoReplicationSegmentInput{VideoModelID: modelID, Prompt: "coffee", DurationMs: 5000, StartMs: 500, EndMs: 4001}
	quote := func() error {
		_, err := s.QuoteVideoReplicationRun(user.ID, project.ID, VideoReplicationRunQuoteRequest{Segments: []VideoReplicationSegmentInput{segment}})
		return err
	}
	if err := quote(); err == nil || !strings.Contains(err.Error(), "超出参考视频真实时长") {
		t.Fatalf("invalid window must fail even when video input is disabled: %v", err)
	}
	segment.EndMs = 2500
	segment.ReferenceResourceID = "missing"
	if err := quote(); err == nil || !strings.Contains(err.Error(), "参考视频资源不存在") {
		t.Fatalf("missing reference must fail: %v", err)
	}
	segment.ReferenceResourceID = ""
	if err := quote(); err != nil {
		t.Fatalf("text-only quote: %v", err)
	}
	product := seedShopTestImageResource(t, s, db, user.ID, "product", 64, 64, color.RGBA{A: 255})
	segment.ProductResourceID = product.ID
	segment.Params = map[string]any{"referenceVideos": []any{map[string]any{"storageKey": "resource:stale"}}, "referenceVideoStartMs": 1, "referenceVideoEndMs": 2}
	if _, err := s.CreateVideoReplicationRun(user.ID, project.ID, CreateVideoReplicationRunRequest{Segments: []VideoReplicationSegmentInput{segment}}); err != nil {
		t.Fatalf("image and prompt run: %v", err)
	}
	item, err := s.repo.ClaimNextPendingCommerceItemForUser(user.ID)
	if err != nil || item == nil || item.ReferenceResourceID != project.SourceResourceID {
		t.Fatalf("source must remain on the segment: %+v, err=%v", item, err)
	}
	t.Setenv("CANVAS_FFMPEG_PATH", "must-not-cut-the-reference")
	request, err := s.prepareCommerceDispatch(context.Background(), item)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"referenceVideos", "referenceVideoStartMs", "referenceVideoEndMs"} {
		if _, ok := request.Input[key]; ok {
			t.Fatalf("unexpected %s in dispatch: %#v", key, request.Input)
		}
	}
	images, _ := json.Marshal(request.Input["referenceImages"])
	if !containsReferenceID(images, product.ID) || request.Prompt != segment.Prompt || request.ProjectID != project.ID {
		t.Fatalf("dispatch lost product, prompt or project: %+v", request)
	}
}

func containsReferenceID(raw []byte, id string) bool { return strings.Contains(string(raw), id) }

func TestVideoReplicationReferenceDurationBeforeQuoteAndCut(t *testing.T) {
	s, _, _, user := newVideoReplicationTestService(t)
	const modelID = "lm-video-commerce"
	source := videoTestResource(t, s, user.ID, 21)
	project, err := s.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "reference duration", SourceResourceID: source})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		start, end int64
		want       bool
	}{
		{1000, 16000, true},
		{1000, 16001, false},
		{1000, 21000, false},
		{0, 0, false},
	} {
		segment := VideoReplicationSegmentInput{VideoModelID: modelID, Prompt: "demo", DurationMs: 5000, StartMs: tc.start, EndMs: tc.end}
		quote, err := s.QuoteVideoReplicationRun(user.ID, project.ID, VideoReplicationRunQuoteRequest{Segments: []VideoReplicationSegmentInput{segment}})
		if err != nil || quote.SegmentQuotes[0].useVideoReference != tc.want {
			t.Fatalf("window [%d,%d] want reference=%v: %+v, %v", tc.start, tc.end, tc.want, quote, err)
		}
	}
	item := &repository.CommercePendingItem{
		Kind: repository.CommercePendingVideoSegment, UserID: user.ID, LogicalModelID: modelID,
		ReferenceResourceID: source, DurationMs: 5000, StartMs: 1000, EndMs: 21000, ParamsJSON: `{"_useVideoReference":true}`,
	}
	t.Setenv("CANVAS_FFMPEG_PATH", "must-not-cut")
	if _, err := s.prepareCommerceDispatch(t.Context(), item); err == nil || !strings.Contains(err.Error(), "参考视频线路不可用") {
		t.Fatalf("over-limit frozen reference must fail before clipping: %v", err)
	}
}

func TestVideoReplicationReferenceFollowsUserRoutesAndFrozenQuote(t *testing.T) {
	s, db, _, user := newVideoReplicationTestService(t)
	const modelID = "lm-video-commerce"
	profile := DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceVolcengineArkVideo), "doubao-seedance-2-5")
	profile.Video.References.MaxVideos = 0
	for _, row := range []any{
		&model.ModelChannel{ID: "images", Scope: model.ChannelScopeSystem, Enabled: true, Name: "images only", BaseURL: "https://example.invalid/v1"},
		&model.ChannelModel{ID: "images-model", ChannelID: "images", ModelKey: "images-model", Capability: "video", Protocol: model.ChannelInterfaceVolcengineArkVideo, CapabilityConfigJSON: mustEncodeModelCapabilityConfig(t, profile), BillingMode: "fixed_request", UnitPriceMicrocredits: 100, PriceConfigured: true, Enabled: true},
		&model.ChannelModelPriceTier{ID: "images-tier", ChannelModelID: "images-model", SelectorKey: "{}", SelectorJSON: "{}", BillingMode: "fixed_request", UnitPriceMicrocredits: 100, PriceConfigured: true, Enabled: true},
		&model.LogicalModelRoute{ID: "images-route", LogicalModelRevisionID: "lmr-video-commerce-1", ChannelModelID: "images-model", Priority: 2, Weight: 100, Enabled: true},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := s.EnsureDefaultUserGroup(); err != nil {
		t.Fatal(err)
	}
	group, err := s.repo.UserGroupByCode(model.DefaultUserGroupCode)
	if err != nil {
		t.Fatal(err)
	}
	allowVideo := func(allow bool) {
		t.Helper()
		group.AllChannels = allow
		if err := s.repo.SaveUserGroupWithChannels(group, []string{"images"}, false); err != nil {
			t.Fatal(err)
		}
		s.invalidateUserGroups()
	}
	allowVideo(false)
	project, err := s.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "mixed routes", SourceResourceID: videoTestResource(t, s, user.ID, 4)})
	if err != nil {
		t.Fatal(err)
	}
	product := seedShopTestImageResource(t, s, db, user.ID, "product", 64, 64, color.RGBA{A: 255})
	segment := VideoReplicationSegmentInput{VideoModelID: modelID, Prompt: "demo", DurationMs: 5000, StartMs: 500, EndMs: 2500, ProductResourceID: product.ID, Params: map[string]any{videoReferencePolicyKey: true}}
	segments := []VideoReplicationSegmentInput{segment}
	assertQuote := func(want bool) {
		t.Helper()
		q, err := s.QuoteVideoReplicationRun(user.ID, project.ID, VideoReplicationRunQuoteRequest{Segments: segments})
		if err != nil || q.SegmentQuotes[0].useVideoReference != want {
			t.Fatalf("want video=%v, quote=%+v err=%v", want, q, err)
		}
	}
	assertQuote(false)
	run, err := s.CreateVideoReplicationRun(user.ID, project.ID, CreateVideoReplicationRunRequest{Segments: segments})
	if err != nil {
		t.Fatal(err)
	}
	claim := func() *repository.CommercePendingItem {
		t.Helper()
		item, err := s.repo.ClaimNextPendingCommerceItemForUser(user.ID)
		if err != nil || item == nil {
			t.Fatalf("claim: %+v, %v", item, err)
		}
		return item
	}
	item := claim()
	allowVideo(true)
	assertQuote(true)
	t.Setenv("CANVAS_FFMPEG_PATH", "must-not-cut")
	req, err := s.prepareCommerceDispatch(t.Context(), item)
	if err != nil || req.Input["referenceVideos"] != nil || req.Input[videoReferencePolicyKey] != nil || req.Input["referenceImages"] == nil {
		t.Fatalf("dispatch changed the quoted inputs: %+v, %v", req.Input, err)
	}
	// An enabled, visible route still has to match this segment's duration.
	segments[0].Params = map[string]any{"resolution": "1080p"}
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-vid").Update("selector_json", `{"vquality":"480p"}`).Error; err != nil {
		t.Fatal(err)
	}
	s.invalidateRouteCatalog()
	assertQuote(false)
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-vid").Update("selector_json", `{}`).Error; err != nil {
		t.Fatal(err)
	}
	s.invalidateRouteCatalog()
	assertQuote(true)
	if _, err := s.RegenerateVideoReplicationSegment(user.ID, run.Run.ID, 0, RegenerateSegmentRequest{Params: map[string]any{videoReferencePolicyKey: false}}); err != nil {
		t.Fatal(err)
	}
	item = claim()
	s.routeHealthMu.Lock()
	s.routeHealthBlocked["channel:channel"] = time.Now().Add(time.Minute)
	s.routeHealthMu.Unlock()
	assertQuote(false)
	if _, err := s.prepareCommerceDispatch(t.Context(), item); err == nil || !strings.Contains(err.Error(), "参考视频线路不可用") {
		t.Fatalf("lost reference route must fail before cutting: %v", err)
	}
}

func TestVideoReplicationRejectsDispatchPriceIncreaseBeforeReservation(t *testing.T) {
	s, db, admin, user := newVideoReplicationTestService(t)
	features := defaultFeatureAvailability()
	features.VideoReplicationEnabled, features.CreditsEnabled = true, true
	saveAdmissionFeatures(t, s, features)
	project, err := s.CreateVideoReplicationProject(user.ID, CreateVideoReplicationProjectRequest{Title: "price drift"})
	if err != nil {
		t.Fatal(err)
	}
	detail, err := s.CreateVideoReplicationRun(user.ID, project.ID, CreateVideoReplicationRunRequest{VideoModelID: "lm-video-commerce", Segments: makeVRSegments(1)})
	if err != nil {
		t.Fatal(err)
	}
	item, err := s.repo.ClaimNextPendingCommerceItemForUser(user.ID)
	if err != nil || item == nil || item.UnitMicrocredits <= 0 || item.UnitMicrocredits != detail.Quote.TotalMicrocredits {
		t.Fatalf("claimed quote: %+v, %v", item, err)
	}
	assertRejected := func() {
		t.Helper()
		req, err := s.prepareCommerceDispatch(t.Context(), item)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.CreateTask(user.ID, req); err == nil || !strings.Contains(err.Error(), "超过原报价") {
			t.Fatalf("expected a charge limit error: %v", err)
		}
		for _, row := range []any{&model.Task{}, &model.BillingOrder{}} {
			var count int64
			if err := db.Model(row).Count(&count).Error; err != nil || count != 0 {
				t.Fatalf("unexpected %T count %d, %v", row, count, err)
			}
		}
	}
	settings := s.loadVideoAgentSettings()
	settings.ModelConfigs[item.LogicalModelID] = VideoAgentModelConfig{MaxSegmentMicrocredits: item.UnitMicrocredits - 1}
	if _, err := s.AdminUpdateVideoAgentSettings(admin, settings); err != nil {
		t.Fatal(err)
	}
	assertRejected()
	delete(settings.ModelConfigs, item.LogicalModelID)
	if _, err := s.AdminUpdateVideoAgentSettings(admin, settings); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-vid").Update("unit_price_microcredits", 500).Error; err != nil {
		t.Fatal(err)
	}
	s.invalidateRouteCatalog()
	assertRejected()
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-vid").Update("unit_price_microcredits", 1).Error; err != nil {
		t.Fatal(err)
	}
	s.invalidateRouteCatalog()
	req, err := s.prepareCommerceDispatch(t.Context(), item)
	if err != nil {
		t.Fatal(err)
	}
	task, err := s.CreateTask(user.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	var order model.BillingOrder
	if err := db.First(&order, "task_id = ?", task.ID).Error; err != nil || !order.ChargeLimitSet || order.ChargeLimitMicrocredits != item.UnitMicrocredits {
		t.Fatalf("reservation lost its charge limit: %+v, %v", order, err)
	}
}
