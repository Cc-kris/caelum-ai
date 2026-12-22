import { useQuery } from "@tanstack/react-query";
import { Button, Skeleton } from "antd";
import { AlertCircle, ArrowRight, ArrowUpRight, Bot, Clapperboard, Film, Flame, FolderOpen, Image as ImageIcon, Layers, LayoutGrid, Play, RefreshCw, Send, Sparkles, Stamp, Workflow } from "lucide-react";
import { useMemo, useState, type ComponentType } from "react";
import { Link, Navigate, useNavigate } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceState } from "@/components/layout/workspace-state";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useUserStore } from "@/stores/use-user-store";

import { fetchRecentShopWorks } from "./shop-home-api";
import {
    buildSamplePresetUrl,
    filterOnboardingSteps,
    filterQuickActions,
    resolveShopBrandName,
    SAMPLE_CATEGORIES,
    shouldRedirectShopToMarketing,
    SHOWCASE_SAMPLES,
    VIDEO_THEATER_CATEGORIES,
    VIDEO_THEATER_ITEMS,
    type SampleCategory,
    type ShopQuickActionIconKey,
    type ShowcaseSampleItem,
    type VideoTheaterCategory,
} from "./shop-home-data";
import { SamplePreviewModal, VideoTheaterModal } from "./shop-home-modals";
import { createCardTiltHandlers } from "./shop-home-tilt";
import "./shop-home.css";

const QUICK_ACTION_ICONS: Record<ShopQuickActionIconKey, ComponentType<{ className?: string }>> = {
    image: ImageIcon,
    detail: Layers,
    batch: LayoutGrid,
    covers: Stamp,
    agent: Bot,
    video: Clapperboard,
    script: Film,
    hot: Flame,
    canvas: Workflow,
    marketing: Send,
};

function formatUpdatedAt(value?: string): string {
    if (!value) return "近期更新";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    const month = String(parsed.getMonth() + 1).padStart(2, "0");
    const day = String(parsed.getDate()).padStart(2, "0");
    const hour = String(parsed.getHours()).padStart(2, "0");
    const minute = String(parsed.getMinutes()).padStart(2, "0");
    return `${month}-${day} ${hour}:${minute}`;
}

