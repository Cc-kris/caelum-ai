export type LogoBrandPalette = {
    brand: string;
    fg: string;
};

type ThemeMode = "light" | "dark";

const SAMPLE_SIZE = 48;
const HUE_BUCKETS = 24;
const MIN_CONTRAST_RATIO = 4.5;
const brandColorCache = new Map<string, Promise<LogoBrandPalette | null>>();

function clamp01(value: number): number {
    return Math.max(0, Math.min(1, value));
}

function channelToLinear(channel: number): number {
    const normalized = channel / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(r: number, g: number, b: number): number {
    return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

export function contrastRatio(luminanceA: number, luminanceB: number): number {
    const lighter = Math.max(luminanceA, luminanceB);
    const darker = Math.min(luminanceA, luminanceB);
    return (lighter + 0.05) / (darker + 0.05);
}

export function rgbToHex(r: number, g: number, b: number): string {
    const toHex = (value: number) =>
        Math.max(0, Math.min(255, Math.round(value)))
            .toString(16)
            .padStart(2, "0");
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
    const nr = r / 255;
    const ng = g / 255;
    const nb = b / 255;
    const max = Math.max(nr, ng, nb);
    const min = Math.min(nr, ng, nb);
    const delta = max - min;
    const l = (max + min) / 2;

    if (delta === 0) return { h: 0, s: 0, l };

    const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    let h = 0;
    if (max === nr) h = ((ng - nb) / delta + (ng < nb ? 6 : 0)) / 6;
    else if (max === ng) h = ((nb - nr) / delta + 2) / 6;
    else h = ((nr - ng) / delta + 4) / 6;

    return { h: h * 360, s, l };
}

export function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
    const hue = ((h % 360) + 360) % 360;
    const sat = clamp01(s);
    const lig = clamp01(l);
    if (sat === 0) {
        const gray = Math.round(lig * 255);
        return { r: gray, g: gray, b: gray };
    }
    const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
    const p = 2 * lig - q;
    const hk = hue / 360;
    const toChannel = (t: number) => {
        let wrapped = t;
        if (wrapped < 0) wrapped += 1;
        if (wrapped > 1) wrapped -= 1;
        if (wrapped < 1 / 6) return p + (q - p) * 6 * wrapped;
        if (wrapped < 1 / 2) return q;
        if (wrapped < 2 / 3) return p + (q - p) * (2 / 3 - wrapped) * 6;
        return p;
    };
    return {
        r: Math.round(toChannel(hk + 1 / 3) * 255),
        g: Math.round(toChannel(hk) * 255),
        b: Math.round(toChannel(hk - 1 / 3) * 255),
    };
}

/** 针对明暗模式校正品牌色亮度，保证文字与图标至少满足 4.5:1 对比度。 */
export function calibrateLogoBrandPalette(r: number, g: number, b: number, mode: ThemeMode): LogoBrandPalette {
    const { h, s, l } = rgbToHsl(r, g, b);
    const balancedS = Math.max(0.42, Math.min(0.86, s));

    const brandL = mode === "light" ? Math.max(0.32, Math.min(0.48, l)) : Math.max(0.56, Math.min(0.72, l));
    const brandRgb = hslToRgb(h, balancedS, brandL);
    const brand = rgbToHex(brandRgb.r, brandRgb.g, brandRgb.b);

    // 亮色底按 #f8fafc 保底估算；暗色底按 #121215 保底估算。
    const surfaceLum = mode === "light" ? relativeLuminance(248, 250, 252) : relativeLuminance(18, 18, 21);
    let fgL = brandL;
    let fgRgb = brandRgb;

    for (let step = 0; step < 30; step += 1) {
        const lum = relativeLuminance(fgRgb.r, fgRgb.g, fgRgb.b);
        if (contrastRatio(lum, surfaceLum) >= MIN_CONTRAST_RATIO) break;
        fgL = mode === "light" ? clamp01(fgL - 0.03) : clamp01(fgL + 0.03);
        fgRgb = hslToRgb(h, Math.min(0.9, balancedS), fgL);
        if (fgL === 0 || fgL === 1) break;
    }

    return {
        brand,
        fg: rgbToHex(fgRgb.r, fgRgb.g, fgRgb.b),
    };
}

/** 从 RGBA 像素缓冲区提取占比最高的有效高饱和品牌主色；纯黑白灰或透明返回 null。 */
export function extractLogoBrandColorFromPixels(data: Uint8ClampedArray | number[], width: number, height: number, mode: ThemeMode): LogoBrandPalette | null {
    const pixelCount = Math.min(Math.floor(data.length / 4), Math.max(0, width * height));
    if (pixelCount <= 0) return null;

    const bucketWeights = new Float64Array(HUE_BUCKETS);
    const bucketR = new Float64Array(HUE_BUCKETS);
    const bucketG = new Float64Array(HUE_BUCKETS);
    const bucketB = new Float64Array(HUE_BUCKETS);
    let opaquePixels = 0;
    let totalWeight = 0;

    for (let i = 0; i < pixelCount; i += 1) {
        const offset = i * 4;
        const r = data[offset] ?? 0;
        const g = data[offset + 1] ?? 0;
        const b = data[offset + 2] ?? 0;
        const a = data[offset + 3] ?? 0;
        if (a < 128) continue;
        opaquePixels += 1;

        const { h, s, l } = rgbToHsl(r, g, b);
        if (l > 0.9 || l < 0.1 || s < 0.18) continue;

        const midToneFactor = 1 - Math.abs(l - 0.5) * 0.85;
        const weight = s * midToneFactor * (a / 255);
        if (weight <= 0) continue;

        const bucket = Math.floor((((h % 360) + 360) % 360) / (360 / HUE_BUCKETS)) % HUE_BUCKETS;
        bucketWeights[bucket] += weight;
        bucketR[bucket] += r * weight;
        bucketG[bucket] += g * weight;
        bucketB[bucket] += b * weight;
        totalWeight += weight;
    }

    if (opaquePixels === 0 || totalWeight < opaquePixels * 0.015) return null;

    let bestBucket = -1;
    let bestScore = -1;
    for (let i = 0; i < HUE_BUCKETS; i += 1) {
        const prev = (i - 1 + HUE_BUCKETS) % HUE_BUCKETS;
        const next = (i + 1) % HUE_BUCKETS;
        const score = bucketWeights[prev] * 0.5 + bucketWeights[i] + bucketWeights[next] * 0.5;
        if (score > bestScore) {
            bestScore = score;
            bestBucket = i;
        }
    }

    if (bestBucket < 0 || bucketWeights[bestBucket] <= 0) return null;

    let sumW = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (const idx of [(bestBucket - 1 + HUE_BUCKETS) % HUE_BUCKETS, bestBucket, (bestBucket + 1) % HUE_BUCKETS]) {
        sumW += bucketWeights[idx];
        sumR += bucketR[idx];
        sumG += bucketG[idx];
        sumB += bucketB[idx];
    }

    if (sumW <= 0) return null;
    return calibrateLogoBrandPalette(sumR / sumW, sumG / sumW, sumB / sumW, mode);
}

/** 离屏采样自定义 Logo 图片的主品牌色；无 Canvas、默认 Logo 或跨域受阻时静默返回 null。 */
export function extractLogoBrandColor(imageUrl: string, mode: ThemeMode): Promise<LogoBrandPalette | null> {
    const url = imageUrl.trim();
    if (!url || url === "/logo.svg") return Promise.resolve(null);
    if (typeof window === "undefined" || typeof document === "undefined" || typeof Image === "undefined" || typeof HTMLCanvasElement === "undefined") {
        return Promise.resolve(null);
    }

    const cacheKey = `${mode}:${url}`;
    const cached = brandColorCache.get(cacheKey);
    if (cached) return cached;

    const task = new Promise<LogoBrandPalette | null>((resolve) => {
        let settled = false;
        const finish = (result: LogoBrandPalette | null) => {
            if (settled) return;
            settled = true;
            resolve(result);
        };

        try {
            const img = new Image();
            img.crossOrigin = "anonymous";
            img.decoding = "async";
            img.onload = () => {
                try {
                    const canvas = document.createElement("canvas");
                    canvas.width = SAMPLE_SIZE;
                    canvas.height = SAMPLE_SIZE;
                    const ctx = canvas.getContext("2d", { willReadFrequently: true });
                    if (!ctx) {
                        finish(null);
                        return;
                    }
                    ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
                    ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
                    const { data } = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
                    finish(extractLogoBrandColorFromPixels(data, SAMPLE_SIZE, SAMPLE_SIZE, mode));
                } catch {
                    finish(null);
                }
            };
            img.onerror = () => finish(null);
            img.src = url;
        } catch {
            finish(null);
        }
    });

    brandColorCache.set(cacheKey, task);
    return task;
}
