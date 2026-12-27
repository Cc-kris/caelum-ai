package app

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func newModelDirectoryTestService(t *testing.T) (*Service, *gorm.DB, *model.User) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open("file:"+newID()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if sqlDB, err := db.DB(); err == nil {
		sqlDB.SetMaxOpenConns(1)
		t.Cleanup(func() { _ = sqlDB.Close() })
	}
	if err := db.AutoMigrate(database.Models()...); err != nil {
		t.Fatal(err)
	}
	admin := &model.User{ID: "admin", Username: "admin", Role: model.UserRoleAdmin, Status: model.UserStatusActive}
	if err := db.Create(admin).Error; err != nil {
		t.Fatal(err)
	}
	svc := New(repository.New(db), t.TempDir())
	return svc, db, admin
}

func seedLogicalModelFixture(t *testing.T, svc *Service, db *gorm.DB, admin *model.User, channelID string, suffix string, directoryCategoryID string, sortOrder int) (*model.ModelChannel, *model.ChannelModel, *AdminLogicalModel) {
	t.Helper()
	var channel model.ModelChannel
	if err := db.First(&channel, "id = ?", channelID).Error; errors.Is(err, gorm.ErrRecordNotFound) {
		channel = model.ModelChannel{
			ID:         channelID,
			UserID:     admin.ID,
			Scope:      model.ChannelScopeSystem,
			Enabled:    true,
			Name:       "测试渠道-" + channelID,
			BaseURL:    "https://example.invalid/v1",
			APIKey:     "synthetic",
			APIFormat:  "openai",
			ModelsJSON: `[]`,
		}
		if err := db.Create(&channel).Error; err != nil {
			t.Fatal(err)
		}
	} else if err != nil {
		t.Fatal(err)
	}

	profile := DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceChatCompletion), "gpt-"+suffix)
	encodedCap, err := json.Marshal(profile)
	if err != nil {
		t.Fatal(err)
	}
	cm := model.ChannelModel{
		ID:                    "cm-" + suffix,
		ChannelID:             channel.ID,
		ModelKey:              "gpt-" + suffix,
		ProviderModelKey:      "gpt-" + suffix,
		DisplayName:           "系统分组-" + suffix,
		Capability:            "text",
		Protocol:              model.ChannelInterfaceChatCompletion,
		CapabilityConfigJSON:  string(encodedCap),
		BillingMode:           "fixed_request",
		UnitPriceMicrocredits: 100,
		PriceConfigured:       true,
		Enabled:               true,
		PriceVersion:          1,
	}
	if err := db.Create(&cm).Error; err != nil {
		t.Fatal(err)
	}
	tier := model.ChannelModelPriceTier{
		ID:                    "tier-" + suffix,
		ChannelModelID:        cm.ID,
		SelectorKey:           "{}",
		SelectorJSON:          "{}",
		Resolution:            "*",
		BillingMode:           "fixed_request",
		UnitPriceMicrocredits: 100,
		PriceConfigured:       true,
		Enabled:               true,
		PriceVersion:          1,
	}
	if err := db.Create(&tier).Error; err != nil {
		t.Fatal(err)
	}

	spec, err := CapabilitySpecFromModelCapabilityConfig(profile, "text")
	if err != nil {
		t.Fatal(err)
	}
	saved, err := svc.SaveAdminLogicalModel(admin, "", LogicalModelRequest{
		DirectoryCategoryID: directoryCategoryID,
		Code:                "logical-" + suffix,
		Name:                "前台模型-" + suffix,
		Icon:                "sparkles",
		Description:         "desc-" + suffix,
		Capability:          "text",
		Enabled:             true,
		SortOrder:           sortOrder,
		PricePolicy:         "channel",
		BillingMode:         "fixed_request",
		CapabilitySpec:      spec,
		DefaultOptions:      map[string]any{},
		Routes:              []LogicalRouteRequest{{ChannelModelID: cm.ID, Enabled: true, Priority: 100, Weight: 100}},
	})
	if err != nil {
		t.Fatalf("SaveAdminLogicalModel(%s) error = %v", suffix, err)
	}
	return &channel, &cm, saved
}

