import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, InputNumber, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Check, Eye, ImageOff, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import { AppModal } from "@/components/ui/product/app-modal";
import { adminResourceFileUrl } from "@/services/api/admin-storage";
import {
    getAdminShopWorkflows,
    parseShopWorkflowTags,
    patchAdminShopWorkflowCatalog,
    reviewAdminShopWorkflowSubmission,
    shopWorkflowStatusLabel,
    summarizeShopWorkflowSnapshot,
    type AdminShopWorkflowCatalogPatch,
    type ShopWorkflowItem,
    type ShopWorkflowReviewAction,
    type ShopWorkflowSubmission,
} from "@/services/api/shop-workflows";
import { AdminPageFrame } from "./components/admin-shell";
import { AdminDataTable, AdminStatTile, AdminStatusBadge, AdminTableEmpty, PaginationBar, type AdminStatusTone } from "./components/admin-ui";
import { AdminSegmented, AdminSelect, AdminSwitch, Callout } from "./ui/controls";

type AdminWorkflowTab = "submissions" | "catalog";
type SubmissionStatusFilter = "all" | ShopWorkflowSubmission["status"];
type CatalogStatusFilter = "all" | "enabled" | "disabled" | "featured";

const ADMIN_SHOP_WORKFLOWS_QUERY_KEY = ["admin-shop-workflows"] as const;
const MAX_REVIEW_NOTE_LENGTH = 500;
const MAX_CATEGORY_LENGTH = 64;
const MAX_SORT_ORDER = 1_000_000;

const SUBMISSION_STATUS_TONE: Record<ShopWorkflowSubmission["status"], AdminStatusTone> = {
    pending: "warning",
    approved: "success",
    rejected: "error",
    offline: "neutral",
};

function formatDateTime(value?: string): string {
    if (!value) return "-";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    const yyyy = parsed.getFullYear();
    const mm = String(parsed.getMonth() + 1).padStart(2, "0");
    const dd = String(parsed.getDate()).padStart(2, "0");
    const hh = String(parsed.getHours()).padStart(2, "0");
    const min = String(parsed.getMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function formatSnapshotJson(raw?: string): string {
    if (!raw || !raw.trim()) return "{}";
    try {
        return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
        return raw;
    }
}

function CatalogCoverThumb({ src, title }: { src?: string; title: string }) {
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        setFailed(false);
    }, [src]);

    if (!src || failed) {
        return (
            <div className="grid h-10 w-14 shrink-0 place-items-center rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] text-[var(--admin-text-muted)]" aria-hidden="true">
                <ImageOff className="size-4" />
            </div>
        );
    }

    return <img src={src} alt={title} loading="lazy" decoding="async" className="h-10 w-14 shrink-0 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] object-cover" onError={() => setFailed(true)} />;
}

function SubmissionCoverPreview({ resourceId, title }: { resourceId?: string; title: string }) {
    const [failed, setFailed] = useState(false);
    const url = resourceId?.trim() ? adminResourceFileUrl(resourceId.trim()) : "";

    useEffect(() => {
        setFailed(false);
    }, [url]);

    if (!url || failed) {
        return (
            <div className="flex h-36 items-center justify-center gap-2 rounded-[var(--admin-radius)] border border-dashed border-[var(--admin-border)] bg-[var(--admin-layer-2)] text-[12px] text-[var(--admin-text-muted)]">
                <ImageOff className="size-4" aria-hidden="true" />
                <span>{url ? "封面示例图加载失败，请核对资源状态" : "未上传封面示例图"}</span>
            </div>
        );
    }

    return (
        <a href={url} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)]" title="在新标签页查看封面原图">
            <img src={url} alt={`${title} 封面示例图`} loading="lazy" decoding="async" className="max-h-60 w-full object-contain" onError={() => setFailed(true)} />
        </a>
    );
}

function CatalogSortOrderCell({ item, disabled, onCommit }: { item: ShopWorkflowItem; disabled: boolean; onCommit: (nextSortOrder: number) => void }) {
    const [draft, setDraft] = useState<number | null>(item.sortOrder);

    useEffect(() => {
        setDraft(item.sortOrder);
    }, [item.sortOrder]);

    const commit = () => {
        if (draft === null || Number.isNaN(draft)) {
            setDraft(item.sortOrder);
            return;
        }
        const normalized = Math.max(0, Math.min(MAX_SORT_ORDER, Math.round(draft)));
        setDraft(normalized);
        if (normalized !== item.sortOrder) {
            onCommit(normalized);
        }
    };

    return (
        <InputNumber
            size="small"
            min={0}
            max={MAX_SORT_ORDER}
            precision={0}
            value={draft}
            disabled={disabled}
            aria-label={`${item.title} 排序值`}
            className="w-[92px]"
            onChange={(value) => setDraft(typeof value === "number" ? value : null)}
            onBlur={commit}
            onPressEnter={commit}
        />
    );
}

