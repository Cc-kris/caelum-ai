import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, InputNumber } from "antd";
import { ArrowUpRight, AudioLines, Bot, Save } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { formatCredits } from "@/constant/credits";
import { AdminStatusBadge, SettingsSectionCard } from "@/pages/admin/components/admin-ui";
import { Callout } from "@/pages/admin/ui/controls";
import { getAdminVideoAgentSettings, updateAdminVideoAgentSettings } from "@/services/api/admin-video-agent";

import { VIDEO_AGENT_QUERY_KEYS, formatVideoAgentDateTime, getErrorMessage } from "./shared";

export function AnalysisVoiceSection() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const queryClient = useQueryClient();

    const [analysisSystemPrompt, setAnalysisSystemPrompt] = useState("");
    const [analysisFeeMicrocredits, setAnalysisFeeMicrocredits] = useState(0);
    const [defaultVoiceId, setDefaultVoiceId] = useState("");

    const settingsQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.settings,
        queryFn: ({ signal }) => getAdminVideoAgentSettings(signal),
    });

    useEffect(() => {
        const s = settingsQuery.data;
        if (!s) return;
        setAnalysisSystemPrompt(s.analysisSystemPrompt || "");
        setAnalysisFeeMicrocredits(s.analysisFeeMicrocredits);
        setDefaultVoiceId(s.defaultVoiceId || "");
    }, [settingsQuery.data]);

    const isDirty = useMemo(() => {
        const s = settingsQuery.data;
        if (!s) return false;
        return analysisSystemPrompt !== (s.analysisSystemPrompt || "") || analysisFeeMicrocredits !== s.analysisFeeMicrocredits || defaultVoiceId !== (s.defaultVoiceId || "");
    }, [settingsQuery.data, analysisSystemPrompt, analysisFeeMicrocredits, defaultVoiceId]);

    const saveMutation = useMutation({
        mutationFn: async () => {
            const base = settingsQuery.data;
            if (!base) throw new Error("配置尚未加载完成，请稍后重试");
            return updateAdminVideoAgentSettings({
                ...base,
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

    return (
        <div className="flex max-w-[1080px] flex-col gap-4">
            {settingsQuery.isError ? (
                <Callout tone="error" title="读取分析与配音配置失败">
                    {getErrorMessage(settingsQuery.error, "请刷新重试。")}
                </Callout>
            ) : null}

            <Callout tone="info" title="当前后端持久化边界说明">
                参考视频分析系统提示词（<code>analysisSystemPrompt</code>）、单次分析费用（<code>analysisFeeMicrocredits</code>）与默认音色 ID（<code>defaultVoiceId</code>）已持久化至 <code>commerce_video_agent_settings</code>。多模态分析、剧本与 TTS
                上游渠道目前由系统渠道统一路由，可在「渠道与模型」或「电商 Agent 配置」中维护。
            </Callout>

            <SettingsSectionCard
                icon={<Bot className="size-4" aria-hidden="true" />}
                title="参考视频分析与剧本提示词"
                description="用于指导服务端参考视频拆解、镜头节奏提取与分段建议生成的系统级提示词覆盖。"
                status={isDirty ? <AdminStatusBadge label="有未保存修改" tone="warning" /> : <AdminStatusBadge label="已同步" tone="success" />}
            >
                <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">分析系统提示词（analysisSystemPrompt）</label>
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
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">单次分析费用（微积分，1 积分 = 1,000,000 微积分）</label>
                        <div className="flex flex-wrap items-center gap-3">
                            <InputNumber min={0} step={10000} precision={0} value={analysisFeeMicrocredits} className="w-[240px]" onChange={(v) => setAnalysisFeeMicrocredits(typeof v === "number" ? v : 0)} disabled={settingsQuery.isLoading} />
                            <span className="text-[12px] text-[var(--admin-text-muted)]">折合 {formatCredits(analysisFeeMicrocredits)} 积分 / 次（0 表示不另收分析费）</span>
                        </div>
                    </div>
                </div>
            </SettingsSectionCard>

            <SettingsSectionCard
                icon={<AudioLines className="size-4" aria-hidden="true" />}
                title="默认配音与音色绑定"
                description="设置用户未手动指定音色时使用的默认音色 ID（defaultVoiceId），并查看相关渠道入口。"
                footer={
                    <>
                        <span className="text-[12px] text-[var(--admin-text-muted)]">{server?.updatedAt ? `最近更新：${formatVideoAgentDateTime(server.updatedAt)}${server.updatedBy ? ` · ${server.updatedBy}` : ""}` : "尚未保存过自定义覆盖"}</span>
                        <div className="flex flex-wrap gap-2">
                            {isDirty && server ? (
                                <Button
                                    disabled={saveMutation.isPending}
                                    onClick={() => {
                                        setAnalysisSystemPrompt(server.analysisSystemPrompt || "");
                                        setAnalysisFeeMicrocredits(server.analysisFeeMicrocredits);
                                        setDefaultVoiceId(server.defaultVoiceId || "");
                                    }}
                                >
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
                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">默认音色 ID（defaultVoiceId）</label>
                        <Input allowClear placeholder="例如官方预置音色或已登记克隆音色 ID，留空则由用户每次选择" value={defaultVoiceId} onChange={(e) => setDefaultVoiceId(e.target.value)} disabled={settingsQuery.isLoading} className="max-w-[420px]" />
                    </div>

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
