import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Progress, Tag } from "antd";
import { AlertCircle, CheckCircle2, Clapperboard, FolderOpen, Link2, LoaderCircle, Lock, Plus, RefreshCw, ScanText, Sparkles, Square, Trash2, Upload, Video } from "lucide-react";
import { nanoid } from "nanoid";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Link, useSearchParams } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceState } from "@/components/layout/workspace-state";
import { AppModal } from "@/components/ui/product/app-modal";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { douyinHotMediaUrl, getDouyinAnalysis, parseDouyinAnalysis } from "@/services/api/douyin";
import { resourceFileUrl, uploadResourceFile } from "@/services/api/resources";
import {
    activateVideoReplicationSegmentVersion,
    cancelVideoReplicationAnalysis,
    cancelVideoReplicationRun,
    createVideoReplicationProject,
    createVideoReplicationRun,
    deleteVideoReplicationProject,
    deleteVideoReplicationVoice,
    getVideoReplicationCapabilities,
    getVideoReplicationModels,
    getVideoReplicationProject,
    getVideoReplicationRun,
    isChromiumUnavailableError,
    isVideoReplicationTerminalStatus,
    listVideoReplicationProjects,
    listVideoReplicationVoices,
    mergeVideoReplicationRun,
    ocrVideoReplicationPackage,
    parseAnalysisSuggestedSegments,
    parseProductResourceIds,
    parseVideoReplicationLink,
    quoteVideoReplicationRun,
    regenerateVideoReplicationSegment,
    startVideoReplicationAnalysis,
    subscribeVideoReplicationRunEvents,
    updateVideoReplicationProject,
    type VideoReplicationAnalysis,
    type VideoReplicationProject,
    type VideoReplicationQuoteResult,
    type VideoReplicationRun,
    type VideoReplicationRunEvent,
    type VideoReplicationSegment,
    type VideoReplicationSegmentInput,
    type VideoReplicationStatus,
    type VideoReplicationStreamState,
    type VideoReplicationVoice,
} from "@/services/api/video-replication";
import { useUserStore } from "@/stores/use-user-store";

import { ShopMediaPickerModal } from "../image/shop-media-picker-modal";
import { RunMonitorPanel } from "./run-monitor-panel";
import { SegmentEditor, type VideoModelSelectOption } from "./segment-editor";
import {
    buildMergeRunPayload,
    buildPaddedThreeToOnePreview,
    buildQuoteRequestSignature,
    evaluateLaunchQuoteGuard,
    extractPackageVerifiedFromProject,
    fetchEntryScriptProject,
    formatBytes,
    formatDurationMs,
    isRunBelongsToProject,
    makeDefaultSegments,
    mapScriptProjectToSegments,
    MAX_PRODUCT_IMAGES,
    MAX_SEGMENTS,
    MAX_VIDEO_DURATION_MS,
    MAX_VIDEO_SIZE_BYTES,
    readMediaDurationMs,
    resolveMergeFeedback,
    resolveSegmentsAfterReferenceImport,
    statusDisplay,
    suggestedToDrafts,
    type ComparisonLayout,
    type SegmentDraft,
    type SegmentsSource,
    type UploadedMediaItem,
} from "./video-helpers";
import { VoiceCloneModal } from "./voice-clone-modal";
import "./shop-video.css";

type StepIndex = 0 | 1 | 2 | 3;
type ImportTab = "upload" | "link";

const STEPS: ReadonlyArray<{ index: StepIndex; label: string }> = [
    { index: 0, label: "参考片导入" },
    { index: 1, label: "拆解与 OCR 核验" },
    { index: 2, label: "分段与音色" },
    { index: 3, label: "运行与并排对比" },
];

