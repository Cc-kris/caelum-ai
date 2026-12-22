import { writePsdBuffer, type Layer, type Psd } from "ag-psd";
import { zipSync } from "fflate";

import { http } from "@/services/api/request";

export const PSD_MAX_WIDTH = 2000;
export const PSD_MAX_HEIGHT = 4000;
export const PSD_PREVIEW_MAX_SCREENS = 5;
export const PSD_ZIP_FILENAME = "detail-psd-pack.zip";

export interface DetailPsdScreenInput {
    index: number;
    title: string;
    headline?: string;
    imageUrl: string;
    width: number;
    height: number;
}

export interface LoadedPsdPixels {
    width: number;
    height: number;
    data: Uint8ClampedArray;
}

export interface DetailPsdExportOptions {
    /** 额外生成一个「前 5 屏合并预览 PSD」（尺寸仍受 2000×4000 上限约束）。 */
    mergedPreview?: boolean;
    /** 合并预览最多包含的屏数，默认 5。 */
    maxMergedScreens?: number;
    /** 每完成一屏 PSD 编码后回调进度。 */
    onProgress?: (current: number, total: number, filename: string) => void;
    signal?: AbortSignal;
    /** 可选的像素读取器，供无 DOM 环境的单元测试注入。 */
    loadScreenPixels?: (screen: DetailPsdScreenInput, targetWidth: number, targetHeight: number) => Promise<LoadedPsdPixels>;
}

/** 将宽高按上限等比缩放（默认 <= 2000×4000），避免超大离屏画布造成浏览器 OOM。 */
export function clampPsdDimensions(width: number, height: number, maxWidth = PSD_MAX_WIDTH, maxHeight = PSD_MAX_HEIGHT): { width: number; height: number } {
    const safeMaxW = Math.max(1, Math.floor(Number.isFinite(maxWidth) ? maxWidth : PSD_MAX_WIDTH));
    const safeMaxH = Math.max(1, Math.floor(Number.isFinite(maxHeight) ? maxHeight : PSD_MAX_HEIGHT));
    const safeW = Number.isFinite(width) && width > 0 ? width : safeMaxW;
    const safeH = Number.isFinite(height) && height > 0 ? height : Math.round(safeMaxW * 1.33);
    const scale = Math.min(1, safeMaxW / safeW, safeMaxH / safeH);
    const nextW = Math.max(1, Math.min(safeMaxW, Math.round(safeW * scale)));
    const nextH = Math.max(1, Math.min(safeMaxH, Math.round(safeH * scale)));
    return { width: nextW, height: nextH };
}

/** 生成规范化的分屏 PSD 文件名（01_首屏.psd .. 15_保障.psd）。 */
export function sanitizePsdEntryName(index: number, title: string): string {
    const normalizedIndex = Math.max(1, Math.floor(index));
    const padded = String(normalizedIndex).padStart(2, "0");
    const cleaned = title
        .replace(/[\\/:*?"<>|\r\n\t]+/g, "_")
        .replace(/\s+/g, "_")
        .replace(/_+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 48);
    return `${padded}_${cleaned || `屏${padded}`}.psd`;
}

function throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw new DOMException("已取消 PSD 导出", "AbortError");
    }
}

function loadHtmlImage(url: string, withCors: boolean, signal?: AbortSignal): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        throwIfAborted(signal);
        const img = new Image();
        if (withCors) {
            img.crossOrigin = "anonymous";
        }
        const cleanup = () => {
            img.onload = null;
            img.onerror = null;
            signal?.removeEventListener("abort", onAbort);
        };
        const onAbort = () => {
            cleanup();
            img.src = "";
            reject(new DOMException("已取消 PSD 导出", "AbortError"));
        };
        img.onload = () => {
            cleanup();
            resolve(img);
        };
        img.onerror = () => {
            cleanup();
            reject(new Error("图片加载失败"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        img.src = url;
    });
}

