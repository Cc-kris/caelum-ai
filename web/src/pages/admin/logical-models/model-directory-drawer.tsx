import { App, Button, Form, Input, InputNumber, Select as AntSelect, Tag, Tooltip } from "antd";
import type { InputRef } from "antd";
import { ArrowDown, ArrowUp, FolderPlus, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { ModelIconPicker, ModelLogo } from "@/components/model-logo";
import { AdminDrawer } from "@/pages/admin/ui/overlays";
import { deleteAdminModelDirectoryCategory, reorderAdminModelDirectoryCategories, saveAdminModelDirectoryCategory, type ModelDirectoryCategory } from "@/services/api/logical-models";

export type DirectoryTreeNode = {
    category: ModelDirectoryCategory;
    children: ModelDirectoryCategory[];
};

export function sortDirectoryCategories(items: readonly ModelDirectoryCategory[]) {
    return [...items].sort((left, right) => (left.sortOrder ?? 0) - (right.sortOrder ?? 0) || left.name.localeCompare(right.name, "zh-CN") || left.id.localeCompare(right.id, "en"));
}

export function buildDirectoryTree(categories: readonly ModelDirectoryCategory[]): {
    roots: DirectoryTreeNode[];
    orphans: ModelDirectoryCategory[];
    byId: Map<string, ModelDirectoryCategory>;
} {
    const byId = new Map(categories.map((item) => [item.id, item]));
    const rootItems: ModelDirectoryCategory[] = [];
    const childrenByParent = new Map<string, ModelDirectoryCategory[]>();
    const orphans: ModelDirectoryCategory[] = [];

    for (const item of categories) {
        const parentId = item.parentId?.trim();
        if (!parentId) {
            rootItems.push(item);
        } else if (byId.has(parentId)) {
            const list = childrenByParent.get(parentId);
            if (list) list.push(item);
            else childrenByParent.set(parentId, [item]);
        } else {
            orphans.push(item);
        }
    }

    const roots = sortDirectoryCategories(rootItems).map((category) => ({
        category,
        children: sortDirectoryCategories(childrenByParent.get(category.id) || []),
    }));

    return {
        roots,
        orphans: sortDirectoryCategories(orphans),
        byId,
    };
}

export function buildDirectorySelectOptions(categories: readonly ModelDirectoryCategory[]) {
    const { roots, orphans } = buildDirectoryTree(categories);
    const options: Array<{ value: string; label: string }> = [];
    for (const { category, children } of roots) {
        options.push({ value: category.id, label: category.name });
        for (const child of children) {
            options.push({ value: child.id, label: `${category.name} / ${child.name}` });
        }
    }
    for (const orphan of orphans) {
        options.push({ value: orphan.id, label: orphan.name });
    }
    return options;
}

function nextSiblingSortOrder(categories: readonly ModelDirectoryCategory[], parentId?: string) {
    const targetParent = parentId?.trim() || "";
    const siblings = categories.filter((item) => (item.parentId?.trim() || "") === targetParent);
    if (!siblings.length) return 0;
    return Math.max(...siblings.map((item) => item.sortOrder ?? 0)) + 1;
}

type DirectoryFormValues = {
    name: string;
    parentId?: string;
    description?: string;
    sortOrder: number;
};

type ModelDirectoryDrawerProps = {
    open: boolean;
    categories: ModelDirectoryCategory[];
    loading?: boolean;
    onClose: () => void;
    onChanged: (deletedIds?: string[]) => Promise<ModelDirectoryCategory[] | undefined> | void;
};

export function ModelDirectoryDrawer({ open, categories, loading = false, onClose, onChanged }: ModelDirectoryDrawerProps) {
    const { message, modal } = App.useApp();
    const [form] = Form.useForm<DirectoryFormValues>();
    const nameInputRef = useRef<InputRef>(null);
    const [editingCategory, setEditingCategory] = useState<ModelDirectoryCategory | null>(null);
    const [icon, setIcon] = useState("");
    const [saving, setSaving] = useState(false);
    const [busyId, setBusyId] = useState<string>();
    const [reordering, setReordering] = useState(false);

    const { roots, orphans, byId } = useMemo(() => buildDirectoryTree(categories), [categories]);
    const rootList = useMemo(() => roots.map((node) => node.category), [roots]);
    const editingHasChildren = useMemo(() => {
        if (!editingCategory || editingCategory.parentId) return false;
        const node = roots.find((item) => item.category.id === editingCategory.id);
        return Boolean(node && node.children.length > 0);
    }, [editingCategory, roots]);

    const selectedParentId = Form.useWatch("parentId", form);
    const selectedParent = selectedParentId ? byId.get(selectedParentId) : undefined;

    const resetToCreate = (parentId?: string, sourceCategories: readonly ModelDirectoryCategory[] = categories) => {
        setEditingCategory(null);
        setIcon("");
        form.resetFields();
        form.setFieldsValue({
            name: "",
            parentId: parentId || undefined,
            description: "",
            sortOrder: nextSiblingSortOrder(sourceCategories, parentId),
        });
    };

    useEffect(() => {
        if (open) {
            resetToCreate();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const startEdit = (item: ModelDirectoryCategory) => {
        setEditingCategory(item);
        setIcon(item.icon || "");
        form.setFieldsValue({
            name: item.name,
            parentId: item.parentId || undefined,
            description: item.description || "",
            sortOrder: item.sortOrder ?? 0,
        });
        requestAnimationFrame(() => nameInputRef.current?.focus({ preventScroll: true }));
    };

    const startAddChild = (parent: ModelDirectoryCategory) => {
        resetToCreate(parent.id);
        requestAnimationFrame(() => nameInputRef.current?.focus({ preventScroll: true }));
    };

    const handleSubmit = async () => {
        let values: DirectoryFormValues;
        try {
            values = await form.validateFields();
        } catch {
            return;
        }
        setSaving(true);
        try {
            await saveAdminModelDirectoryCategory({
                id: editingCategory?.id,
                parentId: values.parentId || "",
                name: values.name.trim(),
                icon,
                description: values.description?.trim() || "",
                sortOrder: Number.isFinite(values.sortOrder) ? values.sortOrder : 0,
            });
            message.success(editingCategory ? "目录已更新" : "目录已创建");
            const latestCategories = (await onChanged()) ?? categories;
            resetToCreate(editingCategory ? undefined : values.parentId || undefined, latestCategories);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存目录失败");
        } finally {
            setSaving(false);
        }
    };

    const handleReorder = async (siblings: ModelDirectoryCategory[], index: number, direction: -1 | 1) => {
        const targetIndex = index + direction;
        if (targetIndex < 0 || targetIndex >= siblings.length) return;
        const next = [...siblings];
        const [moved] = next.splice(index, 1);
        next.splice(targetIndex, 0, moved);
        const items = next.map((item, position) => ({ id: item.id, sortOrder: position }));
        setReordering(true);
        try {
            await reorderAdminModelDirectoryCategories(items);
            const latestCategories = (await onChanged()) ?? categories;
            if (editingCategory) {
                const updatedEditing = latestCategories.find((item) => item.id === editingCategory.id);
                if (updatedEditing) {
                    setEditingCategory(updatedEditing);
                    form.setFieldValue("sortOrder", updatedEditing.sortOrder ?? 0);
                }
            }
            message.success("目录顺序已更新");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "调整目录顺序失败");
        } finally {
            setReordering(false);
        }
    };

    const handleDelete = (item: ModelDirectoryCategory, children: ModelDirectoryCategory[] = []) => {
        const childModelCount = children.reduce((sum, child) => sum + (child.modelCount ?? 0), 0);
        const totalModelCount = (item.modelCount ?? 0) + childModelCount;
        let content = `确认删除目录“${item.name}”？此操作不可撤销。`;
        if (children.length > 0 && totalModelCount > 0) {
            content = `删除一级目录“${item.name}”将同步删除 ${children.length} 个子目录，并将 ${totalModelCount} 个关联前台模型移回「未分类」。此操作不可撤销。`;
        } else if (children.length > 0) {
            content = `删除一级目录“${item.name}”将同步删除 ${children.length} 个子目录。此操作不可撤销。`;
        } else if (totalModelCount > 0) {
            content = `删除目录“${item.name}”将把 ${totalModelCount} 个关联前台模型移回「未分类」。此操作不可撤销。`;
        }

        modal.confirm({
            title: `删除目录“${item.name}”？`,
            content,
            okText: "确认删除",
            okButtonProps: { danger: true },
            cancelText: "取消",
            onOk: async () => {
                setBusyId(item.id);
                try {
                    const result = await deleteAdminModelDirectoryCategory(item.id);
                    const deletedIds = Array.isArray(result?.deletedCategoryIds) && result.deletedCategoryIds.length ? result.deletedCategoryIds : [item.id];
                    const latestCategories = (await onChanged(deletedIds)) ?? categories.filter((category) => !deletedIds.includes(category.id));
                    const currentParentId = form.getFieldValue("parentId");
                    if (editingCategory && deletedIds.includes(editingCategory.id)) {
                        resetToCreate(undefined, latestCategories);
                    } else if (currentParentId && deletedIds.includes(currentParentId)) {
                        form.setFieldsValue({
                            parentId: undefined,
                            sortOrder: nextSiblingSortOrder(latestCategories, undefined),
                        });
                    }
                    const unassigned = result?.unassignedModelCount ?? 0;
                    message.success(unassigned > 0 ? `已删除 ${deletedIds.length} 个目录，并将 ${unassigned} 个模型移回未分类` : `已删除 ${deletedIds.length} 个目录`);
                } catch (error) {
                    message.error(error instanceof Error ? error.message : "删除目录失败");
                    throw error;
                } finally {
                    setBusyId(undefined);
                }
            },
        });
    };

    const parentOptions = useMemo(() => rootList.filter((item) => item.id !== editingCategory?.id).map((item) => ({ value: item.id, label: item.name })), [rootList, editingCategory?.id]);

    const renderRow = (item: ModelDirectoryCategory, siblings: ModelDirectoryCategory[], index: number, isRoot: boolean, children: ModelDirectoryCategory[] = []) => {
        const isEditing = editingCategory?.id === item.id;
        const modelCount = item.modelCount ?? 0;
        const rowBusy = busyId === item.id || reordering;
        return (
            <div key={item.id} className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors ${isEditing ? "border-primary bg-primary/5" : "border-border bg-card"}`}>
                <ModelLogo icon={item.icon} size={18} />
                <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium" title={item.name}>
                            {item.name}
                        </span>
                        <Tag className="m-0 shrink-0 tabular-nums" variant="filled">
                            {modelCount} 个模型
                        </Tag>
                    </div>
                    {item.description ? (
                        <div className="mt-0.5 truncate text-xs text-foreground/55" title={item.description}>
                            {item.description}
                        </div>
                    ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                    <Tooltip title="上移">
                        <Button type="text" size="small" icon={<ArrowUp className="size-3.5" />} aria-label={`上移 ${item.name}`} disabled={rowBusy || index === 0} onClick={() => void handleReorder(siblings, index, -1)} />
                    </Tooltip>
                    <Tooltip title="下移">
                        <Button type="text" size="small" icon={<ArrowDown className="size-3.5" />} aria-label={`下移 ${item.name}`} disabled={rowBusy || index === siblings.length - 1} onClick={() => void handleReorder(siblings, index, 1)} />
                    </Tooltip>
                    {isRoot ? (
                        <Tooltip title="新增子目录">
                            <Button type="text" size="small" icon={<FolderPlus className="size-3.5" />} aria-label={`在 ${item.name} 下新增子目录`} disabled={rowBusy} onClick={() => startAddChild(item)} />
                        </Tooltip>
                    ) : null}
                    <Tooltip title="编辑">
                        <Button type="text" size="small" icon={<Pencil className="size-3.5" />} aria-label={`编辑 ${item.name}`} disabled={rowBusy} onClick={() => startEdit(item)} />
                    </Tooltip>
                    <Tooltip title="删除">
                        <Button type="text" size="small" danger icon={<Trash2 className="size-3.5" />} aria-label={`删除 ${item.name}`} loading={busyId === item.id} disabled={reordering} onClick={() => handleDelete(item, children)} />
                    </Tooltip>
                </div>
            </div>
        );
    };

    return (
        <AdminDrawer open={open} width={560} title={`管理模型目录（${categories.length}）`} onClose={onClose}>
            <div className="space-y-5">
                <section className="rounded-lg border border-border bg-muted/10 p-4" aria-label={editingCategory ? "编辑目录" : "新增目录"}>
                    <div className="mb-3 flex items-center justify-between gap-2">
                        <div className="min-w-0 truncate text-sm font-semibold">{editingCategory ? `编辑目录：${editingCategory.name}` : selectedParent ? `在「${selectedParent.name}」下新增子目录` : "新增目录（最多两级）"}</div>
                        {editingCategory ? (
                            <Button size="small" type="text" icon={<X className="size-3.5" />} onClick={() => resetToCreate()}>
                                取消编辑
                            </Button>
                        ) : null}
                    </div>
                    <Form
                        form={form}
                        layout="vertical"
                        disabled={saving}
                        onValuesChange={(changed: Partial<DirectoryFormValues>) => {
                            if (!editingCategory && "parentId" in changed) {
                                form.setFieldValue("sortOrder", nextSiblingSortOrder(categories, changed.parentId));
                            }
                        }}
                    >
                        <div className="grid gap-3 sm:grid-cols-2">
                            <Form.Item
                                name="name"
                                label="目录名称"
                                className="mb-0"
                                rules={[
                                    { required: true, whitespace: true, message: "请输入目录名称" },
                                    { max: 80, message: "目录名称不能超过 80 个字符" },
                                ]}
                            >
                                <Input ref={nameInputRef} maxLength={80} showCount placeholder="例如：旗舰视频 / 快速生图" />
                            </Form.Item>
                            <Form.Item name="parentId" label="上级目录" className="mb-0" extra={editingHasChildren ? "含子目录的一级目录不可移动" : undefined}>
                                <AntSelect allowClear disabled={editingHasChildren} placeholder="留空表示一级目录" aria-label="上级目录" options={parentOptions} />
                            </Form.Item>
                        </div>
                        <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_140px]">
                            <Form.Item label="目录图标" className="mb-0">
                                <ModelIconPicker value={icon} onChange={setIcon} />
                            </Form.Item>
                            <Form.Item name="sortOrder" label="排序值" className="mb-0">
                                <InputNumber className="w-full" min={0} precision={0} placeholder="0" aria-label="目录排序" />
                            </Form.Item>
                        </div>
                        <Form.Item name="description" label="目录简介（可选）" className="mt-3 mb-0" rules={[{ max: 200, message: "目录简介不能超过 200 个字符" }]}>
                            <Input.TextArea maxLength={200} showCount autoSize={{ minRows: 2, maxRows: 3 }} placeholder="向创作者简要说明该目录下的模型适用场景" />
                        </Form.Item>
                        <div className="mt-4 flex items-center justify-end gap-2">
                            {editingCategory ? (
                                <Button disabled={saving} onClick={() => resetToCreate()}>
                                    取消编辑
                                </Button>
                            ) : null}
                            <Button type="primary" icon={editingCategory ? undefined : <Plus className="size-4" />} loading={saving} onClick={() => void handleSubmit()}>
                                {editingCategory ? "保存修改" : "新增目录"}
                            </Button>
                        </div>
                    </Form>
                </section>

                <section aria-label="目录结构">
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                        <h3 className="m-0 text-sm font-semibold">目录树（共 {categories.length} 个）</h3>
                        <span className="text-xs text-foreground/50">按同级排序值升序展示</span>
                    </div>
                    {loading && !categories.length ? (
                        <div className="rounded-md border border-border px-4 py-6 text-center text-xs text-foreground/50">正在加载目录…</div>
                    ) : !roots.length && !orphans.length ? (
                        <div className="rounded-md border border-dashed border-border px-4 py-8 text-center text-xs text-foreground/50">尚未配置目录，创建目录后即可在模型列表中快捷归组。</div>
                    ) : (
                        <div className="space-y-2.5">
                            {roots.map(({ category, children }, rootIndex) => (
                                <div key={category.id} className="space-y-1.5">
                                    {renderRow(category, rootList, rootIndex, true, children)}
                                    {children.length > 0 ? <div className="ml-5 space-y-1.5 border-l border-border pl-3">{children.map((child, childIndex) => renderRow(child, children, childIndex, false))}</div> : null}
                                </div>
                            ))}
                            {orphans.length > 0 ? (
                                <div className="space-y-1.5 pt-2">
                                    <div className="text-xs font-medium text-foreground/50">上级已缺失的子目录</div>
                                    {orphans.map((orphan, orphanIndex) => renderRow(orphan, orphans, orphanIndex, false))}
                                </div>
                            ) : null}
                        </div>
                    )}
                </section>
            </div>
        </AdminDrawer>
    );
}
