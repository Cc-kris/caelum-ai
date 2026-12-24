import { useQuery } from "@tanstack/react-query";
import { Button, Tag } from "antd";
import { Activity, ArrowUpRight, AudioLines, BarChart3, BookOpen, CheckCircle2, Clapperboard, Info, ListTodo, ShieldAlert, ToggleLeft } from "lucide-react";
import { useNavigate } from "react-router";

import { AdminStatTile, AdminStatusBadge, SettingsSectionCard } from "@/pages/admin/components/admin-ui";
import { AdminTooltip, Callout } from "@/pages/admin/ui/controls";
import { ADMIN_BILLING_RESOLVE_ROUTE, VIDEO_AGENT_ENV_PROBES, getAdminVideoAgentOverview, normalizeVideoAgentStatusCounts, type AdminVideoAgentSection, type VideoAgentPeriodStats, type VideoAgentStatusCounts } from "@/services/api/admin-video-agent";

import { VIDEO_AGENT_QUERY_KEYS, formatVideoAgentDateTime, getErrorMessage } from "./shared";

const QUICK_LINKS: Array<{ section: AdminVideoAgentSection; title: string; description: string; icon: typeof ToggleLeft }> = [
    { section: "features", title: "功能开关", description: "切换模块入口、5 项细粒度子开关与并发限额", icon: ToggleLeft },
    { section: "analysis-voice", title: "分析与配音", description: "绑定分析/剧本/TTS/克隆模型与默认音色", icon: AudioLines },
    { section: "video-models", title: "视频模型", description: "配置 video 逻辑模型白名单与单段限额", icon: Clapperboard },
    { section: "knowledge", title: "视频知识库", description: "启停与覆盖模型知识卡、复刻及带货技能", icon: BookOpen },
    { section: "tasks", title: "视频任务", description: "筛选复刻/分析/成片任务与核对异常账单", icon: ListTodo },
];

const PERIOD_ROWS: Array<{ key: keyof VideoAgentPeriodStats; label: string }> = [
    { key: "analyses", label: "复刻分析" },
    { key: "runs", label: "复刻运行" },
    { key: "clips", label: "抖音成片" },
];