async function fetchImageBlobViaHttp(url: string, signal?: AbortSignal): Promise<Blob> {
    if (url.startsWith("blob:") || url.startsWith("data:")) {
        const res = await fetch(url, { signal });
        if (!res.ok) throw new Error(`图片读取失败（${res.status}）`);
        return res.blob();
    }
    const isSameOrigin = url.startsWith("/") || (typeof window !== "undefined" && url.startsWith(window.location.origin));
    const response = await http.raw<Blob>({
        method: "get",
        url,
        responseType: "blob",
        withCredentials: isSameOrigin,
        signal,
        timeout: 60_000,
    });
    return response.data;
}

function drawSourceToPixels(source: CanvasImageSource, targetWidth: number, targetHeight: number): LoadedPsdPixels {
    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    try {
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
            throw new Error("无法创建 2D 离屏画布上下文");
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(source, 0, 0, targetWidth, targetHeight);
        const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight);
        // 复制像素数组，确保 canvas 归零后不引用原画布缓冲区
        const copy = new Uint8ClampedArray(imageData.data.length);
        copy.set(imageData.data);
        return { width: targetWidth, height: targetHeight, data: copy };
    } finally {
        // 写完立刻归零宽高，强制浏览器回收显存与离屏内存
        canvas.width = 0;
        canvas.height = 0;
    }
}

async function loadPixelsFromBrowser(screen: DetailPsdScreenInput, targetWidth: number, targetHeight: number, signal?: AbortSignal): Promise<LoadedPsdPixels> {
    throwIfAborted(signal);
    const isBlobOrData = screen.imageUrl.startsWith("blob:") || screen.imageUrl.startsWith("data:");
    if (isBlobOrData) {
        const img = await loadHtmlImage(screen.imageUrl, false, signal);
        return drawSourceToPixels(img, targetWidth, targetHeight);
    }

    try {
        const img = await loadHtmlImage(screen.imageUrl, true, signal);
        return drawSourceToPixels(img, targetWidth, targetHeight);
    } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") throw error;
        // 跨域或鉴权图片降级为 http.raw 拉取 Blob -> createImageBitmap / ObjectURL（用完立即释放）
        const blob = await fetchImageBlobViaHttp(screen.imageUrl, signal);
        if (typeof createImageBitmap === "function") {
            const bitmap = await createImageBitmap(blob);
            try {
                return drawSourceToPixels(bitmap, targetWidth, targetHeight);
            } finally {
                bitmap.close();
            }
        }
        const objectUrl = URL.createObjectURL(blob);
        try {
            const img = await loadHtmlImage(objectUrl, false, signal);
            return drawSourceToPixels(img, targetWidth, targetHeight);
        } finally {
            URL.revokeObjectURL(objectUrl);
        }
    }
}

function toExactUint8Array(buffer: Uint8Array | ArrayBuffer): Uint8Array {
    if (buffer instanceof Uint8Array) {
        const copy = new Uint8Array(buffer.byteLength);
        copy.set(buffer);
        return copy;
    }
    return new Uint8Array(buffer.slice(0));
}

function buildTextAnnotationLayer(text: string, canvasWidth: number, canvasHeight: number, topOffset = 0): Layer {
    const safeText = text.trim();
    const fontSize = Math.max(20, Math.min(72, Math.round(canvasWidth * 0.042)));
    const left = Math.round(canvasWidth * 0.06);
    const top = Math.round(topOffset + Math.max(24, canvasHeight * 0.06));
    return {
        name: `文案标注_${safeText.slice(0, 12)}`,
        left,
        top,
        text: {
            text: safeText,
            shapeType: "point",
            pointBase: [left, top + fontSize],
            orientation: "horizontal",
            antiAlias: "smooth",
            style: {
                fontSize,
                fillColor: { r: 24, g: 24, b: 27 },
            },
        },
    };
}

function encodeSingleScreenPsd(screen: DetailPsdScreenInput, pixels: LoadedPsdPixels): Uint8Array {
    const children: Layer[] = [
        {
            name: "底图",
            left: 0,
            top: 0,
            right: pixels.width,
            bottom: pixels.height,
            imageData: {
                width: pixels.width,
                height: pixels.height,
                data: pixels.data,
            },
        },
    ];
    const annotationText = screen.headline?.trim() || screen.title.trim();
    if (annotationText) {
        children.push(buildTextAnnotationLayer(annotationText, pixels.width, pixels.height));
    }
    const psd: Psd = {
        width: pixels.width,
        height: pixels.height,
        channels: 4,
        bitsPerChannel: 8,
        imageData: {
            width: pixels.width,
            height: pixels.height,
            data: pixels.data,
        },
        children,
    };
    const encoded = writePsdBuffer(psd, {
        invalidateTextLayers: true,
        noBackground: true,
    });
    return toExactUint8Array(encoded);
}

