import type { ShopCoverSafeArea } from "@/services/api/shop-covers";

import type { CoverCanvasLayer } from "./cover-studio-types";

export interface CoverCropRect {
    sx: number;
    sy: number;
    sw: number;
    sh: number;
}

export interface CoverRenderLayer extends CoverCanvasLayer {
    letterSpacing?: number;
}

export interface CoverExportOptions {
    safeArea: ShopCoverSafeArea;
    backgroundColor: string;
    backgroundUrl?: string;
    layers: CoverRenderLayer[];
}

export interface CoverCanvasRenderOptions extends CoverExportOptions {
    width: number;
    height: number;
    backgroundImage?: CanvasImageSource & { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number };
    layerImages?: ReadonlyMap<string, CanvasImageSource & { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number }>;
}

export type CoverCanvas2DContext = Pick<
    CanvasRenderingContext2D,
    | "save"
    | "restore"
    | "fillRect"
    | "beginPath"
    | "moveTo"
    | "lineTo"
    | "quadraticCurveTo"
    | "closePath"
    | "clip"
    | "fill"
    | "drawImage"
    | "measureText"
    | "strokeText"
    | "fillText"
    | "fillStyle"
    | "strokeStyle"
    | "lineWidth"
    | "lineJoin"
    | "miterLimit"
    | "font"
    | "textAlign"
    | "textBaseline"
> & {
    letterSpacing?: string;
};

type SizedImageSource = CanvasImageSource & { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number };

export function resolveCoverFontFamily(family?: string, kind: "title" | "subtitle" | "badge" = "title"): string {
    const raw = family?.trim() || (kind === "title" ? "SourceHanSerifSC" : "LXGWWenKai");
    if (raw.includes(",")) return raw;
    const fallback = kind === "title" ? '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", serif' : '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
    return `"${raw}", ${fallback}`;
}

export function computeCoverCropRect(srcWidth: number, srcHeight: number, dstWidth: number, dstHeight: number): CoverCropRect {
    const sw = Math.max(1, Number.isFinite(srcWidth) ? srcWidth : 1);
    const sh = Math.max(1, Number.isFinite(srcHeight) ? srcHeight : 1);
    const dw = Math.max(1, Number.isFinite(dstWidth) ? dstWidth : 1);
    const dh = Math.max(1, Number.isFinite(dstHeight) ? dstHeight : 1);

    const srcRatio = sw / sh;
    const dstRatio = dw / dh;

    if (srcRatio > dstRatio) {
        const cropW = sh * dstRatio;
        return { sx: (sw - cropW) / 2, sy: 0, sw: cropW, sh };
    }
    const cropH = sw / dstRatio;
    return { sx: 0, sy: (sh - cropH) / 2, sw, sh: cropH };
}

export function wrapCoverTextLines(text: string, maxWidth: number, measureWidth: (value: string) => number): string[] {
    if (!text) return [];
    const safeMaxW = Math.max(1, maxWidth);
    const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
    const lines: string[] = [];

    for (const paragraph of paragraphs) {
        if (!paragraph) {
            lines.push("");
            continue;
        }
        let current = "";
        for (const char of Array.from(paragraph)) {
            const candidate = current + char;
            if (current && measureWidth(candidate) > safeMaxW) {
                lines.push(current);
                current = char;
            } else {
                current = candidate;
            }
        }
        if (current) lines.push(current);
    }

    return lines;
}

function getImageDimensions(image: SizedImageSource): { width: number; height: number } {
    const width = Number(image.naturalWidth || image.width || 0);
    const height = Number(image.naturalHeight || image.height || 0);
    return { width, height };
}

function hasValidImageDimensions(image: SizedImageSource): boolean {
    const dims = getImageDimensions(image);
    return dims.width > 0 && dims.height > 0;
}

