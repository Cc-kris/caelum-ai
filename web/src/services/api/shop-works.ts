import { ApiError, apiBaseURL, compactApiParams, http } from "@/services/api/request";

export type ShopWorkSourceType = "ecommerce" | "shop_image" | "shop_detail" | "shop_batch" | "shop_cover" | "video_replication" | "shop_clip";

export type ShopWorkTypeFilter = "all" | "image" | "detail" | "batch" | "cover" | "replication" | "clip" | "ecommerce";

export interface ShopWorkItem {
    id: string;
    sourceType: ShopWorkSourceType;
    workType: string;
    title: string;
    status?: string;
    resourceId?: string;
    thumbnailUrl?: string;
    batchId?: string;
    totalCount?: number;
    succeededCount?: number;
    failedCount?: number;
    mergedResourceId?: string;
    comparisonResourceId?: string;
    durationMs?: number;
    href?: string;
    createdAt: string;
    updatedAt: string;
}

export interface ShopWorksListParams {
    type?: ShopWorkTypeFilter;
    q?: string;
    page?: number;
    pageSize?: number;
    limit?: number;
}

export interface ShopWorksPage {
    items: ShopWorkItem[];
    total: number;
    page: number;
    pageSize: number;
    hasMore: boolean;
}

export interface SaveWorksToAssetsRequest {
    resourceIds: string[];
    folderId?: string;
}

export interface SaveWorksToAssetsItem {
    resourceId: string;
    assetId: string;
    created: boolean;
}

export interface SaveWorksToAssetsResult {
    items: SaveWorksToAssetsItem[];
    createdCount: number;
    existingCount: number;
}

export interface ShopWorkReferenceView {
    kind: string;
    id: string;
    title: string;
}

export interface ShopBatchJob {
    id: string;
    userId: string;
    idempotencyKey: string;
    title: string;
    sourceType: string;
    logicalModelId?: string;
    channelModelId?: string;
    commonConfigJson?: string;
    status: string;
    totalCount: number;
    succeededCount: number;
    failedCount: number;
    canceledCount: number;
    estimatedMicrocredits: number;
    chargedMicrocredits: number;
    errorMessage?: string;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
}

export interface ShopBatchItem {
    id: string;
    batchId: string;
    userId: string;
    rowIndex: number;
    skuId?: string;
    productName?: string;
    sourceResourceId?: string;
    outputResourceId?: string;
    taskId?: string;
    prompt?: string;
    overrideJson?: string;
    status: string;
    errorCode?: string;
    errorMessage?: string;
    unitMicrocredits: number;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
}

export interface ShopBatchDetailResult {
    batch: ShopBatchJob;
    items: ShopBatchItem[];
}

export interface ShopActiveTaskItem {
    id: string;
    projectId?: string;
    type: string;
    title: string;
    status: string;
    progress: number;
    stage?: string;
    href: string;
    updatedAt: string;
}

export interface ShopActiveJobItem {
    id: string;
    projectId?: string;
    title: string;
    kind: string;
    subKind?: string;
    status: string;
    progress: number;
    href: string;
    updatedAt: string;
}

export interface ShopActiveJobsResult {
    tasks: ShopActiveTaskItem[];
    videoReplications: ShopActiveJobItem[];
    shopClips: ShopActiveJobItem[];
    totalActive: number;
}

export function listShopWorks(params?: ShopWorksListParams, signal?: AbortSignal): Promise<ShopWorksPage> {
    return http.get<ShopWorksPage>("/shop/works", {
        params: compactApiParams({
            type: params?.type === "all" ? undefined : params?.type,
            q: params?.q?.trim() || undefined,
            page: params?.page,
            pageSize: params?.pageSize,
            limit: params?.limit,
        }),
        signal,
    });
}

export function deleteShopWork(sourceType: string, id: string): Promise<{ deleted: boolean }> {
    return http.delete<{ deleted: boolean }>(`/shop/works/${encodeURIComponent(sourceType)}/${encodeURIComponent(id)}`);
}

export function saveShopWorksToAssets(payload: SaveWorksToAssetsRequest): Promise<SaveWorksToAssetsResult> {
    return http.post<SaveWorksToAssetsResult>("/shop/works/save-to-assets", payload);
}

export function getShopActiveJobs(signal?: AbortSignal): Promise<ShopActiveJobsResult> {
    return http.get<ShopActiveJobsResult>("/shop/active-jobs", { signal });
}

export function getShopBatchDetail(batchId: string, signal?: AbortSignal): Promise<ShopBatchDetailResult> {
    return http.get<ShopBatchDetailResult>(`/shop/batch/${encodeURIComponent(batchId)}`, { signal });
}

export function retryFailedShopBatch(batchId: string): Promise<ShopBatchDetailResult> {
    return http.post<ShopBatchDetailResult>(`/shop/batch/${encodeURIComponent(batchId)}/retry-failed`);
}

export function shopBatchDownloadUrl(batchId: string): string {
    const base = String(apiBaseURL).replace(/\/+$/, "");
    return `${base}/shop/batch/${encodeURIComponent(batchId)}/download`;
}

/** 从后端 409 引用保护错误中解析被引用来源清单。 */
export function extractShopWorkReferences(error: unknown): ShopWorkReferenceView[] {
    if (!(error instanceof ApiError) || error.status !== 409) return [];
    const raw = error.details?.references;
    if (!Array.isArray(raw)) return [];
    const out: ShopWorkReferenceView[] = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        const kind = typeof record.kind === "string" ? record.kind : "";
        const id = typeof record.id === "string" ? record.id : "";
        const title = typeof record.title === "string" ? record.title : "";
        if (!kind && !id && !title) continue;
        out.push({ kind: kind || "业务引用", id, title: title || id || "未命名" });
    }
    return out;
}
