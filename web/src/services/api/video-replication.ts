import { apiBaseURL, ApiError, compactApiParams, http } from "@/services/api/request";
import { consumeTaskTextStream, createTaskTextStreamParser } from "@/services/api/task-text-stream";
import type { RemoteResource } from "@/services/api/resources";
import type { CommerceQuoteResult } from "@/services/api/shop-image";

export type VideoReplicationStatus = "draft" | "pending" | "queued" | "running" | "succeeded" | "completed" | "failed" | "canceled" | string;

export interface VideoReplicationProject {
    id: string;
    userId: string;
    title: string;
    sourceType: string;
    sourceUrl?: string;
    douyinItemId?: string;
    sourceResourceId?: string;
    sourceDurationMs: number;
    sourceSizeBytes: number;
    productName?: string;
    productResourcesJson?: string;
    packageText?: string;
    briefJson?: string;
    packageVerified?: boolean;
    status: VideoReplicationStatus;
    createdAt: string;
    updatedAt: string;
}

export interface VideoReplicationAnalysis {
    id: string;
    projectId: string;
    userId: string;
    status: VideoReplicationStatus;
    resultJson?: string;
    errorCode?: string;
    errorMessage?: string;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
}

export interface VideoReplicationRun {
    id: string;
    projectId: string;
    userId: string;
    idempotencyKey: string;
    version: number;
    isActive: boolean;
    voiceId?: string;
    videoModelId?: string;
    status: VideoReplicationStatus;
    segmentCount: number;
    succeededCount: number;
    failedCount: number;
    mergedResourceId?: string;
    comparisonResourceId?: string;
    configJson?: string;
    errorCode?: string;
    errorMessage?: string;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
}

export interface VideoReplicationSegment {
    id: string;
    runId: string;
    projectId: string;
    userId: string;
    segmentIndex: number;
    version: number;
    isActive: boolean;
    taskId?: string;
    videoModelId?: string;
    prompt?: string;
    scriptText?: string;
    startMs: number;
    endMs: number;
    durationMs: number;
    referenceResourceId?: string;
    paddedResourceId?: string;
    outputResourceId?: string;
    audioResourceId?: string;
    paramsJson?: string;
    status: VideoReplicationStatus;
    unitMicrocredits: number;
    errorCode?: string;
    errorMessage?: string;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
}

export interface VideoReplicationRunEvent {
    id: number;
    runId: string;
    eventType: string;
    segmentIndex?: number | null;
    payload?: unknown;
    createdAt: string;
}

export interface VideoReplicationVoice {
    id: string;
    userId: string;
    name: string;
    provider?: string;
    providerVoiceId?: string;
    sampleResourceId?: string;
    durationMs: number;
    consentConfirmed: boolean;
    consentAt?: string;
    metadataJson?: string;
    status: string;
    createdAt: string;
    updatedAt: string;
}

export interface VideoReplicationParseLinkResult {
    platform: string;
    title: string;
    coverUrl?: string;
    durationMs: number;
    sizeBytes: number;
    resource?: RemoteResource | null;
}

export interface CreateVideoReplicationProjectRequest {
    title: string;
    sourceType?: string;
    sourceUrl?: string;
    douyinItemId?: string;
    sourceResourceId?: string;
    sourceDurationMs?: number;
    sourceSizeBytes?: number;
    productName?: string;
    productResourceIds?: string[];
    packageText?: string;
    briefJson?: string;
}

export interface UpdateVideoReplicationProjectRequest {
    title?: string;
    productName?: string;
    productResourceIds?: string[];
    packageText?: string;
    briefJson?: string;
    sourceResourceId?: string;
    sourceUrl?: string;
    sourceType?: string;
    durationMs?: number;
    fileSize?: number;
    sourceDurationMs?: number;
    sourceSizeBytes?: number;
    packageVerified?: boolean;
}

export interface VideoReplicationProjectListResult {
    items: VideoReplicationProject[];
    total: number;
}

export interface VideoReplicationProjectDetail {
    project: VideoReplicationProject;
    analyses: VideoReplicationAnalysis[];
    runs: VideoReplicationRun[];
}

export interface StartVideoReplicationAnalysisRequest {
    modelId?: string;
    prompt?: string;
}

export interface OCRVideoReplicationPackageRequest {
    resourceId: string;
    save?: boolean;
}

export interface VideoReplicationOCRResult {
    ocrAvailable: boolean;
    text: string;
    message?: string;
}

