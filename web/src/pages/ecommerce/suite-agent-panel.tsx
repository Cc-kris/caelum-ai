import { AlertCircle, ArrowDown, ArrowUp, CheckCircle2, GripVertical, LoaderCircle, Plus, RotateCcw, Sparkles, Square, Trash2 } from "lucide-react";
import { Button, Checkbox, Input, Switch } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClientUUID } from "@/lib/client-id";
import type { EcommerceDraft } from "@/services/api/ecommerce";
import {
    analyzeEcommerceAgent,
    buildDefaultSuiteOutline,
    buildEcommerceAgentGenerateType,
    buildEcommerceAgentPlatform,
    cancelEcommerceAgentTask,
    clearEcommerceAgentRunReceipt,
    extractEcommerceAgentFacts,
    getEcommerceAgentRunReceipt,
    getEcommerceAgentTask,
    getLatestEcommerceAgentProjectTask,
    quoteEcommerceAgent,
    saveEcommerceAgentRunReceipt,
    streamEcommerceAgentGenerate,
    type EcommerceAgentAnalysis,
    type EcommerceAgentOutlinePage,
    type EcommerceAgentPage,
    type EcommerceAgentQuote,
    type EcommerceAgentRecommendation,
    type EcommerceAgentRequest,
} from "@/services/api/ecommerce-agent";
import { commerceCanvasAspect } from "./canvas-layout";
import { CommerceGeneratingArtwork, CommerceResultImage } from "./result-image";
import "./suite-agent-panel.css";

function creditText(microcredits: number | undefined): string {
    if (microcredits == null || !Number.isFinite(microcredits)) return "--";
    return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 }).format(microcredits / 1_000_000);
}

function suiteFileUrls(draft: EcommerceDraft): string[] {
    return draft.references
        .filter((ref) => ref.role !== "model" && ref.role !== "style" && ref.role !== "competitor" && ref.resourceId)
        .slice(0, 5)
        .map((ref) => `/api/resources/${encodeURIComponent(ref.resourceId)}/file`);
}

function toOutlineSummary(outline: EcommerceAgentOutlinePage[]): string {
    return outline
        .map((page, index) => `${index + 1}. ${page.title}（${page.needText ? "带字" : "无字"}）｜构图：${page.composition}｜卖点：${page.sellingPoints}`)
        .join("\n")
        .slice(0, 1900);
}

