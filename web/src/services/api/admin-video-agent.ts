import { compactApiParams, http } from "./request";
import type { VideoReplicationAnalysis, VideoReplicationRun, VideoReplicationSegment, VideoReplicationStatus } from "./video-replication";

export type { VideoReplicationAnalysis, VideoReplicationRun, VideoReplicationSegment, VideoReplicationStatus };

export const ADMIN_VIDEO_AGENT_SECTIONS = ["overview", "features", "analysis-voice", "video-models", "knowledge", "tasks"] as const;

export type AdminVideoAgentSection = (typeof ADMIN_VIDEO_AGENT_SECTIONS)[number];

/** 后端真实挂载的计费订单人工核对接口路径（finance.go）。 */
export const ADMIN_BILLING_RESOLVE_ROUTE = "/api/admin/billing-orders/:id/resolve";

export const VIDEO_AGENT_MAX_DURATION_SEC = 120;
export const VIDEO_AGENT_MAX_SEGMENTS = 15;
export const VIDEO_AGENT_MIN_CONCURRENT_RUNS = 1;
export const VIDEO_AGENT_MAX_CONCURRENT_RUNS = 10;
export const VIDEO_AGENT_DEFAULT_CONCURRENT_RUNS = 2;

export function isAdminVideoAgentSection(value: string | undefined | null): value is AdminVideoAgentSection {
    if (!value) return false;
    return (ADMIN_VIDEO_AGENT_SECTIONS as readonly string[]).includes(value);
}

export interface VideoAgentEnvHealth {
    ffmpegReady: boolean;
    ffprobeReady: boolean;
    chromiumReady: boolean;
    python3Ready: boolean;
    tesseractReady: boolean;
    whisperReady: boolean;
    sandbaseReady: boolean;
    webSearchReady: boolean;
    checkedAt?: string;
}

export interface VideoAgentEnvProbeMeta {
    key: keyof Pick<VideoAgentEnvHealth, "ffmpegReady" | "chromiumReady" | "tesseractReady" | "whisperReady" | "sandbaseReady" | "webSearchReady">;
    id: "ffmpeg" | "chromium" | "tesseract" | "whisper" | "sandbase" | "webSearch";
    label: string;
    envHint: string;
    role: string;
    missingImpact: string;
}

export const VIDEO_AGENT_ENV_PROBES: readonly VideoAgentEnvProbeMeta[] = [
    {
        key: "ffmpegReady",
        id: "ffmpeg",
        label: "FFmpeg",
        envHint: "CANVAS_FFMPEG_PATH / ffmpeg",
        role: "视频抽帧、分段拼接与并排/上下对比成片导出",
        missingImpact: "缺失后无法执行服务端抽帧、音频提取、分段合成与对比视频导出。",
    },
    {
        key: "chromiumReady",
        id: "chromium",
        label: "Chromium",
        envHint: "CANVAS_CHROMIUM_PATH / CANVAS_VIDEO_PARSER_CHROMIUM / CHROME_BIN / CHROMIUM_PATH",
        role: "无头浏览器解析外链与动态视频页元信息",
        missingImpact: "缺失后抖音/小红书等动态外链解析不可用，用户需改为本地上传视频。",
    },
    {
        key: "tesseractReady",
        id: "tesseract",
        label: "Tesseract OCR",
        envHint: "tesseract",
        role: "商品包装图文字识别与卖点提取",
        missingImpact: "缺失后包装图自动 OCR 降级为不可用，用户需手动录入包装卖点文案。",
    },
    {
        key: "whisperReady",
        id: "whisper",
        label: "Whisper",
        envHint: "CANVAS_WHISPER_BASE_URL",
        role: "参考视频口播自动转写与成片字幕时间戳对齐",
        missingImpact: "未配置 CANVAS_WHISPER_BASE_URL 时，自动转写返回 WHISPER_NOT_CONFIGURED。",
    },
    {
        key: "sandbaseReady",
        id: "sandbase",
        label: "SandBase",
        envHint: "SANDBASE_API_KEY",
        role: "抖音爆款榜单与热点视频数据同步",
        missingImpact: "未配置 SANDBASE_API_KEY 时，爆款自动同步会安全跳过。",
    },
    {
        key: "webSearchReady",
        id: "webSearch",
        label: "Web Search",
        envHint: "VOLC_WEB_SEARCH_API_KEY / BRAVE_SEARCH_API_KEY",
        role: "电商剧本与带货话术联网检索增强",
        missingImpact: "未配置搜索 API Key 时，剧本与调研仅使用商品资料与内置知识库。",
    },
] as const;

