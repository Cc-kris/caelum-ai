package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/ecommerceagent"
	"yingce/backend/internal/model"

	"gorm.io/gorm"
)

func ecommerceCreationTestService(t *testing.T) (*Service, *gorm.DB, string, CreationGuard) {
	t.Helper()
	s, db, id, guard := creationTestService(t)
	features := defaultFeatureAvailability()
	features.EcommerceEnabled, features.EcommerceVideoEnabled = true, true
	features.ImageWorkbenchEnabled, features.VideoWorkbenchEnabled = true, true
	saveAdmissionFeatures(t, s, features)
	return s, db, id, guard
}

func saveAdmissionFeatures(t *testing.T, s *Service, value FeatureAvailability) {
	t.Helper()
	encoded, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{Key: featureAvailabilitySettingKey, ValueJSON: string(encoded)}); err != nil {
		t.Fatal(err)
	}
}

func TestEcommerceFeatureAliasesAndJSONSchema(t *testing.T) {
	s, _ := newFeatureAvailabilityTestService(t)
	features := defaultFeatureAvailability()
	features.EcommerceEnabled, features.EcommerceVideoEnabled = true, true
	saveAdmissionFeatures(t, s, features)
	for _, feature := range []string{FeatureEcommerce, FeatureEcommerceVideo} {
		if enabled, err := s.FeatureEnabled(feature); err != nil || !enabled {
			t.Fatalf("feature %q = %v, %v", feature, enabled, err)
		}
	}
	if _, err := s.FeatureEnabled("Ecommerce"); err == nil {
		t.Fatal("feature names must use the canonical case")
	}
	public, err := s.FeatureAvailability()
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(public)
	if err != nil {
		t.Fatal(err)
	}
	var schema map[string]any
	if err := json.Unmarshal(encoded, &schema); err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{"ecommerceEnabled", "ecommerceVideoEnabled"} {
		if value, ok := schema[field].(bool); !ok || !value {
			t.Fatalf("field %s = %#v", field, schema[field])
		}
	}
}

func TestEcommerceAgentDoesNotRequireImageWorkbench(t *testing.T) {
	s, _ := mockEcommerceAgentService(t)
	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.ImageWorkbenchEnabled = false
	saveAdmissionFeatures(t, s, features)

	req := mockEcommerceRequest()
	req.IdempotencyKey = "decoupled-agent"
	if _, err := s.QuoteEcommerceAgent("owner", req); err != nil {
		t.Fatalf("quote with image workbench disabled: %v", err)
	}
	if _, err := s.GenerateEcommerceAgent(context.Background(), "owner", req, func(ecommerceagent.Event) error { return nil }); err != nil {
		t.Fatalf("generate with image workbench disabled: %v", err)
	}
}

