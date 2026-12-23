import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button } from "antd";
import { ArrowLeft, ArrowRight, History, Layers, Lock, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { AppDrawer } from "@/components/ui/product/app-drawer";
import { EmptyState } from "@/components/ui/product/empty-state";
import type { EcommerceDraft, EcommerceProject } from "@/services/api/ecommerce";
import { getModelCatalog } from "@/services/api/logical-models";
import { getResource, getResourceAccess, resourceFileUrl, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import {
    exportShopDetailLongImage,
    generateShopDetailProject,
    getShopDetailExecutions,
    getShopDetailProject,
    listShopDetailProjects,
    planShopDetail,
    quoteShopCommerce,
    regenerateShopDetailPage,
    researchShopDetail,
    saveShopDetailProjectPlan,
    type ShopDetailLongImageFormat,
    type ShopDetailLongImageWidth,
    type ShopDetailResearchResult,
    type ShopQuoteResult,
} from "@/services/api/shop-detail";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useUserStore } from "@/stores/use-user-store";

import {
    createBlankScreenItem,
    DETAIL_MAX_PRODUCT_IMAGES,
    DETAIL_MAX_SCREENS,
    DETAIL_MIN_SCREENS,
    DETAIL_STEP_META,
    extractModelOptions,
    isInFlightExecutionStatus,
    mergeExecutionsIntoScreens,
    parseDetailProjectDraft,
    parseDetailProjectPlan,
    planImageToScreenItem,
    reconcileExecutionsFetch,
    resolveShopDetailPreset,
    screenItemToPlanImage,
    triggerBlobDownload,
    type DetailScreenItem,
    type DetailStep,
    type DetailUploadedImage,
    type ExecutionsFetchOutcome,
} from "./detail-types";
import { exportDetailImagesAsZip, exportDetailScreensAsPsdZip, PSD_ZIP_FILENAME } from "./psd-exporter";
import { StepExport } from "./step-export";
import { StepGenerate } from "./step-generate";
import { StepOutline } from "./step-outline";
import { StepResearch } from "./step-research";
import "./shop-detail.css";

function parseModelSelection(value: string): { logicalModelId?: string; channelModelId?: string } {
    if (value.startsWith("logical:")) return { logicalModelId: value.slice("logical:".length) };
    if (value.startsWith("channel:")) return { channelModelId: value.slice("channel:".length) };
    return {};
}

function readImageDimensions(file: File): Promise<{ width?: number; height?: number }> {
    return new Promise((resolve) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            const dims = { width: img.naturalWidth || undefined, height: img.naturalHeight || undefined };
            URL.revokeObjectURL(url);
            resolve(dims);
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve({});
        };
        img.src = url;
    });
}

function buildDraftFromState(params: {
    productName: string;
    category: string;
    platform: string;
    language: string;
    sellingPoints: string;
    style: string;
    instruction: string;
    pageCount: number;
    ratio: string;
    resolution: string;
    modelValue: string;
    productImages: DetailUploadedImage[];
    referenceImage: DetailUploadedImage | null;
}): EcommerceDraft {
    const modelSel = parseModelSelection(params.modelValue);
    return {
        productName: params.productName.trim() || "未命名商品详情页",
        category: params.category.trim(),
        brand: "",
        description: params.sellingPoints.trim(),
        claims: params.sellingPoints.trim(),
        materials: "",
        colors: "",
        specifications: "",
        packaging: "",
        dimensions: "",
        audience: "",
        scene: "",
        pricePosition: "",
        lockedDetails: "",
        platform: params.platform,
        region: "",
        imageType: "detail",
        count: params.pageCount,
        language: params.language,
        noText: false,
        agentModel: "",
        imageModel: modelSel.logicalModelId || modelSel.channelModelId || "",
        ratio: params.ratio,
        resolution: params.resolution,
        style: params.style.trim(),
        stylePrompt: "",
        fidelity: "standard",
        instruction: params.instruction.trim(),
        skillIds: [],
        modelEnabled: false,
        references: params.productImages.map((img) => ({
            resourceId: img.resourceId,
            role: "primary" as const,
            name: img.name,
            width: img.width,
            height: img.height,
        })),
        layoutReferences: params.referenceImage ? [{ resourceId: params.referenceImage.resourceId, role: "competitor" as const, name: params.referenceImage.name, width: params.referenceImage.width, height: params.referenceImage.height }] : [],
        skus: [],
        referenceMode: "detail",
    };
}

