import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, InputNumber, Select, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Clapperboard, Save, Search, Star } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { AdminCheckbox, Callout } from "@/pages/admin/ui/controls";
import { AdminDataTable, AdminStatTile, AdminStatusBadge, AdminTableEmpty, SettingsSectionCard } from "@/pages/admin/components/admin-ui";
import { VIDEO_AGENT_MAX_DURATION_SEC, VIDEO_AGENT_MAX_SEGMENTS, getAdminVideoAgentSettings, updateAdminVideoAgentSettings } from "@/services/api/admin-video-agent";
import { listAdminLogicalModels } from "@/services/api/logical-models";
import { listAdminAllChannelModels } from "@/services/api/wallet";

import { VIDEO_AGENT_QUERY_KEYS, getErrorMessage } from "./shared";

interface VideoModelCandidate {
    id: string;
    name: string;
    code: string;
    source: "logical" | "channel";
    sourceLabel: string;
    available: boolean;
    enabled: boolean;
    billingLabel?: string;
}

const BILLING_MODE_LABEL: Record<string, string> = {
    fixed_request: "按次",
    per_second: "按秒",
    token: "按 Token",
    image_usage: "按图",
};

export function VideoModelsSection() {
    const { message } = App.useApp();
    const queryClient = useQueryClient();

    const [enabledModels, setEnabledModels] = useState<string[]>([]);
    const [defaultVideoModelId, setDefaultVideoModelId] = useState("");
    const [maxDurationSec, setMaxDurationSec] = useState(VIDEO_AGENT_MAX_DURATION_SEC);
    const [maxSegments, setMaxSegments] = useState(VIDEO_AGENT_MAX_SEGMENTS);
    const [searchText, setSearchText] = useState("");
    const [customModelId, setCustomModelId] = useState("");

    const settingsQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.settings,
        queryFn: ({ signal }) => getAdminVideoAgentSettings(signal),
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

    useEffect(() => {
        const s = settingsQuery.data;
        if (!s) return;
        setEnabledModels(s.enabledModels ?? []);
        setDefaultVideoModelId(s.defaultVideoModelId || "");
        setMaxDurationSec(s.maxDurationSec);
        setMaxSegments(s.maxSegments);
    }, [settingsQuery.data]);

    const candidates = useMemo<VideoModelCandidate[]>(() => {
        const list: VideoModelCandidate[] = [];
        const seen = new Set<string>();
        for (const model of logicalModelsQuery.data?.models ?? []) {
            if (model.capability !== "video") continue;
            const id = model.id || model.code;
            if (!id || seen.has(id)) continue;
            seen.add(id);
            list.push({
                id,
                name: model.name || model.code,
                code: model.code,
                source: "logical",
                sourceLabel: "逻辑模型",
                available: Boolean(model.available),
                enabled: Boolean(model.enabled),
                billingLabel: BILLING_MODE_LABEL[model.billingMode] || model.billingMode,
            });
        }
        for (const model of channelModelsQuery.data?.models ?? []) {
            if (model.capability !== "video") continue;
            const id = model.id || model.modelKey;
            if (!id || seen.has(id)) continue;
            seen.add(id);
            list.push({
                id,
                name: model.displayName || model.modelKey,
                code: model.modelKey,
                source: "channel",
                sourceLabel: `渠道 · ${model.channelName}`,
                available: Boolean(model.enabled),
                enabled: Boolean(model.enabled),
            });
        }
        // 保留已保存但不在当前目录返回的 ID，避免管理员误删未知的历史配置。
        for (const id of enabledModels) {
            if (!seen.has(id)) {
                seen.add(id);
                list.push({
                    id,
                    name: id,
                    code: id,
                    source: "logical",
                    sourceLabel: "自定义/历史 ID",
                    available: false,
                    enabled: false,
                });
            }
        }
        return list;
    }, [logicalModelsQuery.data, channelModelsQuery.data, enabledModels]);

    const filteredCandidates = useMemo(() => {
        const keyword = searchText.trim().toLowerCase();
        if (!keyword) return candidates;
        return candidates.filter((item) => item.name.toLowerCase().includes(keyword) || item.code.toLowerCase().includes(keyword) || item.id.toLowerCase().includes(keyword) || item.sourceLabel.toLowerCase().includes(keyword));
    }, [candidates, searchText]);

    const enabledSet = useMemo(() => new Set(enabledModels), [enabledModels]);

    const isDirty = useMemo(() => {
        const s = settingsQuery.data;
        if (!s) return false;
        const normalizedSaved = [...(s.enabledModels ?? [])].sort().join(",");
        const normalizedDraft = [...enabledModels].sort().join(",");
        return normalizedSaved !== normalizedDraft || defaultVideoModelId !== (s.defaultVideoModelId || "") || maxDurationSec !== s.maxDurationSec || maxSegments !== s.maxSegments;
    }, [settingsQuery.data, enabledModels, defaultVideoModelId, maxDurationSec, maxSegments]);

    const toggleModel = (id: string, checked: boolean) => {
        setEnabledModels((prev) => {
            if (checked) return prev.includes(id) ? prev : [...prev, id];
            const next = prev.filter((item) => item !== id);
            if (defaultVideoModelId === id) {
                setDefaultVideoModelId(next[0] || "");
            }
            return next;
        });
    };

    const addCustomModel = () => {
        const id = customModelId.trim();
        if (!id) return;
        setEnabledModels((prev) => (prev.includes(id) ? prev : [...prev, id]));
        setCustomModelId("");
    };

    const saveMutation = useMutation({
        mutationFn: async () => {
            const base = settingsQuery.data;
            if (!base) throw new Error("配置尚未加载完成，请稍后重试");
            return updateAdminVideoAgentSettings({
                ...base,
                enabledModels,
                defaultVideoModelId,
                maxDurationSec,
                maxSegments,
            });
        },
        onSuccess: (updated) => {
            queryClient.setQueryData(VIDEO_AGENT_QUERY_KEYS.settings, updated);
            void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.overview });
            message.success("已保存复刻视频模型白名单与限额");
        },
        onError: (cause) => {
            message.error(getErrorMessage(cause, "保存视频模型配置失败"));
        },
    });

    const columns: ColumnsType<VideoModelCandidate> = [
        {
            title: "白名单",
            key: "selected",
            width: 76,
            render: (_, row) => <AdminCheckbox checked={enabledSet.has(row.id)} aria-label={`勾选模型 ${row.name}`} onChange={(event) => toggleModel(row.id, event.target.checked)} />,
        },
        {
            title: "模型名称 / 标识",
            key: "name",
            render: (_, row) => {
                const isDefault = defaultVideoModelId === row.id;
                return (
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-[var(--admin-text-primary)]">{row.name}</span>
                            {isDefault ? (
                                <Tag className="m-0 inline-flex items-center gap-1">
                                    <Star className="size-3" aria-hidden="true" />
                                    默认推荐
                                </Tag>
                            ) : null}
                        </div>
                        <div className="font-mono text-[11px] text-[var(--admin-text-muted)]">
                            {row.code} · {row.id}
                        </div>
                    </div>
                );
            },
        },
        {
            title: "来源",
            key: "source",
            width: 168,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-secondary)]">{row.sourceLabel}</span>,
        },
        {
            title: "计费方式",
            key: "billing",
            width: 100,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-muted)]">{row.billingLabel || "按渠道"}</span>,
        },
        {
            title: "状态",
            key: "status",
            width: 112,
            render: (_, row) => <AdminStatusBadge label={row.available ? "可用" : row.enabled ? "路由待检" : "未启用"} tone={row.available ? "success" : row.enabled ? "warning" : "neutral"} />,
        },
        {
            title: "设为推荐",
            key: "actions",
            width: 120,
            fixed: "right",
            render: (_, row) => {
                const isDefault = defaultVideoModelId === row.id;
                return (
                    <Button
                        size="small"
                        type={isDefault ? "primary" : "default"}
                        onClick={() => {
                            if (!enabledSet.has(row.id)) {
                                setEnabledModels((prev) => [...prev, row.id]);
                            }
                            setDefaultVideoModelId(row.id);
                        }}
                    >
                        {isDefault ? "当前推荐" : "设为推荐"}
                    </Button>
                );
            },
        },
    ];

    const defaultSelectOptions = useMemo(() => {
        const opts = candidates
            .filter((item) => enabledModels.length === 0 || enabledSet.has(item.id) || item.id === defaultVideoModelId)
            .map((item) => ({
                value: item.id,
                label: `${item.name} (${item.code})`,
            }));
        return opts;
    }, [candidates, enabledModels.length, enabledSet, defaultVideoModelId]);

    const loading = settingsQuery.isLoading || logicalModelsQuery.isLoading || channelModelsQuery.isLoading;

    return (
        <div className="flex flex-col gap-4">
            {settingsQuery.isError ? (
                <Callout tone="error" title="读取视频模型配置失败">
                    {getErrorMessage(settingsQuery.error, "请刷新重试。")}
                </Callout>
            ) : null}

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <AdminStatTile label="可用视频模型" value={loading ? "—" : candidates.length} detail="逻辑模型与渠道视频模型" />
                <AdminStatTile label="白名单已勾选" value={enabledModels.length} detail={enabledModels.length === 0 ? "留空表示不限白名单" : "仅开放已勾选模型"} />
                <AdminStatTile label="默认推荐模型" value={defaultVideoModelId ? "已指定" : "未指定"} detail={defaultVideoModelId || "用户需自行选择"} />
                <AdminStatTile label="分段兜底限额" value={`${maxSegments} 段 / ${maxDurationSec} 秒`} detail="防止单次任务超额执行" />
            </div>

            <SettingsSectionCard
                icon={<Clapperboard className="size-4" aria-hidden="true" />}
                title="默认推荐与单段兜底限额"
                description="保存后写入 commerce_video_agent_settings；白名单留空时前台默认可使用全部已启用的视频模型。"
                status={isDirty ? <AdminStatusBadge label="有未保存修改" tone="warning" /> : <AdminStatusBadge label="已同步" tone="success" />}
                footer={
                    <>
                        <span className="text-[12px] text-[var(--admin-text-muted)]">{enabledModels.length > 0 ? `已选 ${enabledModels.length} 个白名单模型` : "当前未限制白名单（开放全部可用视频模型）"}</span>
                        <div className="flex flex-wrap gap-2">
                            {isDirty && settingsQuery.data ? (
                                <Button
                                    size="small"
                                    disabled={saveMutation.isPending}
                                    onClick={() => {
                                        setEnabledModels(settingsQuery.data.enabledModels ?? []);
                                        setDefaultVideoModelId(settingsQuery.data.defaultVideoModelId || "");
                                        setMaxDurationSec(settingsQuery.data.maxDurationSec);
                                        setMaxSegments(settingsQuery.data.maxSegments);
                                    }}
                                >
                                    撤销修改
                                </Button>
                            ) : null}
                            <Button type="primary" size="small" icon={<Save className="size-3.5" aria-hidden="true" />} loading={saveMutation.isPending} disabled={!isDirty || settingsQuery.isLoading} onClick={() => saveMutation.mutate()}>
                                保存白名单配置
                            </Button>
                        </div>
                    </>
                }
            >
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">默认推荐视频模型（defaultVideoModelId）</label>
                        <Select allowClear showSearch optionFilterProp="label" placeholder="选择默认推荐模型" value={defaultVideoModelId || undefined} options={defaultSelectOptions} onChange={(value) => setDefaultVideoModelId(value || "")} />
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">最大参考视频时长（秒）</label>
                        <InputNumber min={1} max={VIDEO_AGENT_MAX_DURATION_SEC} precision={0} value={maxDurationSec} className="w-full" onChange={(v) => setMaxDurationSec(typeof v === "number" ? v : VIDEO_AGENT_MAX_DURATION_SEC)} />
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">最大复刻分段数</label>
                        <InputNumber min={1} max={VIDEO_AGENT_MAX_SEGMENTS} precision={0} value={maxSegments} className="w-full" onChange={(v) => setMaxSegments(typeof v === "number" ? v : VIDEO_AGENT_MAX_SEGMENTS)} />
                    </div>
                </div>
            </SettingsSectionCard>

            <AdminDataTable<VideoModelCandidate>
                toolbar={
                    <div className="flex flex-wrap items-center gap-2">
                        <Input
                            allowClear
                            prefix={<Search className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />}
                            placeholder="搜索模型名称、code 或渠道"
                            className="w-[240px]"
                            value={searchText}
                            onChange={(e) => setSearchText(e.target.value)}
                        />
                        <Input placeholder="手动追加模型 ID" className="w-[180px]" value={customModelId} onChange={(e) => setCustomModelId(e.target.value)} onPressEnter={addCustomModel} />
                        <Button onClick={addCustomModel} disabled={!customModelId.trim()}>
                            加入白名单
                        </Button>
                        {enabledModels.length > 0 ? (
                            <Button
                                onClick={() => {
                                    setEnabledModels([]);
                                    setDefaultVideoModelId("");
                                }}
                            >
                                清空白名单
                            </Button>
                        ) : null}
                    </div>
                }
                toolbarActive={Boolean(searchText.trim())}
                onReset={() => setSearchText("")}
                trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {filteredCandidates.length} 个视频模型</span>}
                table={{
                    rowKey: "id",
                    columns,
                    dataSource: filteredCandidates,
                    loading,
                    pagination: false,
                    size: "middle",
                    scroll: { x: 820 },
                }}
                empty={<AdminTableEmpty filtered={Boolean(searchText.trim())} title="暂无可用的视频模型" description="请先在「前台模型」或「渠道与模型」中启用视频能力模型。" />}
            />
        </div>
    );
}
