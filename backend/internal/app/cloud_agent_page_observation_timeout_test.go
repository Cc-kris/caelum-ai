package app

import (
	"testing"
	"time"
)

func TestCloudAgentPageObservationTimeoutFromEnv(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want time.Duration
	}{
		{name: "unset uses default", raw: "", want: 20 * time.Second},
		{name: "explicit value", raw: "45000", want: 45 * time.Second},
		{name: "lower bound", raw: "1000", want: time.Second},
		{name: "upper bound", raw: "600000", want: 10 * time.Minute},
		{name: "below range falls back", raw: "999", want: 20 * time.Second},
		{name: "above range falls back", raw: "600001", want: 20 * time.Second},
		{name: "garbage falls back", raw: "20s", want: 20 * time.Second},
		{name: "negative falls back", raw: "-1", want: 20 * time.Second},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			// t.Setenv 也负责在用例结束后恢复，避免污染其他测试解析出来的默认值。
			t.Setenv("CANVAS_PAGE_OBSERVATION_TIMEOUT_MS", tc.raw)
			if got := cloudAgentPageObservationTimeoutFromEnv(); got != tc.want {
				t.Fatalf("timeout = %s, want %s", got, tc.want)
			}
		})
	}
}
