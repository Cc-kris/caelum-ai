import type { EcommercePlan, EcommercePlanImage, EcommerceProject } from "@/services/api/ecommerce";
import type { ModelCatalogResponse } from "@/services/api/logical-models";
import type { ShopDetailExecution, ShopDetailLongImageWidth, ShopDetailProjectDraft, ShopDetailResearchResult } from "@/services/api/shop-detail";

export type DetailStep = 1 | 2 | 3 | 4;

export interface DetailUploadedImage {
    resourceId: string;
    name: string;
    previewUrl: string;
    width?: number;
    height?: number;
}

export interface DetailModelOption {
    value: string;
    label: string;
    logicalModelId?: string;
    channelModelId?: string;
    channelLabel?: string;
    priceLabel?: string;
}

export interface DetailScreenItem extends EcommercePlanImage {
    /** 本地编辑用展示标题（对应后端 goal）。 */
    title: string;
    /** 卖点标签列表（同步保存到 sellingPoints 字段）。 */
    sellingPoints: string[];
    /** 是否在画面内包含文字（对应 needText）。 */
    needText: boolean;
    /** 关联的最新执行记录（Step 3 轮询/展示）。 */
    execution?: ShopDetailExecution;
    /** 实时轮询出的任务进度 0..100。 */
    progress?: number;
    /** 实时展示的成品预览 URL。 */
    previewUrl?: string;
    /** 原始像素宽高（PSD 导出时读取）。 */
    pixelWidth?: number;
    pixelHeight?: number;
    /** 错误提示。 */
    errorMessage?: string;
}

export const DETAIL_MIN_SCREENS = 5;
export const DETAIL_MAX_SCREENS = 15;
export const DETAIL_MAX_PRODUCT_IMAGES = 5;

export const DETAIL_PLATFORM_OPTIONS = [
    { value: "taobao", label: "淘宝 / 天猫" },
    { value: "jd", label: "京东" },
    { value: "pdd", label: "拼多多" },
    { value: "douyin", label: "抖音电商" },
    { value: "xiaohongshu", label: "小红书" },
    { value: "amazon", label: "Amazon" },
] as const;

export const DETAIL_LANGUAGE_OPTIONS = [
    { value: "zh-CN", label: "简体中文" },
    { value: "en-US", label: "English" },
    { value: "ja-JP", label: "日本語" },
    { value: "ko-KR", label: "한국어" },
] as const;

export const DETAIL_RATIO_OPTIONS = [
    { value: "3:4", label: "3:4 竖版详情" },
    { value: "9:16", label: "9:16 移动端长屏" },
    { value: "1:1", label: "1:1 方图主屏" },
] as const;

export const DETAIL_RESOLUTION_OPTIONS = [
    { value: "1k", label: "1K 标准" },
    { value: "2k", label: "2K 高清" },
    { value: "4k", label: "4K 超清" },
] as const;

export const DETAIL_LONG_IMAGE_WIDTHS: ReadonlyArray<{ value: ShopDetailLongImageWidth; label: string; hint: string }> = [
    { value: 750, label: "750px", hint: "淘宝 / 抖音移动标准" },
    { value: 790, label: "790px", hint: "天猫 / 京东详情标准" },
    { value: 1464, label: "1464px", hint: "Amazon A+ 高清标准" },
];

export const DETAIL_STEP_META: ReadonlyArray<{ step: DetailStep; title: string; subtitle: string }> = [
    { step: 1, title: "商品录入与调研", subtitle: "上传素材 · 联网卖点" },
    { step: 2, title: "分屏规划", subtitle: "5~15 屏大纲编排" },
    { step: 3, title: "整页生成与精修", subtitle: "报价确认 · 单屏重绘" },
    { step: 4, title: "三格式交付", subtitle: "长图 · ZIP · 分层 PSD" },
];

export function formatScreenIndex(index: number): string {
    return String(Math.max(1, Math.floor(index))).padStart(2, "0");
}

export function extractModelOptions(catalog?: ModelCatalogResponse | null): DetailModelOption[] {
    if (!catalog) return [];
    const options: DetailModelOption[] = [];
    if (Array.isArray(catalog.models)) {
        for (const model of catalog.models) {
            if (model.capability && model.capability !== "image") continue;
            if (!model.available && model.available !== undefined) continue;
            options.push({
                value: `logical:${model.id}`,
                label: model.name || model.code || model.id,
                logicalModelId: model.id,
            });
        }
    }
    if (options.length === 0 && Array.isArray(catalog.channels)) {
        for (const channel of catalog.channels) {
            for (const model of channel.models || []) {
                if (model.capability && model.capability !== "image") continue;
                if (!model.available && model.available !== undefined) continue;
                options.push({
                    value: `channel:${model.id}`,
                    label: model.displayName || model.modelKey || model.id,
                    channelModelId: model.id,
                    channelLabel: channel.displayName || channel.name || model.channelLabel || undefined,
                    priceLabel: model.priceLabel || undefined,
                });
            }
        }
    }
    return options;
}

