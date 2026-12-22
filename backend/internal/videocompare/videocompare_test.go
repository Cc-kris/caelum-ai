package videocompare

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestBuildComparisonArgsNoShellInjection(t *testing.T) {
	dir := t.TempDir()
	marker := filepath.Join(dir, "pwned")
	leftPath := filepath.Join(dir, "left; touch "+marker+".mp4")
	rightPath := filepath.Join(dir, "right $(touch "+marker+").mp4")
	outPath := filepath.Join(dir, "out.mp4")
	leftTxt := filepath.Join(dir, "left.txt")
	rightTxt := filepath.Join(dir, "right.txt")

	opts := CompareOptions{
		LeftPath:   leftPath,
		RightPath:  rightPath,
		OutputPath: outPath,
		Layout:     LayoutSideBySide,
		LeftLabel:  "原爆款 $(touch " + marker + ") 'quoted'",
		RightLabel: "复刻成片; rm -rf /",
		FontPath:   "/usr/share/fonts/noto:test'1.ttc",
	}

	args, err := BuildComparisonArgs(opts, leftTxt, rightTxt)
	if err != nil {
		t.Fatalf("BuildComparisonArgs side_by_side: %v", err)
	}
	joined := strings.Join(args, " ")
	if strings.Contains(joined, "sh -c") || strings.Contains(joined, "/bin/sh") {
		t.Fatalf("must not invoke shell: %v", args)
	}
	if !strings.Contains(joined, "hstack=inputs=2:shortest=1") {
		t.Fatalf("expected hstack for side_by_side: %s", joined)
	}
	if !strings.Contains(joined, "drawtext=") || !strings.Contains(joined, "textfile=") {
		t.Fatalf("expected drawtext with textfile: %s", joined)
	}
	if !strings.Contains(joined, `fontfile=/usr/share/fonts/noto\:test\'1.ttc`) {
		t.Fatalf("font path not properly escaped in filtergraph: %s", joined)
	}
	// 输入路径必须作为独立 argv 元素原样传递，不经过 shell 解释。
	foundLeft, foundRight := false, false
	for _, arg := range args {
		if arg == leftPath {
			foundLeft = true
		}
		if arg == rightPath {
			foundRight = true
		}
	}
	if !foundLeft || !foundRight {
		t.Fatalf("input paths missing as literal argv elements: %v", args)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatalf("shell injection marker unexpectedly exists: %s", marker)
	}

	// 验证 top_bottom 使用 vstack，且空标签回退默认值。
	tbOpts := CompareOptions{
		LeftPath:   leftPath,
		RightPath:  rightPath,
		OutputPath: outPath,
		Layout:     LayoutTopBottom,
	}
	if err := tbOpts.normalize(); err != nil {
		t.Fatalf("normalize top_bottom: %v", err)
	}
	if tbOpts.LeftLabel != "原爆款" || tbOpts.RightLabel != "复刻成片" {
		t.Fatalf("unexpected default labels: %q / %q", tbOpts.LeftLabel, tbOpts.RightLabel)
	}
	tbArgs, err := BuildComparisonArgs(tbOpts, leftTxt, rightTxt)
	if err != nil {
		t.Fatalf("BuildComparisonArgs top_bottom: %v", err)
	}
	if !strings.Contains(strings.Join(tbArgs, " "), "vstack=inputs=2:shortest=1") {
		t.Fatalf("expected vstack for top_bottom: %v", tbArgs)
	}
}

func TestRenderComparisonRejectsInvalidOptions(t *testing.T) {
	if _, err := BuildComparisonArgs(CompareOptions{}, "l.txt", "r.txt"); err == nil {
		t.Fatal("expected error for empty paths")
	}
	if _, err := BuildComparisonArgs(CompareOptions{
		LeftPath:   "a.mp4",
		RightPath:  "b.mp4",
		OutputPath: "out.mp4",
		Layout:     "diagonal",
	}, "l.txt", "r.txt"); err == nil {
		t.Fatal("expected error for unsupported layout")
	}
}

func TestRenderComparisonRealMP4(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg unavailable")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe unavailable")
	}

	dir := t.TempDir()
	left := filepath.Join(dir, "left.mp4")
	right := filepath.Join(dir, "right.mp4")
	ffmpeg(t, "-f", "lavfi", "-i", "color=c=red:s=320x240:r=25:d=1", "-f", "lavfi", "-i", "sine=f=440:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", left)
	ffmpeg(t, "-f", "lavfi", "-i", "color=c=blue:s=320x240:r=30:d=1", "-f", "lavfi", "-i", "sine=f=880:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", right)

	cases := []struct {
		name       string
		layout     string
		wantWidth  int
		wantHeight int
	}{
		{"side_by_side", LayoutSideBySide, 1280, 720},
		{"top_bottom", LayoutTopBottom, 720, 1280},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			out := filepath.Join(dir, "cmp_"+tc.name+".mp4")
			err := RenderComparison(context.Background(), "ffmpeg", CompareOptions{
				LeftPath:   left,
				RightPath:  right,
				OutputPath: out,
				Layout:     tc.layout,
			})
			if err != nil {
				t.Fatalf("RenderComparison(%s): %v", tc.layout, err)
			}
			data, err := exec.Command("ffprobe", "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height:format=duration", "-of", "json", out).Output()
			if err != nil {
				t.Fatalf("ffprobe: %v", err)
			}
			var probe struct {
				Streams []struct {
					CodecType string `json:"codec_type"`
					CodecName string `json:"codec_name"`
					Width     int    `json:"width"`
					Height    int    `json:"height"`
				} `json:"streams"`
				Format struct {
					Duration string `json:"duration"`
				} `json:"format"`
			}
			if err := json.Unmarshal(data, &probe); err != nil {
				t.Fatalf("unmarshal ffprobe: %v", err)
			}
			hasVideo, hasAudio := false, false
			for _, s := range probe.Streams {
				if s.CodecType == "video" && s.CodecName == "h264" && s.Width == tc.wantWidth && s.Height == tc.wantHeight {
					hasVideo = true
				}
				if s.CodecType == "audio" && s.CodecName == "aac" {
					hasAudio = true
				}
			}
			if !hasVideo || !hasAudio {
				t.Fatalf("unexpected streams (want %dx%d h264+aac): %s", tc.wantWidth, tc.wantHeight, data)
			}
			dur, _ := strconv.ParseFloat(probe.Format.Duration, 64)
			if dur < 0.8 || dur > 1.3 {
				t.Fatalf("unexpected duration %v (raw=%s)", dur, probe.Format.Duration)
			}
		})
	}
}
