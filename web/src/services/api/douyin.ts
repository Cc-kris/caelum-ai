import { apiBaseURL, compactApiParams, http } from "@/services/api/request";
import { resourceFileUrl } from "@/services/api/resources";

export type DouyinHotPeriod = "24h" | "7d" | "30d";
export type DouyinHotSort = "sales" | "digg" | "latest";

export interface DouyinHotQuery {
    category?: string;
    period?: DouyinHotPeriod | "";
    sort?: DouyinHotSort | "";
    q?: string;
    page?: number;
    pageSize?: number;
}

export interface DouyinHotItem {
    id: string;
    externalId: string;
    category: string;
    title: string;
    authorName?: string;
    authorAvatarUrl?: string;
    videoUrl?: string;
    coverUrl?: string;
    coverResourceId?: string;
    cachedVideoResourceId?: string;
    durationMs: number;
    salesScore: number;
    diggCount: number;
    commentCount: number;
    shareCount: number;
    blocked: boolean;
    rawJson?: string;
    publishedAt?: string;
    syncedAt?: string;
    createdAt: string;
    updatedAt: string;
    bookmarked?: boolean;
}

export interface DouyinHotPage {
    items: DouyinHotItem[];
    total: number;
    page: number;
    pageSize: number;
}

export interface DouyinHotAnalysis {
    id: string;
    itemId: string;
    summary?: string;
    hooksJson?: string;
    scriptOutlineJson?: string;
    metricsJson?: string;
    rawJson?: string;
    status: string;
    createdAt: string;
    updatedAt: string;
}

export interface DouyinParsedMetric {
    label: string;
    value: string;
}

export interface DouyinParsedAnalysis {
    summary: string;
    hooks: string[];
    sellingPoints: string[];
    transcript: string;
    metrics: DouyinParsedMetric[];
}

export interface DouyinBookmarkResponse {
    itemId?: string;
    bookmarked: boolean;
}

export interface DouyinSyncConfig {
    id: string;
    category: string;
    label?: string;
    enabled: boolean;
    intervalMinutes: number;
    maxItems: number;
    paramsJson?: string;
    lastSyncedAt?: string;
    createdAt: string;
    updatedAt: string;
}

export interface DouyinSyncConfigInput {
    category: string;
    label: string;
    enabled: boolean;
    intervalMinutes: number;
    maxItems: number;
    paramsJson: string;
}

export interface DouyinAdminConfigView {
    sandbaseConfigured: boolean;
    categories: DouyinSyncConfig[];
}

export interface DouyinSyncRun {
    id: string;
    category?: string;
    triggerType: string;
    status: string;
    fetchedCount: number;
    upsertedCount: number;
    errorMessage?: string;
    startedAt: string;
    finishedAt?: string;
    createdAt: string;
}

export interface DouyinSyncRunPage {
    items: DouyinSyncRun[];
    total: number;
    page: number;
    pageSize: number;
}

export interface DouyinSyncResult {
    skipped: boolean;
    reason?: string;
    runs: DouyinSyncRun[];
}

export const DOUYIN_CATEGORY_OPTIONS: Array<{ value: string; label: string }> = [
    { value: "hot-total", label: "综合带货" },
    { value: "beauty", label: "美妆护肤" },
    { value: "apparel", label: "服饰鞋包" },
    { value: "food", label: "食品饮料" },
    { value: "home", label: "居家日用" },
    { value: "digital", label: "数码家电" },
    { value: "mother-baby", label: "母婴亲子" },
];

const DOUYIN_CATEGORY_LABEL_MAP = new Map<string, string>(DOUYIN_CATEGORY_OPTIONS.map((item) => [item.value, item.label]));

export function douyinCategoryLabel(category?: string): string {
    const trimmed = category?.trim() || "";
    if (!trimmed) return "未分类";
    return DOUYIN_CATEGORY_LABEL_MAP.get(trimmed) ?? trimmed;
}

export function douyinHotMediaUrl(id: string): string {
    const base = String(apiBaseURL).replace(/\/+$/, "");
    return `${base}/douyin/hot/${encodeURIComponent(id)}/media`;
}

export function resolveDouyinCoverCandidates(item: Pick<DouyinHotItem, "coverResourceId" | "coverUrl">): string[] {
    const candidates: string[] = [];
    const resId = item.coverResourceId?.trim();
    if (resId) {
        candidates.push(resourceFileUrl(resId));
    }
    const remote = item.coverUrl?.trim();
    if (remote && !candidates.includes(remote)) {
        candidates.push(remote);
    }
    return candidates;
}

