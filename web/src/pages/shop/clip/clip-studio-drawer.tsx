import { Alert, App, Button, Input, InputNumber, Progress, Segmented, Select, Slider, Switch, Tag, Tooltip } from "antd";
import { AlertTriangle, ArrowDown, ArrowUp, AudioLines, CheckCircle2, Clapperboard, Download, Film, Mic, Music, Plus, Send, Sparkles, Square, Trash2, Type, Upload, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useNavigate } from "react-router";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import { EmptyState } from "@/components/ui/product/empty-state";
import { openMarketingPublish } from "@/lib/marketing-navigation";
import {
    DEFAULT_AI_COMPLIANCE_TEXT,
    DOUYIN_MAX_CLIPS,
    DOUYIN_MAX_TOTAL_DURATION_MS,
    cancelShopClipAttempt,
    createShopClipProject,
    getShopClipAttempt,
    getShopClipProject,
    renderShopClip,
    transcribeShopClip,
    updateShopClipProject,
    type ShopClipAspectMode,
    type ShopClipAttempt,
    type ShopClipFlowerPosition,
    type ShopClipFlowerTextOverlay,
    type ShopClipProject,
    type ShopClipRenderConfig,
    type ShopClipSubtitleCue,
} from "@/services/api/clip";
import { ApiError } from "@/services/api/request";
import { resourceFileUrl, uploadResourceFile } from "@/services/api/resources";
import { useUserStore } from "@/stores/use-user-store";

import {
    ASPECT_MODE_OPTIONS,
    DEFAULT_FLOWER_STROKE_COLOR,
    DEFAULT_FLOWER_STROKE_WIDTH,
    FLOWER_BOX_COLOR_OPTIONS,
    FLOWER_FONT_COLOR_OPTIONS,
    FLOWER_POSITION_OPTIONS,
    FLOWER_STROKE_COLOR_OPTIONS,
    FLOWER_STYLE_PRESETS,
    formatDurationCompact,
    formatSubtitleSRT,
    parseSubtitleText,
    validateClipLimits,
    type ClipSegmentDraft,
} from "./clip-helpers";
import "./clip-studio.css";

export interface ClipStudioSeedSegment {
    resourceId: string;
    title: string;
    durationMs: number;
}

export interface ClipStudioAvailableVideo {
    resourceId: string;
    title: string;
    durationMs: number;
}

export interface ClipStudioDrawerProps {
    open: boolean;
    clipId?: string | null;
    initialSegments?: ClipStudioSeedSegment[];
    availableVideos?: ClipStudioAvailableVideo[];
    onClose: () => void;
    onSaved?: (project: ShopClipProject) => void;
}

interface FlowerDraft extends ShopClipFlowerTextOverlay {
    key: string;
}

function makeDraftKey(prefix: string): string {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeStrokeWidth(value: unknown): number {
    if (typeof value === "number" && Number.isFinite(value)) {
        return Math.max(0, Math.min(12, Math.round(value)));
    }
    return DEFAULT_FLOWER_STROKE_WIDTH;
}

function parseSavedConfig(raw?: string): ShopClipRenderConfig | null {
    if (!raw?.trim()) return null;
    try {
        const parsed = JSON.parse(raw) as ShopClipRenderConfig;
        return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
        return null;
    }
}

function parseSavedSubtitles(raw?: string): ShopClipSubtitleCue[] {
    if (!raw?.trim()) return [];
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((item): item is ShopClipSubtitleCue => Boolean(item) && typeof item === "object" && typeof (item as ShopClipSubtitleCue).text === "string" && typeof (item as ShopClipSubtitleCue).endMs === "number");
    } catch {
        return [];
    }
}

