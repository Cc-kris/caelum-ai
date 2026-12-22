import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { isSafeWorkspaceReturnRoute, readSafeLastWorkspaceRoute, recordLastWorkspaceRoute } from "./admin-return-route";

const STORAGE_KEY = "caelum:last-workspace-route";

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

describe("admin-return-route", () => {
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

    it("accepts safe workspace return routes and rejects unsafe ones", () => {
        assert.equal(isSafeWorkspaceReturnRoute("/shop/detail?id=1"), true);
        assert.equal(isSafeWorkspaceReturnRoute("/"), true);
        assert.equal(isSafeWorkspaceReturnRoute("/canvas"), true);
        assert.equal(isSafeWorkspaceReturnRoute("/projects/p1?tab=shots"), true);

        assert.equal(isSafeWorkspaceReturnRoute("/admin"), false);
        assert.equal(isSafeWorkspaceReturnRoute("/admin/users"), false);
        assert.equal(isSafeWorkspaceReturnRoute("/admin?tab=users"), false);
        assert.equal(isSafeWorkspaceReturnRoute("//evil.com"), false);
        assert.equal(isSafeWorkspaceReturnRoute("/\\evil.com"), false);
        assert.equal(isSafeWorkspaceReturnRoute("https://evil.com/shop"), false);
        assert.equal(isSafeWorkspaceReturnRoute("/login"), false);
        assert.equal(isSafeWorkspaceReturnRoute("/login?redirect=/shop"), false);
        assert.equal(isSafeWorkspaceReturnRoute("/register"), false);
        assert.equal(isSafeWorkspaceReturnRoute("/forgot-password"), false);
        assert.equal(isSafeWorkspaceReturnRoute(""), false);
    });

    it("records only valid routes and falls back to / when empty or tampered", () => {
        assert.equal(readSafeLastWorkspaceRoute(), "/");

        recordLastWorkspaceRoute("/shop/detail?id=1");
        assert.equal(readSafeLastWorkspaceRoute(), "/shop/detail?id=1");

        // Unsafe writes must be rejected without clobbering the previous valid route.
        recordLastWorkspaceRoute("/admin/users");
        recordLastWorkspaceRoute("//evil.com");
        recordLastWorkspaceRoute("/login");
        assert.equal(readSafeLastWorkspaceRoute(), "/shop/detail?id=1");

        // Tampered sessionStorage entries must be rejected on read.
        window.sessionStorage.setItem(STORAGE_KEY, "//evil.com");
        assert.equal(readSafeLastWorkspaceRoute(), "/");

        window.sessionStorage.setItem(STORAGE_KEY, "/admin/users");
        assert.equal(readSafeLastWorkspaceRoute("/shop"), "/shop");

        window.sessionStorage.setItem(STORAGE_KEY, "");
        assert.equal(readSafeLastWorkspaceRoute(), "/");

        // Unsafe fallback itself normalizes to /.
        assert.equal(readSafeLastWorkspaceRoute("/login"), "/");
    });
});
