import type { AxiosResponse } from "axios";

import { compactApiParams, http } from "@/services/api/request";
import type { CommerceQuoteResult } from "@/services/api/shop-image";

export type ShopBatchSourceType = "images" | "csv" | "xlsx";

export type ShopBatchStatus = "pending" | "running" | "completed" | "partial_failed" | "failed" | "canceled";

export type ShopBatchItemStatus = "pending" | "queued" | "running" | "succeeded" | "failed" | "canceled";

export interface ShopBatchCommonConfig {
    ratio?: string;
    resolution?: string;
    promptPrefix?: string;
    promptSuffix?: string;
    styleResourceId?: string;
}

export interface ShopBatchItemInput {
    rowIndex: number;
    skuId?: string;
    productName?: string;
    sourceResourceId?: string;
    prompt: string;
    override?: Record<string, unknown>;
}

export interface CreateShopBatchRequest {
    title: string;
    sourceType: ShopBatchSourceType;
    logicalModelId?: string;
    channelModelId?: string;
    commonConfig: ShopBatchCommonConfig;
    idempotencyKey?: string;
    items: ShopBatchItemInput[];
}

export interface ShopBatchJob {
    id: string;
    userId: string;
    idempotencyKey: string;
    title: string;
    sourceType: ShopBatchSourceType | string;
    logicalModelId?: string;
    channelModelId?: string;
    commonConfigJson?: string;
    status: ShopBatchStatus | string;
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
    status: ShopBatchItemStatus | string;
    errorCode?: string;
    errorMessage?: string;
    unitMicrocredits: number;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
}

export interface CreateShopBatchResult {
    batch: ShopBatchJob;
    items: ShopBatchItem[];
    quote: CommerceQuoteResult;
}

export interface ShopBatchDetailResult {
    batch: ShopBatchJob;
    items: ShopBatchItem[];
}

export interface ShopBatchListResult {
    items: ShopBatchJob[];
    total: number;
}

export interface ShopBatchDownloadResponse {
    blob: Blob;
    filename: string;
}

export function createShopBatch(payload: CreateShopBatchRequest, signal?: AbortSignal) {
    return http.post<CreateShopBatchResult>("/shop/batch/tasks", payload, { signal });
}

export function listShopBatches(params: { page?: number; pageSize?: number } = {}, signal?: AbortSignal) {
    return http.get<ShopBatchListResult>("/shop/batch", {
        params: compactApiParams({
            page: params.page ?? 1,
            pageSize: params.pageSize ?? 20,
        }),
        signal,
    });
}

export function getShopBatch(batchId: string, signal?: AbortSignal) {
    return http.get<ShopBatchDetailResult>(`/shop/batch/${encodeURIComponent(batchId)}`, { signal });
}

export function retryFailedShopBatchItems(batchId: string, signal?: AbortSignal) {
    return http.post<ShopBatchDetailResult>(`/shop/batch/${encodeURIComponent(batchId)}/retry-failed`, undefined, { signal });
}

export function cancelShopBatch(batchId: string, signal?: AbortSignal) {
    return http.post<ShopBatchDetailResult>(`/shop/batch/${encodeURIComponent(batchId)}/cancel`, undefined, { signal });
}

function readHeader(response: AxiosResponse<unknown>, name: string): string {
    const headers = response.headers as Record<string, unknown> & { get?: (key: string) => unknown };
    const value = headers?.get?.(name) ?? headers?.[name] ?? headers?.[name.toLowerCase()];
    if (Array.isArray(value)) return String(value[0] ?? "");
    return value == null ? "" : String(value);
}

function parseFilenameFromDisposition(disposition: string, fallback: string): string {
    if (!disposition) return fallback;
    const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match?.[1]) {
        try {
            return decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ""));
        } catch {
            return fallback;
        }
    }
    const plainMatch = disposition.match(/filename="?([^";]+)"?/i);
    return plainMatch?.[1]?.trim() || fallback;
}

/** 导出批次成功图片 ZIP（二进制流走 http.raw）。 */
export async function downloadShopBatchZip(batchId: string, signal?: AbortSignal): Promise<ShopBatchDownloadResponse> {
    const fallbackName = `shop-batch-${batchId}.zip`;
    const response = await http.raw<Blob>({
        method: "get",
        url: `/shop/batch/${encodeURIComponent(batchId)}/download`,
        responseType: "blob",
        signal,
        timeout: 120_000,
    });
    const filename = parseFilenameFromDisposition(readHeader(response, "content-disposition"), fallbackName);
    return {
        blob: response.data,
        filename,
    };
}
