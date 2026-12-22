import { apiBaseURL, ApiError, compactApiParams, http, type BackendEnvelope } from "@/services/api/request";
import { consumeTaskTextStream, createTaskTextStreamParser } from "@/services/api/task-text-stream";

export type ShopScriptMode = "generate" | "polish_shot";
export type ShopScriptStatus = "draft" | "generated" | string;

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

export interface ShopScriptCharacter {
    id: string;
    userId: string;
    name: string;
    persona?: string;
    tone?: string;
    avatarResourceId?: string;
    voiceId?: string;
    metadataJson?: string;
    createdAt: string;
    updatedAt: string;
}

export interface ShopScriptCharacterInput {
    name: string;
    persona?: string;
    tone?: string;
    avatarResourceId?: string;
    voiceId?: string;
    metadataJson?: string;
}

export interface ShopScriptCharacterSnapshot {
    id?: string;
    name?: string;
    persona?: string;
    tone?: string;
    avatarResourceId?: string;
    voiceId?: string;
}

export interface ShopScriptProductInfo {
    name?: string;
    category?: string;
    sellingPoints?: string[];
    targetAudience?: string;
    priceOrPromo?: string;
    scene?: string;
    notes?: string;
    rawText?: string;
}

export interface ShopScriptShot {
    index: number;
    title?: string;
    durationSec: number;
    shotSize?: string;
    camera?: string;
    scene?: string;
    visual?: string;
    action?: string;
    dialogue?: string;
    audio?: string;
    productFocus?: string;
    transition?: string;
    /** 屏幕花字 / 字幕提示 */
    notes?: string;
}

export interface ShopScriptProject {
    id: string;
    userId: string;
    title: string;
    productInfoJson?: string;
    directorMethod?: string;
    selectedSkillsJson?: string;
    characterId?: string;
    characterSnapshotJson?: string;
    shotsJson?: string;
    totalDurationSec: number;
    status: ShopScriptStatus;
    createdAt: string;
    updatedAt: string;
}

export interface ShopScriptProjectInput {
    title: string;
    productInfo?: ShopScriptProductInfo;
    productInfoJson?: string;
    directorMethod?: string;
    selectedSkillIds?: string[];
    selectedSkillsJson?: string;
    characterId?: string;
    characterSnapshotJson?: string;
    shots?: ShopScriptShot[];
    shotsJson?: string;
    status?: ShopScriptStatus;
}

export interface ShopScriptProjectListResult {
    items: ShopScriptProject[];
    total: number;
    page: number;
    pageSize: number;
}

export interface ShopScriptTokenUsage {
    inputTokens: number;
    outputTokens: number;
    cachedTokens?: number;
    cacheWriteTokens?: number;
    chargedMicrocredits: number;
    refundedMicrocredits: number;
    reservedMicrocredits: number;
}

export interface ShopScriptGenerateRequest {
    projectId?: string;
    title?: string;
    mode?: ShopScriptMode;
    shotIndex?: number;
    instruction?: string;
    productInfo?: ShopScriptProductInfo;
    productInfoJson?: string;
    directorMethod?: string;
    format?: string;
    selectedSkillIds?: string[];
    characterId?: string;
    shots?: ShopScriptShot[];
    targetDurationSec?: number;
    aspectRatio?: string;
    language?: string;
    logicalModelId?: string;
    channelModelId?: string;
    maxOutputTokens?: number;
    idempotencyKey?: string;
}

export interface ShopScriptGenerateResult {
    project: ShopScriptProject | null;
    shots: ShopScriptShot[];
    polishedShot?: ShopScriptShot;
    shotIndex?: number;
    usedSkills: string[];
    ignoredSkills?: string[];
    directorMethod?: string;
    totalDurationSec: number;
    billingOrderId?: string;
    usage: ShopScriptTokenUsage;
}

export interface ShopScriptStreamMeta {
    mode?: ShopScriptMode | string;
    usedSkills?: string[];
    ignoredSkills?: string[];
    directorMethod?: string;
    shotIndex?: number;
    billingOrderId?: string;
    reservedMicrocredits?: number;
}

export interface StreamShopScriptOptions {
    signal?: AbortSignal;
    onMeta?: (meta: ShopScriptStreamMeta) => void;
    onDelta?: (chunk: string, accumulated: string) => void;
}

export interface ShopClipDraftRequest {
    title: string;
    subtitlesJson?: string;
    configJson?: string;
    totalDurationMs?: number;
    status?: string;
}

export interface ShopClipDraftResult {
    id: string;
    title?: string;
    status?: string;
}

function safeJsonParse<T>(raw: string | undefined, fallback: T): T {
    if (!raw || !raw.trim()) return fallback;
    try {
        return JSON.parse(raw) as T;
    } catch {
        return fallback;
    }
}

