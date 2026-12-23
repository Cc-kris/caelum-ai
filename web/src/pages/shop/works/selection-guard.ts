import { buildMarketingUrl } from "@/lib/marketing-navigation";

export const MARKETING_MAX_IMAGES = 9;
export const MARKETING_MAX_VIDEOS = 1;
export const CLIP_MAX_SEGMENTS = 10;

export type ShopWorkMediaKind = "image" | "video" | "other";

export interface ShopWorkSelectionCandidate {
    id: string;
    sourceType: string;
    workType?: string;
    resourceId?: string;
    mergedResourceId?: string;
    comparisonResourceId?: string;
    durationMs?: number;
    title?: string;
}

export type MarketingSelectionBlockCode = "ok" | "empty" | "unsupported" | "mixed" | "too_many_images" | "too_many_videos" | "missing_resource";

export interface MarketingSelectionCheck {
    allowed: boolean;
    code: MarketingSelectionBlockCode;
    reason?: string;
    mediaKind: "none" | "image" | "video" | "mixed";
    imageCount: number;
    videoCount: number;
    mediaResourceIds: string[];
}

export interface ClipSelectionCheck {
    allowed: boolean;
    reason?: string;
    clips: Array<{ resourceId: string; title: string; durationMs: number }>;
}

/** 将 7 类电商作品来源归类为图片、视频或复合批次。 */
export function classifyShopWorkMedia(item: Pick<ShopWorkSelectionCandidate, "sourceType" | "workType">): ShopWorkMediaKind {
    const source = item.sourceType.trim().toLowerCase();
    const work = (item.workType ?? "").trim().toLowerCase();

    if (source === "shop_batch" || work === "batch") return "other";
    if (source === "video_replication" || source === "shop_clip" || work === "replication" || work === "clip") return "video";
    if (source === "shop_image" || source === "shop_detail" || source === "shop_cover" || source === "ecommerce" || work === "image" || work === "detail" || work === "cover" || work === "ecommerce") {
        return "image";
    }
    return "other";
}

export function resolveShopWorkPrimaryResourceId(item: Pick<ShopWorkSelectionCandidate, "resourceId" | "mergedResourceId" | "comparisonResourceId">): string {
    return (item.resourceId || item.mergedResourceId || item.comparisonResourceId || "").trim();
}

/**
 * 营销发布工作台发稿守卫：
 * - 允许：1..9 张图片（零视频） OR 1 条视频（零图片）
 * - 禁止：图文混选 / 超过 9 图 / 超过 1 视频 / 批次复合项 / 缺少已生成资源
 */
