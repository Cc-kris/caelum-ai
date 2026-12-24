import { useQuery } from "@tanstack/react-query";
import { Dropdown, Popover, type MenuProps } from "antd";
import { Activity, AlertCircle, ArrowRight, ChevronDown, Coins, Ellipsis, FolderOpen, History as HistoryIcon, PanelLeftClose, PanelLeftOpen, Puzzle, RefreshCw, ShieldCheck, ShoppingBag, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router";

import { BrandLogoFrame } from "@/components/brand/brand-logo";
import { LanguageMenu } from "@/components/layout/language-menu";
import { SystemAnnouncementCenter } from "@/components/layout/system-announcement-center";
import { WorkspaceAccountMenu } from "@/components/layout/workspace-account-menu";
import { WorkspaceTopBarExtensionSlot } from "@/components/layout/workspace-top-bar-extension";
import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { EmptyState } from "@/components/ui/product/empty-state";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useWalletBalance } from "@/hooks/use-wallet-balance";
import { currentLocale } from "@/i18n";
import { recordLastWorkspaceRoute } from "@/lib/admin-return-route";
import { hasAnyCommerceFeature, isCommercePath, type CommerceFeatureFlags } from "@/lib/commerce-route-scope";
import { useSkillLibraryAccess } from "@/lib/skill-access";
import { cn } from "@/lib/utils";
import { openWorkspaceWallet } from "@/lib/workspace-wallet";
import { http } from "@/services/api/request";
import { listGenerationTasks, type GenerationTask } from "@/services/api/task-center";
import { trackSiteTrafficAction } from "@/services/site-traffic";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { useUserStore } from "@/stores/use-user-store";
import { useThemePack } from "@/themes/use-theme-pack";

import "./caelum-top-nav.css";

const ACTIVE_JOBS_POLL_INTERVAL_MS = 15_000;
const ACTIVE_JOBS_STALE_TIME_MS = 10_000;

export interface CaelumTopNavProps {
    hasSidebar: boolean;
    sidebarOpen: boolean;
    onToggleSidebar: () => void;
    onOpenCommandPalette: () => void;
}

export type TopNavLinkItem = {
    id: string;
    label: string;
    to: string;
    icon?: ComponentType<{ className?: string; strokeWidth?: number }>;
};

export type TopNavLabels = {
    create: string;
    canvas: string;
    projects: string;
    commerce: string;
    resources: string;
    skills: string;
    plugins: string;
    assets: string;
    tasks: string;
};

const DEFAULT_TOP_NAV_LABELS: TopNavLabels = {
    create: "创作",
    canvas: "自由画布",
    projects: "短剧制作",
    commerce: "电商",
    resources: "资源与工具",
    skills: "技能",
    plugins: "插件",
    assets: "资产",
    tasks: "任务中心",
};

export type ShopActiveJobKind = "replication" | "smart_clip";

export interface ShopActiveJob {
    id: string;
    title: string;
    kind: ShopActiveJobKind;
    status: "queued" | "running";
    progress?: number;
    href?: string;
}

type ShopActiveJobsResponse =
    | ShopActiveJob[]
    | {
          jobs?: unknown[];
          items?: unknown[];
          tasks?: unknown[];
          replication?: unknown[];
          smartClip?: unknown[];
          videoReplication?: unknown[];
          videoReplications?: unknown[];
          shopClips?: unknown[];
      };

export function buildResourceToolItems(features: CommerceFeatureFlags, canUseSkills: boolean, labels: Partial<TopNavLabels> = {}): TopNavLinkItem[] {
    const text = { ...DEFAULT_TOP_NAV_LABELS, ...labels };
    return [
        ...(canUseSkills ? [{ id: "skills", label: text.skills, to: "/skills", icon: Sparkles }] : []),
        ...(features.pluginCenterEnabled ? [{ id: "plugins", label: text.plugins, to: "/plugins", icon: Puzzle }] : []),
        { id: "assets", label: text.assets, to: "/assets", icon: FolderOpen },
        ...(features.taskCenterEnabled ? [{ id: "tasks", label: text.tasks, to: "/tasks", icon: HistoryIcon }] : []),
    ];
}

