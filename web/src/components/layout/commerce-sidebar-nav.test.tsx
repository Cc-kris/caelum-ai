import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";

import type { CommerceFeatureFlags } from "@/lib/commerce-route-scope";

const dom = new Window({ url: "https://caelum.example.com/shop" });
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

function setGlobal(key: string, value: unknown) {
    if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

setGlobal("window", dom);
setGlobal("document", dom.document);
setGlobal("navigator", dom.navigator);
setGlobal("location", dom.location);
setGlobal("localStorage", dom.localStorage);
setGlobal("HTMLElement", dom.HTMLElement);
setGlobal("HTMLBodyElement", dom.HTMLBodyElement);
setGlobal("HTMLHtmlElement", dom.HTMLHtmlElement);
setGlobal("Element", dom.Element);
setGlobal("Node", dom.Node);
setGlobal("SVGElement", dom.SVGElement);
setGlobal("Event", dom.Event);
setGlobal("KeyboardEvent", dom.KeyboardEvent);
setGlobal("MouseEvent", dom.MouseEvent);
setGlobal("getComputedStyle", dom.getComputedStyle.bind(dom));
setGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let viewportWidth = 1440;
const mediaListeners = new Map<string, Set<() => void>>();

function matchesViewport(query: string): boolean {
    if (query === "(min-width: 1280px)") return viewportWidth >= 1280;
    if (query === "(max-width: 1023px)") return viewportWidth <= 1023;
    return false;
}

function setViewportWidth(nextWidth: number) {
    viewportWidth = nextWidth;
    for (const listeners of mediaListeners.values()) {
        for (const listener of listeners) listener();
    }
}

setGlobal("matchMedia", (query: string) => ({
    get matches() {
        return matchesViewport(query);
    },
    media: query,
    onchange: null,
    addEventListener: (_event: string, listener: () => void) => {
        const set = mediaListeners.get(query) ?? new Set();
        set.add(listener);
        mediaListeners.set(query, set);
    },
    removeEventListener: (_event: string, listener: () => void) => {
        mediaListeners.get(query)?.delete(listener);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
}));
(dom as unknown as { matchMedia: typeof globalThis.matchMedia }).matchMedia = globalThis.matchMedia;

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router");
const {
    COMMERCE_HOME_NAV_ITEM,
    COMMERCE_NAV_GROUPS,
    COMMERCE_NAV_GROUPS_KEY,
    COMMERCE_SIDEBAR_COLLAPSED_KEY,
    CommerceSidebarNav,
    filterCommerceNavGroups,
    findActiveCommerceNav,
    matchCommerceNavPath,
    readCommerceNavExpandedGroups,
    registerShopPagePreloader,
} = await import("./commerce-sidebar-nav");

const ALL_COMMERCE_FEATURES: CommerceFeatureFlags = {
    ecommerceEnabled: true,
    ecommerceVideoEnabled: true,
    videoWorkbenchEnabled: true,
    videoReplicationEnabled: true,
    shopWorkflowsEnabled: true,
    shopClipEnabled: true,
    douyinHotEnabled: true,
    marketingWorkbenchEnabled: true,
};

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement | undefined;

async function renderSidebar(options: { path?: string; features?: CommerceFeatureFlags; mobileOpen?: boolean; onMobileOpenChange?: (open: boolean) => void } = {}) {
    const rawContainer = dom.document.createElement("div");
    dom.document.body.append(rawContainer);
    container = rawContainer as unknown as HTMLDivElement;
    root = createRoot(container);
    await act(async () => {
        root!.render(
            <MemoryRouter initialEntries={[options.path ?? "/shop"]}>
                <CommerceSidebarNav features={options.features ?? ALL_COMMERCE_FEATURES} mobileOpen={options.mobileOpen} onMobileOpenChange={options.onMobileOpenChange} />
            </MemoryRouter>,
        );
    });
}

beforeEach(() => {
    dom.localStorage.clear();
    viewportWidth = 1440;
    mediaListeners.clear();
    registerShopPagePreloader(null);
});

afterEach(async () => {
    if (root) {
        await act(async () => {
            root!.unmount();
        });
        root = undefined;
    }
    container?.remove();
    container = undefined;
    dom.document.body.innerHTML = "";
});

after(() => {
    registerShopPagePreloader(null);
    for (const [key, descriptor] of savedGlobals.entries()) {
        if (descriptor) {
            Object.defineProperty(globalThis, key, descriptor);
        } else {
            delete (globalThis as Record<string, unknown>)[key];
        }
    }
});

describe("CommerceSidebarNav", () => {
    it("places /shop at the top level and defines the 4 groups covering all 12 secondary routes", () => {
        assert.equal(COMMERCE_HOME_NAV_ITEM.path, "/shop");
        assert.equal(COMMERCE_HOME_NAV_ITEM.id, "shop-home");

        assert.deepEqual(
            COMMERCE_NAV_GROUPS.map((group) => group.key),
            ["agent", "image", "video", "tools"],
        );

        const pathsByGroup = Object.fromEntries(COMMERCE_NAV_GROUPS.map((group) => [group.key, group.children.map((child) => child.path)]));
        assert.deepEqual(pathsByGroup, {
            agent: ["/ecommerce"],
            image: ["/shop/image", "/shop/detail", "/shop/batch", "/shop/covers"],
            video: ["/toolbox/video", "/shop/video", "/shop/script", "/shop/hot"],
            tools: ["/shop/canvas", "/shop/works", "/marketing"],
        });

        const totalChildren = COMMERCE_NAV_GROUPS.reduce((sum, group) => sum + group.children.length, 0);
        assert.equal(totalChildren, 12);
    });

    it("hides the entire video group when all video flags are disabled", () => {
        const filtered = filterCommerceNavGroups({
            ...ALL_COMMERCE_FEATURES,
            videoWorkbenchEnabled: false,
            videoReplicationEnabled: false,
            ecommerceVideoEnabled: false,
            douyinHotEnabled: false,
        });

        assert.equal(
            filtered.some((group) => group.key === "video"),
            false,
        );
        assert.deepEqual(
            filtered.map((group) => group.key),
            ["agent", "image", "tools"],
        );
    });

    it("only shows product video (/toolbox/video) when both ecommerceVideoEnabled and videoWorkbenchEnabled are enabled", () => {
        const hasProductVideo = (features: CommerceFeatureFlags) =>
            filterCommerceNavGroups(features)
                .flatMap((group) => group.children)
                .some((child) => child.id === "shop-product-video");

        assert.equal(hasProductVideo({ ...ALL_COMMERCE_FEATURES, ecommerceVideoEnabled: true, videoWorkbenchEnabled: true }), true);
        assert.equal(hasProductVideo({ ...ALL_COMMERCE_FEATURES, ecommerceVideoEnabled: true, videoWorkbenchEnabled: false }), false);
        assert.equal(hasProductVideo({ ...ALL_COMMERCE_FEATURES, ecommerceVideoEnabled: false, videoWorkbenchEnabled: true }), false);
        assert.equal(hasProductVideo({ ...ALL_COMMERCE_FEATURES, ecommerceVideoEnabled: false, videoWorkbenchEnabled: false }), false);
    });

    it("does not write localStorage collapsed preference when toggled on narrow desktop (1024-1279px)", async () => {
        setViewportWidth(1120);
        await renderSidebar({ path: "/shop" });

        const aside = container!.querySelector("aside.commerce-sidebar-nav");
        assert.ok(aside);
        assert.equal(aside.getAttribute("data-commerce-sidebar-mode"), "narrow");
        assert.equal(aside.getAttribute("data-commerce-sidebar-collapsed"), "true");
        assert.equal(dom.localStorage.getItem(COMMERCE_SIDEBAR_COLLAPSED_KEY), null);

        const toggle = container!.querySelector<HTMLButtonElement>("[data-commerce-sidebar-toggle]");
        assert.ok(toggle);

        await act(async () => {
            toggle.click();
        });

        assert.equal(aside.getAttribute("data-commerce-sidebar-collapsed"), "false");
        assert.equal(dom.localStorage.getItem(COMMERCE_SIDEBAR_COLLAPSED_KEY), null);

        await act(async () => {
            toggle.click();
        });

        assert.equal(aside.getAttribute("data-commerce-sidebar-collapsed"), "true");
        assert.equal(dom.localStorage.getItem(COMMERCE_SIDEBAR_COLLAPSED_KEY), null);
    });

    it("persists collapsed preference on wide desktop (>=1280px)", async () => {
        setViewportWidth(1440);
        await renderSidebar({ path: "/shop" });

        const aside = container!.querySelector("aside.commerce-sidebar-nav");
        assert.ok(aside);
        assert.equal(aside.getAttribute("data-commerce-sidebar-mode"), "wide");
        assert.equal(aside.getAttribute("data-commerce-sidebar-collapsed"), "false");

        const toggle = container!.querySelector<HTMLButtonElement>("[data-commerce-sidebar-toggle]");
        assert.ok(toggle);

        await act(async () => {
            toggle.click();
        });

        assert.equal(aside.getAttribute("data-commerce-sidebar-collapsed"), "true");
        assert.equal(dom.localStorage.getItem(COMMERCE_SIDEBAR_COLLAPSED_KEY), "1");
    });

    it("matches /marketing/calendar under /marketing, highlights it, and auto-expands tools group", async () => {
        assert.equal(matchCommerceNavPath("/marketing/calendar", "/marketing"), true);
        assert.equal(matchCommerceNavPath("/shop/image", "/shop"), false);

        const active = findActiveCommerceNav("/marketing/calendar");
        assert.equal(active?.groupKey, "tools");
        assert.equal(active?.child.path, "/marketing");

        // Pre-seed only ["agent"] so auto-expand must add "tools" and persist it back.
        dom.localStorage.setItem(COMMERCE_NAV_GROUPS_KEY, JSON.stringify(["agent"]));

        await renderSidebar({ path: "/marketing/calendar" });

        const link = container!.querySelector<HTMLAnchorElement>('[data-commerce-nav-path="/marketing"]');
        assert.ok(link);
        assert.equal(link.getAttribute("aria-current"), "page");
        assert.equal(link.classList.contains("is-active"), true);

        const savedGroups = JSON.parse(dom.localStorage.getItem(COMMERCE_NAV_GROUPS_KEY) || "[]") as string[];
        assert.deepEqual(savedGroups, ["agent", "tools"]);
    });

    it("auto-collapses to 56px rail on /shop/covers without mutating wide localStorage preference", async () => {
        setViewportWidth(1440);
        dom.localStorage.setItem(COMMERCE_SIDEBAR_COLLAPSED_KEY, "0");
        await renderSidebar({ path: "/shop/covers" });

        const aside = container!.querySelector("aside.commerce-sidebar-nav");
        assert.ok(aside);
        assert.equal(aside.getAttribute("data-commerce-sidebar-collapsed"), "true");
        assert.equal(dom.localStorage.getItem(COMMERCE_SIDEBAR_COLLAPSED_KEY), "0");

        const toggle = container!.querySelector<HTMLButtonElement>("[data-commerce-sidebar-toggle]");
        assert.ok(toggle);
        await act(async () => {
            toggle.click();
        });

        assert.equal(aside.getAttribute("data-commerce-sidebar-collapsed"), "false");
        assert.equal(dom.localStorage.getItem(COMMERCE_SIDEBAR_COLLAPSED_KEY), "0");
    });

    it("falls back safely to expanding all groups when caelum:commerce-nav-groups in localStorage is corrupted", () => {
        dom.localStorage.setItem(COMMERCE_NAV_GROUPS_KEY, "{broken-json");
        assert.deepEqual(readCommerceNavExpandedGroups("video", dom.localStorage), ["agent", "image", "video", "tools"]);

        dom.localStorage.setItem(COMMERCE_NAV_GROUPS_KEY, JSON.stringify({ not: "an-array" }));
        assert.deepEqual(readCommerceNavExpandedGroups("image", dom.localStorage), ["agent", "image", "video", "tools"]);
    });

    it("closes mobile drawer on Escape and triggers preloadShopPage on hover/focus", async () => {
        const preloaded: string[] = [];
        registerShopPagePreloader((path) => {
            preloaded.push(path);
        });

        setViewportWidth(900);
        let openState = true;
        await renderSidebar({
            path: "/shop",
            mobileOpen: true,
            onMobileOpenChange: (next) => {
                openState = next;
            },
        });

        const shopImageLink = container!.querySelector<HTMLAnchorElement>('[data-commerce-nav-path="/shop/image"]');
        assert.ok(shopImageLink);

        await act(async () => {
            shopImageLink.dispatchEvent(new dom.Event("focusin", { bubbles: true }) as unknown as Event);
        });
        assert.equal(preloaded.includes("/shop/image"), true);

        const shopWorksLink = container!.querySelector<HTMLAnchorElement>('[data-commerce-nav-path="/shop/works"]');
        assert.ok(shopWorksLink);
        await act(async () => {
            shopWorksLink.dispatchEvent(new dom.MouseEvent("pointerover", { bubbles: true }) as unknown as Event);
        });
        assert.equal(preloaded.includes("/shop/works"), true);

        await act(async () => {
            dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape" }));
        });
        assert.equal(openState, false);
    });
});
