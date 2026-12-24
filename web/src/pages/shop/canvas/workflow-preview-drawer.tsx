import { Button, Tag } from "antd";
import { ArrowRight, CheckCircle2, Copy, GitBranch, Layers, Sparkles, Workflow } from "lucide-react";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import type { ShopWorkflowItem } from "@/services/api/shop-workflows";

export interface WorkflowPreviewDrawerProps {
    item: ShopWorkflowItem | null;
    cloning: boolean;
    onClose: () => void;
    onUse: (item: ShopWorkflowItem) => void;
}

export function WorkflowPreviewDrawer({ item, cloning, onClose, onUse }: WorkflowPreviewDrawerProps) {
    const coverSrc = item?.coverUrl || item?.coverThumbnailUrl;
    const outputCount = item ? Math.max(1, item.nodeCount - 1) : 0;

    return (
        <AppDrawer open={Boolean(item)} onClose={onClose} title={item?.title ?? "工作流预览"} size={520} flush mask={{ closable: !cloning }} closable={!cloning} keyboard={!cloning}>
            {item ? (
                <div className="shop-canvas-drawer-shell">
                    <div className="shop-canvas-drawer-body">
                        <div className="shop-canvas-drawer-cover">
                            {coverSrc ? (
                                <img src={coverSrc} alt={item.title} />
                            ) : (
                                <div className="shop-canvas-card-placeholder">
                                    <Workflow className="size-8" aria-hidden />
                                    <span>社区投稿工作流</span>
                                </div>
                            )}
                        </div>

                        <div className="shop-canvas-drawer-metrics" aria-label="工作流元信息">
                            <div className="shop-canvas-drawer-metric">
                                <span>编排节点</span>
                                <strong className="tabular-nums">{item.nodeCount} 节点</strong>
                            </div>
                            <div className="shop-canvas-drawer-metric">
                                <span>业务分类</span>
                                <strong>{item.category}</strong>
                            </div>
                            <div className="shop-canvas-drawer-metric">
                                <span>累计复用</span>
                                <strong className="tabular-nums">{item.useCount} 次</strong>
                            </div>
                        </div>

                        <div className="shop-canvas-drawer-tags">
                            <Tag color={item.source === "official" ? "blue" : "purple"}>{item.source === "official" ? "官方精选" : "用户投稿"}</Tag>
                            {item.featured ? (
                                <Tag color="gold">
                                    <span className="inline-flex items-center gap-1">
                                        <Sparkles className="size-3" aria-hidden />
                                        推荐
                                    </span>
                                </Tag>
                            ) : null}
                            {item.tags.map((tag) => (
                                <span key={tag} className="shop-canvas-tag">
                                    {tag}
                                </span>
                            ))}
                        </div>

                        <section className="shop-canvas-drawer-section">
                            <h3>工作流说明</h3>
                            <p>{item.description || "一键克隆至个人电商画布后，替换商品参考图并按节点提示词即可生成成套视觉。"}</p>
                        </section>

                        <section className="shop-canvas-drawer-section">
                            <h3>节点结构概览</h3>
                            <div className="shop-canvas-structure-flow" aria-label="节点流程示意">
                                <div className="shop-canvas-structure-node">
                                    <Layers className="size-3.5 shrink-0" aria-hidden />
                                    <span>素材输入</span>
                                </div>
                                <ArrowRight className="size-3.5 shrink-0 opacity-45" aria-hidden />
                                <div className="shop-canvas-structure-node is-accent">
                                    <GitBranch className="size-3.5 shrink-0" aria-hidden />
                                    <span className="tabular-nums">{item.nodeCount} 节点编排</span>
                                </div>
                                <ArrowRight className="size-3.5 shrink-0 opacity-45" aria-hidden />
                                <div className="shop-canvas-structure-node">
                                    <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
                                    <span className="tabular-nums">约 {outputCount} 步产出</span>
                                </div>
                            </div>
                            <p>克隆时会为当前账号生成独立画布副本与全新节点 ID，不会修改原始模板，也不包含任何私有商品素材。</p>
                        </section>

                        {item.requirements?.length ? (
                            <section className="shop-canvas-drawer-section">
                                <h3>准备素材</h3>
                                <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-caption" style={{ color: "color-mix(in srgb, var(--foreground) 78%, transparent)" }}>
                                    {item.requirements.map((req) => (
                                        <li key={req}>{req}</li>
                                    ))}
                                </ul>
                            </section>
                        ) : null}

                        {item.limitation ? (
                            <section className="shop-canvas-drawer-section">
                                <h3>使用提示</h3>
                                <p>{item.limitation}</p>
                            </section>
                        ) : null}
                    </div>

                    <footer className="shop-canvas-drawer-footer">
                        <span className="text-caption tabular-nums" style={{ color: "color-mix(in srgb, var(--foreground) 58%, transparent)" }}>
                            {item.nodeCount} 节点 · {item.useCount} 次使用
                        </span>
                        <div className="flex items-center gap-2">
                            <Button onClick={onClose} disabled={cloning}>
                                取消
                            </Button>
                            <Button type="primary" icon={<Copy className="size-4" aria-hidden />} loading={cloning} disabled={cloning} onClick={() => onUse(item)}>
                                {cloning ? "正在克隆…" : "立即使用"}
                            </Button>
                        </div>
                    </footer>
                </div>
            ) : null}
        </AppDrawer>
    );
}
