import { useQuery } from "@tanstack/react-query";
import { Button, Skeleton } from "antd";
import { AlertTriangle, Clock, Download, Film, History, ImagePlus, Layers, LoaderCircle, RefreshCw, RotateCcw } from "lucide-react";
import { useState } from "react";

import { WorkspaceErrorState, WorkspaceState } from "@/components/layout/workspace-state";
import { AppModal } from "@/components/ui/product/app-modal";
import { formatCredits } from "@/constant/credits";
import { resourceFileUrl } from "@/services/api/resources";
import { listShopImageRecords, type ShopImageExecutionRecord, type ShopImageMode } from "@/services/api/shop-image";
import { useUserStore } from "@/stores/use-user-store";

import { SHOP_IMAGE_MODE_MAP, SHOP_IMAGE_MODES, isShopImageMode } from "./shop-image-config";

const RECORD_PAGE_SIZE = 18;

export interface ShopImageRecordsPanelProps {
    readOnly: boolean;
    onReuse: (record: ShopImageExecutionRecord) => void;
    onUseAsReference: (record: ShopImageExecutionRecord) => void;
    onSendToDetail: (resourceId: string) => void;
    onSendToVideo: (resourceId: string) => void;
}

const STATUS_LABELS: Record<string, string> = {
    pending: "排队中",
    queued: "已入队",
    running: "生成中",
    succeeded: "已完成",
    failed: "失败",
    canceled: "已取消",
};

function formatTime(value?: string): string {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    const hour = String(date.getHours()).padStart(2, "0");
    const minute = String(date.getMinutes()).padStart(2, "0");
    return `${month}-${day} ${hour}:${minute}`;
}

function recordModeLabel(mode?: string): string {
    if (isShopImageMode(mode)) return SHOP_IMAGE_MODE_MAP[mode].shortLabel;
    return mode || "生图";
}

function triggerDownload(resourceId: string, filename: string) {
    const link = document.createElement("a");
    link.href = `${resourceFileUrl(resourceId)}?download=1`;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}

