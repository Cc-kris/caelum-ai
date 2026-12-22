import { useMutation } from "@tanstack/react-query";
import { App, Button, Input, Select } from "antd";
import { CalendarClock, MonitorSmartphone } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { Callout } from "@/components/ui/product/callout";
import { getMarketingPlatformMeta } from "@/lib/marketing-navigation";
import { createPublishSchedule, isMarketingDeviceOnline, parseMarketingDraftTags, type MarketingCampaignDetail, type MarketingDevice, type MarketingPlatformConfig, type PublishSchedule } from "@/services/api/marketing";

export interface ScheduleCreateModalProps {
    open: boolean;
    campaigns: MarketingCampaignDetail[];
    platforms: MarketingPlatformConfig[];
    devices: MarketingDevice[];
    initialCampaignId?: string;
    initialPlatformKey?: string;
    initialScheduledAt?: Date;
    initialPayload?: Record<string, unknown>;
    readOnly?: boolean;
    onClose: () => void;
    onGoToDevices: () => void;
    onCreated: (schedule: PublishSchedule) => void;
}

function toDatetimeLocalValue(date: Date): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultFutureDate(): Date {
    const next = new Date(Date.now() + 60 * 60 * 1000);
    next.setMinutes(Math.ceil(next.getMinutes() / 15) * 15, 0, 0);
    return next;
}

