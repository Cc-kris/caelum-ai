import { Button, Input, InputNumber, Select, Tooltip } from "antd";
import { ArrowDown, ArrowUp, Clock, Film, GripVertical, LoaderCircle, Plus, Sparkles, Square, Trash2 } from "lucide-react";
import { useState, type DragEvent } from "react";

import { EmptyState } from "@/components/ui/product/empty-state";
import { calculateTotalDurationSec, type ShopScriptShot } from "@/services/api/viral-plan";

const SHOT_SIZE_OPTIONS = [
    { value: "特写", label: "特写" },
    { value: "近景", label: "近景" },
    { value: "中景", label: "中景" },
    { value: "全景", label: "全景" },
    { value: "俯拍", label: "俯拍" },
    { value: "仰拍", label: "仰拍" },
    { value: "手持跟拍", label: "手持跟拍" },
];

export interface StoryboardTableProps {
    shots: ShopScriptShot[];
    disabled?: boolean;
    generating?: boolean;
    polishingIndex: number | null;
    targetDurationSec: number;
    onChangeShot: (index: number, patch: Partial<ShopScriptShot>) => void;
    onAddShot: () => void;
    onDeleteShot: (index: number) => void;
    onMoveShot: (fromIndex: number, toIndex: number) => void;
    onPolishShot: (index: number, instruction?: string) => void;
    onStopPolish: () => void;
}

