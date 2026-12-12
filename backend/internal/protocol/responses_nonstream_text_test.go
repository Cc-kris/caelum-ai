package protocol

import "testing"

// 非流式 /v1/responses 没有顶层 output_text，文本在 output[].content[].text。
// 这条用例把生产失败响应（12-12 商品分析）的形状固定下来，防止再次回归为空文本。
func TestManifestPathValueResponsesNonStreamText(t *testing.T) {
	payload := map[string]any{
		"object": "response",
		"output": []any{
			map[string]any{
				"type": "reasoning",
				"summary": []any{
					map[string]any{"type": "summary_text", "text": "思考"},
				},
			},
			map[string]any{
				"type": "message",
				"role": "assistant",
				"content": []any{
					map[string]any{"type": "output_text", "text": "第一段"},
					map[string]any{"type": "output_text", "text": "第二段"},
				},
			},
		},
	}
	if got := firstPathValue(payload, "output_text"); got != "" {
		t.Fatalf("顶层 output_text 应当不存在，实际 %q", got)
	}
	if got := firstPathValue(payload, "output_text", "output.content.text"); got != "第一段第二段" {
		t.Fatalf("分段文本应按顺序拼接，实际 %q", got)
	}
	if got := firstPathValue(payload, "output.*.summary.text"); got != "思考" {
		t.Fatalf("通配符应能取到 reasoning 摘要，实际 %q", got)
	}
	// 缺失字段不应让整条路径失效。
	if got := firstPathValue(payload, "nope.content.text", "output.content.text"); got != "第一段第二段" {
		t.Fatalf("失败路径应回落到下一条，实际 %q", got)
	}
}