export function normalizeShot(shot: Partial<ShopScriptShot>, fallbackIndex: number): ShopScriptShot {
    const rawDuration = Number(shot.durationSec);
    const durationSec = Number.isFinite(rawDuration) && rawDuration >= 0 ? Math.round(rawDuration * 10) / 10 : 0;
    return {
        index: Number.isInteger(shot.index) && (shot.index ?? 0) > 0 ? (shot.index as number) : fallbackIndex,
        title: typeof shot.title === "string" ? shot.title : "",
        durationSec,
        shotSize: typeof shot.shotSize === "string" ? shot.shotSize : "",
        camera: typeof shot.camera === "string" ? shot.camera : "",
        scene: typeof shot.scene === "string" ? shot.scene : "",
        visual: typeof shot.visual === "string" ? shot.visual : "",
        action: typeof shot.action === "string" ? shot.action : "",
        dialogue: typeof shot.dialogue === "string" ? shot.dialogue : "",
        audio: typeof shot.audio === "string" ? shot.audio : "",
        productFocus: typeof shot.productFocus === "string" ? shot.productFocus : "",
        transition: typeof shot.transition === "string" ? shot.transition : "",
        notes: typeof shot.notes === "string" ? shot.notes : "",
    };
}

export function parseShopScriptShots(raw?: string): ShopScriptShot[] {
    const parsed = safeJsonParse<unknown>(raw, []);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((entry, idx) => normalizeShot(entry && typeof entry === "object" ? (entry as Partial<ShopScriptShot>) : {}, idx + 1));
}

export function parseShopScriptProductInfo(raw?: string): ShopScriptProductInfo {
    const parsed = safeJsonParse<unknown>(raw, null);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { sellingPoints: [] };
    }
    const obj = parsed as Record<string, unknown>;
    const points = Array.isArray(obj.sellingPoints) ? obj.sellingPoints.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim()) : [];
    return {
        name: typeof obj.name === "string" ? obj.name : "",
        category: typeof obj.category === "string" ? obj.category : "",
        sellingPoints: points,
        targetAudience: typeof obj.targetAudience === "string" ? obj.targetAudience : "",
        priceOrPromo: typeof obj.priceOrPromo === "string" ? obj.priceOrPromo : "",
        scene: typeof obj.scene === "string" ? obj.scene : "",
        notes: typeof obj.notes === "string" ? obj.notes : "",
        rawText: typeof obj.rawText === "string" ? obj.rawText : "",
    };
}

export function parseShopScriptSelectedSkills(raw?: string): string[] {
    const parsed = safeJsonParse<unknown>(raw, []);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim());
}

export function parseShopScriptCharacterSnapshot(raw?: string): ShopScriptCharacterSnapshot | null {
    const parsed = safeJsonParse<unknown>(raw, null);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as ShopScriptCharacterSnapshot;
}

export function calculateTotalDurationSec(shots: readonly ShopScriptShot[]): number {
    let total = 0;
    for (const shot of shots) {
        const d = Number(shot.durationSec);
        if (Number.isFinite(d) && d > 0) total += d;
    }
    return Math.round(total * 10) / 10;
}

export function reindexShots(shots: readonly ShopScriptShot[]): ShopScriptShot[] {
    return shots.map((shot, idx) => ({ ...shot, index: idx + 1 }));
}

export function createEmptyShot(index: number, overrides: Partial<ShopScriptShot> = {}): ShopScriptShot {
    return normalizeShot(
        {
            index,
            durationSec: 4,
            shotSize: "中景",
            visual: "",
            action: "",
            dialogue: "",
            audio: "轻快节奏",
            productFocus: "",
            notes: "",
            ...overrides,
        },
        index,
    );
}

// ---------- REST API (via http) ----------

export function getShopScriptCatalog(signal?: AbortSignal) {
    return http.get<ShopScriptCatalog>("/shop/script/catalog", { signal });
}

export function listShopScriptCharacters(signal?: AbortSignal) {
    return http.get<{ items: ShopScriptCharacter[] }>("/shop/script/characters", { signal }).then((res) => (Array.isArray(res?.items) ? res.items : []));
}

export function createShopScriptCharacter(input: ShopScriptCharacterInput) {
    return http.post<ShopScriptCharacter>("/shop/script/characters", input);
}

export function updateShopScriptCharacter(id: string, input: ShopScriptCharacterInput) {
    return http.put<ShopScriptCharacter>(`/shop/script/characters/${encodeURIComponent(id)}`, input);
}

export function deleteShopScriptCharacter(id: string) {
    return http.delete<{ deleted: boolean; detachedProjects: number }>(`/shop/script/characters/${encodeURIComponent(id)}`);
}

export function listShopScriptProjects(params: { page?: number; pageSize?: number } = {}, signal?: AbortSignal) {
    return http.get<ShopScriptProjectListResult>("/shop/script/projects", {
        params: compactApiParams({
            page: params.page ?? 1,
            pageSize: params.pageSize ?? 20,
        }),
        signal,
    });
}

export function getShopScriptProject(id: string, signal?: AbortSignal) {
    return http.get<ShopScriptProject>(`/shop/script/projects/${encodeURIComponent(id)}`, { signal });
}

export function createShopScriptProject(input: ShopScriptProjectInput) {
    return http.post<ShopScriptProject>("/shop/script/projects", input);
}