export interface VideoAgentOverviewCounts {
    projects: number;
    analyses: number;
    activeAnalyses: number;
    runs: number;
    activeRuns: number;
    pendingSegments: number;
    runningSegments: number;
    voices: number;
}

export interface VideoAgentStatusCounts {
    total: number;
    succeeded: number;
    failed: number;
    canceled: number;
    running: number;
}

export interface VideoAgentPeriodStats {
    analyses: VideoAgentStatusCounts;
    runs: VideoAgentStatusCounts;
    clips: VideoAgentStatusCounts;
}

export type VideoAgentComparisonLayout = "side_by_side" | "top_bottom";

export interface VideoAgentModelConfig {
    recommended: boolean;
    tag?: string;
    maxSegmentMicrocredits: number;
}

export interface VideoAgentSettings {
    analysisFeeMicrocredits: number;
    defaultVideoModelId?: string;
    defaultVoiceId?: string;
    maxDurationSec: number;
    maxSegments: number;
    comparisonLayout: VideoAgentComparisonLayout;
    analysisSystemPrompt?: string;
    enabledModels?: string[];
    linkParsingEnabled: boolean;
    ocrEnabled: boolean;
    voiceCloningEnabled: boolean;
    comparisonExportEnabled: boolean;
    maxConcurrentRunsPerUser: number;
    analysisLogicalModelId?: string;
    scriptLogicalModelId?: string;
    ttsLogicalModelId?: string;
    voiceCloneChannelModelId?: string;
    modelConfigs: Record<string, VideoAgentModelConfig>;
    updatedAt?: string;
    updatedBy?: string;
}

export interface VideoAgentOverview {
    envHealth: VideoAgentEnvHealth;
    counts: VideoAgentOverviewCounts;
    settings: VideoAgentSettings;
    knowledgeCount: number;
    billingReconcileNote: string;
    billingReconcileRoute: string;
    today: VideoAgentPeriodStats;
    last7Days: VideoAgentPeriodStats;
}

export const VIDEO_KNOWLEDGE_KINDS = ["model", "replication", "script"] as const;
export type VideoKnowledgeKind = (typeof VIDEO_KNOWLEDGE_KINDS)[number];

export interface VideoKnowledgeItem {
    id: string;
    kind: VideoKnowledgeKind;
    filename?: string;
    title?: string;
    name: string;
    category: string;
    description: string;
    defaultContent: string;
    content: string;
    builtinContent?: string;
    overrideContent?: string;
    effectiveContent?: string;
    enabled: boolean;
    hasOverride: boolean;
    overridden?: boolean;
    updatedAt?: string;
    updatedBy?: string;
}

export interface VideoKnowledgePatchInput {
    kind: VideoKnowledgeKind;
    id: string;
    content?: string;
    enabled?: boolean;
    reset?: boolean;
}

export type VideoAgentTaskKind = "analysis" | "run" | "clip";
export type VideoAgentTasksKindFilter = "all" | VideoAgentTaskKind;

export interface ShopClipAttemptSummary {
    id: string;
    projectId: string;
    userId: string;
    status: VideoReplicationStatus;
    progress: number;
    outputResourceId?: string;
    configSnapshotJson?: string;
    errorCode?: string;
    errorMessage?: string;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
}