function PeriodStatsCard({ title, subtitle, stats, loading }: { title: string; subtitle: string; stats?: VideoAgentPeriodStats; loading: boolean }) {
    const renderCounts = (raw?: Partial<VideoAgentStatusCounts>) => {
        const c = normalizeVideoAgentStatusCounts(raw);
        return (
            <>
                <td className="py-2 pr-3 text-right font-semibold text-[var(--admin-text-primary)] tabular-nums">{loading ? "—" : c.total}</td>
                <td className="py-2 pr-3 text-right text-[var(--admin-status-success)] tabular-nums">{loading ? "—" : c.succeeded}</td>
                <td className="py-2 pr-3 text-right text-[var(--admin-status-error)] tabular-nums">{loading ? "—" : c.failed}</td>
                <td className="py-2 pr-3 text-right text-[var(--admin-text-muted)] tabular-nums">{loading ? "—" : c.canceled}</td>
                <td className="py-2 text-right text-[var(--admin-text-secondary)] tabular-nums">{loading ? "—" : c.running}</td>
            </>
        );
    };

    return (
        <div className="flex flex-col gap-2 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3.5">
            <div className="flex items-baseline justify-between gap-2">
                <div className="text-[13px] font-semibold text-[var(--admin-text-primary)]">{title}</div>
                <span className="text-[var(--fs-caption)] text-[var(--admin-text-muted)]">{subtitle}</span>
            </div>
            <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[12px]">
                    <thead>
                        <tr className="border-b border-[var(--admin-divider)] text-[var(--admin-text-muted)]">
                            <th className="py-1.5 pr-3 text-left font-medium">任务类型</th>
                            <th className="py-1.5 pr-3 text-right font-medium">提交</th>
                            <th className="py-1.5 pr-3 text-right font-medium">成功</th>
                            <th className="py-1.5 pr-3 text-right font-medium">失败</th>
                            <th className="py-1.5 pr-3 text-right font-medium">取消</th>
                            <th className="py-1.5 text-right font-medium">进行中</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--admin-divider)]">
                        {PERIOD_ROWS.map((row) => (
                            <tr key={row.key}>
                                <td className="py-2 pr-3 font-medium text-[var(--admin-text-primary)]">{row.label}</td>
                                {renderCounts(stats?.[row.key])}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}

export function OverviewSection() {
    const navigate = useNavigate();
    const overviewQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.overview,
        queryFn: ({ signal }) => getAdminVideoAgentOverview(signal),
    });

    const overview = overviewQuery.data;
    const env = overview?.envHealth;
    const counts = overview?.counts;
    const readyCount = env ? VIDEO_AGENT_ENV_PROBES.filter((probe) => Boolean(env[probe.key])).length : 0;
    const missingCount = env ? VIDEO_AGENT_ENV_PROBES.length - readyCount : 0;

    return (
        <div className="flex flex-col gap-4">
            {overviewQuery.isError ? (
                <Callout tone="error" title="读取视频 Agent 总览失败">
                    {getErrorMessage(overviewQuery.error, "请确认当前账号具备管理员权限后重试。")}
                </Callout>
            ) : null}

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
                <AdminStatTile label="复刻项目总数" value={overviewQuery.isLoading ? "—" : (counts?.projects ?? 0)} detail="累计创建项目" />
                <AdminStatTile label="复刻运行总数" value={overviewQuery.isLoading ? "—" : (counts?.runs ?? 0)} detail={`进行中 ${counts?.activeRuns ?? 0}`} />
                <AdminStatTile label="参考分析总数" value={overviewQuery.isLoading ? "—" : (counts?.analyses ?? 0)} detail={`进行中 ${counts?.activeAnalyses ?? 0}`} />
                <AdminStatTile label="活跃分段" value={overviewQuery.isLoading ? "—" : (counts?.pendingSegments ?? 0) + (counts?.runningSegments ?? 0)} detail={`排队 ${counts?.pendingSegments ?? 0} · 执行 ${counts?.runningSegments ?? 0}`} />
                <AdminStatTile label="已注册音色" value={overviewQuery.isLoading ? "—" : (counts?.voices ?? 0)} detail="用户克隆/自建音色" />
                <AdminStatTile label="模型知识卡" value={overviewQuery.isLoading ? "—" : (overview?.knowledgeCount ?? 0)} detail="内置视频模型指南" />
            </div>

            <SettingsSectionCard layout="stacked" icon={<BarChart3 className="size-4" aria-hidden="true" />} title="周期任务统计" description="按 UTC 今日与近 7 日窗口汇总复刻分析、复刻运行与抖音成片的提交、成功、失败、取消及进行中数量。">
                <div className="grid grid-cols-1 gap-3 p-4 xl:grid-cols-2">
                    <PeriodStatsCard title="今日统计" subtitle="UTC 00:00 至今" stats={overview?.today} loading={overviewQuery.isLoading} />
                    <PeriodStatsCard title="近 7 日统计" subtitle="滚动 7 × 24 小时" stats={overview?.last7Days} loading={overviewQuery.isLoading} />
                </div>
            </SettingsSectionCard>

            <SettingsSectionCard
                layout="stacked"
                icon={<Activity className="size-4" aria-hidden="true" />}
                title="系统工具链健康探针"
                description="服务端异步探测视频处理、外链解析、OCR、语音转写与外部数据源可用性。"
                status={
                    env ? <AdminStatusBadge label={`就绪 ${readyCount} / ${VIDEO_AGENT_ENV_PROBES.length}`} tone={missingCount === 0 ? "success" : "warning"} /> : <AdminStatusBadge label={overviewQuery.isLoading ? "探测中" : "暂无快照"} tone="neutral" />
                }
                footer={
                    <>
                        <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--admin-text-muted)]">
                            <span>最近探测：{formatVideoAgentDateTime(env?.checkedAt)}</span>
                            {env ? (
                                <>
                                    <Tag className="m-0">ffprobe: {env.ffprobeReady ? "就绪" : "缺失"}</Tag>
                                    <Tag className="m-0">python3: {env.python3Ready ? "就绪" : "缺失"}</Tag>
                                </>
                            ) : null}
                        </div>
                        <Button size="small" onClick={() => void overviewQuery.refetch()} loading={overviewQuery.isFetching}>
                            重新读取探针快照
                        </Button>
                    </>
                }
            >
                <div className="grid grid-cols-1 gap-2.5 p-3.5 md:grid-cols-2 xl:grid-cols-3">
                    {VIDEO_AGENT_ENV_PROBES.map((probe) => {
                        const ready = Boolean(env?.[probe.key]);
                        const tooltipContent = (
                            <div className="flex max-w-[320px] flex-col gap-1.5 text-[12px]">
                                <div>
                                    <span className="opacity-75">环境变量：</span>
                                    <code className="break-all font-mono">{probe.envHint}</code>
                                </div>
                                {!ready && env ? (
                                    <div>
                                        <span className="opacity-75">缺失影响：</span>
                                        <span>{probe.missingImpact}</span>
                                    </div>
                                ) : null}
                            </div>
                        );
                        return (
                            <div key={probe.id} className="flex h-full flex-col gap-1.5 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3">
                                <div className="flex items-center justify-between gap-2">
                                    <div className="flex min-w-0 items-center gap-1.5">
                                        {ready ? <CheckCircle2 className="size-4 shrink-0 text-[var(--admin-status-success)]" aria-hidden="true" /> : <ShieldAlert className="size-4 shrink-0 text-[var(--admin-status-warning)]" aria-hidden="true" />}
                                        <span className="truncate text-[13px] font-semibold text-[var(--admin-text-primary)]">{probe.label}</span>
                                        <AdminTooltip title={tooltipContent} delay={150}>
                                            <button
                                                type="button"
                                                className="inline-flex size-5 shrink-0 cursor-help items-center justify-center rounded text-[var(--admin-text-muted)] hover:bg-[var(--admin-layer-3)] hover:text-[var(--admin-text-primary)]"
                                                aria-label={`查看 ${probe.label} 诊断信息`}
                                            >
                                                <Info className="size-3.5" aria-hidden="true" />
                                            </button>
                                        </AdminTooltip>
                                    </div>
                                    <AdminStatusBadge label={env ? (ready ? "已就绪" : "未就绪") : "未知"} tone={!env ? "neutral" : ready ? "success" : "warning"} />
                                </div>
                                <p className="m-0 line-clamp-2 text-[12px] leading-snug text-[var(--admin-text-secondary)]" title={probe.role}>
                                    {probe.role}
                                </p>
                            </div>
                        );
                    })}
                </div>
            </SettingsSectionCard>

            <section className="flex flex-col gap-2">
                <h2 className="m-0 text-[14px] font-semibold text-[var(--admin-text-primary)]">快捷管理入口</h2>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
                    {QUICK_LINKS.map((item) => {
                        const Icon = item.icon;
                        return (
                            <button
                                key={item.section}
                                type="button"
                                onClick={() => navigate(`/admin/video-agent/${item.section}`)}
                                className="flex cursor-pointer flex-col items-start gap-2 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-1)] p-3.5 text-left transition-colors hover:border-[var(--admin-border-strong,var(--admin-text-muted))] hover:bg-[var(--admin-layer-2)]"
                            >
                                <div className="flex w-full items-center justify-between gap-2">
                                    <span className="grid size-8 place-items-center rounded-[var(--admin-radius)] bg-[var(--admin-layer-2)] text-[var(--admin-text-secondary)]">
                                        <Icon className="size-4" aria-hidden="true" />
                                    </span>
                                    <ArrowUpRight className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />
                                </div>
                                <div className="text-[13px] font-semibold text-[var(--admin-text-primary)]">{item.title}</div>
                                <div className="text-[12px] leading-relaxed text-[var(--admin-text-muted)]">{item.description}</div>
                            </button>
                        );
                    })}
                </div>
            </section>

            <Callout tone="info" title="异常账单核对说明">
                {overview?.billingReconcileNote || "账单核对统一复用管理员人工核对接口（ResolveBillingOrder），不另建重复核对逻辑。"} 实际调用路径为 <code>POST {ADMIN_BILLING_RESOLVE_ROUTE}</code>，可前往「视频任务」子区直接核对处理 <code>uncertain</code>{" "}
                订单。
            </Callout>
        </div>
    );
}
