import { App, Button, Input, Progress, Switch, Tag } from "antd";
import { AlertTriangle, CheckCircle2, Clock, RefreshCw, Sparkles, XCircle } from "lucide-react";
import { useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { EmptyState } from "@/components/ui/product/empty-state";
import { formatCredits } from "@/constant/credits";
import type { ShopQuoteResult } from "@/services/api/shop-detail";

import { formatScreenIndex, type DetailScreenItem } from "./detail-types";

export interface StepGenerateProps {
    readOnly: boolean;
    hasProject: boolean;
    screens: DetailScreenItem[];
    totalQuote: ShopQuoteResult | null;
    totalQuoteLoading: boolean;
    singleQuote: ShopQuoteResult | null;
    singleQuoteLoading: boolean;
    generatingAll: boolean;
    regeneratingPageId: string | null;
    pollingActive: boolean;
    onRefreshQuote: () => void;
    onGenerateAll: () => void;
    onRegenerateScreen: (pageId: string, payload: { prompt: string; copy: string; keepLayout: boolean }) => Promise<void>;
    onManualPoll: () => void;
    onGoExport: () => void;
}

const STATUS_BADGE: Record<string, { label: string; color: string }> = {
    pending: { label: "待调度", color: "default" },
    queued: { label: "排队中", color: "processing" },
    running: { label: "生成中", color: "processing" },
    succeeded: { label: "已完成", color: "success" },
    failed: { label: "失败", color: "error" },
    canceled: { label: "已取消", color: "warning" },
};

export function StepGenerate(props: StepGenerateProps) {
    const { modal } = App.useApp();
    const [editingScreen, setEditingScreen] = useState<DetailScreenItem | null>(null);
    const [regenPrompt, setRegenPrompt] = useState("");
    const [regenCopy, setRegenCopy] = useState("");
    const [keepLayout, setKeepLayout] = useState(true);

    const readyCount = props.screens.filter((screen) => Boolean(screen.resourceId || screen.execution?.resourceId)).length;
    const failedCount = props.screens.filter((screen) => screen.execution?.status === "failed").length;

    const openRegenerateModal = (screen: DetailScreenItem) => {
        setEditingScreen(screen);
        setRegenPrompt(screen.prompt || "");
        setRegenCopy(screen.copy || "");
        setKeepLayout(true);
    };

    const handleConfirmGenerateAll = () => {
        const totalCost = props.totalQuote ? formatCredits(props.totalQuote.totalMicrocredits) : "—";
        modal.confirm({
            title: "确认提交整页生成？",
            content: `本次共 ${props.screens.length} 屏，预估总消耗 ${totalCost} 积分。任务将进入批次调度队列依次执行，可随时查看单屏进度。`,
            okText: "确认提交",
            cancelText: "再检查一下",
            onOk: () => props.onGenerateAll(),
        });
    };

    const handleSubmitRegenerate = async () => {
        if (!editingScreen) return;
        await props.onRegenerateScreen(editingScreen.id, {
            prompt: regenPrompt.trim(),
            copy: regenCopy.trim(),
            keepLayout,
        });
        setEditingScreen(null);
    };

    return (
        <section className="shop-detail-panel">
            <div className="shop-detail-panel-head">
                <div>
                    <h2 className="shop-detail-panel-title">整页生成与单屏精修</h2>
                    <p className="shop-detail-panel-hint">{`共 ${props.screens.length} 屏 · 已就绪 ${readyCount} 屏${failedCount > 0 ? ` · 失败 ${failedCount} 屏` : ""}`}</p>
                </div>
                <div className="shop-detail-hero-actions">
                    <Button icon={<RefreshCw size={15} className={props.pollingActive ? "animate-spin" : undefined} />} onClick={props.onManualPoll} disabled={!props.hasProject}>
                        刷新进度
                    </Button>
                    <Button type="primary" disabled={readyCount === 0} onClick={props.onGoExport}>
                        {`前往交付（${readyCount} 屏就绪）`}
                    </Button>
                </div>
            </div>

            {/* 报价汇总条 */}
            <div className="shop-detail-quote-bar">
                <div className="shop-detail-quote-metrics">
                    <div className="shop-detail-metric">
                        <span className="shop-detail-metric-label">整页总报价</span>
                        <span className="shop-detail-metric-value">{props.totalQuoteLoading ? "计算中..." : props.totalQuote ? `${formatCredits(props.totalQuote.totalMicrocredits)} 积分` : "待报价"}</span>
                    </div>
                    <div className="shop-detail-metric">
                        <span className="shop-detail-metric-label">单屏报价</span>
                        <span className="shop-detail-metric-value">{props.totalQuote ? `${formatCredits(props.totalQuote.unitMicrocredits)} 积分/屏` : "—"}</span>
                    </div>
                    <div className="shop-detail-metric">
                        <span className="shop-detail-metric-label">可用余额</span>
                        <span className="shop-detail-metric-value">{props.totalQuote ? `${formatCredits(props.totalQuote.availableMicrocredits)} 积分` : "—"}</span>
                    </div>
                    {props.totalQuote && !props.totalQuote.sufficient ? (
                        <Tag color="error" icon={<AlertTriangle size={12} />}>
                            余额不足
                        </Tag>
                    ) : null}
                </div>
                <div className="shop-detail-hero-actions">
                    <Button onClick={props.onRefreshQuote} loading={props.totalQuoteLoading} disabled={!props.hasProject}>
                        重新报价
                    </Button>
                    <Button
                        type="primary"
                        icon={<Sparkles size={15} />}
                        loading={props.generatingAll}
                        disabled={props.readOnly || !props.hasProject || props.screens.length === 0 || (props.totalQuote !== null && !props.totalQuote.sufficient)}
                        onClick={handleConfirmGenerateAll}
                    >
                        {`整页生成（${props.screens.length} 屏）`}
                    </Button>
                </div>
            </div>

            {props.screens.length === 0 ? (
                <EmptyState size="default" title="还没有待生成的详情屏" description="请先完成第二步的分屏规划。" />
            ) : (
                <div className="shop-detail-gen-grid">
                    {props.screens.map((screen, index) => {
                        const statusKey = screen.execution?.status || (screen.resourceId ? "succeeded" : "");
                        const badge = statusKey ? STATUS_BADGE[statusKey] : null;
                        const isBusy = statusKey === "pending" || statusKey === "queued" || statusKey === "running";
                        const hasImage = Boolean(screen.previewUrl);

                        return (
                            <article key={screen.id} className="shop-detail-gen-card">
                                <div className="shop-detail-gen-preview">
                                    {hasImage ? (
                                        <img src={screen.previewUrl} alt={`第 ${index + 1} 屏 ${screen.title}`} />
                                    ) : isBusy ? (
                                        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: 16 }}>
                                            <Clock size={22} />
                                            <span>{badge?.label || "生成中"}</span>
                                            {typeof screen.progress === "number" ? <Progress percent={screen.progress} size="small" style={{ width: 120 }} /> : null}
                                        </div>
                                    ) : statusKey === "failed" ? (
                                        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: 16, textAlign: "center" }}>
                                            <XCircle size={22} />
                                            <span>{screen.errorMessage || screen.execution?.errorMessage || "生成失败"}</span>
                                        </div>
                                    ) : (
                                        <span>等待发起生成</span>
                                    )}
                                </div>
                                <div className="shop-detail-gen-body">
                                    <div className="shop-detail-screen-head">
                                        <span className="shop-detail-screen-index">{`${formatScreenIndex(index + 1)} · ${screen.title}`}</span>
                                        {badge ? (
                                            <Tag color={badge.color} icon={statusKey === "succeeded" ? <CheckCircle2 size={11} /> : undefined}>
                                                {badge.label}
                                            </Tag>
                                        ) : null}
                                    </div>
                                    {screen.copy ? (
                                        <div className="shop-detail-panel-hint" style={{ margin: 0 }}>
                                            {screen.copy}
                                        </div>
                                    ) : null}
                                    <Button size="small" icon={<RefreshCw size={13} />} loading={props.regeneratingPageId === screen.id} disabled={props.readOnly || !props.hasProject} onClick={() => openRegenerateModal(screen)}>
                                        {statusKey === "failed" ? "重试此屏" : "单屏重绘"}
                                    </Button>
                                </div>
                            </article>
                        );
                    })}
                </div>
            )}

            <AppModal
                open={Boolean(editingScreen)}
                title={editingScreen ? `单屏重绘：${editingScreen.title}` : "单屏重绘"}
                okText="确认重绘（计 1 屏）"
                cancelText="取消"
                confirmLoading={Boolean(editingScreen && props.regeneratingPageId === editingScreen.id)}
                onCancel={() => setEditingScreen(null)}
                onOk={() => void handleSubmitRegenerate()}
            >
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                    <div className="shop-detail-readonly-banner" style={{ background: "var(--sd-info-bg)", borderColor: "var(--sd-info-border)" }}>
                        <span>
                            {props.singleQuoteLoading
                                ? "正在计算单屏重绘报价..."
                                : props.singleQuote
                                  ? `本次仅重绘 1 屏，预计消耗 ${formatCredits(props.singleQuote.unitMicrocredits)} 积分，不影响其他屏计费。`
                                  : "本次仅对当前 1 屏创建独立重绘任务并单独计费。"}
                        </span>
                    </div>
                    <div className="shop-detail-field">
                        <label className="shop-detail-label" htmlFor="sd-regen-copy">
                            画面文案
                        </label>
                        <Input id="sd-regen-copy" value={regenCopy} onChange={(e) => setRegenCopy(e.target.value)} />
                    </div>
                    <div className="shop-detail-field">
                        <label className="shop-detail-label" htmlFor="sd-regen-prompt">
                            重绘提示词
                        </label>
                        <Input.TextArea id="sd-regen-prompt" rows={4} value={regenPrompt} onChange={(e) => setRegenPrompt(e.target.value)} />
                    </div>
                    <div className="shop-detail-screen-head">
                        <span className="shop-detail-label">保持原有版式结构</span>
                        <Switch checked={keepLayout} onChange={setKeepLayout} />
                    </div>
                </div>
            </AppModal>
        </section>
    );
}
