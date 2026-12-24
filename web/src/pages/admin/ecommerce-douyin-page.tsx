import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, InputNumber, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Ban, CheckCircle2, Eye, Play, Plus, RefreshCw, Save, Search, ShieldAlert, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { HotCoverImage } from "@/pages/shop/hot/hot-cover-image";
import {
    DOUYIN_CATEGORY_OPTIONS,
    douyinCategoryLabel,
    formatDouyinCount,
    getAdminDouyinConfig,
    listAdminDouyinRuns,
    listDouyinHot,
    setAdminDouyinItemBlocked,
    triggerAdminDouyinSync,
    updateAdminDouyinConfig,
    type DouyinHotItem,
    type DouyinSyncConfig,
    type DouyinSyncConfigInput,
    type DouyinSyncRun,
} from "@/services/api/douyin";
import { ApiError } from "@/services/api/request";

import { AdminPageFrame } from "./components/admin-shell";
import { AdminDataTable, AdminStatTile, AdminStatusBadge, AdminTableEmpty, PaginationBar, type AdminStatusTone } from "./components/admin-ui";
import { AdminSegmented, AdminSelect, AdminSwitch, Callout } from "./ui/controls";

type AdminDouyinTab = "config" | "logs";

const ADMIN_DOUYIN_CONFIG_KEY = ["admin-douyin-config"] as const;
const ADMIN_DOUYIN_RUNS_KEY = ["admin-douyin-runs"] as const;
const ADMIN_DOUYIN_ITEMS_KEY = ["admin-douyin-items"] as const;

const RUN_STATUS_META: Record<string, { label: string; tone: AdminStatusTone }> = {
    succeeded: { label: "成功", tone: "success" },
    failed: { label: "失败", tone: "error" },
    running: { label: "同步中", tone: "info" },
};

const TRIGGER_TYPE_LABEL: Record<string, string> = {
    manual: "手动触发",
    scheduled: "定时任务",
};

interface EditableConfigRow extends DouyinSyncConfigInput {
    rowKey: string;
    lastSyncedAt?: string;
}

function toEditableRows(rows: DouyinSyncConfig[]): EditableConfigRow[] {
    return rows.map((row) => ({
        rowKey: row.id || row.category,
        category: row.category,
        label: row.label ?? "",
        enabled: row.enabled,
        intervalMinutes: row.intervalMinutes || 60,
        maxItems: row.maxItems || 50,
        paramsJson: row.paramsJson ?? "",
        lastSyncedAt: row.lastSyncedAt,
    }));
}

function serializeConfigs(rows: DouyinSyncConfigInput[]): string {
    return JSON.stringify(
        rows.map((row) => ({
            category: row.category.trim(),
            label: row.label.trim(),
            enabled: Boolean(row.enabled),
            intervalMinutes: row.intervalMinutes,
            maxItems: row.maxItems,
            paramsJson: row.paramsJson.trim(),
        })),
    );
}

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

