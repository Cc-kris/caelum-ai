import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Dropdown, Input, Progress, Segmented, Select, Tag } from "antd";
import { AlertCircle, ChevronDown, Coins, Download, FileSpreadsheet, ImagePlus, Layers, LoaderCircle, Lock, RefreshCw, RotateCcw, Sparkles, StopCircle, Trash2, Upload, Wallet } from "lucide-react";
import { nanoid } from "nanoid";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { EmptyState } from "@/components/ui/product/empty-state";
import { formatCredits } from "@/constant/credits";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { openWorkspaceWallet } from "@/lib/workspace-wallet";
import { ApiError } from "@/services/api/request";
import { resourceFileUrl, uploadResourceFile } from "@/services/api/resources";
import { cancelShopBatch, createShopBatch, downloadShopBatchZip, getShopBatch, listShopBatches, retryFailedShopBatchItems, type ShopBatchItem, type ShopBatchJob, type ShopBatchSourceType } from "@/services/api/shop-batch";
import { quoteShopAction, type CommerceQuoteResult } from "@/services/api/shop-image";
import { modelDisplayName, modelOptionName, resolveModelChannel, selectableModelsByCapability, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

import { BATCH_MAX_FILE_BYTES, BATCH_MAX_ROWS, downloadBatchTemplate, parseBatchSpreadsheet, type ParsedBatchRow } from "./batch-spreadsheet-parser";
import "./shop-batch.css";

interface EditableBatchRow {
    id: string;
    rowIndex: number;
    skuId: string;
    productName: string;
    prompt: string;
    scene?: string;
    language?: string;
    ratio?: string;
    sourceResourceId?: string;
    previewUrl?: string;
    errors: string[];
}

const RATIO_OPTIONS = ["1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2"];
const RESOLUTION_OPTIONS = [
    { value: "1K", label: "1K 标准" },
    { value: "2K", label: "2K 高清" },
    { value: "4K", label: "4K 超清" },
];
const RATIO_FORMAT_RE = /^\d{1,3}:\d{1,3}$/;

const BATCH_STATUS_META: Record<string, { label: string; color: string }> = {
    pending: { label: "排队中", color: "default" },
    running: { label: "执行中", color: "processing" },
    completed: { label: "全部完成", color: "success" },
    partial_failed: { label: "部分失败", color: "warning" },
    failed: { label: "全部失败", color: "error" },
    canceled: { label: "已停止", color: "default" },
};

const ITEM_STATUS_META: Record<string, { label: string; color: string }> = {
    pending: { label: "等待调度", color: "default" },
    queued: { label: "已入队", color: "processing" },
    running: { label: "生成中", color: "processing" },
    succeeded: { label: "已完成", color: "success" },
    failed: { label: "失败", color: "error" },
    canceled: { label: "已取消", color: "default" },
};

function validateEditableRow(row: Omit<EditableBatchRow, "errors">, sourceTab: "images" | "sheet"): string[] {
    const errors: string[] = [];
    if (!row.skuId.trim()) errors.push("缺少必填列 sku_id（SKU编号）");
    if (!row.productName.trim()) errors.push("缺少必填列 product_name（商品名）");
    if (sourceTab === "sheet" && !row.prompt.trim()) {
        errors.push("缺少必填列 prompt（提示词）");
    }
    if (sourceTab === "images" && !row.sourceResourceId) {
        errors.push("商品原图尚未上传完成");
    }
    if (row.ratio && row.ratio.trim() && !RATIO_FORMAT_RE.test(row.ratio.trim())) {
        errors.push(`画幅比例格式无效（${row.ratio.trim()}），请使用如 1:1、3:4`);
    }
    return errors;
}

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

function formatTime(value?: string): string {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    const hour = String(date.getHours()).padStart(2, "0");
    const minute = String(date.getMinutes()).padStart(2, "0");
    return `${month}-${day} ${hour}:${minute}`;
}

function stripExtension(filename: string): string {
    return filename.replace(/\.[^.]+$/, "").trim() || "商品图";
}

function isBatchActive(job?: ShopBatchJob | null): boolean {
    return job?.status === "pending" || job?.status === "running";
}

export default function ShopBatchPage() {
    const { message, modal } = App.useApp();
    const queryClient = useQueryClient();
    const config = useEffectiveConfig();
    const userId = useUserStore((state) => state.user?.id || "");
    const ecommerceEnabled = useUserStore((state) => state.features.ecommerceEnabled);
    const readOnly = !ecommerceEnabled;

    const imageModels = useMemo(() => selectableModelsByCapability(config, "image"), [config]);
    const [selectedModel, setSelectedModel] = useState<string>(() => imageModels[0] || "");
    useEffect(() => {
        if (!imageModels.length) return;
        if (!selectedModel || !imageModels.includes(selectedModel)) {
            setSelectedModel(imageModels[0]);
        }
    }, [imageModels, selectedModel]);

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

    const [sourceTab, setSourceTab] = useState<"images" | "sheet">("images");
    const [sheetSourceType, setSheetSourceType] = useState<"csv" | "xlsx">("xlsx");
    const [sheetFileName, setSheetFileName] = useState("");
    const [sheetFileError, setSheetFileError] = useState<string | null>(null);

    const [imageRows, setImageRows] = useState<EditableBatchRow[]>([]);
    const [sheetRows, setSheetRows] = useState<EditableBatchRow[]>([]);
    const [uploadingImages, setUploadingImages] = useState(false);
    const [uploadProgressText, setUploadProgressText] = useState("");
    const [parsingSheet, setParsingSheet] = useState(false);
    const [dragOver, setDragOver] = useState(false);

    const [batchTitle, setBatchTitle] = useState("");
    const [globalRatio, setGlobalRatio] = useState("1:1");
    const [globalResolution, setGlobalResolution] = useState("2K");
    const [promptPrefix, setPromptPrefix] = useState("");
    const [promptSuffix, setPromptSuffix] = useState("");
    const [defaultImagePrompt, setDefaultImagePrompt] = useState("高清商业棚拍质感，柔和自然光，商品主体居中突出，干净背景");

    const [submitting, setSubmitting] = useState(false);
    const [retrying, setRetrying] = useState(false);
    const [canceling, setCanceling] = useState(false);
    const [downloadingZip, setDownloadingZip] = useState(false);
    const [activeBatchId, setActiveBatchId] = useState<string>("");

    const imageInputRef = useRef<HTMLInputElement>(null);
    const sheetInputRef = useRef<HTMLInputElement>(null);

    const currentRows = sourceTab === "images" ? imageRows : sheetRows;
    const setCurrentRows = sourceTab === "images" ? setImageRows : setSheetRows;

    const errorRowCount = useMemo(() => currentRows.filter((row) => row.errors.length > 0).length, [currentRows]);
    const validRowCount = currentRows.length - errorRowCount;

    const [quoteState, setQuoteState] = useState<{
        loading: boolean;
        data: CommerceQuoteResult | null;
        error: string | null;
    }>({ loading: false, data: null, error: null });

    const debouncedQuoteKey = useDebouncedValue(
        JSON.stringify({
            logicalModelId: activeModelMeta.logicalModelId,
            channelModelId: activeModelMeta.channelModelId,
            ratio: globalRatio,
            resolution: globalResolution,
            units: Math.max(1, currentRows.length),
        }),
        250,
    );

    useEffect(() => {
        if ((!activeModelMeta.logicalModelId && !activeModelMeta.channelModelId) || currentRows.length === 0) {
            setQuoteState({ loading: false, data: null, error: null });
            return;
        }
        const parsed = JSON.parse(debouncedQuoteKey) as {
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
                scene: "shop_batch",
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
                    error: error instanceof Error ? error.message : "报价暂不可用",
                });
            });
        return () => controller.abort();
    }, [debouncedQuoteKey, activeModelMeta.logicalModelId, activeModelMeta.channelModelId, currentRows.length]);

    const batchesQuery = useQuery({
        queryKey: ["shop-batches", userId],
        queryFn: ({ signal }) => listShopBatches({ page: 1, pageSize: 20 }, signal),
        refetchInterval: (query) => {
            const list = query.state.data?.items ?? [];
            return list.some((job) => isBatchActive(job)) ? 4000 : false;
        },
        staleTime: 5_000,
    });

    const batchList = batchesQuery.data?.items ?? [];

    useEffect(() => {
        if (!activeBatchId && batchList.length > 0) {
            setActiveBatchId(batchList[0].id);
        }
    }, [activeBatchId, batchList]);

    const activeBatchQuery = useQuery({
        queryKey: ["shop-batch-detail", userId, activeBatchId],
        queryFn: ({ signal }) => getShopBatch(activeBatchId, signal),
        enabled: Boolean(activeBatchId),
        refetchInterval: (query) => (isBatchActive(query.state.data?.batch) ? 3000 : false),
        staleTime: 2_000,
    });

    const activeBatch = activeBatchQuery.data?.batch;
    const activeItems = activeBatchQuery.data?.items ?? [];

    const handleUploadImages = async (files: File[]) => {
        if (readOnly || !files.length) return;
        const imageFiles = files.filter((file) => file.type.startsWith("image/"));
        if (!imageFiles.length) {
            message.warning("请选择 PNG / JPG / WebP 等图片文件");
            return;
        }
        const remaining = BATCH_MAX_ROWS - imageRows.length;
        if (remaining <= 0) {
            message.warning(`单批最多上传 ${BATCH_MAX_ROWS} 张商品图`);
            return;
        }
        const targetFiles = imageFiles.slice(0, remaining);
        if (imageFiles.length > remaining) {
            message.warning(`单批上限 ${BATCH_MAX_ROWS} 张，已自动截取前 ${remaining} 张`);
        }

        setUploadingImages(true);
        let uploadedCount = 0;
        const createdRows: EditableBatchRow[] = [];
        const baseIndex = imageRows.length;
        try {
            for (const file of targetFiles) {
                uploadedCount += 1;
                setUploadProgressText(`正在上传 ${uploadedCount}/${targetFiles.length}...`);
                const resource = await uploadResourceFile(file, "image", { fileName: file.name });
                const nextNum = baseIndex + createdRows.length + 1;
                const rowBase = {
                    id: nanoid(),
                    rowIndex: nextNum,
                    skuId: `SKU-${String(nextNum).padStart(3, "0")}`,
                    productName: stripExtension(file.name),
                    prompt: "",
                    sourceResourceId: resource.id,
                    previewUrl: resourceFileUrl(resource.id),
                };
                createdRows.push({
                    ...rowBase,
                    errors: validateEditableRow(rowBase, "images"),
                });
            }
            setImageRows((prev) => [...prev, ...createdRows]);
            message.success(`成功上传 ${createdRows.length} 张商品图`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "图片上传失败");
        } finally {
            setUploadingImages(false);
            setUploadProgressText("");
            if (imageInputRef.current) imageInputRef.current.value = "";
        }
    };

    const handleSpreadsheetFile = async (file: File) => {
        if (readOnly) return;
        setParsingSheet(true);
        setSheetFileName(file.name);
        setSheetFileError(null);
        try {
            const parsed = await parseBatchSpreadsheet(file);
            setSheetSourceType(parsed.sourceType);
            if (parsed.fileError) {
                setSheetFileError(parsed.fileError);
                setSheetRows([]);
                return;
            }
            const rows: EditableBatchRow[] = parsed.rows.map((row: ParsedBatchRow) => ({
                id: nanoid(),
                rowIndex: row.rowIndex,
                skuId: row.skuId,
                productName: row.productName,
                prompt: row.prompt,
                scene: row.scene,
                language: row.language,
                ratio: row.ratio,
                errors: row.errors,
            }));
            setSheetRows(rows);
            const badCount = rows.filter((item) => item.errors.length > 0).length;
            if (badCount > 0) {
                message.warning(`已解析 ${rows.length} 行，发现 ${badCount} 行存在错误，请修正或移除后再提交`);
            } else {
                message.success(`已解析 ${rows.length} 条有效数据`);
            }
        } catch (error) {
            setSheetFileError(error instanceof Error ? error.message : "表格解析失败");
            setSheetRows([]);
        } finally {
            setParsingSheet(false);
            if (sheetInputRef.current) sheetInputRef.current.value = "";
        }
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDragOver(false);
        if (readOnly) return;
        const files = Array.from(event.dataTransfer.files || []);
        if (!files.length) return;
        if (sourceTab === "images") {
            void handleUploadImages(files);
        } else {
            void handleSpreadsheetFile(files[0]);
        }
    };

    const handleUpdateRow = (rowId: string, patch: Partial<Pick<EditableBatchRow, "skuId" | "productName" | "prompt" | "scene" | "ratio">>) => {
        setCurrentRows((prev) =>
            prev.map((row) => {
                if (row.id !== rowId) return row;
                const next = { ...row, ...patch };
                return {
                    ...next,
                    errors: validateEditableRow(next, sourceTab),
                };
            }),
        );
    };

    const handleRemoveRow = (rowId: string) => {
        setCurrentRows((prev) =>
            prev
                .filter((row) => row.id !== rowId)
                .map((row, idx) => ({
                    ...row,
                    rowIndex: idx + 1,
                })),
        );
    };

    const handleRemoveErrorRows = () => {
        setCurrentRows((prev) =>
            prev
                .filter((row) => row.errors.length === 0)
                .map((row, idx) => ({
                    ...row,
                    rowIndex: idx + 1,
                })),
        );
    };

    const handleDownloadTemplate = async (format: "xlsx" | "csv") => {
        try {
            await downloadBatchTemplate(format);
            message.success(`已下载 ${format.toUpperCase()} 标准模板`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "模板下载失败");
        }
    };

    const canSubmit =
        !readOnly &&
        !submitting &&
        !uploadingImages &&
        !parsingSheet &&
        !(sourceTab === "sheet" && Boolean(sheetFileError)) &&
        currentRows.length > 0 &&
        errorRowCount === 0 &&
        Boolean(activeModelMeta.logicalModelId || activeModelMeta.channelModelId) &&
        (quoteState.data ? quoteState.data.sufficient : true);

    const handleSubmitBatch = async () => {
        if (!canSubmit) {
            if (errorRowCount > 0) {
                message.error(`存在 ${errorRowCount} 条标红错误行，请先修正或移除`);
            }
            return;
        }

        const effectiveSourceType: ShopBatchSourceType = sourceTab === "images" ? "images" : sheetSourceType;
        const missingPromptInImages = sourceTab === "images" && currentRows.some((row) => !row.prompt.trim() && !defaultImagePrompt.trim() && !promptPrefix.trim() && !promptSuffix.trim());
        if (missingPromptInImages) {
            message.error("请填写默认生图提示词，或为每张图片单独填写提示词");
            return;
        }

        setSubmitting(true);
        try {
            const result = await createShopBatch({
                title: batchTitle.trim() || `批量生图（${currentRows.length}张）`,
                sourceType: effectiveSourceType,
                logicalModelId: activeModelMeta.logicalModelId || undefined,
                channelModelId: activeModelMeta.channelModelId || undefined,
                commonConfig: {
                    ratio: globalRatio,
                    resolution: globalResolution,
                    promptPrefix: promptPrefix.trim() || undefined,
                    promptSuffix: promptSuffix.trim() || undefined,
                },
                idempotencyKey: nanoid(),
                items: currentRows.map((row, idx) => {
                    const basePrompt = row.prompt.trim() || (sourceTab === "images" ? defaultImagePrompt.trim() : "");
                    const fullPrompt = row.scene?.trim() ? `${basePrompt}，场景：${row.scene.trim()}` : basePrompt;
                    const override: Record<string, unknown> = {};
                    if (row.ratio?.trim()) {
                        override.ratio = row.ratio.trim();
                        override.size = row.ratio.trim();
                    }
                    if (row.language?.trim()) {
                        override.language = row.language.trim();
                    }
                    return {
                        rowIndex: idx + 1,
                        skuId: row.skuId.trim(),
                        productName: row.productName.trim(),
                        sourceResourceId: row.sourceResourceId || undefined,
                        prompt: fullPrompt,
                        override: Object.keys(override).length > 0 ? override : undefined,
                    };
                }),
            });

            setActiveBatchId(result.batch.id);
            message.success(`批次已创建，共 ${result.batch.totalCount} 项正在排队调度`);
            void queryClient.invalidateQueries({ queryKey: ["shop-batches", userId] });
            void queryClient.invalidateQueries({ queryKey: ["shop-batch-detail", userId, result.batch.id] });
        } catch (error) {
            if (error instanceof ApiError && error.reason === "INSUFFICIENT_CREDITS") {
                message.error("积分余额不足，请先充值后提交批次");
            } else {
                message.error(error instanceof Error ? error.message : "提交批量任务失败");
            }
        } finally {
            setSubmitting(false);
        }
    };

    const handleRetryFailed = async () => {
        if (!activeBatch || readOnly) return;
        setRetrying(true);
        try {
            const detail = await retryFailedShopBatchItems(activeBatch.id);
            message.success("已重新入队全部失败项");
            queryClient.setQueryData(["shop-batch-detail", userId, activeBatch.id], detail);
            void queryClient.invalidateQueries({ queryKey: ["shop-batches", userId] });
        } catch (error) {
            message.error(error instanceof Error ? error.message : "重试失败项出错");
        } finally {
            setRetrying(false);
        }
    };

    const handleCancelBatch = () => {
        if (!activeBatch) return;
        modal.confirm({
            title: "确认停止当前批次队列？",
            content: "未调度的排队项将立即取消（不扣费），已提交生成中的任务也会尝试取消并自动退款。",
            okText: "一键停止",
            okButtonProps: { danger: true },
            cancelText: "继续等待",
            onOk: async () => {
                setCanceling(true);
                try {
                    const detail = await cancelShopBatch(activeBatch.id);
                    message.success("批次队列已停止");
                    queryClient.setQueryData(["shop-batch-detail", userId, activeBatch.id], detail);
                    void queryClient.invalidateQueries({ queryKey: ["shop-batches", userId] });
                } catch (error) {
                    message.error(error instanceof Error ? error.message : "停止队列失败");
                } finally {
                    setCanceling(false);
                }
            },
        });
    };

    const handleDownloadZip = async () => {
        if (!activeBatch) return;
        setDownloadingZip(true);
        try {
            const { blob, filename } = await downloadShopBatchZip(activeBatch.id);
            triggerBlobDownload(blob, filename);
            message.success(`已开始下载 ${filename}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "导出 ZIP 失败");
        } finally {
            setDownloadingZip(false);
        }
    };

    const completedCount = (activeBatch?.succeededCount ?? 0) + (activeBatch?.failedCount ?? 0) + (activeBatch?.canceledCount ?? 0);
    const progressPercent = activeBatch && activeBatch.totalCount > 0 ? Math.min(100, Math.round((completedCount / activeBatch.totalCount) * 100)) : 0;

    return (
        <WorkspacePage>
            <div className="shop-batch-page">
                <header className="shop-batch-header">
                    <div className="shop-batch-header-copy">
                        <h1 className="shop-batch-title">批量生图工作台</h1>
                        <p className="shop-batch-subtitle">{`拖拽商品图或导入 .xlsx / .csv 表格，单批最多 ${BATCH_MAX_ROWS} 张，支持逐行校验、失败重试与按 SKU 导出 ZIP。`}</p>
                    </div>
                    <div className="shop-batch-header-actions">
                        <Dropdown
                            trigger={["click"]}
                            menu={{
                                items: [
                                    { key: "xlsx", label: "下载 .xlsx 模板", icon: <FileSpreadsheet className="size-3.5" aria-hidden />, onClick: () => void handleDownloadTemplate("xlsx") },
                                    { key: "csv", label: "下载 .csv 模板", icon: <Download className="size-3.5" aria-hidden />, onClick: () => void handleDownloadTemplate("csv") },
                                ],
                            }}
                        >
                            <Button size="small" icon={<Download className="size-3.5" aria-hidden />}>
                                下载模板 <ChevronDown className="size-3.5" aria-hidden />
                            </Button>
                        </Dropdown>
                    </div>
                </header>

                {readOnly ? (
                    <div className="shop-batch-banner" role="status">
                        <span className="shop-batch-banner-copy">
                            <Lock className="size-4" aria-hidden />
                            <span>当前账号尚未开启电商创作功能（只读模式），仍可查看历史批次进度与导出成功图片 ZIP。</span>
                        </span>
                    </div>
                ) : null}

                <div className="shop-batch-workspace">
                    {/* 左侧：数据导入与可编辑校验表 */}
                    <section className="shop-batch-panel" aria-label="批量任务配置与数据导入">
                        <div className="shop-batch-panel-head">
                            <Segmented
                                value={sourceTab}
                                onChange={(val) => setSourceTab(val as "images" | "sheet")}
                                options={[
                                    { label: "拖拽商品图", value: "images" },
                                    { label: "上传表格", value: "sheet" },
                                ]}
                            />
                            <div style={{ display: "flex", gap: "var(--space-2)", alignItems: "center" }}>
                                {currentRows.length > 0 ? <Tag color={errorRowCount > 0 ? "error" : "success"}>{`有效 ${validRowCount} / 总计 ${currentRows.length}`}</Tag> : null}
                                {errorRowCount > 0 ? (
                                    <Button size="small" danger onClick={handleRemoveErrorRows}>
                                        移除 {errorRowCount} 条错误行
                                    </Button>
                                ) : null}
                                {currentRows.length > 0 ? (
                                    <Button size="small" onClick={() => setCurrentRows([])}>
                                        清空列表
                                    </Button>
                                ) : null}
                            </div>
                        </div>

                        {sourceTab === "images" ? (
                            <>
                                <input
                                    ref={imageInputRef}
                                    type="file"
                                    accept="image/*"
                                    multiple
                                    hidden
                                    onChange={(event: ChangeEvent<HTMLInputElement>) => {
                                        const files = Array.from(event.target.files || []);
                                        void handleUploadImages(files);
                                    }}
                                />
                                <div
                                    role="button"
                                    tabIndex={readOnly ? -1 : 0}
                                    className={`shop-batch-dropzone ${dragOver ? "is-drag" : ""} ${readOnly ? "is-disabled" : ""}`}
                                    onClick={() => !readOnly && !uploadingImages && imageInputRef.current?.click()}
                                    onKeyDown={(event) => {
                                        if ((event.key === "Enter" || event.key === " ") && !readOnly && !uploadingImages) {
                                            event.preventDefault();
                                            imageInputRef.current?.click();
                                        }
                                    }}
                                    onDragOver={(event) => {
                                        event.preventDefault();
                                        if (!readOnly) setDragOver(true);
                                    }}
                                    onDragLeave={() => setDragOver(false)}
                                    onDrop={handleDrop}
                                >
                                    {uploadingImages ? <LoaderCircle className="size-6 animate-spin" aria-hidden /> : <ImagePlus className="size-6" aria-hidden />}
                                    <div className="shop-batch-dropzone-title">{uploadingImages ? uploadProgressText || "正在上传图片..." : "拖拽商品图到此处，或点击选择"}</div>
                                    <p className="shop-batch-hint">自动按文件名生成商品名与 SKU 编号，支持单行独立覆写提示词与画幅比例。</p>
                                </div>
                                <div className="shop-batch-field">
                                    <label className="shop-batch-label" htmlFor="shop-batch-default-prompt">
                                        默认画面提示词（当某一行未单独填写时生效）
                                    </label>
                                    <Input.TextArea
                                        id="shop-batch-default-prompt"
                                        rows={2}
                                        disabled={readOnly}
                                        value={defaultImagePrompt}
                                        onChange={(event) => setDefaultImagePrompt(event.target.value)}
                                        placeholder="例如：商业棚拍柔光，米白石材台面，高清产品质感"
                                    />
                                </div>
                            </>
                        ) : (
                            <>
                                <input
                                    ref={sheetInputRef}
                                    type="file"
                                    accept=".xlsx,.csv"
                                    hidden
                                    onChange={(event: ChangeEvent<HTMLInputElement>) => {
                                        const file = event.target.files?.[0];
                                        if (file) void handleSpreadsheetFile(file);
                                    }}
                                />
                                <div
                                    role="button"
                                    tabIndex={readOnly ? -1 : 0}
                                    className={`shop-batch-dropzone ${dragOver ? "is-drag" : ""} ${readOnly ? "is-disabled" : ""}`}
                                    onClick={() => !readOnly && !parsingSheet && sheetInputRef.current?.click()}
                                    onKeyDown={(event) => {
                                        if ((event.key === "Enter" || event.key === " ") && !readOnly && !parsingSheet) {
                                            event.preventDefault();
                                            sheetInputRef.current?.click();
                                        }
                                    }}
                                    onDragOver={(event) => {
                                        event.preventDefault();
                                        if (!readOnly) setDragOver(true);
                                    }}
                                    onDragLeave={() => setDragOver(false)}
                                    onDrop={handleDrop}
                                >
                                    {parsingSheet ? <LoaderCircle className="size-6 animate-spin" aria-hidden /> : <Upload className="size-6" aria-hidden />}
                                    <div className="shop-batch-dropzone-title">{parsingSheet ? "正在解析表格..." : sheetFileName ? `已选择：${sheetFileName}` : "拖拽或点击上传 .xlsx / .csv 表格"}</div>
                                    <p className="shop-batch-hint">{`文件 ≤ ${BATCH_MAX_FILE_BYTES / (1024 * 1024)} MB；支持中英文表头（sku_id/SKU编号、product_name/商品名、prompt/提示词）。`}</p>
                                    <div className="shop-batch-dropzone-actions" onClick={(event) => event.stopPropagation()}>
                                        <Button size="small" icon={<Download className="size-3.5" aria-hidden />} onClick={() => void handleDownloadTemplate("xlsx")}>
                                            .xlsx 模板
                                        </Button>
                                        <Button size="small" icon={<FileSpreadsheet className="size-3.5" aria-hidden />} onClick={() => void handleDownloadTemplate("csv")}>
                                            .csv 模板
                                        </Button>
                                    </div>
                                </div>
                                {sheetFileError ? (
                                    <div className="shop-batch-banner is-error" role="alert">
                                        <span className="shop-batch-banner-copy">
                                            <AlertCircle className="size-4" aria-hidden />
                                            <span>{sheetFileError}</span>
                                        </span>
                                    </div>
                                ) : null}
                            </>
                        )}

                        {errorRowCount > 0 ? (
                            <div className="shop-batch-banner is-error" role="alert">
                                <span className="shop-batch-banner-copy">
                                    <AlertCircle className="size-4" aria-hidden />
                                    <span>{`检测到 ${errorRowCount} 行缺失必填字段或格式错误（已标红），请直接在表格内修正或剔除错误行后再提交。`}</span>
                                </span>
                            </div>
                        ) : null}

                        {currentRows.length === 0 ? (
                            <EmptyState
                                size="default"
                                icon={sourceTab === "images" ? ImagePlus : FileSpreadsheet}
                                title={sourceTab === "images" ? "尚未添加商品图" : "尚未导入表格数据"}
                                description={sourceTab === "images" ? "拖拽商品图到上方区域即可自动生成 SKU 行。" : "上传符合模板格式的 .xlsx 或 .csv 文件，系统会自动逐行校验。"}
                            />
                        ) : (
                            <div className="shop-batch-table-wrap">
                                <table className="shop-batch-table">
                                    <thead>
                                        <tr>
                                            <th style={{ width: 44 }}>#</th>
                                            {sourceTab === "images" ? <th style={{ width: 62 }}>原图</th> : null}
                                            <th style={{ width: 132 }}>SKU编号 *</th>
                                            <th style={{ width: 150 }}>商品名 *</th>
                                            <th>提示词{sourceTab === "sheet" ? " *" : "（留空用默认）"}</th>
                                            <th style={{ width: 100 }}>画幅覆写</th>
                                            <th style={{ width: 52 }}>操作</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {currentRows.map((row, idx) => {
                                            const hasError = row.errors.length > 0;
                                            return (
                                                <tr key={row.id} className={hasError ? "is-error" : undefined}>
                                                    <td>{idx + 1}</td>
                                                    {sourceTab === "images" ? <td>{row.previewUrl ? <img className="shop-batch-thumb" src={row.previewUrl} alt={row.productName} /> : null}</td> : null}
                                                    <td>
                                                        <Input
                                                            size="small"
                                                            disabled={readOnly}
                                                            status={!row.skuId.trim() ? "error" : undefined}
                                                            value={row.skuId}
                                                            onChange={(event) => handleUpdateRow(row.id, { skuId: event.target.value })}
                                                            placeholder="SKU-001"
                                                        />
                                                    </td>
                                                    <td>
                                                        <Input
                                                            size="small"
                                                            disabled={readOnly}
                                                            status={!row.productName.trim() ? "error" : undefined}
                                                            value={row.productName}
                                                            onChange={(event) => handleUpdateRow(row.id, { productName: event.target.value })}
                                                            placeholder="商品名称"
                                                        />
                                                    </td>
                                                    <td>
                                                        <Input.TextArea
                                                            size="small"
                                                            autoSize={{ minRows: 1, maxRows: 3 }}
                                                            disabled={readOnly}
                                                            status={sourceTab === "sheet" && !row.prompt.trim() ? "error" : undefined}
                                                            value={row.prompt}
                                                            onChange={(event) => handleUpdateRow(row.id, { prompt: event.target.value })}
                                                            placeholder={sourceTab === "images" ? "留空则使用默认提示词" : "必填生图提示词"}
                                                        />
                                                        {hasError ? (
                                                            <div className="shop-batch-row-errors">
                                                                {row.errors.map((err, errIdx) => (
                                                                    <span key={errIdx}>{err}</span>
                                                                ))}
                                                            </div>
                                                        ) : null}
                                                    </td>
                                                    <td>
                                                        <Select
                                                            size="small"
                                                            allowClear
                                                            disabled={readOnly}
                                                            style={{ width: "100%" }}
                                                            value={row.ratio || undefined}
                                                            placeholder={globalRatio}
                                                            options={RATIO_OPTIONS.map((item) => ({ value: item, label: item }))}
                                                            onChange={(value) => handleUpdateRow(row.id, { ratio: value || undefined })}
                                                        />
                                                    </td>
                                                    <td>
                                                        <Button type="text" size="small" danger disabled={readOnly} aria-label={`删除第 ${idx + 1} 行`} icon={<Trash2 className="size-3.5" aria-hidden />} onClick={() => handleRemoveRow(row.id)} />
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>

                    {/* 右侧：全局参数与实时报价 */}
                    <aside className="shop-batch-panel" aria-label="全局参数与报价">
                        <h2 className="shop-batch-panel-title">
                            <Coins className="size-4" aria-hidden />
                            <span>统一参数与实时报价</span>
                        </h2>

                        <div className="shop-batch-config-grid">
                            <div className="shop-batch-field is-span-2">
                                <label className="shop-batch-label" htmlFor="shop-batch-title">
                                    批次名称（可选）
                                </label>
                                <Input id="shop-batch-title" disabled={readOnly} value={batchTitle} onChange={(event) => setBatchTitle(event.target.value)} placeholder="例如：春季新品主图批次" maxLength={120} />
                            </div>

                            <div className="shop-batch-field is-span-2">
                                <label className="shop-batch-label" htmlFor="shop-batch-model">
                                    生图模型
                                </label>
                                <Select
                                    id="shop-batch-model"
                                    disabled={readOnly || imageModels.length === 0}
                                    value={selectedModel || undefined}
                                    placeholder={imageModels.length === 0 ? "暂无可用生图模型" : "请选择模型"}
                                    options={imageModels.map((model) => ({ value: model, label: modelDisplayName(config, model) }))}
                                    onChange={setSelectedModel}
                                />
                            </div>

                            <div className="shop-batch-field">
                                <span className="shop-batch-label">全局画幅</span>
                                <Select value={globalRatio} disabled={readOnly} options={RATIO_OPTIONS.map((item) => ({ value: item, label: item }))} onChange={setGlobalRatio} />
                            </div>

                            <div className="shop-batch-field">
                                <span className="shop-batch-label">输出清晰度</span>
                                <Select value={globalResolution} disabled={readOnly} options={RESOLUTION_OPTIONS} onChange={setGlobalResolution} />
                            </div>

                            <div className="shop-batch-field is-span-2">
                                <label className="shop-batch-label" htmlFor="shop-batch-prefix">
                                    统一前缀（可选）
                                </label>
                                <Input id="shop-batch-prefix" disabled={readOnly} value={promptPrefix} onChange={(event) => setPromptPrefix(event.target.value)} placeholder="自动拼接在每条提示词之前" />
                            </div>

                            <div className="shop-batch-field is-span-2">
                                <label className="shop-batch-label" htmlFor="shop-batch-suffix">
                                    统一后缀（可选）
                                </label>
                                <Input id="shop-batch-suffix" disabled={readOnly} value={promptSuffix} onChange={(event) => setPromptSuffix(event.target.value)} placeholder="例如：8K高清细节，无文字水印" />
                            </div>
                        </div>

                        <div className={`shop-batch-quote-bar ${quoteState.data && !quoteState.data.sufficient ? "is-insufficient" : ""}`}>
                            <div className="shop-batch-quote-row">
                                <span>待提交任务数</span>
                                <span>{`${currentRows.length} 张`}</span>
                            </div>
                            <div className="shop-batch-quote-row">
                                <span>单张预估消耗</span>
                                <span>{quoteState.loading ? "计算中..." : quoteState.data ? `${formatCredits(quoteState.data.unitMicrocredits)} 积分` : "—"}</span>
                            </div>
                            <div className="shop-batch-quote-row">
                                <span>批次总价预估</span>
                                <span className="shop-batch-quote-total">{quoteState.loading ? "..." : quoteState.data ? `${formatCredits(quoteState.data.totalMicrocredits)} 积分` : "—"}</span>
                            </div>
                            {quoteState.data ? (
                                <div className="shop-batch-quote-row">
                                    <span>当前可用积分</span>
                                    <span>{`${formatCredits(quoteState.data.availableMicrocredits)} 积分`}</span>
                                </div>
                            ) : null}
                            {quoteState.error ? (
                                <p className="shop-batch-hint" style={{ color: "var(--sb-danger)" }}>
                                    {quoteState.error}
                                </p>
                            ) : null}
                            {quoteState.data && !quoteState.data.sufficient ? (
                                <Button size="small" icon={<Wallet className="size-3.5" aria-hidden />} onClick={() => openWorkspaceWallet()}>
                                    余额不足，去充值
                                </Button>
                            ) : null}
                        </div>

                        <Button type="primary" size="large" block icon={<Sparkles className="size-4" aria-hidden />} loading={submitting} disabled={!canSubmit} onClick={() => void handleSubmitBatch()}>
                            {currentRows.length > 0 ? `确认提交批量生图（${currentRows.length} 张）` : "请先导入商品图或表格"}
                        </Button>
                    </aside>
                </div>

                {/* 下方：批次历史与实时监控表 */}
                <section className="shop-batch-panel" aria-label="批次进度监控">
                    <div className="shop-batch-panel-head">
                        <h2 className="shop-batch-panel-title">
                            <RefreshCw className={`size-4 ${activeBatchQuery.isFetching ? "animate-spin" : ""}`} aria-hidden />
                            <span>批次队列与实时进度</span>
                        </h2>
                        <Button size="small" icon={<RefreshCw className="size-3.5" aria-hidden />} loading={batchesQuery.isFetching} onClick={() => void batchesQuery.refetch()}>
                            刷新列表
                        </Button>
                    </div>

                    {batchList.length === 0 ? (
                        <EmptyState size="default" icon={Layers} title="暂无批量生图记录" description="提交首个批次后，将在这里实时追踪每张 SKU 的排队、生成进度与失败原因。" />
                    ) : (
                        <div className="shop-batch-monitor-grid">
                            <div className="shop-batch-history-list">
                                {batchList.map((job) => {
                                    const meta = BATCH_STATUS_META[job.status] || { label: job.status, color: "default" };
                                    const isActive = job.id === activeBatchId;
                                    return (
                                        <button key={job.id} type="button" className={`shop-batch-history-item ${isActive ? "is-active" : ""}`} onClick={() => setActiveBatchId(job.id)}>
                                            <div className="shop-batch-history-top">
                                                <span className="shop-batch-history-name">{job.title}</span>
                                                <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
                                                    {meta.label}
                                                </Tag>
                                            </div>
                                            <div className="shop-batch-history-top" style={{ fontSize: "var(--fs-caption)", color: "var(--sb-ink-muted)" }}>
                                                <span>{`${job.succeededCount}/${job.totalCount} 成功 · ${job.failedCount} 失败`}</span>
                                                <span>{formatTime(job.createdAt)}</span>
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>

                            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)", minWidth: 0 }}>
                                {activeBatch ? (
                                    <>
                                        <div className="shop-batch-panel-head">
                                            <div>
                                                <h3 className="shop-batch-panel-title">{activeBatch.title}</h3>
                                                <p className="shop-batch-hint">{`来源：${activeBatch.sourceType.toUpperCase()} · 预估消耗 ${formatCredits(activeBatch.estimatedMicrocredits)} 积分`}</p>
                                            </div>
                                            <div className="shop-batch-monitor-actions">
                                                <Button icon={<RotateCcw className="size-3.5" aria-hidden />} loading={retrying} disabled={readOnly || activeBatch.failedCount === 0} onClick={() => void handleRetryFailed()}>
                                                    仅重试失败项
                                                </Button>
                                                <Button danger icon={<StopCircle className="size-3.5" aria-hidden />} loading={canceling} disabled={!isBatchActive(activeBatch)} onClick={handleCancelBatch}>
                                                    一键停止队列
                                                </Button>
                                                <Button type="primary" icon={<Download className="size-3.5" aria-hidden />} loading={downloadingZip} disabled={activeBatch.succeededCount === 0} onClick={() => void handleDownloadZip()}>
                                                    导出成功图片 ZIP
                                                </Button>
                                            </div>
                                        </div>

                                        <Progress percent={progressPercent} status={activeBatch.status === "failed" ? "exception" : isBatchActive(activeBatch) ? "active" : "normal"} />

                                        <div className="shop-batch-stats">
                                            <div className="shop-batch-stat">
                                                <span className="shop-batch-stat-label">总数</span>
                                                <span className="shop-batch-stat-value">{activeBatch.totalCount}</span>
                                            </div>
                                            <div className="shop-batch-stat">
                                                <span className="shop-batch-stat-label">成功</span>
                                                <span className="shop-batch-stat-value is-ok">{activeBatch.succeededCount}</span>
                                            </div>
                                            <div className="shop-batch-stat">
                                                <span className="shop-batch-stat-label">失败</span>
                                                <span className="shop-batch-stat-value is-danger">{activeBatch.failedCount}</span>
                                            </div>
                                            <div className="shop-batch-stat">
                                                <span className="shop-batch-stat-label">已取消</span>
                                                <span className="shop-batch-stat-value">{activeBatch.canceledCount}</span>
                                            </div>
                                        </div>

                                        <div className="shop-batch-table-wrap">
                                            <table className="shop-batch-table">
                                                <thead>
                                                    <tr>
                                                        <th style={{ width: 44 }}>#</th>
                                                        <th style={{ width: 62 }}>结果图</th>
                                                        <th style={{ width: 120 }}>SKU</th>
                                                        <th style={{ width: 140 }}>商品名</th>
                                                        <th>状态 / 错误</th>
                                                        <th>提示词</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {activeItems.map((item: ShopBatchItem) => {
                                                        const statusMeta = ITEM_STATUS_META[item.status] || { label: item.status, color: "default" };
                                                        const imgResId = item.outputResourceId || item.sourceResourceId;
                                                        return (
                                                            <tr key={item.id} className={item.status === "failed" ? "is-error" : undefined}>
                                                                <td>{item.rowIndex}</td>
                                                                <td>{imgResId ? <img className="shop-batch-thumb" src={resourceFileUrl(imgResId)} alt={item.productName || item.skuId || "预览"} /> : <span className="shop-batch-hint">—</span>}</td>
                                                                <td>{item.skuId || "—"}</td>
                                                                <td>{item.productName || "—"}</td>
                                                                <td>
                                                                    <Tag color={statusMeta.color}>{statusMeta.label}</Tag>
                                                                    {item.errorMessage ? <div className="shop-batch-row-errors">{item.errorMessage}</div> : null}
                                                                </td>
                                                                <td style={{ maxWidth: 320, color: "var(--sb-ink-secondary)" }}>{item.prompt || "—"}</td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    </>
                                ) : null}
                            </div>
                        </div>
                    )}
                </section>
            </div>
        </WorkspacePage>
    );
}