export function StoryboardTable({ shots, disabled = false, generating = false, polishingIndex, targetDurationSec, onChangeShot, onAddShot, onDeleteShot, onMoveShot, onPolishShot, onStopPolish }: StoryboardTableProps) {
    const [dragIndex, setDragIndex] = useState<number | null>(null);
    const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
    const [polishPromptIndex, setPolishPromptIndex] = useState<number | null>(null);
    const [polishInstruction, setPolishInstruction] = useState("");

    const totalDuration = calculateTotalDurationSec(shots);
    const durationDelta = Math.round((totalDuration - targetDurationSec) * 10) / 10;
    const controlsLocked = disabled || generating;

    const handleDragStart = (event: DragEvent<HTMLTableRowElement>, index: number) => {
        if (controlsLocked || polishingIndex !== null) {
            event.preventDefault();
            return;
        }
        setDragIndex(index);
        event.dataTransfer.effectAllowed = "move";
        try {
            event.dataTransfer.setData("text/plain", String(index));
        } catch {
            // ignore
        }
    };

    const handleDragOver = (event: DragEvent<HTMLTableRowElement>, index: number) => {
        if (dragIndex === null || dragIndex === index) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (dragOverIndex !== index) setDragOverIndex(index);
    };

    const handleDrop = (event: DragEvent<HTMLTableRowElement>, targetIndex: number) => {
        event.preventDefault();
        const from = dragIndex ?? Number(event.dataTransfer.getData("text/plain"));
        setDragIndex(null);
        setDragOverIndex(null);
        if (!Number.isInteger(from) || from < 0 || from >= shots.length || from === targetIndex) return;
        onMoveShot(from, targetIndex);
    };

    const handleDragEnd = () => {
        setDragIndex(null);
        setDragOverIndex(null);
    };

    return (
        <div className="ss-board-card">
            <div className="ss-board-toolbar">
                <div className="ss-board-stats">
                    <span className="ss-board-title">
                        <Film className="size-4" />
                        <span>结构化分镜表</span>
                    </span>
                    <span className="ss-stat-pill">
                        <Clock className="size-3.5" />
                        <span>
                            总时长 <strong>{totalDuration}s</strong> / 目标 {targetDurationSec}s
                        </span>
                    </span>
                    <span className="ss-stat-pill">共 {shots.length} 镜</span>
                    {shots.length > 0 && Math.abs(durationDelta) > 5 ? <span className={`ss-stat-pill ${durationDelta > 0 ? "is-warn" : "is-info"}`}>{durationDelta > 0 ? `超时 +${durationDelta}s` : `偏短 ${durationDelta}s`}</span> : null}
                </div>

                <div className="ss-board-toolbar-actions">
                    <Button size="small" icon={<Plus className="size-3.5" />} disabled={controlsLocked} onClick={onAddShot}>
                        新增镜头
                    </Button>
                </div>
            </div>

            {shots.length === 0 ? (
                <div className="ss-board-empty">
                    <EmptyState
                        icon={Film}
                        title={generating ? "正在流式生成分镜..." : "尚未生成分镜脚本"}
                        description={generating ? "已完成的分镜将实时写入表格，支持随时点击「停止生成」保留当前进度。" : "在左侧录入商品卖点、选择带货技能与导演方法后点击「流式生成剧本」，或点击「新增镜头」手工编写。"}
                        action={
                            !controlsLocked ? (
                                <Button icon={<Plus className="size-3.5" />} onClick={onAddShot}>
                                    手工添加首镜
                                </Button>
                            ) : undefined
                        }
                    />
                </div>
            ) : (
                <div className="ss-table-scroll">
                    <table className="ss-table">
                        <thead>
                            <tr>
                                <th className="ss-col-index">镜号</th>
                                <th className="ss-col-duration">时长(s)</th>
                                <th className="ss-col-size">景别</th>
                                <th className="ss-col-visual">画面与动作</th>
                                <th className="ss-col-flower">屏幕花字</th>
                                <th className="ss-col-dialogue">口播台词</th>
                                <th className="ss-col-bgm">BGM / 情绪</th>
                                <th className="ss-col-focus">卖点对应</th>
                                <th className="ss-col-ops">操作</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shots.map((shot, idx) => {
                                const isPolishing = polishingIndex === idx;
                                const isDragOver = dragOverIndex === idx && dragIndex !== idx;
                                const isDragging = dragIndex === idx;
                                const showPolishInput = polishPromptIndex === idx && !isPolishing;

                                return (
                                    <tr
                                        key={`shot-row-${idx}-${shot.index}`}
                                        className={`ss-row${isPolishing ? " is-polishing" : ""}${isDragOver ? " is-drag-over" : ""}${isDragging ? " is-dragging" : ""}`}
                                        draggable={!controlsLocked && polishingIndex === null}
                                        onDragStart={(e) => handleDragStart(e, idx)}
                                        onDragOver={(e) => handleDragOver(e, idx)}
                                        onDrop={(e) => handleDrop(e, idx)}
                                        onDragEnd={handleDragEnd}
                                    >
                                        <td className="ss-col-index">
                                            <div className="ss-index-cell">
                                                <span className="ss-drag-handle" title={controlsLocked ? "只读" : "拖拽调整顺序"}>
                                                    <GripVertical className="size-3.5" />
                                                </span>
                                                <span className="ss-shot-num">#{shot.index || idx + 1}</span>
                                                {!controlsLocked ? (
                                                    <div className="ss-move-btns">
                                                        <button type="button" className="ss-mini-btn" aria-label={`上移第 ${idx + 1} 镜`} disabled={idx === 0 || polishingIndex !== null} onClick={() => onMoveShot(idx, idx - 1)}>
                                                            <ArrowUp className="size-3" />
                                                        </button>
                                                        <button type="button" className="ss-mini-btn" aria-label={`下移第 ${idx + 1} 镜`} disabled={idx === shots.length - 1 || polishingIndex !== null} onClick={() => onMoveShot(idx, idx + 1)}>
                                                            <ArrowDown className="size-3" />
                                                        </button>
                                                    </div>
                                                ) : null}
                                            </div>
                                        </td>

                                        <td className="ss-col-duration">
                                            <InputNumber
                                                size="small"
                                                min={0.5}
                                                max={120}
                                                step={0.5}
                                                value={shot.durationSec}
                                                disabled={controlsLocked || isPolishing}
                                                onChange={(val) => onChangeShot(idx, { durationSec: typeof val === "number" && Number.isFinite(val) ? val : 0 })}
                                                className="ss-duration-input"
                                            />
                                        </td>

                                        <td className="ss-col-size">
                                            <Select
                                                size="small"
                                                value={shot.shotSize || undefined}
                                                placeholder="选择景别"
                                                allowClear
                                                showSearch
                                                disabled={controlsLocked || isPolishing}
                                                onChange={(val) => onChangeShot(idx, { shotSize: val || "" })}
                                                options={SHOT_SIZE_OPTIONS}
                                                className="ss-size-select"
                                            />
                                        </td>

                                        <td className="ss-col-visual">
                                            <div className="ss-stack-inputs">
                                                <Input.TextArea
                                                    autoSize={{ minRows: 2, maxRows: 5 }}
                                                    placeholder="画面构图与场景"
                                                    value={shot.visual || ""}
                                                    disabled={controlsLocked || isPolishing}
                                                    onChange={(e) => onChangeShot(idx, { visual: e.target.value })}
                                                />
                                                <Input.TextArea
                                                    autoSize={{ minRows: 1, maxRows: 4 }}
                                                    placeholder="人物动作 / 运镜细节"
                                                    value={shot.action || ""}
                                                    disabled={controlsLocked || isPolishing}
                                                    onChange={(e) => onChangeShot(idx, { action: e.target.value })}
                                                />
                                            </div>
                                        </td>

                                        <td className="ss-col-flower">
                                            <Input.TextArea
                                                autoSize={{ minRows: 2, maxRows: 5 }}
                                                placeholder="屏幕花字 / 重点字幕"
                                                value={shot.notes || ""}
                                                disabled={controlsLocked || isPolishing}
                                                onChange={(e) => onChangeShot(idx, { notes: e.target.value })}
                                            />
                                        </td>

                                        <td className="ss-col-dialogue">
                                            <Input.TextArea
                                                autoSize={{ minRows: 2, maxRows: 6 }}
                                                placeholder="主播口播台词"
                                                value={shot.dialogue || ""}
                                                disabled={controlsLocked || isPolishing}
                                                onChange={(e) => onChangeShot(idx, { dialogue: e.target.value })}
                                            />
                                        </td>

                                        <td className="ss-col-bgm">
                                            <Input.TextArea
                                                autoSize={{ minRows: 2, maxRows: 4 }}
                                                placeholder="如：节奏上扬 / 鼓点卡点"
                                                value={shot.audio || ""}
                                                disabled={controlsLocked || isPolishing}
                                                onChange={(e) => onChangeShot(idx, { audio: e.target.value })}
                                            />
                                        </td>

                                        <td className="ss-col-focus">
                                            <Input.TextArea
                                                autoSize={{ minRows: 2, maxRows: 4 }}
                                                placeholder="对应商品卖点"
                                                value={shot.productFocus || ""}
                                                disabled={controlsLocked || isPolishing}
                                                onChange={(e) => onChangeShot(idx, { productFocus: e.target.value })}
                                            />
                                        </td>

                                        <td className="ss-col-ops">
                                            <div className="ss-ops-cell">
                                                {isPolishing ? (
                                                    <Button size="small" danger icon={<Square className="size-3" />} onClick={onStopPolish}>
                                                        停止
                                                    </Button>
                                                ) : (
                                                    <Tooltip title="仅润色本镜并参考相邻镜头保持衔接">
                                                        <Button
                                                            size="small"
                                                            icon={polishingIndex === idx ? <LoaderCircle className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                                                            disabled={controlsLocked || polishingIndex !== null}
                                                            onClick={() => {
                                                                if (showPolishInput) {
                                                                    setPolishPromptIndex(null);
                                                                } else {
                                                                    setPolishPromptIndex(idx);
                                                                    setPolishInstruction("");
                                                                }
                                                            }}
                                                        >
                                                            AI 润色
                                                        </Button>
                                                    </Tooltip>
                                                )}

                                                {showPolishInput ? (
                                                    <div className="ss-polish-box">
                                                        <Input
                                                            size="small"
                                                            placeholder="润色要求（可留空）"
                                                            value={polishInstruction}
                                                            onChange={(e) => setPolishInstruction(e.target.value)}
                                                            onPressEnter={() => {
                                                                onPolishShot(idx, polishInstruction.trim());
                                                                setPolishPromptIndex(null);
                                                            }}
                                                        />
                                                        <div className="ss-polish-box-actions">
                                                            <Button size="small" onClick={() => setPolishPromptIndex(null)}>
                                                                取消
                                                            </Button>
                                                            <Button
                                                                size="small"
                                                                type="primary"
                                                                onClick={() => {
                                                                    onPolishShot(idx, polishInstruction.trim());
                                                                    setPolishPromptIndex(null);
                                                                }}
                                                            >
                                                                开始润色
                                                            </Button>
                                                        </div>
                                                    </div>
                                                ) : null}

                                                {!controlsLocked ? (
                                                    <button type="button" className="ss-icon-btn ss-icon-btn-sm is-danger" aria-label={`删除第 ${idx + 1} 镜`} disabled={isPolishing} onClick={() => onDeleteShot(idx)}>
                                                        <Trash2 className="size-3.5" />
                                                    </button>
                                                ) : null}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