export function buildPrimaryNavItems(features: CommerceFeatureFlags, labels: Partial<TopNavLabels> = {}): TopNavLinkItem[] {
    const text = { ...DEFAULT_TOP_NAV_LABELS, ...labels };
    return [
        { id: "create", label: text.create, to: "/" },
        { id: "canvas", label: text.canvas, to: "/canvas" },
        ...(features.shortDramaEnabled ? [{ id: "projects", label: text.projects, to: "/projects" }] : []),
        ...(hasAnyCommerceFeature(features) ? [{ id: "commerce", label: text.commerce, to: "/shop", icon: ShoppingBag }] : []),
    ];
}

export function isResourceToolPathActive(pathname: string, to: string): boolean {
    return pathname === to || pathname.startsWith(`${to}/`);
}

export function isPrimaryNavItemActive(pathname: string, item: Pick<TopNavLinkItem, "id" | "to">): boolean {
    if (item.id === "create" || item.to === "/") return pathname === "/" || pathname === "/create";
    if (item.id === "canvas" || item.to === "/canvas") return pathname === "/canvas";
    if (item.id === "projects" || item.to === "/projects") return pathname.startsWith("/projects");
    if (item.id === "commerce" || item.to === "/shop") return isCommercePath(pathname);
    return isResourceToolPathActive(pathname, item.to);
}

function normalizeShopJobRecord(raw: unknown, fallbackKind?: ShopActiveJobKind): ShopActiveJob | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const id = typeof record.id === "string" || typeof record.id === "number" ? String(record.id).trim() : "";
    if (!id) return null;
    const statusRaw = String(record.status || "").toLowerCase();
    if (statusRaw !== "queued" && statusRaw !== "running") return null;
    const kindRaw = String(record.kind || record.type || fallbackKind || "").toLowerCase();
    const kind: ShopActiveJobKind = kindRaw.includes("clip") || kindRaw.includes("smart") ? "smart_clip" : "replication";
    const title = String(record.title || record.name || record.prompt || (kind === "smart_clip" ? "智能成片任务" : "视频复刻任务")).trim();
    const progressNum = typeof record.progress === "number" && Number.isFinite(record.progress) ? Math.max(0, Math.min(100, Math.round(record.progress))) : undefined;
    const href = typeof record.href === "string" && record.href.startsWith("/") && !record.href.startsWith("//") ? record.href : undefined;
    return {
        id,
        title,
        kind,
        status: statusRaw,
        ...(progressNum !== undefined ? { progress: progressNum } : {}),
        ...(href ? { href } : {}),
    };
}

function normalizeShopActiveJobs(payload: unknown): ShopActiveJob[] {
    if (!payload) return [];
    if (Array.isArray(payload)) {
        return payload.map((item) => normalizeShopJobRecord(item)).filter((item): item is ShopActiveJob => item !== null);
    }
    if (typeof payload !== "object") return [];
    const data = payload as Exclude<ShopActiveJobsResponse, ShopActiveJob[]>;
    const collected: ShopActiveJob[] = [];
    if (Array.isArray(data.jobs)) {
        collected.push(...data.jobs.map((item) => normalizeShopJobRecord(item)).filter((item): item is ShopActiveJob => item !== null));
    }
    if (Array.isArray(data.items)) {
        collected.push(...data.items.map((item) => normalizeShopJobRecord(item)).filter((item): item is ShopActiveJob => item !== null));
    }
    const replicationList = Array.isArray(data.videoReplications) ? data.videoReplications : Array.isArray(data.videoReplication) ? data.videoReplication : Array.isArray(data.replication) ? data.replication : [];
    collected.push(...replicationList.map((item) => normalizeShopJobRecord(item, "replication")).filter((item): item is ShopActiveJob => item !== null));
    const clipList = Array.isArray(data.shopClips) ? data.shopClips : Array.isArray(data.smartClip) ? data.smartClip : [];
    collected.push(...clipList.map((item) => normalizeShopJobRecord(item, "smart_clip")).filter((item): item is ShopActiveJob => item !== null));
    return collected;
}

export async function fetchShopActiveJobs(signal?: AbortSignal, fetcher: (url: string, config?: { signal?: AbortSignal }) => Promise<unknown> = (url, config) => http.get<ShopActiveJobsResponse>(url, config)): Promise<ShopActiveJob[]> {
    const payload = await fetcher("/shop/active-jobs", { signal });
    return normalizeShopActiveJobs(payload);
}

