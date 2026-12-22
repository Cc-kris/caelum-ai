import assert from "node:assert/strict";
import { describe, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import type { CommerceFeatureFlags } from "@/lib/commerce-route-scope";

import {
    buildSamplePresetUrl,
    DEFAULT_SHOP_BRAND_NAME,
    filterOnboardingSteps,
    filterQuickActions,
    normalizeRecentShopWorksResponse,
    resolveShopBrandName,
    resolveVideoActionTarget,
    SHOP_QUICK_ACTIONS,
    shouldRedirectShopToMarketing,
    SHOWCASE_SAMPLES,
    VIDEO_THEATER_ITEMS,
} from "../src/pages/shop/home/shop-home-data";

const publicDir = resolve(import.meta.dir, "../public");

const allOff: CommerceFeatureFlags = {
    ecommerceEnabled: false,
    ecommerceVideoEnabled: false,
    videoReplicationEnabled: false,
    shopWorkflowsEnabled: false,
    shopClipEnabled: false,
    douyinHotEnabled: false,
    marketingWorkbenchEnabled: false,
};

describe("CE-034 /shop home helpers and asset integrity", () => {
    test("redirects /shop to /marketing only when marketingWorkbenchEnabled is the sole active commerce flag", () => {
        assert.equal(shouldRedirectShopToMarketing(allOff), false);
        assert.equal(shouldRedirectShopToMarketing({ ...allOff, marketingWorkbenchEnabled: true }), true);
        assert.equal(shouldRedirectShopToMarketing({ ...allOff, marketingWorkbenchEnabled: true, ecommerceEnabled: true }), false);
        assert.equal(shouldRedirectShopToMarketing({ ...allOff, ecommerceEnabled: true }), false);
        assert.equal(shouldRedirectShopToMarketing({ ...allOff, marketingWorkbenchEnabled: true, shopWorkflowsEnabled: true }), false);
    });

    test("filters quick actions strictly by enabled commerce feature flags", () => {
        assert.deepEqual(filterQuickActions(allOff), []);

        const ecommerceOnly = filterQuickActions({ ...allOff, ecommerceEnabled: true });
        assert.equal(ecommerceOnly.length, 5);
        assert.equal(
            ecommerceOnly.every((item) => item.feature === "ecommerceEnabled"),
            true,
        );

        const videoOnly = filterQuickActions({ ...allOff, videoReplicationEnabled: true, douyinHotEnabled: true });
        assert.deepEqual(
            videoOnly.map((item) => item.to),
            ["/shop/video", "/shop/hot"],
        );

        const allEnabled = filterQuickActions({
            ...allOff,
            ecommerceEnabled: true,
            ecommerceVideoEnabled: true,
            videoReplicationEnabled: true,
            shopWorkflowsEnabled: true,
            douyinHotEnabled: true,
            marketingWorkbenchEnabled: true,
        });
        assert.equal(allEnabled.length, SHOP_QUICK_ACTIONS.length);
    });

    test("builds preset URLs for /shop/image and /shop/detail and resolves video targets cleanly", () => {
        for (const sample of SHOWCASE_SAMPLES) {
            const url = buildSamplePresetUrl(sample);
            assert.equal(url, `${sample.targetPath}?preset=${encodeURIComponent(sample.preset)}`);
            assert.ok(url.startsWith("/shop/image?preset=") || url.startsWith("/shop/detail?preset="));
        }

        const firstVideo = VIDEO_THEATER_ITEMS[0];
        assert.equal(resolveVideoActionTarget(firstVideo, allOff), null);
        assert.equal(resolveVideoActionTarget(firstVideo, { ...allOff, ecommerceVideoEnabled: true })?.to, `/shop/script?preset=${firstVideo.preset}`);
        assert.equal(resolveVideoActionTarget(firstVideo, { ...allOff, videoReplicationEnabled: true })?.to, `/shop/video?preset=${firstVideo.preset}`);

        const onboarding = filterOnboardingSteps(allOff);
        assert.equal(onboarding.length, 3);
        assert.equal(
            onboarding.every((step) => step.to === "/shop/works"),
            true,
        );
    });

    test("resolves brand name from appearance store with Caelum AI fallback", () => {
        assert.equal(resolveShopBrandName(undefined), DEFAULT_SHOP_BRAND_NAME);
        assert.equal(resolveShopBrandName("   "), "Caelum AI");
        assert.equal(resolveShopBrandName("Acme Commerce"), "Acme Commerce");
    });

    test("normalizes recent works payload across shapes and caps at 6 items", () => {
        assert.deepEqual(normalizeRecentShopWorksResponse(null), []);
        assert.deepEqual(normalizeRecentShopWorksResponse({ items: "invalid" }), []);

        const many = Array.from({ length: 9 }, (_, i) => ({
            id: `w-${i + 1}`,
            title: `项目 ${i + 1}`,
            type: i % 2 === 0 ? "image" : "detail",
            thumbnailUrl: "/shop-covers/detail.webp",
            updatedAt: "2026-12-22T10:00:00Z",
        }));

        const fromArray = normalizeRecentShopWorksResponse(many);
        assert.equal(fromArray.length, 6);
        assert.equal(fromArray[0].workType, "商拍图片");
        assert.equal(fromArray[1].workType, "详情页");

        const fromItems = normalizeRecentShopWorksResponse({ items: many });
        assert.equal(fromItems.length, 6);

        const fromWorks = normalizeRecentShopWorksResponse({ works: [{ workId: "abc", name: "夏季连衣裙", thumbnailUrl: "javascript:alert(1)" }] });
        assert.equal(fromWorks.length, 1);
        assert.equal(fromWorks[0].id, "abc");
        assert.equal(fromWorks[0].title, "夏季连衣裙");
        assert.equal(fromWorks[0].thumbnailUrl, undefined);
    });

    test("references only existing local static assets under web/public", () => {
        const paths = new Set<string>();
        for (const action of SHOP_QUICK_ACTIONS) {
            if (action.cover) paths.add(action.cover);
        }
        for (const sample of SHOWCASE_SAMPLES) {
            paths.add(sample.imageUrl);
        }
        for (const video of VIDEO_THEATER_ITEMS) {
            paths.add(video.posterUrl);
        }

        for (const assetPath of paths) {
            assert.ok(assetPath.startsWith("/"), `Asset path must be local root-relative: ${assetPath}`);
            assert.equal(existsSync(resolve(publicDir, assetPath.slice(1))), true, `Missing static asset: web/public${assetPath}`);
        }
    });
});
