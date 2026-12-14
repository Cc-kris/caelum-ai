// 工具事件的回执瘦身与体积兜底。
//
// validateCloudAgentRuntime 对单条事件 payload 有 128KiB 硬校验，超了整轮 checkpoint
// 直接回滚（run 停在半途，模型只看到一句 "Agent runtime event payload is too large"）。
// 工具结果里体积大的部分是给模型看的价格档/能力规格/正文，而模型上下文由 canonical
// tool 消息完整持有，事件只需要一份可展示、可回放的回执。这里把两份数据的职责分开：
//   - cloudAgentModelListEventReceipt 给 model_list 保留选型与展示必需字段；
//   - cloudAgentBoundToolEvent 对所有工具事件兜底，超限时按字段体积裁剪而非让整轮失败。

package app

import (
	"encoding/json"
	"sort"
)

// cloudAgentEventReceiptBudget 给兜底裁剪留出 arguments/text 等固定字段的余量。
const cloudAgentEventReceiptBudget = cloudAgentEventPayloadLimit - (16 << 10)

// cloudAgentModelListEventReceipt 返回 model_list 的事件回执。
//
// 目录里 52 个模型的 priceTiers（约 79KB）、options(能力规格，约 28KB)、profiles
// 就能把单条事件顶到上限；这些字段模型已经在 tool 消息里拿到，事件不必再存一份。
func cloudAgentModelListEventReceipt(fields map[string]any) map[string]any {
	receipt := map[string]any{}
	for _, key := range []string{"source", "pricingUnit", "pricingScale", "pricingGuidance", "generationGuidance", "intent"} {
		if value, exists := fields[key]; exists {
			receipt[key] = value
		}
	}
	models := make([]any, 0, 8)
	for _, item := range creationMaps(fields["models"]) {
		slim := map[string]any{}
		for _, key := range []string{"name", "capability", "selection", "priceLabel", "generationArguments", "defaults"} {
			if value, exists := item[key]; exists {
				slim[key] = value
			}
		}
		models = append(models, slim)
	}
	receipt["models"] = models
	receipt["receiptNote"] = "事件回执只保留选型字段；能力规格与价格档在本次工具结果正文中完整返回"
	return receipt
}

// cloudAgentBoundToolEvent 兜底裁剪超限的工具事件 payload，返回是否发生了裁剪。
//
// 只丢掉放不下的结果字段，绝不让 "结果太大" 变成一次 checkpoint 失败：裁剪后仍超限
// （例如 arguments 本身就接近上限）时直接去掉 result，保留工具名与错误信息。
func cloudAgentBoundToolEvent(payload map[string]any) bool {
	if payload == nil {
		return false
	}
	raw, err := json.Marshal(payload)
	if err == nil && len(raw) <= cloudAgentEventPayloadLimit {
		return false
	}
	size := len(raw)
	if fields, ok := payload["result"].(map[string]any); ok {
		receipt, dropped := cloudAgentBoundedReceipt(fields)
		payload["result"] = receipt
		if len(dropped) > 0 {
			payload["resultDroppedKeys"] = dropped
		}
	} else if _, exists := payload["result"]; exists {
		delete(payload, "result")
	}
	payload["resultTruncated"] = true
	payload["resultSizeBytes"] = size
	if raw, err := json.Marshal(payload); err != nil || len(raw) > cloudAgentEventPayloadLimit {
		delete(payload, "result")
		delete(payload, "resultDroppedKeys")
	}
	return true
}

// cloudAgentBoundedReceipt 按字段体积从小到大保留，超出预算的字段丢弃并回报键名。
// 从小到大是为了优先保住 selection / nodeId / taskId 这类体积小但回放必需的字段。
func cloudAgentBoundedReceipt(fields map[string]any) (map[string]any, []string) {
	type entry struct {
		key  string
		raw  []byte
		keep bool
	}
	entries := make([]entry, 0, len(fields))
	used := 2
	for key, value := range fields {
		raw, err := json.Marshal(value)
		if err != nil {
			continue
		}
		entries = append(entries, entry{key: key, raw: raw})
	}
	sort.Slice(entries, func(i, j int) bool {
		if len(entries[i].raw) != len(entries[j].raw) {
			return len(entries[i].raw) < len(entries[j].raw)
		}
		return entries[i].key < entries[j].key
	})
	receipt := make(map[string]any, len(entries))
	dropped := make([]string, 0)
	for _, item := range entries {
		cost := len(item.raw) + len(item.key) + 4
		if used+cost > cloudAgentEventReceiptBudget {
			dropped = append(dropped, item.key)
			continue
		}
		used += cost
		receipt[item.key] = fields[item.key]
	}
	sort.Strings(dropped)
	return receipt, dropped
}
