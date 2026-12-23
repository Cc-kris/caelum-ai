package cliprender

import (
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func ffmpegHasFilter(t *testing.T, ffmpegBin, name string) bool {
	t.Helper()
	out, err := exec.Command(ffmpegBin, "-hide_banner", "-filters").Output()
	if err != nil {
		return false
	}
	needle := " " + name + " "
	for _, line := range strings.Split(string(out), "\n") {
		if strings.Contains(line, needle) {
			return true
		}
	}
	return false
}

func requireFFmpegFilter(t *testing.T, ffmpegBin, name string) {
	t.Helper()
	if !ffmpegHasFilter(t, ffmpegBin, name) {
		t.Skipf("FFmpeg binary %s lacks required filter %q (install ffmpeg with libass/libfreetype)", ffmpegBin, name)
	}
}

type ffprobeResult struct {
	Streams []struct {
		CodecType  string `json:"codec_type"`
		CodecName  string `json:"codec_name"`
		Width      int    `json:"width"`
		Height     int    `json:"height"`
		PixFmt     string `json:"pix_fmt"`
		RFrameRate string `json:"r_frame_rate"`
	} `json:"streams"`
}

func probeMedia(t *testing.T, path string) ffprobeResult {
	t.Helper()
	ffprobeBin, err := exec.LookPath("ffprobe")
	if err != nil {
		t.Skip("ffprobe not installed")
	}
	out, err := exec.Command(ffprobeBin, "-v", "error",
		"-show_entries", "stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate",
		"-of", "json", path).Output()
	if err != nil {
		t.Fatalf("ffprobe failed: %v", err)
	}
	var res ffprobeResult
	if err := json.Unmarshal(out, &res); err != nil {
		t.Fatalf("ffprobe parse failed: %v (%s)", err, string(out))
	}
	return res
}

func assertDouyinOutputStreams(t *testing.T, path string) {
	t.Helper()
	info := probeMedia(t, path)
	var hasVideo, hasAudio bool
	for _, s := range info.Streams {
		switch s.CodecType {
		case "video":
			hasVideo = true
			if s.Width != DouyinWidth || s.Height != DouyinHeight {
				t.Fatalf("unexpected video dimensions: %dx%d (want %dx%d)", s.Width, s.Height, DouyinWidth, DouyinHeight)
			}
			if s.CodecName != "h264" {
				t.Fatalf("unexpected video codec: %s (want h264)", s.CodecName)
			}
			if s.PixFmt != "yuv420p" {
				t.Fatalf("unexpected pix_fmt: %s (want yuv420p)", s.PixFmt)
			}
			if s.RFrameRate != "30/1" {
				t.Fatalf("unexpected frame rate: %s (want 30/1)", s.RFrameRate)
			}
		case "audio":
			hasAudio = true
			if s.CodecName != "aac" {
				t.Fatalf("unexpected audio codec: %s (want aac)", s.CodecName)
			}
		}
	}
	if !hasVideo || !hasAudio {
		t.Fatalf("expected both video and audio streams, got video=%v audio=%v (%+v)", hasVideo, hasAudio, info.Streams)
	}
}

func TestClipRenderRejectsOver180sAndOver10Clips(t *testing.T) {
	out := filepath.Join(t.TempDir(), "out.mp4")

	// > 10 clips
	clips11 := make([]ClipInput, 11)
	for i := range clips11 {
		clips11[i] = ClipInput{Path: "clip.mp4", DurationMs: 1000}
	}
	err := RenderDouyinClip(context.Background(), "ffmpeg", ClipRenderSpec{
		Clips:      clips11,
		AspectMode: "crop",
		OutputPath: out,
	}, nil)
	var valErr *ValidationError
	if !errors.As(err, &valErr) || valErr.StatusCode() != 400 {
		t.Fatalf("expected 400 ValidationError for >10 clips, got %v (%T)", err, err)
	}

	// > 180s total duration
	err = RenderDouyinClip(context.Background(), "ffmpeg", ClipRenderSpec{
		Clips: []ClipInput{
			{Path: "a.mp4", DurationMs: 100_000},
			{Path: "b.mp4", DurationMs: 80_001},
		},
		AspectMode: "crop",
		OutputPath: out,
	}, nil)
	if !errors.As(err, &valErr) || valErr.StatusCode() != 400 {
		t.Fatalf("expected 400 ValidationError for >180s total duration, got %v (%T)", err, err)
	}

	// 0 clips
	err = RenderDouyinClip(context.Background(), "ffmpeg", ClipRenderSpec{
		AspectMode: "crop",
		OutputPath: out,
	}, nil)
	if !errors.As(err, &valErr) || valErr.StatusCode() != 400 {
		t.Fatalf("expected 400 ValidationError for 0 clips, got %v (%T)", err, err)
	}

	// Invalid aspect mode / filter injection attempt
	err = RenderDouyinClip(context.Background(), "ffmpeg", ClipRenderSpec{
		Clips:      []ClipInput{{Path: "a.mp4", DurationMs: 2000}},
		AspectMode: "crop;movie=/etc/passwd",
		OutputPath: out,
	}, nil)
	if !errors.As(err, &valErr) || valErr.StatusCode() != 400 {
		t.Fatalf("expected 400 ValidationError for invalid aspect mode, got %v (%T)", err, err)
	}

	// Out-of-range volumes
	for _, tc := range []struct {
		name  string
		voice float64
		bgm   float64
	}{
		{"voice too high", 2.1, 0.2},
		{"voice negative", -0.1, 0.2},
		{"bgm too high", 1.0, 1.1},
		{"bgm negative", 1.0, -0.1},
	} {
		err := RenderDouyinClip(context.Background(), "ffmpeg", ClipRenderSpec{
			Clips:       []ClipInput{{Path: "a.mp4", DurationMs: 2000}},
			VoiceVolume: tc.voice,
			BGMVolume:   tc.bgm,
			OutputPath:  out,
		}, nil)
		if !errors.As(err, &valErr) || valErr.StatusCode() != 400 {
			t.Fatalf("%s: expected 400 ValidationError, got %v", tc.name, err)
		}
	}

	// Unsafe flower text color injection
	err = RenderDouyinClip(context.Background(), "ffmpeg", ClipRenderSpec{
		Clips:       []ClipInput{{Path: "a.mp4", DurationMs: 2000}},
		FlowerTexts: []FlowerTextOverlay{{Text: "hi", StartMs: 0, EndMs: 1000, FontColor: "white:x=0"}},
		OutputPath:  out,
	}, nil)
	if !errors.As(err, &valErr) || valErr.StatusCode() != 400 {
		t.Fatalf("expected 400 ValidationError for unsafe fontColor, got %v", err)
	}
}

func TestFlowerTextStrokeConfiguration(t *testing.T) {
	width := 0
	custom := 7
	cases := []struct {
		name  string
		text  FlowerTextOverlay
		want  string
		avoid string
	}{
		{name: "default", text: FlowerTextOverlay{Text: "default", StartMs: 0, EndMs: 1000}, want: "borderw=4:bordercolor=black@0.85"},
		{name: "disabled", text: FlowerTextOverlay{Text: "none", StartMs: 0, EndMs: 1000, StrokeWidth: &width}, avoid: "borderw="},
		{name: "custom", text: FlowerTextOverlay{Text: "custom", StartMs: 0, EndMs: 1000, StrokeWidth: &custom, StrokeColor: "#112233@0.7"}, want: "borderw=7:bordercolor=#112233@0.7"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			plan, err := buildDouyinPlan(ClipRenderSpec{Clips: []ClipInput{{Path: "a.mp4", DurationMs: 1000}}, FlowerTexts: []FlowerTextOverlay{tc.text}, OutputPath: "out.mp4"}, "", "part.mp4")
			if err != nil {
				t.Fatal(err)
			}
			joined := strings.Join(plan.args, " ")
			if tc.want != "" && !strings.Contains(joined, tc.want) {
				t.Fatalf("filter missing %q: %s", tc.want, joined)
			}
			if tc.avoid != "" && strings.Contains(joined, tc.avoid) {
				t.Fatalf("filter unexpectedly contains %q: %s", tc.avoid, joined)
			}
		})
	}
	for _, invalid := range []FlowerTextOverlay{
		{Text: "wide", StartMs: 0, EndMs: 1000, StrokeWidth: intPtrForDouyinTest(-1)},
		{Text: "wide", StartMs: 0, EndMs: 1000, StrokeWidth: intPtrForDouyinTest(13)},
		{Text: "color", StartMs: 0, EndMs: 1000, StrokeColor: "black:drawtext"},
	} {
		if _, err := ValidateDouyinSpec(ClipRenderSpec{Clips: []ClipInput{{Path: "a.mp4", DurationMs: 1000}}, FlowerTexts: []FlowerTextOverlay{invalid}, OutputPath: "out.mp4"}); err == nil {
			t.Fatalf("expected invalid stroke configuration to be rejected: %+v", invalid)
		}
	}
}