export interface VideoReplicationSegmentInput {
    segmentIndex: number;
    prompt: string;
    scriptText?: string;
    startMs?: number;
    endMs?: number;
    durationMs?: number;
    referenceResourceId?: string;
    productResourceId?: string;
    padProductImage?: boolean;
    audioResourceId?: string;
    videoModelId?: string;
    params?: Record<string, unknown>;
}

export interface VideoReplicationRunQuoteRequest {
    videoModelId: string;
    voiceId?: string;
    segments: VideoReplicationSegmentInput[];
}

export interface CreateVideoReplicationRunRequest {
    idempotencyKey?: string;
    voiceId?: string;
    videoModelId: string;
    segments: VideoReplicationSegmentInput[];
    config?: Record<string, unknown>;
}

export interface RegenerateSegmentRequest {
    prompt?: string;
    scriptText?: string;
    videoModelId?: string;
    durationMs?: number;
    referenceResourceId?: string;
    productResourceId?: string;
    padProductImage?: boolean;
    params?: Record<string, unknown>;
}

export interface MergeVideoReplicationRunRequest {
    layout?: "side_by_side" | "top_bottom";
    leftLabel?: string;
    rightLabel?: string;
}

export interface VideoReplicationModelOption {
    id: string;
    name: string;
    recommended: boolean;
    tag: string;
    maxDurationSec: number;
    maxSegmentMicrocredits: number;
    available: boolean;
}

export interface VideoReplicationModelCatalog {
    models: VideoReplicationModelOption[];
    defaultVideoModelId: string;
}

export interface VideoReplicationCapabilities {
    maxDurationSec: number;
    maxSegments: number;
    comparisonLayout: "side_by_side" | "top_bottom" | string;
    linkParsingEnabled: boolean;
    ocrEnabled: boolean;
    voiceCloningEnabled: boolean;
    comparisonExportEnabled: boolean;
    maxConcurrentRunsPerUser: number;
    chromiumReady: boolean;
    whisperReady: boolean;
}

export interface VideoReplicationSegmentQuote {
    segmentIndex: number;
    videoModelId: string;
    durationMs: number;
    unitMicrocredits: number;
}

export interface VideoReplicationQuoteResult extends CommerceQuoteResult {
    segmentQuotes?: VideoReplicationSegmentQuote[];
}

export interface VideoReplicationRunDetail {
    run: VideoReplicationRun;
    segments: VideoReplicationSegment[];
    quote?: VideoReplicationQuoteResult;
    reused?: boolean;
    mergeStatus?: "succeeded" | "failed" | string;
    comparisonStatus?: "succeeded" | "failed" | "skipped" | string;
    comparisonError?: string;
}

export interface VideoReplicationCancelResult {
    run: VideoReplicationRun;
    segments: VideoReplicationSegment[];
    canceledPendingCount: number;
    canceledDispatchedCount: number;
    refundedOrderCount: number;
}

export interface CreateVideoReplicationVoiceRequest {
    name: string;
    provider?: string;
    providerVoiceId?: string;
    sampleResourceId: string;
    durationMs?: number;
    sizeBytes?: number;
    consentConfirmed: boolean;
    metadataJson?: string;
}

export interface VideoAgentEnvHealth {
    ffmpegReady?: boolean;
    ffprobeReady?: boolean;
    chromiumReady?: boolean;
    tesseractReady?: boolean;
    checkedAt?: string;
}

interface AdminVideoAgentOverviewResponse {
    envHealth?: VideoAgentEnvHealth;
}

export type SuggestedSegment = {
    segmentIndex: number;
    startMs: number;
    endMs: number;
    durationMs: number;
    prompt: string;
    scriptText?: string;
    shotType?: string;
};

export type VideoReplicationStreamState = "connecting" | "connected" | "reconnecting" | "disconnected";

export interface SubscribeRunEventsOptions {
    after?: number;
    follow?: boolean;
    signal?: AbortSignal;
    maxRetries?: number;
    getRunStatus?: () => VideoReplicationStatus | null | undefined;
    onEvent: (event: VideoReplicationRunEvent) => void;
    onConnectionChange?: (state: VideoReplicationStreamState) => void;
    onError?: (error: Error) => void;
}

export interface StreamCloseDecisionInput {
    aborted: boolean;
    follow: boolean;
    sawTerminalEvent: boolean;
    runStatus?: VideoReplicationStatus | null;
}

/**
 * 判断 SSE 流断开或自然结束后是否需要继续重连。
 * 仅回放到历史终态事件但 Run 实时状态仍为活跃（例如单段重绘后）时必须继续跟进。
 */
