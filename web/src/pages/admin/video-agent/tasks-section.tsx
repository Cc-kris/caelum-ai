import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Ban, CheckCircle2, Eye, RotateCcw, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import { AppModal } from "@/components/ui/product/app-modal";
import { formatCredits } from "@/constant/credits";
import { AdminDataTable, AdminStatTile, AdminStatusBadge, AdminTableEmpty, PaginationBar } from "@/pages/admin/components/admin-ui";
import { AdminSegmented, AdminSelect, Callout } from "@/pages/admin/ui/controls";
import {
    ADMIN_BILLING_RESOLVE_ROUTE,
    cancelAdminVideoAgentTask,
    classifyVideoAgentCancelReceipt,
    getAdminVideoAgentTask,
    isVideoAgentTaskCancelable,
    listAdminVideoAgentTasks,
    type ShopClipAttemptSummary,
    type VideoAgentCancelReceipt,
    type VideoAgentTaskKind,
    type VideoReplicationAnalysis,
    type VideoReplicationRun,
} from "@/services/api/admin-video-agent";
import { listAdminBillingOrders, resolveAdminBillingOrder } from "@/services/api/wallet";

import { TASK_KIND_LABEL, VIDEO_AGENT_QUERY_KEYS, formatVideoAgentDateTime, formatVideoAgentJson, getBillingStatusMeta, getErrorMessage, getTaskStatusMeta } from "./shared";

type TasksViewTab = VideoAgentTaskKind | "billing";
type CancelTarget = { kind: VideoAgentTaskKind; id: string; userId: string; status: string };
type DrawerTarget = { kind: VideoAgentTaskKind; id: string };
type ResolveTarget = { orderId: string; reservedMicrocredits: number; action: "settle" | "refund" };

interface TaskTableRow {
    rowKey: string;
    kind: VideoAgentTaskKind;
    id: string;
    projectId: string;
    userId: string;
    status: string;
    detailText: string;
    errorMessage?: string;
    updatedAt: string;
}

const TASK_STATUS_OPTIONS = [
    { value: "all", label: "全部状态" },
    { value: "pending", label: "待调度" },
    { value: "queued", label: "排队中" },
    { value: "running", label: "执行中" },
    { value: "succeeded", label: "成功" },
    { value: "completed", label: "已完成" },
    { value: "failed", label: "失败" },
    { value: "canceled", label: "已取消" },
];

const BILLING_STATUS_OPTIONS = [
    { value: "uncertain", label: "待人工核对" },
    { value: "review", label: "全部待复核" },
    { value: "all", label: "全部订单" },
];

function toTaskRowFromRun(row: VideoReplicationRun): TaskTableRow {
    return {
        rowKey: `run:${row.id}`,
        kind: "run",
        id: row.id,
        projectId: row.projectId,
        userId: row.userId,
        status: row.status,
        detailText: `${row.videoModelId || "默认模型"} · 成功 ${row.succeededCount} / 失败 ${row.failedCount} / 共 ${row.segmentCount} 段`,
        errorMessage: row.errorMessage,
        updatedAt: row.updatedAt,
    };
}

function toTaskRowFromAnalysis(row: VideoReplicationAnalysis): TaskTableRow {
    return {
        rowKey: `analysis:${row.id}`,
        kind: "analysis",
        id: row.id,
        projectId: row.projectId,
        userId: row.userId,
        status: row.status,
        detailText: "参考视频拆解分析",
        errorMessage: row.errorMessage,
        updatedAt: row.updatedAt,
    };
}

function toTaskRowFromClip(row: ShopClipAttemptSummary): TaskTableRow {
    return {
        rowKey: `clip:${row.id}`,
        kind: "clip",
        id: row.id,
        projectId: row.projectId,
        userId: row.userId,
        status: row.status,
        detailText: `渲染进度 ${row.progress ?? 0}%`,
        errorMessage: row.errorMessage,
        updatedAt: row.updatedAt,
    };
}

