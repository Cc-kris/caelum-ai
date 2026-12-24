import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Dropdown, Input, InputNumber, Select, Slider } from "antd";
import { AlignCenter, AlignLeft, AlignRight, ChevronDown, Download, Eye, EyeOff, FolderOpen, Grid3x3, ImagePlus, Layers, Lock, Plus, Save, Send, Sparkles, Trash2 } from "lucide-react";
import { nanoid } from "nanoid";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useNavigate } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { EmptyState } from "@/components/ui/product/empty-state";
import { formatCredits } from "@/constant/credits";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import type { EcommerceProject } from "@/services/api/ecommerce";
import { resourceFileUrl, uploadResourceFile } from "@/services/api/resources";
import { createShopBatch, getShopBatch } from "@/services/api/shop-batch";
import { createShopCoverDraft, deleteShopCoverDraft, getShopCoverTemplates, listShopCoverDrafts, updateShopCoverDraft } from "@/services/api/shop-covers";
import { createShopImageTasks, listShopImageRecords, quoteShopAction, type CommerceQuoteResult } from "@/services/api/shop-image";
import { modelDisplayName, modelOptionName, resolveModelChannel, selectableModelsByCapability, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

import { CoverLeaferStage, type CoverLeaferStageHandle } from "./cover-leafer-stage";
import {
    COMMERCE_COVER_FONTS,
    COVER_BACKGROUND_SWATCHES,
    FALLBACK_SAFE_AREAS,
    createDefaultCoverLayers,
    isDefaultCoverLayout,
    layersFromTemplate,
    parseCoverDraftJson,
    preloadCommerceCoverFonts,
    reflowLayersToSafeArea,
    type CoverCanvasLayer,
    type CoverDraftDocument,
} from "./cover-studio-types";
import "./shop-covers.css";

function triggerBlobDownload(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFileName(name: string): string {
    return (
        (name || "cover")
            .trim()
            .replace(/[\\/:*?"<>|]+/g, "_")
            .slice(0, 60) || "cover"
    );
}

export default function ShopCoversPage() {
    const { message, modal } = App.useApp();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const config = useEffectiveConfig();
    const userId = useUserStore((state) => state.user?.id || "");
    const ecommerceEnabled = useUserStore((state) => state.features.ecommerceEnabled);
    const readOnly = !ecommerceEnabled;

    const stageRef = useRef<CoverLeaferStageHandle>(null);
    const heroInputRef = useRef<HTMLInputElement>(null);
    const bgInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        void preloadCommerceCoverFonts();
    }, []);

    const templatesQuery = useQuery({
        queryKey: ["shop-cover-templates"],
        queryFn: ({ signal }) => getShopCoverTemplates(signal),
        staleTime: 5 * 60_000,
    });

    const draftsQuery = useQuery({
        queryKey: ["shop-cover-drafts", userId],
        queryFn: ({ signal }) => listShopCoverDrafts({ page: 1, pageSize: 24 }, signal),
        staleTime: 10_000,
    });

    const safeAreas = templatesQuery.data?.safeAreas?.length ? templatesQuery.data.safeAreas : [...FALLBACK_SAFE_AREAS];
    const templates = templatesQuery.data?.templates ?? [];
    const drafts = draftsQuery.data?.drafts ?? [];

    const [draftId, setDraftId] = useState<string>("");
    const [draftRevision, setDraftRevision] = useState<number>(0);
    const [draftName, setDraftName] = useState("抖音 3:4 爆款封面");
    const [safeAreaId, setSafeAreaId] = useState("douyin-3x4");
    const [templateId, setTemplateId] = useState<string | undefined>(undefined);
    const [backgroundColor, setBackgroundColor] = useState("#f5f0e8");
    const [backgroundResourceId, setBackgroundResourceId] = useState<string | undefined>(undefined);
    const [backgroundUrl, setBackgroundUrl] = useState<string | undefined>(undefined);
    const [showSafeArea, setShowSafeArea] = useState(true);
    const [layers, setLayers] = useState<CoverCanvasLayer[]>(() => createDefaultCoverLayers(FALLBACK_SAFE_AREAS[0]));
    const [selectedLayerId, setSelectedLayerId] = useState<string | null>("title");
    const [inspectorTab, setInspectorTab] = useState<"props" | "layers" | "bg">("props");
    const hasCustomLayoutRef = useRef(false);

    // AI 背景图生成状态
    const imageModels = useMemo(() => selectableModelsByCapability(config, "image"), [config]);
    const [selectedModel, setSelectedModel] = useState<string>(() => imageModels[0] || "");
    useEffect(() => {
        if (!imageModels.length) return;
        if (!selectedModel || !imageModels.includes(selectedModel)) {
            setSelectedModel(imageModels[0]);
        }
    }, [imageModels, selectedModel]);

    const activeModelMeta = useMemo(() => {
        if (!selectedModel) return { logicalModelId: "", channelModelId: "" };
        const channel = resolveModelChannel(config, selectedModel);
        const rawModel = modelOptionName(selectedModel);
        const costEntry = channel.modelCosts?.find((item) => item.model === rawModel);
        return {
            logicalModelId: costEntry?.logicalModelId || "",
            channelModelId: costEntry?.channelModelId || "",
        };
    }, [config, selectedModel]);

    const [aiPrompt, setAiPrompt] = useState("高级商业棚拍浅米色背景，柔和斜射光影，留白干净适合叠加文字标题");
    const [generatingBg, setGeneratingBg] = useState(false);
    const [uploadingHero, setUploadingHero] = useState(false);
    const [uploadingBg, setUploadingBg] = useState(false);
    const [savingDraft, setSavingDraft] = useState(false);
    const [exporting, setExporting] = useState<"png" | "jpeg" | null>(null);
    const [sendingMarketing, setSendingMarketing] = useState(false);

    const activeSafeArea = useMemo(() => safeAreas.find((item) => item.id === safeAreaId) || safeAreas[0], [safeAreas, safeAreaId]);
    const selectedLayer = useMemo(() => layers.find((layer) => layer.id === selectedLayerId) || null, [layers, selectedLayerId]);
    const heroLayer = useMemo(() => layers.find((layer) => layer.kind === "image"), [layers]);

    const [quoteState, setQuoteState] = useState<{ loading: boolean; data: CommerceQuoteResult | null }>({ loading: false, data: null });
    const debouncedQuoteKey = useDebouncedValue(
        JSON.stringify({
            logicalModelId: activeModelMeta.logicalModelId,
            channelModelId: activeModelMeta.channelModelId,
            ratio: activeSafeArea.ratio,
        }),
        300,
    );

    useEffect(() => {
        if (readOnly || (!activeModelMeta.logicalModelId && !activeModelMeta.channelModelId)) {
            setQuoteState({ loading: false, data: null });
            return;
        }
        const parsed = JSON.parse(debouncedQuoteKey) as { logicalModelId: string; channelModelId: string; ratio: string };
        const controller = new AbortController();
        setQuoteState((prev) => ({ ...prev, loading: true }));
        quoteShopAction(
            {
                capability: "image",
                logicalModelId: parsed.logicalModelId || undefined,
                channelModelId: parsed.channelModelId || undefined,
                scene: "shop_covers_bg",
                units: 1,
                params: { ratio: parsed.ratio, resolution: "2K" },
            },
            controller.signal,
        )
            .then((data) => {
                if (!controller.signal.aborted) setQuoteState({ loading: false, data });
            })
            .catch(() => {
                if (!controller.signal.aborted) setQuoteState({ loading: false, data: null });
            });
        return () => controller.abort();
    }, [readOnly, debouncedQuoteKey, activeModelMeta.logicalModelId, activeModelMeta.channelModelId]);

    const updateLayer = (layerId: string, patch: Partial<CoverCanvasLayer>) => {
        if (readOnly) return;
        if ("x" in patch || "y" in patch || "width" in patch || "height" in patch) {
            hasCustomLayoutRef.current = true;
        }
        setLayers((prev) => prev.map((layer) => (layer.id === layerId ? { ...layer, ...patch } : layer)));
    };

    const handleMoveLayer = (layerId: string, nextX: number, nextY: number) => {
        if (readOnly) return;
        hasCustomLayoutRef.current = true;
        updateLayer(layerId, { x: Number(nextX.toFixed(4)), y: Number(nextY.toFixed(4)) });
    };

    const handleApplyTemplate = (tplId: string) => {
        if (readOnly) return;
        const tpl = templates.find((item) => item.id === tplId);
        if (!tpl) return;
        const nextSafeArea = safeAreas.find((item) => item.id === tpl.safeAreaId) || activeSafeArea;
        setTemplateId(tpl.id);
        setSafeAreaId(nextSafeArea.id);
        hasCustomLayoutRef.current = true;
        setLayers(layersFromTemplate(tpl, { resourceId: heroLayer?.resourceId, imageUrl: heroLayer?.imageUrl }, nextSafeArea));
        setSelectedLayerId(null);
        message.success(`已套用模板「${tpl.name}」`);
    };

    const handleUploadHero = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file || readOnly) return;
        setUploadingHero(true);
        try {
            const res = await uploadResourceFile(file, "image", { fileName: file.name });
            const url = resourceFileUrl(res.id);
            setLayers((prev) => {
                const existing = prev.find((layer) => layer.kind === "image");
                if (existing) {
                    return prev.map((layer) => (layer.id === existing.id ? { ...layer, resourceId: res.id, imageUrl: url, visible: true } : layer));
                }
                const defaultHero = createDefaultCoverLayers(activeSafeArea).find((layer) => layer.kind === "image");
                return [
                    {
                        id: `hero-${nanoid(6)}`,
                        kind: "image",
                        label: "商品主体图",
                        visible: true,
                        x: defaultHero?.x ?? 0.14,
                        y: defaultHero?.y ?? 0.24,
                        width: defaultHero?.width ?? 0.72,
                        height: defaultHero?.height ?? 0.44,
                        resourceId: res.id,
                        imageUrl: url,
                    },
                    ...prev,
                ];
            });
            message.success("商品主体图已上传");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "上传失败");
        } finally {
            setUploadingHero(false);
            if (heroInputRef.current) heroInputRef.current.value = "";
        }
    };

    const handleUploadBg = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file || readOnly) return;
        setUploadingBg(true);
        try {
            const res = await uploadResourceFile(file, "image", { fileName: file.name });
            setBackgroundResourceId(res.id);
            setBackgroundUrl(resourceFileUrl(res.id));
            message.success("背景底图已上传");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "背景图上传失败");
        } finally {
            setUploadingBg(false);
            if (bgInputRef.current) bgInputRef.current.value = "";
        }
    };

    const handleGenerateAiBackground = async () => {
        if (readOnly) return;
        if (!aiPrompt.trim()) {
            message.warning("请输入背景画面描述");
            return;
        }
        if (!activeModelMeta.logicalModelId && !activeModelMeta.channelModelId) {
            message.error("当前暂无可用生图模型");
            return;
        }
        setGeneratingBg(true);
        try {
            if (heroLayer?.resourceId) {
                const taskRes = await createShopImageTasks({
                    mode: "background",
                    productResourceIds: [heroLayer.resourceId],
                    prompt: aiPrompt.trim(),
                    logicalModelId: activeModelMeta.logicalModelId || undefined,
                    channelModelId: activeModelMeta.channelModelId || undefined,
                    ratio: activeSafeArea.ratio,
                    resolution: "2K",
                    count: 1,
                    idempotencyKey: nanoid(),
                });
                const execId = taskRes.executions[0]?.id;
                message.loading({ content: "AI 背景生成中，请稍候...", key: "cover-ai-bg", duration: 0 });
                let resolvedResourceId = "";
                for (let attempt = 0; attempt < 36; attempt += 1) {
                    await new Promise((resolve) => window.setTimeout(resolve, 2500));
                    const page = await listShopImageRecords({ mode: "background", page: 1, pageSize: 10 });
                    const matched = page.records.find((item) => item.id === execId);
                    if (matched?.status === "succeeded" && matched.resourceId) {
                        resolvedResourceId = matched.resourceId;
                        break;
                    }
                    if (matched?.status === "failed" || matched?.status === "canceled") {
                        throw new Error(matched.errorMessage || "AI 背景生成失败");
                    }
                }
                message.destroy("cover-ai-bg");
                if (!resolvedResourceId) {
                    throw new Error("背景生成耗时较长，请稍后在商业生图记录中查看");
                }
                setBackgroundResourceId(resolvedResourceId);
                setBackgroundUrl(resourceFileUrl(resolvedResourceId));
                message.success("AI 背景图已应用到画布");
            } else {
                const batchRes = await createShopBatch({
                    title: `封面底图-${draftName || "未命名"}`,
                    sourceType: "images",
                    logicalModelId: activeModelMeta.logicalModelId || undefined,
                    channelModelId: activeModelMeta.channelModelId || undefined,
                    commonConfig: { ratio: activeSafeArea.ratio, resolution: "2K" },
                    idempotencyKey: nanoid(),
                    items: [{ rowIndex: 1, skuId: "COVER-BG", productName: draftName || "封面背景", prompt: aiPrompt.trim() }],
                });
                message.loading({ content: "AI 氛围底图生成中，请稍候...", key: "cover-ai-bg", duration: 0 });
                let resolvedResourceId = "";
                for (let attempt = 0; attempt < 36; attempt += 1) {
                    await new Promise((resolve) => window.setTimeout(resolve, 2500));
                    const detail = await getShopBatch(batchRes.batch.id);
                    const first = detail.items[0];
                    if (first?.status === "succeeded" && first.outputResourceId) {
                        resolvedResourceId = first.outputResourceId;
                        break;
                    }
                    if (first?.status === "failed" || first?.status === "canceled") {
                        throw new Error(first.errorMessage || "AI 底图生成失败");
                    }
                }
                message.destroy("cover-ai-bg");
                if (!resolvedResourceId) {
                    throw new Error("底图生成耗时较长，请稍后在批量生图记录中查看");
                }
                setBackgroundResourceId(resolvedResourceId);
                setBackgroundUrl(resourceFileUrl(resolvedResourceId));
                message.success("AI 氛围底图已应用到画布");
            }
        } catch (error) {
            message.destroy("cover-ai-bg");
            message.error(error instanceof Error ? error.message : "AI 背景生成失败");
        } finally {
            setGeneratingBg(false);
        }
    };

    const handleAddTextLayer = (kind: "title" | "subtitle" | "badge") => {
        if (readOnly) return;
        const id = `${kind}-${nanoid(5)}`;
        const newLayer: CoverCanvasLayer =
            kind === "badge"
                ? {
                      id,
                      kind: "badge",
                      label: "新角标",
                      visible: true,
                      x: 0.62,
                      y: 0.1,
                      width: 0.28,
                      height: 0.06,
                      text: "限时特惠",
                      fontFamily: "LXGWWenKai",
                      fontSize: 22,
                      fontWeight: "bold",
                      color: "#ffffff",
                      fill: "#dc2626",
                      cornerRadius: 999,
                  }
                : {
                      id,
                      kind,
                      label: kind === "title" ? "新标题" : "新副标题",
                      visible: true,
                      x: 0.1,
                      y: kind === "title" ? 0.35 : 0.48,
                      width: 0.8,
                      height: kind === "title" ? 0.1 : 0.06,
                      text: kind === "title" ? "点击修改主标题" : "点击修改补充卖点",
                      fontFamily: kind === "title" ? "SourceHanSerifSC" : "LXGWWenKai",
                      fontSize: kind === "title" ? 48 : 26,
                      fontWeight: kind === "title" ? "bold" : "normal",
                      color: "#111827",
                      strokeColor: kind === "title" ? "#ffffff" : "",
                      strokeWidth: kind === "title" ? 3 : 0,
                  };
        setLayers((prev) => [...prev, newLayer]);
        setSelectedLayerId(id);
    };

    const handleDeleteLayer = (layerId: string) => {
        if (readOnly) return;
        setLayers((prev) => prev.filter((layer) => layer.id !== layerId));
        if (selectedLayerId === layerId) setSelectedLayerId(null);
    };

    const buildDraftDocument = (): CoverDraftDocument => ({
        version: 1,
        safeAreaId,
        templateId,
        backgroundColor,
        backgroundResourceId,
        backgroundUrl,
        showSafeArea,
        layers,
    });

    const handleSaveDraft = async () => {
        if (readOnly) return;
        setSavingDraft(true);
        try {
            const doc = buildDraftDocument();
            const payload = {
                name: draftName.trim() || "未命名封面草稿",
                status: "draft",
                coverResourceId: backgroundResourceId || undefined,
                draft: doc as unknown as Record<string, unknown>,
                layers: doc.layers,
                revision: draftId ? draftRevision : undefined,
            };
            const saved = draftId ? await updateShopCoverDraft(draftId, payload) : await createShopCoverDraft(payload);
            setDraftId(saved.id);
            setDraftRevision(saved.revision || 1);
            message.success("封面草稿已保存至云端");
            void queryClient.invalidateQueries({ queryKey: ["shop-cover-drafts", userId] });
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存草稿失败");
        } finally {
            setSavingDraft(false);
        }
    };

    const handleLoadDraft = (project: EcommerceProject) => {
        const parsed = parseCoverDraftJson(project.draftJson);
        setDraftId(project.id);
        setDraftRevision(project.revision || 1);
        setDraftName(project.name || "未命名封面草稿");
        if (parsed) {
            const nextSafeAreaId = typeof parsed.safeAreaId === "string" ? parsed.safeAreaId : safeAreaId;
            const nextSafeArea = safeAreas.find((item) => item.id === nextSafeAreaId) || activeSafeArea;
            if (typeof parsed.safeAreaId === "string") setSafeAreaId(parsed.safeAreaId);
            if (typeof parsed.templateId === "string") setTemplateId(parsed.templateId);
            if (typeof parsed.backgroundColor === "string") setBackgroundColor(parsed.backgroundColor);
            setBackgroundResourceId(parsed.backgroundResourceId || undefined);
            setBackgroundUrl(parsed.backgroundResourceId ? resourceFileUrl(parsed.backgroundResourceId) : parsed.backgroundUrl);
            if (typeof parsed.showSafeArea === "boolean") setShowSafeArea(parsed.showSafeArea);
            if (Array.isArray(parsed.layers) && parsed.layers.length > 0) {
                const loadedLayers = parsed.layers.map((layer) => ({
                    ...layer,
                    imageUrl: layer.resourceId ? resourceFileUrl(layer.resourceId) : layer.imageUrl,
                }));
                hasCustomLayoutRef.current = !isDefaultCoverLayout(loadedLayers, nextSafeArea);
                setLayers(loadedLayers);
            }
        }
        setSelectedLayerId(null);
        message.success(`已载入草稿「${project.name}」`);
    };

    const handleDeleteDraft = (project: EcommerceProject) => {
        if (readOnly) return;
        modal.confirm({
            title: `删除封面草稿「${project.name}」？`,
            content: "删除后不可恢复。",
            okText: "删除",
            okButtonProps: { danger: true },
            cancelText: "取消",
            onOk: async () => {
                await deleteShopCoverDraft(project.id);
                if (draftId === project.id) {
                    setDraftId("");
                    setDraftRevision(0);
                }
                message.success("草稿已删除");
                void queryClient.invalidateQueries({ queryKey: ["shop-cover-drafts", userId] });
            },
        });
    };

    const handleExport = async (format: "png" | "jpeg") => {
        if (!stageRef.current) return;
        setExporting(format);
        try {
            const blob = await stageRef.current.exportImage(format);
            triggerBlobDownload(blob, `${safeFileName(draftName)}_${activeSafeArea.ratio.replace(":", "x")}.${format === "jpeg" ? "jpg" : "png"}`);
            message.success(`已导出无辅助线 ${format.toUpperCase()} 封面（${activeSafeArea.width}×${activeSafeArea.height}）`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "导出封面失败");
        } finally {
            setExporting(null);
        }
    };

    const handleSendToMarketing = async () => {
        if (readOnly || !stageRef.current) return;
        setSendingMarketing(true);
        try {
            const blob = await stageRef.current.exportImage("png");
            const file = new File([blob], `${safeFileName(draftName)}.png`, { type: "image/png" });
            const resource = await uploadResourceFile(file, "image", {
                fileName: file.name,
                width: activeSafeArea.width,
                height: activeSafeArea.height,
            });
            message.success("已合成封面并发送至营销发布台");
            navigate(`/marketing?coverResourceId=${encodeURIComponent(resource.id)}&ratio=${encodeURIComponent(activeSafeArea.ratio)}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "发送至营销台失败");
        } finally {
            setSendingMarketing(false);
        }
    };

    const handleSelectLayerFromCanvas = (layerId: string | null) => {
        setSelectedLayerId(layerId);
        if (layerId) {
            setInspectorTab("props");
        }
    };

    return (
        <WorkspacePage fluid scroll={false}>
            <div className="shop-covers-page">
                {/* 48px 顶部工具条 */}
                <header className="shop-covers-toolbar">
                    <div className="shop-covers-toolbar-left">
                        <h1 className="shop-covers-title">封面工作室</h1>
                        <span className="shop-covers-divider-v" aria-hidden />
                        <Input className="shop-covers-name-input" aria-label="封面名称" value={draftName} disabled={readOnly} maxLength={80} onChange={(event) => setDraftName(event.target.value)} />
                        <Select
                            size="small"
                            className="shop-covers-ratio-select"
                            aria-label="平台比例"
                            value={safeAreaId}
                            disabled={readOnly}
                            options={safeAreas.map((item) => ({
                                value: item.id,
                                label: item.label.includes(item.ratio) ? item.label : `${item.label} (${item.ratio})`,
                            }))}
                            onChange={(val) => {
                                if (readOnly) return;
                                const nextSafeArea = safeAreas.find((item) => item.id === val);
                                setSafeAreaId(val);
                                if (nextSafeArea) {
                                    setLayers((prev) => reflowLayersToSafeArea(prev, nextSafeArea, !hasCustomLayoutRef.current));
                                }
                            }}
                        />
                        <button
                            type="button"
                            className="shop-covers-guide-btn"
                            disabled={readOnly}
                            aria-pressed={showSafeArea}
                            onClick={() => {
                                if (!readOnly) setShowSafeArea((prev) => !prev);
                            }}
                        >
                            <Grid3x3 className="size-3.5" aria-hidden />
                            <span>安全区</span>
                        </button>
                    </div>
                    <div className="shop-covers-toolbar-right">
                        <Button size="small" icon={<Save className="size-3.5" aria-hidden />} loading={savingDraft} disabled={readOnly} onClick={() => void handleSaveDraft()}>
                            {draftId ? "更新草稿" : "保存草稿"}
                        </Button>
                        <Button size="small" icon={<Send className="size-3.5" aria-hidden />} loading={sendingMarketing} disabled={readOnly} onClick={() => void handleSendToMarketing()}>
                            发送营销
                        </Button>
                        <Dropdown
                            menu={{
                                items: [
                                    { key: "png", label: "导出 PNG（高清无辅助线）", onClick: () => void handleExport("png") },
                                    { key: "jpeg", label: "导出 JPEG（轻量无辅助线）", onClick: () => void handleExport("jpeg") },
                                ],
                            }}
                            trigger={["click"]}
                        >
                            <Button size="small" type="primary" loading={Boolean(exporting)} icon={<Download className="size-3.5" aria-hidden />}>
                                导出 <ChevronDown className="size-3.5" aria-hidden />
                            </Button>
                        </Dropdown>
                    </div>
                </header>

                {readOnly ? (
                    <div className="shop-covers-banner" role="status">
                        <Lock className="size-3.5 shrink-0" aria-hidden />
                        <span>只读模式：可浏览历史草稿并导出 PNG/JPEG 封面，编辑与生成功能已锁定。</span>
                    </div>
                ) : null}

                <div className="shop-covers-workspace">
                    {/* 左侧：可视化模板缩略图与云端草稿 */}
                    <aside className="shop-covers-sidebar-left" aria-label="布局模板与草稿">
                        <div className="shop-covers-section">
                            <div className="shop-covers-section-head">
                                <h2 className="shop-covers-section-title">
                                    <Sparkles className="size-3.5" aria-hidden />
                                    <span>布局模板</span>
                                </h2>
                                <span className="shop-covers-hint">{templates.length} 套</span>
                            </div>
                            <div className="shop-covers-tpl-grid">
                                {templates.map((tpl) => {
                                    const blocks = tpl.layers.filter((l) => l.type !== "background" && l.visible);
                                    return (
                                        <button key={tpl.id} type="button" disabled={readOnly} className={`shop-covers-tpl-card ${templateId === tpl.id ? "is-active" : ""}`} title={tpl.description} onClick={() => handleApplyTemplate(tpl.id)}>
                                            <div className="shop-covers-tpl-wire" aria-hidden>
                                                {blocks.map((block) => {
                                                    const isSub = block.id.toLowerCase().includes("sub") || block.label.includes("副");
                                                    const kind = block.type === "image" ? "is-image" : block.type === "badge" ? "is-badge" : isSub ? "is-subtitle" : "is-title";
                                                    return (
                                                        <span
                                                            key={block.id}
                                                            className={`shop-covers-tpl-block ${kind}`}
                                                            style={{
                                                                left: `${Math.max(4, Math.min(90, block.x * 100))}%`,
                                                                top: `${Math.max(4, Math.min(90, block.y * 100))}%`,
                                                                width: `${Math.max(12, Math.min(92, block.width * 100))}%`,
                                                                height: `${Math.max(block.type === "image" ? 20 : 6, Math.min(72, block.height * 100))}%`,
                                                            }}
                                                        />
                                                    );
                                                })}
                                            </div>
                                            <span className="shop-covers-tpl-name">{tpl.name}</span>
                                            <span className="shop-covers-tpl-ratio">{tpl.ratio}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="shop-covers-section">
                            <div className="shop-covers-section-head">
                                <h2 className="shop-covers-section-title">
                                    <FolderOpen className="size-3.5" aria-hidden />
                                    <span>云端草稿</span>
                                </h2>
                                <span className="shop-covers-hint">{drafts.length}</span>
                            </div>
                            {drafts.length === 0 ? (
                                <EmptyState size="compact" icon={FolderOpen} title="暂无草稿" description="保存后可随时续编。" />
                            ) : (
                                <div className="shop-covers-list">
                                    {drafts.map((item) => (
                                        <div key={item.id} className={`shop-covers-layer-row ${draftId === item.id ? "is-active" : ""}`} onClick={() => handleLoadDraft(item)}>
                                            <span className="shop-covers-layer-name">{item.name}</span>
                                            {!readOnly ? (
                                                <Button
                                                    type="text"
                                                    size="small"
                                                    className="shop-covers-row-del"
                                                    aria-label={`删除草稿 ${item.name}`}
                                                    icon={<Trash2 className="size-3.5" aria-hidden />}
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        handleDeleteDraft(item);
                                                    }}
                                                />
                                            ) : null}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </aside>

                    {/* 中间：交互画布 */}
                    <section className="shop-covers-stage-area" aria-label="封面编辑画布">
                        <CoverLeaferStage
                            ref={stageRef}
                            safeArea={activeSafeArea}
                            backgroundColor={backgroundColor}
                            backgroundUrl={backgroundUrl}
                            showSafeArea={showSafeArea}
                            readOnly={readOnly}
                            layers={layers}
                            selectedLayerId={selectedLayerId}
                            onSelectLayer={handleSelectLayerFromCanvas}
                            onMoveLayer={handleMoveLayer}
                        />
                        <div className="shop-covers-stage-meta">
                            <span>{`${activeSafeArea.width} × ${activeSafeArea.height} (${activeSafeArea.ratio})`}</span>
                            <span>·</span>
                            <span>{activeSafeArea.warningNotes}</span>
                        </div>
                    </section>

                    {/* 右侧：属性 / 图层 / 底图 分段 Tab */}
                    <aside className="shop-covers-inspector" aria-label="属性与图层检查器">
                        <div className="shop-covers-inspector-tabs" role="tablist" aria-label="检查器面板">
                            <button type="button" role="tab" className="shop-covers-tab-btn" aria-selected={inspectorTab === "props"} onClick={() => setInspectorTab("props")}>
                                属性
                            </button>
                            <button type="button" role="tab" className="shop-covers-tab-btn" aria-selected={inspectorTab === "layers"} onClick={() => setInspectorTab("layers")}>
                                图层 ({layers.length})
                            </button>
                            <button type="button" role="tab" className="shop-covers-tab-btn" aria-selected={inspectorTab === "bg"} onClick={() => setInspectorTab("bg")}>
                                底图
                            </button>
                        </div>

                        {/* 隐藏上传输入保持常驻挂载 */}
                        <input ref={heroInputRef} type="file" accept="image/*" hidden onChange={(event) => void handleUploadHero(event)} />
                        <input ref={bgInputRef} type="file" accept="image/*" hidden onChange={(event) => void handleUploadBg(event)} />

                        <div className="shop-covers-inspector-body">
                            {inspectorTab === "props" ? (
                                selectedLayer ? (
                                    <>
                                        <div className="shop-covers-section-head">
                                            <span className="shop-covers-section-title">{selectedLayer.label}</span>
                                            <span className="shop-covers-hint">{selectedLayer.kind === "image" ? "图片" : selectedLayer.kind === "badge" ? "角标" : "文本"}</span>
                                        </div>
                                        {selectedLayer.kind !== "image" ? (
                                            <>
                                                <div className="shop-covers-field">
                                                    <span className="shop-covers-label">文案内容</span>
                                                    <Input.TextArea rows={2} disabled={readOnly} value={selectedLayer.text || ""} onChange={(event) => updateLayer(selectedLayer.id, { text: event.target.value })} />
                                                </div>
                                                <div className="shop-covers-field">
                                                    <span className="shop-covers-label">字体</span>
                                                    <Select
                                                        disabled={readOnly}
                                                        value={selectedLayer.fontFamily || "SourceHanSerifSC"}
                                                        options={COMMERCE_COVER_FONTS.map((font) => ({ value: font.family, label: font.label }))}
                                                        onChange={(value) => updateLayer(selectedLayer.id, { fontFamily: value })}
                                                    />
                                                </div>
                                                <div className="shop-covers-row-2">
                                                    <div className="shop-covers-field">
                                                        <span className="shop-covers-label">字号</span>
                                                        <InputNumber
                                                            min={12}
                                                            max={140}
                                                            disabled={readOnly}
                                                            style={{ width: "100%" }}
                                                            value={selectedLayer.fontSize ?? 36}
                                                            onChange={(val) => updateLayer(selectedLayer.id, { fontSize: Number(val) || 36 })}
                                                        />
                                                    </div>
                                                    <div className="shop-covers-field">
                                                        <span className="shop-covers-label">文字颜色</span>
                                                        <Input
                                                            className="shop-covers-color-input"
                                                            type="color"
                                                            disabled={readOnly}
                                                            value={selectedLayer.color || "#111827"}
                                                            onChange={(event) => updateLayer(selectedLayer.id, { color: event.target.value })}
                                                        />
                                                    </div>
                                                </div>
                                                {selectedLayer.kind !== "badge" ? (
                                                    <div className="shop-covers-field">
                                                        <span className="shop-covers-label">对齐方式</span>
                                                        <div className="shop-covers-align-group" role="group" aria-label="文字对齐">
                                                            <button
                                                                type="button"
                                                                className="shop-covers-align-btn"
                                                                disabled={readOnly}
                                                                aria-label="左对齐"
                                                                aria-pressed={selectedLayer.textAlign === "left"}
                                                                onClick={() => updateLayer(selectedLayer.id, { textAlign: "left" })}
                                                            >
                                                                <AlignLeft className="size-3.5" aria-hidden />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="shop-covers-align-btn"
                                                                disabled={readOnly}
                                                                aria-label="居中对齐"
                                                                aria-pressed={!selectedLayer.textAlign || selectedLayer.textAlign === "center"}
                                                                onClick={() => updateLayer(selectedLayer.id, { textAlign: "center" })}
                                                            >
                                                                <AlignCenter className="size-3.5" aria-hidden />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="shop-covers-align-btn"
                                                                disabled={readOnly}
                                                                aria-label="右对齐"
                                                                aria-pressed={selectedLayer.textAlign === "right"}
                                                                onClick={() => updateLayer(selectedLayer.id, { textAlign: "right" })}
                                                            >
                                                                <AlignRight className="size-3.5" aria-hidden />
                                                            </button>
                                                        </div>
                                                    </div>
                                                ) : null}
                                                <div className="shop-covers-divider-h" />
                                                {selectedLayer.kind === "badge" ? (
                                                    <div className="shop-covers-field">
                                                        <span className="shop-covers-label">角标底色</span>
                                                        <Input
                                                            className="shop-covers-color-input"
                                                            type="color"
                                                            disabled={readOnly}
                                                            value={selectedLayer.fill || "#dc2626"}
                                                            onChange={(event) => updateLayer(selectedLayer.id, { fill: event.target.value })}
                                                        />
                                                    </div>
                                                ) : (
                                                    <div className="shop-covers-row-2">
                                                        <div className="shop-covers-field">
                                                            <span className="shop-covers-label">描边粗细</span>
                                                            <Slider min={0} max={10} disabled={readOnly} value={selectedLayer.strokeWidth ?? 0} onChange={(val) => updateLayer(selectedLayer.id, { strokeWidth: val })} />
                                                        </div>
                                                        <div className="shop-covers-field">
                                                            <span className="shop-covers-label">描边颜色</span>
                                                            <Input
                                                                className="shop-covers-color-input"
                                                                type="color"
                                                                disabled={readOnly}
                                                                value={selectedLayer.strokeColor || "#ffffff"}
                                                                onChange={(event) => updateLayer(selectedLayer.id, { strokeColor: event.target.value })}
                                                            />
                                                        </div>
                                                    </div>
                                                )}
                                            </>
                                        ) : (
                                            <>
                                                <Button size="small" icon={<ImagePlus className="size-3.5" aria-hidden />} loading={uploadingHero} disabled={readOnly} onClick={() => heroInputRef.current?.click()}>
                                                    {selectedLayer.imageUrl ? "替换商品主体图" : "上传商品主体图"}
                                                </Button>
                                                <div className="shop-covers-field">
                                                    <span className="shop-covers-label">宽度占比（{Math.round(selectedLayer.width * 100)}%）</span>
                                                    <Slider min={0.2} max={0.95} step={0.02} disabled={readOnly} value={selectedLayer.width} onChange={(val) => updateLayer(selectedLayer.id, { width: val })} />
                                                </div>
                                                <div className="shop-covers-field">
                                                    <span className="shop-covers-label">高度占比（{Math.round(selectedLayer.height * 100)}%）</span>
                                                    <Slider min={0.2} max={0.95} step={0.02} disabled={readOnly} value={selectedLayer.height} onChange={(val) => updateLayer(selectedLayer.id, { height: val })} />
                                                </div>
                                            </>
                                        )}
                                    </>
                                ) : (
                                    <EmptyState size="compact" icon={Layers} title="未选中图层" description="点击画布上的元素，或切换到「图层」标签选择。" />
                                )
                            ) : inspectorTab === "layers" ? (
                                <>
                                    <div className="shop-covers-row-2">
                                        <Button size="small" icon={<Plus className="size-3.5" aria-hidden />} disabled={readOnly} onClick={() => handleAddTextLayer("title")}>
                                            添加标题
                                        </Button>
                                        <Button size="small" icon={<Plus className="size-3.5" aria-hidden />} disabled={readOnly} onClick={() => handleAddTextLayer("badge")}>
                                            添加角标
                                        </Button>
                                    </div>
                                    <div className="shop-covers-list">
                                        {layers.map((layer) => (
                                            <div key={layer.id} className={`shop-covers-layer-row ${selectedLayerId === layer.id ? "is-active" : ""}`} onClick={() => setSelectedLayerId(layer.id)}>
                                                <span className="shop-covers-layer-name" style={{ fontWeight: selectedLayerId === layer.id ? 600 : 400 }}>
                                                    {layer.label}
                                                </span>
                                                <div className="shop-covers-row-actions">
                                                    <Button
                                                        type="text"
                                                        size="small"
                                                        disabled={readOnly}
                                                        aria-label={layer.visible ? "隐藏图层" : "显示图层"}
                                                        icon={layer.visible ? <Eye className="size-3.5" aria-hidden /> : <EyeOff className="size-3.5" aria-hidden />}
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            updateLayer(layer.id, { visible: !layer.visible });
                                                        }}
                                                    />
                                                    {layer.kind !== "image" ? (
                                                        <Button
                                                            type="text"
                                                            size="small"
                                                            className="shop-covers-row-del"
                                                            disabled={readOnly}
                                                            aria-label={`删除图层 ${layer.label}`}
                                                            icon={<Trash2 className="size-3.5" aria-hidden />}
                                                            onClick={(event) => {
                                                                event.stopPropagation();
                                                                handleDeleteLayer(layer.id);
                                                            }}
                                                        />
                                                    ) : null}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </>
                            ) : (
                                <>
                                    <div className="shop-covers-field">
                                        <span className="shop-covers-label">画布纯色</span>
                                        <div className="shop-covers-swatches">
                                            {COVER_BACKGROUND_SWATCHES.map((swatch) => (
                                                <button
                                                    key={swatch}
                                                    type="button"
                                                    disabled={readOnly}
                                                    aria-label={`背景色 ${swatch}`}
                                                    className={`shop-covers-swatch ${backgroundColor === swatch && !backgroundUrl ? "is-active" : ""}`}
                                                    style={{ backgroundColor: swatch }}
                                                    onClick={() => {
                                                        if (readOnly) return;
                                                        setBackgroundColor(swatch);
                                                        setBackgroundUrl(undefined);
                                                        setBackgroundResourceId(undefined);
                                                    }}
                                                />
                                            ))}
                                        </div>
                                    </div>
                                    <div className="shop-covers-divider-h" />
                                    <div className="shop-covers-row-2">
                                        <Button size="small" icon={<ImagePlus className="size-3.5" aria-hidden />} loading={uploadingHero} disabled={readOnly} onClick={() => heroInputRef.current?.click()}>
                                            上传主体图
                                        </Button>
                                        <Button size="small" icon={<ImagePlus className="size-3.5" aria-hidden />} loading={uploadingBg} disabled={readOnly} onClick={() => bgInputRef.current?.click()}>
                                            上传背景图
                                        </Button>
                                    </div>
                                    <div className="shop-covers-divider-h" />
                                    <div className="shop-covers-field">
                                        <span className="shop-covers-label">AI 生成背景</span>
                                        <Input.TextArea rows={3} disabled={readOnly} value={aiPrompt} onChange={(event) => setAiPrompt(event.target.value)} placeholder="描述目标封面背景氛围..." />
                                    </div>
                                    <div className="shop-covers-field">
                                        <span className="shop-covers-label">生成模型</span>
                                        <Select
                                            size="small"
                                            disabled={readOnly || imageModels.length === 0}
                                            value={selectedModel || undefined}
                                            options={imageModels.map((model) => ({ value: model, label: modelDisplayName(config, model) }))}
                                            onChange={setSelectedModel}
                                        />
                                    </div>
                                    <Button type="primary" block loading={generatingBg} disabled={readOnly || !imageModels.length} onClick={() => void handleGenerateAiBackground()}>
                                        {quoteState.data ? `AI 生成底图 (${formatCredits(quoteState.data.unitMicrocredits)} 积分)` : "AI 生成底图"}
                                    </Button>
                                </>
                            )}
                        </div>
                    </aside>
                </div>
            </div>
        </WorkspacePage>
    );
}
