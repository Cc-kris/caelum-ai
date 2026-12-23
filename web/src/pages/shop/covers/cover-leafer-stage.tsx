import { Box, DragEvent, Group, Image as LeaferImage, Leafer, PointerEvent, Rect, Text } from "leafer-ui";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

import type { ShopCoverSafeArea } from "@/services/api/shop-covers";

import type { CoverCanvasLayer } from "./cover-studio-types";

export interface CoverLeaferStageHandle {
    exportImage: (format: "png" | "jpeg") => Promise<Blob>;
}

export interface CoverLeaferStageProps {
    safeArea: ShopCoverSafeArea;
    backgroundColor: string;
    backgroundUrl?: string;
    showSafeArea: boolean;
    readOnly?: boolean;
    layers: CoverCanvasLayer[];
    selectedLayerId: string | null;
    onSelectLayer: (layerId: string | null) => void;
    onMoveLayer: (layerId: string, nextX: number, nextY: number) => void;
}

const MAX_STAGE_WIDTH = 460;
const MAX_STAGE_HEIGHT = 600;

function computeStageSize(width: number, height: number): { width: number; height: number; scale: number } {
    const safeW = Math.max(100, width || 750);
    const safeH = Math.max(100, height || 1000);
    const scale = Math.min(MAX_STAGE_WIDTH / safeW, MAX_STAGE_HEIGHT / safeH, 1);
    return {
        width: Math.max(160, Math.round(safeW * scale)),
        height: Math.max(160, Math.round(safeH * scale)),
        scale,
    };
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function resolveCoverFontFamily(family?: string, kind: "title" | "subtitle" | "badge" = "title"): string {
    const raw = family?.trim() || (kind === "title" ? "SourceHanSerifSC" : "LXGWWenKai");
    if (raw.includes(",")) return raw;
    const fallback = kind === "title" ? '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", serif' : '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
    return `"${raw}", ${fallback}`;
}

/**
 * 基于仓库既有 leafer-ui v2 的封面图层画布。
 * 安全区参考线独立挂载在 guideGroup 中，导出 PNG/JPEG 时临时隐藏以保证零辅助线成品。
 */
export const CoverLeaferStage = forwardRef<CoverLeaferStageHandle, CoverLeaferStageProps>(function CoverLeaferStage({ safeArea, backgroundColor, backgroundUrl, showSafeArea, readOnly = false, layers, selectedLayerId, onSelectLayer, onMoveLayer }, ref) {
    const hostRef = useRef<HTMLDivElement>(null);
    const leaferRef = useRef<Leafer | null>(null);
    const contentGroupRef = useRef<Group | null>(null);
    const guideGroupRef = useRef<Group | null>(null);
    const selectionGroupRef = useRef<Group | null>(null);
    const [fontLoadVersion, setFontLoadVersion] = useState(0);

    // 商用中文字体体积较大，下载完成后触发一次重绘，避免首帧停留在缺字或回退度量上。
    useEffect(() => {
        if (typeof document === "undefined" || !("fonts" in document)) return;
        const handleFontLoaded = () => setFontLoadVersion((v) => v + 1);
        document.fonts.addEventListener("loadingdone", handleFontLoaded);
        return () => {
            document.fonts.removeEventListener("loadingdone", handleFontLoaded);
        };
    }, []);

    const callbacksRef = useRef({ onSelectLayer, onMoveLayer, readOnly });
    callbacksRef.current = { onSelectLayer, onMoveLayer, readOnly };
    const showSafeAreaRef = useRef(showSafeArea);
    showSafeAreaRef.current = showSafeArea;

    const stageSize = computeStageSize(safeArea.width, safeArea.height);
    const stageSizeRef = useRef(stageSize);
    stageSizeRef.current = stageSize;

    // 初始化 Leafer 实例（仅挂载一次，随画布尺寸动态 resize）
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const leafer = new Leafer({
            view: host,
            width: stageSizeRef.current.width,
            height: stageSizeRef.current.height,
            pixelRatio: Math.max(2, window.devicePixelRatio || 2),
        });
        const contentGroup = new Group({ id: "cover-content-group" });
        const guideGroup = new Group({ id: "cover-guide-group", hittable: false });
        const selectionGroup = new Group({ id: "cover-selection-group", hittable: false });

        leafer.add(contentGroup);
        leafer.add(guideGroup);
        leafer.add(selectionGroup);

        leafer.on(PointerEvent.DOWN, (event: PointerEvent) => {
            if (event.target === leafer || event.target?.id === "cover-bg-rect" || event.target?.id === "cover-bg-image") {
                callbacksRef.current.onSelectLayer(null);
            }
        });

        leaferRef.current = leafer;
        contentGroupRef.current = contentGroup;
        guideGroupRef.current = guideGroup;
        selectionGroupRef.current = selectionGroup;

        return () => {
            leafer.destroy(true);
            leaferRef.current = null;
            contentGroupRef.current = null;
            guideGroupRef.current = null;
            selectionGroupRef.current = null;
        };
    }, []);

    // 同步画布像素尺寸与全部图层内容
    useEffect(() => {
        const leafer = leaferRef.current;
        const contentGroup = contentGroupRef.current;
        const guideGroup = guideGroupRef.current;
        const selectionGroup = selectionGroupRef.current;
        if (!leafer || !contentGroup || !guideGroup || !selectionGroup) return;

        const { width, height } = stageSize;
        leafer.resize({
            width,
            height,
            pixelRatio: Math.max(2, window.devicePixelRatio || 2),
        });

        contentGroup.clear();
        guideGroup.clear();
        selectionGroup.clear();

        // 1. 纯色底背景
        contentGroup.add(
            new Rect({
                id: "cover-bg-rect",
                x: 0,
                y: 0,
                width,
                height,
                fill: backgroundColor || "#ffffff",
            }),
        );

        // 2. AI 或上传的背景图
        if (backgroundUrl) {
            contentGroup.add(
                new LeaferImage({
                    id: "cover-bg-image",
                    x: 0,
                    y: 0,
                    width,
                    height,
                    url: backgroundUrl,
                    crossOrigin: "anonymous",
                }),
            );
        }

        // 3. 业务可编辑图层（图片 / 标题 / 副标题 / 角标）
        const fontScale = width / 800;
        for (const layer of layers) {
            if (!layer.visible) continue;
            const lx = Math.round(layer.x * width);
            const ly = Math.round(layer.y * height);
            const lw = Math.max(36, Math.round(layer.width * width));
            const lh = Math.max(24, Math.round(layer.height * height));

            if (layer.kind === "image") {
                if (layer.imageUrl) {
                    const imgNode = new LeaferImage({
                        id: `layer-${layer.id}`,
                        x: lx,
                        y: ly,
                        width: lw,
                        height: lh,
                        url: layer.imageUrl,
                        cornerRadius: 8,
                        draggable: !readOnly,
                        cursor: readOnly ? "default" : "move",
                        crossOrigin: "anonymous",
                    });
                    imgNode.on(PointerEvent.DOWN, () => callbacksRef.current.onSelectLayer(layer.id));
                    imgNode.on(DragEvent.END, () => {
                        if (callbacksRef.current.readOnly) return;
                        const nx = clamp((imgNode.x ?? 0) / width, -0.4, 0.95);
                        const ny = clamp((imgNode.y ?? 0) / height, -0.4, 0.95);
                        callbacksRef.current.onMoveLayer(layer.id, nx, ny);
                    });
                    contentGroup.add(imgNode);
                } else {
                    const placeholder = new Box({
                        id: `layer-${layer.id}`,
                        x: lx,
                        y: ly,
                        width: lw,
                        height: lh,
                        fill: "rgba(148, 163, 184, 0.14)",
                        stroke: "rgba(100, 116, 139, 0.45)",
                        strokeWidth: 1.5,
                        dashPattern: [6, 5],
                        cornerRadius: 12,
                        draggable: !readOnly,
                        cursor: readOnly ? "default" : "move",
                    });
                    placeholder.add(
                        new Text({
                            x: 0,
                            y: Math.max(8, lh / 2 - 12),
                            width: lw,
                            text: "商品主体图槽位（可在右侧上传）",
                            fill: "rgba(71, 85, 105, 0.85)",
                            fontSize: Math.max(11, Math.round(13 * fontScale)),
                            textAlign: "center",
                        }),
                    );
                    placeholder.on(PointerEvent.DOWN, () => callbacksRef.current.onSelectLayer(layer.id));
                    placeholder.on(DragEvent.END, () => {
                        if (callbacksRef.current.readOnly) return;
                        const nx = clamp((placeholder.x ?? 0) / width, -0.4, 0.95);
                        const ny = clamp((placeholder.y ?? 0) / height, -0.4, 0.95);
                        callbacksRef.current.onMoveLayer(layer.id, nx, ny);
                    });
                    contentGroup.add(placeholder);
                }
                if (selectedLayerId === layer.id) {
                    selectionGroup.add(
                        new Rect({
                            x: lx - 2,
                            y: ly - 2,
                            width: lw + 4,
                            height: lh + 4,
                            stroke: "#2563eb",
                            strokeWidth: 2,
                            dashPattern: [5, 3],
                            fill: "transparent",
                            cornerRadius: 8,
                        }),
                    );
                }
                continue;
            }

            if (layer.kind === "badge") {
                const badgeFontSize = Math.max(12, Math.round((layer.fontSize ?? 24) * fontScale));
                const badgeBox = new Box({
                    id: `layer-${layer.id}`,
                    x: lx,
                    y: ly,
                    width: lw,
                    height: lh,
                    fill: layer.fill || "#dc2626",
                    cornerRadius: layer.cornerRadius ?? 999,
                    draggable: !readOnly,
                    cursor: readOnly ? "default" : "move",
                });
                badgeBox.add(
                    new Text({
                        x: 0,
                        y: 0,
                        width: lw,
                        height: lh,
                        text: layer.text || "新品推荐",
                        fill: layer.color || "#ffffff",
                        fontFamily: resolveCoverFontFamily(layer.fontFamily, "badge"),
                        fontSize: badgeFontSize,
                        fontWeight: layer.fontWeight === "normal" ? "normal" : "bold",
                        textAlign: "center",
                        verticalAlign: "middle",
                    }),
                );
                badgeBox.on(PointerEvent.DOWN, () => callbacksRef.current.onSelectLayer(layer.id));
                badgeBox.on(DragEvent.END, () => {
                    if (callbacksRef.current.readOnly) return;
                    const nx = clamp((badgeBox.x ?? 0) / width, 0, 0.95);
                    const ny = clamp((badgeBox.y ?? 0) / height, 0, 0.95);
                    callbacksRef.current.onMoveLayer(layer.id, nx, ny);
                });
                contentGroup.add(badgeBox);
                if (selectedLayerId === layer.id) {
                    selectionGroup.add(
                        new Rect({
                            x: lx - 3,
                            y: ly - 3,
                            width: lw + 6,
                            height: lh + 6,
                            stroke: "#2563eb",
                            strokeWidth: 2,
                            dashPattern: [4, 3],
                            fill: "transparent",
                            cornerRadius: 12,
                        }),
                    );
                }
                continue;
            }

            // title / subtitle 文本图层
            const computedFontSize = Math.max(12, Math.round((layer.fontSize ?? (layer.kind === "title" ? 54 : 28)) * fontScale));
            const textNode = new Text({
                id: `layer-${layer.id}`,
                x: lx,
                y: ly,
                width: lw,
                text: layer.text || "",
                fill: layer.color || "#111827",
                fontFamily: resolveCoverFontFamily(layer.fontFamily, layer.kind === "title" ? "title" : "subtitle"),
                fontSize: computedFontSize,
                fontWeight: layer.fontWeight === "normal" ? "normal" : "bold",
                stroke: layer.strokeWidth && layer.strokeWidth > 0 && layer.strokeColor ? layer.strokeColor : undefined,
                strokeWidth: layer.strokeWidth && layer.strokeWidth > 0 ? Math.max(0.5, layer.strokeWidth * fontScale) : 0,
                // Leafer 默认 strokeAlign="inside" 且 fillAfterStroke=false，白色描边会盖住深色细衬线填充；
                // 改为外描边并在描边后填充，确保文字清晰高对比。
                strokeAlign: "outside",
                fillAfterStroke: true,
                textAlign: "center",
                lineHeight: { type: "percent", value: 120 },
                draggable: !readOnly,
                cursor: readOnly ? "default" : "move",
            });
            textNode.on(PointerEvent.DOWN, () => callbacksRef.current.onSelectLayer(layer.id));
            textNode.on(DragEvent.END, () => {
                if (callbacksRef.current.readOnly) return;
                const nx = clamp((textNode.x ?? 0) / width, 0, 0.95);
                const ny = clamp((textNode.y ?? 0) / height, 0, 0.95);
                callbacksRef.current.onMoveLayer(layer.id, nx, ny);
            });
            contentGroup.add(textNode);

            if (selectedLayerId === layer.id) {
                selectionGroup.add(
                    new Rect({
                        x: lx - 4,
                        y: ly - 4,
                        width: lw + 8,
                        height: Math.max(lh, computedFontSize * 1.45) + 8,
                        stroke: "#2563eb",
                        strokeWidth: 1.5,
                        dashPattern: [5, 3],
                        fill: "transparent",
                        cornerRadius: 6,
                    }),
                );
            }
        }

        // 4. 平台安全区辅助线（独立 guideGroup，导出时隐藏）
        const insetTop = Math.round(safeArea.topInset * height);
        const insetBottom = Math.round(safeArea.bottomInset * height);
        const insetLeft = Math.round(safeArea.leftInset * width);
        const insetRight = Math.round(safeArea.rightInset * width);
        const safeW = Math.max(10, width - insetLeft - insetRight);
        const safeH = Math.max(10, height - insetTop - insetBottom);

        const maskColor = "rgba(239, 68, 68, 0.14)";
        guideGroup.add(new Rect({ x: 0, y: 0, width, height: insetTop, fill: maskColor }));
        guideGroup.add(new Rect({ x: 0, y: height - insetBottom, width, height: insetBottom, fill: maskColor }));
        guideGroup.add(new Rect({ x: 0, y: insetTop, width: insetLeft, height: safeH, fill: maskColor }));
        guideGroup.add(new Rect({ x: width - insetRight, y: insetTop, width: insetRight, height: safeH, fill: maskColor }));
        guideGroup.add(
            new Rect({
                x: insetLeft,
                y: insetTop,
                width: safeW,
                height: safeH,
                fill: "transparent",
                stroke: "rgba(239, 68, 68, 0.85)",
                strokeWidth: 1.5,
                dashPattern: [6, 4],
            }),
        );
        guideGroup.add(
            new Text({
                x: insetLeft + 6,
                y: insetTop >= 20 ? insetTop - 18 : Math.max(4, insetTop + 4),
                text: `${safeArea.label} 安全区（导出自动隐藏）`,
                fill: "#dc2626",
                fontSize: 11,
                fontWeight: "bold",
            }),
        );

        guideGroup.visible = showSafeArea;
        selectionGroup.visible = Boolean(selectedLayerId);
    }, [stageSize, safeArea, backgroundColor, backgroundUrl, showSafeArea, readOnly, layers, selectedLayerId, fontLoadVersion]);

    useImperativeHandle(
        ref,
        () => ({
            async exportImage(format: "png" | "jpeg"): Promise<Blob> {
                const leafer = leaferRef.current;
                const guideGroup = guideGroupRef.current;
                const selectionGroup = selectionGroupRef.current;
                if (!leafer) {
                    throw new Error("画布尚未就绪，请稍后重试");
                }
                const prevGuideVisible = guideGroup?.visible ?? showSafeAreaRef.current;
                const prevSelectionVisible = selectionGroup?.visible ?? false;
                if (guideGroup) guideGroup.visible = false;
                if (selectionGroup) selectionGroup.visible = false;
                try {
                    const pixelRatio = Math.max(1, safeArea.width / stageSizeRef.current.width);
                    const result = await leafer.export(format, {
                        blob: true,
                        quality: format === "jpeg" ? 0.92 : 1,
                        pixelRatio,
                    });
                    if (result.data instanceof Blob) {
                        return result.data;
                    }
                    if (typeof result.data === "string") {
                        const res = await fetch(result.data);
                        return await res.blob();
                    }
                    throw new Error("导出图像数据为空");
                } finally {
                    if (guideGroup) guideGroup.visible = prevGuideVisible;
                    if (selectionGroup) selectionGroup.visible = prevSelectionVisible;
                }
            },
        }),
        [safeArea.width],
    );

    return (
        <div
            className="shop-covers-stage-frame"
            style={{
                width: stageSize.width,
                height: stageSize.height,
            }}
        >
            <div ref={hostRef} className="shop-covers-stage-host" style={{ width: stageSize.width, height: stageSize.height }} />
        </div>
    );
});
