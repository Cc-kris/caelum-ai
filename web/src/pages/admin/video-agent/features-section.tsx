import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, InputNumber, Radio } from "antd";
import { ArrowUpRight, Clapperboard, Film, Flame, Save, Scissors, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";

import { formatCredits } from "@/constant/credits";
import { AdminStatusBadge, SettingsSectionCard } from "@/pages/admin/components/admin-ui";
import { AdminSwitch, Callout } from "@/pages/admin/ui/controls";
import { VIDEO_AGENT_MAX_DURATION_SEC, VIDEO_AGENT_MAX_SEGMENTS, getAdminVideoAgentOverview, getAdminVideoAgentSettings, updateAdminVideoAgentSettings, type VideoAgentComparisonLayout, type VideoAgentSettings } from "@/services/api/admin-video-agent";
import { getAdminFeatureAvailability, patchCommerceFeatureAvailability, type CommerceFeaturePatch } from "@/services/api/auth";
import { useUserStore, type FeatureAvailability } from "@/stores/use-user-store";

import { VIDEO_AGENT_QUERY_KEYS, getErrorMessage } from "./shared";

type VideoFeatureKey = Extract<keyof CommerceFeaturePatch, "videoReplicationEnabled" | "ecommerceVideoEnabled" | "shopClipEnabled" | "douyinHotEnabled">;

const VIDEO_FEATURE_ITEMS: Array<{ key: VideoFeatureKey; title: string; location: string; description: string; icon: ReactNode }> = [
    {
        key: "videoReplicationEnabled",
        title: "爆款视频复刻",
        location: "电商侧栏 · /shop/video",
        description: "开放爆款视频 1:1 换品复刻流程；独立于原生视频工具箱开关。",
        icon: <Film className="size-4" aria-hidden="true" />,
    },
    {
        key: "ecommerceVideoEnabled",
        title: "商品视频与剧本",
        location: "电商侧栏 · /shop/script",
        description: "开放带货剧本生成、角色口播与商品视频制作能力；独立于原生视频工具箱开关。",
        icon: <Clapperboard className="size-4" aria-hidden="true" />,
    },
    {
        key: "shopClipEnabled",
        title: "电商剪辑成片",
        location: "电商工作台 · /shop/clip",
        description: "开放短视频分段合成、包装与抖音成片直发剪辑能力。",
        icon: <Scissors className="size-4" aria-hidden="true" />,
    },
    {
        key: "douyinHotEnabled",
        title: "抖音热点榜单",
        location: "电商侧栏 · /shop/hot",
        description: "开放抖音爆款视频浏览与一键转入视频复刻流程。",
        icon: <Flame className="size-4" aria-hidden="true" />,
    },
];

export function FeaturesSection() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const queryClient = useQueryClient();

    const [features, setFeatures] = useState<FeatureAvailability | null>(null);
    const [featuresLoading, setFeaturesLoading] = useState(false);
    const [featuresError, setFeaturesError] = useState("");
    const [pendingKeys, setPendingKeys] = useState<Set<VideoFeatureKey>>(() => new Set());
    const queueRef = useRef<Promise<void>>(Promise.resolve());
    const inFlightRef = useRef<Set<VideoFeatureKey>>(new Set());

    const [comparisonLayout, setComparisonLayout] = useState<VideoAgentComparisonLayout>("side_by_side");
    const [maxDurationSec, setMaxDurationSec] = useState(VIDEO_AGENT_MAX_DURATION_SEC);
    const [maxSegments, setMaxSegments] = useState(VIDEO_AGENT_MAX_SEGMENTS);
    const [analysisFeeMicrocredits, setAnalysisFeeMicrocredits] = useState(0);

    const loadFeatures = useCallback(async () => {
        setFeaturesLoading(true);
        try {
            const res = await getAdminFeatureAvailability();
            setFeatures(res.features);
            useUserStore.getState().setFeatures(res.features);
            setFeaturesError("");
        } catch (cause) {
            setFeaturesError(getErrorMessage(cause, "读取功能开关失败"));
        } finally {
            setFeaturesLoading(false);
        }
    }, []);

    useEffect(() => {
        void loadFeatures();
    }, [loadFeatures]);

    const settingsQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.settings,
        queryFn: ({ signal }) => getAdminVideoAgentSettings(signal),
    });

    const overviewQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.overview,
        queryFn: ({ signal }) => getAdminVideoAgentOverview(signal),
    });

    useEffect(() => {
        const s = settingsQuery.data;
        if (!s) return;
        setComparisonLayout(s.comparisonLayout);
        setMaxDurationSec(s.maxDurationSec);
        setMaxSegments(s.maxSegments);
        setAnalysisFeeMicrocredits(s.analysisFeeMicrocredits);
    }, [settingsQuery.data]);

    const isDirty = useMemo(() => {
        const s = settingsQuery.data;
        if (!s) return false;
        return comparisonLayout !== s.comparisonLayout || maxDurationSec !== s.maxDurationSec || maxSegments !== s.maxSegments || analysisFeeMicrocredits !== s.analysisFeeMicrocredits;
    }, [settingsQuery.data, comparisonLayout, maxDurationSec, maxSegments, analysisFeeMicrocredits]);

    const handleToggleFeature = useCallback(
        (item: { key: VideoFeatureKey; title: string }, checked: boolean) => {
            if (inFlightRef.current.has(item.key)) return;
            inFlightRef.current.add(item.key);
            setPendingKeys(new Set(inFlightRef.current));

            queueRef.current = queueRef.current
                .catch(() => undefined)
                .then(async () => {
                    try {
                        const updated = await patchCommerceFeatureAvailability({ [item.key]: checked });
                        setFeatures(updated);
                        useUserStore.getState().setFeatures(updated);
                        message.success(`已${checked ? "开启" : "关闭"}「${item.title}」`);
                    } catch (cause) {
                        message.error(getErrorMessage(cause, "保存功能开关失败"));
                    } finally {
                        inFlightRef.current.delete(item.key);
                        setPendingKeys(new Set(inFlightRef.current));
                    }
                });
        },
        [message],
    );

    const saveMutation = useMutation({
        mutationFn: async () => {
            const base = settingsQuery.data;
            if (!base) throw new Error("配置尚未加载完成，请稍后重试");
            const payload: VideoAgentSettings = {
                ...base,
                comparisonLayout,
                maxDurationSec,
                maxSegments,
                analysisFeeMicrocredits,
            };
            return updateAdminVideoAgentSettings(payload);
        },
        onSuccess: (updated) => {
            queryClient.setQueryData(VIDEO_AGENT_QUERY_KEYS.settings, updated);
            void queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.overview });
            message.success("已保存视频 Agent 运行参数");
        },
        onError: (cause) => {
            message.error(getErrorMessage(cause, "保存运行参数失败"));
        },
    });

    const env = overviewQuery.data?.envHealth;
    const enabledCount = features ? VIDEO_FEATURE_ITEMS.filter((item) => Boolean(features[item.key])).length : 0;

    return (
        <div className="flex max-w-[1080px] flex-col gap-4">
            {featuresError ? (
                <Callout tone="error" title="读取电商功能开关失败">
                    {featuresError}
                </Callout>
            ) : null}

            {settingsQuery.isError ? (
                <Callout tone="error" title="读取视频 Agent 参数失败">
                    {getErrorMessage(settingsQuery.error, "请刷新重试。")}
                </Callout>
            ) : null}

            <SettingsSectionCard
                layout="stacked"
                icon={<Film className="size-4" aria-hidden="true" />}
                title="视频能力入口开关"
                description="通过 PATCH /api/admin/settings/features/commerce 局部更新，与「电商功能开关」共享同一真源。"
                status={features ? <AdminStatusBadge label={`已开启 ${enabledCount} / ${VIDEO_FEATURE_ITEMS.length}`} tone={enabledCount > 0 ? "success" : "neutral"} /> : undefined}
                footer={
                    <>
                        <span className="text-[12px] text-[var(--admin-text-muted)]">{pendingKeys.size > 0 ? "正在按顺序保存开关…" : "切换后立即持久化并同步当前会话"}</span>
                        <Button size="small" icon={<ArrowUpRight className="size-3.5" aria-hidden="true" />} iconPlacement="end" onClick={() => navigate("/admin/ecommerce/features")}>
                            查看全部电商开关
                        </Button>
                    </>
                }
            >
                <ul className="m-0 list-none divide-y divide-[var(--admin-divider)] p-0">
                    {VIDEO_FEATURE_ITEMS.map((item) => {
                        const checked = Boolean(features?.[item.key]);
                        const saving = pendingKeys.has(item.key);
                        return (
                            <li key={item.key} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                                <span className="grid size-8 shrink-0 place-items-center rounded-[var(--admin-radius)] bg-[var(--admin-layer-2)] text-[var(--admin-text-secondary)]">{item.icon}</span>
                                <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <strong className="text-[13px] font-semibold text-[var(--admin-text-primary)]">{item.title}</strong>
                                        <span className="text-[11px] text-[var(--admin-text-muted)]">{item.location}</span>
                                        <AdminStatusBadge label={saving ? "保存中" : checked ? "已开启" : "已关闭"} tone={saving ? "info" : checked ? "success" : "neutral"} />
                                    </div>
                                    <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--admin-text-muted)]">{item.description}</p>
                                </div>
                                <AdminSwitch size="sm" checked={checked} disabled={!features || featuresLoading || saving} aria-label={`${checked ? "关闭" : "开启"} ${item.title}`} onChange={(next) => handleToggleFeature(item, next)} />
                            </li>
                        );
                    })}
                </ul>
            </SettingsSectionCard>

            <SettingsSectionCard
                icon={<SlidersHorizontal className="size-4" aria-hidden="true" />}
                title="复刻导出与规格限制"
                description="持久化写入 system_settings['commerce_video_agent_settings']，对全站新建复刻与分析生效。"
                status={isDirty ? <AdminStatusBadge label="有未保存修改" tone="warning" /> : <AdminStatusBadge label="已同步" tone="success" />}
                footer={
                    <>
                        <span className="text-[12px] text-[var(--admin-text-muted)]">单次分析费用当前约 {formatCredits(analysisFeeMicrocredits)} 积分</span>
                        <div className="flex flex-wrap gap-2">
                            {isDirty && settingsQuery.data ? (
                                <Button
                                    size="small"
                                    disabled={saveMutation.isPending}
                                    onClick={() => {
                                        setComparisonLayout(settingsQuery.data.comparisonLayout);
                                        setMaxDurationSec(settingsQuery.data.maxDurationSec);
                                        setMaxSegments(settingsQuery.data.maxSegments);
                                        setAnalysisFeeMicrocredits(settingsQuery.data.analysisFeeMicrocredits);
                                    }}
                                >
                                    撤销修改
                                </Button>
                            ) : null}
                            <Button type="primary" size="small" icon={<Save className="size-3.5" aria-hidden="true" />} loading={saveMutation.isPending} disabled={!isDirty || settingsQuery.isLoading} onClick={() => saveMutation.mutate()}>
                                保存参数
                            </Button>
                        </div>
                    </>
                }
            >
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="flex flex-col gap-1.5 md:col-span-2">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">默认对比视频导出布局（comparisonLayout）</label>
                        <Radio.Group value={comparisonLayout} onChange={(e) => setComparisonLayout(e.target.value as VideoAgentComparisonLayout)}>
                            <Radio.Button value="side_by_side">左右并排（side_by_side）</Radio.Button>
                            <Radio.Button value="top_bottom">上下拼屏（top_bottom）</Radio.Button>
                        </Radio.Group>
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">参考视频最大时长（秒，1–{VIDEO_AGENT_MAX_DURATION_SEC}）</label>
                        <InputNumber min={1} max={VIDEO_AGENT_MAX_DURATION_SEC} precision={0} value={maxDurationSec} className="w-full" onChange={(v) => setMaxDurationSec(typeof v === "number" ? v : VIDEO_AGENT_MAX_DURATION_SEC)} />
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">单次复刻最大分段数（1–{VIDEO_AGENT_MAX_SEGMENTS}）</label>
                        <InputNumber min={1} max={VIDEO_AGENT_MAX_SEGMENTS} precision={0} value={maxSegments} className="w-full" onChange={(v) => setMaxSegments(typeof v === "number" ? v : VIDEO_AGENT_MAX_SEGMENTS)} />
                    </div>

                    <div className="flex flex-col gap-1.5 md:col-span-2">
                        <label className="text-[12px] font-medium text-[var(--admin-text-secondary)]">单次参考视频分析费用（微积分，1 积分 = 1,000,000 微积分）</label>
                        <InputNumber min={0} step={10000} precision={0} value={analysisFeeMicrocredits} className="w-full max-w-[320px]" onChange={(v) => setAnalysisFeeMicrocredits(typeof v === "number" ? v : 0)} />
                    </div>
                </div>
            </SettingsSectionCard>

            <SettingsSectionCard layout="stacked" icon={<ShieldCheck className="size-4" aria-hidden="true" />} title="依赖工具与并发策略状态" description="以下能力当前由服务端环境探针或全局运行策略控制，避免在后台展示未持久化的假开关。">
                <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2">
                    <div className="flex items-center justify-between gap-3 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] px-3.5 py-3">
                        <div>
                            <div className="text-[13px] font-medium text-[var(--admin-text-primary)]">外链解析（Chromium）</div>
                            <div className="text-[11px] text-[var(--admin-text-muted)]">由服务端 CHROME_PATH / chromium 可用性自动决定</div>
                        </div>
                        <AdminStatusBadge label={env ? (env.chromiumReady ? "就绪" : "缺失") : "探测中"} tone={!env ? "neutral" : env.chromiumReady ? "success" : "warning"} />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] px-3.5 py-3">
                        <div>
                            <div className="text-[13px] font-medium text-[var(--admin-text-primary)]">包装图 OCR（Tesseract）</div>
                            <div className="text-[11px] text-[var(--admin-text-muted)]">由服务端 tesseract 可执行文件自动决定</div>
                        </div>
                        <AdminStatusBadge label={env ? (env.tesseractReady ? "就绪" : "缺失") : "探测中"} tone={!env ? "neutral" : env.tesseractReady ? "success" : "warning"} />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] px-3.5 py-3">
                        <div>
                            <div className="text-[13px] font-medium text-[var(--admin-text-primary)]">口播转写 / 声音克隆（Whisper）</div>
                            <div className="text-[11px] text-[var(--admin-text-muted)]">由服务端 WHISPER_BIN / whisper 可用性决定；克隆需用户勾选授权</div>
                        </div>
                        <AdminStatusBadge label={env ? (env.whisperReady ? "就绪" : "缺失") : "探测中"} tone={!env ? "neutral" : env.whisperReady ? "success" : "warning"} />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] px-3.5 py-3">
                        <div>
                            <div className="text-[13px] font-medium text-[var(--admin-text-primary)]">单用户并发上限</div>
                            <div className="text-[11px] text-[var(--admin-text-muted)]">由电商隔离调度器与全局运行策略统一控制</div>
                        </div>
                        <Button size="small" icon={<ArrowUpRight className="size-3.5" aria-hidden="true" />} iconPlacement="end" onClick={() => navigate("/admin/settings/runtime-policy")}>
                            资源与策略
                        </Button>
                    </div>
                </div>
            </SettingsSectionCard>
        </div>
    );
}
