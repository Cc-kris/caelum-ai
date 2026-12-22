package videocompare

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const (
	// LayoutSideBySide 表示左右并排（hstack）。
	LayoutSideBySide = "side_by_side"
	// LayoutTopBottom 表示上下并排（vstack）。
	LayoutTopBottom = "top_bottom"

	defaultLeftLabel  = "原爆款"
	defaultRightLabel = "复刻成片"
)

// CompareOptions 是 CE-040 并排对比视频渲染参数。
type CompareOptions struct {
	LeftPath   string
	RightPath  string
	OutputPath string
	Layout     string // "side_by_side" | "top_bottom"
	LeftLabel  string // 默认 "原爆款"
	RightLabel string // 默认 "复刻成片"
	FontPath   string // Noto CJK 字体路径
}

// NormalizeDefaults 填充默认布局与标签文案，并校验必填路径。
func (o *CompareOptions) normalize() error {
	o.LeftPath = strings.TrimSpace(o.LeftPath)
	o.RightPath = strings.TrimSpace(o.RightPath)
	o.OutputPath = strings.TrimSpace(o.OutputPath)
	if o.LeftPath == "" || o.RightPath == "" || o.OutputPath == "" {
		return errors.New("对比视频输入或输出路径不能为空")
	}
	layout := strings.TrimSpace(o.Layout)
	if layout == "" {
		layout = LayoutSideBySide
	}
	if layout != LayoutSideBySide && layout != LayoutTopBottom {
		return fmt.Errorf("不支持的对比布局: %s", layout)
	}
	o.Layout = layout
	if strings.TrimSpace(o.LeftLabel) == "" {
		o.LeftLabel = defaultLeftLabel
	}
	if strings.TrimSpace(o.RightLabel) == "" {
		o.RightLabel = defaultRightLabel
	}
	o.FontPath = strings.TrimSpace(o.FontPath)
	return nil
}

// escapeFilterValue 转义 FFmpeg filtergraph 参数值中的特殊字符，防止 filter 语法注入。
func escapeFilterValue(value string) string {
	replacer := strings.NewReplacer(
		`\`, `\\`,
		`:`, `\:`,
		`'`, `\'`,
		`;`, `\;`,
		`,`, `\,`,
		`[`, `\[`,
		`]`, `\]`,
	)
	return replacer.Replace(value)
}

func buildDrawtextFilter(fontPath, textFile string) string {
	parts := make([]string, 0, 8)
	if fontPath != "" {
		parts = append(parts, "fontfile="+escapeFilterValue(fontPath))
	}
	parts = append(parts,
		"textfile="+escapeFilterValue(textFile),
		"reload=0",
		"fontcolor=white",
		"fontsize=24",
		"box=1",
		"boxcolor=black@0.55",
		"boxborderw=8",
		"x=16",
		"y=16",
	)
	return "drawtext=" + strings.Join(parts, ":")
}

// BuildComparisonArgs 组装纯参数数组（严禁经由 shell 执行），支持 hstack/vstack 与 UTF-8 textfile 标签。
func BuildComparisonArgs(opts CompareOptions, leftTextFile, rightTextFile string) ([]string, error) {
	return buildComparisonArgsWithOptions(opts, leftTextFile, rightTextFile, true, -1)
}

func buildComparisonArgsWithOptions(opts CompareOptions, leftTextFile, rightTextFile string, withDrawtext bool, audioInput int) ([]string, error) {
	if err := opts.normalize(); err != nil {
		return nil, err
	}
	boxW, boxH, stackFilter := 640, 720, "hstack=inputs=2:shortest=1"
	if opts.Layout == LayoutTopBottom {
		boxW, boxH, stackFilter = 720, 640, "vstack=inputs=2:shortest=1"
	}
	fit := comparisonFit(boxW, boxH)
	leftFilter := fmt.Sprintf("[0:v:0]%s", fit)
	rightFilter := fmt.Sprintf("[1:v:0]%s", fit)
	if withDrawtext {
		leftFilter += "," + buildDrawtextFilter(opts.FontPath, leftTextFile)
		rightFilter += "," + buildDrawtextFilter(opts.FontPath, rightTextFile)
	}
	leftFilter += "[left]"
	rightFilter += "[right]"

	filterComplex := strings.Join([]string{
		leftFilter,
		rightFilter,
		"[left][right]" + stackFilter + "[v]",
	}, ";")

	args := []string{
		"-hide_banner", "-loglevel", "error", "-nostdin", "-y",
		"-protocol_whitelist", "file", "-i", opts.LeftPath,
		"-protocol_whitelist", "file", "-i", opts.RightPath,
		"-filter_complex", filterComplex,
		"-map", "[v]",
	}
	switch audioInput {
	case 0:
		args = append(args, "-map", "0:a:0", "-c:a", "aac", "-b:a", "128k", "-shortest")
	case 1:
		args = append(args, "-map", "1:a:0", "-c:a", "aac", "-b:a", "128k", "-shortest")
	case -2:
		args = append(args, "-an")
	default:
		// 未预先探测时默认优先映射右片音轨（可选）。
		args = append(args, "-map", "1:a:0?", "-c:a", "aac", "-b:a", "128k", "-shortest")
	}
	args = append(args,
		"-c:v", "libx264",
		"-preset", "veryfast",
		"-crf", "22",
		"-pix_fmt", "yuv420p",
		"-movflags", "+faststart",
		opts.OutputPath,
	)
	return args, nil
}

