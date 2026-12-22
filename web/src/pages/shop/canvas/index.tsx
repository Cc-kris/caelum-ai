import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Pagination, Skeleton } from "antd";
import { ArrowRight, GitBranch, Plus, Search, Sparkles, Upload, Users, Workflow } from "lucide-react";
import { Link, useNavigate } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceErrorState } from "@/components/layout/workspace-state";
import { EmptyState } from "@/components/ui/product/empty-state";
import { cloneShopWorkflow, listMyShopWorkflowSubmissions, listShopWorkflows, type ShopWorkflowItem, type ShopWorkflowSubmission } from "@/services/api/shop-workflows";
import { useUserStore } from "@/stores/use-user-store";

import { MySubmissionsView } from "./my-submissions-view";
import { WorkflowPreviewDrawer } from "./workflow-preview-drawer";
import { WorkflowSubmitModal } from "./workflow-submit-modal";
import "./shop-canvas.css";

const PAGE_SIZE = 24;
type MarketTab = "catalog" | "submissions";

export default function ShopCanvasPage() {
    const navigate = useNavigate();
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const userId = useUserStore((state) => state.user?.id || "");

    const [activeTab, setActiveTab] = useState<MarketTab>("catalog");
    const [selectedCategory, setSelectedCategory] = useState("all");
    const [searchInput, setSearchInput] = useState("");
    const [debouncedQuery, setDebouncedQuery] = useState("");
    const [page, setPage] = useState(1);

    const [previewItem, setPreviewItem] = useState<ShopWorkflowItem | null>(null);
    const [cloningKey, setCloningKey] = useState("");
    const [submitOpen, setSubmitOpen] = useState(false);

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

    const workflowsQuery = useQuery({
        queryKey: ["shop-workflows", userId, selectedCategory, debouncedQuery, page],
        queryFn: ({ signal }) =>
            listShopWorkflows(
                {
                    category: selectedCategory === "all" ? undefined : selectedCategory,
                    q: debouncedQuery || undefined,
                    page,
                    pageSize: PAGE_SIZE,
                },
                signal,
            ),
        staleTime: 30_000,
    });

    const submissionsQuery = useQuery({
        queryKey: ["shop-workflow-my-submissions", userId],
        queryFn: ({ signal }) => listMyShopWorkflowSubmissions(signal),
        enabled: Boolean(userId),
        staleTime: 15_000,
    });

    const categories = useMemo(() => workflowsQuery.data?.categories ?? [], [workflowsQuery.data?.categories]);
    const items = workflowsQuery.data?.items ?? [];
    const filteredTotal = workflowsQuery.data?.total ?? 0;
    const totalAvailable = useMemo(() => categories.reduce((sum, facet) => sum + facet.count, 0), [categories]);
    const mySubmissions = submissionsQuery.data?.items ?? [];

    const displayTotal = totalAvailable > 0 ? totalAvailable : filteredTotal;

    const handleSelectCategory = (category: string) => {
        setSelectedCategory(category);
        setPage(1);
    };

    const handleResetFilters = () => {
        setSelectedCategory("all");
        setSearchInput("");
        setDebouncedQuery("");
        setPage(1);
    };

    const handleClone = async (key: string) => {
        if (!key || cloningKey) return;
        setCloningKey(key);
        try {
            const result = await cloneShopWorkflow(key);
            if (!result.canvasProjectId) {
                throw new Error("未返回新画布 ID");
            }
            setPreviewItem(null);
            message.success("已克隆到你的电商画布");
            navigate(`/shop/canvas/${encodeURIComponent(result.canvasProjectId)}`);
        } catch (error) {
            message.error(error instanceof Error && error.message ? error.message : "克隆工作流失败，请稍后重试");
        } finally {
            setCloningKey("");
        }
    };

    const handleUseSubmission = (submission: ShopWorkflowSubmission) => {
        void handleClone(`sub:${submission.id}`);
    };

    const handleSubmitted = () => {
        setSubmitOpen(false);
        setActiveTab("submissions");
        void queryClient.invalidateQueries({ queryKey: ["shop-workflow-my-submissions", userId] });
    };

    return (
        <WorkspacePage>
            <div className="shop-canvas-market">
                <header className="shop-canvas-hero">
                    <div className="shop-canvas-hero-row">
                        <div>
                            <span className="shop-canvas-eyebrow">
                                <Workflow className="size-3.5" aria-hidden />
                                电商画布工作流广场
                            </span>
                            <div className="shop-canvas-title-line">
                                <h1 className="shop-canvas-title">电商工作流模板</h1>
                                <em className="shop-canvas-total-pill">{workflowsQuery.isLoading && !workflowsQuery.data ? "加载中…" : `${displayTotal} 套可用工作流`}</em>
                            </div>
                            <p className="shop-canvas-desc">一键克隆官方精选与社区过审工作流到个人电商画布，替换商品原图即可高效出图；你也可以将沉淀的画布结构脱敏投稿至广场。</p>
                        </div>

                        <div className="shop-canvas-hero-actions">
                            <Link to="/canvas">
                                <Button>我的自由画布</Button>
                            </Link>
                            <Button type="primary" icon={<Upload className="size-4" aria-hidden />} onClick={() => setSubmitOpen(true)}>
                                投稿我的工作流
                            </Button>
                        </div>
                    </div>
                </header>

                <section className="shop-canvas-toolbar" aria-label="工作流浏览与筛选">
                    <div className="shop-canvas-toolbar-top">
                        <div className="shop-canvas-tabs" role="tablist" aria-label="工作流视图切换">
                            <button type="button" role="tab" className="shop-canvas-tab" aria-selected={activeTab === "catalog"} onClick={() => setActiveTab("catalog")}>
                                <Workflow className="size-3.5" aria-hidden />
                                <span>工作流广场</span>
                            </button>
                            <button type="button" role="tab" className="shop-canvas-tab" aria-selected={activeTab === "submissions"} onClick={() => setActiveTab("submissions")}>
                                <Upload className="size-3.5" aria-hidden />
                                <span>我的投稿</span>
                                {mySubmissions.length > 0 ? <span className="shop-canvas-cat-count">{mySubmissions.length}</span> : null}
                            </button>
                        </div>

                        {activeTab === "catalog" ? (
                            <div className="shop-canvas-search-box">
                                <Input
                                    value={searchInput}
                                    onChange={(event) => setSearchInput(event.target.value)}
                                    onPressEnter={() => {
                                        const next = searchInput.trim();
                                        setDebouncedQuery(next);
                                        setPage(1);
                                    }}
                                    prefix={<Search className="size-4 opacity-55" aria-hidden />}
                                    placeholder="搜索标题、场景、标签…"
                                    aria-label="搜索电商工作流"
                                    allowClear
                                />
                            </div>
                        ) : (
                            <Button icon={<Plus className="size-4" aria-hidden />} onClick={() => setSubmitOpen(true)}>
                                新建投稿
                            </Button>
                        )}
                    </div>

                    {activeTab === "catalog" && categories.length > 0 ? (
                        <div className="shop-canvas-categories" role="group" aria-label="工作流分类筛选">
                            <button type="button" className="shop-canvas-cat-pill" aria-pressed={selectedCategory === "all"} onClick={() => handleSelectCategory("all")}>
                                <span>全部</span>
                                <span className="shop-canvas-cat-count">{displayTotal}</span>
                            </button>
                            {categories.map((facet) => (
                                <button key={facet.category} type="button" className="shop-canvas-cat-pill" aria-pressed={selectedCategory === facet.category} onClick={() => handleSelectCategory(facet.category)}>
                                    <span>{facet.category}</span>
                                    <span className="shop-canvas-cat-count">{facet.count}</span>
                                </button>
                            ))}
                        </div>
                    ) : null}
                </section>

                {activeTab === "catalog" ? (
                    <>
                        {workflowsQuery.isLoading ? (
                            <div className="shop-canvas-grid" aria-busy="true" aria-label="正在加载工作流">
                                {Array.from({ length: 8 }).map((_, index) => (
                                    <div key={index} className="shop-canvas-card" style={{ cursor: "default" }}>
                                        <div className="shop-canvas-card-cover" />
                                        <div className="shop-canvas-card-body">
                                            <Skeleton active paragraph={{ rows: 2 }} title={{ width: "68%" }} />
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : workflowsQuery.isError ? (
                            <WorkspaceErrorState title="工作流列表加载失败" description={workflowsQuery.error instanceof Error ? workflowsQuery.error.message : "请检查网络后重试"} actionLabel="重新加载" onRetry={() => void workflowsQuery.refetch()} />
                        ) : items.length === 0 ? (
                            <EmptyState
                                icon={Search}
                                title={debouncedQuery || selectedCategory !== "all" ? "没有找到匹配的工作流" : "暂无可用工作流"}
                                description={debouncedQuery || selectedCategory !== "all" ? "试试调整关键词或切换回全部分类。" : "管理员上架或用户投稿过审后的工作流会展示在这里。"}
                                action={
                                    debouncedQuery || selectedCategory !== "all" ? (
                                        <Button onClick={handleResetFilters}>清空筛选</Button>
                                    ) : (
                                        <Button type="primary" onClick={() => setSubmitOpen(true)}>
                                            投稿我的工作流
                                        </Button>
                                    )
                                }
                            />
                        ) : (
                            <>
                                <div className="shop-canvas-grid">
                                    {items.map((item) => {
                                        const coverSrc = item.coverThumbnailUrl || item.coverUrl;
                                        return (
                                            <button key={item.key} type="button" className="shop-canvas-card" onClick={() => setPreviewItem(item)}>
                                                <div className="shop-canvas-card-cover">
                                                    {coverSrc ? (
                                                        <img src={coverSrc} alt={item.title} loading="lazy" decoding="async" />
                                                    ) : (
                                                        <div className="shop-canvas-card-placeholder">
                                                            <Workflow className="size-7" aria-hidden />
                                                            <span>{item.category}</span>
                                                        </div>
                                                    )}
                                                    <div className="shop-canvas-card-badges">
                                                        <span className="shop-canvas-badge">{item.category}</span>
                                                        {item.featured ? (
                                                            <span className="shop-canvas-badge is-featured">
                                                                <Sparkles className="size-3" aria-hidden />
                                                                推荐
                                                            </span>
                                                        ) : item.source === "submission" ? (
                                                            <span className="shop-canvas-badge">投稿</span>
                                                        ) : null}
                                                    </div>
                                                </div>

                                                <div className="shop-canvas-card-body">
                                                    <h2 className="shop-canvas-card-title">{item.title}</h2>
                                                    <p className="shop-canvas-card-desc">{item.description || "一键克隆至电商画布，替换商品参考图即可开始制作。"}</p>
                                                    <div className="shop-canvas-card-meta">
                                                        <span className="shop-canvas-card-meta-group">
                                                            <span className="shop-canvas-card-stat">
                                                                <GitBranch className="size-3" aria-hidden />
                                                                {item.nodeCount} 节点
                                                            </span>
                                                            <span className="shop-canvas-card-stat">
                                                                <Users className="size-3" aria-hidden />
                                                                {item.useCount} 次
                                                            </span>
                                                        </span>
                                                        <span className="shop-canvas-card-stat" style={{ color: "var(--sc-ink-secondary)" }}>
                                                            预览
                                                            <ArrowRight className="size-3" aria-hidden />
                                                        </span>
                                                    </div>
                                                </div>
                                            </button>
                                        );
                                    })}
                                </div>

                                {filteredTotal > PAGE_SIZE ? (
                                    <div className="shop-canvas-pagination">
                                        <Pagination current={page} pageSize={PAGE_SIZE} total={filteredTotal} showSizeChanger={false} onChange={(nextPage) => setPage(nextPage)} />
                                    </div>
                                ) : null}
                            </>
                        )}
                    </>
                ) : (
                    <MySubmissionsView
                        items={mySubmissions}
                        loading={submissionsQuery.isLoading}
                        errorMessage={submissionsQuery.isError ? (submissionsQuery.error instanceof Error ? submissionsQuery.error.message : "请稍后重试") : undefined}
                        cloningKey={cloningKey}
                        onRetry={() => void submissionsQuery.refetch()}
                        onOpenSubmit={() => setSubmitOpen(true)}
                        onUseApproved={handleUseSubmission}
                    />
                )}
            </div>

            <WorkflowPreviewDrawer item={previewItem} cloning={Boolean(previewItem && cloningKey === previewItem.key)} onClose={() => setPreviewItem(null)} onUse={(item) => void handleClone(item.key)} />

            <WorkflowSubmitModal open={submitOpen} userId={userId} categories={categories} onClose={() => setSubmitOpen(false)} onSubmitted={handleSubmitted} />
        </WorkspacePage>
    );
}
