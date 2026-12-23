import { Button, Progress, Segmented, Switch } from "antd";
import { Download, FileArchive, ImageDown, Layers } from "lucide-react";
import { useState } from "react";

import { EmptyState } from "@/components/ui/product/empty-state";
import type { ShopDetailLongImageFormat, ShopDetailLongImageWidth } from "@/services/api/shop-detail";

import { DETAIL_LONG_IMAGE_WIDTHS, type DetailScreenItem } from "./detail-types";

export interface StepExportProps {
    screens: DetailScreenItem[];
    longImageWidth: ShopDetailLongImageWidth;
    onLongImageWidthChange: (width: ShopDetailLongImageWidth) => void;
    longImageFormat: ShopDetailLongImageFormat;
    onLongImageFormatChange: (format: ShopDetailLongImageFormat) => void;
    exportingLong: boolean;
    onExportLongImage: () => void;
    exportingZip: boolean;
    zipProgress: number;
    onExportScreenZip: () => void;
    exportingPsd: boolean;
    psdProgress: number;
    psdProgressLabel: string;
    onExportPsdZip: (mergedPreview: boolean) => void;
}

export function StepExport(props: StepExportProps) {
    const [mergedPreview, setMergedPreview] = useState(false);

    const readyScreens = props.screens.filter((screen) => Boolean(screen.resourceId || screen.execution?.resourceId || screen.previewUrl));
    const readyResourceCount = props.screens.filter((screen) => Boolean(screen.resourceId || screen.execution?.resourceId)).length;

    return (
        <section className="shop-detail-panel">
            <div className="shop-detail-panel-head">
                <div>
                    <h2 className="shop-detail-panel-title">三格式成品交付</h2>
                    <p className="shop-detail-panel-hint">所有导出均不消耗积分；即使电商创作功能处于只读状态，仍可导出历史详情页的成品。</p>
                </div>
                <span className={`shop-detail-count-badge${readyScreens.length > 0 ? " is-ok" : ""}`}>{`可导出 ${readyScreens.length}/${props.screens.length} 屏`}</span>
            </div>

            {readyScreens.length === 0 ? (
                <EmptyState size="default" icon={Download} title="暂无可导出的成品图" description="完成整页生成或从右上角打开历史详情页项目后，即可在此导出无缝长图、分屏 ZIP 与分层 PSD。" />
            ) : (
                <div className="shop-detail-export-grid">
                    {/* 格式 1：无缝长图 */}
                    <article className="shop-detail-export-card">
                        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                            <div className="shop-detail-export-head">
                                <span className="shop-detail-export-icon">
                                    <ImageDown size={20} />
                                </span>
                                <div>
                                    <h3 className="shop-detail-panel-title" style={{ fontSize: 16 }}>
                                        ① 无缝长图
                                    </h3>
                                    <p className="shop-detail-panel-hint">服务端等比无边框拼接，直接用于电商详情上传。</p>
                                </div>
                            </div>

                            <div className="shop-detail-field">
                                <span className="shop-detail-label">目标宽度</span>
                                <Segmented
                                    block
                                    value={props.longImageWidth}
                                    options={DETAIL_LONG_IMAGE_WIDTHS.map((opt) => ({ value: opt.value, label: opt.label }))}
                                    onChange={(value) => props.onLongImageWidthChange(value as ShopDetailLongImageWidth)}
                                />
                                <span className="shop-detail-panel-hint">{DETAIL_LONG_IMAGE_WIDTHS.find((opt) => opt.value === props.longImageWidth)?.hint}</span>
                            </div>

                            <div className="shop-detail-field">
                                <span className="shop-detail-label">输出格式</span>
                                <Segmented
                                    block
                                    value={props.longImageFormat}
                                    options={[
                                        { value: "png", label: "PNG（无损）" },
                                        { value: "jpeg", label: "JPEG（体积更小）" },
                                    ]}
                                    onChange={(value) => props.onLongImageFormatChange(value as ShopDetailLongImageFormat)}
                                />
                            </div>
                        </div>

                        <Button type="primary" block icon={<Download size={15} />} loading={props.exportingLong} disabled={readyResourceCount === 0} onClick={props.onExportLongImage}>
                            {`导出长图（${readyResourceCount} 屏）`}
                        </Button>
                    </article>

                    {/* 格式 2：分屏 ZIP */}
                    <article className="shop-detail-export-card">
                        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                            <div className="shop-detail-export-head">
                                <span className="shop-detail-export-icon">
                                    <FileArchive size={20} />
                                </span>
                                <div>
                                    <h3 className="shop-detail-panel-title" style={{ fontSize: 16 }}>
                                        ② 分屏 ZIP 包
                                    </h3>
                                    <p className="shop-detail-panel-hint">按顺序编号打包每屏高清原图，方便运营按屏上传或二次排版。</p>
                                </div>
                            </div>
                            <p className="shop-detail-panel-hint">{`内含 01_首屏 ~ ${String(readyScreens.length).padStart(2, "0")}_尾屏 独立图片文件。`}</p>
                            {props.exportingZip ? <Progress percent={props.zipProgress} size="small" /> : null}
                        </div>

                        <Button block icon={<FileArchive size={15} />} loading={props.exportingZip} onClick={props.onExportScreenZip}>
                            下载分屏 ZIP
                        </Button>
                    </article>

                    {/* 格式 3：防 OOM 分层 PSD */}
                    <article className="shop-detail-export-card">
                        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                            <div className="shop-detail-export-head">
                                <span className="shop-detail-export-icon">
                                    <Layers size={20} />
                                </span>
                                <div>
                                    <h3 className="shop-detail-panel-title" style={{ fontSize: 16 }}>
                                        ③ 分层 PSD（防 OOM）
                                    </h3>
                                    <p className="shop-detail-panel-hint">逐屏生成独立 PSD（底图 + 可编辑文案标注层），上限 2000×4000，写完即释放画布内存。</p>
                                </div>
                            </div>

                            <div className="shop-detail-screen-head">
                                <span className="shop-detail-label">前 5 屏合并预览 PSD</span>
                                <Switch checked={mergedPreview} onChange={setMergedPreview} />
                            </div>
                            {props.exportingPsd ? (
                                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                    <Progress percent={props.psdProgress} size="small" />
                                    {props.psdProgressLabel ? <span className="shop-detail-panel-hint">{props.psdProgressLabel}</span> : null}
                                </div>
                            ) : null}
                        </div>

                        <Button block icon={<Layers size={15} />} loading={props.exportingPsd} onClick={() => props.onExportPsdZip(mergedPreview)}>
                            下载 detail-psd-pack.zip
                        </Button>
                    </article>
                </div>
            )}
        </section>
    );
}