export interface VideoAgentTasksQuery {
    kind?: VideoAgentTasksKindFilter;
    status?: string;
    userId?: string;
    keyword?: string;
    page?: number;
    pageSize?: number;
}

export interface VideoAgentTasksResult {
    runs: VideoReplicationRun[];
    runsTotal: number;
    analyses: VideoReplicationAnalysis[];
    analysesTotal: number;
    clips: ShopClipAttemptSummary[];
    clipsTotal: number;
}

export interface VideoAgentBillingSummary {
    id: string;
    status: string;
    reservedMicrocredits: number;
    actualMicrocredits: number;
    refundedMicrocredits: number;
    uncertain: boolean;
}

export interface AdminVideoReplicationRunEvent {
    id: number;
    runId: string;
    userId?: string;
    eventType: string;
    segmentIndex?: number | null;
    payloadJson?: string;
    payload?: unknown;
    createdAt: string;
}

export type VideoAgentTaskDetail =
    | {
          kind: "analysis";
          task: VideoReplicationAnalysis;
          segments?: undefined;
          events?: AdminVideoReplicationRunEvent[];
          billingOrders: VideoAgentBillingSummary[];
      }
    | {
          kind: "run";
          task: VideoReplicationRun;
          segments: VideoReplicationSegment[];
          events: AdminVideoReplicationRunEvent[];
          billingOrders: VideoAgentBillingSummary[];
      }
    | {
          kind: "clip";
          task: ShopClipAttemptSummary;
          segments?: undefined;
          events: AdminVideoReplicationRunEvent[];
          billingOrders: VideoAgentBillingSummary[];
      };

export interface VideoAgentCancelReceipt {
    terminatedCount: number;
    cancelPendingCount: number;
    cancelFailedCount: number;
    refundedOrderCount: number;
    uncertainOrderCount: number;
    failedItems: string[];
}

export function normalizeVideoAgentModelConfigs(input?: Record<string, Partial<VideoAgentModelConfig> | undefined> | null): Record<string, VideoAgentModelConfig> {
    const out: Record<string, VideoAgentModelConfig> = {};
    if (!input || typeof input !== "object") return out;
    for (const [rawKey, rawValue] of Object.entries(input)) {
        const key = rawKey.trim();
        if (!key || !rawValue || typeof rawValue !== "object") continue;
        const maxSeg = Number.isFinite(Number(rawValue.maxSegmentMicrocredits)) ? Math.max(0, Math.round(Number(rawValue.maxSegmentMicrocredits))) : 0;
        const tag = typeof rawValue.tag === "string" ? rawValue.tag.trim() : "";
        out[key] = {
            recommended: Boolean(rawValue.recommended),
            ...(tag ? { tag } : {}),
            maxSegmentMicrocredits: maxSeg,
        };
    }
    return out;
}

