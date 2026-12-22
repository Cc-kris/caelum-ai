import { App, Button } from "antd";
import { ChevronLeft, ChevronRight, Clapperboard, Copy, Sparkles } from "lucide-react";
import { useEffect } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import type { CommerceFeatureFlags } from "@/lib/commerce-route-scope";

import { buildSamplePresetUrl, resolveVideoActionTarget, type ShowcaseSampleItem, type VideoTheaterItem } from "./shop-home-data";

export interface SamplePreviewModalProps {
    sample: ShowcaseSampleItem | null;
    onClose: () => void;
    onApplyPreset: (url: string) => void;
}

export function SamplePreviewModal({ sample, onClose, onApplyPreset }: SamplePreviewModalProps) {
    const { message } = App.useApp();

    const handleCopyPrompt = () => {
        if (!sample) return;
        void navigator.clipboard
            ?.writeText(sample.prompt)
            .then(() => message.success("已复制样片提示词"))
            .catch(() => message.warning("复制失败，请手动选中复制"));
    };

    return (
        <AppModal open={Boolean(sample)} onCancel={onClose} footer={null} width={860} centered flush title={null} aria-label={sample ? `样片预览：${sample.title}` : "样片预览"}>
            {sample ? (
                <div className="shop-home-modal-shell">
                    <div className="shop-home-modal-media">
                        <img src={sample.imageUrl} alt={sample.title} />
                    </div>
                    <div className="shop-home-modal-panel">
                        <div>
                            <div className="shop-home-modal-meta-row">
                                <span>{sample.categoryLabel}</span>
                                <span>·</span>
                                <span>{sample.aspectRatio}</span>
                                <span>·</span>
                                <span>{sample.resolution}</span>
                            </div>
                            <h3 className="mt-2 text-lg font-semibold leading-snug">{sample.title}</h3>
                            <div className="shop-home-sample-tags mt-2">
                                {sample.tags.map((tag) => (
                                    <span key={tag} className="shop-home-sample-tag">
                                        {tag}
                                    </span>
                                ))}
                            </div>
                        </div>
                        <p className="shop-home-modal-prompt">{sample.prompt}</p>
                        <div className="shop-home-modal-actions">
                            <Button icon={<Copy className="size-3.5" aria-hidden />} onClick={handleCopyPrompt}>
                                复制提示词
                            </Button>
                            <Button
                                type="primary"
                                icon={<Sparkles className="size-3.5" aria-hidden />}
                                onClick={() => {
                                    const url = buildSamplePresetUrl(sample);
                                    onClose();
                                    onApplyPreset(url);
                                }}
                            >
                                做同款
                            </Button>
                        </div>
                    </div>
                </div>
            ) : null}
        </AppModal>
    );
}

export interface VideoTheaterModalProps {
    videos: readonly VideoTheaterItem[];
    activeIndex: number;
    features: CommerceFeatureFlags;
    onClose: () => void;
    onSelectIndex: (nextIndex: number) => void;
    onNavigateTarget: (url: string) => void;
}

export function VideoTheaterModal({ videos, activeIndex, features, onClose, onSelectIndex, onNavigateTarget }: VideoTheaterModalProps) {
    const { message } = App.useApp();
    const activeVideo = activeIndex >= 0 && activeIndex < videos.length ? videos[activeIndex] : null;
    const actionTarget = activeVideo ? resolveVideoActionTarget(activeVideo, features) : null;

    useEffect(() => {
        if (!activeVideo || videos.length <= 1) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "ArrowLeft") {
                event.preventDefault();
                onSelectIndex((activeIndex - 1 + videos.length) % videos.length);
            } else if (event.key === "ArrowRight") {
                event.preventDefault();
                onSelectIndex((activeIndex + 1) % videos.length);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [activeIndex, activeVideo, onSelectIndex, videos.length]);

    const handleCopyScript = () => {
        if (!activeVideo) return;
        void navigator.clipboard
            ?.writeText(activeVideo.scriptPrompt)
            .then(() => message.success("已复制分镜脚本提示词"))
            .catch(() => message.warning("复制失败，请手动选中复制"));
    };

    return (
        <AppModal open={Boolean(activeVideo)} onCancel={onClose} footer={null} width={920} centered flush title={null} aria-label={activeVideo ? `视频剧场：${activeVideo.title}` : "视频剧场"}>
            {activeVideo ? (
                <div className="shop-home-modal-shell">
                    <div className="shop-home-modal-media">
                        <img src={activeVideo.posterUrl} alt={activeVideo.title} />
                        {videos.length > 1 ? (
                            <>
                                <button type="button" className="shop-home-theater-nav is-prev" aria-label="上一条爆款案例" onClick={() => onSelectIndex((activeIndex - 1 + videos.length) % videos.length)}>
                                    <ChevronLeft className="size-4" aria-hidden />
                                </button>
                                <button type="button" className="shop-home-theater-nav is-next" aria-label="下一条爆款案例" onClick={() => onSelectIndex((activeIndex + 1) % videos.length)}>
                                    <ChevronRight className="size-4" aria-hidden />
                                </button>
                            </>
                        ) : null}
                        <span className="shop-home-video-badge">{activeVideo.badge}</span>
                        <span className="shop-home-video-duration">
                            {activeVideo.aspectRatio} · {activeVideo.durationText}
                        </span>
                    </div>
                    <div className="shop-home-modal-panel">
                        <div>
                            <div className="shop-home-modal-meta-row">
                                <span>{activeVideo.categoryLabel}</span>
                                <span>·</span>
                                <span>时长 {activeVideo.durationText}</span>
                            </div>
                            <h3 className="mt-2 text-lg font-semibold leading-snug">{activeVideo.title}</h3>
                            <p className="mt-2 text-sm leading-relaxed text-[color:var(--shop-home-ink-secondary,inherit)]">{activeVideo.description}</p>
                        </div>
                        <p className="shop-home-modal-prompt">
                            <strong>爆款脚本结构：</strong>
                            {activeVideo.scriptPrompt}
                        </p>
                        <div className="shop-home-modal-actions">
                            <Button icon={<Copy className="size-3.5" aria-hidden />} onClick={handleCopyScript}>
                                复制脚本
                            </Button>
                            {actionTarget ? (
                                <Button
                                    type="primary"
                                    icon={<Clapperboard className="size-3.5" aria-hidden />}
                                    onClick={() => {
                                        onClose();
                                        onNavigateTarget(actionTarget.to);
                                    }}
                                >
                                    {actionTarget.label}
                                </Button>
                            ) : null}
                        </div>
                    </div>
                </div>
            ) : null}
        </AppModal>
    );
}
