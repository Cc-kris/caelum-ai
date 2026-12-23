import { http } from "@/services/api/request";
import type {
    MergeVideoReplicationRunRequest,
    SuggestedSegment,
    VideoReplicationProject,
    VideoReplicationQuoteResult,
    VideoReplicationRun,
    VideoReplicationRunDetail,
    VideoReplicationSegmentInput,
    VideoReplicationStatus,
} from "@/services/api/video-replication";
import { parseShopScriptProductInfo, parseShopScriptShots, type ShopScriptShot } from "@/services/api/viral-plan";

export const MAX_VIDEO_SIZE_BYTES = 500 * 1024 * 1024;
export const MAX_VIDEO_DURATION_MS = 120_000;
export const MIN_VOICE_DURATION_MS = 5_000;
export const MAX_VOICE_DURATION_MS = 30_000;
export const MAX_VOICE_SIZE_BYTES = 10 * 1024 * 1024;
export const MAX_PRODUCT_IMAGES = 5;
export const MIN_SEGMENTS = 1;
export const MAX_SEGMENTS = 15;

export interface UploadedMediaItem {
    resourceId: string;
    name: string;
    url: string;
    sizeBytes?: number;
    durationMs?: number;
    width?: number;
    height?: number;
    paddedPreviewUrl?: string;
}

export interface SegmentDraft {
    key: string;
    segmentIndex: number;
    startSec: number;
    endSec: number;
    shotType: string;
    prompt: string;
    scriptText: string;
    productResourceId: string;
    padProductImage: boolean;
    videoModelId: string;
}

export type SegmentsSource = "default" | "script" | "analysis" | "custom";
export type ComparisonLayout = "side_by_side" | "top_bottom";

export interface ResolveSegmentsAfterImportInput {
    currentSource: SegmentsSource;
    currentSegments: SegmentDraft[];
    referenceDurationMs?: number | null;
    productName?: string;
    defaultModelId?: string;
    defaultProductResourceId?: string;
    maxSegments?: number;
    maxDurationMs?: number;
}

export interface ResolveSegmentsAfterImportResult {
    nextSegments: SegmentDraft[];
    nextSource: SegmentsSource;
    preserved: boolean;
    durationWarning: string | null;
}

/**
 * 导入或替换参考视频时决定是否保留现有分镜草稿。
 * 剧本导入（script）与用户自定义编辑（custom）分镜绝不被默认模板覆盖；
 * 若参考片时长与当前分镜累计时长差异明显，返回告警提示由用户决定是否调整。
 */
export function resolveSegmentsAfterReferenceImport(input: ResolveSegmentsAfterImportInput): ResolveSegmentsAfterImportResult {
    const shouldPreserve = (input.currentSource === "script" || input.currentSource === "custom") && input.currentSegments.length > 0;
    if (shouldPreserve) {
        const refDurationSec = input.referenceDurationMs && input.referenceDurationMs > 0 ? Math.round((input.referenceDurationMs / 1000) * 10) / 10 : 0;
        const segmentsTotalSec =
            Math.round(
                input.currentSegments.reduce((sum, seg) => {
                    const dur = Number.isFinite(seg.endSec) && Number.isFinite(seg.startSec) ? seg.endSec - seg.startSec : 0;
                    return sum + Math.max(0.5, dur);
                }, 0) * 10,
            ) / 10;
        let durationWarning: string | null = null;
        if (refDurationSec > 0 && segmentsTotalSec > 0 && Math.abs(segmentsTotalSec - refDurationSec) > 1) {
            const sourceLabel = input.currentSource === "script" ? "剧本分镜" : "已编辑分镜";
            durationWarning = `已保留${sourceLabel}（累计 ${segmentsTotalSec}s），与参考视频时长（${refDurationSec}s）存在差异，请按需在「分段与音色」中调整各段时长。`;
        }
        return {
            nextSegments: input.currentSegments,
            nextSource: input.currentSource,
            preserved: true,
            durationWarning,
        };
    }

    return {
        nextSegments: makeDefaultSegments(input.referenceDurationMs || 15_000, input.productName, input.defaultModelId, input.defaultProductResourceId, input.maxSegments, input.maxDurationMs),
        nextSource: "default",
        preserved: false,
        durationWarning: null,
    };
}