export function shouldReconnectVideoReplicationStream({ aborted, follow, sawTerminalEvent, runStatus }: StreamCloseDecisionInput): boolean {
    if (aborted) return false;
    if (runStatus !== undefined && runStatus !== null && String(runStatus).trim() !== "") {
        return !isVideoReplicationTerminalStatus(runStatus);
    }
    if (!follow) return false;
    return !sawTerminalEvent;
}

export function isVideoReplicationTerminalStatus(status?: string | null): boolean {
    return status === "succeeded" || status === "completed" || status === "failed" || status === "canceled";
}

export function isChromiumUnavailableError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err || "");
    return /chromium|无头浏览器|CHROME/i.test(msg);
}

export function videoComparisonDownloadUrl(runId: string): string {
    const base = String(apiBaseURL).replace(/\/+$/, "");
    return `${base}/video-replication/runs/${encodeURIComponent(runId)}/comparison-download`;
}

export function parseProductResourceIds(raw?: string): string[] {
    if (!raw || !raw.trim()) return [];
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
    } catch {
        return [];
    }
}

export function parseAnalysisSuggestedSegments(analysis?: VideoReplicationAnalysis | null): SuggestedSegment[] {
    if (!analysis?.resultJson?.trim()) return [];
    try {
        const parsed = JSON.parse(analysis.resultJson) as Record<string, unknown>;
        const list = parsed?.suggestedSegments;
        if (!Array.isArray(list)) return [];
        const result: SuggestedSegment[] = [];
        for (let i = 0; i < list.length; i += 1) {
            const item = list[i];
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            const startMs = Number.isFinite(Number(rec.startMs)) ? Math.max(0, Number(rec.startMs)) : i * 5000;
            const endMs = Number.isFinite(Number(rec.endMs)) ? Math.max(startMs + 1000, Number(rec.endMs)) : startMs + 5000;
            const durationMs = Number.isFinite(Number(rec.durationMs)) && Number(rec.durationMs) > 0 ? Number(rec.durationMs) : endMs - startMs;
            result.push({
                segmentIndex: Number.isInteger(Number(rec.segmentIndex)) ? Math.max(0, Number(rec.segmentIndex)) : i,
                startMs,
                endMs,
                durationMs,
                prompt: typeof rec.prompt === "string" ? rec.prompt.trim() : "",
                scriptText: typeof rec.scriptText === "string" ? rec.scriptText.trim() : "",
                shotType: typeof rec.shotType === "string" ? rec.shotType.trim() : "",
            });
        }
        return result.slice(0, 15);
    } catch {
        return [];
    }
}

export function parseVideoReplicationLink(url: string, signal?: AbortSignal) {
    return http.post<VideoReplicationParseLinkResult>("/video-replication/parse-link", { url: url.trim() }, { signal });
}

export function listVideoReplicationProjects(params: { page?: number; pageSize?: number } = {}, signal?: AbortSignal) {
    return http.get<VideoReplicationProjectListResult>("/video-replication/projects", {
        params: compactApiParams({
            page: params.page ?? 1,
            pageSize: params.pageSize ?? 20,
        }),
        signal,
    });
}

export function createVideoReplicationProject(payload: CreateVideoReplicationProjectRequest, signal?: AbortSignal) {
    return http.post<VideoReplicationProject>("/video-replication/projects", payload, { signal });
}

export function getVideoReplicationProject(id: string, signal?: AbortSignal) {
    return http.get<VideoReplicationProjectDetail>(`/video-replication/projects/${encodeURIComponent(id)}`, { signal });
}

export function updateVideoReplicationProject(id: string, payload: UpdateVideoReplicationProjectRequest, signal?: AbortSignal) {
    return http.patch<VideoReplicationProject>(`/video-replication/projects/${encodeURIComponent(id)}`, payload, { signal });
}

export function deleteVideoReplicationProject(id: string, signal?: AbortSignal) {
    return http.delete<{ deleted: boolean }>(`/video-replication/projects/${encodeURIComponent(id)}`, { signal });
}

export function startVideoReplicationAnalysis(projectId: string, payload: StartVideoReplicationAnalysisRequest = {}, signal?: AbortSignal) {
    return http.post<VideoReplicationAnalysis>(`/video-replication/projects/${encodeURIComponent(projectId)}/analyze`, payload, { signal });
}

export function cancelVideoReplicationAnalysis(analysisId: string, signal?: AbortSignal) {
    return http.post<VideoReplicationAnalysis>(`/video-replication/analyses/${encodeURIComponent(analysisId)}/cancel`, {}, { signal });
}

