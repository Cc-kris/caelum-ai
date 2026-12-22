import type { NavigateFunction } from "react-router";

import { workspacePath } from "@/lib/workspace-routes";

export const MARKETING_TABS = ["campaigns", "calendar", "devices", "history"] as const;
export type MarketingTab = (typeof MARKETING_TABS)[number];

export const MARKETING_MAX_IMAGES = 9;
export const MARKETING_MAX_VIDEOS = 1;

export interface MarketingQuickPublishContext {
    source?: string;
    title?: string;
    summary?: string;
    kind?: "image" | "video";
    resourceIds?: string[];
    scheduledDate?: string;
}

export interface IncomingMarketingMedia {
    resourceIds: string[];
    kind: "image" | "video";
    title: string;
    summary: string;
    source: string;
    scheduledDate?: string;
    truncatedCount: number;
}

export interface MarketingPlatformMeta {
    key: string;
    label: string;
    shortLabel: string;
    accentColor: string;
    publishUrl: string;
}

export const MARKETING_PLATFORM_META: Record<string, MarketingPlatformMeta> = {
    douyin: {
        key: "douyin",
        label: "抖音",
        shortLabel: "抖",
        accentColor: "#fe2c55",
        publishUrl: "https://creator.douyin.com/creator-micro/content/upload",
    },
    xiaohongshu: {
        key: "xiaohongshu",
        label: "小红书",
        shortLabel: "红",
        accentColor: "#ff2442",
        publishUrl: "https://creator.xiaohongshu.com/publish/publish",
    },
    kuaishou: {
        key: "kuaishou",
        label: "快手",
        shortLabel: "快",
        accentColor: "#ff6600",
        publishUrl: "https://cp.kuaishou.com/article/publish/video",
    },
    wechat_channels: {
        key: "wechat_channels",
        label: "微信视频号",
        shortLabel: "视",
        accentColor: "#07c160",
        publishUrl: "https://channels.weixin.qq.com/platform/post/create",
    },
    bilibili: {
        key: "bilibili",
        label: "哔哩哔哩",
        shortLabel: "B",
        accentColor: "#00aeec",
        publishUrl: "https://member.bilibili.com/platform/upload/video/frame",
    },
    weibo: {
        key: "weibo",
        label: "微博",
        shortLabel: "微",
        accentColor: "#e6162d",
        publishUrl: "https://weibo.com/",
    },
    zhihu: {
        key: "zhihu",
        label: "知乎",
        shortLabel: "知",
        accentColor: "#0066ff",
        publishUrl: "https://zhuanlan.zhihu.com/write",
    },
    toutiao: {
        key: "toutiao",
        label: "今日头条",
        shortLabel: "头",
        accentColor: "#f85959",
        publishUrl: "https://mp.toutiao.com/profile_v4/graphic/publish",
    },
    wechat_mp: {
        key: "wechat_mp",
        label: "微信公众号",
        shortLabel: "公",
        accentColor: "#07c160",
        publishUrl: "https://mp.weixin.qq.com/",
    },
};

export function getMarketingPlatformMeta(platformKey: string): MarketingPlatformMeta {
    const normalized = (platformKey || "").trim().toLowerCase();
    return (
        MARKETING_PLATFORM_META[normalized] ?? {
            key: normalized,
            label: platformKey || "未知平台",
            shortLabel: (platformKey || "?").slice(0, 1).toUpperCase(),
            accentColor: "#64748b",
            publishUrl: "",
        }
    );
}

export type MarketingStatusTone = "neutral" | "info" | "success" | "warning" | "error";

export interface MarketingScheduleStatusMeta {
    key: string;
    label: string;
    tone: MarketingStatusTone;
    colorHex: string;
    description: string;
}

export const MARKETING_SCHEDULE_STATUS_META: Record<string, MarketingScheduleStatusMeta> = {
    draft: {
        key: "draft",
        label: "草稿",
        tone: "neutral",
        colorHex: "#64748b",
        description: "尚未进入定时派发队列",
    },
    scheduled: {
        key: "scheduled",
        label: "已排期",
        tone: "info",
        colorHex: "#3b82f6",
        description: "到达计划时间后将自动派发给目标设备",
    },
    waiting_device: {
        key: "waiting_device",
        label: "等待设备",
        tone: "warning",
        colorHex: "#d97706",
        description: "目标设备离线，处于 30 分钟宽限等待窗口",
    },
    dispatched: {
        key: "dispatched",
        label: "已派发",
        tone: "info",
        colorHex: "#0ea5e9",
        description: "任务已下发至设备队列，等待扩展认领执行",
    },
    awaiting_user_confirm: {
        key: "awaiting_user_confirm",
        label: "待人工确认",
        tone: "warning",
        colorHex: "#8b5cf6",
        description: "扩展已完成内容回填，请在平台页面核对并确认发布",
    },
    published: {
        key: "published",
        label: "已发布",
        tone: "success",
        colorHex: "#16a34a",
        description: "平台已确认发布成功",
    },
    expired: {
        key: "expired",
        label: "已过期",
        tone: "neutral",
        colorHex: "#71717a",
        description: "超过离线宽限期或人工确认时限，已停止自动发布",
    },
    failed: {
        key: "failed",
        label: "失败",
        tone: "error",
        colorHex: "#dc2626",
        description: "执行过程中出错，可查看日志后重试或重新排期",
    },
    canceled: {
        key: "canceled",
        label: "已取消",
        tone: "neutral",
        colorHex: "#94a3b8",
        description: "用户已取消该排期",
    },
};

