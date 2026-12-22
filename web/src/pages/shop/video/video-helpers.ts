import { http } from "@/services/api/request";
import type { SuggestedSegment, VideoReplicationStatus } from "@/services/api/video-replication";

export const MAX_VIDEO_SIZE_BYTES = 500 * 1024 * 1024;
export const MAX_VIDEO_DURATION_MS = 120_000;
export const MIN_VOICE_DURATION_MS = 5_000;
export const MAX_VOICE_DURATION_MS = 30_000;
export const MAX_VOICE_SIZE_BYTES = 10 * 1024 * 1024;
export const MAX_PRODUCT_IMAGES = 5;
export const MIN_SEGMENTS = 1;
export const MAX_SEGMENTS = 15;

export interface UploadedMediaItem {
    resourceId: string;
    name: string;
    url: string;
    sizeBytes?: number;
    durationMs?: number;
    width?: number;
    height?: number;
    paddedPreviewUrl?: string;
}

export interface SegmentDraft {
    key: string;
    segmentIndex: number;
    startSec: number;
    endSec: number;
    shotType: string;
    prompt: string;
    scriptText: string;
    productResourceId: string;
    padProductImage: boolean;
    videoModelId: string;
}

export const SHOT_TYPE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
    { value: "close_up", label: "特写" },
    { value: "medium_close", label: "近景" },
    { value: "medium", label: "中景" },
    { value: "wide", label: "全景" },
    { value: "overhead", label: "俯拍" },
    { value: "handheld", label: "手持跟拍" },
];

