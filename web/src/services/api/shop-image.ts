import { compactApiParams, http } from "@/services/api/request";

export type ShopImageMode = "chat" | "three_view" | "tryon" | "background" | "pattern";

export type ShopImageExecutionStatus = "pending" | "queued" | "running" | "succeeded" | "failed" | "canceled";

export type ShopImageInputRole = "product" | "model" | "garment" | "background" | "pattern_source";

export interface ShopImageInputRef {
    storageKey: string;
    role: string;
}

export interface CommerceQuoteRequest {
    capability: "image" | "video" | "text" | "audio";
    logicalModelId?: string;
    channelModelId?: string;
    scene?: string;
    units: number;
    params?: Record<string, unknown>;
}

export interface CommerceQuoteResult {
    unitMicrocredits: number;
    totalMicrocredits: number;
    taskCount: number;
    outputCount: number;
    capabilityPool?: string;
    sufficient: boolean;
    availableMicrocredits: number;
}

export interface ShopImageTaskRequest {
    mode: ShopImageMode;
    productResourceIds: string[];
    modelResourceId?: string;
    garmentResourceIds?: string[];
    backgroundResourceId?: string;
    prompt: string;
    negativePrompt?: string;
    logicalModelId?: string;
    channelModelId?: string;
    ratio?: string;
    resolution?: string;
    count: number;
    projectId?: string;
    idempotencyKey?: string;
}

export interface ShopImageExecutionRecord {
    id: string;
    userId: string;
    projectId?: string;
    roundId?: string;
    pageId?: string;
    sourceModule: string;
    mode?: string;
    taskId?: string;
    resourceId?: string;
    logicalModelId?: string;
    channelModelId?: string;
    prompt?: string;
    negativePrompt?: string;
    ratio?: string;
    resolution?: string;
    inputResourcesJson?: string;
    paramsJson?: string;
    idempotencyKey?: string;
    status: ShopImageExecutionStatus;
    errorCode?: string;
    errorMessage?: string;
    unitMicrocredits: number;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
}

export interface ShopImageTaskResult {
    mode: ShopImageMode;
    count: number;
    executions: ShopImageExecutionRecord[];
    unitMicrocredits: number;
    totalMicrocredits: number;
    sufficient: boolean;
    replayed?: boolean;
}

export interface ShopImageRecordPage {
    records: ShopImageExecutionRecord[];
    total: number;
    page: number;
    pageSize: number;
}

export interface ListShopImageRecordsParams {
    mode?: ShopImageMode;
    page?: number;
    pageSize?: number;
}

export function quoteShopAction(payload: CommerceQuoteRequest, signal?: AbortSignal) {
    return http.post<CommerceQuoteResult>("/shop/quote", payload, { signal });
}

export function createShopImageTasks(payload: ShopImageTaskRequest, signal?: AbortSignal) {
    return http.post<ShopImageTaskResult>("/shop/image/tasks", payload, { signal });
}

export function listShopImageRecords(params: ListShopImageRecordsParams = {}, signal?: AbortSignal) {
    return http.get<ShopImageRecordPage>("/shop/image/records", {
        params: compactApiParams({
            mode: params.mode,
            page: params.page ?? 1,
            pageSize: params.pageSize ?? 24,
        }),
        signal,
    });
}

export function parseShopImageInputRefs(raw?: string): ShopImageInputRef[] {
    if (!raw || !raw.trim()) return [];
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return [];
        const refs: ShopImageInputRef[] = [];
        for (const item of parsed) {
            if (!item || typeof item !== "object") continue;
            const record = item as Record<string, unknown>;
            const storageKey = typeof record.storageKey === "string" ? record.storageKey.trim() : "";
            const role = typeof record.role === "string" ? record.role.trim() : "product";
            if (storageKey) {
                refs.push({ storageKey, role });
            }
        }
        return refs;
    } catch {
        return [];
    }
}