export default function ShopHomePage() {
    const navigate = useNavigate();
    const features = useUserStore((s) => s.features);
    const userId = useUserStore((s) => s.user?.id || "");
    const rawBrandName = useAppearanceStore((s) => s.appearance.brandName);
    const brandName = resolveShopBrandName(rawBrandName);

    const [sampleCategory, setSampleCategory] = useState<SampleCategory>("all");
    const [videoCategory, setVideoCategory] = useState<VideoTheaterCategory>("all");
    const [previewSample, setPreviewSample] = useState<ShowcaseSampleItem | null>(null);
    const [theaterIndex, setTheaterIndex] = useState<number>(-1);

    const redirectToMarketing = shouldRedirectShopToMarketing(features);
    const quickActions = useMemo(() => filterQuickActions(features), [features]);
    const onboardingSteps = useMemo(() => filterOnboardingSteps(features), [features]);

    const filteredSamples = useMemo(() => (sampleCategory === "all" ? SHOWCASE_SAMPLES : SHOWCASE_SAMPLES.filter((item) => item.category === sampleCategory)), [sampleCategory]);

    const filteredVideos = useMemo(() => (videoCategory === "all" ? VIDEO_THEATER_ITEMS : VIDEO_THEATER_ITEMS.filter((item) => item.category === videoCategory)), [videoCategory]);

    const actionTilt = useMemo(() => createCardTiltHandlers(6), []);
    const sampleTilt = useMemo(() => createCardTiltHandlers(5), []);

    const recentWorksQuery = useQuery({
        queryKey: ["shop-home-recent-works", userId],
        queryFn: ({ signal }) => fetchRecentShopWorks(signal),
        enabled: !redirectToMarketing,
        retry: false,
        staleTime: 30_000,
    });

    if (redirectToMarketing) {
        return <Navigate to="/marketing" replace />;
    }

    const recentWorks = recentWorksQuery.data ?? [];

    return (
        <WorkspacePage>
            <div className="shop-home">
                <header className="shop-home-hero">
                    <div className="shop-home-hero-top">
                        <div>
                            <span className="shop-home-hero-eyebrow">
                                <Sparkles className="size-3.5" aria-hidden />
                                <span>{brandName} · 电商创作工作台</span>
                            </span>
                            <h1 className="shop-home-hero-title">
                                用 <em className="shop-home-hero-brand">{brandName}</em> 高效打造高转化商业视觉
                            </h1>
                            <p className="shop-home-hero-desc">覆盖商拍主图、详情页成套排版、爆款视频复刻与多平台营销分发。从精选样片一键「做同款」，快速开启你的下一组爆品素材。</p>
                        </div>
                        <div className="shop-home-hero-actions">
                            {features.ecommerceEnabled ? (
                                <Button type="primary" icon={<Sparkles className="size-4" aria-hidden />} onClick={() => navigate("/shop/image")}>
                                    开始电商生图
                                </Button>
                            ) : null}
                            {features.ecommerceEnabled ? (
                                <Button icon={<Layers className="size-4" aria-hidden />} onClick={() => navigate("/shop/detail")}>
                                    商业详情页
                                </Button>
                            ) : null}
                            {features.videoReplicationEnabled ? (
                                <Button icon={<Clapperboard className="size-4" aria-hidden />} onClick={() => navigate("/shop/video")}>
                                    视频复刻
                                </Button>
                            ) : null}
                        </div>
                    </div>
                </header>

                {/* 区块 1：动态快捷入口卡（严格按功能开关过滤） */}
                <section className="shop-home-section" aria-labelledby="shop-home-actions-title">
                    <div className="shop-home-section-head">
                        <div className="shop-home-section-heading">
                            <h2 id="shop-home-actions-title" className="shop-home-section-title">
                                <LayoutGrid className="size-4" aria-hidden />
                                <span>场景快捷入口</span>
                            </h2>
                            <p className="shop-home-section-sub">仅展示当前平台已为你开放的电商创作与营销模块</p>
                        </div>
                    </div>

                    {quickActions.length > 0 ? (
                        <div className="shop-home-action-grid" data-testid="shop-home-quick-actions">
                            {quickActions.map((action) => {
                                const Icon = QUICK_ACTION_ICONS[action.iconKey];
                                return (
                                    <Link key={action.id} to={action.to} className="shop-home-action-card" data-shop-action={action.id} {...actionTilt}>
                                        <span className="shop-home-action-cover" aria-hidden="true">
                                            {action.cover ? <img src={action.cover} alt="" loading="lazy" /> : <Icon className="size-6" />}
                                        </span>
                                        <span className="shop-home-action-body">
                                            <span className="shop-home-action-title-row">
                                                <span className="shop-home-action-title">{action.title}</span>
                                                {action.badge ? <span className="shop-home-action-badge">{action.badge}</span> : null}
                                            </span>
                                            <span className="shop-home-action-desc">{action.description}</span>
                                        </span>
                                        <ArrowUpRight className="shop-home-action-arrow size-4 shrink-0" aria-hidden />
                                    </Link>
                                );
                            })}
                        </div>
                    ) : (
                        <WorkspaceState compact kind="forbidden" icon="settings" title="暂未开放电商创作模块" description="平台管理员尚未开启电商生图、视频或营销发布功能，如需开通请联系管理员。" />
                    )}
                </section>

                {/* 区块 2：3D 与商业样片展厅（本地静态预览 + 一键做同款） */}
                <section className="shop-home-section" aria-labelledby="shop-home-showcase-title">
                    <div className="shop-home-section-head">
                        <div className="shop-home-section-heading">
                            <h2 id="shop-home-showcase-title" className="shop-home-section-title">
                                <Sparkles className="size-4" aria-hidden />
                                <span>3D &amp; 商业样片展厅</span>
                            </h2>
                            <p className="shop-home-section-sub">全部使用本地高清预置样片，点击「做同款」直达对应工作台并携带 preset 参数</p>
                        </div>
                        <div className="shop-home-filter-bar" role="group" aria-label="样片分类筛选">
                            {SAMPLE_CATEGORIES.map((category) => (
                                <button key={category.key} type="button" className="shop-home-filter-chip" aria-pressed={sampleCategory === category.key} onClick={() => setSampleCategory(category.key)}>
                                    {category.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="shop-home-sample-grid" data-testid="shop-home-sample-gallery">
                        {filteredSamples.map((sample) => {
                            const presetUrl = buildSamplePresetUrl(sample);
                            return (
                                <article key={sample.id} className="shop-home-sample-card" {...sampleTilt}>
                                    <button type="button" className="shop-home-sample-media" aria-label={`预览样片：${sample.title}`} onClick={() => setPreviewSample(sample)}>
                                        <img src={sample.imageUrl} alt={sample.title} loading="lazy" />
                                        <span className="shop-home-sample-pill">{sample.categoryLabel}</span>
                                        <span className="shop-home-sample-spec">{sample.aspectRatio}</span>
                                    </button>
                                    <div className="shop-home-sample-body">
                                        <h3 className="shop-home-sample-title">{sample.title}</h3>
                                        <div className="shop-home-sample-tags">
                                            {sample.tags.map((tag) => (
                                                <span key={tag} className="shop-home-sample-tag">
                                                    {tag}
                                                </span>
                                            ))}
                                        </div>
                                        <div className="shop-home-sample-footer">
                                            <Button type="text" size="small" onClick={() => setPreviewSample(sample)}>
                                                查看详情
                                            </Button>
                                            <Button type="primary" size="small" icon={<Sparkles className="size-3.5" aria-hidden />} onClick={() => navigate(presetUrl)}>
                                                做同款
                                            </Button>
                                        </div>
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                </section>

                {/* 区块 3：爆款视频剧场 */}
                <section className="shop-home-section" aria-labelledby="shop-home-theater-title">
                    <div className="shop-home-section-head">
                        <div className="shop-home-section-heading">
                            <h2 id="shop-home-theater-title" className="shop-home-section-title">
                                <Clapperboard className="size-4" aria-hidden />
                                <span>爆款视频剧场</span>
                            </h2>
                            <p className="shop-home-section-sub">拆解高转化短视频黄金前 3 秒钩子与分镜节奏，一键进入剧本或复刻流程</p>
                        </div>
                        <div className="shop-home-filter-bar" role="group" aria-label="视频剧场分类筛选">
                            {VIDEO_THEATER_CATEGORIES.map((category) => (
                                <button
                                    key={category.key}
                                    type="button"
                                    className="shop-home-filter-chip"
                                    aria-pressed={videoCategory === category.key}
                                    onClick={() => {
                                        setVideoCategory(category.key);
                                        setTheaterIndex(-1);
                                    }}
                                >
                                    {category.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="shop-home-video-grid" data-testid="shop-home-video-theater">
                        {filteredVideos.map((video, index) => (
                            <article key={video.id} className="shop-home-video-card">
                                <button type="button" className="shop-home-video-poster" aria-label={`打开视频剧场：${video.title}`} onClick={() => setTheaterIndex(index)}>
                                    <img src={video.posterUrl} alt={video.title} loading="lazy" />
                                    <span className="shop-home-video-shade" aria-hidden="true" />
                                    <span className="shop-home-video-play" aria-hidden="true">
                                        <Play className="size-4 fill-current" />
                                    </span>
                                    <span className="shop-home-video-badge">{video.badge}</span>
                                    <span className="shop-home-video-duration">{video.durationText}</span>
                                </button>
                                <div className="shop-home-video-body">
                                    <div className="shop-home-video-meta">
                                        <span>{video.categoryLabel}</span>
                                        <span>·</span>
                                        <span>{video.aspectRatio}</span>
                                    </div>
                                    <h3 className="shop-home-video-title">{video.title}</h3>
                                    <p className="shop-home-video-hook">{video.hookLine}</p>
                                </div>
                            </article>
                        ))}
                    </div>
                </section>

                {/* 区块 4：最近 6 条电商项目（局部错误重试 / 3 步新手引导，不阻塞上方入口） */}
                <section className="shop-home-section" aria-labelledby="shop-home-recent-title">
                    <div className="shop-home-section-head">
                        <div className="shop-home-section-heading">
                            <h2 id="shop-home-recent-title" className="shop-home-section-title">
                                <FolderOpen className="size-4" aria-hidden />
                                <span>最近电商项目</span>
                            </h2>
                            <p className="shop-home-section-sub">展示最近 6 条商拍、详情页与视频创作记录</p>
                        </div>
                        <Link to="/shop/works" className="shop-home-section-link">
                            <span>查看全部作品</span>
                            <ArrowRight className="size-3.5" aria-hidden />
                        </Link>
                    </div>

                    {recentWorksQuery.isPending ? (
                        <div className="shop-home-recent-grid" aria-busy="true" aria-label="正在加载最近项目">
                            {Array.from({ length: 3 }, (_, idx) => (
                                <div key={idx} className="shop-home-onboarding-card">
                                    <Skeleton active paragraph={{ rows: 2 }} />
                                </div>
                            ))}
                        </div>
                    ) : recentWorksQuery.isError ? (
                        <div className="shop-home-retry-card" role="alert" data-testid="shop-home-recent-error">
                            <div className="shop-home-retry-copy">
                                <AlertCircle className="mt-0.5 size-5 shrink-0" aria-hidden />
                                <div>
                                    <p className="shop-home-retry-title">最近项目加载失败</p>
                                    <p className="shop-home-retry-desc">暂时无法读取历史项目列表，上方快捷入口与样片展厅可正常使用。</p>
                                </div>
                            </div>
                            <Button icon={<RefreshCw className="size-3.5" aria-hidden />} loading={recentWorksQuery.isFetching} onClick={() => void recentWorksQuery.refetch()}>
                                重新加载
                            </Button>
                        </div>
                    ) : recentWorks.length > 0 ? (
                        <div className="shop-home-recent-grid" data-testid="shop-home-recent-list">
                            {recentWorks.map((work) => (
                                <Link key={work.id} to={work.href || `/shop/works?highlight=${encodeURIComponent(work.id)}`} className="shop-home-recent-card">
                                    <div className="shop-home-recent-thumb">{work.thumbnailUrl ? <img src={work.thumbnailUrl} alt={work.title} loading="lazy" /> : <ImageIcon className="size-6" aria-hidden />}</div>
                                    <div className="shop-home-recent-info">
                                        <span className="shop-home-recent-title">{work.title}</span>
                                        <div className="shop-home-recent-meta">
                                            <span>{work.workType}</span>
                                            <span>{formatUpdatedAt(work.updatedAt)}</span>
                                        </div>
                                    </div>
                                </Link>
                            ))}
                        </div>
                    ) : (
                        <div className="shop-home-onboarding-grid" data-testid="shop-home-onboarding">
                            {onboardingSteps.map((step) => (
                                <div key={step.step} className="shop-home-onboarding-card">
                                    <span className="shop-home-onboarding-step">步骤 {step.step}</span>
                                    <h3 className="shop-home-onboarding-title">{step.title}</h3>
                                    <p className="shop-home-onboarding-desc">{step.description}</p>
                                    <div className="mt-auto pt-2">
                                        <Button size="small" onClick={() => navigate(step.to)}>
                                            {step.ctaLabel}
                                        </Button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </section>

                <SamplePreviewModal sample={previewSample} onClose={() => setPreviewSample(null)} onApplyPreset={(url) => navigate(url)} />
                <VideoTheaterModal videos={filteredVideos} activeIndex={theaterIndex} features={features} onClose={() => setTheaterIndex(-1)} onSelectIndex={setTheaterIndex} onNavigateTarget={(url) => navigate(url)} />
            </div>
        </WorkspacePage>
    );
}
