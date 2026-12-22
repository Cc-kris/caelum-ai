import { App, Button, Checkbox, Input } from "antd";
import { Mic, ShieldCheck, Upload, X } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { uploadResourceFile } from "@/services/api/resources";
import { createVideoReplicationVoice, type VideoReplicationVoice } from "@/services/api/video-replication";

import { formatBytes, formatDurationMs, MAX_VOICE_DURATION_MS, MAX_VOICE_SIZE_BYTES, MIN_VOICE_DURATION_MS, readMediaDurationMs } from "./video-helpers";

export interface VoiceCloneModalProps {
    open: boolean;
    disabled?: boolean;
    onClose: () => void;
    onCreated: (voice: VideoReplicationVoice) => void;
}

/** 声音克隆上传弹窗：校验 5~30s / <=10MB 且必须勾选合法使用授权。 */
export function VoiceCloneModal({ open, disabled = false, onClose, onCreated }: VoiceCloneModalProps) {
    const { message } = App.useApp();
    const inputRef = useRef<HTMLInputElement>(null);

    const [name, setName] = useState("");
    const [file, setFile] = useState<File | null>(null);
    const [durationMs, setDurationMs] = useState(0);
    const [consentConfirmed, setConsentConfirmed] = useState(false);
    const [validationError, setValidationError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);

    useEffect(() => {
        if (!open) return;
        setName("");
        setFile(null);
        setDurationMs(0);
        setConsentConfirmed(false);
        setValidationError(null);
    }, [open]);

    const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
        const picked = event.target.files?.[0];
        event.target.value = "";
        if (!picked) return;
        setValidationError(null);

        if (picked.size > MAX_VOICE_SIZE_BYTES) {
            setFile(null);
            setDurationMs(0);
            setValidationError(`音频体积不能超过 10MB（当前 ${formatBytes(picked.size)}）`);
            return;
        }
        const dur = await readMediaDurationMs(picked, "audio");
        if (dur > 0 && (dur < MIN_VOICE_DURATION_MS || dur > MAX_VOICE_DURATION_MS)) {
            setFile(null);
            setDurationMs(dur);
            setValidationError(`音频时长必须在 5 到 30 秒之间（当前 ${formatDurationMs(dur)}）`);
            return;
        }
        if (dur === 0) {
            setFile(null);
            setDurationMs(0);
            setValidationError("未能读取音频时长，请上传标准 MP3 / WAV / M4A 音频文件");
            return;
        }
        setFile(picked);
        setDurationMs(dur);
        if (!name.trim()) {
            setName(picked.name.replace(/\.[^.]+$/, "").slice(0, 40));
        }
    };

    const canSubmit = Boolean(!disabled && !submitting && name.trim() && file && durationMs >= MIN_VOICE_DURATION_MS && durationMs <= MAX_VOICE_DURATION_MS && consentConfirmed);

    const handleSubmit = async () => {
        if (!canSubmit || !file) return;
        setSubmitting(true);
        try {
            const uploaded = await uploadResourceFile(file, "audio", {
                fileName: file.name,
                durationMs,
            });
            const voice = await createVideoReplicationVoice({
                name: name.trim(),
                sampleResourceId: uploaded.id,
                durationMs: uploaded.durationMs || durationMs,
                sizeBytes: uploaded.size || file.size,
                consentConfirmed: true,
            });
            message.success("已创建克隆音色");
            onCreated(voice);
            onClose();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "克隆音色创建失败");
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <AppModal open={open} title={null} closable={false} footer={null} flush centered width={520} onCancel={onClose}>
            <div className="sv-modal-shell">
                <div className="sv-modal-head">
                    <div className="sv-modal-title-row">
                        <span className="sv-modal-icon">
                            <Mic className="size-4" />
                        </span>
                        <div>
                            <h3 className="sv-modal-title">克隆专属音色</h3>
                            <p className="sv-modal-subtitle">上传 5~30 秒清晰人声干声，大小不超过 10MB</p>
                        </div>
                    </div>
                    <button type="button" className="sv-icon-btn" aria-label="关闭" onClick={onClose}>
                        <X className="size-4" />
                    </button>
                </div>

                <div className="sv-modal-body">
                    <label className="sv-field">
                        <span className="sv-field-label">音色名称</span>
                        <Input maxLength={60} placeholder="例如：温暖女声 · 主播小夏" value={name} onChange={(e) => setName(e.target.value)} disabled={disabled || submitting} />
                    </label>

                    <div className="sv-field">
                        <span className="sv-field-label">声音样本音频</span>
                        <input ref={inputRef} type="file" accept="audio/*" className="hidden" onChange={(e) => void handleFileChange(e)} />
                        <button type="button" className="sv-dropzone sv-dropzone-compact" disabled={disabled || submitting} onClick={() => inputRef.current?.click()}>
                            <Upload className="size-4" />
                            <span>{file ? `${file.name} · ${formatDurationMs(durationMs)} · ${formatBytes(file.size)}` : "点击选择 5~30 秒音频（≤ 10MB）"}</span>
                        </button>
                        {validationError ? <p className="sv-field-error">{validationError}</p> : null}
                    </div>

                    <div className="sv-consent-box">
                        <Checkbox checked={consentConfirmed} disabled={disabled || submitting} onChange={(e) => setConsentConfirmed(e.target.checked)}>
                            <span className="sv-consent-text">
                                <ShieldCheck className="size-3.5" />
                                我已确认并勾选：<strong>合法使用授权</strong>（本人或已获声音主体书面授权，不用于欺诈或侵权用途）
                            </span>
                        </Checkbox>
                    </div>
                </div>

                <div className="sv-modal-foot">
                    <Button onClick={onClose} disabled={submitting}>
                        取消
                    </Button>
                    <Button type="primary" loading={submitting} disabled={!canSubmit} onClick={() => void handleSubmit()}>
                        确认授权并创建
                    </Button>
                </div>
            </div>
        </AppModal>
    );
}