export function TasksSection() {
    const { message } = App.useApp();
    const queryClient = useQueryClient();

    const [activeTab, setActiveTab] = useState<TasksViewTab>("run");
    const [taskStatus, setTaskStatus] = useState("all");
    const [userIdInput, setUserIdInput] = useState("");
    const [taskUserId, setTaskUserId] = useState("");
    const [keywordInput, setKeywordInput] = useState("");
    const [taskKeyword, setTaskKeyword] = useState("");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [cancelTarget, setCancelTarget] = useState<CancelTarget | null>(null);
    const [cancelReceipt, setCancelReceipt] = useState<{ target: CancelTarget; receipt: VideoAgentCancelReceipt } | null>(null);
    const [drawerTarget, setDrawerTarget] = useState<DrawerTarget | null>(null);

    const [billingStatus, setBillingStatus] = useState("uncertain");
    const [billingSearchInput, setBillingSearchInput] = useState("");
    const [billingKeyword, setBillingKeyword] = useState("");
    const [billingPage, setBillingPage] = useState(1);
    const [billingPageSize, setBillingPageSize] = useState(20);
    const [resolveTarget, setResolveTarget] = useState<ResolveTarget | null>(null);
    const [resolveNote, setResolveNote] = useState("");
    const [resolveError, setResolveError] = useState("");

    useEffect(() => {
        const timer = window.setTimeout(() => {
            const nextUser = userIdInput.trim();
            const nextKw = keywordInput.trim();
            setTaskUserId((prev) => {
                if (prev !== nextUser) setPage(1);
                return nextUser;
            });
            setTaskKeyword((prev) => {
                if (prev !== nextKw) setPage(1);
                return nextKw;
            });
        }, 250);
        return () => window.clearTimeout(timer);
    }, [userIdInput, keywordInput]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            const next = billingSearchInput.trim();
            setBillingKeyword((prev) => {
                if (prev !== next) setBillingPage(1);
                return next;
            });
        }, 220);
        return () => window.clearTimeout(timer);
    }, [billingSearchInput]);

    const activeTaskKind: VideoAgentTaskKind | null = activeTab === "billing" ? null : activeTab;

    const countsQuery = useQuery({
        queryKey: [...VIDEO_AGENT_QUERY_KEYS.tasks, "counts", taskStatus, taskUserId, taskKeyword],
        queryFn: ({ signal }) =>
            listAdminVideoAgentTasks(
                {
                    kind: "all",
                    status: taskStatus,
                    userId: taskUserId || undefined,
                    keyword: taskKeyword || undefined,
                    page: 1,
                    pageSize: 1,
                },
                signal,
            ),
    });

    const tasksQuery = useQuery({
        queryKey: [...VIDEO_AGENT_QUERY_KEYS.tasks, "list", activeTaskKind, taskStatus, taskUserId, taskKeyword, page, pageSize],
        queryFn: ({ signal }) => {
            if (!activeTaskKind) throw new Error("missing task kind");
            return listAdminVideoAgentTasks(
                {
                    kind: activeTaskKind,
                    status: taskStatus,
                    userId: taskUserId || undefined,
                    keyword: taskKeyword || undefined,
                    page,
                    pageSize,
                },
                signal,
            );
        },
        enabled: activeTaskKind !== null,
    });

    const detailQuery = useQuery({
        queryKey: drawerTarget ? VIDEO_AGENT_QUERY_KEYS.taskDetail(drawerTarget.kind, drawerTarget.id) : ["admin-video-agent", "task-detail", "none"],
        queryFn: ({ signal }) => {
            if (!drawerTarget) throw new Error("missing target");
            return getAdminVideoAgentTask(drawerTarget.id, drawerTarget.kind, signal);
        },
        enabled: Boolean(drawerTarget),
    });

    const billingQuery = useQuery({
        queryKey: [...VIDEO_AGENT_QUERY_KEYS.billingOrders, billingStatus, billingKeyword, billingPage, billingPageSize],
        queryFn: () => listAdminBillingOrders({ status: billingStatus, keyword: billingKeyword || undefined, page: billingPage, pageSize: billingPageSize }),
    });

    const cancelMutation = useMutation({
        mutationFn: (target: CancelTarget) => cancelAdminVideoAgentTask(target.id, target.kind),
        onSuccess: (receipt, target) => {
            const tone = classifyVideoAgentCancelReceipt(receipt);
            if (tone === "error") {
                message.warning(`终止回执：成功 ${receipt.terminatedCount}，失败 ${receipt.cancelFailedCount}，请查看回执详情`);
            } else if (tone === "warning") {
                message.warning(`终止回执：待确认 ${receipt.cancelPendingCount}，待核对账单 ${receipt.uncertainOrderCount}`);
            } else {
                message.success(`终止回执：已终止 ${receipt.terminatedCount}，已退款订单 ${receipt.refundedOrderCount}`);
            }
            setCancelTarget(null);
            setCancelReceipt({ target, receipt });
            void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.tasks });
            void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.overview });
            void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.billingOrders });
            if (drawerTarget && drawerTarget.id === target.id && drawerTarget.kind === target.kind) {
                void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.taskDetail(target.kind, target.id) });
            }
        },
        onError: (cause) => {
            message.error(getErrorMessage(cause, "强制终止任务失败"));
        },
    });

    const resolveMutation = useMutation({
        mutationFn: ({ orderId, action, note }: { orderId: string; action: "settle" | "refund"; note: string }) => resolveAdminBillingOrder(orderId, { action, note }),
        onSuccess: (_, variables) => {
            message.success(variables.action === "settle" ? "账单已人工结算" : "预授权积分已人工退回");
            setResolveTarget(null);
            setResolveNote("");
            setResolveError("");
            void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.billingOrders });
            if (drawerTarget) {
                void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.taskDetail(drawerTarget.kind, drawerTarget.id) });
            }
        },
        onError: (cause) => {
            message.error(getErrorMessage(cause, "核对处理计费订单失败"));
        },
    });

    const runsTotal = activeTaskKind === "run" && tasksQuery.data ? tasksQuery.data.runsTotal : (countsQuery.data?.runsTotal ?? 0);
    const analysesTotal = activeTaskKind === "analysis" && tasksQuery.data ? tasksQuery.data.analysesTotal : (countsQuery.data?.analysesTotal ?? 0);
    const clipsTotal = activeTaskKind === "clip" && tasksQuery.data ? tasksQuery.data.clipsTotal : (countsQuery.data?.clipsTotal ?? 0);
    const runsTotalLoading = activeTaskKind === "run" ? tasksQuery.isLoading && !countsQuery.data : countsQuery.isLoading;
    const analysesTotalLoading = activeTaskKind === "analysis" ? tasksQuery.isLoading && !countsQuery.data : countsQuery.isLoading;
    const clipsTotalLoading = activeTaskKind === "clip" ? tasksQuery.isLoading && !countsQuery.data : countsQuery.isLoading;

    const taskRows = useMemo<TaskTableRow[]>(() => {
        if (!tasksQuery.data) return [];
        if (activeTaskKind === "run") return tasksQuery.data.runs.map(toTaskRowFromRun);
        if (activeTaskKind === "analysis") return tasksQuery.data.analyses.map(toTaskRowFromAnalysis);
        if (activeTaskKind === "clip") return tasksQuery.data.clips.map(toTaskRowFromClip);
        return [];
    }, [activeTaskKind, tasksQuery.data]);

    const currentTaskTotal = activeTaskKind === "run" ? runsTotal : activeTaskKind === "analysis" ? analysesTotal : activeTaskKind === "clip" ? clipsTotal : 0;
    const hasTaskFilters = taskStatus !== "all" || Boolean(taskUserId) || Boolean(taskKeyword);

    const orders = billingQuery.data?.orders ?? [];
    const ordersTotal = billingQuery.data?.total ?? 0;

    const taskColumns: ColumnsType<TaskTableRow> = [
        {
            title: "类型",
            key: "kind",
            width: 96,
            render: (_, row) => <Tag className="m-0">{TASK_KIND_LABEL[row.kind]}</Tag>,
        },
        {
            title: "任务 ID / 项目",
            key: "id",
            width: 240,
            render: (_, row) => (
                <div className="min-w-0">
                    <div className="truncate font-mono text-[12px] font-medium text-[var(--admin-text-primary)]">{row.id}</div>
                    <div className="truncate font-mono text-[var(--fs-caption)] text-[var(--admin-text-muted)]">项目: {row.projectId}</div>
                </div>
            ),
        },
        {
            title: "用户 ID",
            key: "userId",
            width: 168,
            render: (_, row) => <span className="font-mono text-[var(--fs-caption)] text-[var(--admin-text-secondary)]">{row.userId}</span>,
        },
        {
            title: "摘要",
            key: "summary",
            render: (_, row) => (
                <div className="min-w-0">
                    <div className="truncate text-[12px] text-[var(--admin-text-primary)]">{row.detailText}</div>
                    {row.errorMessage ? <div className="truncate text-[var(--fs-caption)] text-[var(--admin-status-error)]">{row.errorMessage}</div> : null}
                </div>
            ),
        },
        {
            title: "状态",
            key: "status",
            width: 100,
            render: (_, row) => {
                const meta = getTaskStatusMeta(row.status);
                return <AdminStatusBadge label={meta.label} tone={meta.tone} />;
            },
        },
        {
            title: "更新时间",
            key: "updatedAt",
            width: 140,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">{formatVideoAgentDateTime(row.updatedAt)}</span>,
        },
        {
            title: "操作",
            key: "actions",
            width: 164,
            fixed: "right",
            render: (_, row) => (
                <div className="flex items-center gap-1.5">
                    <Button size="small" icon={<Eye className="size-3.5" aria-hidden="true" />} onClick={() => setDrawerTarget({ kind: row.kind, id: row.id })}>
                        详情
                    </Button>
                    {isVideoAgentTaskCancelable(row.status) ? (
                        <Button size="small" danger icon={<Ban className="size-3.5" aria-hidden="true" />} onClick={() => setCancelTarget({ kind: row.kind, id: row.id, userId: row.userId, status: row.status })}>
                            终止
                        </Button>
                    ) : null}
                </div>
            ),
        },
    ];

    const billingColumns: ColumnsType<(typeof orders)[number]> = [
        {
            title: "订单 ID / 场景",
            key: "id",
            width: 240,
            render: (_, order) => (
                <div className="min-w-0">
                    <div className="truncate font-mono text-[12px] font-medium text-[var(--admin-text-primary)]">{order.id}</div>
                    <div className="truncate text-[var(--fs-caption)] text-[var(--admin-text-muted)]">
                        {order.scene || "—"} · {order.model || "—"}
                    </div>
                </div>
            ),
        },
        {
            title: "用户",
            key: "user",
            width: 160,
            render: (_, order) => (
                <div className="min-w-0">
                    <div className="truncate text-[12px] text-[var(--admin-text-primary)]">{order.userDisplayName || order.userAccount || order.userId}</div>
                    <div className="truncate font-mono text-[var(--fs-caption)] text-[var(--admin-text-muted)]">{order.userId}</div>
                </div>
            ),
        },
        {
            title: "预授权 / 实扣",
            key: "amount",
            width: 150,
            render: (_, order) => (
                <span className="text-[12px] text-[var(--admin-text-secondary)] tabular-nums">
                    {formatCredits(order.reservedAmountMicrocredits)} / {formatCredits(order.actualAmountMicrocredits)}
                </span>
            ),
        },
        {
            title: "状态",
            key: "status",
            width: 112,
            render: (_, order) => {
                const meta = getBillingStatusMeta(order.status);
                return <AdminStatusBadge label={meta.label} tone={meta.tone} />;
            },
        },
        {
            title: "错误信息",
            key: "error",
            render: (_, order) => <span className="text-[12px] text-[var(--admin-text-muted)]">{order.error || order.resolutionNote || "—"}</span>,
        },
        {
            title: "人工核对",
            key: "actions",
            width: 184,
            fixed: "right",
            render: (_, order) =>
                order.status === "uncertain" || order.status === "reserved" || order.status === "running" ? (
                    <div className="flex items-center gap-1.5">
                        <Button
                            size="small"
                            icon={<CheckCircle2 className="size-3.5" aria-hidden="true" />}
                            onClick={() => {
                                setResolveTarget({ orderId: order.id, reservedMicrocredits: order.reservedAmountMicrocredits, action: "settle" });
                                setResolveNote("");
                                setResolveError("");
                            }}
                        >
                            结算
                        </Button>
                        <Button
                            size="small"
                            danger
                            icon={<RotateCcw className="size-3.5" aria-hidden="true" />}
                            onClick={() => {
                                setResolveTarget({ orderId: order.id, reservedMicrocredits: order.reservedAmountMicrocredits, action: "refund" });
                                setResolveNote("");
                                setResolveError("");
                            }}
                        >
                            退款
                        </Button>
                    </div>
                ) : (
                    <Tag className="m-0">已处理</Tag>
                ),
        },
    ];

    const submitResolve = () => {
        if (!resolveTarget) return;
        const note = resolveNote.trim();
        if (!note) {
            setResolveError("请填写核对依据（例如：已核对上游日志确认未生成产物）");
            return;
        }
        resolveMutation.mutate({ orderId: resolveTarget.orderId, action: resolveTarget.action, note });
    };

    const detail = detailQuery.data;

    return (
        <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <AdminStatTile label="复刻运行" value={runsTotalLoading ? "—" : runsTotal} detail="视频复刻运行任务" />
                <AdminStatTile label="参考分析" value={analysesTotalLoading ? "—" : analysesTotal} detail="参考视频拆解分析任务" />
                <AdminStatTile label="抖音成片" value={clipsTotalLoading ? "—" : clipsTotal} detail="抖音直发剪辑任务" />
                <AdminStatTile
                    label="待核对账单"
                    value={billingQuery.isLoading ? "—" : ordersTotal}
                    detail="待人工核对的异常结算单"
                    trend={billingStatus === "uncertain" ? { value: ordersTotal > 0 ? "需处理" : "已清零", tone: ordersTotal > 0 ? "warning" : "success" } : { value: billingStatus === "review" ? "全部待复核" : "全部订单", tone: "neutral" }}
                />
            </div>

            <AdminSegmented<TasksViewTab>
                ariaLabel="切换任务与账单视图"
                className="w-fit max-w-full"
                value={activeTab}
                onChange={(next) => {
                    setActiveTab(next);
                    setPage(1);
                }}
                options={[
                    { value: "run", label: `复刻运行 (${runsTotal})` },
                    { value: "analysis", label: `参考分析 (${analysesTotal})` },
                    { value: "clip", label: `抖音成片 (${clipsTotal})` },
                    { value: "billing", label: `异常账单核对 (${ordersTotal})` },
                ]}
            />

            {activeTab !== "billing" ? (
                <>
                    {tasksQuery.isError ? (
                        <Callout tone="error" title="读取全站视频任务失败">
                            {getErrorMessage(tasksQuery.error, "请刷新重试。")}
                        </Callout>
                    ) : null}
                    <AdminDataTable<TaskTableRow>
                        toolbar={
                            <div className="flex min-w-0 flex-wrap items-center gap-2 lg:flex-nowrap">
                                <AdminSelect<string>
                                    ariaLabel="按状态筛选视频任务"
                                    value={taskStatus}
                                    className="w-[140px] shrink-0"
                                    options={TASK_STATUS_OPTIONS}
                                    onChange={(next) => {
                                        setTaskStatus(next);
                                        setPage(1);
                                    }}
                                />
                                <Input allowClear placeholder="按用户 ID 筛选" style={{ width: 176 }} className="shrink-0" value={userIdInput} onChange={(e) => setUserIdInput(e.target.value)} />
                                <Input
                                    allowClear
                                    prefix={<Search className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />}
                                    placeholder="搜索任务、项目或模型"
                                    style={{ width: 248 }}
                                    className="shrink-0"
                                    value={keywordInput}
                                    onChange={(e) => setKeywordInput(e.target.value)}
                                />
                            </div>
                        }
                        toolbarActive={hasTaskFilters}
                        onReset={() => {
                            setTaskStatus("all");
                            setUserIdInput("");
                            setTaskUserId("");
                            setKeywordInput("");
                            setTaskKeyword("");
                            setPage(1);
                        }}
                        trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {currentTaskTotal} 条任务</span>}
                        table={{
                            rowKey: "rowKey",
                            columns: taskColumns,
                            dataSource: taskRows,
                            loading: tasksQuery.isLoading || tasksQuery.isFetching,
                            pagination: false,
                            size: "middle",
                            scroll: { x: 960 },
                        }}
                        empty={<AdminTableEmpty filtered={hasTaskFilters} title="暂无匹配的视频任务" />}
                        footer={
                            currentTaskTotal > 0 ? (
                                <PaginationBar
                                    current={page}
                                    pageSize={pageSize}
                                    total={currentTaskTotal}
                                    itemLabel="条"
                                    onChange={(nextPage, nextSize) => {
                                        setPage(nextSize !== pageSize ? 1 : nextPage);
                                        setPageSize(nextSize);
                                    }}
                                />
                            ) : null
                        }
                    />
                </>
            ) : (
                <>
                    <Callout tone="info" title="复用系统管理员账单人工核对接口">
                        对待人工核对异常结算单的结算与退款直接调用 <code>POST {ADMIN_BILLING_RESOLVE_ROUTE}</code>，要求填写核对依据（<code>note</code>）并记录管理员审计日志。
                    </Callout>
                    {billingQuery.isError ? (
                        <Callout tone="error" title="读取计费订单失败">
                            {getErrorMessage(billingQuery.error, "请刷新重试。")}
                        </Callout>
                    ) : null}
                    <AdminDataTable<(typeof orders)[number]>
                        toolbar={
                            <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
                                <AdminSelect<string>
                                    ariaLabel="按状态筛选计费订单"
                                    value={billingStatus}
                                    className="w-[180px] shrink-0"
                                    options={BILLING_STATUS_OPTIONS}
                                    onChange={(next) => {
                                        setBillingStatus(next);
                                        setBillingPage(1);
                                    }}
                                />
                                <Input
                                    allowClear
                                    prefix={<Search className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />}
                                    placeholder="搜索模型、场景或用户名"
                                    style={{ width: 256 }}
                                    className="shrink-0"
                                    value={billingSearchInput}
                                    onChange={(e) => setBillingSearchInput(e.target.value)}
                                />
                            </div>
                        }
                        toolbarActive={billingStatus !== "uncertain" || Boolean(billingKeyword)}
                        onReset={() => {
                            setBillingStatus("uncertain");
                            setBillingSearchInput("");
                            setBillingKeyword("");
                            setBillingPage(1);
                        }}
                        trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {ordersTotal} 条订单</span>}
                        table={{
                            rowKey: "id",
                            columns: billingColumns,
                            dataSource: orders,
                            loading: billingQuery.isLoading,
                            pagination: false,
                            size: "middle",
                            scroll: { x: 940 },
                        }}
                        empty={<AdminTableEmpty filtered={billingStatus !== "uncertain" || Boolean(billingKeyword)} title="当前没有待人工核对的异常订单" />}
                        footer={
                            ordersTotal > 0 ? (
                                <PaginationBar
                                    current={billingPage}
                                    pageSize={billingPageSize}
                                    total={ordersTotal}
                                    itemLabel="条"
                                    onChange={(nextPage, nextSize) => {
                                        setBillingPage(nextSize !== billingPageSize ? 1 : nextPage);
                                        setBillingPageSize(nextSize);
                                    }}
                                />
                            ) : null
                        }
                    />
                </>
            )}

            <AppDrawer open={Boolean(drawerTarget)} title={drawerTarget ? `${TASK_KIND_LABEL[drawerTarget.kind]}详情 · ${drawerTarget.id}` : "任务详情"} size={680} onClose={() => setDrawerTarget(null)}>
                <div className="flex flex-col gap-4 p-4 text-[13px]">
                    {detailQuery.isLoading ? <div className="text-[12px] text-[var(--admin-text-muted)]">正在加载任务详情、分段、事件与账单…</div> : null}

                    {detailQuery.isError ? (
                        <Callout tone="error" title="读取任务详情失败">
                            {getErrorMessage(detailQuery.error, "请关闭后重试。")}
                        </Callout>
                    ) : null}

                    {detail ? (
                        <>
                            <div className="grid grid-cols-2 gap-2.5 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3 text-[12px]">
                                <div>
                                    <div className="text-[var(--admin-text-muted)]">用户 ID</div>
                                    <div className="font-mono text-[var(--admin-text-primary)]">{detail.task.userId}</div>
                                </div>
                                <div>
                                    <div className="text-[var(--admin-text-muted)]">项目 ID</div>
                                    <div className="font-mono text-[var(--admin-text-primary)]">{detail.task.projectId}</div>
                                </div>
                                <div>
                                    <div className="text-[var(--admin-text-muted)]">创建时间</div>
                                    <div className="tabular-nums text-[var(--admin-text-primary)]">{formatVideoAgentDateTime(detail.task.createdAt)}</div>
                                </div>
                                <div>
                                    <div className="text-[var(--admin-text-muted)]">完成时间</div>
                                    <div className="tabular-nums text-[var(--admin-text-primary)]">{formatVideoAgentDateTime(detail.task.finishedAt)}</div>
                                </div>
                                {detail.kind === "clip" ? (
                                    <>
                                        <div>
                                            <div className="text-[var(--admin-text-muted)]">渲染进度</div>
                                            <div className="tabular-nums text-[var(--admin-text-primary)]">{detail.task.progress}%</div>
                                        </div>
                                        <div>
                                            <div className="text-[var(--admin-text-muted)]">输出资源</div>
                                            <div className="font-mono text-[var(--admin-text-primary)]">{detail.task.outputResourceId || "—"}</div>
                                        </div>
                                    </>
                                ) : null}
                            </div>

                            {detail.task.errorMessage ? (
                                <Callout tone="error" title={`错误 (${detail.task.errorCode || "ERROR"})`}>
                                    {detail.task.errorMessage}
                                </Callout>
                            ) : null}

                            <section className="flex flex-col gap-2">
                                <div className="text-[12px] font-semibold text-[var(--admin-text-primary)]">关联账单（{detail.billingOrders.length}）</div>
                                {detail.billingOrders.length === 0 ? (
                                    <div className="rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] px-3 py-2 text-[12px] text-[var(--admin-text-muted)]">暂无关联计费订单</div>
                                ) : (
                                    <div className="flex flex-col gap-2">
                                        {detail.billingOrders.map((order) => {
                                            const meta = getBillingStatusMeta(order.status);
                                            const canResolve = order.uncertain || order.status === "reserved" || order.status === "running";
                                            return (
                                                <div key={order.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3 text-[12px]">
                                                    <div className="min-w-0 flex-1">
                                                        <div className="flex flex-wrap items-center gap-2">
                                                            <span className="font-mono font-medium text-[var(--admin-text-primary)]">{order.id}</span>
                                                            <AdminStatusBadge label={meta.label} tone={meta.tone} />
                                                        </div>
                                                        <div className="mt-1 text-[var(--fs-caption)] text-[var(--admin-text-muted)] tabular-nums">
                                                            预授权 {formatCredits(order.reservedMicrocredits)} · 实扣 {formatCredits(order.actualMicrocredits)} · 退款 {formatCredits(order.refundedMicrocredits)}
                                                        </div>
                                                    </div>
                                                    {canResolve ? (
                                                        <div className="flex items-center gap-1.5">
                                                            <Button
                                                                size="small"
                                                                icon={<CheckCircle2 className="size-3.5" aria-hidden="true" />}
                                                                onClick={() => {
                                                                    setResolveTarget({ orderId: order.id, reservedMicrocredits: order.reservedMicrocredits, action: "settle" });
                                                                    setResolveNote("");
                                                                    setResolveError("");
                                                                }}
                                                            >
                                                                结算
                                                            </Button>
                                                            <Button
                                                                size="small"
                                                                danger
                                                                icon={<RotateCcw className="size-3.5" aria-hidden="true" />}
                                                                onClick={() => {
                                                                    setResolveTarget({ orderId: order.id, reservedMicrocredits: order.reservedMicrocredits, action: "refund" });
                                                                    setResolveNote("");
                                                                    setResolveError("");
                                                                }}
                                                            >
                                                                退款
                                                            </Button>
                                                        </div>
                                                    ) : null}
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </section>

                            {detail.kind === "run" && detail.segments && detail.segments.length > 0 ? (
                                <section className="flex flex-col gap-2">
                                    <div className="text-[12px] font-semibold text-[var(--admin-text-primary)]">分段列表（{detail.segments.length}）</div>
                                    <div className="overflow-x-auto rounded-[var(--admin-radius)] border border-[var(--admin-border)]">
                                        <table className="w-full border-collapse text-[var(--fs-caption)]">
                                            <thead className="bg-[var(--admin-layer-2)] text-[var(--admin-text-muted)]">
                                                <tr>
                                                    <th className="px-2.5 py-2 text-left font-medium">段号</th>
                                                    <th className="px-2.5 py-2 text-left font-medium">状态</th>
                                                    <th className="px-2.5 py-2 text-left font-medium">模型</th>
                                                    <th className="px-2.5 py-2 text-right font-medium">时长</th>
                                                    <th className="px-2.5 py-2 text-right font-medium">费用</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-[var(--admin-divider)]">
                                                {detail.segments.map((seg) => {
                                                    const segMeta = getTaskStatusMeta(seg.status);
                                                    return (
                                                        <tr key={seg.id}>
                                                            <td className="px-2.5 py-2 font-mono">
                                                                #{seg.segmentIndex} v{seg.version}
                                                            </td>
                                                            <td className="px-2.5 py-2">
                                                                <AdminStatusBadge label={segMeta.label} tone={segMeta.tone} />
                                                            </td>
                                                            <td className="px-2.5 py-2 font-mono text-[var(--admin-text-secondary)]">{seg.videoModelId || "—"}</td>
                                                            <td className="px-2.5 py-2 text-right tabular-nums">{(seg.durationMs / 1000).toFixed(1)}s</td>
                                                            <td className="px-2.5 py-2 text-right tabular-nums">{formatCredits(seg.unitMicrocredits)}</td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                </section>
                            ) : null}

                            {detail.events && detail.events.length > 0 ? (
                                <section className="flex flex-col gap-2">
                                    <div className="text-[12px] font-semibold text-[var(--admin-text-primary)]">运行事件日志（{detail.events.length}）</div>
                                    <div className="flex max-h-[260px] flex-col gap-1.5 overflow-auto rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-2.5">
                                        {detail.events.map((ev) => (
                                            <div key={ev.id} className="rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-1)] px-2.5 py-1.5 text-[var(--fs-caption)]">
                                                <div className="flex flex-wrap items-center justify-between gap-2">
                                                    <span className="font-mono font-medium text-[var(--admin-text-primary)]">
                                                        #{ev.id} {ev.eventType}
                                                        {typeof ev.segmentIndex === "number" ? ` · seg ${ev.segmentIndex}` : ""}
                                                    </span>
                                                    <span className="tabular-nums text-[var(--admin-text-muted)]">{formatVideoAgentDateTime(ev.createdAt)}</span>
                                                </div>
                                                {ev.payloadJson ? <pre className="m-0 mt-1 max-h-[120px] overflow-auto whitespace-pre-wrap font-mono text-[10px] text-[var(--admin-text-secondary)]">{formatVideoAgentJson(ev.payloadJson)}</pre> : null}
                                            </div>
                                        ))}
                                    </div>
                                </section>
                            ) : null}

                            <div className="flex flex-col gap-1">
                                <div className="text-[12px] font-semibold text-[var(--admin-text-primary)]">{detail.kind === "run" ? "运行配置 (configJson)" : detail.kind === "analysis" ? "分析结果 (resultJson)" : "成片快照 (configSnapshotJson)"}</div>
                                <pre className="m-0 max-h-[300px] overflow-auto whitespace-pre-wrap rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3 font-mono text-[var(--fs-caption)] leading-relaxed text-[var(--admin-text-primary)]">
                                    {formatVideoAgentJson(detail.kind === "run" ? detail.task.configJson : detail.kind === "analysis" ? detail.task.resultJson : detail.task.configSnapshotJson)}
                                </pre>
                            </div>
                        </>
                    ) : null}
                </div>
            </AppDrawer>

            <AppModal
                open={Boolean(cancelTarget)}
                title="确认强制终止任务"
                okText="确认终止"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                confirmLoading={cancelMutation.isPending}
                onCancel={() => {
                    if (!cancelMutation.isPending) setCancelTarget(null);
                }}
                onOk={() => {
                    if (cancelTarget) cancelMutation.mutate(cancelTarget);
                }}
            >
                <p className="py-2 text-[13px] text-[var(--admin-text-secondary)]">
                    确定要强制终止{cancelTarget ? TASK_KIND_LABEL[cancelTarget.kind] : "任务"} <code className="text-[var(--admin-text-primary)]">{cancelTarget?.id}</code>（用户 <code>{cancelTarget?.userId}</code>，当前状态{" "}
                    <code>{cancelTarget?.status}</code>）吗？终止后将按服务端真实处理结果返回 6 项回执。
                </p>
            </AppModal>

            <AppModal
                open={Boolean(cancelReceipt)}
                title="强制终止执行回执"
                footer={
                    <Button type="primary" onClick={() => setCancelReceipt(null)}>
                        知道了
                    </Button>
                }
                onCancel={() => setCancelReceipt(null)}
            >
                {cancelReceipt ? (
                    <div className="flex flex-col gap-3 py-2 text-[13px]">
                        <div className="text-[12px] text-[var(--admin-text-muted)]">
                            任务：{TASK_KIND_LABEL[cancelReceipt.target.kind]} · <code>{cancelReceipt.target.id}</code>
                        </div>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                            <div className="rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-2.5">
                                <div className="text-[var(--fs-caption)] text-[var(--admin-text-muted)]">已终止</div>
                                <div className="text-[16px] font-semibold tabular-nums text-[var(--admin-text-primary)]">{cancelReceipt.receipt.terminatedCount}</div>
                            </div>
                            <div className="rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-2.5">
                                <div className="text-[var(--fs-caption)] text-[var(--admin-text-muted)]">终止等待中</div>
                                <div className="text-[16px] font-semibold tabular-nums text-[var(--admin-text-primary)]">{cancelReceipt.receipt.cancelPendingCount}</div>
                            </div>
                            <div className="rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-2.5">
                                <div className="text-[var(--fs-caption)] text-[var(--admin-text-muted)]">终止失败</div>
                                <div className="text-[16px] font-semibold tabular-nums text-[var(--admin-status-error)]">{cancelReceipt.receipt.cancelFailedCount}</div>
                            </div>
                            <div className="rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-2.5">
                                <div className="text-[var(--fs-caption)] text-[var(--admin-text-muted)]">已退款订单</div>
                                <div className="text-[16px] font-semibold tabular-nums text-[var(--admin-text-primary)]">{cancelReceipt.receipt.refundedOrderCount}</div>
                            </div>
                            <div className="rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-2.5">
                                <div className="text-[var(--fs-caption)] text-[var(--admin-text-muted)]">待核对订单</div>
                                <div className="text-[16px] font-semibold tabular-nums text-[var(--admin-text-primary)]">{cancelReceipt.receipt.uncertainOrderCount}</div>
                            </div>
                            <div className="rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-2.5">
                                <div className="text-[var(--fs-caption)] text-[var(--admin-text-muted)]">失败明细项</div>
                                <div className="text-[16px] font-semibold tabular-nums text-[var(--admin-text-primary)]">{cancelReceipt.receipt.failedItems.length}</div>
                            </div>
                        </div>
                        {cancelReceipt.receipt.failedItems.length > 0 ? (
                            <Callout tone="error" title="失败项明细">
                                <ul className="m-0 list-disc pl-4 text-[12px]">
                                    {cancelReceipt.receipt.failedItems.map((item, idx) => (
                                        <li key={`${idx}-${item}`} className="font-mono">
                                            {item}
                                        </li>
                                    ))}
                                </ul>
                            </Callout>
                        ) : null}
                    </div>
                ) : null}
            </AppModal>

            <AppModal
                open={Boolean(resolveTarget)}
                title={resolveTarget?.action === "settle" ? "人工核对：确认结算订单" : "人工核对：退回预授权积分"}
                okText={resolveTarget?.action === "settle" ? "确认结算" : "确认退款"}
                cancelText="取消"
                okButtonProps={{ danger: resolveTarget?.action === "refund" }}
                confirmLoading={resolveMutation.isPending}
                onCancel={() => {
                    if (!resolveMutation.isPending) {
                        setResolveTarget(null);
                        setResolveNote("");
                        setResolveError("");
                    }
                }}
                onOk={submitResolve}
            >
                <div className="flex flex-col gap-3 py-2">
                    <p className="m-0 text-[13px] text-[var(--admin-text-secondary)]">
                        订单 <code className="text-[var(--admin-text-primary)]">{resolveTarget?.orderId}</code>（预授权 {formatCredits(resolveTarget?.reservedMicrocredits ?? 0)} 积分），将调用 <code>POST {ADMIN_BILLING_RESOLVE_ROUTE}</code>。
                    </p>
                    <div className="flex flex-col gap-1">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">核对依据（必填）</label>
                        <Input.TextArea
                            rows={3}
                            maxLength={500}
                            placeholder="例如：已核对上游任务日志，产物已正常交付 / 上游超时未生成产物"
                            value={resolveNote}
                            onChange={(e) => {
                                setResolveNote(e.target.value);
                                if (resolveError) setResolveError("");
                            }}
                        />
                        {resolveError ? <span className="text-[12px] text-[var(--admin-status-error)]">{resolveError}</span> : null}
                    </div>
                </div>
            </AppModal>
        </div>
    );
}