func TestAdminModelDirectoryCategoryCRUDAndValidation(t *testing.T) {
	svc, db, admin := newModelDirectoryTestService(t)
	ordinary := &model.User{ID: "user-1", Role: model.UserRoleUser, Status: model.UserStatusActive}

	if _, err := svc.AdminModelDirectoryCategories(ordinary); err == nil {
		t.Fatal("non-admin must not list directory categories")
	}

	// Name, icon & description length validation
	if _, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{Name: "   "}); err == nil {
		t.Fatal("empty name should be rejected")
	}
	if _, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{Name: strings.Repeat("字", 81)}); err == nil {
		t.Fatal("name > 80 runes should be rejected")
	}
	if _, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{Name: "合法目录", Icon: strings.Repeat("i", 81)}); err == nil {
		t.Fatal("icon > 80 runes should be rejected")
	}
	if _, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{Name: "合法目录", Description: strings.Repeat("介", 201)}); err == nil {
		t.Fatal("description > 200 runes should be rejected")
	}
	if _, err := svc.UpdateAdminModelDirectoryCategory(admin, "   ", ModelDirectoryCategoryRequest{Name: "空ID更新"}); err == nil || !strings.Contains(err.Error(), "不能为空") {
		t.Fatalf("blank PATCH id should be rejected, got %v", err)
	}
	if _, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{Name: "孤儿", ParentID: "missing"}); err == nil {
		t.Fatal("nonexistent parentId should be rejected")
	}

	// Create two level-1 categories and one level-2 category
	rootA, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{
		Name:        "  图像模型  ",
		Icon:        " image ",
		Description: "  所有图片生成模型  ",
		SortOrder:   20,
	})
	if err != nil {
		t.Fatal(err)
	}
	if rootA.Name != "图像模型" || rootA.Icon != "image" || rootA.Description != "所有图片生成模型" || rootA.ModelCount != 0 {
		t.Fatalf("unexpected rootA: %#v", rootA)
	}
	rootB, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{
		Name:        "文本模型",
		Icon:        "text",
		Description: "大语言模型",
		SortOrder:   10,
	})
	if err != nil {
		t.Fatal(err)
	}
	childA1, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{
		ParentID:    rootA.ID,
		Name:        "Flux",
		Icon:        "flux",
		Description: "写实风格",
		SortOrder:   5,
	})
	if err != nil {
		t.Fatal(err)
	}

	// 3rd level nesting rejected
	if _, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{
		ParentID: childA1.ID,
		Name:     "三级目录",
	}); err == nil || !strings.Contains(err.Error(), "最多支持两级") {
		t.Fatalf("3rd level category should be rejected, got %v", err)
	}

	// Self parent rejected
	if _, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{
		ID:       rootA.ID,
		ParentID: rootA.ID,
		Name:     rootA.Name,
	}); err == nil || !strings.Contains(err.Error(), "自身的上级") {
		t.Fatalf("self parent should be rejected, got %v", err)
	}

	// Level-1 with children CANNOT be moved under another level-1
	if _, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{
		ID:       rootA.ID,
		ParentID: rootB.ID,
		Name:     rootA.Name,
	}); err == nil || err.Error() != "包含子目录的一级目录不能移动到其他目录下" {
		t.Fatalf("moving level-1 with children should be rejected, got %v", err)
	}

	// Attach active & archived models to check ModelCount aggregation (GROUP BY, archived excluded)
	_, _, activeModel := seedLogicalModelFixture(t, svc, db, admin, "chan-crud", "a", rootB.ID, 1)
	_, _, archivedModel := seedLogicalModelFixture(t, svc, db, admin, "chan-crud", "b", rootB.ID, 2)
	now := time.Now()
	if err := db.Model(&model.LogicalModel{}).Where("id = ?", archivedModel.ID).Update("archived_at", &now).Error; err != nil {
		t.Fatal(err)
	}

	// Verify list sorting (sort_order ASC, created_at ASC, id ASC) & modelCount
	list, err := svc.AdminModelDirectoryCategories(admin)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 3 {
		t.Fatalf("len(list) = %d, want 3", len(list))
	}
	// Expected order by sort_order: childA1 (5), rootB (10), rootA (20)
	if list[0].ID != childA1.ID || list[1].ID != rootB.ID || list[2].ID != rootA.ID {
		t.Fatalf("unexpected order: %#v", list)
	}
	if list[1].ModelCount != 1 {
		t.Fatalf("rootB modelCount = %d, want 1 (archived excluded, active=%s)", list[1].ModelCount, activeModel.ID)
	}

	// Level-1 WITHOUT children CAN be moved under another level-1, returning latest modelCount
	movedRootB, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{
		ID:          rootB.ID,
		ParentID:    rootA.ID,
		Name:        "文本子目录",
		Icon:        "text",
		Description: "已移入图像目录下",
		SortOrder:   15,
	})
	if err != nil {
		t.Fatalf("moving childless level-1 should succeed, got %v", err)
	}
	if movedRootB.ParentID != rootA.ID || movedRootB.ModelCount != 1 || movedRootB.Description != "已移入图像目录下" {
		t.Fatalf("unexpected movedRootB: %#v", movedRootB)
	}
}

