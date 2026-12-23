import { getEcommerceProject, listEcommerceProjects, projectSourceModule, saveEcommerceProject, type EcommerceDraft, type EcommercePlan, type EcommercePlanImage, type EcommerceProject } from "@/services/api/ecommerce";
import { http } from "@/services/api/request";

export type ShopCommerceCapability = "image" | "video" | "text" | "audio";

export interface ShopQuoteRequest {
    capability: ShopCommerceCapability;
    logicalModelId?: string;
    channelModelId?: string;
    scene?: string;
    units: number;
    params?: Record<string, unknown>;
}

export interface ShopQuoteResult {
    unitMicrocredits: number;
    totalMicrocredits: number;
    taskCount: number;
    outputCount: number;
    capabilityPool?: string;
    sufficient: boolean;
    availableMicrocredits: number;
}

export type ShopDetailSearchProvider = "volc" | "brave" | "local_fallback";

export interface ShopDetailResearchRequest {
    projectId?: string;
    productName: string;
    sellingPoints?: string;
    category?: string;
    platform?: string;
    language?: string;
    resourceIds?: string[];
}

export interface ShopDetailResearchResult {
    searchUsed: boolean;
    searchProvider: ShopDetailSearchProvider;
    highlights: string[];
    painPoints: string[];
    competitorAngles: string[];
    knowledgeRefs?: string[];
}

export interface ShopDetailPlanRequest {
    projectId?: string;
    productName?: string;
    sellingPoints?: string;
    category?: string;
    platform?: string;
    language?: string;
    pageCount: number;
    researchContext?: ShopDetailResearchResult;
    referenceResourceId?: string;
    resourceIds?: string[];
    logicalModelId?: string;
    channelModelId?: string;
    ratio?: string;
    resolution?: string;
    style?: string;
    instruction?: string;
}

export interface ShopDetailPlanResult {
    project: EcommerceProject;
    pages: EcommercePlanImage[];
}

export type ShopDetailExecutionStatus = "pending" | "queued" | "running" | "succeeded" | "failed" | "canceled";

export interface ShopDetailExecution {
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
    status: ShopDetailExecutionStatus;
    errorCode?: string;
    errorMessage?: string;
    unitMicrocredits: number;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
}

export interface ShopDetailGenerateRequest {
    logicalModelId?: string;
    channelModelId?: string;
    ratio?: string;
    resolution?: string;
    idempotencyKey?: string;
}

export interface ShopDetailGenerateResult {
    projectId: string;
    executions: ShopDetailExecution[];
    unitMicrocredits: number;
    totalMicrocredits: number;
    sufficient: boolean;
}

export interface ShopDetailExecutionListResult {
    executions: ShopDetailExecution[];
}

export interface ShopDetailRegenerateRequest {
    projectId?: string;
    prompt?: string;
    copy?: string;
    keepLayout?: boolean;
    logicalModelId?: string;
    channelModelId?: string;
    ratio?: string;
    resolution?: string;
    idempotencyKey?: string;
}

export interface ShopDetailRegenerateResult {
    projectId: string;
    page: EcommercePlanImage;
    execution: ShopDetailExecution;
    billingOrderId?: string;
    unitMicrocredits: number;
}

export type ShopDetailLongImageWidth = 750 | 790 | 1464;
export type ShopDetailLongImageFormat = "png" | "jpeg";

export interface ShopDetailLongImageRequest {
    resourceIds: string[];
    width: ShopDetailLongImageWidth;
    format: ShopDetailLongImageFormat;
}

export interface ShopDetailLongImageResponse {
    blob: Blob;
    filename: string;
    width: number;
    height: number;
    contentType: string;
}

export interface ShopDetailProjectDraft {
    productName: string;
    sellingPoints: string;
    category: string;
    platform: string;
    language: string;
    pageCount: number;
    referenceResourceId?: string;
    resourceIds?: string[];
    logicalModelId?: string;
    channelModelId?: string;
    ratio?: string;
    resolution?: string;
    style?: string;
    instruction?: string;
    researchContext?: ShopDetailResearchResult;
}

