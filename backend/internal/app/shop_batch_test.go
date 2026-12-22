package app

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func setupShopBatchTestService(t *testing.T) (*Service, *gorm.DB) {
	t.Helper()
	s, db, _, _ := ecommerceCreationTestService(t)
	if err := db.AutoMigrate(
		&model.ShopBatchJob{},
		&model.ShopBatchItem{},
		&model.EcommerceExecution{},
		&model.VideoReplicationSegment{},
		&model.CreditAccount{},
		&model.CreditLedgerEntry{},
		&model.BillingOrder{},
		&model.ChannelModelPriceTier{},
		&model.UserGroup{},
		&model.Resource{},
	); err != nil {
		t.Fatal(err)
	}
	seedCommerceAdmissionModels(t, db)
	s.initCommerceServices()

	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.ShopWorkflowsEnabled = true
	features.ImageWorkbenchEnabled = false
	features.CreditsEnabled = false
	saveAdmissionFeatures(t, s, features)
	return s, db
}

func makeShopBatchItems(count int) []ShopBatchItemInput {
	items := make([]ShopBatchItemInput, count)
	for i := 0; i < count; i++ {
		items[i] = ShopBatchItemInput{
			RowIndex:    i + 1,
			SkuID:       fmt.Sprintf("SKU-%03d", i+1),
			ProductName: fmt.Sprintf("商品 %d", i+1),
			Prompt:      fmt.Sprintf("电商白底主图 %d", i+1),
		}
	}
	return items
}

func TestShopBatchCreateLimit50AndMax2Concurrent(t *testing.T) {
	s, db := setupShopBatchTestService(t)

	// 1. 51 items -> 400
	_, err := s.CreateShopBatch("user", CreateShopBatchRequest{
		Title:          "超限批次",
		SourceType:     model.ShopBatchSourceCSV,
		ChannelModelID: "cm-img",
		Items:          makeShopBatchItems(51),
	})
	var appErr *AppError
	if !errors.As(err, &appErr) || appErr.Status != http.StatusBadRequest {
		t.Fatalf("51 items error = %v, want 400", err)
	}

	// 2. 0 items -> 400
	_, err = s.CreateShopBatch("user", CreateShopBatchRequest{
		Title:          "空批次",
		SourceType:     model.ShopBatchSourceImages,
		ChannelModelID: "cm-img",
		Items:          nil,
	})
	if !errors.As(err, &appErr) || appErr.Status != http.StatusBadRequest {
		t.Fatalf("0 items error = %v, want 400", err)
	}

	// 3. Invalid sourceType -> 400
	_, err = s.CreateShopBatch("user", CreateShopBatchRequest{
		Title:          "非法来源",
		SourceType:     "pdf",
		ChannelModelID: "cm-img",
		Items:          makeShopBatchItems(1),
	})
	if !errors.As(err, &appErr) || appErr.Status != http.StatusBadRequest {
		t.Fatalf("invalid sourceType error = %v, want 400", err)
	}

	// 4. First batch (empty idempotencyKey -> auto UUID generated)
	res1, err := s.CreateShopBatch("user", CreateShopBatchRequest{
		Title:          "批次 1",
		SourceType:     model.ShopBatchSourceImages,
		ChannelModelID: "cm-img",
		Items:          makeShopBatchItems(50),
	})
	if err != nil {
		t.Fatalf("batch 1 CreateShopBatch() error = %v", err)
	}
	if res1.Batch.IdempotencyKey == "" || res1.Batch.Status != model.ShopBatchStatusRunning || len(res1.Items) != 50 {
		t.Fatalf("unexpected batch 1 result: batch=%+v items=%d", res1.Batch, len(res1.Items))
	}
	// Verify non-blocking wake signal was pushed to dispatchWakeCh.
	select {
	case <-s.commerce.dispatchWakeCh:
	default:
		t.Fatal("expected dispatchWakeCh signal after CreateShopBatch")
	}

	// 5. Second batch (explicit idempotencyKey)
	res2, err := s.CreateShopBatch("user", CreateShopBatchRequest{
		Title:          "批次 2",
		SourceType:     model.ShopBatchSourceXLSX,
		ChannelModelID: "cm-img",
		IdempotencyKey: "batch-idem-2",
		Items:          makeShopBatchItems(2),
	})
	if err != nil {
		t.Fatalf("batch 2 CreateShopBatch() error = %v", err)
	}

	// 6. Idempotent retry of batch 2 must return existing batch (not 429) even with 2 running batches.
	res2Dup, err := s.CreateShopBatch("user", CreateShopBatchRequest{
		Title:          "批次 2 重复提交",
		SourceType:     model.ShopBatchSourceXLSX,
		ChannelModelID: "cm-img",
		IdempotencyKey: "batch-idem-2",
		Items:          makeShopBatchItems(2),
	})
	if err != nil {
		t.Fatalf("idempotent retry error = %v, want existing batch", err)
	}
	if res2Dup.Batch.ID != res2.Batch.ID {
		t.Fatalf("idempotent batch id = %s, want %s", res2Dup.Batch.ID, res2.Batch.ID)
	}

	// 7. Third concurrent batch -> 429 RateLimited
	_, err = s.CreateShopBatch("user", CreateShopBatchRequest{
		Title:          "批次 3",
		SourceType:     model.ShopBatchSourceCSV,
		ChannelModelID: "cm-img",
		Items:          makeShopBatchItems(1),
	})
	if !errors.As(err, &appErr) || appErr.Status != http.StatusTooManyRequests {
		t.Fatalf("3rd concurrent batch error = %v, want 429", err)
	}

	// 8. Insufficient credits check -> 402 INSUFFICIENT_CREDITS
	// Finish batch 2 first so we hit the credits gate instead of 429.
	if err := db.Model(&model.ShopBatchItem{}).Where("batch_id = ?", res2.Batch.ID).Update("status", model.EcommerceExecutionStatusSucceeded).Error; err != nil {
		t.Fatal(err)
	}
	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.ShopWorkflowsEnabled = true
	features.CreditsEnabled = true
	saveAdmissionFeatures(t, s, features)
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-img").Update("unit_price_microcredits", 1_000_000).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Save(&model.CreditAccount{
		ID:                    model.PersonalCreditAccountID("user"),
		Kind:                  model.CreditAccountPersonal,
		UserID:                "user",
		AvailableMicrocredits: 500_000,
	}).Error; err != nil {
		t.Fatal(err)
	}
	_, err = s.CreateShopBatch("user", CreateShopBatchRequest{
		Title:          "积分不足批次",
		SourceType:     model.ShopBatchSourceImages,
		ChannelModelID: "cm-img",
		Items:          makeShopBatchItems(1),
	})
	if !errors.As(err, &appErr) || appErr.Status != http.StatusPaymentRequired || string(appErr.Reason) != "INSUFFICIENT_CREDITS" {
		t.Fatalf("insufficient credits error = %+v, want 402 INSUFFICIENT_CREDITS", err)
	}
}