export function getScheduleStatusMeta(status: string): MarketingScheduleStatusMeta {
    return (
        MARKETING_SCHEDULE_STATUS_META[(status || "").toLowerCase()] ?? {
            key: status,
            label: status || "未知状态",
            tone: "neutral",
            colorHex: "#64748b",
            description: "",
        }
    );
}

export const MARKETING_JOB_STATUS_META: Record<string, { label: string; tone: MarketingStatusTone }> = {
    pending: { label: "待认领", tone: "info" },
    claimed: { label: "已认领", tone: "info" },
    publishing: { label: "回填/发布中", tone: "info" },
    awaiting_user_confirm: { label: "待人工确认", tone: "warning" },
    published: { label: "已发布", tone: "success" },
    failed: { label: "失败", tone: "error" },
    expired: { label: "已过期", tone: "neutral" },
    canceled: { label: "已取消", tone: "neutral" },
};

export function getJobStatusMeta(status: string): { label: string; tone: MarketingStatusTone } {
    return MARKETING_JOB_STATUS_META[(status || "").toLowerCase()] ?? { label: status || "未知", tone: "neutral" };
}

export function normalizeMarketingTab(raw?: string): MarketingTab {
    const cleaned = (raw || "").trim().toLowerCase();
    if (cleaned === "calendar" || cleaned === "schedule") return "calendar";
    if (cleaned === "devices" || cleaned === "device" || cleaned === "extension") return "devices";
    if (cleaned === "history" || cleaned === "logs" || cleaned === "jobs") return "history";
    return "campaigns";
}

export function buildMarketingUrl(options: { tab?: MarketingTab; resourceIds?: string[]; kind?: "image" | "video"; title?: string; summary?: string; source?: string; scheduledDate?: string; scheduleId?: string; teamId?: string } = {}) {
    const tab = options.tab ?? "campaigns";
    const uniqueIds = Array.from(new Set((options.resourceIds ?? []).map((id) => id.trim()).filter(Boolean)));
    const search = new URLSearchParams();
    if (uniqueIds.length > 0) search.set("resourceIds", uniqueIds.join(","));
    if (options.kind) search.set("kind", options.kind);
    if (options.title?.trim()) search.set("title", options.title.trim());
    if (options.summary?.trim()) search.set("summary", options.summary.trim());
    if (options.source?.trim()) search.set("source", options.source.trim());
    if (options.scheduledDate?.trim()) search.set("date", options.scheduledDate.trim());
    if (options.scheduleId?.trim()) search.set("scheduleId", options.scheduleId.trim());
    const base = workspacePath(`/marketing/${tab}`, options.teamId);
    const qs = search.toString();
    return qs ? `${base}?${qs}` : base;
}

export function openMarketingPublish(navigate: NavigateFunction, resourceIds: string[], context?: MarketingQuickPublishContext) {
    const url = buildMarketingUrl({
        tab: "campaigns",
        resourceIds,
        kind: context?.kind,
        title: context?.title,
        summary: context?.summary,
        source: context?.source,
        scheduledDate: context?.scheduledDate,
    });
    navigate(url, context ? { state: { marketingContext: context } } : undefined);
}

function splitIdList(raw: string | null): string[] {
    if (!raw) return [];
    return raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
}

export function parseIncomingMarketingMedia(searchParams: URLSearchParams, locationState: unknown): IncomingMarketingMedia | null {
    const stateRecord = locationState && typeof locationState === "object" ? (locationState as { marketingContext?: MarketingQuickPublishContext }) : undefined;
    const ctx = stateRecord?.marketingContext;

    const queryIds = [...splitIdList(searchParams.get("resourceIds")), ...splitIdList(searchParams.get("resources")), ...splitIdList(searchParams.get("assets")), ...splitIdList(searchParams.get("media"))];
    const stateIds = Array.isArray(ctx?.resourceIds) ? ctx.resourceIds.map((id) => String(id).trim()).filter(Boolean) : [];
    const combined = Array.from(new Set([...queryIds, ...stateIds]));
    if (combined.length === 0) return null;

    const rawKind = (searchParams.get("kind") || ctx?.kind || "image").toLowerCase();
    const kind: "image" | "video" = rawKind === "video" ? "video" : "image";
    const limit = kind === "video" ? MARKETING_MAX_VIDEOS : MARKETING_MAX_IMAGES;
    const resourceIds = combined.slice(0, limit);
    const truncatedCount = Math.max(0, combined.length - resourceIds.length);

    return {
        resourceIds,
        kind,
        title: (searchParams.get("title") || ctx?.title || "").trim(),
        summary: (searchParams.get("summary") || ctx?.summary || "").trim(),
        source: (searchParams.get("source") || ctx?.source || "").trim(),
        scheduledDate: (searchParams.get("date") || ctx?.scheduledDate || "").trim() || undefined,
        truncatedCount,
    };
}