/** 统一报价接口（只读，豁免只读存储守卫）。 */
export function quoteShopCommerce(body: ShopQuoteRequest, signal?: AbortSignal) {
    return http.post<ShopQuoteResult>("/shop/quote", body, { signal });
}

/** AI 联网调研卖点（缺失联网 Key 时后端自动降级至内置知识库，searchUsed=false）。 */
export function researchShopDetail(body: ShopDetailResearchRequest, signal?: AbortSignal) {
    return http.post<ShopDetailResearchResult>("/shop/detail/research", body, { signal });
}

/** 生成 5~15 屏详情页大纲并落库 ecommerce_projects。 */
export function planShopDetail(body: ShopDetailPlanRequest, signal?: AbortSignal) {
    return http.post<ShopDetailPlanResult>("/shop/detail/plan", body, { signal });
}

/** 提交整页批量生成（后端入队 ecommerce_executions，受批次调度器限流）。 */
export function generateShopDetailProject(projectId: string, body: ShopDetailGenerateRequest = {}, signal?: AbortSignal) {
    return http.post<ShopDetailGenerateResult>(`/shop/detail/projects/${encodeURIComponent(projectId)}/generate`, body, { signal });
}

/** 按项目查询执行记录（后端自动与底层 Task 对账同步最新状态/成品 resourceId/errorMessage）。 */
export function getShopDetailExecutions(projectId: string, signal?: AbortSignal) {
    return http.get<ShopDetailExecutionListResult>(`/shop/detail/projects/${encodeURIComponent(projectId)}/executions`, { signal });
}

/** 单屏重绘（仅对当前 1 屏报价并计费）。 */
export function regenerateShopDetailPage(pageId: string, body: ShopDetailRegenerateRequest = {}, signal?: AbortSignal) {
    return http.post<ShopDetailRegenerateResult>(`/shop/detail/pages/${encodeURIComponent(pageId)}/regenerate`, body, { signal });
}

function readHeader(response: { headers?: unknown }, name: string): string {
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

/** 服务端无缝长图拼接导出（走 http.raw 获取二进制流，0 积分，只读期间仍允许导出）。 */
export async function exportShopDetailLongImage(body: ShopDetailLongImageRequest, signal?: AbortSignal): Promise<ShopDetailLongImageResponse> {
    const fallbackExt = body.format === "jpeg" ? "jpg" : "png";
    const fallbackName = `detail-long-${body.width}.${fallbackExt}`;
    const response = await http.raw<Blob>({
        method: "post",
        url: "/shop/detail/export/long-image",
        data: body,
        responseType: "blob",
        signal,
        timeout: 120_000,
    });
    const contentType = readHeader(response, "content-type") || (body.format === "jpeg" ? "image/jpeg" : "image/png");
    const filename = parseFilenameFromDisposition(readHeader(response, "content-disposition"), fallbackName);
    const width = Number.parseInt(readHeader(response, "x-stitched-width"), 10) || body.width;
    const height = Number.parseInt(readHeader(response, "x-stitched-height"), 10) || 0;
    return {
        blob: response.data,
        filename,
        width,
        height,
        contentType,
    };
}

/** 列出当前用户历史详情页项目（含只读模式下导出历史项目）。 */
export async function listShopDetailProjects(): Promise<EcommerceProject[]> {
    const projects = await listEcommerceProjects();
    return projects.filter((project) => projectSourceModule(project) === "shop_detail");
}

export function getShopDetailProject(projectId: string) {
    return getEcommerceProject(projectId, { history: "active" });
}

export function saveShopDetailProjectPlan(project: EcommerceProject, draft: EcommerceDraft, plan: EcommercePlan) {
    return saveEcommerceProject(project, draft, plan);
}
