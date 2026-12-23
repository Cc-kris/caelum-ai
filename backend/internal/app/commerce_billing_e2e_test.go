package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/videocompare"
)

const (
	e2eGroupRatioBP    = 8000 // 0.8x VIP UserGroup multiplier
	e2eBaseImagePrice  = int64(1_000_000)
	e2eBaseVideoPrice  = int64(2_000_000)
	e2eUnitImageCredit = int64(800_000)   // 1_000_000 * 0.8
	e2eUnitVideoCredit = int64(1_600_000) // 2_000_000 * 0.8
)

type e2eBalanceSnapshot struct {
	GeneralAvail int64
	ImageAvail   int64
	VideoAvail   int64
	GeneralRes   int64
	ImageRes     int64
	VideoRes     int64
	OrderCount   int64
	LedgerCount  int64
}

func (b e2eBalanceSnapshot) TotalAvailable() int64 {
	return b.GeneralAvail + b.ImageAvail + b.VideoAvail
}

func (b e2eBalanceSnapshot) TotalReserved() int64 {
	return b.GeneralRes + b.ImageRes + b.VideoRes
}

type e2eEnv struct {
	svc   *Service
	db    *gorm.DB
	admin *model.User
	user  *model.User
}

var (
	e2eTemplateOnce sync.Once
	e2eTemplateDir  string
	e2eTemplatePath string
	e2eTemplateErr  error
)

