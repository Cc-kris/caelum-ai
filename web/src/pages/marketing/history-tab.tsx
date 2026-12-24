import { useMutation, useQuery } from "@tanstack/react-query";
import { App, Button, Select, Skeleton, Tag } from "antd";
import { ExternalLink, RefreshCw, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Callout } from "@/components/ui/product/callout";
import { EmptyState } from "@/components/ui/product/empty-state";
import { getJobStatusMeta, MARKETING_SCHEDULE_STATUS_META } from "@/lib/marketing-navigation";
import { listPublishScheduleJobs, retryPublishJob, type MarketingCampaignDetail, type MarketingPlatformConfig, type PublishSchedule } from "@/services/api/marketing";

import { formatMarketingDateTime, isValidSafeExternalUrl, MarketingPlatformBadge, MarketingStatusPill } from "./marketing-shared";

export interface HistoryTabProps {
    schedules: PublishSchedule[];
    schedulesLoading: boolean;
    campaigns: MarketingCampaignDetail[];
    platforms: MarketingPlatformConfig[];
    readOnly: boolean;
    initialScheduleId?: string;
    onRefreshSchedules: () => void;
}

const LOG_LEVEL_COLORS: Record<string, string> = {
    info: "blue",
    warn: "orange",
    error: "red",
};

