import type { ShopCoverLayerPreset, ShopCoverSafeArea, ShopCoverTemplate } from "@/services/api/shop-covers";

export type CoverLayerKind = "title" | "subtitle" | "badge" | "image";

export interface CoverFontOption {
    id: string;
    label: string;
    family: string;
    license: string;
    url?: string;
}

export const COMMERCE_COVER_FONTS: readonly CoverFontOption[] = [
    {
        id: "lxgw-wenkai",
        label: "温润楷体",
        family: "LXGWWenKai",
        license: "SIL OFL 1.1",
        url: "/commerce-fonts/LXGWWenKai-Regular.woff2",
    },
    {
        id: "source-han-serif",
        label: "典雅宋体",
        family: "SourceHanSerifSC",
        license: "SIL OFL 1.1",
        url: "/commerce-fonts/SourceHanSerifSC-Regular.woff2",
    },
    {
        id: "system-sans",
        label: "现代黑体",
        family: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
        license: "System",
    },
];

export interface CoverCanvasLayer {
    id: string;
    kind: CoverLayerKind;
    label: string;
    visible: boolean;
    x: number; // 0..1 归一化坐标
    y: number;
    width: number;
    height: number;
    text?: string;
    fontFamily?: string;
    fontSize?: number; // 基于画布宽度 800 的基准字号，渲染时按实际宽度等比缩放
    fontWeight?: "normal" | "bold";
    textAlign?: "left" | "center" | "right";
    color?: string;
    strokeColor?: string;
    strokeWidth?: number;
    fill?: string; // badge 背景色
    cornerRadius?: number;
    resourceId?: string;
    imageUrl?: string;
}

export interface CoverDraftDocument {
    version: 1;
    safeAreaId: string;
    templateId?: string;
    backgroundColor: string;
    backgroundResourceId?: string;
    backgroundUrl?: string;
    showSafeArea: boolean;
    layers: CoverCanvasLayer[];
}

export const FALLBACK_SAFE_AREAS: readonly ShopCoverSafeArea[] = [
    {
        id: "douyin-3x4",
        platform: "douyin",
        label: "抖音小店商品卡 3:4",
        ratio: "3:4",
        width: 750,
        height: 1000,
        topInset: 0.08,
        bottomInset: 0.16,
        leftInset: 0.06,
        rightInset: 0.08,
        warningNotes: "避免重要卖点被商品卡底部价格与活动标签遮挡。",
    },
    {
        id: "douyin-9x16",
        platform: "douyin",
        label: "抖音短视频封面 9:16",
        ratio: "9:16",
        width: 1080,
        height: 1920,
        topInset: 0.12,
        bottomInset: 0.22,
        leftInset: 0.08,
        rightInset: 0.14,
        warningNotes: "右侧预留点赞评论图标区，底部预留文案标题区。",
    },
    {
        id: "xiaohongshu-3x4",
        platform: "xiaohongshu",
        label: "小红书笔记封面 3:4",
        ratio: "3:4",
        width: 1242,
        height: 1660,
        topInset: 0.06,
        bottomInset: 0.1,
        leftInset: 0.06,
        rightInset: 0.06,
        warningNotes: "保持标题高对比与留白呼吸感，适配双列瀑布流。",
    },
    {
        id: "taobao-1x1",
        platform: "taobao",
        label: "淘宝/天猫主图 1:1",
        ratio: "1:1",
        width: 800,
        height: 800,
        topInset: 0.06,
        bottomInset: 0.14,
        leftInset: 0.06,
        rightInset: 0.06,
        warningNotes: "底部预留促销腰带与价格角标安全区。",
    },
    {
        id: "taobao-3x4",
        platform: "taobao",
        label: "淘宝/天猫竖版主图 3:4",
        ratio: "3:4",
        width: 750,
        height: 1000,
        topInset: 0.06,
        bottomInset: 0.14,
        leftInset: 0.06,
        rightInset: 0.06,
        warningNotes: "核心商品与主标题控制在中间 75% 区域内。",
    },
    {
        id: "pinduoduo-1x1",
        platform: "pinduoduo",
        label: "拼多多主图 1:1",
        ratio: "1:1",
        width: 800,
        height: 800,
        topInset: 0.05,
        bottomInset: 0.16,
        leftInset: 0.05,
        rightInset: 0.05,
        warningNotes: "预留底部百亿补贴/活动角标位置。",
    },
    {
        id: "jd-1x1",
        platform: "jd",
        label: "京东主图 1:1",
        ratio: "1:1",
        width: 800,
        height: 800,
        topInset: 0.06,
        bottomInset: 0.14,
        leftInset: 0.06,
        rightInset: 0.06,
        warningNotes: "主体居中占比建议 60%-75%。",
    },
    {
        id: "amazon-1x1",
        platform: "amazon",
        label: "亚马逊主图 1:1",
        ratio: "1:1",
        width: 1600,
        height: 1600,
        topInset: 0.075,
        bottomInset: 0.075,
        leftInset: 0.075,
        rightInset: 0.075,
        warningNotes: "首图建议纯白背景，商品占比不低于 85%。",
    },
];