function CatalogCategoryCell({ item, disabled, onCommit }: { item: ShopWorkflowItem; disabled: boolean; onCommit: (overrideCategory: string) => void }) {
    const originalCategory = item.originalCategory || item.category;
    const isOverridden = Boolean(item.originalCategory && item.category !== item.originalCategory);
    const [draft, setDraft] = useState(isOverridden ? item.category : "");

    useEffect(() => {
        setDraft(item.originalCategory && item.category !== item.originalCategory ? item.category : "");
    }, [item.category, item.originalCategory]);

    const commit = (rawValue?: string) => {
        const trimmed = (rawValue ?? draft).trim();
        const currentOverride = isOverridden ? item.category : "";
        if (trimmed === currentOverride) {
            setDraft(currentOverride);
            return;
        }
        if (trimmed === originalCategory) {
            setDraft("");
            if (isOverridden) onCommit("");
            return;
        }
        setDraft(trimmed);
        onCommit(trimmed);
    };

    return (
        <div className="flex min-w-[168px] flex-col gap-1">
            <Input
                size="small"
                maxLength={MAX_CATEGORY_LENGTH}
                value={draft}
                disabled={disabled}
                placeholder={`默认：${originalCategory}`}
                aria-label={`${item.title} 分类覆盖`}
                allowClear
                onChange={(event) => setDraft(event.target.value)}
                onBlur={() => commit()}
                onPressEnter={() => commit()}
                onClear={() => commit("")}
            />
            <span className="truncate text-[var(--fs-caption)] text-[var(--admin-text-muted)]" title={`当前生效分类：${item.category}${isOverridden ? `（原分类：${originalCategory}）` : ""}`}>
                {isOverridden ? `已覆盖 · 原：${originalCategory}` : `生效：${item.category}`}
            </span>
        </div>
    );
}

/**
 * 电商工作流审核与官方模板管理页：
 * - 用户投稿审核队列：支持按状态筛选、Drawer 预览节点拓扑与封面示例图、通过/驳回(必填原因)/下架；
 * - 官方预置模板管理：支持按分类与关键词搜索、行内 Switch 与分类覆盖/排序值编辑。
 */
