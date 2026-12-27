package repository

import (
	"errors"
	"testing"
	"time"

	"yingce/backend/internal/model"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestSwitchTaskLogicalRouteUpdatesCostWithoutChangingUnifiedSales(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Task{}, &model.TaskResourceReference{}, &model.BillingOrder{}); err != nil {
		t.Fatal(err)
	}
	task := model.Task{ID: "task", UserID: "user", Status: model.TaskStatusRunning, RouteID: "old-route"}
	order := model.BillingOrder{ID: "order", TaskID: task.ID, UserID: task.UserID, Status: model.BillingStatusRunning, ChannelID: "old-channel", AmountMicrocredits: 900_000, ReservedAmountMicrocredits: 900_000, UnitPriceMicrocredits: 900_000,
		BillingCostSnapshot: model.BillingCostSnapshot{CostPricing: model.CreditCostPricing{Configured: true, UnitPriceMicrocredits: 500_000}, CostBillingMode: "fixed_request", CostQuantity: 1}}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&order).Error; err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	cost := model.BillingCostSnapshot{CostPricing: model.CreditCostPricing{Configured: true, UnitPriceMicrocredits: 123_456}, CostBillingMode: "per_second", CostQuantity: 15}
	if err := repo.SwitchTaskLogicalRoute(task.ID, "old-route", "new-route", "{}", order.ID, "new-channel", "new-model", nil, cost, ""); err != nil {
		t.Fatal(err)
	}
	var saved model.BillingOrder
	if err := db.First(&saved, "id = ?", order.ID).Error; err != nil {
		t.Fatal(err)
	}
	if saved.BillingCostSnapshot != cost || saved.ChannelID != "new-channel" || saved.AmountMicrocredits != 900_000 || saved.ReservedAmountMicrocredits != 900_000 || saved.UnitPriceMicrocredits != 900_000 {
		t.Fatalf("wrong route snapshot: %#v", saved)
	}
	// A route without configured costs must clear the previous route's snapshot.
	if err := repo.SwitchTaskLogicalRoute(task.ID, "new-route", "unknown-cost-route", "{}", order.ID, "third-channel", "third-model", nil, model.BillingCostSnapshot{}, ""); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&saved, "id = ?", order.ID).Error; err != nil {
		t.Fatal(err)
	}
	if saved.BillingCostSnapshot != (model.BillingCostSnapshot{}) || saved.AmountMicrocredits != 900_000 {
		t.Fatalf("stale cost after route switch: %#v", saved)
	}
}

func TestSaveLogicalModelBundleAllocatesMonotonicRevisionSequence(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:logical-model-revision-sequence?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.ModelDirectoryCategory{}, &model.LogicalModel{}, &model.LogicalModelRevision{}, &model.LogicalModelRoute{}); err != nil {
		t.Fatal(err)
	}
	repo := New(db)

	item := &model.LogicalModel{ID: "LMODEL_1", Code: "demo", Name: "Demo", Capability: "text", Enabled: true, PricePolicy: "unified", BillingMode: "fixed_request", CreatedAt: time.Now(), UpdatedAt: time.Now()}
	first := &model.LogicalModelRevision{ID: "REVISION_1", LogicalModelID: item.ID, CapabilitySpecJSON: `{"version":1,"capability":"text"}`, DefaultOptionsJSON: `{}`, CreatedAt: time.Now()}
	if err := repo.SaveLogicalModelBundle(item, first, nil, true); err != nil {
		t.Fatal(err)
	}

	var updated model.LogicalModel
	if err := db.First(&updated, "id = ?", item.ID).Error; err != nil {
		t.Fatal(err)
	}
	updated.Name = "Demo 2"
	updated.UpdatedAt = time.Now()
	second := &model.LogicalModelRevision{ID: "REVISION_2", LogicalModelID: item.ID, CapabilitySpecJSON: `{"version":1,"capability":"text"}`, DefaultOptionsJSON: `{}`, CreatedAt: time.Now()}
	if err := repo.SaveLogicalModelBundle(&updated, second, nil, false); err != nil {
		t.Fatal(err)
	}

	var revisions []model.LogicalModelRevision
	if err := db.Order("version asc").Find(&revisions).Error; err != nil {
		t.Fatal(err)
	}
	if len(revisions) != 2 || revisions[0].Version != 1 || revisions[1].Version != 2 {
		t.Fatalf("revision versions = %#v, want [1 2]", revisions)
	}
	if updated.RevisionSequence != 2 || updated.ActiveRevisionID != "REVISION_2" {
		t.Fatalf("updated model state = %#v", updated)
	}
}

