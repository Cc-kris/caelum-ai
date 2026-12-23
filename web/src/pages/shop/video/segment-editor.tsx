import { Button, Input, Select, Switch, Tag } from "antd";
import { ArrowDown, ArrowUp, Mic, Plus, Trash2 } from "lucide-react";

import type { VideoReplicationVoice } from "@/services/api/video-replication";

import { MAX_SEGMENTS, MIN_SEGMENTS, SHOT_TYPE_OPTIONS, type SegmentDraft, type UploadedMediaItem } from "./video-helpers";

export interface VideoModelSelectOption {
    value: string;
    label: string;
    recommended?: boolean;
    tag?: string;
    disabled?: boolean;
}

export interface SegmentEditorProps {
    segments: SegmentDraft[];
    productImages: UploadedMediaItem[];
    videoModels: VideoModelSelectOption[];
    voices: VideoReplicationVoice[];
    defaultVideoModelId: string;
    voiceId: string;
    maxSegments?: number;
    voiceCloningEnabled?: boolean;
    disabled?: boolean;
    onChangeDefaultModel: (modelId: string) => void;
    onChangeVoiceId: (voiceId: string) => void;
    onOpenVoiceClone: () => void;
    onDeleteVoice: (voiceId: string) => void;
    onChangeSegments: (next: SegmentDraft[]) => void;
}

function renderVideoModelOption(option: { data?: VideoModelSelectOption; label?: unknown }) {
    const data = option.data;
    const labelText = data?.label || String(option.label ?? "");
    return (
        <span className="sv-model-option">
            <span className="sv-model-option-name">{labelText}</span>
            {data?.recommended ? (
                <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                    推荐
                </Tag>
            ) : null}
            {data?.tag ? <Tag style={{ marginInlineEnd: 0 }}>{data.tag}</Tag> : null}
        </span>
    );
}