func intPtrForDouyinTest(value int) *int { return &value }

func TestClipRenderFilterEscapingAndTextfiles(t *testing.T) {
	tricky := "新品首发'特惠': 50% \\限时\\ {抢购}\n第二行🔥"
	spec := ClipRenderSpec{
		Clips: []ClipInput{
			{Path: "clip1.mp4", DurationMs: 2000, HasAudio: true},
		},
		AspectMode: "blur_bg",
		Subtitles: []SubtitleCue{
			{StartMs: 0, EndMs: 1800, Text: tricky},
		},
		FlowerTexts: []FlowerTextOverlay{
			{Text: tricky, StartMs: 0, EndMs: 1500, Position: "top", FontColor: "#FFD700", BoxColor: "black@0.5"},
		},
		BGMPath:             "bgm.wav",
		VoiceVolume:         1.2,
		BGMVolume:           0.25,
		AIComplianceEnabled: true,
		OutputPath:          "/tmp/out.mp4",
	}
	plan, err := buildDouyinPlan(spec, "font.otf", "/tmp/partial.mp4")
	if err != nil {
		t.Fatalf("buildDouyinPlan failed: %v", err)
	}
	joined := strings.Join(plan.args, " ")
	if !strings.Contains(joined, "boxblur=20:5") {
		t.Fatalf("blur_bg missing boxblur=20:5: %s", joined)
	}
	if !strings.Contains(joined, "-progress pipe:1 -nostats") {
		t.Fatalf("missing progress flags: %s", joined)
	}
	if !strings.Contains(joined, "ass=captions.ass:fontsdir=fonts") {
		t.Fatalf("missing ass filter with fontsdir: %s", joined)
	}
	if !strings.Contains(joined, "textfile=flower_0.txt:reload=0:expansion=none") {
		t.Fatalf("flower text must use safe textfile with expansion=none: %s", joined)
	}
	if !strings.Contains(joined, "textfile=compliance.txt:reload=0:expansion=none") {
		t.Fatalf("compliance bar must use safe textfile with expansion=none: %s", joined)
	}
	if !strings.Contains(joined, "afade=t=in:") || !strings.Contains(joined, "afade=t=out:") {
		t.Fatalf("BGM missing fade in/out: %s", joined)
	}
	if strings.Contains(joined, "新品首发") || strings.Contains(joined, "内容由 AI 生成") {
		t.Fatalf("user text must never appear inline in ffmpeg args: %s", joined)
	}
	if plan.textFiles["compliance.txt"] != DefaultAIComplianceText {
		t.Fatalf("unexpected compliance text: %q", plan.textFiles["compliance.txt"])
	}
	if plan.textFiles["flower_0.txt"] != tricky {
		t.Fatalf("unexpected flower textfile content: %q", plan.textFiles["flower_0.txt"])
	}
	if !strings.Contains(plan.assContent, DefaultSubtitleFontName) {
		t.Fatalf("ASS missing Noto Sans CJK SC font name: %s", plan.assContent)
	}
	if !strings.Contains(plan.assContent, `\\限时\\ \{抢购\}\N第二行🔥`) {
		t.Fatalf("ASS text not properly escaped: %s", plan.assContent)
	}
}

