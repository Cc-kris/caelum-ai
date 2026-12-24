import { Button, Input, InputNumber, Select } from "antd";
import { Globe, ImagePlus, Sparkles, Trash2, Upload } from "lucide-react";
import { useRef } from "react";

import { EmptyState } from "@/components/ui/product/empty-state";
import type { ShopDetailResearchResult } from "@/services/api/shop-detail";

import { DETAIL_LANGUAGE_OPTIONS, DETAIL_MAX_PRODUCT_IMAGES, DETAIL_MAX_SCREENS, DETAIL_MIN_SCREENS, DETAIL_PLATFORM_OPTIONS, DETAIL_RATIO_OPTIONS, DETAIL_RESOLUTION_OPTIONS, type DetailModelOption, type DetailUploadedImage } from "./detail-types";

export interface StepResearchProps {
    readOnly: boolean;
    productName: string;
    onProductNameChange: (value: string) => void;
    category: string;
    onCategoryChange: (value: string) => void;
    platform: string;
    onPlatformChange: (value: string) => void;
    language: string;
    onLanguageChange: (value: string) => void;
    sellingPoints: string;
    onSellingPointsChange: (value: string) => void;
    style: string;
    onStyleChange: (value: string) => void;
    instruction: string;
    onInstructionChange: (value: string) => void;
    pageCount: number;
    onPageCountChange: (value: number) => void;
    ratio: string;
    onRatioChange: (value: string) => void;
    resolution: string;
    onResolutionChange: (value: string) => void;
    modelValue: string;
    onModelValueChange: (value: string) => void;
    modelOptions: DetailModelOption[];
    productImages: DetailUploadedImage[];
    referenceImage: DetailUploadedImage | null;
    uploadingProduct: boolean;
    uploadingReference: boolean;
    onUploadProductImages: (files: FileList) => void;
    onRemoveProductImage: (resourceId: string) => void;
    onUploadReferenceImage: (file: File) => void;
    onRemoveReferenceImage: () => void;
    researching: boolean;
    researchResult: ShopDetailResearchResult | null;
    onRunResearch: () => void;
    planning: boolean;
    onGeneratePlan: () => void;
}