export default function ShopVideoPage() {
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const [searchParams] = useSearchParams();
    const user = useUserStore((state) => state.user);
    const videoReplicationEnabled = useUserStore((state) => state.features.videoReplicationEnabled);
    const readOnly = !videoReplicationEnabled;

    const projectIdParam = (searchParams.get("projectId") || "").trim();
    const runIdParam = (searchParams.get("runId") || "").trim();
    const douyinItemIdParam = (searchParams.get("douyinItemId") || "").trim();
    const sourceImageIdParam = (searchParams.get("sourceImageId") || "").trim();
    const scriptProjectIdParam = (searchParams.get("scriptProjectId") || "").trim();

    const videoInputRef = useRef<HTMLInputElement>(null);
    const productInputRef = useRef<HTMLInputElement>(null);
    const entryHandledRef = useRef<string>("");
    const entryInFlightRef = useRef<string>("");
    const douyinImportSeqRef = useRef<number>(0);
    const quoteAbortRef = useRef<AbortController | null>(null);
    const quoteSeqRef = useRef<number>(0);
    const lastEventCursorRef = useRef<number>(0);
    const lastSubscribedRunIdRef = useRef<string>("");
    const forceFollowRunIdRef = useRef<string>("");
    const runStatusMapRef = useRef<Map<string, VideoReplicationStatus>>(new Map());
    const segmentsSourceRef = useRef<SegmentsSource>("default");

    // 模型目录与能力摘要：面向全部登录用户直接读取后端冻结接口。
    const modelsQuery = useQuery({
        queryKey: ["video-replication-models", user?.id],
        queryFn: ({ signal }) => getVideoReplicationModels(signal),
        enabled: Boolean(user?.id),
    });

    const capabilitiesQuery = useQuery({
        queryKey: ["video-replication-capabilities", user?.id],
        queryFn: ({ signal }) => getVideoReplicationCapabilities(signal),
        enabled: Boolean(user?.id),
    });

    const videoModelsCatalog = useMemo(() => (modelsQuery.data?.models ?? []).filter((m) => m.available !== false), [modelsQuery.data]);
    const videoModelOptions: VideoModelSelectOption[] = useMemo(
        () =>
            videoModelsCatalog.map((m) => ({
                value: m.id,
                label: m.name || m.id,
                recommended: m.recommended,
                tag: m.tag,
                disabled: !m.available,
            })),
        [videoModelsCatalog],
    );
    const modelNameMap = useMemo(() => {
        const map: Record<string, string> = {};
        for (const m of videoModelsCatalog) {
            map[m.id] = m.name || m.id;
        }
        return map;
    }, [videoModelsCatalog]);
    const videoModelIds = useMemo(() => videoModelsCatalog.map((m) => m.id), [videoModelsCatalog]);
    const defaultCatalogModelId = useMemo(() => {
        const preferred = modelsQuery.data?.defaultVideoModelId?.trim() || "";
        if (preferred && videoModelIds.includes(preferred)) return preferred;
        return videoModelIds[0] || "";
    }, [modelsQuery.data?.defaultVideoModelId, videoModelIds]);

    const capabilities = capabilitiesQuery.data;
    const readyCapabilities = capabilitiesQuery.isSuccess ? capabilities : undefined;
    const capabilitiesReady = Boolean(readyCapabilities);
    const effectiveMaxDurationSec = capabilities && capabilities.maxDurationSec > 0 ? capabilities.maxDurationSec : Math.round(MAX_VIDEO_DURATION_MS / 1000);
    const effectiveMaxDurationMs = Math.min(MAX_VIDEO_DURATION_MS, effectiveMaxDurationSec * 1000);
    const effectiveMaxSegments = capabilities && capabilities.maxSegments > 0 ? Math.min(MAX_SEGMENTS, capabilities.maxSegments) : MAX_SEGMENTS;
    const defaultComparisonLayout: ComparisonLayout | undefined = readyCapabilities?.comparisonLayout === "top_bottom" ? "top_bottom" : readyCapabilities?.comparisonLayout === "side_by_side" ? "side_by_side" : undefined;
    // 能力接口未就绪或失败时，不将未知开关默认视为已开启。
    const linkParsingEnabled = readyCapabilities?.linkParsingEnabled === true;
    const ocrEnabled = readyCapabilities?.ocrEnabled === true;
    const voiceCloningEnabled = readyCapabilities?.voiceCloningEnabled === true;
    const comparisonExportEnabled = readyCapabilities?.comparisonExportEnabled === true;

    const [runtimeChromiumBlocked, setRuntimeChromiumBlocked] = useState(false);
    const [chromiumHint, setChromiumHint] = useState<string>("");
    const chromiumReady = Boolean(readyCapabilities?.chromiumReady) && !runtimeChromiumBlocked;
    const canUseLinkParsing = linkParsingEnabled && chromiumReady;

    useEffect(() => {
        if (capabilitiesQuery.isError) {
            setChromiumHint("暂无法读取站点外链解析能力，请先使用本地上传。");
        } else if (!readyCapabilities) {
            setChromiumHint("正在读取站点能力配置…");
        } else if (!readyCapabilities.linkParsingEnabled) {
            setChromiumHint("后台已关闭外链解析功能，请改用本地上传。");
        } else if (!readyCapabilities.chromiumReady) {
            setChromiumHint("服务器未就绪无头浏览器（Chromium），外链解析暂不可用，请改用本地上传。");
        } else if (!runtimeChromiumBlocked) {
            setChromiumHint("");
        }
    }, [capabilitiesQuery.isError, readyCapabilities, runtimeChromiumBlocked]);

    // Step & Project State
    const [activeStep, setActiveStep] = useState<StepIndex>(0);
    const [importTab, setImportTab] = useState<ImportTab>("upload");
    const [activeProjectId, setActiveProjectId] = useState<string>("");
    const [deleteTarget, setDeleteTarget] = useState<VideoReplicationProject | null>(null);

    // Draft / Project fields
    const [projectTitle, setProjectTitle] = useState("");
    const [productName, setProductName] = useState("");
    const [sourceType, setSourceType] = useState<"upload" | "link" | "douyin">("upload");
    const [sourceUrl, setSourceUrl] = useState("");
    const [sourceVideo, setSourceVideo] = useState<UploadedMediaItem | null>(null);
    const [uploadingVideo, setUploadingVideo] = useState(false);
    const [uploadProgress, setUploadProgress] = useState(0);
    const [linkInput, setLinkInput] = useState("");
    const [parsingLink, setParsingLink] = useState(false);
    const [videoError, setVideoError] = useState<string | null>(null);

    // Entry context notice
    const [entryBanner, setEntryBanner] = useState<string | null>(null);
    const [entryWarning, setEntryWarning] = useState<string | null>(null);
    const [importingDouyinMedia, setImportingDouyinMedia] = useState(false);

    // Analysis & OCR
    const [analyses, setAnalyses] = useState<VideoReplicationAnalysis[]>([]);
    const [startingAnalysis, setStartingAnalysis] = useState(false);
    const [cancelingAnalysis, setCancelingAnalysis] = useState(false);
    const [productImages, setProductImages] = useState<UploadedMediaItem[]>([]);
    const [uploadingProduct, setUploadingProduct] = useState(false);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [ocrAvailable, setOcrAvailable] = useState<boolean>(true);
    const [ocrMessage, setOcrMessage] = useState<string>("");
    const [ocrRunning, setOcrRunning] = useState(false);
    const [packageText, setPackageText] = useState("");
    const [packageVerified, setPackageVerified] = useState(false);
    const [savingPackageVerify, setSavingPackageVerify] = useState(false);

    // Segments & Voices
    const [defaultVideoModelId, setDefaultVideoModelId] = useState<string>("");
    const [voiceId, setVoiceId] = useState<string>("");
    const [voices, setVoices] = useState<VideoReplicationVoice[]>([]);
    const [voiceModalOpen, setVoiceModalOpen] = useState(false);
    const [segments, setSegments] = useState<SegmentDraft[]>(() => makeDefaultSegments(15_000));
    const segmentsRef = useRef<SegmentDraft[]>(segments);
    segmentsRef.current = segments;

    const replaceSegments = useCallback((next: SegmentDraft[], source?: SegmentsSource) => {
        segmentsRef.current = next;
        if (source) segmentsSourceRef.current = source;
        setSegments(next);
    }, []);

    const handleUserChangeSegments = useCallback(
        (next: SegmentDraft[]) => {
            replaceSegments(next, "custom");
        },
        [replaceSegments],
    );

    // Runs & SSE
    const [runs, setRuns] = useState<VideoReplicationRun[]>([]);
    const [selectedRunId, setSelectedRunId] = useState<string>("");
    const [sseGeneration, setSseGeneration] = useState<number>(0);
    const [runSegments, setRunSegments] = useState<VideoReplicationSegment[]>([]);
    const [runEvents, setRunEvents] = useState<VideoReplicationRunEvent[]>([]);
    const [streamState, setStreamState] = useState<VideoReplicationStreamState>("disconnected");
    const [runMergeFeedbackMap, setRunMergeFeedbackMap] = useState<Record<string, { status?: string; error?: string }>>({});
    const [launchingRun, setLaunchingRun] = useState(false);
    const [cancelingRun, setCancelingRun] = useState(false);
    const [mergingRun, setMergingRun] = useState(false);
    const [regeneratingSegIdx, setRegeneratingSegIdx] = useState<number | null>(null);
    const [activatingSegIdx, setActivatingSegIdx] = useState<number | null>(null);
    const [savingProject, setSavingProject] = useState(false);

    // Quote
    const [quoteState, setQuoteState] = useState<{ loading: boolean; data: VideoReplicationQuoteResult | null; signature: string; error: string | null }>({
        loading: false,
        data: null,
        signature: "",
        error: null,
    });

    const resetQuoteState = useCallback(() => {
        quoteAbortRef.current?.abort();
        quoteAbortRef.current = null;
        quoteSeqRef.current += 1;
        setQuoteState({ loading: false, data: null, signature: "", error: null });
    }, []);

    useEffect(() => {
        return () => {
            quoteAbortRef.current?.abort();
            quoteAbortRef.current = null;
        };
    }, []);

    useEffect(() => {
        if (!videoModelIds.length) {
            if (defaultVideoModelId) setDefaultVideoModelId("");
            return;
        }
        if (!defaultVideoModelId || !videoModelIds.includes(defaultVideoModelId)) {
            setDefaultVideoModelId(defaultCatalogModelId);
        }
    }, [defaultCatalogModelId, defaultVideoModelId, videoModelIds]);

    useEffect(() => {
        const next = new Map<string, VideoReplicationStatus>();
        for (const r of runs) {
            next.set(r.id, r.status);
        }
        runStatusMapRef.current = next;
    }, [runs]);

    // History projects query
    const projectsQuery = useQuery({
        queryKey: ["video-replication-projects", user?.id],
        queryFn: ({ signal }) => listVideoReplicationProjects({ page: 1, pageSize: 50 }, signal),
        enabled: Boolean(user?.id),
    });

    const loadVoices = useCallback(async () => {
        try {
            const list = await listVideoReplicationVoices();
            setVoices(list);
        } catch {
            // 静默容错，不阻断页面
        }
    }, []);

    useEffect(() => {
        if (user?.id) {
            void loadVoices();
        }
    }, [user?.id, loadVoices]);

    // 补白缩略图自动生成 helper
    const attachPaddedPreview = useCallback(async (item: UploadedMediaItem) => {
        const preview = await buildPaddedThreeToOnePreview(item.url);
        if (!preview) return;
        setProductImages((prev) => prev.map((img) => (img.resourceId === item.resourceId ? { ...img, paddedPreviewUrl: preview } : img)));
    }, []);

    const applyProjectDetail = useCallback(
        (detail: { project: VideoReplicationProject; analyses: VideoReplicationAnalysis[]; runs: VideoReplicationRun[] }, preferredRunId?: string): "matched" | "missing" | "invalid" | "none" => {
            const p = detail.project;
            activeProjectIdRef.current = p.id;
            setActiveProjectId(p.id);
            setProjectTitle(p.title || "");
            setProductName(p.productName || "");
            setSourceType(p.sourceType === "link" || p.sourceType === "douyin" ? p.sourceType : "upload");
            setSourceUrl(p.sourceUrl || "");
            setLinkInput(p.sourceUrl || "");
            setPackageText(p.packageText || "");
            setPackageVerified(extractPackageVerifiedFromProject(p));
            if (p.sourceResourceId) {
                setSourceVideo({
                    resourceId: p.sourceResourceId,
                    name: p.title || "参考视频",
                    url: resourceFileUrl(p.sourceResourceId),
                    durationMs: p.sourceDurationMs,
                    sizeBytes: p.sourceSizeBytes,
                });
            } else {
                setSourceVideo(null);
            }
            const prodIds = parseProductResourceIds(p.productResourcesJson);
            const loadedImgs: UploadedMediaItem[] = prodIds.map((id, i) => ({
                resourceId: id,
                name: `商品图 ${i + 1}`,
                url: resourceFileUrl(id),
            }));
            setProductImages(loadedImgs);
            loadedImgs.forEach((img) => void attachPaddedPreview(img));

            setAnalyses(detail.analyses ?? []);
            const latestAnalysis = (detail.analyses ?? []).find((a) => a.status === "succeeded" || a.status === "completed");
            const suggested = parseAnalysisSuggestedSegments(latestAnalysis);
            if (suggested.length > 0) {
                replaceSegments(suggestedToDrafts(suggested, defaultVideoModelId, prodIds[0] || "", effectiveMaxSegments), "analysis");
            } else {
                replaceSegments(makeDefaultSegments(p.sourceDurationMs || 15_000, p.productName, defaultVideoModelId, prodIds[0] || "", effectiveMaxSegments, effectiveMaxDurationMs), "default");
            }

            const runList = detail.runs ?? [];
            setRuns(runList);
            if (preferredRunId) {
                const matched = runList.find((r) => r.id === preferredRunId);
                if (matched) {
                    if (!isRunBelongsToProject(matched, p.id)) {
                        setSelectedRunId("");
                        setRunSegments([]);
                        setRunEvents([]);
                        return "invalid";
                    }
                    runStatusMapRef.current.set(matched.id, matched.status);
                    if (!isVideoReplicationTerminalStatus(matched.status)) {
                        forceFollowRunIdRef.current = matched.id;
                    }
                    setSelectedRunId(matched.id);
                    setActiveStep(3);
                    return "matched";
                }
                // 未在当前项目 runs 中找到时不盲目选中，交由 openProject 校验归属后再决定是否订阅 SSE。
                setSelectedRunId("");
                setRunSegments([]);
                setRunEvents([]);
                return "missing";
            }
            if (runList.length > 0) {
                const activeRun = runList.find((r) => r.isActive) ?? runList[0];
                runStatusMapRef.current.set(activeRun.id, activeRun.status);
                setSelectedRunId(activeRun.id);
                setActiveStep(3);
                return "matched";
            }
            setSelectedRunId("");
            setRunSegments([]);
            setRunEvents([]);
            return "none";
        },
        [attachPaddedPreview, defaultVideoModelId, effectiveMaxDurationMs, effectiveMaxSegments, replaceSegments],
    );

    const activeProjectIdRef = useRef<string>(activeProjectId);
    activeProjectIdRef.current = activeProjectId;
    const projectTitleRef = useRef<string>(projectTitle);
    projectTitleRef.current = projectTitle;
    const productNameRef = useRef<string>(productName);
    productNameRef.current = productName;
    const productImagesRef = useRef<UploadedMediaItem[]>(productImages);
    productImagesRef.current = productImages;
    const defaultModelIdRef = useRef<string>(defaultVideoModelId || defaultCatalogModelId);
    defaultModelIdRef.current = defaultVideoModelId || defaultCatalogModelId;
    const effectiveMaxSegmentsRef = useRef<number>(effectiveMaxSegments);
    effectiveMaxSegmentsRef.current = effectiveMaxSegments;
    const effectiveMaxDurationSecRef = useRef<number>(effectiveMaxDurationSec);
    effectiveMaxDurationSecRef.current = effectiveMaxDurationSec;
    const effectiveMaxDurationMsRef = useRef<number>(effectiveMaxDurationMs);
    effectiveMaxDurationMsRef.current = effectiveMaxDurationMs;
    const readOnlyRef = useRef<boolean>(readOnly);
    readOnlyRef.current = readOnly;
    const messageRef = useRef(message);
    messageRef.current = message;

    const openProject = useCallback(
        async (id: string, preferredRunId?: string, signal?: AbortSignal): Promise<{ projectLoaded: boolean; runMatched: boolean }> => {
            try {
                if (id !== activeProjectIdRef.current) {
                    resetQuoteState();
                }
                const detail = await getVideoReplicationProject(id, signal);
                if (signal?.aborted) return { projectLoaded: false, runMatched: false };
                const matchResult = applyProjectDetail(detail, preferredRunId);
                if (preferredRunId && matchResult === "invalid") {
                    const msg = `指定的运行记录（${preferredRunId.slice(0, 8)}…）不属于当前复刻项目，已拒绝加载。`;
                    setEntryWarning(msg);
                    message.error(msg);
                    return { projectLoaded: true, runMatched: false };
                }
                if (preferredRunId && matchResult === "missing") {
                    const runDetail = await getVideoReplicationRun(preferredRunId, signal);
                    if (signal?.aborted) return { projectLoaded: false, runMatched: false };
                    if (!isRunBelongsToProject(runDetail.run, detail.project.id)) {
                        const msg = `指定的运行记录（${preferredRunId.slice(0, 8)}…）不属于当前复刻项目，已拒绝加载。`;
                        setSelectedRunId("");
                        setRunSegments([]);
                        setRunEvents([]);
                        setEntryWarning(msg);
                        message.error(msg);
                        return { projectLoaded: true, runMatched: false };
                    }
                    runStatusMapRef.current.set(runDetail.run.id, runDetail.run.status);
                    if (!isVideoReplicationTerminalStatus(runDetail.run.status)) {
                        forceFollowRunIdRef.current = runDetail.run.id;
                    }
                    setRuns((prev) => [runDetail.run, ...prev.filter((r) => r.id !== runDetail.run.id)]);
                    setRunSegments(runDetail.segments ?? []);
                    setSelectedRunId(runDetail.run.id);
                    setActiveStep(3);
                }
                return { projectLoaded: true, runMatched: true };
            } catch (error) {
                if (signal?.aborted) return { projectLoaded: false, runMatched: false };
                const msg = error instanceof Error ? error.message : "加载复刻项目失败";
                setEntryWarning(msg);
                message.error(msg);
                return { projectLoaded: false, runMatched: false };
            }
        },
        [applyProjectDetail, message, resetQuoteState],
    );

    const resetNewProject = () => {
        activeProjectIdRef.current = "";
        setActiveProjectId("");
        setProjectTitle("");
        setProductName("");
        setSourceType("upload");
        setSourceUrl("");
        setSourceVideo(null);
        setLinkInput("");
        setVideoError(null);
        setEntryBanner(null);
        setEntryWarning(null);
        setAnalyses([]);
        setProductImages([]);
        setPackageText("");
        setPackageVerified(false);
        setOcrAvailable(true);
        setOcrMessage("");
        replaceSegments(makeDefaultSegments(15_000, "", defaultVideoModelId, "", effectiveMaxSegments, effectiveMaxDurationMs), "default");
        setRuns([]);
        setSelectedRunId("");
        setSseGeneration(0);
        setRunSegments([]);
        setRunEvents([]);
        setRunMergeFeedbackMap({});
        setStreamState("disconnected");
        resetQuoteState();
        setActiveStep(0);
    };

    const ensureProjectSaved = useCallback(
        async (override?: { sourceResourceId?: string; durationMs?: number; sizeBytes?: number; productIds?: string[]; sourceType?: "upload" | "link" | "douyin"; sourceUrl?: string; title?: string; packageText?: string; packageVerified?: boolean }) => {
            const title = (override?.title ?? projectTitle).trim() || (productName.trim() ? `${productName.trim()} 复刻` : "爆款视频复刻项目");
            const prodIds = override?.productIds ?? productImages.map((img) => img.resourceId);
            const nextPackageText = override?.packageText !== undefined ? override.packageText : packageText;
            const nextPackageVerified = override?.packageVerified !== undefined ? override.packageVerified : packageVerified;
            if (activeProjectId) {
                const patch: Parameters<typeof updateVideoReplicationProject>[1] = {
                    title,
                    productName: productName.trim() || undefined,
                    productResourceIds: prodIds,
                };
                if (override?.packageText !== undefined) {
                    patch.packageText = nextPackageText.trim();
                } else if (nextPackageText.trim()) {
                    patch.packageText = nextPackageText.trim();
                }
                if (override?.packageVerified !== undefined) {
                    patch.packageVerified = override.packageVerified;
                } else if (patch.packageText !== undefined) {
                    patch.packageVerified = nextPackageVerified;
                }
                if (override?.sourceResourceId !== undefined) {
                    patch.sourceResourceId = override.sourceResourceId;
                }
                if (override?.sourceType !== undefined) {
                    patch.sourceType = override.sourceType;
                }
                if (override?.sourceUrl !== undefined) {
                    patch.sourceUrl = override.sourceUrl;
                }
                if (override?.durationMs !== undefined) {
                    patch.durationMs = override.durationMs;
                    patch.sourceDurationMs = override.durationMs;
                }
                if (override?.sizeBytes !== undefined) {
                    patch.fileSize = override.sizeBytes;
                    patch.sourceSizeBytes = override.sizeBytes;
                }
                const updated = await updateVideoReplicationProject(activeProjectId, patch);
                void queryClient.invalidateQueries({ queryKey: ["video-replication-projects"] });
                return updated;
            }
            const briefPayload: Record<string, unknown> = {};
            if (scriptProjectIdParam) briefPayload.scriptProjectId = scriptProjectIdParam;
            if (nextPackageVerified) briefPayload.packageVerified = true;
            const created = await createVideoReplicationProject({
                title,
                sourceType: override?.sourceType ?? sourceType,
                sourceUrl: (override?.sourceUrl ?? sourceUrl).trim() || undefined,
                douyinItemId: douyinItemIdParam || undefined,
                sourceResourceId: override?.sourceResourceId ?? (sourceVideo?.resourceId || undefined),
                sourceDurationMs: override?.durationMs ?? sourceVideo?.durationMs ?? 0,
                sourceSizeBytes: override?.sizeBytes ?? sourceVideo?.sizeBytes ?? 0,
                productName: productName.trim() || undefined,
                productResourceIds: prodIds,
                packageText: nextPackageText.trim() || undefined,
                briefJson: Object.keys(briefPayload).length > 0 ? JSON.stringify(briefPayload) : undefined,
            });
            activeProjectIdRef.current = created.id;
            setActiveProjectId(created.id);
            setProjectTitle(created.title);
            void queryClient.invalidateQueries({ queryKey: ["video-replication-projects"] });
            return created;
        },
        [activeProjectId, douyinItemIdParam, packageText, packageVerified, productImages, productName, projectTitle, queryClient, scriptProjectIdParam, sourceType, sourceUrl, sourceVideo],
    );

    const ensureProjectSavedRef = useRef(ensureProjectSaved);
    ensureProjectSavedRef.current = ensureProjectSaved;
    const openProjectRef = useRef(openProject);
    openProjectRef.current = openProject;
    const attachPaddedPreviewRef = useRef(attachPaddedPreview);
    attachPaddedPreviewRef.current = attachPaddedPreview;

    const appendEntryWarning = useCallback((warning: string) => {
        setEntryWarning((prev) => (prev && !prev.includes(warning) ? `${prev}；${warning}` : warning));
    }, []);

    const importDouyinMediaAsResource = useCallback(
        async (itemId: string, signal?: AbortSignal, options?: { autoOnlyIfSmall?: boolean }) => {
            const mediaUrl = douyinHotMediaUrl(itemId);
            const seq = ++douyinImportSeqRef.current;
            setImportingDouyinMedia(true);
            setVideoError(null);
            try {
                const probeRes = await fetch(mediaUrl, {
                    method: "GET",
                    credentials: "include",
                    headers: { Range: "bytes=0-0" },
                    signal,
                });
                if (!probeRes.ok) {
                    let detailMsg = "原视频链接已过期或暂不可用，请切换「本地上传」上传原视频文件继续复刻。";
                    try {
                        const env = (await probeRes.json()) as { msg?: string; reason?: string };
                        if (env?.msg?.trim()) detailMsg = `${env.msg.trim()}（请改用「本地上传」导入参考视频）`;
                    } catch {
                        // ignore non-JSON body
                    }
                    setSourceVideo(null);
                    setImportTab("upload");
                    setVideoError(detailMsg);
                    setEntryWarning(detailMsg);
                    return;
                }
                const contentType = (probeRes.headers.get("content-type") || "").toLowerCase();
                if (!contentType.includes("video/") && !contentType.includes("octet-stream")) {
                    const detailMsg = "该爆款条目暂无可用视频流，请切换「本地上传」导入原视频文件。";
                    setImportTab("upload");
                    setVideoError(detailMsg);
                    setEntryWarning(detailMsg);
                    return;
                }
                const rangeHeader = probeRes.headers.get("content-range") || "";
                const totalMatch = rangeHeader.match(/\/(\d+)$/);
                const totalBytes = totalMatch ? Number(totalMatch[1]) : Number(probeRes.headers.get("content-length") || 0);
                if (totalBytes > MAX_VIDEO_SIZE_BYTES) {
                    const detailMsg = `爆款视频体积超过 500MB（${formatBytes(totalBytes)}），请裁剪后本地上传。`;
                    setImportTab("upload");
                    setVideoError(detailMsg);
                    return;
                }
                void probeRes.body?.cancel().catch(() => undefined);

                setSourceVideo({
                    resourceId: "",
                    name: `抖音爆款 ${itemId.slice(0, 8)}`,
                    url: mediaUrl,
                    sizeBytes: totalBytes > 0 ? totalBytes : undefined,
                });

                const autoImportLimit = 50 * 1024 * 1024;
                if (readOnlyRef.current || (options?.autoOnlyIfSmall && totalBytes > autoImportLimit)) {
                    if (!readOnlyRef.current && totalBytes > autoImportLimit) {
                        setEntryBanner((prev) => (prev ? `${prev}；参考片体积较大，请点击「转存为项目参考片」` : "爆款参考片体积较大，请点击「转存为项目参考片」"));
                    }
                    return;
                }

                const fullRes = await fetch(mediaUrl, {
                    method: "GET",
                    credentials: "include",
                    signal,
                });
                if (!fullRes.ok) {
                    const detailMsg = "读取爆款视频流失败（可能已过期），请改用「本地上传」导入参考视频。";
                    setImportTab("upload");
                    setVideoError(detailMsg);
                    setEntryWarning(detailMsg);
                    return;
                }
                const blob = await fullRes.blob();
                if (signal?.aborted) return;
                if (blob.size <= 0) {
                    setImportTab("upload");
                    setVideoError("爆款视频内容为空，请改用「本地上传」。");
                    return;
                }
                if (blob.size > MAX_VIDEO_SIZE_BYTES) {
                    setImportTab("upload");
                    setVideoError(`爆款视频体积超过 500MB（${formatBytes(blob.size)}），请裁剪后本地上传。`);
                    return;
                }
                const ext = (blob.type || "").includes("webm") ? "webm" : "mp4";
                const file = new File([blob], `douyin-${itemId.slice(0, 12)}.${ext}`, { type: blob.type || "video/mp4" });
                const durationMs = await readMediaDurationMs(file, "video");
                if (signal?.aborted) return;
                if (durationMs > effectiveMaxDurationMsRef.current) {
                    const detailMsg = `爆款视频时长（${formatDurationMs(durationMs)}）超过当前站点上限 ${effectiveMaxDurationSecRef.current} 秒，请裁剪后本地上传。`;
                    setImportTab("upload");
                    setVideoError(detailMsg);
                    setEntryWarning(detailMsg);
                    return;
                }
                const uploaded = await uploadResourceFile(file, "video", {
                    fileName: file.name,
                    durationMs: durationMs || undefined,
                });
                if (signal?.aborted) return;
                const item: UploadedMediaItem = {
                    resourceId: uploaded.id,
                    name: file.name,
                    url: resourceFileUrl(uploaded.id),
                    durationMs: uploaded.durationMs || durationMs,
                    sizeBytes: uploaded.size || file.size,
                    width: uploaded.width,
                    height: uploaded.height,
                };
                const nextTitle = projectTitleRef.current.trim() || `抖音爆款 ${itemId.slice(0, 8)}`;
                const hadProject = Boolean(activeProjectIdRef.current);
                await ensureProjectSavedRef.current({
                    sourceResourceId: item.resourceId,
                    durationMs: item.durationMs,
                    sizeBytes: item.sizeBytes,
                    sourceType: "douyin",
                    sourceUrl: mediaUrl,
                    title: nextTitle,
                });
                if (signal?.aborted) return;
                setSourceType("douyin");
                setSourceUrl(mediaUrl);
                setSourceVideo(item);
                if (!projectTitleRef.current.trim()) setProjectTitle(nextTitle);
                if (hadProject) setAnalyses([]);
                const resolved = resolveSegmentsAfterReferenceImport({
                    currentSource: segmentsSourceRef.current,
                    currentSegments: segmentsRef.current,
                    referenceDurationMs: item.durationMs,
                    productName: productNameRef.current,
                    defaultModelId: defaultModelIdRef.current,
                    defaultProductResourceId: productImagesRef.current[0]?.resourceId,
                    maxSegments: effectiveMaxSegmentsRef.current,
                    maxDurationMs: effectiveMaxDurationMsRef.current,
                });
                replaceSegments(resolved.nextSegments, resolved.nextSource);
                if (resolved.durationWarning) {
                    appendEntryWarning(resolved.durationWarning);
                    messageRef.current.warning(resolved.durationWarning);
                }
                const successText = hadProject ? "爆款参考视频已转存并更新项目参考片" : "爆款参考视频已自动导入并关联项目";
                setEntryBanner((prev) => (prev ? `${prev}；${successText}` : successText));
                if (!options?.autoOnlyIfSmall) {
                    messageRef.current.success(successText);
                }
            } catch (error) {
                if (signal?.aborted) return;
                const detailMsg = error instanceof Error ? `${error.message}（可改用「本地上传」继续复刻）` : "读取爆款参考视频失败，请改用「本地上传」";
                setVideoError(detailMsg);
                setEntryWarning(detailMsg);
                setImportTab("upload");
            } finally {
                if (douyinImportSeqRef.current === seq) {
                    setImportingDouyinMedia(false);
                }
            }
        },
        [appendEntryWarning, replaceSegments],
    );

    const importDouyinMediaRef = useRef(importDouyinMediaAsResource);
    importDouyinMediaRef.current = importDouyinMediaAsResource;

    // 读取 URL 入口参数 (?projectId&runId / ?douyinItemId / ?sourceImageId / ?scriptProjectId)
    // 与模型目录、能力回调等可变依赖解耦，仅在入口任务真正完成且未中止时才标记 entryHandledRef。
    const scriptCapsReady = !scriptProjectIdParam || capabilitiesQuery.isFetched || capabilitiesQuery.isError;
    useEffect(() => {
        if (!user?.id || !scriptCapsReady) return;
        const paramKey = `${projectIdParam}|${runIdParam}|${douyinItemIdParam}|${sourceImageIdParam}|${scriptProjectIdParam}`;
        if (!paramKey.replace(/\|/g, "")) return;
        const key = `${user.id}|${paramKey}`;
        if (entryHandledRef.current === key || entryInFlightRef.current === key) return;

        entryInFlightRef.current = key;
        const controller = new AbortController();
        let cancelled = false;
        let launchedDouyinImport = false;
        const notices: string[] = [];
        setEntryWarning(null);

        const runEntry = async () => {
            const tasks: Array<Promise<void>> = [];

            if (projectIdParam) {
                tasks.push(
                    openProjectRef.current(projectIdParam, runIdParam || undefined, controller.signal).then((result) => {
                        if (cancelled || controller.signal.aborted || !result.projectLoaded) return;
                        if (runIdParam && result.runMatched) {
                            setEntryBanner(`已定位复刻项目并加载指定运行（${runIdParam.slice(0, 8)}…）`);
                        } else {
                            setEntryBanner("已加载指定复刻项目");
                        }
                    }),
                );
            } else {
                if (sourceImageIdParam) {
                    const imgItem: UploadedMediaItem = {
                        resourceId: sourceImageIdParam,
                        name: "带入商品图",
                        url: resourceFileUrl(sourceImageIdParam),
                    };
                    setProductImages([imgItem]);
                    void attachPaddedPreviewRef.current(imgItem);
                    setSegments((prev) => {
                        const next = prev.map((s) => ({ ...s, productResourceId: s.productResourceId || sourceImageIdParam }));
                        segmentsRef.current = next;
                        return next;
                    });
                    notices.push("已带入商品参考图");
                }

                if (douyinItemIdParam) {
                    launchedDouyinImport = true;
                    setSourceType("douyin");
                    setImportTab("link");
                    notices.push(`已关联抖音爆款素材（ID: ${douyinItemIdParam.slice(0, 8)}…）`);
                    tasks.push(
                        getDouyinAnalysis(douyinItemIdParam, controller.signal)
                            .then((analysis) => {
                                if (cancelled || controller.signal.aborted) return;
                                const parsed = parseDouyinAnalysis(analysis);
                                const summaryParts = [parsed.summary, parsed.sellingPoints.length ? `卖点：${parsed.sellingPoints.join("；")}` : ""].filter(Boolean);
                                if (summaryParts.length > 0) {
                                    setPackageText((prev) => prev || summaryParts.join("\n"));
                                }
                                const scriptLines = parsed.transcript
                                    .split(/\r?\n+/)
                                    .map((l) => l.trim())
                                    .filter(Boolean);
                                if (parsed.hooks.length > 0 || scriptLines.length > 0) {
                                    setSegments((prev) => {
                                        const next = prev.map((seg, idx) => ({
                                            ...seg,
                                            prompt: seg.prompt || parsed.hooks[idx] || parsed.summary || "",
                                            scriptText: seg.scriptText || scriptLines[idx] || (idx === 0 ? parsed.transcript.slice(0, 240) : ""),
                                        }));
                                        segmentsRef.current = next;
                                        return next;
                                    });
                                }
                            })
                            .catch((error) => {
                                if (cancelled || controller.signal.aborted) return;
                                setEntryWarning((prev) => prev || (error instanceof Error ? `读取爆款拆解失败：${error.message}` : "读取爆款拆解失败，可手动补充文案与分镜。"));
                            }),
                    );
                    tasks.push(importDouyinMediaRef.current(douyinItemIdParam, controller.signal, { autoOnlyIfSmall: true }));
                }

                if (scriptProjectIdParam) {
                    tasks.push(
                        fetchEntryScriptProject(scriptProjectIdParam, controller.signal)
                            .then((scriptProj) => {
                                if (cancelled || controller.signal.aborted) return;
                                if (!scriptProj) {
                                    const msg = "未找到对应的带货剧本，请返回剧本工作台重试。";
                                    setEntryWarning(msg);
                                    messageRef.current.error(msg);
                                    return;
                                }
                                if (scriptProj.title) setProjectTitle((prev) => prev || `${scriptProj.title} · 复刻`);
                                const mapped = mapScriptProjectToSegments(scriptProj, {
                                    maxSegments: effectiveMaxSegmentsRef.current,
                                    maxDurationSec: effectiveMaxDurationSecRef.current,
                                    defaultModelId: defaultModelIdRef.current,
                                    defaultProductResourceId: sourceImageIdParam,
                                });
                                if (mapped.productName) setProductName((prev) => prev || mapped.productName);
                                if (mapped.packageSummary) setPackageText((prev) => prev || mapped.packageSummary);
                                if (mapped.segments.length > 0) {
                                    replaceSegments(mapped.segments, "script");
                                }
                                const label = scriptProj.title || scriptProjectIdParam.slice(0, 8);
                                setEntryBanner((prev) => (prev ? `${prev}；已从剧本「${label}」导入 ${mapped.segments.length}/${mapped.totalShots} 段分镜` : `已从剧本「${label}」导入 ${mapped.segments.length}/${mapped.totalShots} 段分镜`));
                                if (mapped.warnings.length > 0) {
                                    const warnMsg = mapped.warnings.join(" ");
                                    setEntryWarning(warnMsg);
                                    messageRef.current.warning(warnMsg);
                                }
                            })
                            .catch((error) => {
                                if (cancelled || controller.signal.aborted) return;
                                const msg = error instanceof Error ? `读取关联剧本失败：${error.message}` : "读取关联剧本失败";
                                setEntryWarning(msg);
                                messageRef.current.error(msg);
                            }),
                    );
                }

                if (notices.length > 0) {
                    setEntryBanner(notices.join("；"));
                }
            }

            try {
                await Promise.allSettled(tasks);
                if (!cancelled && !controller.signal.aborted) {
                    entryHandledRef.current = key;
                }
            } finally {
                if (entryInFlightRef.current === key) {
                    entryInFlightRef.current = "";
                }
            }
        };

        void runEntry();

        return () => {
            cancelled = true;
            controller.abort();
            if (entryInFlightRef.current === key) {
                entryInFlightRef.current = "";
            }
            if (launchedDouyinImport) {
                setImportingDouyinMedia(false);
            }
        };
    }, [douyinItemIdParam, projectIdParam, replaceSegments, runIdParam, scriptCapsReady, scriptProjectIdParam, sourceImageIdParam, user?.id]);

    const handleSaveProjectMeta = async () => {
        if (readOnly) return;
        setSavingProject(true);
        try {
            await ensureProjectSaved();
            message.success("项目信息已保存");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存项目失败");
        } finally {
            setSavingProject(false);
        }
    };

    // Step 1: 本地上传参考视频（校验 <=500MB & <=120s）
    const handleLocalVideoSelected = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file || readOnly) return;
        setVideoError(null);

        if (file.size > MAX_VIDEO_SIZE_BYTES) {
            setVideoError(`参考视频体积不能超过 500MB（当前 ${formatBytes(file.size)}）`);
            return;
        }
        const durationMs = await readMediaDurationMs(file, "video");
        if (durationMs > effectiveMaxDurationMs) {
            setVideoError(`参考视频时长不能超过 ${effectiveMaxDurationSec} 秒（当前 ${formatDurationMs(durationMs)}），请裁剪后再上传`);
            return;
        }

        setUploadingVideo(true);
        setUploadProgress(5);
        try {
            const uploaded = await uploadResourceFile(
                file,
                "video",
                {
                    fileName: file.name,
                    durationMs: durationMs || undefined,
                },
                (loaded, total) => {
                    if (total > 0) setUploadProgress(Math.min(99, Math.round((loaded / total) * 100)));
                },
            );
            const item: UploadedMediaItem = {
                resourceId: uploaded.id,
                name: file.name,
                url: resourceFileUrl(uploaded.id),
                durationMs: uploaded.durationMs || durationMs,
                sizeBytes: uploaded.size || file.size,
                width: uploaded.width,
                height: uploaded.height,
            };
            const nextTitle = projectTitle.trim() || file.name.replace(/\.[^.]+$/, "").slice(0, 60);
            const hadProject = Boolean(activeProjectId);
            await ensureProjectSaved({
                sourceResourceId: item.resourceId,
                durationMs: item.durationMs,
                sizeBytes: item.sizeBytes,
                sourceType: "upload",
                sourceUrl: "",
                title: nextTitle,
            });
            setSourceType("upload");
            setSourceUrl("");
            setSourceVideo(item);
            if (!projectTitle.trim()) setProjectTitle(nextTitle);
            if (hadProject) setAnalyses([]);
            const resolved = resolveSegmentsAfterReferenceImport({
                currentSource: segmentsSourceRef.current,
                currentSegments: segmentsRef.current,
                referenceDurationMs: item.durationMs,
                productName,
                defaultModelId: defaultVideoModelId,
                defaultProductResourceId: productImages[0]?.resourceId,
                maxSegments: effectiveMaxSegments,
                maxDurationMs: effectiveMaxDurationMs,
            });
            replaceSegments(resolved.nextSegments, resolved.nextSource);
            if (resolved.durationWarning) {
                appendEntryWarning(resolved.durationWarning);
                message.warning(resolved.durationWarning);
            }
            setUploadProgress(100);
            message.success(resolved.preserved ? (hadProject ? "已更换参考视频（保留现有分镜）并清理旧分析结果" : "参考视频已上传并关联项目（已保留剧本分镜）") : hadProject ? "已更换参考视频并清理旧分析结果" : "参考视频已上传并关联项目");
        } catch (error) {
            setVideoError(error instanceof Error ? error.message : "上传参考视频失败");
        } finally {
            setUploadingVideo(false);
        }
    };

    // Step 1: 粘贴链接解析
    const handleParseLink = async () => {
        const trimmed = linkInput.trim();
        if (!trimmed || readOnly || !canUseLinkParsing) return;
        setVideoError(null);
        setParsingLink(true);
        try {
            const parsed = await parseVideoReplicationLink(trimmed);
            if (!parsed.resource?.id) {
                throw new Error("未解析出有效视频资源");
            }
            const item: UploadedMediaItem = {
                resourceId: parsed.resource.id,
                name: parsed.title || "外链参考视频",
                url: resourceFileUrl(parsed.resource.id),
                durationMs: parsed.durationMs,
                sizeBytes: parsed.sizeBytes,
            };
            const nextTitle = projectTitle.trim() || (parsed.title || "外链爆款复刻").slice(0, 60);
            const hadProject = Boolean(activeProjectId);
            await ensureProjectSaved({
                sourceResourceId: item.resourceId,
                durationMs: item.durationMs,
                sizeBytes: item.sizeBytes,
                sourceType: "link",
                sourceUrl: trimmed,
                title: nextTitle,
            });
            setSourceType("link");
            setSourceUrl(trimmed);
            setSourceVideo(item);
            if (!projectTitle.trim()) setProjectTitle(nextTitle);
            if (hadProject) setAnalyses([]);
            const resolved = resolveSegmentsAfterReferenceImport({
                currentSource: segmentsSourceRef.current,
                currentSegments: segmentsRef.current,
                referenceDurationMs: item.durationMs,
                productName,
                defaultModelId: defaultVideoModelId,
                defaultProductResourceId: productImages[0]?.resourceId,
                maxSegments: effectiveMaxSegments,
                maxDurationMs: effectiveMaxDurationMs,
            });
            replaceSegments(resolved.nextSegments, resolved.nextSource);
            if (resolved.durationWarning) {
                appendEntryWarning(resolved.durationWarning);
                message.warning(resolved.durationWarning);
            }
            message.success(resolved.preserved ? (hadProject ? "已更换参考视频（保留现有分镜）并清理旧分析结果" : "已成功解析并导入参考视频（已保留剧本分镜）") : hadProject ? "已更换参考视频并清理旧分析结果" : "已成功解析并导入参考视频");
        } catch (error) {
            if (isChromiumUnavailableError(error)) {
                setRuntimeChromiumBlocked(true);
                setChromiumHint("服务器未安装 Chromium 无头浏览器，外链解析暂不可用，请改用本地上传。");
            }
            setVideoError(error instanceof Error ? error.message : "链接解析失败");
        } finally {
            setParsingLink(false);
        }
    };

    // Step 2: 镜头拆解 Analysis + 轮询
    const latestAnalysis = analyses[0] ?? null;
    const isAnalysisActive = Boolean(latestAnalysis && !isVideoReplicationTerminalStatus(latestAnalysis.status));

    useEffect(() => {
        if (!activeProjectId || !isAnalysisActive) return;
        const timer = window.setInterval(() => {
            void getVideoReplicationProject(activeProjectId)
                .then((detail) => {
                    const nextAnalyses = detail.analyses ?? [];
                    setAnalyses(nextAnalyses);
                    const finished = nextAnalyses[0];
                    if (finished && (finished.status === "succeeded" || finished.status === "completed")) {
                        const suggested = parseAnalysisSuggestedSegments(finished);
                        if (suggested.length > 0) {
                            replaceSegments(suggestedToDrafts(suggested, defaultVideoModelId, productImages[0]?.resourceId || "", effectiveMaxSegments), "analysis");
                            message.success(`拆解完成，已自动生成 ${Math.min(suggested.length, effectiveMaxSegments)} 段推荐分镜`);
                        }
                    } else if (finished && finished.status === "failed") {
                        message.error(finished.errorMessage || "参考片拆解失败");
                    }
                })
                .catch(() => undefined);
        }, 2500);
        return () => window.clearInterval(timer);
    }, [activeProjectId, defaultVideoModelId, effectiveMaxSegments, isAnalysisActive, message, productImages]);

    const handleStartAnalysis = async () => {
        if (readOnly) return;
        setStartingAnalysis(true);
        try {
            const proj = await ensureProjectSaved();
            const created = await startVideoReplicationAnalysis(proj.id, {
                modelId: defaultVideoModelId || undefined,
            });
            setAnalyses((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
            message.success("已提交镜头拆解任务，正在分析中…");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "启动镜头拆解失败");
        } finally {
            setStartingAnalysis(false);
        }
    };

    const handleCancelAnalysis = async () => {
        if (!latestAnalysis || readOnly) return;
        setCancelingAnalysis(true);
        try {
            const updated = await cancelVideoReplicationAnalysis(latestAnalysis.id);
            setAnalyses((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
            message.success("已取消拆解任务");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "取消拆解失败");
        } finally {
            setCancelingAnalysis(false);
        }
    };

    // Step 2: OCR 识别包装文字
    const runPackageOCR = useCallback(
        async (projectId: string, resourceId: string) => {
            if (!ocrEnabled) {
                setOcrMessage("后台已关闭包装 OCR，请手动录入包装文案。");
                return;
            }
            setOcrRunning(true);
            setOcrMessage("");
            try {
                const res = await ocrVideoReplicationPackage(projectId, { resourceId, save: true });
                if (!res.ocrAvailable) {
                    setOcrAvailable(false);
                    setOcrMessage(res.message || "当前服务器未启用 OCR，已自动切换为手动录入模式，可跳过核验直接填写。");
                    return;
                }
                setOcrAvailable(true);
                if (res.text?.trim()) {
                    setPackageText((prev) => (prev.trim() ? `${prev.trim()}\n${res.text.trim()}` : res.text.trim()));
                    // 后端 OCR save=true 会重置 packageVerified=false，前端严格同步。
                    setPackageVerified(false);
                    message.success("已识别包装核心文案，请核验后重新锁定");
                } else {
                    setOcrMessage("未从图片中识别出文字，可手动补充或跳过核验。");
                }
            } catch (error) {
                setOcrAvailable(false);
                setOcrMessage(error instanceof Error ? `${error.message}（可跳过 OCR 手动录入）` : "OCR 识别暂不可用，请手动录入包装文案");
            } finally {
                setOcrRunning(false);
            }
        },
        [message, ocrEnabled],
    );

    const handleTogglePackageVerified = async () => {
        if (readOnly) return;
        const nextVerified = !packageVerified;
        if (!activeProjectId) {
            setPackageVerified(nextVerified);
            message.info(nextVerified ? "已标记为已核验（保存项目时一并持久化）" : "已解锁包装文案");
            return;
        }
        setSavingPackageVerify(true);
        try {
            const updated = await updateVideoReplicationProject(activeProjectId, {
                packageText: packageText.trim(),
                packageVerified: nextVerified,
            });
            const persisted = extractPackageVerifiedFromProject(updated);
            setPackageVerified(persisted);
            void queryClient.invalidateQueries({ queryKey: ["video-replication-projects"] });
            message.success(persisted ? "已核验并持久化锁定包装文案" : "已解锁包装文案");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存文案核验状态失败");
        } finally {
            setSavingPackageVerify(false);
        }
    };

    // Step 2: 商品图上传 (1..5)
    const handleProductImagesSelected = async (event: ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        if (!files.length || readOnly) return;
        const remain = MAX_PRODUCT_IMAGES - productImages.length;
        if (remain <= 0) {
            message.warning(`最多上传 ${MAX_PRODUCT_IMAGES} 张商品参考图`);
            return;
        }
        const batch = files.slice(0, remain);
        setUploadingProduct(true);
        try {
            const uploadedItems: UploadedMediaItem[] = [];
            for (const file of batch) {
                const res = await uploadResourceFile(file, "image", { fileName: file.name });
                uploadedItems.push({
                    resourceId: res.id,
                    name: file.name,
                    url: resourceFileUrl(res.id),
                    sizeBytes: res.size,
                    width: res.width,
                    height: res.height,
                });
            }
            const nextImages = [...productImages, ...uploadedItems];
            setProductImages(nextImages);
            uploadedItems.forEach((img) => void attachPaddedPreview(img));
            setSegments((prev) => prev.map((seg) => ({ ...seg, productResourceId: seg.productResourceId || nextImages[0]?.resourceId || "" })));

            const proj = await ensureProjectSaved({ productIds: nextImages.map((i) => i.resourceId) });
            if (uploadedItems[0] && ocrEnabled) {
                void runPackageOCR(proj.id, uploadedItems[0].resourceId);
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "上传商品图失败");
        } finally {
            setUploadingProduct(false);
        }
    };

    const handlePickedFromLibrary = async (items: Array<{ resourceId: string; name: string; url?: string }>) => {
        if (!items.length || readOnly) return;
        const existingIds = new Set(productImages.map((i) => i.resourceId));
        const additions: UploadedMediaItem[] = items
            .filter((i) => !existingIds.has(i.resourceId))
            .slice(0, Math.max(0, MAX_PRODUCT_IMAGES - productImages.length))
            .map((i) => ({ resourceId: i.resourceId, name: i.name, url: i.url || resourceFileUrl(i.resourceId) }));
        if (!additions.length) return;
        const nextImages = [...productImages, ...additions];
        setProductImages(nextImages);
        additions.forEach((img) => void attachPaddedPreview(img));
        setSegments((prev) => prev.map((seg) => ({ ...seg, productResourceId: seg.productResourceId || nextImages[0]?.resourceId || "" })));
        const proj = await ensureProjectSaved({ productIds: nextImages.map((i) => i.resourceId) });
        if (additions[0] && !packageText.trim() && ocrEnabled) {
            void runPackageOCR(proj.id, additions[0].resourceId);
        }
    };

    const removeProductImage = (resourceId: string) => {
        if (readOnly) return;
        setProductImages((prev) => prev.filter((img) => img.resourceId !== resourceId));
        setSegments((prev) => prev.map((seg) => (seg.productResourceId === resourceId ? { ...seg, productResourceId: "" } : seg)));
    };

    // 构建后端 SegmentInput 数组
    const segmentInputs: VideoReplicationSegmentInput[] = useMemo(
        () =>
            segments.map((seg, idx) => {
                const startMs = Math.max(0, Math.round(seg.startSec * 1000));
                const endMs = Math.max(startMs + 500, Math.round(seg.endSec * 1000));
                return {
                    segmentIndex: idx,
                    prompt: seg.prompt.trim() || `复刻第 ${idx + 1} 段镜头`,
                    scriptText: seg.scriptText.trim() || undefined,
                    startMs,
                    endMs,
                    durationMs: endMs - startMs,
                    referenceResourceId: sourceVideo?.resourceId || undefined,
                    productResourceId: seg.productResourceId || productImages[0]?.resourceId || undefined,
                    padProductImage: seg.padProductImage,
                    videoModelId: seg.videoModelId || defaultVideoModelId || undefined,
                    params: { shotType: seg.shotType },
                };
            }),
        [defaultVideoModelId, productImages, segments, sourceVideo?.resourceId],
    );

    const currentQuoteSignature = useMemo(
        () =>
            buildQuoteRequestSignature({
                projectId: activeProjectId,
                defaultVideoModelId,
                voiceId,
                segments: segmentInputs,
            }),
        [activeProjectId, defaultVideoModelId, segmentInputs, voiceId],
    );
    const debouncedQuoteSignature = useDebouncedValue(currentQuoteSignature, 300);

    const quoteParamsRef = useRef({
        activeProjectId,
        defaultVideoModelId,
        voiceId,
        segmentInputs,
        currentQuoteSignature,
        readOnly,
    });
    quoteParamsRef.current = {
        activeProjectId,
        defaultVideoModelId,
        voiceId,
        segmentInputs,
        currentQuoteSignature,
        readOnly,
    };

    // Quote refresh：带 AbortController、递增序列号和签名校验，丢弃过期响应。
    const refreshQuote = useCallback(async () => {
        const params = quoteParamsRef.current;
        if (!params.activeProjectId || !params.defaultVideoModelId || !params.segmentInputs.length || params.readOnly) return;
        quoteAbortRef.current?.abort();
        const controller = new AbortController();
        quoteAbortRef.current = controller;
        const seq = ++quoteSeqRef.current;
        const reqSig = params.currentQuoteSignature;
        setQuoteState((prev) => ({
            loading: true,
            data: prev.signature === reqSig ? prev.data : null,
            signature: prev.signature === reqSig ? prev.signature : "",
            error: null,
        }));
        try {
            const data = await quoteVideoReplicationRun(
                params.activeProjectId,
                {
                    videoModelId: params.defaultVideoModelId,
                    voiceId: params.voiceId || undefined,
                    segments: params.segmentInputs,
                },
                controller.signal,
            );
            if (controller.signal.aborted || seq !== quoteSeqRef.current || reqSig !== quoteParamsRef.current.currentQuoteSignature) {
                return;
            }
            setQuoteState({ loading: false, data, signature: reqSig, error: null });
        } catch (error) {
            if (controller.signal.aborted || seq !== quoteSeqRef.current) {
                return;
            }
            setQuoteState({ loading: false, data: null, signature: "", error: error instanceof Error ? error.message : "报价获取失败" });
        }
    }, []);

    useEffect(() => {
        if (activeStep === 3 && activeProjectId && defaultVideoModelId && segmentInputs.length > 0 && debouncedQuoteSignature && !readOnly) {
            void refreshQuote();
        }
    }, [activeStep, activeProjectId, debouncedQuoteSignature, defaultVideoModelId, readOnly, refreshQuote, segmentInputs.length]);

    const launchQuoteGuard = useMemo(
        () =>
            evaluateLaunchQuoteGuard({
                hasProject: Boolean(activeProjectId),
                hasModel: Boolean(defaultVideoModelId),
                hasSegments: segmentInputs.length > 0,
                quoteLoading: quoteState.loading,
                quoteError: quoteState.error,
                quote: quoteState.data,
                quoteSignature: quoteState.signature,
                currentSignature: currentQuoteSignature,
            }),
        [activeProjectId, currentQuoteSignature, defaultVideoModelId, quoteState, segmentInputs.length],
    );

    // Load selected run detail
    const loadRunDetail = useCallback(async (runId: string) => {
        if (!runId) return;
        try {
            const detail = await getVideoReplicationRun(runId);
            if (activeProjectIdRef.current && !isRunBelongsToProject(detail.run, activeProjectIdRef.current)) {
                return;
            }
            runStatusMapRef.current.set(detail.run.id, detail.run.status);
            if (isVideoReplicationTerminalStatus(detail.run.status) && forceFollowRunIdRef.current === detail.run.id) {
                forceFollowRunIdRef.current = "";
            }
            setRuns((prev) => {
                const exists = prev.some((r) => r.id === detail.run.id);
                return exists ? prev.map((r) => (r.id === detail.run.id ? detail.run : r)) : [detail.run, ...prev];
            });
            setRunSegments(detail.segments ?? []);
        } catch {
            // 静默容错
        }
    }, []);

    useEffect(() => {
        if (!selectedRunId) return;
        const switchedRun = lastSubscribedRunIdRef.current !== selectedRunId;
        if (switchedRun) {
            lastSubscribedRunIdRef.current = selectedRunId;
            lastEventCursorRef.current = 0;
            setRunEvents([]);
        }
        void loadRunDetail(selectedRunId);

        const knownStatus = runStatusMapRef.current.get(selectedRunId);
        const shouldFollow = forceFollowRunIdRef.current === selectedRunId || (knownStatus ? !isVideoReplicationTerminalStatus(knownStatus) : sseGeneration > 0);
        const startCursor = switchedRun ? 0 : lastEventCursorRef.current;

        const unsubscribe = subscribeVideoReplicationRunEvents(selectedRunId, {
            after: startCursor,
            follow: shouldFollow,
            getRunStatus: () => {
                if (forceFollowRunIdRef.current === selectedRunId) return "running";
                return runStatusMapRef.current.get(selectedRunId);
            },
            onConnectionChange: setStreamState,
            onEvent: (event) => {
                if (event.id > lastEventCursorRef.current) {
                    lastEventCursorRef.current = event.id;
                }
                setRunEvents((prev) => (prev.some((e) => e.id === event.id && e.eventType === event.eventType) ? prev : [...prev.slice(-199), event]));
                void loadRunDetail(selectedRunId);
            },
        });

        return () => unsubscribe();
    }, [loadRunDetail, selectedRunId, sseGeneration]);

    const selectedRun = useMemo(() => runs.find((r) => r.id === selectedRunId) ?? null, [runs, selectedRunId]);
    const selectedMergeFeedback = selectedRunId ? runMergeFeedbackMap[selectedRunId] : undefined;

    const handleLaunchRun = async () => {
        if (readOnly) return;
        if (!launchQuoteGuard.ready) {
            message.warning(launchQuoteGuard.reason || "请先完成当前配置的积分报价");
            return;
        }
        setLaunchingRun(true);
        try {
            const proj = await ensureProjectSaved();
            const launchSig = buildQuoteRequestSignature({
                projectId: proj.id,
                defaultVideoModelId,
                voiceId,
                segments: segmentInputs,
            });
            const detail = await createVideoReplicationRun(proj.id, {
                idempotencyKey: `vr-${nanoid(16)}`,
                videoModelId: defaultVideoModelId,
                voiceId: voiceId || undefined,
                segments: segmentInputs,
            });
            setRuns((prev) => [detail.run, ...prev.filter((r) => r.id !== detail.run.id)]);
            setSelectedRunId(detail.run.id);
            setRunSegments(detail.segments ?? []);
            if (detail.quote) setQuoteState({ loading: false, data: detail.quote, signature: launchSig, error: null });
            setActiveStep(3);
            message.success("复刻运行已启动，实时推送中…");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "启动复刻任务失败");
        } finally {
            setLaunchingRun(false);
        }
    };

    const handleCancelRun = async () => {
        if (!selectedRunId || readOnly) return;
        setCancelingRun(true);
        try {
            const res = await cancelVideoReplicationRun(selectedRunId);
            setRuns((prev) => prev.map((r) => (r.id === res.run.id ? res.run : r)));
            setRunSegments(res.segments ?? []);
            message.success(`已取消运行（退还 ${res.refundedOrderCount} 笔订单）`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "取消运行失败");
        } finally {
            setCancelingRun(false);
        }
    };

    const handleMergeRun = async (userSelectedLayout?: ComparisonLayout) => {
        if (!selectedRunId || readOnly) return;
        setMergingRun(true);
        try {
            const detail = await mergeVideoReplicationRun(selectedRunId, buildMergeRunPayload({ userSelectedLayout }));
            setRuns((prev) => prev.map((r) => (r.id === detail.run.id ? detail.run : r)));
            setRunSegments(detail.segments ?? []);
            setRunMergeFeedbackMap((prev) => ({
                ...prev,
                [detail.run.id]: { status: detail.comparisonStatus, error: detail.comparisonError },
            }));
            const feedback = resolveMergeFeedback(detail);
            if (feedback.level === "warning") {
                message.warning(feedback.message);
            } else {
                message.success(feedback.message);
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "合成视频失败");
        } finally {
            setMergingRun(false);
        }
    };

    const handleRegenerateSegment = async (segIdx: number, prompt: string, scriptText: string) => {
        if (!selectedRunId || readOnly) return;
        setRegeneratingSegIdx(segIdx);
        try {
            const activeSeg = runSegments.find((s) => s.segmentIndex === segIdx && s.isActive);
            await regenerateVideoReplicationSegment(selectedRunId, segIdx, {
                prompt: prompt.trim() || undefined,
                scriptText: scriptText.trim() || undefined,
                videoModelId: activeSeg?.videoModelId || defaultVideoModelId || undefined,
                padProductImage: true,
            });
            // 重绘会重新激活同一 Run：强制切换至活跃态并递增订阅代际，从当前最大游标续订 SSE。
            forceFollowRunIdRef.current = selectedRunId;
            runStatusMapRef.current.set(selectedRunId, "running");
            setRuns((prev) => prev.map((r) => (r.id === selectedRunId ? { ...r, status: "running" } : r)));
            setRunMergeFeedbackMap((prev) => {
                const next = { ...prev };
                delete next[selectedRunId];
                return next;
            });
            setSseGeneration((gen) => gen + 1);
            await loadRunDetail(selectedRunId);
            message.success(`分段 ${segIdx + 1} 已创建新版本并提交重绘，已恢复实时推送`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "重绘分段失败");
        } finally {
            setRegeneratingSegIdx(null);
        }
    };

    const handleActivateVersion = async (segIdx: number, version: number) => {
        if (!selectedRunId || readOnly) return;
        setActivatingSegIdx(segIdx);
        try {
            await activateVideoReplicationSegmentVersion(selectedRunId, segIdx, version);
            await loadRunDetail(selectedRunId);
            message.success(`分段 ${segIdx + 1} 已切换至版本 v${version}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "切换分段版本失败");
        } finally {
            setActivatingSegIdx(null);
        }
    };

    const handleDeleteVoice = async (id: string) => {
        if (readOnly) return;
        try {
            await deleteVideoReplicationVoice(id);
            setVoices((prev) => prev.filter((v) => v.id !== id));
            if (voiceId === id) setVoiceId("");
            message.success("已删除音色");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "删除音色失败");
        }
    };

    const confirmDeleteProject = async () => {
        if (!deleteTarget) return;
        const targetId = deleteTarget.id;
        setDeleteTarget(null);
        try {
            await deleteVideoReplicationProject(targetId);
            if (activeProjectId === targetId) resetNewProject();
            void queryClient.invalidateQueries({ queryKey: ["video-replication-projects"] });
            message.success("已删除复刻项目");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "删除项目失败");
        }
    };

    const projectList = projectsQuery.data?.items ?? [];

    return (
        <WorkspacePage>
            <div className="shop-video-page">
                <header className="sv-header">
                    <div>
                        <span className="sv-eyebrow">
                            <Clapperboard className="size-3.5" />
                            电商视频复刻
                        </span>
                        <h1 className="sv-title">爆款视频 1:1 换品复刻</h1>
                        <p className="sv-subtitle">导入参考视频 → 拆解分镜与商品包装 OCR → 3:1 无损补白分段配置 → SSE 实时监控、多版本重绘与同步并排对比导出。</p>
                    </div>
                    <div className="sv-header-actions">
                        <Link to="/shop/hot">
                            <Button>去爆款雷达选片</Button>
                        </Link>
                        <Button icon={<Plus className="size-3.5" />} disabled={readOnly} onClick={resetNewProject}>
                            新建复刻项目
                        </Button>
                        <Button type="primary" loading={savingProject} disabled={readOnly} onClick={() => void handleSaveProjectMeta()}>
                            保存草稿
                        </Button>
                    </div>
                </header>

                {readOnly ? (
                    <div className="sv-banner" role="status">
                        <Lock className="sv-banner-icon size-4" />
                        <span>当前站点暂未开启「爆款视频复刻」生成功能，已切换为只读模式：您仍可浏览历史项目、同步播放成片并导出并排对比视频。</span>
                    </div>
                ) : null}

                {entryBanner ? (
                    <div className="sv-banner is-info" role="status">
                        <Sparkles className="sv-banner-icon size-4" />
                        <span>{entryBanner}</span>
                    </div>
                ) : null}

                {entryWarning ? (
                    <div className="sv-banner" role="alert">
                        <AlertCircle className="sv-banner-icon size-4" />
                        <span>{entryWarning}</span>
                    </div>
                ) : null}

                <div className="sv-workspace">
                    {/* History sidebar */}
                    <aside className="sv-history-panel">
                        <div className="sv-history-head">
                            <h2>历史项目</h2>
                            <Button type="text" size="small" icon={<RefreshCw className="size-3.5" />} aria-label="刷新项目列表" onClick={() => void projectsQuery.refetch()} />
                        </div>
                        {projectList.length === 0 ? (
                            <WorkspaceState compact icon="film" kind="first-use" title="暂无复刻项目" description="上传参考视频后自动保存" />
                        ) : (
                            <div className="sv-history-list">
                                {projectList.map((proj) => {
                                    const active = proj.id === activeProjectId;
                                    const meta = statusDisplay(proj.status);
                                    return (
                                        <div
                                            key={proj.id}
                                            className={active ? "sv-history-item is-active" : "sv-history-item"}
                                            onClick={() => void openProject(proj.id)}
                                            role="button"
                                            tabIndex={0}
                                            onKeyDown={(e) => e.key === "Enter" && void openProject(proj.id)}
                                        >
                                            <div className="sv-history-item-main">
                                                <span className="sv-history-item-title">{proj.title || "未命名项目"}</span>
                                                <div className="sv-history-item-meta">
                                                    <Tag color={meta.tone === "ok" ? "green" : meta.tone === "danger" ? "red" : meta.tone === "info" ? "blue" : "default"} style={{ marginInlineEnd: 0 }}>
                                                        {meta.label}
                                                    </Tag>
                                                    <span>{formatDurationMs(proj.sourceDurationMs)}</span>
                                                </div>
                                            </div>
                                            {!readOnly ? (
                                                <button
                                                    type="button"
                                                    className="sv-icon-btn is-danger"
                                                    aria-label={`删除项目 ${proj.title}`}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        setDeleteTarget(proj);
                                                    }}
                                                >
                                                    <Trash2 className="size-3.5" />
                                                </button>
                                            ) : null}
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </aside>

                    {/* Main 4-step workbench */}
                    <div className="sv-main-col">
                        <nav className="sv-stepper" aria-label="复刻流程步骤">
                            {STEPS.map((step) => {
                                const isActive = activeStep === step.index;
                                return (
                                    <button key={step.index} type="button" className={isActive ? "sv-step-btn is-active" : "sv-step-btn"} aria-current={isActive ? "step" : undefined} onClick={() => setActiveStep(step.index)}>
                                        <span className="sv-step-num">{step.index + 1}</span>
                                        <span className="sv-step-label">{step.label}</span>
                                    </button>
                                );
                            })}
                        </nav>

                        {/* Step 1: Reference Video Import */}
                        {activeStep === 0 ? (
                            <section className="sv-card">
                                <div className="sv-section-head">
                                    <div className="sv-section-title-row">
                                        <Video className="size-4" />
                                        <h3>步骤 1：导入参考视频</h3>
                                    </div>
                                    <span className="sv-muted-inline">支持 MP4 / MOV，单文件 ≤ 500MB 且时长 ≤ {effectiveMaxDurationSec} 秒</span>
                                </div>

                                <div className="sv-segment-subrow">
                                    <label className="sv-field">
                                        <span className="sv-field-label">项目标题</span>
                                        <Input placeholder="例如：春夏防晒衣爆款复刻" value={projectTitle} disabled={readOnly} onChange={(e) => setProjectTitle(e.target.value)} />
                                    </label>
                                    <label className="sv-field">
                                        <span className="sv-field-label">主推商品名称</span>
                                        <Input placeholder="例如：冰丝凉感防晒衣" value={productName} disabled={readOnly} onChange={(e) => setProductName(e.target.value)} />
                                    </label>
                                </div>

                                <div className="sv-tab-row" role="tablist" aria-label="参考视频导入方式">
                                    <button type="button" role="tab" aria-selected={importTab === "upload"} className={importTab === "upload" ? "sv-tab-btn is-active" : "sv-tab-btn"} onClick={() => setImportTab("upload")}>
                                        <Upload className="size-3.5" />
                                        本地上传
                                    </button>
                                    <button type="button" role="tab" aria-selected={importTab === "link"} className={importTab === "link" ? "sv-tab-btn is-active" : "sv-tab-btn"} onClick={() => setImportTab("link")}>
                                        <Link2 className="size-3.5" />
                                        粘贴链接解析
                                    </button>
                                </div>

                                {importTab === "upload" ? (
                                    <div>
                                        <input ref={videoInputRef} type="file" accept="video/*" className="hidden" onChange={(e) => void handleLocalVideoSelected(e)} />
                                        <button type="button" className="sv-dropzone" disabled={readOnly || uploadingVideo} onClick={() => videoInputRef.current?.click()}>
                                            {uploadingVideo ? <LoaderCircle className="size-6 animate-spin" /> : <Upload className="size-6" />}
                                            <strong>{uploadingVideo ? `正在上传参考视频… ${uploadProgress}%` : "点击选择本地参考视频"}</strong>
                                            <span className="sv-muted-inline">自动校验大小 ≤ 500MB、时长 ≤ {effectiveMaxDurationSec} 秒</span>
                                        </button>
                                        {uploadingVideo ? <Progress percent={uploadProgress} showInfo={false} style={{ marginTop: 8 }} /> : null}
                                    </div>
                                ) : (
                                    <div className="sv-field">
                                        {!canUseLinkParsing ? (
                                            <div className="sv-banner" role="status">
                                                <AlertCircle className="sv-banner-icon size-4" />
                                                <span>{chromiumHint || "当前服务器暂不可用外链解析，请改用「本地上传」。"}</span>
                                            </div>
                                        ) : null}
                                        <div className="sv-link-row">
                                            <Input placeholder="粘贴抖音 / 小红书 / 直链 MP4 地址" value={linkInput} disabled={readOnly || !canUseLinkParsing || parsingLink} onChange={(e) => setLinkInput(e.target.value)} />
                                            <Button type="primary" loading={parsingLink} disabled={readOnly || !canUseLinkParsing || !linkInput.trim()} onClick={() => void handleParseLink()}>
                                                解析导入
                                            </Button>
                                        </div>
                                    </div>
                                )}

                                {videoError ? (
                                    <p className="sv-field-error">
                                        <AlertCircle className="size-3.5" style={{ verticalAlign: "middle", marginRight: 4 }} />
                                        {videoError}
                                    </p>
                                ) : null}

                                {sourceVideo ? (
                                    <div className="sv-video-preview-card">
                                        <video className="sv-source-video" src={sourceVideo.url} controls playsInline preload="metadata" />
                                        <div className="sv-meta-grid">
                                            <strong>{sourceVideo.name}</strong>
                                            <span className="sv-muted-inline">
                                                时长：{formatDurationMs(sourceVideo.durationMs)} · 体积：{formatBytes(sourceVideo.sizeBytes)}
                                            </span>
                                            {sourceVideo.resourceId ? (
                                                <span className="sv-pill" data-tone="ok">
                                                    <CheckCircle2 className="size-3" />
                                                    已导入参考片（来源：{sourceType === "upload" ? "本地上传" : sourceType === "douyin" ? "抖音爆款" : "外链解析"}）
                                                </span>
                                            ) : (
                                                <div className="sv-header-actions">
                                                    <span className="sv-pill" data-tone="warn">
                                                        {importingDouyinMedia ? "正在转存参考片…" : "待转存为项目参考片"}
                                                    </span>
                                                    {douyinItemIdParam && !readOnly ? (
                                                        <Button size="small" type="primary" loading={importingDouyinMedia} onClick={() => void importDouyinMediaAsResource(douyinItemIdParam)}>
                                                            转存为项目参考片
                                                        </Button>
                                                    ) : null}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                ) : null}

                                <div className="sv-step-footer">
                                    <span className="sv-muted-inline">完成参考视频导入后即可进入镜头拆解与商品 OCR 核验</span>
                                    <Button type="primary" onClick={() => setActiveStep(1)}>
                                        下一步：拆解与 OCR 核验
                                    </Button>
                                </div>
                            </section>
                        ) : null}

                        {/* Step 2: Analysis Polling + Product Upload + OCR + 3:1 Padding Preview */}
                        {activeStep === 1 ? (
                            <section className="sv-card">
                                <div className="sv-section-head">
                                    <div className="sv-section-title-row">
                                        <ScanText className="size-4" />
                                        <h3>步骤 2：镜头拆解 & 商品包装 OCR 核验</h3>
                                    </div>
                                    <div className="sv-header-actions">
                                        {isAnalysisActive ? (
                                            <Button danger icon={<Square className="size-3.5" />} loading={cancelingAnalysis} disabled={readOnly} onClick={() => void handleCancelAnalysis()}>
                                                取消拆解
                                            </Button>
                                        ) : null}
                                        <Button type="primary" icon={<Sparkles className="size-3.5" />} loading={startingAnalysis || isAnalysisActive} disabled={readOnly} onClick={() => void handleStartAnalysis()}>
                                            {isAnalysisActive ? "正在拆解镜头…" : latestAnalysis ? "重新拆解镜头" : "开始智能拆解"}
                                        </Button>
                                    </div>
                                </div>

                                {latestAnalysis ? (
                                    <div className="sv-banner is-info">
                                        {isAnalysisActive ? <LoaderCircle className="sv-banner-icon size-4 animate-spin" /> : <CheckCircle2 className="sv-banner-icon size-4" />}
                                        <span>
                                            最近拆解状态：<strong>{statusDisplay(latestAnalysis.status).label}</strong>
                                            {latestAnalysis.errorMessage ? ` · ${latestAnalysis.errorMessage}` : ""}
                                        </span>
                                    </div>
                                ) : null}

                                <div className="sv-section-head">
                                    <span className="sv-field-label">
                                        商品 / 包装彩盒参考图（{productImages.length}/{MAX_PRODUCT_IMAGES}）
                                    </span>
                                    <div className="sv-header-actions">
                                        <input ref={productInputRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => void handleProductImagesSelected(e)} />
                                        <Button icon={<FolderOpen className="size-3.5" />} disabled={readOnly || productImages.length >= MAX_PRODUCT_IMAGES} onClick={() => setPickerOpen(true)}>
                                            从资产库选择
                                        </Button>
                                        <Button icon={<Upload className="size-3.5" />} loading={uploadingProduct} disabled={readOnly || productImages.length >= MAX_PRODUCT_IMAGES} onClick={() => productInputRef.current?.click()}>
                                            上传商品图
                                        </Button>
                                    </div>
                                </div>

                                {productImages.length === 0 ? (
                                    <WorkspaceState compact icon="assets" kind="first-use" title="请上传 1~5 张商品或包装图" description="上传后自动生成 3:1 无损白边补白预览，并尝试识别包装文字供您核验。" />
                                ) : (
                                    <div className="sv-product-grid">
                                        {productImages.map((img, i) => (
                                            <div key={img.resourceId} className="sv-product-card">
                                                <div className="sv-product-preview">
                                                    <img src={img.paddedPreviewUrl || img.url} alt={`商品图 ${i + 1} 3:1 补白预览`} />
                                                    <span className="sv-product-raw-badge">3:1 无损补白预览</span>
                                                </div>
                                                <div className="sv-product-actions">
                                                    <Button size="small" loading={ocrRunning} disabled={readOnly || !ocrEnabled || ocrRunning || !activeProjectId} onClick={() => activeProjectId && void runPackageOCR(activeProjectId, img.resourceId)}>
                                                        {ocrEnabled ? "识别文字" : "OCR 已关闭"}
                                                    </Button>
                                                    <button type="button" className="sv-icon-btn is-danger" aria-label={`移除商品图 ${i + 1}`} disabled={readOnly} onClick={() => removeProductImage(img.resourceId)}>
                                                        <Trash2 className="size-3.5" />
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                <div className="sv-field">
                                    <div className="sv-section-head">
                                        <span className="sv-field-label">包装核心文案核验</span>
                                        <div className="sv-header-actions">
                                            {!capabilitiesReady ? (
                                                <span className="sv-pill" data-tone="neutral">
                                                    {capabilitiesQuery.isError ? "未能读取 OCR 配置 · 可手动录入" : "正在检测 OCR 配置…"}
                                                </span>
                                            ) : !ocrEnabled ? (
                                                <span className="sv-pill" data-tone="warn">
                                                    站点已关闭 OCR · 请手动录入
                                                </span>
                                            ) : !ocrAvailable ? (
                                                <span className="sv-pill" data-tone="warn">
                                                    OCR 暂不可用 · 可跳过手填
                                                </span>
                                            ) : null}
                                            <Button size="small" type={packageVerified ? "default" : "primary"} loading={savingPackageVerify} disabled={readOnly || savingPackageVerify} onClick={() => void handleTogglePackageVerified()}>
                                                {packageVerified ? "已核验锁定（点击解锁）" : "核验并锁定文案"}
                                            </Button>
                                        </div>
                                    </div>
                                    {ocrMessage ? <p className="sv-muted-inline">{ocrMessage}</p> : null}
                                    <Input.TextArea
                                        rows={3}
                                        placeholder="自动识别或手动录入产品包装上的品牌名、成分、净含量、核心卖点文案（缺失 OCR 可直接手填）"
                                        value={packageText}
                                        disabled={readOnly || packageVerified}
                                        onChange={(e) => {
                                            setPackageText(e.target.value);
                                            if (packageVerified) setPackageVerified(false);
                                        }}
                                    />
                                </div>

                                <div className="sv-step-footer">
                                    <Button onClick={() => setActiveStep(0)}>上一步</Button>
                                    <Button type="primary" onClick={() => setActiveStep(2)}>
                                        下一步：分段编辑与音色
                                    </Button>
                                </div>
                            </section>
                        ) : null}

                        {/* Step 3: Segment Editor + Voice Clone */}
                        {activeStep === 2 ? (
                            <section className="sv-card">
                                <div className="sv-section-head">
                                    <h3>步骤 3：分段镜头配置与音色</h3>
                                    <span className="sv-muted-inline">支持 1~{effectiveMaxSegments} 段分镜独立设置景别、提示词、口播、参考图与 3:1 无损补白</span>
                                </div>

                                {modelsQuery.isFetched && videoModelOptions.length === 0 ? (
                                    <div className="sv-banner" role="alert">
                                        <AlertCircle className="sv-banner-icon size-4" />
                                        <span>当前站点暂未为视频复刻开放可用视频模型，请联系管理员在后台视频模型白名单中配置。</span>
                                    </div>
                                ) : null}

                                <SegmentEditor
                                    segments={segments}
                                    productImages={productImages}
                                    videoModels={videoModelOptions}
                                    voices={voices}
                                    defaultVideoModelId={defaultVideoModelId}
                                    voiceId={voiceId}
                                    maxSegments={effectiveMaxSegments}
                                    voiceCloningEnabled={voiceCloningEnabled}
                                    disabled={readOnly}
                                    onChangeDefaultModel={setDefaultVideoModelId}
                                    onChangeVoiceId={setVoiceId}
                                    onOpenVoiceClone={() => setVoiceModalOpen(true)}
                                    onDeleteVoice={(id) => void handleDeleteVoice(id)}
                                    onChangeSegments={handleUserChangeSegments}
                                />

                                <div className="sv-step-footer">
                                    <Button onClick={() => setActiveStep(1)}>上一步</Button>
                                    <Button type="primary" onClick={() => setActiveStep(3)}>
                                        下一步：报价、运行与对比
                                    </Button>
                                </div>
                            </section>
                        ) : null}

                        {/* Step 4: Run Monitor & Synchronized Comparison Player */}
                        {activeStep === 3 ? (
                            <section className="sv-card">
                                <RunMonitorPanel
                                    sourceResourceId={sourceVideo?.resourceId}
                                    runs={runs}
                                    selectedRun={selectedRun}
                                    segments={runSegments}
                                    events={runEvents}
                                    streamState={streamState}
                                    quote={quoteState.data}
                                    quoteLoading={quoteState.loading}
                                    quoteError={quoteState.error}
                                    quoteStale={Boolean(activeProjectId && defaultVideoModelId && segmentInputs.length > 0 && quoteState.signature !== currentQuoteSignature && !quoteState.error)}
                                    hasProject={Boolean(activeProjectId)}
                                    launchDisabledReason={launchQuoteGuard.reason}
                                    modelNameMap={modelNameMap}
                                    defaultComparisonLayout={defaultComparisonLayout}
                                    comparisonExportEnabled={capabilitiesReady ? comparisonExportEnabled : undefined}
                                    comparisonStatus={selectedMergeFeedback?.status ?? null}
                                    comparisonError={selectedMergeFeedback?.error ?? null}
                                    launching={launchingRun}
                                    canceling={cancelingRun}
                                    merging={mergingRun}
                                    regeneratingSegIdx={regeneratingSegIdx}
                                    activatingSegIdx={activatingSegIdx}
                                    readOnly={readOnly}
                                    canLaunch={launchQuoteGuard.ready}
                                    onSelectRun={setSelectedRunId}
                                    onRefreshQuote={() => void refreshQuote()}
                                    onLaunchRun={() => void handleLaunchRun()}
                                    onCancelRun={() => void handleCancelRun()}
                                    onMergeRun={(layout) => void handleMergeRun(layout)}
                                    onRegenerateSegment={(segIdx, prompt, scriptText) => void handleRegenerateSegment(segIdx, prompt, scriptText)}
                                    onActivateVersion={(segIdx, version) => void handleActivateVersion(segIdx, version)}
                                />

                                <div className="sv-step-footer">
                                    <Button onClick={() => setActiveStep(2)}>返回调整分段</Button>
                                    <span className="sv-muted-inline">SSE 事件流支持 Last-Event-ID 断线自动续传</span>
                                </div>
                            </section>
                        ) : null}
                    </div>
                </div>

                {/* Voice Clone Modal */}
                <VoiceCloneModal
                    open={voiceModalOpen}
                    disabled={readOnly}
                    onClose={() => setVoiceModalOpen(false)}
                    onCreated={(voice) => {
                        setVoices((prev) => [voice, ...prev]);
                        setVoiceId(voice.id);
                    }}
                />

                {/* Asset Library Picker */}
                <ShopMediaPickerModal
                    open={pickerOpen}
                    slotType="product"
                    slotLabel="商品参考图"
                    maxSelect={Math.max(1, MAX_PRODUCT_IMAGES - productImages.length)}
                    defaultTab="assets"
                    onClose={() => setPickerOpen(false)}
                    onSelect={(items) => void handlePickedFromLibrary(items)}
                />

                {/* Delete Project Confirm Modal */}
                <AppModal open={Boolean(deleteTarget)} title={null} closable={false} footer={null} flush centered width={420} onCancel={() => setDeleteTarget(null)}>
                    <div className="sv-modal-shell">
                        <div className="sv-modal-head">
                            <div>
                                <h3 className="sv-modal-title">确认删除复刻项目？</h3>
                                <p className="sv-modal-subtitle">项目「{deleteTarget?.title}」及其分析与运行记录将被移除，此操作不可撤销。</p>
                            </div>
                        </div>
                        <div className="sv-modal-foot">
                            <Button onClick={() => setDeleteTarget(null)}>取消</Button>
                            <Button danger type="primary" onClick={() => void confirmDeleteProject()}>
                                确认删除
                            </Button>
                        </div>
                    </div>
                </AppModal>
            </div>
        </WorkspacePage>
    );
}
