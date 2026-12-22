import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { recordLastWorkspaceRoute } from "../src/lib/admin-return-route";
import type { CommerceFeatureFlags } from "../src/lib/commerce-route-scope";
import { ADMIN_COMMERCE_NAV_GROUPS } from "../src/pages/admin/components/admin-commerce-nav";
import { searchAdminNavigation } from "../src/pages/admin/lib/navigation-search";

// admin-shell.tsx transitively imports app-changelog-modal.tsx, which reads Vite's compile-time __APP_VERSION__.
(globalThis as Record<string, unknown>).__APP_VERSION__ ??= "test";
const { adminNavigation, resolveAdminReturnRoute } = await import("../src/pages/admin/components/admin-shell");

function createMemoryStorage(): Storage {
    const map = new Map<string, string>();
    return {
        get length() {
            return map.size;
        },
        clear() {
            map.clear();
        },
        getItem(key: string) {
            return map.has(key) ? map.get(key)! : null;
        },
        key(index: number) {
            return Array.from(map.keys())[index] ?? null;
        },
        removeItem(key: string) {
            map.delete(key);
        },
        setItem(key: string, value: string) {
            map.set(key, String(value));
        },
    };
}

describe("admin commerce navigation", () => {
    it("defines the 3 commerce/video/marketing groups with all 13 expected items", () => {
        assert.deepEqual(
            ADMIN_COMMERCE_NAV_GROUPS.map((group) => ({ key: group.key, label: group.label, count: group.items.length })),
            [
                { key: "ecommerce-workbench", label: "电商工作台", count: 6 },
                { key: "video-agent", label: "电商视频 Agent", count: 6 },
                { key: "marketing-workbench", label: "营销发布工作台", count: 1 },
            ],
        );

        const expectedPaths = [
            "/admin/ecommerce/agent",
            "/admin/ecommerce/workflows",
            "/admin/ecommerce/library",
            "/admin/ecommerce/douyin",
            "/admin/pose-library",
            "/admin/ecommerce/features",
            "/admin/video-agent/overview",
            "/admin/video-agent/features",
            "/admin/video-agent/analysis-voice",
            "/admin/video-agent/video-models",
            "/admin/video-agent/knowledge",
            "/admin/video-agent/tasks",
            "/admin/marketing-workbench",
        ];

        assert.deepEqual(
            ADMIN_COMMERCE_NAV_GROUPS.flatMap((group) => group.items.map((item) => item.path)),
            expectedPaths,
        );
    });

    it("keeps every expanded adminNavigation path strictly unique and removes old ecommerce-agent group", () => {
        const groupKeys = adminNavigation.map((group) => group.key);
        assert.equal(new Set(groupKeys).size, groupKeys.length);
        assert.equal(groupKeys.includes("ecommerce-agent"), false);
        assert.equal(groupKeys.includes("ecommerce-workbench"), true);
        assert.equal(groupKeys.includes("video-agent"), true);
        assert.equal(groupKeys.includes("marketing-workbench"), true);

        const creationGroup = adminNavigation.find((group) => group.key === "creation");
        assert.ok(creationGroup);
        assert.equal(
            creationGroup.items.some((item) => item.path === "/admin/pose-library"),
            false,
        );

        const allPaths = adminNavigation.flatMap((group) => group.items.map((item) => item.path));
        const duplicates = allPaths.filter((path, index) => allPaths.indexOf(path) !== index);
        assert.deepEqual(duplicates, []);
        assert.equal(allPaths.filter((path) => path === "/admin/pose-library").length, 1);

        for (const group of ADMIN_COMMERCE_NAV_GROUPS) {
            for (const item of group.items) {
                assert.equal(allPaths.includes(item.path), true, `missing ${item.path}`);
                assert.ok(item.keywords && item.keywords.trim().length > 0, `missing keywords for ${item.path}`);
            }
        }
    });

    it("matches commerce search keywords with unique paths", () => {
        const entries = adminNavigation.flatMap((group) => group.items.map((item) => ({ path: item.path, label: item.label, group: group.label, keywords: item.keywords })));

        for (const keyword of ["姿势", "服装", "复刻", "抖音", "工作流", "营销"]) {
            const results = searchAdminNavigation(entries, keyword);
            assert.ok(results.length > 0, `expected at least one search hit for ${keyword}`);
            const paths = results.map((entry) => entry.path);
            assert.equal(new Set(paths).size, paths.length, `duplicate paths for ${keyword}: ${paths.join(", ")}`);
        }

        assert.deepEqual(
            searchAdminNavigation(entries, "姿势").map((entry) => entry.path),
            ["/admin/pose-library"],
        );
        assert.deepEqual(
            searchAdminNavigation(entries, "工作流").map((entry) => entry.path),
            ["/admin/ecommerce/workflows"],
        );
        assert.deepEqual(
            searchAdminNavigation(entries, "营销").map((entry) => entry.path),
            ["/admin/marketing-workbench"],
        );
    });
});

