import { Alert, Button, Tag } from "antd";
import { AlertTriangle } from "lucide-react";

import { AppModal } from "@/components/ui/product/app-modal";
import type { ShopWorkReferenceView } from "@/services/api/shop-works";

export interface DeleteConflictModalProps {
    open: boolean;
    workTitle: string;
    references: ShopWorkReferenceView[];
    onClose: () => void;
}

export function DeleteConflictModal({ open, workTitle, references, onClose }: DeleteConflictModalProps) {
    return (
        <AppModal open={open} onCancel={onClose} width={520} footer={null} flush aria-label="删除受阻：存在业务引用">
            <div className="sw-conflict-modal">
                <div className="sw-conflict-head">
                    <AlertTriangle size={20} className="sw-conflict-icon" aria-hidden />
                    <div>
                        <h3>无法删除「{workTitle}」</h3>
                        <p>该作品关联的资源正被以下业务模块引用，请先解除引用后再试。</p>
                    </div>
                </div>

                {references.length > 0 ? (
                    <ul className="sw-conflict-list">
                        {references.map((ref, idx) => (
                            <li key={`${ref.kind}-${ref.id}-${idx}`} className="sw-conflict-item">
                                <Tag color="warning">{ref.kind}</Tag>
                                <div className="sw-conflict-item-text">
                                    <strong>{ref.title || ref.id}</strong>
                                    {ref.id ? <span>ID: {ref.id}</span> : null}
                                </div>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <Alert type="warning" showIcon title="该作品仍被其他内容引用，暂时无法显示详细引用列表，请检查关联画布或排期后重试。" />
                )}

                <div className="sw-conflict-footer">
                    <Button type="primary" onClick={onClose}>
                        我知道了
                    </Button>
                </div>
            </div>
        </AppModal>
    );
}
