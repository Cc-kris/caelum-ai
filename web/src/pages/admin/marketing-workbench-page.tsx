import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, InputNumber, Select } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Ban, Bot, ChevronDown, Code2, Globe, MonitorSmartphone, RefreshCw, Save, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { getMarketingPlatformMeta } from "@/lib/marketing-navigation";
import { listAdminLogicalModels } from "@/services/api/logical-models";
import {
    adminGetMarketingSettings,
    adminListMarketingDevices,
    adminRevokeMarketingDevice,
    adminUpdateMarketingSettings,
    isMarketingDeviceOnline,
    parseMarketingPlatformRules,
    type MarketingDevice,
    type MarketingPlatformConfig,
    type MarketingPlatformRules,
} from "@/services/api/marketing";
import { listAdminAllChannelModels } from "@/services/api/wallet";

import { AdminPageFrame } from "./components/admin-shell";
import { AdminDataTable, AdminStatTile, AdminStatusBadge, AdminTableEmpty, PaginationBar, SettingsSectionCard } from "./components/admin-ui";
import { AdminSelect, AdminSwitch, Callout } from "./ui/controls";

interface EditablePlatformRow {
    platformKey: string;
    name: string;
    enabled: boolean;
    sortOrder: number;
    rulesJson: string;
}

