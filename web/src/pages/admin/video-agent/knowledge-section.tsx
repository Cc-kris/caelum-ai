import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ArrowUpRight, Eye, Pencil, RotateCcw, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { AppModal } from "@/components/ui/product/app-modal";
import { AdminDataTable, AdminStatTile, AdminStatusBadge, AdminTableEmpty } from "@/pages/admin/components/admin-ui";
import { AdminSegmented, AdminSwitch, Callout } from "@/pages/admin/ui/controls";
import { listAdminVideoAgentKnowledge, patchAdminVideoAgentKnowledge, type VideoKnowledgeItem, type VideoKnowledgeKind } from "@/services/api/admin-video-agent";

import { VIDEO_AGENT_QUERY_KEYS, formatVideoAgentDateTime, getErrorMessage } from "./shared";

const TAB_META: Record<VideoKnowledgeKind, { title: string; searchPlaceholder: string; emptyTitle: string; categoryLabels: Record<string, string> }> = {
    model: {
        title: "视频模型知识卡",
        searchPlaceholder: "搜索模型知识卡名称、ID 或文件名",
        emptyTitle: "暂无视频模型知识卡",
        categoryLabels: { model: "模型指南" },
    },
    replication: {
        title: "复刻技能",
        searchPlaceholder: "搜索复刻技能名称或描述",
        emptyTitle: "暂无复刻技能",
        categoryLabels: { replication: "复刻技能" },
    },
    script: {
        title: "带货剧本技能",
        searchPlaceholder: "搜索带货剧本技能或导演方法",
        emptyTitle: "暂无带货剧本技能",
        categoryLabels: { skill: "剧本技能", directorMethod: "导演方法" },
    },
};

