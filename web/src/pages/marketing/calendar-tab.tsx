import { useMutation } from "@tanstack/react-query";
import { App, Button, Input, Segmented, Select, Skeleton } from "antd";
import { CalendarPlus, ChevronLeft, ChevronRight, ExternalLink, History, RefreshCw, RotateCcw, Save, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import { AppModal } from "@/components/ui/product/app-modal";
import { Callout } from "@/components/ui/product/callout";
import { EmptyState } from "@/components/ui/product/empty-state";
import { getMarketingPlatformMeta, getScheduleStatusMeta, MARKETING_SCHEDULE_STATUS_META } from "@/lib/marketing-navigation";
import {
    createPublishSchedule,
    deletePublishSchedule,
    isMarketingDeviceOnline,
    listPublishScheduleJobs,
    parseMarketingPayload,
    retryPublishJob,
    updatePublishSchedule,
    type MarketingCampaignDetail,
    type MarketingDevice,
    type MarketingPlatformConfig,
    type PublishSchedule,
} from "@/services/api/marketing";

import { formatMarketingDateTime, formatMarketingShortTime, isValidSafeExternalUrl, MarketingPlatformBadge, MarketingStatusPill, toLocalDateKey } from "./marketing-shared";

export interface CalendarTabProps {
    schedules: PublishSchedule[];
    schedulesLoading: boolean;
    campaigns: MarketingCampaignDetail[];
    platforms: MarketingPlatformConfig[];
    devices: MarketingDevice[];
    readOnly: boolean;
    onRefreshSchedules: () => void;
    onOpenCreateModal: (initialDate?: Date) => void;
    onInspectHistory: (scheduleId: string) => void;
}

type CalendarViewMode = "month" | "week";

const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const LEGEND_STATUSES = ["scheduled", "waiting_device", "dispatched", "awaiting_user_confirm", "published", "expired", "failed"] as const;
const TERMINAL_STATUSES = new Set(["published", "expired", "canceled"]);

function startOfWeekMonday(date: Date): Date {
    const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const day = result.getDay();
    const offset = day === 0 ? -6 : 1 - day;
    result.setDate(result.getDate() + offset);
    return result;
}

function buildMonthGrid(anchor: Date): Date[] {
    const firstOfMonth = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const start = startOfWeekMonday(firstOfMonth);
    const cells: Date[] = [];
    for (let i = 0; i < 42; i += 1) {
        const cell = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
        cells.push(cell);
    }
    return cells;
}

function buildWeekGrid(anchor: Date): Date[] {
    const start = startOfWeekMonday(anchor);
    const cells: Date[] = [];
    for (let i = 0; i < 7; i += 1) {
        cells.push(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
    }
    return cells;
}

function toDatetimeLocalValue(iso?: string): string {
    if (!iso) return "";
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

export function CalendarTab({ schedules, schedulesLoading, campaigns, platforms, devices, readOnly, onRefreshSchedules, onOpenCreateModal, onInspectHistory }: CalendarTabProps) {
    const { message } = App.useApp();
    const [viewMode, setViewMode] = useState<CalendarViewMode>("month");
    const [anchorDate, setAnchorDate] = useState(() => new Date());
    const [statusFilter, setStatusFilter] = useState<string>("all");
    const [platformFilter, setPlatformFilter] = useState<string>("all");
    const [draggingId, setDraggingId] = useState<string | null>(null);
    const [dragOverDateKey, setDragOverDateKey] = useState<string | null>(null);

    const [activeSchedule, setActiveSchedule] = useState<PublishSchedule | null>(null);
    const [editDeviceId, setEditDeviceId] = useState("");
    const [editScheduledAt, setEditScheduledAt] = useState("");
    const [deleteTarget, setDeleteTarget] = useState<PublishSchedule | null>(null);

    const activeDevices = useMemo(() => devices.filter((device) => device.status === "active"), [devices]);
    const todayKey = toLocalDateKey(new Date());

    const campaignTitleMap = useMemo(() => new Map(campaigns.map((item) => [item.id, item.title])), [campaigns]);
    const deviceNameMap = useMemo(() => new Map(devices.map((item) => [item.id, item.deviceName])), [devices]);

    const filteredSchedules = useMemo(() => {
        return schedules.filter((schedule) => {
            if (statusFilter !== "all" && schedule.status !== statusFilter) return false;
            if (platformFilter !== "all" && schedule.platformKey !== platformFilter) return false;
            return true;
        });
    }, [schedules, statusFilter, platformFilter]);

    const schedulesByDay = useMemo(() => {
        const map = new Map<string, PublishSchedule[]>();
        for (const item of filteredSchedules) {
            const parsed = new Date(item.scheduledAt);
            if (Number.isNaN(parsed.getTime())) continue;
            const key = toLocalDateKey(parsed);
            const bucket = map.get(key) ?? [];
            bucket.push(item);
            map.set(key, bucket);
        }
        for (const list of map.values()) {
            list.sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
        }
        return map;
    }, [filteredSchedules]);

    const gridDays = useMemo(() => (viewMode === "month" ? buildMonthGrid(anchorDate) : buildWeekGrid(anchorDate)), [viewMode, anchorDate]);

    const headerLabel = useMemo(() => {
        if (viewMode === "month") {
            return `${anchorDate.getFullYear()} 年 ${anchorDate.getMonth() + 1} 月`;
        }
        const first = gridDays[0];
        const last = gridDays[6];
        return `${first.getMonth() + 1}/${first.getDate()} - ${last.getMonth() + 1}/${last.getDate()}`;
    }, [viewMode, anchorDate, gridDays]);

    const shiftAnchor = (direction: -1 | 1) => {
        setAnchorDate((prev) => {
            if (viewMode === "month") {
                return new Date(prev.getFullYear(), prev.getMonth() + direction, 1);
            }
            return new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + direction * 7);
        });
    };

    const openDrawerForSchedule = (schedule: PublishSchedule) => {
        setActiveSchedule(schedule);
        setEditDeviceId(schedule.deviceId);
        setEditScheduledAt(toDatetimeLocalValue(schedule.scheduledAt));
    };

    const rescheduleMutation = useMutation({
        mutationFn: async (payload: { scheduleId: string; deviceId?: string; scheduledAt: string }) => {
            return updatePublishSchedule(payload.scheduleId, {
                deviceId: payload.deviceId,
                scheduledAt: payload.scheduledAt,
            });
        },
        onSuccess: (updated) => {
            message.success("已更新排期时间与目标设备");
            setActiveSchedule(updated);
            onRefreshSchedules();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "改期失败");
        },
    });

    const retryNowMutation = useMutation({
        mutationFn: async (schedule: PublishSchedule) => {
            const jobsRes = await listPublishScheduleJobs(schedule.id);
            const sortedJobs = [...jobsRes.jobs].sort((a, b) => b.attempt - a.attempt || Date.parse(b.createdAt) - Date.parse(a.createdAt));
            const latestJob = sortedJobs[0];
            if (latestJob) {
                const retried = await retryPublishJob(latestJob.id, {});
                return { kind: "retried" as const, mode: retried.mode };
            }
            // Expired before any job was created (e.g. device stayed offline past 30m grace): clone into a new immediate schedule.
            const targetDeviceId = editDeviceId && activeDevices.some((d) => d.id === editDeviceId) ? editDeviceId : activeDevices[0]?.id;
            if (!targetDeviceId) {
                throw new Error("当前没有可用的活跃设备，请先前往「设备与扩展」完成配对");
            }
            const nextTime = new Date(Date.now() + 30 * 1000).toISOString();
            await createPublishSchedule({
                campaignId: schedule.campaignId,
                draftId: schedule.draftId || undefined,
                platformKey: schedule.platformKey,
                deviceId: targetDeviceId,
                scheduledAt: nextTime,
                status: "scheduled",
                payload: parseMarketingPayload(schedule.payloadJson) ?? undefined,
            });
            return { kind: "cloned" as const, mode: "scheduled" };
        },
        onSuccess: (result) => {
            if (result.kind === "retried") {
                message.success(result.mode === "dispatched" ? "目标设备在线，已立即重新派发任务" : "目标设备暂不在线，已进入 30 分钟宽限等待窗口");
            } else {
                message.success("已按原内容重新创建排期并准备派发");
            }
            setActiveSchedule(null);
            onRefreshSchedules();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "重推失败，请检查设备状态或重新排期");
        },
    });

    const cloneRescheduleMutation = useMutation({
        mutationFn: async (schedule: PublishSchedule) => {
            const parsedDate = new Date(editScheduledAt);
            if (Number.isNaN(parsedDate.getTime())) throw new Error("请选择有效的计划发布时间");
            const targetDeviceId = editDeviceId && activeDevices.some((d) => d.id === editDeviceId) ? editDeviceId : activeDevices[0]?.id;
            if (!targetDeviceId) throw new Error("请先绑定活跃设备");
            return createPublishSchedule({
                campaignId: schedule.campaignId,
                draftId: schedule.draftId || undefined,
                platformKey: schedule.platformKey,
                deviceId: targetDeviceId,
                scheduledAt: parsedDate.toISOString(),
                status: "scheduled",
                payload: parseMarketingPayload(schedule.payloadJson) ?? undefined,
            });
        },
        onSuccess: () => {
            message.success("已重新创建定时排期");
            setActiveSchedule(null);
            onRefreshSchedules();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "重新排期失败");
        },
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => deletePublishSchedule(id),
        onSuccess: () => {
            message.success("已删除该发布排期");
            setDeleteTarget(null);
            setActiveSchedule(null);
            onRefreshSchedules();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "删除排期失败");
        },
    });

    const handleDropOnDay = (targetDay: Date) => {
        setDragOverDateKey(null);
        if (!draggingId || readOnly) return;
        const targetSchedule = schedules.find((item) => item.id === draggingId);
        setDraggingId(null);
        if (!targetSchedule || TERMINAL_STATUSES.has(targetSchedule.status)) return;

        const oldDate = new Date(targetSchedule.scheduledAt);
        const nextDate = new Date(targetDay.getFullYear(), targetDay.getMonth(), targetDay.getDate(), oldDate.getHours(), oldDate.getMinutes(), 0, 0);
        if (Math.abs(nextDate.getTime() - oldDate.getTime()) < 60_000) return;

        rescheduleMutation.mutate({
            scheduleId: targetSchedule.id,
            scheduledAt: nextDate.toISOString(),
        });
    };

    const activePayload = useMemo(() => parseMarketingPayload(activeSchedule?.payloadJson), [activeSchedule]);
    const activeIsTerminal = Boolean(activeSchedule && TERMINAL_STATUSES.has(activeSchedule.status));
    const activeCanRetry = Boolean(activeSchedule && (activeSchedule.status === "expired" || activeSchedule.status === "failed"));

    return (
        <div className="flex flex-col gap-4">
            <section className="mkt-panel">
                {/* 顶部工具栏 */}
                <div className="mkt-panel-header">
                    <div className="flex flex-wrap items-center gap-2">
                        <Segmented<CalendarViewMode>
                            value={viewMode}
                            onChange={setViewMode}
                            options={[
                                { value: "month", label: "月视图" },
                                { value: "week", label: "周视图" },
                            ]}
                        />
                        <div className="inline-flex items-center gap-1">
                            <Button size="small" icon={<ChevronLeft className="size-3.5" aria-hidden="true" />} aria-label="上一周期" onClick={() => shiftAnchor(-1)} />
                            <Button size="small" onClick={() => setAnchorDate(new Date())}>
                                今天
                            </Button>
                            <Button size="small" icon={<ChevronRight className="size-3.5" aria-hidden="true" />} aria-label="下一周期" onClick={() => shiftAnchor(1)} />
                        </div>
                        <span className="ml-1 text-[14px] font-semibold text-foreground tabular-nums">{headerLabel}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <Select size="small" className="w-[140px]" value={platformFilter} options={[{ value: "all", label: "全部平台" }, ...platforms.map((item) => ({ value: item.platformKey, label: item.name }))]} onChange={setPlatformFilter} />
                        <Select
                            size="small"
                            className="w-[140px]"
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
                        <Button size="small" icon={<RefreshCw className="size-3.5" aria-hidden="true" />} onClick={onRefreshSchedules}>
                            刷新
                        </Button>
                        {!readOnly ? (
                            <Button type="primary" size="small" icon={<CalendarPlus className="size-3.5" aria-hidden="true" />} onClick={() => onOpenCreateModal()}>
                                新建排期
                            </Button>
                        ) : null}
                    </div>
                </div>

                {/* 状态图例 */}
                <div className="flex flex-wrap items-center gap-2">
                    {LEGEND_STATUSES.map((statusKey) => (
                        <MarketingStatusPill key={statusKey} status={statusKey} />
                    ))}
                    <span className="ml-auto text-[11px] text-muted-foreground">{readOnly ? "只读模式下仅可查看" : "提示：未进入终态的排期卡片可拖拽至其他日期快速改期"}</span>
                </div>

                {/* 日历主体 */}
                {schedulesLoading ? (
                    <Skeleton active paragraph={{ rows: 8 }} />
                ) : (
                    <div>
                        <div className="mkt-calendar-weekdays">
                            {WEEKDAY_LABELS.map((label) => (
                                <div key={label} className="mkt-calendar-weekday">
                                    {label}
                                </div>
                            ))}
                        </div>
                        <div className="mkt-calendar-grid">
                            {gridDays.map((day) => {
                                const dayKey = toLocalDateKey(day);
                                const isOtherMonth = viewMode === "month" && day.getMonth() !== anchorDate.getMonth();
                                const isToday = dayKey === todayKey;
                                const isDragOver = dragOverDateKey === dayKey;
                                const items = schedulesByDay.get(dayKey) ?? [];
                                return (
                                    <div
                                        key={dayKey}
                                        className={`mkt-calendar-cell ${viewMode === "week" ? "is-week" : ""} ${isOtherMonth ? "is-other-month" : ""} ${isToday ? "is-today" : ""} ${isDragOver ? "is-drag-over" : ""}`}
                                        onDragOver={(event) => {
                                            if (readOnly || !draggingId) return;
                                            event.preventDefault();
                                            setDragOverDateKey(dayKey);
                                        }}
                                        onDragLeave={() => {
                                            if (dragOverDateKey === dayKey) setDragOverDateKey(null);
                                        }}
                                        onDrop={(event) => {
                                            event.preventDefault();
                                            handleDropOnDay(day);
                                        }}
                                    >
                                        <div className="mkt-calendar-date">
                                            <span>{day.getDate()}</span>
                                            {isToday ? <span className="text-[10px] font-medium text-primary">今天</span> : null}
                                        </div>

                                        <div className="flex flex-col gap-1.5">
                                            {items.map((schedule) => {
                                                const statusMeta = getScheduleStatusMeta(schedule.status);
                                                const platformMeta = getMarketingPlatformMeta(schedule.platformKey);
                                                const canDrag = !readOnly && !TERMINAL_STATUSES.has(schedule.status);
                                                const payload = parseMarketingPayload(schedule.payloadJson);
                                                const title = String(payload?.title || campaignTitleMap.get(schedule.campaignId) || platformMeta.label);
                                                return (
                                                    <button
                                                        key={schedule.id}
                                                        type="button"
                                                        draggable={canDrag}
                                                        className="mkt-calendar-event"
                                                        style={{
                                                            borderColor: `color-mix(in srgb, ${statusMeta.colorHex} 38%, var(--mkt-border))`,
                                                            background: `color-mix(in srgb, ${statusMeta.colorHex} 8%, var(--surface-card))`,
                                                        }}
                                                        onDragStart={() => {
                                                            if (canDrag) setDraggingId(schedule.id);
                                                        }}
                                                        onDragEnd={() => {
                                                            setDraggingId(null);
                                                            setDragOverDateKey(null);
                                                        }}
                                                        onClick={() => openDrawerForSchedule(schedule)}
                                                    >
                                                        <div className="flex items-center justify-between gap-1">
                                                            <span className="font-semibold text-foreground">{platformMeta.label}</span>
                                                            <span className="text-[10px] text-muted-foreground tabular-nums">{formatMarketingShortTime(schedule.scheduledAt)}</span>
                                                        </div>
                                                        <span className="line-clamp-1 text-foreground/85">{title}</span>
                                                        <span className="text-[10px] font-medium" style={{ color: statusMeta.colorHex }}>
                                                            {statusMeta.label}
                                                        </span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}

                {!schedulesLoading && filteredSchedules.length === 0 ? (
                    <EmptyState size="compact" title="当前筛选下暂无排期记录" description={readOnly ? "当前工作台处于只读模式。" : "可前往「内容改编」生成多平台草稿后一键加入排期，或点击右上角新建排期。"} />
                ) : null}
            </section>

            {/* 排期详情与改期侧栏 */}
            <AppDrawer open={Boolean(activeSchedule)} title="排期详情与操作" width={460} onClose={() => setActiveSchedule(null)}>
                {activeSchedule ? (
                    <div className="flex flex-col gap-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <MarketingPlatformBadge platformKey={activeSchedule.platformKey} />
                            <MarketingStatusPill status={activeSchedule.status} />
                        </div>

                        {activeSchedule.errorMessage ? (
                            <Callout tone={activeSchedule.status === "failed" ? "error" : "warning"} title="状态说明">
                                {activeSchedule.errorMessage}
                            </Callout>
                        ) : null}

                        <div className="flex flex-col gap-1 rounded-xl border border-border bg-surface-secondary p-3 text-[12px]">
                            <div className="flex justify-between gap-2">
                                <span className="text-muted-foreground">主题包</span>
                                <span className="font-medium text-foreground">{campaignTitleMap.get(activeSchedule.campaignId) || activeSchedule.campaignId}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-muted-foreground">执行设备</span>
                                <span className="font-medium text-foreground">{deviceNameMap.get(activeSchedule.deviceId) || activeSchedule.deviceId}</span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-muted-foreground">计划时间</span>
                                <span className="font-medium text-foreground tabular-nums">{formatMarketingDateTime(activeSchedule.scheduledAt)}</span>
                            </div>
                            {activeSchedule.graceExpiresAt ? (
                                <div className="flex justify-between gap-2">
                                    <span className="text-muted-foreground">离线宽限截止</span>
                                    <span className="font-medium text-status-warning tabular-nums">{formatMarketingDateTime(activeSchedule.graceExpiresAt)}</span>
                                </div>
                            ) : null}
                            {activeSchedule.publishedAt ? (
                                <div className="flex justify-between gap-2">
                                    <span className="text-muted-foreground">发布完成时间</span>
                                    <span className="font-medium text-status-success tabular-nums">{formatMarketingDateTime(activeSchedule.publishedAt)}</span>
                                </div>
                            ) : null}
                            {isValidSafeExternalUrl(activeSchedule.publishedUrl) ? (
                                <div className="mt-1 flex justify-end">
                                    <a href={activeSchedule.publishedUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                                        查看已发布作品
                                        <ExternalLink className="size-3" aria-hidden="true" />
                                    </a>
                                </div>
                            ) : null}
                        </div>

                        {activePayload ? (
                            <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-surface p-3 text-[12px]">
                                <div className="font-semibold text-foreground">{String(activePayload.title || "（无标题）")}</div>
                                <div className="whitespace-pre-wrap text-muted-foreground">{String(activePayload.content || "（无正文快照）")}</div>
                            </div>
                        ) : null}

                        <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-3">
                            <div className="text-[13px] font-semibold text-foreground">{activeIsTerminal ? "重新排期参数" : "修改排期 / 更换设备"}</div>
                            <div className="flex flex-col gap-1">
                                <label className="text-[12px] text-muted-foreground">目标执行设备</label>
                                <Select
                                    disabled={readOnly || activeDevices.length === 0 || (activeIsTerminal && !activeCanRetry)}
                                    value={editDeviceId || undefined}
                                    options={activeDevices.map((device) => ({
                                        value: device.id,
                                        label: `${device.deviceName} · ${isMarketingDeviceOnline(device) ? "在线" : "离线"}`,
                                    }))}
                                    onChange={setEditDeviceId}
                                />
                            </div>
                            <div className="flex flex-col gap-1">
                                <label className="text-[12px] text-muted-foreground">计划发布时间</label>
                                <Input type="datetime-local" disabled={readOnly || (activeIsTerminal && !activeCanRetry)} value={editScheduledAt} onChange={(event) => setEditScheduledAt(event.target.value)} />
                            </div>

                            {!readOnly ? (
                                <div className="flex flex-wrap items-center gap-2 pt-1">
                                    {!activeIsTerminal ? (
                                        <Button
                                            type="primary"
                                            size="small"
                                            icon={<Save className="size-3.5" aria-hidden="true" />}
                                            loading={rescheduleMutation.isPending}
                                            onClick={() => {
                                                const parsed = new Date(editScheduledAt);
                                                if (Number.isNaN(parsed.getTime())) {
                                                    message.warning("请输入有效的计划发布时间");
                                                    return;
                                                }
                                                rescheduleMutation.mutate({
                                                    scheduleId: activeSchedule.id,
                                                    deviceId: editDeviceId || undefined,
                                                    scheduledAt: parsed.toISOString(),
                                                });
                                            }}
                                        >
                                            保存改期
                                        </Button>
                                    ) : null}

                                    {activeCanRetry ? (
                                        <>
                                            <Button type="primary" size="small" icon={<RotateCcw className="size-3.5" aria-hidden="true" />} loading={retryNowMutation.isPending} onClick={() => retryNowMutation.mutate(activeSchedule)}>
                                                立即重推
                                            </Button>
                                            <Button size="small" icon={<CalendarPlus className="size-3.5" aria-hidden="true" />} loading={cloneRescheduleMutation.isPending} onClick={() => cloneRescheduleMutation.mutate(activeSchedule)}>
                                                按新时间重新排期
                                            </Button>
                                        </>
                                    ) : null}
                                </div>
                            ) : null}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                            <Button
                                size="small"
                                icon={<History className="size-3.5" aria-hidden="true" />}
                                onClick={() => {
                                    const id = activeSchedule.id;
                                    setActiveSchedule(null);
                                    onInspectHistory(id);
                                }}
                            >
                                查看执行日志
                            </Button>

                            {!readOnly ? (
                                <Button size="small" danger icon={<Trash2 className="size-3.5" aria-hidden="true" />} onClick={() => setDeleteTarget(activeSchedule)}>
                                    删除排期
                                </Button>
                            ) : null}
                        </div>
                    </div>
                ) : null}
            </AppDrawer>

            {/* 删除确认弹窗 */}
            <AppModal
                open={Boolean(deleteTarget)}
                title="确认删除排期"
                okText="确认删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                confirmLoading={deleteMutation.isPending}
                onCancel={() => setDeleteTarget(null)}
                onOk={() => {
                    if (deleteTarget) deleteMutation.mutate(deleteTarget.id);
                }}
            >
                <p className="py-2 text-[13px] text-muted-foreground">确定要删除该条发布排期吗？删除后不会再派发执行。</p>
            </AppModal>
        </div>
    );
}