describe("resolveAdminReturnRoute", () => {
    const originalWindow = globalThis.window;

    beforeEach(() => {
        Object.defineProperty(globalThis, "window", {
            configurable: true,
            value: { sessionStorage: createMemoryStorage() },
        });
    });

    afterEach(() => {
        if (originalWindow === undefined) {
            delete (globalThis as { window?: unknown }).window;
        } else {
            Object.defineProperty(globalThis, "window", {
                configurable: true,
                value: originalWindow,
            });
        }
    });

    it("returns remembered route when enabled and falls back to / when feature is disabled", () => {
        const allEnabled: CommerceFeatureFlags = {
            ecommerceEnabled: true,
            ecommerceVideoEnabled: true,
            videoReplicationEnabled: true,
            shopWorkflowsEnabled: true,
            shopClipEnabled: true,
            douyinHotEnabled: true,
            marketingWorkbenchEnabled: true,
            shortDramaEnabled: true,
            taskCenterEnabled: true,
            teamsEnabled: true,
            pluginCenterEnabled: true,
            imageWorkbenchEnabled: true,
            videoWorkbenchEnabled: true,
        };

        recordLastWorkspaceRoute("/shop/detail?id=42");
        assert.equal(resolveAdminReturnRoute(allEnabled), "/shop/detail?id=42");
        assert.equal(resolveAdminReturnRoute({ ...allEnabled, ecommerceEnabled: false }), "/");

        recordLastWorkspaceRoute("/shop/video");
        assert.equal(resolveAdminReturnRoute(allEnabled), "/shop/video");
        assert.equal(resolveAdminReturnRoute({ ...allEnabled, videoReplicationEnabled: false }), "/");

        recordLastWorkspaceRoute("/shop/hot");
        assert.equal(resolveAdminReturnRoute(allEnabled), "/shop/hot");
        assert.equal(resolveAdminReturnRoute({ ...allEnabled, douyinHotEnabled: false }), "/");

        recordLastWorkspaceRoute("/shop/canvas/c-1");
        assert.equal(resolveAdminReturnRoute(allEnabled), "/shop/canvas/c-1");
        assert.equal(resolveAdminReturnRoute({ ...allEnabled, shopWorkflowsEnabled: false }), "/");

        recordLastWorkspaceRoute("/marketing/channels");
        assert.equal(resolveAdminReturnRoute(allEnabled), "/marketing/channels");
        assert.equal(resolveAdminReturnRoute({ ...allEnabled, marketingWorkbenchEnabled: false }), "/");

        recordLastWorkspaceRoute("/shop");
        assert.equal(resolveAdminReturnRoute(allEnabled), "/shop");
        assert.equal(resolveAdminReturnRoute({}), "/");

        recordLastWorkspaceRoute("/projects/p-1");
        assert.equal(resolveAdminReturnRoute(allEnabled), "/projects/p-1");
        assert.equal(resolveAdminReturnRoute({ ...allEnabled, shortDramaEnabled: false }), "/");

        recordLastWorkspaceRoute("/canvas");
        assert.equal(resolveAdminReturnRoute({}), "/canvas");
    });

    it("falls back to / when storage contains an unsafe route", () => {
        window.sessionStorage.setItem("caelum:last-workspace-route", "/admin/ecommerce/features");
        assert.equal(resolveAdminReturnRoute({ ecommerceEnabled: true }), "/");

        window.sessionStorage.setItem("caelum:last-workspace-route", "//evil.example/shop");
        assert.equal(resolveAdminReturnRoute({ ecommerceEnabled: true }), "/");
    });
});