export function normalizeVideoAgentSettings(input?: Partial<VideoAgentSettings> | null): VideoAgentSettings {
    const layout = input?.comparisonLayout === "top_bottom" ? "top_bottom" : "side_by_side";
    const maxDurationSec = Number.isFinite(Number(input?.maxDurationSec)) && Number(input?.maxDurationSec) > 0 ? Math.min(VIDEO_AGENT_MAX_DURATION_SEC, Math.round(Number(input?.maxDurationSec))) : VIDEO_AGENT_MAX_DURATION_SEC;
    const maxSegments = Number.isFinite(Number(input?.maxSegments)) && Number(input?.maxSegments) > 0 ? Math.min(VIDEO_AGENT_MAX_SEGMENTS, Math.round(Number(input?.maxSegments))) : VIDEO_AGENT_MAX_SEGMENTS;
    const fee = Number.isFinite(Number(input?.analysisFeeMicrocredits)) ? Math.max(0, Math.round(Number(input?.analysisFeeMicrocredits))) : 0;
    const rawConc = Number(input?.maxConcurrentRunsPerUser);
    const maxConcurrentRunsPerUser = Number.isFinite(rawConc) && rawConc > 0 ? Math.min(VIDEO_AGENT_MAX_CONCURRENT_RUNS, Math.max(VIDEO_AGENT_MIN_CONCURRENT_RUNS, Math.round(rawConc))) : VIDEO_AGENT_DEFAULT_CONCURRENT_RUNS;
    const enabledModels = Array.isArray(input?.enabledModels) ? Array.from(new Set(input.enabledModels.map((item) => item.trim()).filter(Boolean))) : [];
    return {
        analysisFeeMicrocredits: fee,
        defaultVideoModelId: input?.defaultVideoModelId?.trim() || "",
        defaultVoiceId: input?.defaultVoiceId?.trim() || "",
        maxDurationSec,
        maxSegments,
        comparisonLayout: layout,
        analysisSystemPrompt: input?.analysisSystemPrompt ?? "",
        enabledModels,
        linkParsingEnabled: typeof input?.linkParsingEnabled === "boolean" ? input.linkParsingEnabled : true,
        ocrEnabled: typeof input?.ocrEnabled === "boolean" ? input.ocrEnabled : true,
        voiceCloningEnabled: typeof input?.voiceCloningEnabled === "boolean" ? input.voiceCloningEnabled : true,
        comparisonExportEnabled: typeof input?.comparisonExportEnabled === "boolean" ? input.comparisonExportEnabled : true,
        maxConcurrentRunsPerUser,
        analysisLogicalModelId: input?.analysisLogicalModelId?.trim() || "",
        scriptLogicalModelId: input?.scriptLogicalModelId?.trim() || "",
        ttsLogicalModelId: input?.ttsLogicalModelId?.trim() || "",
        voiceCloneChannelModelId: input?.voiceCloneChannelModelId?.trim() || "",
        modelConfigs: normalizeVideoAgentModelConfigs(input?.modelConfigs),
        updatedAt: input?.updatedAt,
        updatedBy: input?.updatedBy,
    };
}

export function validateVideoAgentSettings(input: VideoAgentSettings): string | null {
    if (!Number.isFinite(input.analysisFeeMicrocredits) || input.analysisFeeMicrocredits < 0) {
        return "分析费用不能为负数";
    }
    if (!Number.isFinite(input.maxDurationSec) || input.maxDurationSec < 1 || input.maxDurationSec > VIDEO_AGENT_MAX_DURATION_SEC) {
        return `最大参考视频时长须在 1 到 ${VIDEO_AGENT_MAX_DURATION_SEC} 秒之间`;
    }
    if (!Number.isFinite(input.maxSegments) || input.maxSegments < 1 || input.maxSegments > VIDEO_AGENT_MAX_SEGMENTS) {
        return `最大分段数须在 1 到 ${VIDEO_AGENT_MAX_SEGMENTS} 段之间`;
    }
    if (!Number.isFinite(input.maxConcurrentRunsPerUser) || input.maxConcurrentRunsPerUser < VIDEO_AGENT_MIN_CONCURRENT_RUNS || input.maxConcurrentRunsPerUser > VIDEO_AGENT_MAX_CONCURRENT_RUNS) {
        return `每用户并发复刻任务数须在 ${VIDEO_AGENT_MIN_CONCURRENT_RUNS} 到 ${VIDEO_AGENT_MAX_CONCURRENT_RUNS} 之间`;
    }
    if (input.comparisonLayout !== "side_by_side" && input.comparisonLayout !== "top_bottom") {
        return "对比布局仅支持 side_by_side 或 top_bottom";
    }
    for (const [modelId, cfg] of Object.entries(input.modelConfigs ?? {})) {
        if (!Number.isFinite(cfg.maxSegmentMicrocredits) || cfg.maxSegmentMicrocredits < 0) {
            return `模型 ${modelId} 的单段限额不能为负数`;
        }
    }
    return null;
}

export function isVideoAgentTaskCancelable(status?: string | null): boolean {
    const normalized = (status || "").trim().toLowerCase();
    return normalized === "pending" || normalized === "queued" || normalized === "running";
}

