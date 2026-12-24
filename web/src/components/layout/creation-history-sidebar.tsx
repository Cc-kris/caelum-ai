import { useInfiniteQuery } from "@tanstack/react-query";
import { App, Button, Dropdown, Input } from "antd";
import { ChevronDown, ChevronUp, Download, FileText, Image as ImageIcon, LoaderCircle, MoreHorizontal, PanelLeftClose, PanelsTopLeft, Pencil, Plus, Search, Trash2, Video } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { AppModal } from "@/components/ui/product/app-modal";
import { useCreationSidebarHistory } from "@/hooks/use-creation-sidebar-history";
import { useMediaQuery } from "@/hooks/use-media-query";
import { localForageStorageForScope } from "@/lib/localforage-storage";
import { getActiveUserScope } from "@/lib/user-scope";
import { cn } from "@/lib/utils";
import { loadCanvasProjectPage } from "@/lib/workspace-route-modules";
import { workspacePagePath } from "@/lib/workspace-routes";
import { useRecentCanvases } from "@/pages/create/creation-recent-canvases";
import { displayCreationPrompt } from "@/pages/create/creation-references";
import type { CreationConversation } from "@/pages/create/creation-types";
import { creationBucketLabels, creationConversationBucket, downloadCreationConversation } from "@/pages/create/creation-workspace-history";
import { listRemoteCanvasProjectsPage, type CanvasLibrarySummary } from "@/services/api/user-data";
import { readCreationConversationSnapshot, subscribeCreationConversationSnapshot, writeCreationConversationSnapshot } from "@/services/creation-conversation-snapshot";
import { persistableCreationConversations, removeCreationConversationSnapshot, saveCreationConversations, updateCreationConversationSnapshot } from "@/services/creation-conversation-store";
import { CREATION_HISTORY_SYNC_KEY } from "@/services/creation-history-sync";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { resolveBackendApiUrl } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasNodeType } from "@/types/canvas";

import "./creation-history-sidebar.css";

export const CREATION_SIDEBAR_COLLAPSED_KEY = "caelum:create-sidebar-collapsed";
const CREATION_SIDEBAR_COLLAPSED_EVENT = "caelum:create-sidebar-collapsed-change";
const PAGE_SIZE = 5;
const SEARCH_DEBOUNCE_MS = 300;
const conversationIcons = { video: Video, image: ImageIcon, text: FileText };

export interface CreationHistorySidebarProps {
    collapsed: boolean;
    mobileOpen: boolean;
    onCloseMobile: () => void;
    onCollapse: () => void;
}

export function readCreationSidebarCollapsed(): boolean {
    try {
        return typeof window !== "undefined" && window.localStorage.getItem(CREATION_SIDEBAR_COLLAPSED_KEY) === "1";
    } catch {
        return false;
    }
}

