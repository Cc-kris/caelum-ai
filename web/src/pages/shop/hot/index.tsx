import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Pagination, Segmented, Select, Skeleton } from "antd";
import { Flame, RotateCcw, Search, Star, User } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceErrorState } from "@/components/layout/workspace-state";
import { EmptyState } from "@/components/ui/product/empty-state";
import { DOUYIN_CATEGORY_OPTIONS, douyinCategoryLabel, formatDouyinCount, formatDouyinDuration, listDouyinHot, toggleDouyinBookmark, type DouyinHotItem, type DouyinHotPage, type DouyinHotPeriod, type DouyinHotSort } from "@/services/api/douyin";
import { useUserStore } from "@/stores/use-user-store";

import { HotCoverImage } from "./hot-cover-image";
import { HotDetailDrawer } from "./hot-detail-drawer";
import "./shop-hot.css";

const PAGE_SIZE = 20;

const PERIOD_OPTIONS: Array<{ value: DouyinHotPeriod | "all"; label: string }> = [
    { value: "24h", label: "24 小时" },
    { value: "7d", label: "7 天" },
    { value: "30d", label: "30 天" },
    { value: "all", label: "全部" },
];

const SORT_OPTIONS: Array<{ value: DouyinHotSort; label: string }> = [
    { value: "sales", label: "按销量分排序" },
    { value: "digg", label: "按点赞数排序" },
    { value: "latest", label: "按最新发布排序" },
];