export function ocrVideoReplicationPackage(projectId: string, payload: OCRVideoReplicationPackageRequest, signal?: AbortSignal) {
    return http.post<VideoReplicationOCRResult>(`/video-replication/projects/${encodeURIComponent(projectId)}/ocr-package`, payload, { signal });
}

export function getVideoReplicationModels(signal?: AbortSignal) {
    return http.get<VideoReplicationModelCatalog>("/video-replication/models", { signal });
}

export function getVideoReplicationCapabilities(signal?: AbortSignal) {
    return http.get<VideoReplicationCapabilities>("/video-replication/capabilities", { signal });
}

export function quoteVideoReplicationRun(projectId: string, payload: VideoReplicationRunQuoteRequest, signal?: AbortSignal) {
    return http.post<VideoReplicationQuoteResult>(`/video-replication/projects/${encodeURIComponent(projectId)}/runs/quote`, payload, { signal });
}

export function createVideoReplicationRun(projectId: string, payload: CreateVideoReplicationRunRequest, signal?: AbortSignal) {
    return http.post<VideoReplicationRunDetail>(`/video-replication/projects/${encodeURIComponent(projectId)}/runs`, payload, { signal });
}

export function getVideoReplicationRun(runId: string, signal?: AbortSignal) {
    return http.get<VideoReplicationRunDetail>(`/video-replication/runs/${encodeURIComponent(runId)}`, { signal });
}

export function cancelVideoReplicationRun(runId: string, signal?: AbortSignal) {
    return http.post<VideoReplicationCancelResult>(`/video-replication/runs/${encodeURIComponent(runId)}/cancel`, {}, { signal });
}

export function regenerateVideoReplicationSegment(runId: string, segmentIndex: number, payload: RegenerateSegmentRequest = {}, signal?: AbortSignal) {
    return http.post<VideoReplicationSegment>(`/video-replication/runs/${encodeURIComponent(runId)}/segments/${segmentIndex}/regenerate`, payload, { signal });
}

export function activateVideoReplicationSegmentVersion(runId: string, segmentIndex: number, version: number, signal?: AbortSignal) {
    return http.put<VideoReplicationSegment>(`/video-replication/runs/${encodeURIComponent(runId)}/segments/${segmentIndex}/activate`, { version }, { signal });
}

export function mergeVideoReplicationRun(runId: string, payload: MergeVideoReplicationRunRequest = {}, signal?: AbortSignal) {
    return http.post<VideoReplicationRunDetail>(`/video-replication/runs/${encodeURIComponent(runId)}/merge`, payload, { signal });
}

export async function listVideoReplicationVoices(signal?: AbortSignal): Promise<VideoReplicationVoice[]> {
    const res = await http.get<{ items?: VideoReplicationVoice[] }>("/video-replication/voices", { signal });
    return Array.isArray(res?.items) ? res.items : [];
}

export function createVideoReplicationVoice(payload: CreateVideoReplicationVoiceRequest, signal?: AbortSignal) {
    return http.post<VideoReplicationVoice>("/video-replication/voices", payload, { signal });
}

export function deleteVideoReplicationVoice(id: string, signal?: AbortSignal) {
    return http.delete<{ deleted: boolean }>(`/video-replication/voices/${encodeURIComponent(id)}`, { signal });
}

/** 仅管理员可调用的环境探针读取，避免普通用户触发 403。 */
export async function getAdminVideoAgentEnvHealth(signal?: AbortSignal): Promise<VideoAgentEnvHealth | null> {
    try {
        const res = await http.get<AdminVideoAgentOverviewResponse>("/admin/video-agent/overview", { signal });
        return res?.envHealth ?? null;
    } catch {
        return null;
    }
}

/**
 * 订阅复刻运行 SSE 事件流（支持 Last-Event-ID / ?after= 断点续传与指数退避重连）。
 * 返回取消函数，组件卸载或切换运行 ID 时调用。
 */