export function KnowledgeSection() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const queryClient = useQueryClient();

    const [activeKind, setActiveKind] = useState<VideoKnowledgeKind>("model");
    const [searchText, setSearchText] = useState("");
    const [editingItem, setEditingItem] = useState<VideoKnowledgeItem | null>(null);
    const [draftContent, setDraftContent] = useState("");
    const [previewDefaultItem, setPreviewDefaultItem] = useState<VideoKnowledgeItem | null>(null);
    const [resetTarget, setResetTarget] = useState<VideoKnowledgeItem | null>(null);
    const [togglingKey, setTogglingKey] = useState<string | null>(null);

    const modelQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.knowledge("model"),
        queryFn: ({ signal }) => listAdminVideoAgentKnowledge("model", signal),
    });

    const replicationQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.knowledge("replication"),
        queryFn: ({ signal }) => listAdminVideoAgentKnowledge("replication", signal),
    });

    const scriptQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.knowledge("script"),
        queryFn: ({ signal }) => listAdminVideoAgentKnowledge("script", signal),
    });

    const queryByKind = {
        model: modelQuery,
        replication: replicationQuery,
        script: scriptQuery,
    };
    const activeQuery = queryByKind[activeKind];

    const patchMutation = useMutation({
        mutationFn: (payload: Parameters<typeof patchAdminVideoAgentKnowledge>[0]) => patchAdminVideoAgentKnowledge(payload),
        onSuccess: (items, variables) => {
            queryClient.setQueryData(VIDEO_AGENT_QUERY_KEYS.knowledge(variables.kind), items);
            if (variables.reset) {
                message.success("已还原为内置默认内容");
                setResetTarget(null);
            } else if (variables.content !== undefined) {
                message.success("已保存覆盖内容");
                setEditingItem(null);
            } else {
                message.success(variables.enabled ? "已启用该条目" : "已停用该条目");
            }
        },
        onError: (cause) => {
            message.error(getErrorMessage(cause, "更新知识库条目失败"));
        },
        onSettled: () => {
            setTogglingKey(null);
        },
    });

    const modelItems = modelQuery.data ?? [];
    const replicationItems = replicationQuery.data ?? [];
    const scriptItems = scriptQuery.data ?? [];
    const activeItems = activeQuery.data ?? [];

    const totalOverridden = useMemo(() => [...modelItems, ...replicationItems, ...scriptItems].filter((item) => item.hasOverride).length, [modelItems, replicationItems, scriptItems]);

    const filteredItems = useMemo(() => {
        const keyword = searchText.trim().toLowerCase();
        if (!keyword) return activeItems;
        return activeItems.filter((item) => item.id.toLowerCase().includes(keyword) || item.name.toLowerCase().includes(keyword) || item.description.toLowerCase().includes(keyword) || (item.filename || "").toLowerCase().includes(keyword));
    }, [activeItems, searchText]);

    const currentMeta = TAB_META[activeKind];

    const columns: ColumnsType<VideoKnowledgeItem> = [
        {
            title: "条目名称 / ID",
            key: "name",
            render: (_, row) => {
                const showSummary = Boolean(row.description?.trim() && row.description.trim() !== row.name.trim());
                return (
                    <div className="flex min-w-0 flex-col gap-1 py-0.5">
                        <span className="truncate font-medium text-[var(--admin-text-primary)]" title={row.name}>
                            {row.name}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                            <AdminStatusBadge label={currentMeta.categoryLabels[row.category] || row.category} tone="neutral" />
                            <AdminStatusBadge label={row.hasOverride ? "已覆盖" : "内置默认"} tone={row.hasOverride ? "info" : "neutral"} />
                            <span className="truncate font-mono text-[var(--fs-caption)] text-[var(--admin-text-muted)]">{row.filename || row.id}</span>
                        </div>
                        {showSummary ? (
                            <span className="truncate text-[var(--fs-caption)] text-[var(--admin-text-secondary)]" title={row.description}>
                                {row.description}
                            </span>
                        ) : null}
                    </div>
                );
            },
        },
        {
            title: "启停",
            key: "enabled",
            width: 78,
            render: (_, row) => {
                const key = `${row.kind}:${row.id}`;
                return (
                    <AdminSwitch
                        size="sm"
                        checked={row.enabled}
                        disabled={togglingKey === key}
                        aria-label={`${row.enabled ? "停用" : "启用"} ${row.name}`}
                        onChange={(enabled) => {
                            setTogglingKey(key);
                            patchMutation.mutate({ kind: row.kind, id: row.id, enabled });
                        }}
                    />
                );
            },
        },
        {
            title: "字符数",
            key: "length",
            width: 108,
            align: "right",
            render: (_, row) => <span className="whitespace-nowrap text-[12px] text-[var(--admin-text-secondary)] tabular-nums">{row.content.length.toLocaleString("zh-CN")} 字</span>,
        },
        {
            title: "最近更新",
            key: "updatedAt",
            width: 148,
            render: (_, row) => <span className="whitespace-nowrap text-[12px] text-[var(--admin-text-muted)] tabular-nums">{formatVideoAgentDateTime(row.updatedAt)}</span>,
        },
        {
            title: "操作",
            key: "actions",
            width: 248,
            fixed: "right",
            render: (_, row) => (
                <div className="flex items-center gap-1.5">
                    <Button size="small" icon={<Eye className="size-3.5" aria-hidden="true" />} onClick={() => setPreviewDefaultItem(row)}>
                        原文
                    </Button>
                    <Button
                        size="small"
                        icon={<Pencil className="size-3.5" aria-hidden="true" />}
                        onClick={() => {
                            setEditingItem(row);
                            setDraftContent(row.content);
                        }}
                    >
                        编辑覆盖
                    </Button>
                    {row.hasOverride ? (
                        <Button size="small" icon={<RotateCcw className="size-3.5" aria-hidden="true" />} onClick={() => setResetTarget(row)}>
                            还原
                        </Button>
                    ) : null}
                </div>
            ),
        },
    ];

    const scriptSkillCount = scriptItems.filter((item) => item.category === "skill").length;
    const directorMethodCount = scriptItems.filter((item) => item.category === "directorMethod").length;

    return (
        <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <AdminStatTile label="视频模型知识卡" value={modelQuery.isLoading ? "—" : modelItems.length} detail={`已启用 ${modelItems.filter((i) => i.enabled).length} 项`} />
                <AdminStatTile label="复刻技能" value={replicationQuery.isLoading ? "—" : replicationItems.length} detail={`已启用 ${replicationItems.filter((i) => i.enabled).length} 项`} />
                <AdminStatTile label="剧本与导演方法" value={scriptQuery.isLoading ? "—" : scriptItems.length} detail={`剧本技能 ${scriptSkillCount} · 导演方法 ${directorMethodCount}`} />
                <AdminStatTile label="已自定义覆盖" value={totalOverridden} detail="相对内置默认的修改项" />
            </div>

            {activeQuery.isError ? (
                <Callout tone="error" title={`读取${currentMeta.title}失败`}>
                    {getErrorMessage(activeQuery.error, "请刷新重试。")}
                </Callout>
            ) : null}

            <AdminDataTable<VideoKnowledgeItem>
                toolbar={
                    <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
                        <AdminSegmented<VideoKnowledgeKind>
                            ariaLabel="切换视频知识库分类"
                            value={activeKind}
                            onChange={(next) => {
                                setActiveKind(next);
                                setSearchText("");
                            }}
                            options={[
                                { value: "model", label: `视频模型知识卡 (${modelQuery.isLoading ? "—" : modelItems.length})` },
                                { value: "replication", label: `复刻技能 (${replicationQuery.isLoading ? "—" : replicationItems.length})` },
                                { value: "script", label: `剧本与导演方法 (${scriptQuery.isLoading ? "—" : scriptItems.length})` },
                            ]}
                        />
                        <Input
                            allowClear
                            prefix={<Search className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />}
                            placeholder={currentMeta.searchPlaceholder}
                            className="w-[340px] max-w-full shrink-0"
                            value={searchText}
                            onChange={(e) => setSearchText(e.target.value)}
                        />
                    </div>
                }
                toolbarActive={Boolean(searchText.trim())}
                onReset={() => setSearchText("")}
                trailing={
                    <div className="flex items-center gap-3">
                        <span className="whitespace-nowrap text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {filteredItems.length} 项</span>
                        <Button size="small" icon={<ArrowUpRight className="size-3.5" aria-hidden="true" />} iconPlacement="end" onClick={() => navigate("/admin/ecommerce/library")}>
                            电商通用知识与技能
                        </Button>
                    </div>
                }
                table={{
                    rowKey: (row) => `${row.kind}:${row.id}`,
                    columns,
                    dataSource: filteredItems,
                    loading: activeQuery.isLoading,
                    pagination: false,
                    size: "middle",
                    scroll: { x: 860 },
                }}
                empty={<AdminTableEmpty filtered={Boolean(searchText.trim())} title={currentMeta.emptyTitle} description="请刷新页面重新读取服务端内置知识库。" />}
            />

            <AppModal
                open={Boolean(editingItem)}
                title={`编辑覆盖内容 · ${editingItem?.name || ""}`}
                width={780}
                okText="保存覆盖"
                cancelText="取消"
                confirmLoading={patchMutation.isPending}
                onCancel={() => {
                    if (!patchMutation.isPending) setEditingItem(null);
                }}
                onOk={() => {
                    if (!editingItem) return;
                    patchMutation.mutate({ kind: editingItem.kind, id: editingItem.id, content: draftContent });
                }}
            >
                <div className="flex flex-col gap-2 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--admin-text-muted)]">
                        <span>
                            类型：{editingItem?.kind} · ID：<code>{editingItem?.id}</code>（不影响内置默认原文）
                        </span>
                        {editingItem ? (
                            <Button size="small" onClick={() => setDraftContent(editingItem.defaultContent)}>
                                载入默认原文
                            </Button>
                        ) : null}
                    </div>
                    <Input.TextArea rows={16} className="font-mono text-[12px]" value={draftContent} onChange={(e) => setDraftContent(e.target.value)} />
                </div>
            </AppModal>

            <AppModal open={Boolean(previewDefaultItem)} title={`内置默认原文 · ${previewDefaultItem?.name || ""}`} width={760} footer={null} onCancel={() => setPreviewDefaultItem(null)}>
                <div className="flex flex-col gap-2 py-2">
                    <div className="font-mono text-[var(--fs-caption)] text-[var(--admin-text-muted)]">
                        {previewDefaultItem?.kind} · {previewDefaultItem?.filename || previewDefaultItem?.id}
                    </div>
                    <pre className="m-0 max-h-[460px] overflow-auto whitespace-pre-wrap rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3 font-mono text-[12px] leading-relaxed text-[var(--admin-text-primary)]">
                        {previewDefaultItem?.defaultContent || "—"}
                    </pre>
                </div>
            </AppModal>

            <AppModal
                open={Boolean(resetTarget)}
                title="确认还原内置默认内容"
                okText="确认还原"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                confirmLoading={patchMutation.isPending}
                onCancel={() => {
                    if (!patchMutation.isPending) setResetTarget(null);
                }}
                onOk={() => {
                    if (!resetTarget) return;
                    patchMutation.mutate({ kind: resetTarget.kind, id: resetTarget.id, reset: true });
                }}
            >
                <p className="py-2 text-[13px] text-[var(--admin-text-secondary)]">
                    确定要清除「<strong className="text-[var(--admin-text-primary)]">{resetTarget?.name}</strong>」（<code>{resetTarget?.kind}</code>）的覆盖配置并恢复内置默认内容吗？
                </p>
            </AppModal>
        </div>
    );
}