func TestEcommerceTaskAdmissionUsesOwnedProjectAndMediaKind(t *testing.T) {
	s, db, _, _ := ecommerceCreationTestService(t)
	project, err := s.CreateEcommerceProject("user")
	if err != nil {
		t.Fatal(err)
	}
	foreign := &model.EcommerceProject{ID: "foreign-commerce", UserID: "other", DraftJSON: "{}", PlanJSON: "{}", Revision: 1}
	if err := db.Create(foreign).Error; err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, taskType, mode, workbenchKind, projectID, source, metadataProject, want string
		ecommerce, image, video, ecommerceVideo                                       bool
	}{
		{name: "project_without_source", taskType: "canvas_text", projectID: project.ID, want: "电商创作"},
		{name: "untrusted_source", taskType: "canvas_text", source: "ecommerce-agent", ecommerce: true, want: "必须关联"},
		{name: "foreign_project", taskType: "canvas_image", metadataProject: foreign.ID, ecommerce: true, image: true, want: "项目不存在"},
		{name: "ecommerce_image_decoupled_from_workbench", taskType: "canvas_image", projectID: project.ID, ecommerce: true},
		{name: "workbench_image_disabled", taskType: "canvas_image", workbenchKind: WorkbenchKindImage, projectID: project.ID, ecommerce: true, want: "生图"},
		{name: "image_enabled", taskType: "canvas_image", projectID: project.ID, ecommerce: true, image: true},
		{name: "video_as_text_type", taskType: "canvas_text", mode: "video", projectID: project.ID, ecommerce: true, video: true, want: "电商视频"},
		{name: "new_video_disabled", taskType: "canvas_video", projectID: project.ID, ecommerce: true, video: true, want: "电商视频"},
		{name: "ecommerce_video_decoupled_from_workbench", taskType: "canvas_video", projectID: project.ID, ecommerce: true, ecommerceVideo: true},
		{name: "workbench_video_allowed_by_ecommerce_video", taskType: "canvas_video", workbenchKind: WorkbenchKindVideo, projectID: project.ID, ecommerce: true, ecommerceVideo: true},
		{name: "workbench_video_standalone_allowed_by_ecommerce_video", taskType: "canvas_video", workbenchKind: WorkbenchKindVideo, ecommerceVideo: true},
		{name: "workbench_video_both_disabled", taskType: "canvas_video", workbenchKind: WorkbenchKindVideo, want: "视频"},
		{name: "video_enabled", taskType: "canvas_video", projectID: project.ID, ecommerce: true, video: true, ecommerceVideo: true},
		{name: "planning_without_media", taskType: "canvas_text", projectID: project.ID, ecommerce: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			features := defaultFeatureAvailability()
			features.EcommerceEnabled, features.ImageWorkbenchEnabled = tc.ecommerce, tc.image
			features.VideoWorkbenchEnabled, features.EcommerceVideoEnabled = tc.video, tc.ecommerceVideo
			saveAdmissionFeatures(t, s, features)
			input := map[string]any{"mode": tc.mode, "metadata": map[string]any{"source": tc.source, "ecommerceProjectId": tc.metadataProject}}
			err := s.requireTaskGenerationFeatures("user", tc.projectID, tc.taskType, "", tc.workbenchKind, "", input)
			if tc.want == "" && err != nil || tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)) {
				t.Fatalf("admission = %v, want %q", err, tc.want)
			}
		})
	}
}

func TestPublicWorkbenchVideoToolsAllowedByEcommerceVideo(t *testing.T) {
	s, _, _, _ := ecommerceCreationTestService(t)
	features := defaultFeatureAvailability()
	features.VideoWorkbenchEnabled = false
	features.EcommerceVideoEnabled = false
	saveAdmissionFeatures(t, s, features)
	if _, err := s.PublicWorkbenchTools(WorkbenchKindVideo); err == nil {
		t.Fatal("expected PublicWorkbenchTools(video) rejected when both switches are off")
	}
	features.EcommerceVideoEnabled = true
	saveAdmissionFeatures(t, s, features)
	if _, err := s.PublicWorkbenchTools(WorkbenchKindVideo); err != nil {
		t.Fatalf("expected PublicWorkbenchTools(video) allowed when ecommerceVideoEnabled=true, got %v", err)
	}
}

