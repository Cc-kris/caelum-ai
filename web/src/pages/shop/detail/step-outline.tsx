import { Button, Input, Switch } from "antd";
import { ArrowDown, ArrowUp, GripVertical, Plus, Save, Trash2 } from "lucide-react";
import { useState } from "react";

import { EmptyState } from "@/components/ui/product/empty-state";

import { DETAIL_MAX_SCREENS, DETAIL_MIN_SCREENS, formatScreenIndex, type DetailScreenItem } from "./detail-types";

export interface StepOutlineProps {
    readOnly: boolean;
    screens: DetailScreenItem[];
    saving: boolean;
    dirty: boolean;
    onUpdateScreen: (id: string, patch: Partial<DetailScreenItem>) => void;
    onAddScreen: () => void;
    onRemoveScreen: (id: string) => void;
    onMoveScreen: (fromIndex: number, toIndex: number) => void;
    onSaveOutline: () => void;
    onGoNext: () => void;
}

export function StepOutline(props: StepOutlineProps) {
    const [dragIndex, setDragIndex] = useState<number | null>(null);
    const [dropIndex, setDropIndex] = useState<number | null>(null);

    const canAdd = !props.readOnly && props.screens.length < DETAIL_MAX_SCREENS;
    const canRemove = !props.readOnly && props.screens.length > DETAIL_MIN_SCREENS;

    const handleDrop = (targetIdx: number) => {
        if (props.readOnly || dragIndex === null || dragIndex === targetIdx) {
            setDragIndex(null);
            setDropIndex(null);
            return;
        }
        props.onMoveScreen(dragIndex, targetIdx);
        setDragIndex(null);
        setDropIndex(null);
    };

    return (
        <section className="shop-detail-panel">
            <div className="shop-detail-panel-head">
                <div>
                    <h2 className="shop-detail-panel-title">分屏规划（{props.screens.length} 屏）</h2>
                    <p className="shop-detail-panel-hint">支持 5~15 屏增删、上移/下移或拖拽卡片排序，可编辑标题、卖点、构图与画面文字开关。</p>
                </div>
                <div className="shop-detail-hero-actions">
                    <span className="shop-detail-count-badge">{`范围 ${DETAIL_MIN_SCREENS}~${DETAIL_MAX_SCREENS} 屏`}</span>
                    <Button icon={<Plus size={15} />} disabled={!canAdd} onClick={props.onAddScreen}>
                        新增一屏
                    </Button>
                    <Button icon={<Save size={15} />} loading={props.saving} disabled={props.readOnly || !props.dirty} onClick={props.onSaveOutline}>
                        保存大纲
                    </Button>
                    <Button type="primary" disabled={props.screens.length < DETAIL_MIN_SCREENS} onClick={props.onGoNext}>
                        下一步：报价与生成
                    </Button>
                </div>
            </div>

            {props.screens.length === 0 ? (
                <EmptyState size="default" title="暂无分屏大纲" description="请先在第一步上传商品图并点击「生成分屏大纲」。" />
            ) : (
                <div className="shop-detail-outline-list">
                    {props.screens.map((screen, index) => (
                        <article
                            key={screen.id}
                            className="shop-detail-screen-card"
                            draggable={!props.readOnly}
                            data-dragging={dragIndex === index}
                            data-drop-target={dropIndex === index && dragIndex !== index}
                            onDragStart={() => {
                                if (!props.readOnly) setDragIndex(index);
                            }}
                            onDragOver={(e) => {
                                if (props.readOnly || dragIndex === null) return;
                                e.preventDefault();
                                setDropIndex(index);
                            }}
                            onDragLeave={() => {
                                if (dropIndex === index) setDropIndex(null);
                            }}
                            onDrop={(e) => {
                                e.preventDefault();
                                handleDrop(index);
                            }}
                            onDragEnd={() => {
                                setDragIndex(null);
                                setDropIndex(null);
                            }}
                        >
                            <div className="shop-detail-screen-head">
                                <span className="shop-detail-screen-index">
                                    <GripVertical size={14} aria-hidden />
                                    {`第 ${formatScreenIndex(index + 1)} 屏`}
                                    <span className="shop-detail-count-badge">{screen.imageType || "screen"}</span>
                                </span>
                                <div className="shop-detail-screen-actions">
                                    <Button size="small" type="text" aria-label={`上移第 ${index + 1} 屏`} icon={<ArrowUp size={14} />} disabled={props.readOnly || index === 0} onClick={() => props.onMoveScreen(index, index - 1)} />
                                    <Button
                                        size="small"
                                        type="text"
                                        aria-label={`下移第 ${index + 1} 屏`}
                                        icon={<ArrowDown size={14} />}
                                        disabled={props.readOnly || index === props.screens.length - 1}
                                        onClick={() => props.onMoveScreen(index, index + 1)}
                                    />
                                    <Button size="small" type="text" danger aria-label={`删除第 ${index + 1} 屏`} icon={<Trash2 size={14} />} disabled={!canRemove} onClick={() => props.onRemoveScreen(screen.id)} />
                                </div>
                            </div>

                            <div className="shop-detail-field">
                                <label className="shop-detail-label" htmlFor={`sd-title-${screen.id}`}>
                                    屏标题
                                </label>
                                <Input id={`sd-title-${screen.id}`} value={screen.title} disabled={props.readOnly} onChange={(e) => props.onUpdateScreen(screen.id, { title: e.target.value, goal: e.target.value })} />
                            </div>

                            <div className="shop-detail-field">
                                <label className="shop-detail-label" htmlFor={`sd-sp-${screen.id}`}>
                                    卖点要点（换行或逗号分隔）
                                </label>
                                <Input.TextArea
                                    id={`sd-sp-${screen.id}`}
                                    rows={2}
                                    value={screen.sellingPoints.join("，")}
                                    disabled={props.readOnly}
                                    onChange={(e) => {
                                        const nextPoints = e.target.value
                                            .split(/[，,；;\n]+/)
                                            .map((item) => item.trim())
                                            .filter(Boolean);
                                        props.onUpdateScreen(screen.id, { sellingPoints: nextPoints });
                                    }}
                                />
                            </div>

                            <div className="shop-detail-field">
                                <label className="shop-detail-label" htmlFor={`sd-comp-${screen.id}`}>
                                    构图设计
                                </label>
                                <Input id={`sd-comp-${screen.id}`} value={screen.composition} disabled={props.readOnly} onChange={(e) => props.onUpdateScreen(screen.id, { composition: e.target.value })} />
                            </div>

                            <div className="shop-detail-field">
                                <label className="shop-detail-label" htmlFor={`sd-copy-${screen.id}`}>
                                    画面主文案 / 标注文本
                                </label>
                                <Input id={`sd-copy-${screen.id}`} value={screen.copy} disabled={props.readOnly} onChange={(e) => props.onUpdateScreen(screen.id, { copy: e.target.value })} />
                            </div>

                            <div className="shop-detail-screen-head">
                                <span className="shop-detail-label">画面包含文字</span>
                                <Switch checked={screen.needText} disabled={props.readOnly} checkedChildren="带字" unCheckedChildren="纯图" onChange={(checked) => props.onUpdateScreen(screen.id, { needText: checked })} />
                            </div>
                        </article>
                    ))}
                </div>
            )}
        </section>
    );
}