func resolveFontPath(configured string) string {
	if configured != "" {
		return configured
	}
	candidates := []string{
		"/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
		"/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
		"/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
		"/System/Library/Fonts/PingFang.ttc",
	}
	for _, path := range candidates {
		if info, err := os.Stat(path); err == nil && !info.IsDir() {
			return path
		}
	}
	return ""
}

func ffmpegSupportsDrawtext(ctx context.Context, ffmpegBin string) bool {
	out, err := exec.CommandContext(ctx, ffmpegBin, "-hide_banner", "-filters").Output()
	if err != nil {
		return false
	}
	return strings.Contains(string(out), " drawtext ")
}

func ffprobeHasAudio(ctx context.Context, ffmpegBin, mediaPath string) (bool, bool) {
	probeBin := "ffprobe"
	if dir := filepath.Dir(ffmpegBin); dir != "." && dir != "" {
		candidate := filepath.Join(dir, "ffprobe")
		if _, err := os.Stat(candidate); err == nil {
			probeBin = candidate
		}
	}
	if _, err := exec.LookPath(probeBin); err != nil {
		return false, false
	}
	out, err := exec.CommandContext(
		ctx,
		probeBin,
		"-v", "error",
		"-select_streams", "a:0",
		"-show_entries", "stream=codec_type",
		"-of", "csv=p=0",
		mediaPath,
	).Output()
	if err != nil {
		return false, true
	}
	return strings.TrimSpace(string(out)) != "", true
}

// RenderComparison 使用 FFmpeg 参数数组渲染左右（hstack）或上下（vstack）并排对比 MP4（H.264+AAC）。
func RenderComparison(ctx context.Context, ffmpegBin string, opts CompareOptions) error {
	if ctx == nil {
		ctx = context.Background()
	}
	ffmpegBin = strings.TrimSpace(ffmpegBin)
	if ffmpegBin == "" {
		ffmpegBin = "ffmpeg"
	}
	if err := opts.normalize(); err != nil {
		return err
	}
	opts.FontPath = resolveFontPath(opts.FontPath)

	tmpDir, err := os.MkdirTemp("", "caelum-compare-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmpDir)

	leftTextFile := filepath.Join(tmpDir, "left.txt")
	rightTextFile := filepath.Join(tmpDir, "right.txt")
	if err := os.WriteFile(leftTextFile, []byte(opts.LeftLabel), 0o600); err != nil {
		return err
	}
	if err := os.WriteFile(rightTextFile, []byte(opts.RightLabel), 0o600); err != nil {
		return err
	}

	withDrawtext := ffmpegSupportsDrawtext(ctx, ffmpegBin)
	audioInput := -1
	if hasRight, ok := ffprobeHasAudio(ctx, ffmpegBin, opts.RightPath); ok {
		if hasRight {
			audioInput = 1
		} else if hasLeft, okLeft := ffprobeHasAudio(ctx, ffmpegBin, opts.LeftPath); okLeft && hasLeft {
			audioInput = 0
		} else {
			audioInput = -2
		}
	}

	args, err := buildComparisonArgsWithOptions(opts, leftTextFile, rightTextFile, withDrawtext, audioInput)
	if err != nil {
		return err
	}
	if data, err := exec.CommandContext(ctx, ffmpegBin, args...).CombinedOutput(); err != nil {
		if ctx.Err() != nil {
			return fmt.Errorf("对比视频合成超时或已取消，请稍后重试: %w", ctx.Err())
		}
		return fmt.Errorf("对比视频合成失败: %w (%s)", err, strings.TrimSpace(string(data)))
	}
	return nil
}
