package cliprender

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	DouyinWidth              = 1080
	DouyinHeight             = 1920
	DouyinFPS                = 30
	DouyinMaxClips           = 10
	DouyinMaxTotalDurationMs = 180_000
	DefaultAIComplianceText  = "内容由 AI 生成"
	DefaultSubtitleFontName  = "Noto Sans CJK SC"
	solidTitleCanvasColor    = "0x0E0F14"
	solidTitleVideoMaxHeight = 1240
)

// ClipInput describes one source segment to concatenate into the 9:16 output.
type ClipInput struct {
	Path       string `json:"path"`
	StartMs    int64  `json:"startMs,omitempty"`
	DurationMs int64  `json:"durationMs"`
	HasAudio   bool   `json:"hasAudio"`
}

// SubtitleCue represents one timed subtitle entry rendered via ASS.
type SubtitleCue struct {
	StartMs int64  `json:"startMs"`
	EndMs   int64  `json:"endMs"`
	Text    string `json:"text"`
	Style   string `json:"style,omitempty"`
}

// FlowerTextOverlay represents one timed drawtext overlay backed by a UTF-8 textfile.
type FlowerTextOverlay struct {
	Text        string `json:"text"`
	StartMs     int64  `json:"startMs"`
	EndMs       int64  `json:"endMs"`
	Position    string `json:"position,omitempty"`    // "top" | "center" | "bottom" | "title" | "subtitle"
	FontSize    int    `json:"fontSize,omitempty"`    // defaults to 64
	FontColor   string `json:"fontColor,omitempty"`   // defaults to "white"
	BoxColor    string `json:"boxColor,omitempty"`    // optional safe color (e.g. "black@0.45")
	StrokeWidth *int   `json:"strokeWidth,omitempty"` // defaults to 4; zero disables the outline
	StrokeColor string `json:"strokeColor,omitempty"` // defaults to "black@0.85"
	MarginY     int    `json:"marginY,omitempty"`     // optional pixel margin override
}

// ClipRenderSpec defines the Douyin 9:16 packaging render contract.
type ClipRenderSpec struct {
	Clips               []ClipInput         `json:"clips"`
	AspectMode          string              `json:"aspectMode"` // "crop" | "blur_bg" | "solid_title"
	Subtitles           []SubtitleCue       `json:"subtitles,omitempty"`
	FlowerTexts         []FlowerTextOverlay `json:"flowerTexts,omitempty"`
	BGMPath             string              `json:"bgmPath,omitempty"`
	VoiceVolume         float64             `json:"voiceVolume"` // 0.0 ~ 2.0
	BGMVolume           float64             `json:"bgmVolume"`   // 0.0 ~ 1.0 (fade in/out)
	AIComplianceEnabled bool                `json:"aiComplianceEnabled"`
	AIComplianceText    string              `json:"aiComplianceText,omitempty"` // default "内容由 AI 生成"
	FontPath            string              `json:"fontPath,omitempty"`         // auto-detect system Noto CJK font
	OutputPath          string              `json:"outputPath"`
}

// ValidationError represents a caller input error mapped to HTTP 400.
type ValidationError struct {
	Code    int
	Message string
}

func (e *ValidationError) Error() string { return e.Message }

func (e *ValidationError) StatusCode() int {
	if e.Code == 0 {
		return 400
	}
	return e.Code
}

func validationErr(format string, args ...any) error {
	return &ValidationError{Code: 400, Message: fmt.Sprintf(format, args...)}
}

