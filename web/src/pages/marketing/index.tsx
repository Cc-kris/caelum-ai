import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, History, MonitorSmartphone, Sparkles } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";

import { PageHeader, WorkspacePage } from "@/components/layout/workspace-page";
import { Callout } from "@/components/ui/product/callout";
import { buildMarketingUrl, normalizeMarketingTab, parseIncomingMarketingMedia, type IncomingMarketingMedia, type MarketingTab } from "@/lib/marketing-navigation";
import { listMarketingCampaigns, listMarketingDevices, listMarketingPlatforms, listPublishSchedules } from "@/services/api/marketing";
import { summarizeMarketingDevices } from "@/services/marketing-extension-bridge";
import { useUserStore } from "@/stores/use-user-store";

import { CalendarTab } from "./calendar-tab";
import { CampaignsTab } from "./campaigns-tab";
import { DevicesTab } from "./devices-tab";
import { HistoryTab } from "./history-tab";
import "./marketing.css";
import { ScheduleCreateModal } from "./schedule-modal";

const TAB_ITEMS: ReadonlyArray<{ key: MarketingTab; label: string; icon: typeof Sparkles }> = [
    { key: "campaigns", label: "内容改编", icon: Sparkles },
    { key: "calendar", label: "排期日历", icon: CalendarDays },
    { key: "devices", label: "设备与扩展", icon: MonitorSmartphone },
    { key: "history", label: "发布历史", icon: History },
];