export function ShopImageRecordsPanel({ readOnly, onReuse, onUseAsReference, onSendToDetail, onSendToVideo }: ShopImageRecordsPanelProps) {
    const userId = useUserStore((state) => state.user?.id || "");
    const [modeFilter, setModeFilter] = useState<ShopImageMode | "all">("all");
    const [page, setPage] = useState(1);
    const [preview, setPreview] = useState<ShopImageExecutionRecord | null>(null);

    const recordsQuery = useQuery({
        queryKey: ["shop-image-records", userId, modeFilter, page],
        queryFn: ({ signal }) =>
            listShopImageRecords(
                {
                    mode: modeFilter === "all" ? undefined : modeFilter,
                    page,
                    pageSize: RECORD_PAGE_SIZE,
                },
                signal,
            ),
        refetchInterval: (query) => {
            const list = query.state.data?.records ?? [];
            const hasActive = list.some((item) => item.status === "pending" || item.status === "queued" || item.status === "running");
            return hasActive ? 4000 : false;
        },
        staleTime: 10_000,
    });

    const records = recordsQuery.data?.records ?? [];
    const total = recordsQuery.data?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / RECORD_PAGE_SIZE));

    return (
        <section className="shop-image-panel shop-image-records-panel" aria-labelledby="shop-image-records-heading">
            <div className="shop-image-records-head">
                <h2 id="shop-image-records-heading" className="shop-image-records-title">
                    <History className="size-4" aria-hidden />
                    <span>生图记录与复用</span>
                    {total > 0 ? <span className="shop-image-hint">({total})</span> : null}
                </h2>
                <Button size="small" icon={<RefreshCw className="size-3.5" aria-hidden />} loading={recordsQuery.isFetching} onClick={() => void recordsQuery.refetch()}>
                    刷新
                </Button>
            </div>

            <div className="shop-image-chip-row" role="group" aria-label="按模式筛选生图记录">
                <button
                    type="button"
                    className="shop-image-chip"
                    aria-pressed={modeFilter === "all"}
                    onClick={() => {
                        setModeFilter("all");
                        setPage(1);
                    }}
                >
                    全部
                </button>
                {SHOP_IMAGE_MODES.map((spec) => (
                    <button
                        key={spec.mode}
                        type="button"
                        className="shop-image-chip"
                        aria-pressed={modeFilter === spec.mode}
                        onClick={() => {
                            setModeFilter(spec.mode);
                            setPage(1);
                        }}
                    >
                        {spec.shortLabel}
                    </button>
                ))}
            </div>

            <div className="shop-image-records-body">
                {recordsQuery.isError ? (
                    <WorkspaceErrorState compact title="生图记录加载失败" description={recordsQuery.error instanceof Error ? recordsQuery.error.message : undefined} onRetry={() => void recordsQuery.refetch()} />
                ) : recordsQuery.isPending ? (
                    <div className="shop-image-records-grid">
                        {Array.from({ length: 6 }, (_, index) => (
                            <div key={index} className="shop-image-record-card" style={{ padding: 12 }}>
                                <Skeleton active paragraph={{ rows: 3 }} />
                            </div>
                        ))}
                    </div>
                ) : records.length === 0 ? (
                    <WorkspaceState
                        compact
                        icon="assets"
                        title="暂无商业生图记录"
                        description={modeFilter === "all" ? "在左侧配置素材与参数并提交任务后，生成进度与成品会实时汇总在这里。" : `「${SHOP_IMAGE_MODE_MAP[modeFilter].label}」下暂无记录，可切换筛选或发起新任务。`}
                    />
                ) : (
                    <>
                        <div className="shop-image-records-grid" data-testid="shop-image-records-list">
                            {records.map((record) => {
                                const hasOutput = record.status === "succeeded" && Boolean(record.resourceId);
                                const isActive = record.status === "pending" || record.status === "queued" || record.status === "running";
                                const statusLabel = STATUS_LABELS[record.status] || record.status;
                                const statusClass = record.status === "succeeded" ? "is-succeeded" : record.status === "failed" ? "is-failed" : "";
                                return (
                                    <article key={record.id} className="shop-image-record-card">
                                        <button
                                            type="button"
                                            className="shop-image-record-media"
                                            aria-label={hasOutput ? `查看大图：${record.prompt || record.id}` : statusLabel}
                                            onClick={() => (hasOutput ? setPreview(record) : undefined)}
                                            style={{ cursor: hasOutput ? "pointer" : "default" }}
                                        >
                                            {hasOutput && record.resourceId ? (
                                                <img src={resourceFileUrl(record.resourceId)} alt={record.prompt || "商业生图结果"} loading="lazy" />
                                            ) : isActive ? (
                                                <div className="shop-image-record-placeholder">
                                                    <LoaderCircle className="size-6 animate-spin" aria-hidden />
                                                    <span>{statusLabel}</span>
                                                </div>
                                            ) : (
                                                <div className="shop-image-record-placeholder">
                                                    <AlertTriangle className="size-6" style={{ color: record.status === "failed" ? "var(--si-danger)" : undefined }} aria-hidden />
                                                    <span>{record.errorMessage || statusLabel}</span>
                                                </div>
                                            )}
                                            <span className={`shop-image-record-status ${statusClass}`}>
                                                {isActive ? <Clock className="size-3" aria-hidden /> : null}
                                                {statusLabel}
                                            </span>
                                            <span className="shop-image-record-mode">{recordModeLabel(record.mode)}</span>
                                        </button>

                                        <div className="shop-image-record-body">
                                            <p className="shop-image-record-prompt" title={record.prompt || ""}>
                                                {record.prompt || "（使用默认模式提示词）"}
                                            </p>
                                            <div className="shop-image-record-meta">
                                                <span>{[record.ratio, record.resolution].filter(Boolean).join(" · ") || "默认规格"}</span>
                                                <span>{formatTime(record.createdAt)}</span>
                                            </div>
                                            <div className="shop-image-record-actions">
                                                <button type="button" className="shop-image-record-action-btn" disabled={readOnly} onClick={() => onReuse(record)}>
                                                    <RotateCcw className="size-3" aria-hidden />
                                                    复用参数
                                                </button>
                                                <button type="button" className="shop-image-record-action-btn" disabled={readOnly || !hasOutput} onClick={() => onUseAsReference(record)}>
                                                    <ImagePlus className="size-3" aria-hidden />
                                                    设为参考
                                                </button>
                                                <button type="button" className="shop-image-record-action-btn" disabled={!hasOutput} onClick={() => (record.resourceId ? onSendToDetail(record.resourceId) : undefined)}>
                                                    <Layers className="size-3" aria-hidden />
                                                    详情页
                                                </button>
                                                <button type="button" className="shop-image-record-action-btn" disabled={!hasOutput} onClick={() => (record.resourceId ? onSendToVideo(record.resourceId) : undefined)}>
                                                    <Film className="size-3" aria-hidden />
                                                    转视频
                                                </button>
                                            </div>
                                            {hasOutput && record.resourceId ? (
                                                <Button size="small" block icon={<Download className="size-3.5" aria-hidden />} onClick={() => triggerDownload(record.resourceId!, `caelum-shop-${record.mode || "image"}-${record.id.slice(0, 8)}.png`)}>
                                                    下载原图
                                                </Button>
                                            ) : null}
                                        </div>
                                    </article>
                                );
                            })}
                        </div>

                        {totalPages > 1 ? (
                            <div className="shop-image-records-footer" style={{ gap: 10 }}>
                                <Button size="small" disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>
                                    上一页
                                </Button>
                                <span className="shop-image-hint" style={{ alignSelf: "center" }}>
                                    第 {page} / {totalPages} 页
                                </span>
                                <Button size="small" disabled={page >= totalPages} onClick={() => setPage((current) => Math.min(totalPages, current + 1))}>
                                    下一页
                                </Button>
                            </div>
                        ) : null}
                    </>
                )}
            </div>

            <AppModal open={Boolean(preview)} title={null} footer={null} centered width="min(960px, calc(100vw - 32px))" onCancel={() => setPreview(null)} flush>
                {preview && preview.resourceId ? (
                    <div className="shop-image-preview-modal">
                        <div className="shop-image-preview-stage">
                            <img src={resourceFileUrl(preview.resourceId)} alt={preview.prompt || "生成结果预览"} />
                        </div>
                        <aside className="shop-image-preview-side">
                            <div>
                                <div className="shop-image-eyebrow">{recordModeLabel(preview.mode)}</div>
                                <h3 style={{ margin: "10px 0 0", fontSize: "var(--fs-title)", fontWeight: 650 }}>生成详情</h3>
                                <p style={{ margin: "6px 0 0", color: "var(--si-ink-muted)", fontSize: "var(--fs-caption)" }}>{[preview.ratio, preview.resolution, formatTime(preview.createdAt)].filter(Boolean).join(" · ")}</p>
                            </div>
                            <div className="shop-image-field">
                                <span className="shop-image-label">提示词</span>
                                <p style={{ margin: 0, fontSize: "var(--fs-caption)", lineHeight: 1.55, color: "var(--si-ink-secondary)" }}>{preview.prompt || "（默认提示词）"}</p>
                            </div>
                            {preview.unitMicrocredits > 0 ? <div className="shop-image-hint">单张消耗：{formatCredits(preview.unitMicrocredits, 6)} 积分</div> : null}
                            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: "auto" }}>
                                <Button
                                    type="primary"
                                    disabled={readOnly}
                                    icon={<RotateCcw className="size-4" aria-hidden />}
                                    onClick={() => {
                                        onReuse(preview);
                                        setPreview(null);
                                    }}
                                >
                                    复用参数到左侧
                                </Button>
                                <Button
                                    disabled={readOnly}
                                    icon={<ImagePlus className="size-4" aria-hidden />}
                                    onClick={() => {
                                        onUseAsReference(preview);
                                        setPreview(null);
                                    }}
                                >
                                    设为参考图
                                </Button>
                                <Button
                                    icon={<Layers className="size-4" aria-hidden />}
                                    onClick={() => {
                                        onSendToDetail(preview.resourceId!);
                                        setPreview(null);
                                    }}
                                >
                                    转入详情页
                                </Button>
                                <Button
                                    icon={<Film className="size-4" aria-hidden />}
                                    onClick={() => {
                                        onSendToVideo(preview.resourceId!);
                                        setPreview(null);
                                    }}
                                >
                                    转入视频复刻
                                </Button>
                                <Button icon={<Download className="size-4" aria-hidden />} onClick={() => triggerDownload(preview.resourceId!, `caelum-shop-${preview.mode || "image"}-${preview.id.slice(0, 8)}.png`)}>
                                    下载原图
                                </Button>
                            </div>
                        </aside>
                    </div>
                ) : null}
            </AppModal>
        </section>
    );
}