func TestEcommerceDisabledWritesKeepHistoryAndManualRetryGate(t *testing.T) {
	s, db, _, _ := ecommerceCreationTestService(t)
	project, err := s.CreateEcommerceProject("user")
	if err != nil {
		t.Fatal(err)
	}
	task := &model.Task{ID: newID(), UserID: "user", ProjectID: project.ID, Type: "canvas_text", Status: model.TaskStatusFailed, InputJSON: `{"mode":"text","config":{"channelId":"channel","model":"text-test"}}`}
	if err := db.Create(task).Error; err != nil {
		t.Fatal(err)
	}
	saveAdmissionFeatures(t, s, defaultFeatureAvailability())
	checks := []func() error{
		func() error { _, err := s.CreateEcommerceProject("user"); return err },
		func() error {
			_, err := s.SaveEcommerceProject("user", project.ID, SaveEcommerceProjectRequest{})
			return err
		},
		func() error {
			_, err := s.CreateEcommercePlanningTask("user", project.ID, CreateTaskRequest{})
			return err
		},
		func() error {
			_, err := s.RecommendEcommerceCreativeDirections("user", EcommerceCreativeDirectionsRequest{})
			return err
		},
		func() error {
			_, err := s.AnalyzeEcommerceAgent(context.Background(), "user", ecommerceagent.Request{})
			return err
		},
		func() error {
			_, err := s.GenerateEcommerceAgent(context.Background(), "user", ecommerceagent.Request{}, func(ecommerceagent.Event) error { return nil })
			return err
		},
		func() error { _, err := s.RetryTask("user", task.ID); return err },
	}
	for index, check := range checks {
		var denied *AuthError
		if err := check(); !errors.As(err, &denied) || denied.Status != 403 {
			t.Fatalf("write %d = %v", index, err)
		}
	}
	if _, err := s.EcommerceProject("user", project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.EcommerceProjects("user"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Task("user", task.ID); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{WorkbenchKindImage, WorkbenchKindVideo} {
		if _, err := s.WorkbenchTasks("user", kind, false, 10); err != nil {
			t.Fatalf("history %s: %v", kind, err)
		}
	}
	if _, err := s.EcommerceManagedSkills(&model.User{ID: "admin", Role: model.UserRoleAdmin}); err != nil {
		t.Fatalf("admin configuration was gated: %v", err)
	}
}

func TestEcommerceAcceptedResultPersistenceAndCancellationStayOpen(t *testing.T) {
	s, db, _, _ := ecommerceCreationTestService(t)
	project, err := s.CreateEcommerceProject("user")
	if err != nil {
		t.Fatal(err)
	}
	task := &model.Task{ID: newID(), UserID: "user", ProjectID: project.ID, Type: "canvas_text", Status: model.TaskStatusQueued, Stage: "等待队列调度", InputJSON: `{}`}
	if err := db.Create(task).Error; err != nil {
		t.Fatal(err)
	}
	saveAdmissionFeatures(t, s, defaultFeatureAvailability())
	platform, _ := ecommerceagent.PlatformFor("淘宝")
	brief := ecommerceagent.Brief{Category: "耳机"}
	analysis := ecommerceagent.Analysis{Brief: brief, Recommendations: ecommerceagent.MockStyleRecommendations(brief, platform, "main", 3, "1:1")}
	if _, err := s.storeEcommerceWorkbenchDirections("user", project.ID, EcommerceDraft{ProductName: "耳机", Category: "数码", Platform: "taobao", ImageType: "main", Count: 3, Ratio: "1:1"}, analysis); err != nil {
		t.Fatalf("accepted result was gated: %v", err)
	}
	if _, err := s.CancelTask(context.Background(), "user", task.ID); err != nil {
		t.Fatalf("queued cancellation was gated: %v", err)
	}
}

type ecommerceQueuedExecutionProbe struct {
	*Service
	calls int
}

func (p *ecommerceQueuedExecutionProbe) processTask(context.Context, model.Task) (map[string]interface{}, []map[string]interface{}, error) {
	p.calls++
	return nil, nil, errors.New("upstream timeout")
}

func TestEcommerceQueuedFeatureCheckPreservesAcceptedWork(t *testing.T) {
	for _, tc := range []struct {
		name, dispatch, requestID string
		uncertain                 bool
		wantCalls                 int
	}{
		{name: "unsent"},
		{name: "uncertain_billing", uncertain: true},
		{name: "accepted", dispatch: "accepted", uncertain: true, wantCalls: 1},
		{name: "unknown", dispatch: "submission_unknown", uncertain: true, wantCalls: 1},
		{name: "provider_id", requestID: "accepted-request", uncertain: true, wantCalls: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, db := newMediaRecoveryTestService(t)
			project := &model.EcommerceProject{ID: newID(), UserID: "user", DraftJSON: "{}", PlanJSON: "{}", Revision: 1}
			task := &model.Task{ID: newID(), UserID: "user", ProjectID: project.ID, Type: "canvas_text", Status: model.TaskStatusQueued, InputJSON: `{"mode":"text","config":{"channelId":"system","model":"test"}}`, RouteRun: 1, ProviderRequestID: tc.requestID}
			order := &model.BillingOrder{ID: newID(), UserID: "user", TaskID: task.ID, IdempotencyKey: newID(), Status: model.BillingStatusReserved, AmountMicrocredits: 100, ReservedAmountMicrocredits: 100}
			if tc.name == "uncertain_billing" {
				order.Status = model.BillingStatusUncertain
			}
			if tc.wantCalls > 0 {
				order.ProviderRequestID = "accepted-request"
			}
			task.BillingOrderID = order.ID
			for _, value := range []any{project, task, order, &model.CreditAccount{UserID: "user", AvailableMicrocredits: 900, ReservedMicrocredits: 100}} {
				if err := db.Create(value).Error; err != nil {
					t.Fatal(err)
				}
			}
			if tc.dispatch != "" {
				attempt := &model.RouteAttempt{ID: newID(), TaskID: task.ID, RouteRun: 1, DispatchState: tc.dispatch, ProviderRequestID: "accepted-attempt", Status: "selected", AttemptNumber: 1}
				if err := db.Create(attempt).Error; err != nil {
					t.Fatal(err)
				}
			}
			claimed, err := s.repo.ClaimNextTask("worker", time.Minute)
			if err != nil || claimed == nil {
				t.Fatalf("claim = %v, %v", claimed, err)
			}
			probe := &ecommerceQueuedExecutionProbe{Service: s}
			s.taskRouteExecutor = &taskRouteExecutor{port: probe}
			_ = s.taskWorker().processClaimedTask(claimed, nil)
			stored, err := s.repo.Task(task.ID)
			if err != nil {
				t.Fatal(err)
			}
			if probe.calls != tc.wantCalls || tc.wantCalls == 0 && !strings.Contains(stored.Error, "电商创作") {
				t.Fatalf("worker calls=%d error=%q", probe.calls, stored.Error)
			}
			bill, err := s.repo.BillingOrder(order.ID)
			if err != nil {
				t.Fatal(err)
			}
			wantStatus := model.BillingStatusRefunded
			if tc.uncertain {
				wantStatus = model.BillingStatusUncertain
			}
			if bill.Status != wantStatus {
				t.Fatalf("billing = %s, want %s", bill.Status, wantStatus)
			}
		})
	}
}

func seedCommerceAdmissionModels(t *testing.T, db *gorm.DB) {
	t.Helper()
	imageCap := mustEncodeModelCapabilityConfig(t, DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceOpenAIImage), "image-test"))
	videoCap := mustEncodeModelCapabilityConfig(t, DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceVolcengineArkVideo), "doubao-seedance-2-5"))
	for _, item := range []any{
		&model.ChannelModel{ID: "cm-img", ChannelID: "channel", ModelKey: "image-test", Capability: "image", Protocol: model.ChannelInterfaceOpenAIImage, CapabilityConfigJSON: imageCap, BillingMode: "fixed_request", UnitPriceMicrocredits: 100, PriceConfigured: true, Enabled: true},
		&model.ChannelModelPriceTier{ID: "tier-img", ChannelModelID: "cm-img", SelectorKey: "{}", SelectorJSON: "{}", BillingMode: "fixed_request", UnitPriceMicrocredits: 100, PriceConfigured: true, Enabled: true},
		&model.ChannelModel{ID: "cm-vid", ChannelID: "channel", ModelKey: "video-test", Capability: "video", Protocol: model.ChannelInterfaceVolcengineArkVideo, CapabilityConfigJSON: videoCap, BillingMode: "fixed_request", UnitPriceMicrocredits: 100, PriceConfigured: true, Enabled: true},
		&model.ChannelModelPriceTier{ID: "tier-vid", ChannelModelID: "cm-vid", SelectorKey: "{}", SelectorJSON: "{}", BillingMode: "fixed_request", UnitPriceMicrocredits: 100, PriceConfigured: true, Enabled: true},
	} {
		if err := db.Create(item).Error; err != nil {
			t.Fatal(err)
		}
	}
}