/** 严格校验 Run 是否归属当前打开的复刻项目，避免跨项目深链混用数据与 SSE。 */
export function isRunBelongsToProject(run: Pick<VideoReplicationRun, "projectId"> | null | undefined, projectId?: string | null): boolean {
    const expected = (projectId || "").trim();
    const actual = (run?.projectId || "").trim();
    if (!expected || !actual) return false;
    return actual === expected;
}

/** 构造合片请求体：用户未主动选择布局时省略 layout 字段，交由后端应用站点默认设置。 */
export function buildMergeRunPayload(params: { userSelectedLayout?: ComparisonLayout; leftLabel?: string; rightLabel?: string }): MergeVideoReplicationRunRequest {
    const payload: MergeVideoReplicationRunRequest = {
        leftLabel: params.leftLabel ?? "原片",
        rightLabel: params.rightLabel ?? "复刻",
    };
    if (params.userSelectedLayout === "side_by_side" || params.userSelectedLayout === "top_bottom") {
        payload.layout = params.userSelectedLayout;
    }
    return payload;
}

export interface QuoteSignatureInput {
    projectId?: string | null;
    defaultVideoModelId?: string | null;
    voiceId?: string | null;
    segments: ReadonlyArray<Pick<VideoReplicationSegmentInput, "segmentIndex" | "videoModelId" | "durationMs" | "productResourceId">>;
}

/** 生成用于报价防乱序与一致性校验的稳定输入签名。 */
export function buildQuoteRequestSignature(input: QuoteSignatureInput): string {
    const projectId = (input.projectId || "").trim();
    const modelId = (input.defaultVideoModelId || "").trim();
    const voiceId = (input.voiceId || "").trim();
    const segPart = input.segments.map((s) => `${s.segmentIndex}:${s.videoModelId || ""}:${s.durationMs || 0}:${s.productResourceId || ""}`).join("|");
    return `${projectId}::${modelId}::${voiceId}::${segPart}`;
}

export interface QuoteLaunchGuardInput {
    hasProject: boolean;
    hasModel: boolean;
    hasSegments: boolean;
    quoteLoading: boolean;
    quoteError: string | null;
    quote: VideoReplicationQuoteResult | null;
    quoteSignature: string;
    currentSignature: string;
}

/** 启动付费复刻任务前的报价就绪守卫。 */
export function evaluateLaunchQuoteGuard(input: QuoteLaunchGuardInput): { ready: boolean; reason: string | null } {
    if (!input.hasModel) {
        return { ready: false, reason: "请先选择视频生成模型" };
    }
    if (!input.hasSegments) {
        return { ready: false, reason: "请至少配置 1 段有效分镜" };
    }
    if (!input.hasProject) {
        return { ready: false, reason: "请先保存项目或上传参考视频后再获取报价并启动复刻" };
    }
    if (input.quoteLoading) {
        return { ready: false, reason: "正在计算当前配置报价，请稍候" };
    }
    if (input.quoteError) {
        return { ready: false, reason: `报价获取失败：${input.quoteError}` };
    }
    if (!input.quote) {
        return { ready: false, reason: "尚未获取当前配置的积分报价，请点击「刷新报价」" };
    }
    if (!input.currentSignature || input.quoteSignature !== input.currentSignature) {
        return { ready: false, reason: "配置已变更，正在等待最新报价" };
    }
    if (!input.quote.sufficient) {
        return { ready: false, reason: "可用积分不足，请充值后再启动复刻" };
    }
    return { ready: true, reason: null };
}

export const SHOT_TYPE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
    { value: "close_up", label: "特写" },
    { value: "medium_close", label: "近景" },
    { value: "medium", label: "中景" },
    { value: "wide", label: "全景" },
    { value: "overhead", label: "俯拍" },
    { value: "handheld", label: "手持跟拍" },
];