export const COVER_BACKGROUND_SWATCHES = ["#f5f0e8", "#18181b", "#0f172a", "#fff7ed", "#f0f9ff", "#fdf2f8", "#ecfdf5", "#ffffff"];

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function round4(value: number): number {
    return Math.round(value * 10000) / 10000;
}

export function getSafeAreaBounds(safeArea: ShopCoverSafeArea): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    const left = clamp(safeArea.leftInset, 0, 0.45);
    const right = clamp(1 - safeArea.rightInset, left + 0.1, 1);
    const top = clamp(safeArea.topInset, 0, 0.45);
    const bottom = clamp(1 - safeArea.bottomInset, top + 0.1, 1);
    return {
        left: round4(left),
        top: round4(top),
        right: round4(right),
        bottom: round4(bottom),
        width: round4(right - left),
        height: round4(bottom - top),
    };
}

export function createDefaultCoverLayers(safeArea: ShopCoverSafeArea = FALLBACK_SAFE_AREAS[0]): CoverCanvasLayer[] {
    const bounds = getSafeAreaBounds(safeArea);
    const padTop = Math.min(0.02, bounds.height * 0.04);
    const padBottom = Math.min(0.015, bounds.height * 0.03);
    const gap = Math.min(0.015, bounds.height * 0.03);

    const titleHeight = round4(Math.min(0.11, Math.max(0.06, bounds.height * 0.14)));
    const subtitleHeight = round4(Math.min(0.065, Math.max(0.04, bounds.height * 0.08)));
    const badgeHeight = round4(Math.min(0.07, Math.max(0.045, bounds.height * 0.09)));

    const titleY = round4(bounds.top + padTop);
    const subtitleY = round4(titleY + titleHeight + gap);
    const heroY = round4(subtitleY + subtitleHeight + gap);
    const badgeY = round4(bounds.bottom - padBottom - badgeHeight);
    const heroHeight = round4(Math.max(0.08, badgeY - gap - heroY));

    return [
        {
            id: "hero",
            kind: "image",
            label: "商品主体图",
            visible: true,
            x: round4(bounds.left + bounds.width * 0.08),
            y: heroY,
            width: round4(bounds.width * 0.84),
            height: heroHeight,
        },
        {
            id: "title",
            kind: "title",
            label: "主标题",
            visible: true,
            x: round4(bounds.left + bounds.width * 0.06),
            y: titleY,
            width: round4(bounds.width * 0.88),
            height: titleHeight,
            text: "秋冬质感新品 · 限时直降",
            fontFamily: "SourceHanSerifSC",
            fontSize: 48,
            fontWeight: "bold",
            color: "#111827",
            strokeColor: "#ffffff",
            strokeWidth: 4,
        },
        {
            id: "subtitle",
            kind: "subtitle",
            label: "副标题",
            visible: true,
            x: round4(bounds.left + bounds.width * 0.05),
            y: subtitleY,
            width: round4(bounds.width * 0.9),
            height: subtitleHeight,
            text: "高级商业棚拍 · 细节肉眼可见",
            fontFamily: "LXGWWenKai",
            fontSize: 28,
            fontWeight: "normal",
            color: "#374151",
            strokeColor: "",
            strokeWidth: 0,
        },
        {
            id: "badge",
            kind: "badge",
            label: "角标贴纸",
            visible: true,
            x: round4(bounds.left + bounds.width * 0.04),
            y: badgeY,
            width: round4(Math.min(0.32, bounds.width * 0.36)),
            height: badgeHeight,
            text: "新品推荐",
            fontFamily: "LXGWWenKai",
            fontSize: 24,
            fontWeight: "bold",
            color: "#ffffff",
            fill: "#dc2626",
            cornerRadius: 999,
        },
    ];
}

export function clampLayerToSafeArea(layer: CoverCanvasLayer, safeArea: ShopCoverSafeArea): CoverCanvasLayer {
    const bounds = getSafeAreaBounds(safeArea);
    const width = round4(clamp(layer.width, Math.min(0.05, bounds.width), bounds.width));
    const height = round4(clamp(layer.height, Math.min(0.03, bounds.height), bounds.height));
    const x = round4(clamp(layer.x, bounds.left, bounds.right - width));
    const y = round4(clamp(layer.y, bounds.top, bounds.bottom - height));
    return { ...layer, x, y, width, height };
}

const DEFAULT_GEOMETRY_TOLERANCE = 0.002;

