import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { BannerAnnouncementsSlider } from "@/components/layout/banner-announcements-slider";
import { CaelumTopNav } from "@/components/layout/caelum-top-nav";
import { CommerceSidebarNav } from "@/components/layout/commerce-sidebar-nav";
import { CreationHistorySidebar, readCreationSidebarCollapsed, writeCreationSidebarCollapsed } from "@/components/layout/creation-history-sidebar";
import { GenerationSuccessNotifier } from "@/components/layout/generation-success-notifier";
import { ModelSetupGuide } from "@/components/layout/model-setup-guide";
import { WorkspaceStorageLimitNotice } from "@/components/layout/workspace-storage-limit-notice";
import { WorkspaceTopBarExtensionProvider } from "@/components/layout/workspace-top-bar-extension";
import { WorkspaceWalletHost } from "@/components/layout/workspace-wallet-modal";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useWorkspaceDocumentTitle } from "@/hooks/use-workspace-document-title";
import { isCommerceNonCanvasPath } from "@/lib/commerce-route-scope";
import { cn } from "@/lib/utils";
import { isCanvasEditorPath, isSpatialWorkbenchPath, workspacePagePath } from "@/lib/workspace-routes";
import { useUserStore } from "@/stores/use-user-store";

const WorkspaceCommandPalette = lazy(() => import("@/components/layout/workspace-command-palette").then((module) => ({ default: module.WorkspaceCommandPalette })));

