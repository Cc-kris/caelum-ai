import { useQuery } from "@tanstack/react-query";
import { App, Button, Skeleton, Tag } from "antd";
import { AlertTriangle, Check, Copy, FileText, Repeat2, Sparkles, Star, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import { EmptyState } from "@/components/ui/product/empty-state";
import { ApiError } from "@/services/api/request";
import { douyinCategoryLabel, douyinHotMediaUrl, formatDouyinCount, formatDouyinDuration, getDouyinAnalysis, parseDouyinAnalysis, resolveDouyinCoverCandidates, type DouyinHotItem } from "@/services/api/douyin";

import { HotCoverImage } from "./hot-cover-image";

export interface HotDetailDrawerProps {
    item: DouyinHotItem | null;
    bookmarkPending: boolean;
    onClose: () => void;
    onToggleBookmark: (item: DouyinHotItem) => void;
}

function formatPublishedDate(value?: string): string {
    if (!value) return "—";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return "—";
    const yyyy = parsed.getFullYear();
    const mm = String(parsed.getMonth() + 1).padStart(2, "0");
    const dd = String(parsed.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
}

export function HotDetailDrawer({ item, bookmarkPending, onClose, onToggleBookmark }: HotDetailDrawerProps) {
    const navigate = useNavigate();
    const { message } = App.useApp();
    const [mediaFailed, setMediaFailed] = useState(false);
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        setMediaFailed(false);
        setCopied(false);
    }, [item?.id]);

    const analysisQuery = useQuery({
        queryKey: ["douyin-hot-analysis", item?.id],
        queryFn: ({ signal }) => getDouyinAnalysis(item!.id, signal),
        enabled: Boolean(item?.id),
        retry: false,
        staleTime: 60_000,
    });

    const isAnalysisMissing = analysisQuery.isError && analysisQuery.error instanceof ApiError && analysisQuery.error.status === 404;
    const parsed = useMemo(() => parseDouyinAnalysis(analysisQuery.data), [analysisQuery.data]);
    const hasStructuredAnalysis = Boolean(parsed.summary || parsed.hooks.length > 0 || parsed.sellingPoints.length > 0 || parsed.transcript || parsed.metrics.length > 0);
    const posterUrl = useMemo(() => (item ? resolveDouyinCoverCandidates(item)[0] : undefined), [item]);

    const copyText = useMemo(() => {
        if (!item) return "";
        const sections: string[] = [];
        if (parsed.summary) sections.push(`核心摘要\n${parsed.summary}`);
        if (parsed.hooks.length > 0) sections.push(`黄金 3 秒钩子\n${parsed.hooks.map((h, i) => `${i + 1}. ${h}`).join("\n")}`);
        if (parsed.sellingPoints.length > 0) sections.push(`卖点节奏\n${parsed.sellingPoints.map((s, i) => `${i + 1}. ${s}`).join("\n")}`);
        if (parsed.transcript) sections.push(`口播全文\n${parsed.transcript}`);
        return sections.join("\n\n");
    }, [item, parsed]);

    const handleCopy = async () => {
        if (!copyText) return;
        try {
            await navigator.clipboard.writeText(copyText);
            setCopied(true);
            message.success("已复制拆解内容");
            window.setTimeout(() => setCopied(false), 1800);
        } catch {
            message.warning("当前环境不支持自动复制，请手动选择复制");
        }
    };

    const handleGoVideo = () => {
        if (!item) return;
        navigate(`/shop/video?douyinItemId=${encodeURIComponent(item.id)}`);
    };

    const handleGoScript = () => {
        if (!item) return;
        navigate(`/shop/script?douyinItemId=${encodeURIComponent(item.id)}`);
    };

    const durationLabel = item ? formatDouyinDuration(item.durationMs) : "";

    return (
        <AppDrawer
            open={Boolean(item)}
            onClose={onClose}
            title={item ? item.title || "爆款视频详情" : "爆款视频详情"}
            width={640}
            flush
            extra={
                item ? (
                    <Button size="small" icon={<Star size={14} fill={item.bookmarked ? "currentColor" : "none"} aria-hidden="true" />} loading={bookmarkPending} aria-pressed={Boolean(item.bookmarked)} onClick={() => onToggleBookmark(item)}>
                        {item.bookmarked ? "已收藏" : "收藏"}
                    </Button>
                ) : null
            }
        >
            {item ? (
                <div className="shop-hot-drawer-shell">
                    <div className="shop-hot-drawer-body">
                        <div className="flex flex-wrap items-center gap-2">
                            <Tag>{douyinCategoryLabel(item.category)}</Tag>
                            {item.authorName ? <span className="text-caption text-muted-foreground">@{item.authorName}</span> : null}
                            {durationLabel ? <span className="text-caption text-muted-foreground tabular-nums">时长 {durationLabel}</span> : null}
                            <span className="text-caption text-muted-foreground tabular-nums">发布于 {formatPublishedDate(item.publishedAt)}</span>
                        </div>

                        {mediaFailed ? (
                            <div className="shop-hot-media-expired" role="alert">
                                <div className="shop-hot-media-expired-cover">
                                    <HotCoverImage item={item} iconSize={28} />
                                </div>
                                <div className="inline-flex items-center gap-1.5 text-body font-semibold text-foreground">
                                    <AlertTriangle size={16} aria-hidden="true" />
                                    <span className="shop-hot-media-expired-title">原视频链接已失效，可查看图文拆解或本地上传复刻</span>
                                </div>
                                <p className="shop-hot-media-expired-desc">上游播放地址可能已过期或暂不可访问，下方 AI 拆解与历史元数据仍可正常使用。</p>
                                <Button size="small" icon={<Upload size={14} aria-hidden="true" />} onClick={handleGoVideo}>
                                    前往本地上传复刻
                                </Button>
                            </div>
                        ) : (
                            <div className="shop-hot-player-box">
                                <video key={item.id} className="shop-hot-player-video" src={douyinHotMediaUrl(item.id)} poster={posterUrl} controls playsInline preload="metadata" onError={() => setMediaFailed(true)} />
                            </div>
                        )}

                        <div className="shop-hot-drawer-metrics">
                            <div className="shop-hot-metric">
                                <span className="shop-hot-metric-label">销量分</span>
                                <span className="shop-hot-metric-value">{formatDouyinCount(item.salesScore)}</span>
                            </div>
                            <div className="shop-hot-metric">
                                <span className="shop-hot-metric-label">点赞数</span>
                                <span className="shop-hot-metric-value">{formatDouyinCount(item.diggCount)}</span>
                            </div>
                            <div className="shop-hot-metric">
                                <span className="shop-hot-metric-label">评论数</span>
                                <span className="shop-hot-metric-value">{formatDouyinCount(item.commentCount)}</span>
                            </div>
                            <div className="shop-hot-metric">
                                <span className="shop-hot-metric-label">分享数</span>
                                <span className="shop-hot-metric-value">{formatDouyinCount(item.shareCount)}</span>
                            </div>
                        </div>

                        <section className="shop-hot-drawer-section" aria-label="AI 结构化拆解报告">
                            <div className="shop-hot-drawer-section-head">
                                <h3>
                                    <Sparkles size={16} aria-hidden="true" />
                                    AI 爆款结构化拆解
                                </h3>
                                {copyText ? (
                                    <Button size="small" icon={copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} onClick={() => void handleCopy()}>
                                        {copied ? "已复制" : "复制拆解"}
                                    </Button>
                                ) : null}
                            </div>

                            {analysisQuery.isLoading ? (
                                <div className="shop-hot-analysis-block">
                                    <Skeleton active paragraph={{ rows: 5 }} title={false} />
                                </div>
                            ) : isAnalysisMissing || (!analysisQuery.isError && !hasStructuredAnalysis) ? (
                                <div className="shop-hot-empty-card">
                                    <EmptyState size="compact" icon={FileText} title="暂未生成 AI 拆解报告" description="你仍可直接点击下方按钮进行 1:1 换品复刻或拆解为带货剧本。" />
                                </div>
                            ) : analysisQuery.isError ? (
                                <div className="shop-hot-analysis-block" role="alert">
                                    <p className="m-0 text-caption text-muted-foreground">{analysisQuery.error instanceof Error ? analysisQuery.error.message : "读取拆解报告失败，请稍后重试。"}</p>
                                    <div>
                                        <Button size="small" onClick={() => void analysisQuery.refetch()}>
                                            重试加载
                                        </Button>
                                    </div>
                                </div>
                            ) : (
                                <div className="flex flex-col gap-3">
                                    {parsed.summary ? (
                                        <div className="shop-hot-analysis-block">
                                            <h4>核心看点摘要</h4>
                                            <p className="shop-hot-transcript">{parsed.summary}</p>
                                        </div>
                                    ) : null}

                                    <div className="shop-hot-analysis-block">
                                        <h4>黄金 3 秒钩子</h4>
                                        {parsed.hooks.length > 0 ? (
                                            <ul className="shop-hot-analysis-list">
                                                {parsed.hooks.map((hook, index) => (
                                                    <li key={`hook-${index}`}>{hook}</li>
                                                ))}
                                            </ul>
                                        ) : (
                                            <p className="m-0 text-caption text-muted-foreground">暂无黄金 3 秒钩子记录。</p>
                                        )}
                                    </div>

                                    <div className="shop-hot-analysis-block">
                                        <h4>卖点节奏</h4>
                                        {parsed.sellingPoints.length > 0 ? (
                                            <ul className="shop-hot-analysis-list">
                                                {parsed.sellingPoints.map((point, index) => (
                                                    <li key={`point-${index}`}>{point}</li>
                                                ))}
                                            </ul>
                                        ) : (
                                            <p className="m-0 text-caption text-muted-foreground">暂无卖点节奏拆解记录。</p>
                                        )}
                                    </div>

                                    <div className="shop-hot-analysis-block">
                                        <h4>口播全文</h4>
                                        {parsed.transcript ? <p className="shop-hot-transcript">{parsed.transcript}</p> : <p className="m-0 text-caption text-muted-foreground">暂无口播全文，可在拆解为带货剧本时补充文案。</p>}
                                    </div>

                                    {parsed.metrics.length > 0 ? (
                                        <div className="shop-hot-analysis-block">
                                            <h4>分析指标</h4>
                                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                                {parsed.metrics.map((metric) => (
                                                    <div key={metric.label} className="shop-hot-metric">
                                                        <span className="shop-hot-metric-label">{metric.label}</span>
                                                        <span className="shop-hot-metric-value">{metric.value}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    ) : null}
                                </div>
                            )}
                        </section>
                    </div>

                    <footer className="shop-hot-drawer-footer">
                        <Button onClick={onClose}>关闭</Button>
                        <div className="flex flex-wrap items-center gap-2">
                            <Button icon={<FileText size={15} aria-hidden="true" />} onClick={handleGoScript}>
                                拆解为带货剧本
                            </Button>
                            <Button type="primary" icon={<Repeat2 size={15} aria-hidden="true" />} onClick={handleGoVideo}>
                                1:1 换品复刻
                            </Button>
                        </div>
                    </footer>
                </div>
            ) : null}
        </AppDrawer>
    );
}