func TestClipRenderAspectModesFiltergraph(t *testing.T) {
	for mode, want := range map[string]string{
		"crop":        "force_original_aspect_ratio=increase,crop=1080:1920",
		"blur_bg":     "boxblur=20:5",
		"solid_title": "pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x0E0F14",
	} {
		plan, err := buildDouyinPlan(ClipRenderSpec{
			Clips: []ClipInput{
				{Path: "a.mp4", DurationMs: 2000, HasAudio: true},
				{Path: "b.mp4", DurationMs: 1500, HasAudio: false},
			},
			AspectMode:  mode,
			VoiceVolume: 1.0,
			OutputPath:  "/tmp/out.mp4",
		}, "", "/tmp/partial.mp4")
		if err != nil {
			t.Fatalf("mode %s failed: %v", mode, err)
		}
		joined := strings.Join(plan.args, " ")
		if !strings.Contains(joined, want) {
			t.Fatalf("mode %s missing %q in %s", mode, want, joined)
		}
		if !strings.Contains(joined, "concat=n=2:v=1:a=1") {
			t.Fatalf("mode %s missing concat filter: %s", mode, joined)
		}
		if !strings.Contains(joined, "anullsrc=r=48000:cl=stereo") {
			t.Fatalf("mode %s missing silent audio fallback for second clip: %s", mode, joined)
		}
	}
}

