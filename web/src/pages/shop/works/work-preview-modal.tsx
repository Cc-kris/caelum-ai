import { Button, Segmented, Tag } from "antd";
import { Download, ExternalLink, Send, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";

import { AppModal } from "@/components/ui/product/app-modal";
import { openMarketingPublish } from "@/lib/marketing-navigation";
import { resourceFileUrl } from "@/services/api/resources";
import type { ShopWorkItem } from "@/services/api/shop-works";

import { classifyShopWorkMedia, resolveShopWorkPrimaryResourceId } from "./selection-guard";

export interface WorkPreviewModalProps {
    item: ShopWorkItem | null;
    onClose: () => void;
}

export function WorkPreviewModal({ item, onClose }: WorkPreviewModalProps) {
    const navigate = useNavigate();
    const [streamMode, setStreamMode] = useState<"merged" | "comparison">("merged");

    useEffect(() => {
        if (!item) return;
        setStreamMode(item.mergedResourceId ? "merged" : "comparison");
    }, [item]);

    if (!item) return null;

    const mediaKind = classifyShopWorkMedia(item);
    const hasBothStreams = Boolean(item.mergedResourceId && item.comparisonResourceId);
    const activeResourceId =
        item.sourceType === "video_replication"
            ? streamMode === "comparison" && item.comparisonResourceId
                ? item.comparisonResourceId
                : item.mergedResourceId || item.comparisonResourceId || item.resourceId || ""
            : resolveShopWorkPrimaryResourceId(item);
    const activeUrl = activeResourceId ? resourceFileUrl(activeResourceId) : "";

    return (
        <AppModal open={Boolean(item)} onCancel={onClose} footer={null} width="min(920px, calc(100vw - 32px))" centered flush aria-label={`作品预览：${item.title}`}>
            <div className="sw-preview-modal">
                <header className="sw-preview-head">
                    <div className="sw-preview-title">
                        <h3>{item.title}</h3>
                        <Tag>{item.sourceType}</Tag>
                    </div>
                    <Button type="text" icon={<X size={18} aria-hidden />} onClick={onClose} aria-label="关闭预览" />
                </header>

                {item.sourceType === "video_replication" && hasBothStreams ? (
                    <div className="sw-preview-switcher">
                        <Segmented
                            value={streamMode}
                            onChange={(val) => setStreamMode(val as "merged" | "comparison")}
                            options={[
                                { value: "merged", label: "复刻成片" },
                                { value: "comparison", label: "对比预览" },
                            ]}
                        />
                    </div>
                ) : null}

                <div className="sw-preview-stage">
                    {activeUrl ? mediaKind === "video" ? <video key={activeUrl} src={activeUrl} controls playsInline autoPlay={false} /> : <img src={activeUrl} alt={item.title} /> : <div className="sw-preview-empty">暂无可预览的媒体文件</div>}
                </div>

                <footer className="sw-preview-footer">
                    {item.href ? (
                        <Link to={item.href}>
                            <Button icon={<ExternalLink size={14} aria-hidden />}>打开来源工作台</Button>
                        </Link>
                    ) : null}
                    {activeUrl ? (
                        <a href={activeUrl} download={`${item.title || item.id}.${mediaKind === "video" ? "mp4" : "png"}`}>
                            <Button icon={<Download size={14} aria-hidden />}>下载</Button>
                        </a>
                    ) : null}
                    {activeResourceId ? (
                        <Button
                            type="primary"
                            icon={<Send size={14} aria-hidden />}
                            onClick={() =>
                                openMarketingPublish(navigate, [activeResourceId], {
                                    kind: mediaKind === "video" ? "video" : "image",
                                    source: item.sourceType || "shop_works",
                                    title: item.title,
                                })
                            }
                        >
                            发送至营销发布工作台
                        </Button>
                    ) : null}
                </footer>
            </div>
        </AppModal>
    );
}