export function formatDouyinDuration(durationMs?: number): string {
    if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return "";
    const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function formatDouyinCount(value?: number): string {
    if (value == null || !Number.isFinite(value)) return "0";
    if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}亿`;
    if (value >= 10_000) return `${(value / 10_000).toFixed(1)}万`;
    return Math.round(value).toLocaleString("zh-CN");
}

function safeParseJson(raw?: string): unknown {
    if (!raw || !raw.trim()) return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

function toStringList(value: unknown): string[] {
    if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed ? [trimmed] : [];
    }
    if (Array.isArray(value)) {
        const list: string[] = [];
        for (const entry of value) {
            if (typeof entry === "string") {
                const text = entry.trim();
                if (text) list.push(text);
                continue;
            }
            if (entry && typeof entry === "object") {
                const record = entry as Record<string, unknown>;
                const time = typeof record.time === "string" ? record.time.trim() : typeof record.range === "string" ? record.range.trim() : "";
                const label = typeof record.title === "string" ? record.title.trim() : typeof record.label === "string" ? record.label.trim() : "";
                const content =
                    typeof record.content === "string"
                        ? record.content.trim()
                        : typeof record.text === "string"
                          ? record.text.trim()
                          : typeof record.hook === "string"
                            ? record.hook.trim()
                            : typeof record.description === "string"
                              ? record.description.trim()
                              : typeof record.point === "string"
                                ? record.point.trim()
                                : "";
                const parts = [time ? `[${time}]` : "", label, content].filter(Boolean);
                if (parts.length > 0) list.push(parts.join(" "));
            }
        }
        return list;
    }
    if (value && typeof value === "object") {
        const record = value as Record<string, unknown>;
        return Object.entries(record)
            .map(([key, item]) => {
                const text = typeof item === "string" ? item.trim() : typeof item === "number" ? String(item) : "";
                return text ? `${key}：${text}` : "";
            })
            .filter(Boolean);
    }
    return [];
}

function extractTranscript(raw: unknown, outline: unknown): string {
    const candidates: unknown[] = [];
    if (raw && typeof raw === "object") {
        const r = raw as Record<string, unknown>;
        candidates.push(r.transcript, r.voiceover, r.oralScript, r.script, r.spokenText, r.fullText, r.narration);
    }
    if (outline && typeof outline === "object" && !Array.isArray(outline)) {
        const o = outline as Record<string, unknown>;
        candidates.push(o.transcript, o.voiceover, o.oralScript, o.script, o.fullText, o.narration);
    }
    for (const candidate of candidates) {
        if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
        if (Array.isArray(candidate)) {
            const lines = toStringList(candidate);
            if (lines.length > 0) return lines.join("\n");
        }
    }
    return "";
}

function extractMetrics(raw: unknown): DouyinParsedMetric[] {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const entries = Object.entries(raw as Record<string, unknown>);
    const metrics: DouyinParsedMetric[] = [];
    for (const [key, value] of entries) {
        if (value == null) continue;
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
            const text = String(value).trim();
            if (text) metrics.push({ label: key, value: text });
        }
    }
    return metrics;
}

export function parseDouyinAnalysis(analysis?: DouyinHotAnalysis | null): DouyinParsedAnalysis {
    if (!analysis) {
        return { summary: "", hooks: [], sellingPoints: [], transcript: "", metrics: [] };
    }
    const hooksRaw = safeParseJson(analysis.hooksJson);
    const outlineRaw = safeParseJson(analysis.scriptOutlineJson);
    const metricsRaw = safeParseJson(analysis.metricsJson);
    const fullRaw = safeParseJson(analysis.rawJson);

    let hooks = toStringList(hooksRaw);
    if (hooks.length === 0 && analysis.hooksJson?.trim() && hooksRaw === null) {
        hooks = [analysis.hooksJson.trim()];
    }

    let sellingPoints: string[] = [];
    if (Array.isArray(outlineRaw)) {
        sellingPoints = toStringList(outlineRaw);
    } else if (outlineRaw && typeof outlineRaw === "object") {
        const obj = outlineRaw as Record<string, unknown>;
        sellingPoints = toStringList(obj.sellingPoints ?? obj.rhythm ?? obj.beats ?? obj.steps ?? obj.points ?? obj.outline ?? obj);
    } else if (analysis.scriptOutlineJson?.trim()) {
        sellingPoints = [analysis.scriptOutlineJson.trim()];
    }

    const transcript = extractTranscript(fullRaw, outlineRaw);
    const metrics = extractMetrics(metricsRaw);

    return {
        summary: analysis.summary?.trim() || "",
        hooks,
        sellingPoints,
        transcript,
        metrics,
    };
}

export const listDouyinHot = (params: DouyinHotQuery = {}, signal?: AbortSignal) =>
    http.get<DouyinHotPage>("/douyin/hot", {
        params: compactApiParams({
            category: params.category && params.category !== "all" ? params.category : undefined,
            period: params.period || undefined,
            sort: params.sort || undefined,
            q: params.q?.trim() || undefined,
            page: params.page,
            pageSize: params.pageSize,
        }),
        signal,
    });

export const getDouyinAnalysis = (id: string, signal?: AbortSignal) => http.get<DouyinHotAnalysis>(`/douyin/hot/${encodeURIComponent(id)}/analysis`, { signal });

export const toggleDouyinBookmark = (id: string) => http.post<DouyinBookmarkResponse>(`/douyin/hot/${encodeURIComponent(id)}/bookmark`);

export const getAdminDouyinConfig = (signal?: AbortSignal) => http.get<DouyinAdminConfigView>("/admin/douyin/config", { signal });

export const updateAdminDouyinConfig = (categories: DouyinSyncConfigInput[]) => http.put<DouyinAdminConfigView>("/admin/douyin/config", { categories });

export const triggerAdminDouyinSync = (category?: string) => http.post<DouyinSyncResult>("/admin/douyin/sync", category?.trim() ? { category: category.trim() } : {});

export const listAdminDouyinRuns = (params: { page?: number; pageSize?: number } = {}, signal?: AbortSignal) =>
    http.get<DouyinSyncRunPage>("/admin/douyin/runs", {
        params: compactApiParams({
            page: params.page,
            pageSize: params.pageSize,
        }),
        signal,
    });

export const setAdminDouyinItemBlocked = (id: string, blocked: boolean) => http.patch<DouyinHotItem>(`/admin/douyin/items/${encodeURIComponent(id)}/block`, { blocked });