func TestArchiveLogicalModelPreservesPublishedHistory(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:logical-model-delete-history?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.ModelChannel{}, &model.ChannelModel{}, &model.ModelDirectoryCategory{}, &model.LogicalModel{}, &model.LogicalModelRevision{}, &model.LogicalModelRoute{}, &model.Task{}); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ModelChannel{ID: "CH_DELETE", Scope: model.ChannelScopeSystem, Enabled: true, Name: "Delete Channel"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ChannelModel{ID: "CMODEL_DELETE", ChannelID: "CH_DELETE", ModelKey: "delete-cm", Enabled: true}).Error; err != nil {
		t.Fatal(err)
	}
	repo := New(db)

	item := &model.LogicalModel{ID: "LMODEL_DELETE", Code: "delete-demo", Name: "Delete Demo", Capability: "text", Enabled: true, PricePolicy: "unified", BillingMode: "fixed_request", CreatedAt: time.Now(), UpdatedAt: time.Now()}
	revision := &model.LogicalModelRevision{ID: "REVISION_DELETE", LogicalModelID: item.ID, CapabilitySpecJSON: `{"version":1,"capability":"text"}`, DefaultOptionsJSON: `{}`, CreatedAt: time.Now()}
	routes := []model.LogicalModelRoute{{ID: "ROUTE_DELETE", ChannelModelID: "CMODEL_DELETE", Enabled: true, Weight: 1, CreatedAt: time.Now(), UpdatedAt: time.Now()}}
	if err := repo.SaveLogicalModelBundle(item, revision, routes, true); err != nil {
		t.Fatal(err)
	}

	if err := repo.ArchiveLogicalModel(item.ID, nil, time.Now()); err != nil {
		t.Fatal(err)
	}
	var archived model.LogicalModel
	if err := db.First(&archived, "id = ?", item.ID).Error; err != nil {
		t.Fatalf("logical model lookup error = %v", err)
	}
	if archived.ArchivedAt == nil || archived.Enabled {
		t.Fatalf("archived logical model = %#v", archived)
	}
	items, err := repo.LogicalModels(true)
	if err != nil {
		t.Fatalf("LogicalModels() error = %v", err)
	}
	if len(items) != 0 {
		t.Fatalf("LogicalModels() = %#v, want archived model hidden", items)
	}
	for label, target := range map[string]any{"revision": &model.LogicalModelRevision{}, "route": &model.LogicalModelRoute{}} {
		if err := db.First(target).Error; err != nil {
			t.Fatalf("%s history was not preserved: %v", label, err)
		}
	}

	replacement := &model.LogicalModel{ID: "LMODEL_REPLACEMENT", Code: item.Code, Name: "Replacement", Capability: "text", Enabled: true, PricePolicy: "unified", BillingMode: "fixed_request", CreatedAt: time.Now(), UpdatedAt: time.Now()}
	replacementRevision := &model.LogicalModelRevision{ID: "REVISION_REPLACEMENT", LogicalModelID: replacement.ID, CapabilitySpecJSON: `{"version":1,"capability":"text"}`, DefaultOptionsJSON: `{}`, CreatedAt: time.Now()}
	if err := repo.SaveLogicalModelBundle(replacement, replacementRevision, nil, true); err != nil {
		t.Fatalf("reusing archived logical model code: %v", err)
	}
}

