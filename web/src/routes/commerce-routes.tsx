import { Button } from "antd";
import { Suspense, type ComponentType, type ReactNode } from "react";
import { useNavigate, useParams, type RouteObject } from "react-router";

import { RequireAuth } from "@/components/auth/require-auth";
import { RequireFeature } from "@/components/auth/require-feature";
import { registerShopPagePreloader } from "@/components/layout/commerce-sidebar-nav";
import { WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceState } from "@/components/layout/workspace-state";
import { WorkspaceRouteLoader } from "@/components/ui/aceternity/full-screen-loader";
import type { CommerceFeatureFlags } from "@/lib/commerce-route-scope";
import { preloadableLazy } from "@/lib/preloadable-lazy";
import { workspaceRoutePages } from "@/lib/workspace-route-modules";
import { CanvasRefreshShell } from "@/pages/canvas/canvas-refresh-shell";
import { useUserStore } from "@/stores/use-user-store";

export interface CommerceRoutePlaceholderProps {
    title: string;
    path: string;
    description?: string;
    showSection?: boolean;
}

/** Phase 1 占位页组件；Phase 3~5 各业务模块上线后逐页替换为真实组件。 */
export function CommerceRoutePlaceholder({ title, path, description, showSection = false }: CommerceRoutePlaceholderProps) {
    const navigate = useNavigate();
    const { section, tab } = useParams<{ section?: string; tab?: string }>();
    const suffix = showSection ? section || tab : undefined;
    const resolvedPath = suffix ? `${path} (${suffix})` : path;
    return (
        <WorkspacePage>
            <WorkspaceState
                kind="first-use"
                icon="settings"
                title={title}
                description={description ?? `路由 ${resolvedPath} 已就绪，业务页面正在分阶段接入中。`}
                action={
                    <Button type="primary" onClick={() => navigate("/shop")}>
                        返回电商工作台
                    </Button>
                }
            />
        </WorkspacePage>
    );
}

function createPlaceholderLoader(title: string, path: string, options?: { showSection?: boolean }): () => Promise<{ default: ComponentType }> {
    const PlaceholderPage: ComponentType = () => <CommerceRoutePlaceholder title={title} path={path} showSection={options?.showSection} />;
    return () => Promise.resolve({ default: PlaceholderPage });
}

type CommerceGuardFeatureKey = "shopWorkflowsEnabled" | "douyinHotEnabled";

const COMMERCE_GUARD_META: Record<CommerceGuardFeatureKey, { label: string; backTo: string; backLabel: string }> = {
    shopWorkflowsEnabled: { label: "电商画布", backTo: "/canvas", backLabel: "前往自由画布" },
    douyinHotEnabled: { label: "抖音爆款视频中心", backTo: "/shop", backLabel: "返回电商工作台" },
};

/**
 * 电商子功能临时守卫（仅读取 CommerceFeatureFlags，兼容 CE-015 合并前后）。
 * CE-015 合入 FeatureAvailability/FeatureKey 后，可替换为 <RequireFeature feature={feature}>。
 */
function CommerceFeatureGuard({ feature, children }: { feature: CommerceGuardFeatureKey; children: ReactNode }) {
    const navigate = useNavigate();
    const features = useUserStore((state) => state.features) as CommerceFeatureFlags;
    if (!features[feature]) {
        const meta = COMMERCE_GUARD_META[feature];
        return (
            <WorkspacePage>
                <WorkspaceState
                    kind="forbidden"
                    icon="settings"
                    title={`${meta.label}暂未开放`}
                    description="当前功能已由平台管理员关闭。"
                    action={
                        <Button type="primary" onClick={() => navigate(meta.backTo, { replace: true })}>
                            {meta.backLabel}
                        </Button>
                    }
                />
            </WorkspacePage>
        );
    }
    return children;
}

export const commerceRouteLoaders = {
    "/shop": () => import("@/pages/shop/home"),
    "/shop/image": createPlaceholderLoader("电商生图与精细换装", "/shop/image"),
    "/shop/detail": createPlaceholderLoader("商业主图与详情页", "/shop/detail"),
    "/shop/batch": createPlaceholderLoader("批量生图", "/shop/batch"),
    "/shop/covers": createPlaceholderLoader("封面制作工作室", "/shop/covers"),
    "/shop/video": createPlaceholderLoader("爆款视频 1:1 换品复刻", "/shop/video"),
    "/shop/script": createPlaceholderLoader("电商带货剧本", "/shop/script"),
    "/shop/hot": createPlaceholderLoader("抖音爆款视频中心", "/shop/hot"),
    "/shop/canvas": () => import("@/pages/shop/canvas"),
    "/shop/works": createPlaceholderLoader("电商作品库", "/shop/works"),
    "/marketing": createPlaceholderLoader("多平台营销发布工作台", "/marketing", { showSection: true }),
};

