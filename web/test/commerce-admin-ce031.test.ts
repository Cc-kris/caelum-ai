import assert from "node:assert/strict";
import { afterEach, describe, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { patchCommerceFeatureAvailability } from "../src/services/api/auth";
import { bulkPoseLibraryItems, createPoseLibraryItem, importPoseLibrary, listAdminPoseLibrary, listPoseLibrary, syncPoseLibraryImages, type PoseLibraryKind } from "../src/services/api/pose-library";
import { http } from "../src/services/api/request";
import { commerceAdminRoutes } from "../src/routes/commerce-admin-routes";
import { defaultFeatureAvailability } from "../src/stores/use-user-store";

const webRoot = resolve(import.meta.dir, "..");
const readWebFile = (relativePath: string) => readFileSync(resolve(webRoot, relativePath), "utf8");

describe("CE-031 commerce admin features, dual library, and agent config", () => {
    const originalGet = http.get;
    const originalPost = http.post;
    const originalPatch = http.patch;

    afterEach(() => {
        http.get = originalGet;
        http.post = originalPost;
        http.patch = originalPatch;
    });

    test("pose-library API forwards optional library kind across catalog, admin list, import, create, sync, and bulk", async () => {
        const calls: Array<{ method: string; url: string; payload?: unknown }> = [];
        http.get = (async (url: string, config?: { params?: unknown }) => {
            calls.push({ method: "GET", url, payload: config?.params });
            return { poses: [], items: [], total: 0, page: 1, pageSize: 24, facets: { systems: [], categories: [], angles: [] }, stats: { total: 0, ready: 0, pending: 0, failed: 0, disabled: 0 }, sources: [], systems: [] };
        }) as typeof http.get;
        http.post = (async (url: string, body?: unknown) => {
            calls.push({ method: "POST", url, payload: body });
            return { affected: 1, processed: 0, succeeded: 0, failed: 0, item: { id: "g-1" }, source: { key: "k" }, format: "yingce-pose-library", total: 0, created: 0, updated: 0, skipped: 0, systems: [] };
        }) as typeof http.post;

        const kind: PoseLibraryKind = "garment";
        await listPoseLibrary({ library: kind, keyword: "coat" });
        await listAdminPoseLibrary({ library: kind, page: 1, pageSize: 50 });
        await syncPoseLibraryImages({ library: kind, limit: 12, retryFailed: true });
        await bulkPoseLibraryItems({ library: kind, action: "enable", sourceKey: "custom-garment", system: "外套" });
        const jsonFile = new File(["{}"], "garments.json", { type: "application/json" });
        await importPoseLibrary({ library: kind, file: jsonFile, baseUrl: "https://example.com/", systems: ["外套"] });
        const imgFile = new File(["png"], "coat.png", { type: "image/png" });
        await createPoseLibraryItem({ library: kind, file: imgFile, name: "风衣", system: "女装", category: "外套", angle: "正面", code: "G001" });

        assert.equal(calls.length, 6);
        assert.deepEqual(calls[0], { method: "GET", url: "/pose-library/poses", payload: { library: "garment", keyword: "coat" } });
        assert.deepEqual(calls[1], { method: "GET", url: "/admin/pose-library/items", payload: { library: "garment", page: 1, pageSize: 50 } });
        assert.deepEqual(calls[2], { method: "POST", url: "/admin/pose-library/sync", payload: { library: "garment", limit: 12, retryFailed: true } });
        assert.deepEqual(calls[3], { method: "POST", url: "/admin/pose-library/bulk", payload: { library: "garment", action: "enable", sourceKey: "custom-garment", system: "外套" } });
        assert.ok(calls[4].payload instanceof FormData);
        assert.equal((calls[4].payload as FormData).get("library"), "garment");
        assert.ok(calls[5].payload instanceof FormData);
        assert.equal((calls[5].payload as FormData).get("library"), "garment");
    });

    test("patchCommerceFeatureAvailability unwraps the { features } envelope from backend", async () => {
        const updated = { ...defaultFeatureAvailability, ecommerceEnabled: true, douyinHotEnabled: true };
        let capturedUrl = "";
        let capturedBody: unknown;
        http.patch = (async (url: string, body?: unknown) => {
            capturedUrl = url;
            capturedBody = body;
            return { features: updated };
        }) as typeof http.patch;

        const result = await patchCommerceFeatureAvailability({ ecommerceEnabled: true, douyinHotEnabled: true });
        assert.equal(capturedUrl, "/admin/settings/features/commerce");
        assert.deepEqual(capturedBody, { ecommerceEnabled: true, douyinHotEnabled: true });
        assert.deepEqual(result, updated);
    });

    test("commerceAdminRoutes mounts EcommerceFeaturesPage at ecommerce/features", () => {
        assert.equal(commerceAdminRoutes.length, 5);
        const featuresRoute = commerceAdminRoutes.find((route) => route.path === "ecommerce/features");
        assert.ok(featuresRoute);
        const source = readWebFile("src/routes/commerce-admin-routes.tsx");
        assert.ok(source.includes('import("@/pages/admin/ecommerce-features-page")'));
    });

    test("ecommerce-features-page manages all 9 flags via patchCommerceFeatureAvailability with queue serialization", () => {
        const source = readWebFile("src/pages/admin/ecommerce-features-page.tsx");
        const nineKeys = ["ecommerceEnabled", "ecommerceVideoEnabled", "videoReplicationEnabled", "shopWorkflowsEnabled", "shopClipEnabled", "douyinHotEnabled", "marketingWorkbenchEnabled", "imageWorkbenchEnabled", "videoWorkbenchEnabled"];
        for (const key of nineKeys) {
            assert.ok(source.includes(`key: "${key}"`), `missing flag ${key}`);
        }
        assert.ok(source.includes("patchCommerceFeatureAvailability("));
        assert.ok(source.includes("useUserStore.getState().setFeatures("));
        assert.ok(source.includes("getAdminFeatureAvailability()"));
        assert.ok(source.includes("queueRef"));
        assert.ok(source.includes("inFlightKeysRef"));
        assert.ok(!source.includes("updateAdminFeatureAvailability"));
        assert.ok(source.includes("完全解耦"));
    });

    test("ecommerce-agent-config-page surfaces search env readiness, promotion/premium channels, and logical model validation", () => {
        const source = readWebFile("src/pages/admin/ecommerce-agent-config-page.tsx");
        assert.ok(source.includes("VOLC_WEB_SEARCH_API_KEY"));
        assert.ok(source.includes("BRAVE_SEARCH_API_KEY"));
        assert.ok(source.includes("ECOMMERCE_PROMOTION_CHANNEL_ID"));
        assert.ok(source.includes("ECOMMERCE_PREMIUM_CHANNEL_ID"));
        assert.ok(source.includes("listAdminLogicalModels()"));
        assert.ok(source.includes('navigate("/admin/ecommerce/features")'));
        assert.ok(source.includes('navigate("/admin/models")'));
        assert.ok(!source.includes("features.imageWorkbenchEnabled"));
        assert.ok(!source.includes("features.videoWorkbenchEnabled"));
    });

    test("pose-library-page supports pose/garment AdminSegmented toggle and custom-garment guard", () => {
        const source = readWebFile("src/pages/admin/pose-library/pose-library-page.tsx");
        assert.ok(source.includes("<AdminSegmented<PoseLibraryKind>"));
        assert.ok(source.includes('{ value: "pose", label: "姿势库" }'));
        assert.ok(source.includes('{ value: "garment", label: "服装库" }'));
        assert.ok(source.includes('item.sourceKey !== "custom-garment"'));
        assert.ok(source.includes("listAdminPoseLibrary({ library,"));
        assert.ok(source.includes("syncPoseLibraryImages({ library: targetLibrary,"));
        assert.ok(source.includes("bulkPoseLibraryItems({ library,"));
        assert.ok(source.includes("importPoseLibrary({ library,"));
        assert.ok(source.includes("createPoseLibraryItem({ ...values, library,"));
    });

    test("CE-031 files contain no forbidden UI APIs or brand strings", () => {
        const files = [
            "src/services/api/pose-library.ts",
            "src/pages/admin/pose-library/pose-library-page.tsx",
            "src/pages/admin/ecommerce-features-page.tsx",
            "src/pages/admin/ecommerce-agent-config-page.tsx",
            "src/pages/admin/ecommerce-agent-config.css",
            "src/routes/commerce-admin-routes.tsx",
        ];
        for (const rel of files) {
            const content = readWebFile(rel);
            assert.ok(!/\bEmpty\b/.test(content), `antd Empty reference in ${rel}`);
            assert.ok(!/Modal\.confirm/.test(content), `static Modal.confirm in ${rel}`);
            assert.ok(!/meiye|美业|\bMye\b/i.test(content), `forbidden brand string in ${rel}`);
        }
    });
});