export function SegmentEditor({
    segments,
    productImages,
    videoModels,
    voices,
    defaultVideoModelId,
    voiceId,
    maxSegments = MAX_SEGMENTS,
    voiceCloningEnabled = true,
    disabled = false,
    onChangeDefaultModel,
    onChangeVoiceId,
    onOpenVoiceClone,
    onDeleteVoice,
    onChangeSegments,
}: SegmentEditorProps) {
    const effectiveMaxSegments = Math.max(MIN_SEGMENTS, Math.min(MAX_SEGMENTS, maxSegments || MAX_SEGMENTS));
    const updateSegment = (index: number, patch: Partial<SegmentDraft>) => {
        onChangeSegments(
            segments.map((seg, i) => {
                if (i !== index) return seg;
                return { ...seg, ...patch };
            }),
        );
    };

    const moveSegment = (index: number, delta: -1 | 1) => {
        const target = index + delta;
        if (target < 0 || target >= segments.length) return;
        const copy = [...segments];
        const [item] = copy.splice(index, 1);
        copy.splice(target, 0, item);
        onChangeSegments(copy.map((seg, i) => ({ ...seg, segmentIndex: i })));
    };

    const removeSegment = (index: number) => {
        if (segments.length <= MIN_SEGMENTS) return;
        const next = segments.filter((_, i) => i !== index).map((seg, i) => ({ ...seg, segmentIndex: i }));
        onChangeSegments(next);
    };

    const addSegment = () => {
        if (segments.length >= effectiveMaxSegments) return;
        const last = segments[segments.length - 1];
        const startSec = last ? last.endSec : 0;
        const next: SegmentDraft = {
            key: `seg-${segments.length}-${Date.now()}`,
            segmentIndex: segments.length,
            startSec,
            endSec: startSec + 5,
            shotType: "medium",
            prompt: "",
            scriptText: "",
            productResourceId: productImages[0]?.resourceId || "",
            padProductImage: true,
            videoModelId: defaultVideoModelId,
        };
        onChangeSegments([...segments, next]);
    };

    const productOptions = productImages.map((img, i) => ({
        value: img.resourceId,
        label: `商品图 ${i + 1}${img.name ? ` · ${img.name.slice(0, 14)}` : ""}`,
    }));

    const selectedVoice = voices.find((v) => v.id === voiceId);

    return (
        <div className="sv-editor-wrap">
            <div className="sv-editor-toolbar">
                <div className="sv-editor-toolbar-group">
                    <span className="sv-field-label">默认视频模型</span>
                    <Select
                        className="sv-select-md"
                        placeholder={videoModels.length ? "选择视频模型" : "暂无可用视频模型"}
                        value={defaultVideoModelId || undefined}
                        options={videoModels}
                        optionRender={(option) => renderVideoModelOption({ data: option.data as VideoModelSelectOption, label: option.label })}
                        disabled={disabled || !videoModels.length}
                        onChange={(value) => onChangeDefaultModel(value)}
                    />
                </div>

                <div className="sv-editor-toolbar-group">
                    <span className="sv-field-label">口播音色</span>
                    <Select
                        className="sv-select-md"
                        allowClear
                        placeholder="不使用专属音色"
                        value={voiceId || undefined}
                        options={voices.map((v) => ({ value: v.id, label: `${v.name} (${Math.round((v.durationMs || 0) / 1000)}s)` }))}
                        disabled={disabled}
                        onChange={(value) => onChangeVoiceId(value || "")}
                    />
                    <Button icon={<Mic className="size-3.5" />} disabled={disabled || !voiceCloningEnabled} title={!voiceCloningEnabled ? "站点已关闭音色克隆" : undefined} onClick={onOpenVoiceClone}>
                        {voiceCloningEnabled ? "克隆音色" : "音色克隆已关闭"}
                    </Button>
                    {selectedVoice ? <Button type="text" danger icon={<Trash2 className="size-3.5" />} aria-label="删除所选音色" disabled={disabled} onClick={() => onDeleteVoice(selectedVoice.id)} /> : null}
                </div>

                <Button icon={<Plus className="size-3.5" />} disabled={disabled || segments.length >= effectiveMaxSegments} onClick={addSegment}>
                    添加分段（{segments.length}/{effectiveMaxSegments}）
                </Button>
            </div>

            <div className="sv-segment-list">
                {segments.map((seg, idx) => {
                    const refImage = productImages.find((img) => img.resourceId === seg.productResourceId) ?? productImages[0] ?? null;
                    const thumbSrc = seg.padProductImage && refImage?.paddedPreviewUrl ? refImage.paddedPreviewUrl : refImage?.url || "";
                    return (
                        <article key={seg.key} className="sv-segment-card">
                            <div className="sv-segment-head">
                                <div className="sv-segment-head-left">
                                    <span className="sv-seg-index">分段 {idx + 1}</span>
                                    <div className="sv-time-inputs">
                                        <Input
                                            size="small"
                                            type="number"
                                            min={0}
                                            step={0.5}
                                            value={seg.startSec}
                                            disabled={disabled}
                                            aria-label={`分段 ${idx + 1} 开始时间`}
                                            onChange={(e) => updateSegment(idx, { startSec: Math.max(0, Number(e.target.value) || 0) })}
                                        />
                                        <span>-</span>
                                        <Input
                                            size="small"
                                            type="number"
                                            min={0.5}
                                            step={0.5}
                                            value={seg.endSec}
                                            disabled={disabled}
                                            aria-label={`分段 ${idx + 1} 结束时间`}
                                            onChange={(e) => updateSegment(idx, { endSec: Math.max(seg.startSec + 0.5, Number(e.target.value) || seg.startSec + 1) })}
                                        />
                                        <span className="sv-time-unit">s</span>
                                    </div>
                                    <Select size="small" className="sv-select-xs" value={seg.shotType} options={[...SHOT_TYPE_OPTIONS]} disabled={disabled} onChange={(value) => updateSegment(idx, { shotType: value })} />
                                </div>

                                <div className="sv-segment-head-actions">
                                    <button type="button" className="sv-icon-btn" aria-label="上移分段" disabled={disabled || idx === 0} onClick={() => moveSegment(idx, -1)}>
                                        <ArrowUp className="size-3.5" />
                                    </button>
                                    <button type="button" className="sv-icon-btn" aria-label="下移分段" disabled={disabled || idx === segments.length - 1} onClick={() => moveSegment(idx, 1)}>
                                        <ArrowDown className="size-3.5" />
                                    </button>
                                    <button type="button" className="sv-icon-btn is-danger" aria-label="删除分段" disabled={disabled || segments.length <= MIN_SEGMENTS} onClick={() => removeSegment(idx)}>
                                        <Trash2 className="size-3.5" />
                                    </button>
                                </div>
                            </div>

                            <div className="sv-segment-body">
                                <div className="sv-segment-ref">
                                    <div className="sv-seg-thumb" data-padded={seg.padProductImage ? "true" : "false"}>
                                        {thumbSrc ? <img src={thumbSrc} alt={`分段 ${idx + 1} 参考图`} /> : <span>无参考图</span>}
                                    </div>
                                    <div className="sv-seg-pad-toggle">
                                        <span>3:1 无损补白</span>
                                        <Switch size="small" checked={seg.padProductImage} disabled={disabled} onChange={(checked) => updateSegment(idx, { padProductImage: checked })} />
                                    </div>
                                    <Select
                                        size="small"
                                        allowClear
                                        placeholder="参考商品图"
                                        value={seg.productResourceId || undefined}
                                        options={productOptions}
                                        disabled={disabled || !productOptions.length}
                                        onChange={(value) => updateSegment(idx, { productResourceId: value || "" })}
                                    />
                                </div>

                                <div className="sv-segment-fields">
                                    <label className="sv-field">
                                        <span className="sv-field-label">复刻提示词</span>
                                        <Input.TextArea rows={2} placeholder="描述本段景别、运镜、主体商品展示动作和光线氛围" value={seg.prompt} disabled={disabled} onChange={(e) => updateSegment(idx, { prompt: e.target.value })} />
                                    </label>
                                    <div className="sv-segment-subrow">
                                        <label className="sv-field">
                                            <span className="sv-field-label">口播文案（可选）</span>
                                            <Input placeholder="本段口播台词" value={seg.scriptText} disabled={disabled} onChange={(e) => updateSegment(idx, { scriptText: e.target.value })} />
                                        </label>
                                        <label className="sv-field sv-field-model">
                                            <span className="sv-field-label">本段模型</span>
                                            <Select
                                                allowClear
                                                placeholder="跟随默认模型"
                                                value={seg.videoModelId || undefined}
                                                options={videoModels}
                                                optionRender={(option) => renderVideoModelOption({ data: option.data as VideoModelSelectOption, label: option.label })}
                                                disabled={disabled || !videoModels.length}
                                                onChange={(value) => updateSegment(idx, { videoModelId: value || "" })}
                                            />
                                        </label>
                                    </div>
                                </div>
                            </div>
                        </article>
                    );
                })}
            </div>
        </div>
    );
}
