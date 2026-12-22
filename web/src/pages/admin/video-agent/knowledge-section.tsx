import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ArrowUpRight, BookOpen, Eye, Pencil, RotateCcw, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { AppModal } from "@/components/ui/product/app-modal";
import { AdminDataTable, AdminStatTile, AdminStatusBadge, AdminTableEmpty } from "@/pages/admin/components/admin-ui";
import { AdminSegmented, AdminSwitch, Callout } from "@/pages/admin/ui/controls";
import { getShopScriptCatalog, listAdminVideoAgentKnowledge, patchAdminVideoAgentKnowledge, type ShopScriptSkill, type VideoKnowledgeItem } from "@/services/api/admin-video-agent";

import { VIDEO_AGENT_QUERY_KEYS, formatVideoAgentDateTime, getErrorMessage } from "./shared";

type KnowledgeTab = "models" | "replication-skills" | "commerce-skills";

export function KnowledgeSection() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const queryClient = useQueryClient();

    const [activeTab, setActiveTab] = useState<KnowledgeTab>("models");
    const [searchText, setSearchText] = useState("");
    const [editingItem, setEditingItem] = useState<VideoKnowledgeItem | null>(null);
    const [draftContent, setDraftContent] = useState("");
    const [resetTarget, setResetTarget] = useState<VideoKnowledgeItem | null>(null);
    const [previewSkill, setPreviewSkill] = useState<{ title: string; subtitle: string; content: string } | null>(null);
    const [togglingId, setTogglingId] = useState<string | null>(null);

    const knowledgeQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.knowledge,
        queryFn: ({ signal }) => listAdminVideoAgentKnowledge(signal),
    });

    const catalogQuery = useQuery({
        queryKey: VIDEO_AGENT_QUERY_KEYS.scriptCatalog,
        queryFn: ({ signal }) => getShopScriptCatalog(signal),
        enabled: activeTab === "commerce-skills",
    });

    const patchMutation = useMutation({
        mutationFn: (payload: Parameters<typeof patchAdminVideoAgentKnowledge>[0]) => patchAdminVideoAgentKnowledge(payload),
        onSuccess: (items, variables) => {
            queryClient.setQueryData(VIDEO_AGENT_QUERY_KEYS.knowledge, items);
            if (variables.reset) {
                message.success("已恢复为内置默认知识卡内容");
                setResetTarget(null);
            } else if (variables.content !== undefined) {
                message.success("已保存知识卡覆盖文案");
                setEditingItem(null);
            } else {
                message.success(variables.enabled ? "已启用该知识卡" : "已停用该知识卡");
            }
        },
        onError: (cause) => {
            message.error(getErrorMessage(cause, "更新知识卡失败"));
        },
        onSettled: () => {
            setTogglingId(null);
        },
    });

    const knowledgeItems = knowledgeQuery.data ?? [];
    const overriddenCount = useMemo(() => knowledgeItems.filter((item) => item.overridden).length, [knowledgeItems]);
    const enabledKnowledgeCount = useMemo(() => knowledgeItems.filter((item) => item.enabled).length, [knowledgeItems]);

    const filteredKnowledge = useMemo(() => {
        const keyword = searchText.trim().toLowerCase();
        if (!keyword) return knowledgeItems;
        return knowledgeItems.filter((item) => item.id.toLowerCase().includes(keyword) || item.title.toLowerCase().includes(keyword) || item.filename.toLowerCase().includes(keyword));
    }, [knowledgeItems, searchText]);

    const skills = catalogQuery.data?.skills ?? [];
    const directorMethods = catalogQuery.data?.directorMethods ?? [];

    const filteredSkills = useMemo(() => {
        const keyword = searchText.trim().toLowerCase();
        if (!keyword) return skills;
        return skills.filter((item) => item.id.toLowerCase().includes(keyword) || item.name.toLowerCase().includes(keyword) || item.description.toLowerCase().includes(keyword));
    }, [skills, searchText]);

    const knowledgeColumns: ColumnsType<VideoKnowledgeItem> = [
        {
            title: "模型知识卡",
            key: "title",
            render: (_, row) => (
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-[var(--admin-text-primary)]">{row.title}</span>
                        {row.overridden ? <Tag className="m-0">已覆盖</Tag> : <Tag className="m-0">内置默认</Tag>}
                    </div>
                    <div className="font-mono text-[11px] text-[var(--admin-text-muted)]">{row.filename}</div>
                </div>
            ),
        },
        {
            title: "启停",
            key: "enabled",
            width: 84,
            render: (_, row) => (
                <AdminSwitch
                    size="sm"
                    checked={row.enabled}
                    disabled={togglingId === row.id}
                    aria-label={`${row.enabled ? "停用" : "启用"} ${row.title}`}
                    onChange={(enabled) => {
                        setTogglingId(row.id);
                        patchMutation.mutate({ id: row.id, enabled });
                    }}
                />
            ),
        },
        {
            title: "字符数",
            key: "length",
            width: 96,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-secondary)] tabular-nums">{row.effectiveContent.length}</span>,
        },
        {
            title: "最近更新",
            key: "updatedAt",
            width: 148,
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">{formatVideoAgentDateTime(row.updatedAt)}</span>,
        },
        {
            title: "操作",
            key: "actions",
            width: 184,
            fixed: "right",
            render: (_, row) => (
                <div className="flex items-center gap-1.5">
                    <Button
                        size="small"
                        icon={<Pencil className="size-3.5" aria-hidden="true" />}
                        onClick={() => {
                            setEditingItem(row);
                            setDraftContent(row.effectiveContent);
                        }}
                    >
                        编辑文案
                    </Button>
                    {row.overridden ? (
                        <Button size="small" icon={<RotateCcw className="size-3.5" aria-hidden="true" />} onClick={() => setResetTarget(row)}>
                            还原
                        </Button>
                    ) : null}
                </div>
            ),
        },
    ];

    const skillColumns: ColumnsType<ShopScriptSkill> = [
        {
            title: "技能名称 / ID",
            key: "name",
            width: 240,
            render: (_, row) => (
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-[var(--admin-text-primary)]">{row.name}</span>
                        {row.customized ? <Tag className="m-0">已覆盖</Tag> : null}
                    </div>
                    <div className="font-mono text-[11px] text-[var(--admin-text-muted)]">{row.id}</div>
                </div>
            ),
        },
        {
            title: "描述",
            key: "description",
            render: (_, row) => <span className="text-[12px] text-[var(--admin-text-secondary)]">{row.description || "—"}</span>,
        },
        {
            title: "状态",
            key: "enabled",
            width: 96,
            render: (_, row) => <AdminStatusBadge label={row.enabled ? "已启用" : "已停用"} tone={row.enabled ? "success" : "neutral"} />,
        },
        {
            title: "查看",
            key: "actions",
            width: 96,
            fixed: "right",
            render: (_, row) => (
                <Button
                    size="small"
                    icon={<Eye className="size-3.5" aria-hidden="true" />}
                    onClick={() =>
                        setPreviewSkill({
                            title: row.name,
                            subtitle: `${row.id} · 只读目录`,
                            content: row.instructions,
                        })
                    }
                >
                    查看
                </Button>
            ),
        },
    ];

    return (
        <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <AdminStatTile label="视频模型知识卡" value={knowledgeQuery.isLoading ? "—" : knowledgeItems.length} detail={`已启用 ${enabledKnowledgeCount} 张`} />
                <AdminStatTile label="已覆盖知识卡" value={knowledgeQuery.isLoading ? "—" : overriddenCount} detail="支持随时一键还原内置默认" />
                <AdminStatTile label="复刻技能（规划）" value="9" detail="待后端开放独立读写接口" />
                <AdminStatTile
                    label="带货剧本技能"
                    value={catalogQuery.data ? `${catalogQuery.data.totalSkills || skills.length}` : "33"}
                    detail={catalogQuery.data ? `含导演方法 ${catalogQuery.data.totalDirectorMethods || directorMethods.length} 项` : "切换至第三 Tab 读取"}
                />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
                <AdminSegmented<KnowledgeTab>
                    ariaLabel="切换视频知识库视图"
                    value={activeTab}
                    onChange={(next) => {
                        setActiveTab(next);
                        setSearchText("");
                    }}
                    options={[
                        { value: "models", label: `视频模型知识卡 (${knowledgeItems.length || 10})` },
                        { value: "replication-skills", label: "复刻技能 (9)" },
                        { value: "commerce-skills", label: `带货技能 (${catalogQuery.data?.totalSkills || skills.length || 33})` },
                    ]}
                />
                <Button size="small" icon={<ArrowUpRight className="size-3.5" aria-hidden="true" />} iconPlacement="end" onClick={() => navigate("/admin/ecommerce/library")}>
                    电商通用知识与技能
                </Button>
            </div>

            {activeTab === "models" ? (
                <>
                    {knowledgeQuery.isError ? (
                        <Callout tone="error" title="读取视频模型知识卡失败">
                            {getErrorMessage(knowledgeQuery.error, "请刷新重试。")}
                        </Callout>
                    ) : null}
                    <AdminDataTable<VideoKnowledgeItem>
                        toolbar={
                            <Input
                                allowClear
                                prefix={<Search className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />}
                                placeholder="搜索模型知识卡标题或文件名"
                                className="w-[260px]"
                                value={searchText}
                                onChange={(e) => setSearchText(e.target.value)}
                            />
                        }
                        toolbarActive={Boolean(searchText.trim())}
                        onReset={() => setSearchText("")}
                        trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {filteredKnowledge.length} 张知识卡</span>}
                        table={{
                            rowKey: "id",
                            columns: knowledgeColumns,
                            dataSource: filteredKnowledge,
                            loading: knowledgeQuery.isLoading,
                            pagination: false,
                            size: "middle",
                            scroll: { x: 760 },
                        }}
                        empty={<AdminTableEmpty filtered={Boolean(searchText.trim())} title="暂无视频模型知识卡" description="服务端内置 10 份模型指南，刷新后自动加载。" />}
                    />
                </>
            ) : null}

            {activeTab === "replication-skills" ? (
                <div className="flex flex-col gap-3 rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-1)] p-5">
                    <div className="flex items-center gap-2">
                        <BookOpen className="size-4 text-[var(--admin-text-secondary)]" aria-hidden="true" />
                        <h2 className="m-0 text-[14px] font-semibold text-[var(--admin-text-primary)]">9 项复刻技能管理</h2>
                        <AdminStatusBadge label="后端接口待补齐" tone="warning" />
                    </div>
                    <Callout tone="info" title="接口边界说明">
                        当前后端 <code>GET /api/admin/video-agent/knowledge</code> 与 <code>PATCH /api/admin/video-agent/knowledge</code> 仅校验并持久化 10 张内置视频模型知识卡（<code>video_replication_knowledge/*.md</code>），尚未提供 9
                        项复刻技能的独立列表与覆盖接口。为避免在后台制造假保存状态，此处暂不提供模拟编辑开关。
                    </Callout>
                    <p className="m-0 text-[12px] leading-relaxed text-[var(--admin-text-secondary)]">
                        如需调整复刻参考视频拆解的全局指令，可前往「分析与配音」配置 <code>analysisSystemPrompt</code>；如需管理电商通用技能包，请使用右上角「电商通用知识与技能」入口。
                    </p>
                </div>
            ) : null}

            {activeTab === "commerce-skills" ? (
                <div className="flex flex-col gap-3">
                    <Callout tone="info" title="当前为只读目录视图（源自 GET /api/shop/script/catalog）">
                        后端 <code>PATCH /api/admin/video-agent/knowledge</code> 暂仅支持 10 张视频模型知识卡，且与 <code>shop_script</code> 覆盖结构存在 schema 差异，因此本 Tab 暂提供 33 项内置带货剧本技能与 {directorMethods.length}{" "}
                        项导演方法的实时目录浏览与文案预览，不伪造写入操作。
                    </Callout>
                    {catalogQuery.isError ? (
                        <Callout tone="error" title="读取带货技能目录失败">
                            {getErrorMessage(catalogQuery.error, "请刷新重试。")}
                        </Callout>
                    ) : null}
                    <AdminDataTable<ShopScriptSkill>
                        toolbar={
                            <Input
                                allowClear
                                prefix={<Search className="size-3.5 text-[var(--admin-text-muted)]" aria-hidden="true" />}
                                placeholder="搜索带货技能名称或描述"
                                className="w-[260px]"
                                value={searchText}
                                onChange={(e) => setSearchText(e.target.value)}
                            />
                        }
                        toolbarActive={Boolean(searchText.trim())}
                        onReset={() => setSearchText("")}
                        trailing={<span className="text-[12px] text-[var(--admin-text-muted)] tabular-nums">共 {filteredSkills.length} 项带货技能</span>}
                        table={{
                            rowKey: "id",
                            columns: skillColumns,
                            dataSource: filteredSkills,
                            loading: catalogQuery.isLoading,
                            pagination: false,
                            size: "middle",
                            scroll: { x: 760 },
                        }}
                        empty={<AdminTableEmpty filtered={Boolean(searchText.trim())} title="暂无带货技能数据" />}
                    />
                </div>
            ) : null}

            <AppModal
                open={Boolean(editingItem)}
                title={`编辑模型知识卡 · ${editingItem?.title || ""}`}
                width={760}
                okText="保存覆盖文案"
                cancelText="取消"
                confirmLoading={patchMutation.isPending}
                onCancel={() => {
                    if (!patchMutation.isPending) setEditingItem(null);
                }}
                onOk={() => {
                    if (!editingItem) return;
                    patchMutation.mutate({ id: editingItem.id, content: draftContent });
                }}
            >
                <div className="flex flex-col gap-2 py-2">
                    <div className="text-[12px] text-[var(--admin-text-muted)]">文件：{editingItem?.filename} · 修改将写入服务端覆盖配置，不影响内置原始文件。</div>
                    <Input.TextArea rows={16} className="font-mono text-[12px]" value={draftContent} onChange={(e) => setDraftContent(e.target.value)} />
                </div>
            </AppModal>

            <AppModal
                open={Boolean(resetTarget)}
                title="确认还原内置默认文案"
                okText="确认还原"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                confirmLoading={patchMutation.isPending}
                onCancel={() => {
                    if (!patchMutation.isPending) setResetTarget(null);
                }}
                onOk={() => {
                    if (!resetTarget) return;
                    patchMutation.mutate({ id: resetTarget.id, reset: true });
                }}
            >
                <p className="py-2 text-[13px] text-[var(--admin-text-secondary)]">
                    确定要清除「<strong className="text-[var(--admin-text-primary)]">{resetTarget?.title}</strong>」的管理员覆盖配置并恢复内置默认内容吗？
                </p>
            </AppModal>

            <AppModal open={Boolean(previewSkill)} title={previewSkill?.title || "技能详情"} width={720} footer={null} onCancel={() => setPreviewSkill(null)}>
                <div className="flex flex-col gap-2 py-2">
                    <div className="font-mono text-[11px] text-[var(--admin-text-muted)]">{previewSkill?.subtitle}</div>
                    <pre className="m-0 max-h-[420px] overflow-auto whitespace-pre-wrap rounded-[var(--admin-radius)] border border-[var(--admin-border)] bg-[var(--admin-layer-2)] p-3 font-mono text-[12px] leading-relaxed text-[var(--admin-text-primary)]">
                        {previewSkill?.content || "—"}
                    </pre>
                </div>
            </AppModal>
        </div>
    );
}