func TestEcommerceImageAllowedWhenImageWorkbenchDisabled(t *testing.T) {
	s, db, _, _ := ecommerceCreationTestService(t)
	seedCommerceAdmissionModels(t, db)
	project, err := s.CreateEcommerceProject("user")
	if err != nil {
		t.Fatal(err)
	}
	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.ImageWorkbenchEnabled = false
	saveAdmissionFeatures(t, s, features)

	task, err := s.CreateTask("user", CreateTaskRequest{
		ProjectID: project.ID,
		Type:      "canvas_image",
		Prompt:    "电商主图测试",
		Input: map[string]any{
			"mode":   "image",
			"prompt": "电商主图测试",
			"config": map[string]any{"channelId": "channel", "model": "image-test", "size": "1024x1024"},
		},
	})
	if err != nil {
		t.Fatalf("CreateTask() ecommerce image with imageWorkbench disabled failed: %v", err)
	}
	if task == nil || task.ID == "" {
		t.Fatalf("expected created task, got %#v", task)
	}

	features.EcommerceEnabled = false
	saveAdmissionFeatures(t, s, features)
	_, err = s.CreateTask("user", CreateTaskRequest{
		ProjectID: project.ID,
		Type:      "canvas_image",
		Prompt:    "电商主图拒绝测试",
		Input: map[string]any{
			"mode":   "image",
			"prompt": "电商主图拒绝测试",
			"config": map[string]any{"channelId": "channel", "model": "image-test"},
		},
	})
	var authErr *AuthError
	if !errors.As(err, &authErr) || authErr.Status != 403 || !strings.Contains(authErr.Message, "电商创作") {
		t.Fatalf("expected 403 ecommerce disabled error, got %#v", err)
	}
}