function downscaleNearest(src: LoadedPsdPixels, targetWidth: number, targetHeight: number): LoadedPsdPixels {
    if (src.width === targetWidth && src.height === targetHeight) return src;
    const out = new Uint8ClampedArray(targetWidth * targetHeight * 4);
    const xRatio = src.width / targetWidth;
    const yRatio = src.height / targetHeight;
    for (let y = 0; y < targetHeight; y += 1) {
        const sy = Math.min(src.height - 1, Math.floor(y * yRatio));
        for (let x = 0; x < targetWidth; x += 1) {
            const sx = Math.min(src.width - 1, Math.floor(x * xRatio));
            const srcOffset = (sy * src.width + sx) * 4;
            const dstOffset = (y * targetWidth + x) * 4;
            out[dstOffset] = src.data[srcOffset];
            out[dstOffset + 1] = src.data[srcOffset + 1];
            out[dstOffset + 2] = src.data[srcOffset + 2];
            out[dstOffset + 3] = src.data[srcOffset + 3];
        }
    }
    return { width: targetWidth, height: targetHeight, data: out };
}

function buildMergedPreviewPsd(slots: Array<{ screen: DetailPsdScreenInput; pixels: LoadedPsdPixels }>): Uint8Array {
    if (slots.length === 0) {
        throw new Error("没有可合并的预览屏");
    }
    const baseWidth = Math.min(PSD_MAX_WIDTH, Math.max(1, Math.round(slots.reduce((max, item) => Math.max(max, item.pixels.width), 1))));
    const naturalHeights = slots.map((item) => Math.max(1, Math.round((item.pixels.height * baseWidth) / item.pixels.width)));
    const naturalTotalHeight = naturalHeights.reduce((sum, h) => sum + h, 0);
    const scale = Math.min(1, PSD_MAX_HEIGHT / Math.max(1, naturalTotalHeight));
    const canvasWidth = Math.max(1, Math.min(PSD_MAX_WIDTH, Math.round(baseWidth * scale)));

    const scaledItems = slots.map((item, idx) => {
        const rawH = Math.max(1, Math.round(naturalHeights[idx] * scale));
        return { screen: item.screen, pixels: item.pixels, height: rawH };
    });
    const totalHeight = Math.min(
        PSD_MAX_HEIGHT,
        Math.max(
            1,
            scaledItems.reduce((sum, item) => sum + item.height, 0),
        ),
    );
    const composite = new Uint8ClampedArray(canvasWidth * totalHeight * 4);
    const children: Layer[] = [];

    let offsetY = 0;
    for (const item of scaledItems) {
        const remainingH = totalHeight - offsetY;
        if (remainingH <= 0) break;
        const slotH = Math.min(item.height, remainingH);
        const resized = downscaleNearest(item.pixels, canvasWidth, slotH);
        composite.set(resized.data.subarray(0, canvasWidth * slotH * 4), offsetY * canvasWidth * 4);
        children.push({
            name: `${String(item.screen.index).padStart(2, "0")}_${item.screen.title.slice(0, 20)}`,
            left: 0,
            top: offsetY,
            right: canvasWidth,
            bottom: offsetY + slotH,
            imageData: resized,
        });
        const label = item.screen.headline?.trim();
        if (label) {
            children.push(buildTextAnnotationLayer(label, canvasWidth, slotH, offsetY));
        }
        offsetY += slotH;
    }

    const psd: Psd = {
        width: canvasWidth,
        height: totalHeight,
        channels: 4,
        bitsPerChannel: 8,
        imageData: {
            width: canvasWidth,
            height: totalHeight,
            data: composite,
        },
        children,
    };
    const encoded = writePsdBuffer(psd, {
        invalidateTextLayers: true,
        noBackground: true,
    });
    return toExactUint8Array(encoded);
}