export function normalizeVideoAgentStatusCounts(input?: Partial<VideoAgentStatusCounts> | null): VideoAgentStatusCounts {
    return {
        total: Number(input?.total ?? 0),
        succeeded: Number(input?.succeeded ?? 0),
        failed: Number(input?.failed ?? 0),
        canceled: Number(input?.canceled ?? 0),
        running: Number(input?.running ?? 0),
    };
}

export function normalizeVideoAgentCancelReceipt(input?: Partial<VideoAgentCancelReceipt> | null): VideoAgentCancelReceipt {
    return {
        terminatedCount: Number(input?.terminatedCount ?? 0),
        cancelPendingCount: Number(input?.cancelPendingCount ?? 0),
        cancelFailedCount: Number(input?.cancelFailedCount ?? 0),
        refundedOrderCount: Number(input?.refundedOrderCount ?? 0),
        uncertainOrderCount: Number(input?.uncertainOrderCount ?? 0),
        failedItems: Array.isArray(input?.failedItems) ? input.failedItems.filter((item): item is string => typeof item === "string") : [],
    };
}

export function classifyVideoAgentCancelReceipt(receipt: VideoAgentCancelReceipt): "success" | "warning" | "error" {
    if (receipt.cancelFailedCount > 0 || receipt.failedItems.length > 0) return "error";
    if (receipt.cancelPendingCount > 0 || receipt.uncertainOrderCount > 0) return "warning";
    return "success";
}

export function getAdminVideoAgentOverview(signal?: AbortSignal) {
    return http.get<VideoAgentOverview>("/admin/video-agent/overview", { signal });
}

export async function getAdminVideoAgentSettings(signal?: AbortSignal): Promise<VideoAgentSettings> {
    const data = await http.get<VideoAgentSettings>("/admin/video-agent/settings", { signal });
    return normalizeVideoAgentSettings(data);
}

export async function updateAdminVideoAgentSettings(payload: VideoAgentSettings, signal?: AbortSignal): Promise<VideoAgentSettings> {
    const err = validateVideoAgentSettings(payload);
    if (err) throw new Error(err);
    const data = await http.put<VideoAgentSettings>(
        "/admin/video-agent/settings",
        {
            analysisFeeMicrocredits: Math.round(payload.analysisFeeMicrocredits),
            defaultVideoModelId: payload.defaultVideoModelId?.trim() || "",
            defaultVoiceId: payload.defaultVoiceId?.trim() || "",
            maxDurationSec: Math.round(payload.maxDurationSec),
            maxSegments: Math.round(payload.maxSegments),
            comparisonLayout: payload.comparisonLayout,
            analysisSystemPrompt: payload.analysisSystemPrompt?.trim() || "",
            enabledModels: Array.from(new Set((payload.enabledModels ?? []).map((item) => item.trim()).filter(Boolean))),
            linkParsingEnabled: Boolean(payload.linkParsingEnabled),
            ocrEnabled: Boolean(payload.ocrEnabled),
            voiceCloningEnabled: Boolean(payload.voiceCloningEnabled),
            comparisonExportEnabled: Boolean(payload.comparisonExportEnabled),
            maxConcurrentRunsPerUser: Math.round(payload.maxConcurrentRunsPerUser),
            analysisLogicalModelId: payload.analysisLogicalModelId?.trim() || "",
            scriptLogicalModelId: payload.scriptLogicalModelId?.trim() || "",
            ttsLogicalModelId: payload.ttsLogicalModelId?.trim() || "",
            voiceCloneChannelModelId: payload.voiceCloneChannelModelId?.trim() || "",
            modelConfigs: normalizeVideoAgentModelConfigs(payload.modelConfigs),
        },
        { signal },
    );
    return normalizeVideoAgentSettings(data);
}