export interface ActiveJobsPanelProps {
    generalTasks: readonly GenerationTask[];
    shopJobs: readonly ShopActiveJob[];
    generalError?: boolean;
    shopError?: boolean;
    retrying?: boolean;
    taskCenterEnabled: boolean;
    onRetry: () => void;
    onNavigate?: () => void;
}

export function ActiveJobsPanel({ generalTasks, shopJobs, generalError = false, shopError = false, retrying = false, taskCenterEnabled, onRetry, onNavigate }: ActiveJobsPanelProps) {
    const groupedJobs = groupActiveJobs(generalTasks, shopJobs);
    const hasLoadError = generalError || shopError;
    const errorDescription = generalError && shopError ? "通用任务与电商作业暂时无法读取，请稍后重试。" : shopError ? "电商复刻与成片任务暂时无法读取，请稍后重试。" : "通用任务暂时无法读取，请稍后重试。";

    return (
        <div className="caelum-top-nav-jobs-panel" role="region" aria-label="运行中任务">
            {hasLoadError && groupedJobs.total > 0 ? (
                <div className="caelum-top-nav-jobs-error" role="alert" data-testid="active-jobs-error-banner">
                    <div className="caelum-top-nav-jobs-error-copy">
                        <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                        <span>{errorDescription}</span>
                    </div>
                    <button type="button" className="caelum-top-nav-jobs-retry-btn" disabled={retrying} onClick={onRetry}>
                        <RefreshCw className={cn("size-3", retrying && "animate-spin")} aria-hidden />
                        <span>{retrying ? "重试中" : "重试"}</span>
                    </button>
                </div>
            ) : null}

            {groupedJobs.total === 0 ? (
                hasLoadError ? (
                    <div className="caelum-top-nav-jobs-error-state" role="alert" data-testid="active-jobs-error">
                        <AlertCircle className="size-5 shrink-0" aria-hidden />
                        <strong>任务列表加载失败</strong>
                        <p>{errorDescription}</p>
                        <button type="button" className="caelum-top-nav-jobs-retry-btn" disabled={retrying} onClick={onRetry}>
                            <RefreshCw className={cn("size-3.5", retrying && "animate-spin")} aria-hidden />
                            <span>{retrying ? "正在重试…" : "重试"}</span>
                        </button>
                    </div>
                ) : (
                    <EmptyState size="compact" icon={Activity} title="暂无运行中任务" description="生成、复刻与成片任务会在这里汇总展示。" />
                )
            ) : (
                <>
                    <section className="caelum-top-nav-jobs-section" aria-label="通用任务">
                        <div className="caelum-top-nav-jobs-heading">
                            <span>通用任务</span>
                            <span className="tabular-nums">{groupedJobs.general.length}</span>
                        </div>
                        {groupedJobs.general.map((task) => {
                            const progress = clampProgress(task.progress);
                            return (
                                <Link key={task.id} to={taskHref(task)} onClick={onNavigate} className="caelum-top-nav-job-item">
                                    <span className="caelum-top-nav-job-title">{task.prompt || task.type || "通用生成任务"}</span>
                                    <span className="caelum-top-nav-job-meta">
                                        <span>{jobStatusLabel(task.status === "running" ? "running" : "queued")}</span>
                                        {progress !== undefined ? <span className="tabular-nums">{progress}%</span> : null}
                                    </span>
                                    {progress !== undefined ? (
                                        <span className="caelum-top-nav-job-progress" aria-hidden>
                                            <span style={{ width: `${progress}%` }} />
                                        </span>
                                    ) : null}
                                </Link>
                            );
                        })}
                    </section>

                    <section className="caelum-top-nav-jobs-section" aria-label="视频复刻">
                        <div className="caelum-top-nav-jobs-heading">
                            <span>视频复刻</span>
                            <span className="tabular-nums">{groupedJobs.replication.length}</span>
                        </div>
                        {groupedJobs.replication.map((job) => (
                            <Link key={job.id} to={job.href || "/shop"} onClick={onNavigate} className="caelum-top-nav-job-item">
                                <span className="caelum-top-nav-job-title">{job.title}</span>
                                <span className="caelum-top-nav-job-meta">
                                    <span>{jobStatusLabel(job.status)}</span>
                                    {job.progress !== undefined ? <span className="tabular-nums">{job.progress}%</span> : null}
                                </span>
                                {job.progress !== undefined ? (
                                    <span className="caelum-top-nav-job-progress" aria-hidden>
                                        <span style={{ width: `${job.progress}%` }} />
                                    </span>
                                ) : null}
                            </Link>
                        ))}
                    </section>

                    <section className="caelum-top-nav-jobs-section" aria-label="智能成片">
                        <div className="caelum-top-nav-jobs-heading">
                            <span>智能成片</span>
                            <span className="tabular-nums">{groupedJobs.smartClip.length}</span>
                        </div>
                        {groupedJobs.smartClip.map((job) => (
                            <Link key={job.id} to={job.href || "/shop"} onClick={onNavigate} className="caelum-top-nav-job-item">
                                <span className="caelum-top-nav-job-title">{job.title}</span>
                                <span className="caelum-top-nav-job-meta">
                                    <span>{jobStatusLabel(job.status)}</span>
                                    {job.progress !== undefined ? <span className="tabular-nums">{job.progress}%</span> : null}
                                </span>
                                {job.progress !== undefined ? (
                                    <span className="caelum-top-nav-job-progress" aria-hidden>
                                        <span style={{ width: `${job.progress}%` }} />
                                    </span>
                                ) : null}
                            </Link>
                        ))}
                    </section>
                </>
            )}

            {taskCenterEnabled ? (
                <div className="caelum-top-nav-jobs-footer">
                    <Link to="/tasks" onClick={onNavigate} className="caelum-top-nav-popover-link">
                        <span>查看全部任务</span>
                        <ArrowRight className="size-3.5" aria-hidden />
                    </Link>
                </div>
            ) : null}
        </div>
    );
}

