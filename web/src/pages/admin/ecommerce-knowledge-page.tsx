import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, App, Button, Input, Select, Space, Tabs, Tag, Typography } from "antd";
import { Database, RefreshCw, Search } from "lucide-react";
import { AdminDataTable, AdminStatTile, AdminStatusBadge } from "./components/admin-ui";
import { AdminRecordCell } from "./ui/record";
import { EcommerceLibraryPanel } from "./ecommerce-library-panel";
import { commerceKnowledgeDomainRows } from "./knowledge-domain-coverage";
import {
    getCommerceKnowledgeStats,
    listCommerceKnowledgeEntries,
    reviewCommerceKnowledgeEntry,
    setCommerceKnowledgeSourceEnabled,
    syncCommerceKnowledge,
    type CommerceKnowledgeEntry,
    type CommerceKnowledgePage,
    type CommerceKnowledgeStats,
    type CommerceKnowledgeSource,
} from "@/services/api/ecommerce-knowledge";

function formatKnowledgeTime(value?: string): string {
    if (!value) return "未同步";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    const yyyy = parsed.getFullYear();
    const mm = String(parsed.getMonth() + 1).padStart(2, "0");
    const dd = String(parsed.getDate()).padStart(2, "0");
    const hh = String(parsed.getHours()).padStart(2, "0");
    const min = String(parsed.getMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export default function EcommerceKnowledgePage() {
    const { message } = App.useApp();
    const [stats, setStats] = useState<CommerceKnowledgeStats>();
    const [data, setData] = useState<CommerceKnowledgePage>();
    const [page, setPage] = useState(1);
    const [status, setStatus] = useState("approved");
    const [keyword, setKeyword] = useState("");
    const [loading, setLoading] = useState(false);
    const [syncing, setSyncing] = useState(false);
    const [error, setError] = useState("");
    const [sourceSearch, setSourceSearch] = useState("");
    const [activeTab, setActiveTab] = useState<"sources" | "entries">("sources");
    const [domainsExpanded, setDomainsExpanded] = useState(false);
    const queryRef = useRef({ page, status, keyword });
    queryRef.current = { page, status, keyword };
    const requestSeqRef = useRef(0);
    const abortRef = useRef<AbortController | null>(null);
    const refresh = useCallback(async () => {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        const seq = ++requestSeqRef.current;
        const { page: currentPage, status: currentStatus, keyword: currentKeyword } = queryRef.current;
        setLoading(true);
        try {
            const [nextStats, nextPage] = await Promise.all([getCommerceKnowledgeStats(controller.signal), listCommerceKnowledgeEntries(currentPage, 20, currentStatus, currentKeyword, controller.signal)]);
            if (seq !== requestSeqRef.current || controller.signal.aborted) return;
            setStats(nextStats);
            setData(nextPage);
            setError("");
        } catch (cause) {
            if (seq !== requestSeqRef.current || controller.signal.aborted || (cause instanceof DOMException && cause.name === "AbortError")) return;
            setError(cause instanceof Error ? cause.message : String(cause));
        } finally {
            if (seq === requestSeqRef.current) setLoading(false);
        }
    }, []);
    useEffect(() => {
        void refresh();
        return () => {
            requestSeqRef.current += 1;
            abortRef.current?.abort();
        };
    }, [page, status, keyword, refresh]);
    const visibleSources = (stats?.sources || []).filter((source) => [source.name, source.repository, source.license, source.status].some((value) => value.toLowerCase().includes(sourceSearch.trim().toLowerCase())));

    const runSync = async () => {
        setSyncing(true);
        try {
            const result = await syncCommerceKnowledge();
            message.success(`本次新增 ${result.imported} 条，重复 ${result.duplicates} 条，失败 ${result.failed.length} 个文件`);
            await refresh();
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : String(cause));
        } finally {
            setSyncing(false);
        }
    };
    const review = async (entry: CommerceKnowledgeEntry, next: "approved" | "rejected" | "pending") => {
        try {
            await reviewCommerceKnowledgeEntry(entry.id, next);
            await refresh();
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : String(cause));
        }
    };
    const toggleSource = async (id: string, enabled: boolean) => {
        try {
            await setCommerceKnowledgeSourceEnabled(id, enabled);
            await refresh();
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : String(cause));
        }
    };
    return (
        <EcommerceLibraryPanel
            description="电商 Agent 策划时检索的视觉规则。来源按固定版本导入，社区文档默认待审核；商品分类来自 Shopify 官方 Release。"
            actions={
                <>
                    <Button icon={<RefreshCw size={14} />} onClick={() => void refresh()} loading={loading}>
                        刷新
                    </Button>
                    <Button type="primary" icon={<Database size={14} />} onClick={() => void runSync()} loading={syncing}>
                        同步固定来源
                    </Button>
                </>
            }
        >
            {error ? <Alert type="error" showIcon title={error} /> : null}
            <div className="eal-stats" aria-label="知识库概况">
                <AdminStatTile label="知识条目" value={stats ? stats.entryCount.toLocaleString() : "—"} detail={`来源 ${stats ? stats.sourceCount.toLocaleString() : "—"} 个`} />
                <AdminStatTile label="有效" value={stats ? stats.approvedCount.toLocaleString() : "—"} detail="已审核且未过期" />
                <AdminStatTile label="待审核" value={stats ? stats.pendingCount.toLocaleString() : "—"} detail="社区来源默认待审核" />
                <AdminStatTile label="已拒绝 / 已过期" value={stats ? `${stats.rejectedCount.toLocaleString()} / ${stats.expiredCount.toLocaleString()}` : "—"} detail={`最近同步去重 ${stats ? stats.lastSyncDuplicateCount.toLocaleString() : "—"} 条`} />
            </div>
            {stats ? (
                <div className="eal-stack">
                    {(() => {
                        const domainRows = commerceKnowledgeDomainRows(stats.domainCoverage);
                        const coveredDomains = domainRows.filter((row) => row.count > 0).length;
                        const categoryEntries = Object.entries(stats.categoryCoverage || {});
                        return (
                            <>
                                <section className="eal-collapse-card" aria-label="知识域覆盖">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex flex-wrap items-center gap-2 text-[12px]">
                                            <strong className="text-[13px] font-semibold text-[var(--admin-text)]">知识域覆盖</strong>
                                            <span className="text-[var(--admin-text-muted)]">
                                                已覆盖 <span className="tabular-nums text-[var(--admin-text)]">{coveredDomains}</span> / {domainRows.length} 个域（仅统计已审核未过期条目）
                                            </span>
                                        </div>
                                        <Button type="link" size="small" className="px-0" onClick={() => setDomainsExpanded((value) => !value)}>
                                            {domainsExpanded ? "收起" : `展开全部 ${domainRows.length} 个知识域`}
                                        </Button>
                                    </div>
                                    <div className={domainsExpanded ? "mt-2.5 flex flex-wrap gap-1.5" : "mt-2.5 flex max-h-[56px] flex-wrap gap-1.5 overflow-hidden"}>
                                        {domainRows.map(({ id, label, count }) => (
                                            <Tag key={id} color={count > 0 ? "blue" : "default"} className="m-0">
                                                <strong>{id}</strong> {label} · {count > 0 ? `${count.toLocaleString()} 条` : "暂无"}
                                            </Tag>
                                        ))}
                                    </div>
                                </section>
                                {categoryEntries.length > 0 ? (
                                    <details className="eal-collapse-card">
                                        <summary className="eal-collapse-summary">
                                            <span>
                                                <strong className="font-semibold text-[var(--admin-text)]">分类分布</strong>
                                                <span className="ml-2 text-[var(--admin-text-muted)]">共 {categoryEntries.length.toLocaleString()} 个分类</span>
                                            </span>
                                            <span className="text-[var(--admin-text-muted)]">点击展开明细</span>
                                        </summary>
                                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                                            {categoryEntries.map(([category, count]) => (
                                                <Tag key={category} className="m-0">
                                                    {category} · <span className="tabular-nums">{count.toLocaleString()}</span>
                                                </Tag>
                                            ))}
                                        </div>
                                    </details>
                                ) : null}
                            </>
                        );
                    })()}
                </div>
            ) : null}
            <Tabs
                className="eal-knowledge-tabs"
                activeKey={activeTab}
                onChange={(key) => setActiveTab(key as "sources" | "entries")}
                tabBarExtraContent={
                    activeTab === "sources" ? (
                        <Input allowClear prefix={<Search size={14} />} value={sourceSearch} onChange={(event) => setSourceSearch(event.target.value)} placeholder="搜索知识源名称、仓库、许可或状态" style={{ width: 280, minWidth: 0, maxWidth: "100%" }} />
                    ) : (
                        <Space size={8}>
                            <Input.Search
                                placeholder="搜索知识标题"
                                allowClear
                                style={{ width: 240, minWidth: 0, maxWidth: "100%" }}
                                onSearch={(value) => {
                                    setPage(1);
                                    setKeyword(value);
                                }}
                            />
                            <Select
                                value={status}
                                style={{ width: 112 }}
                                onChange={(value) => {
                                    setPage(1);
                                    setStatus(value);
                                }}
                                options={[
                                    { value: "pending", label: "待审核" },
                                    { value: "approved", label: "有效" },
                                    { value: "rejected", label: "已拒绝" },
                                    { value: "", label: "全部" },
                                ]}
                            />
                        </Space>
                    )
                }
                items={[
                    {
                        key: "sources",
                        label: `知识源 · ${(stats?.sourceCount ?? 0).toLocaleString()}`,
                        children: (
                            <AdminDataTable<CommerceKnowledgeSource>
                                table={{
                                    rowKey: "id",
                                    size: "small",
                                    loading,
                                    dataSource: visibleSources,
                                    pagination: false,
                                    tableLayout: "fixed",
                                    scroll: { x: 780 },
                                    columns: [
                                        {
                                            title: "知识源",
                                            dataIndex: "name",
                                            width: "36%",
                                            render: (_: unknown, source) =>
                                                source.repository && source.commit ? (
                                                    <a href={`https://github.com/${source.repository}/tree/${source.commit}`} target="_blank" rel="noreferrer" className="truncate font-medium">
                                                        {source.name}
                                                    </a>
                                                ) : (
                                                    <span className="font-medium">{source.name}</span>
                                                ),
                                        },
                                        {
                                            title: "固定版本",
                                            dataIndex: "commit",
                                            width: 132,
                                            render: (value: string) => (
                                                <code className="rounded bg-[var(--admin-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--admin-text-secondary)]" title={value}>
                                                    {value.slice(0, 12)}
                                                </code>
                                            ),
                                        },
                                        { title: "许可", dataIndex: "license", width: 120 },
                                        {
                                            title: "状态",
                                            dataIndex: "status",
                                            width: 100,
                                            render: (value: string) => (
                                                <AdminStatusBadge
                                                    label={value === "ready" ? "就绪" : value === "partial" ? "部分就绪" : value === "disabled" ? "已停用" : value}
                                                    tone={value === "ready" ? "success" : value === "partial" ? "warning" : "neutral"}
                                                />
                                            ),
                                        },
                                        {
                                            title: "最后同步",
                                            dataIndex: "lastSyncedAt",
                                            width: 150,
                                            render: (value?: string) => (
                                                <span className="whitespace-nowrap font-mono text-[12px] text-[var(--admin-text-muted)] tabular-nums" title={value || undefined}>
                                                    {formatKnowledgeTime(value)}
                                                </span>
                                            ),
                                        },
                                        {
                                            title: "操作",
                                            key: "actions",
                                            width: 84,
                                            align: "right",
                                            render: (_: unknown, source) => (
                                                <Button size="small" onClick={() => void toggleSource(source.id, source.status === "disabled")}>
                                                    {source.status === "disabled" ? "启用" : "停用"}
                                                </Button>
                                            ),
                                        },
                                    ],
                                    expandable: { expandedRowRender: (source) => <Typography.Paragraph className="whitespace-pre-wrap break-words">{source.licenseText || source.errorMessage || "暂无许可证文本"}</Typography.Paragraph> },
                                }}
                            />
                        ),
                    },
                    {
                        key: "entries",
                        label: `知识条目 · ${(stats?.entryCount ?? 0).toLocaleString()}`,
                        children: (
                            <div className="eal-stack">
                                {!loading && data?.total === 0 ? <Alert type="info" showIcon title="当前筛选没有匹配条目。可切换为“有效”或“全部”，或清空搜索词查看已有知识。" /> : null}
                                <AdminDataTable<CommerceKnowledgeEntry>
                                    table={{
                                        rowKey: "id",
                                        size: "small",
                                        loading,
                                        dataSource: data?.entries || [],
                                        tableLayout: "fixed",
                                        scroll: { x: 760 },
                                        pagination: (data?.total || 0) > 0 ? { current: page, pageSize: 20, total: data?.total || 0, onChange: setPage } : false,
                                        columns: [
                                            {
                                                title: "知识",
                                                dataIndex: "title",
                                                width: "44%",
                                                render: (_: unknown, item) => <AdminRecordCell primary={item.title} secondary={`${item.knowledgeType} · ${item.category}`} />,
                                            },
                                            {
                                                title: "来源",
                                                dataIndex: "sourceUrl",
                                                width: "28%",
                                                render: (value: string, item) => (
                                                    <a href={value} target="_blank" rel="noreferrer" className="truncate">
                                                        {item.sourceId} · {item.license}
                                                    </a>
                                                ),
                                            },
                                            {
                                                title: "状态",
                                                dataIndex: "reviewStatus",
                                                width: 100,
                                                render: (value: string) => (
                                                    <AdminStatusBadge
                                                        label={value === "approved" ? "已通过" : value === "pending" ? "待审核" : value === "rejected" ? "已拒绝" : value}
                                                        tone={value === "approved" ? "success" : value === "pending" ? "warning" : value === "rejected" ? "error" : "neutral"}
                                                    />
                                                ),
                                            },
                                            {
                                                title: "审核",
                                                key: "actions",
                                                width: 132,
                                                align: "right",
                                                render: (_: unknown, item) => (
                                                    <Space size={6}>
                                                        <Button size="small" onClick={() => void review(item, "approved")}>
                                                            通过
                                                        </Button>
                                                        <Button size="small" danger onClick={() => void review(item, "rejected")}>
                                                            拒绝
                                                        </Button>
                                                    </Space>
                                                ),
                                            },
                                        ],
                                        expandable: { expandedRowRender: (item) => <Typography.Paragraph className="whitespace-pre-wrap break-words">{item.contentJson}</Typography.Paragraph> },
                                    }}
                                />
                            </div>
                        ),
                    },
                ]}
            />
        </EcommerceLibraryPanel>
    );
}