export function CaelumAppShell({ children }: { children: ReactNode }) {
    const { pathname, search } = useLocation();
    const navigate = useNavigate();
    const userId = useUserStore((state) => state.user?.id);
    const mobileViewport = useMediaQuery("(max-width: 1023px)");
    const [creationSidebarCollapsed, setCreationSidebarCollapsed] = useState(readCreationSidebarCollapsed);
    const [creationMobileOpen, setCreationMobileOpen] = useState(false);
    const [commerceMobileOpen, setCommerceMobileOpen] = useState(false);
    const [paletteOpen, setPaletteOpen] = useState(false);
    useWorkspaceDocumentTitle();

    const pagePath = workspacePagePath(pathname);
    const dramaStudio = pagePath !== "/projects/new" && /^\/projects\/[^/]+(?:\/e\/[^/]+)?$/.test(pagePath);
    const params = new URLSearchParams(search);
    const episodeCut = dramaStudio && pagePath.includes("/e/") && params.get("tab") === "final" && !["cast", "inbox", "settings"].includes(params.get("view") ?? "");
    const hideChrome = pathname.startsWith("/admin") || isCanvasEditorPath(pathname) || dramaStudio;
    const showGlobalTopBar = !hideChrome;
    const spatialWorkbench = isSpatialWorkbenchPath(pathname);
    const creationWorkspace = pagePath === "/" || pagePath === "/create";
    const studioAurora = !hideChrome && !spatialWorkbench && !creationWorkspace && !pathname.startsWith("/login") && !pathname.startsWith("/register");
    const teamWorkspace = pathname === "/teams" || pathname.startsWith("/teams/");

    const showCreationSidebar = !hideChrome && Boolean(userId) && creationWorkspace;
    const showCommerceSidebar = !hideChrome && !showCreationSidebar && isCommerceNonCanvasPath(pathname);
    // 创作侧栏在桌面端展开时自带收起按钮，顶栏仅在侧栏已收起或移动端抽屉模式时提供展开入口，避免双折叠按钮。
    // 电商侧栏桌面端自带收起/展开按钮且内部管理宽度状态，仅在移动端由顶栏按钮控制抽屉开关。
    const hasSidebar = (showCreationSidebar && (mobileViewport || creationSidebarCollapsed)) || (showCommerceSidebar && mobileViewport);
    const sidebarOpen = showCreationSidebar ? (mobileViewport ? creationMobileOpen : !creationSidebarCollapsed) : showCommerceSidebar && mobileViewport ? commerceMobileOpen : false;

    useEffect(() => {
        setCreationMobileOpen(false);
        setCommerceMobileOpen(false);
    }, [pathname, search, mobileViewport]);

    const toggleSidebar = () => {
        if (showCreationSidebar) {
            if (mobileViewport) {
                setCreationMobileOpen((current) => !current);
                return;
            }
            setCreationSidebarCollapsed((current) => {
                const next = !current;
                writeCreationSidebarCollapsed(next);
                return next;
            });
            return;
        }
        if (showCommerceSidebar && mobileViewport) {
            setCommerceMobileOpen((current) => !current);
        }
    };

    const collapseCreationSidebar = () => {
        if (mobileViewport) {
            setCreationMobileOpen(false);
            return;
        }
        setCreationSidebarCollapsed(true);
        writeCreationSidebarCollapsed(true);
    };

    // ⌘K / Ctrl+K 全局呼出搜索面板。
    useEffect(() => {
        const handler = (event: KeyboardEvent) => {
            if (teamWorkspace) return;
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
                event.preventDefault();
                setPaletteOpen((open) => !open);
            }
        };
        window.addEventListener("keydown", handler);
        return () => window.removeEventListener("keydown", handler);
    }, [teamWorkspace]);

    useEffect(() => {
        const handleWorkspaceNavigation = (rawEvent: Event) => {
            const event = rawEvent as CustomEvent<{ to?: string }>;
            if (!event.detail?.to) return;
            event.preventDefault();
            navigate(event.detail.to);
        };
        window.addEventListener("workspace:navigate", handleWorkspaceNavigation);
        return () => window.removeEventListener("workspace:navigate", handleWorkspaceNavigation);
    }, [navigate]);

    return (
        <>
            <WorkspaceTopBarExtensionProvider>
                <div className={cn("app-workspace-shell flex h-dvh min-h-0 w-full flex-col overflow-hidden", spatialWorkbench && "is-spatial", creationWorkspace && "is-creation-workspace", studioAurora && "is-studio-aurora")}>
                    {showGlobalTopBar ? <BannerAnnouncementsSlider /> : null}
                    {showGlobalTopBar ? <CaelumTopNav hasSidebar={hasSidebar} sidebarOpen={sidebarOpen} onToggleSidebar={toggleSidebar} onOpenCommandPalette={() => setPaletteOpen(true)} /> : null}

                    <div className="app-workspace-main-row flex min-h-0 min-w-0 flex-1 overflow-hidden">
                        {showCreationSidebar ? (
                            <CreationHistorySidebar collapsed={creationSidebarCollapsed} mobileOpen={creationMobileOpen} onCloseMobile={() => setCreationMobileOpen(false)} onCollapse={collapseCreationSidebar} />
                        ) : showCommerceSidebar ? (
                            <CommerceSidebarNav mobileOpen={commerceMobileOpen} onMobileOpenChange={setCommerceMobileOpen} />
                        ) : null}

                        <div className="app-workspace-stage relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                            {creationWorkspace || studioAurora ? (
                                <div className={cn("creation-aurora-backdrop", studioAurora && "is-studio")} aria-hidden="true">
                                    <span className="creation-aurora-orb is-1" />
                                    <span className="creation-aurora-orb is-2" />
                                    <span className="creation-aurora-orb is-3" />
                                    <span className="creation-aurora-orb is-4" />
                                    <span className="creation-aurora-frost" />
                                </div>
                            ) : null}
                            <div className={cn("relative z-10 min-h-0 min-w-0 flex-1 overflow-hidden", showGlobalTopBar && "workspace-route-content")}>{children}</div>
                        </div>
                    </div>

                    {paletteOpen && !teamWorkspace ? (
                        <Suspense fallback={null}>
                            <WorkspaceCommandPalette open onClose={() => setPaletteOpen(false)} />
                        </Suspense>
                    ) : null}
                </div>
            </WorkspaceTopBarExtensionProvider>
            <WorkspaceWalletHost />
            <WorkspaceStorageLimitNotice />
            <GenerationSuccessNotifier />
            <ModelSetupGuide hidden={episodeCut || pathname === "/login" || pathname === "/register" || pathname.startsWith("/admin") || teamWorkspace} />
        </>
    );
}
