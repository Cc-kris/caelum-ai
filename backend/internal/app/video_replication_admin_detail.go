package app

import (
	"errors"
	"strings"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

type VideoAgentBillingSummary struct {
	ID                   string `json:"id"`
	Status               string `json:"status"`
	ReservedMicrocredits int64  `json:"reservedMicrocredits"`
	ActualMicrocredits   int64  `json:"actualMicrocredits"`
	RefundedMicrocredits int64  `json:"refundedMicrocredits"`
	Uncertain            bool   `json:"uncertain"`
}

func (s *Service) AdminGetVideoAgentTask(actor *model.User, kind, id string) (map[string]any, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	id = strings.TrimSpace(id)
	kind = strings.ToLower(strings.TrimSpace(kind))
	if id == "" {
		return nil, BadAuthRequest("缺少任务 ID")
	}
	result := map[string]any{"kind": kind}
	var orderIDs []string
	switch kind {
	case "analysis":
		item, err := s.repo.VideoReplicationAnalysisByID(id)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("分析任务不存在")
		}
		if err != nil {
			return nil, err
		}
		result["task"] = item
		if item.BillingOrderID != "" {
			orderIDs = append(orderIDs, item.BillingOrderID)
		}
	case "run":
		item, err := s.repo.VideoReplicationRunByID(id)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("复刻任务不存在")
		}
		if err != nil {
			return nil, err
		}
		segments, err := s.repo.ListVideoReplicationSegments(item.ID)
		if err != nil {
			return nil, err
		}
		result["task"], result["segments"] = item, segments
		var events []model.VideoReplicationRunEvent
		cursor := uint64(0)
		for {
			batch, err := s.repo.ListVideoReplicationRunEventsAfter(item.ID, cursor, 500)
			if err != nil {
				return nil, err
			}
			events = append(events, batch...)
			if len(batch) == 0 || len(batch) < 500 {
				break
			}
			cursor = batch[len(batch)-1].ID
		}
		result["events"] = events
		for _, segment := range segments {
			if segment.BillingOrderID != "" {
				orderIDs = append(orderIDs, segment.BillingOrderID)
			}
		}
	case "clip":
		item, err := s.repo.ShopClipAttemptByID(id)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("成片任务不存在")
		}
		if err != nil {
			return nil, err
		}
		result["task"] = item
		result["events"] = []any{}
		orderIDs, err = s.repo.VideoAgentOrderIDs(item.UserID, item.ID)
		if err != nil {
			return nil, err
		}
	default:
		return nil, BadAuthRequest("任务 kind 必须为 analysis、run 或 clip")
	}
	billing := make([]VideoAgentBillingSummary, 0, len(orderIDs))
	for _, orderID := range orderIDs {
		order, err := s.repo.BillingOrder(orderID)
		if err != nil {
			return nil, err
		}
		billing = append(billing, VideoAgentBillingSummary{ID: order.ID, Status: string(order.Status), ReservedMicrocredits: order.ReservedAmountMicrocredits, ActualMicrocredits: order.ActualAmountMicrocredits, RefundedMicrocredits: order.RefundedAmountMicrocredits, Uncertain: order.Status == model.BillingStatusUncertain})
	}
	result["billingOrders"] = billing
	return result, nil
}