func TestArchiveLogicalModelRejectsActiveTask(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:logical-model-delete-active-task?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.LogicalModel{}, &model.Task{}); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	item := model.LogicalModel{ID: "LMODEL_ACTIVE", Code: "active-demo", Name: "Active Demo", Enabled: true, CreatedAt: time.Now(), UpdatedAt: time.Now()}
	if err := db.Create(&item).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Task{ID: "TASK_ACTIVE", LogicalModelID: item.ID, Status: model.TaskStatusRunning, CreatedAt: time.Now(), UpdatedAt: time.Now()}).Error; err != nil {
		t.Fatal(err)
	}

	if err := repo.ArchiveLogicalModel(item.ID, nil, time.Now()); !errors.Is(err, ErrLogicalModelInUse) {
		t.Fatalf("ArchiveLogicalModel() error = %v, want ErrLogicalModelInUse", err)
	}
	var preserved model.LogicalModel
	if err := db.First(&preserved, "id = ?", item.ID).Error; err != nil {
		t.Fatalf("active logical model was removed: %v", err)
	}
	if !preserved.Enabled {
		t.Fatal("active logical model disable was not rolled back")
	}
}

func TestCreateTaskRejectsArchivedLogicalModel(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:logical-model-archived-task?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.LogicalModel{}, &model.Task{}); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	item := model.LogicalModel{ID: "LMODEL_ARCHIVED_TASK", Code: "archived-task", Name: "Archived Task", Enabled: true, ActiveRevisionID: "REVISION_ARCHIVED_TASK", CreatedAt: time.Now(), UpdatedAt: time.Now()}
	if err := db.Create(&item).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.ArchiveLogicalModel(item.ID, nil, time.Now()); err != nil {
		t.Fatal(err)
	}
	task := &model.Task{ID: "TASK_ARCHIVED_MODEL", UserID: "USER_1", LogicalModelID: item.ID, LogicalModelRevisionID: item.ActiveRevisionID, Status: model.TaskStatusQueued, CreatedAt: time.Now(), UpdatedAt: time.Now()}
	if err := repo.CreateTaskWithActiveLimit(task, 5); !errors.Is(err, ErrLogicalModelUnavailable) {
		t.Fatalf("CreateTaskWithActiveLimit() error = %v, want ErrLogicalModelUnavailable", err)
	}
}

// 换线路后结算按新订单快照判断参考视频：数量、毫秒数、是否计费与公式用量必须随新单价一起写入。
func TestSwitchTaskLogicalRouteCarriesReferenceVideoSnapshot(t *testing.T) {
	repo, db := newRefundedBillingRecoveryRepository(t)
	if err := db.AutoMigrate(&model.Task{}, &model.TaskResourceReference{}); err != nil {
		t.Fatal(err)
	}
	task := model.Task{ID: "reference-task", UserID: "user", Status: model.TaskStatusRunning, RouteID: "off-route", BillingOrderID: "reference-order"}
	order := model.BillingOrder{ID: "reference-order", TaskID: task.ID, UserID: task.UserID, Capability: "video", Status: model.BillingStatusRunning, BillingMode: "per_second",
		UnitPriceMicrocredits: 1_000_000, Quantity: 5, AmountMicrocredits: 5_000_000, ReservedAmountMicrocredits: 5_000_000, ReferenceVideoCount: 1, ReferenceVideoMillis: 7_200}
	for _, item := range []any{&task, &order, &model.CreditAccount{UserID: "user", AvailableMicrocredits: 100_000_000, ReservedMicrocredits: 5_000_000}} {
		if err := db.Create(item).Error; err != nil {
			t.Fatal(err)
		}
	}
	replacement := order
	replacement.UnitPriceMicrocredits, replacement.Quantity, replacement.AmountMicrocredits = 2_000_000, 13, 26_000_000
	replacement.ReferenceVideoBilled, replacement.VideoFormulaTokens = true, 432_000
	if err := repo.SwitchTaskLogicalRoute(task.ID, "off-route", "on-route", "{}", order.ID, "channel", "model", &replacement, model.BillingCostSnapshot{}, ""); err != nil {
		t.Fatal(err)
	}
	var saved model.BillingOrder
	if err := db.First(&saved, "id = ?", order.ID).Error; err != nil {
		t.Fatal(err)
	}
	if !saved.ReferenceVideoBilled || saved.ReferenceVideoCount != 1 || saved.ReferenceVideoMillis != 7_200 || saved.VideoFormulaTokens != 432_000 || saved.Quantity != 13 || saved.UnitPriceMicrocredits != 2_000_000 {
		t.Fatalf("route switch dropped the reference video snapshot: %#v", saved)
	}
}

