import assert from "node:assert/strict";
import { describe, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { clampShopImageCount, resolveShopImagePreset, resolveShopSlotDefaultTab, SHOP_IMAGE_MODES, validateShopImageDraft } from "../src/pages/shop/image/shop-image-config";
import { commerceRouteLoaders } from "../src/routes/commerce-routes";
import { parseShopImageInputRefs } from "../src/services/api/shop-image";

const webRoot = resolve(import.meta.dir, "..");
const readWebFile = (relativePath: string) => readFileSync(resolve(webRoot, relativePath), "utf8");

describe("CE-036 /shop/image workbench", () => {
    test("defines all 5 commercial image modes with expected count constraints", () => {
        const modeKeys = SHOP_IMAGE_MODES.map((spec) => spec.mode);
        assert.deepEqual(modeKeys, ["chat", "three_view", "tryon", "background", "pattern"]);
        assert.equal(clampShopImageCount("three_view", 1), 3);
        assert.equal(clampShopImageCount("three_view", 4), 3);
        assert.equal(clampShopImageCount("pattern", 4), 2);
        assert.equal(clampShopImageCount("chat", 8), 4);
    });

    test("auto-selects picker default tab by slot type (model -> pose, garment -> garment)", () => {
        assert.equal(resolveShopSlotDefaultTab("model"), "pose");
        assert.equal(resolveShopSlotDefaultTab("garment"), "garment");
        assert.equal(resolveShopSlotDefaultTab("product"), "upload");
        assert.equal(resolveShopSlotDefaultTab("background"), "upload");
        assert.equal(resolveShopSlotDefaultTab("pattern_source"), "upload");
    });

    test("enforces tryon required model and garment slots and flags missing slots", () => {
        const missingBoth = validateShopImageDraft({
            mode: "tryon",
            productCount: 0,
            hasModel: false,
            garmentCount: 0,
            hasBackgroundRef: false,
            prompt: "",
            count: 1,
            hasSelectedModel: true,
        });
        assert.equal(missingBoth.valid, false);
        assert.equal(missingBoth.missingModel, true);
        assert.equal(missingBoth.missingGarment, true);

        const missingGarmentOnly = validateShopImageDraft({
            mode: "tryon",
            productCount: 0,
            hasModel: true,
            garmentCount: 0,
            hasBackgroundRef: false,
            prompt: "",
            count: 2,
            hasSelectedModel: true,
        });
        assert.equal(missingGarmentOnly.valid, false);
        assert.equal(missingGarmentOnly.missingModel, false);
        assert.equal(missingGarmentOnly.missingGarment, true);

        const ok = validateShopImageDraft({
            mode: "tryon",
            productCount: 0,
            hasModel: true,
            garmentCount: 2,
            hasBackgroundRef: false,
            prompt: "",
            count: 2,
            hasSelectedModel: true,
        });
        assert.equal(ok.valid, true);
    });

    test("validates chat, three_view, background, and pattern rules", () => {
        assert.equal(
            validateShopImageDraft({
                mode: "chat",
                productCount: 1,
                hasModel: false,
                garmentCount: 0,
                hasBackgroundRef: false,
                prompt: "",
                count: 1,
                hasSelectedModel: true,
            }).valid,
            false,
        );
        assert.equal(
            validateShopImageDraft({
                mode: "chat",
                productCount: 5,
                hasModel: false,
                garmentCount: 0,
                hasBackgroundRef: false,
                prompt: "棚拍主图",
                count: 4,
                hasSelectedModel: true,
            }).valid,
            true,
        );
        assert.equal(
            validateShopImageDraft({
                mode: "background",
                productCount: 1,
                hasModel: false,
                garmentCount: 0,
                hasBackgroundRef: false,
                prompt: "",
                count: 1,
                hasSelectedModel: true,
            }).valid,
            false,
        );
        assert.equal(
            validateShopImageDraft({
                mode: "background",
                productCount: 1,
                hasModel: false,
                garmentCount: 0,
                hasBackgroundRef: true,
                prompt: "",
                count: 1,
                hasSelectedModel: true,
            }).valid,
            true,
        );
        assert.equal(
            validateShopImageDraft({
                mode: "pattern",
                productCount: 1,
                hasModel: false,
                garmentCount: 0,
                hasBackgroundRef: false,
                prompt: "",
                count: 3,
                hasSelectedModel: true,
            }).valid,
            false,
        );
        assert.equal(
            validateShopImageDraft({
                mode: "three_view",
                productCount: 1,
                hasModel: false,
                garmentCount: 0,
                hasBackgroundRef: false,
                prompt: "",
                count: 3,
                hasSelectedModel: true,
            }).valid,
            true,
        );
    });

    test("resolves /shop home presets and parses inputResourcesJson safely", () => {
        const preset = resolveShopImagePreset("model-outfit");
        assert.ok(preset);
        assert.equal(preset.mode, "tryon");
        assert.equal(resolveShopImagePreset("unknown-preset"), null);

        const refs = parseShopImageInputRefs(
            JSON.stringify([
                { storageKey: "resource:abc", role: "model" },
                { storageKey: "resource:def", role: "garment" },
            ]),
        );
        assert.deepEqual(refs, [
            { storageKey: "resource:abc", role: "model" },
            { storageKey: "resource:def", role: "garment" },
        ]);
        assert.deepEqual(parseShopImageInputRefs("not-json"), []);
    });

    test("mounts real /shop/image loader and obeys engineering hygiene", () => {
        assert.ok(!commerceRouteLoaders["/shop/image"].toString().includes("PlaceholderPage"));
        const files = [
            "src/services/api/shop-image.ts",
            "src/pages/shop/image/index.tsx",
            "src/pages/shop/image/shop-image-config.ts",
            "src/pages/shop/image/shop-media-picker-modal.tsx",
            "src/pages/shop/image/shop-image-records-panel.tsx",
            "src/pages/shop/image/shop-image.css",
        ];
        for (const file of files) {
            const content = readWebFile(file);
            assert.equal(/meiye|美业|\bMye\b/i.test(content), false, `Unexpected brand string in ${file}`);
            assert.equal(/\bModal\.confirm\b/.test(content), false, `Forbidden Modal.confirm in ${file}`);
            assert.equal(/<Empty[\s>]/.test(content), false, `Forbidden antd Empty in ${file}`);
            assert.equal(/axios\.create/.test(content), false, `Forbidden axios.create in ${file}`);
        }
    });
});
