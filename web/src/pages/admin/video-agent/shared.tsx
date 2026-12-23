import type { AdminStatusTone } from "@/pages/admin/components/admin-ui";
import type { AdminVideoAgentSection, VideoAgentTaskKind, VideoKnowledgeKind } from "@/services/api/admin-video-agent";

export const VIDEO_AGENT_SECTION_META: Record<AdminVideoAgentSection, { label: string; shortLabel: string; title: string; description: string }> = {
    overview: {
        label: "视频总览",
        shortLabel: "总览",
        title: "电商视频 Agent 总览",
        description: "查看今日与近 7 日复刻分析、复刻运行与抖音成片统计，以及 6 项核心依赖工具链健康探针。",
    },
    features: {
        label: "功能开关",
        shortLabel: "开关",
        title: "视频 Agent 功能开关",
        description: "管理 4 项视频模块入口开关、5 项复刻细粒度持久控制项、单用户并发上限与导出规格限额。",
    },
    "analysis-voice": {
        label: "分析与配音",
        shortLabel: "配音",
        title: "分析与配音配置",
        description: "绑定多模态分析、带货剧本、TTS 与声音克隆模型，并维护分析系统提示词、分析费用与默认音色 ID。",
    },
    "video-models": {
        label: "视频模型",
        shortLabel: "视频",
        title: "复刻视频模型白名单",
        description: "从真实 video 逻辑模型中勾选白名单、设置推荐模型、配置推荐标签与单段兜底限额。",
    },
    knowledge: {
        label: "视频知识库",
        shortLabel: "知库",
        title: "视频知识库与技能管理",
        description: "统一启停、编辑覆盖与还原 10 张视频模型知识卡、9 项复刻技能与 33 项带货剧本技能。",
    },
    tasks: {
        label: "视频任务",
        shortLabel: "任务",
        title: "全站视频任务与账单核对",
        description: "服务端筛选复刻运行、参考分析与抖音成片任务，查看分段事件与账单明细并执行精确终止与核对。",
    },
};

export const VIDEO_AGENT_QUERY_KEYS = {
    overview: ["admin-video-agent", "overview"] as const,
    settings: ["admin-video-agent", "settings"] as const,
    knowledgeAll: ["admin-video-agent", "knowledge"] as const,
    knowledge: (kind: VideoKnowledgeKind) => ["admin-video-agent", "knowledge", kind] as const,
    tasks: ["admin-video-agent", "tasks"] as const,
    taskDetail: (kind: VideoAgentTaskKind, id: string) => ["admin-video-agent", "task-detail", kind, id] as const,
    billingOrders: ["admin-video-agent", "billing-orders"] as const,
    logicalModels: ["admin-logical-models"] as const,
    channelModelsAll: ["admin-channel-models-all"] as const,
};

export const TASK_STATUS_META: Record<string, { label: string; tone: AdminStatusTone }> = {
    draft: { label: "草稿", tone: "neutral" },
    pending: { label: "待调度", tone: "info" },
    queued: { label: "排队中", tone: "info" },
    running: { label: "执行中", tone: "info" },
    succeeded: { label: "成功", tone: "success" },
    completed: { label: "已完成", tone: "success" },
    failed: { label: "失败", tone: "error" },
    canceled: { label: "已取消", tone: "neutral" },
};

export const BILLING_ORDER_STATUS_META: Record<string, { label: string; tone: AdminStatusTone }> = {
    reserved: { label: "已预授权", tone: "info" },
    running: { label: "进行中", tone: "info" },
    settled: { label: "已结算", tone: "success" },
    refunded: { label: "已退款", tone: "neutral" },
    uncertain: { label: "待人工核对", tone: "warning" },
};

export const TASK_KIND_LABEL: Record<VideoAgentTaskKind, string> = {
    run: "复刻运行",
    analysis: "参考分析",
    clip: "抖音成片",
};

export function getTaskStatusMeta(status?: string): { label: string; tone: AdminStatusTone } {
    const key = (status || "").trim().toLowerCase();
    return TASK_STATUS_META[key] ?? { label: status || "未知", tone: "neutral" };
}

export function getBillingStatusMeta(status?: string): { label: string; tone: AdminStatusTone } {
    const key = (status || "").trim().toLowerCase();
    return BILLING_ORDER_STATUS_META[key] ?? { label: status || "未知", tone: "neutral" };
}

export function formatVideoAgentDateTime(value?: string | null): string {
    if (!value) return "—";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    const yyyy = parsed.getFullYear();
    const mm = String(parsed.getMonth() + 1).padStart(2, "0");
    const dd = String(parsed.getDate()).padStart(2, "0");
    const hh = String(parsed.getHours()).padStart(2, "0");
    const min = String(parsed.getMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export function formatVideoAgentJson(raw?: string | null): string {
    if (!raw || !raw.trim()) return "—";
    try {
        return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
        return raw;
    }
}

export function getErrorMessage(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message.trim()) return error.message;
    return fallback;
}