export function StepResearch(props: StepResearchProps) {
    const productFileInputRef = useRef<HTMLInputElement | null>(null);
    const refFileInputRef = useRef<HTMLInputElement | null>(null);

    const canAddMoreProducts = props.productImages.length < DETAIL_MAX_PRODUCT_IMAGES && !props.readOnly;
    const researchDisabled = props.readOnly || props.researching || !props.productName.trim();
    const planDisabled = props.readOnly || props.planning || !props.productName.trim() || props.productImages.length === 0;

    return (
        <div className="shop-detail-grid-2">
            {/* 左侧：商品录入与素材上传 */}
            <section className="shop-detail-panel">
                <div className="shop-detail-panel-head">
                    <div>
                        <h2 className="shop-detail-panel-title">商品资料与参考素材</h2>
                        <p className="shop-detail-panel-hint">上传 1~5 张商品实拍图，可选上传 1 张参考竞品长图用于拆屏。</p>
                    </div>
                    <span className="shop-detail-count-badge">{`${props.productImages.length}/${DETAIL_MAX_PRODUCT_IMAGES} 张商品图`}</span>
                </div>

                {/* 商品图与参考长图并排上传 */}
                <div className="shop-detail-upload-pair">
                    <div className="shop-detail-field">
                        <span className="shop-detail-label">商品主图 / 细节图（1~5 张）</span>
                        <div className="shop-detail-upload-grid">
                            {props.productImages.map((img) => (
                                <div key={img.resourceId} className="shop-detail-thumb-card">
                                    <img src={img.previewUrl} alt={img.name} />
                                    {!props.readOnly ? (
                                        <button type="button" className="shop-detail-thumb-remove" aria-label={`移除商品图 ${img.name}`} onClick={() => props.onRemoveProductImage(img.resourceId)}>
                                            <Trash2 size={12} />
                                        </button>
                                    ) : null}
                                </div>
                            ))}
                            {canAddMoreProducts ? (
                                <button type="button" className="shop-detail-upload-tile" disabled={props.uploadingProduct} onClick={() => productFileInputRef.current?.click()}>
                                    <ImagePlus size={16} />
                                    <span>{props.uploadingProduct ? "上传中..." : "上传商品图"}</span>
                                </button>
                            ) : null}
                        </div>
                        <input
                            ref={productFileInputRef}
                            type="file"
                            accept="image/*"
                            multiple
                            hidden
                            onChange={(e) => {
                                if (e.target.files?.length) props.onUploadProductImages(e.target.files);
                                e.target.value = "";
                            }}
                        />
                    </div>

                    <div className="shop-detail-field">
                        <span className="shop-detail-label">参考竞品长图（可选）</span>
                        <div className="shop-detail-upload-grid">
                            {props.referenceImage ? (
                                <div className="shop-detail-thumb-card">
                                    <img src={props.referenceImage.previewUrl} alt={props.referenceImage.name} />
                                    {!props.readOnly ? (
                                        <button type="button" className="shop-detail-thumb-remove" aria-label="移除参考长图" onClick={props.onRemoveReferenceImage}>
                                            <Trash2 size={12} />
                                        </button>
                                    ) : null}
                                </div>
                            ) : (
                                <button type="button" className="shop-detail-upload-tile" disabled={props.readOnly || props.uploadingReference} onClick={() => refFileInputRef.current?.click()}>
                                    <Upload size={16} />
                                    <span>{props.uploadingReference ? "上传中..." : "上传长图"}</span>
                                </button>
                            )}
                        </div>
                        <input
                            ref={refFileInputRef}
                            type="file"
                            accept="image/*"
                            hidden
                            onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) props.onUploadReferenceImage(file);
                                e.target.value = "";
                            }}
                        />
                    </div>
                </div>

                {/* 基础信息表单 */}
                <div className="shop-detail-form-grid">
                    <div className="shop-detail-field shop-detail-field-full">
                        <label className="shop-detail-label" htmlFor="sd-product-name">
                            商品名称
                        </label>
                        <Input id="sd-product-name" value={props.productName} disabled={props.readOnly} maxLength={160} placeholder="例如：轻量冰感防晒衣 UPF50+ 透气速干" onChange={(e) => props.onProductNameChange(e.target.value)} />
                    </div>
                    <div className="shop-detail-field">
                        <label className="shop-detail-label" htmlFor="sd-category">
                            商品类目
                        </label>
                        <Input id="sd-category" value={props.category} disabled={props.readOnly} placeholder="例如：服装 / 美妆 / 数码" onChange={(e) => props.onCategoryChange(e.target.value)} />
                    </div>
                    <div className="shop-detail-field">
                        <label className="shop-detail-label" htmlFor="sd-platform">
                            目标电商平台
                        </label>
                        <Select id="sd-platform" value={props.platform} disabled={props.readOnly} options={[...DETAIL_PLATFORM_OPTIONS]} onChange={props.onPlatformChange} />
                    </div>
                    <div className="shop-detail-field">
                        <label className="shop-detail-label" htmlFor="sd-language">
                            输出文案语言
                        </label>
                        <Select id="sd-language" value={props.language} disabled={props.readOnly} options={[...DETAIL_LANGUAGE_OPTIONS]} onChange={props.onLanguageChange} />
                    </div>
                    <div className="shop-detail-field">
                        <label className="shop-detail-label" htmlFor="sd-page-count">
                            详情屏数（5~15 屏）
                        </label>
                        <InputNumber
                            id="sd-page-count"
                            min={DETAIL_MIN_SCREENS}
                            max={DETAIL_MAX_SCREENS}
                            value={props.pageCount}
                            disabled={props.readOnly}
                            style={{ width: "100%" }}
                            onChange={(value) => props.onPageCountChange(Math.max(DETAIL_MIN_SCREENS, Math.min(DETAIL_MAX_SCREENS, Number(value) || 8)))}
                        />
                    </div>
                    <div className="shop-detail-field">
                        <label className="shop-detail-label" htmlFor="sd-ratio">
                            单屏比例
                        </label>
                        <Select id="sd-ratio" value={props.ratio} disabled={props.readOnly} options={[...DETAIL_RATIO_OPTIONS]} onChange={props.onRatioChange} />
                    </div>
                    <div className="shop-detail-field">
                        <label className="shop-detail-label" htmlFor="sd-resolution">
                            出图分辨率
                        </label>
                        <Select id="sd-resolution" value={props.resolution} disabled={props.readOnly} options={[...DETAIL_RESOLUTION_OPTIONS]} onChange={props.onResolutionChange} />
                    </div>
                    <div className="shop-detail-field shop-detail-field-full">
                        <label className="shop-detail-label" htmlFor="sd-model">
                            生成模型
                        </label>
                        <Select
                            id="sd-model"
                            value={props.modelValue || undefined}
                            disabled={props.readOnly}
                            placeholder={props.modelOptions.length ? "选择生图模型" : "使用系统默认生图模型"}
                            allowClear
                            options={props.modelOptions.map((opt) => ({
                                value: opt.value,
                                label: opt.priceLabel ? `${opt.label}（${opt.priceLabel}）` : opt.label,
                            }))}
                            onChange={(value) => props.onModelValueChange(value || "")}
                        />
                    </div>
                    <div className="shop-detail-field shop-detail-field-full">
                        <label className="shop-detail-label" htmlFor="sd-selling-points">
                            核心卖点（逗号或换行分隔）
                        </label>
                        <Input.TextArea
                            id="sd-selling-points"
                            value={props.sellingPoints}
                            disabled={props.readOnly}
                            rows={2}
                            placeholder="例如：UPF50+ 凉感面料、整衣仅重 120g、可收纳口袋设计"
                            onChange={(e) => props.onSellingPointsChange(e.target.value)}
                        />
                    </div>
                    <div className="shop-detail-field">
                        <label className="shop-detail-label" htmlFor="sd-style">
                            视觉风格（可选）
                        </label>
                        <Input id="sd-style" value={props.style} disabled={props.readOnly} placeholder="例如：极简棚拍、清新自然光" onChange={(e) => props.onStyleChange(e.target.value)} />
                    </div>
                    <div className="shop-detail-field">
                        <label className="shop-detail-label" htmlFor="sd-instruction">
                            补充策划要求（可选）
                        </label>
                        <Input id="sd-instruction" value={props.instruction} disabled={props.readOnly} placeholder="例如：首屏突出清凉透气对比" onChange={(e) => props.onInstructionChange(e.target.value)} />
                    </div>
                </div>
            </section>

            {/* 右侧：AI 联网调研卖点卡片 */}
            <section className="shop-detail-panel">
                <div className="shop-detail-panel-head">
                    <div>
                        <h2 className="shop-detail-panel-title">AI 联网调研卖点</h2>
                        <p className="shop-detail-panel-hint">自动整合市场卖点、用户痛点与竞品表达角度，未配置联网搜索时自动结合行业知识生成。</p>
                    </div>
                    {props.researchResult ? (
                        props.researchResult.searchUsed ? (
                            <span className="shop-detail-live-badge">
                                <Globe size={13} />
                                {`已启用联网搜索（${props.researchResult.searchProvider}）`}
                            </span>
                        ) : (
                            <span className="shop-detail-fallback-badge">未启用联网搜索，已基于商品资料与知识库策划</span>
                        )
                    ) : null}
                </div>

                <div className="shop-detail-hero-actions">
                    <Button icon={<Globe size={15} />} loading={props.researching} disabled={researchDisabled} onClick={props.onRunResearch}>
                        AI 联网调研卖点
                    </Button>
                    <Button type="primary" icon={<Sparkles size={15} />} loading={props.planning} disabled={planDisabled} onClick={props.onGeneratePlan}>
                        生成分屏大纲（{props.pageCount} 屏）
                    </Button>
                </div>

                {props.researchResult ? (
                    <div className="shop-detail-research-card">
                        <div>
                            <div className="shop-detail-label">提炼卖点（Highlights）</div>
                            <ul className="shop-detail-research-list">
                                {props.researchResult.highlights.map((item, idx) => (
                                    <li key={`h-${idx}`}>{item}</li>
                                ))}
                            </ul>
                        </div>
                        <div>
                            <div className="shop-detail-label">用户痛点（Pain Points）</div>
                            <ul className="shop-detail-research-list">
                                {props.researchResult.painPoints.map((item, idx) => (
                                    <li key={`p-${idx}`}>{item}</li>
                                ))}
                            </ul>
                        </div>
                        <div>
                            <div className="shop-detail-label">竞品表达角度（Competitor Angles）</div>
                            <ul className="shop-detail-research-list">
                                {props.researchResult.competitorAngles.map((item, idx) => (
                                    <li key={`c-${idx}`}>{item}</li>
                                ))}
                            </ul>
                        </div>
                        {props.researchResult.knowledgeRefs?.length ? (
                            <div className="shop-detail-field">
                                <span className="shop-detail-label">引用知识库条目</span>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-1-half)" }}>
                                    {props.researchResult.knowledgeRefs.map((ref) => (
                                        <span key={ref} className="shop-detail-count-badge" title={ref}>
                                            {ref}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        ) : null}
                    </div>
                ) : (
                    <EmptyState size="compact" icon={Globe} title="尚未运行卖点调研" description="输入商品名称后可点击「AI 联网调研卖点」获取结构化卖点与痛点建议，也可直接点击「生成分屏大纲」进入下一步。" />
                )}
            </section>
        </div>
    );
}