export function HistoryTab({ schedules, schedulesLoading, campaigns, platforms, readOnly, initialScheduleId, onRefreshSchedules }: HistoryTabProps) {
    const { message } = App.useApp();
    const [statusFilter, setStatusFilter] = useState("all");
    const [platformFilter, setPlatformFilter] = useState("all");
    const [selectedScheduleId, setSelectedScheduleId] = useState(initialScheduleId || "");

    useEffect(() => {
        if (initialScheduleId) {
            setSelectedScheduleId(initialScheduleId);
        }
    }, [initialScheduleId]);

    const campaignTitleMap = useMemo(() => new Map(campaigns.map((item) => [item.id, item.title])), [campaigns]);

    const filteredSchedules = useMemo(() => {
        return [...schedules]
            .filter((item) => {
                if (statusFilter !== "all" && item.status !== statusFilter) return false;
                if (platformFilter !== "all" && item.platformKey !== platformFilter) return false;
                return true;
            })
            .sort((a, b) => Date.parse(b.updatedAt || b.scheduledAt) - Date.parse(a.updatedAt || a.scheduledAt));
    }, [schedules, statusFilter, platformFilter]);

    useEffect(() => {
        if (!selectedScheduleId && filteredSchedules.length > 0) {
            setSelectedScheduleId(filteredSchedules[0].id);
        }
    }, [filteredSchedules, selectedScheduleId]);

    const jobsQuery = useQuery({
        queryKey: ["marketing-schedule-jobs", selectedScheduleId],
        queryFn: ({ signal }) => listPublishScheduleJobs(selectedScheduleId, signal),
        enabled: Boolean(selectedScheduleId),
    });

    const retryMutation = useMutation({
        mutationFn: (jobId: string) => retryPublishJob(jobId, {}),
        onSuccess: (res) => {
            message.success(res.mode === "dispatched" ? "已重新派发任务至在线设备" : "设备暂不在线，已进入 30 分钟宽限等待窗口");
            void jobsQuery.refetch();
            onRefreshSchedules();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "重试发布任务失败");
        },
    });

    const detail = jobsQuery.data;

    return (
        <div className="mkt-history-grid">
            {/* 左侧排期记录列表 */}
            <section className="mkt-panel">
                <div className="mkt-panel-header">
                    <div>
                        <h2 className="mkt-panel-title">发布排期记录</h2>
                        <p className="mkt-panel-desc">共 {filteredSchedules.length} 条记录</p>
                    </div>
                    <Button size="small" icon={<RefreshCw className="size-3.5" aria-hidden="true" />} onClick={onRefreshSchedules}>
                        刷新
                    </Button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                    <Select size="small" value={platformFilter} options={[{ value: "all", label: "全部平台" }, ...platforms.map((item) => ({ value: item.platformKey, label: item.name }))]} onChange={setPlatformFilter} />
                    <Select
                        size="small"
                        value={statusFilter}
                        options={[
                            { value: "all", label: "全部状态" },
                            ...Object.values(MARKETING_SCHEDULE_STATUS_META).map((item) => ({
                                value: item.key,
                                label: item.label,
                            })),
                        ]}
                        onChange={setStatusFilter}
                    />
                </div>

                {schedulesLoading ? (
                    <Skeleton active paragraph={{ rows: 5 }} />
                ) : filteredSchedules.length === 0 ? (
                    <EmptyState size="compact" title="暂无发布历史" description="创建发布排期并下发至设备后，执行状态与回执日志会在此显示。" />
                ) : (
                    <div className="mkt-campaign-list">
                        {filteredSchedules.map((item) => {
                            const selected = item.id === selectedScheduleId;
                            return (
                                <button key={item.id} type="button" className={`mkt-campaign-item ${selected ? "is-selected" : ""}`} onClick={() => setSelectedScheduleId(item.id)}>
                                    <div className="flex items-center justify-between gap-2">
                                        <MarketingPlatformBadge platformKey={item.platformKey} />
                                        <MarketingStatusPill status={item.status} />
                                    </div>
                                    <div className="truncate text-[12px] font-medium text-foreground">{campaignTitleMap.get(item.campaignId) || item.campaignId}</div>
                                    <div className="text-[12px] text-muted-foreground tabular-nums">计划时间：{formatMarketingDateTime(item.scheduledAt)}</div>
                                </button>
                            );
                        })}
                    </div>
                )}
            </section>

            {/* 右侧作业与日志时间线 */}
            <section className="mkt-panel">
                {!selectedScheduleId ? (
                    <EmptyState title="请选择一条排期记录" description="点击左侧排期条目查看发布作业尝试记录、回执链接与结构化执行日志。" />
                ) : jobsQuery.isLoading ? (
                    <Skeleton active paragraph={{ rows: 6 }} />
                ) : !detail ? (
                    <Callout tone="error" title="无法读取作业详情">
                        请刷新重试或确认该排期仍存在。
                    </Callout>
                ) : (
                    <>
                        <div className="mkt-panel-header">
                            <div className="flex flex-wrap items-center gap-2">
                                <MarketingPlatformBadge platformKey={detail.schedule.platformKey} />
                                <MarketingStatusPill status={detail.schedule.status} />
                                <span className="text-[12px] text-muted-foreground tabular-nums">计划：{formatMarketingDateTime(detail.schedule.scheduledAt)}</span>
                            </div>
                            <Button size="small" icon={<RefreshCw className="size-3.5" aria-hidden="true" />} loading={jobsQuery.isFetching} onClick={() => void jobsQuery.refetch()}>
                                刷新日志
                            </Button>
                        </div>

                        {detail.schedule.errorMessage ? <Callout tone={detail.schedule.status === "failed" ? "error" : "warning"}>{detail.schedule.errorMessage}</Callout> : null}

                        {/* 作业尝试列表 */}
                        <div className="flex flex-col gap-2">
                            <h3 className="m-0 text-[13px] font-semibold text-foreground">发布作业记录（{detail.jobs.length}）</h3>
                            {detail.jobs.length === 0 ? (
                                <div className="rounded-xl border border-dashed border-border bg-surface-secondary px-4 py-4 text-[12px] text-muted-foreground">尚未生成设备执行作业（可能尚未到达计划时间，或设备离线超过 30 分钟宽限期已自动过期）。</div>
                            ) : (
                                <div className="flex flex-col gap-2">
                                    {detail.jobs.map((job) => {
                                        const meta = getJobStatusMeta(job.status);
                                        const canRetry = !readOnly && (job.status === "failed" || job.status === "expired");
                                        return (
                                            <div key={job.id} className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-3">
                                                <div className="flex flex-wrap items-center justify-between gap-2">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span className="font-mono text-[12px] font-semibold text-foreground">第 {job.attempt} 次尝试</span>
                                                        <Tag color={meta.tone === "success" ? "green" : meta.tone === "error" ? "red" : meta.tone === "warning" ? "orange" : "blue"}>{meta.label}</Tag>
                                                        <span className="text-[12px] text-muted-foreground tabular-nums">创建：{formatMarketingDateTime(job.createdAt)}</span>
                                                    </div>
                                                    {canRetry ? (
                                                        <Button size="small" type="primary" icon={<RotateCcw className="size-3.5" aria-hidden="true" />} loading={retryMutation.isPending} onClick={() => retryMutation.mutate(job.id)}>
                                                            立即重推
                                                        </Button>
                                                    ) : null}
                                                </div>

                                                {job.errorMessage ? <div className="text-[12px] text-status-error">{job.errorMessage}</div> : null}

                                                <div className="flex flex-wrap items-center gap-4 text-[12px] text-muted-foreground tabular-nums">
                                                    <span>认领：{formatMarketingDateTime(job.claimedAt)}</span>
                                                    <span>完成：{formatMarketingDateTime(job.completedAt)}</span>
                                                    {isValidSafeExternalUrl(job.publishedUrl) ? (
                                                        <a href={job.publishedUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                                                            打开发布链接
                                                            <ExternalLink className="size-3" aria-hidden="true" />
                                                        </a>
                                                    ) : null}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* 日志时间线 */}
                        <div className="flex flex-col gap-2">
                            <h3 className="m-0 text-[13px] font-semibold text-foreground">执行日志时间线（{detail.logs.length}）</h3>
                            {detail.logs.length === 0 ? (
                                <EmptyState size="compact" title="暂无执行日志" description="扩展认领、回填与上报回执后将在此记录详细步骤。" />
                            ) : (
                                <div className="mkt-log-timeline">
                                    {detail.logs.map((log) => (
                                        <div key={log.id} className="mkt-log-row">
                                            <span className="text-[12px] text-muted-foreground tabular-nums">{formatMarketingDateTime(log.createdAt)}</span>
                                            <Tag color={LOG_LEVEL_COLORS[log.level] || "default"} className="m-0 w-fit uppercase">
                                                {log.level}
                                            </Tag>
                                            <div className="flex flex-col gap-0.5">
                                                {log.step ? <span className="font-mono text-[12px] font-semibold text-foreground">{log.step}</span> : null}
                                                <span className="text-[12px] text-foreground/85">{log.message || "-"}</span>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </>
                )}
            </section>
        </div>
    );
}