func TestShopBatchPartialFailAndRetryFailed(t *testing.T) {
	s, db := setupShopBatchTestService(t)

	created, err := s.CreateShopBatch("user", CreateShopBatchRequest{
		Title:          "50 条部分失败测试",
		SourceType:     model.ShopBatchSourceCSV,
		ChannelModelID: "cm-img",
		CommonConfig: ShopBatchCommonConfig{
			Ratio:        "1024x1024",
			Resolution:   "2K",
			PromptPrefix: "高端商业拍摄",
			PromptSuffix: "干净阴影",
		},
		Items: makeShopBatchItems(50),
	})
	if err != nil {
		t.Fatalf("CreateShopBatch() error = %v", err)
	}
	// Drain wake channel before testing retry wake signal.
	select {
	case <-s.commerce.dispatchWakeCh:
	default:
	}

	now := time.Now()
	failedRows := map[int]bool{5: true, 18: true, 42: true}
	for _, item := range created.Items {
		taskID := "task-" + item.ID
		task := model.Task{
			ID:          taskID,
			UserID:      "user",
			Type:        "canvas_image",
			Prompt:      item.Prompt,
			CompletedAt: &now,
		}
		if failedRows[item.RowIndex] {
			task.Status = model.TaskStatusFailed
			task.Error = "上游生图超时"
		} else {
			task.Status = model.TaskStatusSucceeded
			task.ResultJSON = fmt.Sprintf(`{"mode":"image","images":[{"storageKey":"resource:res-%d"}]}`, item.RowIndex)
		}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Model(&model.ShopBatchItem{}).Where("id = ?", item.ID).Updates(map[string]any{
			"status":  model.EcommerceExecutionStatusQueued,
			"task_id": taskID,
		}).Error; err != nil {
			t.Fatal(err)
		}
	}

	// Reconcile status via GetShopBatch -> should become partial_failed (47 ok, 3 failed).
	detail, err := s.GetShopBatch("user", created.Batch.ID)
	if err != nil {
		t.Fatalf("GetShopBatch() error = %v", err)
	}
	if detail.Batch.Status != model.ShopBatchStatusPartialFailed {
		t.Fatalf("batch status = %s, want %s", detail.Batch.Status, model.ShopBatchStatusPartialFailed)
	}
	if detail.Batch.SucceededCount != 47 || detail.Batch.FailedCount != 3 || detail.Batch.CanceledCount != 0 {
		t.Fatalf("batch counts = (ok=%d fail=%d cancel=%d), want (47, 3, 0)",
			detail.Batch.SucceededCount, detail.Batch.FailedCount, detail.Batch.CanceledCount)
	}

	// Cross-user access must be denied with 404.
	if _, err := s.GetShopBatch("other-user", created.Batch.ID); err == nil {
		t.Fatal("expected cross-user GetShopBatch to fail")
	}

	// Retry failed items -> only the 3 failed items reset to pending; 47 stay succeeded.
	retried, err := s.RetryFailedShopBatchItems("user", created.Batch.ID)
	if err != nil {
		t.Fatalf("RetryFailedShopBatchItems() error = %v", err)
	}
	if retried.Batch.Status != model.ShopBatchStatusRunning {
		t.Fatalf("retried batch status = %s, want running", retried.Batch.Status)
	}
	if retried.Batch.SucceededCount != 47 || retried.Batch.FailedCount != 0 {
		t.Fatalf("retried counts = (ok=%d fail=%d), want (47, 0)", retried.Batch.SucceededCount, retried.Batch.FailedCount)
	}
	pendingCount := 0
	succeededCount := 0
	for _, item := range retried.Items {
		if failedRows[item.RowIndex] {
			if item.Status != model.EcommerceExecutionStatusPending || item.TaskID != "" || item.ErrorMessage != "" || item.FinishedAt != nil {
				t.Fatalf("failed row %d not cleanly reset: %+v", item.RowIndex, item)
			}
			pendingCount++
		} else {
			if item.Status != model.EcommerceExecutionStatusSucceeded || item.TaskID == "" || item.OutputResourceID != fmt.Sprintf("res-%d", item.RowIndex) {
				t.Fatalf("succeeded row %d unexpectedly altered: %+v", item.RowIndex, item)
			}
			succeededCount++
		}
	}
	if pendingCount != 3 || succeededCount != 47 {
		t.Fatalf("after retry pending=%d succeeded=%d, want (3, 47)", pendingCount, succeededCount)
	}
	// Verify dispatcher wake signal sent on retry.
	select {
	case <-s.commerce.dispatchWakeCh:
	default:
		t.Fatal("expected dispatchWakeCh signal after RetryFailedShopBatchItems")
	}
}

