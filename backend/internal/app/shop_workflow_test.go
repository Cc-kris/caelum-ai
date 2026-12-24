package app

import (
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func newShopWorkflowTestService(t *testing.T) (*Service, *gorm.DB) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })

	if err := db.AutoMigrate(
		&model.User{},
		&model.Resource{},
		&model.CanvasProject{},
		&model.CanvasEditLease{},
		&model.AdminAuditEvent{},
		&model.ShopWorkflowSubmission{},
		&model.ShopWorkflowCatalogState{},
		&model.SystemSetting{},
	); err != nil {
		t.Fatal(err)
	}

	users := []model.User{
		{ID: "admin-1", Username: "admin-1", Role: model.UserRoleAdmin, Status: model.UserStatusActive},
		{ID: "user-a", Username: "user-a", Role: model.UserRoleUser, Status: model.UserStatusActive},
		{ID: "user-b", Username: "user-b", Role: model.UserRoleUser, Status: model.UserStatusActive},
	}
	for i := range users {
		if err := db.Create(&users[i]).Error; err != nil {
			t.Fatal(err)
		}
	}

	return New(repository.New(db), t.TempDir()), db
}

func assertAppErrorStatus(t *testing.T, err error, wantStatus int) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with status %d, got nil", wantStatus)
	}
	var appErr *AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *AppError with status %d, got %T: %v", wantStatus, err, err)
	}
	if appErr.Status != wantStatus {
		t.Fatalf("error status = %d, want %d (msg=%q)", appErr.Status, wantStatus, appErr.Message)
	}
}