export function writeCreationSidebarCollapsed(collapsed: boolean): void {
    try {
        if (typeof window !== "undefined") {
            window.localStorage.setItem(CREATION_SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
            window.dispatchEvent(new Event(CREATION_SIDEBAR_COLLAPSED_EVENT));
        }
    } catch {
        // localStorage 不可用时保留当前内存状态，不能阻断侧栏交互。
    }
}

function subscribeCreationSidebarCollapsed(listener: () => void): () => void {
    if (typeof window === "undefined") return () => {};
    const handleStorage = (event: StorageEvent) => {
        if (event.key === null || event.key === CREATION_SIDEBAR_COLLAPSED_KEY) listener();
    };
    window.addEventListener(CREATION_SIDEBAR_COLLAPSED_EVENT, listener);
    window.addEventListener("storage", handleStorage);
    return () => {
        window.removeEventListener(CREATION_SIDEBAR_COLLAPSED_EVENT, listener);
        window.removeEventListener("storage", handleStorage);
    };
}

export function useCreationSidebarCollapsed(): boolean {
    return useSyncExternalStore(subscribeCreationSidebarCollapsed, readCreationSidebarCollapsed, () => false);
}

async function persistCreationSnapshot(scope: string, next: CreationConversation[], deletedId?: string): Promise<void> {
    if (getActiveUserScope() !== scope) throw new Error("账号已切换");
    const storage = localForageStorageForScope(scope);
    const syncedRaw = await storage.getItem(CREATION_HISTORY_SYNC_KEY);
    if (getActiveUserScope() !== scope) throw new Error("账号已切换");
    if (syncedRaw) {
        const envelope = JSON.parse(syncedRaw) as { version?: number; conversations?: unknown[]; deleted?: string[]; [key: string]: unknown };
        if (envelope.version !== 1 || !Array.isArray(envelope.conversations)) {
            throw new Error("创作对话同步缓存无效");
        }
        const deleted = Array.isArray(envelope.deleted) ? [...envelope.deleted] : [];
        if (deletedId && !deleted.includes(deletedId)) deleted.push(deletedId);
        await storage.setItem(
            CREATION_HISTORY_SYNC_KEY,
            JSON.stringify({
                ...envelope,
                conversations: persistableCreationConversations(next),
                deleted,
            }),
        );
        return;
    }
    await saveCreationConversations(next);
}

function SidebarSection({ title, action, children, loading }: { title: string; action?: ReactNode; children: ReactNode; loading?: boolean }) {
    return (
        <section className="creation-history-sidebar-section" aria-label={title} aria-busy={loading || undefined}>
            <header className="creation-history-sidebar-heading">
                <h2>{title}</h2>
                {action}
            </header>
            {children}
        </section>
    );
}

function SidebarSkeleton() {
    return (
        <div className="creation-history-sidebar-list" aria-hidden="true">
            {Array.from({ length: PAGE_SIZE }, (_, index) => (
                <div className="creation-history-sidebar-skeleton" key={index}>
                    <span />
                    <span />
                </div>
            ))}
        </div>
    );
}

function SidebarPagination({ hasMore, expanded, loading, failed, onMore, onCollapse }: { hasMore: boolean; expanded: boolean; loading?: boolean; failed?: boolean; onMore: () => void; onCollapse: () => void }) {
    const { t } = useTranslation();
    if (!hasMore && !expanded && !failed) return null;
    return (
        <div className="creation-history-sidebar-pagination">
            {hasMore || failed ? (
                <button type="button" className="creation-history-sidebar-more-btn" onClick={onMore} disabled={loading}>
                    {loading ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
                    <span>{t(loading ? "nav.sidebar.loading" : failed ? "common.retry" : "nav.sidebar.loadMore")}</span>
                </button>
            ) : (
                <span />
            )}
            {expanded ? (
                <button type="button" className="creation-history-sidebar-more-btn" onClick={onCollapse} disabled={loading}>
                    <ChevronUp aria-hidden="true" />
                    <span>{t("nav.sidebar.showLess")}</span>
                </button>
            ) : null}
        </div>
    );
}

function CanvasThumbnail({ project }: { project: CanvasLibrarySummary }) {
    const image = project.previewNodes.find((node) => node.type === CanvasNodeType.Image && (node.metadata?.storageKey || node.metadata?.previewContent || node.metadata?.content));
    const fallback = <PanelsTopLeft aria-hidden="true" />;
    return (
        <span className="creation-history-sidebar-thumb" aria-hidden="true">
            {image ? (
                <CachedResourceImage storageKey={image.metadata?.storageKey} src={resolveBackendApiUrl(image.metadata?.previewContent || image.metadata?.content || "")} variant="thumbnail" alt="" loading="lazy" decoding="async" fallback={fallback} />
            ) : (
                fallback
            )}
        </span>
    );
}

function CreationHistorySidebarContent({
    userId,
    userDisplayName,
    mobileViewport,
    mobileOpen,
    onCloseMobile,
    onCollapse,
}: {
    userId: string;
    userDisplayName: string;
    mobileViewport: boolean;
    mobileOpen: boolean;
    onCloseMobile: () => void;
    onCollapse: () => void;
}) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const navigate = useNavigate();
    const assistantName = useAppearanceStore((state) => state.appearance.brandName);
    const hydrated = useUserStore((state) => state.hydrated);

    const [keyword, setKeyword] = useState("");
    const [debouncedKeyword, setDebouncedKeyword] = useState("");
    const [convVisibleCount, setConvVisibleCount] = useState(PAGE_SIZE);
    const [canvasVisibleCount, setCanvasVisibleCount] = useState(PAGE_SIZE);
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
    const [pendingDelete, setPendingDelete] = useState<CreationConversation | null>(null);
    const [deleting, setDeleting] = useState(false);

    const renameInputRef = useRef<HTMLInputElement>(null);
    const skipRenameCommitRef = useRef(false);
    const loadingMoreCanvasRef = useRef(false);

    useEffect(() => {
        const trimmed = keyword.trim();
        if (!trimmed) {
            setDebouncedKeyword("");
            return;
        }
        const timer = window.setTimeout(() => {
            setDebouncedKeyword(trimmed);
        }, SEARCH_DEBOUNCE_MS);
        return () => window.clearTimeout(timer);
    }, [keyword]);

    useEffect(() => {
        setConvVisibleCount(PAGE_SIZE);
        setCanvasVisibleCount(PAGE_SIZE);
    }, [debouncedKeyword]);

    useEffect(() => {
        if (!mobileViewport || !mobileOpen || pendingDelete) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !event.defaultPrevented) {
                onCloseMobile();
            }
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [mobileViewport, mobileOpen, pendingDelete, onCloseMobile]);

    const history = useCreationSidebarHistory(userId);
    const readSnapshot = useCallback(() => readCreationConversationSnapshot<CreationConversation>(userId), [userId]);
    const fullConversations = useSyncExternalStore(subscribeCreationConversationSnapshot, readSnapshot, readSnapshot);

    const conversationMap = useMemo(() => {
        const map = new Map<string, CreationConversation>();
        for (const conversation of fullConversations || []) {
            map.set(conversation.id, conversation);
        }
        return map;
    }, [fullConversations]);

    const filteredConversations = useMemo(() => {
        const query = debouncedKeyword.toLowerCase();
        if (!query) return history.items;
        return history.items.filter((item) => {
            const full = conversationMap.get(item.id);
            const parts = [item.title || t("create.conversation.untitled")];
            if (full) {
                for (const msg of full.messages) {
                    if (msg.content) parts.push(msg.content);
                    const displayed = displayCreationPrompt(msg.content, msg.references || []);
                    if (displayed && displayed !== msg.content) parts.push(displayed);
                }
            }
            return parts.join(" ").toLowerCase().includes(query);
        });
    }, [conversationMap, debouncedKeyword, history.items, t]);

    const visibleConversations = useMemo(() => filteredConversations.slice(0, convVisibleCount), [filteredConversations, convVisibleCount]);

    const handleRequireLogin = useCallback(() => {
        navigate("/login");
    }, [navigate]);
    const recentCanvases = useRecentCanvases(handleRequireLogin);

    const canvasQuery = useInfiniteQuery({
        queryKey: ["canvas-library", userId, "sidebar", "updated", debouncedKeyword],
        queryFn: ({ pageParam, signal }) =>
            listRemoteCanvasProjectsPage({
                page: pageParam,
                pageSize: PAGE_SIZE,
                sort: "updated",
                q: debouncedKeyword || undefined,
                signal,
            }),
        initialPageParam: 1,
        getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
        enabled: hydrated,
    });

    const canvases = useMemo(() => {
        const unique = new Map<string, CanvasLibrarySummary>();
        for (const page of canvasQuery.data?.pages ?? []) {
            for (const project of page.projects) {
                if (!unique.has(project.id)) unique.set(project.id, project);
            }
        }
        return [...unique.values()];
    }, [canvasQuery.data]);

    const loadMoreCanvases = async () => {
        if (canvasQuery.isFetching || loadingMoreCanvasRef.current) return;
        if (canvases.length >= canvasVisibleCount + PAGE_SIZE || !canvasQuery.hasNextPage) {
            setCanvasVisibleCount((count) => count + PAGE_SIZE);
            return;
        }
        loadingMoreCanvasRef.current = true;
        try {
            const result = await canvasQuery.fetchNextPage();
            if (!result.isError) setCanvasVisibleCount((count) => count + PAGE_SIZE);
        } finally {
            loadingMoreCanvasRef.current = false;
        }
    };

    const preloadCanvas = () => {
        void loadCanvasProjectPage().catch(() => undefined);
    };

    const beginRename = (conversationId: string) => {
        skipRenameCommitRef.current = false;
        setMenuOpenId(null);
        setRenamingId(conversationId);
    };

    const cancelRename = () => {
        skipRenameCommitRef.current = true;
        setRenamingId(null);
    };

    const commitRename = async (conversationId: string, originalTitle: string) => {
        const shouldSkip = skipRenameCommitRef.current;
        skipRenameCommitRef.current = false;
        const nextTitle = (renameInputRef.current?.value.trim() || "").slice(0, 120);
        setRenamingId(null);
        if (shouldSkip || !nextTitle || nextTitle === originalTitle.trim()) return;

        const previous = readCreationConversationSnapshot<CreationConversation>(userId);
        if (!previous) return;
        const next = updateCreationConversationSnapshot(previous, conversationId, (item) => ({ ...item, title: nextTitle }));
        writeCreationConversationSnapshot(userId, next);
        try {
            await persistCreationSnapshot(userId, next);
        } catch (error) {
            if (getActiveUserScope() === userId) {
                writeCreationConversationSnapshot(userId, previous);
                message.error(error instanceof Error ? error.message : t("create.page.renameFailed"));
            }
        }
    };

    const handleExport = (conversationId: string) => {
        const full = conversationMap.get(conversationId);
        if (!full) return;
        downloadCreationConversation(full, assistantName, userDisplayName || t("create.message.you"));
        message.success(t("create.history.exported"));
    };

    const handleConfirmDelete = async () => {
        if (!pendingDelete || deleting) return;
        const target = pendingDelete;
        const previous = readCreationConversationSnapshot<CreationConversation>(userId);
        if (!previous) {
            setPendingDelete(null);
            return;
        }
        setDeleting(true);
        try {
            const remaining = removeCreationConversationSnapshot(previous, target.id);
            writeCreationConversationSnapshot(userId, remaining);
            await persistCreationSnapshot(userId, remaining, target.id);
            if (getActiveUserScope() !== userId) return;
            setPendingDelete(null);
            message.success(t("create.page.deleted"));
            if (target.id === history.activeId) {
                navigate("/?conversation=new", { replace: true });
            }
            if (mobileViewport) onCloseMobile();
        } catch (error) {
            if (getActiveUserScope() === userId) {
                writeCreationConversationSnapshot(userId, previous);
                message.error(error instanceof Error ? error.message : t("create.page.deleteFailed"));
            }
        } finally {
            setDeleting(false);
        }
    };

    const deleteTitle = useMemo(() => {
        if (!pendingDelete) return "";
        const raw = pendingDelete.title.trim() || t("create.conversation.untitled");
        return raw.length > 32 ? `${raw.slice(0, 32)}...` : raw;
    }, [pendingDelete, t]);

    return (
        <div className="creation-history-sidebar-inner">
            <header className="creation-history-sidebar-header">
                <span className="creation-history-sidebar-brand">{t("create.history.title")}</span>
                <button type="button" className="product-icon-button creation-history-sidebar-collapse" aria-label={t("shell.collapseSidebar")} title={t("shell.collapseSidebar")} onClick={mobileViewport ? onCloseMobile : onCollapse}>
                    <PanelLeftClose className="size-4" strokeWidth={1.65} aria-hidden="true" />
                </button>
            </header>

            <div className="creation-history-sidebar-toolbar">
                <Input
                    className="creation-history-sidebar-search"
                    prefix={<Search className="size-3.5" aria-hidden="true" />}
                    allowClear
                    value={keyword}
                    onChange={(event) => setKeyword(event.target.value)}
                    placeholder={t("create.history.searchPlaceholder")}
                    aria-label={t("create.history.searchLabel")}
                />
                <div className="creation-history-sidebar-actions">
                    <Link
                        to="/?conversation=new"
                        className={cn("creation-history-sidebar-action-btn", !history.canSelect && "is-disabled")}
                        aria-disabled={!history.canSelect || undefined}
                        title={t(history.canSelect ? "nav.sidebar.newConversation" : "nav.sidebar.switchUnavailable")}
                        onClick={(event) => {
                            if (!history.canSelect) event.preventDefault();
                            else if (mobileViewport) onCloseMobile();
                        }}
                    >
                        <Plus className="size-3.5" aria-hidden="true" />
                        <span>{t("nav.sidebar.newConversation")}</span>
                    </Link>
                    <button
                        type="button"
                        className="creation-history-sidebar-action-btn"
                        disabled={!recentCanvases.sessionHydrated || !recentCanvases.canvasHydrated || recentCanvases.creating}
                        onPointerEnter={preloadCanvas}
                        onFocus={preloadCanvas}
                        onClick={() => {
                            void recentCanvases.createCanvas();
                            if (mobileViewport) onCloseMobile();
                        }}
                    >
                        {recentCanvases.creating ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : <PanelsTopLeft className="size-3.5" aria-hidden="true" />}
                        <span>{t(recentCanvases.creating ? "create.recent.creating" : "create.recent.create")}</span>
                    </button>
                </div>
            </div>

            <div className="creation-history-sidebar-scroll creation-scrollbar">
                <SidebarSection title={t("nav.sidebar.conversations")} loading={history.loading}>
                    {history.loading ? <SidebarSkeleton /> : null}
                    {history.error ? (
                        <div className="creation-history-sidebar-state" role="alert">
                            <span>{t("nav.sidebar.historyFailed")}</span>
                            <button type="button" className="creation-history-sidebar-more-btn" disabled={history.loading} onClick={history.refetch}>
                                {t("common.retry")}
                            </button>
                        </div>
                    ) : null}
                    {visibleConversations.length > 0 ? (
                        <ul className="creation-history-sidebar-list" aria-label={t("create.history.listLabel")}>
                            {visibleConversations.flatMap((item, index) => {
                                const bucket = creationConversationBucket(item.updatedAt);
                                const prevBucket = index > 0 ? creationConversationBucket(visibleConversations[index - 1].updatedAt) : null;
                                const showGroupHead = !debouncedKeyword && (index === 0 || bucket !== prevBucket);
                                const current = item.id === history.activeId;
                                const disabled = !current && !history.canSelect;
                                const Icon = conversationIcons[item.mode];
                                const title = item.title || t("create.conversation.untitled");
                                const full = conversationMap.get(item.id);
                                return [
                                    showGroupHead ? (
                                        <li key={`${item.id}-group`} className="creation-history-sidebar-group-head">
                                            <h3>{creationBucketLabels[bucket]}</h3>
                                        </li>
                                    ) : null,
                                    <li key={item.id} className="creation-history-sidebar-list-item">
                                        {renamingId === item.id ? (
                                            <div className="creation-history-sidebar-rename">
                                                <input
                                                    ref={renameInputRef}
                                                    className="creation-history-sidebar-rename-input"
                                                    defaultValue={title}
                                                    aria-label={t("create.history.renameLabel")}
                                                    autoFocus
                                                    onFocus={(event) => event.currentTarget.select()}
                                                    onKeyDown={(event) => {
                                                        if (event.key === "Enter") {
                                                            event.preventDefault();
                                                            event.currentTarget.blur();
                                                        } else if (event.key === "Escape") {
                                                            event.preventDefault();
                                                            cancelRename();
                                                        }
                                                    }}
                                                    onBlur={() => void commitRename(item.id, title)}
                                                />
                                            </div>
                                        ) : (
                                            <div className={cn("creation-history-sidebar-row", current && "is-active", menuOpenId === item.id && "is-menu-open")}>
                                                <Link
                                                    to={`/?conversation=${encodeURIComponent(item.id)}`}
                                                    className="creation-history-sidebar-item"
                                                    aria-current={current ? "page" : undefined}
                                                    aria-disabled={disabled || undefined}
                                                    title={disabled ? t("nav.sidebar.switchUnavailable") : title}
                                                    onClick={(event) => {
                                                        if (disabled) {
                                                            event.preventDefault();
                                                        } else {
                                                            setMenuOpenId(null);
                                                            if (mobileViewport) onCloseMobile();
                                                        }
                                                    }}
                                                >
                                                    <span className="creation-history-sidebar-thumb" role="img" aria-label={t(`create.mode.${item.mode}`)}>
                                                        <Icon aria-hidden="true" />
                                                    </span>
                                                    <span className="creation-history-sidebar-title">{title}</span>
                                                </Link>
                                                <Dropdown
                                                    trigger={["click"]}
                                                    placement="bottomRight"
                                                    open={menuOpenId === item.id}
                                                    onOpenChange={(open) => setMenuOpenId(open ? item.id : null)}
                                                    overlayClassName="creation-history-menu-overlay"
                                                    menu={{
                                                        items: [
                                                            { key: "rename", label: t("create.history.rename"), icon: <Pencil className="size-3.5" aria-hidden="true" />, disabled: !full },
                                                            { key: "export", label: t("create.history.export"), icon: <Download className="size-3.5" aria-hidden="true" />, disabled: !full },
                                                            { key: "delete", label: t("create.history.delete"), danger: true, icon: <Trash2 className="size-3.5" aria-hidden="true" />, disabled: !full },
                                                        ],
                                                        onClick: ({ key, domEvent }) => {
                                                            domEvent.stopPropagation();
                                                            setMenuOpenId(null);
                                                            if (key === "rename") {
                                                                beginRename(item.id);
                                                            } else if (key === "export") {
                                                                handleExport(item.id);
                                                            } else if (full) {
                                                                setPendingDelete(full);
                                                            }
                                                        },
                                                    }}
                                                >
                                                    <button
                                                        type="button"
                                                        className={cn("creation-history-sidebar-row-more", menuOpenId === item.id && "is-open")}
                                                        aria-label={t("create.history.moreActions", { title })}
                                                        onClick={(event) => {
                                                            event.preventDefault();
                                                            event.stopPropagation();
                                                        }}
                                                    >
                                                        <MoreHorizontal className="size-3.5" aria-hidden="true" />
                                                    </button>
                                                </Dropdown>
                                            </div>
                                        )}
                                    </li>,
                                ];
                            })}
                        </ul>
                    ) : !history.loading && !history.error ? (
                        <p className="creation-history-sidebar-state">{debouncedKeyword ? t("create.history.noMatch") : t("nav.sidebar.noConversations")}</p>
                    ) : null}
                    <SidebarPagination hasMore={filteredConversations.length > convVisibleCount} expanded={convVisibleCount > PAGE_SIZE} onMore={() => setConvVisibleCount((count) => count + PAGE_SIZE)} onCollapse={() => setConvVisibleCount(PAGE_SIZE)} />
                </SidebarSection>

                <SidebarSection
                    title={t("nav.sidebar.canvases")}
                    loading={canvasQuery.isPending || canvasQuery.isFetchingNextPage}
                    action={
                        <Link to="/canvas" className="creation-history-sidebar-all" onClick={() => mobileViewport && onCloseMobile()}>
                            {t("nav.sidebar.viewAll")}
                        </Link>
                    }
                >
                    {canvasQuery.isPending ? (
                        <SidebarSkeleton />
                    ) : canvases.length > 0 ? (
                        <ul className="creation-history-sidebar-list">
                            {canvases.slice(0, canvasVisibleCount).map((project) => (
                                <li key={project.id} className="creation-history-sidebar-list-item">
                                    <Link
                                        to={`/canvas/${project.id}`}
                                        className="creation-history-sidebar-item"
                                        title={project.title || t("create.recent.untitledCanvas")}
                                        onClick={() => mobileViewport && onCloseMobile()}
                                        onPointerEnter={preloadCanvas}
                                        onFocus={preloadCanvas}
                                    >
                                        <CanvasThumbnail project={project} />
                                        <span className="creation-history-sidebar-title">{project.title || t("create.recent.untitledCanvas")}</span>
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    {canvasQuery.isError ? (
                        <div className="creation-history-sidebar-state" role="alert">
                            <span>{t("nav.sidebar.canvasesFailed")}</span>
                            {!canvasQuery.isFetchNextPageError ? (
                                <button type="button" className="creation-history-sidebar-more-btn" disabled={canvasQuery.isFetching} onClick={() => void canvasQuery.refetch()}>
                                    {t("common.retry")}
                                </button>
                            ) : null}
                        </div>
                    ) : !canvasQuery.isPending && !canvases.length ? (
                        <p className="creation-history-sidebar-state">{debouncedKeyword ? t("create.history.noMatch") : t("nav.sidebar.noCanvases")}</p>
                    ) : null}
                    <SidebarPagination
                        hasMore={canvases.length > canvasVisibleCount || Boolean(canvasQuery.hasNextPage)}
                        expanded={canvasVisibleCount > PAGE_SIZE}
                        loading={canvasQuery.isFetching}
                        failed={canvasQuery.isFetchNextPageError}
                        onMore={() => void loadMoreCanvases()}
                        onCollapse={() => setCanvasVisibleCount(PAGE_SIZE)}
                    />
                </SidebarSection>
            </div>

            <AppModal
                open={Boolean(pendingDelete)}
                title={t("create.page.deleteTitle")}
                className="workspace-modal workspace-modal-compact"
                onCancel={() => {
                    if (!deleting) setPendingDelete(null);
                }}
                footer={[
                    <Button key="cancel" disabled={deleting} onClick={() => setPendingDelete(null)}>
                        {t("create.page.deleteKeep")}
                    </Button>,
                    <Button key="delete" type="primary" danger loading={deleting} onClick={() => void handleConfirmDelete()}>
                        {t("create.history.delete")}
                    </Button>,
                ]}
            >
                <p className="creation-history-sidebar-delete-copy">{t("create.page.deleteContent", { title: deleteTitle })}</p>
            </AppModal>
        </div>
    );
}

export function CreationHistorySidebar({ collapsed, mobileOpen, onCloseMobile, onCollapse }: CreationHistorySidebarProps) {
    const { t } = useTranslation();
    const { pathname } = useLocation();
    const user = useUserStore((state) => state.user);
    const mobileViewport = useMediaQuery("(max-width: 1023px)");
    const pagePath = workspacePagePath(pathname);
    const isCreateRoute = pagePath === "/" || pagePath === "/create";

    if (!user?.id || !isCreateRoute) return null;

    const isHidden = mobileViewport ? !mobileOpen : collapsed;

    return (
        <>
            {mobileViewport && mobileOpen ? <button type="button" className="creation-history-sidebar-scrim" aria-label={t("shell.collapseSidebar")} onClick={onCloseMobile} /> : null}
            <aside
                className={cn("creation-history-sidebar", collapsed && !mobileViewport && "is-collapsed", mobileViewport && "is-mobile", mobileViewport && mobileOpen && "is-mobile-open")}
                aria-label={t("create.history.title")}
                aria-hidden={isHidden || undefined}
                inert={isHidden || undefined}
            >
                <CreationHistorySidebarContent key={user.id} userId={user.id} userDisplayName={user.displayName || user.username || ""} mobileViewport={mobileViewport} mobileOpen={mobileOpen} onCloseMobile={onCloseMobile} onCollapse={onCollapse} />
            </aside>
        </>
    );
}
