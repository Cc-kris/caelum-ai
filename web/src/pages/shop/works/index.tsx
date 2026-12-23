import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Checkbox, Input, Pagination, Skeleton, Tag, Tooltip } from "antd";
import { Archive, Clapperboard, Download, ExternalLink, FolderPlus, Film, Image as ImageIcon, Layers, Play, RefreshCw, Scissors, Search, Send, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceErrorState } from "@/components/layout/workspace-state";
import { AppModal } from "@/components/ui/product/app-modal";
import { EmptyState } from "@/components/ui/product/empty-state";
import { openMarketingPublish } from "@/lib/marketing-navigation";
import { ApiError } from "@/services/api/request";
import { resourceFileUrl } from "@/services/api/resources";
import { deleteShopWork, extractShopWorkReferences, listShopWorks, saveShopWorksToAssets, shopBatchDownloadUrl, type ShopWorkItem, type ShopWorkReferenceView, type ShopWorkTypeFilter } from "@/services/api/shop-works";
import { useUserStore } from "@/stores/use-user-store";

import { ClipStudioDrawer, formatDurationCompact, type ClipStudioAvailableVideo, type ClipStudioSeedSegment } from "../clip";
import { BatchDetailDrawer } from "./batch-detail-drawer";
import { DeleteConflictModal } from "./delete-conflict-modal";
import { classifyShopWorkMedia, resolveShopWorkPrimaryResourceId, validateClipSelection, validateMarketingSelection } from "./selection-guard";
import { WorkPreviewModal } from "./work-preview-modal";
import "./shop-works.css";

const PAGE_SIZE = 24;

const TYPE_TABS: Array<{ value: ShopWorkTypeFilter; label: string }> = [
    { value: "all", label: "全部" },
    { value: "image", label: "主图与生图" },
    { value: "detail", label: "详情页" },
    { value: "batch", label: "批量生图" },
    { value: "cover", label: "封面" },
    { value: "replication", label: "复刻视频" },
    { value: "clip", label: "抖音成片" },
];

const SOURCE_LABEL_MAP: Record<string, { label: string; color: string }> = {
    ecommerce: { label: "电商项目", color: "default" },
    shop_image: { label: "商拍生图", color: "blue" },
    shop_detail: { label: "详情页", color: "cyan" },
    shop_batch: { label: "批量生图", color: "purple" },
    shop_cover: { label: "封面", color: "geekblue" },
    video_replication: { label: "复刻视频", color: "magenta" },
    shop_clip: { label: "抖音成片", color: "gold" },
};

const STATUS_LABEL_MAP: Record<string, string> = {
    draft: "草稿",
    pending: "待处理",
    queued: "排队中",
    running: "进行中",
    succeeded: "已完成",
    completed: "已完成",
    partial_failed: "部分失败",
    failed: "失败",
    canceled: "已取消",
};

function workSelectionKey(item: Pick<ShopWorkItem, "sourceType" | "id">): string {
    return `${item.sourceType}:${item.id}`;
}

function triggerFileDownload(url: string, filename: string) {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noreferrer";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
}

