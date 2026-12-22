import { compactApiParams, http } from "./request";
import type { VideoReplicationAnalysis, VideoReplicationRun, VideoReplicationStatus } from "./video-replication";

export type { VideoReplicationAnalysis, VideoReplicationRun, VideoReplicationStatus };

export const ADMIN_VIDEO_AGENT_SECTIONS = ["overview", "features", "analysis-voice", "video-models", "knowledge", "tasks"] as const;

export type AdminVideoAgentSection = (typeof ADMIN_VIDEO_AGENT_SECTIONS)[number];

/** 后端真实挂载的计费订单人工核对接口路径（finance.go）。 */
export const ADMIN_BILLING_RESOLVE_ROUTE = "/api/admin/billing-orders/:id/resolve";

export const VIDEO_AGENT_MAX_DURATION_SEC = 120;
export const VIDEO_AGENT_MAX_SEGMENTS = 15;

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
    role: string;
    missingImpact: string;
}

export const VIDEO_AGENT_ENV_PROBES: readonly VideoAgentEnvProbeMeta[] = [
    {
        key: "ffmpegReady",
        id: "ffmpeg",
        label: "FFmpeg",
        role: "视频抽帧、分段拼接与并排/上下对比成片导出",
        missingImpact: "缺失后无法执行服务端抽帧、音频提取、分段合成与对比视频导出。",
    },
    {
        key: "chromiumReady",
        id: "chromium",
        label: "Chromium",
        role: "无头浏览器解析外链与动态视频页元信息",
        missingImpact: "缺失后抖音/小红书等动态外链解析不可用，用户需改为本地上传视频。",
    },
    {
        key: "tesseractReady",
        id: "tesseract",
        label: "Tesseract OCR",
        role: "商品包装图文字识别与卖点提取",
        missingImpact: "缺失后包装图自动 OCR 降级为不可用，用户需手动录入包装卖点文案。",
    },
    {
        key: "whisperReady",
        id: "whisper",
        label: "Whisper",
        role: "参考视频口播自动转写与时间戳对齐",
        missingImpact: "缺失后无法自动提取口播字幕，需依赖多模态分析模型或手工校对文案。",
    },
    {
        key: "sandbaseReady",
        id: "sandbase",
        label: "SandBase",
        role: "抖音爆款榜单与热点视频数据同步",
        missingImpact: "未配置 SANDBASE_URL / SANDBASE_API_KEY 时，爆款自动同步会安全跳过。",
    },
    {
        key: "webSearchReady",
        id: "webSearch",
        label: "Web Search",
        role: "电商剧本与带货话术联网检索增强",
        missingImpact: "未配置搜索 API Key 时，剧本生成仅使用商品资料与内置技能知识。",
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

export type VideoAgentComparisonLayout = "side_by_side" | "top_bottom";

export interface VideoAgentSettings {
    analysisFeeMicrocredits: number;
    defaultVideoModelId?: string;
    defaultVoiceId?: string;
    maxDurationSec: number;
    maxSegments: number;
    comparisonLayout: VideoAgentComparisonLayout;
    analysisSystemPrompt?: string;
    enabledModels?: string[];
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
}

export interface VideoKnowledgeItem {
    id: string;
    filename: string;
    title: string;
    builtinContent: string;
    overrideContent?: string;
    effectiveContent: string;
    enabled: boolean;
    overridden: boolean;
    updatedAt?: string;
    updatedBy?: string;
}

export interface VideoKnowledgePatchInput {
    id: string;
    content?: string;
    enabled?: boolean;
    reset?: boolean;
}

export interface VideoAgentTasksQuery {
    status?: string;
    page?: number;
    pageSize?: number;
}

export interface VideoAgentTasksResult {
    runs: VideoReplicationRun[];
    runsTotal: number;
    analyses: VideoReplicationAnalysis[];
    analysesTotal: number;
}

export interface ShopScriptSkill {
    id: string;
    name: string;
    description: string;
    instructions: string;
    enabled: boolean;
    customized?: boolean;
}

export interface ShopScriptDirectorMethod {
    id: string;
    name: string;
    label: string;
    opening: string;
    proof: string;
    finish: string;
    avoid: string;
    instructions: string;
    formats?: string[];
    enabled: boolean;
    customized?: boolean;
}

export interface ShopScriptFormatSummary {
    id: string;
    scene: string;
    label: string;
    goal: string;
    evidence: string;
    angles: string[];
}

export interface ShopScriptCatalog {
    skills: ShopScriptSkill[];
    directorMethods: ShopScriptDirectorMethod[];
    formats?: ShopScriptFormatSummary[];
    totalSkills: number;
    totalDirectorMethods: number;
}

export function normalizeVideoAgentSettings(input?: Partial<VideoAgentSettings> | null): VideoAgentSettings {
    const layout = input?.comparisonLayout === "top_bottom" ? "top_bottom" : "side_by_side";
    const maxDurationSec = Number.isFinite(Number(input?.maxDurationSec)) && Number(input?.maxDurationSec) > 0 ? Math.min(VIDEO_AGENT_MAX_DURATION_SEC, Math.round(Number(input?.maxDurationSec))) : VIDEO_AGENT_MAX_DURATION_SEC;
    const maxSegments = Number.isFinite(Number(input?.maxSegments)) && Number(input?.maxSegments) > 0 ? Math.min(VIDEO_AGENT_MAX_SEGMENTS, Math.round(Number(input?.maxSegments))) : VIDEO_AGENT_MAX_SEGMENTS;
    const fee = Number.isFinite(Number(input?.analysisFeeMicrocredits)) ? Math.max(0, Math.round(Number(input?.analysisFeeMicrocredits))) : 0;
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
    if (input.comparisonLayout !== "side_by_side" && input.comparisonLayout !== "top_bottom") {
        return "对比布局仅支持 side_by_side 或 top_bottom";
    }
    return null;
}

export function isVideoAgentTaskCancelable(status?: string | null): boolean {
    const normalized = (status || "").trim().toLowerCase();
    return normalized === "pending" || normalized === "queued" || normalized === "running";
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
        },
        { signal },
    );
    return normalizeVideoAgentSettings(data);
}

