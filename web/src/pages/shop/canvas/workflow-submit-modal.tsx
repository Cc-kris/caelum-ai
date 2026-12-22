import { useEffect, useMemo } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { App, Button, Checkbox, Form, Input, Select } from "antd";

import { AppModal } from "@/components/ui/product/app-modal";
import { submitShopWorkflow, type ShopWorkflowCategoryFacet } from "@/services/api/shop-workflows";
import { listRemoteCanvasProjectsPage } from "@/services/api/user-data";

const PRESET_CATEGORIES = ["商品", "服饰", "美妆", "家居", "数码", "其他"];

interface SubmitFormValues {
    canvasProjectId: string;
    title: string;
    category: string;
    tags?: string[];
    description?: string;
    publicAssetsApproved: boolean;
}

export interface WorkflowSubmitModalProps {
    open: boolean;
    userId: string;
    categories: ShopWorkflowCategoryFacet[];
    onClose: () => void;
    onSubmitted: () => void;
}

export function WorkflowSubmitModal({ open, userId, categories, onClose, onSubmitted }: WorkflowSubmitModalProps) {
    const { message } = App.useApp();
    const [form] = Form.useForm<SubmitFormValues>();
    const selectedCategory = Form.useWatch("category", form) ?? "";

    const projectsQuery = useQuery({
        queryKey: ["shop-workflow-submit-canvas-projects", userId],
        queryFn: ({ signal }) => listRemoteCanvasProjectsPage({ page: 1, pageSize: 100, signal }),
        enabled: open && Boolean(userId),
        staleTime: 15_000,
    });

    const mergedCategories = useMemo(() => {
        const seen = new Set<string>();
        const list: string[] = [];
        for (const facet of categories) {
            const cat = facet.category.trim();
            if (cat && !seen.has(cat)) {
                seen.add(cat);
                list.push(cat);
            }
        }
        for (const cat of PRESET_CATEGORIES) {
            if (!seen.has(cat)) {
                seen.add(cat);
                list.push(cat);
            }
        }
        return list;
    }, [categories]);

    const projectOptions = useMemo(() => {
        const rows = projectsQuery.data?.projects ?? [];
        return rows.map((proj) => ({
            value: proj.id,
            label: `${proj.title || "未命名画布"}（${proj.nodeCount ?? 0} 节点）`,
            nodeCount: proj.nodeCount ?? 0,
            rawTitle: proj.title || "",
        }));
    }, [projectsQuery.data]);

    useEffect(() => {
        if (!open) {
            form.resetFields();
        }
    }, [form, open]);

    const submitMutation = useMutation({
        mutationFn: (values: SubmitFormValues) =>
            submitShopWorkflow({
                canvasProjectId: values.canvasProjectId,
                title: values.title.trim(),
                category: values.category.trim(),
                tags: (values.tags ?? []).map((tag) => tag.trim()).filter(Boolean),
                description: values.description?.trim() ?? "",
                publicAssetsApproved: values.publicAssetsApproved,
            }),
        onSuccess: () => {
            message.success("投稿已提交，等待管理员审核");
            form.resetFields();
            onSubmitted();
        },
        onError: (error) => {
            message.error(error instanceof Error && error.message ? error.message : "提交工作流失败，请稍后重试");
        },
    });

    const busy = submitMutation.isPending;

    return (
        <AppModal open={open} onCancel={() => (!busy ? onClose() : undefined)} footer={null} width={560} flush closable={!busy} maskClosable={!busy} keyboard={!busy} aria-label="投稿我的工作流">
            <div className="shop-canvas-modal-shell">
                <header className="shop-canvas-modal-head">
                    <h2>投稿我的工作流</h2>
                    <p>从你的云端画布生成脱敏结构快照，提交审核通过后将展示在工作流广场。</p>
                </header>

                <div className="shop-canvas-modal-body">
                    <Form<SubmitFormValues> form={form} layout="vertical" initialValues={{ publicAssetsApproved: false }} onFinish={(values) => submitMutation.mutate(values)}>
                        <Form.Item name="canvasProjectId" label="选择已有画布" rules={[{ required: true, message: "请选择要投稿的画布项目" }]}>
                            <Select
                                showSearch
                                optionFilterProp="label"
                                loading={projectsQuery.isLoading}
                                placeholder={projectsQuery.isLoading ? "正在读取云端画布…" : "请选择一个包含节点的画布"}
                                notFoundContent={projectsQuery.isError ? "读取画布列表失败，请稍后重试" : "暂无可选画布，请先创建并保存云端画布"}
                                options={projectOptions}
                                onChange={(value) => {
                                    const picked = projectOptions.find((item) => item.value === value);
                                    if (picked && !form.getFieldValue("title") && picked.rawTitle) {
                                        form.setFieldValue("title", picked.rawTitle);
                                    }
                                }}
                            />
                        </Form.Item>

                        <Form.Item name="title" label="工作流标题" rules={[{ required: true, whitespace: true, message: "请填写工作流标题" }]}>
                            <Input maxLength={160} showCount placeholder="例如：护肤品 · 柔光石台套图" />
                        </Form.Item>

                        <Form.Item name="category" label="工作流分类" rules={[{ required: true, whitespace: true, message: "请填写或选择分类" }]}>
                            <Input maxLength={64} placeholder="选择下方常用分类或自定义输入" />
                        </Form.Item>
                        <div className="shop-canvas-preset-cats -mt-3 mb-4" role="group" aria-label="常用分类快捷选择">
                            {mergedCategories.map((cat) => (
                                <button key={cat} type="button" className="shop-canvas-preset-cat" aria-pressed={selectedCategory.trim() === cat} onClick={() => form.setFieldValue("category", cat)}>
                                    {cat}
                                </button>
                            ))}
                        </div>

                        <Form.Item
                            name="tags"
                            label="标签（选填，最多 12 个）"
                            rules={[
                                {
                                    validator: async (_, value: string[] | undefined) => {
                                        if (!value?.length) return;
                                        if (value.length > 12) throw new Error("标签最多只能设置 12 个");
                                        if (value.some((tag) => tag.trim().length > 32)) throw new Error("单个标签不能超过 32 个字符");
                                    },
                                },
                            ]}
                        >
                            <Select mode="tags" tokenSeparators={[",", "，", " "]} placeholder="输入后回车添加标签，如：主图、白底" maxCount={12} />
                        </Form.Item>

                        <Form.Item name="description" label="工作流说明（选填）">
                            <Input.TextArea rows={3} maxLength={1000} showCount placeholder="简要说明适用商品、输入素材要求与出图风格" />
                        </Form.Item>

                        <Form.Item
                            name="publicAssetsApproved"
                            valuePropName="checked"
                            rules={[
                                {
                                    validator: async (_, checked: boolean) => {
                                        if (!checked) throw new Error("请先勾选授权确认");
                                    },
                                },
                            ]}
                        >
                            <Checkbox>确认不含敏感私有商品图并授权公开示例图</Checkbox>
                        </Form.Item>
                    </Form>
                </div>

                <footer className="shop-canvas-modal-footer">
                    <Button onClick={onClose} disabled={busy}>
                        取消
                    </Button>
                    <Button type="primary" loading={busy} disabled={busy} onClick={() => form.submit()}>
                        提交审核
                    </Button>
                </footer>
            </div>
        </AppModal>
    );
}