func TestSaveLogicalModelBundleRejectsSoftDeletedChannelModelAndMissingDirectory(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:"+t.Name()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(
		&model.ModelChannel{},
		&model.ChannelModel{},
		&model.ModelDirectoryCategory{},
		&model.LogicalModel{},
		&model.LogicalModelRevision{},
		&model.LogicalModelRoute{},
	); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	ch := model.ModelChannel{ID: "CH_LOCK", Scope: model.ChannelScopeSystem, Enabled: true, Name: "Lock Channel"}
	cm := model.ChannelModel{ID: "CM_LOCK", ChannelID: ch.ID, ModelKey: "lock-cm", Enabled: true}
	if err := db.Create(&ch).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&cm).Error; err != nil {
		t.Fatal(err)
	}
	// Missing directory rejected inside locked tx
	item := &model.LogicalModel{ID: "LM_BAD_DIR", Code: "bad-dir", Name: "Bad Dir", Capability: "text", DirectoryCategoryID: "MISSING_DIR", Enabled: true, PricePolicy: "channel", BillingMode: "fixed_request", CreatedAt: time.Now(), UpdatedAt: time.Now()}
	rev := &model.LogicalModelRevision{ID: "REV_BAD_DIR", LogicalModelID: item.ID, CapabilitySpecJSON: `{"version":1,"capability":"text"}`, DefaultOptionsJSON: `{}`, CreatedAt: time.Now()}
	routes := []model.LogicalModelRoute{{ID: "RT_BAD_DIR", ChannelModelID: cm.ID, Enabled: true, Weight: 100, CreatedAt: time.Now(), UpdatedAt: time.Now()}}
	if err := repo.SaveLogicalModelBundle(item, rev, routes, true); !errors.Is(err, ErrModelDirectoryNotFound) {
		t.Fatalf("SaveLogicalModelBundle(missing dir) = %v, want ErrModelDirectoryNotFound", err)
	}
	// Soft-deleted channel model rejected inside locked tx
	if err := db.Delete(&cm).Error; err != nil {
		t.Fatal(err)
	}
	item.DirectoryCategoryID = ""
	if err := repo.SaveLogicalModelBundle(item, rev, routes, true); !errors.Is(err, ErrLogicalModelRouteChannelModelNotFound) {
		t.Fatalf("SaveLogicalModelBundle(deleted cm) = %v, want ErrLogicalModelRouteChannelModelNotFound", err)
	}
}

