import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { App, Button, Input, Select, Skeleton } from "antd";
import { Check, FolderOpen, Image as ImageIcon, LoaderCircle, PersonStanding, Search, Shirt, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";

import { WorkspaceErrorState, WorkspaceNoResultsState, WorkspaceState } from "@/components/layout/workspace-state";
import { AppModal } from "@/components/ui/product/app-modal";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { copyPoseLibraryItems, listPoseLibrary, poseLibraryFileUrl, type PoseLibraryItem, type PoseLibraryKind, type PoseLibraryPose } from "@/services/api/pose-library";
import { resourceFileUrl, resourceIdFromStorageKey, uploadResourceFile } from "@/services/api/resources";
import { listRemoteAssetsPage } from "@/services/api/user-data";
import type { ImageAsset } from "@/stores/use-asset-store";
import { useUserStore } from "@/stores/use-user-store";

import { resolveShopSlotDefaultTab, type SelectedShopMedia, type ShopMediaPickerTab, type ShopMediaSlotType } from "./shop-image-config";

const PAGE_SIZE = 24;

export interface ShopMediaPickerModalProps {
    open: boolean;
    slotType: ShopMediaSlotType;
    slotLabel: string;
    maxSelect: number;
    defaultTab?: ShopMediaPickerTab;
    onClose: () => void;
    onSelect: (items: SelectedShopMedia[]) => void;
}

const PICKER_TABS: ReadonlyArray<{ key: ShopMediaPickerTab; label: string }> = [
    { key: "upload", label: "本地上传" },
    { key: "assets", label: "资产库" },
    { key: "pose", label: "姿势库" },
    { key: "garment", label: "服装库" },
];

type PickedLibraryEntry = {
    item: PoseLibraryItem;
    pose: PoseLibraryPose;
    library: PoseLibraryKind;
};

type PickedAssetEntry = {
    id: string;
    resourceId: string;
    name: string;
    url: string;
    width?: number;
    height?: number;
};

export function ShopMediaPickerModal({ open, slotType, slotLabel, maxSelect, defaultTab, onClose, onSelect }: ShopMediaPickerModalProps) {
    const { message } = App.useApp();
    const userId = useUserStore((state) => state.user?.id || "");
    const fileInputRef = useRef<HTMLInputElement>(null);

    const [activeTab, setActiveTab] = useState<ShopMediaPickerTab>(() => defaultTab ?? resolveShopSlotDefaultTab(slotType));
    const [dragOver, setDragOver] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [confirming, setConfirming] = useState(false);

    // 资产库筛选
    const [assetKeyword, setAssetKeyword] = useState("");
    const [assetPage, setAssetPage] = useState(1);
    const debouncedAssetKeyword = useDebouncedValue(assetKeyword.trim(), 250);
    const [pickedAssets, setPickedAssets] = useState<Map<string, PickedAssetEntry>>(() => new Map());

    // 姿势库 / 服装库筛选
    const [libKeyword, setLibKeyword] = useState("");
    const [libSystem, setLibSystem] = useState("");
    const [libCategory, setLibCategory] = useState("");
    const [libAngle, setLibAngle] = useState("");
    const [libPage, setLibPage] = useState(1);
    const [shownAngles, setShownAngles] = useState<Record<string, string>>({});
    const debouncedLibKeyword = useDebouncedValue(libKeyword.trim(), 250);
    const [pickedLibrary, setPickedLibrary] = useState<Map<string, PickedLibraryEntry>>(() => new Map());

    const activeLibrary: PoseLibraryKind = activeTab === "garment" ? "garment" : "pose";
    const isLibraryTab = activeTab === "pose" || activeTab === "garment";

    useEffect(() => {
        if (!open) return;
        setActiveTab(defaultTab ?? resolveShopSlotDefaultTab(slotType));
        setPickedAssets(new Map());
        setPickedLibrary(new Map());
        setAssetPage(1);
        setLibPage(1);
        setLibSystem("");
        setLibCategory("");
        setLibAngle("");
    }, [open, slotType, defaultTab]);

    const handleSwitchTab = (next: ShopMediaPickerTab) => {
        setActiveTab(next);
        if (next === "pose" || next === "garment") {
            setLibSystem("");
            setLibCategory("");
            setLibAngle("");
            setLibPage(1);
            setPickedLibrary(new Map());
        }
    };

    const assetsQuery = useQuery({
        queryKey: ["shop-picker-assets", userId, debouncedAssetKeyword, assetPage],
        queryFn: ({ signal }) =>
            listRemoteAssetsPage({
                kind: "image",
                page: assetPage,
                pageSize: PAGE_SIZE,
                query: debouncedAssetKeyword || undefined,
                signal,
            }),
        enabled: open && activeTab === "assets",
        placeholderData: keepPreviousData,
    });

    const imageAssets = useMemo(() => {
        const list = assetsQuery.data?.assets ?? [];
        const items: PickedAssetEntry[] = [];
        for (const asset of list) {
            if (asset.kind !== "image") continue;
            const imageAsset = asset as ImageAsset;
            const resourceId = resourceIdFromStorageKey(imageAsset.data?.storageKey);
            if (!resourceId) continue;
            items.push({
                id: imageAsset.id,
                resourceId,
                name: imageAsset.title || "资产图片",
                url: resourceFileUrl(resourceId),
                width: imageAsset.data?.width,
                height: imageAsset.data?.height,
            });
        }
        return items;
    }, [assetsQuery.data]);

    const libraryQuery = useQuery({
        queryKey: ["shop-picker-pose-library", userId, activeLibrary, debouncedLibKeyword, libSystem, libCategory, libAngle, libPage],
        queryFn: ({ signal }) =>
            listPoseLibrary(
                {
                    library: activeLibrary,
                    keyword: debouncedLibKeyword || undefined,
                    system: libSystem || undefined,
                    category: libCategory || undefined,
                    angle: libAngle || undefined,
                    page: libPage,
                    pageSize: PAGE_SIZE,
                },
                signal,
            ),
        enabled: open && isLibraryTab,
        placeholderData: keepPreviousData,
    });

    const selectedCount = activeTab === "assets" ? pickedAssets.size : isLibraryTab ? pickedLibrary.size : 0;

    const toggleAsset = (entry: PickedAssetEntry) => {
        setPickedAssets((current) => {
            const next = new Map(current);
            if (next.has(entry.resourceId)) {
                next.delete(entry.resourceId);
                return next;
            }
            if (maxSelect === 1) {
                next.clear();
                next.set(entry.resourceId, entry);
                return next;
            }
            if (next.size >= maxSelect) {
                message.warning(`该槽位最多选择 ${maxSelect} 张图片`);
                return current;
            }
            next.set(entry.resourceId, entry);
            return next;
        });
    };

    const shownPoseItem = (pose: PoseLibraryPose) => {
        const preferred = shownAngles[pose.key] || libAngle;
        return pose.items.find((item) => item.angle === preferred) || pose.items[0];
    };

    const toggleLibraryItem = (pose: PoseLibraryPose, item: PoseLibraryItem) => {
        setPickedLibrary((current) => {
            const next = new Map(current);
            if (next.has(item.id)) {
                next.delete(item.id);
                return next;
            }
            if (maxSelect === 1) {
                next.clear();
                next.set(item.id, { item, pose, library: activeLibrary });
                return next;
            }
            if (next.size >= maxSelect) {
                message.warning(`该槽位最多选择 ${maxSelect} 张图片`);
                return current;
            }
            next.set(item.id, { item, pose, library: activeLibrary });
            return next;
        });
    };

    const handleUploadFiles = async (files: FileList | File[]) => {
        const list = Array.from(files).filter((file) => file.type.startsWith("image/"));
        if (!list.length) {
            message.warning("请选择有效的图片文件（PNG / JPG / WebP）");
            return;
        }
        const limited = list.slice(0, Math.max(1, maxSelect));
        setUploading(true);
        try {
            const uploaded: SelectedShopMedia[] = [];
            for (const file of limited) {
                const resource = await uploadResourceFile(file, "image", { fileName: file.name });
                uploaded.push({
                    resourceId: resource.id,
                    name: file.name,
                    url: resourceFileUrl(resource.id),
                    width: resource.width,
                    height: resource.height,
                });
            }
            message.success(`已上传 ${uploaded.length} 张图片`);
            onSelect(uploaded);
            onClose();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "图片上传失败");
        } finally {
            setUploading(false);
            if (fileInputRef.current) fileInputRef.current.value = "";
        }
    };

    const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
        if (event.target.files?.length) {
            void handleUploadFiles(event.target.files);
        }
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDragOver(false);
        if (uploading) return;
        if (event.dataTransfer.files?.length) {
            void handleUploadFiles(event.dataTransfer.files);
        }
    };

    const handleConfirm = async () => {
        if (activeTab === "assets") {
            const entries = Array.from(pickedAssets.values());
            if (!entries.length) return;
            onSelect(
                entries.map((entry) => ({
                    resourceId: entry.resourceId,
                    name: entry.name,
                    url: entry.url,
                    width: entry.width,
                    height: entry.height,
                })),
            );
            onClose();
            return;
        }

        if (isLibraryTab) {
            const entries = Array.from(pickedLibrary.values());
            if (!entries.length) return;
            setConfirming(true);
            try {
                // 调用 POST /api/pose-library/use 将所选库条目转为当前用户的 resourceId。
                const copies = await copyPoseLibraryItems(entries.map((entry) => entry.item.id));
                const mapped: SelectedShopMedia[] = copies.map((copy) => ({
                    resourceId: copy.resource.id,
                    name: `${activeLibrary === "garment" ? "服装" : "姿势"}·${copy.name}${copy.angle ? `·${copy.angle}` : ""}`,
                    url: resourceFileUrl(copy.resource.id),
                    width: copy.resource.width,
                    height: copy.resource.height,
                }));
                onSelect(mapped);
                onClose();
            } catch (error) {
                message.error(error instanceof Error ? error.message : activeLibrary === "garment" ? "服装素材导入失败" : "姿势素材导入失败");
            } finally {
                setConfirming(false);
            }
        }
    };

    const busy = uploading || confirming;
    const facets = libraryQuery.data?.facets;
    const poses = libraryQuery.data?.poses ?? [];
    const libTotal = libraryQuery.data?.total ?? 0;
    const libLabel = activeLibrary === "garment" ? "服装库" : "姿势库";
    const libHasFilter = Boolean(debouncedLibKeyword || libSystem || libCategory || libAngle);
    const assetsTotal = assetsQuery.data?.total ?? 0;

    return (
        <AppModal open={open} title={null} footer={null} centered width="min(1040px, calc(100vw - 32px))" onCancel={() => (busy ? undefined : onClose())} flush>
            <div className="shop-picker">
                <header className="shop-picker-header">
                    <div>
                        <h3 className="shop-picker-title">选择「{slotLabel}」素材</h3>
                        <p className="shop-picker-subtitle">支持本地上传、资产库、姿势库与服装库；当前最多可选 {maxSelect} 张。</p>
                    </div>
                </header>

                <div className="shop-picker-tabs" role="group" aria-label="素材来源">
                    {PICKER_TABS.map((tab) => (
                        <button key={tab.key} type="button" className="shop-picker-tab" aria-pressed={activeTab === tab.key} disabled={busy} onClick={() => handleSwitchTab(tab.key)}>
                            {tab.key === "upload" ? <Upload className="size-3.5" aria-hidden /> : null}
                            {tab.key === "assets" ? <FolderOpen className="size-3.5" aria-hidden /> : null}
                            {tab.key === "pose" ? <PersonStanding className="size-3.5" aria-hidden /> : null}
                            {tab.key === "garment" ? <Shirt className="size-3.5" aria-hidden /> : null}
                            <span>{tab.label}</span>
                        </button>
                    ))}
                </div>

                <div className="shop-picker-body">
                    {activeTab === "upload" ? (
                        <div
                            className={`shop-picker-dropzone${dragOver ? " is-drag" : ""}`}
                            role="button"
                            tabIndex={0}
                            aria-label="点击或拖拽图片上传"
                            onClick={() => (uploading ? undefined : fileInputRef.current?.click())}
                            onKeyDown={(event) => {
                                if ((event.key === "Enter" || event.key === " ") && !uploading) {
                                    event.preventDefault();
                                    fileInputRef.current?.click();
                                }
                            }}
                            onDragOver={(event) => {
                                event.preventDefault();
                                setDragOver(true);
                            }}
                            onDragLeave={() => setDragOver(false)}
                            onDrop={handleDrop}
                        >
                            <input ref={fileInputRef} type="file" accept="image/*" multiple={maxSelect > 1} hidden onChange={handleFileInputChange} />
                            {uploading ? <LoaderCircle className="size-9 animate-spin" style={{ color: "var(--primary)" }} aria-hidden /> : <Upload className="size-9" style={{ color: "var(--primary)" }} aria-hidden />}
                            <div>
                                <div style={{ fontSize: "var(--fs-body)", fontWeight: 600 }}>{uploading ? "正在上传并同步资源..." : "拖拽图片至此，或点击选择本地文件"}</div>
                                <div style={{ marginTop: 4, fontSize: "var(--fs-caption)", color: "color-mix(in srgb, var(--foreground) 58%, transparent)" }}>支持 PNG / JPG / WebP，单次最多上传 {maxSelect} 张，上传后自动填入当前槽位。</div>
                            </div>
                            <Button type="primary" loading={uploading}>
                                选择图片文件
                            </Button>
                        </div>
                    ) : activeTab === "assets" ? (
                        <>
                            <div className="shop-picker-toolbar">
                                <Input
                                    allowClear
                                    style={{ maxWidth: 320 }}
                                    prefix={<Search className="size-4" aria-hidden />}
                                    placeholder="搜索资产库图片..."
                                    value={assetKeyword}
                                    onChange={(event) => {
                                        setAssetKeyword(event.target.value);
                                        setAssetPage(1);
                                    }}
                                />
                                {assetsTotal > 0 ? <span className="shop-image-hint">共 {assetsTotal} 张图片资产</span> : null}
                            </div>

                            {assetsQuery.isError ? (
                                <WorkspaceErrorState compact title="资产库读取失败" description={assetsQuery.error instanceof Error ? assetsQuery.error.message : undefined} onRetry={() => void assetsQuery.refetch()} />
                            ) : assetsQuery.isPending ? (
                                <div className="shop-picker-grid">
                                    {Array.from({ length: 8 }, (_, index) => (
                                        <div key={index} className="shop-picker-card" style={{ padding: 10 }}>
                                            <Skeleton active paragraph={{ rows: 2 }} />
                                        </div>
                                    ))}
                                </div>
                            ) : imageAssets.length === 0 ? (
                                debouncedAssetKeyword ? (
                                    <WorkspaceNoResultsState compact query={debouncedAssetKeyword} onClear={() => setAssetKeyword("")} />
                                ) : (
                                    <WorkspaceState compact icon="assets" title="资产库暂无可用图片" description="先在「本地上传」上传商品或参考图，或前往资产库整理图片素材。" />
                                )
                            ) : (
                                <>
                                    <div className="shop-picker-grid">
                                        {imageAssets.map((entry) => {
                                            const selected = pickedAssets.has(entry.resourceId);
                                            return (
                                                <button key={entry.resourceId} type="button" className="shop-picker-card" data-selected={selected || undefined} aria-pressed={selected} onClick={() => toggleAsset(entry)}>
                                                    <div className="shop-picker-card-media">
                                                        <img src={entry.url} alt={entry.name} loading="lazy" />
                                                        <span className="shop-picker-card-check" aria-hidden>
                                                            <Check className="size-3.5" strokeWidth={3} />
                                                        </span>
                                                    </div>
                                                    <div className="shop-picker-card-info">
                                                        <div className="shop-picker-card-name" title={entry.name}>
                                                            {entry.name}
                                                        </div>
                                                        {entry.width && entry.height ? (
                                                            <div className="shop-picker-card-meta">
                                                                {entry.width}×{entry.height}
                                                            </div>
                                                        ) : null}
                                                    </div>
                                                </button>
                                            );
                                        })}
                                    </div>
                                    {assetsTotal > PAGE_SIZE ? (
                                        <div className="shop-image-records-footer" style={{ gap: 8, marginTop: 16 }}>
                                            <Button size="small" disabled={assetPage <= 1} onClick={() => setAssetPage((page) => Math.max(1, page - 1))}>
                                                上一页
                                            </Button>
                                            <span className="shop-image-hint" style={{ alignSelf: "center" }}>
                                                第 {assetPage} 页 / 共 {Math.ceil(assetsTotal / PAGE_SIZE)} 页
                                            </span>
                                            <Button size="small" disabled={!assetsQuery.data?.hasMore} onClick={() => setAssetPage((page) => page + 1)}>
                                                下一页
                                            </Button>
                                        </div>
                                    ) : null}
                                </>
                            )}
                        </>
                    ) : (
                        <>
                            <div className="shop-picker-toolbar">
                                <Input
                                    allowClear
                                    style={{ maxWidth: 260 }}
                                    prefix={<Search className="size-4" aria-hidden />}
                                    placeholder={`搜索${libLabel}名称或编号...`}
                                    value={libKeyword}
                                    onChange={(event) => {
                                        setLibKeyword(event.target.value);
                                        setLibPage(1);
                                    }}
                                />
                                {facets?.systems?.length ? (
                                    <Select
                                        allowClear
                                        placeholder="全部体系"
                                        style={{ minWidth: 140 }}
                                        value={libSystem || undefined}
                                        options={facets.systems.map((facet) => ({ value: facet.name, label: `${facet.name} (${facet.count})` }))}
                                        onChange={(value) => {
                                            setLibSystem(value || "");
                                            setLibCategory("");
                                            setLibPage(1);
                                        }}
                                    />
                                ) : null}
                                {facets?.categories?.length ? (
                                    <Select
                                        allowClear
                                        placeholder="全部分类"
                                        style={{ minWidth: 140 }}
                                        value={libCategory || undefined}
                                        options={facets.categories.map((facet) => ({ value: facet.name, label: `${facet.name} (${facet.count})` }))}
                                        onChange={(value) => {
                                            setLibCategory(value || "");
                                            setLibPage(1);
                                        }}
                                    />
                                ) : null}
                                {facets?.angles?.length ? (
                                    <Select
                                        allowClear
                                        placeholder="全部视角"
                                        style={{ minWidth: 120 }}
                                        value={libAngle || undefined}
                                        options={facets.angles.map((facet) => ({ value: facet.name, label: facet.name }))}
                                        onChange={(value) => {
                                            setLibAngle(value || "");
                                            setLibPage(1);
                                        }}
                                    />
                                ) : null}
                                {libHasFilter ? (
                                    <Button
                                        size="small"
                                        type="text"
                                        onClick={() => {
                                            setLibKeyword("");
                                            setLibSystem("");
                                            setLibCategory("");
                                            setLibAngle("");
                                            setLibPage(1);
                                        }}
                                    >
                                        清空筛选
                                    </Button>
                                ) : null}
                                <span className="shop-image-hint" style={{ marginLeft: "auto" }}>
                                    {libLabel} · {libTotal} 组
                                </span>
                            </div>

                            {libraryQuery.isError ? (
                                <WorkspaceErrorState compact title={`${libLabel}读取失败`} description={libraryQuery.error instanceof Error ? libraryQuery.error.message : undefined} onRetry={() => void libraryQuery.refetch()} />
                            ) : libraryQuery.isPending ? (
                                <div className="shop-picker-grid">
                                    {Array.from({ length: 8 }, (_, index) => (
                                        <div key={index} className="shop-picker-card" style={{ padding: 10 }}>
                                            <Skeleton active paragraph={{ rows: 2 }} />
                                        </div>
                                    ))}
                                </div>
                            ) : poses.length === 0 ? (
                                libHasFilter ? (
                                    <WorkspaceNoResultsState
                                        compact
                                        query={debouncedLibKeyword}
                                        onClear={() => {
                                            setLibKeyword("");
                                            setLibSystem("");
                                            setLibCategory("");
                                            setLibAngle("");
                                        }}
                                    />
                                ) : (
                                    <WorkspaceState compact icon="assets" title={`${libLabel}暂无内容`} description={activeLibrary === "garment" ? "管理员在后台导入服装参考图后即可在此选用。" : "管理员在后台导入模特姿势图后即可在此选用。"} />
                                )
                            ) : (
                                <>
                                    <div className="shop-picker-grid">
                                        {poses.map((pose) => {
                                            const item = shownPoseItem(pose);
                                            if (!item) return null;
                                            const selected = pickedLibrary.has(item.id);
                                            return (
                                                <div key={pose.key} className="shop-picker-card" data-selected={selected || undefined}>
                                                    <button
                                                        type="button"
                                                        aria-pressed={selected}
                                                        aria-label={`${selected ? "取消选择" : "选择"} ${pose.name} ${item.angle}`}
                                                        onClick={() => toggleLibraryItem(pose, item)}
                                                        style={{ border: "none", background: "transparent", padding: 0, textAlign: "left", cursor: "pointer", width: "100%" }}
                                                    >
                                                        <div className="shop-picker-card-media">
                                                            <img src={poseLibraryFileUrl(item, "thumb")} alt={`${pose.name}（${item.angle}）`} loading="lazy" />
                                                            <span className="shop-picker-card-check" aria-hidden>
                                                                <Check className="size-3.5" strokeWidth={3} />
                                                            </span>
                                                            {item.angle ? <span className="shop-picker-card-angle">{item.angle}</span> : null}
                                                        </div>
                                                        <div className="shop-picker-card-info">
                                                            <div className="shop-picker-card-name" title={pose.name}>
                                                                {pose.name}
                                                            </div>
                                                            <div className="shop-picker-card-meta">
                                                                {pose.category || pose.system || libLabel}
                                                                {pose.code ? ` · ${pose.code}` : ""}
                                                            </div>
                                                        </div>
                                                    </button>
                                                    {pose.items.length > 1 ? (
                                                        <div className="shop-picker-angles-row" role="group" aria-label={`${pose.name} 视角切换`}>
                                                            {pose.items.map((option) => (
                                                                <button
                                                                    key={option.id}
                                                                    type="button"
                                                                    className="shop-picker-angle-chip"
                                                                    aria-pressed={option.id === item.id}
                                                                    onClick={() => setShownAngles((prev) => ({ ...prev, [pose.key]: option.angle }))}
                                                                >
                                                                    {option.angle}
                                                                </button>
                                                            ))}
                                                        </div>
                                                    ) : null}
                                                </div>
                                            );
                                        })}
                                    </div>
                                    {libTotal > PAGE_SIZE ? (
                                        <div className="shop-image-records-footer" style={{ gap: 8, marginTop: 16 }}>
                                            <Button size="small" disabled={libPage <= 1} onClick={() => setLibPage((page) => Math.max(1, page - 1))}>
                                                上一页
                                            </Button>
                                            <span className="shop-image-hint" style={{ alignSelf: "center" }}>
                                                第 {libPage} 页 / 共 {Math.ceil(libTotal / PAGE_SIZE)} 页
                                            </span>
                                            <Button size="small" disabled={libPage * PAGE_SIZE >= libTotal} onClick={() => setLibPage((page) => page + 1)}>
                                                下一页
                                            </Button>
                                        </div>
                                    ) : null}
                                </>
                            )}
                        </>
                    )}
                </div>

                {activeTab !== "upload" ? (
                    <footer className="shop-picker-footer">
                        <span className="shop-picker-selected-count">
                            已选 <strong>{selectedCount}</strong> / {maxSelect}
                            {isLibraryTab ? "（确认时自动导入为本人素材资源）" : ""}
                        </span>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <Button disabled={busy} onClick={onClose}>
                                取消
                            </Button>
                            <Button type="primary" icon={<ImageIcon className="size-3.5" aria-hidden />} loading={confirming} disabled={selectedCount === 0} onClick={() => void handleConfirm()}>
                                {confirming ? "正在导入..." : `确认选用 (${selectedCount})`}
                            </Button>
                        </div>
                    </footer>
                ) : null}
            </div>
        </AppModal>
    );
}