func getE2ETemplateDBPath(t *testing.T) string {
	t.Helper()
	e2eTemplateOnce.Do(func() {
		dir, err := os.MkdirTemp("", "caelum-commerce-e2e-tpl-*")
		if err != nil {
			e2eTemplateErr = err
			return
		}
		e2eTemplateDir = dir
		path := filepath.Join(dir, "template.db")
		db, err := gorm.Open(sqlite.Open(path), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
		if err != nil {
			e2eTemplateErr = err
			return
		}
		sqlDB, err := db.DB()
		if err != nil {
			e2eTemplateErr = err
			return
		}
		sqlDB.SetMaxOpenConns(1)
		if err := database.MigrateSchema(db); err != nil {
			_ = sqlDB.Close()
			e2eTemplateErr = err
			return
		}
		if err := sqlDB.Close(); err != nil {
			e2eTemplateErr = err
			return
		}
		e2eTemplatePath = path
	})
	if e2eTemplateErr != nil {
		t.Fatalf("build e2e template db: %v", e2eTemplateErr)
	}
	return e2eTemplatePath
}

func newCommerceBillingE2EService(t *testing.T, generalAvail, imageAvail, videoAvail int64) *e2eEnv {
	t.Helper()
	tplBytes, err := os.ReadFile(getE2ETemplateDBPath(t))
	if err != nil {
		t.Fatalf("read template db: %v", err)
	}
	dbPath := filepath.Join(t.TempDir(), "commerce_billing_e2e.db")
	if err := os.WriteFile(dbPath, tplBytes, 0o600); err != nil {
		t.Fatalf("copy template db: %v", err)
	}
	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatalf("open temp sqlite: %v", err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatalf("sql db: %v", err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })

	t.Setenv("REDIS_URL", "")
	coordinator, err := platform.NewCoordinator("sqlite")
	if err != nil {
		t.Fatalf("new sqlite coordinator: %v", err)
	}

	repo := repository.New(db)
	svc := New(repo, t.TempDir())
	svc.coordinator = coordinator
	svc.platform = platform.New(repo, coordinator, platformHost{svc: svc})
	svc.initCommerceServices()
	t.Cleanup(func() { _ = svc.Close() })

	if err := svc.EnsureDefaultUserGroup(); err != nil {
		t.Fatalf("EnsureDefaultUserGroup: %v", err)
	}
	admin := &model.User{
		ID:       "admin-e2e",
		Username: "admin-e2e",
		Role:     model.UserRoleAdmin,
		Status:   model.UserStatusActive,
	}
	if err := db.Create(admin).Error; err != nil {
		t.Fatalf("create admin: %v", err)
	}
	vipGroup, err := svc.CreateUserGroup(admin, UserGroupRequest{
		Code:             "vip_e2e",
		Name:             "VIP 电商组",
		BadgeLabel:       "VIP",
		BadgeStyle:       "vip",
		RatioBasisPoints: e2eGroupRatioBP,
		PointsPerUSD:     CreditScale,
		PointsPerCNY:     CreditScale,
		AllChannels:      true,
	})
	if err != nil {
		t.Fatalf("CreateUserGroup: %v", err)
	}
	user := &model.User{
		ID:        "user-e2e",
		Username:  "user-e2e",
		Role:      model.UserRoleUser,
		Status:    model.UserStatusActive,
		UserGroup: vipGroup.Code,
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("create user: %v", err)
	}

	if err := db.Create(&model.CreditAccount{
		ID:                         model.PersonalCreditAccountID(user.ID),
		Kind:                       model.CreditAccountPersonal,
		UserID:                     user.ID,
		AvailableMicrocredits:      generalAvail,
		ImageAvailableMicrocredits: imageAvail,
		VideoAvailableMicrocredits: videoAvail,
	}).Error; err != nil {
		t.Fatalf("create credit account: %v", err)
	}

	seedVideoReplicationLogicalModel(t, db)
	if err := db.Model(&model.ChannelModel{}).Where("id = ?", "cm-img").Updates(map[string]any{
		"unit_price_microcredits": e2eBaseImagePrice,
		"price_configured":        true,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-img").Updates(map[string]any{
		"billing_mode":            "fixed_request",
		"unit_price_microcredits": e2eBaseImagePrice,
		"price_configured":        true,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ChannelModel{}).Where("id = ?", "cm-vid").Updates(map[string]any{
		"unit_price_microcredits": e2eBaseVideoPrice,
		"price_configured":        true,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-vid").Updates(map[string]any{
		"billing_mode":            "fixed_request",
		"unit_price_microcredits": e2eBaseVideoPrice,
		"price_configured":        true,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Explicitly disable native toolbox switches to guarantee commerce independence.
	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.EcommerceVideoEnabled = true
	features.ShopWorkflowsEnabled = true
	features.VideoReplicationEnabled = true
	features.ShopClipEnabled = true
	features.CreditsEnabled = true
	features.ImageWorkbenchEnabled = false
	features.VideoWorkbenchEnabled = false
	saveAdmissionFeatures(t, svc, features)

	policy, err := svc.RuntimePolicy()
	if err != nil {
		t.Fatalf("RuntimePolicy: %v", err)
	}
	if policy.Task.ActiveTaskLimit != 5 {
		t.Fatalf("expected default ActiveTaskLimit=5, got %d", policy.Task.ActiveTaskLimit)
	}

	return &e2eEnv{svc: svc, db: db, admin: admin, user: user}
}

func (e *e2eEnv) snapshot(t *testing.T) e2eBalanceSnapshot {
	t.Helper()
	acct, err := e.svc.repo.CreditAccount(e.user.ID)
	if err != nil {
		t.Fatalf("CreditAccount: %v", err)
	}
	var orderCount, ledgerCount int64
	if err := e.db.Model(&model.BillingOrder{}).Where("user_id = ?", e.user.ID).Count(&orderCount).Error; err != nil {
		t.Fatalf("count billing orders: %v", err)
	}
	if err := e.db.Model(&model.CreditLedgerEntry{}).Where("user_id = ?", e.user.ID).Count(&ledgerCount).Error; err != nil {
		t.Fatalf("count ledger entries: %v", err)
	}
	return e2eBalanceSnapshot{
		GeneralAvail: acct.AvailableMicrocredits,
		ImageAvail:   acct.ImageAvailableMicrocredits,
		VideoAvail:   acct.VideoAvailableMicrocredits,
		GeneralRes:   acct.ReservedMicrocredits,
		ImageRes:     acct.ImageReservedMicrocredits,
		VideoRes:     acct.VideoReservedMicrocredits,
		OrderCount:   orderCount,
		LedgerCount:  ledgerCount,
	}
}

func (e *e2eEnv) assertLedgerIdentity(t *testing.T, before e2eBalanceSnapshot, expectedSettled int64) e2eBalanceSnapshot {
	t.Helper()
	after := e.snapshot(t)
	if after.TotalReserved() != 0 {
		t.Fatalf("expected reservedMicrocredits==0 at terminal state, got general=%d image=%d video=%d",
			after.GeneralRes, after.ImageRes, after.VideoRes)
	}
	gotDeducted := before.TotalAvailable() - after.TotalAvailable()
	if gotDeducted != expectedSettled {
		t.Fatalf("ledger identity violated: initial(%d) - final(%d) = %d, want expectedSettled=%d (before=%+v after=%+v)",
			before.TotalAvailable(), after.TotalAvailable(), gotDeducted, expectedSettled, before, after)
	}
	return after
}

func (e *e2eEnv) completeTaskSucceeded(t *testing.T, taskID string, resultJSON string) {
	t.Helper()
	task, err := e.svc.repo.Task(taskID)
	if err != nil {
		t.Fatalf("load task %s: %v", taskID, err)
	}
	if err := e.svc.MarkBillingRunning(task.BillingOrderID); err != nil {
		t.Fatalf("MarkBillingRunning(%s): %v", task.BillingOrderID, err)
	}
	now := time.Now().UTC()
	if err := e.db.Model(&model.Task{}).Where("id = ?", taskID).Updates(map[string]any{
		"status":       model.TaskStatusSucceeded,
		"result_json":  resultJSON,
		"completed_at": now,
		"updated_at":   now,
	}).Error; err != nil {
		t.Fatalf("mark task %s succeeded: %v", taskID, err)
	}
	updated, err := e.svc.repo.Task(taskID)
	if err != nil {
		t.Fatalf("reload task %s: %v", taskID, err)
	}
	if err := e.svc.terminalCoordinator().handleSuccess(updated); err != nil {
		t.Fatalf("handleSuccess(%s): %v", taskID, err)
	}
}

func (e *e2eEnv) failTaskDeterministic(t *testing.T, taskID string, errMsg string) {
	t.Helper()
	task, err := e.svc.repo.Task(taskID)
	if err != nil {
		t.Fatalf("load task %s: %v", taskID, err)
	}
	if err := e.svc.MarkBillingRunning(task.BillingOrderID); err != nil {
		t.Fatalf("MarkBillingRunning(%s): %v", task.BillingOrderID, err)
	}
	expires := time.Now().Add(time.Hour)
	if err := e.db.Model(&model.Task{}).Where("id = ?", taskID).Updates(map[string]any{
		"status":           model.TaskStatusRunning,
		"lease_owner":      "worker-e2e",
		"lease_expires_at": &expires,
		"route_run":        1,
	}).Error; err != nil {
		t.Fatalf("mark task %s running: %v", taskID, err)
	}
	running, err := e.svc.repo.Task(taskID)
	if err != nil {
		t.Fatalf("reload task %s: %v", taskID, err)
	}
	// providerTaskTerminalError expresses an explicit upstream failure terminal state,
	// so billingFailureRequiresReview returns false and reservation refunds cleanly.
	termErr := providerTaskTerminalError{
		TaskID:  "provider-" + taskID,
		Status:  "failed",
		Message: errMsg,
	}
	if handleErr := e.svc.terminalCoordinator().handleExecutionFailure(running, termErr, false, false); handleErr == nil || errors.Is(handleErr, repository.ErrTaskStateConflict) {
		t.Fatalf("unexpected handleExecutionFailure(%s) result: %v", taskID, handleErr)
	}
}

func writeTestPNG(t *testing.T, width, height int, fill color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetRGBA(x, y, fill)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func TestCommerceBillingE2E(t *testing.T) {
	t.Cleanup(func() {
		if e2eTemplateDir != "" {
			_ = os.RemoveAll(e2eTemplateDir)
		}
	})
	t.Run("Scenario1_EcommerceSuitePartialSettlement", func(t *testing.T) {
		// General pool 1_000_000 + Image pool 3_000_000 = 4_000_000 usable for 5-page suite (5 * 800_000 = 4_000_000).
		// Video pool 5_000_000 must never be touched by image billing.
		env := newCommerceBillingE2EService(t, 1_000_000, 3_000_000, 5_000_000)
		publicTask, err := env.svc.CreateTask(env.user.ID, CreateTaskRequest{
			commerceFeature: FeatureEcommerce,
			Type:            "canvas_image", Prompt: "公开应用入口计费校验",
			Input: map[string]any{"mode": "image", "prompt": "公开应用入口计费校验", "config": map[string]any{"channelId": "channel", "model": "image-test", "size": "1024x1024"}},
		})
		if err != nil {
			t.Fatalf("public CreateTask entry: %v", err)
		}
		publicOrder, err := env.svc.repo.BillingOrder(publicTask.BillingOrderID)
		if err != nil {
			t.Fatalf("load public entry BillingOrder: %v", err)
		}
		if publicOrder.AmountMicrocredits != e2eUnitImageCredit {
			t.Fatalf("public entry priced %d microcredits, want %d", publicOrder.AmountMicrocredits, e2eUnitImageCredit)
		}
		publicReserved := env.snapshot(t)
		if publicReserved.ImageRes != e2eUnitImageCredit || publicReserved.GeneralRes != 0 || publicReserved.VideoRes != 0 {
			t.Fatalf("public entry reserved wrong capability pool: %+v", publicReserved)
		}
		env.failTaskDeterministic(t, publicTask.ID, "public entry accounting probe cleanup")
		before := env.snapshot(t)

		const pageCount = 5
		const succeededPages = 3
		unitPrice := e2eUnitImageCredit
		totalReserved := unitPrice * pageCount

		runID := "ecom-run-5p"
		projectID := "ecom-proj-5p"
		// Price through real newBillingOrderWithPriceTier so UserGroup 0.8x multiplier applies.
		intent := ModelRequestIntent{Capability: "image", Operation: "image_to_image", Inputs: map[string]int{"image": 1}, Options: map[string]any{}}
		order, err := env.svc.newBillingOrderWithPriceTier(env.user.ID, runID, "ecommerce:e2e-5p", "channel", "image-test", "image", "ecommerce_agent", 1, tokenBillingEstimate{}, "", intent)
		if err != nil {
			t.Fatalf("price ecommerce order: %v", err)
		}
		if order.AmountMicrocredits != unitPrice {
			t.Fatalf("unit price with UserGroup 0.8x = %d, want %d", order.AmountMicrocredits, unitPrice)
		}
		order.Quantity = pageCount
		order.CostQuantity = pageCount
		order.AmountMicrocredits = totalReserved
		order.ReservedAmountMicrocredits = totalReserved
		order.ChargeLimitSet = true
		order.ChargeLimitMicrocredits = totalReserved

		project := &model.EcommerceProject{ID: projectID, UserID: env.user.ID, Name: "五页套图对账项目", Status: "draft", DraftJSON: "{}", PlanJSON: "{}", Revision: 1}
		run := &model.EcommerceAgentRun{
			ID:               runID,
			UserID:           env.user.ID,
			IdempotencyKey:   "e2e-5p",
			ProjectID:        projectID,
			BillingOrderID:   order.ID,
			Status:           "running",
			Mode:             "live",
			Platform:         "taobao",
			Language:         "zh-CN",
			GenerateType:     200,
			PageCount:        pageCount,
			UnitMicrocredits: unitPrice,
		}
		if err := env.svc.repo.CreateEcommerceAgentRun(run, project, order); err != nil {
			t.Fatalf("CreateEcommerceAgentRun: %v", err)
		}
		if err := env.svc.MarkBillingRunning(order.ID); err != nil {
			t.Fatalf("MarkBillingRunning: %v", err)
		}

		mid := env.snapshot(t)
		if mid.TotalReserved() != totalReserved {
			t.Fatalf("mid reserved = %d, want %d", mid.TotalReserved(), totalReserved)
		}

		// Persist 3 completed pages and 2 failed pages.
		for i := 1; i <= pageCount; i++ {
			status := "completed"
			url := fmt.Sprintf("/api/resources/ecom-page-%d/file", i)
			errText := ""
			if i > succeededPages {
				status = "failed"
				url = ""
				errText = "出图失败，请重试"
			}
			if err := env.svc.repo.SaveEcommerceAgentPage(env.user.ID, &model.EcommerceAgentPage{
				ID:     fmt.Sprintf("ecom-page-row-%d", i),
				RunID:  runID,
				Index:  i,
				Role:   "detail",
				Title:  fmt.Sprintf("第 %d 页", i),
				Status: status,
				URL:    url,
				Error:  errText,
			}); err != nil {
				t.Fatalf("SaveEcommerceAgentPage %d: %v", i, err)
			}
		}

		if _, err := env.svc.repo.FinishEcommerceAgentRun(env.user.ID, runID, "completed", ""); err != nil {
			t.Fatalf("FinishEcommerceAgentRun: %v", err)
		}
		// Duplicate FinishEcommerceAgentRun must be idempotent and never double-settle/double-refund.
		if _, err := env.svc.repo.FinishEcommerceAgentRun(env.user.ID, runID, "completed", ""); err != nil {
			t.Fatalf("duplicate FinishEcommerceAgentRun: %v", err)
		}

		expectedSettled := unitPrice * succeededPages
		expectedRefund := unitPrice * (pageCount - succeededPages)
		after := env.assertLedgerIdentity(t, before, expectedSettled)

		if after.OrderCount-before.OrderCount != 1 {
			t.Fatalf("expected strictly 1 BillingOrder for 5-page suite, got delta=%d", after.OrderCount-before.OrderCount)
		}
		gotOrder, err := env.svc.repo.BillingOrder(order.ID)
		if err != nil {
			t.Fatal(err)
		}
		if gotOrder.Status != model.BillingStatusSettled || gotOrder.Quantity != succeededPages ||
			gotOrder.ActualAmountMicrocredits != expectedSettled || gotOrder.RefundedAmountMicrocredits != expectedRefund {
			t.Fatalf("unexpected settled order: %+v", gotOrder)
		}
		// Image pool (3_000_000) covers all 2_400_000 settled; general (1_000_000) & video (5_000_000) remain intact!
		if after.ImageAvail != 600_000 || after.GeneralAvail != 1_000_000 || after.VideoAvail != 5_000_000 {
			t.Fatalf("unexpected pool split after partial settle: general=%d image=%d video=%d, want (1000000, 600000, 5000000)",
				after.GeneralAvail, after.ImageAvail, after.VideoAvail)
		}
	})

	t.Run("Scenario2_ShopBatchActiveTaskLimitPartialCancel", func(t *testing.T) {
		// Image pool 3_200_000 + General 5_000_000 covers 10 * 800_000 = 8_000_000; Video pool untouched.
		env := newCommerceBillingE2EService(t, 5_000_000, 3_200_000, 4_000_000)
		before := env.snapshot(t)

		created, err := env.svc.CreateShopBatch(env.user.ID, CreateShopBatchRequest{
			Title:          "10张批量生图对账",
			SourceType:     model.ShopBatchSourceCSV,
			ChannelModelID: "cm-img",
			CommonConfig:   ShopBatchCommonConfig{Ratio: "1024x1024"},
			IdempotencyKey: "e2e-batch-10",
			Items:          makeShopBatchItems(10),
		})
		if err != nil {
			t.Fatalf("CreateShopBatch: %v", err)
		}
		if got := env.snapshot(t); got.OrderCount != 0 {
			t.Fatalf("CreateShopBatch must not pre-create BillingOrders, got %d", got.OrderCount)
		}

		// Round 1: budget = min(5-1-0, 3) = 3.
		if d := env.svc.dispatchCommerceBatch(context.Background()); d != 3 {
			det, _ := env.svc.GetShopBatch(env.user.ID, created.Batch.ID)
			t.Fatalf("round 1 dispatched = %d, want 3 (item0=%+v)", d, det.Items[0])
		}
		// Round 2: budget = min(5-1-3, 3) = 1 (headroom=1 reserved below ActiveTaskLimit=5).
		if d := env.svc.dispatchCommerceBatch(context.Background()); d != 1 {
			t.Fatalf("round 2 dispatched = %d, want 1", d)
		}
		// Round 3: budget = 0 while 4 tasks are active.
		if d := env.svc.dispatchCommerceBatch(context.Background()); d != 0 {
			t.Fatalf("round 3 dispatched = %d, want 0 (ActiveTaskLimit=5 headroom)", d)
		}

		detail1, err := env.svc.GetShopBatch(env.user.ID, created.Batch.ID)
		if err != nil {
			t.Fatal(err)
		}
		// Complete first 2 succeeded, next 2 failed (deterministic).
		for i := 0; i < 4; i++ {
			item := detail1.Items[i]
			if item.TaskID == "" {
				t.Fatalf("item %d expected dispatched task_id", i)
			}
			if i < 2 {
				env.completeTaskSucceeded(t, item.TaskID, fmt.Sprintf(`{"mode":"image","images":[{"storageKey":"resource:batch-res-%d"}]}`, i))
			} else {
				env.failTaskDeterministic(t, item.TaskID, "上游内容审核拒绝")
			}
		}

		// Dispatch next 4 items (items 4..7): round 4 -> 3, round 5 -> 1.
		if d := env.svc.dispatchCommerceBatch(context.Background()); d != 3 {
			t.Fatalf("round 4 dispatched = %d, want 3", d)
		}
		if d := env.svc.dispatchCommerceBatch(context.Background()); d != 1 {
			t.Fatalf("round 5 dispatched = %d, want 1", d)
		}
		detail2, err := env.svc.GetShopBatch(env.user.ID, created.Batch.ID)
		if err != nil {
			t.Fatal(err)
		}
		for i := 4; i < 8; i++ {
			item := detail2.Items[i]
			if item.TaskID == "" {
				t.Fatalf("item %d expected dispatched task_id", i)
			}
			env.completeTaskSucceeded(t, item.TaskID, fmt.Sprintf(`{"mode":"image","images":[{"storageKey":"resource:batch-res-%d"}]}`, i))
		}

		// Items 8 & 9 remain pending; cancel batch mid-flight -> 0 tasks, 0 billing orders for them.
		canceledDetail, err := env.svc.CancelShopBatch(context.Background(), env.user.ID, created.Batch.ID)
		if err != nil {
			t.Fatalf("CancelShopBatch: %v", err)
		}
		if canceledDetail.Batch.SucceededCount != 6 || canceledDetail.Batch.FailedCount != 2 || canceledDetail.Batch.CanceledCount != 2 {
			t.Fatalf("batch counts = (ok=%d fail=%d cancel=%d), want (6, 2, 2)",
				canceledDetail.Batch.SucceededCount, canceledDetail.Batch.FailedCount, canceledDetail.Batch.CanceledCount)
		}
		for i := 8; i < 10; i++ {
			it := canceledDetail.Items[i]
			if it.Status != model.EcommerceExecutionStatusCanceled || it.TaskID != "" || it.BillingOrderID != "" {
				t.Fatalf("canceled pending item %d leaked task/order: %+v", i, it)
			}
		}

		// Concurrent dispatch + sync race probe after cancellation must stay strictly 0 dispatched.
		var wg sync.WaitGroup
		for g := 0; g < 4; g++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_ = env.svc.dispatchCommerceBatch(context.Background())
				_, _ = env.svc.GetShopBatch(env.user.ID, created.Batch.ID)
			}()
		}
		wg.Wait()

		expectedSettled := int64(6) * e2eUnitImageCredit
		after := env.assertLedgerIdentity(t, before, expectedSettled)
		if after.OrderCount-before.OrderCount != 8 {
			t.Fatalf("expected 8 BillingOrders (6 settled + 2 refunded, 0 for 2 canceled pending), got %d", after.OrderCount-before.OrderCount)
		}
		var settledCnt, refundedCnt int64
		env.db.Model(&model.BillingOrder{}).Where("user_id = ? AND status = ?", env.user.ID, model.BillingStatusSettled).Count(&settledCnt)
		env.db.Model(&model.BillingOrder{}).Where("user_id = ? AND status = ?", env.user.ID, model.BillingStatusRefunded).Count(&refundedCnt)
		if settledCnt != 6 || refundedCnt != 2 {
			t.Fatalf("order statuses = (settled=%d refunded=%d), want (6, 2)", settledCnt, refundedCnt)
		}
		if after.VideoAvail != before.VideoAvail {
			t.Fatalf("video pool touched by image batch: before=%d after=%d", before.VideoAvail, after.VideoAvail)
		}
	})

	t.Run("Scenario2b_ConcurrentDispatchAndRefundRace", func(t *testing.T) {
		env := newCommerceBillingE2EService(t, 10_000_000, 0, 0)
		before := env.snapshot(t)

		created, err := env.svc.CreateShopBatch(env.user.ID, CreateShopBatchRequest{
			Title:          "并发调度退款竞态测试",
			SourceType:     model.ShopBatchSourceImages,
			ChannelModelID: "cm-img",
			CommonConfig:   ShopBatchCommonConfig{Ratio: "1024x1024"},
			IdempotencyKey: "e2e-batch-race",
			Items:          makeShopBatchItems(6),
		})
		if err != nil {
			t.Fatalf("CreateShopBatch: %v", err)
		}

		// Launch 4 concurrent dispatchers racing for the same pending queue under ActiveTaskLimit=5.
		var wg sync.WaitGroup
		for i := 0; i < 4; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_ = env.svc.dispatchCommerceBatch(context.Background())
			}()
		}
		wg.Wait()

		active, err := env.svc.repo.ActiveTaskCountForUser(env.user.ID)
		if err != nil {
			t.Fatal(err)
		}
		if active == 0 {
			det, _ := env.svc.GetShopBatch(env.user.ID, created.Batch.ID)
			t.Fatalf("concurrent dispatch dispatched 0 tasks (item0=%+v)", det.Items[0])
		}
		if active > 4 {
			t.Fatalf("concurrent dispatch exceeded headroom below ActiveTaskLimit=5: active=%d", active)
		}

		// Dispatch any remaining items while completing active ones in parallel.
		detail, err := env.svc.GetShopBatch(env.user.ID, created.Batch.ID)
		if err != nil {
			t.Fatal(err)
		}
		succeeded := 0
		for _, item := range detail.Items {
			if item.TaskID == "" {
				continue
			}
			taskID := item.TaskID
			isSuccess := succeeded < 2
			if isSuccess {
				succeeded++
			}
			wg.Add(1)
			go func(tid string, ok bool) {
				defer wg.Done()
				if ok {
					env.completeTaskSucceeded(t, tid, `{"mode":"image","images":[{"storageKey":"resource:race-ok"}]}`)
				} else {
					env.failTaskDeterministic(t, tid, "并发失败退款测试")
				}
			}(taskID, isSuccess)
		}
		wg.Wait()

		// Cancel any still-pending items.
		if _, err := env.svc.CancelShopBatch(context.Background(), env.user.ID, created.Batch.ID); err != nil {
			t.Fatalf("CancelShopBatch: %v", err)
		}
		env.assertLedgerIdentity(t, before, int64(succeeded)*e2eUnitImageCredit)
	})

	t.Run("Scenario3_ShopDetailSinglePageRedraw", func(t *testing.T) {
		env := newCommerceBillingE2EService(t, 2_000_000, 1_500_000, 1_000_000)
		before := env.snapshot(t)

		plan, err := env.svc.PlanShopDetail(env.user.ID, ShopDetailPlanRequest{
			ProductName:    "便携式保温杯",
			Category:       "家居",
			Platform:       "taobao",
			Language:       "zh-CN",
			PageCount:      5,
			ChannelModelID: "cm-img",
			Ratio:          "1024x1024",
		})
		if err != nil {
			t.Fatalf("PlanShopDetail: %v", err)
		}
		regen, err := env.svc.RegenerateShopDetailPage(env.user.ID, plan.Pages[2].ID, ShopDetailRegenerateRequest{
			ProjectID:      plan.Project.ID,
			Prompt:         "重绘第三屏杯口细节",
			Copy:           "316不锈钢内胆",
			KeepLayout:     true,
			IdempotencyKey: "e2e-detail-regen-1",
		})
		if err != nil {
			t.Fatalf("RegenerateShopDetailPage: %v", err)
		}
		if regen.UnitMicrocredits != e2eUnitImageCredit {
			t.Fatalf("regen unit price = %d, want %d (with 0.8x UserGroup)", regen.UnitMicrocredits, e2eUnitImageCredit)
		}
		if d := env.svc.dispatchCommerceBatch(context.Background()); d != 1 {
			t.Fatalf("dispatched = %d, want 1", d)
		}

		var tasks []model.Task
		if err := env.db.Where("user_id = ? AND project_id = ?", env.user.ID, plan.Project.ID).Find(&tasks).Error; err != nil {
			t.Fatal(err)
		}
		if len(tasks) != 1 {
			t.Fatalf("expected strictly 1 task for single-page redraw, got %d", len(tasks))
		}
		env.completeTaskSucceeded(t, tasks[0].ID, `{"mode":"image","images":[{"storageKey":"resource:detail-p3"}]}`)

		after := env.assertLedgerIdentity(t, before, e2eUnitImageCredit)
		if after.OrderCount-before.OrderCount != 1 {
			t.Fatalf("expected strictly 1 BillingOrder, got %d", after.OrderCount-before.OrderCount)
		}
		// Must draw from image pool first; general & video pools remain untouched.
		if after.ImageAvail != before.ImageAvail-e2eUnitImageCredit || after.GeneralAvail != before.GeneralAvail || after.VideoAvail != before.VideoAvail {
			t.Fatalf("pool isolation violated: before=%+v after=%+v", before, after)
		}
	})

	t.Run("Scenario4_VideoReplicationAnalysisLeaseAndSegments", func(t *testing.T) {
		const analysisFee = int64(350_000)
		// General 2_400_000 + Video pool 4_000_000 = 6_400_000 (covers 4 * 1_600_000); Image pool 9_000_000 must NEVER be touched by video.
		env := newCommerceBillingE2EService(t, 2_400_000, 9_000_000, 4_000_000)

		if _, err := env.svc.AdminUpdateVideoAgentSettings(env.admin, VideoAgentSettings{
			AnalysisFeeMicrocredits: analysisFee,
			DefaultVideoModelID:     "lm-video-commerce",
			MaxDurationSec:          120,
			MaxSegments:             15,
			ComparisonLayout:        "side_by_side",
		}); err != nil {
			t.Fatalf("AdminUpdateVideoAgentSettings: %v", err)
		}

		proj, err := env.svc.CreateVideoReplicationProject(env.user.ID, CreateVideoReplicationProjectRequest{
			Title:            "爆款视频复刻计费对账",
			SourceResourceID: videoTestResource(t, env.svc, env.user.ID, 20),
			SourceDurationMs: 20_000,
			SourceSizeBytes:  5 << 20,
		})
		if err != nil {
			t.Fatalf("CreateVideoReplicationProject: %v", err)
		}

		// Part 4a: Analysis lease expires (simulating crash/restart) -> BootstrapCommerceRuntime refunds 100%.
		beforeAnalysis := env.snapshot(t)
		// Fill videoAnalysisSem so the spawned goroutine pauses in queued state until we simulate lease expiry.
		semCap := cap(env.svc.commerce.videoAnalysisSem)
		releases := make([]func(), 0, semCap)
		for i := 0; i < semCap; i++ {
			rel, semErr := env.svc.acquireVideoAnalysisSlot(context.Background())
			if semErr != nil {
				t.Fatal(semErr)
			}
			releases = append(releases, rel)
		}
		analysis, err := env.svc.StartVideoReplicationAnalysis(context.Background(), env.user.ID, proj.ID, StartVideoReplicationAnalysisRequest{
			ModelID: "lm-video-commerce",
		})
		if err != nil {
			for _, rel := range releases {
				rel()
			}
			t.Fatalf("StartVideoReplicationAnalysis: %v", err)
		}
		midAnalysis := env.snapshot(t)
		if midAnalysis.TotalReserved() != analysisFee || midAnalysis.VideoRes != analysisFee {
			t.Fatalf("expected analysis fee reserved in video pool (%d), got %+v", analysisFee, midAnalysis)
		}

		// Backdate lease to simulate worker crash prior to restart.
		past := time.Now().Add(-2 * time.Minute)
		if err := env.db.Model(&model.VideoReplicationAnalysis{}).Where("id = ?", analysis.ID).Updates(map[string]any{
			"status":           model.VideoReplicationStatusRunning,
			"lease_expires_at": &past,
		}).Error; err != nil {
			t.Fatal(err)
		}
		env.svc.commerce.tempDir = t.TempDir()
		if err := env.svc.BootstrapCommerceRuntime(context.Background()); err != nil {
			t.Fatalf("BootstrapCommerceRuntime: %v", err)
		}
		// Release semaphore and wait for paused goroutine to exit cleanly via tracked wg.
		for _, rel := range releases {
			rel()
		}
		drainDeadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(drainDeadline) {
			env.svc.commerce.mu.Lock()
			busy := len(env.svc.commerce.activeCancels)
			env.svc.commerce.mu.Unlock()
			if busy == 0 {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}

		afterAnalysis := env.assertLedgerIdentity(t, beforeAnalysis, 0)
		var recovered model.VideoReplicationAnalysis
		if err := env.db.First(&recovered, "id = ?", analysis.ID).Error; err != nil {
			t.Fatal(err)
		}
		if recovered.Status != model.VideoReplicationStatusFailed {
			t.Fatalf("recovered analysis status = %s, want failed", recovered.Status)
		}
		var analysisOrder model.BillingOrder
		if err := env.db.First(&analysisOrder, "id = ?", analysis.BillingOrderID).Error; err != nil {
			t.Fatal(err)
		}
		if analysisOrder.Status != model.BillingStatusRefunded {
			t.Fatalf("analysis billing order status = %s, want refunded", analysisOrder.Status)
		}
		if afterAnalysis.VideoAvail != beforeAnalysis.VideoAvail || afterAnalysis.ImageAvail != beforeAnalysis.ImageAvail {
			t.Fatalf("analysis refund pool mismatch: before=%+v after=%+v", beforeAnalysis, afterAnalysis)
		}

		// Part 4b: 4-segment replication run -> 3 succeed, 1 fails -> charge 3, refund 1.
		beforeRun := env.snapshot(t)
		runDetail, err := env.svc.CreateVideoReplicationRun(env.user.ID, proj.ID, CreateVideoReplicationRunRequest{
			VideoModelID:   "lm-video-commerce",
			IdempotencyKey: "e2e-vr-run-4",
			Segments:       makeVRSegments(4),
		})
		if err != nil {
			t.Fatalf("CreateVideoReplicationRun: %v", err)
		}
		if runDetail.Quote == nil || runDetail.Quote.UnitMicrocredits != e2eUnitVideoCredit || runDetail.Quote.TotalMicrocredits != 4*e2eUnitVideoCredit {
			t.Fatalf("unexpected run quote: %+v", runDetail.Quote)
		}
		// Dispatch respects ActiveTaskLimit=5 headroom: round 1 -> 3, round 2 -> 1.
		if d := env.svc.dispatchCommerceBatch(context.Background()); d != 3 {
			det, _ := env.svc.GetVideoReplicationRun(env.user.ID, runDetail.Run.ID)
			t.Fatalf("vr round 1 dispatched = %d, want 3 (seg0=%+v)", d, det.Segments[0])
		}
		if d := env.svc.dispatchCommerceBatch(context.Background()); d != 1 {
			t.Fatalf("vr round 2 dispatched = %d, want 1", d)
		}
		runAfterDispatch, err := env.svc.GetVideoReplicationRun(env.user.ID, runDetail.Run.ID)
		if err != nil {
			t.Fatal(err)
		}
		for i, seg := range runAfterDispatch.Segments {
			if seg.TaskID == "" {
				t.Fatalf("segment %d missing task_id", i)
			}
			if i < 3 {
				env.completeTaskSucceeded(t, seg.TaskID, fmt.Sprintf(`{"mode":"video","video":{"storageKey":"resource:vr-seg-%d"}}`, i))
			} else {
				env.failTaskDeterministic(t, seg.TaskID, "上游视频生成内容审核失败")
			}
		}

		finalRun, err := env.svc.GetVideoReplicationRun(env.user.ID, runDetail.Run.ID)
		if err != nil {
			t.Fatal(err)
		}
		if finalRun.Run.SucceededCount != 3 || finalRun.Run.FailedCount != 1 {
			t.Fatalf("vr counts = (ok=%d fail=%d), want (3, 1)", finalRun.Run.SucceededCount, finalRun.Run.FailedCount)
		}

		expectedRunSettled := int64(3) * e2eUnitVideoCredit
		afterRun := env.assertLedgerIdentity(t, beforeRun, expectedRunSettled)
		if afterRun.OrderCount-beforeRun.OrderCount != 4 {
			t.Fatalf("expected 4 segment BillingOrders, got %d", afterRun.OrderCount-beforeRun.OrderCount)
		}
		// Video pool had 4_000_000; settling 4_800_000 drains video pool to 0 and spills 800_000 to general pool.
		// Image pool (9_000_000) MUST remain 100% untouched.
		if afterRun.VideoAvail != 0 || afterRun.GeneralAvail != 1_600_000 || afterRun.ImageAvail != 9_000_000 {
			t.Fatalf("unexpected pool split after video run: general=%d image=%d video=%d, want (1600000, 9000000, 0)",
				afterRun.GeneralAvail, afterRun.ImageAvail, afterRun.VideoAvail)
		}
	})

	t.Run("Scenario5_UpstreamUncertainNoRetryAndAdminResolve", func(t *testing.T) {
		createImageTask := func(t *testing.T, env *e2eEnv, tag string) *model.Task {
			t.Helper()
			task, err := env.svc.CreateTask(env.user.ID, CreateTaskRequest{
				commerceFeature: FeatureEcommerce,
				Type:            "canvas_image",
				Prompt:          "524 uncertain 测试 " + tag,
				Input: map[string]any{
					"mode":   "image",
					"prompt": "524 uncertain 测试 " + tag,
					"config": map[string]any{"channelId": "channel", "model": "image-test", "size": "1024x1024"},
				},
			})
			if err != nil {
				t.Fatalf("CreateTask(%s): %v", tag, err)
			}
			if err := env.svc.MarkBillingRunning(task.BillingOrderID); err != nil {
				t.Fatalf("MarkBillingRunning: %v", err)
			}
			expires := time.Now().Add(time.Hour)
			if err := env.db.Model(&model.Task{}).Where("id = ?", task.ID).Updates(map[string]any{
				"status":           model.TaskStatusRunning,
				"lease_owner":      "worker-e2e",
				"lease_expires_at": &expires,
				"route_run":        1,
			}).Error; err != nil {
				t.Fatalf("mark task running: %v", err)
			}
			running, err := env.svc.repo.Task(task.ID)
			if err != nil {
				t.Fatalf("reload running task: %v", err)
			}
			return running
		}

		t.Run("5a_HTTP524_ResolveSettle", func(t *testing.T) {
			env := newCommerceBillingE2EService(t, 2_000_000, 1_000_000, 0)
			before := env.snapshot(t)
			task := createImageTask(t, env, "524-settle")

			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(524)
				_, _ = w.Write([]byte("upstream timeout 524"))
			}))
			defer upstream.Close()
			resp, err := http.Get(upstream.URL)
			if err != nil {
				t.Fatalf("call real HTTP 524 upstream: %v", err)
			}
			body, readErr := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if readErr != nil || resp.StatusCode != 524 {
				t.Fatalf("upstream response status=%d readErr=%v", resp.StatusCode, readErr)
			}
			err524 := providerHTTPError{StatusCode: resp.StatusCode, Status: resp.Status, Body: string(body)}
			if err := env.svc.terminalCoordinator().handleExecutionFailure(task, err524, false, false); err == nil || errors.Is(err, repository.ErrTaskStateConflict) {
				t.Fatalf("unexpected handleExecutionFailure(524) result: %v", err)
			}

			order, err := env.svc.repo.BillingOrder(task.BillingOrderID)
			if err != nil {
				t.Fatal(err)
			}
			if order.Status != model.BillingStatusUncertain {
				t.Fatalf("order status = %s, want uncertain", order.Status)
			}
			mid := env.snapshot(t)
			if mid.TotalReserved() != e2eUnitImageCredit {
				t.Fatalf("uncertain order must retain reservation (%d), got %d", e2eUnitImageCredit, mid.TotalReserved())
			}

			// Retry must be blocked and create zero new billing orders (no double charge!).
			if _, err := env.svc.RetryTask(env.user.ID, task.ID); err == nil {
				t.Fatal("expected RetryTask to reject uncertain billing order")
			}
			if afterRetry := env.snapshot(t); afterRetry.OrderCount != mid.OrderCount {
				t.Fatalf("blocked retry leaked extra BillingOrder: before=%d after=%d", mid.OrderCount, afterRetry.OrderCount)
			}

			// Non-admin resolve must fail with 403.
			_, err = env.svc.ResolveBillingOrder(env.user, order.ID, ResolveBillingRequest{Action: "settle", Note: "越权尝试"})
			assertAppErrorStatus(t, err, http.StatusForbidden)

			// Admin settles the uncertain order -> terminal closed.
			resolved, err := env.svc.ResolveBillingOrder(env.admin, order.ID, ResolveBillingRequest{Action: "settle", Note: "核对上游日志确认已出图"})
			if err != nil {
				t.Fatalf("ResolveBillingOrder(settle): %v", err)
			}
			if resolved.Status != model.BillingStatusSettled || resolved.ResolvedBy != env.admin.ID {
				t.Fatalf("resolved order = %+v", resolved)
			}
			env.assertLedgerIdentity(t, before, e2eUnitImageCredit)

			// Second resolve attempt must fail (terminal state closed).
			if _, err := env.svc.ResolveBillingOrder(env.admin, order.ID, ResolveBillingRequest{Action: "refund", Note: "重复操作"}); err == nil {
				t.Fatal("expected second ResolveBillingOrder on settled order to fail")
			}
		})

		t.Run("5b_HTTP504_ResolveSettle", func(t *testing.T) {
			env := newCommerceBillingE2EService(t, 2_000_000, 1_000_000, 0)
			task := createImageTask(t, env, "504-settle")
			err504 := providerHTTPError{StatusCode: http.StatusGatewayTimeout, Status: "504 Gateway Timeout", Body: "upstream timeout 504"}
			if err := env.svc.terminalCoordinator().handleExecutionFailure(task, err504, false, false); err == nil || errors.Is(err, repository.ErrTaskStateConflict) {
				t.Fatalf("unexpected handleExecutionFailure(504) result: %v", err)
			}
			order, err := env.svc.repo.BillingOrder(task.BillingOrderID)
			if err != nil {
				t.Fatal(err)
			}
			if order.Status != model.BillingStatusUncertain {
				t.Fatalf("HTTP 504 order status = %s, want uncertain", order.Status)
			}
			resolved, err := env.svc.ResolveBillingOrder(env.admin, order.ID, ResolveBillingRequest{Action: "settle", Note: "HTTP 504 人工核实已完成"})
			if err != nil || resolved.Status != model.BillingStatusSettled {
				t.Fatalf("ResolveBillingOrder(504 settle): order=%+v err=%v", resolved, err)
			}
		})

		t.Run("5c_ConnectionReset_ResolveRefund", func(t *testing.T) {
			env := newCommerceBillingE2EService(t, 2_000_000, 1_000_000, 0)
			before := env.snapshot(t)
			task := createImageTask(t, env, "conn-reset-refund")

			connErr := errors.New("Post upstream: read tcp 10.0.0.1:443: connection reset by peer")
			if err := env.svc.terminalCoordinator().handleExecutionFailure(task, connErr, false, false); err == nil || errors.Is(err, repository.ErrTaskStateConflict) {
				t.Fatalf("unexpected handleExecutionFailure(connReset) result: %v", err)
			}

			order, err := env.svc.repo.BillingOrder(task.BillingOrderID)
			if err != nil {
				t.Fatal(err)
			}
			if order.Status != model.BillingStatusUncertain {
				t.Fatalf("order status = %s, want uncertain", order.Status)
			}
			if _, err := env.svc.RetryTask(env.user.ID, task.ID); err == nil {
				t.Fatal("expected RetryTask to reject uncertain billing order")
			}
			if env.snapshot(t).OrderCount != before.OrderCount+1 {
				t.Fatalf("retry must not create second BillingOrder")
			}

			resolved, err := env.svc.ResolveBillingOrder(env.admin, order.ID, ResolveBillingRequest{Action: "refund", Note: "上游无计费记录，人工退回"})
			if err != nil {
				t.Fatalf("ResolveBillingOrder(refund): %v", err)
			}
			if resolved.Status != model.BillingStatusRefunded || resolved.ResolvedBy != env.admin.ID {
				t.Fatalf("resolved order = %+v", resolved)
			}
			env.assertLedgerIdentity(t, before, 0)

			// Second resolve attempt must fail (terminal state closed).
			if _, err := env.svc.ResolveBillingOrder(env.admin, order.ID, ResolveBillingRequest{Action: "settle", Note: "重复操作"}); err == nil {
				t.Fatal("expected second ResolveBillingOrder on refunded order to fail")
			}
		})
	})

	t.Run("Scenario6_ZeroCreditLocalActions", func(t *testing.T) {
		env := newCommerceBillingE2EService(t, 2_000_000, 1_000_000, 1_000_000)

		// Prepare local fixtures before taking the billing snapshot.
		pngA := writeTestPNG(t, 400, 200, color.RGBA{220, 60, 60, 255})
		pngB := writeTestPNG(t, 400, 200, color.RGBA{60, 180, 90, 255})
		resA, err := env.svc.UploadResourceFile(env.user.ID, "detail-a.png", int64(len(pngA)), "image", 400, 200, 0, bytes.NewReader(pngA))
		if err != nil {
			t.Fatalf("upload detail-a.png: %v", err)
		}
		resB, err := env.svc.UploadResourceFile(env.user.ID, "detail-b.png", int64(len(pngB)), "image", 400, 200, 0, bytes.NewReader(pngB))
		if err != nil {
			t.Fatalf("upload detail-b.png: %v", err)
		}
		wav := minimalWavBytes()
		clipRes, err := env.svc.UploadResourceFile(env.user.ID, "clip-src.mp4", int64(len(wav)), "video", 0, 0, 5000, bytes.NewReader(wav))
		if err != nil {
			t.Fatalf("upload clip-src.mp4: %v", err)
		}

		// Seed 1 pose item and 1 garment item on disk + DB for UsePoseLibraryItems.
		seedLibraryItem := func(id, lib, name string, data []byte) {
			t.Helper()
			relFile := filepath.Join(id, "image.png")
			fullPath := filepath.Join(env.svc.dataDir, "pose-library", relFile)
			if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(fullPath, data, 0o600); err != nil {
				t.Fatal(err)
			}
			sum := sha256.Sum256(data)
			if err := env.db.Create(&model.PoseLibraryItem{
				ID:          id,
				Library:     lib,
				SourceKey:   "e2e-seed",
				ExternalKey: id,
				GroupKey:    "grp-" + id,
				System:      "电商常用",
				Category:    "基础",
				Name:        name,
				Angle:       "front",
				Enabled:     true,
				Status:      model.PoseLibraryStatusReady,
				ImageFile:   filepath.ToSlash(relFile),
				ImageMime:   "image/png",
				ImageSHA256: hex.EncodeToString(sum[:]),
				ImageBytes:  int64(len(data)),
				Width:       400,
				Height:      200,
			}).Error; err != nil {
				t.Fatalf("seed PoseLibraryItem %s: %v", id, err)
			}
		}
		seedLibraryItem("pose-e2e-1", PoseLibraryKindPose, "正面站姿", pngA)
		seedLibraryItem("garment-e2e-1", PoseLibraryKindGarment, "白色针织衫", pngB)

		before := env.snapshot(t)

		// 1. Long image stitch (0 credits).
		var stitched bytes.Buffer
		if _, _, w, h, err := env.svc.ExportDetailLongImage(context.Background(), env.user.ID, ShopDetailLongImageRequest{
			ResourceIDs: []string{resA.ID, resB.ID},
			Width:       750,
			Format:      "png",
		}, &stitched); err != nil || w != 750 || h != 750 || stitched.Len() == 0 {
			t.Fatalf("ExportDetailLongImage failed: w=%d h=%d bytes=%d err=%v", w, h, stitched.Len(), err)
		}

		// 2. Side-by-side comparison render (0 credits; uses ffmpeg when present).
		if ffmpegBin, lookErr := exec.LookPath("ffmpeg"); lookErr == nil {
			tmp := t.TempDir()
			left := filepath.Join(tmp, "left.mp4")
			right := filepath.Join(tmp, "right.mp4")
			comp := filepath.Join(tmp, "compare.mp4")
			for _, spec := range []struct {
				path  string
				color string
			}{
				{left, "red"},
				{right, "blue"},
			} {
				cmd := exec.Command(ffmpegBin, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c="+spec.color+":s=160x284:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", spec.path)
				if out, cmdErr := cmd.CombinedOutput(); cmdErr != nil {
					t.Fatalf("generate fixture mp4 %s: %s %v", spec.path, out, cmdErr)
				}
			}
			if err := videocompare.RenderComparison(context.Background(), ffmpegBin, videocompare.CompareOptions{
				LeftPath:   left,
				RightPath:  right,
				OutputPath: comp,
				Layout:     videocompare.LayoutSideBySide,
			}); err != nil {
				t.Fatalf("RenderComparison failed: %v", err)
			}
			if info, statErr := os.Stat(comp); statErr != nil || info.Size() == 0 {
				t.Fatalf("expected non-empty comparison video: stat=%v err=%v", info, statErr)
			}
		} else {
			t.Log("ffmpeg not available; skipped videocompare.RenderComparison invocation")
		}

		// 3. Douyin package render enqueue + cancel (0 credits).
		clipProj, err := env.svc.CreateShopClipProject(env.user.ID, ShopClipProjectInput{
			Title: "抖音包装零积分测试",
			Resources: []ShopClipResourceInput{
				{ResourceID: clipRes.ID, Kind: "video", DurationMs: 5000},
			},
		})
		if err != nil {
			t.Fatalf("CreateShopClipProject: %v", err)
		}
		aiCompliance := true
		attempt, err := env.svc.RenderShopClip(env.user.ID, clipProj.Project.ID, ShopClipRenderConfig{
			AspectMode:          "blur_bg",
			AIComplianceEnabled: &aiCompliance,
		})
		if err != nil {
			t.Fatalf("RenderShopClip: %v", err)
		}
		claimed, err := env.svc.repo.ClaimNextQueuedShopClipAttempt("worker-clip-e2e", time.Now().UTC().Add(shopClipLeaseDuration))
		if err != nil || claimed == nil || claimed.ID != attempt.ID {
			t.Fatalf("claim ShopClip attempt: claimed=%+v err=%v", claimed, err)
		}
		if transitioned, err := env.svc.repo.FinishShopClipAttempt(attempt.ID, "worker-clip-e2e", model.ShopClipAttemptStatusSucceeded, "clip-output-e2e", "", "", time.Now().UTC()); err != nil || !transitioned {
			t.Fatalf("finish ShopClip attempt: transitioned=%v err=%v", transitioned, err)
		}
		completedClip, err := env.svc.GetShopClipProject(env.user.ID, clipProj.Project.ID)
		if err != nil || completedClip.Project.Status != "completed" || completedClip.Project.OutputResourceID != "clip-output-e2e" {
			t.Fatalf("ShopClip completion state=%+v err=%v", completedClip, err)
		}
		if afterClip := env.snapshot(t); afterClip.OrderCount != before.OrderCount {
			t.Fatalf("ShopClip state machine created BillingOrders: before=%d after=%d", before.OrderCount, afterClip.OrderCount)
		}

		// 4. Workflow template clone (0 credits).
		cloned, err := env.svc.CloneShopWorkflow(env.user, "image-skincare-stone")
		if err != nil || cloned.CanvasProjectID == "" {
			t.Fatalf("CloneShopWorkflow failed: %+v err=%v", cloned, err)
		}

		// 5. Pose & garment library use (0 credits).
		used, err := env.svc.UsePoseLibraryItems(env.user, []string{"pose-e2e-1", "garment-e2e-1"})
		if err != nil || len(used) != 2 {
			t.Fatalf("UsePoseLibraryItems failed: len=%d err=%v", len(used), err)
		}

		after := env.assertLedgerIdentity(t, before, 0)
		if after.OrderCount != before.OrderCount {
			t.Fatalf("0-credit local actions created BillingOrders: before=%d after=%d", before.OrderCount, after.OrderCount)
		}
		if after.LedgerCount != before.LedgerCount {
			t.Fatalf("0-credit local actions created CreditLedgerEntries: before=%d after=%d", before.LedgerCount, after.LedgerCount)
		}
	})
}