export default function EcommerceWorkflowsPage() {
    const { message } = App.useApp();
    const queryClient = useQueryClient();

    const [activeTab, setActiveTab] = useState<AdminWorkflowTab>("submissions");

    // Tab 1: 投稿审核队列筛选与交互状态
    const [submissionStatus, setSubmissionStatus] = useState<SubmissionStatusFilter>("pending");
    const [submissionQuery, setSubmissionQuery] = useState("");
    const [reviewingId, setReviewingId] = useState<string | null>(null);
    const [reviewBusy, setReviewBusy] = useState(false);
    const [rejectTarget, setRejectTarget] = useState<ShopWorkflowSubmission | null>(null);
    const [rejectNote, setRejectNote] = useState("");
    const [rejectError, setRejectError] = useState("");

    // Tab 2: 官方模板管理筛选与分页状态
    const [catalogCategory, setCatalogCategory] = useState<string>("all");
    const [catalogStatus, setCatalogStatus] = useState<CatalogStatusFilter>("all");
    const [catalogQuery, setCatalogQuery] = useState("");
    const [catalogPage, setCatalogPage] = useState(1);
    const [catalogPageSize, setCatalogPageSize] = useState(20);
    const [pendingCatalogKeys, setPendingCatalogKeys] = useState<Set<string>>(() => new Set());

    const overviewQuery = useQuery({
        queryKey: ADMIN_SHOP_WORKFLOWS_QUERY_KEY,
        queryFn: ({ signal }) => getAdminShopWorkflows(signal),
    });

    const overview = overviewQuery.data;
    const submissions = overview?.submissions ?? [];
    const catalog = overview?.catalog ?? [];

    const reviewingSubmission = useMemo(() => (reviewingId ? (submissions.find((row) => row.id === reviewingId) ?? null) : null), [reviewingId, submissions]);

    const submissionCounts = useMemo(() => {
        const counts: Record<SubmissionStatusFilter, number> = {
            all: submissions.length,
            pending: 0,
            approved: 0,
            rejected: 0,
            offline: 0,
        };
        for (const row of submissions) {
            counts[row.status] += 1;
        }
        return counts;
    }, [submissions]);

    const enabledCatalogCount = useMemo(() => catalog.filter((item) => item.enabled).length, [catalog]);

    const categoryOptions = useMemo(() => {
        const categories = new Set<string>();
        for (const item of catalog) {
            if (item.category.trim()) categories.add(item.category.trim());
            if (item.originalCategory?.trim()) categories.add(item.originalCategory.trim());
        }
        const sorted = Array.from(categories).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
        return [{ value: "all", label: "全部分类" }, ...sorted.map((category) => ({ value: category, label: category }))];
    }, [catalog]);

    const filteredSubmissions = useMemo(() => {
        const needle = submissionQuery.trim().toLowerCase();
        return submissions.filter((row) => {
            if (submissionStatus !== "all" && row.status !== submissionStatus) return false;
            if (!needle) return true;
            const tags = parseShopWorkflowTags(row.tagsJson);
            return (
                row.title.toLowerCase().includes(needle) ||
                row.userId.toLowerCase().includes(needle) ||
                row.category.toLowerCase().includes(needle) ||
                (row.description ?? "").toLowerCase().includes(needle) ||
                tags.some((tag) => tag.toLowerCase().includes(needle))
            );
        });
    }, [submissions, submissionStatus, submissionQuery]);

    const filteredCatalog = useMemo(() => {
        const needle = catalogQuery.trim().toLowerCase();
        return catalog.filter((item) => {
            if (catalogCategory !== "all" && item.category !== catalogCategory && item.originalCategory !== catalogCategory) return false;
            if (catalogStatus === "enabled" && !item.enabled) return false;
            if (catalogStatus === "disabled" && item.enabled) return false;
            if (catalogStatus === "featured" && !item.featured) return false;
            if (!needle) return true;
            return (
                item.title.toLowerCase().includes(needle) ||
                item.key.toLowerCase().includes(needle) ||
                item.category.toLowerCase().includes(needle) ||
                (item.originalCategory ?? "").toLowerCase().includes(needle) ||
                item.description.toLowerCase().includes(needle) ||
                item.tags.some((tag) => tag.toLowerCase().includes(needle))
            );
        });
    }, [catalog, catalogCategory, catalogStatus, catalogQuery]);

    const pagedCatalog = useMemo(() => {
        const start = (catalogPage - 1) * catalogPageSize;
        return filteredCatalog.slice(start, start + catalogPageSize);
    }, [filteredCatalog, catalogPage, catalogPageSize]);

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(filteredCatalog.length / catalogPageSize));
        if (catalogPage > maxPage) setCatalogPage(maxPage);
    }, [filteredCatalog.length, catalogPage, catalogPageSize]);

    const invalidateWorkflows = async () => {
        await queryClient.invalidateQueries({ queryKey: ADMIN_SHOP_WORKFLOWS_QUERY_KEY });
        void queryClient.invalidateQueries({ queryKey: ["shop-workflows"] });
    };

    const handlePatchCatalog = async (item: ShopWorkflowItem, patch: AdminShopWorkflowCatalogPatch, successText: string) => {
        if (pendingCatalogKeys.has(item.key)) return;
        setPendingCatalogKeys((prev) => {
            const next = new Set(prev);
            next.add(item.key);
            return next;
        });
        try {
            await patchAdminShopWorkflowCatalog(item.key, patch);
            message.success(successText);
            await invalidateWorkflows();
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : "更新官方模板配置失败");
        } finally {
            setPendingCatalogKeys((prev) => {
                const next = new Set(prev);
                next.delete(item.key);
                return next;
            });
        }
    };

    const handleReview = async (submission: ShopWorkflowSubmission, action: ShopWorkflowReviewAction, reviewNote?: string) => {
        if (reviewBusy) return;
        const trimmedNote = reviewNote?.trim() ?? "";
        if (action === "reject" && trimmedNote.length === 0) {
            setRejectError("请填写驳回原因后再提交");
            return;
        }
        setReviewBusy(true);
        try {
            await reviewAdminShopWorkflowSubmission(submission.id, {
                action,
                reviewNote: trimmedNote || undefined,
            });
            const actionText = action === "approve" ? "已通过并上架该工作流" : action === "reject" ? "已驳回该工作流投稿" : "已下架该工作流投稿";
            message.success(actionText);
            setRejectTarget(null);
            setRejectNote("");
            setRejectError("");
            setReviewingId(null);
            await invalidateWorkflows();
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : "审核操作失败");
        } finally {
            setReviewBusy(false);
        }
    };

    const openRejectModal = (submission: ShopWorkflowSubmission) => {
        setRejectTarget(submission);
        setRejectNote("");
        setRejectError("");
    };

    const closeRejectModal = () => {
        if (reviewBusy) return;
        setRejectTarget(null);
        setRejectNote("");
        setRejectError("");
    };

    const submissionColumns: ColumnsType<ShopWorkflowSubmission> = [
        {
            title: "工作流标题",
            key: "title",
            render: (_, row) => {
                const summary = summarizeShopWorkflowSnapshot(row.snapshotJson);
                return (
                    <div className="min-w-0 max-w-[320px]">
                        <div className="truncate font-medium text-[var(--admin-text-primary)]" title={row.title}>
                            {row.title}
                        </div>
                        <div className="mt-0.5 truncate text-[12px] text-[var(--admin-text-muted)]" title={row.description || undefined}>
                            {summary.nodeCount} 节点 · {summary.connectionCount} 连线
                            {row.description ? ` · ${row.description}` : ""}
                        </div>
                    </div>
                );
            },
        },
        {
            title: "投稿人",
            key: "userId",
            width: 170,
            render: (_, row) => (
                <span className="block max-w-[150px] truncate font-mono text-[12px] text-[var(--admin-text-secondary)]" title={row.userId}>
                    {row.userId}
                </span>
            ),
        },
        {
            title: "分类",
            key: "category",
            width: 140,
            render: (_, row) => <span className="text-[13px] text-[var(--admin-text-primary)]">{row.category}</span>,
        },
        {
            title: "公开授权",
            key: "publicAssetsApproved",
            width: 112,
            render: (_, row) => <AdminStatusBadge label={row.publicAssetsApproved ? "已授权" : "未授权"} tone={row.publicAssetsApproved ? "info" : "neutral"} />,
        },
        {
            title: "提交时间",
            key: "createdAt",
            width: 150,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-secondary)] tabular-nums">{formatDateTime(row.createdAt)}</span>,
        },
        {
            title: "状态",
            key: "status",
            width: 100,
            render: (_, row) => <AdminStatusBadge label={shopWorkflowStatusLabel[row.status]} tone={SUBMISSION_STATUS_TONE[row.status]} />,
        },
        {
            title: "操作",
            key: "actions",
            width: 108,
            fixed: "right",
            render: (_, row) => (
                <Button size="small" type={row.status === "pending" ? "primary" : "default"} icon={<Eye className="size-3.5" aria-hidden="true" />} onClick={() => setReviewingId(row.id)}>
                    审核
                </Button>
            ),
        },
    ];

    const catalogColumns: ColumnsType<ShopWorkflowItem> = [
        {
            title: "模板",
            key: "template",
            render: (_, item) => (
                <div className="flex min-w-0 max-w-[340px] items-center gap-3">
                    <CatalogCoverThumb src={item.coverThumbnailUrl || item.coverUrl} title={item.title} />
                    <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                            <span className="truncate font-medium text-[var(--admin-text-primary)]" title={item.title}>
                                {item.title}
                            </span>
                            {item.featured ? <AdminStatusBadge label="推荐" tone="info" /> : null}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[var(--fs-caption)] text-[var(--admin-text-muted)]" title={`${item.key} · ${item.nodeCount} 节点 · ${item.useCount} 次使用`}>
                            {item.key} · {item.nodeCount} 节点 · {item.useCount} 次使用
                        </div>
                    </div>
                </div>
            ),
        },
        {
            title: "分类覆盖",
            key: "category",
            width: 210,
            render: (_, item) => (
                <CatalogCategoryCell
                    item={item}
                    disabled={pendingCatalogKeys.has(item.key)}
                    onCommit={(overrideCategory) => {
                        void handlePatchCatalog(item, { overrideCategory }, overrideCategory ? `已将「${item.title}」分类覆盖为「${overrideCategory}」` : `已恢复「${item.title}」默认分类`);
                    }}
                />
            ),
        },
        {
            title: "排序值",
            key: "sortOrder",
            width: 118,
            render: (_, item) => (
                <CatalogSortOrderCell
                    item={item}
                    disabled={pendingCatalogKeys.has(item.key)}
                    onCommit={(sortOrder) => {
                        void handlePatchCatalog(item, { sortOrder }, `已更新「${item.title}」排序值为 ${sortOrder}`);
                    }}
                />
            ),
        },
        {
            title: "推荐置顶",
            key: "featured",
            width: 96,
            render: (_, item) => (
                <AdminSwitch
                    size="sm"
                    checked={item.featured}
                    loading={pendingCatalogKeys.has(item.key)}
                    disabled={pendingCatalogKeys.has(item.key)}
                    aria-label={`${item.featured ? "取消推荐" : "设为推荐"} ${item.title}`}
                    onChange={(featured) => {
                        void handlePatchCatalog(item, { featured }, `已${featured ? "设为推荐" : "取消推荐"}「${item.title}」`);
                    }}
                />
            ),
        },
        {
            title: "上架状态",
            key: "enabled",
            width: 140,
            render: (_, item) => (
                <div className="flex items-center gap-2">
                    <AdminSwitch
                        size="sm"
                        checked={item.enabled}
                        loading={pendingCatalogKeys.has(item.key)}
                        disabled={pendingCatalogKeys.has(item.key)}
                        aria-label={`${item.enabled ? "下架" : "上架"} ${item.title}`}
                        onChange={(enabled) => {
                            void handlePatchCatalog(item, { enabled }, `已${enabled ? "上架" : "下架"}「${item.title}」`);
                        }}
                    />
                    <AdminStatusBadge label={item.enabled ? "已上架" : "已下架"} tone={item.enabled ? "success" : "neutral"} />
                </div>
            ),
        },
    ];

    const reviewSummary = useMemo(() => (reviewingSubmission ? summarizeShopWorkflowSnapshot(reviewingSubmission.snapshotJson) : null), [reviewingSubmission]);
    const reviewTags = useMemo(() => (reviewingSubmission ? parseShopWorkflowTags(reviewingSubmission.tagsJson) : []), [reviewingSubmission]);
    const reviewPrettyJson = useMemo(() => (reviewingSubmission ? formatSnapshotJson(reviewingSubmission.snapshotJson) : ""), [reviewingSubmission]);

    const submissionFiltered = submissionStatus !== "all" || submissionQuery.trim().length > 0;
    const catalogFiltered = catalogCategory !== "all" || catalogStatus !== "all" || catalogQuery.trim().length > 0;

    return (
        <AdminPageFrame
            title="电商工作流"
            description="审核用户投稿的工作流与公开封面，并管理官方预置模板的上下架、推荐、分类与排序。"
            scroll
            actions={
                <Button className="shrink-0 whitespace-nowrap" icon={<RefreshCw className="size-4" aria-hidden="true" />} loading={overviewQuery.isFetching} onClick={() => void overviewQuery.refetch()}>
                    刷新
                </Button>
            }
        >
            <div className="admin-settings-stack pb-8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <AdminSegmented<AdminWorkflowTab>
                        ariaLabel="电商工作流管理视图"
                        value={activeTab}
                        onChange={setActiveTab}
                        options={[
                            {
                                value: "submissions",
                                label: submissionCounts.pending > 0 ? `用户投稿审核队列 (${submissionCounts.pending})` : "用户投稿审核队列",
                            },
                            {
                                value: "catalog",
                                label: overview ? `官方预置模板管理 (${overview.total})` : "官方预置模板管理",
                            },
                        ]}
                    />
                    <span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">{activeTab === "submissions" ? `共 ${filteredSubmissions.length} 条投稿` : `共 ${filteredCatalog.length} 套模板`}</span>
                </div>

                {overviewQuery.isError ? (
                    <Callout
                        tone="error"
                        title="读取电商工作流数据失败"
                        action={
                            <Button size="small" onClick={() => void overviewQuery.refetch()}>
                                重试
                            </Button>
                        }
                    >
                        {overviewQuery.error instanceof Error ? overviewQuery.error.message : "请稍后重试"}
                    </Callout>
                ) : null}

                <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 [&_.admin-stat-tile]:min-h-0 [&_.admin-stat-tile]:px-3.5 [&_.admin-stat-tile]:py-2.5 [&_.admin-stat-tile-detail]:mt-1 [&_.admin-stat-tile-value]:mt-1 [&_.admin-stat-tile-value]:text-[20px] [&_.admin-stat-tile-value]:leading-6">
                    <AdminStatTile label="待审核投稿" value={overview?.pending ?? "-"} detail={overview && overview.pending > 0 ? "待处理 · 核验拓扑与素材" : "需核验节点拓扑与公开素材"} />
                    <AdminStatTile label="投稿总数" value={overview ? submissions.length : "-"} detail={`已通过 ${submissionCounts.approved} · 已驳回 ${submissionCounts.rejected}`} />
                    <AdminStatTile label="官方预置模板" value={overview?.total ?? "-"} detail={`分类 ${overview?.categories.length ?? 0} 个`} />
                    <AdminStatTile label="已上架模板" value={overview ? enabledCatalogCount : "-"} detail={overview ? `已下架 ${overview.total - enabledCatalogCount}` : undefined} />
                </div>

                {activeTab === "submissions" ? (
                    <AdminDataTable<ShopWorkflowSubmission>
                        toolbar={
                            <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
                                <AdminSegmented<SubmissionStatusFilter>
                                    ariaLabel="投稿状态筛选"
                                    value={submissionStatus}
                                    onChange={setSubmissionStatus}
                                    options={[
                                        { value: "pending", label: `待审核 (${submissionCounts.pending})` },
                                        { value: "approved", label: `已通过 (${submissionCounts.approved})` },
                                        { value: "rejected", label: `已驳回 (${submissionCounts.rejected})` },
                                        { value: "offline", label: `已下架 (${submissionCounts.offline})` },
                                        { value: "all", label: `全部 (${submissionCounts.all})` },
                                    ]}
                                />
                                <Input
                                    allowClear
                                    prefix={<Search className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />}
                                    placeholder="搜索标题、投稿人、分类或标签"
                                    aria-label="搜索投稿"
                                    className="w-[240px] shrink-0"
                                    value={submissionQuery}
                                    onChange={(event) => setSubmissionQuery(event.target.value)}
                                />
                            </div>
                        }
                        toolbarActive={submissionFiltered}
                        onReset={() => {
                            setSubmissionStatus("all");
                            setSubmissionQuery("");
                        }}
                        table={{
                            rowKey: "id",
                            columns: submissionColumns,
                            dataSource: filteredSubmissions,
                            loading: overviewQuery.isLoading,
                            pagination: false,
                            size: "middle",
                            scroll: { x: 960 },
                        }}
                        empty={
                            <AdminTableEmpty
                                filtered={submissionFiltered}
                                title={submissionStatus === "pending" && !submissionQuery.trim() ? "当前没有待审核的工作流投稿" : undefined}
                                description="用户在电商画布提交的工作流会出现在这里，审核通过后会在工作流广场公开展示。"
                            />
                        }
                    />
                ) : (
                    <AdminDataTable<ShopWorkflowItem>
                        toolbar={
                            <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
                                <AdminSelect<string>
                                    ariaLabel="按分类筛选模板"
                                    value={catalogCategory}
                                    options={categoryOptions}
                                    className="w-[152px] shrink-0"
                                    onChange={(value) => {
                                        setCatalogCategory(value);
                                        setCatalogPage(1);
                                    }}
                                />
                                <AdminSegmented<CatalogStatusFilter>
                                    ariaLabel="按状态筛选模板"
                                    value={catalogStatus}
                                    onChange={(value) => {
                                        setCatalogStatus(value);
                                        setCatalogPage(1);
                                    }}
                                    options={[
                                        { value: "all", label: "全部" },
                                        { value: "enabled", label: "已上架" },
                                        { value: "disabled", label: "已下架" },
                                        { value: "featured", label: "推荐置顶" },
                                    ]}
                                />
                                <Input
                                    allowClear
                                    prefix={<Search className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />}
                                    placeholder="搜索模板名称、Key、分类或标签"
                                    aria-label="搜索官方模板"
                                    className="w-[240px] shrink-0"
                                    value={catalogQuery}
                                    onChange={(event) => {
                                        setCatalogQuery(event.target.value);
                                        setCatalogPage(1);
                                    }}
                                />
                            </div>
                        }
                        toolbarActive={catalogFiltered}
                        onReset={() => {
                            setCatalogCategory("all");
                            setCatalogStatus("all");
                            setCatalogQuery("");
                            setCatalogPage(1);
                        }}
                        trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {filteredCatalog.length} 套模板</span>}
                        table={{
                            rowKey: "key",
                            columns: catalogColumns,
                            dataSource: pagedCatalog,
                            loading: overviewQuery.isLoading,
                            pagination: false,
                            size: "middle",
                            scroll: { x: 880 },
                        }}
                        empty={<AdminTableEmpty filtered={catalogFiltered} title="没有匹配的官方模板" description="尝试清空筛选条件或调整关键词。" />}
                        footer={
                            filteredCatalog.length > 0 ? (
                                <PaginationBar
                                    current={catalogPage}
                                    pageSize={catalogPageSize}
                                    total={filteredCatalog.length}
                                    onChange={(nextPage, nextSize) => {
                                        setCatalogPage(nextSize !== catalogPageSize ? 1 : nextPage);
                                        setCatalogPageSize(nextSize);
                                    }}
                                    itemLabel="套"
                                />
                            ) : null
                        }
                    />
                )}
            </div>

            <AppDrawer
                rootClassName="admin-drawer"
                open={Boolean(reviewingSubmission)}
                title={reviewingSubmission ? `审核投稿：${reviewingSubmission.title}` : "审核投稿"}
                size={640}
                onClose={() => {
                    if (!reviewBusy) setReviewingId(null);
                }}
                footer={
                    reviewingSubmission ? (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[12px] text-[var(--admin-text-muted)]">当前状态：{shopWorkflowStatusLabel[reviewingSubmission.status]}</span>
                            <div className="flex flex-wrap items-center gap-2">
                                <Button disabled={reviewBusy} onClick={() => setReviewingId(null)}>
                                    关闭
                                </Button>
                                {reviewingSubmission.status === "pending" ? (
                                    <Button danger icon={<X className="size-3.5" aria-hidden="true" />} disabled={reviewBusy} onClick={() => openRejectModal(reviewingSubmission)}>
                                        驳回
                                    </Button>
                                ) : null}
                                {reviewingSubmission.status === "approved" ? (
                                    <Button danger loading={reviewBusy} disabled={reviewBusy} onClick={() => void handleReview(reviewingSubmission, "offline")}>
                                        下架
                                    </Button>
                                ) : (
                                    <Button type="primary" icon={<Check className="size-3.5" aria-hidden="true" />} loading={reviewBusy} disabled={reviewBusy} onClick={() => void handleReview(reviewingSubmission, "approve")}>
                                        通过上架
                                    </Button>
                                )}
                            </div>
                        </div>
                    ) : null
                }
            >
                {reviewingSubmission && reviewSummary ? (
                    <div className="flex flex-col gap-5 text-[13px]">
                        <div className="flex flex-wrap items-center gap-2">
                            <AdminStatusBadge label={shopWorkflowStatusLabel[reviewingSubmission.status]} tone={SUBMISSION_STATUS_TONE[reviewingSubmission.status]} />
                            <Tag>{reviewingSubmission.category}</Tag>
                            <span className="inline-flex items-center gap-1 text-[12px] text-[var(--admin-text-secondary)]">
                                <ShieldCheck className="size-3.5" aria-hidden="true" />
                                {reviewingSubmission.publicAssetsApproved ? "投稿人已确认公开素材授权" : "未勾选公开素材授权"}
                            </span>
                        </div>

                        <dl className="grid grid-cols-1 gap-2 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3 text-[12px] sm:grid-cols-2">
                            <div>
                                <dt className="text-[var(--admin-text-muted)]">投稿人 ID</dt>
                                <dd className="mt-0.5 break-all font-mono text-[var(--admin-text-primary)]">{reviewingSubmission.userId}</dd>
                            </div>
                            <div>
                                <dt className="text-[var(--admin-text-muted)]">提交时间</dt>
                                <dd className="mt-0.5 text-[var(--admin-text-primary)] tabular-nums">{formatDateTime(reviewingSubmission.createdAt)}</dd>
                            </div>
                            <div>
                                <dt className="text-[var(--admin-text-muted)]">最近审核时间</dt>
                                <dd className="mt-0.5 text-[var(--admin-text-primary)] tabular-nums">{formatDateTime(reviewingSubmission.reviewedAt)}</dd>
                            </div>
                            <div>
                                <dt className="text-[var(--admin-text-muted)]">被克隆次数</dt>
                                <dd className="mt-0.5 text-[var(--admin-text-primary)] tabular-nums">{reviewingSubmission.useCount}</dd>
                            </div>
                        </dl>

                        {reviewingSubmission.description ? (
                            <section className="space-y-1.5">
                                <h3 className="text-[12px] font-semibold text-[var(--admin-text-secondary)]">工作流说明</h3>
                                <p className="m-0 leading-relaxed text-[var(--admin-text-primary)]">{reviewingSubmission.description}</p>
                            </section>
                        ) : null}

                        {reviewTags.length > 0 ? (
                            <section className="space-y-1.5">
                                <h3 className="text-[12px] font-semibold text-[var(--admin-text-secondary)]">标签</h3>
                                <div className="flex flex-wrap gap-1.5">
                                    {reviewTags.map((tag) => (
                                        <Tag key={tag}>{tag}</Tag>
                                    ))}
                                </div>
                            </section>
                        ) : null}

                        {reviewingSubmission.reviewNote ? (
                            <Callout tone={reviewingSubmission.status === "rejected" ? "error" : "info"} title={reviewingSubmission.status === "rejected" ? "历史驳回原因" : "审核备注"}>
                                {reviewingSubmission.reviewNote}
                            </Callout>
                        ) : null}

                        <section className="space-y-2">
                            <h3 className="text-[12px] font-semibold text-[var(--admin-text-secondary)]">公开封面示例图</h3>
                            <SubmissionCoverPreview resourceId={reviewingSubmission.coverResourceId} title={reviewingSubmission.title} />
                        </section>

                        <section className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                                <h3 className="text-[12px] font-semibold text-[var(--admin-text-secondary)]">节点拓扑摘要</h3>
                                <span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">
                                    {reviewSummary.nodeCount} 个节点 · {reviewSummary.connectionCount} 条连线
                                </span>
                            </div>
                            {reviewSummary.nodes.length > 0 ? (
                                <div className="flex flex-wrap gap-1.5">
                                    {reviewSummary.nodes.map((node) => (
                                        <span key={node.id} className="inline-flex items-center gap-1 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] px-2 py-1 text-[12px] text-[var(--admin-text-primary)]">
                                            <span className="font-mono text-[var(--fs-caption)] text-[var(--admin-text-muted)]">{node.type}</span>
                                            <span>{node.title || node.id}</span>
                                        </span>
                                    ))}
                                </div>
                            ) : (
                                <p className="m-0 text-[12px] text-[var(--admin-text-muted)]">未解析到有效节点</p>
                            )}
                            <pre className="m-0 max-h-80 overflow-auto rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3 font-mono text-[var(--fs-caption)] leading-relaxed text-[var(--admin-text-secondary)]">
                                {reviewPrettyJson}
                            </pre>
                        </section>
                    </div>
                ) : null}
            </AppDrawer>

            <AppModal
                rootClassName="admin-modal-root"
                open={Boolean(rejectTarget)}
                title={rejectTarget ? `驳回投稿：${rejectTarget.title}` : "驳回投稿"}
                okText="确认驳回"
                okButtonProps={{ danger: true, disabled: rejectNote.trim().length === 0 }}
                cancelText="取消"
                confirmLoading={reviewBusy}
                mask={{ closable: !reviewBusy }}
                closable={!reviewBusy}
                onCancel={closeRejectModal}
                onOk={() => {
                    if (!rejectTarget) return;
                    const trimmed = rejectNote.trim();
                    if (!trimmed) {
                        setRejectError("请填写驳回原因后再提交");
                        return;
                    }
                    void handleReview(rejectTarget, "reject", trimmed);
                }}
            >
                <div className="flex flex-col gap-2">
                    <p className="m-0 text-[13px] text-[var(--admin-text-secondary)]">请说明驳回原因，投稿人将在「我的投稿」中看到该说明。</p>
                    <Input.TextArea
                        autoFocus
                        value={rejectNote}
                        maxLength={MAX_REVIEW_NOTE_LENGTH}
                        showCount
                        autoSize={{ minRows: 3, maxRows: 6 }}
                        placeholder="例如：节点连线不完整 / 封面示例图包含未授权品牌水印"
                        status={rejectError ? "error" : undefined}
                        onChange={(event) => {
                            const next = event.target.value;
                            setRejectNote(next);
                            if (rejectError && next.trim().length > 0) setRejectError("");
                        }}
                    />
                    {rejectError ? (
                        <p className="m-0 text-[12px] text-[var(--admin-status-error)]" role="alert">
                            {rejectError}
                        </p>
                    ) : null}
                </div>
            </AppModal>
        </AdminPageFrame>
    );
}
