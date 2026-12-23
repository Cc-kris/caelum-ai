import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Skeleton, Tag } from "antd";
import { Archive, Download, ExternalLink, RotateCcw, Send, X } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import { EmptyState } from "@/components/ui/product/empty-state";
import { openMarketingPublish } from "@/lib/marketing-navigation";
import { resourceFileUrl } from "@/services/api/resources";
import { getShopBatchDetail, retryFailedShopBatch, shopBatchDownloadUrl } from "@/services/api/shop-works";

import { MARKETING_MAX_IMAGES } from "./selection-guard";

export interface BatchDetailDrawerProps {
    batchId: string | null;
    onClose: () => void;
    onMutated?: () => void;
}

const STATUS_TAG_MAP: Record<string, { color: string; label: string }> = {
    pending: { color: "default", label: "待执行" },
    queued: { color: "processing", label: "排队中" },
    running: { color: "processing", label: "生成中" },
    succeeded: { color: "success", label: "已完成" },
    partial_failed: { color: "warning", label: "部分失败" },
    failed: { color: "error", label: "已失败" },
    canceled: { color: "default", label: "已取消" },
};

export function BatchDetailDrawer({ batchId, onClose, onMutated }: BatchDetailDrawerProps) {
    const navigate = useNavigate();
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const [retrying, setRetrying] = useState(false);

    const detailQuery = useQuery({
        queryKey: ["shop-batch-detail", batchId],
        queryFn: ({ signal }) => getShopBatchDetail(batchId!, signal),
        enabled: Boolean(batchId),
        staleTime: 10_000,
    });

    const batch = detailQuery.data?.batch;
    const items = detailQuery.data?.items ?? [];
    const succeededResourceIds = items.map((item) => item.outputResourceId?.trim() || "").filter(Boolean);

    const handleRetryFailed = async () => {
        if (!batchId || retrying) return;
        setRetrying(true);
        try {
            await retryFailedShopBatch(batchId);
            message.success("已提交失败条目重试");
            await queryClient.invalidateQueries({ queryKey: ["shop-batch-detail", batchId] });
            onMutated?.();
        } catch (error) {
            message.error(error instanceof Error && error.message ? error.message : "重试失败条目出错");
        } finally {
            setRetrying(false);
        }
    };

    const handleSendFirstNine = () => {
        const picked = succeededResourceIds.slice(0, MARKETING_MAX_IMAGES);
        if (picked.length === 0) return;
        openMarketingPublish(navigate, picked, {
            kind: "image",
            source: "shop_batch",
            title: batch?.title,
        });
    };

    const batchMeta = batch ? STATUS_TAG_MAP[batch.status] || { color: "default", label: batch.status } : null;

    return (
        <AppDrawer open={Boolean(batchId)} onClose={onClose} width="min(760px, 100vw)" flush title={null} closable={false} aria-label="批量生图批次详情">
            <div className="sw-drawer-shell">
                <header className="sw-drawer-header">
                    <div className="sw-drawer-title-group">
                        <span className="sw-drawer-eyebrow">
                            <Archive size={13} aria-hidden />
                            批量生图批次
                        </span>
                        <div className="sw-drawer-title-row">
                            <h2>{batch?.title || "批次详情"}</h2>
                            {batchMeta ? <Tag color={batchMeta.color}>{batchMeta.label}</Tag> : null}
                        </div>
                    </div>
                    <Button type="text" icon={<X size={18} aria-hidden />} onClick={onClose} aria-label="关闭批次详情" />
                </header>

                <div className="sw-drawer-body">
                    {detailQuery.isLoading ? (
                        <Skeleton active paragraph={{ rows: 6 }} />
                    ) : detailQuery.isError ? (
                        <Alert type="error" showIcon title="加载批次详情失败" description={detailQuery.error instanceof Error ? detailQuery.error.message : "请稍后重试"} />
                    ) : batch ? (
                        <>
                            <div className="sw-batch-summary">
                                <div className="sw-batch-stat">
                                    <span>总数</span>
                                    <strong>{batch.totalCount}</strong>
                                </div>
                                <div className="sw-batch-stat is-success">
                                    <span>成功</span>
                                    <strong>{batch.succeededCount}</strong>
                                </div>
                                <div className="sw-batch-stat is-danger">
                                    <span>失败</span>
                                    <strong>{batch.failedCount}</strong>
                                </div>
                                <div className="sw-batch-stat">
                                    <span>取消</span>
                                    <strong>{batch.canceledCount}</strong>
                                </div>
                            </div>

                            {items.length === 0 ? (
                                <EmptyState size="compact" title="该批次暂无明细项" />
                            ) : (
                                <div className="sw-batch-grid">
                                    {items.map((item) => {
                                        const itemMeta = STATUS_TAG_MAP[item.status] || { color: "default", label: item.status };
                                        const url = item.outputResourceId ? resourceFileUrl(item.outputResourceId) : "";
                                        return (
                                            <article key={item.id} className="sw-batch-item-card">
                                                <div className="sw-batch-item-media">
                                                    {url ? <img src={url} alt={item.productName || item.skuId || `条目 ${item.rowIndex + 1}`} loading="lazy" /> : <span className="sw-batch-item-placeholder">无成品图</span>}
                                                    <Tag color={itemMeta.color} className="sw-batch-item-tag">
                                                        {itemMeta.label}
                                                    </Tag>
                                                </div>
                                                <div className="sw-batch-item-info">
                                                    <strong title={item.productName || item.skuId || `第 ${item.rowIndex + 1} 条`}>{item.productName || item.skuId || `第 ${item.rowIndex + 1} 条`}</strong>
                                                    {item.errorMessage ? (
                                                        <p className="sw-batch-item-err" title={item.errorMessage}>
                                                            {item.errorMessage}
                                                        </p>
                                                    ) : item.prompt ? (
                                                        <p className="sw-batch-item-prompt" title={item.prompt}>
                                                            {item.prompt}
                                                        </p>
                                                    ) : null}
                                                    {url ? (
                                                        <div className="sw-batch-item-actions">
                                                            <a href={url} target="_blank" rel="noreferrer">
                                                                <Button size="small" type="text" icon={<ExternalLink size={13} aria-hidden />}>
                                                                    查看原图
                                                                </Button>
                                                            </a>
                                                            <a href={url} download={`${item.skuId || item.id}.png`}>
                                                                <Button size="small" type="text" icon={<Download size={13} aria-hidden />}>
                                                                    下载
                                                                </Button>
                                                            </a>
                                                        </div>
                                                    ) : null}
                                                </div>
                                            </article>
                                        );
                                    })}
                                </div>
                            )}
                        </>
                    ) : null}
                </div>

                <footer className="sw-drawer-footer">
                    <div className="sw-drawer-footer-left">
                        {batch && batch.failedCount > 0 ? (
                            <Button icon={<RotateCcw size={14} aria-hidden />} loading={retrying} onClick={handleRetryFailed}>
                                重试失败项（{batch.failedCount}）
                            </Button>
                        ) : null}
                    </div>
                    <div className="sw-drawer-footer-right">
                        {succeededResourceIds.length > 0 ? (
                            <Button icon={<Send size={14} aria-hidden />} onClick={handleSendFirstNine}>
                                发前 {Math.min(MARKETING_MAX_IMAGES, succeededResourceIds.length)} 张至营销台
                            </Button>
                        ) : null}
                        {batch && batch.succeededCount > 0 ? (
                            <a href={shopBatchDownloadUrl(batch.id)} download={`shop-batch-${batch.id}.zip`}>
                                <Button type="primary" icon={<Download size={14} aria-hidden />}>
                                    整批 ZIP 下载
                                </Button>
                            </a>
                        ) : null}
                    </div>
                </footer>
            </div>
        </AppDrawer>
    );
}