export default function ShopHotPage() {
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const userId = useUserStore((state) => state.user?.id || "");
    const isAdmin = useUserStore((state) => state.user?.role === "admin");

    const [category, setCategory] = useState<string>("all");
    const [period, setPeriod] = useState<DouyinHotPeriod | "all">("7d");
    const [sort, setSort] = useState<DouyinHotSort>("sales");
    const [searchInput, setSearchInput] = useState("");
    const [debouncedQuery, setDebouncedQuery] = useState("");
    const [page, setPage] = useState(1);
    const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
    const [pendingBookmarkId, setPendingBookmarkId] = useState<string | null>(null);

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

    const queryKey = ["douyin-hot", userId, category, period, sort, debouncedQuery, page] as const;

    const hotQuery = useQuery({
        queryKey,
        queryFn: ({ signal }) =>
            listDouyinHot(
                {
                    category: category === "all" ? undefined : category,
                    period: period === "all" ? undefined : period,
                    sort,
                    q: debouncedQuery || undefined,
                    page,
                    pageSize: PAGE_SIZE,
                },
                signal,
            ),
        staleTime: 30_000,
    });

    const items = hotQuery.data?.items ?? [];
    const total = hotQuery.data?.total ?? 0;

    const selectedItem = useMemo(() => (selectedItemId ? (items.find((row) => row.id === selectedItemId) ?? null) : null), [items, selectedItemId]);

    const dynamicCategories = useMemo(() => {
        const map = new Map<string, string>(DOUYIN_CATEGORY_OPTIONS.map((opt) => [opt.value, opt.label]));
        for (const item of items) {
            const key = item.category?.trim();
            if (key && !map.has(key)) {
                map.set(key, douyinCategoryLabel(key));
            }
        }
        return [{ value: "all", label: "全部类目" }, ...Array.from(map.entries()).map(([value, label]) => ({ value, label }))];
    }, [items]);

    const bookmarkMutation = useMutation({
        mutationFn: (item: DouyinHotItem) => toggleDouyinBookmark(item.id),
        onMutate: (item) => {
            setPendingBookmarkId(item.id);
        },
        onSuccess: (result, item) => {
            queryClient.setQueryData<DouyinHotPage>(queryKey, (previous) => {
                if (!previous) return previous;
                return {
                    ...previous,
                    items: previous.items.map((row) => (row.id === item.id ? { ...row, bookmarked: result.bookmarked } : row)),
                };
            });
            message.success(result.bookmarked ? "已加入爆款收藏" : "已取消收藏");
        },
        onError: (error) => {
            message.error(error instanceof Error && error.message ? error.message : "收藏操作失败，请稍后重试");
        },
        onSettled: () => {
            setPendingBookmarkId(null);
        },
    });

    const hasActiveFilter = category !== "all" || period !== "all" || Boolean(debouncedQuery);

    const handleResetFilters = () => {
        setCategory("all");
        setPeriod("all");
        setSort("sales");
        setSearchInput("");
        setDebouncedQuery("");
        setPage(1);
    };

    const handleSelectCategory = (next: string) => {
        setCategory(next);
        setPage(1);
    };

    const handleSelectPeriod = (next: DouyinHotPeriod | "all") => {
        setPeriod(next);
        setPage(1);
    };

    const handleSelectSort = (next: DouyinHotSort) => {
        setSort(next);
        setPage(1);
    };

    return (
        <WorkspacePage>
            <div className="shop-hot-page">
                <header className="shop-hot-hero">
                    <div className="shop-hot-hero-row">
                        <div>
                            <span className="shop-hot-eyebrow">
                                <Flame size={14} aria-hidden="true" />
                                抖音带货爆款灵感库
                            </span>
                            <div className="shop-hot-title-line">
                                <h1 className="shop-hot-title">抖音爆款视频中心</h1>
                                <em className="shop-hot-total-pill">{hotQuery.isLoading && !hotQuery.data ? "加载中…" : `${total} 条爆款视频`}</em>
                            </div>
                            <p className="shop-hot-desc">按类目、周期与热度筛选高转化带货短视频，点开查看播放与 AI 结构化拆解，一键跳转 1:1 换品复刻或拆解带货剧本。</p>
                        </div>

                        <div className="shop-hot-hero-actions">
                            <Link to="/shop/script">
                                <Button>带货剧本</Button>
                            </Link>
                            <Link to="/shop/video">
                                <Button type="primary">1:1 换品复刻</Button>
                            </Link>
                        </div>
                    </div>
                </header>

                <section className="shop-hot-filters" aria-label="爆款视频筛选条件">
                    <div className="shop-hot-filter-row">
                        <div className="shop-hot-cats" role="group" aria-label="类目筛选">
                            {dynamicCategories.map((opt) => (
                                <button key={opt.value} type="button" className="shop-hot-pill" aria-pressed={category === opt.value} onClick={() => handleSelectCategory(opt.value)}>
                                    {opt.label}
                                </button>
                            ))}
                        </div>

                        {hasActiveFilter ? (
                            <Button size="small" icon={<RotateCcw size={13} aria-hidden="true" />} onClick={handleResetFilters}>
                                清空筛选
                            </Button>
                        ) : null}
                    </div>

                    <div className="shop-hot-filter-row">
                        <div className="shop-hot-controls">
                            <Segmented<DouyinHotPeriod | "all"> aria-label="时间周期筛选" options={PERIOD_OPTIONS} value={period} onChange={handleSelectPeriod} />
                            <Select<DouyinHotSort> aria-label="排序方式" value={sort} options={SORT_OPTIONS} onChange={handleSelectSort} className="w-[152px]" />
                        </div>

                        <Input
                            allowClear
                            value={searchInput}
                            onChange={(event) => setSearchInput(event.target.value)}
                            prefix={<Search size={14} className="text-muted-foreground" aria-hidden="true" />}
                            placeholder="搜索视频标题或作者"
                            aria-label="搜索爆款视频关键词"
                            className="shop-hot-search"
                        />
                    </div>
                </section>

                {hotQuery.isLoading ? (
                    <div className="shop-hot-grid" aria-busy="true" aria-label="正在加载爆款视频">
                        {Array.from({ length: 8 }).map((_, index) => (
                            <div key={index} className="shop-hot-skeleton-card">
                                <Skeleton.Node active style={{ width: "100%", height: 260 }} />
                                <div className="p-3">
                                    <Skeleton active title={{ width: "90%" }} paragraph={{ rows: 2 }} />
                                </div>
                            </div>
                        ))}
                    </div>
                ) : hotQuery.isError ? (
                    <WorkspaceErrorState title="读取抖音爆款列表失败" description={hotQuery.error instanceof Error ? hotQuery.error.message : "请检查网络或功能开关后重试。"} actionLabel="重试" onRetry={() => void hotQuery.refetch()} />
                ) : items.length === 0 ? (
                    <div className="shop-hot-empty-card">
                        {hasActiveFilter ? (
                            <EmptyState
                                icon={Search}
                                title="当前筛选条件下暂无爆款视频"
                                description="可尝试放宽时间周期、切换其他类目或清空关键词后重试。"
                                action={
                                    <Button type="primary" onClick={handleResetFilters}>
                                        查看全部爆款
                                    </Button>
                                }
                            />
                        ) : (
                            <EmptyState
                                icon={Flame}
                                title="暂无已同步的抖音爆款视频"
                                description="请管理员前往「管理后台 → 抖音爆款中心」配置环境变量 SANDBASE_API_KEY 并触发同步。若库中已有历史存量数据，未配置新密钥时仍可正常浏览与复刻。"
                                action={
                                    isAdmin ? (
                                        <Link to="/admin/ecommerce/douyin">
                                            <Button type="primary">前往配置同步策略</Button>
                                        </Link>
                                    ) : (
                                        <Link to="/shop/video">
                                            <Button type="primary">本地上传视频复刻</Button>
                                        </Link>
                                    )
                                }
                            />
                        )}
                    </div>
                ) : (
                    <>
                        <div className="shop-hot-grid">
                            {items.map((item) => {
                                const duration = formatDouyinDuration(item.durationMs);
                                const isStarPending = pendingBookmarkId === item.id;
                                return (
                                    <article key={item.id} className="shop-hot-card">
                                        <button
                                            type="button"
                                            className="shop-hot-star-btn"
                                            aria-label={item.bookmarked ? `取消收藏 ${item.title}` : `收藏 ${item.title}`}
                                            aria-pressed={Boolean(item.bookmarked)}
                                            disabled={isStarPending}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                bookmarkMutation.mutate(item);
                                            }}
                                        >
                                            <Star size={15} fill={item.bookmarked ? "currentColor" : "none"} aria-hidden="true" />
                                        </button>

                                        <button type="button" className="shop-hot-card-open" onClick={() => setSelectedItemId(item.id)}>
                                            <div className="shop-hot-cover-wrap">
                                                <HotCoverImage item={item} />
                                                <span className="shop-hot-badge-cat">{douyinCategoryLabel(item.category)}</span>
                                                {duration ? <span className="shop-hot-badge-duration">{duration}</span> : null}
                                            </div>

                                            <div className="shop-hot-card-body">
                                                <h2 className="shop-hot-card-title" title={item.title}>
                                                    {item.title || "未提供标题"}
                                                </h2>
                                                <div className="shop-hot-card-author">
                                                    <User size={13} aria-hidden="true" />
                                                    <span>{item.authorName || "未知作者"}</span>
                                                </div>
                                                <div className="shop-hot-card-metrics">
                                                    <div className="shop-hot-metric">
                                                        <span className="shop-hot-metric-label">点赞</span>
                                                        <span className="shop-hot-metric-value">{formatDouyinCount(item.diggCount)}</span>
                                                    </div>
                                                    <div className="shop-hot-metric">
                                                        <span className="shop-hot-metric-label">销量分</span>
                                                        <span className="shop-hot-metric-value">{formatDouyinCount(item.salesScore)}</span>
                                                    </div>
                                                </div>
                                            </div>
                                        </button>
                                    </article>
                                );
                            })}
                        </div>

                        <div className="shop-hot-pagination">
                            <Pagination current={page} pageSize={PAGE_SIZE} total={total} hideOnSinglePage showSizeChanger={false} onChange={(nextPage) => setPage(nextPage)} />
                        </div>
                    </>
                )}

                <HotDetailDrawer item={selectedItem} bookmarkPending={Boolean(selectedItem && pendingBookmarkId === selectedItem.id)} onClose={() => setSelectedItemId(null)} onToggleBookmark={(item) => bookmarkMutation.mutate(item)} />
            </div>
        </WorkspacePage>
    );
}
