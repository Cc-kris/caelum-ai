import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { unzipSync } from "fflate";

import { clampPsdDimensions, exportDetailScreensAsPsdZip, PSD_MAX_HEIGHT, PSD_MAX_WIDTH, type DetailPsdScreenInput, type LoadedPsdPixels } from "./psd-exporter";

function createSolidPixels(width: number, height: number, r: number, g: number, b: number): LoadedPsdPixels {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
    }
    return { width, height, data };
}

function readPsdHeader(bytes: Uint8Array): { magic: string; height: number; width: number } {
    const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const height = view.getUint32(14, false);
    const width = view.getUint32(18, false);
    return { magic, height, width };
}

describe("CE-037 detail PSD exporter", () => {
    test("exports 15 screens into a valid ZIP containing 15 files with 8BPS PSD magic", async () => {
        const titles = ["首屏", "痛点", "卖点1", "材质", "场景", "卖点2", "对比", "多场景", "参数", "信任", "开箱", "问答", "搭配", "理念", "保障"];
        const screens: DetailPsdScreenInput[] = titles.map((title, idx) => ({
            index: idx + 1,
            title,
            headline: `第 ${idx + 1} 屏：${title}`,
            imageUrl: `blob:mock-screen-${idx + 1}`,
            width: 80,
            height: 120,
        }));

        const blob = await exportDetailScreensAsPsdZip(screens, {
            loadScreenPixels: async (_screen, w, h) => createSolidPixels(w, h, 40, 120, 210),
        });
        assert.equal(blob.type, "application/zip");
        const zipBytes = new Uint8Array(await blob.arrayBuffer());
        const entries = unzipSync(zipBytes);
        const names = Object.keys(entries).sort();

        assert.equal(names.length, 15);
        assert.equal(names[0], "01_首屏.psd");
        assert.equal(names[14], "15_保障.psd");

        for (const name of names) {
            const header = readPsdHeader(entries[name]);
            assert.equal(header.magic, "8BPS", `Expected PSD magic 8BPS for ${name}`);
            assert.equal(header.width, 80);
            assert.equal(header.height, 120);
        }
    });

    test("clamps oversized dimensions proportionally to <= 2000x4000", async () => {
        assert.deepEqual(clampPsdDimensions(3000, 6000), { width: 2000, height: 4000 });
        assert.deepEqual(clampPsdDimensions(4000, 2000), { width: 2000, height: 1000 });
        assert.deepEqual(clampPsdDimensions(1500, 6000), { width: 1000, height: 4000 });
        assert.deepEqual(clampPsdDimensions(750, 1000), { width: 750, height: 1000 });

        const requested: Array<{ width: number; height: number }> = [];
        const oversizedScreens: DetailPsdScreenInput[] = [{ index: 1, title: "超大图", headline: "缩放校验", imageUrl: "blob:oversized", width: 3000, height: 6000 }];
        // 使用较小测试像素验证 clamp 逻辑确实被传给像素读取器，避免单测分配 32MB RGBA 缓冲
        const blob = await exportDetailScreensAsPsdZip(oversizedScreens, {
            loadScreenPixels: async (_screen, targetWidth, targetHeight) => {
                requested.push({ width: targetWidth, height: targetHeight });
                assert.ok(targetWidth <= PSD_MAX_WIDTH);
                assert.ok(targetHeight <= PSD_MAX_HEIGHT);
                assert.equal(targetWidth, 2000);
                assert.equal(targetHeight, 4000);
                return createSolidPixels(100, 200, 25, 25, 25);
            },
        });
        assert.deepEqual(requested, [{ width: 2000, height: 4000 }]);

        const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()));
        const header = readPsdHeader(entries["01_超大图.psd"]);
        assert.equal(header.magic, "8BPS");
        assert.ok(header.width <= PSD_MAX_WIDTH);
        assert.ok(header.height <= PSD_MAX_HEIGHT);
    });

    test("supports optional first-5-screens merged preview PSD within 2000x4000", async () => {
        const screens: DetailPsdScreenInput[] = Array.from({ length: 6 }, (_, idx) => ({
            index: idx + 1,
            title: `屏${idx + 1}`,
            headline: `标题${idx + 1}`,
            imageUrl: `blob:preview-${idx + 1}`,
            width: 120,
            height: 200,
        }));
        const blob = await exportDetailScreensAsPsdZip(screens, {
            mergedPreview: true,
            loadScreenPixels: async (_screen, w, h) => createSolidPixels(w, h, 80, 90, 100),
        });
        const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()));
        assert.ok("00_前5屏合并预览.psd" in entries);
        assert.equal(Object.keys(entries).length, 7);
        const previewHeader = readPsdHeader(entries["00_前5屏合并预览.psd"]);
        assert.equal(previewHeader.magic, "8BPS");
        assert.ok(previewHeader.width <= PSD_MAX_WIDTH);
        assert.ok(previewHeader.height <= PSD_MAX_HEIGHT);
    });
});