export function CommerceSuiteAgentPanel({ scope, projectId, draft, disabled, onRecoverNotice }: { scope: string; projectId?: string; draft: EcommerceDraft; disabled: boolean; onRecoverNotice?: (message: string) => void }) {
    const fileUrls = useMemo(() => suiteFileUrls(draft), [draft]);
    const fileCount = fileUrls.length;
    const isSuiteScene = draft.imageType === "set" || draft.imageType === "detail";
    const generateType = buildEcommerceAgentGenerateType(draft.imageType, draft.count);
    const platformName = buildEcommerceAgentPlatform(draft.platform);
    const minPages = generateType === 200 ? 5 : 1;
    const maxPages = 15;

    const [expanded, setExpanded] = useState(false);
    const [analyzing, setAnalyzing] = useState(false);
    const [analyzeError, setAnalyzeError] = useState("");
    const [analysis, setAnalysis] = useState<EcommerceAgentAnalysis | null>(null);
    const [selectedRecId, setSelectedRecId] = useState("");
    const [checkedUncertain, setCheckedUncertain] = useState<Set<number>>(new Set());
    const [outline, setOutline] = useState<EcommerceAgentOutlinePage[]>([]);
    const [dragIndex, setDragIndex] = useState<number | null>(null);

    const [quote, setQuote] = useState<EcommerceAgentQuote | null>(null);
    const [quoteError, setQuoteError] = useState("");
    const [quoteLoading, setQuoteLoading] = useState(false);

    const [generating, setGenerating] = useState(false);
    const [streamError, setStreamError] = useState("");
    const [runId, setRunId] = useState("");
    const [runStatus, setRunStatus] = useState<string>("");
    const [idempotencyKey, setIdempotencyKey] = useState("");
    const [generatedPages, setGeneratedPages] = useState<EcommerceAgentPage[]>([]);
    const [progress, setProgress] = useState(0);
    const [recoveredHint, setRecoveredHint] = useState("");
    const abortRef = useRef<AbortController | null>(null);

    const receiptKey = projectId || "draft";

    const buildBaseRequest = useCallback(
        (pageCount: number, overrides?: Partial<EcommerceAgentRequest>): EcommerceAgentRequest => ({
            fileInfoList: fileUrls.map((url) => ({ url })),
            query:
                [draft.productName, draft.description, draft.instruction]
                    .filter((item) => item?.trim())
                    .join("；")
                    .slice(0, 3900) || "商品套图策划",
            platform: platformName,
            language: draft.language || "zh-CN",
            generateType,
            imageCount: Math.max(minPages, Math.min(maxPages, pageCount)),
            aspectRatio: draft.ratio === "auto" || !draft.ratio ? "1:1" : draft.ratio,
            selectedRecommendationId: selectedRecId || undefined,
            needText: outline.some((page) => page.needText),
            userSellingPoints: outline.length ? toOutlineSummary(outline) : draft.claims?.slice(0, 1900),
            projectId: projectId || undefined,
            ...overrides,
        }),
        [draft.claims, draft.description, draft.instruction, draft.language, draft.productName, draft.ratio, fileUrls, generateType, maxPages, minPages, outline, platformName, projectId, selectedRecId],
    );

    const facts = useMemo(() => (analysis ? extractEcommerceAgentFacts(analysis.brief) : null), [analysis]);
    const allUncertainChecked = !facts?.uncertainFacts.length || facts.uncertainFacts.every((_, index) => checkedUncertain.has(index));
    const recommendations = useMemo(() => (analysis?.recommendations || []).slice(0, 4), [analysis]);
    const selectedRec: EcommerceAgentRecommendation | undefined = recommendations.find((item) => item.id === selectedRecId);

    // Recover persisted runId on mount / project switch without double charging.
    useEffect(() => {
        const receipt = getEcommerceAgentRunReceipt(scope, receiptKey);
        if (!receipt) {
            if (!projectId) return;
            const controller = new AbortController();
            getLatestEcommerceAgentProjectTask(projectId, controller.signal)
                .then((view) => {
                    if (controller.signal.aborted || !view?.task?.id) return;
                    setExpanded(true);
                    setRunId(view.task.id);
                    setRunStatus(view.task.status);
                    setGeneratedPages(view.pages || []);
                    setProgress(view.task.pageCount > 0 ? Math.min(1, (view.pages?.length || 0) / view.task.pageCount) : 0);
                    setRecoveredHint(`已恢复历史套图任务（${view.pages?.length || 0} / ${view.task.pageCount} 页）`);
                })
                .catch(() => {
                    /* No agent run on this project is normal. */
                });
            return () => controller.abort();
        }
        setExpanded(true);
        setRunId(receipt.runId);
        setIdempotencyKey(receipt.idempotencyKey);
        const controller = new AbortController();
        getEcommerceAgentTask(receipt.runId, controller.signal)
            .then((view) => {
                if (controller.signal.aborted || !view?.task) return;
                setRunStatus(view.task.status);
                setGeneratedPages(view.pages || []);
                const doneCount = (view.pages || []).filter((page) => page.url || page.error).length;
                setProgress(view.task.pageCount > 0 ? Math.min(1, doneCount / view.task.pageCount) : 0);
                const msg = `已从任务回执恢复 ${doneCount} / ${view.task.pageCount} 页进度，沿用原幂等键防止重复扣费。`;
                setRecoveredHint(msg);
                onRecoverNotice?.(msg);
            })
            .catch(() => {
                /* Keep receipt so user can manually retry recovery. */
                setStreamError("网络中断，已保留任务回执，请点击「恢复进度」重新拉取。");
            });
        return () => controller.abort();
    }, [onRecoverNotice, projectId, receiptKey, scope]);

    // Live quote when outline changes.
    useEffect(() => {
        if (!expanded || !outline.length || !fileCount || disabled) return;
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            setQuoteLoading(true);
            setQuoteError("");
            quoteEcommerceAgent(buildBaseRequest(outline.length), controller.signal)
                .then((result) => {
                    if (!controller.signal.aborted) setQuote(result);
                })
                .catch((cause) => {
                    if (controller.signal.aborted || (cause instanceof DOMException && cause.name === "AbortError")) return;
                    setQuote(null);
                    setQuoteError(cause instanceof Error ? cause.message : "报价暂不可用");
                })
                .finally(() => {
                    if (!controller.signal.aborted) setQuoteLoading(false);
                });
        }, 260);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [buildBaseRequest, disabled, expanded, fileCount, outline.length]);

    useEffect(() => () => abortRef.current?.abort(), []);

    if (!isSuiteScene && !runId) return null;

    const runAnalyze = async () => {
        if (disabled || analyzing) return;
        if (fileCount < 1 || fileCount > 5) {
            setAnalyzeError("请上传 1 至 5 张商品参考图后再启动套图策划。");
            return;
        }
        setExpanded(true);
        setAnalyzing(true);
        setAnalyzeError("");
        setCheckedUncertain(new Set());
        try {
            const result = await analyzeEcommerceAgent(buildBaseRequest(Math.max(minPages, Math.min(maxPages, draft.count || 5))));
            setAnalysis(result);
            const firstRec = result.recommendations?.[0];
            if (firstRec) {
                setSelectedRecId(firstRec.id);
                setOutline(buildDefaultSuiteOutline(firstRec, Math.max(minPages, draft.count || firstRec.pages || 5), result.brief));
            } else {
                setSelectedRecId("");
                setOutline(buildDefaultSuiteOutline(undefined, Math.max(minPages, draft.count || 5), result.brief));
            }
        } catch (cause) {
            setAnalyzeError(cause instanceof Error ? cause.message : "套图分析失败，请稍后重试");
        } finally {
            setAnalyzing(false);
        }
    };

    const chooseRecommendation = (rec: EcommerceAgentRecommendation) => {
        setSelectedRecId(rec.id);
        setOutline(buildDefaultSuiteOutline(rec, Math.max(minPages, draft.count || rec.pages || 5), analysis?.brief));
    };

    const updatePage = (id: string, patch: Partial<EcommerceAgentOutlinePage>) => {
        setOutline((current) => current.map((page) => (page.id === id ? { ...page, ...patch } : page)));
    };

    const movePage = (from: number, to: number) => {
        setOutline((current) => {
            if (to < 0 || to >= current.length || from === to) return current;
            const next = [...current];
            const [item] = next.splice(from, 1);
            next.splice(to, 0, item);
            return next.map((page, index) => ({ ...page, index: index + 1 }));
        });
    };

    const addPage = () => {
        setOutline((current) => {
            if (current.length >= maxPages) return current;
            const index = current.length + 1;
            return [
                ...current,
                {
                    id: createClientUUID(),
                    index,
                    role: "selling",
                    title: `新增页面 ${index}`,
                    sellingPoints: "",
                    composition: "居中清晰展示商品主体，留白便于排版",
                    needText: true,
                    aspectRatio: selectedRec?.aspectRatio || draft.ratio || "1:1",
                },
            ];
        });
    };

    const removePage = (id: string) => {
        setOutline((current) => {
            if (current.length <= minPages) return current;
            return current.filter((page) => page.id !== id).map((page, index) => ({ ...page, index: index + 1 }));
        });
    };

    const recoverTask = async (targetRunId = runId) => {
        if (!targetRunId) return;
        setStreamError("");
        try {
            const view = await getEcommerceAgentTask(targetRunId);
            setRunStatus(view.task.status);
            setGeneratedPages(view.pages || []);
            const doneCount = (view.pages || []).filter((page) => page.url || page.error).length;
            setProgress(view.task.pageCount > 0 ? Math.min(1, doneCount / view.task.pageCount) : 0);
            setRecoveredHint(`已恢复 ${doneCount} / ${view.task.pageCount} 页进度`);
        } catch (cause) {
            setStreamError(cause instanceof Error ? cause.message : "恢复进度失败，请稍后重试");
        }
    };

    const startStreamGenerate = async () => {
        if (disabled || generating || !outline.length || !allUncertainChecked) return;
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        const key = idempotencyKey || createClientUUID();
        setIdempotencyKey(key);
        setGenerating(true);
        setStreamError("");
        setRecoveredHint("");
        setRunStatus("running");
        setProgress(0);

        const placeholders: EcommerceAgentPage[] = outline.map((page, index) => ({
            index: index + 1,
            role: page.role,
            title: page.title,
            headline: page.sellingPoints,
            url: "",
            error: "",
            status: "pending",
            aspectRatio: page.aspectRatio,
            needText: page.needText,
        }));
        setGeneratedPages(placeholders);

        let activeRunId = runId;
        const req = buildBaseRequest(outline.length, { idempotencyKey: key });

        try {
            await streamEcommerceAgentGenerate(req, {
                signal: controller.signal,
                onEvent: (event) => {
                    if (event.event === "workflow_started") {
                        const startedId = event.task_id || "";
                        if (startedId) {
                            activeRunId = startedId;
                            setRunId(startedId);
                            saveEcommerceAgentRunReceipt(scope, receiptKey, {
                                runId: startedId,
                                idempotencyKey: key,
                                projectId: event.conversation_id || projectId,
                                pageCount: outline.length,
                                aspectRatio: req.aspectRatio,
                                recommendationId: selectedRecId || undefined,
                                updatedAt: new Date().toISOString(),
                            });
                        }
                        return;
                    }
                    if (event.event === "iteration_completed" && event.data?.page) {
                        const incoming = event.data.page as EcommerceAgentPage;
                        const nextProgress = typeof event.data.progress === "number" ? event.data.progress : undefined;
                        setGeneratedPages((current) => {
                            const exists = current.some((item) => item.index === incoming.index);
                            const next = exists ? current.map((item) => (item.index === incoming.index ? { ...item, ...incoming, status: incoming.url ? "completed" : incoming.error ? "failed" : item.status } : item)) : [...current, incoming];
                            return next.sort((a, b) => a.index - b.index);
                        });
                        if (nextProgress != null) setProgress(nextProgress);
                        return;
                    }
                    if (event.event === "message" && event.data?.done) {
                        if (event.data.error) {
                            setRunStatus("failed");
                            setStreamError(event.answer?.replace(/^ERROR:\s*/, "") || "生成中断，请恢复进度检查已完成页面");
                        } else {
                            setRunStatus(String(event.data.status || "completed"));
                            setProgress(1);
                            clearEcommerceAgentRunReceipt(scope, receiptKey);
                        }
                    }
                },
            });
        } catch (cause) {
            if (cause instanceof DOMException && cause.name === "AbortError") {
                setStreamError("已暂停接收流式进度，任务回执已保留，可随时恢复。");
            } else {
                setStreamError(`${cause instanceof Error ? cause.message : "网络连接中断"}。已保留任务回执，正在尝试恢复已完成页面。`);
                if (activeRunId) {
                    await recoverTask(activeRunId);
                }
            }
        } finally {
            setGenerating(false);
        }
    };

    const handleCancel = async () => {
        abortRef.current?.abort();
        if (!runId) return;
        try {
            const view = await cancelEcommerceAgentTask(runId);
            setRunStatus(view.task.status);
            setGeneratedPages(view.pages || []);
        } catch (cause) {
            setStreamError(cause instanceof Error ? cause.message : "取消任务失败");
        }
    };

    return (
        <section className="ecs-suite-agent" aria-label="套图 Agent 策划与审阅">
            <header className="ecs-suite-agent-head">
                <div>
                    <strong>套图 Agent 策划与按页审阅</strong>
                    <small>上传 1~5 张商品图后，先核验视觉方向与商品事实，再编辑逐页大纲流式出图。</small>
                </div>
                <div className="ecs-suite-agent-head-actions">
                    <Button size="small" icon={<Sparkles size={14} />} loading={analyzing} disabled={disabled || analyzing || fileCount < 1 || fileCount > 5} onClick={() => void runAnalyze()}>
                        {analysis ? "重新分析" : "分析商品与规划"}
                    </Button>
                    <Button size="small" type="text" onClick={() => setExpanded((value) => !value)}>
                        {expanded ? "收起" : "展开"}
                    </Button>
                </div>
            </header>

            {analyzeError ? (
                <p className="ecs-suite-agent-alert is-error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    <span>{analyzeError}</span>
                </p>
            ) : null}

            {recoveredHint ? (
                <p className="ecs-suite-agent-alert is-info" role="status">
                    <CheckCircle2 size={14} aria-hidden="true" />
                    <span>{recoveredHint}</span>
                    {runId ? (
                        <Button size="small" type="text" icon={<RotateCcw size={13} />} onClick={() => void recoverTask(runId)}>
                            刷新进度
                        </Button>
                    ) : null}
                </p>
            ) : null}

            {expanded ? (
                <div className="ecs-suite-agent-body">
                    {recommendations.length > 0 ? (
                        <div className="ecs-suite-section">
                            <h4>1. 选择视觉方向（4 套推荐）</h4>
                            <div className="ecs-suite-directions">
                                {recommendations.map((rec, index) => {
                                    const chosen = rec.id === selectedRecId;
                                    return (
                                        <button key={rec.id} type="button" className={`ecs-suite-direction-card${chosen ? " is-selected" : ""}`} aria-pressed={chosen} disabled={disabled || generating} onClick={() => chooseRecommendation(rec)}>
                                            <header>
                                                <span>{String(index + 1).padStart(2, "0")}</span>
                                                <strong>{rec.label}</strong>
                                            </header>
                                            <p>{rec.style}</p>
                                            <small>{rec.why}</small>
                                            <footer>
                                                <span>{rec.aspectRatio}</span>
                                                <span>{rec.needText ? "带文案" : "纯图"}</span>
                                            </footer>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    ) : null}

                    {facts ? (
                        <div className="ecs-suite-section">
                            <h4>2. 商品事实核验清单</h4>
                            {facts.confirmedFacts.length > 0 ? (
                                <ul className="ecs-suite-facts-confirmed" aria-label="已确认商品事实">
                                    {facts.confirmedFacts.map((item) => (
                                        <li key={item}>
                                            <CheckCircle2 size={13} aria-hidden="true" />
                                            <span>{item}</span>
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                            {facts.uncertainFacts.length > 0 ? (
                                <div className="ecs-suite-facts-uncertain" role="group" aria-label="待核实商品事实">
                                    <strong>以下信息待核实（全部勾选确认后方可写入文案并生成）：</strong>
                                    {facts.uncertainFacts.map((item, index) => (
                                        <label key={`${index}-${item}`}>
                                            <Checkbox
                                                checked={checkedUncertain.has(index)}
                                                disabled={disabled || generating}
                                                onChange={(event) =>
                                                    setCheckedUncertain((current) => {
                                                        const next = new Set(current);
                                                        if (event.target.checked) next.add(index);
                                                        else next.delete(index);
                                                        return next;
                                                    })
                                                }
                                            />
                                            <span>{item}</span>
                                        </label>
                                    ))}
                                </div>
                            ) : null}
                        </div>
                    ) : null}

                    {outline.length > 0 ? (
                        <div className="ecs-suite-section">
                            <div className="ecs-suite-outline-head">
                                <h4>3. 可编辑逐页大纲（支持拖拽调序）</h4>
                                <Button size="small" icon={<Plus size={13} />} disabled={disabled || generating || outline.length >= maxPages} onClick={addPage}>
                                    添加页面
                                </Button>
                            </div>
                            <ol className="ecs-suite-outline-list">
                                {outline.map((page, index) => (
                                    <li
                                        key={page.id}
                                        draggable={!disabled && !generating}
                                        onDragStart={() => setDragIndex(index)}
                                        onDragOver={(event) => event.preventDefault()}
                                        onDrop={() => {
                                            if (dragIndex !== null) movePage(dragIndex, index);
                                            setDragIndex(null);
                                        }}
                                        onDragEnd={() => setDragIndex(null)}
                                        className={dragIndex === index ? "is-dragging" : undefined}
                                    >
                                        <header>
                                            <span className="ecs-suite-drag" aria-hidden="true">
                                                <GripVertical size={14} />
                                            </span>
                                            <span className="ecs-suite-page-no">{String(index + 1).padStart(2, "0")}</span>
                                            <Input size="small" aria-label={`第 ${index + 1} 页标题`} value={page.title} disabled={disabled || generating} onChange={(event) => updatePage(page.id, { title: event.target.value })} />
                                            <label className="ecs-suite-text-toggle">
                                                <span>带字</span>
                                                <Switch size="small" checked={page.needText} disabled={disabled || generating} onChange={(checked) => updatePage(page.id, { needText: checked })} />
                                            </label>
                                            <Button size="small" type="text" aria-label={`上移第 ${index + 1} 页`} icon={<ArrowUp size={13} />} disabled={disabled || generating || index === 0} onClick={() => movePage(index, index - 1)} />
                                            <Button
                                                size="small"
                                                type="text"
                                                aria-label={`下移第 ${index + 1} 页`}
                                                icon={<ArrowDown size={13} />}
                                                disabled={disabled || generating || index === outline.length - 1}
                                                onClick={() => movePage(index, index + 1)}
                                            />
                                            <Button size="small" type="text" danger aria-label={`删除第 ${index + 1} 页`} icon={<Trash2 size={13} />} disabled={disabled || generating || outline.length <= minPages} onClick={() => removePage(page.id)} />
                                        </header>
                                        <div className="ecs-suite-outline-fields">
                                            <label>
                                                <span>卖点</span>
                                                <Input size="small" value={page.sellingPoints} disabled={disabled || generating} placeholder="本页核心卖点" onChange={(event) => updatePage(page.id, { sellingPoints: event.target.value })} />
                                            </label>
                                            <label>
                                                <span>构图</span>
                                                <Input size="small" value={page.composition} disabled={disabled || generating} placeholder="机位、光线与留白位置" onChange={(event) => updatePage(page.id, { composition: event.target.value })} />
                                            </label>
                                        </div>
                                    </li>
                                ))}
                            </ol>

                            <footer className="ecs-suite-quote-bar">
                                <div className="ecs-suite-quote-meta" aria-live="polite">
                                    <strong>
                                        {outline.length} 页 · 预计 {quoteLoading ? "计算中…" : `${creditText(quote?.totalMicrocredits)} 积分`}
                                    </strong>
                                    {quoteError ? <small className="is-error">{quoteError}</small> : quote ? <small>单价 {creditText(quote.unitMicrocredits)} 积分/页</small> : null}
                                </div>
                                <div className="ecs-suite-quote-actions">
                                    {generating ? (
                                        <Button size="small" icon={<Square size={12} />} onClick={() => void handleCancel()}>
                                            停止
                                        </Button>
                                    ) : null}
                                    {runId && !generating ? (
                                        <Button size="small" icon={<RotateCcw size={13} />} onClick={() => void recoverTask(runId)}>
                                            恢复进度
                                        </Button>
                                    ) : null}
                                    <Button
                                        type="primary"
                                        size="small"
                                        icon={generating ? <LoaderCircle size={13} className="commerce-planning-spin" /> : <Sparkles size={13} />}
                                        disabled={disabled || generating || !allUncertainChecked}
                                        onClick={() => void startStreamGenerate()}
                                    >
                                        {generating ? `流式生成中 ${Math.round(progress * 100)}%` : !allUncertainChecked ? "请先勾选确认待核实事实" : `流式生成 ${outline.length} 页`}
                                    </Button>
                                </div>
                            </footer>
                        </div>
                    ) : null}

                    {streamError ? (
                        <p className="ecs-suite-agent-alert is-error" role="alert">
                            <AlertCircle size={14} aria-hidden="true" />
                            <span>{streamError}</span>
                            {runId ? (
                                <Button size="small" type="text" onClick={() => void recoverTask(runId)}>
                                    重新拉取
                                </Button>
                            ) : null}
                        </p>
                    ) : null}

                    {generatedPages.length > 0 ? (
                        <div className="ecs-suite-section">
                            <div className="ecs-suite-outline-head">
                                <h4>
                                    流式画廊进度（{generatedPages.filter((page) => page.url).length} / {generatedPages.length} 页）
                                </h4>
                                {runStatus ? <small className="ecs-suite-run-status">{runStatus === "completed" ? "已完成" : runStatus === "running" ? "生成中" : runStatus === "cancelled" ? "已取消" : "部分失败"}</small> : null}
                            </div>
                            <div className="ecs-suite-gallery">
                                {generatedPages.map((page) => (
                                    <article key={page.index} className={`ecs-suite-gallery-card${page.url ? " is-done" : page.error ? " is-failed" : ""}`}>
                                        <div className="ecs-suite-gallery-media">
                                            {page.url ? (
                                                <CommerceResultImage ratio={commerceCanvasAspect(page.aspectRatio || "1:1")} src={page.url} alt={`第 ${page.index} 页 ${page.title}`} loading="lazy" />
                                            ) : page.error ? (
                                                <p className="ecs-suite-gallery-error">{page.error}</p>
                                            ) : (
                                                <CommerceGeneratingArtwork queued={page.status === "pending"} label={String(page.index).padStart(2, "0")} />
                                            )}
                                        </div>
                                        <footer>
                                            <strong>
                                                {String(page.index).padStart(2, "0")} · {page.title || page.role}
                                            </strong>
                                            {page.headline ? <small>{page.headline}</small> : null}
                                        </footer>
                                    </article>
                                ))}
                            </div>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </section>
    );
}
