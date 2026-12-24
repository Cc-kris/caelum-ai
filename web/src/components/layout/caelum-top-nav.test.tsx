import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";

import { ApiError } from "@/services/api/request";
import type { GenerationTask } from "@/services/api/task-center";
import { defaultFeatureAvailability, useUserStore, type FeatureAvailability, type LocalUser } from "@/stores/use-user-store";

type TopNavModule = typeof import("./caelum-top-nav");

const initialUserState = useUserStore.getState();
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
let dom: Window;
let topNavModule: TopNavModule;

function setGlobal(key: string, value: unknown) {
    if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
    Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
    });
}

before(async () => {
    dom = new Window({ url: "http://localhost:3000/" });
    const entries: Record<string, unknown> = {
        window: dom,
        document: dom.document,
        navigator: dom.navigator,
        HTMLElement: dom.HTMLElement,
        SVGElement: dom.SVGElement,
        Element: dom.Element,
        Node: dom.Node,
        ShadowRoot: dom.ShadowRoot,
        Event: dom.Event,
        CustomEvent: dom.CustomEvent,
        MouseEvent: dom.MouseEvent,
        KeyboardEvent: dom.KeyboardEvent,
        PointerEvent: dom.PointerEvent,
        MutationObserver: dom.MutationObserver,
        ResizeObserver: dom.ResizeObserver,
        getComputedStyle: dom.getComputedStyle.bind(dom),
        requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
        cancelAnimationFrame: (handle: number) => clearTimeout(handle),
        matchMedia: () => ({
            matches: false,
            media: "",
            onchange: null,
            addListener: () => undefined,
            removeListener: () => undefined,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
            dispatchEvent: () => false,
        }),
        IS_REACT_ACT_ENVIRONMENT: true,
        __APP_VERSION__: "test",
    };
    for (const [key, value] of Object.entries(entries)) {
        setGlobal(key, value);
    }
    topNavModule = await import("./caelum-top-nav");
});

after(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await dom.happyDOM.close();
    for (const [key, descriptor] of savedGlobals.entries()) {
        if (descriptor) {
            Object.defineProperty(globalThis, key, descriptor);
        } else {
            delete (globalThis as Record<string, unknown>)[key];
        }
    }
});

async function renderTopNav({ initialPath = "/", user = null, features = {}, hydrated = true }: { initialPath?: string; user?: LocalUser | null; features?: Partial<FeatureAvailability>; hydrated?: boolean }): Promise<string> {
    useUserStore.setState({
        hydrated,
        user,
        features: { ...defaultFeatureAvailability, ...features },
    });
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, enabled: false, gcTime: 0 } },
    });
    try {
        const { CaelumTopNav } = topNavModule;
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <MemoryRouter initialEntries={[initialPath]}>
                        <CaelumTopNav hasSidebar sidebarOpen={false} onToggleSidebar={() => {}} onOpenCommandPalette={() => {}} />
                    </MemoryRouter>
                </QueryClientProvider>,
            );
        });
        return container.innerHTML;
    } finally {
        await queryClient.cancelQueries();
        await act(async () => {
            root.unmount();
        });
        container.remove();
        queryClient.clear();
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
}

afterEach(() => {
    useUserStore.setState({
        hydrated: initialUserState.hydrated,
        user: initialUserState.user,
        features: initialUserState.features,
    });
});

