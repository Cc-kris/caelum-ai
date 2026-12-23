import { Button, Input, Select, Tooltip } from "antd";
import { AlertCircle, CheckCircle2, Download, Film, Layers, LoaderCircle, Play, RefreshCw, Sparkles, Square, Wallet, Wifi, WifiOff } from "lucide-react";
import { useMemo, useState } from "react";

import { WorkspaceState } from "@/components/layout/workspace-state";
import { AppModal } from "@/components/ui/product/app-modal";
import { formatCredits } from "@/constant/credits";
import { openWorkspaceWallet } from "@/lib/workspace-wallet";
import { resourceFileUrl } from "@/services/api/resources";
import {
    isVideoReplicationTerminalStatus,
    videoComparisonDownloadUrl,
    type VideoReplicationQuoteResult,
    type VideoReplicationRun,
    type VideoReplicationRunEvent,
    type VideoReplicationSegment,
    type VideoReplicationStreamState,
} from "@/services/api/video-replication";

import { ReplicationComparePlayer } from "./replication-compare-player";
import { formatDurationMs, statusDisplay, type ComparisonLayout } from "./video-helpers";

export interface RunMonitorPanelProps {
    sourceResourceId?: string;
    runs: VideoReplicationRun[];
    selectedRun: VideoReplicationRun | null;
    segments: VideoReplicationSegment[];
    events: VideoReplicationRunEvent[];
    streamState: VideoReplicationStreamState;
    quote: VideoReplicationQuoteResult | null;
    quoteLoading: boolean;
    quoteError: string | null;
    quoteStale?: boolean;
    hasProject: boolean;
    launchDisabledReason?: string | null;
    modelNameMap?: Record<string, string>;
    defaultComparisonLayout?: ComparisonLayout;
    comparisonExportEnabled?: boolean;
    comparisonStatus?: string | null;
    comparisonError?: string | null;
    launching: boolean;
    canceling: boolean;
    merging: boolean;
    regeneratingSegIdx: number | null;
    activatingSegIdx: number | null;
    readOnly: boolean;
    canLaunch: boolean;
    onSelectRun: (runId: string) => void;
    onRefreshQuote: () => void;
    onLaunchRun: () => void;
    onCancelRun: () => void;
    onMergeRun: (layout?: ComparisonLayout) => void;
    onRegenerateSegment: (segIdx: number, prompt: string, scriptText: string) => void;
    onActivateVersion: (segIdx: number, version: number) => void;
}

const STREAM_STATE_LABELS: Record<VideoReplicationStreamState, { label: string; tone: "ok" | "warn" | "neutral" }> = {
    connected: { label: "实时推送已连接", tone: "ok" },
    connecting: { label: "正在连接事件流", tone: "neutral" },
    reconnecting: { label: "断线重连中…", tone: "warn" },
    disconnected: { label: "事件流未连接", tone: "neutral" },
};