export function formatDurationMs(ms?: number | null): string {
    if (!ms || !Number.isFinite(ms) || ms <= 0) return "00:00";
    const totalSeconds = Math.max(0, Math.round(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatDurationSec(seconds?: number | null): string {
    if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "00:00";
    return formatDurationMs(seconds * 1000);
}

export function formatBytes(bytes?: number | null): string {
    if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
}

export function statusDisplay(status?: VideoReplicationStatus | null): { label: string; tone: "neutral" | "info" | "ok" | "warn" | "danger" } {
    switch (status) {
        case "draft":
            return { label: "草稿", tone: "neutral" };
        case "pending":
            return { label: "待调度", tone: "neutral" };
        case "queued":
            return { label: "排队中", tone: "info" };
        case "running":
            return { label: "执行中", tone: "info" };
        case "succeeded":
        case "completed":
            return { label: "已完成", tone: "ok" };
        case "failed":
            return { label: "失败", tone: "danger" };
        case "canceled":
            return { label: "已取消", tone: "warn" };
        default:
            return { label: status || "未知", tone: "neutral" };
    }
}

export function makeDefaultSegments(totalDurationMs: number, productName?: string, defaultModelId?: string, defaultProductResourceId?: string): SegmentDraft[] {
    const safeDurationMs = totalDurationMs > 0 ? Math.min(totalDurationMs, MAX_VIDEO_DURATION_MS) : 15_000;
    const count = Math.max(1, Math.min(MAX_SEGMENTS, Math.ceil(safeDurationMs / 5000)));
    const segDurSec = Math.max(1, Math.round(safeDurationMs / count / 1000));
    const productLabel = productName?.trim() || "主推商品";
    return Array.from({ length: count }, (_, idx) => {
        const startSec = idx * segDurSec;
        const endSec = idx === count - 1 ? Math.max(startSec + 1, Math.round(safeDurationMs / 1000)) : startSec + segDurSec;
        return {
            key: `seg-${idx}-${Date.now()}`,
            segmentIndex: idx,
            startSec,
            endSec,
            shotType: idx === 0 ? "medium_close" : idx === count - 1 ? "close_up" : "medium",
            prompt: `复刻第 ${idx + 1} 段镜头节奏与光影，自然展示「${productLabel}」外观与核心卖点`,
            scriptText: "",
            productResourceId: defaultProductResourceId || "",
            padProductImage: true,
            videoModelId: defaultModelId || "",
        };
    });
}

export function suggestedToDrafts(suggested: SuggestedSegment[], defaultModelId?: string, defaultProductResourceId?: string): SegmentDraft[] {
    return suggested.slice(0, MAX_SEGMENTS).map((seg, idx) => ({
        key: `seg-${idx}-${Date.now()}`,
        segmentIndex: idx,
        startSec: Math.max(0, Math.round((seg.startMs / 1000) * 10) / 10),
        endSec: Math.max(0.5, Math.round((seg.endMs / 1000) * 10) / 10),
        shotType: seg.shotType || (idx === 0 ? "medium_close" : "medium"),
        prompt: seg.prompt || `复刻第 ${idx + 1} 段镜头节奏`,
        scriptText: seg.scriptText || "",
        productResourceId: defaultProductResourceId || "",
        padProductImage: true,
        videoModelId: defaultModelId || "",
    }));
}

/** 读取本地音视频文件时长（毫秒），超时或浏览器无法解码时返回 0。 */
export function readMediaDurationMs(file: File, kind: "video" | "audio"): Promise<number> {
    return new Promise((resolve) => {
        const objectUrl = URL.createObjectURL(file);
        const el = document.createElement(kind);
        let settled = false;
        const finish = (value: number) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            el.onloadedmetadata = null;
            el.onerror = null;
            el.removeAttribute("src");
            try {
                el.load();
            } catch {
                // ignore
            }
            URL.revokeObjectURL(objectUrl);
            resolve(value);
        };
        const timer = window.setTimeout(() => finish(0), 6000);
        el.preload = "metadata";
        el.onloadedmetadata = () => {
            const sec = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
            finish(Math.round(sec * 1000));
        };
        el.onerror = () => finish(0);
        el.src = objectUrl;
    });
}

/** 在浏览器端生成与后端 PadImageToThreeToOne 一致的 3:1 纯白无损补白预览图。 */
export function buildPaddedThreeToOnePreview(imageUrl: string): Promise<string | null> {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        const timer = window.setTimeout(() => resolve(null), 5000);
        img.onload = () => {
            window.clearTimeout(timer);
            try {
                const w = img.naturalWidth;
                const h = img.naturalHeight;
                if (!w || !h) {
                    resolve(null);
                    return;
                }
                const maxSide = 720;
                const scale = Math.min(1, maxSide / Math.max(w, h));
                const drawW = Math.max(1, Math.round(w * scale));
                const drawH = Math.max(1, Math.round(h * scale));
                let targetW = drawW;
                let targetH = drawH;
                if (drawW < drawH * 3) {
                    targetW = drawH * 3;
                } else if (drawW > drawH * 3) {
                    targetH = Math.ceil(drawW / 3);
                    targetW = targetH * 3;
                }
                const canvas = document.createElement("canvas");
                canvas.width = targetW;
                canvas.height = targetH;
                const ctx = canvas.getContext("2d");
                if (!ctx) {
                    resolve(null);
                    return;
                }
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, targetW, targetH);
                ctx.drawImage(img, Math.floor((targetW - drawW) / 2), Math.floor((targetH - drawH) / 2), drawW, drawH);
                resolve(canvas.toDataURL("image/png"));
            } catch {
                resolve(null);
            }
        };
        img.onerror = () => {
            window.clearTimeout(timer);
            resolve(null);
        };
        img.src = imageUrl;
    });
}

export interface EntryScriptProject {
    id: string;
    title?: string;
    productName?: string;
    shotsJson?: string;
    scriptJson?: string;
    briefJson?: string;
}

export async function fetchEntryScriptProject(projectId: string, signal?: AbortSignal): Promise<EntryScriptProject | null> {
    if (!projectId.trim()) return null;
    try {
        const data = await http.get<EntryScriptProject>(`/shop/script/projects/${encodeURIComponent(projectId.trim())}`, { signal });
        if (!data) return null;
        const resolvedScriptJson = data.shotsJson ?? data.scriptJson;
        return resolvedScriptJson !== undefined ? { ...data, scriptJson: resolvedScriptJson } : data;
    } catch {
        return null;
    }
}