export default function ShopDetailPage() {
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const [searchParams] = useSearchParams();
    const userId = useUserStore((state) => state.user?.id || "");
    const brandName = useAppearanceStore((state) => state.appearance.brandName)?.trim() || "Caelum AI";
    const ecommerceEnabled = useUserStore((state) => state.features.ecommerceEnabled);
    const readOnly = !ecommerceEnabled;

    const [step, setStep] = useState<DetailStep>(1);
    const [project, setProject] = useState<EcommerceProject | null>(null);
    const [historyOpen, setHistoryOpen] = useState(false);

    // Step 1 state
    const [productName, setProductName] = useState("");
    const [category, setCategory] = useState("");
    const [platform, setPlatform] = useState("taobao");
    const [language, setLanguage] = useState("zh-CN");
    const [sellingPoints, setSellingPoints] = useState("");
    const [style, setStyle] = useState("");
    const [instruction, setInstruction] = useState("");
    const [pageCount, setPageCount] = useState(8);
    const [ratio, setRatio] = useState("3:4");
    const [resolution, setResolution] = useState("1k");
    const [modelValue, setModelValue] = useState("");
    const [productImages, setProductImages] = useState<DetailUploadedImage[]>([]);
    const [referenceImage, setReferenceImage] = useState<DetailUploadedImage | null>(null);
    const [uploadingProduct, setUploadingProduct] = useState(false);
    const [uploadingReference, setUploadingReference] = useState(false);
    const [researching, setResearching] = useState(false);
    const [researchResult, setResearchResult] = useState<ShopDetailResearchResult | null>(null);
    const [planning, setPlanning] = useState(false);

    // Step 2 state
    const [screens, setScreens] = useState<DetailScreenItem[]>([]);
    const [outlineDirty, setOutlineDirty] = useState(false);
    const [savingOutline, setSavingOutline] = useState(false);

    // Step 3 state
    const [totalQuote, setTotalQuote] = useState<ShopQuoteResult | null>(null);
    const [totalQuoteLoading, setTotalQuoteLoading] = useState(false);
    const [singleQuote, setSingleQuote] = useState<ShopQuoteResult | null>(null);
    const [singleQuoteLoading, setSingleQuoteLoading] = useState(false);
    const [generatingAll, setGeneratingAll] = useState(false);
    const [regeneratingPageId, setRegeneratingPageId] = useState<string | null>(null);
    const [pollingActive, setPollingActive] = useState(false);
    const [hasPendingExecutions, setHasPendingExecutions] = useState(false);
    const [executionsSyncError, setExecutionsSyncError] = useState<string | null>(null);
    const [pollTick, setPollTick] = useState(0);
    const [sourceImageNotice, setSourceImageNotice] = useState<string | null>(null);
    const [presetNotice, setPresetNotice] = useState<string | null>(null);

    // Step 4 state
    const [longImageWidth, setLongImageWidth] = useState<ShopDetailLongImageWidth>(750);
    const [longImageFormat, setLongImageFormat] = useState<ShopDetailLongImageFormat>("png");
    const [exportingLong, setExportingLong] = useState(false);
    const [exportingZip, setExportingZip] = useState(false);
    const [zipProgress, setZipProgress] = useState(0);
    const [exportingPsd, setExportingPsd] = useState(false);
    const [psdProgress, setPsdProgress] = useState(0);
    const [psdProgressLabel, setPsdProgressLabel] = useState("");

    const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const screensRef = useRef<DetailScreenItem[]>([]);
    screensRef.current = screens;
    const activeProjectIdRef = useRef<string>("");
    activeProjectIdRef.current = project?.id || "";
    const appliedPresetRef = useRef<string>("");
    const handledSourceImagesRef = useRef<Set<string>>(new Set());
    const hasDraftContentRef = useRef(false);
    hasDraftContentRef.current = Boolean(project || productName.trim() || sellingPoints.trim() || style.trim() || instruction.trim() || productImages.length > 0 || screens.length > 0);

    const catalogQuery = useQuery({
        queryKey: ["shop-detail-model-catalog", userId],
        queryFn: () => getModelCatalog(),
        staleTime: 60_000,
    });

    const historyQuery = useQuery({
        queryKey: ["shop-detail-projects", userId],
        queryFn: () => listShopDetailProjects(),
        enabled: historyOpen,
        staleTime: 10_000,
    });

    const modelOptions = useMemo(() => extractModelOptions(catalogQuery.data), [catalogQuery.data]);

    useEffect(() => {
        if (!modelValue && modelOptions.length > 0) {
            setModelValue(modelOptions[0].value);
        }
    }, [modelValue, modelOptions]);

    const resolveResourcePreview = useCallback(async (resourceId: string): Promise<{ url: string; width?: number; height?: number }> => {
        try {
            const access = await getResourceAccess(resourceStorageKey(resourceId), "display", "original");
            return { url: access.url, width: access.originalWidth, height: access.originalHeight };
        } catch {
            return { url: resourceFileUrl(resourceId) };
        }
    }, []);

    const hydrateScreensPreviews = useCallback(
        async (items: DetailScreenItem[], expectedProjectId?: string) => {
            const resolved = await Promise.all(
                items.map(async (screen) => {
                    const resId = screen.resourceId || screen.execution?.resourceId;
                    if (!resId || screen.previewUrl) return screen;
                    const info = await resolveResourcePreview(resId);
                    return {
                        ...screen,
                        resourceId: resId,
                        previewUrl: info.url,
                        pixelWidth: info.width ?? screen.pixelWidth,
                        pixelHeight: info.height ?? screen.pixelHeight,
                    };
                }),
            );
            if (expectedProjectId && activeProjectIdRef.current !== expectedProjectId) return;
            setScreens(resolved);
        },
        [resolveResourcePreview],
    );

    // 消费首页样片 ?preset= 参数（不覆盖已有项目或草稿内容）
    const presetParam = (searchParams.get("preset") || "").trim();
    useEffect(() => {
        if (!presetParam || appliedPresetRef.current === presetParam) return;
        appliedPresetRef.current = presetParam;
        if (hasDraftContentRef.current) {
            return;
        }
        const preset = resolveShopDetailPreset(presetParam);
        if (!preset) {
            setPresetNotice("未识别的样片预设参数，已为你回退为默认详情页方案。");
            message.info("未识别的样片预设，已使用默认详情页方案");
            return;
        }
        setCategory(preset.category);
        setStyle(preset.style);
        setInstruction(preset.instruction);
        setRatio(preset.ratio);
        setResolution(preset.resolution);
        setPresetNotice(`已应用样片预设「${preset.label}」，上传商品图并填写名称即可开始策划。`);
    }, [presetParam, message]);

    // 消费 ?sourceImageId= 参数：验证当前用户可访问该资源后自动填入主商品图
    const sourceImageIdParam = (searchParams.get("sourceImageId") || "").trim();
    useEffect(() => {
        if (!sourceImageIdParam) return;
        if (handledSourceImagesRef.current.has(sourceImageIdParam)) return;
        handledSourceImagesRef.current.add(sourceImageIdParam);
        if (readOnly) {
            setSourceImageNotice("当前处于只读模式，未自动填入商品主图。");
            return;
        }

        let cancelled = false;
        void (async () => {
            try {
                const resource = await getResource(sourceImageIdParam);
                if (cancelled) return;
                if (resource.kind && resource.kind !== "image") {
                    const notice = "传入的素材不是图片资源，请手动上传商品主图。";
                    setSourceImageNotice(notice);
                    message.warning(notice);
                    return;
                }
                const info = await resolveResourcePreview(resource.id);
                if (cancelled) return;
                let added = false;
                let reachedLimit = false;
                setProductImages((prev) => {
                    if (prev.some((item) => item.resourceId === resource.id)) return prev;
                    if (prev.length >= DETAIL_MAX_PRODUCT_IMAGES) {
                        reachedLimit = true;
                        return prev;
                    }
                    added = true;
                    return [
                        ...prev,
                        {
                            resourceId: resource.id,
                            name: "导入商品主图",
                            previewUrl: info.url,
                            width: info.width ?? resource.width,
                            height: info.height ?? resource.height,
                        },
                    ];
                });
                if (reachedLimit) {
                    const notice = `商品图已达到 ${DETAIL_MAX_PRODUCT_IMAGES} 张上限，请移除后再导入。`;
                    setSourceImageNotice(notice);
                    message.warning(notice);
                } else if (added) {
                    setSourceImageNotice(null);
                    message.success("已自动填入商品主图");
                }
            } catch (error) {
                if (cancelled) return;
                const detail = error instanceof Error && error.message ? error.message : "资源不存在或无权访问";
                const notice = `无法自动导入商品主图（${detail}），请重新从资产库选择或手动上传。`;
                setSourceImageNotice(notice);
                message.warning(notice);
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [sourceImageIdParam, readOnly, resolveResourcePreview, message]);

    const handleResetProject = () => {
        if (pollTimerRef.current) {
            clearTimeout(pollTimerRef.current);
            pollTimerRef.current = null;
        }
        activeProjectIdRef.current = "";
        setProject(null);
        setProductName("");
        setCategory("");
        setSellingPoints("");
        setStyle("");
        setInstruction("");
        setProductImages([]);
        setReferenceImage(null);
        setResearchResult(null);
        setScreens([]);
        setOutlineDirty(false);
        setTotalQuote(null);
        setSingleQuote(null);
        setHasPendingExecutions(false);
        setExecutionsSyncError(null);
        setPollTick(0);
        setSourceImageNotice(null);
        setPresetNotice(null);
        setStep(1);
    };

    const handleOpenHistoryProject = async (projectId: string) => {
        try {
            const [loaded, execOutcome] = await Promise.all([
                getShopDetailProject(projectId),
                getShopDetailExecutions(projectId).then(
                    (res): ExecutionsFetchOutcome => ({ ok: true, executions: res.executions || [] }),
                    (error): ExecutionsFetchOutcome => ({ ok: false, error }),
                ),
            ]);
            if (pollTimerRef.current) {
                clearTimeout(pollTimerRef.current);
                pollTimerRef.current = null;
            }
            setProject(loaded);
            activeProjectIdRef.current = loaded.id;
            const draft = parseDetailProjectDraft(loaded);
            if (draft) {
                setProductName(draft.productName || loaded.name || "");
                setCategory(draft.category || "");
                setPlatform(draft.platform || "taobao");
                setLanguage(draft.language || "zh-CN");
                setSellingPoints(draft.sellingPoints || "");
                setStyle(draft.style || "");
                setInstruction(draft.instruction || "");
                setPageCount(draft.pageCount || 8);
                setRatio(draft.ratio || "3:4");
                setResolution(draft.resolution || "1k");
                setResearchResult(draft.researchContext ?? null);
                if (draft.logicalModelId) setModelValue(`logical:${draft.logicalModelId}`);
                else if (draft.channelModelId) setModelValue(`channel:${draft.channelModelId}`);

                if (draft.resourceIds?.length) {
                    const imgs = await Promise.all(
                        draft.resourceIds.map(async (id, idx) => {
                            const info = await resolveResourcePreview(id);
                            return { resourceId: id, name: `商品图 ${idx + 1}`, previewUrl: info.url, width: info.width, height: info.height };
                        }),
                    );
                    setProductImages(imgs);
                } else {
                    setProductImages([]);
                }

                if (draft.referenceResourceId) {
                    const refInfo = await resolveResourcePreview(draft.referenceResourceId);
                    setReferenceImage({ resourceId: draft.referenceResourceId, name: "参考竞品长图", previewUrl: refInfo.url, width: refInfo.width, height: refInfo.height });
                } else {
                    setReferenceImage(null);
                }
            }
            const plan = parseDetailProjectPlan(loaded);
            const baseScreens = (plan?.images || []).map(planImageToScreenItem);
            const merged = reconcileExecutionsFetch(baseScreens, execOutcome);
            setScreens(merged.screens);
            setHasPendingExecutions(merged.hasPendingExecutions);
            setExecutionsSyncError(merged.executionsSyncError);
            setPollTick(0);
            setOutlineDirty(false);
            setPresetNotice(null);
            await hydrateScreensPreviews(merged.screens, loaded.id);
            setHistoryOpen(false);
            const hasInFlight = merged.hasInFlight || merged.screens.some((s) => isInFlightExecutionStatus(s.execution?.status));
            setStep(hasInFlight ? 3 : merged.screens.some((s) => Boolean(s.resourceId)) ? 4 : merged.screens.length > 0 ? 2 : 1);
            if (merged.executionsSyncError) {
                message.warning(`已打开项目「${loaded.name}」，但暂未同步任务状态，系统将自动重试`);
            } else {
                message.success(`已打开项目「${loaded.name}」`);
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "加载历史项目失败");
        }
    };

    // Upload handlers
    const handleUploadProductImages = async (files: FileList) => {
        const remaining = DETAIL_MAX_PRODUCT_IMAGES - productImages.length;
        if (remaining <= 0) {
            message.warning(`最多支持上传 ${DETAIL_MAX_PRODUCT_IMAGES} 张商品图`);
            return;
        }
        const selected = Array.from(files).slice(0, remaining);
        setUploadingProduct(true);
        try {
            const uploaded: DetailUploadedImage[] = [];
            for (const file of selected) {
                const dims = await readImageDimensions(file);
                const res = await uploadResourceFile(file, "image", { fileName: file.name, width: dims.width, height: dims.height });
                const preview = await resolveResourcePreview(res.id);
                uploaded.push({
                    resourceId: res.id,
                    name: file.name,
                    previewUrl: preview.url,
                    width: res.width ?? dims.width,
                    height: res.height ?? dims.height,
                });
            }
            setProductImages((prev) => [...prev, ...uploaded].slice(0, DETAIL_MAX_PRODUCT_IMAGES));
            message.success(`已上传 ${uploaded.length} 张商品图`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "上传商品图失败");
        } finally {
            setUploadingProduct(false);
        }
    };

    const handleUploadReferenceImage = async (file: File) => {
        setUploadingReference(true);
        try {
            const dims = await readImageDimensions(file);
            const res = await uploadResourceFile(file, "image", { fileName: file.name, width: dims.width, height: dims.height });
            const preview = await resolveResourcePreview(res.id);
            setReferenceImage({
                resourceId: res.id,
                name: file.name,
                previewUrl: preview.url,
                width: res.width ?? dims.width,
                height: res.height ?? dims.height,
            });
            message.success("参考竞品长图上传成功");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "上传参考长图失败");
        } finally {
            setUploadingReference(false);
        }
    };

    // Step 1: AI web research
    const handleRunResearch = async () => {
        if (!productName.trim()) {
            message.warning("请先填写商品名称");
            return;
        }
        setResearching(true);
        try {
            const res = await researchShopDetail({
                projectId: project?.id,
                productName: productName.trim(),
                sellingPoints: sellingPoints.trim(),
                category: category.trim(),
                platform,
                language,
                resourceIds: productImages.map((img) => img.resourceId),
            });
            setResearchResult(res);
            if (res.searchUsed) {
                message.success("已完成联网卖点调研");
            } else {
                message.info("未启用联网搜索，已基于商品资料与知识库策划");
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "卖点调研失败，请稍后重试");
        } finally {
            setResearching(false);
        }
    };

    // Step 1 -> Step 2: Generate 5..15 screen plan
    const handleGeneratePlan = async () => {
        if (!productName.trim()) {
            message.warning("请先填写商品名称");
            return;
        }
        if (productImages.length === 0) {
            message.warning("请至少上传 1 张商品图");
            return;
        }
        setPlanning(true);
        try {
            const modelSel = parseModelSelection(modelValue);
            const result = await planShopDetail({
                projectId: project?.id,
                productName: productName.trim(),
                sellingPoints: sellingPoints.trim(),
                category: category.trim(),
                platform,
                language,
                pageCount,
                researchContext: researchResult ?? undefined,
                referenceResourceId: referenceImage?.resourceId || undefined,
                resourceIds: productImages.map((img) => img.resourceId),
                logicalModelId: modelSel.logicalModelId,
                channelModelId: modelSel.channelModelId,
                ratio,
                resolution,
                style: style.trim(),
                instruction: instruction.trim(),
            });
            setProject(result.project);
            setScreens((result.pages || []).map(planImageToScreenItem));
            setOutlineDirty(false);
            setStep(2);
            void queryClient.invalidateQueries({ queryKey: ["shop-detail-projects", userId] });
            message.success(`已生成 ${result.pages.length} 屏详情页大纲`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "生成分屏大纲失败");
        } finally {
            setPlanning(false);
        }
    };

    // Step 2: Outline editing
    const handleUpdateScreen = (id: string, patch: Partial<DetailScreenItem>) => {
        setScreens((prev) => prev.map((screen) => (screen.id === id ? { ...screen, ...patch } : screen)));
        setOutlineDirty(true);
    };

    const handleAddScreen = () => {
        if (screens.length >= DETAIL_MAX_SCREENS) return;
        const nextItem = createBlankScreenItem(productName, platform, language, ratio, resolution, screens.length + 1);
        setScreens((prev) => [...prev, nextItem]);
        setPageCount((prev) => Math.min(DETAIL_MAX_SCREENS, prev + 1));
        setOutlineDirty(true);
    };

    const handleRemoveScreen = (id: string) => {
        if (screens.length <= DETAIL_MIN_SCREENS) return;
        setScreens((prev) => prev.filter((screen) => screen.id !== id));
        setPageCount((prev) => Math.max(DETAIL_MIN_SCREENS, prev - 1));
        setOutlineDirty(true);
    };

    const handleMoveScreen = (fromIndex: number, toIndex: number) => {
        setScreens((prev) => {
            if (fromIndex < 0 || toIndex < 0 || fromIndex >= prev.length || toIndex >= prev.length || fromIndex === toIndex) return prev;
            const next = [...prev];
            const [moved] = next.splice(fromIndex, 1);
            next.splice(toIndex, 0, moved);
            return next;
        });
        setOutlineDirty(true);
    };

    const handleSaveOutline = async (): Promise<boolean> => {
        if (!project) return false;
        setSavingOutline(true);
        try {
            const existingPlan = parseDetailProjectPlan(project);
            const nextDraft = buildDraftFromState({
                productName,
                category,
                platform,
                language,
                sellingPoints,
                style,
                instruction,
                pageCount: screens.length,
                ratio,
                resolution,
                modelValue,
                productImages,
                referenceImage,
            });
            const updated = await saveShopDetailProjectPlan(project, nextDraft, {
                productSummary: existingPlan?.productSummary || productName || project.name,
                confirmedFacts: existingPlan?.confirmedFacts || [],
                uncertainFacts: existingPlan?.uncertainFacts || [],
                visualStrategy: existingPlan?.visualStrategy || style || "真实棚拍质感与清晰信息层级",
                qualityChecks: existingPlan?.qualityChecks || [],
                images: screens.map(screenItemToPlanImage),
            });
            setProject(updated);
            setOutlineDirty(false);
            message.success("分屏大纲已保存");
            return true;
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存大纲失败");
            return false;
        } finally {
            setSavingOutline(false);
        }
    };

    // Step 3: Live quotes
    const refreshQuotes = useCallback(async () => {
        if (!screens.length) return;
        const modelSel = parseModelSelection(modelValue);
        setTotalQuoteLoading(true);
        setSingleQuoteLoading(true);
        try {
            const [batchQuote, oneQuote] = await Promise.all([
                quoteShopCommerce({
                    capability: "image",
                    logicalModelId: modelSel.logicalModelId,
                    channelModelId: modelSel.channelModelId,
                    scene: "shop_detail_generate",
                    units: screens.length,
                    params: { ratio, resolution },
                }),
                quoteShopCommerce({
                    capability: "image",
                    logicalModelId: modelSel.logicalModelId,
                    channelModelId: modelSel.channelModelId,
                    scene: "shop_detail_regenerate",
                    units: 1,
                    params: { ratio, resolution },
                }),
            ]);
            setTotalQuote(batchQuote);
            setSingleQuote(oneQuote);
        } catch {
            // 报价接口失败时保持 UI 可读，由用户可重试
        } finally {
            setTotalQuoteLoading(false);
            setSingleQuoteLoading(false);
        }
    }, [modelValue, ratio, resolution, screens.length]);

    useEffect(() => {
        if (step === 3 && screens.length > 0 && !readOnly) {
            void refreshQuotes();
        }
    }, [step, screens.length, modelValue, ratio, resolution, readOnly, refreshQuotes]);

    // Step 3: Project-level execution polling (starts even before taskId is assigned)
    const pollActiveTasks = useCallback(async () => {
        const targetProjectId = activeProjectIdRef.current;
        if (!targetProjectId) return;
        if (pollTimerRef.current) {
            clearTimeout(pollTimerRef.current);
            pollTimerRef.current = null;
        }

        setPollingActive(true);
        try {
            const res = await getShopDetailExecutions(targetProjectId);
            if (activeProjectIdRef.current !== targetProjectId) return;
            const reconciled = reconcileExecutionsFetch(screensRef.current, { ok: true, executions: res.executions || [] });
            setHasPendingExecutions(reconciled.hasPendingExecutions);
            setExecutionsSyncError(reconciled.executionsSyncError);
            if (reconciled.changed) {
                setScreens(reconciled.screens);
            }
            if (reconciled.needsPreviewHydration) {
                await hydrateScreensPreviews(reconciled.screens, targetProjectId);
            }
        } catch (error) {
            if (activeProjectIdRef.current !== targetProjectId) return;
            const reconciled = reconcileExecutionsFetch(screensRef.current, { ok: false, error });
            setHasPendingExecutions(reconciled.hasPendingExecutions);
            setExecutionsSyncError(reconciled.executionsSyncError);
        } finally {
            if (activeProjectIdRef.current === targetProjectId) {
                setPollingActive(false);
                setPollTick((tick) => tick + 1);
            }
        }
    }, [hydrateScreensPreviews]);

    const hasInFlightTasks = useMemo(() => Boolean(project?.id) && (hasPendingExecutions || screens.some((screen) => isInFlightExecutionStatus(screen.execution?.status))), [project?.id, hasPendingExecutions, screens]);

    useEffect(() => {
        if (!hasInFlightTasks) {
            if (pollTimerRef.current) {
                clearTimeout(pollTimerRef.current);
                pollTimerRef.current = null;
            }
            return;
        }
        pollTimerRef.current = setTimeout(() => {
            void pollActiveTasks();
        }, 2500);
        return () => {
            if (pollTimerRef.current) {
                clearTimeout(pollTimerRef.current);
                pollTimerRef.current = null;
            }
        };
    }, [hasInFlightTasks, project?.id, pollTick, pollActiveTasks]);

    const handleGoToStep3 = async () => {
        if (outlineDirty && project && !readOnly) {
            const ok = await handleSaveOutline();
            if (!ok) return;
        }
        setStep(3);
    };

    const handleGenerateAll = async () => {
        if (!project) return;
        if (outlineDirty) {
            const ok = await handleSaveOutline();
            if (!ok) return;
        }
        setGeneratingAll(true);
        try {
            const modelSel = parseModelSelection(modelValue);
            const result = await generateShopDetailProject(project.id, {
                logicalModelId: modelSel.logicalModelId,
                channelModelId: modelSel.channelModelId,
                ratio,
                resolution,
            });
            const merged = mergeExecutionsIntoScreens(screensRef.current, result.executions);
            setScreens(merged.screens);
            setHasPendingExecutions(merged.hasInFlight || result.executions.length > 0);
            message.success(`已提交 ${result.executions.length} 屏生成任务，正在排队调度`);
            void refreshQuotes();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "提交整页生成失败");
        } finally {
            setGeneratingAll(false);
        }
    };

    const handleRegenerateScreen = async (pageId: string, payload: { prompt: string; copy: string; keepLayout: boolean }) => {
        setRegeneratingPageId(pageId);
        try {
            const modelSel = parseModelSelection(modelValue);
            const result = await regenerateShopDetailPage(pageId, {
                projectId: project?.id,
                prompt: payload.prompt,
                copy: payload.copy,
                keepLayout: payload.keepLayout,
                logicalModelId: modelSel.logicalModelId,
                channelModelId: modelSel.channelModelId,
                ratio,
                resolution,
            });
            setScreens((prev) =>
                prev.map((screen) =>
                    screen.id === pageId
                        ? {
                              ...screen,
                              prompt: result.page.prompt,
                              copy: result.page.copy,
                              execution: result.execution,
                              taskId: result.execution.taskId || screen.taskId,
                              errorMessage: undefined,
                          }
                        : screen,
                ),
            );
            setHasPendingExecutions(true);
            message.success("已提交单屏重绘任务（仅按 1 屏计费）");
            void refreshQuotes();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "提交单屏重绘失败");
        } finally {
            setRegeneratingPageId(null);
        }
    };

    // Step 4: 3 export formats
    const readyExportScreens = useMemo(() => screens.map((screen, idx) => ({ screen, index: idx + 1, resourceId: screen.resourceId || screen.execution?.resourceId })).filter((item) => Boolean(item.screen.previewUrl || item.resourceId)), [screens]);

    const handleExportLongImage = async () => {
        const resourceIds = readyExportScreens.map((item) => item.resourceId).filter((id): id is string => Boolean(id));
        if (resourceIds.length === 0) {
            message.warning("没有可供服务端拼接的已就绪图片资源");
            return;
        }
        setExportingLong(true);
        try {
            const result = await exportShopDetailLongImage({
                resourceIds: resourceIds.slice(0, DETAIL_MAX_SCREENS),
                width: longImageWidth,
                format: longImageFormat,
            });
            triggerBlobDownload(result.blob, result.filename);
            message.success(`无缝长图已导出（${result.width}×${result.height}）`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "导出无缝长图失败");
        } finally {
            setExportingLong(false);
        }
    };

    const handleExportScreenZip = async () => {
        if (readyExportScreens.length === 0) return;
        setExportingZip(true);
        setZipProgress(0);
        try {
            const items = await Promise.all(
                readyExportScreens.map(async (item) => ({
                    index: item.index,
                    title: item.screen.title,
                    imageUrl: item.screen.previewUrl || (await resolveResourcePreview(item.resourceId!)).url,
                })),
            );
            const blob = await exportDetailImagesAsZip(items, {
                onProgress: (cur, total) => setZipProgress(Math.round((cur / total) * 100)),
            });
            triggerBlobDownload(blob, "detail-screens.zip");
            message.success("分屏 ZIP 包已开始下载");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "导出分屏 ZIP 失败");
        } finally {
            setExportingZip(false);
        }
    };

    const handleExportPsdZip = async (mergedPreview: boolean) => {
        if (readyExportScreens.length === 0) return;
        setExportingPsd(true);
        setPsdProgress(0);
        setPsdProgressLabel("正在准备分屏 PSD...");
        try {
            const psdInputs = await Promise.all(
                readyExportScreens.map(async (item) => {
                    const fallback = item.resourceId ? await resolveResourcePreview(item.resourceId) : { url: "" };
                    return {
                        index: item.index,
                        title: item.screen.title,
                        headline: item.screen.needText ? item.screen.copy || item.screen.title : undefined,
                        imageUrl: item.screen.previewUrl || fallback.url,
                        width: item.screen.pixelWidth || fallback.width || 1200,
                        height: item.screen.pixelHeight || fallback.height || 1600,
                    };
                }),
            );
            const blob = await exportDetailScreensAsPsdZip(psdInputs, {
                mergedPreview,
                onProgress: (cur, total, filename) => {
                    setPsdProgress(Math.round((cur / total) * 100));
                    setPsdProgressLabel(`正在封装 ${filename} (${cur}/${total})`);
                },
            });
            triggerBlobDownload(blob, PSD_ZIP_FILENAME);
            message.success(`分层 PSD 包 ${PSD_ZIP_FILENAME} 已开始下载`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "导出分层 PSD 失败");
        } finally {
            setExportingPsd(false);
            setPsdProgressLabel("");
        }
    };

    return (
        <WorkspacePage>
            <div className="shop-detail-page">
                {/* Hero & Stepper */}
                <header className="shop-detail-hero">
                    <div className="shop-detail-hero-top">
                        <div>
                            <span className="shop-detail-eyebrow">
                                <Layers size={13} />
                                {brandName} · 商业主图与详情页工作室
                            </span>
                            <h1 className="shop-detail-title">商业主图与详情页</h1>
                            <p className="shop-detail-desc">从商品实拍图与卖点调研出发，完成 5~15 屏结构化大纲编排、实时报价整页生成、单屏精修重绘与无缝长图 / ZIP / 分层 PSD 三格式交付。</p>
                        </div>
                        <div className="shop-detail-hero-actions">
                            <Button icon={<History size={15} />} onClick={() => setHistoryOpen(true)}>
                                历史项目
                            </Button>
                            {!readOnly ? (
                                <Button icon={<Plus size={15} />} onClick={handleResetProject}>
                                    新建详情页
                                </Button>
                            ) : null}
                        </div>
                    </div>

                    <nav className="shop-detail-stepper" aria-label="详情页制作步骤">
                        {DETAIL_STEP_META.map((meta) => (
                            <button key={meta.step} type="button" className="shop-detail-step-btn" data-active={step === meta.step} onClick={() => setStep(meta.step)}>
                                <span className="shop-detail-step-num">{meta.step}</span>
                                <span className="shop-detail-step-text">
                                    <span className="shop-detail-step-title">{meta.title}</span>
                                    <span className="shop-detail-step-sub">{meta.subtitle}</span>
                                </span>
                            </button>
                        ))}
                    </nav>
                </header>

                {readOnly ? (
                    <div className="shop-detail-readonly-banner" role="status">
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                            <Lock size={15} />
                            当前电商图文创作已设为只读模式，不可新建或发起生成；你仍可从「历史项目」打开已有详情页并导出长图 / ZIP / 分层 PSD。
                        </span>
                        <Button size="small" onClick={() => setStep(4)}>
                            前往导出页
                        </Button>
                    </div>
                ) : null}

                {sourceImageNotice ? (
                    <div className="shop-detail-readonly-banner" role="alert" data-testid="shop-detail-source-notice">
                        <span>{sourceImageNotice}</span>
                        <Button size="small" onClick={() => setSourceImageNotice(null)}>
                            知道了
                        </Button>
                    </div>
                ) : null}

                {presetNotice ? (
                    <div className="shop-detail-readonly-banner" role="status" style={{ background: "var(--sd-info-bg)", borderColor: "var(--sd-info-border)" }} data-testid="shop-detail-preset-notice">
                        <span>{presetNotice}</span>
                        <Button size="small" onClick={() => setPresetNotice(null)}>
                            关闭
                        </Button>
                    </div>
                ) : null}

                {executionsSyncError ? (
                    <div className="shop-detail-readonly-banner" role="alert" style={{ background: "var(--sd-warn-bg)", borderColor: "var(--sd-warn-border)" }} data-testid="shop-detail-executions-sync-notice">
                        <span>{executionsSyncError}</span>
                        <Button size="small" loading={pollingActive} onClick={() => void pollActiveTasks()}>
                            立即重试
                        </Button>
                    </div>
                ) : null}

                {/* Step body */}
                {step === 1 ? (
                    <StepResearch
                        readOnly={readOnly}
                        productName={productName}
                        onProductNameChange={setProductName}
                        category={category}
                        onCategoryChange={setCategory}
                        platform={platform}
                        onPlatformChange={setPlatform}
                        language={language}
                        onLanguageChange={setLanguage}
                        sellingPoints={sellingPoints}
                        onSellingPointsChange={setSellingPoints}
                        style={style}
                        onStyleChange={setStyle}
                        instruction={instruction}
                        onInstructionChange={setInstruction}
                        pageCount={pageCount}
                        onPageCountChange={setPageCount}
                        ratio={ratio}
                        onRatioChange={setRatio}
                        resolution={resolution}
                        onResolutionChange={setResolution}
                        modelValue={modelValue}
                        onModelValueChange={setModelValue}
                        modelOptions={modelOptions}
                        productImages={productImages}
                        referenceImage={referenceImage}
                        uploadingProduct={uploadingProduct}
                        uploadingReference={uploadingReference}
                        onUploadProductImages={(files) => void handleUploadProductImages(files)}
                        onRemoveProductImage={(id) => setProductImages((prev) => prev.filter((item) => item.resourceId !== id))}
                        onUploadReferenceImage={(file) => void handleUploadReferenceImage(file)}
                        onRemoveReferenceImage={() => setReferenceImage(null)}
                        researching={researching}
                        researchResult={researchResult}
                        onRunResearch={() => void handleRunResearch()}
                        planning={planning}
                        onGeneratePlan={() => void handleGeneratePlan()}
                    />
                ) : null}

                {step === 2 ? (
                    <StepOutline
                        readOnly={readOnly}
                        screens={screens}
                        saving={savingOutline}
                        dirty={outlineDirty}
                        onUpdateScreen={handleUpdateScreen}
                        onAddScreen={handleAddScreen}
                        onRemoveScreen={handleRemoveScreen}
                        onMoveScreen={handleMoveScreen}
                        onSaveOutline={() => void handleSaveOutline()}
                        onGoNext={() => void handleGoToStep3()}
                    />
                ) : null}

                {step === 3 ? (
                    <StepGenerate
                        readOnly={readOnly}
                        hasProject={Boolean(project)}
                        screens={screens}
                        totalQuote={totalQuote}
                        totalQuoteLoading={totalQuoteLoading}
                        singleQuote={singleQuote}
                        singleQuoteLoading={singleQuoteLoading}
                        generatingAll={generatingAll}
                        regeneratingPageId={regeneratingPageId}
                        pollingActive={pollingActive}
                        onRefreshQuote={() => void refreshQuotes()}
                        onGenerateAll={() => void handleGenerateAll()}
                        onRegenerateScreen={handleRegenerateScreen}
                        onManualPoll={() => void pollActiveTasks()}
                        onGoExport={() => setStep(4)}
                    />
                ) : null}

                {step === 4 ? (
                    <StepExport
                        screens={screens}
                        longImageWidth={longImageWidth}
                        onLongImageWidthChange={setLongImageWidth}
                        longImageFormat={longImageFormat}
                        onLongImageFormatChange={setLongImageFormat}
                        exportingLong={exportingLong}
                        onExportLongImage={() => void handleExportLongImage()}
                        exportingZip={exportingZip}
                        zipProgress={zipProgress}
                        onExportScreenZip={() => void handleExportScreenZip()}
                        exportingPsd={exportingPsd}
                        psdProgress={psdProgress}
                        psdProgressLabel={psdProgressLabel}
                        onExportPsdZip={(mergedPreview) => void handleExportPsdZip(mergedPreview)}
                    />
                ) : null}

                {/* Step footer navigation */}
                <div className="shop-detail-footer-nav">
                    <Button icon={<ArrowLeft size={14} />} disabled={step === 1} onClick={() => setStep((prev) => (prev > 1 ? ((prev - 1) as DetailStep) : prev))}>
                        上一步
                    </Button>
                    <Button type="default" icon={<ArrowRight size={14} />} iconPlacement="end" disabled={step === 4} onClick={() => setStep((prev) => (prev < 4 ? ((prev + 1) as DetailStep) : prev))}>
                        下一步
                    </Button>
                </div>

                {/* History Drawer */}
                <AppDrawer open={historyOpen} title="历史详情页项目" size={460} onClose={() => setHistoryOpen(false)}>
                    {historyQuery.isLoading ? (
                        <div className="shop-detail-panel-hint">正在加载历史项目...</div>
                    ) : !historyQuery.data?.length ? (
                        <EmptyState size="compact" icon={History} title="暂无历史详情页项目" description="创建并规划首个详情页项目后，即可在此随时恢复编辑或导出。" />
                    ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2-half)" }}>
                            {historyQuery.data.map((item) => (
                                <button key={item.id} type="button" className="shop-detail-screen-card" style={{ width: "100%", textAlign: "left", cursor: "pointer" }} onClick={() => void handleOpenHistoryProject(item.id)}>
                                    <div className="shop-detail-screen-head">
                                        <span className="shop-detail-step-title">{item.name || "未命名详情页"}</span>
                                        <span className="shop-detail-count-badge">{item.status}</span>
                                    </div>
                                    <span className="shop-detail-panel-hint">{`更新于 ${new Date(item.updatedAt).toLocaleString("zh-CN")}`}</span>
                                </button>
                            ))}
                        </div>
                    )}
                </AppDrawer>
            </div>
        </WorkspacePage>
    );
}