func TestShopWorkflowListAndOverride(t *testing.T) {
	svc, db := newShopWorkflowTestService(t)
	admin := &model.User{ID: "admin-1", Role: model.UserRoleAdmin}
	userA := &model.User{ID: "user-a", Role: model.UserRoleUser}

	// Verify embedded 120 official workflows load cleanly and have no legacy brand strings.
	raw := string(builtinShopWorkflowCatalogJSON)
	for _, legacy := range []string{"meiye", "美业", "Mye"} {
		if strings.Contains(strings.ToLower(raw), strings.ToLower(legacy)) {
			t.Fatalf("official catalog JSON contains forbidden legacy brand string %q", legacy)
		}
	}

	initial, err := svc.ListShopWorkflows(ShopWorkflowListFilter{Page: 1, PageSize: 24})
	if err != nil {
		t.Fatal(err)
	}
	if initial.Total != 120 {
		t.Fatalf("initial total = %d, want 120", initial.Total)
	}
	if len(initial.Items) != 24 {
		t.Fatalf("initial page size = %d, want 24", len(initial.Items))
	}
	if len(initial.Categories) == 0 {
		t.Fatal("expected non-empty category facets")
	}

	// Clone an official workflow before disabling it.
	targetKey := "image-skincare-stone"
	clonedBefore, err := svc.CloneShopWorkflow(userA, targetKey)
	if err != nil {
		t.Fatalf("clone official workflow: %v", err)
	}
	if clonedBefore.CanvasProjectID == "" {
		t.Fatal("expected non-empty cloned canvasProjectId")
	}
	var state model.ShopWorkflowCatalogState
	if err := db.First(&state, "workflow_key = ?", targetKey).Error; err != nil {
		t.Fatal(err)
	}
	if state.UseCount != 1 {
		t.Fatalf("useCount after clone = %d, want 1", state.UseCount)
	}

	// Verify cloned canvas has source="shop_workflow" and fresh node IDs remapped into connections.
	project, err := svc.repo.CanvasProjectForUser(userA.ID, clonedBefore.CanvasProjectID)
	if err != nil {
		t.Fatal(err)
	}
	_, index, err := loadOfficialShopWorkflowCatalog()
	if err != nil {
		t.Fatal(err)
	}
	checkShopWorkflowClone(t, index[targetKey], project.PayloadJSON)

	// Admin overrides featured, sortOrder, and category on a second template.
	featuredTrue := true
	sortOne := 1
	overrideCat := "精选主图"
	updated, err := svc.AdminUpdateShopWorkflowCatalog(admin, "image-perfume-dark", AdminShopWorkflowCatalogPatch{
		Featured:         &featuredTrue,
		SortOrder:        &sortOne,
		OverrideCategory: &overrideCat,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !updated.Featured || updated.SortOrder != 1 || updated.Category != "精选主图" {
		t.Fatalf("unexpected updated item: %+v", updated)
	}

	// Admin disables targetKey.
	enabledFalse := false
	if _, err := svc.AdminUpdateShopWorkflowCatalog(admin, targetKey, AdminShopWorkflowCatalogPatch{
		Enabled: &enabledFalse,
	}); err != nil {
		t.Fatal(err)
	}

	// Public list excludes disabled template and places featured item first.
	after, err := svc.ListShopWorkflows(ShopWorkflowListFilter{Page: 1, PageSize: 24})
	if err != nil {
		t.Fatal(err)
	}
	if after.Total != 119 {
		t.Fatalf("total after disable = %d, want 119", after.Total)
	}
	if after.Items[0].Key != "image-perfume-dark" {
		t.Fatalf("expected featured template first, got %q", after.Items[0].Key)
	}

	// Category filter finds overridden category.
	byCat, err := svc.ListShopWorkflows(ShopWorkflowListFilter{Category: "精选主图", Page: 1, PageSize: 24})
	if err != nil {
		t.Fatal(err)
	}
	if byCat.Total != 1 || byCat.Items[0].Key != "image-perfume-dark" {
		t.Fatalf("category override filter mismatch: %+v", byCat)
	}

	// Cloning disabled template returns 404, while previously cloned canvas still exists.
	_, err = svc.CloneShopWorkflow(userA, targetKey)
	assertAppErrorStatus(t, err, http.StatusNotFound)
	if _, err := svc.repo.CanvasProjectForUser(userA.ID, clonedBefore.CanvasProjectID); err != nil {
		t.Fatalf("previously cloned canvas should remain intact: %v", err)
	}

	// Non-admin cannot update catalog state.
	_, err = svc.AdminUpdateShopWorkflowCatalog(userA, targetKey, AdminShopWorkflowCatalogPatch{Featured: &featuredTrue})
	assertAppErrorStatus(t, err, http.StatusForbidden)

	// Audit events recorded for both admin catalog updates.
	var auditCount int64
	if err := db.Model(&model.AdminAuditEvent{}).Where("action = ?", "shop_workflow.catalog.update").Count(&auditCount).Error; err != nil {
		t.Fatal(err)
	}
	if auditCount != 2 {
		t.Fatalf("catalog audit count = %d, want 2", auditCount)
	}
}

func TestShopWorkflowCloneIsolation(t *testing.T) {
	svc, db := newShopWorkflowTestService(t)
	admin := &model.User{ID: "admin-1", Role: model.UserRoleAdmin}
	userA := &model.User{ID: "user-a", Role: model.UserRoleUser}
	userB := &model.User{ID: "user-b", Role: model.UserRoleUser}

	now := time.Now().UTC()
	privateResID := "private-res-user-a-001"
	if err := db.Create(&model.Resource{
		ID: privateResID, UserID: userA.ID, Kind: "image", Status: model.ResourceStatusReady, CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatal(err)
	}

	canvasA := model.CanvasProject{
		ID:     "canvas-user-a",
		UserID: userA.ID,
		Title:  "用户A护肤品套图",
		PayloadJSON: `{
			"id":"canvas-user-a",
			"nodes":[
				{
					"id":"n1",
					"type":"image",
					"title":"商品原图",
					"position":{"x":0,"y":0},
					"width":280,
					"height":280,
					"metadata":{
						"resourceId":"` + privateResID + `",
						"storageKey":"resource:` + privateResID + `",
						"content":"/api/resources/` + privateResID + `/file",
						"referenceImages":["/api/resources/` + privateResID + `/file"],
						"apiKey":"sk-should-never-leak",
						"prompt":"保留瓶身比例与标签",
						"generationMode":"image"
					}
				},
				{
					"id":"n2",
					"type":"text",
					"title":"卖点文案",
					"position":{"x":400,"y":0},
					"metadata":{"content":"高端质感静物摄影"}
				}
			],
			"connections":[{"id":"c1","fromNodeId":"n1","toNodeId":"n2"}]
		}`,
		Revision:  1,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := db.Create(&canvasA).Error; err != nil {
		t.Fatal(err)
	}

	// User B cannot submit User A's canvas.
	_, err := svc.SubmitShopWorkflow(userB, ShopWorkflowSubmitInput{
		CanvasProjectID:      canvasA.ID,
		Title:                "越权投稿",
		Category:             "商品",
		PublicAssetsApproved: false,
	})
	assertAppErrorStatus(t, err, http.StatusNotFound)

	// Reject carrying private coverResourceId when publicAssetsApproved == false.
	_, err = svc.SubmitShopWorkflow(userA, ShopWorkflowSubmitInput{
		CanvasProjectID:      canvasA.ID,
		Title:                "护肤品套图模板",
		Category:             "商品",
		CoverResourceID:      privateResID,
		PublicAssetsApproved: false,
	})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	// Valid sanitized submission.
	sub, err := svc.SubmitShopWorkflow(userA, ShopWorkflowSubmitInput{
		CanvasProjectID:      canvasA.ID,
		Title:                "护肤品套图模板",
		Category:             "商品",
		Tags:                 []string{"护肤", "静物", "护肤"},
		Description:          "脱敏后的电商护肤工作流",
		PublicAssetsApproved: false,
	})
	if err != nil {
		t.Fatalf("SubmitShopWorkflow: %v", err)
	}
	if sub.Status != model.ShopWorkflowStatusPending {
		t.Fatalf("initial submission status = %q, want pending", sub.Status)
	}
	if sub.CoverResourceID != "" {
		t.Fatalf("coverResourceId should be empty, got %q", sub.CoverResourceID)
	}
	for _, secret := range []string{privateResID, "storageKey", "resourceId", "referenceImages", "sk-should-never-leak"} {
		if strings.Contains(sub.SnapshotJSON, secret) {
			t.Fatalf("sanitized snapshot leaked %q: %s", secret, sub.SnapshotJSON)
		}
	}

	// Before approval, User B cannot clone User A's submission.
	subKey := ShopWorkflowSubmissionPrefix + sub.ID
	_, err = svc.CloneShopWorkflow(userB, subKey)
	assertAppErrorStatus(t, err, http.StatusNotFound)

	// Admin approves submission.
	approved, err := svc.AdminReviewShopWorkflowSubmission(admin, sub.ID, AdminShopWorkflowReviewInput{
		Action:     ShopWorkflowReviewActionApprove,
		ReviewNote: "内容合规，准予上架",
	})
	if err != nil {
		t.Fatalf("approve submission: %v", err)
	}
	if approved.Status != model.ShopWorkflowStatusApproved || approved.ReviewedBy != admin.ID || approved.ReviewedAt == nil {
		t.Fatalf("unexpected approved submission: %+v", approved)
	}

	// User B clones the approved submission.
	cloned, err := svc.CloneShopWorkflow(userB, subKey)
	if err != nil {
		t.Fatalf("User B clone approved submission: %v", err)
	}
	clonedCanvas, err := svc.repo.CanvasProjectForUser(userB.ID, cloned.CanvasProjectID)
	if err != nil {
		t.Fatalf("load cloned canvas for user B: %v", err)
	}
	if clonedCanvas.UserID != userB.ID || clonedCanvas.Title != sub.Title {
		t.Fatalf("unexpected cloned canvas owner/title: %+v", clonedCanvas)
	}
	for _, secret := range []string{privateResID, "storageKey", "resourceId", "/api/resources/", "sk-should-never-leak", "canvas-user-a"} {
		if strings.Contains(clonedCanvas.PayloadJSON, secret) {
			t.Fatalf("User B cloned canvas leaked private reference %q: %s", secret, clonedCanvas.PayloadJSON)
		}
	}
	if !strings.Contains(clonedCanvas.PayloadJSON, "保留瓶身比例与标签") {
		t.Fatalf("cloned canvas lost safe prompt: %s", clonedCanvas.PayloadJSON)
	}
	if !strings.Contains(clonedCanvas.PayloadJSON, `"source":"shop_workflow"`) {
		t.Fatalf("cloned canvas missing source=shop_workflow: %s", clonedCanvas.PayloadJSON)
	}

	// UseCount incremented.
	refreshed, err := svc.repo.ShopWorkflowSubmissionByID(sub.ID)
	if err != nil {
		t.Fatal(err)
	}
	if refreshed.UseCount != 1 {
		t.Fatalf("submission useCount = %d, want 1", refreshed.UseCount)
	}
}

func TestShopWorkflowSubmitAndReview(t *testing.T) {
	svc, db := newShopWorkflowTestService(t)
	admin := &model.User{ID: "admin-1", Role: model.UserRoleAdmin}
	userA := &model.User{ID: "user-a", Role: model.UserRoleUser}
	userB := &model.User{ID: "user-b", Role: model.UserRoleUser}

	now := time.Now().UTC()
	canvasA := model.CanvasProject{
		ID:          "canvas-review-a",
		UserID:      userA.ID,
		Title:       "审核流程画布",
		PayloadJSON: `{"id":"canvas-review-a","nodes":[{"id":"p1","type":"image","position":{"x":0,"y":0},"metadata":{"prompt":"测试"}}],"connections":[]}`,
		Revision:    1,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if err := db.Create(&canvasA).Error; err != nil {
		t.Fatal(err)
	}

	sub1, err := svc.SubmitShopWorkflow(userA, ShopWorkflowSubmitInput{
		CanvasProjectID:      canvasA.ID,
		Title:                "待驳回模板",
		Category:             "服饰",
		PublicAssetsApproved: false,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Non-author non-admin cannot view pending submission (404).
	_, err = svc.GetShopWorkflowSubmission(userB, sub1.ID)
	assertAppErrorStatus(t, err, http.StatusNotFound)
	// Author and admin can view it.
	if _, err := svc.GetShopWorkflowSubmission(userA, sub1.ID); err != nil {
		t.Fatalf("author should view pending submission: %v", err)
	}
	if _, err := svc.GetShopWorkflowSubmission(admin, sub1.ID); err != nil {
		t.Fatalf("admin should view pending submission: %v", err)
	}

	// Reject without reason returns 400.
	_, err = svc.AdminReviewShopWorkflowSubmission(admin, sub1.ID, AdminShopWorkflowReviewInput{
		Action:     ShopWorkflowReviewActionReject,
		ReviewNote: "   ",
	})
	assertAppErrorStatus(t, err, http.StatusBadRequest)

	// Non-admin cannot review.
	_, err = svc.AdminReviewShopWorkflowSubmission(userB, sub1.ID, AdminShopWorkflowReviewInput{
		Action:     ShopWorkflowReviewActionReject,
		ReviewNote: "无权限测试",
	})
	assertAppErrorStatus(t, err, http.StatusForbidden)

	// Reject with reason succeeds and writes audit event.
	rejected, err := svc.AdminReviewShopWorkflowSubmission(admin, sub1.ID, AdminShopWorkflowReviewInput{
		Action:     ShopWorkflowReviewActionReject,
		ReviewNote: "缺少清晰提示词结构",
	})
	if err != nil {
		t.Fatalf("reject submission: %v", err)
	}
	if rejected.Status != model.ShopWorkflowStatusRejected || rejected.ReviewNote != "缺少清晰提示词结构" || rejected.ReviewedBy != admin.ID || rejected.ReviewedAt == nil {
		t.Fatalf("unexpected rejected row: %+v", rejected)
	}

	// Non-author non-admin still cannot view rejected submission (404).
	_, err = svc.GetShopWorkflowSubmission(userB, sub1.ID)
	assertAppErrorStatus(t, err, http.StatusNotFound)

	// Submit second workflow, approve, clone, then offline.
	sub2, err := svc.SubmitShopWorkflow(userA, ShopWorkflowSubmitInput{
		CanvasProjectID:      canvasA.ID,
		Title:                "上下架模板",
		Category:             "服饰",
		PublicAssetsApproved: false,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AdminReviewShopWorkflowSubmission(admin, sub2.ID, AdminShopWorkflowReviewInput{
		Action: ShopWorkflowReviewActionApprove,
	}); err != nil {
		t.Fatal(err)
	}
	cloned, err := svc.CloneShopWorkflow(userB, ShopWorkflowSubmissionPrefix+sub2.ID)
	if err != nil {
		t.Fatal(err)
	}

	offlined, err := svc.AdminReviewShopWorkflowSubmission(admin, sub2.ID, AdminShopWorkflowReviewInput{
		Action:     ShopWorkflowReviewActionOffline,
		ReviewNote: "例行下架",
	})
	if err != nil {
		t.Fatalf("offline submission: %v", err)
	}
	if offlined.Status != model.ShopWorkflowStatusOffline {
		t.Fatalf("expected offline status, got %q", offlined.Status)
	}

	// Cloning offline submission returns 404, existing clone remains untouched.
	_, err = svc.CloneShopWorkflow(userB, ShopWorkflowSubmissionPrefix+sub2.ID)
	assertAppErrorStatus(t, err, http.StatusNotFound)
	if _, err := svc.repo.CanvasProjectForUser(userB.ID, cloned.CanvasProjectID); err != nil {
		t.Fatalf("existing cloned canvas should remain intact: %v", err)
	}

	// Audit log contains reject, approve, offline events.
	var audits []model.AdminAuditEvent
	if err := db.Where("target_type = ?", "shop_workflow_submission").Order("created_at ASC").Find(&audits).Error; err != nil {
		t.Fatal(err)
	}
	if len(audits) != 3 {
		t.Fatalf("submission audit count = %d, want 3", len(audits))
	}
	wantActions := map[string]bool{
		"shop_workflow.submission.reject":  false,
		"shop_workflow.submission.approve": false,
		"shop_workflow.submission.offline": false,
	}
	for _, ev := range audits {
		if _, ok := wantActions[ev.Action]; ok {
			wantActions[ev.Action] = true
		}
	}
	for action, seen := range wantActions {
		if !seen {
			t.Fatalf("missing audit action %q", action)
		}
	}

	// Admin overview lists all 120 official workflows plus both submissions.
	overview, err := svc.AdminListShopWorkflows(admin)
	if err != nil {
		t.Fatal(err)
	}
	if overview.Total != 120 || len(overview.Catalog) != 120 || len(overview.Submissions) != 2 {
		t.Fatalf("unexpected admin overview: total=%d catalog=%d submissions=%d", overview.Total, len(overview.Catalog), len(overview.Submissions))
	}
}

func TestShopWorkflowCatalogGraphs(t *testing.T) {
	catalog, _, err := loadOfficialShopWorkflowCatalog()
	if err != nil {
		t.Fatal(err)
	}
	if len(catalog) != 120 {
		t.Fatalf("catalog size = %d, want 120", len(catalog))
	}
	want := map[string]int{"主图套图": 25, "详情页策划": 20, "服饰与模特 Lookbook": 25, "短视频带货": 20, "种草图文矩阵": 15, "跨境出海套件": 15}
	counts := make(map[string]int)
	for _, tpl := range catalog {
		stem := strings.TrimPrefix(tpl.Key, "image-")
		cover := "/commerce-workflows/images/" + stem
		if stem == tpl.Key || tpl.CoverURL != cover+".webp" || tpl.CoverThumbnailURL != cover+"-thumb.webp" {
			t.Errorf("%s: catalog covers no longer match the original key", tpl.Key)
		}
		counts[tpl.Category]++
		payload, err := instantiateClonedCanvasPayload("project", tpl.Title, tpl.Key, tpl.Nodes, tpl.Connections, time.Now())
		if err != nil {
			t.Fatalf("%s: %v", tpl.Key, err)
		}
		checkShopWorkflowClone(t, tpl, payload)
	}
	if !maps.Equal(counts, want) {
		t.Errorf("category distribution = %v, want %v", counts, want)
	}
}

func checkShopWorkflowClone(t *testing.T, tpl officialShopWorkflowTemplate, payload string) {
	t.Helper()
	var doc struct {
		Source, SourceWorkflowKey string
		Nodes                     []struct {
			ID, Type      string
			Position      struct{ X, Y int }
			Width, Height int
			Metadata      struct {
				Role, GenerationMode, Content, Prompt, ComposerContent                  string
				VideoReferenceMode, VideoStartFrameNodeID, VideoEndFrameNodeID, Seconds string
				Placeholder                                                             bool
			}
		}
		Connections []struct{ ID, FromNodeID, ToNodeID string }
	}
	if err := json.Unmarshal([]byte(payload), &doc); err != nil {
		t.Fatal(err)
	}
	if doc.Source != "shop_workflow" || doc.SourceWorkflowKey != tpl.Key {
		t.Fatalf("%s: incorrect clone source %q/%q", tpl.Key, doc.Source, doc.SourceWorkflowKey)
	}
	if len(doc.Nodes) < 6 || len(doc.Nodes) > 9 || len(doc.Connections) < 5 || len(doc.Nodes) != len(tpl.Nodes) || len(doc.Connections) != len(tpl.Connections) {
		t.Fatalf("%s: unexpected clone size: %d nodes, %d edges", tpl.Key, len(doc.Nodes), len(doc.Connections))
	}
	// Both arrays keep template order. Check all endpoints, not just membership in the new ID set.
	ids := make(map[string]string)
	seen := make(map[string]bool)
	byID := make(map[string]int)
	types := make(map[string]int)
	for i, node := range doc.Nodes {
		old, _ := tpl.Nodes[i]["id"].(string)
		if old == "" || ids[old] != "" || node.ID == "" || node.ID == old || seen[node.ID] {
			t.Fatalf("%s: invalid node remapping %q -> %q", tpl.Key, old, node.ID)
		}
		ids[old], seen[node.ID], byID[node.ID] = node.ID, true, i
		types[node.Type]++
		m := node.Metadata
		if m.GenerationMode != node.Type || strings.TrimSpace(m.Prompt) == "" || m.ComposerContent != m.Prompt || (node.Type == "text" && strings.TrimSpace(m.Content) == "") {
			t.Errorf("%s/%s: missing generation prompt, mode or text guide", tpl.Key, old)
		}
		p := node.Position
		if (p.X != 80 && p.X != 440 && p.X != 820 && p.X != 1220) || p.Y < 80 || node.Width <= 0 || node.Height <= 0 {
			t.Errorf("%s/%s: invalid geometry", tpl.Key, old)
		}
		for _, other := range doc.Nodes[:i] {
			q := other.Position
			if p.X < q.X+other.Width && q.X < p.X+node.Width && p.Y < q.Y+other.Height && q.Y < p.Y+node.Height {
				t.Errorf("%s/%s: overlapping nodes", tpl.Key, old)
			}
		}
	}
	wantTypes := map[string]map[string]int{
		"主图套图":           {"image": 5, "text": 1, "video": 1},
		"详情页策划":          {"image": 6, "text": 2},
		"服饰与模特 Lookbook": {"image": 6, "text": 1, "video": 1},
		"短视频带货":          {"image": 4, "text": 1, "video": 2},
		"种草图文矩阵":         {"image": 5, "text": 2},
		"跨境出海套件":         {"image": 5, "text": 2},
	}
	if !maps.Equal(types, wantTypes[tpl.Category]) {
		t.Errorf("%s: unexpected %s node types %v", tpl.Key, tpl.Category, types)
	}
	incoming := make(map[string]map[string]bool)
	outgoing := make(map[string]bool)
	for i, edge := range doc.Connections {
		raw := tpl.Connections[i]
		from, to := edge.FromNodeID, edge.ToNodeID
		oldFrom, _ := raw["fromNodeId"].(string)
		oldTo, _ := raw["toNodeId"].(string)
		if from == "" || to == "" || from != ids[oldFrom] || to != ids[oldTo] || edge.ID == "" || seen[edge.ID] || edge.ID == raw["id"] {
			t.Fatalf("%s: invalid remapped edge %+v", tpl.Key, edge)
		}
		// Strictly increasing columns also rule out cycles and self-loops.
		if doc.Nodes[byID[from]].Position.X >= doc.Nodes[byID[to]].Position.X || incoming[to][from] {
			t.Fatalf("%s: backward or duplicate edge %s -> %s", tpl.Key, oldFrom, oldTo)
		}
		if incoming[to] == nil {
			incoming[to] = make(map[string]bool)
		}
		incoming[to][from], outgoing[from], seen[edge.ID] = true, true, true
	}
	for i, node := range doc.Nodes {
		old := tpl.Nodes[i]["id"]
		m, inputs := node.Metadata, incoming[node.ID]
		if node.Position.X == 80 {
			if node.Type != "image" || m.Role != "input" || !m.Placeholder || len(inputs) != 0 || !outgoing[node.ID] || !incoming[ids["plan"]][node.ID] {
				t.Errorf("%s/%s: disconnected or invalid upload", tpl.Key, old)
			}
			continue
		}
		if m.Role != "output" || len(inputs) == 0 {
			t.Errorf("%s/%s: missing output role or inputs", tpl.Key, old)
		}
		switch node.Type {
		case "image":
			creative := "plan"
			if tpl.Category == "服饰与模特 Lookbook" {
				if old != "hero" {
					creative = "hero"
				} else if !inputs[ids["reference"]] {
					t.Errorf("%s: missing model reference", tpl.Key)
				}
			}
			if !inputs[ids["product"]] || !inputs[ids[creative]] {
				t.Errorf("%s/%s: missing direct image or creative reference", tpl.Key, old)
			}
		case "text":
			hasVisual := false
			for id := range inputs {
				source := doc.Nodes[byID[id]]
				if source.Type == "image" && source.Metadata.Role == "output" {
					hasVisual = true
				}
			}
			if old != "plan" && (!inputs[ids["plan"]] || !hasVisual) {
				t.Errorf("%s/%s: copy needs plan and visuals", tpl.Key, old)
			}
		case "video":
			start, end := ids["hero"], ""
			switch old {
			case "opening":
				start = ids["hook"]
			case "feature":
				start, end = ids["demo"], ids["contrast"]
			}
			if m.VideoReferenceMode != "frames" || m.Seconds != "5" || m.VideoStartFrameNodeID != start || m.VideoEndFrameNodeID != end || !inputs[start] || (old == "feature" && !inputs[end]) {
				t.Errorf("%s/%s: incorrect video frame bindings", tpl.Key, old)
			}
		}
	}
}