func TestTaskCreateAndRetryRejectSoftDeletedOrDisabledChannelModel(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:"+t.Name()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(
		&model.ModelChannel{},
		&model.ChannelModel{},
		&model.LogicalModel{},
		&model.Task{},
		&model.TaskResourceReference{},
		&model.TaskTextDelta{},
		&model.BillingOrder{},
		&model.CreditAccount{},
		&model.CreditLedgerEntry{},
	); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	ch := model.ModelChannel{ID: "CH_TASK_LOCK", Scope: model.ChannelScopeSystem, Enabled: true, Name: "Task Lock Channel"}
	cm := model.ChannelModel{ID: "CM_TASK_LOCK", ChannelID: ch.ID, ModelKey: "cm-lock", Enabled: true}
	account := model.CreditAccount{UserID: "USER_LOCK", AvailableMicrocredits: 1000, ReservedMicrocredits: 0}
	failedTask := model.Task{
		ID:             "TASK_FAILED_LOCK",
		UserID:         "USER_LOCK",
		ChannelModelID: cm.ID,
		Status:         model.TaskStatusFailed,
		CreatedAt:      time.Now(),
		UpdatedAt:      time.Now(),
	}
	for _, rec := range []any{&ch, &cm, &account, &failedTask} {
		if err := db.Create(rec).Error; err != nil {
			t.Fatal(err)
		}
	}

	// Soft-delete the channel model -> CreateTaskWithActiveLimit, CreateTaskWithCreditReservation, and RetryTaskWithBilling MUST all fail without creating tasks or reserving credits!
	if err := db.Delete(&cm).Error; err != nil {
		t.Fatal(err)
	}

	staleNoBilling := &model.Task{ID: "TASK_STALE_FREE", UserID: "USER_LOCK", ChannelModelID: cm.ID, Status: model.TaskStatusQueued, CreatedAt: time.Now(), UpdatedAt: time.Now()}
	if err := repo.CreateTaskWithActiveLimit(staleNoBilling, 10); !errors.Is(err, ErrLogicalModelUnavailable) {
		t.Fatalf("CreateTaskWithActiveLimit(deleted cm) = %v, want ErrLogicalModelUnavailable", err)
	}

	staleWithBilling := &model.Task{ID: "TASK_STALE_PAID", UserID: "USER_LOCK", ChannelModelID: cm.ID, Status: model.TaskStatusQueued, CreatedAt: time.Now(), UpdatedAt: time.Now()}
	order := &model.BillingOrder{ID: "ORDER_STALE_PAID", UserID: "USER_LOCK", TaskID: staleWithBilling.ID, IdempotencyKey: "idem-stale-paid", Status: model.BillingStatusReserved, AmountMicrocredits: 200, ReservedAmountMicrocredits: 200}
	if err := repo.CreateTaskWithCreditReservation(staleWithBilling, order, 10); !errors.Is(err, ErrLogicalModelUnavailable) {
		t.Fatalf("CreateTaskWithCreditReservation(deleted cm) = %v, want ErrLogicalModelUnavailable", err)
	}

	retryOrder := &model.BillingOrder{ID: "ORDER_STALE_RETRY", UserID: "USER_LOCK", TaskID: failedTask.ID, IdempotencyKey: "idem-stale-retry", Status: model.BillingStatusReserved, AmountMicrocredits: 200, ReservedAmountMicrocredits: 200}
	if _, err := repo.RetryTaskWithBilling("USER_LOCK", &failedTask, retryOrder, 10); !errors.Is(err, ErrLogicalModelUnavailable) {
		t.Fatalf("RetryTaskWithBilling(deleted cm) = %v, want ErrLogicalModelUnavailable", err)
	}

	// Verify neither stale task was persisted, failedTask stayed failed, and zero credits were reserved
	var createdCount int64
	if err := db.Model(&model.Task{}).Where("id IN ?", []string{staleNoBilling.ID, staleWithBilling.ID}).Count(&createdCount).Error; err != nil || createdCount != 0 {
		t.Fatalf("stale tasks persisted: count=%d err=%v", createdCount, err)
	}
	var persistedFailed model.Task
	if err := db.First(&persistedFailed, "id = ?", failedTask.ID).Error; err != nil || persistedFailed.Status != model.TaskStatusFailed {
		t.Fatalf("failed task mutated on rejected retry: %#v err=%v", persistedFailed, err)
	}
	var refreshedAccount model.CreditAccount
	if err := db.First(&refreshedAccount, "user_id = ?", "USER_LOCK").Error; err != nil {
		t.Fatal(err)
	}
	if refreshedAccount.AvailableMicrocredits != 1000 || refreshedAccount.ReservedMicrocredits != 0 {
		t.Fatalf("credits mutated on rejected create/retry: %#v", refreshedAccount)
	}
}