export function isDefaultCoverLayout(layers: CoverCanvasLayer[], safeArea: ShopCoverSafeArea): boolean {
    const defaults = createDefaultCoverLayers(safeArea);
    if (layers.length !== defaults.length) return false;
    const defaultsById = new Map(defaults.map((layer) => [layer.id, layer]));
    const seenIds = new Set<string>();
    for (const layer of layers) {
        if (seenIds.has(layer.id)) return false;
        const template = defaultsById.get(layer.id);
        if (!template) return false;
        seenIds.add(layer.id);
        if (
            Math.abs(layer.x - template.x) > DEFAULT_GEOMETRY_TOLERANCE ||
            Math.abs(layer.y - template.y) > DEFAULT_GEOMETRY_TOLERANCE ||
            Math.abs(layer.width - template.width) > DEFAULT_GEOMETRY_TOLERANCE ||
            Math.abs(layer.height - template.height) > DEFAULT_GEOMETRY_TOLERANCE
        ) {
            return false;
        }
    }
    return true;
}

export function reflowLayersToSafeArea(layers: CoverCanvasLayer[], safeArea: ShopCoverSafeArea, useDefaultGeometry: boolean): CoverCanvasLayer[] {
    if (!useDefaultGeometry) {
        return layers.map((layer) => clampLayerToSafeArea(layer, safeArea));
    }
    const defaultsById = new Map(createDefaultCoverLayers(safeArea).map((layer) => [layer.id, layer]));
    return layers.map((layer) => {
        const template = defaultsById.get(layer.id);
        if (!template) {
            return clampLayerToSafeArea(layer, safeArea);
        }
        return {
            ...layer,
            x: template.x,
            y: template.y,
            width: template.width,
            height: template.height,
        };
    });
}

export function layersFromTemplate(template: ShopCoverTemplate, existingHero?: { resourceId?: string; imageUrl?: string }, safeArea?: ShopCoverSafeArea): CoverCanvasLayer[] {
    const sorted = [...template.layers].sort((a, b) => a.zIndex - b.zIndex);
    const layers: CoverCanvasLayer[] = [];
    for (const preset of sorted) {
        if (preset.type === "background") continue;
        layers.push(presetToCanvasLayer(preset, existingHero));
    }
    return layers.length > 0 ? layers : createDefaultCoverLayers(safeArea);
}

function presetToCanvasLayer(preset: ShopCoverLayerPreset, existingHero?: { resourceId?: string; imageUrl?: string }): CoverCanvasLayer {
    if (preset.type === "image") {
        return {
            id: preset.id,
            kind: "image",
            label: preset.label,
            visible: preset.visible,
            x: preset.x,
            y: preset.y,
            width: preset.width,
            height: preset.height,
            resourceId: existingHero?.resourceId,
            imageUrl: existingHero?.imageUrl,
        };
    }
    if (preset.type === "badge") {
        return {
            id: preset.id,
            kind: "badge",
            label: preset.label,
            visible: preset.visible,
            x: preset.x,
            y: preset.y,
            width: Math.max(0.18, preset.width),
            height: Math.max(0.055, preset.height),
            text: preset.text || "爆款精选",
            fontFamily: "LXGWWenKai",
            fontSize: 24,
            fontWeight: "bold",
            color: "#ffffff",
            fill: "#dc2626",
            cornerRadius: 999,
        };
    }
    const isSubtitle = preset.id.toLowerCase().includes("sub") || preset.label.includes("副");
    return {
        id: preset.id,
        kind: isSubtitle ? "subtitle" : "title",
        label: preset.label,
        visible: preset.visible,
        x: preset.x,
        y: preset.y,
        width: preset.width,
        height: preset.height,
        text: preset.text || (isSubtitle ? "品质保证 · 真实实拍" : "核心卖点大标题"),
        fontFamily: isSubtitle ? "LXGWWenKai" : "SourceHanSerifSC",
        fontSize: isSubtitle ? 28 : 54,
        fontWeight: isSubtitle ? "normal" : "bold",
        color: isSubtitle ? "#374151" : "#111827",
        strokeColor: isSubtitle ? "" : "#ffffff",
        strokeWidth: isSubtitle ? 0 : 4,
    };
}

export async function preloadCommerceCoverFonts(): Promise<void> {
    if (typeof document === "undefined" || !("fonts" in document)) return;
    await Promise.allSettled(
        COMMERCE_COVER_FONTS.filter((font) => Boolean(font.url)).map(async (font) => {
            try {
                await document.fonts.load(`400 28px "${font.family}"`);
            } catch {
                // 字体加载失败时保留系统回退，不阻断编辑
            }
        }),
    );
}

export function parseCoverDraftJson(raw?: string): Partial<CoverDraftDocument> | null {
    if (!raw || !raw.trim()) return null;
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object") {
            return parsed as Partial<CoverDraftDocument>;
        }
    } catch {
        return null;
    }
    return null;
}