var (
	safeColorPattern = regexp.MustCompile(`^(?:(?:white|black|yellow|red|green|blue|orange|gold|gray|grey|silver|cyan|magenta)|(?:#|0x)[0-9A-Fa-f]{6})(?:@(?:0(?:\.[0-9]+)?|1(?:\.0+)?))?$`)
	safeStylePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,32}$`)
)

// DefaultCJKFontCandidates lists common Noto Sans CJK and CJK fallback paths.
var DefaultCJKFontCandidates = []string{
	"/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
	"/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf",
	"/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
	"/usr/share/fonts/noto-cjk/NotoSansCJKsc-Regular.otf",
	"/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
	"/usr/share/fonts/truetype/noto/NotoSansCJKsc-Regular.otf",
	"/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
	"/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
	"/Library/Fonts/NotoSansCJKsc-Regular.otf",
	"/Library/Fonts/NotoSansSC-Regular.ttf",
	"/System/Library/Fonts/PingFang.ttc",
	"/System/Library/Fonts/STHeiti Medium.ttc",
	"/System/Library/Fonts/Hiragino Sans GB.ttc",
	"/System/Library/Fonts/STHeiti Light.ttc",
}

// DetectCJKFont returns explicit if provided and readable, otherwise the first available CJK font.
func DetectCJKFont(explicit string) string {
	if p := strings.TrimSpace(explicit); p != "" {
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
		return ""
	}
	for _, candidate := range DefaultCJKFontCandidates {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
}

// ValidateDouyinSpec checks all bounds and enum constraints before launching FFmpeg.
func ValidateDouyinSpec(spec ClipRenderSpec) (int64, error) {
	if len(spec.Clips) == 0 {
		return 0, validationErr("至少需要 1 段视频素材")
	}
	if len(spec.Clips) > DouyinMaxClips {
		return 0, validationErr("最多支持 %d 段视频拼接", DouyinMaxClips)
	}
	var totalMs int64
	for i, c := range spec.Clips {
		if strings.TrimSpace(c.Path) == "" {
			return 0, validationErr("第 %d 段视频缺少文件路径", i+1)
		}
		if c.StartMs < 0 {
			return 0, validationErr("第 %d 段视频起始时间不能为负数", i+1)
		}
		if c.DurationMs <= 0 {
			return 0, validationErr("第 %d 段视频时长必须大于 0", i+1)
		}
		if totalMs > math.MaxInt64-c.DurationMs {
			return 0, validationErr("成片总时长超出限制")
		}
		totalMs += c.DurationMs
	}
	if totalMs > DouyinMaxTotalDurationMs {
		return 0, validationErr("成片总时长不能超过 %d 秒", DouyinMaxTotalDurationMs/1000)
	}
	mode := normalizeAspectMode(spec.AspectMode)
	if mode != "crop" && mode != "blur_bg" && mode != "solid_title" {
		return 0, validationErr("不支持的竖屏适配模式: %s", spec.AspectMode)
	}
	if math.IsNaN(spec.VoiceVolume) || math.IsInf(spec.VoiceVolume, 0) || spec.VoiceVolume < 0 || spec.VoiceVolume > 2.0 {
		return 0, validationErr("人声音量需在 0.0–2.0 之间")
	}
	if math.IsNaN(spec.BGMVolume) || math.IsInf(spec.BGMVolume, 0) || spec.BGMVolume < 0 || spec.BGMVolume > 1.0 {
		return 0, validationErr("背景音乐音量需在 0.0–1.0 之间")
	}
	for i, cue := range spec.Subtitles {
		if cue.StartMs < 0 || cue.EndMs <= cue.StartMs || cue.EndMs > totalMs {
			return 0, validationErr("第 %d 条字幕时间越界", i+1)
		}
		if cue.Style != "" && !safeStylePattern.MatchString(cue.Style) {
			return 0, validationErr("第 %d 条字幕样式名无效", i+1)
		}
	}
	for i, ft := range spec.FlowerTexts {
		if ft.StartMs < 0 || ft.EndMs <= ft.StartMs || ft.EndMs > totalMs {
			return 0, validationErr("第 %d 条花字时间越界", i+1)
		}
		switch ft.Position {
		case "", "top", "center", "bottom", "title", "subtitle":
		default:
			return 0, validationErr("第 %d 条花字位置无效: %s", i+1, ft.Position)
		}
		if ft.FontSize < 0 || ft.FontSize > 240 {
			return 0, validationErr("第 %d 条花字字号无效", i+1)
		}
		if ft.FontColor != "" && !safeColorPattern.MatchString(ft.FontColor) {
			return 0, validationErr("第 %d 条花字颜色格式无效", i+1)
		}
		if ft.BoxColor != "" && !safeColorPattern.MatchString(ft.BoxColor) {
			return 0, validationErr("第 %d 条花字背景色格式无效", i+1)
		}
		if ft.StrokeWidth != nil && (*ft.StrokeWidth < 0 || *ft.StrokeWidth > 12) {
			return 0, validationErr("第 %d 条花字描边宽度无效", i+1)
		}
		if ft.StrokeColor != "" && !safeColorPattern.MatchString(ft.StrokeColor) {
			return 0, validationErr("第 %d 条花字描边颜色格式无效", i+1)
		}
	}
	if strings.TrimSpace(spec.OutputPath) == "" {
		return 0, validationErr("缺少输出文件路径")
	}
	return totalMs, nil
}

func normalizeAspectMode(mode string) string {
	m := strings.TrimSpace(mode)
	if m == "" {
		return "crop"
	}
	return m
}

func effectiveComplianceText(spec ClipRenderSpec) string {
	if !spec.AIComplianceEnabled {
		return ""
	}
	text := sanitizeOverlayText(spec.AIComplianceText)
	if text == "" {
		return DefaultAIComplianceText
	}
	return text
}

func sanitizeOverlayText(raw string) string {
	s := strings.ReplaceAll(raw, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	s = strings.ReplaceAll(s, "\x00", "")
	return strings.TrimSpace(s)
}

func escapeASSText(raw string) string {
	s := sanitizeOverlayText(raw)
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `{`, `\{`)
	s = strings.ReplaceAll(s, `}`, `\}`)
	s = strings.ReplaceAll(s, "\n", `\N`)
	return s
}

func formatASSTime(ms int64) string {
	if ms < 0 {
		ms = 0
	}
	cs := (ms / 10) % 100
	totalSec := ms / 1000
	sec := totalSec % 60
	totalMin := totalSec / 60
	min := totalMin % 60
	hour := totalMin / 60
	return fmt.Sprintf("%d:%02d:%02d.%02d", hour, min, sec, cs)
}

// buildDouyinASS formats timed subtitles as a standard ASS v4+ script for 1080x1920 vertical video.
func buildDouyinASS(cues []SubtitleCue, fontName string) string {
	if strings.TrimSpace(fontName) == "" {
		fontName = DefaultSubtitleFontName
	}
	var b strings.Builder
	b.WriteString("[Script Info]\n")
	b.WriteString("ScriptType: v4.00+\n")
	fmt.Fprintf(&b, "PlayResX: %d\n", DouyinWidth)
	fmt.Fprintf(&b, "PlayResY: %d\n", DouyinHeight)
	b.WriteString("WrapStyle: 0\n")
	b.WriteString("ScaledBorderAndShadow: yes\n\n")
	b.WriteString("[V4+ Styles]\n")
	b.WriteString("Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n")
	fmt.Fprintf(&b, "Style: Default,%s,52,&H00FFFFFF,&H000000FF,&H00111111,&H80000000,-1,0,0,0,100,100,0,0,1,4,2,2,64,64,220,1\n", fontName)
	fmt.Fprintf(&b, "Style: Title,%s,64,&H00FFFFFF,&H000000FF,&H00111111,&H80000000,-1,0,0,0,100,100,0,0,1,4,2,8,64,64,140,1\n\n", fontName)
	b.WriteString("[Events]\n")
	b.WriteString("Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")
	for _, cue := range cues {
		text := escapeASSText(cue.Text)
		if text == "" {
			continue
		}
		style := "Default"
		if cue.Style != "" && (cue.Style == "Default" || cue.Style == "Title") {
			style = cue.Style
		}
		fmt.Fprintf(&b, "Dialogue: 0,%s,%s,%s,,0,0,0,,%s\n",
			formatASSTime(cue.StartMs), formatASSTime(cue.EndMs), style, text)
	}
	return b.String()
}

func aspectFilterChain(inputLabel, outputLabel, mode string, clipIndex int) []string {
	switch mode {
	case "blur_bg":
		bg := fmt.Sprintf("bg%d", clipIndex)
		fg := fmt.Sprintf("fg%d", clipIndex)
		bgo := fmt.Sprintf("bgo%d", clipIndex)
		fgo := fmt.Sprintf("fgo%d", clipIndex)
		return []string{
			fmt.Sprintf("[%s]setpts=PTS-STARTPTS,split=2[%s][%s]", inputLabel, bg, fg),
			fmt.Sprintf("[%s]scale=%d:%d:force_original_aspect_ratio=increase,crop=%d:%d,boxblur=20:5,setsar=1[%s]", bg, DouyinWidth, DouyinHeight, DouyinWidth, DouyinHeight, bgo),
			fmt.Sprintf("[%s]scale=%d:%d:force_original_aspect_ratio=decrease,setsar=1[%s]", fg, DouyinWidth, DouyinHeight, fgo),
			fmt.Sprintf("[%s][%s]overlay=(W-w)/2:(H-h)/2,fps=%d,format=yuv420p[%s]", bgo, fgo, DouyinFPS, outputLabel),
		}
	case "solid_title":
		return []string{
			fmt.Sprintf("[%s]setpts=PTS-STARTPTS,scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2:color=%s,setsar=1,fps=%d,format=yuv420p[%s]",
				inputLabel, DouyinWidth, solidTitleVideoMaxHeight, DouyinWidth, DouyinHeight, solidTitleCanvasColor, DouyinFPS, outputLabel),
		}
	default: // "crop"
		return []string{
			fmt.Sprintf("[%s]setpts=PTS-STARTPTS,scale=%d:%d:force_original_aspect_ratio=increase,crop=%d:%d,setsar=1,fps=%d,format=yuv420p[%s]",
				inputLabel, DouyinWidth, DouyinHeight, DouyinWidth, DouyinHeight, DouyinFPS, outputLabel),
		}
	}
}

func flowerPositionExpr(ft FlowerTextOverlay) (string, string) {
	margin := ft.MarginY
	switch ft.Position {
	case "top", "title":
		if margin <= 0 {
			margin = 140
		}
		return "(w-text_w)/2", strconv.Itoa(margin)
	case "center":
		return "(w-text_w)/2", "(h-text_h)/2"
	case "subtitle":
		if margin <= 0 {
			margin = 240
		}
		return "(w-text_w)/2", strconv.Itoa(margin)
	default: // "bottom"
		if margin <= 0 {
			margin = 340
		}
		return "(w-text_w)/2", fmt.Sprintf("h-text_h-%d", margin)
	}
}

type douyinBuildPlan struct {
	args       []string
	assContent string
	textFiles  map[string]string
	totalMs    int64
}

// buildDouyinPlan constructs FFmpeg arguments and sidecar UTF-8 files without touching the filesystem.
func buildDouyinPlan(spec ClipRenderSpec, stagedFontName, partialOut string) (douyinBuildPlan, error) {
	totalMs, err := ValidateDouyinSpec(spec)
	if err != nil {
		return douyinBuildPlan{}, err
	}
	mode := normalizeAspectMode(spec.AspectMode)
	plan := douyinBuildPlan{
		textFiles: map[string]string{},
		totalMs:   totalMs,
	}

	args := []string{
		"-hide_banner", "-loglevel", "error", "-nostdin", "-y",
		"-progress", "pipe:1", "-nostats",
	}
	var filters []string
	var concatInputs []string

	for i, clip := range spec.Clips {
		if clip.StartMs > 0 {
			args = append(args, "-ss", seconds(clip.StartMs))
		}
		args = append(args, "-t", seconds(clip.DurationMs), "-i", clip.Path)

		cvLabel := fmt.Sprintf("cv%d", i)
		filters = append(filters, aspectFilterChain(fmt.Sprintf("%d:v:0", i), cvLabel, mode, i)...)

		caLabel := fmt.Sprintf("ca%d", i)
		if clip.HasAudio {
			filters = append(filters, fmt.Sprintf("[%d:a:0]asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,apad,atrim=duration=%s[%s]", i, seconds(clip.DurationMs), caLabel))
		} else {
			filters = append(filters, fmt.Sprintf("anullsrc=r=48000:cl=stereo:d=%s[%s]", seconds(clip.DurationMs), caLabel))
		}
		concatInputs = append(concatInputs, fmt.Sprintf("[%s][%s]", cvLabel, caLabel))
	}

	lastV := "cv0"
	voiceIn := "ca0"
	if len(spec.Clips) > 1 {
		filters = append(filters, fmt.Sprintf("%sconcat=n=%d:v=1:a=1[catv][cata]", strings.Join(concatInputs, ""), len(spec.Clips)))
		lastV = "catv"
		voiceIn = "cata"
	}

	if len(spec.Subtitles) > 0 {
		ass := buildDouyinASS(spec.Subtitles, DefaultSubtitleFontName)
		plan.assContent = ass
		assFilter := "ass=captions.ass"
		if stagedFontName != "" {
			assFilter += ":fontsdir=fonts"
		}
		filters = append(filters, fmt.Sprintf("[%s]%s[subv]", lastV, assFilter))
		lastV = "subv"
	}

	for i, ft := range spec.FlowerTexts {
		text := sanitizeOverlayText(ft.Text)
		if text == "" {
			continue
		}
		fname := fmt.Sprintf("flower_%d.txt", i)
		plan.textFiles[fname] = text
		fontSize := ft.FontSize
		if fontSize <= 0 {
			fontSize = 64
		}
		fontColor := ft.FontColor
		if fontColor == "" {
			fontColor = "white"
		}
		strokeWidth := 4
		if ft.StrokeWidth != nil {
			strokeWidth = *ft.StrokeWidth
		}
		strokeColor := ft.StrokeColor
		if strokeColor == "" {
			strokeColor = "black@0.85"
		}
		xExpr, yExpr := flowerPositionExpr(ft)
		var opts []string
		if stagedFontName != "" {
			opts = append(opts, "fontfile="+stagedFontName)
		}
		opts = append(opts,
			"textfile="+fname,
			"reload=0",
			"expansion=none",
			"fontsize="+strconv.Itoa(fontSize),
			"fontcolor="+fontColor,
			"x="+xExpr,
			"y="+yExpr,
			fmt.Sprintf("enable='between(t,%s,%s)'", seconds(ft.StartMs), seconds(ft.EndMs)),
		)
		if strokeWidth > 0 {
			opts = append(opts, "borderw="+strconv.Itoa(strokeWidth), "bordercolor="+strokeColor)
		}
		if ft.BoxColor != "" {
			opts = append(opts, "box=1", "boxcolor="+ft.BoxColor, "boxborderw=14")
		}
		nextV := fmt.Sprintf("ftv%d", i)
		filters = append(filters, fmt.Sprintf("[%s]drawtext=%s[%s]", lastV, strings.Join(opts, ":"), nextV))
		lastV = nextV
	}

	if compliance := effectiveComplianceText(spec); compliance != "" {
		plan.textFiles["compliance.txt"] = compliance
		var opts []string
		if stagedFontName != "" {
			opts = append(opts, "fontfile="+stagedFontName)
		}
		opts = append(opts,
			"textfile=compliance.txt",
			"reload=0",
			"expansion=none",
			"fontsize=28",
			"fontcolor=white@0.85",
			"box=1",
			"boxcolor=black@0.45",
			"boxborderw=10",
			"x=36",
			"y=h-th-36",
		)
		filters = append(filters, fmt.Sprintf("[%s]drawtext=%s[outv]", lastV, strings.Join(opts, ":")))
		lastV = "outv"
	} else {
		filters = append(filters, fmt.Sprintf("[%s]null[outv]", lastV))
		lastV = "outv"
	}

	voiceVol := spec.VoiceVolume
	if spec.BGMPath != "" {
		bgmIdx := len(spec.Clips)
		args = append(args, "-stream_loop", "-1", "-i", spec.BGMPath)
		totalSec := float64(totalMs) / 1000.0
		fadeIn := math.Min(1.5, totalSec/4.0)
		fadeOut := math.Min(2.0, totalSec/4.0)
		fadeOutStart := math.Max(0, totalSec-fadeOut)
		filters = append(filters, fmt.Sprintf("[%s]volume=%.4f[voice]", voiceIn, voiceVol))
		filters = append(filters, fmt.Sprintf("[%d:a:0]asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,atrim=duration=%s,volume=%.4f,afade=t=in:st=0:d=%.3f,afade=t=out:st=%.3f:d=%.3f[bgm]",
			bgmIdx, seconds(totalMs), spec.BGMVolume, fadeIn, fadeOutStart, fadeOut))
		filters = append(filters, "[voice][bgm]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:level=0[outa]")
	} else {
		filters = append(filters, fmt.Sprintf("[%s]volume=%.4f,alimiter=limit=0.95:level=0[outa]", voiceIn, voiceVol))
	}

	args = append(args,
		"-filter_complex_threads", "2",
		"-filter_complex", strings.Join(filters, ";"),
		"-map", "["+lastV+"]",
		"-map", "[outa]",
		"-t", seconds(totalMs),
		"-c:v", "libx264", "-preset", "fast", "-crf", "20",
		"-pix_fmt", "yuv420p", "-r", strconv.Itoa(DouyinFPS),
		"-threads", "2",
		"-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
		"-movflags", "+faststart",
		partialOut,
	)
	plan.args = args
	return plan, nil
}

// stageFont links the selected font into workDir so filter expressions stay path-safe.
func stageFont(workDir, fontPath string) (string, error) {
	if fontPath == "" {
		return "", nil
	}
	ext := strings.ToLower(filepath.Ext(fontPath))
	if ext == "" {
		ext = ".ttf"
	}
	stagedName := "font" + ext
	dst := filepath.Join(workDir, stagedName)
	if err := os.Symlink(fontPath, dst); err != nil {
		// Fall back to copying on filesystems without symlink support.
		data, readErr := os.ReadFile(fontPath)
		if readErr != nil {
			return "", readErr
		}
		if writeErr := os.WriteFile(dst, data, 0600); writeErr != nil {
			return "", writeErr
		}
	}
	fontsDir := filepath.Join(workDir, "fonts")
	if err := os.MkdirAll(fontsDir, 0700); err != nil {
		return "", err
	}
	assFontDst := filepath.Join(fontsDir, filepath.Base(fontPath))
	if err := os.Symlink(fontPath, assFontDst); err != nil {
		if data, readErr := os.ReadFile(fontPath); readErr == nil {
			_ = os.WriteFile(assFontDst, data, 0600)
		}
	}
	return stagedName, nil
}

func parseProgressLine(line string, totalMs int64) (percent int, done bool, ok bool) {
	key, val, found := strings.Cut(strings.TrimSpace(line), "=")
	if !found || totalMs <= 0 {
		return 0, false, false
	}
	switch key {
	case "out_time_us", "out_time_ms":
		us, err := strconv.ParseInt(strings.TrimSpace(val), 10, 64)
		if err != nil || us < 0 {
			return 0, false, false
		}
		pct := int(us * 100 / (totalMs * 1000))
		if pct > 99 {
			pct = 99
		}
		return pct, false, true
	case "progress":
		if strings.TrimSpace(val) == "end" {
			return 100, true, true
		}
	}
	return 0, false, false
}

func runWithProgress(ctx context.Context, binary string, args []string, dir string, totalMs int64, onProgress func(percent int)) error {
	cmd := exec.CommandContext(ctx, binary, args...)
	cmd.Dir = dir
	cmd.WaitDelay = 3 * time.Second
	configureProcess(cmd)

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderrBuf := &tailBuffer{limit: 64 * 1024}
	cmd.Stderr = stderrBuf

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("启动媒体处理失败: %w", err)
	}

	lastPercent := -1
	emit := func(p int) {
		if onProgress == nil {
			return
		}
		if p < 0 {
			p = 0
		}
		if p > 100 {
			p = 100
		}
		if p > lastPercent {
			lastPercent = p
			onProgress(p)
		}
	}

	scanner := bufio.NewScanner(stdout)
	for scanner.Scan() {
		if pct, done, ok := parseProgressLine(scanner.Text(), totalMs); ok {
			if done {
				emit(100)
			} else {
				emit(pct)
			}
		}
	}
	_, _ = io.Copy(io.Discard, stdout)

	waitErr := cmd.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if waitErr != nil {
		msg := strings.TrimSpace(string(stderrBuf.data))
		if msg != "" {
			return fmt.Errorf("媒体处理失败: %w: %s", waitErr, msg)
		}
		return fmt.Errorf("媒体处理失败: %w", waitErr)
	}
	emit(100)
	return nil
}

func moveFileAtomic(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return err
	}
	if err := os.Rename(src, dst); err == nil {
		return nil
	}
	// Cross-device fallback: copy into sibling temp file then rename.
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	tmp, err := os.CreateTemp(filepath.Dir(dst), ".douyin-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	ok := false
	defer func() {
		if !ok {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := io.Copy(tmp, in); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, dst); err != nil {
		return err
	}
	ok = true
	return nil
}

// RenderDouyinClip packages 1..10 clips into a 1080x1920 30fps yuv420p H.264+AAC MP4.
func RenderDouyinClip(ctx context.Context, ffmpegBin string, spec ClipRenderSpec, onProgress func(percent int)) error {
	if _, err := ValidateDouyinSpec(spec); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if strings.TrimSpace(ffmpegBin) == "" {
		ffmpegBin = "ffmpeg"
	}

	workDir, err := os.MkdirTemp("", "cliprender-douyin-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(workDir)

	needsText := len(spec.Subtitles) > 0 || len(spec.FlowerTexts) > 0 || spec.AIComplianceEnabled
	var stagedFont string
	if needsText {
		fontPath := DetectCJKFont(spec.FontPath)
		if fontPath != "" {
			if staged, stageErr := stageFont(workDir, fontPath); stageErr == nil {
				stagedFont = staged
			}
		}
	}

	partialPath := filepath.Join(workDir, "output.partial.mp4")
	plan, err := buildDouyinPlan(spec, stagedFont, partialPath)
	if err != nil {
		return err
	}
	if plan.assContent != "" {
		if err := os.WriteFile(filepath.Join(workDir, "captions.ass"), []byte(plan.assContent), 0600); err != nil {
			return err
		}
	}
	for name, content := range plan.textFiles {
		if err := os.WriteFile(filepath.Join(workDir, name), []byte(content), 0600); err != nil {
			return err
		}
	}

	if err := runWithProgress(ctx, ffmpegBin, plan.args, workDir, plan.totalMs, onProgress); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	info, err := os.Stat(partialPath)
	if err != nil || info.Size() == 0 {
		return errors.New("成片渲染输出为空")
	}
	return moveFileAtomic(partialPath, spec.OutputPath)
}