func TestShopBatchCancelNoChargeForPending(t *testing.T) {
	s, db := setupShopBatchTestService(t)

	features := defaultFeatureAvailability()
	features.EcommerceEnabled = true
	features.ShopWorkflowsEnabled = true
	features.ImageWorkbenchEnabled = false
	features.CreditsEnabled = true
	saveAdmissionFeatures(t, s, features)

	if err := db.Model(&model.ChannelModelPriceTier{}).Where("id = ?", "tier-img").Updates(map[string]any{
		"billing_mode":            "fixed_request",
		"unit_price_microcredits": 1_000_000,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Save(&model.CreditAccount{
		ID:                    model.PersonalCreditAccountID("user"),
		Kind:                  model.CreditAccountPersonal,
		UserID:                "user",
		AvailableMicrocredits: 10_000_000,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Pre-seed 2 existing running tasks so ActiveTaskLimit=5 allows budget = min(5-1-2, 3) = 2.
	for i := 0; i < 2; i++ {
		if err := db.Create(&model.Task{
			ID:     fmt.Sprintf("unrelated-running-%d", i),
			UserID: "user",
			Type:   "canvas_image",
			Status: model.TaskStatusRunning,
			Prompt: "other work",
		}).Error; err != nil {
			t.Fatal(err)
		}
	}

	created, err := s.CreateShopBatch("user", CreateShopBatchRequest{
		Title:          "取消零扣费测试",
		SourceType:     model.ShopBatchSourceImages,
		ChannelModelID: "cm-img",
		CommonConfig:   ShopBatchCommonConfig{Ratio: "1024x1024"},
		Items:          makeShopBatchItems(5),
	})
	if err != nil {
		t.Fatalf("CreateShopBatch() error = %v", err)
	}
	if created.Quote.TotalMicrocredits != 5_000_000 {
		t.Fatalf("quote total = %d, want 5000000", created.Quote.TotalMicrocredits)
	}

	// Dispatch exactly 2 items (3 stay pending).
	dispatched := s.dispatchCommerceBatch(context.Background())
	if dispatched != 2 {
		t.Fatalf("dispatched = %d, want 2", dispatched)
	}

	var beforeAcct model.CreditAccount
	if err := db.First(&beforeAcct, "id = ?", model.PersonalCreditAccountID("user")).Error; err != nil {
		t.Fatal(err)
	}
	if beforeAcct.AvailableMicrocredits != 8_000_000 || beforeAcct.ReservedMicrocredits != 2_000_000 {
		t.Fatalf("before cancel wallet = (avail=%d reserved=%d), want (8000000, 2000000)",
			beforeAcct.AvailableMicrocredits, beforeAcct.ReservedMicrocredits)
	}

	// Cancel batch -> 3 pending items canceled with 0 tasks/0 charge, 2 dispatched tasks canceled & refunded.
	canceled, err := s.CancelShopBatch(context.Background(), "user", created.Batch.ID)
	if err != nil {
		t.Fatalf("CancelShopBatch() error = %v", err)
	}
	if canceled.Batch.Status != model.ShopBatchStatusCanceled || canceled.Batch.CanceledCount != 5 || canceled.Batch.ChargedMicrocredits != 0 {
		t.Fatalf("canceled batch = %+v, want status=canceled canceledCount=5 charged=0", canceled.Batch)
	}

	var batchTasks int64
	if err := db.Model(&model.Task{}).Where("user_id = ? AND id NOT LIKE 'unrelated-running-%'", "user").Count(&batchTasks).Error; err != nil {
		t.Fatal(err)
	}
	if batchTasks != 2 {
		t.Fatalf("total tasks created for batch = %d, want 2 (pending items must create 0 tasks)", batchTasks)
	}

	var orders []model.BillingOrder
	if err := db.Where("user_id = ?", "user").Find(&orders).Error; err != nil {
		t.Fatal(err)
	}
	if len(orders) != 2 {
		t.Fatalf("total billing orders = %d, want 2 (pending items must create 0 billing orders)", len(orders))
	}
	for _, order := range orders {
		if order.Status != model.BillingStatusRefunded {
			t.Fatalf("billing order %s status = %s, want refunded", order.ID, order.Status)
		}
	}

	var afterAcct model.CreditAccount
	if err := db.First(&afterAcct, "id = ?", model.PersonalCreditAccountID("user")).Error; err != nil {
		t.Fatal(err)
	}
	if afterAcct.AvailableMicrocredits != 10_000_000 || afterAcct.ReservedMicrocredits != 0 {
		t.Fatalf("after cancel wallet = (avail=%d reserved=%d), want (10000000, 0)",
			afterAcct.AvailableMicrocredits, afterAcct.ReservedMicrocredits)
	}
}

func TestShopBatchZipFilenameSanitizationAndDownload(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{"SKU-001", "SKU-001"},
		{"../../etc/passwd", "etcpasswd"},
		{"a\\b/c:d*e?f\"g<h>i|j", "abcdefghij"},
		{"ctrl\x00\x0a\x1f\x7fok", "ctrlok"},
		{"....", "sku"},
		{"   ", "sku"},
		{"主图_红款", "主图_红款"},
	}
	for _, tc := range cases {
		if got := SanitizeShopBatchSKU(tc.raw); got != tc.want {
			t.Fatalf("SanitizeShopBatchSKU(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}

	used := map[string]int{}
	if got := buildShopBatchZipFilename("DUP", 1, used); got != "DUP_1.png" {
		t.Fatalf("got %q, want DUP_1.png", got)
	}
	if got := buildShopBatchZipFilename("DUP", 2, used); got != "DUP_2.png" {
		t.Fatalf("got %q, want DUP_2.png", got)
	}
	// Defensive collision when both sanitized SKU and rowIndex match.
	if got := buildShopBatchZipFilename("DUP/", 1, used); got != "DUP_1_2.png" {
		t.Fatalf("got %q, want DUP_1_2.png", got)
	}

	s, db := setupShopBatchTestService(t)
	pngA := []byte("\x89PNG\r\n\x1a\nimage-A")
	pngB := []byte("\x89PNG\r\n\x1a\nimage-B")
	resA, _, err := s.storeResource("user", "image", "a.png", "image/png", int64(len(pngA)), 1, 1, 0, bytes.NewReader(pngA), nil, true)
	if err != nil {
		t.Fatalf("storeResource A error = %v", err)
	}
	resB, _, err := s.storeResource("user", "image", "b.png", "image/png", int64(len(pngB)), 1, 1, 0, bytes.NewReader(pngB), nil, true)
	if err != nil {
		t.Fatalf("storeResource B error = %v", err)
	}

	created, err := s.CreateShopBatch("user", CreateShopBatchRequest{
		Title:          "ZIP 导出测试",
		SourceType:     model.ShopBatchSourceImages,
		ChannelModelID: "cm-img",
		Items: []ShopBatchItemInput{
			{RowIndex: 1, SkuID: "../../SKU/01\x00", Prompt: "图 1"},
			{RowIndex: 2, SkuID: "SKU\\02", Prompt: "图 2"},
			{RowIndex: 3, SkuID: "SKU-03", Prompt: "失败图"},
		},
	})
	if err != nil {
		t.Fatalf("CreateShopBatch() error = %v", err)
	}
	now := time.Now()
	if err := db.Model(&model.ShopBatchItem{}).Where("id = ?", created.Items[0].ID).Updates(map[string]any{
		"status": model.EcommerceExecutionStatusSucceeded, "output_resource_id": resA.ID, "finished_at": now,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ShopBatchItem{}).Where("id = ?", created.Items[1].ID).Updates(map[string]any{
		"status": model.EcommerceExecutionStatusSucceeded, "output_resource_id": resB.ID, "finished_at": now,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ShopBatchItem{}).Where("id = ?", created.Items[2].ID).Updates(map[string]any{
		"status": model.EcommerceExecutionStatusFailed, "error_message": "boom", "finished_at": now,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// Cross-user download denied.
	if _, err := s.PrepareShopBatchDownload("other-user", created.Batch.ID); err == nil {
		t.Fatal("expected cross-user download to fail")
	}

	entries, err := s.PrepareShopBatchDownload("user", created.Batch.ID)
	if err != nil {
		t.Fatalf("PrepareShopBatchDownload() error = %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("entries len = %d, want 2", len(entries))
	}
	var buf bytes.Buffer
	if err := s.WriteShopBatchDownload(context.Background(), "user", entries, &buf); err != nil {
		t.Fatalf("WriteShopBatchDownload() error = %v", err)
	}

	zr, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatalf("zip.NewReader error = %v", err)
	}
	if len(zr.File) != 2 {
		t.Fatalf("zip file count = %d, want 2", len(zr.File))
	}
	gotFiles := map[string][]byte{}
	for _, f := range zr.File {
		if strings.Contains(f.Name, "..") || strings.ContainsAny(f.Name, `/\`) {
			t.Fatalf("unsafe zip entry name: %q", f.Name)
		}
		rc, openErr := f.Open()
		if openErr != nil {
			t.Fatal(openErr)
		}
		data, readErr := io.ReadAll(rc)
		_ = rc.Close()
		if readErr != nil {
			t.Fatal(readErr)
		}
		gotFiles[f.Name] = data
	}
	if !bytes.Equal(gotFiles["SKU01_1.png"], pngA) {
		t.Fatalf("SKU01_1.png bytes mismatch, got keys=%v", gotFiles)
	}
	if !bytes.Equal(gotFiles["SKU02_2.png"], pngB) {
		t.Fatalf("SKU02_2.png bytes mismatch, got keys=%v", gotFiles)
	}
}
