import assert from "node:assert/strict";
import { describe, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { matchRoutes } from "react-router";

import { buildCommandPaletteEntries } from "../src/components/layout/workspace-command-palette";
import type { CommerceFeatureFlags } from "../src/lib/commerce-route-scope";
import { workspacePageTitleDefault, workspacePageTitleKey } from "../src/lib/workspace-page-title";
import { commerceAdminRoutes } from "../src/routes/commerce-admin-routes";
import { commerceRouteLoaders, commerceRoutes, preloadShopPage } from "../src/routes/commerce-routes";

const webRoot = resolve(import.meta.dir, "..");
const readWebFile = (relativePath: string) => readFileSync(resolve(webRoot, relativePath), "utf8");

const identityTranslate = (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key;

describe("CE-008 commerce route skeleton and shell integration", () => {
    test("registers exactly 13 frontend commerce routes matching all target paths without 404", () => {
        assert.equal(commerceRoutes.length, 13);

        const routeTree = [...commerceRoutes, { path: "*", element: null }];

        const testPaths = ["/shop", "/shop/image", "/shop/detail", "/shop/batch", "/shop/covers", "/shop/video", "/shop/script", "/shop/hot", "/shop/canvas", "/shop/canvas/demo-canvas-123", "/shop/works", "/marketing", "/marketing/schedule"];

        for (const pathname of testPaths) {
            const matched = matchRoutes(routeTree, pathname);
            assert.ok(matched && matched.length > 0, `Expected route match for ${pathname}`);
            assert.notEqual(matched[0].route.path, "*", `Expected ${pathname} not to fall through to 404`);
        }

        const canvasDetailMatch = matchRoutes(routeTree, "/shop/canvas/demo-canvas-123");
        assert.equal(canvasDetailMatch?.[0].route.path, "/shop/canvas/:id");
        assert.equal(canvasDetailMatch?.[0].params.id, "demo-canvas-123");

        const marketingTabMatch = matchRoutes(routeTree, "/marketing/analytics");
        assert.equal(marketingTabMatch?.[0].route.path, "/marketing/:tab");
        assert.equal(marketingTabMatch?.[0].params.tab, "analytics");
    });

    test("registers exactly 5 admin commerce routes matching all CE-009 admin paths", () => {
        assert.equal(commerceAdminRoutes.length, 5);

        const adminRouteTree = [
            {
                path: "/admin",
                children: [...commerceAdminRoutes, { path: "*", element: null }],
            },
        ];

        const adminPaths = [
            "/admin/ecommerce/workflows",
            "/admin/ecommerce/douyin",
            "/admin/ecommerce/features",
            "/admin/video-agent/overview",
            "/admin/video-agent/features",
            "/admin/video-agent/analysis-voice",
            "/admin/video-agent/video-models",
            "/admin/video-agent/knowledge",
            "/admin/video-agent/tasks",
            "/admin/marketing-workbench",
        ];

        for (const pathname of adminPaths) {
            const matched = matchRoutes(adminRouteTree, pathname);
            assert.ok(matched && matched.length === 2, `Expected admin match for ${pathname}`);
            assert.notEqual(matched[1].route.path, "*", `Expected ${pathname} not to fall through to 404`);
        }

        const sectionMatch = matchRoutes(adminRouteTree, "/admin/video-agent/analysis-voice");
        assert.equal(sectionMatch?.[1].route.path, "video-agent/:section");
        assert.equal(sectionMatch?.[1].params.section, "analysis-voice");
    });

    test("exposes all 11 commerceRouteLoaders and safe preloadShopPage", () => {
        const expectedKeys = ["/shop", "/shop/image", "/shop/detail", "/shop/batch", "/shop/covers", "/shop/video", "/shop/script", "/shop/hot", "/shop/canvas", "/shop/works", "/marketing"];
        assert.deepEqual(Object.keys(commerceRouteLoaders), expectedKeys);

        for (const path of [...expectedKeys, "/marketing/publish", "/shop/canvas/abc", "/unknown/path"]) {
            assert.doesNotThrow(() => preloadShopPage(path));
        }
    });

    test("maps document title keys and defaults for /shop* and /marketing*", () => {
        const cases: Array<[string, string]> = [
            ["/shop", "nav.pageTitles.shopHome"],
            ["/shop/", "nav.pageTitles.shopHome"],
            ["/shop/image", "nav.pageTitles.shopImage"],
            ["/shop/detail", "nav.pageTitles.shopDetail"],
            ["/shop/batch", "nav.pageTitles.shopBatch"],
            ["/shop/covers", "nav.pageTitles.shopCovers"],
            ["/shop/video", "nav.pageTitles.shopVideo"],
            ["/shop/script", "nav.pageTitles.shopScript"],
            ["/shop/hot", "nav.pageTitles.shopHot"],
            ["/shop/canvas", "nav.pageTitles.shopCanvas"],
            ["/shop/canvas/c1", "nav.pageTitles.shopCanvas"],
            ["/shop/works", "nav.pageTitles.shopWorks"],
            ["/marketing", "nav.pageTitles.marketing"],
            ["/marketing/publish", "nav.pageTitles.marketing"],
        ];

        for (const [pathname, expectedKey] of cases) {
            const key = workspacePageTitleKey(pathname);
            assert.equal(key, expectedKey, `Mismatch for ${pathname}`);
            const defaultLabel = workspacePageTitleDefault(expectedKey);
            assert.ok(defaultLabel && defaultLabel.trim().length > 0, `Missing default label for ${expectedKey}`);
        }

        // Preserve existing routes
        assert.equal(workspacePageTitleKey("/toolbox/image"), "nav.pageTitles.toolboxImage");
        assert.equal(workspacePageTitleKey("/toolbox/video"), "nav.pageTitles.toolboxVideo");
        assert.equal(workspacePageTitleKey("/canvas/abc"), "nav.pageTitles.canvas");
    });

    test("command palette gates commerce entries by features and never exposes /toolbox/*", () => {
        const noneEnabled: CommerceFeatureFlags = {
            shortDramaEnabled: false,
            taskCenterEnabled: false,
            creditsEnabled: false,
            imageWorkbenchEnabled: true,
            videoWorkbenchEnabled: true,
            ecommerceEnabled: false,
            ecommerceVideoEnabled: false,
            videoReplicationEnabled: false,
            shopWorkflowsEnabled: false,
            shopClipEnabled: false,
            douyinHotEnabled: false,
            marketingWorkbenchEnabled: false,
        };
        const baseEntries = buildCommandPaletteEntries({
            features: noneEnabled,
            canUseSkills: false,
            translate: identityTranslate,
        });
        assert.equal(
            baseEntries.some((entry) => entry.to?.startsWith("/toolbox")),
            false,
        );
        assert.equal(
            baseEntries.some((entry) => entry.to?.startsWith("/shop") || entry.to?.startsWith("/marketing") || entry.to === "/ecommerce"),
            false,
        );

        const marketingOnlyEntries = buildCommandPaletteEntries({
            features: { ...noneEnabled, marketingWorkbenchEnabled: true },
            canUseSkills: false,
            translate: identityTranslate,
        });
        const marketingPaths = marketingOnlyEntries.filter((entry) => entry.to?.startsWith("/shop") || entry.to?.startsWith("/marketing")).map((entry) => entry.to);
        assert.deepEqual(marketingPaths, ["/shop", "/shop/works", "/marketing"]);

        const allEnabled: CommerceFeatureFlags = {
            ...noneEnabled,
            ecommerceEnabled: true,
            ecommerceVideoEnabled: true,
            videoReplicationEnabled: true,
            shopWorkflowsEnabled: true,
            shopClipEnabled: true,
            douyinHotEnabled: true,
            marketingWorkbenchEnabled: true,
        };
        const fullEntries = buildCommandPaletteEntries({
            features: allEnabled,
            canUseSkills: true,
            translate: identityTranslate,
        });
        assert.equal(
            fullEntries.some((entry) => entry.to?.startsWith("/toolbox")),
            false,
        );
        const commercePaths = fullEntries.filter((entry) => entry.to?.startsWith("/shop") || entry.to?.startsWith("/marketing") || entry.to === "/ecommerce").map((entry) => entry.to);
        assert.deepEqual(commercePaths, ["/shop", "/ecommerce", "/shop/image", "/shop/detail", "/shop/batch", "/shop/covers", "/shop/video", "/shop/script", "/shop/hot", "/shop/canvas", "/shop/works", "/marketing"]);
    });

    test("wires router.tsx, account menu, account card, and document title hook cleanly", () => {
        const routerSrc = readWebFile("src/router.tsx");
        assert.ok(routerSrc.includes("const isCanvasProjectRoute = isCanvasEditorPath(pathname);"));
        assert.ok(routerSrc.includes("...commerceRoutes"));
        assert.ok(routerSrc.includes("...commerceAdminRoutes"));
        assert.ok(routerSrc.includes('path: "/toolbox/image"'));
        assert.ok(routerSrc.includes('path: "/toolbox/video"'));

        const accountMenuSrc = readWebFile("src/components/layout/workspace-account-menu.tsx");
        assert.ok(accountMenuSrc.includes("<WorkspaceSidebarCheckin collapsed={false} />"));
        assert.ok(accountMenuSrc.includes("<WorkspaceSidebarStorageMeter collapsed={false} />"));
        assert.ok(accountMenuSrc.includes("<TopbarFeedbackButton />"));
        assert.ok(accountMenuSrc.includes("⌘K"));
        assert.equal(accountMenuSrc.includes("shell.darkMode"), false);

        const accountCardSrc = readWebFile("src/components/layout/workspace-account-card.tsx");
        assert.ok(accountCardSrc.includes("recordLastWorkspaceRoute("));

        const docTitleSrc = readWebFile("src/hooks/use-workspace-document-title.ts");
        assert.ok(docTitleSrc.includes('slug === "shop" && id === "canvas"'));
    });
});
