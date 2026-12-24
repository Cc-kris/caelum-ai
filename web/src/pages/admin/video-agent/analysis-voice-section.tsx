import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, InputNumber, Select } from "antd";
import { ArrowUpRight, AudioLines, Bot, Save } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { formatCredits } from "@/constant/credits";
import { AdminStatusBadge, SettingsSectionCard } from "@/pages/admin/components/admin-ui";
import { Callout } from "@/pages/admin/ui/controls";
import { getAdminVideoAgentSettings, updateAdminVideoAgentSettings, type VideoAgentSettings } from "@/services/api/admin-video-agent";
import { listAdminLogicalModels } from "@/services/api/logical-models";
import { listAdminAllChannelModels } from "@/services/api/wallet";

import { VIDEO_AGENT_QUERY_KEYS, formatVideoAgentDateTime, getErrorMessage } from "./shared";

function ensureOption(options: Array<{ value: string; label: string }>, current: string, suffix: string) {
    if (!current || options.some((item) => item.value === current)) return options;
    return [{ value: current, label: `${current}（${suffix}）` }, ...options];
}

export function AnalysisVoiceSection() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const queryClient = useQueryClient();

    const [analysisLogicalModelId, setAnalysisLogicalModelId] = useState("");
    const [scriptLogicalModelId, setScriptLogicalModelId] = useState("");
    const [ttsLogicalModelId, setTtsLogicalModelId] = useState("");
    const [voiceCloneChannelModelId, setVoiceCloneChannelModelId] = useState("");
    const [analysisSystemPrompt, setAnalysisSystemPrompt] = useState("");
    const [analysisFeeMicrocredits, setAnalysisFeeMicrocredits] = useState(0);
    const [defaultVoiceId, setDefaultVoiceId] = useState("");

    const settingsQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.settings,
        queryFn: ({ signal }) => getAdminVideoAgentSettings(signal),
    });

    const logicalModelsQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.logicalModels,
        queryFn: () => listAdminLogicalModels(),
        staleTime: 60_000,
    });

    const channelModelsQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.channelModelsAll,
        queryFn: () => listAdminAllChannelModels(),
        staleTime: 60_000,
    });

    const resetDraft = useCallback((s: VideoAgentSettings) => {
        setAnalysisLogicalModelId(s.analysisLogicalModelId || "");
        setScriptLogicalModelId(s.scriptLogicalModelId || "");
        setTtsLogicalModelId(s.ttsLogicalModelId || "");
        setVoiceCloneChannelModelId(s.voiceCloneChannelModelId || "");
        setAnalysisSystemPrompt(s.analysisSystemPrompt || "");
        setAnalysisFeeMicrocredits(s.analysisFeeMicrocredits);
        setDefaultVoiceId(s.defaultVoiceId || "");
    }, []);

    useEffect(() => {
        if (settingsQuery.data) resetDraft(settingsQuery.data);
    }, [settingsQuery.data, resetDraft]);

    const textLogicalOptions = useMemo(() => {
        const models = (logicalModelsQuery.data?.models ?? []).filter((item) => item.capability === "text");
        const opts = models.map((item) => ({
            value: item.id,
            label: `${item.name || item.code} (${item.code})${item.enabled ? "" : " · 已停用"}`,
        }));
        return {
            analysis: ensureOption(opts, analysisLogicalModelId, "已保存但不在当前目录"),
            script: ensureOption(opts, scriptLogicalModelId, "已保存但不在当前目录"),
        };
    }, [logicalModelsQuery.data, analysisLogicalModelId, scriptLogicalModelId]);

    const ttsLogicalOptions = useMemo(() => {
        const all = logicalModelsQuery.data?.models ?? [];
        const audio = all.filter((item) => item.capability === "audio");
        const source = audio.length > 0 ? audio : all;
        const opts = source.map((item) => ({
            value: item.id,
            label: `${item.name || item.code} (${item.code}) · ${item.capability}`,
        }));
        return ensureOption(opts, ttsLogicalModelId, "已保存但不在当前目录");
    }, [logicalModelsQuery.data, ttsLogicalModelId]);

    const voiceCloneChannelOptions = useMemo(() => {
        const all = channelModelsQuery.data?.models ?? [];
        const audio = all.filter((item) => item.capability === "audio");
        const source = audio.length > 0 ? audio : all;
        const opts = source.map((item) => ({
            value: item.id,
            label: `${item.displayName || item.modelKey} (${item.channelName}) · ${item.capability}`,
        }));
        return ensureOption(opts, voiceCloneChannelModelId, "已保存但不在当前目录");
    }, [channelModelsQuery.data, voiceCloneChannelModelId]);

    const isDirty = useMemo(() => {
        const s = settingsQuery.data;
        if (!s) return false;
        return (
            analysisLogicalModelId !== (s.analysisLogicalModelId || "") ||
            scriptLogicalModelId !== (s.scriptLogicalModelId || "") ||
            ttsLogicalModelId !== (s.ttsLogicalModelId || "") ||
            voiceCloneChannelModelId !== (s.voiceCloneChannelModelId || "") ||
            analysisSystemPrompt !== (s.analysisSystemPrompt || "") ||
            analysisFeeMicrocredits !== s.analysisFeeMicrocredits ||
            defaultVoiceId !== (s.defaultVoiceId || "")
        );
    }, [settingsQuery.data, analysisLogicalModelId, scriptLogicalModelId, ttsLogicalModelId, voiceCloneChannelModelId, analysisSystemPrompt, analysisFeeMicrocredits, defaultVoiceId]);

    const saveMutation = useMutation({
        mutationFn: async () => {
            const base = settingsQuery.data;
            if (!base) throw new Error("配置尚未加载完成，请稍后重试");
            return updateAdminVideoAgentSettings({
                ...base,
                analysisLogicalModelId,
                scriptLogicalModelId,
                ttsLogicalModelId,
                voiceCloneChannelModelId,
                analysisSystemPrompt,
                analysisFeeMicrocredits,
                defaultVoiceId,
            });
        },
        onSuccess: (updated) => {
            queryClient.setQueryData(VIDEO_AGENT_QUERY_KEYS.settings, updated);
            void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.overview });
            message.success("已保存分析与配音配置");
        },
        onError: (cause) => {
            message.error(getErrorMessage(cause, "保存分析与配音配置失败"));
        },
    });

    const server = settingsQuery.data;
    const loading = settingsQuery.isLoading || logicalModelsQuery.isLoading || channelModelsQuery.isLoading;

    return (
        <div className="admin-va-editable-form flex w-full flex-col gap-4">
            {settingsQuery.isError ? (
                <Callout tone="error" title="读取分析与配音配置失败">
                    {getErrorMessage(settingsQuery.error, "请刷新重试。")}
                </Callout>
            ) : null}

            <SettingsSectionCard
                icon={<Bot className="size-4" aria-hidden="true" />}
                title="分析与剧本模型绑定"
                description="绑定参考视频多模态分析与带货剧本生成使用的逻辑模型，并维护系统级分析提示词与费用。"
                status={isDirty ? <AdminStatusBadge label="有未保存修改" tone="warning" /> : <AdminStatusBadge label="已同步" tone="success" />}
            >
                <div className="flex flex-col gap-4">
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <div className="flex flex-col gap-1.5">
                            <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">多模态分析逻辑模型</label>
                            <Select
                                allowClear
                                showSearch
                                optionFilterProp="label"
                                loading={loading}
                                placeholder="留空时回退至电商 Agent 视觉模型"
                                value={analysisLogicalModelId || undefined}
                                options={textLogicalOptions.analysis}
                                onChange={(value) => setAnalysisLogicalModelId(value || "")}
                            />
                        </div>

                        <div className="flex flex-col gap-1.5">
                            <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">带货剧本逻辑模型</label>
                            <Select
                                allowClear
                                showSearch
                                optionFilterProp="label"
                                loading={loading}
                                placeholder="留空时回退至系统默认文本模型"
                                value={scriptLogicalModelId || undefined}
                                options={textLogicalOptions.script}
                                onChange={(value) => setScriptLogicalModelId(value || "")}
                            />
                        </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">分析系统提示词</label>
                        <Input.TextArea
                            rows={8}
                            maxLength={8000}
                            showCount
                            placeholder="留空时使用内置默认参考视频分析提示词。可在此补充行业禁用词、分镜输出偏好或电商合规约束。"
                            value={analysisSystemPrompt}
                            onChange={(e) => setAnalysisSystemPrompt(e.target.value)}
                            disabled={settingsQuery.isLoading}
                        />
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">单次分析费用</label>
                        <div className="flex flex-wrap items-center gap-3">
                            <InputNumber
                                min={0}
                                step={10000}
                                precision={0}
                                value={analysisFeeMicrocredits}
                                className="w-[220px]"
                                suffix="微积分"
                                onChange={(v) => setAnalysisFeeMicrocredits(typeof v === "number" ? v : 0)}
                                disabled={settingsQuery.isLoading}
                            />
                            <span className="inline-flex h-8 items-center rounded-[var(--admin-radius)] bg-[var(--admin-surface-2)] px-2.5 text-[12px] text-[var(--admin-text-secondary)] tabular-nums">
                                {analysisFeeMicrocredits > 0 ? `折合 ${formatCredits(analysisFeeMicrocredits)} 积分 / 次` : "免费（不另收分析费）"}
                            </span>
                            <span className="text-[12px] text-[var(--admin-text-muted)]">1 积分 = 1,000,000 微积分</span>
                        </div>
                    </div>
                </div>
            </SettingsSectionCard>

            <SettingsSectionCard
                icon={<AudioLines className="size-4" aria-hidden="true" />}
                title="配音与声音克隆绑定"
                description="管理默认音色及音频/克隆模型预留配置。"
                footer={
                    <>
                        <span className="text-[12px] text-[var(--admin-text-muted)]">{server?.updatedAt ? `最近更新：${formatVideoAgentDateTime(server.updatedAt)}${server.updatedBy ? ` · ${server.updatedBy}` : ""}` : "尚未保存过自定义覆盖"}</span>
                        <div className="flex flex-wrap gap-2">
                            {isDirty && server ? (
                                <Button disabled={saveMutation.isPending} onClick={() => resetDraft(server)}>
                                    撤销修改
                                </Button>
                            ) : null}
                            <Button type="primary" icon={<Save className="size-4" aria-hidden="true" />} loading={saveMutation.isPending} disabled={!isDirty || settingsQuery.isLoading} onClick={() => saveMutation.mutate()}>
                                保存配置
                            </Button>
                        </div>
                    </>
                }
            >
                <div className="flex flex-col gap-4">
                    <details className="rounded-[var(--admin-radius-lg)] border border-[var(--admin-border)] bg-[var(--admin-surface-2)]/40 p-3.5">
                        <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-[13px] font-medium text-[var(--admin-text)]">
                            <span>高级与预留配置（TTS、声音克隆与默认音色）</span>
                            <span className="text-[12px] font-normal text-[var(--admin-text-muted)]">点击展开 · 当前版本预留项</span>
                        </summary>
                        <div className="mt-3 flex flex-col gap-4 border-t border-[var(--admin-divider)] pt-3">
                            <p className="m-0 text-[12px] text-[var(--admin-text-muted)]">以下配置已支持保存与持久化，待接入外部语音合成与声音克隆供应商后自动生效。</p>
                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                <div className="flex flex-col gap-1.5">
                                    <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">TTS 逻辑模型</label>
                                    <Select
                                        allowClear
                                        showSearch
                                        optionFilterProp="label"
                                        loading={loading}
                                        placeholder="选择音频逻辑模型（可选）"
                                        value={ttsLogicalModelId || undefined}
                                        options={ttsLogicalOptions}
                                        onChange={(value) => setTtsLogicalModelId(value || "")}
                                    />
                                </div>

                                <div className="flex flex-col gap-1.5">
                                    <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">声音克隆渠道模型</label>
                                    <Select
                                        allowClear
                                        showSearch
                                        optionFilterProp="label"
                                        loading={loading}
                                        placeholder="选择克隆渠道模型（可选）"
                                        value={voiceCloneChannelModelId || undefined}
                                        options={voiceCloneChannelOptions}
                                        onChange={(value) => setVoiceCloneChannelModelId(value || "")}
                                    />
                                </div>
                            </div>

                            <div className="flex flex-col gap-1.5">
                                <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">默认音色 ID</label>
                                <Input
                                    allowClear
                                    placeholder="例如官方预置音色或已登记克隆音色 ID，留空则由用户每次选择"
                                    value={defaultVoiceId}
                                    onChange={(e) => setDefaultVoiceId(e.target.value)}
                                    disabled={settingsQuery.isLoading}
                                    className="max-w-[420px]"
                                />
                            </div>
                        </div>
                    </details>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                        <Button size="small" icon={<ArrowUpRight className="size-3.5" aria-hidden="true" />} iconPlacement="end" onClick={() => navigate("/admin/video-agent/video-models")}>
                            前往视频模型白名单（当前默认：{server?.defaultVideoModelId || "未绑定"}）
                        </Button>
                        <Button size="small" icon={<ArrowUpRight className="size-3.5" aria-hidden="true" />} iconPlacement="end" onClick={() => navigate("/admin/channels")}>
                            管理上游多模态与 TTS 渠道
                        </Button>
                        <Button size="small" icon={<ArrowUpRight className="size-3.5" aria-hidden="true" />} iconPlacement="end" onClick={() => navigate("/admin/ecommerce/agent")}>
                            电商 Agent 模型配置
                        </Button>
                    </div>
                </div>
            </SettingsSectionCard>
        </div>
    );
}