const ShopHomePage = preloadableLazy(commerceRouteLoaders["/shop"]);
const ShopImagePage = preloadableLazy(commerceRouteLoaders["/shop/image"]);
const ShopDetailPage = preloadableLazy(commerceRouteLoaders["/shop/detail"]);
const ShopBatchPage = preloadableLazy(commerceRouteLoaders["/shop/batch"]);
const ShopCoversPage = preloadableLazy(commerceRouteLoaders["/shop/covers"]);
const ShopVideoPage = preloadableLazy(commerceRouteLoaders["/shop/video"]);
const ShopScriptPage = preloadableLazy(commerceRouteLoaders["/shop/script"]);
const ShopHotPage = preloadableLazy(commerceRouteLoaders["/shop/hot"]);
const ShopCanvasPage = preloadableLazy(commerceRouteLoaders["/shop/canvas"]);
const ShopWorksPage = preloadableLazy(commerceRouteLoaders["/shop/works"]);
const MarketingPage = preloadableLazy(commerceRouteLoaders["/marketing"]);
const CanvasProjectPage = workspaceRoutePages.canvasProject;

const shopPreloadTargets: Record<keyof typeof commerceRouteLoaders, { preload: () => Promise<unknown> }> = {
    "/shop": ShopHomePage,
    "/shop/image": ShopImagePage,
    "/shop/detail": ShopDetailPage,
    "/shop/batch": ShopBatchPage,
    "/shop/covers": ShopCoversPage,
    "/shop/video": ShopVideoPage,
    "/shop/script": ShopScriptPage,
    "/shop/hot": ShopHotPage,
    "/shop/canvas": ShopCanvasPage,
    "/shop/works": ShopWorksPage,
    "/marketing": MarketingPage,
};

function normalizeShopPreloadPath(path: string): string {
    const base = path.split(/[?#]/, 1)[0] || "";
    const trimmed = base.length > 1 ? base.replace(/\/+$/, "") : base;
    if (trimmed.startsWith("/marketing/")) return "/marketing";
    return trimmed;
}

/** 命中对应 loader 预取电商页面 chunk，供侧栏悬停/聚焦复用。 */
export function preloadShopPage(path: string): void {
    const normalized = normalizeShopPreloadPath(path);
    if (normalized.startsWith("/shop/canvas/")) {
        void workspaceRoutePages.canvasProject.preload().catch(() => undefined);
        return;
    }
    const target = shopPreloadTargets[normalized as keyof typeof commerceRouteLoaders];
    if (!target) return;
    void target.preload().catch(() => undefined);
}

registerShopPagePreloader(preloadShopPage);

function deferredShop(element: ReactNode, fallback: ReactNode = <WorkspaceRouteLoader />) {
    return <Suspense fallback={fallback}>{element}</Suspense>;
}

/** 13 条前台电商与营销路由（展开挂载于 router.tsx 用户工作区 children）。 */
export const commerceRoutes: RouteObject[] = [
    { path: "/shop", element: <RequireAuth>{deferredShop(<ShopHomePage />)}</RequireAuth> },
    { path: "/shop/image", element: <RequireAuth>{deferredShop(<ShopImagePage />)}</RequireAuth> },
    { path: "/shop/detail", element: <RequireAuth>{deferredShop(<ShopDetailPage />)}</RequireAuth> },
    { path: "/shop/batch", element: <RequireAuth>{deferredShop(<ShopBatchPage />)}</RequireAuth> },
    { path: "/shop/covers", element: <RequireAuth>{deferredShop(<ShopCoversPage />)}</RequireAuth> },
    { path: "/shop/video", element: <RequireAuth>{deferredShop(<ShopVideoPage />)}</RequireAuth> },
    { path: "/shop/script", element: <RequireAuth>{deferredShop(<ShopScriptPage />)}</RequireAuth> },
    {
        path: "/shop/hot",
        element: (
            <RequireAuth>
                <CommerceFeatureGuard feature="douyinHotEnabled">{deferredShop(<ShopHotPage />)}</CommerceFeatureGuard>
            </RequireAuth>
        ),
    },
    {
        path: "/shop/canvas",
        element: (
            <RequireAuth>
                <RequireFeature feature="shopWorkflowsEnabled">{deferredShop(<ShopCanvasPage />)}</RequireFeature>
            </RequireAuth>
        ),
    },
    {
        path: "/shop/canvas/:id",
        element: <RequireAuth>{deferredShop(<CanvasProjectPage backTo="/shop/canvas" backLabel="返回工作流广场" />, <CanvasRefreshShell />)}</RequireAuth>,
    },
    { path: "/shop/works", element: <RequireAuth>{deferredShop(<ShopWorksPage />)}</RequireAuth> },
    { path: "/marketing", element: <RequireAuth>{deferredShop(<MarketingPage />)}</RequireAuth> },
    { path: "/marketing/:tab", element: <RequireAuth>{deferredShop(<MarketingPage />)}</RequireAuth> },
];