describe("CaelumTopNav", () => {
    it("resource & tools menu strictly contains only the 4 allowed items and never toolbox routes", () => {
        const { buildResourceToolItems } = topNavModule;
        const allEnabled = buildResourceToolItems(
            {
                ...defaultFeatureAvailability,
                pluginCenterEnabled: true,
                taskCenterEnabled: true,
                imageWorkbenchEnabled: true,
                videoWorkbenchEnabled: true,
                ecommerceEnabled: true,
            },
            true,
        );

        assert.deepEqual(
            allEnabled.map((item) => item.to),
            ["/skills", "/plugins", "/assets", "/tasks"],
        );
        assert.equal(
            allEnabled.some((item) => item.to.includes("/toolbox")),
            false,
        );

        const minimal = buildResourceToolItems(
            {
                ...defaultFeatureAvailability,
                pluginCenterEnabled: false,
                taskCenterEnabled: false,
                imageWorkbenchEnabled: true,
                videoWorkbenchEnabled: true,
            },
            false,
        );
        assert.deepEqual(
            minimal.map((item) => item.to),
            ["/assets"],
        );
    });

    it("hides commerce nav item when all commerce flags are disabled and links strictly to /shop when enabled", () => {
        const { buildPrimaryNavItems } = topNavModule;
        const disabled = buildPrimaryNavItems({
            ...defaultFeatureAvailability,
            ecommerceEnabled: false,
            ecommerceVideoEnabled: false,
            videoReplicationEnabled: false,
            shopWorkflowsEnabled: false,
            shopClipEnabled: false,
            douyinHotEnabled: false,
            marketingWorkbenchEnabled: false,
        });
        assert.equal(
            disabled.some((item) => item.to === "/shop" || item.id === "commerce"),
            false,
        );

        const enabled = buildPrimaryNavItems({
            ...defaultFeatureAvailability,
            ecommerceEnabled: false,
            shopWorkflowsEnabled: true,
        });
        const commerceItem = enabled.find((item) => item.id === "commerce");
        assert.ok(commerceItem);
        assert.equal(commerceItem.to, "/shop");
    });

    it("highlights active routes accurately", () => {
        const { isPrimaryNavItemActive, isResourceToolPathActive } = topNavModule;
        assert.equal(isPrimaryNavItemActive("/", { id: "create", to: "/" }), true);
        assert.equal(isPrimaryNavItemActive("/create", { id: "create", to: "/" }), true);
        assert.equal(isPrimaryNavItemActive("/canvas", { id: "canvas", to: "/canvas" }), true);
        assert.equal(isPrimaryNavItemActive("/canvas/abc", { id: "canvas", to: "/canvas" }), false);
        assert.equal(isPrimaryNavItemActive("/projects/123", { id: "projects", to: "/projects" }), true);
        assert.equal(isPrimaryNavItemActive("/shop/workflows", { id: "commerce", to: "/shop" }), true);
        assert.equal(isPrimaryNavItemActive("/toolbox/video", { id: "commerce", to: "/shop" }), true);
        assert.equal(isPrimaryNavItemActive("/toolbox/image", { id: "commerce", to: "/shop" }), false);
        assert.equal(isResourceToolPathActive("/skills/my-skill", "/skills"), true);
        assert.equal(isResourceToolPathActive("/assets", "/assets"), true);
        assert.equal(isResourceToolPathActive("/toolbox/image", "/assets"), false);
    });

    it("propagates non-abort errors from GET /api/shop/active-jobs and normalizes valid jobs", async () => {
        const { fetchShopActiveJobs } = topNavModule;
        await assert.rejects(
            () =>
                fetchShopActiveJobs(undefined, async () => {
                    throw new ApiError("Not Found", { status: 404 });
                }),
            (error: unknown) => error instanceof ApiError && error.status === 404,
        );

        await assert.rejects(
            () =>
                fetchShopActiveJobs(undefined, async () => {
                    throw new ApiError("Internal Server Error", { status: 500 });
                }),
            (error: unknown) => error instanceof ApiError && error.status === 500,
        );

        await assert.rejects(
            () =>
                fetchShopActiveJobs(undefined, async () => {
                    throw new TypeError("Failed to fetch");
                }),
            { name: "TypeError" },
        );

        await assert.rejects(
            () =>
                fetchShopActiveJobs(undefined, async () => {
                    throw new DOMException("Aborted", "AbortError");
                }),
            { name: "AbortError" },
        );

        const normalized = await fetchShopActiveJobs(undefined, async () => [
            { id: "r1", title: "爆款复刻", kind: "replication", status: "running", progress: 45, href: "/shop/replication/r1" },
            { id: "c1", title: "智能成片", kind: "smart_clip", status: "queued", progress: 120 },
            { id: "done", title: "已完成", kind: "smart_clip", status: "succeeded" },
        ]);
        assert.equal(normalized.length, 2);
        assert.equal(normalized[0].kind, "replication");
        assert.equal(normalized[0].progress, 45);
        assert.equal(normalized[1].kind, "smart_clip");
        assert.equal(normalized[1].progress, 100);

        const wrapped = await fetchShopActiveJobs(undefined, async () => ({
            tasks: [{ id: "t1", status: "running" }],
            videoReplications: [{ id: "vr1", title: "爆款复刻", status: "running", progress: 50 }],
            shopClips: [{ id: "sc1", title: "抖音成片", status: "queued", progress: 15 }],
            totalActive: 3,
        }));
        assert.equal(wrapped.length, 2);
        assert.equal(wrapped[0].kind, "replication");
        assert.equal(wrapped[0].id, "vr1");
        assert.equal(wrapped[1].kind, "smart_clip");
        assert.equal(wrapped[1].id, "sc1");
    });

    it("distinguishes load failure with retry action from confirmed empty state in ActiveJobsPanel", async () => {
        const { ActiveJobsPanel } = topNavModule;
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);
        let retried = 0;

        try {
            await act(async () => {
                root.render(
                    <MemoryRouter>
                        <ActiveJobsPanel
                            generalTasks={[]}
                            shopJobs={[]}
                            shopError
                            taskCenterEnabled
                            onRetry={() => {
                                retried += 1;
                            }}
                        />
                    </MemoryRouter>,
                );
            });

            assert.equal(container.innerHTML.includes("暂无运行中任务"), false);
            assert.equal(container.innerHTML.includes("任务列表加载失败"), true);
            const retryButton = container.querySelector(".caelum-top-nav-jobs-retry-btn") as HTMLButtonElement | null;
            assert.ok(retryButton, "expected retry button in error state");
            await act(async () => {
                retryButton.click();
            });
            assert.equal(retried, 1);

            await act(async () => {
                root.render(
                    <MemoryRouter>
                        <ActiveJobsPanel generalTasks={[]} shopJobs={[]} shopError={false} generalError={false} taskCenterEnabled onRetry={() => {}} />
                    </MemoryRouter>,
                );
            });
            assert.equal(container.innerHTML.includes("暂无运行中任务"), true);
            assert.equal(container.innerHTML.includes("任务列表加载失败"), false);
        } finally {
            await act(async () => {
                root.unmount();
            });
            container.remove();
        }
    });

    it("renders inline error banner when some tasks loaded while shop active jobs failed", async () => {
        const { ActiveJobsPanel } = topNavModule;
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);
        let retried = 0;
        const tasks: GenerationTask[] = [{ id: "t1", type: "canvas_image", status: "running", prompt: "生成主图", attempts: 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" }];

        try {
            await act(async () => {
                root.render(
                    <MemoryRouter>
                        <ActiveJobsPanel
                            generalTasks={tasks}
                            shopJobs={[]}
                            shopError
                            taskCenterEnabled
                            onRetry={() => {
                                retried += 1;
                            }}
                        />
                    </MemoryRouter>,
                );
            });

            assert.equal(container.innerHTML.includes("active-jobs-error-banner"), true);
            assert.equal(container.innerHTML.includes("生成主图"), true);
            const retryButton = container.querySelector(".caelum-top-nav-jobs-retry-btn") as HTMLButtonElement | null;
            assert.ok(retryButton);
            await act(async () => {
                retryButton.click();
            });
            assert.equal(retried, 1);
        } finally {
            await act(async () => {
                root.unmount();
            });
            container.remove();
        }
    });

    it("groups active jobs across general, replication, and smart clip sections", () => {
        const { groupActiveJobs } = topNavModule;
        const tasks: GenerationTask[] = [
            { id: "t1", type: "canvas_image", status: "running", prompt: "主图", attempts: 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
            { id: "t2", type: "canvas_image", status: "succeeded", prompt: "旧任务", attempts: 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
        ];
        const grouped = groupActiveJobs(tasks, [
            { id: "r1", title: "复刻", kind: "replication", status: "queued" },
            { id: "c1", title: "成片", kind: "smart_clip", status: "running" },
        ]);
        assert.equal(grouped.general.length, 1);
        assert.equal(grouped.replication.length, 1);
        assert.equal(grouped.smartClip.length, 1);
        assert.equal(grouped.total, 3);
    });

    it("renders anonymous state without toolbox paths, hidden commerce link, or admin/wallet controls", async () => {
        const html = await renderTopNav({
            initialPath: "/",
            user: null,
            features: {
                shortDramaEnabled: true,
                ecommerceEnabled: false,
                ecommerceVideoEnabled: false,
                imageWorkbenchEnabled: true,
                videoWorkbenchEnabled: true,
                pluginCenterEnabled: true,
                taskCenterEnabled: true,
                creditsEnabled: true,
            },
        });

        assert.equal(html.includes('href="/shop"'), false);
        assert.equal(html.includes("/toolbox/image"), false);
        assert.equal(html.includes("/toolbox/video"), false);
        assert.equal(html.includes('href="/login'), true);
        assert.equal(html.includes("caelum-top-nav-credit-pill"), false);
        assert.equal(html.includes("运行中任务"), false);
        assert.equal(html.includes('data-nav-id="resources"'), true);
        assert.equal(html.includes("caelum-top-nav-utilities"), true);
    });

    it("renders commerce link when enabled, consolidates wallet/jobs controls, and keeps admin/theme/language inside account menu", async () => {
        const admin: LocalUser = {
            id: "admin-1",
            username: "admin",
            displayName: "Admin",
            role: "admin",
            status: "active",
        };
        const html = await renderTopNav({
            initialPath: "/shop",
            user: admin,
            features: {
                shortDramaEnabled: true,
                ecommerceEnabled: true,
                imageWorkbenchEnabled: true,
                videoWorkbenchEnabled: true,
                creditsEnabled: true,
                pluginCenterEnabled: true,
                taskCenterEnabled: true,
            },
        });

        assert.equal(html.includes('href="/shop"'), true);
        assert.equal(html.includes("/toolbox/image"), false);
        assert.equal(html.includes("/toolbox/video"), false);
        assert.equal(html.includes("caelum-top-nav-credit-pill"), true);
        assert.equal(html.includes("caelum-top-nav-topup-btn"), false);
        assert.equal(html.includes("运行中任务"), true);
        assert.equal(html.includes("caelum-top-nav-utilities"), false);
        assert.equal(html.includes("管理员后台") || html.includes("adminConsole"), false);
        assert.equal(html.includes("团队邀请"), false);
    });

    it("exposes theme toggle, language menu, and admin console entry inside the opened account menu", async () => {
        const admin: LocalUser = {
            id: "admin-2",
            username: "admin2",
            displayName: "Admin Two",
            role: "admin",
            status: "active",
        };
        useUserStore.setState({
            hydrated: true,
            user: admin,
            features: { ...defaultFeatureAvailability, creditsEnabled: true },
        });
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);
        const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false, enabled: false, gcTime: 0 } },
        });
        try {
            const { CaelumTopNav } = topNavModule;
            await act(async () => {
                root.render(
                    <QueryClientProvider client={queryClient}>
                        <MemoryRouter initialEntries={["/shop"]}>
                            <CaelumTopNav hasSidebar sidebarOpen={false} onToggleSidebar={() => {}} onOpenCommandPalette={() => {}} />
                        </MemoryRouter>
                    </QueryClientProvider>,
                );
            });
            const trigger = container.querySelector(".app-workspace-account-trigger") as unknown as HTMLButtonElement | null;
            assert.ok(trigger, "expected account menu trigger");
            await act(async () => {
                trigger.click();
            });
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 0));
            });
            const portalHtml = dom.document.body.innerHTML;
            assert.equal(portalHtml.includes('href="/admin"'), true);
            assert.equal(portalHtml.includes("language-menu-trigger"), true);
            assert.equal(portalHtml.includes("切换") || portalHtml.includes("toggleTheme") || portalHtml.includes("主题"), true);
        } finally {
            await queryClient.cancelQueries();
            await act(async () => {
                root.unmount();
            });
            container.remove();
            queryClient.clear();
        }
    });
});