export function RunMonitorPanel({
    sourceResourceId,
    runs,
    selectedRun,
    segments,
    events,
    streamState,
    quote,
    quoteLoading,
    quoteError,
    quoteStale = false,
    hasProject,
    launchDisabledReason,
    modelNameMap,
    defaultComparisonLayout,
    comparisonExportEnabled,
    comparisonStatus,
    comparisonError,
    launching,
    canceling,
    merging,
    regeneratingSegIdx,
    activatingSegIdx,
    readOnly,
    canLaunch,
    onSelectRun,
    onRefreshQuote,
    onLaunchRun,
    onCancelRun,
    onMergeRun,
    onRegenerateSegment,
    onActivateVersion,
}: RunMonitorPanelProps) {
    // 仅在用户主动选择后才携带 layout；未选择时传 undefined，由后端应用站点默认设置。
    const [userSelectedLayout, setUserSelectedLayout] = useState<ComparisonLayout | undefined>(undefined);
    const [regenTarget, setRegenTarget] = useState<{ segIdx: number; prompt: string; scriptText: string } | null>(null);
    const [showEvents, setShowEvents] = useState(false);
    const displayedLayout = userSelectedLayout ?? defaultComparisonLayout;

    // 按 segmentIndex 分组，列出所有历史版本供下拉切换。
    const groupedSegments = useMemo(() => {
        const map = new Map<number, VideoReplicationSegment[]>();
        for (const seg of segments) {
            const existing = map.get(seg.segmentIndex) ?? [];
            existing.push(seg);
            map.set(seg.segmentIndex, existing);
        }
        return Array.from(map.entries())
            .sort(([a], [b]) => a - b)
            .map(([segIdx, versions]) => {
                const sorted = [...versions].sort((a, b) => b.version - a.version);
                const active = sorted.find((s) => s.isActive) ?? sorted[0];
                return { segIdx, active, versions: sorted };
            });
    }, [segments]);

    const runStatus = statusDisplay(selectedRun?.status);
    const isRunActive = Boolean(selectedRun && !isVideoReplicationTerminalStatus(selectedRun.status));
    const allActiveSucceeded = groupedSegments.length > 0 && groupedSegments.every((g) => Boolean(g.active?.outputResourceId));
    const streamInfo = STREAM_STATE_LABELS[streamState];

    const sourceVideoUrl = sourceResourceId ? resourceFileUrl(sourceResourceId) : "";
    const mergedVideoUrl = selectedRun?.mergedResourceId ? resourceFileUrl(selectedRun.mergedResourceId) : "";
    const hideComparisonDownload = comparisonStatus === "failed" || comparisonStatus === "skipped";
    const comparisonDownloadHref = selectedRun?.comparisonResourceId && !hideComparisonDownload ? videoComparisonDownloadUrl(selectedRun.id) : "";
    const segmentQuotes = Array.isArray(quote?.segmentQuotes) ? quote.segmentQuotes : [];

    return (
        <div className="sv-monitor-wrap">
            {/* Quote & Launch bar */}
            <div className="sv-quote-bar">
                <div className="sv-quote-info">
                    <span className="sv-quote-title">
                        <Sparkles className="size-4" />
                        预估积分报价
                    </span>
                    {!hasProject ? (
                        <span className="sv-muted-inline">请先保存项目或上传参考视频后再获取报价并启动复刻</span>
                    ) : quoteLoading || quoteStale ? (
                        <span className="sv-muted-inline">
                            <LoaderCircle className="size-3.5 animate-spin" />
                            {quoteStale && !quoteLoading ? "配置已变更，正在更新报价…" : "计算中…"}
                        </span>
                    ) : quoteError ? (
                        <span className="sv-field-error-inline">
                            <AlertCircle className="size-3.5" />
                            {quoteError}
                        </span>
                    ) : quote ? (
                        <div className="sv-quote-summary">
                            <div className="sv-quote-metrics">
                                <span className="sv-quote-total">{formatCredits(quote.totalMicrocredits)} 积分</span>
                                <span className="sv-muted-inline">
                                    （{quote.taskCount} 段 · 可用 {formatCredits(quote.availableMicrocredits)}）
                                </span>
                                {quote.sufficient ? (
                                    <span className="sv-pill" data-tone="ok">
                                        <CheckCircle2 className="size-3" />
                                        余额充足
                                    </span>
                                ) : (
                                    <button type="button" className="sv-pill is-clickable" data-tone="danger" onClick={() => openWorkspaceWallet()}>
                                        <Wallet className="size-3" />
                                        余额不足，去充值
                                    </button>
                                )}
                            </div>
                            {segmentQuotes.length > 0 ? (
                                <div className="sv-quote-breakdown" aria-label="逐段报价明细">
                                    {segmentQuotes.map((sq, i) => {
                                        const modelLabel = modelNameMap?.[sq.videoModelId] || sq.videoModelId;
                                        return (
                                            <span key={`${sq.segmentIndex}-${i}`} className="sv-quote-seg-chip">
                                                分段 {sq.segmentIndex + 1} · {modelLabel} · {formatDurationMs(sq.durationMs)} · <strong>{formatCredits(sq.unitMicrocredits)}</strong>
                                            </span>
                                        );
                                    })}
                                </div>
                            ) : null}
                        </div>
                    ) : (
                        <span className="sv-muted-inline">配置分段与模型后自动计算报价</span>
                    )}
                </div>

                <div className="sv-quote-actions">
                    <Button icon={<RefreshCw className="size-3.5" />} onClick={onRefreshQuote} loading={quoteLoading} disabled={readOnly || !hasProject}>
                        刷新报价
                    </Button>
                    <Tooltip title={!readOnly && !canLaunch && launchDisabledReason ? launchDisabledReason : undefined}>
                        <Button type="primary" icon={<Play className="size-3.5" />} loading={launching} disabled={readOnly || !canLaunch} onClick={onLaunchRun}>
                            启动复刻任务
                        </Button>
                    </Tooltip>
                </div>
            </div>

            {/* Run selector & status */}
            <div className="sv-run-header">
                <div className="sv-run-header-left">
                    {runs.length > 0 ? (
                        <Select
                            className="sv-select-md"
                            value={selectedRun?.id}
                            onChange={onSelectRun}
                            options={runs.map((r) => ({
                                value: r.id,
                                label: `运行 v${r.version} · ${statusDisplay(r.status).label} (${r.succeededCount}/${r.segmentCount})`,
                            }))}
                        />
                    ) : null}
                    {selectedRun ? (
                        <>
                            <span className="sv-pill" data-tone={runStatus.tone}>
                                {runStatus.label}
                            </span>
                            <span className="sv-muted-inline">
                                进度 {selectedRun.succeededCount}/{selectedRun.segmentCount}
                                {selectedRun.failedCount > 0 ? ` · 失败 ${selectedRun.failedCount}` : ""}
                            </span>
                        </>
                    ) : null}
                </div>

                <div className="sv-run-header-right">
                    {selectedRun ? (
                        <span className="sv-pill" data-tone={streamInfo.tone}>
                            {streamState === "connected" ? <Wifi className="size-3" /> : <WifiOff className="size-3" />}
                            {streamInfo.label}
                        </span>
                    ) : null}
                    {isRunActive && !readOnly ? (
                        <Button danger icon={<Square className="size-3.5" />} loading={canceling} onClick={onCancelRun}>
                            取消运行
                        </Button>
                    ) : null}
                </div>
            </div>

            {!selectedRun ? (
                <WorkspaceState compact icon="film" kind="first-use" title="尚未启动复刻运行" description="点击上方「启动复刻任务」后，可在此通过实时事件流监控每段生成进度、重绘单段、切换历史版本并同步并排对比成片。" />
            ) : (
                <>
                    {/* Synchronized Comparison Player & Export */}
                    {mergedVideoUrl || sourceVideoUrl ? (
                        <section className="sv-compare-section">
                            <div className="sv-section-head">
                                <div className="sv-section-title-row">
                                    <Film className="size-4" />
                                    <h3>并排同步对比播放</h3>
                                </div>
                                <div className="sv-merge-controls">
                                    {comparisonExportEnabled === true ? (
                                        <Select
                                            size="small"
                                            className="sv-select-xs"
                                            placeholder="跟随站点默认"
                                            value={displayedLayout}
                                            disabled={readOnly || merging}
                                            onChange={(val) => setUserSelectedLayout(val)}
                                            options={[
                                                { value: "side_by_side", label: "左右并排" },
                                                { value: "top_bottom", label: "上下对比" },
                                            ]}
                                        />
                                    ) : null}
                                    <Tooltip title={!allActiveSucceeded ? "所有活跃分段生成完成后即可合片" : undefined}>
                                        <Button icon={<Layers className="size-3.5" />} loading={merging} disabled={readOnly || !allActiveSucceeded} onClick={() => onMergeRun(userSelectedLayout)}>
                                            {comparisonExportEnabled === true ? (mergedVideoUrl ? "重新合成对比片" : "合成成片与对比片") : mergedVideoUrl ? "重新合成成片" : "合成成片"}
                                        </Button>
                                    </Tooltip>
                                    {comparisonDownloadHref ? (
                                        <Button type="primary" icon={<Download className="size-3.5" />} href={comparisonDownloadHref} download={`comparison-${selectedRun.id.slice(0, 8)}.mp4`}>
                                            导出并排对比视频
                                        </Button>
                                    ) : null}
                                </div>
                            </div>

                            {comparisonStatus === "failed" ? (
                                <div className="sv-banner" role="alert">
                                    <AlertCircle className="sv-banner-icon size-4" />
                                    <span>合片成功，但并排对比生成失败{comparisonError ? `：${comparisonError}` : ""}（已隐藏旧对比片下载入口，可稍后重新合成）。</span>
                                </div>
                            ) : comparisonStatus === "skipped" || comparisonExportEnabled === false ? (
                                <div className="sv-banner is-info" role="status">
                                    <AlertCircle className="sv-banner-icon size-4" />
                                    <span>已按站点设置跳过并排对比视频导出，您仍可在下方预览或下载成片。</span>
                                </div>
                            ) : null}

                            <ReplicationComparePlayer sourceSrc={sourceVideoUrl} resultSrc={mergedVideoUrl} />
                        </section>
                    ) : null}

                    {/* Segment status & version history switcher */}
                    <section className="sv-run-segments">
                        <div className="sv-section-head">
                            <h3>分段生成状态与版本切换</h3>
                            <span className="sv-muted-inline">每段支持单段重绘与历史版本无缝切换</span>
                        </div>
                        <div className="sv-run-seg-grid">
                            {groupedSegments.map(({ segIdx, active, versions }) => {
                                const segStatus = statusDisplay(active.status);
                                const isRegen = regeneratingSegIdx === segIdx;
                                const isActivating = activatingSegIdx === segIdx;
                                return (
                                    <article key={segIdx} className="sv-run-seg-card">
                                        <div className="sv-run-seg-top">
                                            <div className="sv-run-seg-title">
                                                <span className="sv-seg-index">分段 {segIdx + 1}</span>
                                                <span className="sv-pill" data-tone={segStatus.tone}>
                                                    {segStatus.label}
                                                </span>
                                                <span className="sv-muted-inline">{formatDurationMs(active.durationMs)}</span>
                                            </div>
                                            <div className="sv-run-seg-actions">
                                                {versions.length > 0 ? (
                                                    <Select
                                                        size="small"
                                                        aria-label={`分段 ${segIdx + 1} 历史版本`}
                                                        className="sv-version-select"
                                                        value={active.version}
                                                        loading={isActivating}
                                                        disabled={readOnly || isActivating || versions.length <= 1}
                                                        onChange={(ver) => onActivateVersion(segIdx, ver)}
                                                        options={versions.map((v) => ({
                                                            value: v.version,
                                                            label: `v${v.version} · ${statusDisplay(v.status).label}${v.isActive ? " (当前)" : ""}`,
                                                        }))}
                                                    />
                                                ) : null}
                                                <Button
                                                    size="small"
                                                    icon={<RefreshCw className="size-3" />}
                                                    loading={isRegen}
                                                    disabled={readOnly || isRegen}
                                                    onClick={() =>
                                                        setRegenTarget({
                                                            segIdx,
                                                            prompt: active.prompt || "",
                                                            scriptText: active.scriptText || "",
                                                        })
                                                    }
                                                >
                                                    重绘此段
                                                </Button>
                                            </div>
                                        </div>

                                        <div className="sv-run-seg-body">
                                            {active.outputResourceId ? (
                                                <video className="sv-run-seg-video" src={resourceFileUrl(active.outputResourceId)} controls playsInline preload="metadata" />
                                            ) : active.paddedResourceId ? (
                                                <img className="sv-run-seg-video" src={resourceFileUrl(active.paddedResourceId)} alt={`分段 ${segIdx + 1} 3:1 补白图`} />
                                            ) : (
                                                <div className="sv-run-seg-placeholder">{active.status === "failed" ? active.errorMessage || "生成失败，可点击「重绘此段」重试" : "等待生成完成…"}</div>
                                            )}
                                            <p className="sv-run-seg-prompt">{active.prompt || "（无提示词）"}</p>
                                            {active.scriptText ? <p className="sv-run-seg-script">口播：{active.scriptText}</p> : null}
                                        </div>
                                    </article>
                                );
                            })}
                        </div>
                    </section>

                    {/* Collapsible SSE event log */}
                    <section className="sv-events-panel">
                        <button type="button" className="sv-events-toggle" onClick={() => setShowEvents((prev) => !prev)}>
                            <span>实时事件日志（{events.length} 条）</span>
                            <span>{showEvents ? "收起" : "展开"}</span>
                        </button>
                        {showEvents ? (
                            <div className="sv-events-list">
                                {events.length === 0 ? (
                                    <p className="sv-muted-inline">暂无事件记录</p>
                                ) : (
                                    events
                                        .slice(-40)
                                        .reverse()
                                        .map((ev) => (
                                            <div key={`${ev.id}-${ev.eventType}`} className="sv-event-row">
                                                <span className="sv-event-id">#{ev.id}</span>
                                                <span className="sv-event-type">{ev.eventType}</span>
                                                {ev.segmentIndex != null ? <span className="sv-event-seg">分段 {ev.segmentIndex + 1}</span> : null}
                                                <span className="sv-event-time">{new Date(ev.createdAt).toLocaleTimeString()}</span>
                                            </div>
                                        ))
                                )}
                            </div>
                        ) : null}
                    </section>
                </>
            )}

            {/* Regenerate single segment modal */}
            <AppModal open={Boolean(regenTarget)} title={null} closable={false} footer={null} flush centered width={520} onCancel={() => setRegenTarget(null)}>
                {regenTarget ? (
                    <div className="sv-modal-shell">
                        <div className="sv-modal-head">
                            <div className="sv-modal-title-row">
                                <h3 className="sv-modal-title">重绘分段 {regenTarget.segIdx + 1}</h3>
                            </div>
                        </div>
                        <div className="sv-modal-body">
                            <label className="sv-field">
                                <span className="sv-field-label">调整本段提示词</span>
                                <Input.TextArea rows={3} value={regenTarget.prompt} onChange={(e) => setRegenTarget({ ...regenTarget, prompt: e.target.value })} />
                            </label>
                            <label className="sv-field">
                                <span className="sv-field-label">调整本段口播（可选）</span>
                                <Input value={regenTarget.scriptText} onChange={(e) => setRegenTarget({ ...regenTarget, scriptText: e.target.value })} />
                            </label>
                        </div>
                        <div className="sv-modal-foot">
                            <Button onClick={() => setRegenTarget(null)}>取消</Button>
                            <Button
                                type="primary"
                                onClick={() => {
                                    const target = regenTarget;
                                    setRegenTarget(null);
                                    onRegenerateSegment(target.segIdx, target.prompt, target.scriptText);
                                }}
                            >
                                创建新版本并重绘
                            </Button>
                        </div>
                    </div>
                ) : null}
            </AppModal>
        </div>
    );
}