export default function EcommerceDouyinPage() {
    const { message } = App.useApp();
    const queryClient = useQueryClient();

    const [activeTab, setActiveTab] = useState<AdminDouyinTab>("config");

    // 策略配置草稿状态
    const [draftRows, setDraftRows] = useState<EditableConfigRow[]>([]);
    const [addModalOpen, setAddModalOpen] = useState(false);
    const [newCategory, setNewCategory] = useState("hot-total");
    const [newLabel, setNewLabel] = useState("综合带货");
    const [syncingCategory, setSyncingCategory] = useState<string | null>(null);

    // 运行日志分页状态
    const [runsPage, setRunsPage] = useState(1);
    const [runsPageSize, setRunsPageSize] = useState(20);

    // 爆款条目筛选与屏蔽状态
    const [itemCategory, setItemCategory] = useState("all");
    const [itemSearchInput, setItemSearchInput] = useState("");
    const [itemQuery, setItemQuery] = useState("");
    const [itemsPage, setItemsPage] = useState(1);
    const [itemsPageSize, setItemsPageSize] = useState(12);
    const [pendingItemId, setPendingItemId] = useState<string | null>(null);
    const [recentlyBlocked, setRecentlyBlocked] = useState<DouyinHotItem[]>([]);
    const [blockByIdModalOpen, setBlockByIdModalOpen] = useState(false);
    const [manualBlockId, setManualBlockId] = useState("");
    const [manualBlockFlag, setManualBlockFlag] = useState<boolean>(true);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            const next = itemSearchInput.trim();
            setItemQuery((prev) => {
                if (prev !== next) setItemsPage(1);
                return next;
            });
        }, 220);
        return () => window.clearTimeout(timer);
    }, [itemSearchInput]);

    const configQuery = useQuery({
        queryKey: ADMIN_DOUYIN_CONFIG_KEY,
        queryFn: ({ signal }) => getAdminDouyinConfig(signal),
    });

    const runsQuery = useQuery({
        queryKey: [...ADMIN_DOUYIN_RUNS_KEY, runsPage, runsPageSize],
        queryFn: ({ signal }) => listAdminDouyinRuns({ page: runsPage, pageSize: runsPageSize }, signal),
        enabled: activeTab === "logs",
    });

    const hotItemsQuery = useQuery({
        queryKey: [...ADMIN_DOUYIN_ITEMS_KEY, itemCategory, itemQuery, itemsPage, itemsPageSize],
        queryFn: ({ signal }) =>
            listDouyinHot(
                {
                    category: itemCategory === "all" ? undefined : itemCategory,
                    q: itemQuery || undefined,
                    sort: "latest",
                    page: itemsPage,
                    pageSize: itemsPageSize,
                },
                signal,
            ),
        enabled: activeTab === "logs",
        retry: false,
    });

    const serverCategories = configQuery.data?.categories ?? [];
    const sandbaseConfigured = Boolean(configQuery.data?.sandbaseConfigured);

    useEffect(() => {
        if (configQuery.data) {
            setDraftRows(toEditableRows(configQuery.data.categories));
        }
    }, [configQuery.data]);

    const isDirty = useMemo(() => serializeConfigs(draftRows) !== serializeConfigs(toEditableRows(serverCategories)), [draftRows, serverCategories]);

    const enabledCount = useMemo(() => draftRows.filter((row) => row.enabled).length, [draftRows]);
    const hotFeatureDisabled = hotItemsQuery.isError && hotItemsQuery.error instanceof ApiError && hotItemsQuery.error.status === 403;

    const saveMutation = useMutation({
        mutationFn: async (rows: EditableConfigRow[]) => {
            const seen = new Set<string>();
            const payload: DouyinSyncConfigInput[] = rows.map((row) => {
                const category = row.category.trim();
                if (!category) {
                    throw new Error("类目 Key 不能为空");
                }
                if (category.length > 64) {
                    throw new Error(`类目 Key 过长：${category}`);
                }
                if (seen.has(category)) {
                    throw new Error(`存在重复的类目 Key：${category}`);
                }
                seen.add(category);
                const paramsJson = row.paramsJson.trim();
                if (paramsJson) {
                    try {
                        JSON.parse(paramsJson);
                    } catch {
                        throw new Error(`类目「${category}」的扩展参数必须是合法 JSON`);
                    }
                }
                return {
                    category,
                    label: row.label.trim(),
                    enabled: row.enabled,
                    intervalMinutes: Math.max(5, Math.min(7 * 24 * 60, Math.round(row.intervalMinutes || 60))),
                    maxItems: Math.max(1, Math.min(200, Math.round(row.maxItems || 50))),
                    paramsJson,
                };
            });
            return updateAdminDouyinConfig(payload);
        },
        onSuccess: (updated) => {
            queryClient.setQueryData(ADMIN_DOUYIN_CONFIG_KEY, updated);
            setDraftRows(toEditableRows(updated.categories));
            message.success("已保存采集类目策略配置");
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "保存采集策略失败");
        },
    });

    const syncMutation = useMutation({
        mutationFn: (category?: string) => triggerAdminDouyinSync(category),
        onMutate: (category) => {
            setSyncingCategory(category ?? "__all__");
        },
        onSuccess: (result) => {
            if (result.skipped) {
                message.warning(result.reason || "SANDBASE_API_KEY 未配置，已跳过外部同步");
            } else {
                const succeeded = result.runs.filter((run) => run.status === "succeeded").length;
                const upserted = result.runs.reduce((sum, run) => sum + (run.upsertedCount || 0), 0);
                message.success(`同步完成：成功 ${succeeded}/${result.runs.length} 个类目，写入 ${upserted} 条`);
            }
            void queryClient.invalidateQueries({ queryKey: ADMIN_DOUYIN_CONFIG_KEY });
            void queryClient.invalidateQueries({ queryKey: ADMIN_DOUYIN_RUNS_KEY });
            void queryClient.invalidateQueries({ queryKey: ADMIN_DOUYIN_ITEMS_KEY });
            void queryClient.invalidateQueries({ queryKey: ["douyin-hot"] });
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "触发同步失败，请稍后重试");
        },
        onSettled: () => {
            setSyncingCategory(null);
        },
    });

    const blockMutation = useMutation({
        mutationFn: ({ id, blocked }: { id: string; blocked: boolean }) => setAdminDouyinItemBlocked(id, blocked),
        onMutate: ({ id }) => {
            setPendingItemId(id);
        },
        onSuccess: (updated, variables) => {
            message.success(variables.blocked ? "已屏蔽该爆款条目，前台列表不再展示" : "已恢复该爆款条目展示");
            setRecentlyBlocked((prev) => {
                const filtered = prev.filter((row) => row.id !== updated.id);
                return variables.blocked ? [updated, ...filtered].slice(0, 20) : filtered;
            });
            setBlockByIdModalOpen(false);
            setManualBlockId("");
            void queryClient.invalidateQueries({ queryKey: ADMIN_DOUYIN_ITEMS_KEY });
            void queryClient.invalidateQueries({ queryKey: ["douyin-hot"] });
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "更新屏蔽状态失败");
        },
        onSettled: () => {
            setPendingItemId(null);
        },
    });

    const updateDraftRow = (rowKey: string, patch: Partial<EditableConfigRow>) => {
        setDraftRows((prev) => prev.map((row) => (row.rowKey === rowKey ? { ...row, ...patch } : row)));
    };

    const removeDraftRow = (rowKey: string) => {
        setDraftRows((prev) => prev.filter((row) => row.rowKey !== rowKey));
    };

    const handleAddCategory = () => {
        const category = newCategory.trim();
        if (!category) {
            message.warning("请输入类目 Key");
            return;
        }
        if (draftRows.some((row) => row.category.trim() === category)) {
            message.warning(`类目「${category}」已存在`);
            return;
        }
        setDraftRows((prev) => [
            ...prev,
            {
                rowKey: `new-${category}-${Date.now()}`,
                category,
                label: newLabel.trim() || douyinCategoryLabel(category),
                enabled: true,
                intervalMinutes: 60,
                maxItems: 50,
                paramsJson: "",
            },
        ]);
        setAddModalOpen(false);
    };

    const configColumns: ColumnsType<EditableConfigRow> = [
        {
            title: "类目 Key",
            key: "category",
            width: 150,
            render: (_, row) => (
                <div className="min-w-0">
                    <div className="font-mono text-[12px] font-medium text-[var(--admin-text-primary)]">{row.category}</div>
                    <div className="text-[var(--fs-caption)] text-[var(--admin-text-muted)]">{douyinCategoryLabel(row.category)}</div>
                </div>
            ),
        },
        {
            title: "展示名称",
            key: "label",
            width: 150,
            render: (_, row) => (
                <Input size="small" maxLength={120} value={row.label} placeholder={douyinCategoryLabel(row.category)} aria-label={`${row.category} 展示名称`} onChange={(event) => updateDraftRow(row.rowKey, { label: event.target.value })} />
            ),
        },
        {
            title: "启用",
            key: "enabled",
            width: 84,
            render: (_, row) => <AdminSwitch size="sm" checked={row.enabled} aria-label={`${row.enabled ? "停用" : "启用"} ${row.category}`} onChange={(enabled) => updateDraftRow(row.rowKey, { enabled })} />,
        },
        {
            title: "同步频率（分钟）",
            key: "intervalMinutes",
            width: 140,
            render: (_, row) => (
                <InputNumber
                    size="small"
                    min={5}
                    max={7 * 24 * 60}
                    precision={0}
                    value={row.intervalMinutes}
                    aria-label={`${row.category} 同步频率`}
                    className="w-[104px]"
                    onChange={(value) => updateDraftRow(row.rowKey, { intervalMinutes: typeof value === "number" ? value : 60 })}
                />
            ),
        },
        {
            title: "每次上限（条）",
            key: "maxItems",
            width: 128,
            render: (_, row) => (
                <InputNumber
                    size="small"
                    min={1}
                    max={200}
                    precision={0}
                    value={row.maxItems}
                    aria-label={`${row.category} 每次上限`}
                    className="w-[92px]"
                    onChange={(value) => updateDraftRow(row.rowKey, { maxItems: typeof value === "number" ? value : 50 })}
                />
            ),
        },
        {
            title: "扩展参数 (JSON)",
            key: "paramsJson",
            width: 220,
            render: (_, row) => <Input size="small" value={row.paramsJson} placeholder='如 {"sub_type": 1006}' aria-label={`${row.category} 扩展参数 JSON`} onChange={(event) => updateDraftRow(row.rowKey, { paramsJson: event.target.value })} />,
        },
        {
            title: "上次同步",
            key: "lastSyncedAt",
            width: 140,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-secondary)] tabular-nums">{formatDateTime(row.lastSyncedAt)}</span>,
        },
        {
            title: "操作",
            key: "actions",
            width: 148,
            fixed: "right",
            render: (_, row) => (
                <div className="flex items-center gap-1.5">
                    <Button
                        size="small"
                        icon={<Play className="size-3" aria-hidden="true" />}
                        loading={syncMutation.isPending && syncingCategory === row.category}
                        disabled={syncMutation.isPending || isDirty}
                        onClick={() => syncMutation.mutate(row.category)}
                    >
                        同步
                    </Button>
                    <Button size="small" danger icon={<Trash2 className="size-3" aria-hidden="true" />} aria-label={`移除 ${row.category}`} onClick={() => removeDraftRow(row.rowKey)} />
                </div>
            ),
        },
    ];

    const runColumns: ColumnsType<DouyinSyncRun> = [
        {
            title: "开始时间",
            key: "startedAt",
            width: 148,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-secondary)] tabular-nums">{formatDateTime(row.startedAt)}</span>,
        },
        {
            title: "类目",
            key: "category",
            width: 132,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-primary)]">{douyinCategoryLabel(row.category)}</span>,
        },
        {
            title: "触发方式",
            key: "triggerType",
            width: 100,
            render: (_, row) => <Tag>{TRIGGER_TYPE_LABEL[row.triggerType] ?? row.triggerType}</Tag>,
        },
        {
            title: "状态",
            key: "status",
            width: 96,
            render: (_, row) => {
                const meta = RUN_STATUS_META[row.status] ?? { label: row.status, tone: "neutral" as AdminStatusTone };
                return <AdminStatusBadge label={meta.label} tone={meta.tone} />;
            },
        },
        {
            title: "拉取 / 写入",
            key: "counts",
            width: 112,
            render: (_, row) => (
                <span className="text-[12px] text-[var(--admin-text-primary)] tabular-nums">
                    {row.fetchedCount} / {row.upsertedCount}
                </span>
            ),
        },
        {
            title: "结束时间",
            key: "finishedAt",
            width: 148,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-secondary)] tabular-nums">{formatDateTime(row.finishedAt)}</span>,
        },
        {
            title: "错误摘要",
            key: "errorMessage",
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-muted)]">{row.errorMessage || "-"}</span>,
        },
    ];

    const itemColumns: ColumnsType<DouyinHotItem> = [
        {
            title: "视频条目",
            key: "title",
            render: (_, item) => (
                <div className="flex min-w-0 max-w-[360px] items-center gap-3">
                    <div className="h-12 w-9 shrink-0 overflow-hidden rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)]">
                        <HotCoverImage item={item} className="h-full w-full object-cover" iconSize={16} />
                    </div>
                    <div className="min-w-0">
                        <div className="truncate font-medium text-[var(--admin-text-primary)]" title={item.title}>
                            {item.title || "未提供标题"}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[var(--fs-caption)] text-[var(--admin-text-muted)]" title={`${item.id} · ${item.authorName || "未知作者"}`}>
                            {item.authorName || "未知作者"} · {item.id}
                        </div>
                    </div>
                </div>
            ),
        },
        {
            title: "类目",
            key: "category",
            width: 112,
            render: (_, item) => <Tag>{douyinCategoryLabel(item.category)}</Tag>,
        },
        {
            title: "点赞 / 销量分",
            key: "metrics",
            width: 132,
            render: (_, item) => (
                <span className="text-[12px] text-[var(--admin-text-secondary)] tabular-nums">
                    {formatDouyinCount(item.diggCount)} / {formatDouyinCount(item.salesScore)}
                </span>
            ),
        },
        {
            title: "发布时间",
            key: "publishedAt",
            width: 144,
            render: (_, item) => <span className="text-[12px] text-[var(--admin-text-secondary)] tabular-nums">{formatDateTime(item.publishedAt)}</span>,
        },
        {
            title: "操作",
            key: "actions",
            width: 112,
            fixed: "right",
            render: (_, item) => (
                <Button size="small" danger icon={<Ban className="size-3.5" aria-hidden="true" />} loading={pendingItemId === item.id} disabled={Boolean(pendingItemId)} onClick={() => blockMutation.mutate({ id: item.id, blocked: true })}>
                    一键屏蔽
                </Button>
            ),
        },
    ];

    const categoryFilterOptions = useMemo(() => [{ value: "all", label: "全部类目" }, ...DOUYIN_CATEGORY_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }))], []);
    const runs = runsQuery.data?.items ?? [];
    const runsTotal = runsQuery.data?.total ?? 0;
    const hotItems = hotItemsQuery.data?.items ?? [];
    const hotItemsTotal = hotItemsQuery.data?.total ?? 0;
    const itemsFiltered = itemCategory !== "all" || Boolean(itemQuery);

    return (
        <AdminPageFrame
            title="抖音爆款中心"
            description="管理 SandBase 数据源状态、类目定时采集策略、同步运行日志及前台爆款条目屏蔽。"
            scroll
            actions={
                <div className="flex min-w-0 max-w-full flex-nowrap items-center gap-2">
                    <div className="min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                        <AdminSegmented<AdminDouyinTab>
                            ariaLabel="抖音爆款后台视图"
                            value={activeTab}
                            onChange={setActiveTab}
                            options={[
                                { value: "config", label: "采集类目策略配置" },
                                { value: "logs", label: "运行日志与条目屏蔽" },
                            ]}
                        />
                    </div>
                    <Button
                        className="shrink-0 whitespace-nowrap"
                        icon={<RefreshCw className="size-4" aria-hidden="true" />}
                        loading={configQuery.isFetching || (activeTab === "logs" && (runsQuery.isFetching || hotItemsQuery.isFetching))}
                        onClick={() => {
                            void configQuery.refetch();
                            if (activeTab === "logs") {
                                void runsQuery.refetch();
                                void hotItemsQuery.refetch();
                            }
                        }}
                    >
                        刷新
                    </Button>
                </div>
            }
        >
            <div className="admin-settings-stack pb-8">
                {/* 顶部数据源状态卡片 */}
                <section className="rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-1)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="flex flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[14px] font-semibold text-[var(--admin-text-primary)]">数据源配置状态</span>
                                <AdminStatusBadge label={sandbaseConfigured ? "SANDBASE_API_KEY 已配置" : "未配置 SANDBASE_API_KEY"} tone={sandbaseConfigured ? "success" : "warning"} />
                            </div>
                            <p className="m-0 text-[12px] text-[var(--admin-text-secondary)]">
                                {sandbaseConfigured ? "后台定时任务与手动同步已就绪；点击「立即同步」将对所有已启用类目拉取最新榜单。" : "当前环境变量 SANDBASE_API_KEY 未配置，外部自动同步将安全跳过；数据库中已有的历史爆款仍可正常浏览与复刻。"}
                            </p>
                        </div>

                        <Button
                            type="primary"
                            icon={sandbaseConfigured ? <Play className="size-4" aria-hidden="true" /> : <ShieldAlert className="size-4" aria-hidden="true" />}
                            loading={syncMutation.isPending && syncingCategory === "__all__"}
                            disabled={syncMutation.isPending || isDirty}
                            onClick={() => syncMutation.mutate(undefined)}
                        >
                            立即同步
                        </Button>
                    </div>

                    {!sandbaseConfigured && configQuery.isFetched ? (
                        <div className="mt-3">
                            <Callout tone="warning" title="需在服务端环境变量中配置 SANDBASE_API_KEY">
                                请在部署环境设置 SANDBASE_API_KEY（可选 SANDBASE_URL）并重启后端服务。未配置前，手动同步将返回跳过提示而不会报错。
                            </Callout>
                        </div>
                    ) : null}

                    {isDirty ? (
                        <div className="mt-3">
                            <Callout tone="info" title="策略配置存在未保存修改">
                                请先保存策略配置后再执行手动同步，确保采集参数与当前表单一致。
                            </Callout>
                        </div>
                    ) : null}
                </section>

                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    <AdminStatTile label="密钥状态" value={configQuery.isLoading ? "-" : sandbaseConfigured ? "已就绪" : "未配置"} trend={{ value: "SANDBASE_API_KEY", tone: sandbaseConfigured ? "success" : "warning" }} />
                    <AdminStatTile label="配置类目数" value={configQuery.isLoading ? "-" : draftRows.length} detail={`已启用 ${enabledCount} 个`} />
                    <AdminStatTile label="同步日志" value={runsQuery.data ? runsTotal : "-"} detail={activeTab === "logs" ? `当前页 ${runs.length} 条` : "切换至日志 Tab 查看"} />
                    <AdminStatTile label="本次会话屏蔽" value={recentlyBlocked.length} detail="屏蔽不删除原记录，不影响已有复刻" />
                </div>

                {activeTab === "config" ? (
                    <AdminDataTable<EditableConfigRow>
                        toolbar={
                            <div className="flex flex-wrap items-center gap-2">
                                <Button icon={<Plus className="size-3.5" aria-hidden="true" />} onClick={() => setAddModalOpen(true)}>
                                    新增类目策略
                                </Button>
                                <Button type="primary" icon={<Save className="size-3.5" aria-hidden="true" />} loading={saveMutation.isPending} disabled={!isDirty || saveMutation.isPending} onClick={() => saveMutation.mutate(draftRows)}>
                                    保存策略配置
                                </Button>
                                {isDirty ? (
                                    <Button disabled={saveMutation.isPending} onClick={() => setDraftRows(toEditableRows(serverCategories))}>
                                        撤销修改
                                    </Button>
                                ) : null}
                            </div>
                        }
                        trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {draftRows.length} 个类目</span>}
                        table={{
                            rowKey: "rowKey",
                            columns: configColumns,
                            dataSource: draftRows,
                            loading: configQuery.isLoading,
                            pagination: false,
                            size: "middle",
                            scroll: { x: 1080 },
                        }}
                        empty={
                            <AdminTableEmpty
                                title="尚未配置任何采集类目"
                                description="点击「新增类目策略」添加综合带货或垂直行业榜单，设置频率与单次抓取上限。"
                                action={
                                    <Button type="primary" icon={<Plus className="size-3.5" aria-hidden="true" />} onClick={() => setAddModalOpen(true)}>
                                        新增类目策略
                                    </Button>
                                }
                            />
                        }
                    />
                ) : (
                    <div className="flex flex-col gap-5">
                        {/* 采集运行日志 */}
                        <section className="flex flex-col gap-2">
                            <h2 className="m-0 text-[14px] font-semibold text-[var(--admin-text-primary)]">采集运行日志</h2>
                            <AdminDataTable<DouyinSyncRun>
                                trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {runsTotal} 条运行记录</span>}
                                table={{
                                    rowKey: "id",
                                    columns: runColumns,
                                    dataSource: runs,
                                    loading: runsQuery.isLoading,
                                    pagination: false,
                                    size: "small",
                                    scroll: { x: 860 },
                                }}
                                empty={<AdminTableEmpty title="暂无采集运行日志" description="配置 SANDBASE_API_KEY 并触发同步后，每次执行结果将记录在此。" />}
                                footer={
                                    runsTotal > 0 ? (
                                        <PaginationBar
                                            current={runsPage}
                                            pageSize={runsPageSize}
                                            total={runsTotal}
                                            itemLabel="条"
                                            onChange={(nextPage, nextSize) => {
                                                setRunsPage(nextSize !== runsPageSize ? 1 : nextPage);
                                                setRunsPageSize(nextSize);
                                            }}
                                        />
                                    ) : null
                                }
                            />
                        </section>

                        {/* 爆款条目一键屏蔽 */}
                        <section className="flex flex-col gap-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <h2 className="m-0 text-[14px] font-semibold text-[var(--admin-text-primary)]">爆款条目一键屏蔽</h2>
                                <Button size="small" icon={<Ban className="size-3.5" aria-hidden="true" />} onClick={() => setBlockByIdModalOpen(true)}>
                                    按 ID 屏蔽/恢复
                                </Button>
                            </div>

                            {recentlyBlocked.length > 0 ? (
                                <div className="rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3">
                                    <div className="mb-2 text-[12px] font-medium text-[var(--admin-text-secondary)]">本次会话已屏蔽条目（支持快速恢复）</div>
                                    <div className="flex flex-wrap gap-2">
                                        {recentlyBlocked.map((item) => (
                                            <div key={item.id} className="inline-flex items-center gap-2 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-1)] px-2.5 py-1 text-[12px]">
                                                <span className="max-w-[200px] truncate text-[var(--admin-text-primary)]" title={item.title || item.id}>
                                                    {item.title || item.id}
                                                </span>
                                                <Button
                                                    size="small"
                                                    type="link"
                                                    className="px-0"
                                                    icon={<Eye className="size-3" aria-hidden="true" />}
                                                    loading={pendingItemId === item.id}
                                                    onClick={() => blockMutation.mutate({ id: item.id, blocked: false })}
                                                >
                                                    恢复
                                                </Button>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            ) : null}

                            {hotFeatureDisabled ? (
                                <Callout tone="warning" title="前台抖音爆款功能开关已关闭">
                                    当前无法从公共列表接口读取爆款条目，但你仍可通过右上角「按 ID 屏蔽/恢复」直接操作指定条目，或先在「电商功能开关」中启用抖音热点。
                                </Callout>
                            ) : (
                                <AdminDataTable<DouyinHotItem>
                                    toolbar={
                                        <div className="flex flex-wrap items-center gap-2">
                                            <AdminSelect<string>
                                                ariaLabel="按类目筛选爆款条目"
                                                value={itemCategory}
                                                options={categoryFilterOptions}
                                                className="w-[152px]"
                                                onChange={(value) => {
                                                    setItemCategory(value);
                                                    setItemsPage(1);
                                                }}
                                            />
                                            <Input
                                                allowClear
                                                prefix={<Search className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />}
                                                placeholder="搜索视频标题或作者"
                                                aria-label="搜索爆款条目"
                                                className="w-[240px]"
                                                value={itemSearchInput}
                                                onChange={(event) => setItemSearchInput(event.target.value)}
                                            />
                                        </div>
                                    }
                                    toolbarActive={itemsFiltered}
                                    onReset={() => {
                                        setItemCategory("all");
                                        setItemSearchInput("");
                                        setItemQuery("");
                                        setItemsPage(1);
                                    }}
                                    trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {hotItemsTotal} 条在线爆款</span>}
                                    table={{
                                        rowKey: "id",
                                        columns: itemColumns,
                                        dataSource: hotItems,
                                        loading: hotItemsQuery.isLoading,
                                        pagination: false,
                                        size: "middle",
                                        scroll: { x: 820 },
                                    }}
                                    empty={<AdminTableEmpty filtered={itemsFiltered} title="暂无可管理的在线爆款条目" description="屏蔽后的条目不会物理删除，已有复刻项目仍可正常读取。" />}
                                    footer={
                                        hotItemsTotal > 0 ? (
                                            <PaginationBar
                                                current={itemsPage}
                                                pageSize={itemsPageSize}
                                                total={hotItemsTotal}
                                                itemLabel="条"
                                                onChange={(nextPage, nextSize) => {
                                                    setItemsPage(nextSize !== itemsPageSize ? 1 : nextPage);
                                                    setItemsPageSize(nextSize);
                                                }}
                                            />
                                        ) : null
                                    }
                                />
                            )}
                        </section>
                    </div>
                )}
            </div>

            <AppModal open={addModalOpen} title="新增采集类目策略" okText="添加到策略表" cancelText="取消" onCancel={() => setAddModalOpen(false)} onOk={handleAddCategory}>
                <div className="flex flex-col gap-3 py-2">
                    <div className="flex flex-col gap-1">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">常用类目预设</label>
                        <AdminSelect<string>
                            ariaLabel="选择常用类目"
                            value={DOUYIN_CATEGORY_OPTIONS.some((opt) => opt.value === newCategory) ? newCategory : "custom"}
                            options={[...DOUYIN_CATEGORY_OPTIONS, { value: "custom", label: "自定义类目 Key" }]}
                            onChange={(value) => {
                                if (value === "custom") {
                                    setNewCategory("");
                                    setNewLabel("");
                                } else {
                                    setNewCategory(value);
                                    setNewLabel(douyinCategoryLabel(value));
                                }
                            }}
                        />
                    </div>
                    <div className="flex flex-col gap-1">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">类目 Key</label>
                        <Input maxLength={64} value={newCategory} placeholder="例如 beauty、hot-total" onChange={(event) => setNewCategory(event.target.value)} />
                    </div>
                    <div className="flex flex-col gap-1">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">展示名称</label>
                        <Input maxLength={120} value={newLabel} placeholder="例如 美妆护肤" onChange={(event) => setNewLabel(event.target.value)} />
                    </div>
                </div>
            </AppModal>

            <AppModal
                open={blockByIdModalOpen}
                title="按条目 ID 屏蔽或恢复爆款"
                okText={manualBlockFlag ? "执行屏蔽" : "恢复展示"}
                cancelText="取消"
                confirmLoading={blockMutation.isPending}
                onCancel={() => {
                    if (!blockMutation.isPending) setBlockByIdModalOpen(false);
                }}
                onOk={() => {
                    const id = manualBlockId.trim();
                    if (!id) {
                        message.warning("请输入爆款条目 ID");
                        return;
                    }
                    blockMutation.mutate({ id, blocked: manualBlockFlag });
                }}
            >
                <div className="flex flex-col gap-3 py-2">
                    <div className="flex flex-col gap-1">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">爆款条目 ID</label>
                        <Input value={manualBlockId} placeholder="请输入条目 ID" onChange={(event) => setManualBlockId(event.target.value)} />
                    </div>
                    <div className="flex items-center gap-2">
                        <AdminSegmented<"block" | "unblock">
                            ariaLabel="操作类型"
                            value={manualBlockFlag ? "block" : "unblock"}
                            onChange={(mode) => setManualBlockFlag(mode === "block")}
                            options={[
                                { value: "block", label: "屏蔽条目" },
                                { value: "unblock", label: "恢复展示" },
                            ]}
                        />
                        <span className="inline-flex items-center gap-1 text-[12px] text-[var(--admin-text-muted)]">
                            {manualBlockFlag ? <Ban className="size-3.5" aria-hidden="true" /> : <CheckCircle2 className="size-3.5" aria-hidden="true" />}
                            {manualBlockFlag ? "仅隐藏前台榜单展示" : "重新在前台榜单展示"}
                        </span>
                    </div>
                </div>
            </AppModal>
        </AdminPageFrame>
    );
}
