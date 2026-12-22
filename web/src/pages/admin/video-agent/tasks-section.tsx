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
import { ADMIN_BILLING_RESOLVE_ROUTE, cancelAdminVideoAgentTask, isVideoAgentTaskCancelable, listAdminVideoAgentTasks, type VideoReplicationAnalysis, type VideoReplicationRun } from "@/services/api/admin-video-agent";
import { listAdminBillingOrders, resolveAdminBillingOrder, type BillingOrder } from "@/services/api/wallet";

import { VIDEO_AGENT_QUERY_KEYS, formatVideoAgentDateTime, formatVideoAgentJson, getBillingStatusMeta, getErrorMessage, getTaskStatusMeta } from "./shared";

type TasksViewTab = "runs" | "analyses" | "billing";

type CancelTarget = { kind: "run" | "analysis"; id: string; userId: string; status: string };
type DrawerDetail = { kind: "run"; item: VideoReplicationRun } | { kind: "analysis"; item: VideoReplicationAnalysis };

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
    { value: "uncertain", label: "待人工核对 (uncertain)" },
    { value: "review", label: "全部待复核" },
    { value: "all", label: "全部订单" },
];

export function TasksSection() {
    const { message } = App.useApp();
    const queryClient = useQueryClient();

    const [activeTab, setActiveTab] = useState<TasksViewTab>("runs");
    const [taskStatus, setTaskStatus] = useState("all");
    const [taskKeyword, setTaskKeyword] = useState("");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [cancelTarget, setCancelTarget] = useState<CancelTarget | null>(null);
    const [detail, setDetail] = useState<DrawerDetail | null>(null);

    const [billingStatus, setBillingStatus] = useState("uncertain");
    const [billingSearchInput, setBillingSearchInput] = useState("");
    const [billingKeyword, setBillingKeyword] = useState("");
    const [billingPage, setBillingPage] = useState(1);
    const [billingPageSize, setBillingPageSize] = useState(20);
    const [resolveTarget, setResolveTarget] = useState<{ order: BillingOrder; action: "settle" | "refund" } | null>(null);
    const [resolveNote, setResolveNote] = useState("");
    const [resolveError, setResolveError] = useState("");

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

    const tasksQuery = useQuery({
        queryKey: [...VIDEO_AGENT_QUERY_KEYS.tasks, taskStatus, page, pageSize],
        queryFn: ({ signal }) => listAdminVideoAgentTasks({ status: taskStatus, page, pageSize }, signal),
    });

    const billingQuery = useQuery({
        queryKey: [...VIDEO_AGENT_QUERY_KEYS.billingOrders, billingStatus, billingKeyword, billingPage, billingPageSize],
        queryFn: () => listAdminBillingOrders({ status: billingStatus, keyword: billingKeyword || undefined, page: billingPage, pageSize: billingPageSize }),
    });

    const cancelMutation = useMutation({
        mutationFn: (target: CancelTarget) => cancelAdminVideoAgentTask(target.id, target.kind),
        onSuccess: () => {
            message.success("已强制终止目标任务并触发未结算费用回收");
            setCancelTarget(null);
            void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.tasks });
            void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.overview });
            void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.billingOrders });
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
        },
        onError: (cause) => {
            message.error(getErrorMessage(cause, "核对处理计费订单失败"));
        },
    });

    const runs = tasksQuery.data?.runs ?? [];
    const analyses = tasksQuery.data?.analyses ?? [];
    const runsTotal = tasksQuery.data?.runsTotal ?? 0;
    const analysesTotal = tasksQuery.data?.analysesTotal ?? 0;

    const filteredRuns = useMemo(() => {
        const kw = taskKeyword.trim().toLowerCase();
        if (!kw) return runs;
        return runs.filter((row) => row.id.toLowerCase().includes(kw) || row.userId.toLowerCase().includes(kw) || row.projectId.toLowerCase().includes(kw) || (row.videoModelId || "").toLowerCase().includes(kw));
    }, [runs, taskKeyword]);

    const filteredAnalyses = useMemo(() => {
        const kw = taskKeyword.trim().toLowerCase();
        if (!kw) return analyses;
        return analyses.filter((row) => row.id.toLowerCase().includes(kw) || row.userId.toLowerCase().includes(kw) || row.projectId.toLowerCase().includes(kw));
    }, [analyses, taskKeyword]);

    const orders = billingQuery.data?.orders ?? [];
    const ordersTotal = billingQuery.data?.total ?? 0;

    const runColumns: ColumnsType<VideoReplicationRun> = [
        {
            title: "运行 ID / 项目",
            key: "id",
            width: 240,
            render: (_, row) => (
                <div className="min-w-0">
                    <div className="truncate font-mono text-[12px] font-medium text-[var(--admin-text-primary)]">{row.id}</div>
                    <div className="truncate font-mono text-[11px] text-[var(--admin-text-muted)]">项目: {row.projectId}</div>
                </div>
            ),
        },
        {
            title: "用户 ID",
            key: "userId",
            width: 170,
            render: (_, row) => <span className="font-mono text-[11px] text-[var(--admin-text-secondary)]">{row.userId}</span>,
        },
        {
            title: "模型 / 进度",
            key: "progress",
            width: 180,
            render: (_, row) => (
                <div className="min-w-0">
                    <div className="truncate text-[12px] text-[var(--admin-text-primary)]">{row.videoModelId || "默认"}</div>
                    <div className="text-[11px] text-[var(--admin-text-muted)] tabular-nums">
                        成功 {row.succeededCount} / 失败 {row.failedCount} / 共 {row.segmentCount} 段
                    </div>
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
            width: 144,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">{formatVideoAgentDateTime(row.updatedAt)}</span>,
        },
        {
            title: "操作",
            key: "actions",
            width: 168,
            fixed: "right",
            render: (_, row) => (
                <div className="flex items-center gap-1.5">
                    <Button size="small" icon={<Eye className="size-3.5" aria-hidden="true" />} onClick={() => setDetail({ kind: "run", item: row })}>
                        详情
                    </Button>
                    {isVideoAgentTaskCancelable(row.status) ? (
                        <Button size="small" danger icon={<Ban className="size-3.5" aria-hidden="true" />} onClick={() => setCancelTarget({ kind: "run", id: row.id, userId: row.userId, status: row.status })}>
                            终止
                        </Button>
                    ) : null}
                </div>
            ),
        },
    ];

    const analysisColumns: ColumnsType<VideoReplicationAnalysis> = [
        {
            title: "分析任务 ID / 项目",
            key: "id",
            width: 240,
            render: (_, row) => (
                <div className="min-w-0">
                    <div className="truncate font-mono text-[12px] font-medium text-[var(--admin-text-primary)]">{row.id}</div>
                    <div className="truncate font-mono text-[11px] text-[var(--admin-text-muted)]">项目: {row.projectId}</div>
                </div>
            ),
        },
        {
            title: "用户 ID",
            key: "userId",
            width: 170,
            render: (_, row) => <span className="font-mono text-[11px] text-[var(--admin-text-secondary)]">{row.userId}</span>,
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
            title: "错误摘要",
            key: "errorMessage",
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-muted)]">{row.errorMessage || "—"}</span>,
        },
        {
            title: "更新时间",
            key: "updatedAt",
            width: 144,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">{formatVideoAgentDateTime(row.updatedAt)}</span>,
        },
        {
            title: "操作",
            key: "actions",
            width: 168,
            fixed: "right",
            render: (_, row) => (
                <div className="flex items-center gap-1.5">
                    <Button size="small" icon={<Eye className="size-3.5" aria-hidden="true" />} onClick={() => setDetail({ kind: "analysis", item: row })}>
                        详情
                    </Button>
                    {isVideoAgentTaskCancelable(row.status) ? (
                        <Button size="small" danger icon={<Ban className="size-3.5" aria-hidden="true" />} onClick={() => setCancelTarget({ kind: "analysis", id: row.id, userId: row.userId, status: row.status })}>
                            终止
                        </Button>
                    ) : null}
                </div>
            ),
        },
    ];

    const billingColumns: ColumnsType<BillingOrder> = [
        {
            title: "订单 ID / 场景",
            key: "id",
            width: 240,
            render: (_, order) => (
                <div className="min-w-0">
                    <div className="truncate font-mono text-[12px] font-medium text-[var(--admin-text-primary)]">{order.id}</div>
                    <div className="truncate text-[11px] text-[var(--admin-text-muted)]">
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
                    <div className="truncate font-mono text-[11px] text-[var(--admin-text-muted)]">{order.userId}</div>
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
                                setResolveTarget({ order, action: "settle" });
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
                                setResolveTarget({ order, action: "refund" });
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
        resolveMutation.mutate({ orderId: resolveTarget.order.id, action: resolveTarget.action, note });
    };

    return (
        <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <AdminStatTile label="复刻运行总数" value={tasksQuery.isLoading ? "—" : runsTotal} detail="全站 VideoReplicationRun" />
                <AdminStatTile label="参考分析总数" value={tasksQuery.isLoading ? "—" : analysesTotal} detail="全站 VideoReplicationAnalysis" />
                <AdminStatTile
                    label="待核对账单"
                    value={billingQuery.isLoading ? "—" : ordersTotal}
                    trend={{ value: billingStatus === "uncertain" ? "uncertain" : billingStatus, tone: ordersTotal > 0 && billingStatus === "uncertain" ? "warning" : "neutral" }}
                />
                <AdminStatTile label="账单核对路由" value="已对接" detail={ADMIN_BILLING_RESOLVE_ROUTE} />
            </div>

            <AdminSegmented<TasksViewTab>
                ariaLabel="切换任务与账单视图"
                value={activeTab}
                onChange={setActiveTab}
                options={[
                    { value: "runs", label: `复刻运行 (${runsTotal})` },
                    { value: "analyses", label: `参考分析 (${analysesTotal})` },
                    { value: "billing", label: `异常账单核对 (${ordersTotal})` },
                ]}
            />

            {activeTab === "runs" || activeTab === "analyses" ? (
                <>
                    {tasksQuery.isError ? (
                        <Callout tone="error" title="读取全站视频任务失败">
                            {getErrorMessage(tasksQuery.error, "请刷新重试。")}
                        </Callout>
                    ) : null}
                    <AdminDataTable<any>
                        toolbar={
                            <div className="flex flex-wrap items-center gap-2">
                                <AdminSelect<string>
                                    ariaLabel="按状态筛选视频任务"
                                    value={taskStatus}
                                    className="w-[140px]"
                                    options={TASK_STATUS_OPTIONS}
                                    onChange={(next) => {
                                        setTaskStatus(next);
                                        setPage(1);
                                    }}
                                />
                                <Input
                                    allowClear
                                    prefix={<Search className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />}
                                    placeholder="筛选当前页：任务/项目/用户 ID"
                                    className="w-[240px]"
                                    value={taskKeyword}
                                    onChange={(e) => setTaskKeyword(e.target.value)}
                                />
                            </div>
                        }
                        toolbarActive={taskStatus !== "all" || Boolean(taskKeyword.trim())}
                        onReset={() => {
                            setTaskStatus("all");
                            setTaskKeyword("");
                            setPage(1);
                        }}
                        trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {activeTab === "runs" ? runsTotal : analysesTotal} 条任务</span>}
                        table={{
                            rowKey: "id",
                            columns: (activeTab === "runs" ? runColumns : analysisColumns) as ColumnsType<any>,
                            dataSource: activeTab === "runs" ? filteredRuns : filteredAnalyses,
                            loading: tasksQuery.isLoading,
                            pagination: false,
                            size: "middle",
                            scroll: { x: 900 },
                        }}
                        empty={<AdminTableEmpty filtered={taskStatus !== "all" || Boolean(taskKeyword.trim())} title="暂无匹配的视频任务" />}
                        footer={
                            (activeTab === "runs" ? runsTotal : analysesTotal) > 0 ? (
                                <PaginationBar
                                    current={page}
                                    pageSize={pageSize}
                                    total={activeTab === "runs" ? runsTotal : analysesTotal}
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
                        对 <code>uncertain</code> 等异常订单的结算与退款直接调用 <code>POST {ADMIN_BILLING_RESOLVE_ROUTE}</code>，要求填写核对依据（<code>note</code>）并记录管理员审计日志。
                    </Callout>
                    {billingQuery.isError ? (
                        <Callout tone="error" title="读取计费订单失败">
                            {getErrorMessage(billingQuery.error, "请刷新重试。")}
                        </Callout>
                    ) : null}
                    <AdminDataTable<BillingOrder>
                        toolbar={
                            <div className="flex flex-wrap items-center gap-2">
                                <AdminSelect<string>
                                    ariaLabel="按状态筛选计费订单"
                                    value={billingStatus}
                                    className="w-[210px]"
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
                                    className="w-[240px]"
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

            <AppDrawer open={Boolean(detail)} title={detail?.kind === "run" ? `复刻运行详情 · ${detail.item.id}` : detail?.kind === "analysis" ? `参考分析详情 · ${detail.item.id}` : "任务详情"} width={580} onClose={() => setDetail(null)}>
                {detail ? (
                    <div className="flex flex-col gap-3 p-4 text-[13px]">
                        <div className="grid grid-cols-2 gap-2 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3 text-[12px]">
                            <div>
                                <div className="text-[var(--admin-text-muted)]">用户 ID</div>
                                <div className="font-mono text-[var(--admin-text-primary)]">{detail.item.userId}</div>
                            </div>
                            <div>
                                <div className="text-[var(--admin-text-muted)]">项目 ID</div>
                                <div className="font-mono text-[var(--admin-text-primary)]">{detail.item.projectId}</div>
                            </div>
                            <div>
                                <div className="text-[var(--admin-text-muted)]">创建时间</div>
                                <div className="tabular-nums text-[var(--admin-text-primary)]">{formatVideoAgentDateTime(detail.item.createdAt)}</div>
                            </div>
                            <div>
                                <div className="text-[var(--admin-text-muted)]">完成时间</div>
                                <div className="tabular-nums text-[var(--admin-text-primary)]">{formatVideoAgentDateTime(detail.item.finishedAt)}</div>
                            </div>
                        </div>

                        {detail.item.errorMessage ? (
                            <Callout tone="error" title={`错误 (${detail.item.errorCode || "ERROR"})`}>
                                {detail.item.errorMessage}
                            </Callout>
                        ) : null}

                        <div className="flex flex-col gap-1">
                            <div className="text-[12px] font-medium text-[var(--admin-text-secondary)]">{detail.kind === "run" ? "运行配置 (configJson)" : "分析结果 (resultJson)"}</div>
                            <pre className="m-0 max-h-[360px] overflow-auto whitespace-pre-wrap rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3 font-mono text-[11px] leading-relaxed text-[var(--admin-text-primary)]">
                                {formatVideoAgentJson(detail.kind === "run" ? detail.item.configJson : detail.item.resultJson)}
                            </pre>
                        </div>
                    </div>
                ) : null}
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
                    确定要强制终止{cancelTarget?.kind === "run" ? "复刻运行" : "参考分析"}任务 <code className="text-[var(--admin-text-primary)]">{cancelTarget?.id}</code>（用户 <code>{cancelTarget?.userId}</code>，当前状态{" "}
                    <code>{cancelTarget?.status}</code>）吗？未结算预授权费用将自动进入退款流程。
                </p>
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
                        订单 <code className="text-[var(--admin-text-primary)]">{resolveTarget?.order.id}</code>（预授权 {formatCredits(resolveTarget?.order.reservedAmountMicrocredits ?? 0)} 积分），将调用 <code>POST {ADMIN_BILLING_RESOLVE_ROUTE}</code>。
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
                        {resolveError ? <span className="text-[12px] text-[var(--admin-text-danger)]">{resolveError}</span> : null}
                    </div>
                </div>
            </AppModal>
        </div>
    );
}