func TestDeleteAdminModelDirectoryCategoryCascade(t *testing.T) {
	svc, db, admin := newModelDirectoryTestService(t)

	if _, err := svc.DeleteAdminModelDirectoryCategory(admin, "missing-id"); err == nil || err.Error() != "目录不存在" {
		t.Fatalf("deleting nonexistent category should fail with 目录不存在, got %v", err)
	}

	root, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{Name: "一级目录", SortOrder: 1})
	if err != nil {
		t.Fatal(err)
	}
	child1, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{ParentID: root.ID, Name: "二级一", SortOrder: 1})
	if err != nil {
		t.Fatal(err)
	}
	child2, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{ParentID: root.ID, Name: "二级二", SortOrder: 2})
	if err != nil {
		t.Fatal(err)
	}
	otherRoot, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{Name: "无关目录", SortOrder: 2})
	if err != nil {
		t.Fatal(err)
	}

	_, _, mRoot := seedLogicalModelFixture(t, svc, db, admin, "chan-del", "root", root.ID, 1)
	_, _, mChild1 := seedLogicalModelFixture(t, svc, db, admin, "chan-del", "c1", child1.ID, 2)
	_, _, mChild1Archived := seedLogicalModelFixture(t, svc, db, admin, "chan-del", "c1-arch", child1.ID, 3)
	_, _, mChild2 := seedLogicalModelFixture(t, svc, db, admin, "chan-del", "c2", child2.ID, 4)
	_, _, mOther := seedLogicalModelFixture(t, svc, db, admin, "chan-del", "other", otherRoot.ID, 5)
	archivedAt := time.Now()
	if err := db.Model(&model.LogicalModel{}).Where("id = ?", mChild1Archived.ID).Update("archived_at", &archivedAt).Error; err != nil {
		t.Fatal(err)
	}

	// 1. Delete level-2 child1: only child1 deleted; mChild1 unbound (count=1); mChild1Archived cleared too.
	resChild, err := svc.DeleteAdminModelDirectoryCategory(admin, child1.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(resChild.DeletedCategoryIDs) != 1 || resChild.DeletedCategoryIDs[0] != child1.ID || resChild.UnassignedModelCount != 1 {
		t.Fatalf("child delete result = %#v", resChild)
	}
	for _, id := range []string{mChild1.ID, mChild1Archived.ID} {
		var row model.LogicalModel
		if err := db.First(&row, "id = ?", id).Error; err != nil {
			t.Fatal(err)
		}
		if row.DirectoryCategoryID != "" {
			t.Fatalf("model %s was not cleared: %q", id, row.DirectoryCategoryID)
		}
	}

	// Verify PATCH after DELETE does NOT resurrect the deleted category (P0-2)
	if _, err := svc.UpdateAdminModelDirectoryCategory(admin, child1.ID, ModelDirectoryCategoryRequest{Name: "试图复活"}); err == nil || err.Error() != "目录不存在" {
		t.Fatalf("PATCH after DELETE must fail with 目录不存在, got %v", err)
	}
	var resurrectCount int64
	if err := db.Model(&model.ModelDirectoryCategory{}).Where("id = ?", child1.ID).Count(&resurrectCount).Error; err != nil {
		t.Fatal(err)
	}
	if resurrectCount != 0 {
		t.Fatalf("deleted category %s was resurrected!", child1.ID)
	}

	// Warm route catalog cache before deleting parent to verify cache invalidation.
	if _, err := svc.PublicLogicalModels(testGroupAccess(svc), nil); err != nil {
		t.Fatal(err)
	}

	// 2. Delete level-1 root: cascades to child2 and unbinds mRoot & mChild2 (count=2); leaves otherRoot & mOther intact.
	resRoot, err := svc.DeleteAdminModelDirectoryCategory(admin, root.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(resRoot.DeletedCategoryIDs) != 2 || resRoot.DeletedCategoryIDs[0] != root.ID || resRoot.DeletedCategoryIDs[1] != child2.ID {
		t.Fatalf("root delete ids = %#v, want [%s %s]", resRoot.DeletedCategoryIDs, root.ID, child2.ID)
	}
	if resRoot.UnassignedModelCount != 2 {
		t.Fatalf("unassignedModelCount = %d, want 2", resRoot.UnassignedModelCount)
	}

	for _, id := range []string{mRoot.ID, mChild2.ID} {
		var row model.LogicalModel
		if err := db.First(&row, "id = ?", id).Error; err != nil {
			t.Fatal(err)
		}
		if row.DirectoryCategoryID != "" {
			t.Fatalf("model %s should have fallen back to unassigned, got %q", id, row.DirectoryCategoryID)
		}
	}
	var untouched model.LogicalModel
	if err := db.First(&untouched, "id = ?", mOther.ID).Error; err != nil {
		t.Fatal(err)
	}
	if untouched.DirectoryCategoryID != otherRoot.ID {
		t.Fatalf("unrelated model category changed: %q", untouched.DirectoryCategoryID)
	}

	// Verify PublicLogicalModels immediately reflects unassigned state (cache invalidated).
	publicModels, err := svc.PublicLogicalModels(testGroupAccess(svc), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range publicModels {
		if m.ID == mRoot.ID || m.ID == mChild2.ID {
			if m.DirectoryCategoryID != "" || m.DirectoryCategoryName != "" || m.DirectoryParentID != "" {
				t.Fatalf("stale directory metadata in public catalog for %s: %#v", m.ID, m)
			}
		}
		if m.ID == mOther.ID && m.DirectoryCategoryID != otherRoot.ID {
			t.Fatalf("unrelated model lost category in public catalog: %#v", m)
		}
	}
}

func TestReorderModelDirectoryCategoriesAndBatchAssignModels(t *testing.T) {
	svc, db, admin := newModelDirectoryTestService(t)

	cat1, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{Name: "目录A", SortOrder: 1})
	if err != nil {
		t.Fatal(err)
	}
	cat2, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{Name: "目录B", SortOrder: 2})
	if err != nil {
		t.Fatal(err)
	}

	// Invalid reorder cases roll back cleanly
	if _, err := svc.ReorderAdminModelDirectoryCategories(admin, ModelDirectoryCategoryOrderRequest{}); err == nil {
		t.Fatal("empty reorder list should fail")
	}
	if _, err := svc.ReorderAdminModelDirectoryCategories(admin, ModelDirectoryCategoryOrderRequest{
		Items: []ModelDirectoryCategoryOrderItem{{ID: cat1.ID, SortOrder: 1}, {ID: cat1.ID, SortOrder: 2}},
	}); err == nil || !strings.Contains(err.Error(), "重复") {
		t.Fatalf("duplicate ID in reorder should fail, got %v", err)
	}
	if _, err := svc.ReorderAdminModelDirectoryCategories(admin, ModelDirectoryCategoryOrderRequest{
		Items: []ModelDirectoryCategoryOrderItem{{ID: cat1.ID, SortOrder: 99}, {ID: "missing", SortOrder: 1}},
	}); err == nil || err.Error() != "目录不存在" {
		t.Fatalf("missing ID in reorder should fail with 目录不存在, got %v", err)
	}
	// Verify cat1 was rolled back and still has sortOrder=1
	var reloaded model.ModelDirectoryCategory
	if err := db.First(&reloaded, "id = ?", cat1.ID).Error; err != nil {
		t.Fatal(err)
	}
	if reloaded.SortOrder != 1 {
		t.Fatalf("failed reorder did not roll back: sortOrder=%d", reloaded.SortOrder)
	}

	// Valid reorder swaps order
	reordered, err := svc.ReorderAdminModelDirectoryCategories(admin, ModelDirectoryCategoryOrderRequest{
		Items: []ModelDirectoryCategoryOrderItem{{ID: cat2.ID, SortOrder: 1}, {ID: cat1.ID, SortOrder: 2}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(reordered) != 2 || reordered[0].ID != cat2.ID || reordered[0].SortOrder != 1 || reordered[1].ID != cat1.ID || reordered[1].SortOrder != 2 {
		t.Fatalf("unexpected reordered categories: %#v", reordered)
	}

	// Batch assign models to directory
	_, cm1, m1 := seedLogicalModelFixture(t, svc, db, admin, "chan-batch", "m1", "", 1)
	_, _, m2 := seedLogicalModelFixture(t, svc, db, admin, "chan-batch", "m2", "", 2)
	_, _, mArchived := seedLogicalModelFixture(t, svc, db, admin, "chan-batch", "m3", "", 3)
	archivedAt := time.Now()
	if err := db.Model(&model.LogicalModel{}).Where("id = ?", mArchived.ID).Update("archived_at", &archivedAt).Error; err != nil {
		t.Fatal(err)
	}

	cat1ID := cat1.ID
	missingDirID := "nonexistent"
	emptyDirID := ""
	if _, err := svc.BatchUpdateAdminLogicalModelsDirectory(admin, BatchLogicalModelDirectoryRequest{ModelIDs: []string{m1.ID}, DirectoryCategoryID: nil}); err == nil || err.Error() != "请提供目标目录（传空字符串表示移回未分类）" {
		t.Fatalf("nil directoryCategoryId should fail, got %v", err)
	}
	if _, err := svc.BatchUpdateAdminLogicalModelsDirectory(admin, BatchLogicalModelDirectoryRequest{ModelIDs: []string{"  "}, DirectoryCategoryID: &cat1ID}); err == nil {
		t.Fatal("empty modelIds should fail")
	}
	if _, err := svc.BatchUpdateAdminLogicalModelsDirectory(admin, BatchLogicalModelDirectoryRequest{ModelIDs: []string{m1.ID}, DirectoryCategoryID: &missingDirID}); err == nil || err.Error() != "所选目录不存在" {
		t.Fatalf("nonexistent directory should fail with 所选目录不存在, got %v", err)
	}
	if _, err := svc.BatchUpdateAdminLogicalModelsDirectory(admin, BatchLogicalModelDirectoryRequest{ModelIDs: []string{mArchived.ID, "MISSING_LM"}, DirectoryCategoryID: &cat1ID}); err == nil || err.Error() != "未找到可更新的前台模型" {
		t.Fatalf("all-invalid modelIds should fail with 未找到可更新的前台模型, got %v", err)
	}

	// Deduplicates IDs, ignores archived/missing models, and reports skippedIds
	batchResult, err := svc.BatchUpdateAdminLogicalModelsDirectory(admin, BatchLogicalModelDirectoryRequest{
		ModelIDs:            []string{m1.ID, m1.ID, m2.ID, mArchived.ID, "MISSING_LM"},
		DirectoryCategoryID: &cat1ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if batchResult.UpdatedCount != 2 || len(batchResult.SkippedIDs) != 2 || batchResult.SkippedIDs[0] != mArchived.ID || batchResult.SkippedIDs[1] != "MISSING_LM" {
		t.Fatalf("unexpected batchResult: %#v", batchResult)
	}
	var archivedRow model.LogicalModel
	if err := db.First(&archivedRow, "id = ?", mArchived.ID).Error; err != nil {
		t.Fatal(err)
	}
	if archivedRow.DirectoryCategoryID != "" {
		t.Fatalf("archived model must not be updated: %q", archivedRow.DirectoryCategoryID)
	}

	// Verify SaveAdminLogicalModel update also persists directory_category_id & populates metadata
	updatedModel, err := svc.SaveAdminLogicalModel(admin, m1.ID, LogicalModelRequest{
		DirectoryCategoryID: cat2.ID,
		Code:                m1.Code,
		Name:                m1.Name,
		Capability:          "text",
		Enabled:             true,
		SortOrder:           1,
		PricePolicy:         "channel",
		BillingMode:         "fixed_request",
		CapabilitySpec:      m1.CapabilitySpec,
		DefaultOptions:      map[string]any{},
		Routes:              []LogicalRouteRequest{{ChannelModelID: cm1.ID, Enabled: true, Priority: 100, Weight: 100}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if updatedModel.DirectoryCategoryID != cat2.ID || updatedModel.DirectoryCategoryName != cat2.Name || updatedModel.DirectoryParentID != "" {
		t.Fatalf("SaveAdminLogicalModel update did not persist/populate directory: %#v", updatedModel)
	}

	// Batch unassign (explicit empty string directoryCategoryId)
	unassignedResult, err := svc.BatchUpdateAdminLogicalModelsDirectory(admin, BatchLogicalModelDirectoryRequest{
		ModelIDs:            []string{m1.ID, m2.ID},
		DirectoryCategoryID: &emptyDirID,
	})
	if err != nil || unassignedResult.UpdatedCount != 2 || unassignedResult.SkippedIDs == nil || len(unassignedResult.SkippedIDs) != 0 {
		t.Fatalf("batch unassign = %#v, err=%v", unassignedResult, err)
	}
	afterCats, err := svc.AdminModelDirectoryCategories(admin)
	if err != nil {
		t.Fatal(err)
	}
	for _, cat := range afterCats {
		if cat.ModelCount != 0 {
			t.Fatalf("expected 0 modelCount after unassign, got %#v", cat)
		}
	}
}

func TestModelCatalogLogicalDirectoryGroupsAndSystemModeUnchanged(t *testing.T) {
	svc, db, admin := newModelDirectoryTestService(t)

	rootVideo, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{
		Name:        "视频模型",
		Icon:        "video-icon",
		Description: "视频生成主力",
		SortOrder:   20,
	})
	if err != nil {
		t.Fatal(err)
	}
	rootImage, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{
		Name:        "图像模型",
		Icon:        "image-icon",
		Description: "图像创作专区",
		SortOrder:   10,
	})
	if err != nil {
		t.Fatal(err)
	}
	childB, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{
		ParentID:    rootImage.ID,
		Name:        "Seedream",
		Icon:        "seed-icon",
		Description: "国风与电商",
		SortOrder:   2,
	})
	if err != nil {
		t.Fatal(err)
	}
	childA, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{
		ParentID:    rootImage.ID,
		Name:        "Flux",
		Icon:        "flux-icon",
		Description: "高质感写实",
		SortOrder:   1,
	})
	if err != nil {
		t.Fatal(err)
	}

	_, _, mTopLevel := seedLogicalModelFixture(t, svc, db, admin, "chan-cat", "top", rootImage.ID, 1)
	_, _, mSecondLevel := seedLogicalModelFixture(t, svc, db, admin, "chan-cat", "sub", childA.ID, 2)
	_, _, mUnassigned := seedLogicalModelFixture(t, svc, db, admin, "chan-cat", "none", "", 3)

	// 1. frontendModelsEnabled = true -> source == "logical"
	if err := db.Create(&model.SystemSetting{Key: featureAvailabilitySettingKey, ValueJSON: `{"frontendModelsEnabled":true}`}).Error; err != nil {
		t.Fatal(err)
	}
	catalog, err := svc.ModelCatalog(testGroupAccess(svc), nil)
	if err != nil {
		t.Fatal(err)
	}
	if catalog.Source != ModelCatalogSourceLogical {
		t.Fatalf("source = %q, want logical", catalog.Source)
	}

	// Verify DisplayGroups hierarchical order
	if len(catalog.DisplayGroups) != 4 {
		t.Fatalf("len(DisplayGroups) = %d, want 4: %#v", len(catalog.DisplayGroups), catalog.DisplayGroups)
	}
	wantGroupIDs := []string{rootImage.ID, childA.ID, childB.ID, rootVideo.ID}
	for i, wantID := range wantGroupIDs {
		if catalog.DisplayGroups[i].ID != wantID {
			t.Fatalf("DisplayGroups[%d].ID = %q, want %q", i, catalog.DisplayGroups[i].ID, wantID)
		}
	}
	if catalog.DisplayGroups[0].ParentID != "" || catalog.DisplayGroups[0].Description != "图像创作专区" {
		t.Fatalf("root DisplayGroup mismatch: %#v", catalog.DisplayGroups[0])
	}
	if catalog.DisplayGroups[1].ParentID != rootImage.ID || catalog.DisplayGroups[1].Description != "高质感写实" {
		t.Fatalf("child DisplayGroup mismatch: %#v", catalog.DisplayGroups[1])
	}

	// Verify DisplayGroupOrder
	wantOrder := []string{"图像模型", "图像模型 / Flux", "图像模型 / Seedream", "视频模型"}
	if strings.Join(catalog.DisplayGroupOrder, "|") != strings.Join(wantOrder, "|") {
		t.Fatalf("DisplayGroupOrder = %#v, want %#v", catalog.DisplayGroupOrder, wantOrder)
	}

	// Verify top-level vs second-level vs unassigned metadata in BOTH PublicLogicalModels and AdminLogicalModels
	checkModels := func(label string, models []PublicLogicalModel) {
		t.Helper()
		byID := map[string]PublicLogicalModel{}
		for _, m := range models {
			byID[m.ID] = m
		}
		top := byID[mTopLevel.ID]
		if top.DirectoryCategoryID != rootImage.ID || top.DirectoryCategoryName != "图像模型" || top.DirectoryCategoryIcon != "image-icon" {
			t.Fatalf("%s top-level category mismatch: %#v", label, top)
		}
		if top.DirectoryParentID != "" || top.DirectoryParentName != "" || top.DirectoryParentIcon != "" {
			t.Fatalf("%s top-level model MUST have empty parent fields, got id=%q name=%q icon=%q", label, top.DirectoryParentID, top.DirectoryParentName, top.DirectoryParentIcon)
		}
		sub := byID[mSecondLevel.ID]
		if sub.DirectoryCategoryID != childA.ID || sub.DirectoryCategoryName != "Flux" || sub.DirectoryCategoryIcon != "flux-icon" ||
			sub.DirectoryParentID != rootImage.ID || sub.DirectoryParentName != "图像模型" || sub.DirectoryParentIcon != "image-icon" {
			t.Fatalf("%s second-level category mismatch: %#v", label, sub)
		}
		none := byID[mUnassigned.ID]
		if none.DirectoryCategoryID != "" || none.DirectoryCategoryName != "" || none.DirectoryParentID != "" || none.DirectoryParentName != "" {
			t.Fatalf("%s unassigned model must have empty directory fields: %#v", label, none)
		}
	}
	checkModels("ModelCatalog", catalog.Models)

	adminModels, err := svc.AdminLogicalModels(admin)
	if err != nil {
		t.Fatal(err)
	}
	adminAsPublic := make([]PublicLogicalModel, 0, len(adminModels))
	for _, am := range adminModels {
		adminAsPublic = append(adminAsPublic, am.PublicLogicalModel)
	}
	checkModels("AdminLogicalModels", adminAsPublic)

	// 2. frontendModelsEnabled = false -> source == "system" behavior completely unchanged
	if err := db.Model(&model.SystemSetting{}).Where("key = ?", featureAvailabilitySettingKey).Update("value_json", `{"frontendModelsEnabled":false}`).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SaveModelGroupOrder(admin, ModelGroupOrderRequest{Order: []string{"系统分组-sub", "系统分组-top"}}); err != nil {
		t.Fatal(err)
	}
	sysCatalog, err := svc.ModelCatalog(testGroupAccess(svc), nil)
	if err != nil {
		t.Fatal(err)
	}
	if sysCatalog.Source != ModelCatalogSourceSystem {
		t.Fatalf("source = %q, want system", sysCatalog.Source)
	}
	if len(sysCatalog.DisplayGroups) != 0 {
		t.Fatalf("system mode must not emit logical displayGroups: %#v", sysCatalog.DisplayGroups)
	}
	if len(sysCatalog.Models) != 0 || len(sysCatalog.Channels) == 0 {
		t.Fatalf("system mode models=%d channels=%d", len(sysCatalog.Models), len(sysCatalog.Channels))
	}
	if strings.Join(sysCatalog.DisplayGroupOrder, "|") != "系统分组-sub|系统分组-top" {
		t.Fatalf("system mode DisplayGroupOrder = %#v", sysCatalog.DisplayGroupOrder)
	}
}

func TestAdminLogicalModelsDegradedFallbackAndDeleteSystemChannelGuard(t *testing.T) {
	svc, db, admin := newModelDirectoryTestService(t)

	root, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{Name: "图像类", Icon: "img"})
	if err != nil {
		t.Fatal(err)
	}
	sub, err := svc.SaveAdminModelDirectoryCategory(admin, ModelDirectoryCategoryRequest{ParentID: root.ID, Name: "实验区", Icon: "lab"})
	if err != nil {
		t.Fatal(err)
	}

	// Case A: corrupted revision CapabilitySpecJSON -> fallback CapabilitySpec must have valid Capability & non-nil collections + directory metadata
	corrupt := model.LogicalModel{
		ID:                  "LMODEL_CORRUPT",
		Code:                "corrupt-model",
		Name:                "损坏能力配置",
		Capability:          "text",
		DirectoryCategoryID: sub.ID,
		Enabled:             true,
		ActiveRevisionID:    "REV_CORRUPT",
		PricePolicy:         "channel",
		BillingMode:         "fixed_request",
	}
	if err := db.Create(&corrupt).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.LogicalModelRevision{
		ID:                 corrupt.ActiveRevisionID,
		LogicalModelID:     corrupt.ID,
		Version:            1,
		CapabilitySpecJSON: "{invalid-json",
		DefaultOptionsJSON: "{invalid-json",
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Case B: valid revision CapabilitySpecJSON, but route references missing/soft-deleted channel model
	missingRouteModel := model.LogicalModel{
		ID:                  "LMODEL_ORPHAN_ROUTE",
		Code:                "orphan-route-model",
		Name:                "缺失渠道模型",
		Capability:          "image",
		DirectoryCategoryID: root.ID,
		Enabled:             true,
		ActiveRevisionID:    "REV_ORPHAN_ROUTE",
		PricePolicy:         "channel",
		BillingMode:         "fixed_request",
	}
	if err := db.Create(&missingRouteModel).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.LogicalModelRevision{
		ID:                 missingRouteModel.ActiveRevisionID,
		LogicalModelID:     missingRouteModel.ID,
		Version:            2,
		CapabilitySpecJSON: `{"version":1,"capability":"image","operations":["generate"],"inputs":{},"options":{}}`,
		DefaultOptionsJSON: `{}`,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.LogicalModelRoute{
		ID:                     "ROUTE_MISSING_CM",
		LogicalModelRevisionID: missingRouteModel.ActiveRevisionID,
		ChannelModelID:         "DELETED_CHANNEL_MODEL",
		Enabled:                true,
		Priority:               100,
		Weight:                 100,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Case C: BOTH model.Capability and revision.CapabilitySpecJSON are corrupted -> safe "text" fallback + non-nil spec collections
	doubleBroken := model.LogicalModel{
		ID:                  "LMODEL_DOUBLE_BROKEN",
		Code:                "double-broken",
		Name:                "双重损坏模型",
		Capability:          "unsupported-cap",
		DirectoryCategoryID: "DANGLING_DIR_ID",
		Enabled:             true,
		ActiveRevisionID:    "REV_DOUBLE_BROKEN",
		PricePolicy:         "channel",
		BillingMode:         "fixed_request",
	}
	if err := db.Create(&doubleBroken).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.LogicalModelRevision{
		ID:                 doubleBroken.ActiveRevisionID,
		LogicalModelID:     doubleBroken.ID,
		Version:            1,
		CapabilitySpecJSON: "{broken",
		DefaultOptionsJSON: "{broken",
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Case D: Missing active revision (graph.Revision == nil) -> MUST NOT be dropped silently
	noRevision := model.LogicalModel{
		ID:                  "LMODEL_NO_REVISION",
		Code:                "no-revision",
		Name:                "缺失生效版本",
		Capability:          "video",
		DirectoryCategoryID: sub.ID,
		Enabled:             true,
		ActiveRevisionID:    "REV_MISSING",
		PricePolicy:         "channel",
		BillingMode:         "fixed_request",
	}
	if err := db.Create(&noRevision).Error; err != nil {
		t.Fatal(err)
	}

	adminList, err := svc.AdminLogicalModels(admin)
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]AdminLogicalModel{}
	for _, item := range adminList {
		byID[item.ID] = item
	}

	gotCorrupt := byID[corrupt.ID]
	if gotCorrupt.Available || gotCorrupt.ConfigurationError == "" {
		t.Fatalf("corrupt model should be unavailable with error: %#v", gotCorrupt)
	}
	if gotCorrupt.CapabilitySpec.Capability != "text" || gotCorrupt.CapabilitySpec.Version != 1 || gotCorrupt.CapabilitySpec.Operations == nil || gotCorrupt.CapabilitySpec.Inputs == nil || gotCorrupt.CapabilitySpec.Options == nil {
		t.Fatalf("corrupt fallback CapabilitySpec invalid: %#v", gotCorrupt.CapabilitySpec)
	}
	if gotCorrupt.DefaultOptions == nil || gotCorrupt.PriceTiers == nil || gotCorrupt.LegacyModelIDs == nil || gotCorrupt.CapabilityProfiles == nil || gotCorrupt.Routes == nil {
		t.Fatalf("corrupt fallback has nil collection fields: %#v", gotCorrupt)
	}
	if gotCorrupt.DirectoryCategoryName != "实验区" || gotCorrupt.DirectoryParentID != root.ID || gotCorrupt.DirectoryParentName != "图像类" {
		t.Fatalf("corrupt fallback missing directory metadata: %#v", gotCorrupt)
	}

	gotOrphan := byID[missingRouteModel.ID]
	if gotOrphan.Available || gotOrphan.ConfigurationError != "供应线路引用的渠道模型不存在" {
		t.Fatalf("orphan route model error mismatch: %#v", gotOrphan)
	}
	if gotOrphan.CapabilitySpec.Capability != "image" || gotOrphan.CapabilitySpec.Version != 1 {
		t.Fatalf("orphan route fallback CapabilitySpec invalid: %#v", gotOrphan.CapabilitySpec)
	}
	if gotOrphan.DefaultOptions == nil || gotOrphan.PriceTiers == nil || gotOrphan.LegacyModelIDs == nil || gotOrphan.CapabilityProfiles == nil || gotOrphan.Routes == nil {
		t.Fatalf("orphan route fallback has nil collection fields: %#v", gotOrphan)
	}
	if gotOrphan.DirectoryCategoryName != "图像类" || gotOrphan.DirectoryParentID != "" || gotOrphan.DirectoryParentName != "" {
		t.Fatalf("orphan route fallback directory metadata mismatch: %#v", gotOrphan)
	}

	gotDoubleBroken, ok := byID[doubleBroken.ID]
	if !ok {
		t.Fatalf("double broken model missing from AdminLogicalModels")
	}
	if gotDoubleBroken.Available || gotDoubleBroken.Capability != "text" || gotDoubleBroken.CapabilitySpec.Capability != "text" ||
		gotDoubleBroken.CapabilitySpec.Operations == nil || gotDoubleBroken.CapabilitySpec.Inputs == nil || gotDoubleBroken.CapabilitySpec.Options == nil {
		t.Fatalf("double broken fallback invalid: %#v", gotDoubleBroken)
	}
	// Dangling directoryCategoryId must be cleared to "" (P1-6)
	if gotDoubleBroken.DirectoryCategoryID != "" || gotDoubleBroken.DirectoryCategoryName != "" || gotDoubleBroken.DirectoryParentID != "" {
		t.Fatalf("dangling directoryCategoryId was not cleared: %#v", gotDoubleBroken)
	}

	gotNoRev, ok := byID[noRevision.ID]
	if !ok {
		t.Fatalf("model without active revision was silently dropped")
	}
	if gotNoRev.Available || gotNoRev.ConfigurationError != "前台模型缺少当前生效版本" ||
		gotNoRev.Capability != "video" || gotNoRev.CapabilitySpec.Capability != "video" ||
		gotNoRev.CapabilitySpec.Operations == nil || gotNoRev.CapabilitySpec.Inputs == nil || gotNoRev.CapabilitySpec.Options == nil ||
		gotNoRev.DirectoryCategoryID != sub.ID || gotNoRev.DirectoryParentID != root.ID {
		t.Fatalf("missing revision fallback invalid: %#v", gotNoRev)
	}

	// Issue #64: DeleteSystemChannel blocked when channel model is referenced by active logical model
	channel, cm, logical := seedLogicalModelFixture(t, svc, db, admin, "chan-guard-1", "guard1", root.ID, 1)
	err = svc.DeleteSystemChannel(admin, channel.ID)
	var authErr *AuthError
	if !errors.As(err, &authErr) || authErr.Status != http.StatusBadRequest || authErr.Message != "该系统渠道下仍有渠道模型被前台模型或进行中的任务使用，请先解绑或归档后再删除" {
		t.Fatalf("DeleteSystemChannel with active logical model = %#v", err)
	}
	// Verify channel & channel model remain intact
	if _, lookupErr := svc.repo.AdminSystemChannel(channel.ID); lookupErr != nil {
		t.Fatalf("blocked channel should still exist: %v", lookupErr)
	}
	if _, lookupErr := svc.repo.ChannelModel(cm.ID); lookupErr != nil {
		t.Fatalf("blocked channel model should still exist: %v", lookupErr)
	}

	// After archiving the logical model, both DeleteChannelModels and DeleteSystemChannel should be allowed
	if err := svc.DeleteAdminLogicalModel(admin, logical.ID); err != nil {
		t.Fatal(err)
	}

	// Unless a running task references the channel model!
	task := model.Task{ID: "TASK_GUARD", UserID: admin.ID, ChannelModelID: cm.ID, Status: model.TaskStatusRunning, CreatedAt: time.Now(), UpdatedAt: time.Now()}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	err = svc.DeleteSystemChannel(admin, channel.ID)
	if !errors.As(err, &authErr) || authErr.Status != http.StatusBadRequest {
		t.Fatalf("DeleteSystemChannel with running task should fail with 400, got %#v", err)
	}
	// Complete task -> now archived logical model does NOT block channel model or channel deletion!
	if err := db.Model(&model.Task{}).Where("id = ?", task.ID).Update("status", model.TaskStatusSucceeded).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.DeleteSystemChannel(admin, channel.ID); err != nil {
		t.Fatalf("DeleteSystemChannel after logical model archived and task completed should succeed, got %v", err)
	}

	// Separately verify DeleteAdminChannelModels is NOT blocked by archived logical model
	ch2, cm2, logical2 := seedLogicalModelFixture(t, svc, db, admin, "chan-guard-2", "guard2", "", 2)
	if err := svc.DeleteAdminLogicalModel(admin, logical2.ID); err != nil {
		t.Fatal(err)
	}
	deleted, err := svc.DeleteAdminChannelModels(admin, ch2.ID, []string{cm2.ID})
	if err != nil || deleted != 1 {
		t.Fatalf("DeleteAdminChannelModels with only archived logical model = %d, err = %v", deleted, err)
	}
}

// TestDirectSystemChannelTaskSetsChannelModelIDAndBlocksChannelDeletion 验证 P0-1：
// 通过真实 CreateTask / RetryTask 路径创建的系统渠道直连任务必须持久化 task.ChannelModelID，
// 从而确保 DeleteChannelModels 与 DeleteSystemChannel 在任务排队或运行期间均返回 400 拒绝删除。
func TestDirectSystemChannelTaskSetsChannelModelIDAndBlocksChannelDeletion(t *testing.T) {
	t.Setenv("AI_MODE", "disabled")
	svc, db, admin := newModelDirectoryTestService(t)
	user := &model.User{ID: "direct-user", Username: "direct-user", Role: model.UserRoleUser, Status: model.UserStatusActive}
	if err := db.Create(user).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.SystemSetting{Key: featureAvailabilitySettingKey, ValueJSON: `{"frontendModelsEnabled":false,"creditsEnabled":false}`}).Error; err != nil {
		t.Fatal(err)
	}

	channel := model.ModelChannel{
		ID:         "chan-direct-task",
		UserID:     admin.ID,
		Scope:      model.ChannelScopeSystem,
		Enabled:    true,
		Name:       "直连保护渠道",
		BaseURL:    "https://example.invalid/v1",
		APIKey:     "synthetic",
		APIFormat:  "openai",
		ModelsJSON: `["direct-chat"]`,
	}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	profile := DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceChatCompletion), "direct-chat")
	encodedCap, err := json.Marshal(profile)
	if err != nil {
		t.Fatal(err)
	}
	cm := model.ChannelModel{
		ID:                    "cm-direct-chat",
		ChannelID:             channel.ID,
		ModelKey:              "direct-chat",
		ProviderModelKey:      "direct-chat",
		DisplayName:           "直连对话",
		Capability:            "text",
		Protocol:              model.ChannelInterfaceChatCompletion,
		CapabilityConfigJSON:  string(encodedCap),
		BillingMode:           "fixed_request",
		UnitPriceMicrocredits: 100,
		PriceConfigured:       true,
		Enabled:               true,
		PriceVersion:          1,
		CapabilityVersion:     1,
	}
	if err := db.Create(&cm).Error; err != nil {
		t.Fatal(err)
	}
	tier := model.ChannelModelPriceTier{
		ID:                    "tier-direct-chat",
		ChannelModelID:        cm.ID,
		SelectorKey:           "{}",
		SelectorJSON:          "{}",
		Resolution:            "*",
		BillingMode:           "fixed_request",
		UnitPriceMicrocredits: 100,
		PriceConfigured:       true,
		Enabled:               true,
		PriceVersion:          1,
	}
	if err := db.Create(&tier).Error; err != nil {
		t.Fatal(err)
	}

	created, err := svc.CreateTask(user.ID, CreateTaskRequest{
		Type:   "canvas_text",
		Prompt: "hello direct channel",
		Input: map[string]any{
			"mode":   "text",
			"prompt": "hello direct channel",
			"config": map[string]any{
				"channelId": channel.ID,
				"model":     cm.ModelKey,
			},
		},
	})
	if err != nil {
		t.Fatalf("CreateTask() error = %v", err)
	}
	// API response hides ChannelModelID, while DB row MUST persist it!
	if created.ChannelModelID != "" {
		t.Fatalf("public task output leaked ChannelModelID = %q", created.ChannelModelID)
	}
	var stored model.Task
	if err := db.First(&stored, "id = ?", created.ID).Error; err != nil {
		t.Fatal(err)
	}
	if stored.ChannelModelID != cm.ID {
		t.Fatalf("stored direct task ChannelModelID = %q, want %q", stored.ChannelModelID, cm.ID)
	}

	// Both DeleteAdminChannelModels and DeleteSystemChannel MUST reject while task is queued/running
	var authErr *AuthError
	if _, err := svc.DeleteAdminChannelModels(admin, channel.ID, []string{cm.ID}); !errors.As(err, &authErr) || authErr.Status != http.StatusBadRequest {
		t.Fatalf("DeleteAdminChannelModels while queued = %#v, want 400", err)
	}
	if err := svc.DeleteSystemChannel(admin, channel.ID); !errors.As(err, &authErr) || authErr.Status != http.StatusBadRequest {
		t.Fatalf("DeleteSystemChannel while queued = %#v, want 400", err)
	}

	// Simulate legacy failed direct task with empty ChannelModelID, then RetryTask -> must restore ChannelModelID & still block deletion
	if err := db.Model(&model.Task{}).Where("id = ?", stored.ID).Updates(map[string]any{
		"status":           model.TaskStatusFailed,
		"channel_model_id": "",
	}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RetryTask(user.ID, stored.ID); err != nil {
		t.Fatalf("RetryTask() error = %v", err)
	}
	if err := db.First(&stored, "id = ?", stored.ID).Error; err != nil {
		t.Fatal(err)
	}
	if stored.ChannelModelID != cm.ID {
		t.Fatalf("retried direct task ChannelModelID = %q, want %q", stored.ChannelModelID, cm.ID)
	}
	if err := db.Model(&model.Task{}).Where("id = ?", stored.ID).Update("status", model.TaskStatusRunning).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.DeleteAdminChannelModels(admin, channel.ID, []string{cm.ID}); !errors.As(err, &authErr) || authErr.Status != http.StatusBadRequest {
		t.Fatalf("DeleteAdminChannelModels while running after retry = %#v, want 400", err)
	}
	if err := svc.DeleteSystemChannel(admin, channel.ID); !errors.As(err, &authErr) || authErr.Status != http.StatusBadRequest {
		t.Fatalf("DeleteSystemChannel while running after retry = %#v, want 400", err)
	}

	// Once task fails, deleting the channel model succeeds, and subsequent RetryTask MUST be rejected even with credits disabled (P0-1)!
	if err := db.Model(&model.Task{}).Where("id = ?", stored.ID).Update("status", model.TaskStatusFailed).Error; err != nil {
		t.Fatal(err)
	}
	if deleted, err := svc.DeleteAdminChannelModels(admin, channel.ID, []string{cm.ID}); err != nil || deleted != 1 {
		t.Fatalf("DeleteAdminChannelModels after task failed = %d, err = %v", deleted, err)
	}
	if _, err := svc.RetryTask(user.ID, stored.ID); err == nil {
		t.Fatal("RetryTask after channel model deleted (credits disabled) must be rejected")
	}
	var afterRejectedRetry model.Task
	if err := db.First(&afterRejectedRetry, "id = ?", stored.ID).Error; err != nil {
		t.Fatal(err)
	}
	if afterRejectedRetry.Status != model.TaskStatusFailed {
		t.Fatalf("rejected retry mutated task status to %q", afterRejectedRetry.Status)
	}
	if err := svc.DeleteSystemChannel(admin, channel.ID); err != nil {
		t.Fatalf("DeleteSystemChannel after direct task failed and channel model deleted = %v", err)
	}
}
