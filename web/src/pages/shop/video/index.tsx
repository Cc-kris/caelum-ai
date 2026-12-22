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
import { getDouyinAnalysis, parseDouyinAnalysis } from "@/services/api/douyin";
import { resourceFileUrl, uploadResourceFile } from "@/services/api/resources";
import type { CommerceQuoteResult } from "@/services/api/shop-image";
import {
    activateVideoReplicationSegmentVersion,
    cancelVideoReplicationAnalysis,
    cancelVideoReplicationRun,
    createVideoReplicationProject,
    createVideoReplicationRun,
    deleteVideoReplicationProject,
    deleteVideoReplicationVoice,
    getAdminVideoAgentEnvHealth,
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
    type VideoReplicationRun,
    type VideoReplicationRunEvent,
    type VideoReplicationSegment,
    type VideoReplicationSegmentInput,
    type VideoReplicationStreamState,
    type VideoReplicationVoice,
} from "@/services/api/video-replication";
import { modelDisplayName, selectableModelsByCapability, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

import { ShopMediaPickerModal } from "../image/shop-media-picker-modal";
import { RunMonitorPanel } from "./run-monitor-panel";
import { SegmentEditor } from "./segment-editor";
import {
    buildPaddedThreeToOnePreview,
    fetchEntryScriptProject,
    formatBytes,
    formatDurationMs,
    makeDefaultSegments,
    MAX_PRODUCT_IMAGES,
    MAX_VIDEO_DURATION_MS,
    MAX_VIDEO_SIZE_BYTES,
    readMediaDurationMs,
    statusDisplay,
    suggestedToDrafts,
    type SegmentDraft,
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
    const config = useEffectiveConfig();
    const user = useUserStore((state) => state.user);
    const videoReplicationEnabled = useUserStore((state) => state.features.videoReplicationEnabled);
    const readOnly = !videoReplicationEnabled;

    const videoModelsRaw = useMemo(() => selectableModelsByCapability(config, "video"), [config]);
    const videoModelOptions = useMemo(() => videoModelsRaw.map((id) => ({ value: id, label: modelDisplayName(config, id) })), [config, videoModelsRaw]);

    const douyinItemIdParam = (searchParams.get("douyinItemId") || "").trim();
    const sourceImageIdParam = (searchParams.get("sourceImageId") || "").trim();
    const scriptProjectIdParam = (searchParams.get("scriptProjectId") || "").trim();

    const videoInputRef = useRef<HTMLInputElement>(null);
    const productInputRef = useRef<HTMLInputElement>(null);
    const entryHandledRef = useRef<string>("");
    const lastEventCursorRef = useRef<number>(0);

    // Chromium 探针：管理员直接读取 /admin/video-agent/overview；普通用户在解析返回不可用错误时自动降级。
    const [chromiumReady, setChromiumReady] = useState<boolean>(true);
    const [chromiumHint, setChromiumHint] = useState<string>("");

    useEffect(() => {
        if (user?.role !== "admin") return;
        const controller = new AbortController();
        void getAdminVideoAgentEnvHealth(controller.signal).then((health) => {
            if (!health) return;
            if (health.chromiumReady === false) {
                setChromiumReady(false);
                setChromiumHint("服务器未就绪无头浏览器（Chromium），外链解析暂不可用，请改用本地上传。");
            }
        });
        return () => controller.abort();
    }, [user?.role]);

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

    // Segments & Voices
    const [defaultVideoModelId, setDefaultVideoModelId] = useState<string>(() => videoModelsRaw[0] || "");
    const [voiceId, setVoiceId] = useState<string>("");
    const [voices, setVoices] = useState<VideoReplicationVoice[]>([]);
    const [voiceModalOpen, setVoiceModalOpen] = useState(false);
    const [segments, setSegments] = useState<SegmentDraft[]>(() => makeDefaultSegments(15_000));

    // Runs & SSE
    const [runs, setRuns] = useState<VideoReplicationRun[]>([]);
    const [selectedRunId, setSelectedRunId] = useState<string>("");
    const [runSegments, setRunSegments] = useState<VideoReplicationSegment[]>([]);
    const [runEvents, setRunEvents] = useState<VideoReplicationRunEvent[]>([]);
    const [streamState, setStreamState] = useState<VideoReplicationStreamState>("disconnected");
    const [launchingRun, setLaunchingRun] = useState(false);
    const [cancelingRun, setCancelingRun] = useState(false);
    const [mergingRun, setMergingRun] = useState(false);
    const [regeneratingSegIdx, setRegeneratingSegIdx] = useState<number | null>(null);
    const [activatingSegIdx, setActivatingSegIdx] = useState<number | null>(null);
    const [savingProject, setSavingProject] = useState(false);

    // Quote
    const [quoteState, setQuoteState] = useState<{ loading: boolean; data: CommerceQuoteResult | null; error: string | null }>({
        loading: false,
        data: null,
        error: null,
    });

    useEffect(() => {
        if (!videoModelsRaw.length) return;
        if (!defaultVideoModelId || !videoModelsRaw.includes(defaultVideoModelId)) {
            setDefaultVideoModelId(videoModelsRaw[0]);
        }
    }, [videoModelsRaw, defaultVideoModelId]);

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

    // 读取 URL 入口参数 (?douyinItemId / ?sourceImageId / ?scriptProjectId)
    useEffect(() => {
        const key = `${douyinItemIdParam}|${sourceImageIdParam}|${scriptProjectIdParam}`;
        if (!key.replace(/\|/g, "") || entryHandledRef.current === key) return;
        entryHandledRef.current = key;
        const notices: string[] = [];

        if (sourceImageIdParam) {
            const imgItem: UploadedMediaItem = {
                resourceId: sourceImageIdParam,
                name: "带入商品图",
                url: resourceFileUrl(sourceImageIdParam),
            };
            setProductImages([imgItem]);
            void attachPaddedPreview(imgItem);
            setSegments((prev) => prev.map((s) => ({ ...s, productResourceId: s.productResourceId || sourceImageIdParam })));
            notices.push("已带入商品参考图");
        }

        if (douyinItemIdParam) {
            setSourceType("douyin");
            setImportTab("link");
            notices.push(`已关联抖音爆款素材（ID: ${douyinItemIdParam.slice(0, 8)}…）`);
            void getDouyinAnalysis(douyinItemIdParam)
                .then((analysis) => {
                    const parsed = parseDouyinAnalysis(analysis);
                    if (parsed.summary) {
                        setPackageText((prev) => prev || parsed.summary);
                    }
                    if (parsed.transcript) {
                        setSegments((prev) => prev.map((seg, idx) => (idx === 0 && !seg.scriptText ? { ...seg, scriptText: parsed.transcript.slice(0, 120) } : seg)));
                    }
                })
                .catch(() => undefined);
        }

        if (scriptProjectIdParam) {
            void fetchEntryScriptProject(scriptProjectIdParam).then((scriptProj) => {
                if (!scriptProj) return;
                if (scriptProj.title) setProjectTitle((prev) => prev || `${scriptProj.title} · 复刻`);
                if (scriptProj.productName) setProductName((prev) => prev || scriptProj.productName || "");
                setEntryBanner((prev) => (prev ? `${prev}；已关联剧本「${scriptProj.title || scriptProjectIdParam.slice(0, 8)}」` : `已关联剧本「${scriptProj.title || scriptProjectIdParam.slice(0, 8)}」`));
            });
        }

        if (notices.length > 0) {
            setEntryBanner(notices.join("；"));
        }
    }, [attachPaddedPreview, douyinItemIdParam, scriptProjectIdParam, sourceImageIdParam]);

    const applyProjectDetail = useCallback(
        (detail: { project: VideoReplicationProject; analyses: VideoReplicationAnalysis[]; runs: VideoReplicationRun[] }) => {
            const p = detail.project;
            setActiveProjectId(p.id);
            setProjectTitle(p.title || "");
            setProductName(p.productName || "");
            setSourceType(p.sourceType === "link" || p.sourceType === "douyin" ? p.sourceType : "upload");
            setSourceUrl(p.sourceUrl || "");
            setLinkInput(p.sourceUrl || "");
            setPackageText(p.packageText || "");
            setPackageVerified(Boolean(p.packageText?.trim()));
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
                setSegments(suggestedToDrafts(suggested, defaultVideoModelId, prodIds[0] || ""));
            } else {
                setSegments(makeDefaultSegments(p.sourceDurationMs || 15_000, p.productName, defaultVideoModelId, prodIds[0] || ""));
            }

            const runList = detail.runs ?? [];
            setRuns(runList);
            if (runList.length > 0) {
                const activeRun = runList.find((r) => r.isActive) ?? runList[0];
                setSelectedRunId(activeRun.id);
                setActiveStep(3);
            } else {
                setSelectedRunId("");
                setRunSegments([]);
                setRunEvents([]);
            }
        },
        [attachPaddedPreview, defaultVideoModelId],
    );

    const openProject = useCallback(
        async (id: string) => {
            try {
                const detail = await getVideoReplicationProject(id);
                applyProjectDetail(detail);
            } catch (error) {
                message.error(error instanceof Error ? error.message : "加载复刻项目失败");
            }
        },
        [applyProjectDetail, message],
    );

    const resetNewProject = () => {
        setActiveProjectId("");
        setProjectTitle("");
        setProductName("");
        setSourceType("upload");
        setSourceUrl("");
        setSourceVideo(null);
        setLinkInput("");
        setVideoError(null);
        setAnalyses([]);
        setProductImages([]);
        setPackageText("");
        setPackageVerified(false);
        setOcrAvailable(true);
        setOcrMessage("");
        setSegments(makeDefaultSegments(15_000, "", defaultVideoModelId));
        setRuns([]);
        setSelectedRunId("");
        setRunSegments([]);
        setRunEvents([]);
        setStreamState("disconnected");
        setActiveStep(0);
    };

    const ensureProjectSaved = useCallback(
        async (override?: { sourceResourceId?: string; durationMs?: number; sizeBytes?: number; productIds?: string[]; sourceType?: "upload" | "link" | "douyin"; sourceUrl?: string; title?: string }) => {
            const title = (override?.title ?? projectTitle).trim() || (productName.trim() ? `${productName.trim()} 复刻` : "爆款视频复刻项目");
            const prodIds = override?.productIds ?? productImages.map((img) => img.resourceId);
            if (activeProjectId) {
                const updated = await updateVideoReplicationProject(activeProjectId, {
                    title,
                    productName: productName.trim() || undefined,
                    productResourceIds: prodIds,
                    packageText: packageText.trim() || undefined,
                });
                void queryClient.invalidateQueries({ queryKey: ["video-replication-projects"] });
                return updated;
            }
            const created = await createVideoReplicationProject({
                title,
                sourceType: override?.sourceType ?? sourceType,
                sourceUrl: (override?.sourceUrl ?? sourceUrl).trim() || undefined,
                douyinItemId: douyinItemIdParam || undefined,
                sourceResourceId: override?.sourceResourceId ?? sourceVideo?.resourceId ?? undefined,
                sourceDurationMs: override?.durationMs ?? sourceVideo?.durationMs ?? 0,
                sourceSizeBytes: override?.sizeBytes ?? sourceVideo?.sizeBytes ?? 0,
                productName: productName.trim() || undefined,
                productResourceIds: prodIds,
                packageText: packageText.trim() || undefined,
                briefJson: scriptProjectIdParam ? JSON.stringify({ scriptProjectId: scriptProjectIdParam }) : undefined,
            });
            setActiveProjectId(created.id);
            setProjectTitle(created.title);
            void queryClient.invalidateQueries({ queryKey: ["video-replication-projects"] });
            return created;
        },
        [activeProjectId, douyinItemIdParam, packageText, productImages, productName, projectTitle, queryClient, scriptProjectIdParam, sourceType, sourceUrl, sourceVideo],
    );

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
        if (durationMs > MAX_VIDEO_DURATION_MS) {
            setVideoError(`参考视频时长不能超过 120 秒（当前 ${formatDurationMs(durationMs)}），请裁剪后再上传`);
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
            setSourceType("upload");
            setSourceUrl("");
            setSourceVideo(item);
            const nextTitle = projectTitle.trim() || file.name.replace(/\.[^.]+$/, "").slice(0, 60);
            if (!projectTitle.trim()) setProjectTitle(nextTitle);
            setSegments(makeDefaultSegments(item.durationMs || 15_000, productName, defaultVideoModelId, productImages[0]?.resourceId));
            await ensureProjectSaved({
                sourceResourceId: item.resourceId,
                durationMs: item.durationMs,
                sizeBytes: item.sizeBytes,
                sourceType: "upload",
                title: nextTitle,
            });
            setUploadProgress(100);
            message.success("参考视频已上传并关联项目");
        } catch (error) {
            setVideoError(error instanceof Error ? error.message : "上传参考视频失败");
        } finally {
            setUploadingVideo(false);
        }
    };

    // Step 1: 粘贴链接解析
    const handleParseLink = async () => {
        const trimmed = linkInput.trim();
        if (!trimmed || readOnly || !chromiumReady) return;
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
            setSourceType("link");
            setSourceUrl(trimmed);
            setSourceVideo(item);
            const nextTitle = projectTitle.trim() || (parsed.title || "外链爆款复刻").slice(0, 60);
            if (!projectTitle.trim()) setProjectTitle(nextTitle);
            setSegments(makeDefaultSegments(item.durationMs || 15_000, productName, defaultVideoModelId, productImages[0]?.resourceId));
            await ensureProjectSaved({
                sourceResourceId: item.resourceId,
                durationMs: item.durationMs,
                sizeBytes: item.sizeBytes,
                sourceType: "link",
                sourceUrl: trimmed,
                title: nextTitle,
            });
            message.success("已成功解析并导入参考视频");
        } catch (error) {
            if (isChromiumUnavailableError(error)) {
                setChromiumReady(false);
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
                            setSegments(suggestedToDrafts(suggested, defaultVideoModelId, productImages[0]?.resourceId || ""));
                            message.success(`拆解完成，已自动生成 ${suggested.length} 段推荐分镜`);
                        }
                    } else if (finished && finished.status === "failed") {
                        message.error(finished.errorMessage || "参考片拆解失败");
                    }
                })
                .catch(() => undefined);
        }, 2500);
        return () => window.clearInterval(timer);
    }, [activeProjectId, defaultVideoModelId, isAnalysisActive, message, productImages]);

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
                    message.success("已识别包装核心文案，请核验后锁定");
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
        [message],
    );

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
            if (uploadedItems[0]) {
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
        if (additions[0] && !packageText.trim()) {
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

    const debouncedSegmentCount = useDebouncedValue(segmentInputs.length, 300);

    // Quote refresh
    const refreshQuote = useCallback(async () => {
        if (!activeProjectId || !defaultVideoModelId || !segmentInputs.length || readOnly) return;
        setQuoteState((prev) => ({ ...prev, loading: true, error: null }));
        try {
            const data = await quoteVideoReplicationRun(activeProjectId, {
                videoModelId: defaultVideoModelId,
                voiceId: voiceId || undefined,
                segments: segmentInputs,
            });
            setQuoteState({ loading: false, data, error: null });
        } catch (error) {
            setQuoteState({ loading: false, data: null, error: error instanceof Error ? error.message : "报价获取失败" });
        }
    }, [activeProjectId, defaultVideoModelId, readOnly, segmentInputs, voiceId]);

    useEffect(() => {
        if (activeStep === 3 && activeProjectId && defaultVideoModelId && debouncedSegmentCount > 0 && !readOnly) {
            void refreshQuote();
        }
    }, [activeStep, activeProjectId, debouncedSegmentCount, defaultVideoModelId, readOnly, refreshQuote]);

    // Load selected run detail
    const loadRunDetail = useCallback(async (runId: string) => {
        if (!runId) return;
        try {
            const detail = await getVideoReplicationRun(runId);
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
        lastEventCursorRef.current = 0;
        setRunEvents([]);
        void loadRunDetail(selectedRunId);

        const unsubscribe = subscribeVideoReplicationRunEvents(selectedRunId, {
            after: 0,
            follow: false,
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
    }, [loadRunDetail, selectedRunId]);

    const selectedRun = useMemo(() => runs.find((r) => r.id === selectedRunId) ?? null, [runs, selectedRunId]);

    const handleLaunchRun = async () => {
        if (readOnly) return;
        if (!defaultVideoModelId) {
            message.warning("请先选择视频生成模型");
            return;
        }
        setLaunchingRun(true);
        try {
            const proj = await ensureProjectSaved();
            const detail = await createVideoReplicationRun(proj.id, {
                idempotencyKey: `vr-${nanoid(16)}`,
                videoModelId: defaultVideoModelId,
                voiceId: voiceId || undefined,
                segments: segmentInputs,
            });
            setRuns((prev) => [detail.run, ...prev.filter((r) => r.id !== detail.run.id)]);
            setSelectedRunId(detail.run.id);
            setRunSegments(detail.segments ?? []);
            if (detail.quote) setQuoteState({ loading: false, data: detail.quote, error: null });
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

    const handleMergeRun = async (layout: "side_by_side" | "top_bottom") => {
        if (!selectedRunId || readOnly) return;
        setMergingRun(true);
        try {
            const detail = await mergeVideoReplicationRun(selectedRunId, {
                layout,
                leftLabel: "原片",
                rightLabel: "复刻",
            });
            setRuns((prev) => prev.map((r) => (r.id === detail.run.id ? detail.run : r)));
            setRunSegments(detail.segments ?? []);
            message.success("已完成成片与并排对比视频合成");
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
            await regenerateVideoReplicationSegment(selectedRunId, segIdx, {
                prompt: prompt.trim() || undefined,
                scriptText: scriptText.trim() || undefined,
                videoModelId: defaultVideoModelId || undefined,
                padProductImage: true,
            });
            await loadRunDetail(selectedRunId);
            message.success(`分段 ${segIdx + 1} 已创建新版本并提交重绘`);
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
                                    <span className="sv-muted-inline">支持 MP4 / MOV，单文件 ≤ 500MB 且时长 ≤ 120 秒</span>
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
                                            <span className="sv-muted-inline">自动校验大小 ≤ 500MB、时长 ≤ 120 秒</span>
                                        </button>
                                        {uploadingVideo ? <Progress percent={uploadProgress} showInfo={false} style={{ marginTop: 8 }} /> : null}
                                    </div>
                                ) : (
                                    <div className="sv-field">
                                        {!chromiumReady ? (
                                            <div className="sv-banner" role="status">
                                                <AlertCircle className="sv-banner-icon size-4" />
                                                <span>{chromiumHint || "当前服务器未就绪无头浏览器（Chromium），外链解析已灰显，请改用「本地上传」。"}</span>
                                            </div>
                                        ) : null}
                                        <div className="sv-link-row">
                                            <Input placeholder="粘贴抖音 / 小红书 / 直链 MP4 地址" value={linkInput} disabled={readOnly || !chromiumReady || parsingLink} onChange={(e) => setLinkInput(e.target.value)} />
                                            <Button type="primary" loading={parsingLink} disabled={readOnly || !chromiumReady || !linkInput.trim()} onClick={() => void handleParseLink()}>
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
                                            <span className="sv-pill" data-tone="ok">
                                                <CheckCircle2 className="size-3" />
                                                已导入参考片（来源：{sourceType === "upload" ? "本地上传" : sourceType === "douyin" ? "抖音爆款" : "外链解析"}）
                                            </span>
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
                                                    <Button size="small" loading={ocrRunning} disabled={readOnly || ocrRunning || !activeProjectId} onClick={() => activeProjectId && void runPackageOCR(activeProjectId, img.resourceId)}>
                                                        识别文字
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
                                            {!ocrAvailable ? (
                                                <span className="sv-pill" data-tone="warn">
                                                    OCR 暂不可用 · 可跳过手填
                                                </span>
                                            ) : null}
                                            <Button size="small" type={packageVerified ? "default" : "primary"} disabled={readOnly} onClick={() => setPackageVerified((v) => !v)}>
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
                                        onChange={(e) => setPackageText(e.target.value)}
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
                                    <span className="sv-muted-inline">支持 1~15 段分镜独立设置景别、提示词、口播、参考图与 3:1 无损补白</span>
                                </div>

                                <SegmentEditor
                                    segments={segments}
                                    productImages={productImages}
                                    videoModels={videoModelOptions}
                                    voices={voices}
                                    defaultVideoModelId={defaultVideoModelId}
                                    voiceId={voiceId}
                                    disabled={readOnly}
                                    onChangeDefaultModel={setDefaultVideoModelId}
                                    onChangeVoiceId={setVoiceId}
                                    onOpenVoiceClone={() => setVoiceModalOpen(true)}
                                    onDeleteVoice={(id) => void handleDeleteVoice(id)}
                                    onChangeSegments={setSegments}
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
                                    launching={launchingRun}
                                    canceling={cancelingRun}
                                    merging={mergingRun}
                                    regeneratingSegIdx={regeneratingSegIdx}
                                    activatingSegIdx={activatingSegIdx}
                                    readOnly={readOnly}
                                    canLaunch={Boolean(defaultVideoModelId && segmentInputs.length > 0)}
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