func seedVideoReplicationLogicalModel(t *testing.T, db *gorm.DB) {
	t.Helper()
	// Seed channel, channel models, price tiers, and logical video model for commerce routing.
	if err := db.Create(&model.ModelChannel{
		ID:        "channel",
		Scope:     model.ChannelScopeSystem,
		Enabled:   true,
		Name:      "Commerce E2E Channel",
		BaseURL:   "https://example.invalid/v1",
		APIKey:    "test-only-placeholder",
		APIFormat: "openai",
	}).Error; err != nil {
		t.Fatalf("create channel: %v", err)
	}
	seedCommerceAdmissionModels(t, db)
	// Seed logical model + active revision + route so VideoReplication routes with real pricing.
	now := time.Now().UTC()
	videoProfile := DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceVolcengineArkVideo), "doubao-seedance-2-5")
	videoSpec, err := CapabilitySpecFromModelCapabilityConfig(videoProfile, "video")
	if err != nil {
		t.Fatalf("CapabilitySpecFromModelCapabilityConfig: %v", err)
	}
	videoSpecJSON, err := json.Marshal(videoSpec)
	if err != nil {
		t.Fatalf("marshal video spec: %v", err)
	}
	lm := &model.LogicalModel{
		ID:               "lm-video-commerce",
		Code:             "commerce-video-v1",
		Name:             "电商复刻视频模型",
		Capability:       "video",
		PricePolicy:      "channel",
		Enabled:          true,
		ActiveRevisionID: "lmr-video-commerce-1",
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	lmr := &model.LogicalModelRevision{
		ID:                 "lmr-video-commerce-1",
		LogicalModelID:     lm.ID,
		Version:            1,
		CapabilitySpecJSON: string(videoSpecJSON),
		DefaultOptionsJSON: `{"vquality":"480p","size":"16:9","videoSeconds":5}`,
		CreatedAt:          now,
	}
	route := &model.LogicalModelRoute{
		ID:                     "route-video-commerce-1",
		LogicalModelRevisionID: lmr.ID,
		ChannelModelID:         "cm-vid",
		Priority:               1,
		Weight:                 100,
		Enabled:                true,
		CreatedAt:              now,
		UpdatedAt:              now,
	}
	for _, row := range []any{lm, lmr, route} {
		if err := db.Create(row).Error; err != nil {
			t.Fatalf("seed logical model row: %v", err)
		}
	}
}