export async function listAdminVideoAgentKnowledge(signal?: AbortSignal): Promise<VideoKnowledgeItem[]> {
    const data = await http.get<{ items?: VideoKnowledgeItem[] }>("/admin/video-agent/knowledge", { signal });
    return Array.isArray(data?.items) ? data.items : [];
}

export async function patchAdminVideoAgentKnowledge(payload: VideoKnowledgePatchInput, signal?: AbortSignal): Promise<VideoKnowledgeItem[]> {
    const data = await http.patch<{ items?: VideoKnowledgeItem[] }>("/admin/video-agent/knowledge", payload, { signal });
    return Array.isArray(data?.items) ? data.items : [];
}

export async function listAdminVideoAgentTasks(params: VideoAgentTasksQuery = {}, signal?: AbortSignal): Promise<VideoAgentTasksResult> {
    const data = await http.get<VideoAgentTasksResult>("/admin/video-agent/tasks", {
        params: compactApiParams({
            status: params.status && params.status !== "all" ? params.status : undefined,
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
    };
}

export function cancelAdminVideoAgentTask(id: string, kind: "run" | "analysis", signal?: AbortSignal) {
    return http.post<unknown>(`/admin/video-agent/tasks/${encodeURIComponent(id)}/cancel`, {}, { params: { kind }, signal });
}

export async function getShopScriptCatalog(signal?: AbortSignal): Promise<ShopScriptCatalog> {
    const data = await http.get<ShopScriptCatalog>("/shop/script/catalog", { signal });
    return {
        skills: Array.isArray(data?.skills) ? data.skills : [],
        directorMethods: Array.isArray(data?.directorMethods) ? data.directorMethods : [],
        formats: Array.isArray(data?.formats) ? data.formats : [],
        totalSkills: Number(data?.totalSkills ?? 0),
        totalDirectorMethods: Number(data?.totalDirectorMethods ?? 0),
    };
}
