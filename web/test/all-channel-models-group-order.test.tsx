import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";

const dom = new Window({ url: "http://localhost/" });
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const key of [
    "window",
    "document",
    "navigator",
    "HTMLBodyElement",
    "HTMLHtmlElement",
    "HTMLElement",
    "HTMLAnchorElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "Document",
    "DocumentFragment",
    "Element",
    "SVGElement",
    "ShadowRoot",
    "Node",
    "CustomEvent",
    "MutationObserver",
    "ResizeObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
]) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const raw = key === "window" ? dom : (dom as any)[key];
    Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value: ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"].includes(key) ? raw.bind(dom) : raw,
    });
}
originals.set("IS_REACT_ACT_ENVIRONMENT", Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT"));
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App, ConfigProvider } = await import("antd");
const { MemoryRouter } = await import("react-router");
const { AllChannelModelsPanel } = await import("../src/pages/admin/channels/all-channel-models-panel");
const { AdminProvider } = await import("../src/pages/admin/admin-context");
const { http } = await import("../src/services/api/request");

let get: ReturnType<typeof spyOn>;
let put: ReturnType<typeof spyOn>;

beforeEach(() => {
    get = spyOn(http, "get");
    put = spyOn(http, "put").mockResolvedValue({ order: [] });
});

afterEach(() => {
    get.mockRestore();
    put.mockRestore();
    document.body.innerHTML = "";
});

afterAll(() => {
    for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
    }
});

async function flush() {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

test("getModelGroupOrder 失败时禁用新建分组与目录排序，重试成功后恢复可用", async () => {
    let orderAttempts = 0;
    get.mockImplementation(async (path) => {
        if (path === "/admin/references") return { users: [], channels: [] };
        if (path === "/plugins/catalog") return { providers: [] };
        if (path === "/admin/channel-models") return { models: [] };
        if (path === "/admin/model-group-order") {
            orderAttempts += 1;
            if (orderAttempts === 1) throw new Error("network down");
            return { order: ["视频分组"] };
        }
        throw new Error(`Unexpected GET: ${path}`);
    });

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => {
        root.render(
            <ConfigProvider>
                <App>
                    <MemoryRouter>
                        <AdminProvider>
                            <AllChannelModelsPanel channels={[]} health={new Map()} healthLoading={false} onChanged={async () => {}} onOpenChannel={() => {}} />
                        </AdminProvider>
                    </MemoryRouter>
                </App>
            </ConfigProvider>,
        );
    });
    await flush();

    const findButton = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.includes(label));

    expect(findButton("新建分组")?.disabled).toBe(true);
    expect(findButton("目录排序")?.disabled).toBe(true);
    const retryButton = findButton("分组排序加载失败，重试");
    expect(retryButton).toBeTruthy();

    await act(async () => {
        retryButton!.click();
    });
    await flush();

    expect(orderAttempts).toBe(2);
    expect(findButton("新建分组")?.disabled).toBe(false);
    expect(findButton("目录排序")?.disabled).toBe(false);
    expect(findButton("分组排序加载失败，重试")).toBeUndefined();
    expect(put).not.toHaveBeenCalled();

    await act(async () => {
        root.unmount();
    });
});