export function formatDurationMs(ms?: number | null): string {
    if (!ms || !Number.isFinite(ms) || ms <= 0) return "00:00";
    const totalSeconds = Math.max(0, Math.round(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatDurationSec(seconds?: number | null): string {
    if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "00:00";
    return formatDurationMs(seconds * 1000);
}

export function formatBytes(bytes?: number | null): string {
    if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
}

export function statusDisplay(status?: VideoReplicationStatus | null): { label: string; tone: "neutral" | "info" | "ok" | "warn" | "danger" } {
    switch (status) {
        case "draft":
            return { label: "草稿", tone: "neutral" };
        case "pending":
            return { label: "待调度", tone: "neutral" };
        case "queued":
            return { label: "排队中", tone: "info" };
        case "running":
            return { label: "执行中", tone: "info" };
        case "succeeded":
        case "completed":
            return { label: "已完成", tone: "ok" };
        case "failed":
            return { label: "失败", tone: "danger" };
        case "canceled":
            return { label: "已取消", tone: "warn" };
        default:
            return { label: status || "未知", tone: "neutral" };
    }
}

export function makeDefaultSegments(totalDurationMs: number, productName?: string, defaultModelId?: string, defaultProductResourceId?: string, maxSegments: number = MAX_SEGMENTS, maxDurationMs: number = MAX_VIDEO_DURATION_MS): SegmentDraft[] {
    const safeMaxSegments = Math.max(MIN_SEGMENTS, Math.min(MAX_SEGMENTS, maxSegments || MAX_SEGMENTS));
    const safeMaxDurationMs = Math.max(1000, Math.min(MAX_VIDEO_DURATION_MS, maxDurationMs || MAX_VIDEO_DURATION_MS));
    const safeDurationMs = totalDurationMs > 0 ? Math.min(totalDurationMs, safeMaxDurationMs) : Math.min(15_000, safeMaxDurationMs);
    const count = Math.max(1, Math.min(safeMaxSegments, Math.ceil(safeDurationMs / 5000)));
    const segDurSec = Math.max(1, Math.round(safeDurationMs / count / 1000));
    const productLabel = productName?.trim() || "主推商品";
    return Array.from({ length: count }, (_, idx) => {
        const startSec = idx * segDurSec;
        const endSec = idx === count - 1 ? Math.max(startSec + 1, Math.round(safeDurationMs / 1000)) : startSec + segDurSec;
        return {
            key: `seg-${idx}-${Date.now()}`,
            segmentIndex: idx,
            startSec,
            endSec,
            shotType: idx === 0 ? "medium_close" : idx === count - 1 ? "close_up" : "medium",
            prompt: `复刻第 ${idx + 1} 段镜头节奏与光影，自然展示「${productLabel}」外观与核心卖点`,
            scriptText: "",
            productResourceId: defaultProductResourceId || "",
            padProductImage: true,
            videoModelId: defaultModelId || "",
        };
    });
}

export function suggestedToDrafts(suggested: SuggestedSegment[], defaultModelId?: string, defaultProductResourceId?: string, maxSegments: number = MAX_SEGMENTS): SegmentDraft[] {
    const safeMaxSegments = Math.max(MIN_SEGMENTS, Math.min(MAX_SEGMENTS, maxSegments || MAX_SEGMENTS));
    return suggested.slice(0, safeMaxSegments).map((seg, idx) => ({
        key: `seg-${idx}-${Date.now()}`,
        segmentIndex: idx,
        startSec: Math.max(0, Math.round((seg.startMs / 1000) * 10) / 10),
        endSec: Math.max(0.5, Math.round((seg.endMs / 1000) * 10) / 10),
        shotType: seg.shotType || (idx === 0 ? "medium_close" : "medium"),
        prompt: seg.prompt || `复刻第 ${idx + 1} 段镜头节奏`,
        scriptText: seg.scriptText || "",
        productResourceId: defaultProductResourceId || "",
        padProductImage: true,
        videoModelId: defaultModelId || "",
    }));
}

/** 严格读取后端返回的 packageVerified 布尔值，缺失时仅从 briefJson.packageVerified 读取，绝不凭文本非空推断。 */
export function extractPackageVerifiedFromProject(project?: Pick<VideoReplicationProject, "packageVerified" | "briefJson"> | null): boolean {
    if (!project) return false;
    if (typeof project.packageVerified === "boolean") {
        return project.packageVerified;
    }
    if (!project.briefJson?.trim()) return false;
    try {
        const parsed = JSON.parse(project.briefJson) as Record<string, unknown>;
        return parsed?.packageVerified === true;
    } catch {
        return false;
    }
}

export interface MergeFeedbackResult {
    level: "success" | "warning";
    message: string;
    hideComparisonDownload: boolean;
}

/** 根据后端 MergeVideoReplicationRun 返回的 mergeStatus / comparisonStatus / comparisonError 生成显式反馈。 */
export function resolveMergeFeedback(detail: Pick<VideoReplicationRunDetail, "mergeStatus" | "comparisonStatus" | "comparisonError">): MergeFeedbackResult {
    if (detail.comparisonStatus === "succeeded") {
        return {
            level: "success",
            message: "已完成成片与并排对比视频合成",
            hideComparisonDownload: false,
        };
    }
    if (detail.comparisonStatus === "failed") {
        const reason = detail.comparisonError?.trim();
        return {
            level: "warning",
            message: reason ? `合片成功，但并排对比生成失败：${reason}` : "合片成功，但并排对比生成失败",
            hideComparisonDownload: true,
        };
    }
    if (detail.comparisonStatus === "skipped") {
        return {
            level: "success",
            message: "已完成成片合成（已按站点设置跳过并排对比）",
            hideComparisonDownload: true,
        };
    }
    return {
        level: "success",
        message: "已完成成片合成",
        hideComparisonDownload: false,
    };
}

export type CompareSyncMode = "seconds" | "ratio";

export interface CompareSyncPlanInput {
    mode: CompareSyncMode;
    sourceDuration: number;
    resultDuration: number;
    sourceTime: number;
    resultTime: number;
    anchor?: "result" | "source";
    driftThresholdSec?: number;
}

export interface CompareSyncPlan {
    timelineDuration: number;
    anchorTime: number;
    fraction: number;
    targetSourceTime: number;
    targetResultTime: number;
    shouldCorrectSource: boolean;
    shouldCorrectResult: boolean;
    reachedEnd: boolean;
}

function clampNumber(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, value));
}

/**
 * 计算对比播放器双视频同步目标时间。
 * - seconds（默认）：严格同一秒对齐，以较短时长为共同时间轴，漂移超过 0.25s 即时纠正；
 * - ratio：按各自总时长百分比映射，用于节奏比例对比。
 */
export function computeCompareSyncPlan({ mode, sourceDuration, resultDuration, sourceTime, resultTime, anchor = "result", driftThresholdSec = 0.25 }: CompareSyncPlanInput): CompareSyncPlan {
    const safeSrcDur = Number.isFinite(sourceDuration) && sourceDuration > 0 ? sourceDuration : 0;
    const safeResDur = Number.isFinite(resultDuration) && resultDuration > 0 ? resultDuration : 0;
    const safeSrcTime = Number.isFinite(sourceTime) && sourceTime >= 0 ? sourceTime : 0;
    const safeResTime = Number.isFinite(resultTime) && resultTime >= 0 ? resultTime : 0;
    const threshold = Number.isFinite(driftThresholdSec) && driftThresholdSec > 0 ? driftThresholdSec : 0.25;

    const useResultAnchor = anchor === "result" ? safeResDur > 0 : safeSrcDur <= 0;
    const anchorDur = useResultAnchor ? safeResDur : safeSrcDur;
    const anchorTimeRaw = useResultAnchor ? safeResTime : safeSrcTime;

    if (mode === "seconds") {
        const commonDuration = safeSrcDur > 0 && safeResDur > 0 ? Math.min(safeSrcDur, safeResDur) : safeResDur || safeSrcDur;
        const clampedTime = commonDuration > 0 ? clampNumber(anchorTimeRaw, 0, commonDuration) : 0;
        const targetSourceTime = safeSrcDur > 0 ? clampNumber(clampedTime, 0, safeSrcDur) : 0;
        const targetResultTime = safeResDur > 0 ? clampNumber(clampedTime, 0, safeResDur) : 0;
        return {
            timelineDuration: commonDuration,
            anchorTime: clampedTime,
            fraction: commonDuration > 0 ? clampNumber(clampedTime / commonDuration, 0, 1) : 0,
            targetSourceTime,
            targetResultTime,
            shouldCorrectSource: safeSrcDur > 0 && Math.abs(safeSrcTime - targetSourceTime) > threshold,
            shouldCorrectResult: safeResDur > 0 && Math.abs(safeResTime - targetResultTime) > threshold,
            reachedEnd: commonDuration > 0 && anchorTimeRaw >= commonDuration - 0.05,
        };
    }

    const fraction = anchorDur > 0 ? clampNumber(anchorTimeRaw / anchorDur, 0, 1) : 0;
    const targetSourceTime = safeSrcDur > 0 ? safeSrcDur * fraction : 0;
    const targetResultTime = safeResDur > 0 ? safeResDur * fraction : 0;
    return {
        timelineDuration: safeResDur || safeSrcDur,
        anchorTime: (safeResDur || safeSrcDur) * fraction,
        fraction,
        targetSourceTime,
        targetResultTime,
        shouldCorrectSource: safeSrcDur > 0 && Math.abs(safeSrcTime - targetSourceTime) > threshold,
        shouldCorrectResult: safeResDur > 0 && Math.abs(safeResTime - targetResultTime) > threshold,
        reachedEnd: fraction >= 0.995,
    };
}

/** 计算进度条拖拽（0..1）对应的双视频 seek 秒数。 */
export function computeCompareSeekTargets(mode: CompareSyncMode, progressRatio: number, sourceDuration: number, resultDuration: number): { targetSourceTime: number; targetResultTime: number; timelineTime: number; fraction: number } {
    const safeRatio = clampNumber(progressRatio, 0, 1);
    const safeSrcDur = Number.isFinite(sourceDuration) && sourceDuration > 0 ? sourceDuration : 0;
    const safeResDur = Number.isFinite(resultDuration) && resultDuration > 0 ? resultDuration : 0;

    if (mode === "seconds") {
        const commonDuration = safeSrcDur > 0 && safeResDur > 0 ? Math.min(safeSrcDur, safeResDur) : safeResDur || safeSrcDur;
        const targetSec = commonDuration * safeRatio;
        return {
            targetSourceTime: safeSrcDur > 0 ? clampNumber(targetSec, 0, safeSrcDur) : 0,
            targetResultTime: safeResDur > 0 ? clampNumber(targetSec, 0, safeResDur) : 0,
            timelineTime: targetSec,
            fraction: safeRatio,
        };
    }

    return {
        targetSourceTime: safeSrcDur * safeRatio,
        targetResultTime: safeResDur * safeRatio,
        timelineTime: (safeResDur || safeSrcDur) * safeRatio,
        fraction: safeRatio,
    };
}

function normalizeScriptShotType(raw?: string): string {
    const text = (raw || "").trim();
    if (!text) return "medium";
    if (/特写|close[_\s-]?up/i.test(text)) return "close_up";
    if (/近景|medium[_\s-]?close/i.test(text)) return "medium_close";
    if (/全景|远景|wide|long/i.test(text)) return "wide";
    if (/俯拍|航拍|overhead|top/i.test(text)) return "overhead";
    if (/手持|跟拍|handheld/i.test(text)) return "handheld";
    return "medium";
}

function buildShotPrompt(shot: ShopScriptShot, productName: string, sellingPoints: string[], index: number): string {
    const parts: string[] = [];
    if (shot.title?.trim()) parts.push(`【${shot.title.trim()}】`);
    if (shot.shotSize?.trim()) parts.push(`景别：${shot.shotSize.trim()}`);
    if (shot.camera?.trim()) parts.push(`运镜：${shot.camera.trim()}`);
    if (shot.scene?.trim()) parts.push(`场景：${shot.scene.trim()}`);
    if (shot.visual?.trim()) parts.push(`画面：${shot.visual.trim()}`);
    if (shot.action?.trim()) parts.push(`动作：${shot.action.trim()}`);
    if (shot.productFocus?.trim()) parts.push(`商品聚焦：${shot.productFocus.trim()}`);
    if (shot.notes?.trim()) parts.push(`花字/提示：${shot.notes.trim()}`);
    if (parts.length === 0) {
        const productLabel = productName.trim() || "主推商品";
        const hint = sellingPoints.slice(0, 2).join("、");
        return hint ? `第 ${index + 1} 段镜头，自然展示「${productLabel}」卖点（${hint}）` : `第 ${index + 1} 段镜头，自然展示「${productLabel}」外观与细节`;
    }
    return parts.join("；");
}

export interface ScriptToSegmentsOptions {
    maxSegments?: number;
    maxDurationSec?: number;
    defaultModelId?: string;
    defaultProductResourceId?: string;
}

export interface ScriptToSegmentsResult {
    segments: SegmentDraft[];
    totalShots: number;
    truncatedCount: number;
    totalDurationSec: number;
    productName: string;
    sellingPoints: string[];
    packageSummary: string;
    warnings: string[];
}

/**
 * 将带货剧本的 productInfoJson 与 shotsJson 映射为视频复刻分段草稿。
 * 超过生效 maxSegments 上限时保留前 maxSegments 段并给出明确拆分提示，绝不静默丢弃。
 */
export function mapScriptProjectToSegments(scriptProject: EntryScriptProject, options: ScriptToSegmentsOptions = {}): ScriptToSegmentsResult {
    const safeMaxSegments = Math.max(MIN_SEGMENTS, Math.min(MAX_SEGMENTS, options.maxSegments || MAX_SEGMENTS));
    const safeMaxDurationSec = Math.max(5, Math.min(Math.round(MAX_VIDEO_DURATION_MS / 1000), options.maxDurationSec || Math.round(MAX_VIDEO_DURATION_MS / 1000)));
    const productInfo = parseShopScriptProductInfo(scriptProject.productInfoJson);
    const productName = (productInfo.name || scriptProject.productName || "").trim();
    const sellingPoints = (productInfo.sellingPoints ?? []).filter((item) => item.trim().length > 0);
    const summaryLines: string[] = [];
    if (productName) summaryLines.push(`商品：${productName}`);
    if (productInfo.category?.trim()) summaryLines.push(`品类：${productInfo.category.trim()}`);
    if (sellingPoints.length > 0) summaryLines.push(`卖点：${sellingPoints.join("；")}`);
    if (productInfo.priceOrPromo?.trim()) summaryLines.push(`价格/活动：${productInfo.priceOrPromo.trim()}`);
    if (productInfo.targetAudience?.trim()) summaryLines.push(`人群：${productInfo.targetAudience.trim()}`);
    if (productInfo.notes?.trim()) summaryLines.push(`备注：${productInfo.notes.trim()}`);
    else if (productInfo.rawText?.trim()) summaryLines.push(productInfo.rawText.trim());

    const shots = parseShopScriptShots(scriptProject.shotsJson ?? scriptProject.scriptJson);
    const warnings: string[] = [];
    const truncatedCount = Math.max(0, shots.length - safeMaxSegments);
    if (truncatedCount > 0) {
        warnings.push(`剧本共 ${shots.length} 个镜头，超过当前站点上限 ${safeMaxSegments} 段；已自动映射前 ${safeMaxSegments} 段，剩余 ${truncatedCount} 个镜头未载入，请拆分项目后继续复刻。`);
    }

    const picked = shots.slice(0, safeMaxSegments);
    let cursorSec = 0;
    const segments: SegmentDraft[] = picked.map((shot, idx) => {
        const durSec = Number.isFinite(shot.durationSec) && shot.durationSec > 0 ? Math.round(shot.durationSec * 10) / 10 : 4;
        const startSec = Math.round(cursorSec * 10) / 10;
        const endSec = Math.round((startSec + Math.max(0.5, durSec)) * 10) / 10;
        cursorSec = endSec;
        return {
            key: `script-seg-${idx}-${Date.now()}`,
            segmentIndex: idx,
            startSec,
            endSec,
            shotType: normalizeScriptShotType(shot.shotSize),
            prompt: buildShotPrompt(shot, productName, sellingPoints, idx),
            scriptText: (shot.dialogue || "").trim(),
            productResourceId: options.defaultProductResourceId || "",
            padProductImage: true,
            videoModelId: options.defaultModelId || "",
        };
    });

    const totalDurationSec = Math.round(cursorSec * 10) / 10;
    if (totalDurationSec > safeMaxDurationSec) {
        warnings.push(`剧本累计时长 ${totalDurationSec}s 超过当前站点上限 ${safeMaxDurationSec}s，提交前请适当精简各段时长。`);
    }

    return {
        segments,
        totalShots: shots.length,
        truncatedCount,
        totalDurationSec,
        productName,
        sellingPoints,
        packageSummary: summaryLines.join("\n"),
        warnings,
    };
}

/** 读取本地音视频文件时长（毫秒），超时或浏览器无法解码时返回 0。 */
export function readMediaDurationMs(file: File, kind: "video" | "audio"): Promise<number> {
    return new Promise((resolve) => {
        const objectUrl = URL.createObjectURL(file);
        const el = document.createElement(kind);
        let settled = false;
        const finish = (value: number) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            el.onloadedmetadata = null;
            el.onerror = null;
            el.removeAttribute("src");
            try {
                el.load();
            } catch {
                // ignore
            }
            URL.revokeObjectURL(objectUrl);
            resolve(value);
        };
        const timer = window.setTimeout(() => finish(0), 6000);
        el.preload = "metadata";
        el.onloadedmetadata = () => {
            const sec = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
            finish(Math.round(sec * 1000));
        };
        el.onerror = () => finish(0);
        el.src = objectUrl;
    });
}