export function updateShopScriptProject(id: string, input: ShopScriptProjectInput) {
    return http.put<ShopScriptProject>(`/shop/script/projects/${encodeURIComponent(id)}`, input);
}

export function deleteShopScriptProject(id: string) {
    return http.delete<{ deleted: boolean }>(`/shop/script/projects/${encodeURIComponent(id)}`);
}

export function generateShopScript(req: ShopScriptGenerateRequest, signal?: AbortSignal) {
    return http.post<ShopScriptGenerateResult>("/shop/script/generate", req, { signal });
}

/** 创建抖音直发包装草稿（供 /shop/script -> /shop/works 跳转使用）。 */
export function createShopClipDraft(input: ShopClipDraftRequest) {
    return http.post<ShopClipDraftResult>("/shop/clips", input);
}

// ---------- SSE Streaming API (raw fetch) ----------

function isAbortError(error: unknown): boolean {
    return error instanceof DOMException && error.name === "AbortError";
}

function buildStreamUrl(): string {
    const base = String(apiBaseURL).replace(/\/+$/, "");
    return `${base}/shop/script/generate/stream`;
}

/**
 * 流式调用 POST /api/shop/script/generate/stream（支持 mode="generate" 与 mode="polish_shot"）。
 * 取消时透传 AbortError，预检失败（HTTP 非 2xx）解析后端 JSON 信封并抛出 ApiError。
 */
export async function streamShopScript(req: ShopScriptGenerateRequest, options: StreamShopScriptOptions = {}): Promise<ShopScriptGenerateResult> {
    const response = await fetch(buildStreamUrl(), {
        method: "POST",
        credentials: "include",
        headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
        },
        body: JSON.stringify(req),
        signal: options.signal,
    });

    if (!response.ok) {
        let envelope: Partial<BackendEnvelope<unknown>> | null = null;
        try {
            envelope = (await response.json()) as Partial<BackendEnvelope<unknown>>;
        } catch {
            envelope = null;
        }
        throw new ApiError(envelope?.msg || `剧本流式生成请求失败 (${response.status})`, {
            status: response.status,
            code: typeof envelope?.code === "number" ? envelope.code : response.status,
            reason: envelope?.reason,
            details: envelope?.details,
        });
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (!contentType.includes("text/event-stream")) {
        let envelope: Partial<BackendEnvelope<ShopScriptGenerateResult>> | null = null;
        try {
            envelope = (await response.json()) as Partial<BackendEnvelope<ShopScriptGenerateResult>>;
        } catch {
            envelope = null;
        }
        if (envelope && envelope.code === 0 && envelope.data) {
            return envelope.data;
        }
        throw new ApiError(envelope?.msg || "剧本流式响应格式无效", {
            status: response.status,
            code: typeof envelope?.code === "number" ? envelope.code : response.status,
            reason: envelope?.reason,
            details: envelope?.details,
        });
    }

    if (!response.body) {
        throw new ApiError("响应体为空，无法读取 SSE 流", { status: response.status });
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parser = createTaskTextStreamParser();
    let accumulated = "";
    let finalResult: ShopScriptGenerateResult | null = null;
    let streamError: ApiError | null = null;

    const handleEvent = (item: { event: string; data?: unknown }) => {
        if (item.event === "meta") {
            if (item.data && typeof item.data === "object") {
                options.onMeta?.(item.data as ShopScriptStreamMeta);
            }
            return;
        }
        if (item.event === "delta") {
            const payload = item.data as { text?: unknown } | undefined;
            const chunk = typeof payload?.text === "string" ? payload.text : "";
            if (chunk) {
                accumulated += chunk;
                options.onDelta?.(chunk, accumulated);
            }
            return;
        }
        if (item.event === "error") {
            const payload = item.data as { code?: unknown; msg?: unknown; reason?: unknown } | undefined;
            streamError = new ApiError(typeof payload?.msg === "string" && payload.msg.trim() ? payload.msg.trim() : "剧本生成失败", {
                code: typeof payload?.code === "number" ? payload.code : 500,
                reason: typeof payload?.reason === "string" ? payload.reason : undefined,
            });
            return;
        }
        if (item.event === "done") {
            if (item.data && typeof item.data === "object") {
                finalResult = item.data as ShopScriptGenerateResult;
            }
        }
    };

    try {
        for (;;) {
            if (options.signal?.aborted) {
                throw new DOMException("已停止生成", "AbortError");
            }
            const { value, done } = await reader.read();
            if (done) {
                consumeTaskTextStream(parser, decoder.decode(), handleEvent, true);
                break;
            }
            consumeTaskTextStream(parser, decoder.decode(value, { stream: true }), handleEvent);
            if (streamError) {
                throw streamError;
            }
        }
    } catch (error) {
        if (isAbortError(error) || options.signal?.aborted) {
            throw new DOMException("已停止生成", "AbortError");
        }
        throw error;
    } finally {
        void reader.cancel().catch(() => undefined);
    }

    if (streamError) {
        throw streamError;
    }
    if (!finalResult) {
        throw new ApiError("流式生成提前结束，未收到完整分镜结果", { status: 500 });
    }
    return finalResult;
}