func TestClipRenderProgressParser(t *testing.T) {
	pct, done, ok := parseProgressLine("out_time_us=1000000", 2000)
	if !ok || done || pct != 50 {
		t.Fatalf("want (50, false, true), got (%d, %v, %v)", pct, done, ok)
	}
	pct, done, ok = parseProgressLine("out_time_ms=1999999", 2000)
	if !ok || done || pct != 99 {
		t.Fatalf("want (99, false, true), got (%d, %v, %v)", pct, done, ok)
	}
	pct, done, ok = parseProgressLine("progress=end", 2000)
	if !ok || !done || pct != 100 {
		t.Fatalf("want (100, true, true), got (%d, %v, %v)", pct, done, ok)
	}
}

func TestRenderDouyinClipRealAspectModesAndBGM(t *testing.T) {
	ffmpeg := ffmpegForTest(t)
	dir := t.TempDir()
	source, _, music := fixture(t, ffmpeg, dir)

	for _, mode := range []string{"crop", "blur_bg", "solid_title"} {
		t.Run(mode, func(t *testing.T) {
			out := filepath.Join(dir, "douyin-"+mode+".mp4")
			var progress []int
			err := RenderDouyinClip(context.Background(), ffmpeg, ClipRenderSpec{
				Clips: []ClipInput{
					{Path: source, DurationMs: 2000, HasAudio: true},
				},
				AspectMode:  mode,
				BGMPath:     music,
				VoiceVolume: 1.0,
				BGMVolume:   0.25,
				OutputPath:  out,
			}, func(p int) {
				progress = append(progress, p)
			})
			if err != nil {
				t.Fatalf("RenderDouyinClip(%s) failed: %v", mode, err)
			}
			assertDouyinOutputStreams(t, out)
			if len(progress) == 0 || progress[len(progress)-1] != 100 {
				t.Fatalf("expected progress ending at 100, got %v", progress)
			}
			for i := 1; i < len(progress); i++ {
				if progress[i] < progress[i-1] {
					t.Fatalf("progress went backwards: %v", progress)
				}
			}
		})
	}
}

func TestClipRenderChineseSubtitlesAndComplianceBar(t *testing.T) {
	ffmpeg := ffmpegForTest(t)
	requireFFmpegFilter(t, ffmpeg, "ass")
	requireFFmpegFilter(t, ffmpeg, "drawtext")

	dir := t.TempDir()
	source, _, music := fixture(t, ffmpeg, dir)
	out := filepath.Join(dir, "douyin-cn.mp4")

	var lastProgress int
	err := RenderDouyinClip(context.Background(), ffmpeg, ClipRenderSpec{
		Clips: []ClipInput{
			{Path: source, DurationMs: 2000, HasAudio: true},
		},
		AspectMode: "blur_bg",
		Subtitles: []SubtitleCue{
			{StartMs: 0, EndMs: 1000, Text: "第一句中文字幕'测试': 100%"},
			{StartMs: 1000, EndMs: 2000, Text: "第二句 {花括号} \\反斜杠\\\n换行✨"},
		},
		FlowerTexts: []FlowerTextOverlay{
			{Text: "限时直降'50%': 好物推荐🔥", StartMs: 0, EndMs: 1800, Position: "top", FontSize: 56, FontColor: "#FFD700", BoxColor: "black@0.45"},
		},
		BGMPath:             music,
		VoiceVolume:         1.0,
		BGMVolume:           0.2,
		AIComplianceEnabled: true,
		OutputPath:          out,
	}, func(p int) {
		lastProgress = p
	})
	if err != nil {
		t.Fatalf("RenderDouyinClip failed: %v", err)
	}
	if lastProgress != 100 {
		t.Fatalf("expected final progress 100, got %d", lastProgress)
	}
	assertDouyinOutputStreams(t, out)
}
