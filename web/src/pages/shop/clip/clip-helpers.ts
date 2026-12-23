import { DOUYIN_MAX_CLIPS, DOUYIN_MAX_TOTAL_DURATION_MS, type ShopClipAspectMode, type ShopClipFlowerPosition, type ShopClipSubtitleCue } from "@/services/api/clip";

export interface ClipSegmentDraft {
    key: string;
    resourceId: string;
    title: string;
    trimStartMs: number;
    trimEndMs: number;
    durationMs: number;
}

export interface ClipLimitsCheck {
    totalDurationMs: number;
    overDuration: boolean;
    overClips: boolean;
    emptyClips: boolean;
    invalidDuration: boolean;
    canRender: boolean;
    blockReason?: string;
}

export interface FlowerStylePreset {
    id: string;
    label: string;
    fontColor: string;
    boxColor: string;
    previewBg: string;
    previewFg: string;
}

export const FLOWER_STYLE_PRESETS: FlowerStylePreset[] = [
    { id: "classic_white", label: "经典白字黑边", fontColor: "white", boxColor: "", previewBg: "transparent", previewFg: "#ffffff" },
    { id: "viral_yellow", label: "爆款亮黄黑框", fontColor: "yellow", boxColor: "black@0.55", previewBg: "rgba(0,0,0,0.55)", previewFg: "#facc15" },
    { id: "promo_orange", label: "促销橙字深底", fontColor: "orange", boxColor: "black@0.65", previewBg: "rgba(0,0,0,0.65)", previewFg: "#fb923c" },
    { id: "clean_gold", label: "金标黑底条", fontColor: "gold", boxColor: "black@0.45", previewBg: "rgba(0,0,0,0.45)", previewFg: "#f59e0b" },
];

export const FLOWER_POSITION_OPTIONS: Array<{ value: ShopClipFlowerPosition; label: string }> = [
    { value: "top", label: "顶部" },
    { value: "title", label: "标题位" },
    { value: "center", label: "居中" },
    { value: "subtitle", label: "副标题位" },
    { value: "bottom", label: "底部" },
];

export const FLOWER_FONT_COLOR_OPTIONS: Array<{ value: string; label: string }> = [
    { value: "white", label: "纯白" },
    { value: "yellow", label: "亮黄" },
    { value: "gold", label: "暖金" },
    { value: "orange", label: "活力橙" },
    { value: "red", label: "促销红" },
    { value: "cyan", label: "青蓝" },
    { value: "black", label: "纯黑" },
];

export const DEFAULT_FLOWER_STROKE_WIDTH = 4;
export const DEFAULT_FLOWER_STROKE_COLOR = "black@0.85";

export const FLOWER_BOX_COLOR_OPTIONS: Array<{ value: string; label: string }> = [
    { value: "", label: "无底框" },
    { value: "black@0.45", label: "半透黑底（45%）" },
    { value: "black@0.65", label: "深透黑底（65%）" },
    { value: "black@0.85", label: "实感黑底（85%）" },
    { value: "red@0.65", label: "促销红底（65%）" },
    { value: "orange@0.65", label: "暖橙底（65%）" },
];

export const FLOWER_STROKE_COLOR_OPTIONS: Array<{ value: string; label: string }> = [
    { value: "black@0.85", label: "深黑描边（85%）" },
    { value: "black", label: "纯黑描边" },
    { value: "black@0.55", label: "半透黑边（55%）" },
    { value: "white@0.85", label: "柔白描边（85%）" },
    { value: "white", label: "纯白描边" },
    { value: "red@0.85", label: "促销红边（85%）" },
    { value: "orange@0.85", label: "活力橙边（85%）" },
    { value: "gold@0.85", label: "暖金描边（85%）" },
    { value: "yellow@0.85", label: "亮黄描边（85%）" },
];

export const ASPECT_MODE_OPTIONS: Array<{ value: ShopClipAspectMode; label: string; desc: string }> = [
    { value: "crop", label: "居中裁切", desc: "铺满 9:16 竖屏" },
    { value: "blur_bg", label: "模糊背景", desc: "完整保留原画面" },
    { value: "solid_title", label: "纯色标题框", desc: "留出上下标题区" },
];

export function effectiveSegmentDurationMs(segment: Pick<ClipSegmentDraft, "trimStartMs" | "trimEndMs" | "durationMs">): number {
    if (segment.durationMs > 0) return Math.round(segment.durationMs);
    if (segment.trimEndMs > segment.trimStartMs) return Math.round(segment.trimEndMs - segment.trimStartMs);
    return 0;
}

