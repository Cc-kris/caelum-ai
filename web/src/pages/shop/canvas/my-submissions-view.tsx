import { Button, Skeleton, Tag } from "antd";
import { AlertCircle, Copy, Plus, Workflow } from "lucide-react";

import { WorkspaceErrorState } from "@/components/layout/workspace-state";
import { EmptyState } from "@/components/ui/product/empty-state";
import { parseShopWorkflowTags, shopWorkflowStatusLabel, summarizeShopWorkflowSnapshot, type ShopWorkflowSubmission } from "@/services/api/shop-workflows";

const STATUS_TAG_COLOR: Record<ShopWorkflowSubmission["status"], string> = {
    pending: "gold",
    approved: "green",
    rejected: "red",
    offline: "default",
};

function formatDateTime(value?: string): string {
    if (!value) return "-";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    const yyyy = parsed.getFullYear();
    const mm = String(parsed.getMonth() + 1).padStart(2, "0");
    const dd = String(parsed.getDate()).padStart(2, "0");
    const hh = String(parsed.getHours()).padStart(2, "0");
    const min = String(parsed.getMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export interface MySubmissionsViewProps {
    items: ShopWorkflowSubmission[];
    loading: boolean;
    errorMessage?: string;
    cloningKey: string;
    onRetry: () => void;
    onOpenSubmit: () => void;
    onUseApproved: (submission: ShopWorkflowSubmission) => void;
}

export function MySubmissionsView({ items, loading, errorMessage, cloningKey, onRetry, onOpenSubmit, onUseApproved }: MySubmissionsViewProps) {
    if (loading) {
        return (
            <div className="shop-canvas-sub-list" aria-busy="true" aria-label="正在加载投稿记录">
                {[0, 1, 2].map((index) => (
                    <div key={index} className="shop-canvas-sub-card">
                        <Skeleton active paragraph={{ rows: 2 }} title={{ width: "40%" }} />
                    </div>
                ))}
            </div>
        );
    }

    if (errorMessage) {
        return <WorkspaceErrorState title="读取我的投稿失败" description={errorMessage} actionLabel="重试" onRetry={onRetry} />;
    }

    if (!items.length) {
        return (
            <EmptyState
                icon={Workflow}
                title="还没有投稿记录"
                description="把你沉淀好的电商画布工作流投稿到广场，过审后可被团队与更多商家一键复用。"
                action={
                    <Button type="primary" icon={<Plus className="size-4" aria-hidden />} onClick={onOpenSubmit}>
                        投稿我的工作流
                    </Button>
                }
            />
        );
    }

    return (
        <div className="shop-canvas-sub-list">
            {items.map((sub) => {
                const tags = parseShopWorkflowTags(sub.tagsJson);
                const summary = summarizeShopWorkflowSnapshot(sub.snapshotJson);
                const subKey = `sub:${sub.id}`;
                const busy = cloningKey === subKey;
                return (
                    <article key={sub.id} className="shop-canvas-sub-card">
                        <div className="shop-canvas-sub-main">
                            <div className="shop-canvas-sub-head">
                                <h3 className="shop-canvas-sub-title">{sub.title}</h3>
                                <Tag color={STATUS_TAG_COLOR[sub.status]}>{shopWorkflowStatusLabel[sub.status]}</Tag>
                                <Tag>{sub.category}</Tag>
                            </div>

                            {sub.description ? <p className="shop-canvas-sub-desc">{sub.description}</p> : null}

                            {tags.length ? (
                                <div className="shop-canvas-drawer-tags">
                                    {tags.map((tag) => (
                                        <span key={tag} className="shop-canvas-tag">
                                            {tag}
                                        </span>
                                    ))}
                                </div>
                            ) : null}

                            {sub.reviewNote ? (
                                <div className="shop-canvas-sub-note" role="note">
                                    <span className="inline-flex items-center gap-1 font-medium">
                                        <AlertCircle className="size-3.5" aria-hidden />
                                        {sub.status === "rejected" ? "驳回原因：" : "审核说明："}
                                    </span>
                                    <span>{sub.reviewNote}</span>
                                </div>
                            ) : null}

                            <div className="shop-canvas-sub-meta">
                                <span>{summary.nodeCount} 节点</span>
                                <span>{summary.connectionCount} 连线</span>
                                <span>{sub.useCount} 次使用</span>
                                <span>提交于 {formatDateTime(sub.createdAt)}</span>
                                {sub.reviewedAt ? <span>审核于 {formatDateTime(sub.reviewedAt)}</span> : null}
                            </div>
                        </div>

                        <div className="shop-canvas-sub-actions">
                            {sub.status === "approved" ? (
                                <Button type="primary" icon={<Copy className="size-4" aria-hidden />} loading={busy} disabled={Boolean(cloningKey)} onClick={() => onUseApproved(sub)}>
                                    立即使用
                                </Button>
                            ) : null}
                        </div>
                    </article>
                );
            })}
        </div>
    );
}