/** 在浏览器端生成与后端 PadImageToThreeToOne 一致的 3:1 纯白无损补白预览图。 */
export function buildPaddedThreeToOnePreview(imageUrl: string): Promise<string | null> {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        const timer = window.setTimeout(() => resolve(null), 5000);
        img.onload = () => {
            window.clearTimeout(timer);
            try {
                const w = img.naturalWidth;
                const h = img.naturalHeight;
                if (!w || !h) {
                    resolve(null);
                    return;
                }
                const maxSide = 720;
                const scale = Math.min(1, maxSide / Math.max(w, h));
                const drawW = Math.max(1, Math.round(w * scale));
                const drawH = Math.max(1, Math.round(h * scale));
                let targetW = drawW;
                let targetH = drawH;
                if (drawW < drawH * 3) {
                    targetW = drawH * 3;
                } else if (drawW > drawH * 3) {
                    targetH = Math.ceil(drawW / 3);
                    targetW = targetH * 3;
                }
                const canvas = document.createElement("canvas");
                canvas.width = targetW;
                canvas.height = targetH;
                const ctx = canvas.getContext("2d");
                if (!ctx) {
                    resolve(null);
                    return;
                }
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, targetW, targetH);
                ctx.drawImage(img, Math.floor((targetW - drawW) / 2), Math.floor((targetH - drawH) / 2), drawW, drawH);
                resolve(canvas.toDataURL("image/png"));
            } catch {
                resolve(null);
            }
        };
        img.onerror = () => {
            window.clearTimeout(timer);
            resolve(null);
        };
        img.src = imageUrl;
    });
}

export interface EntryScriptProject {
    id: string;
    title?: string;
    productName?: string;
    productInfoJson?: string;
    shotsJson?: string;
    scriptJson?: string;
    briefJson?: string;
}

export async function fetchEntryScriptProject(projectId: string, signal?: AbortSignal): Promise<EntryScriptProject | null> {
    if (!projectId.trim()) return null;
    const data = await http.get<EntryScriptProject>(`/shop/script/projects/${encodeURIComponent(projectId.trim())}`, { signal });
    if (!data) return null;
    const resolvedScriptJson = data.shotsJson ?? data.scriptJson;
    return resolvedScriptJson !== undefined ? { ...data, scriptJson: resolvedScriptJson } : data;
}