function toEditablePlatforms(items: MarketingPlatformConfig[]): EditablePlatformRow[] {
    return items.map((item) => ({
        platformKey: item.platformKey,
        name: item.name,
        enabled: item.enabled,
        sortOrder: item.sortOrder,
        rulesJson: item.rulesJson || "{}",
    }));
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

function prettyJson(raw?: string): string {
    if (!raw || !raw.trim()) return "{}";
    try {
        return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
        return raw;
    }
}

function formatCompactLimit(value: number): string {
    if (!Number.isFinite(value)) return "-";
    if (value >= 1000) {
        const scaled = value / 1000;
        return `${Number.isInteger(scaled) ? scaled : scaled.toFixed(1)}k`;
    }
    return String(value);
}

function formatPlatformRuleSummary(rules: MarketingPlatformRules): { compact: string; full: string } {
    const compact = `标题 ${rules.titleMinRunes}–${rules.titleMaxRunes} · 正文 ≤${formatCompactLimit(rules.contentMaxRunes)} · 标签 ≤${rules.maxHashtags} · 图 ≤${rules.maxImages} · ${rules.allowVideo ? "视频" : "仅图文"}`;
    const full = `标题 ${rules.titleMinRunes}-${rules.titleMaxRunes} 字 · 正文 ≤${rules.contentMaxRunes} 字 · 标签 ≤${rules.maxHashtags} 个 · 图片 ≤${rules.maxImages} 张 · ${rules.allowVideo ? "支持视频" : "仅图文"}`;
    return { compact, full };
}

export default function MarketingWorkbenchAdminPage() {
    const { message } = App.useApp();
    const queryClient = useQueryClient();

    // Model & platform draft state
    const [copyModelId, setCopyModelId] = useState("");
    const [coverModelId, setCoverModelId] = useState("");
    const [configJson, setConfigJson] = useState("");
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [platformRows, setPlatformRows] = useState<EditablePlatformRow[]>([]);

    // Rules JSON modal
    const [editingPlatformKey, setEditingPlatformKey] = useState<string | null>(null);
    const [rulesDraftText, setRulesDraftText] = useState("");
    const [rulesDraftError, setRulesDraftError] = useState("");

    // Devices filter & pagination
    const [deviceStatus, setDeviceStatus] = useState("all");
    const [deviceSearchInput, setDeviceSearchInput] = useState("");
    const [deviceQuery, setDeviceQuery] = useState("");
    const [devicePage, setDevicePage] = useState(1);
    const [devicePageSize, setDevicePageSize] = useState(20);
    const [revokeTarget, setRevokeTarget] = useState<MarketingDevice | null>(null);
    const [nowMs, setNowMs] = useState(() => Date.now());

    useEffect(() => {
        const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
        return () => window.clearInterval(timer);
    }, []);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            const next = deviceSearchInput.trim();
            setDeviceQuery((prev) => {
                if (prev !== next) setDevicePage(1);
                return next;
            });
        }, 220);
        return () => window.clearTimeout(timer);
    }, [deviceSearchInput]);

    const settingsQuery = useQuery({
        queryKey: ["admin-marketing-settings"],
        queryFn: ({ signal }) => adminGetMarketingSettings(signal),
    });

    const logicalModelsQuery = useQuery({
        queryKey: ["admin-logical-models"],
        queryFn: () => listAdminLogicalModels(),
        staleTime: 60_000,
    });

    const channelModelsQuery = useQuery({
        queryKey: ["admin-channel-models-all"],
        queryFn: () => listAdminAllChannelModels(),
        staleTime: 60_000,
    });

    const devicesQuery = useQuery({
        queryKey: ["admin-marketing-devices", deviceStatus, deviceQuery, devicePage, devicePageSize],
        queryFn: ({ signal }) =>
            adminListMarketingDevices(
                {
                    status: deviceStatus === "all" ? undefined : deviceStatus,
                    q: deviceQuery || undefined,
                    page: devicePage,
                    pageSize: devicePageSize,
                },
                signal,
            ),
    });

    useEffect(() => {
        if (!settingsQuery.data) return;
        setCopyModelId(settingsQuery.data.setting.copyModelId || "");
        setCoverModelId(settingsQuery.data.setting.coverModelId || "");
        setConfigJson(settingsQuery.data.setting.configJson || "");
        setPlatformRows(toEditablePlatforms(settingsQuery.data.platforms));
    }, [settingsQuery.data]);

    const modelOptions = useMemo(() => {
        const textOpts: Array<{ value: string; label: string }> = [];
        const visionOpts: Array<{ value: string; label: string }> = [];
        const seenText = new Set<string>();
        const seenVision = new Set<string>();

        for (const model of logicalModelsQuery.data?.models ?? []) {
            const label = `[逻辑模型] ${model.name || model.code} (${model.code})`;
            if (model.capability === "text" && !seenText.has(model.id)) {
                seenText.add(model.id);
                textOpts.push({ value: model.id, label });
            }
            if ((model.capability === "image" || model.capability === "text") && !seenVision.has(model.id)) {
                seenVision.add(model.id);
                visionOpts.push({ value: model.id, label });
            }
        }
        for (const model of channelModelsQuery.data?.models ?? []) {
            const label = `[渠道] ${model.displayName || model.modelKey} · ${model.channelName}`;
            if (model.capability === "text" && !seenText.has(model.id)) {
                seenText.add(model.id);
                textOpts.push({ value: model.id, label });
            }
            if ((model.capability === "image" || model.capability === "text") && !seenVision.has(model.id)) {
                seenVision.add(model.id);
                visionOpts.push({ value: model.id, label });
            }
        }
        return { textOpts, visionOpts };
    }, [logicalModelsQuery.data, channelModelsQuery.data]);

    const copySelectOptions = useMemo(() => {
        if (!copyModelId || modelOptions.textOpts.some((opt) => opt.value === copyModelId)) return modelOptions.textOpts;
        return [{ value: copyModelId, label: copyModelId }, ...modelOptions.textOpts];
    }, [copyModelId, modelOptions.textOpts]);

    const coverSelectOptions = useMemo(() => {
        if (!coverModelId || modelOptions.visionOpts.some((opt) => opt.value === coverModelId)) return modelOptions.visionOpts;
        return [{ value: coverModelId, label: coverModelId }, ...modelOptions.visionOpts];
    }, [coverModelId, modelOptions.visionOpts]);

    const isDirty = useMemo(() => {
        const server = settingsQuery.data;
        if (!server) return false;
        if (copyModelId !== (server.setting.copyModelId || "")) return true;
        if (coverModelId !== (server.setting.coverModelId || "")) return true;
        if (configJson !== (server.setting.configJson || "")) return true;
        const serverPlatforms = toEditablePlatforms(server.platforms);
        return JSON.stringify(platformRows) !== JSON.stringify(serverPlatforms);
    }, [settingsQuery.data, copyModelId, coverModelId, configJson, platformRows]);

    const saveSettingsMutation = useMutation({
        mutationFn: async () => {
            if (configJson.trim()) {
                try {
                    JSON.parse(configJson.trim());
                } catch {
                    throw new Error("全局扩展配置 configJson 必须是合法 JSON");
                }
            }
            const platformsPayload = platformRows.map((row) => {
                let parsedRules: MarketingPlatformRules | undefined;
                if (row.rulesJson.trim()) {
                    try {
                        parsedRules = JSON.parse(row.rulesJson) as MarketingPlatformRules;
                    } catch {
                        throw new Error(`平台「${row.name}」的规则 JSON 格式无效`);
                    }
                }
                return {
                    platformKey: row.platformKey,
                    name: row.name.trim() || row.platformKey,
                    enabled: row.enabled,
                    sortOrder: Math.round(row.sortOrder || 0),
                    rules: parsedRules,
                };
            });
            return adminUpdateMarketingSettings({
                copyModelId: copyModelId.trim(),
                coverModelId: coverModelId.trim(),
                configJson: configJson.trim(),
                platforms: platformsPayload,
            });
        },
        onSuccess: (updated) => {
            queryClient.setQueryData(["admin-marketing-settings"], updated);
            setPlatformRows(toEditablePlatforms(updated.platforms));
            message.success("已保存营销发布工作台配置");
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "保存营销配置失败");
        },
    });

    const revokeMutation = useMutation({
        mutationFn: (id: string) => adminRevokeMarketingDevice(id),
        onSuccess: () => {
            message.success("已强制吊销目标设备令牌");
            setRevokeTarget(null);
            void queryClient.invalidateQueries({ queryKey: ["admin-marketing-devices"] });
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "强制吊销设备失败");
        },
    });

    const updatePlatformRow = (platformKey: string, patch: Partial<EditablePlatformRow>) => {
        setPlatformRows((prev) => prev.map((row) => (row.platformKey === platformKey ? { ...row, ...patch } : row)));
    };

    const openRulesEditor = (row: EditablePlatformRow) => {
        setEditingPlatformKey(row.platformKey);
        setRulesDraftText(prettyJson(row.rulesJson));
        setRulesDraftError("");
    };

    const applyRulesDraft = () => {
        if (!editingPlatformKey) return;
        try {
            const parsed = JSON.parse(rulesDraftText);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                setRulesDraftError("规则 JSON 必须为对象格式");
                return;
            }
            updatePlatformRow(editingPlatformKey, { rulesJson: JSON.stringify(parsed) });
            setEditingPlatformKey(null);
            setRulesDraftError("");
            message.info("已更新规则草稿，请点击右上角「保存全部配置」生效");
        } catch {
            setRulesDraftError("JSON 语法错误，请检查括号、引号与逗号");
        }
    };

    const enabledPlatformCount = useMemo(() => platformRows.filter((row) => row.enabled).length, [platformRows]);
    const devices = devicesQuery.data?.items ?? [];
    const devicesTotal = devicesQuery.data?.total ?? 0;
    const onlineInPageCount = useMemo(() => devices.filter((device) => isMarketingDeviceOnline(device, nowMs)).length, [devices, nowMs]);

    const platformColumns: ColumnsType<EditablePlatformRow> = [
        {
            title: "平台",
            key: "platform",
            width: 180,
            render: (_, row) => {
                const meta = getMarketingPlatformMeta(row.platformKey);
                return (
                    <div className="flex items-center gap-2.5">
                        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[var(--fs-caption)] font-bold text-white" style={{ backgroundColor: meta.accentColor }} aria-hidden="true">
                            {meta.shortLabel}
                        </span>
                        <div className="min-w-0">
                            <div className="text-[13px] font-medium text-[var(--admin-text-primary)]">{row.name}</div>
                            <div className="font-mono text-[var(--fs-caption)] text-[var(--admin-text-muted)]">{row.platformKey}</div>
                        </div>
                    </div>
                );
            },
        },
        {
            title: "启用",
            key: "enabled",
            width: 80,
            render: (_, row) => <AdminSwitch size="sm" checked={row.enabled} aria-label={`${row.enabled ? "停用" : "启用"} ${row.name}`} onChange={(enabled) => updatePlatformRow(row.platformKey, { enabled })} />,
        },
        {
            title: "排序",
            key: "sortOrder",
            width: 72,
            align: "center",
            render: (_, row) => (
                <InputNumber
                    size="small"
                    min={0}
                    max={999}
                    precision={0}
                    controls={false}
                    className="w-[56px] [&_input]:text-center"
                    value={row.sortOrder}
                    aria-label={`${row.name} 排序`}
                    onChange={(value) => updatePlatformRow(row.platformKey, { sortOrder: typeof value === "number" ? value : 0 })}
                />
            ),
        },
        {
            title: "平台规则摘要",
            key: "rulesSummary",
            render: (_, row) => {
                const rules = parseMarketingPlatformRules(row.rulesJson);
                if (!rules) return <span className="text-[12px] text-[var(--admin-status-error)]">规则 JSON 无法解析</span>;
                const { compact, full } = formatPlatformRuleSummary(rules);
                return (
                    <span className="text-[12px] text-[var(--admin-text-secondary)] tabular-nums" title={full}>
                        {compact}
                    </span>
                );
            },
        },
        {
            title: "规则 JSON",
            key: "rulesAction",
            width: 128,
            fixed: "right",
            render: (_, row) => (
                <Button size="small" icon={<Code2 className="size-3.5" aria-hidden="true" />} onClick={() => openRulesEditor(row)}>
                    编辑规则
                </Button>
            ),
        },
    ];

    const deviceColumns: ColumnsType<MarketingDevice> = [
        {
            title: "设备名称 / 浏览器",
            key: "deviceName",
            render: (_, device) => (
                <div className="min-w-0">
                    <div className="truncate font-medium text-[var(--admin-text-primary)]">{device.deviceName}</div>
                    <div className="truncate text-[var(--fs-caption)] text-[var(--admin-text-muted)]">
                        {device.browserInfo || "Chrome / Edge"} · 扩展 v{device.extensionVersion || "-"}
                    </div>
                </div>
            ),
        },
        {
            title: "所属用户 ID",
            key: "userId",
            width: 180,
            render: (_, device) => <span className="font-mono text-[var(--fs-caption)] text-[var(--admin-text-secondary)]">{device.userId}</span>,
        },
        {
            title: "设备状态",
            key: "status",
            width: 140,
            render: (_, device) => {
                if (device.status !== "active") {
                    return <AdminStatusBadge label="已吊销" tone="neutral" />;
                }
                const online = isMarketingDeviceOnline(device, nowMs);
                return <AdminStatusBadge label={online ? "在线" : "离线"} tone={online ? "success" : "warning"} />;
            },
        },
        {
            title: "最后心跳",
            key: "lastSeenAt",
            width: 148,
            render: (_, device) => <span className="text-[12px] text-[var(--admin-text-secondary)] tabular-nums">{formatDateTime(device.lastSeenAt)}</span>,
        },
        {
            title: "令牌过期",
            key: "tokenExpiresAt",
            width: 148,
            render: (_, device) => <span className="text-[12px] text-[var(--admin-text-secondary)] tabular-nums">{formatDateTime(device.tokenExpiresAt)}</span>,
        },
        {
            title: "操作",
            key: "actions",
            width: 112,
            fixed: "right",
            render: (_, device) =>
                device.status === "active" ? (
                    <Button size="small" danger icon={<Ban className="size-3.5" aria-hidden="true" />} onClick={() => setRevokeTarget(device)}>
                        强制吊销
                    </Button>
                ) : (
                    <span className="text-[12px] text-[var(--admin-text-muted)]">—</span>
                ),
        },
    ];

    const editingPlatform = useMemo(() => platformRows.find((row) => row.platformKey === editingPlatformKey) ?? null, [platformRows, editingPlatformKey]);

    return (
        <AdminPageFrame
            title="营销发布工作台"
            description="管理 9 大发布平台启停与规则 JSON、默认文案/视觉模型绑定，以及全站已配对浏览器扩展设备审计与强制吊销。"
            scroll
            actions={
                <div className="flex flex-wrap items-center gap-2">
                    <Button
                        icon={<RefreshCw className="size-4" aria-hidden="true" />}
                        loading={settingsQuery.isFetching || devicesQuery.isFetching}
                        onClick={() => {
                            void settingsQuery.refetch();
                            void devicesQuery.refetch();
                        }}
                    >
                        刷新
                    </Button>
                    <Button
                        type={isDirty ? "primary" : "default"}
                        icon={<Save className="size-4" aria-hidden="true" />}
                        loading={saveSettingsMutation.isPending}
                        disabled={!isDirty || saveSettingsMutation.isPending}
                        onClick={() => saveSettingsMutation.mutate()}
                    >
                        保存全部配置
                    </Button>
                </div>
            }
        >
            <div className="admin-settings-stack pb-8">
                {isDirty ? (
                    <Callout tone="info" title="存在未保存的配置变更">
                        修改默认模型、平台开关或规则 JSON 后，请点击右上角「保存全部配置」持久化生效。
                    </Callout>
                ) : null}

                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    <AdminStatTile label="已启用平台" value={settingsQuery.isLoading ? "-" : `${enabledPlatformCount} / ${platformRows.length}`} detail="前台仅展示已启用平台" />
                    <AdminStatTile label="全站绑定设备" value={devicesQuery.isLoading ? "-" : devicesTotal} detail="含历史已吊销设备" />
                    <AdminStatTile label="在线设备（当前页）" value={devicesQuery.isLoading ? "-" : onlineInPageCount} detail="近 2 分钟有心跳" />
                    <AdminStatTile label="默认文案模型" value={copyModelId ? "已绑定" : "未配置"} detail={copyModelId ? "已指定默认改编模型" : "请在下方绑定默认模型"} />
                </div>

                {/* 默认模型绑定 */}
                <SettingsSectionCard
                    icon={<Bot className="size-4" aria-hidden="true" />}
                    title="默认模型绑定"
                    description="为用户端「AI 一键改编」指定默认文案模型与封面/视觉模型。"
                    status={<AdminStatusBadge label={copyModelId ? "文案模型就绪" : "待配置文案模型"} tone={copyModelId ? "success" : "warning"} />}
                >
                    <div className="flex flex-col gap-3 px-4 py-3">
                        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            <div className="flex flex-col gap-1.5">
                                <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">默认文案改编模型</label>
                                <Select allowClear showSearch optionFilterProp="label" placeholder="选择逻辑模型或系统渠道文本模型" value={copyModelId || undefined} options={copySelectOptions} onChange={(value) => setCopyModelId(value || "")} />
                            </div>

                            <div className="flex flex-col gap-1.5">
                                <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">默认视觉 / 封面模型</label>
                                <Select allowClear showSearch optionFilterProp="label" placeholder="选择视觉或图像生成模型" value={coverModelId || undefined} options={coverSelectOptions} onChange={(value) => setCoverModelId(value || "")} />
                            </div>
                        </div>

                        <div className="border-t border-[var(--admin-divider)] pt-2">
                            <button
                                type="button"
                                className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[12px] font-medium text-[var(--admin-text-muted)] hover:text-[var(--admin-text-primary)]"
                                aria-expanded={advancedOpen}
                                onClick={() => setAdvancedOpen((open) => !open)}
                            >
                                <ChevronDown className={`size-3.5 transition-transform ${advancedOpen ? "rotate-180" : ""}`} aria-hidden="true" />
                                <span>高级配置</span>
                            </button>
                            {advancedOpen ? (
                                <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                                    <div className="flex flex-col gap-1.5">
                                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">手动指定文案模型 ID</label>
                                        <Input size="small" placeholder="可选：输入自定义模型 ID" value={copyModelId} onChange={(event) => setCopyModelId(event.target.value)} />
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">手动指定视觉模型 ID</label>
                                        <Input size="small" placeholder="可选：输入自定义模型 ID" value={coverModelId} onChange={(event) => setCoverModelId(event.target.value)} />
                                    </div>
                                    <div className="flex flex-col gap-1.5 md:col-span-2">
                                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">全局扩展参数（JSON，可选）</label>
                                        <Input.TextArea rows={3} className="font-mono text-[12px]" placeholder='例如 {"defaultTone": "种草"}' value={configJson} onChange={(event) => setConfigJson(event.target.value)} />
                                    </div>
                                </div>
                            ) : null}
                        </div>
                    </div>
                </SettingsSectionCard>

                {/* 9 平台启停与规则配置 */}
                <section className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                        <Globe className="size-4 text-[var(--admin-text-secondary)]" aria-hidden="true" />
                        <h2 className="m-0 text-[14px] font-semibold text-[var(--admin-text-primary)]">9 大发布平台启停与规则 JSON</h2>
                    </div>
                    <AdminDataTable<EditablePlatformRow>
                        trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {platformRows.length} 个平台</span>}
                        table={{
                            rowKey: "platformKey",
                            columns: platformColumns,
                            dataSource: platformRows,
                            loading: settingsQuery.isLoading,
                            pagination: false,
                            size: "middle",
                            scroll: { x: 860 },
                        }}
                        empty={<AdminTableEmpty title="暂无平台配置" description="请点击刷新从后端加载默认 9 平台配置。" />}
                    />
                </section>

                {/* 全站设备审计与强制吊销 */}
                <section className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                        <MonitorSmartphone className="size-4 text-[var(--admin-text-secondary)]" aria-hidden="true" />
                        <h2 className="m-0 text-[14px] font-semibold text-[var(--admin-text-primary)]">全站绑定设备管理</h2>
                    </div>
                    <AdminDataTable<MarketingDevice>
                        toolbar={
                            <div className="flex flex-wrap items-center gap-2">
                                <AdminSelect<string>
                                    ariaLabel="筛选设备状态"
                                    value={deviceStatus}
                                    className="w-[140px]"
                                    options={[
                                        { value: "all", label: "全部状态" },
                                        { value: "active", label: "活跃设备" },
                                        { value: "revoked", label: "已吊销" },
                                    ]}
                                    onChange={(value) => {
                                        setDeviceStatus(value);
                                        setDevicePage(1);
                                    }}
                                />
                                <Input
                                    allowClear
                                    prefix={<Search className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />}
                                    placeholder="搜索设备名或浏览器"
                                    className="w-[240px]"
                                    value={deviceSearchInput}
                                    onChange={(event) => setDeviceSearchInput(event.target.value)}
                                />
                            </div>
                        }
                        toolbarActive={deviceStatus !== "all" || Boolean(deviceQuery)}
                        onReset={() => {
                            setDeviceStatus("all");
                            setDeviceSearchInput("");
                            setDeviceQuery("");
                            setDevicePage(1);
                        }}
                        trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {devicesTotal} 台设备</span>}
                        table={{
                            rowKey: "id",
                            columns: deviceColumns,
                            dataSource: devices,
                            loading: devicesQuery.isLoading,
                            pagination: false,
                            size: "middle",
                            scroll: { x: 920 },
                        }}
                        empty={<AdminTableEmpty filtered={deviceStatus !== "all" || Boolean(deviceQuery)} title="暂无已绑定的扩展设备" description="用户在营销发布工作台的设备页完成配对后将在此展示。" />}
                        footer={
                            devicesTotal > 0 ? (
                                <PaginationBar
                                    current={devicePage}
                                    pageSize={devicePageSize}
                                    total={devicesTotal}
                                    itemLabel="台"
                                    onChange={(nextPage, nextSize) => {
                                        setDevicePage(nextSize !== devicePageSize ? 1 : nextPage);
                                        setDevicePageSize(nextSize);
                                    }}
                                />
                            ) : null
                        }
                    />
                </section>
            </div>

            {/* 编辑规则 JSON 弹窗 */}
            <AppModal
                open={Boolean(editingPlatform)}
                title={`编辑平台规则 JSON · ${editingPlatform?.name || ""}`}
                width={640}
                okText="应用到草稿"
                cancelText="取消"
                onCancel={() => {
                    setEditingPlatformKey(null);
                    setRulesDraftError("");
                }}
                onOk={applyRulesDraft}
            >
                <div className="flex flex-col gap-2 py-2">
                    <Callout tone="info">
                        支持字段：<code>titleMinRunes</code>、<code>titleMaxRunes</code>、<code>contentMinRunes</code>、<code>contentMaxRunes</code>、<code>maxHashtags</code>、<code>maxImages</code>、<code>allowVideo</code>、<code>maxDurationSec</code>、
                        <code>maxVideoSizeMB</code>、<code>coverRatios</code>、<code>acceptedMimeTypes</code>、<code>styleHint</code>。
                    </Callout>
                    <Input.TextArea
                        rows={14}
                        className="font-mono text-[12px]"
                        value={rulesDraftText}
                        onChange={(event) => {
                            setRulesDraftText(event.target.value);
                            if (rulesDraftError) setRulesDraftError("");
                        }}
                    />
                    {rulesDraftError ? <span className="text-[12px] text-[var(--admin-status-error)]">{rulesDraftError}</span> : null}
                </div>
            </AppModal>

            {/* 强制吊销确认弹窗 */}
            <AppModal
                open={Boolean(revokeTarget)}
                title="确认强制吊销设备"
                okText="确认吊销"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                confirmLoading={revokeMutation.isPending}
                onCancel={() => setRevokeTarget(null)}
                onOk={() => {
                    if (revokeTarget) revokeMutation.mutate(revokeTarget.id);
                }}
            >
                <p className="py-2 text-[13px] text-[var(--admin-text-secondary)]">
                    确定要强制吊销设备「<strong className="text-[var(--admin-text-primary)]">{revokeTarget?.deviceName}</strong>」（所属用户 <code>{revokeTarget?.userId}</code>）吗？吊销后其 Bearer 令牌将立即失效。
                </p>
            </AppModal>
        </AdminPageFrame>
    );
}