export function ClipStudioDrawer({ open, clipId, initialSegments, availableVideos = [], onClose, onSaved }: ClipStudioDrawerProps) {
    const navigate = useNavigate();
    const { message } = App.useApp();
    const shopClipEnabled = useUserStore((state) => state.features.shopClipEnabled);
    const userId = useUserStore((state) => state.user?.id || "");

    const subtitleRef = useRef<HTMLTextAreaElement | null>(null);
    const bgmInputRef = useRef<HTMLInputElement | null>(null);
    const pollTimerRef = useRef<number | null>(null);

    const [loadingProject, setLoadingProject] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [projectId, setProjectId] = useState<string | null>(null);
    const [title, setTitle] = useState("抖音直发成片");
    const [segments, setSegments] = useState<ClipSegmentDraft[]>([]);
    const [addVideoId, setAddVideoId] = useState<string | undefined>(undefined);

    const [aspectMode, setAspectMode] = useState<ShopClipAspectMode>("crop");
    const [subtitleText, setSubtitleText] = useState("");
    const [transcribeScope, setTranscribeScope] = useState<string>("all");
    const [whisperNotice, setWhisperNotice] = useState<string | null>(null);
    const [transcribing, setTranscribing] = useState(false);

    const [probeFailedKeys, setProbeFailedKeys] = useState<Record<string, boolean>>({});
    const [flowerTexts, setFlowerTexts] = useState<FlowerDraft[]>([]);
    const [bgmResourceId, setBgmResourceId] = useState("");
    const [bgmFileName, setBgmFileName] = useState("");
    const [bgmCleared, setBgmCleared] = useState(false);
    const [uploadingBgm, setUploadingBgm] = useState(false);
    const [voiceVolume, setVoiceVolume] = useState(1.0);
    const [bgmVolume, setBgmVolume] = useState(0.35);

    const [aiComplianceEnabled, setAiComplianceEnabled] = useState(true);
    const [aiComplianceText, setAiComplianceText] = useState(DEFAULT_AI_COMPLIANCE_TEXT);

    const [saving, setSaving] = useState(false);
    const [rendering, setRendering] = useState(false);
    const [canceling, setCanceling] = useState(false);
    const [attempt, setAttempt] = useState<ShopClipAttempt | null>(null);
    const [outputResourceId, setOutputResourceId] = useState("");

    const stopPolling = useCallback(() => {
        if (pollTimerRef.current !== null) {
            window.clearTimeout(pollTimerRef.current);
            pollTimerRef.current = null;
        }
    }, []);

    useEffect(() => {
        return () => stopPolling();
    }, [stopPolling]);

    // Reset state whenever drawer opens for a new clip or seed selection.
    useEffect(() => {
        if (!open) {
            stopPolling();
            return;
        }
        setLoadError(null);
        setWhisperNotice(null);
        setAddVideoId(undefined);
        setTranscribeScope("all");
        setProbeFailedKeys({});
        setBgmCleared(false);

        if (clipId) {
            let cancelled = false;
            setLoadingProject(true);
            getShopClipProject(clipId)
                .then((detail) => {
                    if (cancelled) return;
                    const proj = detail.project;
                    setProjectId(proj.id);
                    setTitle(proj.title || "抖音直发成片");
                    setBgmResourceId(proj.bgmResourceId || "");
                    setBgmFileName(proj.bgmResourceId ? `已绑定音频（${proj.bgmResourceId.slice(0, 8)}）` : "");
                    setOutputResourceId(proj.outputResourceId || detail.latestAttempt?.outputResourceId || "");
                    setAttempt(detail.latestAttempt ?? null);

                    const mappedSegments: ClipSegmentDraft[] = (detail.resources ?? []).map((res, index) => ({
                        key: res.id || makeDraftKey(`seg-${index}`),
                        resourceId: res.resourceId,
                        title: availableVideos.find((v) => v.resourceId === res.resourceId)?.title || `片段 ${index + 1}`,
                        trimStartMs: res.trimStartMs || 0,
                        trimEndMs: res.trimEndMs || 0,
                        durationMs: res.durationMs || Math.max(0, (res.trimEndMs || 0) - (res.trimStartMs || 0)),
                    }));
                    setSegments(mappedSegments);

                    const savedConfig = parseSavedConfig(proj.configJson);
                    setAspectMode(savedConfig?.aspectMode || "crop");
                    setVoiceVolume(typeof savedConfig?.voiceVolume === "number" ? savedConfig.voiceVolume : 1.0);
                    setBgmVolume(typeof savedConfig?.bgmVolume === "number" ? savedConfig.bgmVolume : 0.35);
                    setAiComplianceEnabled(typeof savedConfig?.aiComplianceEnabled === "boolean" ? savedConfig.aiComplianceEnabled : true);
                    setAiComplianceText(savedConfig?.aiComplianceText || DEFAULT_AI_COMPLIANCE_TEXT);

                    const savedFlowers = Array.isArray(savedConfig?.flowerTexts) ? savedConfig.flowerTexts : [];
                    setFlowerTexts(
                        savedFlowers.map((ft) => ({
                            ...ft,
                            strokeWidth: normalizeStrokeWidth(ft.strokeWidth),
                            strokeColor: ft.strokeColor || DEFAULT_FLOWER_STROKE_COLOR,
                            key: makeDraftKey("flower"),
                        })),
                    );

                    const cues = savedConfig?.subtitles?.length ? savedConfig.subtitles : parseSavedSubtitles(proj.subtitlesJson);
                    setSubtitleText(cues.length > 0 ? formatSubtitleSRT(cues) : "");
                })
                .catch((error) => {
                    if (cancelled) return;
                    setLoadError(error instanceof Error && error.message ? error.message : "加载成片工程失败");
                })
                .finally(() => {
                    if (!cancelled) setLoadingProject(false);
                });
            return () => {
                cancelled = true;
            };
        }

        // New draft project from selected videos
        setProjectId(null);
        setTitle("抖音直发成片");
        setSegments(
            (initialSegments ?? []).map((seed) => {
                const knownDurationMs = seed.durationMs > 0 ? Math.round(seed.durationMs) : 0;
                return {
                    key: makeDraftKey("seg"),
                    resourceId: seed.resourceId,
                    title: seed.title,
                    trimStartMs: 0,
                    trimEndMs: knownDurationMs,
                    durationMs: knownDurationMs,
                };
            }),
        );
        setAspectMode("crop");
        setSubtitleText("");
        setFlowerTexts([]);
        setBgmResourceId("");
        setBgmFileName("");
        setVoiceVolume(1.0);
        setBgmVolume(0.35);
        setAiComplianceEnabled(true);
        setAiComplianceText(DEFAULT_AI_COMPLIANCE_TEXT);
        setAttempt(null);
        setOutputResourceId("");
    }, [open, clipId, initialSegments, availableVideos, userId, stopPolling]);

    useEffect(() => {
        if (transcribeScope === "all") return;
        if (!segments.some((seg) => seg.resourceId === transcribeScope)) {
            setTranscribeScope("all");
        }
    }, [segments, transcribeScope]);

    const limits = useMemo(() => validateClipLimits(segments), [segments]);
    const parsedCues = useMemo(() => parseSubtitleText(subtitleText, limits.totalDurationMs), [subtitleText, limits.totalDurationMs]);
    const isAttemptActive = attempt?.status === "queued" || attempt?.status === "running";
    const pendingProbeSegments = useMemo(() => segments.filter((seg) => seg.durationMs <= 0 && seg.resourceId && !probeFailedKeys[seg.key]), [segments, probeFailedKeys]);

    // Poll active render attempt every 1.5s.
    useEffect(() => {
        stopPolling();
        if (!open || !projectId || !attempt?.id || !isAttemptActive) return;

        let cancelled = false;
        const poll = async () => {
            try {
                const latest = await getShopClipAttempt(projectId, attempt.id);
                if (cancelled) return;
                setAttempt(latest);
                if (latest.status === "succeeded" && latest.outputResourceId) {
                    setOutputResourceId(latest.outputResourceId);
                    message.success("抖音直发成片渲染完成");
                    return;
                }
                if (latest.status === "failed") {
                    message.error(latest.errorMessage || "成片渲染失败");
                    return;
                }
                if (latest.status === "canceled") {
                    message.info("成片渲染已取消");
                    return;
                }
                pollTimerRef.current = window.setTimeout(poll, 1500);
            } catch {
                if (!cancelled) {
                    pollTimerRef.current = window.setTimeout(poll, 2500);
                }
            }
        };
        pollTimerRef.current = window.setTimeout(poll, 1200);
        return () => {
            cancelled = true;
            stopPolling();
        };
    }, [open, projectId, attempt?.id, isAttemptActive, stopPolling, message]);

    const buildRenderConfig = useCallback((): ShopClipRenderConfig => {
        const clampedFlowers: ShopClipFlowerTextOverlay[] = flowerTexts
            .filter((ft) => ft.text.trim().length > 0)
            .map((ft) => {
                const maxMs = Math.max(1000, limits.totalDurationMs);
                const startMs = Math.max(0, Math.min(ft.startMs, maxMs - 100));
                const endMs = Math.max(startMs + 100, Math.min(ft.endMs, maxMs));
                return {
                    text: ft.text.trim(),
                    startMs,
                    endMs,
                    position: ft.position || "top",
                    fontSize: ft.fontSize || 64,
                    fontColor: ft.fontColor || "white",
                    boxColor: ft.boxColor || undefined,
                    strokeWidth: normalizeStrokeWidth(ft.strokeWidth),
                    strokeColor: ft.strokeColor || DEFAULT_FLOWER_STROKE_COLOR,
                    marginY: ft.marginY || undefined,
                };
            });

        const shouldClearBgm = bgmCleared && !bgmResourceId;
        return {
            aspectMode,
            subtitles: parsedCues,
            flowerTexts: clampedFlowers,
            voiceVolume,
            bgmVolume,
            aiComplianceEnabled,
            aiComplianceText: aiComplianceText.trim() || DEFAULT_AI_COMPLIANCE_TEXT,
            ...(shouldClearBgm ? { bgmResourceId: "", clearBgm: true } : bgmResourceId ? { bgmResourceId } : {}),
        };
    }, [aspectMode, parsedCues, flowerTexts, voiceVolume, bgmVolume, aiComplianceEnabled, aiComplianceText, bgmResourceId, bgmCleared, limits.totalDurationMs]);

    const persistProject = useCallback(async (): Promise<ShopClipProject> => {
        const cleanTitle = title.trim() || "抖音直发成片";
        const renderConfig = buildRenderConfig();
        const shouldClearBgm = bgmCleared && !bgmResourceId;
        const { clearBgm: _ignoredClearBgm, bgmResourceId: configBgmResourceId, ...restConfig } = renderConfig;
        const storedConfig = configBgmResourceId ? { ...restConfig, bgmResourceId: configBgmResourceId } : restConfig;
        const payload = {
            title: cleanTitle,
            ...(shouldClearBgm ? { bgmResourceId: "", clearBgm: true } : bgmResourceId ? { bgmResourceId } : {}),
            subtitlesJson: JSON.stringify(renderConfig.subtitles ?? []),
            configJson: JSON.stringify(storedConfig),
            resources: segments.map((seg, idx) => ({
                resourceId: seg.resourceId,
                kind: "video",
                sortOrder: idx,
                trimStartMs: Math.max(0, Math.round(seg.trimStartMs)),
                trimEndMs: Math.max(0, Math.round(seg.trimEndMs)),
                durationMs: Math.max(0, Math.round(seg.durationMs)),
                captionText: seg.title,
            })),
        };
        const detail = projectId ? await updateShopClipProject(projectId, payload) : await createShopClipProject(payload);
        setProjectId(detail.project.id);
        onSaved?.(detail.project);
        return detail.project;
    }, [title, bgmResourceId, bgmCleared, segments, projectId, buildRenderConfig, onSaved]);

    const handleSave = async () => {
        if (!shopClipEnabled) return;
        setSaving(true);
        try {
            await persistProject();
            message.success("成片工程已保存");
        } catch (error) {
            message.error(error instanceof Error && error.message ? error.message : "保存工程失败");
        } finally {
            setSaving(false);
        }
    };

    const handleTranscribe = async () => {
        if (!shopClipEnabled) return;
        if (segments.length === 0) {
            message.warning("请先添加至少一段视频素材后再转写字幕");
            return;
        }
        setTranscribing(true);
        setWhisperNotice(null);
        try {
            const saved = await persistProject();
            const transcribeReq = segments.length === 1 ? { resourceId: segments[0].resourceId } : transcribeScope !== "all" ? { resourceId: transcribeScope } : {};
            const result = await transcribeShopClip(saved.id, transcribeReq);
            const nextText = result.srt?.trim() || formatSubtitleSRT(result.segments ?? []);
            setSubtitleText(nextText);
            message.success(`字幕转写完成（共 ${result.segments?.length ?? 0} 条）`);
        } catch (error) {
            if (error instanceof ApiError && error.reason === "WHISPER_NOT_CONFIGURED") {
                const tip = "系统未配置语音转写服务，请手动粘贴或编辑字幕";
                setWhisperNotice(tip);
                message.warning(tip);
                window.setTimeout(() => subtitleRef.current?.focus(), 60);
                return;
            }
            if (error instanceof ApiError && error.reason === "WHISPER_UPSTREAM_ERROR") {
                const tip = "语音转写服务暂不可用，请手动粘贴或编辑字幕";
                setWhisperNotice(tip);
                message.warning(tip);
                window.setTimeout(() => subtitleRef.current?.focus(), 60);
                return;
            }
            message.error(error instanceof Error && error.message ? error.message : "自动转写失败，请手动编辑字幕");
        } finally {
            setTranscribing(false);
        }
    };

    const handleRender = async () => {
        if (!shopClipEnabled || !limits.canRender || isAttemptActive) return;
        setRendering(true);
        try {
            const saved = await persistProject();
            const createdAttempt = await renderShopClip(saved.id, buildRenderConfig());
            setAttempt(createdAttempt);
            message.success("已提交抖音直发包装渲染任务");
        } catch (error) {
            message.error(error instanceof Error && error.message ? error.message : "提交渲染失败");
        } finally {
            setRendering(false);
        }
    };

    const handleCancelRender = async () => {
        if (!projectId || !attempt?.id) return;
        setCanceling(true);
        try {
            const updated = await cancelShopClipAttempt(projectId, attempt.id);
            setAttempt(updated);
            message.info("已发送取消渲染请求");
        } catch (error) {
            message.error(error instanceof Error && error.message ? error.message : "取消渲染失败");
        } finally {
            setCanceling(false);
        }
    };

    const handleBgmUpload = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file || !shopClipEnabled) return;
        setUploadingBgm(true);
        try {
            const resource = await uploadResourceFile(file, "audio", { fileName: file.name });
            setBgmResourceId(resource.id);
            setBgmFileName(file.name);
            setBgmCleared(false);
            message.success("背景音乐上传成功");
        } catch (error) {
            message.error(error instanceof Error && error.message ? error.message : "上传背景音乐失败");
        } finally {
            setUploadingBgm(false);
        }
    };

    const handleAddSegment = () => {
        if (!addVideoId) return;
        const found = availableVideos.find((v) => v.resourceId === addVideoId);
        if (!found) return;
        const knownDurationMs = found.durationMs > 0 ? Math.round(found.durationMs) : 0;
        setSegments((prev) => [
            ...prev,
            {
                key: makeDraftKey("seg"),
                resourceId: found.resourceId,
                title: found.title,
                trimStartMs: 0,
                trimEndMs: knownDurationMs,
                durationMs: knownDurationMs,
            },
        ]);
        setAddVideoId(undefined);
    };

    const handleMoveSegment = (index: number, delta: -1 | 1) => {
        setSegments((prev) => {
            const target = index + delta;
            if (target < 0 || target >= prev.length) return prev;
            const next = [...prev];
            const [item] = next.splice(index, 1);
            next.splice(target, 0, item);
            return next;
        });
    };

    const handleAddFlowerText = () => {
        const defaultEnd = Math.min(Math.max(3000, limits.totalDurationMs || 5000), limits.totalDurationMs || 5000);
        setFlowerTexts((prev) => [
            ...prev,
            {
                key: makeDraftKey("flower"),
                text: "限时爆款直降",
                startMs: 0,
                endMs: defaultEnd,
                position: "top",
                fontSize: 64,
                fontColor: "yellow",
                boxColor: "black@0.55",
                strokeWidth: DEFAULT_FLOWER_STROKE_WIDTH,
                strokeColor: DEFAULT_FLOWER_STROKE_COLOR,
            },
        ]);
    };

    const durationPercent = Math.min(100, Math.round((limits.totalDurationMs / DOUYIN_MAX_TOTAL_DURATION_MS) * 100));
    const renderDisabledReason = !shopClipEnabled ? "管理员未开启抖音直发包装功能（已渲染成片仍可预览、下载与发送）" : limits.blockReason || (isAttemptActive ? "当前已有渲染任务正在执行" : undefined);

    const outputVideoUrl = outputResourceId ? resourceFileUrl(outputResourceId) : "";

    return (
        <AppDrawer open={open} onClose={onClose} size="min(960px, 100vw)" flush title={null} closable={false} className="clip-studio-drawer" aria-label="抖音直发包装工作台">
            <div className="clip-studio-shell">
                <header className="clip-studio-header">
                    <div className="clip-studio-header-main">
                        <span className="clip-studio-badge">
                            <Clapperboard size={14} aria-hidden />
                            9:16 抖音直发包装
                        </span>
                        <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} disabled={!shopClipEnabled} placeholder="输入成片标题" className="clip-studio-title-input" aria-label="成片工程标题" />
                    </div>
                    <Button type="text" icon={<X size={18} aria-hidden />} onClick={onClose} aria-label="关闭包装工作台" />
                </header>

                <div className="clip-studio-body">
                    {!shopClipEnabled ? <Alert type="info" showIcon title="抖音直发包装编辑已关闭" description="当前环境未开启 shopClipEnabled，无法新建或重新渲染成片；已渲染完成的成片仍可正常播放、下载并发送至营销发布工作台。" /> : null}

                    {loadError ? <Alert type="error" showIcon title="加载失败" description={loadError} /> : null}

                    {loadingProject ? (
                        <div className="clip-studio-loading">正在加载成片工程…</div>
                    ) : (
                        <div className="clip-studio-grid">
                            {/* Left Column: Segments, Subtitles, Flower Text, Audio */}
                            <div className="clip-studio-col">
                                {/* 1. Segments & Duration Bar */}
                                <section className="clip-studio-section">
                                    <div className="clip-studio-section-head">
                                        <h3>
                                            <Film size={15} aria-hidden />
                                            视频片段拼接
                                            <span className={`clip-studio-count-badge${limits.overClips ? " is-error" : ""}`}>
                                                {segments.length} / {DOUYIN_MAX_CLIPS} 段
                                            </span>
                                        </h3>
                                        <span className={`clip-studio-duration-pill ${limits.overDuration ? "is-over" : ""}`}>
                                            {(limits.totalDurationMs / 1000).toFixed(1)}s / {DOUYIN_MAX_TOTAL_DURATION_MS / 1000}s
                                        </span>
                                    </div>

                                    <Progress percent={durationPercent} showInfo={false} size="small" status={limits.overDuration || limits.overClips ? "exception" : "active"} />
                                    {limits.overDuration || limits.overClips ? (
                                        <p className="clip-studio-error-text">
                                            <AlertTriangle size={14} aria-hidden />
                                            {limits.blockReason}
                                        </p>
                                    ) : null}

                                    <div className="clip-studio-add-row">
                                        <Select
                                            value={addVideoId}
                                            onChange={setAddVideoId}
                                            placeholder="从作品库选择视频片段追加"
                                            disabled={!shopClipEnabled || availableVideos.length === 0}
                                            options={availableVideos.map((v) => ({
                                                value: v.resourceId,
                                                label: `${v.title}（${v.durationMs > 0 ? formatDurationCompact(v.durationMs) : "待探测时长"}）`,
                                            }))}
                                            style={{ flex: 1, minWidth: 0 }}
                                            showSearch
                                            optionFilterProp="label"
                                        />
                                        <Button icon={<Plus size={14} aria-hidden />} disabled={!shopClipEnabled || !addVideoId} onClick={handleAddSegment}>
                                            添加
                                        </Button>
                                    </div>

                                    {segments.length === 0 ? (
                                        <EmptyState size="compact" icon={Film} title="尚未添加视频片段" description="可从上方下拉框追加视频，或在作品库勾选视频后一键导入（最多 10 段、180 秒）。" />
                                    ) : (
                                        <ul className="clip-studio-seg-list">
                                            {segments.map((seg, index) => (
                                                <li key={seg.key} className="clip-studio-seg-item">
                                                    <span className="clip-studio-seg-index">{index + 1}</span>
                                                    <div className="clip-studio-seg-meta">
                                                        <strong title={seg.title}>{seg.title}</strong>
                                                        <div className="clip-studio-seg-fields">
                                                            <label>
                                                                起始(s)
                                                                <InputNumber
                                                                    size="small"
                                                                    min={0}
                                                                    step={0.5}
                                                                    disabled={!shopClipEnabled}
                                                                    value={Number((seg.trimStartMs / 1000).toFixed(1))}
                                                                    onChange={(val) => {
                                                                        const startMs = Math.max(0, Math.round((Number(val) || 0) * 1000));
                                                                        setSegments((prev) => prev.map((row) => (row.key === seg.key ? { ...row, trimStartMs: startMs } : row)));
                                                                    }}
                                                                />
                                                            </label>
                                                            <label>
                                                                时长(s)
                                                                <InputNumber
                                                                    size="small"
                                                                    min={0.5}
                                                                    max={180}
                                                                    step={0.5}
                                                                    placeholder="待探测"
                                                                    disabled={!shopClipEnabled}
                                                                    value={seg.durationMs > 0 ? Number((seg.durationMs / 1000).toFixed(1)) : undefined}
                                                                    onChange={(val) => {
                                                                        const durationMs = Math.max(0, Math.round((Number(val) || 0) * 1000));
                                                                        setSegments((prev) => prev.map((row) => (row.key === seg.key ? { ...row, durationMs, trimEndMs: row.trimStartMs + durationMs } : row)));
                                                                        if (durationMs > 0) {
                                                                            setProbeFailedKeys((prev) => {
                                                                                if (!prev[seg.key]) return prev;
                                                                                const next = { ...prev };
                                                                                delete next[seg.key];
                                                                                return next;
                                                                            });
                                                                        }
                                                                    }}
                                                                />
                                                            </label>
                                                            {seg.durationMs <= 0 ? <Tag color={probeFailedKeys[seg.key] ? "error" : "warning"}>{probeFailedKeys[seg.key] ? "探测失败，请手填" : "待探测时长"}</Tag> : null}
                                                        </div>
                                                    </div>
                                                    <div className="clip-studio-seg-actions">
                                                        <Button type="text" size="small" icon={<ArrowUp size={14} aria-hidden />} disabled={!shopClipEnabled || index === 0} onClick={() => handleMoveSegment(index, -1)} aria-label="上移片段" />
                                                        <Button
                                                            type="text"
                                                            size="small"
                                                            icon={<ArrowDown size={14} aria-hidden />}
                                                            disabled={!shopClipEnabled || index === segments.length - 1}
                                                            onClick={() => handleMoveSegment(index, 1)}
                                                            aria-label="下移片段"
                                                        />
                                                        <Button
                                                            type="text"
                                                            size="small"
                                                            danger
                                                            icon={<Trash2 size={14} aria-hidden />}
                                                            disabled={!shopClipEnabled}
                                                            onClick={() => setSegments((prev) => prev.filter((row) => row.key !== seg.key))}
                                                            aria-label="移除片段"
                                                        />
                                                    </div>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </section>

                                {/* 2. Subtitles & Whisper transcription */}
                                <section className="clip-studio-section">
                                    <div className="clip-studio-section-head">
                                        <h3>
                                            <AudioLines size={15} aria-hidden />
                                            字幕与语音转写
                                            <span className="clip-studio-count-badge">{parsedCues.length} 条字幕</span>
                                        </h3>
                                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2)" }}>
                                            {segments.length > 1 ? (
                                                <Select
                                                    size="small"
                                                    value={transcribeScope}
                                                    disabled={!shopClipEnabled || transcribing}
                                                    onChange={setTranscribeScope}
                                                    style={{ minWidth: 168 }}
                                                    aria-label="语音转写范围"
                                                    options={[
                                                        { value: "all", label: `全部 ${segments.length} 段按序合并` },
                                                        ...segments.map((seg, idx) => ({
                                                            value: seg.resourceId,
                                                            label: `仅第 ${idx + 1} 段：${seg.title}`,
                                                        })),
                                                    ]}
                                                />
                                            ) : null}
                                            <Button size="small" icon={<Mic size={14} aria-hidden />} loading={transcribing} disabled={!shopClipEnabled || segments.length === 0} onClick={handleTranscribe}>
                                                自动转写字幕
                                            </Button>
                                        </div>
                                    </div>

                                    {whisperNotice ? <Alert type="warning" showIcon closable onClose={() => setWhisperNotice(null)} title={whisperNotice} /> : null}

                                    <textarea
                                        ref={subtitleRef}
                                        className="clip-studio-textarea"
                                        rows={6}
                                        value={subtitleText}
                                        disabled={!shopClipEnabled}
                                        onChange={(e) => setSubtitleText(e.target.value)}
                                        placeholder={"支持粘贴标准 SRT 时间轴字幕，或直接输入多行文案（将按总时长自动均分时间轴）。\n例如：\n00:00:00,000 --> 00:00:03,000\n这件显瘦连衣裙夏天穿真的超凉快！"}
                                        aria-label="字幕编辑区"
                                    />
                                    <p className="clip-studio-hint">后端自动使用 Noto Sans CJK 字体烧录 9:16 清晰描边字幕。</p>
                                </section>

                                {/* 3. Flower Text */}
                                <section className="clip-studio-section">
                                    <div className="clip-studio-section-head">
                                        <h3>
                                            <Type size={15} aria-hidden />
                                            动态花字
                                            <span className="clip-studio-count-badge">{flowerTexts.length} 条</span>
                                        </h3>
                                        <Button size="small" icon={<Plus size={14} aria-hidden />} disabled={!shopClipEnabled} onClick={handleAddFlowerText}>
                                            添加花字
                                        </Button>
                                    </div>

                                    {flowerTexts.length === 0 ? (
                                        <p className="clip-studio-hint">可选添加卖点标题、促销贴条等动态花字，支持预设样式、位置、字号与底框描边。</p>
                                    ) : (
                                        <div className="clip-studio-flower-list">
                                            {flowerTexts.map((ft) => (
                                                <div key={ft.key} className="clip-studio-flower-card">
                                                    <div className="clip-studio-flower-top">
                                                        <Input
                                                            value={ft.text}
                                                            disabled={!shopClipEnabled}
                                                            placeholder="输入花字文案"
                                                            onChange={(e) => setFlowerTexts((prev) => prev.map((row) => (row.key === ft.key ? { ...row, text: e.target.value } : row)))}
                                                        />
                                                        <Button
                                                            type="text"
                                                            danger
                                                            size="small"
                                                            icon={<Trash2 size={14} aria-hidden />}
                                                            disabled={!shopClipEnabled}
                                                            onClick={() => setFlowerTexts((prev) => prev.filter((row) => row.key !== ft.key))}
                                                            aria-label="删除花字"
                                                        />
                                                    </div>

                                                    <div className="clip-studio-preset-row">
                                                        {FLOWER_STYLE_PRESETS.map((preset) => (
                                                            <button
                                                                key={preset.id}
                                                                type="button"
                                                                disabled={!shopClipEnabled}
                                                                className={`clip-studio-preset-chip ${ft.fontColor === preset.fontColor && (ft.boxColor || "") === preset.boxColor ? "is-active" : ""}`}
                                                                onClick={() => setFlowerTexts((prev) => prev.map((row) => (row.key === ft.key ? { ...row, fontColor: preset.fontColor, boxColor: preset.boxColor } : row)))}
                                                            >
                                                                {preset.label}
                                                            </button>
                                                        ))}
                                                    </div>

                                                    <div className="clip-studio-flower-controls">
                                                        <label>
                                                            位置
                                                            <Select
                                                                size="small"
                                                                disabled={!shopClipEnabled}
                                                                value={ft.position || "top"}
                                                                options={FLOWER_POSITION_OPTIONS}
                                                                onChange={(position: ShopClipFlowerPosition) => setFlowerTexts((prev) => prev.map((row) => (row.key === ft.key ? { ...row, position } : row)))}
                                                            />
                                                        </label>
                                                        <label>
                                                            文字色
                                                            <Select
                                                                size="small"
                                                                disabled={!shopClipEnabled}
                                                                value={ft.fontColor || "white"}
                                                                options={FLOWER_FONT_COLOR_OPTIONS}
                                                                onChange={(fontColor: string) => setFlowerTexts((prev) => prev.map((row) => (row.key === ft.key ? { ...row, fontColor } : row)))}
                                                            />
                                                        </label>
                                                        <label>
                                                            底框
                                                            <Select
                                                                size="small"
                                                                disabled={!shopClipEnabled}
                                                                value={ft.boxColor || ""}
                                                                options={FLOWER_BOX_COLOR_OPTIONS}
                                                                onChange={(boxColor: string) => setFlowerTexts((prev) => prev.map((row) => (row.key === ft.key ? { ...row, boxColor } : row)))}
                                                            />
                                                        </label>
                                                        <label>
                                                            描边色
                                                            <Select
                                                                size="small"
                                                                disabled={!shopClipEnabled || normalizeStrokeWidth(ft.strokeWidth) === 0}
                                                                value={ft.strokeColor || DEFAULT_FLOWER_STROKE_COLOR}
                                                                options={FLOWER_STROKE_COLOR_OPTIONS}
                                                                onChange={(strokeColor: string) => setFlowerTexts((prev) => prev.map((row) => (row.key === ft.key ? { ...row, strokeColor } : row)))}
                                                            />
                                                        </label>
                                                        <label>
                                                            起始(s)
                                                            <InputNumber
                                                                size="small"
                                                                min={0}
                                                                step={0.5}
                                                                disabled={!shopClipEnabled}
                                                                value={Number((ft.startMs / 1000).toFixed(1))}
                                                                onChange={(val) => setFlowerTexts((prev) => prev.map((row) => (row.key === ft.key ? { ...row, startMs: Math.max(0, Math.round((Number(val) || 0) * 1000)) } : row)))}
                                                            />
                                                        </label>
                                                        <label>
                                                            结束(s)
                                                            <InputNumber
                                                                size="small"
                                                                min={0.5}
                                                                step={0.5}
                                                                disabled={!shopClipEnabled}
                                                                value={Number((ft.endMs / 1000).toFixed(1))}
                                                                onChange={(val) => setFlowerTexts((prev) => prev.map((row) => (row.key === ft.key ? { ...row, endMs: Math.max(500, Math.round((Number(val) || 0) * 1000)) } : row)))}
                                                            />
                                                        </label>
                                                    </div>

                                                    <label className="clip-studio-slider-row">
                                                        <span>字号：{ft.fontSize || 64}px</span>
                                                        <Slider
                                                            min={28}
                                                            max={120}
                                                            disabled={!shopClipEnabled}
                                                            value={ft.fontSize || 64}
                                                            onChange={(fontSize) => setFlowerTexts((prev) => prev.map((row) => (row.key === ft.key ? { ...row, fontSize } : row)))}
                                                        />
                                                    </label>
                                                    <label className="clip-studio-slider-row">
                                                        <span>描边粗细：{normalizeStrokeWidth(ft.strokeWidth)}px（0 为无描边）</span>
                                                        <Slider
                                                            min={0}
                                                            max={12}
                                                            step={1}
                                                            disabled={!shopClipEnabled}
                                                            value={normalizeStrokeWidth(ft.strokeWidth)}
                                                            onChange={(strokeWidth) => setFlowerTexts((prev) => prev.map((row) => (row.key === ft.key ? { ...row, strokeWidth } : row)))}
                                                        />
                                                    </label>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </section>
                            </div>

                            {/* Right Column: Aspect mode, Audio/BGM, Compliance, Preview & Progress */}
                            <div className="clip-studio-col">
                                {/* 4. 9:16 Aspect Mode */}
                                <section className="clip-studio-section">
                                    <div className="clip-studio-section-head">
                                        <h3>
                                            <Sparkles size={15} aria-hidden />
                                            9:16 竖屏适配模式
                                        </h3>
                                    </div>
                                    <Segmented
                                        block
                                        disabled={!shopClipEnabled}
                                        value={aspectMode}
                                        onChange={(val) => setAspectMode(val as ShopClipAspectMode)}
                                        options={ASPECT_MODE_OPTIONS.map((opt) => ({
                                            value: opt.value,
                                            label: (
                                                <div className="clip-studio-mode-opt">
                                                    <strong>{opt.label}</strong>
                                                    <span>{opt.desc}</span>
                                                </div>
                                            ),
                                        }))}
                                    />
                                </section>

                                {/* 5. Audio & BGM */}
                                <section className="clip-studio-section">
                                    <div className="clip-studio-section-head">
                                        <h3>
                                            <Music size={15} aria-hidden />
                                            BGM 与混音音量
                                        </h3>
                                    </div>
                                    <div className="clip-studio-bgm-row">
                                        <input ref={bgmInputRef} type="file" accept="audio/*" hidden onChange={handleBgmUpload} />
                                        <Button icon={<Upload size={14} aria-hidden />} loading={uploadingBgm} disabled={!shopClipEnabled} onClick={() => bgmInputRef.current?.click()}>
                                            上传 BGM
                                        </Button>
                                        {bgmResourceId ? (
                                            <div className="clip-studio-bgm-chip">
                                                <span title={bgmFileName || bgmResourceId}>{bgmFileName || bgmResourceId}</span>
                                                <Button
                                                    type="text"
                                                    size="small"
                                                    icon={<X size={12} aria-hidden />}
                                                    disabled={!shopClipEnabled}
                                                    onClick={() => {
                                                        setBgmResourceId("");
                                                        setBgmFileName("");
                                                        setBgmCleared(true);
                                                    }}
                                                    aria-label="清除 BGM"
                                                />
                                            </div>
                                        ) : (
                                            <span className="clip-studio-hint">未绑定背景音乐（渲染时自动淡入淡出）</span>
                                        )}
                                    </div>

                                    <label className="clip-studio-slider-row">
                                        <span>人声音量：{Math.round(voiceVolume * 100)}%</span>
                                        <Slider min={0} max={2} step={0.05} disabled={!shopClipEnabled} value={voiceVolume} onChange={setVoiceVolume} />
                                    </label>
                                    <label className="clip-studio-slider-row">
                                        <span>BGM 音量：{Math.round(bgmVolume * 100)}%</span>
                                        <Slider min={0} max={1} step={0.05} disabled={!shopClipEnabled} value={bgmVolume} onChange={setBgmVolume} />
                                    </label>
                                </section>

                                {/* 6. AI Compliance Bar */}
                                <section className="clip-studio-section">
                                    <div className="clip-studio-section-head">
                                        <h3>AI 生成内容合规声明条</h3>
                                        <Switch checked={aiComplianceEnabled} disabled={!shopClipEnabled} onChange={setAiComplianceEnabled} />
                                    </div>
                                    <Input
                                        value={aiComplianceText}
                                        disabled={!shopClipEnabled || !aiComplianceEnabled}
                                        maxLength={80}
                                        onChange={(e) => setAiComplianceText(e.target.value)}
                                        placeholder={DEFAULT_AI_COMPLIANCE_TEXT}
                                        aria-label="AI 合规声明文案"
                                    />
                                    <p className="clip-studio-hint">默认开启，渲染时叠加在成片左下角以符合抖音内容合规标识要求。</p>
                                </section>

                                {/* 7. Render Status & Output Preview */}
                                <section className="clip-studio-section">
                                    <div className="clip-studio-section-head">
                                        <h3>渲染进度与成片预览</h3>
                                        {attempt ? (
                                            attempt.status === "canceled" ? (
                                                <span className="clip-studio-count-badge">已取消</span>
                                            ) : (
                                                <Tag color={attempt.status === "succeeded" ? "success" : attempt.status === "failed" ? "error" : "processing"}>
                                                    {attempt.status === "queued" ? "排队中" : attempt.status === "running" ? "渲染中" : attempt.status === "succeeded" ? "已完成" : "渲染失败"}
                                                </Tag>
                                            )
                                        ) : null}
                                    </div>

                                    {attempt ? (
                                        <div className="clip-studio-progress-box">
                                            <Progress percent={attempt.status === "succeeded" ? 100 : attempt.progress} status={attempt.status === "failed" ? "exception" : attempt.status === "succeeded" ? "success" : "active"} />
                                            {isAttemptActive ? (
                                                <Button size="small" danger icon={<Square size={12} aria-hidden />} loading={canceling} onClick={handleCancelRender}>
                                                    取消渲染
                                                </Button>
                                            ) : null}
                                            {attempt.status === "failed" && attempt.errorMessage ? <p className="clip-studio-error-text">{attempt.errorMessage}</p> : null}
                                        </div>
                                    ) : null}

                                    {outputVideoUrl ? (
                                        <div className="clip-studio-preview">
                                            <div className="clip-studio-preview-frame">
                                                <video src={outputVideoUrl} controls playsInline preload="metadata" />
                                            </div>
                                            <div className="clip-studio-preview-actions">
                                                <a href={outputVideoUrl} download={`${title.trim() || "douyin-clip"}.mp4`} className="clip-studio-link-btn">
                                                    <Button icon={<Download size={14} aria-hidden />}>下载成片</Button>
                                                </a>
                                                <Button
                                                    type="primary"
                                                    icon={<Send size={14} aria-hidden />}
                                                    onClick={() =>
                                                        openMarketingPublish(navigate, [outputResourceId], {
                                                            kind: "video",
                                                            source: "shop_clip",
                                                            title: title.trim() || "抖音直发成片",
                                                        })
                                                    }
                                                >
                                                    发送至营销发布工作台
                                                </Button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="clip-studio-preview-placeholder">
                                            <CheckCircle2 size={20} aria-hidden />
                                            <span>配置完成后点击下方「开始渲染成片」，完成后可在此直接预览、下载并发送至营销发布工作台。</span>
                                        </div>
                                    )}
                                </section>
                            </div>
                        </div>
                    )}
                </div>

                <footer className="clip-studio-footer">
                    <div className="clip-studio-footer-meta">
                        <span>
                            已选 {segments.length}/{DOUYIN_MAX_CLIPS} 段 · 预计 {(limits.totalDurationMs / 1000).toFixed(1)}s
                        </span>
                    </div>
                    {pendingProbeSegments.map((seg) => (
                        <video
                            key={`probe-${seg.key}-${seg.resourceId}`}
                            src={resourceFileUrl(seg.resourceId)}
                            preload="metadata"
                            muted
                            playsInline
                            aria-hidden
                            style={{ display: "none" }}
                            onLoadedMetadata={(event) => {
                                const rawSec = event.currentTarget.duration;
                                if (!Number.isFinite(rawSec) || rawSec <= 0) {
                                    setProbeFailedKeys((prev) => ({ ...prev, [seg.key]: true }));
                                    return;
                                }
                                const probedMs = Math.round(rawSec * 1000);
                                setSegments((prev) =>
                                    prev.map((row) => {
                                        if (row.key !== seg.key || row.durationMs > 0) return row;
                                        return {
                                            ...row,
                                            durationMs: probedMs,
                                            trimEndMs: row.trimEndMs > row.trimStartMs ? row.trimEndMs : row.trimStartMs + probedMs,
                                        };
                                    }),
                                );
                                setProbeFailedKeys((prev) => {
                                    if (!prev[seg.key]) return prev;
                                    const next = { ...prev };
                                    delete next[seg.key];
                                    return next;
                                });
                            }}
                            onError={() => {
                                setProbeFailedKeys((prev) => ({ ...prev, [seg.key]: true }));
                            }}
                        />
                    ))}
                    <div className="clip-studio-footer-actions">
                        <Button onClick={onClose}>关闭</Button>
                        <Button loading={saving} disabled={!shopClipEnabled} onClick={handleSave}>
                            保存工程
                        </Button>
                        <Tooltip title={renderDisabledReason}>
                            <span>
                                <Button type="primary" icon={<Clapperboard size={14} aria-hidden />} loading={rendering} disabled={Boolean(renderDisabledReason)} onClick={handleRender}>
                                    开始渲染成片
                                </Button>
                            </span>
                        </Tooltip>
                    </div>
                </footer>
            </div>
        </AppDrawer>
    );
}
