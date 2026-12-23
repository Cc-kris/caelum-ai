import { App, Button, Input, Select } from "antd";
import { Check, Mic, Pencil, Plus, Trash2, UserRound, X } from "lucide-react";
import { useEffect, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { EmptyState } from "@/components/ui/product/empty-state";
import { createShopScriptCharacter, deleteShopScriptCharacter, updateShopScriptCharacter, type ShopScriptCharacter } from "@/services/api/viral-plan";

export interface ScriptVoiceOption {
    id: string;
    label: string;
    sourceLabel: string;
}

export interface CharacterModalProps {
    open: boolean;
    disabled?: boolean;
    characters: ShopScriptCharacter[];
    voiceOptions: ScriptVoiceOption[];
    selectedCharacterId: string;
    onClose: () => void;
    onSelect: (id: string) => void;
    onChanged: (nextCharacters: ShopScriptCharacter[], deletedId?: string) => void;
}

export function CharacterModal({ open, disabled = false, characters, voiceOptions, selectedCharacterId, onClose, onSelect, onChanged }: CharacterModalProps) {
    const { message } = App.useApp();

    const [editingId, setEditingId] = useState<string | null>(null);
    const [name, setName] = useState("");
    const [tone, setTone] = useState("");
    const [persona, setPersona] = useState("");
    const [voiceId, setVoiceId] = useState<string>("");
    const [submitting, setSubmitting] = useState(false);
    const [deletingId, setDeletingId] = useState<string | null>(null);
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

    const resetForm = () => {
        setEditingId(null);
        setName("");
        setTone("");
        setPersona("");
        setVoiceId("");
        setConfirmDeleteId(null);
    };

    useEffect(() => {
        if (!open) return;
        resetForm();
    }, [open]);

    const startEdit = (item: ShopScriptCharacter) => {
        setEditingId(item.id);
        setName(item.name || "");
        setTone(item.tone || "");
        setPersona(item.persona || "");
        setVoiceId(item.voiceId || "");
        setConfirmDeleteId(null);
    };

    const handleSubmit = async () => {
        if (disabled || submitting) return;
        const trimmedName = name.trim();
        if (!trimmedName) {
            message.warning("请填写主播角色名称");
            return;
        }
        setSubmitting(true);
        try {
            const payload = {
                name: trimmedName,
                tone: tone.trim(),
                persona: persona.trim(),
                voiceId: voiceId.trim(),
            };
            if (editingId) {
                const updated = await updateShopScriptCharacter(editingId, payload);
                const next = characters.map((item) => (item.id === editingId ? updated : item));
                onChanged(next);
                message.success("已更新主播角色");
            } else {
                const created = await createShopScriptCharacter(payload);
                const next = [created, ...characters];
                onChanged(next);
                onSelect(created.id);
                message.success("已创建主播角色");
            }
            resetForm();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存主播角色失败");
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async (id: string) => {
        if (disabled || deletingId) return;
        setDeletingId(id);
        try {
            await deleteShopScriptCharacter(id);
            const next = characters.filter((item) => item.id !== id);
            onChanged(next, id);
            if (editingId === id) resetForm();
            setConfirmDeleteId(null);
            message.success("已删除主播角色（历史剧本已保留人设快照）");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "删除主播角色失败");
        } finally {
            setDeletingId(null);
        }
    };

    const voiceLabelMap = new Map(voiceOptions.map((opt) => [opt.id, opt.label]));

    return (
        <AppModal open={open} title={null} closable={false} footer={null} flush centered width={760} onCancel={onClose}>
            <div className="ss-modal-shell">
                <div className="ss-modal-head">
                    <div className="ss-modal-title-row">
                        <span className="ss-modal-icon">
                            <UserRound className="size-4" />
                        </span>
                        <div>
                            <h3 className="ss-modal-title">主播角色与音色库</h3>
                            <p className="ss-modal-subtitle">绑定主播人设、口吻与专属音色，历史剧本会自动冻结角色快照</p>
                        </div>
                    </div>
                    <button type="button" className="ss-icon-btn" aria-label="关闭" onClick={onClose}>
                        <X className="size-4" />
                    </button>
                </div>

                <div className="ss-modal-body ss-char-modal-grid">
                    <section className="ss-char-list-col" aria-label="已保存角色列表">
                        <div className="ss-char-col-head">
                            <span>已创建角色（{characters.length}）</span>
                            {editingId && !disabled ? (
                                <Button size="small" type="link" icon={<Plus className="size-3.5" />} onClick={resetForm}>
                                    新建角色
                                </Button>
                            ) : null}
                        </div>

                        {characters.length === 0 ? (
                            <div className="ss-char-empty">
                                <EmptyState size="compact" icon={UserRound} title="暂无主播角色" description="在右侧填写人设与音色后即可创建。" />
                            </div>
                        ) : (
                            <ul className="ss-char-list">
                                {characters.map((item) => {
                                    const active = item.id === selectedCharacterId;
                                    const confirming = confirmDeleteId === item.id;
                                    const boundVoiceLabel = item.voiceId ? voiceLabelMap.get(item.voiceId) || item.voiceId : "";
                                    return (
                                        <li key={item.id} className={`ss-char-card${active ? " is-active" : ""}`}>
                                            <div className="ss-char-card-top">
                                                <button
                                                    type="button"
                                                    className="ss-char-select-btn"
                                                    onClick={() => {
                                                        onSelect(item.id);
                                                        onClose();
                                                    }}
                                                >
                                                    <span className="ss-char-name">{item.name}</span>
                                                    {active ? (
                                                        <span className="ss-char-badge">
                                                            <Check className="size-3" />
                                                            使用中
                                                        </span>
                                                    ) : null}
                                                </button>
                                                {!disabled ? (
                                                    <div className="ss-char-actions">
                                                        <button type="button" className="ss-icon-btn ss-icon-btn-sm" aria-label={`编辑 ${item.name}`} onClick={() => startEdit(item)}>
                                                            <Pencil className="size-3.5" />
                                                        </button>
                                                        {confirming ? (
                                                            <Button size="small" danger loading={deletingId === item.id} onClick={() => void handleDelete(item.id)}>
                                                                确认删除
                                                            </Button>
                                                        ) : (
                                                            <button type="button" className="ss-icon-btn ss-icon-btn-sm is-danger" aria-label={`删除 ${item.name}`} onClick={() => setConfirmDeleteId(item.id)}>
                                                                <Trash2 className="size-3.5" />
                                                            </button>
                                                        )}
                                                    </div>
                                                ) : null}
                                            </div>
                                            {item.tone ? <p className="ss-char-meta">口吻：{item.tone}</p> : null}
                                            {boundVoiceLabel ? (
                                                <p className="ss-char-meta ss-char-voice">
                                                    <Mic className="size-3" />
                                                    <span>{boundVoiceLabel}</span>
                                                </p>
                                            ) : null}
                                            {item.persona ? <p className="ss-char-persona">{item.persona}</p> : null}
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </section>

                    <section className="ss-char-form-col" aria-label={editingId ? "编辑主播角色" : "新建主播角色"}>
                        <div className="ss-char-col-head">
                            <span>{editingId ? "编辑角色信息" : "新建主播角色"}</span>
                        </div>

                        <label className="ss-field">
                            <span className="ss-field-label">角色名称 *</span>
                            <Input maxLength={120} placeholder="例如：测评官小夏 / 理性成分党" value={name} onChange={(e) => setName(e.target.value)} disabled={disabled || submitting} />
                        </label>

                        <label className="ss-field">
                            <span className="ss-field-label">口吻与表达风格</span>
                            <Input maxLength={160} placeholder="例如：干脆利落、先讲重点、像朋友实测分享" value={tone} onChange={(e) => setTone(e.target.value)} disabled={disabled || submitting} />
                        </label>

                        <label className="ss-field">
                            <span className="ss-field-label">绑定音色（可选）</span>
                            <Select
                                allowClear
                                showSearch
                                optionFilterProp="label"
                                placeholder="选择系统音色或已克隆音色"
                                value={voiceId || undefined}
                                onChange={(val) => setVoiceId(val || "")}
                                disabled={disabled || submitting}
                                options={voiceOptions.map((opt) => ({
                                    value: opt.id,
                                    label: `${opt.label} · ${opt.sourceLabel}`,
                                }))}
                                notFoundContent={<span className="ss-select-empty">暂无可选音色，可先在视频复刻页克隆音色</span>}
                            />
                        </label>

                        <label className="ss-field ss-field-with-count">
                            <span className="ss-field-label">人设背景与说话习惯</span>
                            <Input.TextArea rows={5} maxLength={4000} showCount placeholder="描述主播职业身份、擅长品类、常用开场习惯及禁用表达..." value={persona} onChange={(e) => setPersona(e.target.value)} disabled={disabled || submitting} />
                        </label>

                        <div className="ss-char-form-actions">
                            {editingId ? (
                                <Button onClick={resetForm} disabled={submitting}>
                                    取消编辑
                                </Button>
                            ) : null}
                            <Button type="primary" loading={submitting} disabled={disabled || !name.trim()} onClick={() => void handleSubmit()}>
                                {editingId ? "保存修改" : "创建角色"}
                            </Button>
                        </div>
                    </section>
                </div>

                <div className="ss-modal-foot">
                    <Button onClick={onClose}>完成</Button>
                </div>
            </div>
        </AppModal>
    );
}
