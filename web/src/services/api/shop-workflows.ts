import { compactApiParams, http } from "@/services/api/request";

export type ShopWorkflowSource = "official" | "submission";
export type ShopWorkflowStatus = "pending" | "approved" | "rejected" | "offline" | "published";

export interface ShopWorkflowItem {
    key: string;
    source: ShopWorkflowSource;
    submissionId?: string;
    title: string;
    category: string;
    originalCategory?: string;
    tags: string[];
    description: string;
    coverUrl?: string;
    coverThumbnailUrl?: string;
    requirements?: string[];
    limitation?: string;
    enabled: boolean;
    featured: boolean;
    sortOrder: number;
    useCount: number;
    nodeCount: number;
    status: ShopWorkflowStatus;
    authorUserId?: string;
    updatedAt: string;
}

export interface ShopWorkflowCategoryFacet {
    category: string;
    count: number;
}

export interface ShopWorkflowListParams {
    category?: string;
    q?: string;
    page?: number;
    pageSize?: number;
}

export interface ShopWorkflowListResult {
    items: ShopWorkflowItem[];
    total: number;
    page: number;
    pageSize: number;
    categories: ShopWorkflowCategoryFacet[];
}

export interface ShopWorkflowCloneResult {
    canvasProjectId: string;
}

export interface ShopWorkflowSubmissionInput {
    canvasProjectId: string;
    title: string;
    category: string;
    tags?: string[];
    description?: string;
    coverResourceId?: string;
    publicAssetsApproved: boolean;
}

export interface ShopWorkflowSubmission {
    id: string;
    userId: string;
    canvasProjectId?: string;
    title: string;
    category: string;
    tagsJson?: string;
    description?: string;
    coverResourceId?: string;
    snapshotJson: string;
    publicAssetsApproved: boolean;
    status: "pending" | "approved" | "rejected" | "offline";
    featured: boolean;
    sortOrder: number;
    useCount: number;
    reviewNote?: string;
    reviewedBy?: string;
    reviewedAt?: string;
    createdAt: string;
    updatedAt: string;
}

export interface ShopWorkflowSnapshotSummary {
    nodeCount: number;
    connectionCount: number;
    nodes: Array<{ id: string; type: string; title?: string }>;
}

export const shopWorkflowStatusLabel: Record<ShopWorkflowSubmission["status"], string> = {
    pending: "待审核",
    approved: "已通过",
    rejected: "已驳回",
    offline: "已下架",
};

export function parseShopWorkflowTags(tagsJson?: string): string[] {
    if (!tagsJson || !tagsJson.trim()) return [];
    try {
        const parsed: unknown = JSON.parse(tagsJson);
        return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
    } catch {
        return [];
    }
}

export function summarizeShopWorkflowSnapshot(snapshotJson?: string): ShopWorkflowSnapshotSummary {
    if (!snapshotJson || !snapshotJson.trim()) {
        return { nodeCount: 0, connectionCount: 0, nodes: [] };
    }
    try {
        const parsed = JSON.parse(snapshotJson) as {
            nodes?: Array<{ id?: unknown; type?: unknown; title?: unknown }>;
            connections?: unknown[];
        };
        const rawNodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
        const nodes = rawNodes
            .filter((node): node is { id?: unknown; type?: unknown; title?: unknown } => Boolean(node && typeof node === "object"))
            .map((node, index) => ({
                id: typeof node.id === "string" && node.id.trim() ? node.id.trim() : `node-${index + 1}`,
                type: typeof node.type === "string" && node.type.trim() ? node.type.trim() : "image",
                title: typeof node.title === "string" && node.title.trim() ? node.title.trim() : undefined,
            }));
        const connectionCount = Array.isArray(parsed.connections) ? parsed.connections.length : 0;
        return { nodeCount: nodes.length, connectionCount, nodes };
    } catch {
        return { nodeCount: 0, connectionCount: 0, nodes: [] };
    }
}

export function listShopWorkflows(params: ShopWorkflowListParams = {}, signal?: AbortSignal) {
    return http.get<ShopWorkflowListResult>("/shop/workflows", {
        signal,
        params: compactApiParams({
            category: params.category && params.category !== "all" ? params.category : undefined,
            q: params.q?.trim() || undefined,
            page: params.page,
            pageSize: params.pageSize,
        }),
    });
}

export function cloneShopWorkflow(key: string) {
    return http.post<ShopWorkflowCloneResult>(`/shop/workflows/${encodeURIComponent(key)}/clone`);
}

export function submitShopWorkflow(body: ShopWorkflowSubmissionInput) {
    return http.post<ShopWorkflowSubmission>("/shop/workflows/submissions", body);
}

export function listMyShopWorkflowSubmissions(signal?: AbortSignal) {
    return http.get<{ items: ShopWorkflowSubmission[] }>("/shop/workflows/my-submissions", { signal });
}

export type ShopWorkflowReviewAction = "approve" | "reject" | "offline";

export interface AdminShopWorkflowCatalogPatch {
    enabled?: boolean;
    featured?: boolean;
    sortOrder?: number;
    overrideCategory?: string;
}

export interface AdminShopWorkflowReviewInput {
    action: ShopWorkflowReviewAction;
    reviewNote?: string;
}

export interface AdminShopWorkflowOverview {
    catalog: ShopWorkflowItem[];
    submissions: ShopWorkflowSubmission[];
    categories: ShopWorkflowCategoryFacet[];
    total: number;
    pending: number;
}

export function getShopWorkflowSubmission(id: string, signal?: AbortSignal) {
    return http.get<ShopWorkflowSubmission>(`/shop/workflows/submissions/${encodeURIComponent(id)}`, { signal });
}

export function getAdminShopWorkflows(signal?: AbortSignal) {
    return http.get<AdminShopWorkflowOverview>("/admin/shop/workflows", { signal });
}

export function patchAdminShopWorkflowCatalog(key: string, body: AdminShopWorkflowCatalogPatch) {
    return http.patch<ShopWorkflowItem>(`/admin/shop/workflows/catalog/${encodeURIComponent(key)}`, body);
}

export function reviewAdminShopWorkflowSubmission(id: string, body: AdminShopWorkflowReviewInput) {
    return http.post<ShopWorkflowSubmission>(`/admin/shop/workflows/submissions/${encodeURIComponent(id)}/review`, body);
}