export function validateMarketingSelection(items: ShopWorkSelectionCandidate[]): MarketingSelectionCheck {
    if (items.length === 0) {
        return {
            allowed: false,
            code: "empty",
            reason: "请先勾选 1～9 张图片或 1 条视频",
            mediaKind: "none",
            imageCount: 0,
            videoCount: 0,
            mediaResourceIds: [],
        };
    }

    let imageCount = 0;
    let videoCount = 0;
    let otherCount = 0;
    let missingResourceCount = 0;
    const seenIds = new Set<string>();
    const mediaResourceIds: string[] = [];

    for (const item of items) {
        const kind = classifyShopWorkMedia(item);
        if (kind === "image") {
            imageCount += 1;
        } else if (kind === "video") {
            videoCount += 1;
        } else {
            otherCount += 1;
        }
        const resourceId = resolveShopWorkPrimaryResourceId(item);
        if (!resourceId) {
            missingResourceCount += 1;
        } else if (!seenIds.has(resourceId)) {
            seenIds.add(resourceId);
            mediaResourceIds.push(resourceId);
        }
    }

    if (otherCount > 0) {
        return {
            allowed: false,
            code: "unsupported",
            reason: "批量生图批次暂不支持直接发送至营销发布工作台，请展开批次后下载或单选素材",
            mediaKind: "mixed",
            imageCount,
            videoCount,
            mediaResourceIds: [],
        };
    }

    if (imageCount > 0 && videoCount > 0) {
        return {
            allowed: false,
            code: "mixed",
            reason: `不支持图文混选（当前 ${imageCount} 张图、${videoCount} 条视频）：请仅选择 1～9 张图片，或仅选择 1 条视频`,
            mediaKind: "mixed",
            imageCount,
            videoCount,
            mediaResourceIds: [],
        };
    }

    if (imageCount > MARKETING_MAX_IMAGES) {
        return {
            allowed: false,
            code: "too_many_images",
            reason: `单次最多发送 ${MARKETING_MAX_IMAGES} 张图片至营销发布工作台（当前已选 ${imageCount} 张）`,
            mediaKind: "image",
            imageCount,
            videoCount,
            mediaResourceIds: [],
        };
    }

    if (videoCount > MARKETING_MAX_VIDEOS) {
        return {
            allowed: false,
            code: "too_many_videos",
            reason: `单次最多发送 ${MARKETING_MAX_VIDEOS} 条视频至营销发布工作台（当前已选 ${videoCount} 条）`,
            mediaKind: "video",
            imageCount,
            videoCount,
            mediaResourceIds: [],
        };
    }

    if (missingResourceCount > 0 || mediaResourceIds.length === 0) {
        return {
            allowed: false,
            code: "missing_resource",
            reason: "所选作品中存在尚未生成媒体资源的条目，请取消勾选后再发送",
            mediaKind: imageCount > 0 ? "image" : "video",
            imageCount,
            videoCount,
            mediaResourceIds: [],
        };
    }

    return {
        allowed: true,
        code: "ok",
        mediaKind: imageCount > 0 ? "image" : "video",
        imageCount,
        videoCount,
        mediaResourceIds,
    };
}

/** 校验勾选作品是否适合导入抖音直发包装工作台（1..10 段视频）。 */
export function validateClipSelection(items: ShopWorkSelectionCandidate[], maxClips = CLIP_MAX_SEGMENTS): ClipSelectionCheck {
    if (items.length === 0) {
        return {
            allowed: true,
            clips: [],
        };
    }
    const videoItems = items.filter((item) => classifyShopWorkMedia(item) === "video");
    if (videoItems.length !== items.length) {
        return {
            allowed: false,
            reason: "抖音直发包装仅支持导入视频作品，请取消勾选图片或批次卡片",
            clips: [],
        };
    }
    if (videoItems.length > maxClips) {
        return {
            allowed: false,
            reason: `单次最多拼接 ${maxClips} 段视频（当前已选 ${videoItems.length} 段）`,
            clips: [],
        };
    }
    const clips: Array<{ resourceId: string; title: string; durationMs: number }> = [];
    for (const item of videoItems) {
        const resourceId = resolveShopWorkPrimaryResourceId(item);
        if (!resourceId) {
            return {
                allowed: false,
                reason: "所选视频中有尚未渲染完成的条目，请仅勾选已出片视频",
                clips: [],
            };
        }
        clips.push({
            resourceId,
            title: item.title?.trim() || "视频片段",
            durationMs: item.durationMs && item.durationMs > 0 ? Math.round(item.durationMs) : 0,
        });
    }
    return {
        allowed: true,
        clips,
    };
}

export function buildMarketingHandoffUrl(mediaResourceIds: string[], options: { kind?: "image" | "video"; source?: string; title?: string; summary?: string } = {}): string {
    const cleaned = mediaResourceIds.map((id) => id.trim()).filter(Boolean);
    if (cleaned.length === 0) return buildMarketingUrl({ tab: "campaigns" });
    return buildMarketingUrl({
        tab: "campaigns",
        resourceIds: cleaned,
        kind: options.kind,
        source: options.source ?? "shop_works",
        title: options.title,
        summary: options.summary,
    });
}