function traceRoundedRect(ctx: CoverCanvas2DContext, x: number, y: number, w: number, h: number, radius: number) {
    const r = Math.max(0, Math.min(radius, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

function drawCoverImage(ctx: CoverCanvas2DContext, image: SizedImageSource, dx: number, dy: number, dw: number, dh: number) {
    const dims = getImageDimensions(image);
    if (dims.width <= 0 || dims.height <= 0) return;
    const crop = computeCoverCropRect(dims.width, dims.height, dw, dh);
    ctx.drawImage(image, crop.sx, crop.sy, crop.sw, crop.sh, dx, dy, dw, dh);
}

/**
 * 确定性的 HTML5 Canvas 2D 离屏渲染，仅绘制底色、背景图与可见业务图层。
 * 绝不绘制安全区参考线与选中虚线框。
 */
export function renderCoverToCanvas(ctx: CoverCanvas2DContext, options: CoverCanvasRenderOptions): void {
    const { width, height, backgroundColor, backgroundImage, layers, layerImages } = options;
    const fontScale = width / 800;

    // 1. 纯色底背景
    ctx.save();
    ctx.fillStyle = backgroundColor || "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.restore();

    // 2. 背景底图（cover 裁剪）
    const hasBgUrl = Boolean(options.backgroundUrl?.trim());
    if (backgroundImage) {
        if (hasBgUrl && !hasValidImageDimensions(backgroundImage)) {
            throw new Error("背景图片加载失败，无法导出封面");
        }
        ctx.save();
        drawCoverImage(ctx, backgroundImage, 0, 0, width, height);
        ctx.restore();
    } else if (hasBgUrl) {
        throw new Error("背景图片加载失败，无法导出封面");
    }

    // 3. 可见业务图层
    for (const layer of layers) {
        if (!layer.visible) continue;
        const lx = Math.round(layer.x * width);
        const ly = Math.round(layer.y * height);
        const lw = Math.max(36, Math.round(layer.width * width));
        const lh = Math.max(24, Math.round(layer.height * height));

        if (layer.kind === "image") {
            const img = layerImages?.get(layer.id);
            const hasLayerUrl = Boolean(layer.imageUrl?.trim());
            if (!img) {
                if (hasLayerUrl) {
                    throw new Error(`图层「${layer.label || layer.id}」图片加载失败，无法导出封面`);
                }
                continue;
            }
            if (hasLayerUrl && !hasValidImageDimensions(img)) {
                throw new Error(`图层「${layer.label || layer.id}」图片加载失败，无法导出封面`);
            }
            const radius = Math.round(Math.max(0, layer.cornerRadius ?? 8) * Math.max(1, fontScale));
            ctx.save();
            traceRoundedRect(ctx, lx, ly, lw, lh, radius);
            ctx.clip();
            drawCoverImage(ctx, img, lx, ly, lw, lh);
            ctx.restore();
            continue;
        }

        if (layer.kind === "badge") {
            const badgeFontSize = Math.max(12, Math.round((layer.fontSize ?? 24) * fontScale));
            const rawRadius = layer.cornerRadius ?? 999;
            const badgeRadius = rawRadius >= 999 ? lh / 2 : Math.round(Math.max(0, rawRadius) * Math.max(1, fontScale));

            ctx.save();
            traceRoundedRect(ctx, lx, ly, lw, lh, badgeRadius);
            ctx.fillStyle = layer.fill || "#dc2626";
            ctx.fill();

            ctx.font = `${layer.fontWeight === "normal" ? "normal" : "bold"} ${badgeFontSize}px ${resolveCoverFontFamily(layer.fontFamily, "badge")}`;
            if (layer.letterSpacing !== undefined && "letterSpacing" in ctx) {
                ctx.letterSpacing = `${layer.letterSpacing * fontScale}px`;
            }
            ctx.fillStyle = layer.color || "#ffffff";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(layer.text || "新品推荐", lx + lw / 2, ly + lh / 2, Math.max(1, lw - 8));
            ctx.restore();
            continue;
        }

        // title / subtitle 文本图层
        const kind = layer.kind === "title" ? "title" : "subtitle";
        const computedFontSize = Math.max(12, Math.round((layer.fontSize ?? (kind === "title" ? 54 : 28)) * fontScale));
        const lineHeightPx = computedFontSize * 1.2;
        const strokeWidthPx = layer.strokeWidth && layer.strokeWidth > 0 && layer.strokeColor ? Math.max(0.5, layer.strokeWidth * fontScale) : 0;

        ctx.save();
        ctx.font = `${layer.fontWeight === "normal" ? "normal" : "bold"} ${computedFontSize}px ${resolveCoverFontFamily(layer.fontFamily, kind)}`;
        if (layer.letterSpacing !== undefined && "letterSpacing" in ctx) {
            ctx.letterSpacing = `${layer.letterSpacing * fontScale}px`;
        }
        const align = layer.textAlign === "left" || layer.textAlign === "right" ? layer.textAlign : "center";
        ctx.textAlign = align;
        ctx.textBaseline = "top";
        ctx.fillStyle = layer.color || "#111827";

        const lines = wrapCoverTextLines(layer.text || "", lw, (value) => ctx.measureText(value).width);
        const anchorX = align === "left" ? lx : align === "right" ? lx + lw : lx + lw / 2;

        if (strokeWidthPx > 0 && layer.strokeColor) {
            ctx.strokeStyle = layer.strokeColor;
            ctx.lineJoin = "round";
            ctx.miterLimit = 2;
            // Canvas2D 描边居中于路径；线宽取 2x 并在描边后填充，等价于外描边效果。
            ctx.lineWidth = strokeWidthPx * 2;
            for (let i = 0; i < lines.length; i += 1) {
                const lineY = ly + i * lineHeightPx;
                ctx.strokeText(lines[i], anchorX, lineY);
                ctx.fillText(lines[i], anchorX, lineY);
            }
        } else {
            for (let i = 0; i < lines.length; i += 1) {
                ctx.fillText(lines[i], anchorX, ly + i * lineHeightPx);
            }
        }
        ctx.restore();
    }
}

function loadImageWithCors(url: string): Promise<HTMLImageElement | null> {
    return new Promise((resolve) => {
        if (!url || typeof Image === "undefined") {
            resolve(null);
            return;
        }
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
    });
}

export async function exportCoverToBlob(options: CoverExportOptions, format: "png" | "jpeg"): Promise<Blob> {
    if (typeof document === "undefined") {
        throw new Error("当前环境不支持离屏画布导出");
    }

    if ("fonts" in document && document.fonts?.ready) {
        try {
            await document.fonts.ready;
        } catch {
            // 字体就绪异常不阻断导出，沿用回退字体栈
        }
    }

    const width = Math.max(100, Math.round(options.safeArea.width || 750));
    const height = Math.max(100, Math.round(options.safeArea.height || 1000));

    const layerImageEntries = await Promise.all(
        options.layers
            .filter((layer) => layer.visible && layer.kind === "image" && Boolean(layer.imageUrl?.trim()))
            .map(async (layer) => {
                const loaded = await loadImageWithCors(layer.imageUrl?.trim() || "");
                if (!loaded || !hasValidImageDimensions(loaded)) {
                    throw new Error(`图层「${layer.label || layer.id}」图片加载失败，无法导出封面`);
                }
                return [layer.id, loaded] as const;
            }),
    );

    const bgUrl = options.backgroundUrl?.trim() || "";
    let backgroundImage: HTMLImageElement | null = null;
    if (bgUrl) {
        backgroundImage = await loadImageWithCors(bgUrl);
        if (!backgroundImage || !hasValidImageDimensions(backgroundImage)) {
            throw new Error("背景图片加载失败，无法导出封面");
        }
    }
    const layerImages = new Map<string, HTMLImageElement>();
    for (const entry of layerImageEntries) {
        layerImages.set(entry[0], entry[1]);
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
        throw new Error("无法创建离屏绘图上下文，请稍后重试");
    }

    renderCoverToCanvas(ctx, {
        ...options,
        width,
        height,
        backgroundImage: backgroundImage ?? undefined,
        layerImages,
    });

    const mimeType = format === "jpeg" ? "image/jpeg" : "image/png";
    const quality = format === "jpeg" ? 0.92 : undefined;

    return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
            (blob) => {
                if (blob) {
                    resolve(blob);
                } else {
                    reject(new Error("导出图像数据为空"));
                }
            },
            mimeType,
            quality,
        );
    });
}