export default function MarketingWorkbenchPage() {
    const { tab } = useParams<{ tab?: string }>();
    const navigate = useNavigate();
    const location = useLocation();
    const [searchParams] = useSearchParams();
    const queryClient = useQueryClient();

    const userId = useUserStore((state) => state.user?.id || "");
    const marketingEnabled = useUserStore((state) => state.features.marketingWorkbenchEnabled);
    const readOnly = marketingEnabled === false;

    const activeTab = normalizeMarketingTab(tab);
    const parsedIncoming = useMemo(() => parseIncomingMarketingMedia(searchParams, location.state), [searchParams, location.state]);
    const [dismissedIncomingKey, setDismissedIncomingKey] = useState("");
    const incomingKey = parsedIncoming ? parsedIncoming.resourceIds.join(",") : "";
    const incomingMedia: IncomingMarketingMedia | null = parsedIncoming && incomingKey !== dismissedIncomingKey ? parsedIncoming : null;

    const [historyScheduleId, setHistoryScheduleId] = useState(() => searchParams.get("scheduleId") || "");

    // Shared schedule create modal state
    const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
    const [scheduleModalInit, setScheduleModalInit] = useState<{
        campaignId?: string;
        platformKey?: string;
        scheduledAt?: Date;
        payload?: Record<string, unknown>;
    }>({});

    const platformsQuery = useQuery({
        queryKey: ["marketing-platforms"],
        queryFn: ({ signal }) => listMarketingPlatforms(undefined, signal),
        staleTime: 60_000,
    });

    const campaignsQuery = useQuery({
        queryKey: ["marketing-campaigns", userId],
        queryFn: ({ signal }) => listMarketingCampaigns({ page: 1, pageSize: 100 }, signal),
    });

    const devicesQuery = useQuery({
        queryKey: ["marketing-devices", userId],
        queryFn: ({ signal }) => listMarketingDevices(signal),
    });

    const schedulesQuery = useQuery({
        queryKey: ["marketing-schedules", userId],
        queryFn: ({ signal }) => listPublishSchedules({ page: 1, pageSize: 200 }, signal),
    });

    const platforms = platformsQuery.data?.items ?? [];
    const campaigns = campaignsQuery.data?.items ?? [];
    const devices = devicesQuery.data?.items ?? [];
    const schedules = schedulesQuery.data?.items ?? [];

    const deviceSummary = useMemo(() => summarizeMarketingDevices(devices), [devices]);
    const pendingScheduleCount = useMemo(() => schedules.filter((item) => item.status === "scheduled" || item.status === "waiting_device" || item.status === "dispatched" || item.status === "awaiting_user_confirm").length, [schedules]);
    const publishedScheduleCount = useMemo(() => schedules.filter((item) => item.status === "published").length, [schedules]);

    const switchTab = useCallback(
        (nextTab: MarketingTab, extra?: { scheduleId?: string }) => {
            if (extra?.scheduleId) {
                setHistoryScheduleId(extra.scheduleId);
            }
            navigate(buildMarketingUrl({ tab: nextTab, scheduleId: extra?.scheduleId }));
        },
        [navigate],
    );

    const refreshCampaigns = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: ["marketing-campaigns", userId] });
    }, [queryClient, userId]);

    const refreshDevices = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: ["marketing-devices", userId] });
    }, [queryClient, userId]);

    const refreshSchedules = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: ["marketing-schedules", userId] });
    }, [queryClient, userId]);

    const handleClearIncomingMedia = useCallback(() => {
        setDismissedIncomingKey(incomingKey);
        navigate(buildMarketingUrl({ tab: activeTab }), { replace: true });
    }, [activeTab, incomingKey, navigate]);

    return (
        <WorkspacePage>
            <div className="mkt-page">
                <PageHeader title="多平台营销发布工作台" description="一次创作，AI 一键改编 9 大主流平台文案与封面；配合 Caelum 浏览器扩展完成定时排期、回填确认与发布回执归档。" />

                {readOnly ? (
                    <Callout tone="warning" title="营销发布工作台当前为只读模式">
                        管理员已暂时关闭「营销工作台」新建与发布能力。您仍可浏览历史主题包草稿、发布记录与执行日志，并随时解绑已授权的浏览器扩展设备。
                    </Callout>
                ) : null}

                {/* 顶部紧凑统计摘要条 */}
                <div className="mkt-stats-strip" role="region" aria-label="营销工作台概览">
                    <span className="mkt-stats-item">
                        <span className="mkt-stats-label">主题包</span>
                        <strong className="mkt-stats-value">{campaigns.length}</strong>
                    </span>
                    <span className="mkt-stats-sep" aria-hidden="true">
                        ·
                    </span>
                    <span className="mkt-stats-item">
                        <span className="mkt-stats-label">排期中</span>
                        <strong className="mkt-stats-value">{pendingScheduleCount}</strong>
                    </span>
                    <span className="mkt-stats-sep" aria-hidden="true">
                        ·
                    </span>
                    <span className="mkt-stats-item">
                        <span className="mkt-stats-label">已发布</span>
                        <strong className="mkt-stats-value">{publishedScheduleCount}</strong>
                    </span>
                    <span className="mkt-stats-sep" aria-hidden="true">
                        ·
                    </span>
                    <span className="mkt-stats-item">
                        <span className="mkt-stats-label">在线设备</span>
                        <strong className="mkt-stats-value">{deviceSummary.onlineDevices.length} 台</strong>
                    </span>
                    <span className="mkt-stats-hint">
                        已启用 {platforms.length} 个平台 · {deviceSummary.label}
                    </span>
                </div>

                {/* 多 Tab 导航 */}
                <div className="mkt-tab-bar">
                    <div className="mkt-tab-list" role="tablist" aria-label="营销发布工作台模块">
                        {TAB_ITEMS.map((item) => {
                            const Icon = item.icon;
                            const isActive = activeTab === item.key;
                            return (
                                <button key={item.key} type="button" className="mkt-tab-btn" aria-pressed={isActive} onClick={() => switchTab(item.key)}>
                                    <Icon className="size-3.5" aria-hidden="true" />
                                    <span>{item.label}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Tab 内容 */}
                {activeTab === "campaigns" ? (
                    <CampaignsTab
                        campaigns={campaigns}
                        campaignsLoading={campaignsQuery.isLoading}
                        platforms={platforms}
                        readOnly={readOnly}
                        incomingMedia={incomingMedia}
                        onClearIncomingMedia={handleClearIncomingMedia}
                        onRefreshCampaigns={refreshCampaigns}
                        onOpenScheduleModal={(options) => {
                            setScheduleModalInit(options);
                            setScheduleModalOpen(true);
                        }}
                    />
                ) : activeTab === "calendar" ? (
                    <CalendarTab
                        schedules={schedules}
                        schedulesLoading={schedulesQuery.isLoading}
                        campaigns={campaigns}
                        platforms={platforms}
                        devices={devices}
                        readOnly={readOnly}
                        onRefreshSchedules={refreshSchedules}
                        onOpenCreateModal={(initialDate) => {
                            setScheduleModalInit({ scheduledAt: initialDate });
                            setScheduleModalOpen(true);
                        }}
                        onInspectHistory={(scheduleId) => switchTab("history", { scheduleId })}
                    />
                ) : activeTab === "devices" ? (
                    <DevicesTab devices={devices} devicesLoading={devicesQuery.isLoading} readOnly={readOnly} onRefreshDevices={refreshDevices} />
                ) : (
                    <HistoryTab schedules={schedules} schedulesLoading={schedulesQuery.isLoading} campaigns={campaigns} platforms={platforms} readOnly={readOnly} initialScheduleId={historyScheduleId} onRefreshSchedules={refreshSchedules} />
                )}

                <ScheduleCreateModal
                    open={scheduleModalOpen}
                    campaigns={campaigns}
                    platforms={platforms}
                    devices={devices}
                    initialCampaignId={scheduleModalInit.campaignId}
                    initialPlatformKey={scheduleModalInit.platformKey}
                    initialScheduledAt={scheduleModalInit.scheduledAt}
                    initialPayload={scheduleModalInit.payload}
                    readOnly={readOnly}
                    onClose={() => setScheduleModalOpen(false)}
                    onGoToDevices={() => switchTab("devices")}
                    onCreated={() => {
                        refreshSchedules();
                    }}
                />
            </div>
        </WorkspacePage>
    );
}