export function subscribeVideoReplicationRunEvents(runId: string, options: SubscribeRunEventsOptions): () => void {
    const controller = new AbortController();
    const externalAbort = () => controller.abort();
    if (options.signal) {
        if (options.signal.aborted) {
            return () => undefined;
        }
        options.signal.addEventListener("abort", externalAbort, { once: true });
    }

    let cursor = Math.max(0, Math.floor(options.after ?? 0));
    let failures = 0;
    const maxRetries = options.maxRetries ?? 12;

    const sleep = (ms: number) =>
        new Promise<void>((resolve) => {
            if (controller.signal.aborted) {
                resolve();
                return;
            }
            const timer = window.setTimeout(() => {
                controller.signal.removeEventListener("abort", onAbort);
                resolve();
            }, ms);
            const onAbort = () => {
                window.clearTimeout(timer);
                resolve();
            };
            controller.signal.addEventListener("abort", onAbort, { once: true });
        });

    const loop = async () => {
        const base = String(apiBaseURL).replace(/\/+$/, "");
        while (!controller.signal.aborted) {
            options.onConnectionChange?.(failures > 0 ? "reconnecting" : "connecting");
            try {
                const params = new URLSearchParams();
                if (cursor > 0) params.set("after", String(cursor));
                if (options.follow) params.set("follow", "1");
                const query = params.toString();
                const url = `${base}/video-replication/runs/${encodeURIComponent(runId)}/events${query ? `?${query}` : ""}`;
                const response = await fetch(url, {
                    method: "GET",
                    credentials: "include",
                    signal: controller.signal,
                    headers: {
                        Accept: "text/event-stream",
                        ...(cursor > 0 ? { "Last-Event-ID": String(cursor) } : {}),
                    },
                });
                if (!response.ok) {
                    const err = new ApiError(`事件流连接失败 (${response.status})`, { status: response.status });
                    if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                        options.onConnectionChange?.("disconnected");
                        options.onError?.(err);
                        return;
                    }
                    throw err;
                }
                if (!response.body || !(response.headers.get("content-type") || "").toLowerCase().includes("text/event-stream")) {
                    throw new Error("事件流响应类型无效");
                }

                failures = 0;
                options.onConnectionChange?.("connected");

                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                const parser = createTaskTextStreamParser();
                let sawTerminalEvent = false;

                try {
                    while (!controller.signal.aborted) {
                        const { value, done } = await reader.read();
                        if (done) {
                            consumeTaskTextStream(parser, decoder.decode(), () => undefined, true);
                            break;
                        }
                        consumeTaskTextStream(parser, decoder.decode(value, { stream: true }), (item) => {
                            if (controller.signal.aborted) return;
                            const raw = (item.data ?? {}) as Record<string, unknown>;
                            const eventId = typeof item.id === "number" && Number.isFinite(item.id) ? item.id : Number(raw.id);
                            if (Number.isFinite(eventId) && eventId > 0) {
                                if (eventId <= cursor) return;
                                cursor = eventId;
                            }
                            const eventType = typeof raw.eventType === "string" && raw.eventType.trim() ? raw.eventType.trim() : item.event;
                            const segIdxRaw = raw.segmentIndex;
                            const segmentIndex = typeof segIdxRaw === "number" && Number.isInteger(segIdxRaw) ? segIdxRaw : null;
                            const event: VideoReplicationRunEvent = {
                                id: Number.isFinite(eventId) && eventId > 0 ? eventId : cursor,
                                runId: typeof raw.runId === "string" ? raw.runId : runId,
                                eventType,
                                segmentIndex,
                                payload: raw.payload,
                                createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
                            };
                            if (eventType === "run.succeeded" || eventType === "run.completed" || eventType === "run.failed" || eventType === "run.canceled") {
                                sawTerminalEvent = true;
                            }
                            options.onEvent(event);
                        });
                    }
                } finally {
                    void reader.cancel().catch(() => undefined);
                }
                const liveStatus = options.getRunStatus?.();
                const shouldReconnect = shouldReconnectVideoReplicationStream({
                    aborted: controller.signal.aborted,
                    follow: Boolean(options.follow),
                    sawTerminalEvent,
                    runStatus: liveStatus,
                });
                if (controller.signal.aborted) return;
                if (!shouldReconnect) {
                    options.onConnectionChange?.("disconnected");
                    return;
                }
                options.onConnectionChange?.("reconnecting");
                await sleep(1000);
            } catch (error) {
                if (controller.signal.aborted) return;
                failures += 1;
                if (failures > maxRetries) {
                    options.onConnectionChange?.("disconnected");
                    options.onError?.(error instanceof Error ? error : new Error("事件流重连失败"));
                    return;
                }
                options.onConnectionChange?.("reconnecting");
                const backoff = Math.min(15_000, 800 * 2 ** Math.min(failures - 1, 5));
                await sleep(backoff);
            }
        }
    };

    void loop();

    return () => {
        if (options.signal) {
            options.signal.removeEventListener("abort", externalAbort);
        }
        controller.abort();
    };
}