export function ScheduleCreateModal({ open, campaigns, platforms, devices, initialCampaignId, initialPlatformKey, initialScheduledAt, initialPayload, readOnly = false, onClose, onGoToDevices, onCreated }: ScheduleCreateModalProps) {
    const { message } = App.useApp();
    const activeDevices = useMemo(() => devices.filter((device) => device.status === "active"), [devices]);
    const hasActiveDevice = activeDevices.length > 0;

    const [campaignId, setCampaignId] = useState("");
    const [platformKey, setPlatformKey] = useState("");
    const [deviceId, setDeviceId] = useState("");
    const [scheduledAtInput, setScheduledAtInput] = useState(() => toDatetimeLocalValue(defaultFutureDate()));

    useEffect(() => {
        if (!open) return;
        setCampaignId(initialCampaignId || campaigns[0]?.id || "");
        setPlatformKey(initialPlatformKey || platforms[0]?.platformKey || "");
        const preferredOnline = activeDevices.find((device) => isMarketingDeviceOnline(device));
        setDeviceId(preferredOnline?.id || activeDevices[0]?.id || "");
        setScheduledAtInput(toDatetimeLocalValue(initialScheduledAt ?? defaultFutureDate()));
    }, [open, initialCampaignId, initialPlatformKey, initialScheduledAt, campaigns, platforms, activeDevices]);

    const selectedCampaign = useMemo(() => campaigns.find((item) => item.id === campaignId) ?? null, [campaigns, campaignId]);
    const selectedDraft = useMemo(() => selectedCampaign?.drafts.find((draft) => draft.platformKey === platformKey) ?? null, [selectedCampaign, platformKey]);

    const createMutation = useMutation({
        mutationFn: async () => {
            if (!campaignId) throw new Error("请选择要排期的营销主题包");
            if (!platformKey) throw new Error("请选择目标发布平台");
            if (!deviceId) throw new Error("请先绑定并选择目标发布设备");
            const parsedDate = new Date(scheduledAtInput);
            if (Number.isNaN(parsedDate.getTime())) throw new Error("请输入有效的计划发布时间");

            const payload =
                initialPayload ??
                (selectedDraft
                    ? {
                          campaignId,
                          draftId: selectedDraft.id,
                          draftVersion: selectedDraft.version,
                          platformKey,
                          title: selectedDraft.title || selectedCampaign?.title || "",
                          content: selectedDraft.content || "",
                          tags: parseMarketingDraftTags(selectedDraft.tagsJson),
                          coverResourceId: selectedDraft.coverResourceId || "",
                      }
                    : {
                          campaignId,
                          platformKey,
                          title: selectedCampaign?.title || "",
                          content: selectedCampaign?.productSummary || "",
                          tags: [],
                      });

            return createPublishSchedule({
                campaignId,
                draftId: selectedDraft?.id || undefined,
                platformKey,
                deviceId,
                scheduledAt: parsedDate.toISOString(),
                status: "scheduled",
                payload,
            });
        },
        onSuccess: (schedule) => {
            message.success("已加入定时发布排期");
            onCreated(schedule);
            onClose();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "创建排期失败");
        },
    });

    const selectedDeviceOnline = useMemo(() => {
        const dev = activeDevices.find((item) => item.id === deviceId);
        return dev ? isMarketingDeviceOnline(dev) : false;
    }, [activeDevices, deviceId]);

    return (
        <AppModal open={open} flush width={520} footer={null} onCancel={onClose}>
            <div className="flex flex-col">
                <div className="flex items-center gap-2 border-b border-border px-5 py-4">
                    <CalendarClock className="size-4 text-primary" aria-hidden="true" />
                    <h3 className="m-0 text-[15px] font-semibold text-foreground">新建发布排期</h3>
                </div>

                <div className="flex flex-col gap-4 px-5 py-4">
                    {!hasActiveDevice ? (
                        <Callout
                            tone="warning"
                            title="尚未绑定任何活跃设备"
                            action={
                                <Button
                                    size="small"
                                    type="primary"
                                    icon={<MonitorSmartphone className="size-3.5" aria-hidden="true" />}
                                    onClick={() => {
                                        onClose();
                                        onGoToDevices();
                                    }}
                                >
                                    前往设备与扩展
                                </Button>
                            }
                        >
                            创建定时排期必须绑定一台已配对的 Caelum 浏览器扩展设备，请先完成下载与配对。
                        </Callout>
                    ) : null}

                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-muted-foreground">营销主题包</label>
                        <Select
                            value={campaignId || undefined}
                            placeholder="选择主题包"
                            disabled={readOnly || campaigns.length === 0}
                            options={campaigns.map((item) => ({
                                value: item.id,
                                label: item.title,
                            }))}
                            onChange={setCampaignId}
                        />
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-muted-foreground">目标发布平台</label>
                        <Select
                            value={platformKey || undefined}
                            placeholder="选择平台"
                            disabled={readOnly || platforms.length === 0}
                            options={platforms.map((item) => {
                                const meta = getMarketingPlatformMeta(item.platformKey);
                                const hasDraft = Boolean(selectedCampaign?.drafts.some((d) => d.platformKey === item.platformKey));
                                return {
                                    value: item.platformKey,
                                    label: `${item.name || meta.label}${hasDraft ? "（已准备草稿）" : ""}`,
                                };
                            })}
                            onChange={setPlatformKey}
                        />
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-muted-foreground">绑定执行设备</label>
                        <Select
                            value={deviceId || undefined}
                            placeholder={hasActiveDevice ? "选择目标设备" : "暂无可用设备"}
                            disabled={readOnly || !hasActiveDevice}
                            options={activeDevices.map((device) => ({
                                value: device.id,
                                label: `${device.deviceName} · ${isMarketingDeviceOnline(device) ? "在线" : "离线（30 分钟宽限等待）"}`,
                            }))}
                            onChange={setDeviceId}
                        />
                        {hasActiveDevice && deviceId && !selectedDeviceOnline ? <span className="text-[11px] text-status-warning">当前设备暂未检测到近期心跳。到点时若仍离线，排期将进入 30 分钟宽限等待窗口，超时自动过期防止积压误发。</span> : null}
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <label className="text-[12px] font-medium text-muted-foreground">计划发布时间</label>
                        <Input type="datetime-local" disabled={readOnly} value={scheduledAtInput} onChange={(event) => setScheduledAtInput(event.target.value)} />
                    </div>
                </div>

                <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
                    <Button onClick={onClose}>取消</Button>
                    <Button type="primary" loading={createMutation.isPending} disabled={readOnly || !hasActiveDevice || !campaignId || !platformKey || !deviceId || !scheduledAtInput} onClick={() => createMutation.mutate()}>
                        确认加入排期
                    </Button>
                </div>
            </div>
        </AppModal>
    );
}