export function parseDetailProjectDraft(project: EcommerceProject): ShopDetailProjectDraft | null {
    if (!project.draftJson) return null;
    try {
        const parsed = JSON.parse(project.draftJson) as Partial<ShopDetailProjectDraft>;
        if (!parsed || typeof parsed !== "object") return null;
        return {
            productName: typeof parsed.productName === "string" ? parsed.productName : project.name || "",
            sellingPoints: typeof parsed.sellingPoints === "string" ? parsed.sellingPoints : "",
            category: typeof parsed.category === "string" ? parsed.category : "",
            platform: typeof parsed.platform === "string" && parsed.platform ? parsed.platform : "taobao",
            language: typeof parsed.language === "string" && parsed.language ? parsed.language : "zh-CN",
            pageCount: typeof parsed.pageCount === "number" && parsed.pageCount >= DETAIL_MIN_SCREENS ? Math.min(DETAIL_MAX_SCREENS, parsed.pageCount) : 8,
            referenceResourceId: typeof parsed.referenceResourceId === "string" ? parsed.referenceResourceId : "",
            resourceIds: Array.isArray(parsed.resourceIds) ? parsed.resourceIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0) : [],
            logicalModelId: typeof parsed.logicalModelId === "string" ? parsed.logicalModelId : "",
            channelModelId: typeof parsed.channelModelId === "string" ? parsed.channelModelId : "",
            ratio: typeof parsed.ratio === "string" && parsed.ratio ? parsed.ratio : "3:4",
            resolution: typeof parsed.resolution === "string" ? parsed.resolution : "1k",
            style: typeof parsed.style === "string" ? parsed.style : "",
            instruction: typeof parsed.instruction === "string" ? parsed.instruction : "",
            researchContext: parsed.researchContext && typeof parsed.researchContext === "object" ? (parsed.researchContext as ShopDetailResearchResult) : undefined,
        };
    } catch {
        return null;
    }
}

export function parseDetailProjectPlan(project: EcommerceProject): EcommercePlan | null {
    if (!project.planJson) return null;
    try {
        const parsed = JSON.parse(project.planJson) as Partial<EcommercePlan>;
        if (!parsed || !Array.isArray(parsed.images)) return null;
        return {
            productSummary: parsed.productSummary || project.name || "",
            confirmedFacts: Array.isArray(parsed.confirmedFacts) ? parsed.confirmedFacts : [],
            uncertainFacts: Array.isArray(parsed.uncertainFacts) ? parsed.uncertainFacts : [],
            visualStrategy: parsed.visualStrategy || "",
            qualityChecks: Array.isArray(parsed.qualityChecks) ? parsed.qualityChecks : [],
            images: parsed.images,
        };
    } catch {
        return null;
    }
}

export function planImageToScreenItem(page: EcommercePlanImage): DetailScreenItem {
    const sellingPoints = Array.isArray(page.sellingPoints) && page.sellingPoints.length > 0 ? page.sellingPoints : page.copy ? [page.copy] : [];
    return {
        ...page,
        title: page.goal || page.theme || "详情分屏",
        sellingPoints,
        needText: page.needText !== false,
    };
}

export function screenItemToPlanImage(screen: DetailScreenItem): EcommercePlanImage {
    const { title, execution: _exec, progress: _progress, previewUrl: _previewUrl, pixelWidth: _pw, pixelHeight: _ph, errorMessage: _err, ...rest } = screen;
    return {
        ...rest,
        goal: title.trim() || rest.goal || "详情分屏",
        sellingPoints: screen.sellingPoints.map((item) => item.trim()).filter(Boolean),
        needText: screen.needText,
    };
}

export function createBlankScreenItem(productName: string, platform: string, language: string, ratio: string, resolution: string, index: number): DetailScreenItem {
    const id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `screen-${Date.now()}-${index}`;
    const safeName = productName.trim() || "商品";
    return {
        id,
        imageType: "core_feature",
        platform: platform || "taobao",
        language: language || "zh-CN",
        goal: `补充卖点 ${index}`,
        title: `补充卖点 ${index}`,
        theme: "围绕新增核心卖点强化视觉说服力",
        composition: "主体居中特写，右侧留白排布简洁要点",
        mainVisual: `${safeName} 细节特写`,
        verifiedClaims: "",
        copy: "清晰呈现核心差异化优势",
        sellingPoints: ["核心工艺升级", "真实质感实拍"],
        needText: true,
        lighting: "柔和自然侧光，还原真实材质色泽",
        fidelity: "严格保持商品轮廓、颜色与真实细节一致",
        prompt: `商业电商详情页第 ${index} 屏，商品：${safeName}。主体居中特写，右侧留白排布简洁要点，画面纯净无乱码。`,
        negativePrompt: "水印, 变形, 错别字, 模糊, 低清晰度",
        imageModel: "",
        ratio: ratio || "3:4",
        resolution: resolution || "1k",
    };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function extractResourceIdFromTaskResult(resultJson?: string): string | undefined {
    if (!resultJson) return undefined;
    try {
        const parsed = JSON.parse(resultJson) as {
            resourceId?: unknown;
            images?: Array<{ resourceId?: unknown; storageKey?: unknown }>;
            artifacts?: Array<{ resourceId?: unknown; storageKey?: unknown }>;
        };
        if (typeof parsed.resourceId === "string" && parsed.resourceId.trim()) return parsed.resourceId.trim();
        const firstImg = parsed.images?.[0] ?? parsed.artifacts?.[0];
        if (firstImg) {
            if (typeof firstImg.resourceId === "string" && firstImg.resourceId.trim()) return firstImg.resourceId.trim();
            if (typeof firstImg.storageKey === "string" && firstImg.storageKey.startsWith("resource:")) {
                return firstImg.storageKey.slice("resource:".length).trim() || undefined;
            }
        }
    } catch {
        return undefined;
    }
    return undefined;
}
