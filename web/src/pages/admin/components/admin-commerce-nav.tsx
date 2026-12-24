import { AudioLines, BookOpen, Bot, Clapperboard, Database, Flame, LayoutDashboard, ListTodo, Megaphone, PersonStanding, ToggleLeft, Workflow } from "lucide-react";

import type { AdminNavigationGroup } from "./admin-shell";

/**
 * 电商工作台、电商视频 Agent 与营销发布工作台三个后台导航分组（共 3 组 13 项）。
 * 所有条目包含完整中文 keywords，供 AdminGlobalSearch 检索。
 */
export const ADMIN_COMMERCE_NAV_GROUPS: AdminNavigationGroup[] = [
    {
        key: "ecommerce-workbench",
        label: "电商工作台",
        items: [
            { path: "/admin/ecommerce/agent", keywords: "电商 Agent 模型 配置 提示词 对话", label: "电商 Agent 配置", shortLabel: "配置", icon: <Bot className="size-4" /> },
            { path: "/admin/ecommerce/workflows", keywords: "电商 工作流 画布 模板 节点 编排 workflow", label: "电商工作流", shortLabel: "流程", icon: <Workflow className="size-4" /> },
            { path: "/admin/ecommerce/library", keywords: "电商 知识 技能 品类 视觉 知识库 skills categories", label: "知识与技能", shortLabel: "知识", icon: <Database className="size-4" /> },
            { path: "/admin/ecommerce/douyin", keywords: "电商 抖音 爆款 视频 热点 采集 榜单 douyin", label: "抖音爆款中心", shortLabel: "抖音", icon: <Flame className="size-4" /> },
            { path: "/admin/pose-library", keywords: "姿势 动作 服装 模特 穿搭 pose", label: "姿势与服装库", shortLabel: "姿势", icon: <PersonStanding className="size-4" /> },
            { path: "/admin/ecommerce/features", keywords: "电商 功能 开关 开放 权限 features", label: "电商开关", shortLabel: "开关", icon: <ToggleLeft className="size-4" /> },
        ],
    },
    {
        key: "video-agent",
        label: "电商视频 Agent",
        items: [
            { path: "/admin/video-agent/overview", keywords: "电商 视频 Agent 总览 复刻 统计 overview", label: "视频总览", shortLabel: "总览", icon: <LayoutDashboard className="size-4" /> },
            { path: "/admin/video-agent/features", keywords: "电商 视频 Agent 功能 开关 复刻 成片 权限 features", label: "视频开关", shortLabel: "开关", icon: <ToggleLeft className="size-4" /> },
            { path: "/admin/video-agent/analysis-voice", keywords: "电商 视频 分析 拆解 音色 配音 语音 TTS 复刻 analysis voice", label: "分析与配音", shortLabel: "配音", icon: <AudioLines className="size-4" /> },
            { path: "/admin/video-agent/video-models", keywords: "电商 视频 模型 复刻 生成 路由 渠道 models", label: "视频模型", shortLabel: "视频", icon: <Clapperboard className="size-4" /> },
            { path: "/admin/video-agent/knowledge", keywords: "电商 视频 知识库 剧本 脚本 分镜 爆款 复刻 knowledge", label: "视频知识库", shortLabel: "知识库", icon: <BookOpen className="size-4" /> },
            { path: "/admin/video-agent/tasks", keywords: "电商 视频 任务 队列 复刻 诊断 排查 tasks", label: "视频任务", shortLabel: "任务", icon: <ListTodo className="size-4" /> },
        ],
    },
    {
        key: "marketing-workbench",
        label: "营销发布工作台",
        items: [{ path: "/admin/marketing-workbench", keywords: "营销 发布 工作台 多平台 投放 社媒 矩阵 抖音 小红书 marketing", label: "营销发布工作台", shortLabel: "营销", icon: <Megaphone className="size-4" /> }],
    },
];
