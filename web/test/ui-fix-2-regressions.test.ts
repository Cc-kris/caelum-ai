import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { AppDrawer } from "../src/components/ui/product/app-drawer/app-drawer";
import { AppModal } from "../src/components/ui/product/app-modal/app-modal";
import { AGENT_PANEL_DOCK_KEY, restoreAgentPanelDock } from "../src/lib/canvas/agent-panel-dock";
import { useGlobalAgentStore } from "../src/stores/use-global-agent-store";

const webRoot = resolve(import.meta.dir, "..");
const readWebFile = (relativePath: string) => readFileSync(resolve(webRoot, relativePath), "utf8");

test("AppModal converts deprecated AntD v6 props without forwarding them", () => {
    const element = AppModal({
        open: true,
        maskClosable: false,
        destroyOnClose: false,
        focusTriggerAfterClose: false,
        mask: { blur: true },
        focusable: { trap: false },
    }) as { props: Record<string, unknown> };

    expect("maskClosable" in element.props).toBe(false);
    expect("destroyOnClose" in element.props).toBe(false);
    expect("focusTriggerAfterClose" in element.props).toBe(false);
    expect(element.props.destroyOnHidden).toBe(false);
    expect(element.props.mask).toEqual({ blur: true, closable: false });
    expect(element.props.focusable).toEqual({ trap: false, focusTriggerAfterClose: false });

    const withFalseMask = AppModal({ open: true, mask: false, maskClosable: true }) as { props: Record<string, unknown> };
    expect(withFalseMask.props.mask).toBe(false);
    expect(withFalseMask.props.destroyOnHidden).toBe(true);
});

test("AppDrawer converts width, maskClosable, and destroyOnClose without forwarding them", () => {
    const element = AppDrawer({
        open: true,
        width: 680,
        maskClosable: false,
        destroyOnClose: false,
        mask: { blur: true },
    }) as { props: Record<string, unknown> };

    expect("width" in element.props).toBe(false);
    expect("maskClosable" in element.props).toBe(false);
    expect("destroyOnClose" in element.props).toBe(false);
    expect(element.props.size).toBe(680);
    expect(element.props.destroyOnHidden).toBe(false);
    expect(element.props.mask).toEqual({ blur: true, closable: false });

    const prefersSize = AppDrawer({ open: true, width: 680, size: 720 }) as { props: Record<string, unknown> };
    expect(prefersSize.props.size).toBe(720);
});

test("user-layout hides GlobalAgentPanel on admin routes", () => {
    const src = readWebFile("src/layouts/user-layout.tsx");
    expect(src).toContain("hidden={commerceNonCanvas || adminWorkspace}");
});

test("admin video-agent tasks KPI tiles use Chinese subtitles without internal identifiers", () => {
    const src = readWebFile("src/pages/admin/video-agent/tasks-section.tsx");
    expect(src).not.toContain('detail="VideoReplicationRun"');
    expect(src).not.toContain('detail="VideoReplicationAnalysis"');
    expect(src).not.toContain('detail="ShopClipAttempt"');
    expect(src).not.toContain('billingStatus === "uncertain" ? "uncertain"');
    expect(src).toContain('detail="视频复刻运行任务"');
    expect(src).toContain('detail="参考视频拆解分析任务"');
    expect(src).toContain('detail="抖音直发剪辑任务"');
    expect(src).toContain('detail="待人工核对的异常结算单"');
    expect(src).toContain("size={680}");
    expect(src).not.toContain("width={680}");
});

test("targeted files eliminate deprecated AntD v6 Alert/Modal props", () => {
    expect(readWebFile("src/pages/inspirations/inspiration-detail-modal.tsx")).toContain("focusable={{ focusTriggerAfterClose: !usingPrompt }}");
    expect(readWebFile("src/pages/inspirations/inspiration-detail-modal.tsx")).not.toContain("focusTriggerAfterClose={!usingPrompt}");

    for (const file of [
        "src/pages/admin/ecommerce-stage-models.tsx",
        "src/pages/admin/ecommerce-skills-page.tsx",
        "src/pages/admin/ecommerce-categories-page.tsx",
        "src/pages/admin/ecommerce-knowledge-page.tsx",
        "src/pages/admin/ecommerce-workflows-page.tsx",
    ]) {
        const src = readWebFile(file);
        expect(src).not.toMatch(/<Alert[^>]*\bmessage=/);
        expect(src).not.toContain("maskClosable=");
    }
});

