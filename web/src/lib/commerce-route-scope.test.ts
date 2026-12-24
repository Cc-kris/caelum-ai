import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { FeatureAvailability } from "@/stores/use-user-store";

import { hasAnyCommerceFeature, hasOnlyMarketingFeature, isCommerceCanvasEditorPath, isCommerceNonCanvasPath, isCommercePath, modeFromPath, type CommerceFeatureFlags } from "./commerce-route-scope";
import { isCanvasEditorPath, isSpatialWorkbenchPath } from "./workspace-routes";

describe("workspace-routes and commerce-route-scope", () => {
    it("identifies canvas editor paths including /shop/canvas/:id and /teams/:id/canvas/:cid", () => {
        assert.equal(isCanvasEditorPath("/canvas/c1"), true);
        assert.equal(isCanvasEditorPath("/canvas/c1/"), true);
        assert.equal(isCanvasEditorPath("/canvas/c1/history"), true);
        assert.equal(isCanvasEditorPath("/teams/t1/canvas/c1"), true);
        assert.equal(isCanvasEditorPath("/teams/t1/canvas/c1/"), true);
        assert.equal(isCanvasEditorPath("/shop/canvas/abc"), true);
        assert.equal(isCanvasEditorPath("/shop/canvas/abc/"), true);
        assert.equal(isCanvasEditorPath("/shop/canvas/abc/edit"), true);

        assert.equal(isSpatialWorkbenchPath("/canvas/c1"), false);
        assert.equal(isSpatialWorkbenchPath("/teams/t1/canvas/c1"), false);
        assert.equal(isSpatialWorkbenchPath("/shop/canvas/abc"), false);
        assert.equal(isSpatialWorkbenchPath("/shop/canvas/abc/"), false);
        assert.equal(isSpatialWorkbenchPath("/admin"), false);
        assert.equal(isSpatialWorkbenchPath("/admin/users"), false);
        assert.equal(isSpatialWorkbenchPath("/shop"), true);
        assert.equal(isSpatialWorkbenchPath("/shop/workflows"), true);
        assert.equal(isSpatialWorkbenchPath("/marketing/overview"), true);
    });

    it("distinguishes commerce non-canvas vs commerce canvas editor paths", () => {
        for (const path of ["/shop", "/shop/", "/shop/workflows", "/shop/canvas", "/shop/canvas/", "/ecommerce", "/marketing", "/marketing/", "/marketing/content", "/toolbox/video", "/toolbox/video/"]) {
            assert.equal(isCommercePath(path), true);
            assert.equal(isCommerceCanvasEditorPath(path), false);
            assert.equal(isCommerceNonCanvasPath(path), true);
            assert.equal(modeFromPath(path), "commerce");
        }

        for (const path of ["/shop/canvas/abc", "/shop/canvas/abc/", "/shop/canvas/abc/nodes"]) {
            assert.equal(isCommercePath(path), true);
            assert.equal(isCommerceCanvasEditorPath(path), true);
            assert.equal(isCommerceNonCanvasPath(path), false);
            assert.equal(modeFromPath(path), "commerce");
        }

        for (const path of ["/", "/create", "/canvas", "/canvas/c1", "/teams/t1/canvas/c1", "/admin"]) {
            assert.equal(isCommercePath(path), false);
            assert.equal(isCommerceCanvasEditorPath(path), false);
            assert.equal(isCommerceNonCanvasPath(path), false);
            assert.equal(modeFromPath(path), "studio");
        }
    });

    it("does not misclassify /shopping or /canvas list", () => {
        for (const path of ["/shopping", "/shoppings", "/shop-other", "/marketing-other", "/ecommerce-other", "/toolbox/video-other", "/toolbox/image"]) {
            assert.equal(isCommercePath(path), false);
            assert.equal(isCommerceCanvasEditorPath(path), false);
            assert.equal(isCommerceNonCanvasPath(path), false);
            assert.equal(modeFromPath(path), "studio");
        }

        for (const path of ["/canvas", "/canvas/", "/teams/t1/canvas", "/teams/t1/canvas/", "/shop/canvas", "/shop/canvas/"]) {
            assert.equal(isCanvasEditorPath(path), false);
            assert.equal(isSpatialWorkbenchPath(path), true);
        }
    });

    it("computes hasAnyCommerceFeature and hasOnlyMarketingFeature across flag combinations", () => {
        const partialStoreFlags: Partial<FeatureAvailability> = { ecommerceEnabled: true };
        assert.equal(hasAnyCommerceFeature(partialStoreFlags), true);
        assert.equal(hasOnlyMarketingFeature(partialStoreFlags), false);

        const empty: CommerceFeatureFlags = {};
        assert.equal(hasAnyCommerceFeature(empty), false);
        assert.equal(hasOnlyMarketingFeature(empty), false);

        const allFalse: CommerceFeatureFlags = {
            ecommerceEnabled: false,
            ecommerceVideoEnabled: false,
            videoReplicationEnabled: false,
            shopWorkflowsEnabled: false,
            shopClipEnabled: false,
            douyinHotEnabled: false,
            marketingWorkbenchEnabled: false,
        };
        assert.equal(hasAnyCommerceFeature(allFalse), false);
        assert.equal(hasOnlyMarketingFeature(allFalse), false);

        const marketingOnly: CommerceFeatureFlags = {
            ...allFalse,
            marketingWorkbenchEnabled: true,
        };
        assert.equal(hasAnyCommerceFeature(marketingOnly), true);
        assert.equal(hasOnlyMarketingFeature(marketingOnly), true);

        const nonMarketingKeys: Array<keyof CommerceFeatureFlags> = ["ecommerceEnabled", "ecommerceVideoEnabled", "videoReplicationEnabled", "shopWorkflowsEnabled", "shopClipEnabled", "douyinHotEnabled"];

        for (const key of nonMarketingKeys) {
            const singleFlag: CommerceFeatureFlags = { ...allFalse, [key]: true };
            assert.equal(hasAnyCommerceFeature(singleFlag), true);
            assert.equal(hasOnlyMarketingFeature(singleFlag), false);

            const withMarketing: CommerceFeatureFlags = { ...singleFlag, marketingWorkbenchEnabled: true };
            assert.equal(hasAnyCommerceFeature(withMarketing), true);
            assert.equal(hasOnlyMarketingFeature(withMarketing), false);
        }
    });
});
