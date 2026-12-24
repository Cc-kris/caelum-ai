import { useQueryClient } from "@tanstack/react-query";
import { App, Button, Dropdown, Input, Select } from "antd";
import { AlertCircle, ChevronDown, Coins, Eraser, FolderOpen, Image as ImageIcon, Layers, LayoutGrid, Lock, MessageSquareText, PersonStanding, Plus, Shirt, Sparkles, Stamp, Trash2, Upload, Wallet, X } from "lucide-react";
import { nanoid } from "nanoid";
import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { formatCredits } from "@/constant/credits";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { openWorkspaceWallet } from "@/lib/workspace-wallet";
import { ApiError } from "@/services/api/request";
import { resourceFileUrl, resourceIdFromStorageKey } from "@/services/api/resources";
import { createShopImageTasks, parseShopImageInputRefs, quoteShopAction, type CommerceQuoteResult, type ShopImageExecutionRecord, type ShopImageMode } from "@/services/api/shop-image";
import { modelDisplayName, modelOptionName, resolveModelChannel, selectableModelsByCapability, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

import {
    SHOP_IMAGE_MODE_MAP,
    SHOP_IMAGE_MODES,
    SHOP_RATIO_OPTIONS,
    SHOP_RESOLUTION_OPTIONS,
    SHOP_THREE_VIEW_LABELS,
    clampShopImageCount,
    isShopImageMode,
    resolveShopImagePreset,
    resolveShopSlotDefaultTab,
    validateShopImageDraft,
    type SelectedShopMedia,
    type ShopMediaPickerTab,
    type ShopMediaSlotType,
} from "./shop-image-config";
import { ShopImageRecordsPanel } from "./shop-image-records-panel";
import { ShopMediaPickerModal } from "./shop-media-picker-modal";
import "./shop-image.css";

const MODE_ICONS: Record<ShopImageMode, ComponentType<{ className?: string }>> = {
    chat: MessageSquareText,
    three_view: LayoutGrid,
    tryon: Shirt,
    background: Eraser,
    pattern: Stamp,
};

interface PickerState {
    open: boolean;
    slotType: ShopMediaSlotType;
    slotLabel: string;
    maxSelect: number;
    defaultTab?: ShopMediaPickerTab;
}

function makeMediaFromResourceId(resourceId: string, name: string): SelectedShopMedia {
    return {
        resourceId,
        name,
        url: resourceFileUrl(resourceId),
    };
}

export default function ShopImagePage() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [searchParams] = useSearchParams();
    const config = useEffectiveConfig();
    const ecommerceEnabled = useUserStore((state) => state.features.ecommerceEnabled);
    const readOnly = !ecommerceEnabled;

    const imageModels = useMemo(() => selectableModelsByCapability(config, "image"), [config]);
    const [selectedModel, setSelectedModel] = useState<string>(() => imageModels[0] || "");

    const [mode, setMode] = useState<ShopImageMode>("chat");
    const [productRefs, setProductRefs] = useState<SelectedShopMedia[]>([]);
    const [modelRef, setModelRef] = useState<SelectedShopMedia | null>(null);
    const [garmentRefs, setGarmentRefs] = useState<SelectedShopMedia[]>([]);
    const [backgroundRef, setBackgroundRef] = useState<SelectedShopMedia | null>(null);
    const [prompt, setPrompt] = useState("");
    const [negativePrompt, setNegativePrompt] = useState("");
    const [ratio, setRatio] = useState("1:1");
    const [resolution, setResolution] = useState("2K");
    const [count, setCount] = useState(1);

    const [appliedPresetLabel, setAppliedPresetLabel] = useState<string | null>(null);
    const appliedPresetKeyRef = useRef<string>("");

    const [submitting, setSubmitting] = useState(false);
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [quoteState, setQuoteState] = useState<{
        loading: boolean;
        data: CommerceQuoteResult | null;
        error: string | null;
    }>({ loading: false, data: null, error: null });

    const [picker, setPicker] = useState<PickerState>({
        open: false,
        slotType: "product",
        slotLabel: "参考图",
        maxSelect: 5,
    });

    // 确保模型列表异步加载后自动选中第一个可用图片模型。
    useEffect(() => {
        if (!imageModels.length) return;
        if (!selectedModel || !imageModels.includes(selectedModel)) {
            setSelectedModel(imageModels[0]);
        }
    }, [imageModels, selectedModel]);

    // 响应来自 /shop 首页「做同款」的 ?preset= 参数。
    const presetParam = searchParams.get("preset") || "";
    const modeParam = searchParams.get("mode") || "";
    useEffect(() => {
        if (readOnly) return;
        const key = `${presetParam}|${modeParam}`;
        if (appliedPresetKeyRef.current === key) return;
        appliedPresetKeyRef.current = key;

        if (presetParam) {
            const preset = resolveShopImagePreset(presetParam);
            if (preset) {
                setMode(preset.mode);
                setRatio(preset.ratio);
                setResolution(preset.resolution);
                setPrompt(preset.prompt);
                setCount(clampShopImageCount(preset.mode, SHOP_IMAGE_MODE_MAP[preset.mode].defaultCount));
                setAppliedPresetLabel(preset.label);
                return;
            }
        }
        if (isShopImageMode(modeParam)) {
            setMode(modeParam);
            setRatio(SHOP_IMAGE_MODE_MAP[modeParam].defaultRatio);
            setCount(SHOP_IMAGE_MODE_MAP[modeParam].defaultCount);
        }
    }, [readOnly, presetParam, modeParam]);

    const activeModelMeta = useMemo(() => {
        if (!selectedModel) return { logicalModelId: "", channelModelId: "", label: "" };
        const channel = resolveModelChannel(config, selectedModel);
        const rawModel = modelOptionName(selectedModel);
        const costEntry = channel.modelCosts?.find((item) => item.model === rawModel);
        return {
            logicalModelId: costEntry?.logicalModelId || "",
            channelModelId: costEntry?.channelModelId || "",
            label: modelDisplayName(config, selectedModel),
        };
    }, [config, selectedModel]);

    const modeSpec = SHOP_IMAGE_MODE_MAP[mode];
    const effectiveCount = modeSpec.fixedCount ?? clampShopImageCount(mode, count);

    const validation = useMemo(
        () =>
            validateShopImageDraft({
                mode,
                productCount: productRefs.length,
                hasModel: Boolean(modelRef),
                garmentCount: garmentRefs.length,
                hasBackgroundRef: Boolean(backgroundRef),
                prompt,
                count: effectiveCount,
                hasSelectedModel: Boolean(activeModelMeta.logicalModelId || activeModelMeta.channelModelId),
            }),
        [mode, productRefs.length, modelRef, garmentRefs.length, backgroundRef, prompt, effectiveCount, activeModelMeta],
    );

    const debouncedQuoteSignature = useDebouncedValue(
        JSON.stringify({
            mode,
            logicalModelId: activeModelMeta.logicalModelId,
            channelModelId: activeModelMeta.channelModelId,
            ratio,
            resolution,
            units: effectiveCount,
        }),
        250,
    );

    // 实时调用 POST /api/shop/quote 计算预估积分、输出张数与任务数。
    useEffect(() => {
        if (readOnly || (!activeModelMeta.logicalModelId && !activeModelMeta.channelModelId)) {
            setQuoteState({ loading: false, data: null, error: null });
            return;
        }
        const parsed = JSON.parse(debouncedQuoteSignature) as {
            mode: ShopImageMode;
            logicalModelId: string;
            channelModelId: string;
            ratio: string;
            resolution: string;
            units: number;
        };
        const controller = new AbortController();
        setQuoteState((prev) => ({ ...prev, loading: true, error: null }));
        quoteShopAction(
            {
                capability: "image",
                logicalModelId: parsed.logicalModelId || undefined,
                channelModelId: parsed.channelModelId || undefined,
                scene: `shop_image_${parsed.mode}`,
                units: parsed.units,
                params: {
                    ratio: parsed.ratio,
                    resolution: parsed.resolution,
                },
            },
            controller.signal,
        )
            .then((result) => {
                if (!controller.signal.aborted) {
                    setQuoteState({ loading: false, data: result, error: null });
                }
            })
            .catch((error: unknown) => {
                if (controller.signal.aborted) return;
                setQuoteState({
                    loading: false,
                    data: null,
                    error: error instanceof Error ? error.message : "实时报价暂不可用",
                });
            });
        return () => controller.abort();
    }, [readOnly, debouncedQuoteSignature, activeModelMeta.logicalModelId, activeModelMeta.channelModelId]);

    const handleModeChange = (next: ShopImageMode) => {
        if (readOnly) return;
        setMode(next);
        setSubmitAttempted(false);
        const nextSpec = SHOP_IMAGE_MODE_MAP[next];
        setCount(clampShopImageCount(next, nextSpec.fixedCount ?? count));
        if (nextSpec.maxProductRefs > 0 && productRefs.length > nextSpec.maxProductRefs) {
            setProductRefs((prev) => prev.slice(0, nextSpec.maxProductRefs));
        }
    };

    const openPicker = (slotType: ShopMediaSlotType, slotLabel: string, maxSelect: number, defaultTab?: ShopMediaPickerTab) => {
        if (readOnly) return;
        setPicker({
            open: true,
            slotType,
            slotLabel,
            maxSelect: Math.max(1, maxSelect),
            defaultTab: defaultTab ?? resolveShopSlotDefaultTab(slotType),
        });
    };

    const handlePickerSelect = (items: SelectedShopMedia[]) => {
        if (readOnly || !items.length) return;
        if (picker.slotType === "model") {
            setModelRef(items[0]);
            return;
        }
        if (picker.slotType === "garment") {
            setGarmentRefs((prev) => {
                const merged = [...prev];
                for (const item of items) {
                    if (merged.length >= 3) break;
                    if (!merged.some((existing) => existing.resourceId === item.resourceId)) {
                        merged.push(item);
                    }
                }
                return merged;
            });
            return;
        }
        if (picker.slotType === "background") {
            setBackgroundRef(items[0]);
            return;
        }
        const limit = Math.max(1, modeSpec.maxProductRefs);
        setProductRefs((prev) => {
            if (limit === 1) return [items[0]];
            const merged = [...prev];
            for (const item of items) {
                if (merged.length >= limit) break;
                if (!merged.some((existing) => existing.resourceId === item.resourceId)) {
                    merged.push(item);
                }
            }
            return merged;
        });
    };

    const handleSubmit = async () => {
        if (readOnly || submitting) return;
        if (!validation.valid) {
            setSubmitAttempted(true);
            return;
        }
        setSubmitAttempted(false);
        setSubmitting(true);
        try {
            const result = await createShopImageTasks({
                mode,
                productResourceIds: mode === "tryon" ? [] : productRefs.map((item) => item.resourceId),
                modelResourceId: mode === "tryon" ? modelRef?.resourceId : undefined,
                garmentResourceIds: mode === "tryon" ? garmentRefs.map((item) => item.resourceId) : undefined,
                backgroundResourceId: mode === "background" ? backgroundRef?.resourceId : undefined,
                prompt: prompt.trim(),
                negativePrompt: negativePrompt.trim() || undefined,
                logicalModelId: activeModelMeta.logicalModelId || undefined,
                channelModelId: activeModelMeta.channelModelId || undefined,
                ratio,
                resolution,
                count: effectiveCount,
                idempotencyKey: `si_${nanoid(16)}`,
            });
            message.success(`已创建 ${result.count} 个${modeSpec.label}任务，正在排队生成`);
            await queryClient.invalidateQueries({ queryKey: ["shop-image-records"] });
        } catch (error) {
            if (error instanceof ApiError && error.status === 402) {
                message.error("积分不足，请先前往钱包充值后再发起生成");
            } else {
                message.error(error instanceof Error ? error.message : "提交生图任务失败");
            }
        } finally {
            setSubmitting(false);
        }
    };

    const handleReuseRecord = (record: ShopImageExecutionRecord) => {
        if (readOnly) return;
        const nextMode: ShopImageMode = isShopImageMode(record.mode) ? record.mode : "chat";
        setMode(nextMode);
        setPrompt(record.prompt || "");
        setNegativePrompt(record.negativePrompt || "");
        if (record.ratio) setRatio(record.ratio);
        if (record.resolution) setResolution(record.resolution);

        const refs = parseShopImageInputRefs(record.inputResourcesJson);
        const products: SelectedShopMedia[] = [];
        let nextModel: SelectedShopMedia | null = null;
        const garments: SelectedShopMedia[] = [];
        let nextBg: SelectedShopMedia | null = null;

        for (const ref of refs) {
            const id = resourceIdFromStorageKey(ref.storageKey);
            if (!id) continue;
            if (ref.role === "model") {
                nextModel = makeMediaFromResourceId(id, "复用模特图");
            } else if (ref.role === "garment") {
                garments.push(makeMediaFromResourceId(id, `复用服装 ${garments.length + 1}`));
            } else if (ref.role === "background") {
                nextBg = makeMediaFromResourceId(id, "复用背景图");
            } else {
                products.push(makeMediaFromResourceId(id, `复用素材 ${products.length + 1}`));
            }
        }

        if (nextMode === "tryon") {
            setModelRef(nextModel);
            setGarmentRefs(garments.slice(0, 3));
        } else {
            const maxRefs = SHOP_IMAGE_MODE_MAP[nextMode].maxProductRefs;
            setProductRefs(products.slice(0, Math.max(1, maxRefs)));
            if (nextMode === "background") {
                setBackgroundRef(nextBg);
            }
        }

        if (record.logicalModelId || record.channelModelId) {
            const matched = imageModels.find((option) => {
                const channel = resolveModelChannel(config, option);
                const rawModel = modelOptionName(option);
                const cost = channel.modelCosts?.find((item) => item.model === rawModel);
                return (record.logicalModelId && cost?.logicalModelId === record.logicalModelId) || (record.channelModelId && cost?.channelModelId === record.channelModelId);
            });
            if (matched) setSelectedModel(matched);
        }

        message.success(`已复用「${SHOP_IMAGE_MODE_MAP[nextMode].label}」参数与素材`);
    };

    const handleUseRecordAsReference = (record: ShopImageExecutionRecord) => {
        if (readOnly || !record.resourceId) return;
        const media = makeMediaFromResourceId(record.resourceId, "历史成图");
        if (mode === "tryon") {
            if (!modelRef) {
                setModelRef(media);
                message.success("已填入「模特图」槽位");
            } else if (garmentRefs.length < 3) {
                setGarmentRefs((prev) => [...prev, media]);
                message.success("已添加到「服装图」槽位");
            } else {
                message.warning("模特与服装槽位已满，请先移除 1 张后再添加");
            }
            return;
        }
        const maxRefs = Math.max(1, modeSpec.maxProductRefs);
        if (maxRefs === 1) {
            setProductRefs([media]);
            message.success("已替换为参考图");
            return;
        }
        if (productRefs.length >= maxRefs) {
            message.warning(`最多添加 ${maxRefs} 张参考图，请先移除 1 张`);
            return;
        }
        setProductRefs((prev) => (prev.some((item) => item.resourceId === media.resourceId) ? prev : [...prev, media]));
        message.success("已添加到参考图");
    };

    const insufficientCredits = Boolean(quoteState.data && !quoteState.data.sufficient);
    const submitDisabled = readOnly || submitting || insufficientCredits;
    const showModelError = submitAttempted && validation.missingModel;
    const showGarmentError = submitAttempted && validation.missingGarment;
    const showProductError = submitAttempted && validation.missingProduct;
    const showBackgroundError = submitAttempted && validation.missingBackground;
    const showPromptError = submitAttempted && validation.missingPrompt;

    const countOptions = useMemo(() => {
        if (modeSpec.fixedCount) return [modeSpec.fixedCount];
        const values: number[] = [];
        for (let i = modeSpec.minCount; i <= modeSpec.maxCount; i += 1) values.push(i);
        return values;
    }, [modeSpec]);

    const productSlotLabel = mode === "pattern" ? "实拍印花图" : mode === "background" ? "商品主图" : mode === "three_view" ? "商品/模特参考图" : "参考图";
    const productSlotType: ShopMediaSlotType = mode === "pattern" ? "pattern_source" : "product";
    const productMax = Math.max(1, modeSpec.maxProductRefs);

    return (
        <WorkspacePage fluid scroll={false}>
            <div className="shop-image-page">
                <header className="shop-image-header">
                    <div className="shop-image-header-copy">
                        <h1 className="shop-image-title">电商生图与精细换装</h1>
                        <p className="shop-image-subtitle">对话生图、三视图、精细换装、智能换背景与印花提取，支持实时报价与记录复用。</p>
                    </div>
                    <div className="shop-image-header-actions">
                        <Link to="/shop/detail">
                            <Button size="small" icon={<Layers className="size-3.5" aria-hidden />}>
                                商业详情页
                            </Button>
                        </Link>
                        <Link to="/shop/works">
                            <Button size="small" icon={<FolderOpen className="size-3.5" aria-hidden />}>
                                作品库
                            </Button>
                        </Link>
                    </div>
                </header>

                {readOnly ? (
                    <div className="shop-image-banner" role="alert" data-testid="shop-image-readonly-banner">
                        <div className="shop-image-banner-copy">
                            <Lock className="size-3.5 shrink-0" aria-hidden />
                            <span>当前平台已关闭电商生图功能，页面处于只读模式；仍可浏览与下载已有生图记录。</span>
                        </div>
                    </div>
                ) : null}

                {appliedPresetLabel ? (
                    <div className="shop-image-banner is-preset" role="status">
                        <div className="shop-image-banner-copy">
                            <Sparkles className="size-3.5 shrink-0" style={{ color: "var(--primary)" }} aria-hidden />
                            <span>已应用样片预设「{appliedPresetLabel}」，请补充素材后发起生成。</span>
                        </div>
                        <button
                            type="button"
                            className="shop-image-source-pill"
                            disabled={readOnly}
                            aria-label="关闭预设提示"
                            onClick={() => {
                                if (!readOnly) setAppliedPresetLabel(null);
                            }}
                        >
                            <X className="size-3" aria-hidden />
                        </button>
                    </div>
                ) : null}

                {/* 5 大模式紧凑单行分段条 */}
                <div className="shop-image-modes" role="group" aria-label="选择商业生图模式">
                    {SHOP_IMAGE_MODES.map((spec) => {
                        const Icon = MODE_ICONS[spec.mode];
                        const active = mode === spec.mode;
                        return (
                            <button key={spec.mode} type="button" className="shop-image-mode-tab" disabled={readOnly} aria-pressed={active} data-mode={spec.mode} onClick={() => handleModeChange(spec.mode)}>
                                <span className="shop-image-mode-tab-head">
                                    <span className="shop-image-mode-tab-title">
                                        <Icon className="size-3.5" aria-hidden />
                                        <span>{spec.label}</span>
                                    </span>
                                    {spec.fixedCount ? <span className="shop-image-hint">{spec.fixedCount}张</span> : null}
                                </span>
                                <span className="shop-image-mode-tab-desc">{spec.shortDesc}</span>
                            </button>
                        );
                    })}
                </div>

                <div className="shop-image-layout">
                    {/* 左侧：独立滚动表单 + 吸底报价与生成栏 */}
                    <section className="shop-image-panel shop-image-form-panel" aria-label="参数与素材配置">
                        <div className="shop-image-form-scroll">
                            {mode === "tryon" ? (
                                <>
                                    {/* 换装模式：1 模特（必填，默认姿势库） */}
                                    <div className="shop-image-field">
                                        <div className="shop-image-section-head">
                                            <span className={`shop-image-label${showModelError ? " is-error" : ""}`}>
                                                <PersonStanding className="size-3.5" aria-hidden />
                                                <span>模特图</span>
                                                <span className="shop-image-required-mark" aria-label="必填">
                                                    *
                                                </span>
                                            </span>
                                            <span className="shop-image-hint">{modelRef ? "1 / 1" : "0 / 1"}</span>
                                        </div>
                                        <div className={`shop-image-slot-box${showModelError ? " is-error" : ""}`} data-testid="tryon-model-slot">
                                            <div className="shop-image-slot-grid">
                                                {modelRef ? (
                                                    <div className="shop-image-slot-thumb">
                                                        <img src={modelRef.url || resourceFileUrl(modelRef.resourceId)} alt={modelRef.name} />
                                                        <button type="button" className="shop-image-slot-remove" disabled={readOnly} aria-label="移除模特图" onClick={() => setModelRef(null)}>
                                                            <Trash2 className="size-3" aria-hidden />
                                                        </button>
                                                        <span className="shop-image-slot-name">{modelRef.name}</span>
                                                    </div>
                                                ) : null}
                                                <button type="button" className="shop-image-slot-add" disabled={readOnly} onClick={() => openPicker("model", "模特图", 1, "pose")}>
                                                    <PersonStanding className="size-4" aria-hidden />
                                                    <span>{modelRef ? "更换模特" : "从姿势库选模特"}</span>
                                                </button>
                                            </div>
                                            <div className="shop-image-quick-sources">
                                                <button type="button" className="shop-image-source-pill" disabled={readOnly} onClick={() => openPicker("model", "模特图", 1, "upload")}>
                                                    <Upload className="size-3.5" aria-hidden /> 本地上传
                                                </button>
                                                <Dropdown
                                                    trigger={["click"]}
                                                    disabled={readOnly}
                                                    menu={{
                                                        items: [
                                                            { key: "pose", label: "姿势库", icon: <PersonStanding className="size-3.5" aria-hidden />, onClick: () => openPicker("model", "模特图", 1, "pose") },
                                                            { key: "assets", label: "资产库", icon: <FolderOpen className="size-3.5" aria-hidden />, onClick: () => openPicker("model", "模特图", 1, "assets") },
                                                        ],
                                                    }}
                                                >
                                                    <button type="button" className="shop-image-source-pill" disabled={readOnly}>
                                                        <FolderOpen className="size-3.5" aria-hidden /> 从库选取 <ChevronDown className="size-3" aria-hidden />
                                                    </button>
                                                </Dropdown>
                                            </div>
                                        </div>
                                        {showModelError ? (
                                            <div className="shop-image-error-text" role="alert">
                                                <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                                                <span>请先选择 1 张模特图</span>
                                            </div>
                                        ) : null}
                                    </div>

                                    {/* 换装模式：1~3 服装（必填，默认服装库） */}
                                    <div className="shop-image-field">
                                        <div className="shop-image-section-head">
                                            <span className={`shop-image-label${showGarmentError ? " is-error" : ""}`}>
                                                <Shirt className="size-3.5" aria-hidden />
                                                <span>服装图（1~3 件）</span>
                                                <span className="shop-image-required-mark" aria-label="必填">
                                                    *
                                                </span>
                                            </span>
                                            <span className="shop-image-hint">{garmentRefs.length} / 3</span>
                                        </div>
                                        <div className={`shop-image-slot-box${showGarmentError ? " is-error" : ""}`} data-testid="tryon-garment-slot">
                                            <div className="shop-image-slot-grid">
                                                {garmentRefs.map((item) => (
                                                    <div key={item.resourceId} className="shop-image-slot-thumb">
                                                        <img src={item.url || resourceFileUrl(item.resourceId)} alt={item.name} />
                                                        <button
                                                            type="button"
                                                            className="shop-image-slot-remove"
                                                            disabled={readOnly}
                                                            aria-label={`移除 ${item.name}`}
                                                            onClick={() => setGarmentRefs((prev) => prev.filter((entry) => entry.resourceId !== item.resourceId))}
                                                        >
                                                            <Trash2 className="size-3" aria-hidden />
                                                        </button>
                                                        <span className="shop-image-slot-name">{item.name}</span>
                                                    </div>
                                                ))}
                                                {garmentRefs.length < 3 ? (
                                                    <button type="button" className="shop-image-slot-add" disabled={readOnly} onClick={() => openPicker("garment", "服装图", 3 - garmentRefs.length, "garment")}>
                                                        <Shirt className="size-4" aria-hidden />
                                                        <span>从服装库选服装</span>
                                                    </button>
                                                ) : null}
                                            </div>
                                            <div className="shop-image-quick-sources">
                                                <button type="button" className="shop-image-source-pill" disabled={readOnly || garmentRefs.length >= 3} onClick={() => openPicker("garment", "服装图", Math.max(1, 3 - garmentRefs.length), "upload")}>
                                                    <Upload className="size-3.5" aria-hidden /> 本地上传
                                                </button>
                                                <Dropdown
                                                    trigger={["click"]}
                                                    disabled={readOnly || garmentRefs.length >= 3}
                                                    menu={{
                                                        items: [
                                                            { key: "garment", label: "服装库", icon: <Shirt className="size-3.5" aria-hidden />, onClick: () => openPicker("garment", "服装图", Math.max(1, 3 - garmentRefs.length), "garment") },
                                                            { key: "assets", label: "资产库", icon: <FolderOpen className="size-3.5" aria-hidden />, onClick: () => openPicker("garment", "服装图", Math.max(1, 3 - garmentRefs.length), "assets") },
                                                        ],
                                                    }}
                                                >
                                                    <button type="button" className="shop-image-source-pill" disabled={readOnly || garmentRefs.length >= 3}>
                                                        <FolderOpen className="size-3.5" aria-hidden /> 从库选取 <ChevronDown className="size-3" aria-hidden />
                                                    </button>
                                                </Dropdown>
                                            </div>
                                        </div>
                                        {showGarmentError ? (
                                            <div className="shop-image-error-text" role="alert">
                                                <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                                                <span>请至少添加 1 张服装图（最多 3 张）</span>
                                            </div>
                                        ) : null}
                                    </div>
                                </>
                            ) : (
                                /* 对话 / 三视图 / 换背景 / 印花提取 主参考图槽位 */
                                <div className="shop-image-field">
                                    <div className="shop-image-section-head">
                                        <span className={`shop-image-label${showProductError ? " is-error" : ""}`}>
                                            <ImageIcon className="size-3.5" aria-hidden />
                                            <span>{productSlotLabel}</span>
                                            <span className="shop-image-required-mark" aria-label="必填">
                                                *
                                            </span>
                                        </span>
                                        <span className="shop-image-hint">
                                            {productRefs.length} / {productMax}
                                        </span>
                                    </div>
                                    <div className={`shop-image-slot-box${showProductError ? " is-error" : ""}`}>
                                        <div className="shop-image-slot-grid">
                                            {productRefs.map((item) => (
                                                <div key={item.resourceId} className="shop-image-slot-thumb">
                                                    <img src={item.url || resourceFileUrl(item.resourceId)} alt={item.name} />
                                                    <button
                                                        type="button"
                                                        className="shop-image-slot-remove"
                                                        disabled={readOnly}
                                                        aria-label={`移除 ${item.name}`}
                                                        onClick={() => setProductRefs((prev) => prev.filter((entry) => entry.resourceId !== item.resourceId))}
                                                    >
                                                        <Trash2 className="size-3" aria-hidden />
                                                    </button>
                                                    <span className="shop-image-slot-name">{item.name}</span>
                                                </div>
                                            ))}
                                            {productRefs.length < productMax ? (
                                                <button type="button" className="shop-image-slot-add" disabled={readOnly} onClick={() => openPicker(productSlotType, productSlotLabel, productMax - productRefs.length)}>
                                                    <Plus className="size-4" aria-hidden />
                                                    <span>添加图片</span>
                                                </button>
                                            ) : null}
                                        </div>
                                        <div className="shop-image-quick-sources">
                                            <button type="button" className="shop-image-source-pill" disabled={readOnly} onClick={() => openPicker(productSlotType, productSlotLabel, Math.max(1, productMax - productRefs.length), "upload")}>
                                                <Upload className="size-3.5" aria-hidden /> 本地上传
                                            </button>
                                            <Dropdown
                                                trigger={["click"]}
                                                disabled={readOnly}
                                                menu={{
                                                    items: [
                                                        {
                                                            key: "assets",
                                                            label: "资产库",
                                                            icon: <FolderOpen className="size-3.5" aria-hidden />,
                                                            onClick: () => openPicker(productSlotType, productSlotLabel, Math.max(1, productMax - productRefs.length), "assets"),
                                                        },
                                                        {
                                                            key: "pose",
                                                            label: "姿势库",
                                                            icon: <PersonStanding className="size-3.5" aria-hidden />,
                                                            onClick: () => openPicker(productSlotType, productSlotLabel, Math.max(1, productMax - productRefs.length), "pose"),
                                                        },
                                                        {
                                                            key: "garment",
                                                            label: "服装库",
                                                            icon: <Shirt className="size-3.5" aria-hidden />,
                                                            onClick: () => openPicker(productSlotType, productSlotLabel, Math.max(1, productMax - productRefs.length), "garment"),
                                                        },
                                                    ],
                                                }}
                                            >
                                                <button type="button" className="shop-image-source-pill" disabled={readOnly}>
                                                    <FolderOpen className="size-3.5" aria-hidden /> 从库选取 <ChevronDown className="size-3" aria-hidden />
                                                </button>
                                            </Dropdown>
                                        </div>
                                    </div>
                                    {showProductError ? (
                                        <div className="shop-image-error-text" role="alert">
                                            <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                                            <span>请先上传或选择{productSlotLabel}</span>
                                        </div>
                                    ) : null}
                                    {mode === "three_view" ? (
                                        <div className="shop-image-three-view-badges" aria-label="三视图固定输出视角">
                                            <span className="shop-image-hint">固定输出：</span>
                                            {SHOP_THREE_VIEW_LABELS.map((label) => (
                                                <span key={label} className="shop-image-view-pill">
                                                    {label}
                                                </span>
                                            ))}
                                        </div>
                                    ) : null}
                                </div>
                            )}

                            {/* 智能换背景：背景参考图（可选，若无背景词则必填） */}
                            {mode === "background" ? (
                                <div className="shop-image-field">
                                    <div className="shop-image-section-head">
                                        <span className={`shop-image-label${showBackgroundError ? " is-error" : ""}`}>
                                            <Eraser className="size-3.5" aria-hidden />
                                            <span>背景参考图（与背景描述二选一）</span>
                                        </span>
                                        <span className="shop-image-hint">{backgroundRef ? "1 / 1" : "0 / 1"}</span>
                                    </div>
                                    <div className={`shop-image-slot-box${showBackgroundError ? " is-error" : ""}`}>
                                        <div className="shop-image-slot-grid">
                                            {backgroundRef ? (
                                                <div className="shop-image-slot-thumb">
                                                    <img src={backgroundRef.url || resourceFileUrl(backgroundRef.resourceId)} alt={backgroundRef.name} />
                                                    <button type="button" className="shop-image-slot-remove" disabled={readOnly} aria-label="移除背景图" onClick={() => setBackgroundRef(null)}>
                                                        <Trash2 className="size-3" aria-hidden />
                                                    </button>
                                                    <span className="shop-image-slot-name">{backgroundRef.name}</span>
                                                </div>
                                            ) : null}
                                            <button type="button" className="shop-image-slot-add" disabled={readOnly} onClick={() => openPicker("background", "背景参考图", 1, "upload")}>
                                                <Plus className="size-4" aria-hidden />
                                                <span>{backgroundRef ? "更换背景" : "上传背景图"}</span>
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            ) : null}

                            {/* 提示词 */}
                            <div className="shop-image-field">
                                <div className="shop-image-section-head">
                                    <span className={`shop-image-label${showPromptError ? " is-error" : ""}`}>
                                        <span>{modeSpec.promptLabel}</span>
                                        {modeSpec.promptRequired ? (
                                            <span className="shop-image-required-mark" aria-label="必填">
                                                *
                                            </span>
                                        ) : null}
                                    </span>
                                    <span className="shop-image-hint">{prompt.length} / 4000</span>
                                </div>
                                <Input.TextArea rows={3} maxLength={4000} disabled={readOnly} value={prompt} status={showPromptError ? "error" : undefined} placeholder={modeSpec.promptPlaceholder} onChange={(event) => setPrompt(event.target.value)} />
                            </div>

                            <div className="shop-image-field">
                                <span className="shop-image-label">反向提示词（可选）</span>
                                <Input disabled={readOnly} value={negativePrompt} placeholder="例如：模糊、畸变、水印、杂乱背景、多余手指..." onChange={(event) => setNegativePrompt(event.target.value)} />
                            </div>

                            {/* 模型选择 */}
                            <div className="shop-image-field">
                                <span className="shop-image-label">图片模型</span>
                                <Select
                                    disabled={readOnly}
                                    value={selectedModel || undefined}
                                    placeholder={imageModels.length ? "选择生图模型" : "暂无可用图片模型，请在设置中配置"}
                                    options={imageModels.map((option) => ({
                                        value: option,
                                        label: modelDisplayName(config, option),
                                    }))}
                                    onChange={setSelectedModel}
                                />
                            </div>

                            {/* 比例 */}
                            <div className="shop-image-field">
                                <span className="shop-image-label">画面比例</span>
                                <div className="shop-image-chip-row" role="group" aria-label="画面比例">
                                    {SHOP_RATIO_OPTIONS.map((item) => (
                                        <button key={item} type="button" className="shop-image-chip" disabled={readOnly} aria-pressed={ratio === item} onClick={() => setRatio(item)}>
                                            {item}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* 清晰度 */}
                            <div className="shop-image-field">
                                <span className="shop-image-label">清晰度 / 质量</span>
                                <div className="shop-image-chip-row" role="group" aria-label="清晰度">
                                    {SHOP_RESOLUTION_OPTIONS.map((item) => (
                                        <button key={item.value} type="button" className="shop-image-chip" disabled={readOnly} aria-pressed={resolution === item.value} onClick={() => setResolution(item.value)}>
                                            {item.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* 生成数量 */}
                            <div className="shop-image-field">
                                <div className="shop-image-section-head">
                                    <span className="shop-image-label">生成张数</span>
                                    {modeSpec.fixedCount ? (
                                        <span className="shop-image-hint">三视图固定输出正/侧/背 3 张</span>
                                    ) : (
                                        <span className="shop-image-hint">
                                            支持 {modeSpec.minCount}~{modeSpec.maxCount} 张
                                        </span>
                                    )}
                                </div>
                                <div className="shop-image-chip-row" role="group" aria-label="生成张数">
                                    {countOptions.map((item) => (
                                        <button key={item} type="button" className="shop-image-chip" disabled={readOnly || Boolean(modeSpec.fixedCount)} aria-pressed={effectiveCount === item} onClick={() => setCount(item)}>
                                            {item} 张
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>

                        {/* 吸底报价与提交栏 */}
                        <div className="shop-image-submit-footer">
                            <div className={`shop-image-quote-bar${insufficientCredits ? " is-insufficient" : ""}`} data-testid="shop-image-quote-bar">
                                <div className="shop-image-quote-row">
                                    <span className="shop-image-quote-total">
                                        <Coins className="size-4" aria-hidden />
                                        <span>{quoteState.loading ? "正在计算报价..." : quoteState.data ? `预计 ${formatCredits(quoteState.data.totalMicrocredits, 6)} 积分` : "等待选择模型后报价"}</span>
                                    </span>
                                    {insufficientCredits ? (
                                        <Button size="small" type="primary" danger icon={<Wallet className="size-3.5" aria-hidden />} onClick={() => openWorkspaceWallet({ tab: "topup", category: "credits" })}>
                                            积分不足，去充值
                                        </Button>
                                    ) : (
                                        <Button size="small" type="text" icon={<Wallet className="size-3.5" aria-hidden />} onClick={() => openWorkspaceWallet()}>
                                            钱包
                                        </Button>
                                    )}
                                </div>
                                <div className="shop-image-quote-meta">
                                    {quoteState.data ? (
                                        <>
                                            <span>单价 {formatCredits(quoteState.data.unitMicrocredits, 6)}</span>
                                            <span>·</span>
                                            <span>产出 {quoteState.data.outputCount} 张</span>
                                            <span>·</span>
                                            <span>余额 {formatCredits(quoteState.data.availableMicrocredits, 6)}</span>
                                        </>
                                    ) : quoteState.error ? (
                                        <span style={{ color: "var(--si-danger)" }}>{quoteState.error}</span>
                                    ) : (
                                        <span>选择模型后自动计算预估积分</span>
                                    )}
                                </div>
                            </div>

                            {!readOnly && submitAttempted && validation.errors.length > 0 ? (
                                <div className="shop-image-error-text" role="alert" data-testid="shop-image-validation-hint">
                                    <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                                    <span>{validation.errors[0]}</span>
                                </div>
                            ) : null}

                            <Button type="primary" size="large" block icon={<Sparkles className="size-4" aria-hidden />} loading={submitting} disabled={submitDisabled} data-testid="shop-image-submit-btn" onClick={() => void handleSubmit()}>
                                {readOnly ? "只读模式（功能已关闭）" : insufficientCredits ? "余额不足，请先充值" : `开始生成（${effectiveCount} 张）`}
                            </Button>
                        </div>
                    </section>

                    {/* 右侧：生图记录瀑布流与一键复用 */}
                    <ShopImageRecordsPanel
                        readOnly={readOnly}
                        onReuse={handleReuseRecord}
                        onUseAsReference={handleUseRecordAsReference}
                        onSendToDetail={(resourceId) => navigate(`/shop/detail?sourceImageId=${encodeURIComponent(resourceId)}`)}
                        onSendToVideo={(resourceId) => navigate(`/shop/video?sourceImageId=${encodeURIComponent(resourceId)}`)}
                    />
                </div>

                <ShopMediaPickerModal
                    open={picker.open}
                    slotType={picker.slotType}
                    slotLabel={picker.slotLabel}
                    maxSelect={picker.maxSelect}
                    defaultTab={picker.defaultTab}
                    onClose={() => setPicker((prev) => ({ ...prev, open: false }))}
                    onSelect={handlePickerSelect}
                />
            </div>
        </WorkspacePage>
    );
}