/**
 * 逐屏生成独立分层 PSD（每屏写完即释放 Canvas 内存），最终打成 detail-psd-pack.zip。
 * 可选开启「前 5 屏合并预览 PSD」，合并预览同样严格限制在 2000×4000 以内。
 */
export async function exportDetailScreensAsPsdZip(screens: DetailPsdScreenInput[], options: DetailPsdExportOptions = {}): Promise<Blob> {
    if (!screens.length) {
        throw new Error("请至少提供 1 屏已完成生成的图片");
    }
    const maxMergedScreens = Math.max(1, Math.min(PSD_PREVIEW_MAX_SCREENS, options.maxMergedScreens ?? PSD_PREVIEW_MAX_SCREENS));
    const loadPixels = options.loadScreenPixels ?? ((screen: DetailPsdScreenInput, w: number, h: number) => loadPixelsFromBrowser(screen, w, h, options.signal));

    const totalSteps = screens.length + (options.mergedPreview ? 1 : 0);
    const zipEntries: Record<string, Uint8Array> = {};
    const previewBuffer: Array<{ screen: DetailPsdScreenInput; pixels: LoadedPsdPixels }> = [];

    for (let i = 0; i < screens.length; i += 1) {
        throwIfAborted(options.signal);
        const screen = screens[i];
        const { width, height } = clampPsdDimensions(screen.width, screen.height);
        const entryName = sanitizePsdEntryName(screen.index, screen.title);
        const pixels = await loadPixels(screen, width, height);
        const safeDims = clampPsdDimensions(pixels.width, pixels.height);
        const normalizedPixels = pixels.width === safeDims.width && pixels.height === safeDims.height ? pixels : downscaleNearest(pixels, safeDims.width, safeDims.height);

        zipEntries[entryName] = encodeSingleScreenPsd(screen, normalizedPixels);
        if (options.mergedPreview && i < maxMergedScreens) {
            // 合并预览仅保留缩略到安全尺寸的副本，避免持有 5 份大图
            const previewDims = clampPsdDimensions(normalizedPixels.width, normalizedPixels.height, 800, 1200);
            previewBuffer.push({
                screen,
                pixels: downscaleNearest(normalizedPixels, previewDims.width, previewDims.height),
            });
        }
        options.onProgress?.(i + 1, totalSteps, entryName);
    }

    if (options.mergedPreview && previewBuffer.length > 0) {
        throwIfAborted(options.signal);
        const previewName = `00_前${previewBuffer.length}屏合并预览.psd`;
        zipEntries[previewName] = buildMergedPreviewPsd(previewBuffer);
        previewBuffer.length = 0;
        options.onProgress?.(totalSteps, totalSteps, previewName);
    }

    const zipBytes = zipSync(zipEntries, { level: 0 });
    return new Blob([zipBytes.slice()], { type: "application/zip" });
}

/** 将分屏图片原图打包为 ZIP（分屏 ZIP 交付格式）。 */
export async function exportDetailImagesAsZip(items: Array<{ index: number; title: string; imageUrl: string; extension?: string }>, options: { onProgress?: (current: number, total: number) => void; signal?: AbortSignal } = {}): Promise<Blob> {
    if (!items.length) {
        throw new Error("请至少提供 1 屏已完成生成的图片");
    }
    const zipEntries: Record<string, Uint8Array> = {};
    for (let i = 0; i < items.length; i += 1) {
        throwIfAborted(options.signal);
        const item = items[i];
        const blob = await fetchImageBlobViaHttp(item.imageUrl, options.signal);
        const ext = item.extension || (blob.type.includes("jpeg") ? "jpg" : blob.type.includes("webp") ? "webp" : "png");
        const name = sanitizePsdEntryName(item.index, item.title).replace(/\.psd$/i, `.${ext}`);
        zipEntries[name] = new Uint8Array(await blob.arrayBuffer());
        options.onProgress?.(i + 1, items.length);
    }
    const zipBytes = zipSync(zipEntries, { level: 0 });
    return new Blob([zipBytes.slice()], { type: "application/zip" });
}