export function validateClipLimits(segments: ClipSegmentDraft[]): ClipLimitsCheck {
    const totalDurationMs = segments.reduce((sum, seg) => sum + Math.max(0, effectiveSegmentDurationMs(seg)), 0);
    const emptyClips = segments.length === 0;
    const overClips = segments.length > DOUYIN_MAX_CLIPS;
    const overDuration = totalDurationMs > DOUYIN_MAX_TOTAL_DURATION_MS;
    const invalidDuration = segments.some((seg) => effectiveSegmentDurationMs(seg) <= 0);

    let blockReason: string | undefined;
    if (emptyClips) {
        blockReason = "请至少添加 1 段视频素材";
    } else if (overClips) {
        blockReason = `最多支持 ${DOUYIN_MAX_CLIPS} 段视频拼接（当前 ${segments.length} 段）`;
    } else if (overDuration) {
        blockReason = `总时长超过 ${DOUYIN_MAX_TOTAL_DURATION_MS / 1000} 秒限制（当前 ${(totalDurationMs / 1000).toFixed(1)} 秒）`;
    } else if (invalidDuration) {
        blockReason = "存在时长待探测的视频片段，请等待加载或手动填写大于 0 秒的时长";
    }

    return {
        totalDurationMs,
        overDuration,
        overClips,
        emptyClips,
        invalidDuration,
        canRender: !blockReason,
        blockReason,
    };
}

export function formatDurationCompact(ms?: number): string {
    if (!ms || ms <= 0) return "00:00";
    const totalSec = Math.round(ms / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function formatSrtTime(ms: number): string {
    const clamped = Math.max(0, Math.round(ms));
    const hours = Math.floor(clamped / 3_600_000);
    const minutes = Math.floor((clamped % 3_600_000) / 60_000);
    const seconds = Math.floor((clamped % 60_000) / 1000);
    const millis = clamped % 1000;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

function parseSrtTimestamp(raw: string): number | null {
    const match = raw.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
    if (!match) return null;
    const [, h, m, s, ms] = match;
    const millis = Number(ms.padEnd(3, "0").slice(0, 3));
    return (Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000 + millis;
}

export function formatSubtitleSRT(cues: ShopClipSubtitleCue[]): string {
    return cues
        .filter((cue) => cue.text.trim().length > 0 && cue.endMs > cue.startMs)
        .map((cue, idx) => `${idx + 1}\n${formatSrtTime(cue.startMs)} --> ${formatSrtTime(cue.endMs)}\n${cue.text.trim()}`)
        .join("\n\n");
}

/**
 * 解析 SRT 时间轴文本；若用户粘贴的是纯文本行，则按总时长均匀切分并限制在 totalDurationMs 内。
 */
export function parseSubtitleText(raw: string, totalDurationMs: number): ShopClipSubtitleCue[] {
    const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
    if (!normalized) return [];

    const maxMs = Math.max(1000, Math.round(totalDurationMs || 0));
    const blocks = normalized.split(/\n{2,}/);
    const srtCues: ShopClipSubtitleCue[] = [];
    let matchedSrt = false;

    for (const block of blocks) {
        const lines = block
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean);
        if (lines.length < 2) continue;
        const timeLineIdx = lines.findIndex((line) => line.includes("-->"));
        if (timeLineIdx < 0) continue;
        const [startRaw, endRaw] = lines[timeLineIdx].split("-->");
        const startMs = parseSrtTimestamp(startRaw ?? "");
        const endMs = parseSrtTimestamp(endRaw ?? "");
        const text = lines
            .slice(timeLineIdx + 1)
            .join("\n")
            .trim();
        if (startMs === null || endMs === null || !text) continue;
        matchedSrt = true;
        const clampedStart = Math.max(0, Math.min(startMs, maxMs - 100));
        const clampedEnd = Math.max(clampedStart + 100, Math.min(endMs, maxMs));
        if (clampedEnd > clampedStart) {
            srtCues.push({ startMs: clampedStart, endMs: clampedEnd, text, style: "Default" });
        }
    }

    if (matchedSrt) {
        return srtCues;
    }

    const plainLines = normalized
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    if (plainLines.length === 0) return [];
    const sliceMs = maxMs / plainLines.length;
    return plainLines.map((text, index) => {
        const startMs = Math.round(index * sliceMs);
        const endMs = index === plainLines.length - 1 ? maxMs : Math.max(startMs + 100, Math.round((index + 1) * sliceMs));
        return {
            startMs,
            endMs: Math.min(endMs, maxMs),
            text,
            style: "Default",
        };
    });
}