func TestEcommerceVideoAllowedWhenVideoWorkbenchDisabled(t *testing.T) {
	s, db, _, _ := ecommerceCreationTestService(t)
	seedCommerceAdmissionModels(t, db)
	project, err := s.CreateEcommerceProject("user")
	if err != nil {
		t.Fatal(err)
	}
	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.EcommerceVideoEnabled = true
	features.VideoWorkbenchEnabled = false
	saveAdmissionFeatures(t, s, features)

	task, err := s.CreateTask("user", CreateTaskRequest{
		ProjectID: project.ID,
		Type:      "canvas_video",
		Prompt:    "电商视频测试",
		Input: map[string]any{
			"mode":   "video",
			"prompt": "电商视频测试",
			"config": map[string]any{"channelId": "channel", "model": "video-test"},
		},
	})
	if err != nil {
		t.Fatalf("CreateTask() ecommerce video with videoWorkbench disabled failed: %v", err)
	}
	if task == nil || task.ID == "" {
		t.Fatalf("expected created task, got %#v", task)
	}

	features.EcommerceVideoEnabled = false
	saveAdmissionFeatures(t, s, features)
	_, err = s.CreateTask("user", CreateTaskRequest{
		ProjectID: project.ID,
		Type:      "canvas_video",
		Prompt:    "电商视频拒绝测试",
		Input: map[string]any{
			"mode":   "video",
			"prompt": "电商视频拒绝测试",
			"config": map[string]any{"channelId": "channel", "model": "video-test"},
		},
	})
	var authErr *AuthError
	if !errors.As(err, &authErr) || authErr.Status != 403 || !strings.Contains(authErr.Message, "电商视频") {
		t.Fatalf("expected 403 ecommerce video disabled error, got %#v", err)
	}
}