export function normalizeVideoKnowledgeItem(item: Partial<VideoKnowledgeItem>, fallbackKind: VideoKnowledgeKind): VideoKnowledgeItem {
    const kind: VideoKnowledgeKind = item.kind === "replication" || item.kind === "script" || item.kind === "model" ? item.kind : fallbackKind;
    const defaultContent = item.defaultContent ?? item.builtinContent ?? "";
    const content = item.content ?? item.effectiveContent ?? defaultContent;
    const name = item.name || item.title || item.id || "";
    const hasOverride = typeof item.hasOverride === "boolean" ? item.hasOverride : Boolean(item.overridden);
    return {
        id: item.id || "",
        kind,
        filename: item.filename,
        title: item.title || name,
        name,
        category: item.category || kind,
        description: item.description || name,
        defaultContent,
        content,
        builtinContent: item.builtinContent ?? defaultContent,
        overrideContent: item.overrideContent,
        effectiveContent: item.effectiveContent ?? content,
        enabled: item.enabled !== false,
        hasOverride,
        overridden: hasOverride,
        updatedAt: item.updatedAt,
        updatedBy: item.updatedBy,
    };
}

export async function listAdminVideoAgentKnowledge(kind: VideoKnowledgeKind = "model", signal?: AbortSignal): Promise<VideoKnowledgeItem[]> {
    const data = await http.get<{ items?: Partial<VideoKnowledgeItem>[] }>("/admin/video-agent/knowledge", {
        params: { kind },
        signal,
    });
    return Array.isArray(data?.items) ? data.items.map((item) => normalizeVideoKnowledgeItem(item, kind)) : [];
}

export async function patchAdminVideoAgentKnowledge(payload: VideoKnowledgePatchInput, signal?: AbortSignal): Promise<VideoKnowledgeItem[]> {
    const data = await http.patch<{ items?: Partial<VideoKnowledgeItem>[] }>("/admin/video-agent/knowledge", payload, { signal });
    return Array.isArray(data?.items) ? data.items.map((item) => normalizeVideoKnowledgeItem(item, payload.kind)) : [];
}

export async function listAdminVideoAgentTasks(params: VideoAgentTasksQuery = {}, signal?: AbortSignal): Promise<VideoAgentTasksResult> {
    const data = await http.get<Partial<VideoAgentTasksResult>>("/admin/video-agent/tasks", {
        params: compactApiParams({
            kind: params.kind && params.kind !== "all" ? params.kind : "all",
            status: params.status && params.status !== "all" ? params.status : undefined,
            userId: params.userId?.trim() || undefined,
            keyword: params.keyword?.trim() || undefined,
            page: params.page ?? 1,
            pageSize: params.pageSize ?? 20,
        }),
        signal,
    });
    return {
        runs: Array.isArray(data?.runs) ? data.runs : [],
        runsTotal: Number(data?.runsTotal ?? 0),
        analyses: Array.isArray(data?.analyses) ? data.analyses : [],
        analysesTotal: Number(data?.analysesTotal ?? 0),
        clips: Array.isArray(data?.clips) ? data.clips : [],
        clipsTotal: Number(data?.clipsTotal ?? 0),
    };
}

export async function getAdminVideoAgentTask(id: string, kind: VideoAgentTaskKind, signal?: AbortSignal): Promise<VideoAgentTaskDetail> {
    const data = await http.get<VideoAgentTaskDetail>(`/admin/video-agent/tasks/${encodeURIComponent(id)}`, {
        params: { kind },
        signal,
    });
    return {
        ...data,
        billingOrders: Array.isArray(data?.billingOrders) ? data.billingOrders : [],
        events: Array.isArray(data?.events) ? data.events : [],
    } as VideoAgentTaskDetail;
}

export async function cancelAdminVideoAgentTask(id: string, kind: VideoAgentTaskKind, signal?: AbortSignal): Promise<VideoAgentCancelReceipt> {
    const data = await http.post<Partial<VideoAgentCancelReceipt>>(`/admin/video-agent/tasks/${encodeURIComponent(id)}/cancel`, {}, { params: { kind }, signal });
    return normalizeVideoAgentCancelReceipt(data);
}
