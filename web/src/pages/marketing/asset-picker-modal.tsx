import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { App, Button, Input, Segmented, Skeleton } from "antd";
import { Check, Film, Image as ImageIcon, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { WorkspaceErrorState, WorkspaceNoResultsState } from "@/components/layout/workspace-state";
import { AppModal } from "@/components/ui/product/app-modal";
import { Callout } from "@/components/ui/product/callout";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { MARKETING_MAX_IMAGES, MARKETING_MAX_VIDEOS } from "@/lib/marketing-navigation";
import { resourceFileUrl, resourceIdFromStorageKey } from "@/services/api/resources";
import { listRemoteAssetsPage } from "@/services/api/user-data";
import type { ImageAsset, VideoAsset } from "@/stores/use-asset-store";
import { useUserStore } from "@/stores/use-user-store";

export interface PickedMarketingAsset {
    resourceId: string;
    kind: "image" | "video";
}

export interface MarketingAssetPickerModalProps {
    open: boolean;
    existingAssets: PickedMarketingAsset[];
    onClose: () => void;
    onConfirm: (items: PickedMarketingAsset[]) => void;
}

const PAGE_SIZE = 24;

export function MarketingAssetPickerModal({ open, existingAssets, onClose, onConfirm }: MarketingAssetPickerModalProps) {
    const { message } = App.useApp();
    const userId = useUserStore((state) => state.user?.id || "");
    const [mediaKind, setMediaKind] = useState<"image" | "video">("image");
    const [keyword, setKeyword] = useState("");
    const [manualId, setManualId] = useState("");
    const [page, setPage] = useState(1);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const debouncedKeyword = useDebouncedValue(keyword.trim(), 250);

    const existingKind = useMemo(() => {
        if (existingAssets.some((a) => a.kind === "video")) return "video";
        if (existingAssets.length > 0) return "image";
        return null;
    }, [existingAssets]);

    useEffect(() => {
        if (!open) return;
        setMediaKind(existingKind === "video" ? "video" : "image");
        setKeyword("");
        setManualId("");
        setPage(1);
        setSelectedIds([]);
    }, [open, existingKind]);

    const assetsQuery = useQuery({
        queryKey: ["marketing-picker-assets", userId, mediaKind, debouncedKeyword, page],
        queryFn: ({ signal }) =>
            listRemoteAssetsPage({
                kind: mediaKind,
                page,
                pageSize: PAGE_SIZE,
                query: debouncedKeyword || undefined,
                signal,
            }),
        enabled: open,
        placeholderData: keepPreviousData,
    });

    const entries = useMemo(() => {
        const list = assetsQuery.data?.assets ?? [];
        const result: Array<{ id: string; resourceId: string; name: string; url: string }> = [];
        for (const asset of list) {
            if (asset.kind !== "image" && asset.kind !== "video") continue;
            const mediaAsset = asset as ImageAsset | VideoAsset;
            const resourceId = resourceIdFromStorageKey(mediaAsset.data?.storageKey);
            if (!resourceId) continue;
            result.push({
                id: mediaAsset.id,
                resourceId,
                name: mediaAsset.title || resourceId,
                url: resourceFileUrl(resourceId),
            });
        }
        return result;
    }, [assetsQuery.data]);

    const existingIdSet = useMemo(() => new Set(existingAssets.map((a) => a.resourceId)), [existingAssets]);
    const remainingSlots = useMemo(() => {
        if (mediaKind === "video") {
            const usedVideos = existingAssets.filter((a) => a.kind === "video").length;
            return Math.max(0, MARKETING_MAX_VIDEOS - usedVideos);
        }
        const usedImages = existingAssets.filter((a) => a.kind === "image").length;
        return Math.max(0, MARKETING_MAX_IMAGES - usedImages);
    }, [existingAssets, mediaKind]);

    const toggleSelect = (resourceId: string) => {
        if (existingIdSet.has(resourceId)) return;
        setSelectedIds((prev) => {
            if (prev.includes(resourceId)) {
                return prev.filter((id) => id !== resourceId);
            }
            if (prev.length >= remainingSlots) {
                message.warning(mediaKind === "video" ? "单个主题包最多仅支持 1 个视频素材" : `单个主题包最多仅支持 ${MARKETING_MAX_IMAGES} 张图片素材`);
                return prev;
            }
            return [...prev, resourceId];
        });
    };

    const handleAddManualId = () => {
        const rid = manualId.trim();
        if (!rid) return;
        if (existingIdSet.has(rid) || selectedIds.includes(rid)) {
            message.info("该资源已在列表中");
            return;
        }
        if (existingKind && existingKind !== mediaKind) {
            message.warning("同一个主题包不支持混用图片和视频，请先移除已有不同类型的素材");
            return;
        }
        if (selectedIds.length >= remainingSlots) {
            message.warning(mediaKind === "video" ? "单个主题包最多仅支持 1 个视频素材" : `单个主题包最多仅支持 ${MARKETING_MAX_IMAGES} 张图片素材`);
            return;
        }
        setSelectedIds((prev) => [...prev, rid]);
        setManualId("");
    };

    const handleConfirm = () => {
        if (existingKind && existingKind !== mediaKind && selectedIds.length > 0) {
            message.warning("同一个主题包不支持混用图片和视频");
            return;
        }
        onConfirm(selectedIds.map((resourceId) => ({ resourceId, kind: mediaKind })));
        onClose();
    };

    const total = assetsQuery.data?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

    return (
        <AppModal
            open={open}
            title="从素材库选择媒体"
            width={760}
            okText={selectedIds.length > 0 ? `添加 ${selectedIds.length} 项素材` : "确定"}
            cancelText="取消"
            okButtonProps={{ disabled: selectedIds.length === 0 }}
            onCancel={onClose}
            onOk={handleConfirm}
        >
            <div className="flex flex-col gap-3 py-2">
                <Callout tone="info">
                    营销主题包支持最多 <strong>{MARKETING_MAX_IMAGES} 张图片</strong> 或 <strong>{MARKETING_MAX_VIDEOS} 个视频</strong>（二选一，不可混选）。当前类型剩余可选：{remainingSlots} 项。
                </Callout>

                <div className="flex flex-wrap items-center justify-between gap-2">
                    <Segmented
                        value={mediaKind}
                        onChange={(value) => {
                            const next = value === "video" ? "video" : "image";
                            if (existingKind && existingKind !== next) {
                                message.warning("请先清空当前主题包内已有不同类型的素材再切换");
                                return;
                            }
                            setMediaKind(next);
                            setSelectedIds([]);
                            setPage(1);
                        }}
                        options={[
                            {
                                value: "image",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <ImageIcon className="size-3.5" aria-hidden="true" />
                                        图片
                                    </span>
                                ),
                            },
                            {
                                value: "video",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <Film className="size-3.5" aria-hidden="true" />
                                        视频
                                    </span>
                                ),
                            },
                        ]}
                    />

                    <Input
                        allowClear
                        prefix={<Search className="size-3.5 text-muted-foreground" aria-hidden="true" />}
                        placeholder="搜索素材名称"
                        className="w-[220px]"
                        value={keyword}
                        onChange={(event) => {
                            setKeyword(event.target.value);
                            setPage(1);
                        }}
                    />
                </div>

                <div className="flex items-center gap-2">
                    <Input placeholder="或直接粘贴资源 ID（resourceId）" value={manualId} onChange={(event) => setManualId(event.target.value)} onPressEnter={handleAddManualId} />
                    <Button icon={<Plus className="size-3.5" aria-hidden="true" />} disabled={!manualId.trim()} onClick={handleAddManualId}>
                        加入选择
                    </Button>
                </div>

                {selectedIds.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
                        <span>已选：</span>
                        {selectedIds.map((rid) => (
                            <span key={rid} className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-secondary px-2 py-0.5 font-mono text-[12px] text-foreground">
                                {rid.slice(0, 12)}
                                <button
                                    type="button"
                                    className="cursor-pointer border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground"
                                    aria-label={`取消选择 ${rid}`}
                                    onClick={() => setSelectedIds((prev) => prev.filter((id) => id !== rid))}
                                >
                                    ×
                                </button>
                            </span>
                        ))}
                    </div>
                ) : null}

                <div className="max-h-[360px] overflow-y-auto rounded-lg border border-border bg-surface-secondary p-2">
                    {assetsQuery.isLoading ? (
                        <Skeleton active paragraph={{ rows: 4 }} />
                    ) : assetsQuery.isError ? (
                        <WorkspaceErrorState description="加载素材库失败，请稍后重试。" onRetry={() => void assetsQuery.refetch()} />
                    ) : entries.length === 0 ? (
                        <WorkspaceNoResultsState description="未找到符合条件的素材，可调整关键词或直接粘贴资源 ID。" />
                    ) : (
                        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                            {entries.map((entry) => {
                                const alreadyAdded = existingIdSet.has(entry.resourceId);
                                const selected = selectedIds.includes(entry.resourceId);
                                return (
                                    <button
                                        key={entry.id}
                                        type="button"
                                        disabled={alreadyAdded}
                                        onClick={() => toggleSelect(entry.resourceId)}
                                        className={`relative aspect-square overflow-hidden rounded-lg border text-left transition ${
                                            selected ? "border-[var(--primary)] ring-2 ring-[var(--primary)]" : "border-border"
                                        } ${alreadyAdded ? "cursor-not-allowed opacity-45" : "cursor-pointer hover:border-[var(--primary)]"}`}
                                        title={entry.name}
                                    >
                                        {mediaKind === "video" ? <video src={entry.url} muted preload="metadata" className="h-full w-full object-cover" /> : <img src={entry.url} alt={entry.name} loading="lazy" className="h-full w-full object-cover" />}
                                        {selected || alreadyAdded ? (
                                            <span className="absolute top-1 right-1 inline-flex size-5 items-center justify-center rounded-full bg-[var(--primary)] text-[var(--primary-foreground)]">
                                                <Check className="size-3" aria-hidden="true" />
                                            </span>
                                        ) : null}
                                        <span className="absolute right-0 bottom-0 left-0 truncate bg-black/55 px-1.5 py-0.5 text-[12px] text-white">{alreadyAdded ? "已添加" : entry.name}</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>

                {totalPages > 1 ? (
                    <div className="flex items-center justify-end gap-2 text-[12px] text-muted-foreground">
                        <Button size="small" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                            上一页
                        </Button>
                        <span className="tabular-nums">
                            {page} / {totalPages}
                        </span>
                        <Button size="small" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
                            下一页
                        </Button>
                    </div>
                ) : null}
            </div>
        </AppModal>
    );
}