export function groupActiveJobs(generalTasks: readonly GenerationTask[], shopJobs: readonly ShopActiveJob[]) {
    const general = generalTasks.filter((task) => task.status === "queued" || task.status === "running");
    const replication = shopJobs.filter((job) => job.kind === "replication" && (job.status === "queued" || job.status === "running"));
    const smartClip = shopJobs.filter((job) => job.kind === "smart_clip" && (job.status === "queued" || job.status === "running"));
    return {
        general,
        replication,
        smartClip,
        total: general.length + replication.length + smartClip.length,
    };
}

function clampProgress(value?: number): number | undefined {
    if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
    return Math.max(0, Math.min(100, Math.round(value)));
}

function jobStatusLabel(status: "queued" | "running"): string {
    return status === "running" ? "运行中" : "排队中";
}

function taskHref(task: GenerationTask): string {
    return `/tasks?taskId=${encodeURIComponent(task.id)}`;
}

export function CaelumTopNav({ hasSidebar, sidebarOpen, onToggleSidebar, onOpenCommandPalette: _onOpenCommandPalette }: CaelumTopNavProps) {
    const { t } = useTranslation();
    const { pathname, search } = useLocation();
    const navigate = useNavigate();
    const appearance = useAppearanceStore((state) => state.appearance);
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const user = useUserStore((state) => state.user);
    const features = useUserStore((state) => state.features);
    const canUseSkills = useSkillLibraryAccess();
    const isMobileNav = useMediaQuery("(max-width: 1023px)");
    const BalanceMark = useThemePack()?.creditMark ?? Coins;

    const [channelMenuOpen, setChannelMenuOpen] = useState(false);
    const [overflowOpen, setOverflowOpen] = useState(false);
    const [jobsPopoverOpen, setJobsPopoverOpen] = useState(false);
    const overflowRef = useRef<HTMLDivElement>(null);
    const overflowTriggerRef = useRef<HTMLButtonElement>(null);
    const channelTriggerRef = useRef<HTMLButtonElement>(null);

    const creditsEnabled = Boolean(user && features.creditsEnabled);
    const { availableMicrocredits } = useWalletBalance(user?.id, creditsEnabled);
    const balance = availableMicrocredits === null ? "--" : (availableMicrocredits / 1_000_000).toLocaleString(currentLocale(), { maximumFractionDigits: 2 });

    const navLabels = useMemo<TopNavLabels>(
        () => ({
            create: t("nav.sidebar.home"),
            canvas: t("nav.sidebar.canvas"),
            projects: t("nav.sidebar.projects"),
            commerce: DEFAULT_TOP_NAV_LABELS.commerce,
            resources: t("nav.sidebar.headingTools"),
            skills: t("nav.sidebar.skills"),
            plugins: t("nav.sidebar.plugins"),
            assets: t("nav.sidebar.assets"),
            tasks: t("nav.sidebar.history"),
        }),
        [t],
    );

    const primaryItems = useMemo(() => buildPrimaryNavItems(features, navLabels), [features, navLabels]);
    const resourceItems = useMemo(() => buildResourceToolItems(features, canUseSkills, navLabels), [features, canUseSkills, navLabels]);
    const isResourcesActive = resourceItems.some((item) => isResourceToolPathActive(pathname, item.to));
    const activePrimaryItem = primaryItems.find((item) => isPrimaryNavItemActive(pathname, item));
    const currentChannelLabel = activePrimaryItem?.label ?? (isResourcesActive ? navLabels.resources : navLabels.create);

    const generalTasksQuery = useQuery({
        queryKey: ["caelum-top-nav-active-tasks", user?.id || ""],
        enabled: Boolean(user?.id),
        queryFn: ({ signal }) => listGenerationTasks(30, { activeOnly: true }, undefined, signal),
        staleTime: ACTIVE_JOBS_STALE_TIME_MS,
        refetchInterval: ACTIVE_JOBS_POLL_INTERVAL_MS,
        refetchOnWindowFocus: false,
    });

    const shopJobsQuery = useQuery({
        queryKey: ["caelum-top-nav-shop-active-jobs", user?.id || ""],
        enabled: Boolean(user?.id),
        queryFn: ({ signal }) => fetchShopActiveJobs(signal),
        staleTime: ACTIVE_JOBS_STALE_TIME_MS,
        refetchInterval: ACTIVE_JOBS_POLL_INTERVAL_MS,
        refetchOnWindowFocus: false,
    });

    const groupedJobs = useMemo(() => groupActiveJobs(generalTasksQuery.data ?? [], shopJobsQuery.data ?? []), [generalTasksQuery.data, shopJobsQuery.data]);
    const jobsLoadError = generalTasksQuery.isError || shopJobsQuery.isError;
    const jobsRetrying = generalTasksQuery.isFetching || shopJobsQuery.isFetching;

    const handleRetryActiveJobs = () => {
        if (generalTasksQuery.isError) void generalTasksQuery.refetch();
        if (shopJobsQuery.isError) void shopJobsQuery.refetch();
        if (!generalTasksQuery.isError && !shopJobsQuery.isError) {
            void generalTasksQuery.refetch();
            void shopJobsQuery.refetch();
        }
    };

    useEffect(() => {
        setChannelMenuOpen(false);
        setOverflowOpen(false);
        setJobsPopoverOpen(false);
    }, [pathname, search, isMobileNav]);

    useEffect(() => {
        if (!overflowOpen) return;
        const handlePointerDown = (event: PointerEvent) => {
            if (!overflowRef.current?.contains(event.target as Node)) setOverflowOpen(false);
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            setOverflowOpen(false);
            overflowTriggerRef.current?.focus();
        };
        document.addEventListener("pointerdown", handlePointerDown);
        document.addEventListener("keydown", handleKeyDown);
        return () => {
            document.removeEventListener("pointerdown", handlePointerDown);
            document.removeEventListener("keydown", handleKeyDown);
        };
    }, [overflowOpen]);

    useEffect(() => {
        if (!channelMenuOpen) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            setChannelMenuOpen(false);
            channelTriggerRef.current?.focus();
        };
        document.addEventListener("keydown", handleKeyDown);
        return () => document.removeEventListener("keydown", handleKeyDown);
    }, [channelMenuOpen]);

    const handleChannelOpenChange = (nextOpen: boolean) => {
        if (nextOpen && hasSidebar && sidebarOpen) {
            onToggleSidebar();
        }
        setChannelMenuOpen(nextOpen);
    };

    const handleAdminClick = () => {
        recordLastWorkspaceRoute(pathname + search);
        navigate("/admin");
    };

    const resourceDropdownItems: MenuProps["items"] = resourceItems.map((item) => {
        const Icon = item.icon;
        const active = isResourceToolPathActive(pathname, item.to);
        return {
            key: item.id,
            label: (
                <Link to={item.to} className={cn("caelum-top-nav-dropdown-link", active && "is-active")}>
                    {Icon ? <Icon className="size-4 shrink-0" strokeWidth={1.65} aria-hidden /> : null}
                    <span>{item.label}</span>
                </Link>
            ),
        };
    });

    const channelDropdownItems: MenuProps["items"] = [
        ...primaryItems.map((item) => {
            const active = isPrimaryNavItemActive(pathname, item);
            return {
                key: item.id,
                label: (
                    <Link
                        to={item.to}
                        onClick={() => {
                            if (item.to === "/") trackSiteTrafficAction("open_create");
                            setChannelMenuOpen(false);
                        }}
                        className={cn("caelum-top-nav-dropdown-link", active && "is-active")}
                    >
                        <span>{item.label}</span>
                    </Link>
                ),
            };
        }),
        { type: "divider" as const },
        {
            type: "group" as const,
            label: navLabels.resources,
            children: resourceItems.map((item) => {
                const Icon = item.icon;
                const active = isResourceToolPathActive(pathname, item.to);
                return {
                    key: `resource-${item.id}`,
                    label: (
                        <Link to={item.to} onClick={() => setChannelMenuOpen(false)} className={cn("caelum-top-nav-dropdown-link", active && "is-active")}>
                            {Icon ? <Icon className="size-4 shrink-0" strokeWidth={1.65} aria-hidden /> : null}
                            <span>{item.label}</span>
                        </Link>
                    ),
                };
            }),
        },
    ];

    const jobsPopoverContent = (
        <ActiveJobsPanel
            generalTasks={generalTasksQuery.data ?? []}
            shopJobs={shopJobsQuery.data ?? []}
            generalError={generalTasksQuery.isError}
            shopError={shopJobsQuery.isError}
            retrying={jobsRetrying}
            taskCenterEnabled={Boolean(features.taskCenterEnabled)}
            onRetry={handleRetryActiveJobs}
            onNavigate={() => setJobsPopoverOpen(false)}
        />
    );

    return (
        <header className="caelum-top-nav h-14 shrink-0 flex items-center justify-between px-3 border-b">
            <div className="caelum-top-nav-left">
                {hasSidebar ? (
                    <button type="button" className="caelum-top-nav-icon-btn" aria-expanded={sidebarOpen} aria-label={sidebarOpen ? t("shell.collapseSidebar") : t("shell.expandSidebar")} onClick={onToggleSidebar}>
                        {sidebarOpen ? <PanelLeftClose className="size-4" aria-hidden /> : <PanelLeftOpen className="size-4" aria-hidden />}
                    </button>
                ) : null}

                <Link to="/" className="caelum-top-nav-brand" aria-label={t("shell.brandHome", { brand: appearance.brandName })}>
                    <BrandLogoFrame className={cn("caelum-top-nav-brand-mark", !appearance.logoConfigured && "is-builtin")} logoClassName="size-5 object-contain" alt="" fallback={<span className="caelum-top-nav-brand-glyph" aria-hidden />} />
                    <span className="caelum-top-nav-brand-name">{appearance.brandName}</span>
                </Link>

                <div className="lg:hidden">
                    <Dropdown open={channelMenuOpen} onOpenChange={handleChannelOpenChange} trigger={["click"]} placement="bottomLeft" menu={{ items: channelDropdownItems }}>
                        <button ref={channelTriggerRef} type="button" className="caelum-top-nav-channel-trigger" aria-expanded={channelMenuOpen} aria-haspopup="menu" aria-label="切换频道">
                            <span className="truncate">{currentChannelLabel}</span>
                            <ChevronDown className="size-3.5 shrink-0 opacity-70" aria-hidden />
                        </button>
                    </Dropdown>
                </div>
            </div>

            <nav className="caelum-top-nav-links hidden lg:flex" aria-label="主导航">
                {primaryItems.map((item) => {
                    const active = isPrimaryNavItemActive(pathname, item);
                    return (
                        <Link
                            key={item.id}
                            to={item.to}
                            aria-current={active ? "page" : undefined}
                            data-nav-id={item.id}
                            className={cn("caelum-top-nav-link", active && "is-active")}
                            onClick={() => {
                                if (item.to === "/") trackSiteTrafficAction("open_create");
                            }}
                        >
                            <span>{item.label}</span>
                        </Link>
                    );
                })}

                <Dropdown trigger={["hover", "click"]} placement="bottom" menu={{ items: resourceDropdownItems }}>
                    <button type="button" data-nav-id="resources" aria-haspopup="menu" className={cn("caelum-top-nav-link", isResourcesActive && "is-active")}>
                        <span>{navLabels.resources}</span>
                        <ChevronDown className="size-3.5 shrink-0 opacity-65" aria-hidden />
                    </button>
                </Dropdown>
            </nav>

            <div className="caelum-top-nav-right">
                <WorkspaceTopBarExtensionSlot />

                {creditsEnabled ? (
                    <>
                        <div className="caelum-top-nav-wallet">
                            <button type="button" className="caelum-top-nav-credit-pill" aria-label={t("shell.openWallet", { balance })} onClick={() => openWorkspaceWallet()}>
                                <BalanceMark className="size-3.5 shrink-0" aria-hidden />
                                <span className="hidden sm:inline">{t("shell.credits")}</span>
                                <strong>{balance}</strong>
                            </button>
                            <button type="button" className="caelum-top-nav-topup-btn hidden xl:inline-flex" onClick={() => openWorkspaceWallet({ tab: "topup", category: "credits" })}>
                                {t("account.wallet.tabTopup")}
                            </button>
                        </div>
                        <span className="caelum-top-nav-divider hidden lg:block" aria-hidden="true" />
                    </>
                ) : null}

                {user ? (
                    <>
                        <SystemAnnouncementCenter userId={user.id} className="app-workspace-topbar-icon-button caelum-top-nav-icon-btn" autoOpen />
                        <Popover open={jobsPopoverOpen} onOpenChange={setJobsPopoverOpen} trigger="click" placement="bottomRight" arrow={false} content={jobsPopoverContent}>
                            <button
                                type="button"
                                className="caelum-top-nav-icon-btn"
                                aria-label={groupedJobs.total > 0 ? `运行中任务，共 ${groupedJobs.total} 项` : jobsLoadError ? "运行中任务（加载失败）" : "运行中任务"}
                                title={jobsLoadError ? "任务列表加载失败，点击重试" : "运行中任务"}
                                aria-expanded={jobsPopoverOpen}
                            >
                                <Activity className="size-4" aria-hidden />
                                {groupedJobs.total > 0 ? (
                                    <span className="caelum-top-nav-task-badge" data-testid="active-jobs-badge">
                                        {groupedJobs.total > 99 ? "99+" : groupedJobs.total}
                                    </span>
                                ) : jobsLoadError ? (
                                    <span className="caelum-top-nav-task-badge is-error" data-testid="active-jobs-error-dot" aria-hidden>
                                        !
                                    </span>
                                ) : null}
                            </button>
                        </Popover>
                    </>
                ) : null}

                <div className="caelum-top-nav-utilities hidden lg:flex">
                    <AnimatedThemeToggler className="app-workspace-topbar-icon-button caelum-top-nav-icon-btn" theme={theme} onThemeChange={setTheme} aria-label={t("shell.toggleTheme")} />
                    <LanguageMenu className="caelum-top-nav-icon-btn" />
                </div>

                <div ref={overflowRef} className="caelum-top-nav-overflow-container lg:hidden">
                    <button
                        ref={overflowTriggerRef}
                        type="button"
                        className="caelum-top-nav-icon-btn"
                        aria-label={t("shell.account.actions")}
                        aria-expanded={overflowOpen}
                        aria-controls="caelum-top-nav-overflow"
                        onClick={() => setOverflowOpen((open) => !open)}
                    >
                        <Ellipsis className="size-4" aria-hidden />
                    </button>
                    {overflowOpen ? (
                        <div id="caelum-top-nav-overflow" className="caelum-top-nav-overflow-panel">
                            <div className="caelum-top-nav-overflow-row">
                                <span>{t("shell.toggleTheme")}</span>
                                <AnimatedThemeToggler className="app-workspace-topbar-icon-button caelum-top-nav-icon-btn" theme={theme} onThemeChange={setTheme} aria-label={t("shell.toggleTheme")} />
                            </div>
                            <div className="caelum-top-nav-overflow-row">
                                <span>{t("language.label")}</span>
                                <LanguageMenu className="caelum-top-nav-icon-btn" />
                            </div>
                        </div>
                    ) : null}
                </div>

                {user?.role === "admin" ? (
                    <button type="button" className="caelum-top-nav-icon-btn" aria-label={t("shell.account.adminConsole")} title={t("shell.account.adminConsole")} onClick={handleAdminClick}>
                        <ShieldCheck className="size-4" aria-hidden />
                    </button>
                ) : null}

                <WorkspaceAccountMenu />
            </div>
        </header>
    );
}
