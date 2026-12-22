import { useMutation, useQuery } from "@tanstack/react-query";
import { App, Button, Input, Select, Skeleton, Tag, Tooltip } from "antd";
import { CalendarPlus, Film, ImagePlus, Plus, Save, Search, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { Callout } from "@/components/ui/product/callout";
import { EmptyState } from "@/components/ui/product/empty-state";
import { formatCredits } from "@/constant/credits";
import { getMarketingPlatformMeta, MARKETING_MAX_IMAGES, MARKETING_MAX_VIDEOS, type IncomingMarketingMedia } from "@/lib/marketing-navigation";
import { getModelCatalog } from "@/services/api/logical-models";
import {
    adaptMarketingCampaign,
    createMarketingCampaign,
    deleteMarketingCampaign,
    parseMarketingDraftTags,
    parseMarketingPlatformRules,
    saveMarketingDraft,
    updateMarketingCampaign,
    type MarketingAssetInput,
    type MarketingCampaignDetail,
    type MarketingPlatformConfig,
    type MarketingPlatformDraft,
} from "@/services/api/marketing";
import { resourceFileUrl } from "@/services/api/resources";
import { quoteShopAction } from "@/services/api/shop-image";
import { useUserStore } from "@/stores/use-user-store";

import { MarketingAssetPickerModal, type PickedMarketingAsset } from "./asset-picker-modal";
import { countRunes, formatMarketingDateTime } from "./marketing-shared";

export interface CampaignsTabProps {
    campaigns: MarketingCampaignDetail[];
    campaignsLoading: boolean;
    platforms: MarketingPlatformConfig[];
    readOnly: boolean;
    incomingMedia: IncomingMarketingMedia | null;
    onClearIncomingMedia: () => void;
    onRefreshCampaigns: () => void;
    onOpenScheduleModal: (options: { campaignId: string; platformKey: string; payload?: Record<string, unknown> }) => void;
}

interface TextModelOption {
    value: string;
    label: string;
    logicalModelId?: string;
    channelModelId?: string;
}

interface DraftEditorState {
    title: string;
    content: string;
    tagsText: string;
    coverResourceId: string;
}

function buildDraftEditorState(draft?: MarketingPlatformDraft): DraftEditorState {
    if (!draft) {
        return { title: "", content: "", tagsText: "", coverResourceId: "" };
    }
    return {
        title: draft.title ?? "",
        content: draft.content ?? "",
        tagsText: parseMarketingDraftTags(draft.tagsJson).join(", "),
        coverResourceId: draft.coverResourceId ?? "",
    };
}

function splitTagsInput(raw: string): string[] {
    return Array.from(
        new Set(
            raw
                .split(/[,，\s#]+/)
                .map((item) => item.trim())
                .filter(Boolean),
        ),
    );
}

export function CampaignsTab({ campaigns, campaignsLoading, platforms, readOnly, incomingMedia, onClearIncomingMedia, onRefreshCampaigns, onOpenScheduleModal }: CampaignsTabProps) {
    const { message } = App.useApp();
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);

    const [searchText, setSearchText] = useState("");
    const [selectedCampaignId, setSelectedCampaignId] = useState<string>("");
    const [createModalOpen, setCreateModalOpen] = useState(false);
    const [newTitle, setNewTitle] = useState("");
    const [newSummary, setNewSummary] = useState("");
    const [deleteTarget, setDeleteTarget] = useState<MarketingCampaignDetail | null>(null);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);

    // Selected campaign editable state
    const [editTitle, setEditTitle] = useState("");
    const [editSummary, setEditSummary] = useState("");
    const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>([]);
    const [selectedModelId, setSelectedModelId] = useState<string>("");
    const [activeDraftPlatform, setActiveDraftPlatform] = useState<string>("");
    const [draftEdits, setDraftEdits] = useState<Record<string, DraftEditorState>>({});
    const [lastAdaptReceipt, setLastAdaptReceipt] = useState<string>("");

    // Load available text models for optional override + live quote
    const modelCatalogQuery = useQuery({
        queryKey: ["marketing-text-model-catalog"],
        queryFn: () => getModelCatalog(),
        staleTime: 60_000,
    });

    const textModelOptions = useMemo<TextModelOption[]>(() => {
        const catalog = modelCatalogQuery.data;
        if (!catalog) return [];
        const options: TextModelOption[] = [];
        if (Array.isArray(catalog.models)) {
            for (const model of catalog.models) {
                if (model.capability === "text" && model.available) {
                    options.push({
                        value: model.id,
                        label: model.name || model.code,
                        logicalModelId: model.id,
                    });
                }
            }
        }
        if (Array.isArray(catalog.channels)) {
            for (const channel of catalog.channels) {
                for (const model of channel.models ?? []) {
                    if (model.capability === "text" && model.available) {
                        options.push({
                            value: model.id,
                            label: `${model.displayName || model.modelKey}${channel.displayName || channel.name ? ` · ${channel.displayName || channel.name}` : ""}`,
                            channelModelId: model.id,
                        });
                    }
                }
            }
        }
        return options;
    }, [modelCatalogQuery.data]);

    const filteredCampaigns = useMemo(() => {
        const kw = searchText.trim().toLowerCase();
        if (!kw) return campaigns;
        return campaigns.filter((item) => item.title.toLowerCase().includes(kw) || (item.productSummary ?? "").toLowerCase().includes(kw));
    }, [campaigns, searchText]);

    useEffect(() => {
        if (!selectedCampaignId && campaigns.length > 0) {
            setSelectedCampaignId(campaigns[0].id);
        } else if (selectedCampaignId && !campaigns.some((item) => item.id === selectedCampaignId)) {
            setSelectedCampaignId(campaigns[0]?.id || "");
        }
    }, [campaigns, selectedCampaignId]);

    const selectedCampaign = useMemo(() => campaigns.find((item) => item.id === selectedCampaignId) ?? null, [campaigns, selectedCampaignId]);

    useEffect(() => {
        if (!selectedCampaign) {
            setEditTitle("");
            setEditSummary("");
            setDraftEdits({});
            return;
        }
        setEditTitle(selectedCampaign.title);
        setEditSummary(selectedCampaign.productSummary ?? "");
        const nextEdits: Record<string, DraftEditorState> = {};
        for (const platform of platforms) {
            const draft = selectedCampaign.drafts.find((item) => item.platformKey === platform.platformKey);
            nextEdits[platform.platformKey] = buildDraftEditorState(draft);
        }
        for (const draft of selectedCampaign.drafts) {
            if (!nextEdits[draft.platformKey]) {
                nextEdits[draft.platformKey] = buildDraftEditorState(draft);
            }
        }
        setDraftEdits(nextEdits);
        setLastAdaptReceipt("");

        const draftPlatformKeys = selectedCampaign.drafts.map((item) => item.platformKey);
        if (selectedPlatforms.length === 0 && platforms.length > 0) {
            setSelectedPlatforms(draftPlatformKeys.length > 0 ? draftPlatformKeys : platforms.slice(0, 3).map((item) => item.platformKey));
        }
        if (!activeDraftPlatform || (!platforms.some((p) => p.platformKey === activeDraftPlatform) && !draftPlatformKeys.includes(activeDraftPlatform))) {
            setActiveDraftPlatform(draftPlatformKeys[0] || platforms[0]?.platformKey || "");
        }
        // Intentionally sync only when switching campaign or platform list updates.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedCampaign?.id, selectedCampaign?.updatedAt, platforms.length]);

    const activeModelOption = useMemo(() => textModelOptions.find((item) => item.value === selectedModelId) ?? null, [textModelOptions, selectedModelId]);

    const quoteQuery = useQuery({
        queryKey: ["marketing-adapt-quote", selectedCampaign?.id, selectedPlatforms.join(","), selectedModelId],
        queryFn: ({ signal }) => {
            if (!selectedCampaign || selectedPlatforms.length === 0) return null;
            return quoteShopAction(
                {
                    capability: "text",
                    logicalModelId: activeModelOption?.logicalModelId,
                    channelModelId: activeModelOption?.channelModelId,
                    scene: "marketing_adapt",
                    units: 1,
                    params: {
                        prompt: `${selectedCampaign.title}\n${selectedCampaign.productSummary ?? ""}\nplatforms:${selectedPlatforms.join(",")}`,
                        max_tokens: 2048,
                    },
                },
                signal,
            );
        },
        enabled: !readOnly && Boolean(selectedCampaign) && selectedPlatforms.length > 0 && Boolean(activeModelOption),
        retry: false,
    });

    const createMutation = useMutation({
        mutationFn: (payload: { title: string; productSummary?: string; assets?: MarketingAssetInput[] }) =>
            createMarketingCampaign({
                title: payload.title.trim(),
                productSummary: payload.productSummary?.trim() || "",
                assets: payload.assets,
            }),
        onSuccess: (created) => {
            message.success("已创建营销主题包");
            setCreateModalOpen(false);
            setNewTitle("");
            setNewSummary("");
            setSelectedCampaignId(created.id);
            onRefreshCampaigns();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "创建主题包失败");
        },
    });

    const createFromIncomingMutation = useMutation({
        mutationFn: async (incoming: IncomingMarketingMedia) => {
            const assets: MarketingAssetInput[] = incoming.resourceIds.map((resourceId, index) => ({
                resourceId,
                kind: incoming.kind,
                sortOrder: index,
            }));
            return createMarketingCampaign({
                title: incoming.title || `来自${incoming.source || "作品库"}的营销素材`,
                productSummary: incoming.summary || "",
                source: incoming.source ? { source: incoming.source } : undefined,
                assets,
            });
        },
        onSuccess: (created) => {
            message.success(`已带入 ${created.assets.length} 项素材并创建主题包`);
            setSelectedCampaignId(created.id);
            onClearIncomingMedia();
            onRefreshCampaigns();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "创建带入主题包失败");
        },
    });

    const updateCampaignMutation = useMutation({
        mutationFn: async (payload: { id: string; title?: string; productSummary?: string; assets?: MarketingAssetInput[]; replaceAssets?: boolean }) =>
            updateMarketingCampaign(payload.id, {
                title: payload.title,
                productSummary: payload.productSummary,
                assets: payload.assets,
                replaceAssets: payload.replaceAssets,
            }),
        onSuccess: () => {
            message.success("已保存主题包信息");
            onRefreshCampaigns();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "保存主题包失败");
        },
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => deleteMarketingCampaign(id),
        onSuccess: () => {
            message.success("已删除营销主题包");
            setDeleteTarget(null);
            onRefreshCampaigns();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "删除主题包失败");
        },
    });

    const adaptMutation = useMutation({
        mutationFn: async () => {
            if (!selectedCampaign) throw new Error("请先选择或创建主题包");
            if (selectedPlatforms.length === 0) throw new Error("请至少选择一个目标发布平台");
            return adaptMarketingCampaign(selectedCampaign.id, {
                platforms: selectedPlatforms,
                modelId: selectedModelId || undefined,
            });
        },
        onSuccess: (result) => {
            setDraftEdits((prev) => {
                const next = { ...prev };
                for (const draft of result.drafts) {
                    next[draft.platformKey] = buildDraftEditorState(draft);
                }
                return next;
            });
            if (result.drafts[0]) {
                setActiveDraftPlatform(result.drafts[0].platformKey);
            }
            const billingText = creditsEnabled ? `实扣 ${formatCredits(result.actualMicrocredits)} 积分${result.refundedMicrocredits > 0 ? `（退回 ${formatCredits(result.refundedMicrocredits)}）` : ""}` : "积分计费未开启";
            setLastAdaptReceipt(`已生成 ${result.drafts.length} 个平台草稿 · ${billingText}`);
            message.success(`AI 一键改编完成，已更新 ${result.drafts.length} 个平台草稿`);
            onRefreshCampaigns();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "AI 改编失败，请检查后台模型配置或稍后重试");
        },
    });

    const saveDraftMutation = useMutation({
        mutationFn: async (platformKey: string) => {
            if (!selectedCampaign) throw new Error("请先选择主题包");
            const edit = draftEdits[platformKey] ?? { title: "", content: "", tagsText: "", coverResourceId: "" };
            return saveMarketingDraft(selectedCampaign.id, platformKey, {
                title: edit.title.trim(),
                content: edit.content.trim(),
                tags: splitTagsInput(edit.tagsText),
                coverResourceId: edit.coverResourceId.trim(),
            });
        },
        onSuccess: (saved) => {
            setDraftEdits((prev) => ({
                ...prev,
                [saved.platformKey]: buildDraftEditorState(saved),
            }));
            message.success(`已保存「${getMarketingPlatformMeta(saved.platformKey).label}」草稿`);
            onRefreshCampaigns();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "保存平台草稿失败");
        },
    });

    const togglePlatform = (key: string) => {
        setSelectedPlatforms((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]));
    };

    const handleAddAssets = (picked: PickedMarketingAsset[]) => {
        if (!selectedCampaign || picked.length === 0) return;
        const nextAssets: MarketingAssetInput[] = [
            ...selectedCampaign.assets.map((asset, index) => ({
                resourceId: asset.resourceId,
                kind: asset.kind,
                sortOrder: index,
            })),
            ...picked.map((item, idx) => ({
                resourceId: item.resourceId,
                kind: item.kind,
                sortOrder: selectedCampaign.assets.length + idx,
            })),
        ];
        updateCampaignMutation.mutate({
            id: selectedCampaign.id,
            assets: nextAssets,
            replaceAssets: true,
        });
    };

    const handleRemoveAsset = (resourceId: string) => {
        if (!selectedCampaign) return;
        const nextAssets: MarketingAssetInput[] = selectedCampaign.assets
            .filter((asset) => asset.resourceId !== resourceId)
            .map((asset, index) => ({
                resourceId: asset.resourceId,
                kind: asset.kind,
                sortOrder: index,
            }));
        updateCampaignMutation.mutate({
            id: selectedCampaign.id,
            assets: nextAssets,
            replaceAssets: true,
        });
    };

    const draftTabPlatforms = useMemo(() => {
        const keys = new Set<string>(selectedPlatforms);
        for (const draft of selectedCampaign?.drafts ?? []) {
            keys.add(draft.platformKey);
        }
        return platforms.filter((platform) => keys.has(platform.platformKey));
    }, [platforms, selectedPlatforms, selectedCampaign]);

    const currentPlatformConfig = useMemo(() => platforms.find((item) => item.platformKey === activeDraftPlatform) ?? null, [platforms, activeDraftPlatform]);
    const currentRules = useMemo(() => parseMarketingPlatformRules(currentPlatformConfig?.rulesJson), [currentPlatformConfig]);
    const currentDraftEdit = draftEdits[activeDraftPlatform] ?? { title: "", content: "", tagsText: "", coverResourceId: "" };
    const currentTags = useMemo(() => splitTagsInput(currentDraftEdit.tagsText), [currentDraftEdit.tagsText]);
    const currentImageAssets = useMemo(() => (selectedCampaign?.assets ?? []).filter((asset) => asset.kind !== "video"), [selectedCampaign]);

    return (
        <div className="flex flex-col gap-4">
            {incomingMedia ? (
                <Callout
                    tone="info"
                    title={`检测到来自${incomingMedia.source || "作品库/封面工作室"}的 ${incomingMedia.resourceIds.length} 项${incomingMedia.kind === "video" ? "视频" : "图片"}素材`}
                    action={
                        <div className="flex flex-wrap items-center gap-2">
                            {!readOnly ? (
                                <Button size="small" type="primary" icon={<Plus className="size-3.5" aria-hidden="true" />} loading={createFromIncomingMutation.isPending} onClick={() => createFromIncomingMutation.mutate(incomingMedia)}>
                                    一键创建主题包
                                </Button>
                            ) : null}
                            <Button size="small" onClick={onClearIncomingMedia}>
                                忽略
                            </Button>
                        </div>
                    }
                >
                    <div className="mt-2 flex flex-col gap-2">
                        {incomingMedia.truncatedCount > 0 ? (
                            <span className="text-[12px] text-status-warning">
                                单个主题包最多支持 {incomingMedia.kind === "video" ? `${MARKETING_MAX_VIDEOS} 个视频` : `${MARKETING_MAX_IMAGES} 张图片`}，已自动截取前 {incomingMedia.resourceIds.length} 项（忽略 {incomingMedia.truncatedCount} 项）。
                            </span>
                        ) : null}
                        <div className="flex flex-wrap gap-2">
                            {incomingMedia.resourceIds.map((rid) => (
                                <div key={rid} className="size-14 overflow-hidden rounded-lg border border-border bg-surface-card">
                                    {incomingMedia.kind === "video" ? (
                                        <video src={resourceFileUrl(rid)} muted preload="metadata" className="h-full w-full object-cover" />
                                    ) : (
                                        <img src={resourceFileUrl(rid)} alt={rid} className="h-full w-full object-cover" />
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                </Callout>
            ) : null}

            <div className="mkt-campaigns-grid">
                {/* 左侧主题包列表 */}
                <section className="mkt-panel">
                    <div className="mkt-panel-header">
                        <div>
                            <h2 className="mkt-panel-title">营销主题包</h2>
                            <p className="mkt-panel-desc">共 {campaigns.length} 个主题包</p>
                        </div>
                        {!readOnly ? (
                            <Button type="primary" size="small" icon={<Plus className="size-3.5" aria-hidden="true" />} onClick={() => setCreateModalOpen(true)}>
                                新建
                            </Button>
                        ) : null}
                    </div>

                    <Input allowClear size="small" prefix={<Search className="size-3.5 text-muted-foreground" aria-hidden="true" />} placeholder="搜索主题包标题或摘要" value={searchText} onChange={(event) => setSearchText(event.target.value)} />

                    {campaignsLoading ? (
                        <Skeleton active paragraph={{ rows: 4 }} />
                    ) : filteredCampaigns.length === 0 ? (
                        <EmptyState
                            size="compact"
                            title="暂无营销主题包"
                            description={readOnly ? "当前工作台处于只读模式，暂无历史主题包。" : "点击右上角「新建」或从作品库/封面工作室带入素材。"}
                            action={
                                !readOnly ? (
                                    <Button type="primary" size="small" icon={<Plus className="size-3.5" aria-hidden="true" />} onClick={() => setCreateModalOpen(true)}>
                                        新建主题包
                                    </Button>
                                ) : undefined
                            }
                        />
                    ) : (
                        <div className="mkt-campaign-list">
                            {filteredCampaigns.map((item) => {
                                const isSelected = item.id === selectedCampaignId;
                                return (
                                    <div
                                        key={item.id}
                                        className={`mkt-campaign-item ${isSelected ? "is-selected" : ""}`}
                                        role="button"
                                        tabIndex={0}
                                        onClick={() => setSelectedCampaignId(item.id)}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter" || e.key === " ") {
                                                e.preventDefault();
                                                setSelectedCampaignId(item.id);
                                            }
                                        }}
                                    >
                                        <div className="flex items-start justify-between gap-2">
                                            <span className="line-clamp-2 text-[13px] font-semibold text-foreground">{item.title}</span>
                                            {!readOnly ? (
                                                <Button
                                                    size="small"
                                                    type="text"
                                                    danger
                                                    icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                                                    aria-label={`删除主题包 ${item.title}`}
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        setDeleteTarget(item);
                                                    }}
                                                />
                                            ) : null}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                                            <span>{item.assets.length} 素材</span>
                                            <span>·</span>
                                            <span>{item.drafts.length} 平台草稿</span>
                                            <span>·</span>
                                            <span className="tabular-nums">{formatMarketingDateTime(item.updatedAt)}</span>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>

                {/* 右侧改编与多平台草稿编辑器 */}
                <section className="mkt-panel">
                    {!selectedCampaign ? (
                        <EmptyState
                            title="请选择或创建营销主题包"
                            description="选择左侧主题包后，可管理图片/视频素材、勾选目标平台并执行 AI 一键改编。"
                            action={
                                !readOnly ? (
                                    <Button type="primary" icon={<Plus className="size-3.5" aria-hidden="true" />} onClick={() => setCreateModalOpen(true)}>
                                        新建主题包
                                    </Button>
                                ) : undefined
                            }
                        />
                    ) : (
                        <>
                            <div className="mkt-panel-header">
                                <div className="min-w-0 flex-1">
                                    <h2 className="mkt-panel-title truncate">{selectedCampaign.title}</h2>
                                    <p className="mkt-panel-desc">创建于 {formatMarketingDateTime(selectedCampaign.createdAt)} · 可一键改编至 9 大主流平台</p>
                                </div>
                                {!readOnly ? (
                                    <Button
                                        size="small"
                                        icon={<Save className="size-3.5" aria-hidden="true" />}
                                        loading={updateCampaignMutation.isPending}
                                        onClick={() =>
                                            updateCampaignMutation.mutate({
                                                id: selectedCampaign.id,
                                                title: editTitle.trim() || selectedCampaign.title,
                                                productSummary: editSummary.trim(),
                                            })
                                        }
                                    >
                                        保存基础信息
                                    </Button>
                                ) : null}
                            </div>

                            {/* 基础信息 */}
                            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                <div className="flex flex-col gap-1">
                                    <label className="text-[12px] font-medium text-muted-foreground">主题包标题</label>
                                    <Input maxLength={200} disabled={readOnly} value={editTitle} onChange={(event) => setEditTitle(event.target.value)} />
                                </div>
                                <div className="flex flex-col gap-1">
                                    <label className="text-[12px] font-medium text-muted-foreground">产品卖点与内容摘要</label>
                                    <Input.TextArea rows={2} disabled={readOnly} placeholder="填写核心卖点、受众场景、价格或活动利益点，供 AI 改编生成各平台文案" value={editSummary} onChange={(event) => setEditSummary(event.target.value)} />
                                </div>
                            </div>

                            {/* 媒体素材 */}
                            <div className="flex flex-col gap-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-[13px] font-semibold text-foreground">
                                        主题素材（{selectedCampaign.assets.length} 项 · 最多 {MARKETING_MAX_IMAGES} 图或 {MARKETING_MAX_VIDEOS} 视频）
                                    </span>
                                    {!readOnly ? (
                                        <Button size="small" icon={<ImagePlus className="size-3.5" aria-hidden="true" />} onClick={() => setAssetPickerOpen(true)}>
                                            添加素材
                                        </Button>
                                    ) : null}
                                </div>

                                {selectedCampaign.assets.length === 0 ? (
                                    <div className="rounded-xl border border-dashed border-border bg-surface-secondary px-4 py-6 text-center text-[12px] text-muted-foreground">尚未关联媒体素材。可点击右上角「添加素材」，或从作品库/封面工作室带入。</div>
                                ) : (
                                    <div className="mkt-asset-grid">
                                        {selectedCampaign.assets.map((asset) => {
                                            const isVideo = asset.kind === "video";
                                            return (
                                                <div key={asset.id || asset.resourceId} className="mkt-asset-tile">
                                                    {isVideo ? <video src={resourceFileUrl(asset.resourceId)} muted preload="metadata" /> : <img src={resourceFileUrl(asset.resourceId)} alt={asset.resourceId} loading="lazy" />}
                                                    <span className="mkt-asset-badge">{isVideo ? <Film className="inline size-2.5" aria-hidden="true" /> : "图"}</span>
                                                    {!readOnly ? (
                                                        <button type="button" className="mkt-asset-remove" aria-label={`移除素材 ${asset.resourceId}`} onClick={() => handleRemoveAsset(asset.resourceId)}>
                                                            <X className="size-3" aria-hidden="true" />
                                                        </button>
                                                    ) : null}
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>

                            {/* 目标平台选择与 AI 一键改编 */}
                            <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface-secondary p-4">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-[13px] font-semibold text-foreground">
                                        目标发布平台（已选 {selectedPlatforms.length} / {platforms.length}）
                                    </span>
                                    {!readOnly ? (
                                        <div className="flex items-center gap-2">
                                            <Button size="small" type="link" onClick={() => setSelectedPlatforms(platforms.map((item) => item.platformKey))}>
                                                全选
                                            </Button>
                                            <Button size="small" type="link" onClick={() => setSelectedPlatforms([])}>
                                                清空
                                            </Button>
                                        </div>
                                    ) : null}
                                </div>

                                <div className="mkt-platform-chips">
                                    {platforms.map((platform) => {
                                        const meta = getMarketingPlatformMeta(platform.platformKey);
                                        const rules = parseMarketingPlatformRules(platform.rulesJson);
                                        const checked = selectedPlatforms.includes(platform.platformKey);
                                        const tip = rules ? `标题 ${rules.titleMinRunes}-${rules.titleMaxRunes} 字 · 正文 ≤${rules.contentMaxRunes} 字 · 标签 ≤${rules.maxHashtags} 个` : platform.name;
                                        return (
                                            <Tooltip key={platform.platformKey} title={tip}>
                                                <button type="button" className="mkt-platform-chip" aria-pressed={checked} disabled={readOnly} onClick={() => togglePlatform(platform.platformKey)}>
                                                    <span className="mkt-platform-dot" style={{ backgroundColor: meta.accentColor }} aria-hidden="true">
                                                        {meta.shortLabel}
                                                    </span>
                                                    <span>{platform.name || meta.label}</span>
                                                </button>
                                            </Tooltip>
                                        );
                                    })}
                                </div>

                                <div className="mkt-quote-bar">
                                    <div className="flex flex-wrap items-center gap-3 text-[12px]">
                                        <Select
                                            size="small"
                                            allowClear
                                            placeholder="使用后台默认文案模型"
                                            className="w-[220px]"
                                            disabled={readOnly}
                                            value={selectedModelId || undefined}
                                            options={textModelOptions.map((item) => ({ value: item.value, label: item.label }))}
                                            onChange={(value) => setSelectedModelId(value || "")}
                                        />
                                        {quoteQuery.data ? (
                                            <span className={creditsEnabled && !quoteQuery.data.sufficient ? "font-medium text-status-error" : "text-muted-foreground"}>
                                                预估消耗：<strong>{formatCredits(quoteQuery.data.totalMicrocredits)}</strong> 积分
                                                {creditsEnabled ? `（可用 ${formatCredits(quoteQuery.data.availableMicrocredits)}）` : ""}
                                                {creditsEnabled && !quoteQuery.data.sufficient ? " · 余额不足" : ""}
                                            </span>
                                        ) : activeModelOption && quoteQuery.isFetching ? (
                                            <span className="text-muted-foreground">正在估算积分消耗…</span>
                                        ) : (
                                            <span className="text-muted-foreground">将使用后台默认配置的营销文案模型按实际 Token 结算</span>
                                        )}
                                    </div>

                                    {!readOnly ? (
                                        <Button
                                            type="primary"
                                            icon={<Sparkles className="size-3.5" aria-hidden="true" />}
                                            loading={adaptMutation.isPending}
                                            disabled={selectedPlatforms.length === 0 || (creditsEnabled && quoteQuery.data?.sufficient === false)}
                                            onClick={() => adaptMutation.mutate()}
                                        >
                                            AI 一键改编
                                        </Button>
                                    ) : null}
                                </div>

                                {lastAdaptReceipt ? <Callout tone="success">{lastAdaptReceipt}</Callout> : null}
                            </div>

                            {/* 多平台草稿预览与编辑 */}
                            <div className="flex flex-col gap-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-[13px] font-semibold text-foreground">平台草稿预览与编辑</span>
                                    {!readOnly && activeDraftPlatform ? (
                                        <div className="flex flex-wrap items-center gap-2">
                                            <Button size="small" icon={<Save className="size-3.5" aria-hidden="true" />} loading={saveDraftMutation.isPending} onClick={() => saveDraftMutation.mutate(activeDraftPlatform)}>
                                                保存草稿
                                            </Button>
                                            <Button
                                                size="small"
                                                type="primary"
                                                icon={<CalendarPlus className="size-3.5" aria-hidden="true" />}
                                                onClick={() =>
                                                    onOpenScheduleModal({
                                                        campaignId: selectedCampaign.id,
                                                        platformKey: activeDraftPlatform,
                                                        payload: {
                                                            campaignId: selectedCampaign.id,
                                                            platformKey: activeDraftPlatform,
                                                            title: currentDraftEdit.title.trim() || selectedCampaign.title,
                                                            content: currentDraftEdit.content.trim(),
                                                            tags: currentTags,
                                                            coverResourceId: currentDraftEdit.coverResourceId.trim(),
                                                        },
                                                    })
                                                }
                                            >
                                                加入排期
                                            </Button>
                                        </div>
                                    ) : null}
                                </div>

                                {draftTabPlatforms.length === 0 ? (
                                    <EmptyState size="compact" title="请先勾选目标发布平台" description="勾选目标平台后，可在此逐平台预览、编辑文案与封面，并加入发布排期。" />
                                ) : (
                                    <>
                                        <div className="flex flex-wrap gap-1.5 border-b border-border pb-2">
                                            {draftTabPlatforms.map((platform) => {
                                                const meta = getMarketingPlatformMeta(platform.platformKey);
                                                const isActive = activeDraftPlatform === platform.platformKey;
                                                const savedDraft = selectedCampaign.drafts.find((item) => item.platformKey === platform.platformKey);
                                                return (
                                                    <button key={platform.platformKey} type="button" className={`mkt-platform-chip ${isActive ? "is-active" : ""}`} aria-pressed={isActive} onClick={() => setActiveDraftPlatform(platform.platformKey)}>
                                                        <span className="mkt-platform-dot" style={{ backgroundColor: meta.accentColor }} aria-hidden="true">
                                                            {meta.shortLabel}
                                                        </span>
                                                        <span>{platform.name || meta.label}</span>
                                                        {savedDraft ? <Tag className="m-0 border-0 px-1.5 text-[10px]">v{savedDraft.version}</Tag> : null}
                                                    </button>
                                                );
                                            })}
                                        </div>

                                        {activeDraftPlatform ? (
                                            <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
                                                {currentRules?.styleHint ? (
                                                    <Callout tone="info" title={`${currentPlatformConfig?.name || activeDraftPlatform} 风格建议`}>
                                                        {currentRules.styleHint}
                                                    </Callout>
                                                ) : null}

                                                <div className="flex flex-col gap-1">
                                                    <div className="flex items-center justify-between text-[12px]">
                                                        <label className="font-medium text-muted-foreground">标题</label>
                                                        <span
                                                            className={
                                                                currentRules && currentRules.titleMaxRunes > 0 && countRunes(currentDraftEdit.title) > currentRules.titleMaxRunes
                                                                    ? "font-medium text-status-error tabular-nums"
                                                                    : "text-muted-foreground tabular-nums"
                                                            }
                                                        >
                                                            {countRunes(currentDraftEdit.title)}
                                                            {currentRules?.titleMaxRunes ? ` / ${currentRules.titleMaxRunes} 字` : " 字"}
                                                        </span>
                                                    </div>
                                                    <Input
                                                        disabled={readOnly}
                                                        placeholder="输入该平台适配标题"
                                                        value={currentDraftEdit.title}
                                                        onChange={(event) =>
                                                            setDraftEdits((prev) => ({
                                                                ...prev,
                                                                [activeDraftPlatform]: { ...currentDraftEdit, title: event.target.value },
                                                            }))
                                                        }
                                                    />
                                                </div>

                                                <div className="flex flex-col gap-1">
                                                    <div className="flex items-center justify-between text-[12px]">
                                                        <label className="font-medium text-muted-foreground">正文</label>
                                                        <span
                                                            className={
                                                                currentRules && currentRules.contentMaxRunes > 0 && countRunes(currentDraftEdit.content) > currentRules.contentMaxRunes
                                                                    ? "font-medium text-status-error tabular-nums"
                                                                    : "text-muted-foreground tabular-nums"
                                                            }
                                                        >
                                                            {countRunes(currentDraftEdit.content)}
                                                            {currentRules?.contentMaxRunes ? ` / ${currentRules.contentMaxRunes} 字` : " 字"}
                                                        </span>
                                                    </div>
                                                    <Input.TextArea
                                                        rows={6}
                                                        disabled={readOnly}
                                                        placeholder="输入该平台适配正文内容"
                                                        value={currentDraftEdit.content}
                                                        onChange={(event) =>
                                                            setDraftEdits((prev) => ({
                                                                ...prev,
                                                                [activeDraftPlatform]: { ...currentDraftEdit, content: event.target.value },
                                                            }))
                                                        }
                                                    />
                                                </div>

                                                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                                    <div className="flex flex-col gap-1">
                                                        <div className="flex items-center justify-between text-[12px]">
                                                            <label className="font-medium text-muted-foreground">话题标签（逗号或空格分隔）</label>
                                                            <span
                                                                className={currentRules && currentRules.maxHashtags > 0 && currentTags.length > currentRules.maxHashtags ? "font-medium text-status-error tabular-nums" : "text-muted-foreground tabular-nums"}
                                                            >
                                                                {currentTags.length}
                                                                {currentRules?.maxHashtags ? ` / ${currentRules.maxHashtags} 个` : " 个"}
                                                            </span>
                                                        </div>
                                                        <Input
                                                            disabled={readOnly}
                                                            placeholder="例如 穿搭推荐, 夏季上新, 好物分享"
                                                            value={currentDraftEdit.tagsText}
                                                            onChange={(event) =>
                                                                setDraftEdits((prev) => ({
                                                                    ...prev,
                                                                    [activeDraftPlatform]: { ...currentDraftEdit, tagsText: event.target.value },
                                                                }))
                                                            }
                                                        />
                                                        {currentTags.length > 0 ? (
                                                            <div className="mt-1 flex flex-wrap gap-1">
                                                                {currentTags.map((tag) => (
                                                                    <Tag key={tag} className="m-0">
                                                                        #{tag}
                                                                    </Tag>
                                                                ))}
                                                            </div>
                                                        ) : null}
                                                    </div>

                                                    <div className="flex flex-col gap-1">
                                                        <label className="text-[12px] font-medium text-muted-foreground">封面资源 ID</label>
                                                        <div className="flex items-center gap-2">
                                                            <Input
                                                                disabled={readOnly}
                                                                placeholder="留空默认取首图，或粘贴资源 ID"
                                                                value={currentDraftEdit.coverResourceId}
                                                                onChange={(event) =>
                                                                    setDraftEdits((prev) => ({
                                                                        ...prev,
                                                                        [activeDraftPlatform]: { ...currentDraftEdit, coverResourceId: event.target.value },
                                                                    }))
                                                                }
                                                            />
                                                            {currentDraftEdit.coverResourceId.trim() ? (
                                                                <img src={resourceFileUrl(currentDraftEdit.coverResourceId.trim())} alt="封面预览" className="size-9 shrink-0 rounded-md border border-border object-cover" />
                                                            ) : null}
                                                        </div>
                                                        {currentImageAssets.length > 0 && !readOnly ? (
                                                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                                                <span className="text-[11px] text-muted-foreground">从素材快速设封面：</span>
                                                                {currentImageAssets.slice(0, 6).map((asset) => (
                                                                    <button
                                                                        key={asset.resourceId}
                                                                        type="button"
                                                                        className={`size-8 cursor-pointer overflow-hidden rounded border p-0 ${
                                                                            currentDraftEdit.coverResourceId === asset.resourceId ? "border-[var(--primary)] ring-2 ring-[var(--primary)]" : "border-border"
                                                                        }`}
                                                                        onClick={() =>
                                                                            setDraftEdits((prev) => ({
                                                                                ...prev,
                                                                                [activeDraftPlatform]: { ...currentDraftEdit, coverResourceId: asset.resourceId },
                                                                            }))
                                                                        }
                                                                    >
                                                                        <img src={resourceFileUrl(asset.resourceId)} alt="设为封面" className="h-full w-full object-cover" />
                                                                    </button>
                                                                ))}
                                                            </div>
                                                        ) : null}
                                                    </div>
                                                </div>
                                            </div>
                                        ) : null}
                                    </>
                                )}
                            </div>
                        </>
                    )}
                </section>
            </div>

            {/* 新建主题包弹窗 */}
            <AppModal
                open={createModalOpen}
                title="新建营销主题包"
                okText="创建"
                cancelText="取消"
                confirmLoading={createMutation.isPending}
                okButtonProps={{ disabled: !newTitle.trim() }}
                onCancel={() => setCreateModalOpen(false)}
                onOk={() => createMutation.mutate({ title: newTitle, productSummary: newSummary })}
            >
                <div className="flex flex-col gap-3 py-2">
                    <div className="flex flex-col gap-1">
                        <label className="text-[12px] font-medium text-muted-foreground">主题包标题</label>
                        <Input maxLength={200} placeholder="例如 夏季新品连衣裙种草 campaign" value={newTitle} onChange={(event) => setNewTitle(event.target.value)} />
                    </div>
                    <div className="flex flex-col gap-1">
                        <label className="text-[12px] font-medium text-muted-foreground">产品卖点与内容摘要（可选）</label>
                        <Input.TextArea rows={3} placeholder="输入核心卖点、价格区间、目标人群或促销机制" value={newSummary} onChange={(event) => setNewSummary(event.target.value)} />
                    </div>
                </div>
            </AppModal>

            {/* 删除确认弹窗 */}
            <AppModal
                open={Boolean(deleteTarget)}
                title="确认删除营销主题包"
                okText="确认删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                confirmLoading={deleteMutation.isPending}
                onCancel={() => setDeleteTarget(null)}
                onOk={() => {
                    if (deleteTarget) deleteMutation.mutate(deleteTarget.id);
                }}
            >
                <p className="py-2 text-[13px] text-muted-foreground">
                    确定要删除主题包「<strong className="text-foreground">{deleteTarget?.title}</strong>」及其关联草稿吗？删除后无法恢复。
                </p>
            </AppModal>

            {/* 素材选择弹窗 */}
            <MarketingAssetPickerModal
                open={assetPickerOpen}
                existingAssets={(selectedCampaign?.assets ?? []).map((asset) => ({
                    resourceId: asset.resourceId,
                    kind: asset.kind === "video" ? "video" : "image",
                }))}
                onClose={() => setAssetPickerOpen(false)}
                onConfirm={handleAddAssets}
            />
        </div>
    );
}
