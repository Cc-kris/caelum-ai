import type { EcommerceProject } from "@/services/api/ecommerce";
import { compactApiParams, http } from "@/services/api/request";

export interface ShopCoverSafeArea {
    id: string;
    platform: string;
    label: string;
    ratio: string;
    width: number;
    height: number;
    topInset: number;
    bottomInset: number;
    leftInset: number;
    rightInset: number;
    warningNotes: string;
}

export interface ShopCoverLayerPreset {
    id: string;
    type: "background" | "image" | "text" | "badge" | string;
    label: string;
    text?: string;
    x: number;
    y: number;
    width: number;
    height: number;
    zIndex: number;
    visible: boolean;
}

export interface ShopCoverTemplate {
    id: string;
    name: string;
    category: string;
    platform: string;
    ratio: string;
    safeAreaId: string;
    description: string;
    layers: ShopCoverLayerPreset[];
}

export interface ShopCoverTemplatesResponse {
    safeAreas: ShopCoverSafeArea[];
    templates: ShopCoverTemplate[];
}

export interface ShopCoverDraftRequest {
    name: string;
    status?: string;
    coverResourceId?: string;
    draft: Record<string, unknown>;
    layers?: unknown;
    revision?: number;
}

export interface ShopCoverDraftPage {
    drafts: EcommerceProject[];
    total: number;
    page: number;
    pageSize: number;
}

export function getShopCoverTemplates(signal?: AbortSignal) {
    return http.get<ShopCoverTemplatesResponse>("/shop/covers/templates", { signal });
}

export function listShopCoverDrafts(params: { page?: number; pageSize?: number } = {}, signal?: AbortSignal) {
    return http.get<ShopCoverDraftPage>("/shop/covers/drafts", {
        params: compactApiParams({
            page: params.page ?? 1,
            pageSize: params.pageSize ?? 24,
        }),
        signal,
    });
}

export function getShopCoverDraft(id: string, signal?: AbortSignal) {
    return http.get<EcommerceProject>(`/shop/covers/drafts/${encodeURIComponent(id)}`, { signal });
}

export function createShopCoverDraft(payload: ShopCoverDraftRequest, signal?: AbortSignal) {
    return http.post<EcommerceProject>("/shop/covers/drafts", payload, { signal });
}

export function updateShopCoverDraft(id: string, payload: ShopCoverDraftRequest, signal?: AbortSignal) {
    return http.put<EcommerceProject>(`/shop/covers/drafts/${encodeURIComponent(id)}`, payload, { signal });
}

export function deleteShopCoverDraft(id: string, signal?: AbortSignal) {
    return http.delete<{ deleted: boolean }>(`/shop/covers/drafts/${encodeURIComponent(id)}`, { signal });
}
