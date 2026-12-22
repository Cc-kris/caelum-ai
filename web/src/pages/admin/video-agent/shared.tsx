import type { AdminStatusTone } from "@/pages/admin/components/admin-ui";
import type { AdminVideoAgentSection } from "@/services/api/admin-video-agent";

export const VIDEO_AGENT_SECTION_META: Record<AdminVideoAgentSection, { label: string; shortLabel: string; title: string; description: string }> = {
    overview: {
        label: "视频总览",
        shortLabel: "总览",
        title: "电商视频 Agent 总览",
        description: "查看视频复刻与分析队列实时统计、6 项核心依赖工具链健康探针与账单核对指引。",
    },
    features: {
        label: "功能开关",
        shortLabel: "开关",
        title: "视频 Agent 功能开关",
        description: "管理电商视频相关功能入口、导出布局与参考视频规格限制，并展示外部工具链就绪状态。",
    },
    "analysis-voice": {
        label: "分析与配音",
        shortLabel: "配音",
        title: "分析与配音配置",
        description: "维护参考视频分析系统提示词、单次分析费用与默认音色 ID，并提供模型渠道配置入口。",
    },
    "video-models": {
        label: "视频模型",
        shortLabel: "视频",
        title: "复刻视频模型白名单",
        description: "勾选开放给爆款复刻的逻辑视频模型白名单、默认推荐模型及单次复刻分段兜底限额。",
    },
    knowledge: {
        label: "视频知识库",
        shortLabel: "知库",
        title: "视频知识库与技能管理",
        description: "管理 10 张视频模型知识卡覆盖文案，以及查看内置复刻技能与 33 项带货剧本技能目录。",
    },
    tasks: {
        label: "视频任务",
        shortLabel: "任务",
        title: "全站视频任务与账单核对",
        description: "检索全站复刻运行与参考视频分析任务，支持强制终止卡死任务及处理 uncertain 计费订单。",
    },
};

export const VIDEO_AGENT_QUERY_KEYS = {
    overview: ["admin-video-agent", "overview"] as const,
    settings: ["admin-video-agent", "settings"] as const,
    knowledge: ["admin-video-agent", "knowledge"] as const,
    scriptCatalog: ["admin-video-agent", "script-catalog"] as const,
    tasks: ["admin-video-agent", "tasks"] as const,
    billingOrders: ["admin-video-agent", "billing-orders"] as const,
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
