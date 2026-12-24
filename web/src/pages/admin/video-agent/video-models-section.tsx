import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, InputNumber, Select, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Clapperboard, Save, Search, Star } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { formatCredits } from "@/constant/credits";
import { AdminDataTable, AdminStatTile, AdminStatusBadge, AdminTableEmpty, SettingsSectionCard } from "@/pages/admin/components/admin-ui";
import { AdminCheckbox, Callout } from "@/pages/admin/ui/controls";
import { VIDEO_AGENT_MAX_DURATION_SEC, VIDEO_AGENT_MAX_SEGMENTS, getAdminVideoAgentSettings, normalizeVideoAgentModelConfigs, updateAdminVideoAgentSettings, type VideoAgentModelConfig, type VideoAgentSettings } from "@/services/api/admin-video-agent";
import { listAdminLogicalModels } from "@/services/api/logical-models";

import { VIDEO_AGENT_QUERY_KEYS, getErrorMessage } from "./shared";

interface VideoModelCandidate {
    id: string;
    name: string;
    code: string;
    inCatalog: boolean;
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

function serializeModelConfigs(configs: Record<string, VideoAgentModelConfig>): string {
    const normalized = normalizeVideoAgentModelConfigs(configs);
    const keys = Object.keys(normalized).sort();
    return JSON.stringify(keys.map((k) => [k, normalized[k].recommended, normalized[k].tag || "", normalized[k].maxSegmentMicrocredits]));
}

export function VideoModelsSection() {
    const { message } = App.useApp();
    const queryClient = useQueryClient();

    const [enabledModels, setEnabledModels] = useState<string[]>([]);
    const [defaultVideoModelId, setDefaultVideoModelId] = useState("");
    const [modelConfigs, setModelConfigs] = useState<Record<string, VideoAgentModelConfig>>({});
    const [maxDurationSec, setMaxDurationSec] = useState(VIDEO_AGENT_MAX_DURATION_SEC);
    const [maxSegments, setMaxSegments] = useState(VIDEO_AGENT_MAX_SEGMENTS);
    const [searchText, setSearchText] = useState("");

    const settingsQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.settings,
        queryFn: ({ signal }) => getAdminVideoAgentSettings(signal),
    });

    const logicalModelsQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.logicalModels,
        queryFn: () => listAdminLogicalModels(),
        staleTime: 60_000,
    });

    const resetDraft = useCallback((s: VideoAgentSettings) => {
        setEnabledModels(s.enabledModels ?? []);
        setDefaultVideoModelId(s.defaultVideoModelId || "");
        setModelConfigs(normalizeVideoAgentModelConfigs(s.modelConfigs));
        setMaxDurationSec(s.maxDurationSec);
        setMaxSegments(s.maxSegments);
    }, []);

    useEffect(() => {
        if (settingsQuery.data) resetDraft(settingsQuery.data);
    }, [settingsQuery.data, resetDraft]);

    const { candidates, staleIds } = useMemo(() => {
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
                inCatalog: true,
                available: Boolean(model.available),
                enabled: Boolean(model.enabled),
                billingLabel: BILLING_MODE_LABEL[model.billingMode] || model.billingMode,
            });
        }
        const stale: string[] = [];
        for (const id of enabledModels) {
            if (!seen.has(id)) {
                seen.add(id);
                stale.push(id);
                list.push({
                    id,
                    name: id,
                    code: id,
                    inCatalog: false,
                    available: false,
                    enabled: false,
                });
            }
        }
        if (defaultVideoModelId && !seen.has(defaultVideoModelId)) {
            seen.add(defaultVideoModelId);
            stale.push(defaultVideoModelId);
            list.push({
                id: defaultVideoModelId,
                name: defaultVideoModelId,
                code: defaultVideoModelId,
                inCatalog: false,
                available: false,
                enabled: false,
            });
        }
        return { candidates: list, staleIds: stale };
    }, [logicalModelsQuery.data, enabledModels, defaultVideoModelId]);

    const filteredCandidates = useMemo(() => {
        const keyword = searchText.trim().toLowerCase();
        if (!keyword) return candidates;
        return candidates.filter((item) => item.name.toLowerCase().includes(keyword) || item.code.toLowerCase().includes(keyword) || item.id.toLowerCase().includes(keyword));
    }, [candidates, searchText]);

    const enabledSet = useMemo(() => new Set(enabledModels), [enabledModels]);

    const isDirty = useMemo(() => {
        const s = settingsQuery.data;
        if (!s) return false;
        const normalizedSaved = [...(s.enabledModels ?? [])].sort().join(",");
        const normalizedDraft = [...enabledModels].sort().join(",");
        return (
            normalizedSaved !== normalizedDraft ||
            defaultVideoModelId !== (s.defaultVideoModelId || "") ||
            maxDurationSec !== s.maxDurationSec ||
            maxSegments !== s.maxSegments ||
            serializeModelConfigs(modelConfigs) !== serializeModelConfigs(s.modelConfigs ?? {})
        );
    }, [settingsQuery.data, enabledModels, defaultVideoModelId, maxDurationSec, maxSegments, modelConfigs]);

    const patchModelConfig = useCallback((id: string, patch: Partial<VideoAgentModelConfig>) => {
        setModelConfigs((prev) => {
            const current = prev[id] ?? { recommended: false, maxSegmentMicrocredits: 0 };
            return {
                ...prev,
                [id]: {
                    recommended: patch.recommended ?? current.recommended,
                    tag: patch.tag !== undefined ? patch.tag : current.tag,
                    maxSegmentMicrocredits: patch.maxSegmentMicrocredits !== undefined ? patch.maxSegmentMicrocredits : current.maxSegmentMicrocredits,
                },
            };
        });
    }, []);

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

    const setRecommendedModel = (id: string) => {
        if (!enabledSet.has(id)) {
            setEnabledModels((prev) => [...prev, id]);
        }
        setDefaultVideoModelId(id);
        patchModelConfig(id, { recommended: true });
    };

    const saveMutation = useMutation({
        mutationFn: async () => {
            const base = settingsQuery.data;
            if (!base) throw new Error("配置尚未加载完成，请稍后重试");
            return updateAdminVideoAgentSettings({
                ...base,
                enabledModels,
                defaultVideoModelId,
                modelConfigs: normalizeVideoAgentModelConfigs(modelConfigs),
                maxDurationSec,
                maxSegments,
            });
        },
        onSuccess: (updated) => {
            queryClient.setQueryData(VIDEO_AGENT_QUERY_KEYS.settings, updated);
            void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.overview });
            message.success("已保存复刻视频模型白名单与推荐配置");
        },
        onError: (cause) => {
            message.error(getErrorMessage(cause, "保存视频模型配置失败"));
        },
    });

    const recommendedCount = useMemo(() => Object.values(modelConfigs).filter((cfg) => cfg.recommended).length, [modelConfigs]);

    const columns: ColumnsType<VideoModelCandidate> = [
        {
            title: "白名单",
            key: "selected",
            width: 72,
            render: (_, row) => <AdminCheckbox checked={enabledSet.has(row.id)} aria-label={`勾选模型 ${row.name}`} onChange={(event) => toggleModel(row.id, event.target.checked)} />,
        },
        {
            title: "视频逻辑模型",
            key: "name",
            width: 240,
            render: (_, row) => {
                const isDefault = defaultVideoModelId === row.id;
                const cfg = modelConfigs[row.id];
                return (
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-[var(--admin-text-primary)]">{row.name}</span>
                            {isDefault ? (
                                <Tag className="m-0 inline-flex items-center gap-1">
                                    <Star className="size-3" aria-hidden="true" />
                                    默认推荐
                                </Tag>
                            ) : cfg?.recommended ? (
                                <Tag className="m-0">推荐</Tag>
                            ) : null}
                            {!row.inCatalog ? <Tag className="m-0">已失效</Tag> : null}
                        </div>
                        <div className="font-mono text-[var(--fs-caption)] text-[var(--admin-text-muted)]">
                            {row.code} · {row.id}
                        </div>
                    </div>
                );
            },
        },
        {
            title: "状态 / 计费",
            key: "status",
            width: 150,
            render: (_, row) => (
                <div className="flex flex-col gap-1">
                    <AdminStatusBadge label={!row.inCatalog ? "不在目录" : row.available ? "可用" : row.enabled ? "路由待检" : "未启用"} tone={!row.inCatalog ? "error" : row.available ? "success" : row.enabled ? "warning" : "neutral"} />
                    <span className="text-[var(--fs-caption)] text-[var(--admin-text-muted)]">{row.billingLabel || "—"}</span>
                </div>
            ),
        },
        {
            title: "推荐标签 (tag)",
            key: "tag",
            width: 168,
            render: (_, row) => <Input size="small" maxLength={24} allowClear placeholder="如：画质优先 / 高性价比" value={modelConfigs[row.id]?.tag ?? ""} onChange={(e) => patchModelConfig(row.id, { tag: e.target.value })} />,
        },
        {
            title: "单段限额（微积分）",
            key: "maxSegmentMicrocredits",
            width: 196,
            render: (_, row) => {
                const val = modelConfigs[row.id]?.maxSegmentMicrocredits ?? 0;
                return (
                    <div className="flex flex-col gap-0.5">
                        <InputNumber size="small" min={0} step={10000} precision={0} className="w-full" value={val} onChange={(v) => patchModelConfig(row.id, { maxSegmentMicrocredits: typeof v === "number" ? v : 0 })} />
                        <span className="text-[var(--fs-caption)] text-[var(--admin-text-muted)] tabular-nums">{val > 0 ? `上限 ${formatCredits(val)} 积分` : "0 表示不限制"}</span>
                    </div>
                );
            },
        },
        {
            title: "推荐标记",
            key: "actions",
            width: 184,
            fixed: "right",
            render: (_, row) => {
                const isDefault = defaultVideoModelId === row.id;
                const isRec = Boolean(modelConfigs[row.id]?.recommended);
                return (
                    <div className="flex items-center gap-1.5">
                        <Button size="small" type={isDefault ? "primary" : "default"} onClick={() => setRecommendedModel(row.id)}>
                            {isDefault ? "默认模型" : "设为默认"}
                        </Button>
                        <Button size="small" aria-pressed={isRec} onClick={() => patchModelConfig(row.id, { recommended: !isRec })}>
                            {isRec ? "取消推荐" : "推荐"}
                        </Button>
                    </div>
                );
            },
        },
    ];

    const defaultSelectOptions = useMemo(() => {
        return candidates
            .filter((item) => enabledModels.length === 0 || enabledSet.has(item.id) || item.id === defaultVideoModelId)
            .map((item) => ({
                value: item.id,
                label: `${item.name} (${item.code})${item.inCatalog ? "" : " · 已失效"}`,
            }));
    }, [candidates, enabledModels.length, enabledSet, defaultVideoModelId]);

    const loading = settingsQuery.isLoading || logicalModelsQuery.isLoading;

    return (
        <div className="flex flex-col gap-4">
            {settingsQuery.isError ? (
                <Callout tone="error" title="读取视频模型配置失败">
                    {getErrorMessage(settingsQuery.error, "请刷新重试。")}
                </Callout>
            ) : null}

            {staleIds.length > 0 ? (
                <Callout tone="warning" title="检测到已不在视频逻辑模型目录中的历史 ID">
                    以下 ID 已不属于当前真实 <code>capability=video</code> 逻辑模型目录：<code>{staleIds.join("、")}</code>。请取消勾选并改选有效逻辑模型后保存。
                </Callout>
            ) : null}

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <AdminStatTile label="video 逻辑模型" value={loading ? "—" : candidates.filter((c) => c.inCatalog).length} detail="仅展示真实 video 能力逻辑模型" />
                <AdminStatTile label="白名单已勾选" value={enabledModels.length} detail={enabledModels.length === 0 ? "留空表示不限白名单" : "仅开放已勾选模型"} />
                <AdminStatTile label="已标推荐模型" value={recommendedCount} detail={defaultVideoModelId ? `默认：${defaultVideoModelId}` : "未指定默认模型"} />
                <AdminStatTile label="分段兜底限额" value={`${maxSegments} 段 / ${maxDurationSec} 秒`} detail="防止单次任务超额执行" />
            </div>

            <SettingsSectionCard
                icon={<Clapperboard className="size-4" aria-hidden="true" />}
                title="默认推荐与全局分段限额"
                description="仅绑定真实 capability=video 逻辑模型，不再混入渠道模型 ID 或自由输入字符串。"
                status={isDirty ? <AdminStatusBadge label="有未保存修改" tone="warning" /> : <AdminStatusBadge label="已同步" tone="success" />}
                footer={
                    <>
                        <span className="text-[12px] text-[var(--admin-text-muted)]">{enabledModels.length > 0 ? `已选 ${enabledModels.length} 个白名单模型` : "当前未限制白名单（开放全部可用 video 逻辑模型）"}</span>
                        <div className="flex flex-wrap gap-2">
                            {isDirty && settingsQuery.data ? (
                                <Button size="small" disabled={saveMutation.isPending} onClick={() => resetDraft(settingsQuery.data)}>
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
                            placeholder="搜索逻辑模型名称、code 或 ID"
                            className="w-[300px]"
                            value={searchText}
                            onChange={(e) => setSearchText(e.target.value)}
                        />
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
                trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {filteredCandidates.length} 个 video 逻辑模型</span>}
                table={{
                    rowKey: "id",
                    columns,
                    dataSource: filteredCandidates,
                    loading,
                    pagination: false,
                    size: "middle",
                    scroll: { x: 1020 },
                }}
                empty={<AdminTableEmpty filtered={Boolean(searchText.trim())} title="暂无可用的 video 逻辑模型" description="请先在「前台模型」中创建并启用 capability=video 的逻辑模型。" />}
            />
        </div>
    );
}