test("admin header prevents density/refresh wrapping and keeps global search input aligned", () => {
    const shell = readWebFile("src/pages/admin/components/admin-shell.tsx");
    const chrome = readWebFile("src/pages/admin/theme/admin-chrome.css");
    const searchCss = readWebFile("src/pages/admin/components/admin-global-search.css");

    expect(shell).toContain("admin-page-actions-slot");
    expect(shell).toContain("admin-density-toggle shrink-0 whitespace-nowrap");
    expect(shell).not.toContain("admin-mobile-agent-entry");
    expect(shell).not.toContain("useGlobalAgentStore");
    expect(chrome).not.toContain("admin-mobile-agent-entry");
    expect(chrome).toContain("[data-admin-root] .admin-page-actions .ant-btn {\n    flex: 0 0 auto;\n    white-space: nowrap;\n}");
    expect(chrome).not.toMatch(
        /\.admin-list-toolbar \.ant-input-affix-wrapper,\s*\[data-admin-root\] \.admin-list-toolbar \.ant-select-selector,\s*\[data-admin-root\] \.admin-list-toolbar \.ant-btn,\s*\[data-admin-root\] \.admin-page-actions \.ant-btn\s*\{\s*flex:\s*0 0 auto;/,
    );
    expect(searchCss).toContain("padding-block: 0;");
    expect(searchCss).toContain("height: 100%;");
    expect(searchCss).not.toContain("calc(var(--admin-control-h) - 2px)");
});

test("video-agent billing filters and hints use Chinese labels without raw uncertain identifier", () => {
    const src = readWebFile("src/pages/admin/video-agent/tasks-section.tsx");
    expect(src).toContain('{ value: "uncertain", label: "待人工核对" }');
    expect(src).not.toContain("待人工核对 (uncertain)");
    expect(src).not.toContain("<code>uncertain</code>");
    expect(src).toContain("待人工核对异常结算单");
});

test("agent dock preference and localStorage survive canvas -> hidden/admin -> canvas transitions", async () => {
    const storage = new Map<string, string>();
    const previousStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const mockLocalStorage = {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
            storage.set(key, String(value));
        },
        removeItem: (key: string) => {
            storage.delete(key);
        },
        clear: () => {
            storage.clear();
        },
        key: (index: number) => Array.from(storage.keys())[index] ?? null,
        get length() {
            return storage.size;
        },
    };
    Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: mockLocalStorage });

    const previousState = useGlobalAgentStore.getState();
    const previousDock = { ...previousState.dock };
    const canvasContext = {
        canvasId: "dock-persist-canvas",
        hasCloudRevision: true,
        nodeCount: 2,
        selectedNodeIds: [],
        references: [],
    };
    const waitForPersist = () => new Promise((resolvePromise) => setTimeout(resolvePromise, 200));

    try {
        // 1. 在画布中启用停靠并持久化到 localStorage
        useGlobalAgentStore.getState().setCanvas(canvasContext);
        useGlobalAgentStore.getState().openAgent();
        useGlobalAgentStore.getState().setDocked(true);
        useGlobalAgentStore.getState().setDockWidth(468);
        await waitForPersist();

        expect(useGlobalAgentStore.getState().dock).toEqual({ docked: true, width: 468 });
        expect(restoreAgentPanelDock(storage.get(AGENT_PANEL_DOCK_KEY) ?? null)).toEqual({ docked: true, width: 468 });

        // 2. 进入后台 / 隐藏路由：离开画布上下文并重置非持久化状态
        useGlobalAgentStore.getState().setCanvas(null);
        useGlobalAgentStore.getState().closeAgent();
        useGlobalAgentStore.getState().reset();
        await waitForPersist();

        expect(useGlobalAgentStore.getState().dock).toEqual({ docked: true, width: 468 });
        expect(restoreAgentPanelDock(storage.get(AGENT_PANEL_DOCK_KEY) ?? null)).toEqual({ docked: true, width: 468 });

        // 3. 返回画布：停靠偏好与持久化内容仍保持 true / 468
        useGlobalAgentStore.getState().setCanvas(canvasContext);
        useGlobalAgentStore.getState().openAgent();
        await waitForPersist();

        expect(useGlobalAgentStore.getState().open).toBe(true);
        expect(useGlobalAgentStore.getState().dock).toEqual({ docked: true, width: 468 });
        expect(restoreAgentPanelDock(storage.get(AGENT_PANEL_DOCK_KEY) ?? null)).toEqual({ docked: true, width: 468 });
    } finally {
        useGlobalAgentStore.setState({
            open: previousState.open,
            canvas: previousState.canvas,
            page: previousState.page,
            pageActivity: previousState.pageActivity,
            prefillRequest: previousState.prefillRequest,
            dock: previousDock,
        });
        await waitForPersist();
        if (previousStorageDescriptor) Object.defineProperty(globalThis, "localStorage", previousStorageDescriptor);
        else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
});

test("CanvasCloudAgentPanel does not mutate dock preference or attach shortcut while hidden", () => {
    const src = readWebFile("src/components/canvas/canvas-cloud-agent-panel.tsx");
    expect(src).not.toContain("if (hidden && useGlobalAgentStore.getState().dock.docked)");
    expect(src).not.toMatch(/if\s*\(hidden[\s\S]{0,80}setDocked\(false\)/);
    expect(src).toMatch(/useEffect\(\(\) => \{\s*if \(hidden\) return;\s*const focusComposer =/);
    expect(src).toMatch(/window\.removeEventListener\("keydown", onKeyDown\);\s*\}, \[hidden\]\);/);
});
