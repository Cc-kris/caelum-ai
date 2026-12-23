import assert from "node:assert/strict";
import { describe, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { computeCoverCropRect, renderCoverToCanvas, resolveCoverFontFamily, wrapCoverTextLines, type CoverCanvas2DContext } from "../src/pages/shop/covers/cover-export";
import { FALLBACK_SAFE_AREAS, createDefaultCoverLayers, getSafeAreaBounds, reflowLayersToSafeArea, type CoverCanvasLayer } from "../src/pages/shop/covers/cover-studio-types";

function assertLayersInsideSafeArea(layers: CoverCanvasLayer[], safeArea: (typeof FALLBACK_SAFE_AREAS)[number]) {
    const bounds = getSafeAreaBounds(safeArea);
    const eps = 1e-6;
    for (const layer of layers) {
        assert.ok(layer.x >= bounds.left - eps, `${safeArea.id}/${layer.id} x=${layer.x} < left=${bounds.left}`);
        assert.ok(layer.x + layer.width <= bounds.right + eps, `${safeArea.id}/${layer.id} right=${layer.x + layer.width} > ${bounds.right}`);
        assert.ok(layer.y >= bounds.top - eps, `${safeArea.id}/${layer.id} y=${layer.y} < top=${bounds.top}`);
        assert.ok(layer.y + layer.height <= bounds.bottom + eps, `${safeArea.id}/${layer.id} bottom=${layer.y + layer.height} > ${bounds.bottom}`);
    }
}

function assertNoVerticalOverlap(layers: CoverCanvasLayer[], label: string) {
    const sorted = [...layers].sort((a, b) => a.y - b.y);
    const eps = 1e-6;
    for (let i = 0; i < sorted.length - 1; i += 1) {
        const current = sorted[i];
        const next = sorted[i + 1];
        assert.ok(current.y + current.height <= next.y + eps, `${label}: ${current.id} [${current.y}, ${current.y + current.height}] overlaps ${next.id} [${next.y}, ${next.y + next.height}]`);
    }
}

function createRecordingCanvasContext() {
    const calls: Array<{ op: string; args: unknown[]; state: { fillStyle: string; strokeStyle: string; lineWidth: number; font: string; textAlign: string; textBaseline: string } }> = [];
    const state = {
        fillStyle: "#000000",
        strokeStyle: "#000000",
        lineWidth: 1,
        lineJoin: "miter" as CanvasLineJoin,
        miterLimit: 10,
        font: "16px sans-serif",
        textAlign: "left" as CanvasTextAlign,
        textBaseline: "alphabetic" as CanvasTextBaseline,
        letterSpacing: "0px",
    };
    const snapshot = () => ({
        fillStyle: String(state.fillStyle),
        strokeStyle: String(state.strokeStyle),
        lineWidth: state.lineWidth,
        font: state.font,
        textAlign: state.textAlign,
        textBaseline: state.textBaseline,
    });
    const record =
        (op: string) =>
        (...args: unknown[]) => {
            calls.push({ op, args, state: snapshot() });
        };

    const ctx: CoverCanvas2DContext = {
        get fillStyle() {
            return state.fillStyle;
        },
        set fillStyle(val) {
            state.fillStyle = String(val);
        },
        get strokeStyle() {
            return state.strokeStyle;
        },
        set strokeStyle(val) {
            state.strokeStyle = String(val);
        },
        get lineWidth() {
            return state.lineWidth;
        },
        set lineWidth(val) {
            state.lineWidth = val;
        },
        get lineJoin() {
            return state.lineJoin;
        },
        set lineJoin(val) {
            state.lineJoin = val;
        },
        get miterLimit() {
            return state.miterLimit;
        },
        set miterLimit(val) {
            state.miterLimit = val;
        },
        get font() {
            return state.font;
        },
        set font(val) {
            state.font = val;
        },
        get textAlign() {
            return state.textAlign;
        },
        set textAlign(val) {
            state.textAlign = val;
        },
        get textBaseline() {
            return state.textBaseline;
        },
        set textBaseline(val) {
            state.textBaseline = val;
        },
        get letterSpacing() {
            return state.letterSpacing;
        },
        set letterSpacing(val) {
            state.letterSpacing = val || "0px";
        },
        save: record("save"),
        restore: record("restore"),
        fillRect: record("fillRect"),
        beginPath: record("beginPath"),
        moveTo: record("moveTo"),
        lineTo: record("lineTo"),
        quadraticCurveTo: record("quadraticCurveTo"),
        closePath: record("closePath"),
        clip: record("clip"),
        fill: record("fill"),
        drawImage: record("drawImage"),
        measureText: (text: string) => ({ width: Array.from(text).length * 24 }) as TextMetrics,
        strokeText: record("strokeText"),
        fillText: record("fillText"),
    };

    return { ctx, calls };
}

describe("UI-FIX-1 Round 2: Shop cover studio safe-area layout & offscreen export", () => {
    test("default layers stay strictly inside safe area with zero vertical overlap for every built-in ratio", () => {
        for (const safeArea of FALLBACK_SAFE_AREAS) {
            const layers = createDefaultCoverLayers(safeArea);
            assert.equal(layers.length, 4, `${safeArea.id} should include hero/title/subtitle/badge`);
            assertLayersInsideSafeArea(layers, safeArea);
            assertNoVerticalOverlap(layers, safeArea.id);
        }
    });

    test("switching platform safe area reflows default layout cleanly while preserving user content", () => {
        const douyin3x4 = FALLBACK_SAFE_AREAS.find((item) => item.id === "douyin-3x4");
        const douyin9x16 = FALLBACK_SAFE_AREAS.find((item) => item.id === "douyin-9x16");
        assert.ok(douyin3x4 && douyin9x16);

        const initial = createDefaultCoverLayers(douyin3x4).map((layer) => (layer.id === "title" ? { ...layer, text: "自定义标题" } : layer));
        const reflowed = reflowLayersToSafeArea(initial, douyin9x16, true);
        assert.equal(reflowed.find((layer) => layer.id === "title")?.text, "自定义标题");
        assertLayersInsideSafeArea(reflowed, douyin9x16);
        assertNoVerticalOverlap(reflowed, "reflowed-douyin-9x16");
    });

    test("switching platform safe area clamps custom-positioned layers into the new safe bounds", () => {
        const douyin9x16 = FALLBACK_SAFE_AREAS.find((item) => item.id === "douyin-9x16");
        assert.ok(douyin9x16);

        const custom: CoverCanvasLayer[] = [
            {
                id: "custom-title",
                kind: "title",
                label: "越界标题",
                visible: true,
                x: 0.01,
                y: 0.02,
                width: 0.96,
                height: 0.1,
                text: "越界测试",
            },
            {
                id: "custom-badge",
                kind: "badge",
                label: "越界角标",
                visible: true,
                x: 0.72,
                y: 0.85,
                width: 0.25,
                height: 0.06,
                text: "热卖",
            },
        ];

        const clamped = reflowLayersToSafeArea(custom, douyin9x16, false);
        assertLayersInsideSafeArea(clamped, douyin9x16);
    });

    test("computes centered cover crop rectangles and wraps CJK text lines deterministically", () => {
        assert.deepEqual(computeCoverCropRect(1600, 800, 800, 800), { sx: 400, sy: 0, sw: 800, sh: 800 });
        assert.deepEqual(computeCoverCropRect(800, 1600, 800, 800), { sx: 0, sy: 400, sw: 800, sh: 800 });
        assert.deepEqual(computeCoverCropRect(750, 1000, 750, 1000), { sx: 0, sy: 0, sw: 750, sh: 1000 });

        const lines = wrapCoverTextLines("一二三四五六\n七八", 100, (value) => Array.from(value).length * 25);
        assert.deepEqual(lines, ["一二三四", "五六", "七八"]);

        assert.ok(resolveCoverFontFamily("SourceHanSerifSC", "title").includes("serif"));
        assert.equal(resolveCoverFontFamily("Arial, sans-serif", "badge"), "Arial, sans-serif");
    });

    test("renders background, cover-cropped images, badge pill, and stroked text without safe-area guides", () => {
        const douyin3x4 = FALLBACK_SAFE_AREAS[0];
        const layers: CoverCanvasLayer[] = createDefaultCoverLayers(douyin3x4).map((layer) => {
            if (layer.id === "hero") return { ...layer, imageUrl: "https://example.com/hero.png" };
            if (layer.id === "subtitle") return { ...layer, visible: false, text: "不应渲染的隐藏副标题" };
            return layer;
        });

        const fakeBg = { naturalWidth: 1600, naturalHeight: 1000 } as unknown as HTMLImageElement;
        const fakeHero = { naturalWidth: 800, naturalHeight: 1200 } as unknown as HTMLImageElement;
        const { ctx, calls } = createRecordingCanvasContext();

        renderCoverToCanvas(ctx, {
            safeArea: douyin3x4,
            backgroundColor: "#f5f0e8",
            backgroundUrl: "https://example.com/bg.png",
            width: douyin3x4.width,
            height: douyin3x4.height,
            backgroundImage: fakeBg,
            layers,
            layerImages: new Map([["hero", fakeHero]]),
        });

        // Solid background fill matches target size
        assert.deepEqual(calls.find((call) => call.op === "fillRect")?.args, [0, 0, douyin3x4.width, douyin3x4.height]);
        // Two cover-cropped drawImage calls (background + hero)
        const drawImages = calls.filter((call) => call.op === "drawImage");
        assert.equal(drawImages.length, 2);
        // Title draws strokeText immediately before fillText with 2x line width for outside-stroke effect
        const titleStrokeIdx = calls.findIndex((call) => call.op === "strokeText");
        const titleFillIdx = calls.findIndex((call, idx) => idx > titleStrokeIdx && call.op === "fillText");
        assert.ok(titleStrokeIdx >= 0 && titleFillIdx === titleStrokeIdx + 1);
        assert.ok(calls[titleStrokeIdx].state.lineWidth > 0);
        // Hidden subtitle & safe-area labels are never rendered
        const renderedTexts = calls.filter((call) => call.op === "fillText" || call.op === "strokeText").map((call) => String(call.args[0]));
        assert.equal(renderedTexts.includes("不应渲染的隐藏副标题"), false);
        assert.equal(
            renderedTexts.some((text) => text.includes("安全区")),
            false,
        );
        // Badge text rendered
        assert.ok(renderedTexts.includes("新品推荐"));
    });

    test("cover-leafer-stage removes leafer.export, fillAfterStroke, and uses lineHeight value 1.2", () => {
        const source = readFileSync(resolve(import.meta.dir, "../src/pages/shop/covers/cover-leafer-stage.tsx"), "utf8");
        assert.equal(source.includes("leafer.export("), false);
        assert.equal(source.includes("fillAfterStroke:"), false);
        assert.match(source, /lineHeight:\s*\{\s*type:\s*"percent",\s*value:\s*1\.2\s*\}/);
        assert.match(source, /strokeAlign:\s*"outside"/);
        assert.match(source, /exportCoverToBlob\(/);
    });
});