func TestVideoReplicationFeatureAdmission(t *testing.T) {
	s, db, _, _ := ecommerceCreationTestService(t)
	seedCommerceAdmissionModels(t, db)

	// Confirm all 5 new commerce feature flags default to false and reject with 403.
	defaults := defaultFeatureAvailability()
	saveAdmissionFeatures(t, s, defaults)
	for _, tc := range []struct {
		feature string
		wantMsg string
	}{
		{FeatureVideoReplication, "视频复刻"},
		{FeatureShopWorkflows, "店铺工作流"},
		{FeatureShopClip, "店铺剪辑"},
		{FeatureDouyinHot, "抖音热点"},
		{FeatureMarketingWorkbench, "营销工作台"},
	} {
		if enabled, err := s.FeatureEnabled(tc.feature); err != nil || enabled {
			t.Fatalf("default FeatureEnabled(%s) = %v, %v", tc.feature, enabled, err)
		}
		var authErr *AuthError
		if err := s.RequireFeature(tc.feature); !errors.As(err, &authErr) || authErr.Status != 403 || !strings.Contains(authErr.Message, tc.wantMsg) {
			t.Fatalf("default RequireFeature(%s) = %#v, want 403 containing %q", tc.feature, err, tc.wantMsg)
		}
	}

	// Rejected when videoReplication is false even if native video workbench & ecommerce video are enabled.
	features := defaultFeatureAvailability()
	features.VideoWorkbenchEnabled = true
	features.EcommerceEnabled = true
	features.EcommerceVideoEnabled = true
	features.VideoReplicationEnabled = false
	saveAdmissionFeatures(t, s, features)
	_, err := s.CreateTask("user", CreateTaskRequest{
		commerceFeature: FeatureVideoReplication,
		Type:            "canvas_video",
		Prompt:          "视频复刻拒绝测试",
		Input: map[string]any{
			"mode":   "video",
			"prompt": "视频复刻拒绝测试",
			"config": map[string]any{"channelId": "channel", "model": "video-test"},
		},
	})
	var authErr *AuthError
	if !errors.As(err, &authErr) || authErr.Status != 403 || !strings.Contains(authErr.Message, "视频复刻") {
		t.Fatalf("expected 403 videoReplication disabled error, got %#v", err)
	}

	// Allowed when videoReplication is true even if both native workbenches and ecommerce flags are false.
	features = defaultFeatureAvailability()
	features.VideoReplicationEnabled = true
	saveAdmissionFeatures(t, s, features)
	task, err := s.CreateTask("user", CreateTaskRequest{
		commerceFeature: FeatureVideoReplication,
		Type:            "canvas_video",
		Prompt:          "视频复刻放行测试",
		Input: map[string]any{
			"mode":   "video",
			"prompt": "视频复刻放行测试",
			"config": map[string]any{"channelId": "channel", "model": "video-test"},
		},
	})
	if err != nil {
		t.Fatalf("CreateTask() videoReplication failed: %v", err)
	}
	if task == nil || task.ID == "" {
		t.Fatalf("expected created task, got %#v", task)
	}

	// Unexported commerceFeature field cannot be injected from client JSON.
	var decoded CreateTaskRequest
	if err := json.Unmarshal([]byte(`{"commerceFeature":"videoReplication","type":"canvas_video","prompt":"x"}`), &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.commerceFeature != "" {
		t.Fatalf("client JSON must not populate commerceFeature, got %q", decoded.commerceFeature)
	}
}

func TestNativeToolboxStillBlockedWhenDisabled(t *testing.T) {
	s, _, _, _ := ecommerceCreationTestService(t)
	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.EcommerceVideoEnabled = true
	features.ImageWorkbenchEnabled = false
	features.VideoWorkbenchEnabled = false
	saveAdmissionFeatures(t, s, features)

	_, err := s.CreateWorkbenchTask("user", WorkbenchTaskInput{Kind: WorkbenchKindImage, Prompt: "生图工具箱"}, "trace", "req")
	var authErr *AuthError
	if !errors.As(err, &authErr) || authErr.Status != 403 || !strings.Contains(authErr.Message, "生图") {
		t.Fatalf("expected 403 image workbench disabled error, got %#v", err)
	}

	_, err = s.CreateWorkbenchTask("user", WorkbenchTaskInput{Kind: WorkbenchKindVideo, Prompt: "视频工具箱"}, "trace", "req")
	if !errors.As(err, &authErr) || authErr.Status != 403 || !strings.Contains(authErr.Message, "视频暂未开放") {
		t.Fatalf("expected 403 video workbench disabled error, got %#v", err)
	}

	// Forged workbench metadata via direct CreateTask must also remain blocked.
	_, err = s.CreateTask("user", CreateTaskRequest{
		Type:   "canvas_image",
		Prompt: "生图工作台元数据测试",
		Input: map[string]any{
			"mode":     "image",
			"prompt":   "生图工作台元数据测试",
			"metadata": map[string]any{"source": "workbench", "workbenchKind": WorkbenchKindImage},
			"config":   map[string]any{"channelId": "channel", "model": "image-test"},
		},
	})
	if !errors.As(err, &authErr) || authErr.Status != 403 || !strings.Contains(authErr.Message, "生图") {
		t.Fatalf("expected 403 forged workbench image task error, got %#v", err)
	}
}

func TestPatchCommerceFeatureAvailabilityPreservesOtherFlags(t *testing.T) {
	svc, db := newFeatureAvailabilityTestService(t)
	admin := &model.User{ID: "admin-1", Role: model.UserRoleAdmin}
	user := &model.User{ID: "user-1", Role: model.UserRoleUser}

	// Seed non-commerce flags to non-default values.
	initial := defaultFeatureAvailability()
	initial.WelcomeEnabled = false
	initial.ShortDramaEnabled = false
	initial.TeamsEnabled = true
	initial.CustomChannelsEnabled = false
	initial.FrontendModelsEnabled = true
	initial.HomeHallMode = "both"
	saved, err := svc.UpdateFeatureAvailability(admin, initial)
	if err != nil {
		t.Fatal(err)
	}

	boolPtr := func(v bool) *bool { return &v }

	// Non-admin must be rejected.
	if _, err := svc.PatchCommerceFeatureAvailability(user, CommerceFeatureAvailabilityPatch{EcommerceEnabled: boolPtr(true)}); err == nil {
		t.Fatal("non-admin must not patch commerce feature availability")
	}

	// Empty all-nil patch is safely idempotent and preserves all flags and metadata.
	noop, err := svc.PatchCommerceFeatureAvailability(admin, CommerceFeatureAvailabilityPatch{})
	if err != nil {
		t.Fatal(err)
	}
	if noop.FeatureAvailability != initial || noop.UpdatedBy != saved.UpdatedBy || !noop.UpdatedAt.Equal(saved.UpdatedAt) {
		t.Fatalf("empty patch mutated state: got %#v, want %#v", noop, saved)
	}
	var auditCount int64
	if err := db.Model(&model.AdminAuditEvent{}).Where("action = ?", "feature_availability.patch_commerce").Count(&auditCount).Error; err != nil {
		t.Fatal(err)
	}
	if auditCount != 0 {
		t.Fatalf("empty patch emitted %d audit events, want 0", auditCount)
	}

	// Partial patch enables selected commerce flags without touching unrelated flags.
	updated, err := svc.PatchCommerceFeatureAvailability(admin, CommerceFeatureAvailabilityPatch{
		EcommerceEnabled:          boolPtr(true),
		VideoReplicationEnabled:   boolPtr(true),
		ShopWorkflowsEnabled:      boolPtr(true),
		ShopClipEnabled:           boolPtr(true),
		DouyinHotEnabled:          boolPtr(true),
		MarketingWorkbenchEnabled: boolPtr(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	if !updated.EcommerceEnabled || !updated.VideoReplicationEnabled || !updated.ShopWorkflowsEnabled || !updated.ShopClipEnabled || !updated.DouyinHotEnabled || !updated.MarketingWorkbenchEnabled {
		t.Fatalf("expected patched commerce flags to be enabled: %#v", updated)
	}
	if updated.ImageWorkbenchEnabled || updated.VideoWorkbenchEnabled || updated.EcommerceVideoEnabled {
		t.Fatalf("unpatched commerce/toolbox flags should stay false: %#v", updated)
	}
	if updated.WelcomeEnabled || updated.ShortDramaEnabled || !updated.TeamsEnabled || updated.CustomChannelsEnabled || !updated.FrontendModelsEnabled || updated.HomeHallMode != "both" {
		t.Fatalf("unrelated flags were altered: %#v", updated)
	}

	if err := db.Model(&model.AdminAuditEvent{}).Where("action = ?", "feature_availability.patch_commerce").Count(&auditCount).Error; err != nil {
		t.Fatal(err)
	}
	if auditCount != 1 {
		t.Fatalf("audit count = %d, want 1", auditCount)
	}
}