function formatShortDate(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${m}-${d} ${hh}:${mm}`;
}

export default function ShopWorksPage() {
    const navigate = useNavigate();
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const [searchParams, setSearchParams] = useSearchParams();
    const userId = useUserStore((state) => state.user?.id || "");
    const shopClipEnabled = useUserStore((state) => state.features.shopClipEnabled);

    const [typeFilter, setTypeFilter] = useState<ShopWorkTypeFilter>("all");
    const [searchInput, setSearchInput] = useState("");
    const [debouncedQuery, setDebouncedQuery] = useState("");
    const [page, setPage] = useState(1);

    const [selectedMap, setSelectedMap] = useState<Record<string, ShopWorkItem>>({});
    const [savingAssets, setSavingAssets] = useState(false);

    const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
    const [previewItem, setPreviewItem] = useState<ShopWorkItem | null>(null);

    const [pendingDelete, setPendingDelete] = useState<ShopWorkItem | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [conflictState, setConflictState] = useState<{ title: string; references: ShopWorkReferenceView[] } | null>(null);

    const [clipDrawerOpen, setClipDrawerOpen] = useState(false);
    const [clipDrawerId, setClipDrawerId] = useState<string | null>(null);
    const [clipSeedSegments, setClipSeedSegments] = useState<ClipStudioSeedSegment[]>([]);

    const queryClipId = searchParams.get("clipId");
    const highlightId = searchParams.get("highlight");

    // Open Clip Studio automatically when navigating with ?clipId=...
    useEffect(() => {
        if (queryClipId) {
            setClipDrawerId(queryClipId);
            setClipSeedSegments([]);
            setClipDrawerOpen(true);
        }
    }, [queryClipId]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            const next = searchInput.trim();
            setDebouncedQuery((prev) => {
                if (prev !== next) setPage(1);
                return next;
            });
        }, 220);
        return () => window.clearTimeout(timer);
    }, [searchInput]);

    const queryKey = ["shop-works", userId, typeFilter, debouncedQuery, page] as const;

    const worksQuery = useQuery({
        queryKey,
        queryFn: ({ signal }) =>
            listShopWorks(
                {
                    type: typeFilter,
                    q: debouncedQuery || undefined,
                    page,
                    pageSize: PAGE_SIZE,
                },
                signal,
            ),
        staleTime: 15_000,
    });

    const items = worksQuery.data?.items ?? [];
    const total = worksQuery.data?.total ?? 0;

    // Fetch up to 100 video items separately when drawer is opened so users can append clips across pages.
    const availableVideosQuery = useQuery({
        queryKey: ["shop-works-videos", userId],
        queryFn: async ({ signal }) => {
            const [repPage, clipPage] = await Promise.all([listShopWorks({ type: "replication", limit: 50 }, signal), listShopWorks({ type: "clip", limit: 50 }, signal)]);
            const combined = [...(repPage.items ?? []), ...(clipPage.items ?? [])];
            const seen = new Set<string>();
            const list: ClipStudioAvailableVideo[] = [];
            for (const item of combined) {
                const resourceId = resolveShopWorkPrimaryResourceId(item);
                if (!resourceId || seen.has(resourceId)) continue;
                seen.add(resourceId);
                list.push({
                    resourceId,
                    title: item.title,
                    durationMs: item.durationMs && item.durationMs > 0 ? Math.round(item.durationMs) : 0,
                });
            }
            return list;
        },
        enabled: clipDrawerOpen && Boolean(userId),
        staleTime: 30_000,
    });

    const selectedItems = useMemo(() => Object.values(selectedMap), [selectedMap]);
    const marketingCheck = useMemo(() => validateMarketingSelection(selectedItems), [selectedItems]);
    const clipSelectionCheck = useMemo(() => validateClipSelection(selectedItems), [selectedItems]);

    const currentPageSelectedCount = useMemo(() => items.filter((item) => Boolean(selectedMap[workSelectionKey(item)])).length, [items, selectedMap]);
    const allCurrentPageSelected = items.length > 0 && currentPageSelectedCount === items.length;

    const handleToggleItem = (item: ShopWorkItem, checked: boolean) => {
        const key = workSelectionKey(item);
        setSelectedMap((prev) => {
            if (checked) return { ...prev, [key]: item };
            const next = { ...prev };
            delete next[key];
            return next;
        });
    };

    const handleToggleSelectAllPage = (checked: boolean) => {
        setSelectedMap((prev) => {
            const next = { ...prev };
            for (const item of items) {
                const key = workSelectionKey(item);
                if (checked) {
                    next[key] = item;
                } else {
                    delete next[key];
                }
            }
            return next;
        });
    };

    const handleClearSelection = () => {
        setSelectedMap({});
    };

    const handleRefresh = () => {
        void queryClient.invalidateQueries({ queryKey: ["shop-works", userId] });
        void queryClient.invalidateQueries({ queryKey: ["shop-works-videos", userId] });
    };

    const handleBatchDownload = () => {
        if (selectedItems.length === 0) return;
        let triggered = 0;
        selectedItems.forEach((item, idx) => {
            const delay = idx * 180;
            if (item.sourceType === "shop_batch" && item.batchId) {
                triggered += 1;
                window.setTimeout(() => {
                    triggerFileDownload(shopBatchDownloadUrl(item.batchId!), `shop-batch-${item.batchId}.zip`);
                }, delay);
                return;
            }
            const resourceId = resolveShopWorkPrimaryResourceId(item);
            if (!resourceId) return;
            const ext = classifyShopWorkMedia(item) === "video" ? "mp4" : "png";
            triggered += 1;
            window.setTimeout(() => {
                triggerFileDownload(resourceFileUrl(resourceId), `${item.title || item.id}.${ext}`);
            }, delay);
        });
        if (triggered === 0) {
            message.warning("所选作品中暂无可下载的媒体资源");
        } else {
            message.success(`已开始下载 ${triggered} 项作品`);
        }
    };

    const handleSaveToAssets = async () => {
        const resourceIds = Array.from(new Set(selectedItems.map((item) => resolveShopWorkPrimaryResourceId(item)).filter(Boolean)));
        if (resourceIds.length === 0) {
            message.warning("请先勾选包含已生成媒体资源的作品");
            return;
        }
        setSavingAssets(true);
        try {
            const res = await saveShopWorksToAssets({ resourceIds });
            message.success(`已转存资产库：新增 ${res.createdCount} 项，已存在 ${res.existingCount} 项`);
        } catch (error) {
            message.error(error instanceof Error && error.message ? error.message : "转存资产库失败");
        } finally {
            setSavingAssets(false);
        }
    };

    const handleSendToMarketing = () => {
        if (!marketingCheck.allowed) return;
        openMarketingPublish(navigate, marketingCheck.mediaResourceIds, {
            kind: marketingCheck.mediaKind === "video" ? "video" : "image",
            source: "shop_works",
        });
    };

    const handleOpenClipStudioNew = () => {
        if (!shopClipEnabled) return;
        if (!clipSelectionCheck.allowed) {
            message.warning(clipSelectionCheck.reason || "请选择视频作品");
            return;
        }
        setClipDrawerId(null);
        setClipSeedSegments(clipSelectionCheck.clips);
        setClipDrawerOpen(true);
    };

    const handleOpenClipStudioExisting = (id: string) => {
        setClipDrawerId(id);
        setClipSeedSegments([]);
        setClipDrawerOpen(true);
    };

    const handleCloseClipDrawer = () => {
        setClipDrawerOpen(false);
        setClipDrawerId(null);
        if (searchParams.has("clipId")) {
            const next = new URLSearchParams(searchParams);
            next.delete("clipId");
            setSearchParams(next, { replace: true });
        }
        handleRefresh();
    };

    const handleConfirmDelete = async () => {
        if (!pendingDelete || deleting) return;
        const target = pendingDelete;
        setDeleting(true);
        try {
            await deleteShopWork(target.sourceType, target.id);
            setPendingDelete(null);
            setSelectedMap((prev) => {
                const next = { ...prev };
                delete next[workSelectionKey(target)];
                return next;
            });
            message.success("作品已删除");
            handleRefresh();
        } catch (error) {
            setPendingDelete(null);
            if (error instanceof ApiError && error.status === 409) {
                setConflictState({
                    title: target.title,
                    references: extractShopWorkReferences(error),
                });
                return;
            }
            message.error(error instanceof Error && error.message ? error.message : "删除作品失败");
        } finally {
            setDeleting(false);
        }
    };

    const clipCreateDisabledReason = !shopClipEnabled ? "管理员未开启抖音直发包装功能（已渲染成片仍可播放/下载/发营销台）" : !clipSelectionCheck.allowed ? clipSelectionCheck.reason : undefined;

    const handleCardPrimaryAction = (item: ShopWorkItem) => {
        if (item.sourceType === "shop_batch" && item.batchId) {
            setActiveBatchId(item.batchId);
            return;
        }
        setPreviewItem(item);
    };

    return (
        <WorkspacePage>
            <div className="shop-works-page">
                {/* Hero Header */}
                <section className="sw-hero">
                    <div className="sw-hero-left">
                        <span className="sw-eyebrow">
                            <Layers size={13} aria-hidden />
                            电商作品库 · 7 类来源聚合
                        </span>
                        <div className="sw-title-row">
                            <h1>电商作品库 &amp; 抖音直发包装</h1>
                            <span className="sw-total-pill">{total} 项作品</span>
                        </div>
                        <p className="sw-desc">统一管理商拍主图、详情页、批量生图批次、封面、复刻视频与抖音成片；支持转存资产库、引用保护删除、一键发营销台及 9:16 抖音直发包装。</p>
                    </div>
                    <div className="sw-hero-actions">
                        <Button icon={<RefreshCw size={14} aria-hidden />} onClick={handleRefresh} loading={worksQuery.isFetching}>
                            刷新
                        </Button>
                        <Tooltip title={clipCreateDisabledReason}>
                            <span>
                                <Button type="primary" icon={<Clapperboard size={14} aria-hidden />} disabled={Boolean(clipCreateDisabledReason)} onClick={handleOpenClipStudioNew}>
                                    创建抖音直发包装
                                </Button>
                            </span>
                        </Tooltip>
                    </div>
                </section>

                {/* Toolbar: Type tabs, Search, Batch Actions */}
                <section className="sw-toolbar">
                    <div className="sw-toolbar-top">
                        <div className="sw-type-tabs" role="tablist" aria-label="作品类型筛选">
                            {TYPE_TABS.map((tab) => {
                                const active = typeFilter === tab.value;
                                return (
                                    <button
                                        key={tab.value}
                                        type="button"
                                        role="tab"
                                        aria-selected={active}
                                        className={`sw-type-tab ${active ? "is-active" : ""}`}
                                        onClick={() => {
                                            setTypeFilter(tab.value);
                                            setPage(1);
                                        }}
                                    >
                                        {tab.label}
                                    </button>
                                );
                            })}
                        </div>
                        <Input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} allowClear prefix={<Search size={14} aria-hidden />} placeholder="搜索标题、ID 或状态" className="sw-search-input" aria-label="搜索作品" />
                    </div>

                    <div className="sw-batch-bar">
                        <div className="sw-batch-bar-left">
                            <Checkbox checked={allCurrentPageSelected} indeterminate={currentPageSelectedCount > 0 && !allCurrentPageSelected} disabled={items.length === 0} onChange={(e) => handleToggleSelectAllPage(e.target.checked)}>
                                全选本页
                            </Checkbox>
                            <span>已选 {selectedItems.length} 项</span>
                            {selectedItems.length > 0 ? (
                                <Button type="link" size="small" onClick={handleClearSelection}>
                                    清空选择
                                </Button>
                            ) : null}
                        </div>

                        <div className="sw-batch-bar-actions">
                            <Button size="small" icon={<Download size={14} aria-hidden />} disabled={selectedItems.length === 0} onClick={handleBatchDownload}>
                                批量下载
                            </Button>
                            <Button size="small" icon={<FolderPlus size={14} aria-hidden />} loading={savingAssets} disabled={selectedItems.length === 0} onClick={handleSaveToAssets}>
                                转存资产库
                            </Button>
                            <Tooltip title={clipCreateDisabledReason}>
                                <span>
                                    <Button size="small" icon={<Scissors size={14} aria-hidden />} disabled={Boolean(clipCreateDisabledReason)} onClick={handleOpenClipStudioNew}>
                                        创建抖音直发包装
                                    </Button>
                                </span>
                            </Tooltip>
                            <Tooltip title={!marketingCheck.allowed ? marketingCheck.reason : "将所选作品带入多平台营销发布工作台"}>
                                <span>
                                    <Button size="small" type="primary" icon={<Send size={14} aria-hidden />} disabled={!marketingCheck.allowed} onClick={handleSendToMarketing}>
                                        发送至营销发布工作台
                                    </Button>
                                </span>
                            </Tooltip>
                        </div>
                    </div>
                </section>

                {/* Content Grid */}
                {worksQuery.isLoading ? (
                    <div className="sw-grid">
                        {Array.from({ length: 8 }).map((_, idx) => (
                            <div key={idx} className="sw-card" style={{ padding: "var(--space-3)" }}>
                                <Skeleton.Node active style={{ width: "100%", height: 180 }} />
                                <Skeleton active paragraph={{ rows: 1 }} title={{ width: "70%" }} style={{ marginTop: 12 }} />
                            </div>
                        ))}
                    </div>
                ) : worksQuery.isError ? (
                    <WorkspaceErrorState title="加载电商作品库失败" description={worksQuery.error instanceof Error ? worksQuery.error.message : "请稍后重试"} onRetry={() => void worksQuery.refetch()} />
                ) : items.length === 0 ? (
                    <EmptyState
                        icon={Sparkles}
                        title="暂无符合条件的电商作品"
                        description={debouncedQuery || typeFilter !== "all" ? "尝试切换筛选标签或清空搜索关键词。" : "前往商拍生图、详情页、视频复刻或批量生图创作你的第一件作品。"}
                        action={
                            debouncedQuery || typeFilter !== "all" ? (
                                <Button
                                    onClick={() => {
                                        setTypeFilter("all");
                                        setSearchInput("");
                                        setDebouncedQuery("");
                                        setPage(1);
                                    }}
                                >
                                    重置筛选
                                </Button>
                            ) : (
                                <Link to="/shop/image">
                                    <Button type="primary">去商拍生图</Button>
                                </Link>
                            )
                        }
                    />
                ) : (
                    <>
                        <div className="sw-grid">
                            {items.map((item) => {
                                const selKey = workSelectionKey(item);
                                const isSelected = Boolean(selectedMap[selKey]);
                                const isHighlighted = Boolean(highlightId && item.id === highlightId);
                                const mediaKind = classifyShopWorkMedia(item);
                                const sourceMeta = SOURCE_LABEL_MAP[item.sourceType] || { label: item.sourceType, color: "default" };
                                const resourceId = resolveShopWorkPrimaryResourceId(item);
                                const mediaUrl = item.thumbnailUrl || (resourceId ? resourceFileUrl(resourceId) : "");
                                const statusLabel = item.status ? STATUS_LABEL_MAP[item.status] || item.status : "";

                                return (
                                    <article key={selKey} className={`sw-card ${isSelected ? "is-selected" : ""} ${isHighlighted ? "is-highlighted" : ""}`}>
                                        <div className="sw-card-media" onClick={() => handleCardPrimaryAction(item)}>
                                            <div className="sw-card-checkbox" onClick={(e) => e.stopPropagation()}>
                                                <Checkbox checked={isSelected} aria-label={`勾选作品：${item.title}`} onChange={(e) => handleToggleItem(item, e.target.checked)} />
                                            </div>
                                            <Tag color={sourceMeta.color} className="sw-card-type-badge">
                                                {sourceMeta.label}
                                            </Tag>

                                            {item.sourceType === "shop_batch" ? (
                                                <div className="sw-batch-cover">
                                                    <Archive size={28} aria-hidden />
                                                    <strong>
                                                        {item.succeededCount ?? 0} / {item.totalCount ?? 0}
                                                    </strong>
                                                    <span>
                                                        成功 {item.succeededCount ?? 0}
                                                        {item.failedCount ? ` · 失败 ${item.failedCount}` : ""} · 点击展开明细
                                                    </span>
                                                </div>
                                            ) : mediaKind === "video" && mediaUrl ? (
                                                <>
                                                    <video src={mediaUrl} muted preload="metadata" playsInline />
                                                    <span className="sw-card-play-overlay">
                                                        <Play size={18} fill="currentColor" aria-hidden />
                                                    </span>
                                                    {item.durationMs && item.durationMs > 0 ? <span className="sw-card-duration-badge">{formatDurationCompact(item.durationMs)}</span> : null}
                                                </>
                                            ) : mediaUrl ? (
                                                <img src={mediaUrl} alt={item.title} loading="lazy" />
                                            ) : (
                                                <div className="sw-media-fallback">
                                                    {mediaKind === "video" ? <Film size={24} aria-hidden /> : <ImageIcon size={24} aria-hidden />}
                                                    <span>{statusLabel || "暂无预览"}</span>
                                                </div>
                                            )}
                                        </div>

                                        <div className="sw-card-body">
                                            <h3 className="sw-card-title" title={item.title}>
                                                {item.title}
                                            </h3>
                                            <div className="sw-card-meta">
                                                <span>{statusLabel || sourceMeta.label}</span>
                                                <span>{formatShortDate(item.createdAt)}</span>
                                            </div>
                                            <div className="sw-card-actions">
                                                <div className="sw-card-actions-left">
                                                    {item.sourceType === "shop_batch" && item.batchId ? (
                                                        <Button size="small" type="text" onClick={() => setActiveBatchId(item.batchId!)}>
                                                            展开批次
                                                        </Button>
                                                    ) : item.sourceType === "shop_clip" ? (
                                                        <Button size="small" type="text" onClick={() => handleOpenClipStudioExisting(item.id)}>
                                                            {shopClipEnabled ? "编辑包装" : "查看工程"}
                                                        </Button>
                                                    ) : item.href ? (
                                                        <Link to={item.href}>
                                                            <Button size="small" type="text" icon={<ExternalLink size={13} aria-hidden />}>
                                                                来源
                                                            </Button>
                                                        </Link>
                                                    ) : null}
                                                </div>
                                                <div className="sw-card-actions-right">
                                                    {item.sourceType === "shop_batch" && item.batchId && (item.succeededCount ?? 0) > 0 ? (
                                                        <a href={shopBatchDownloadUrl(item.batchId)} download={`shop-batch-${item.batchId}.zip`}>
                                                            <Button size="small" type="text" icon={<Download size={14} aria-hidden />} aria-label="下载批次 ZIP" />
                                                        </a>
                                                    ) : resourceId ? (
                                                        <a href={resourceFileUrl(resourceId)} download={`${item.title || item.id}.${mediaKind === "video" ? "mp4" : "png"}`}>
                                                            <Button size="small" type="text" icon={<Download size={14} aria-hidden />} aria-label="下载作品" />
                                                        </a>
                                                    ) : null}
                                                    <Button size="small" type="text" danger icon={<Trash2 size={14} aria-hidden />} onClick={() => setPendingDelete(item)} aria-label={`删除作品：${item.title}`} />
                                                </div>
                                            </div>
                                        </div>
                                    </article>
                                );
                            })}
                        </div>

                        {total > PAGE_SIZE ? (
                            <div className="sw-pagination">
                                <Pagination current={page} pageSize={PAGE_SIZE} total={total} showSizeChanger={false} onChange={(nextPage) => setPage(nextPage)} />
                            </div>
                        ) : null}
                    </>
                )}

                {/* Batch detail drawer */}
                <BatchDetailDrawer batchId={activeBatchId} onClose={() => setActiveBatchId(null)} onMutated={handleRefresh} />

                {/* Media preview modal */}
                <WorkPreviewModal item={previewItem} onClose={() => setPreviewItem(null)} />

                {/* Delete confirm modal (no static Modal.confirm!) */}
                <AppModal
                    open={Boolean(pendingDelete)}
                    title="确认删除作品"
                    okText="确认删除"
                    cancelText="取消"
                    okButtonProps={{ danger: true, loading: deleting }}
                    onOk={handleConfirmDelete}
                    onCancel={() => (!deleting ? setPendingDelete(null) : undefined)}
                >
                    <p style={{ margin: 0 }}>
                        确定要删除「<strong>{pendingDelete?.title}</strong>」吗？若该作品资源被画布、营销排期或其他业务引用，系统会拦截并列出具体引用方。
                    </p>
                </AppModal>

                {/* 409 reference protection modal */}
                <DeleteConflictModal open={Boolean(conflictState)} workTitle={conflictState?.title || ""} references={conflictState?.references || []} onClose={() => setConflictState(null)} />

                {/* Douyin direct-publish packaging studio drawer */}
                <ClipStudioDrawer open={clipDrawerOpen} clipId={clipDrawerId} initialSegments={clipSeedSegments} availableVideos={availableVideosQuery.data ?? []} onClose={handleCloseClipDrawer} onSaved={() => handleRefresh()} />
            </div>
        </WorkspacePage>
    );
}
