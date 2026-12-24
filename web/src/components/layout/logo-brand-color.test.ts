import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { contrastRatio, extractLogoBrandColor, extractLogoBrandColorFromPixels, relativeLuminance, rgbToHsl } from "./logo-brand-color";

function solidPixels(r: number, g: number, b: number, a = 255, count = 64): Uint8ClampedArray {
    const buffer = new Uint8ClampedArray(count * 4);
    for (let i = 0; i < count; i += 1) {
        const offset = i * 4;
        buffer[offset] = r;
        buffer[offset + 1] = g;
        buffer[offset + 2] = b;
        buffer[offset + 3] = a;
    }
    return buffer;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
    const cleaned = hex.replace(/^#/, "");
    return {
        r: Number.parseInt(cleaned.slice(0, 2), 16),
        g: Number.parseInt(cleaned.slice(2, 4), 16),
        b: Number.parseInt(cleaned.slice(4, 6), 16),
    };
}

describe("logo-brand-color", () => {
    it("extracts dominant blue and cyan brand colors with WCAG-safe contrast", () => {
        const blueLight = extractLogoBrandColorFromPixels(solidPixels(37, 99, 235), 8, 8, "light");
        assert.ok(blueLight);
        const blueLightHsl = rgbToHsl(...(Object.values(hexToRgb(blueLight.brand)) as [number, number, number]));
        assert.ok(blueLightHsl.h >= 200 && blueLightHsl.h <= 240, `expected blue hue, got ${blueLightHsl.h}`);
        const blueFgLum = relativeLuminance(...(Object.values(hexToRgb(blueLight.fg)) as [number, number, number]));
        assert.ok(contrastRatio(blueFgLum, relativeLuminance(248, 250, 252)) >= 4.5, "expected light-mode contrast >= 4.5");

        const tealDark = extractLogoBrandColorFromPixels(solidPixels(8, 127, 118), 8, 8, "dark");
        assert.ok(tealDark);
        const tealDarkHsl = rgbToHsl(...(Object.values(hexToRgb(tealDark.brand)) as [number, number, number]));
        assert.ok(tealDarkHsl.h >= 155 && tealDarkHsl.h <= 195, `expected teal hue, got ${tealDarkHsl.h}`);
        const tealDarkFgLum = relativeLuminance(...(Object.values(hexToRgb(tealDark.fg)) as [number, number, number]));
        assert.ok(contrastRatio(tealDarkFgLum, relativeLuminance(18, 18, 21)) >= 4.5, "expected dark-mode contrast >= 4.5");
    });

    it("ignores white, black, gray, and transparent background pixels to find accent color", () => {
        const mixed = new Uint8ClampedArray(100 * 4);
        for (let i = 0; i < 60; i += 1) {
            const o = i * 4;
            mixed[o] = 250;
            mixed[o + 1] = 250;
            mixed[o + 2] = 250;
            mixed[o + 3] = 255;
        }
        for (let i = 60; i < 80; i += 1) {
            const o = i * 4;
            mixed[o] = 20;
            mixed[o + 1] = 20;
            mixed[o + 2] = 20;
            mixed[o + 3] = 255;
        }
        for (let i = 80; i < 90; i += 1) {
            const o = i * 4;
            mixed[o] = 128;
            mixed[o + 1] = 128;
            mixed[o + 2] = 128;
            mixed[o + 3] = 255;
        }
        for (let i = 90; i < 100; i += 1) {
            const o = i * 4;
            mixed[o] = 14;
            mixed[o + 1] = 165;
            mixed[o + 2] = 160;
            mixed[o + 3] = 255;
        }

        const result = extractLogoBrandColorFromPixels(mixed, 10, 10, "light");
        assert.ok(result);
        const hsl = rgbToHsl(...(Object.values(hexToRgb(result.brand)) as [number, number, number]));
        assert.ok(hsl.h >= 155 && hsl.h <= 195);
    });

    it("returns null for monochrome, grayscale, or fully transparent inputs", () => {
        assert.equal(extractLogoBrandColorFromPixels(solidPixels(255, 255, 255), 8, 8, "light"), null);
        assert.equal(extractLogoBrandColorFromPixels(solidPixels(10, 10, 12), 8, 8, "dark"), null);
        assert.equal(extractLogoBrandColorFromPixels(solidPixels(120, 120, 126), 8, 8, "light"), null);
        assert.equal(extractLogoBrandColorFromPixels(solidPixels(37, 99, 235, 0), 8, 8, "light"), null);
    });

    it("returns null safely for built-in logo or when HTMLCanvasElement is unavailable", async () => {
        assert.equal(await extractLogoBrandColor("/logo.svg", "light"), null);
        assert.equal(await extractLogoBrandColor("", "dark"), null);
        const prevCanvas = globalThis.HTMLCanvasElement;
        try {
            Object.defineProperty(globalThis, "HTMLCanvasElement", { configurable: true, writable: true, value: undefined });
            assert.equal(await extractLogoBrandColor("https://example.com/custom-logo.png", "light"), null);
        } finally {
            Object.defineProperty(globalThis, "HTMLCanvasElement", { configurable: true, writable: true, value: prevCanvas });
        }
    });
});
