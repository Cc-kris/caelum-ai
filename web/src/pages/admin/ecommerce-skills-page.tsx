import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, App, Button, Input, Progress, Select, Space, Switch, Tag, Tooltip, Typography, Upload } from "antd";
import { Download, RefreshCw, Sparkles } from "lucide-react";
import { GitHubSkillSource } from "@/components/skills/github-skill-source";
import { AppModal } from "@/components/ui/product/app-modal";
import { EcommerceLibraryPanel } from "./ecommerce-library-panel";
import { AdminDataTable, AdminStatusBadge } from "./components/admin-ui";
import { AdminFieldTag } from "./ui/record";
import { installEcommerceSkillFile, installEcommerceSkillGitHub, renameEcommerceSkill, listEcommerceManagedSkills, setEcommerceManagedSkillEnabled, type EcommerceManagedSkill } from "@/services/api/ecommerce-skills";
import "./ecommerce-skills.css";

function formatSkillDateTime(value?: string): string {
    if (!value) return "";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    const yyyy = parsed.getFullYear();
    const mm = String(parsed.getMonth() + 1).padStart(2, "0");
    const dd = String(parsed.getDate()).padStart(2, "0");
    const hh = String(parsed.getHours()).padStart(2, "0");
    const min = String(parsed.getMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export default function EcommerceSkillsPage() {
    const { message } = App.useApp();
    const [skills, setSkills] = useState<EcommerceManagedSkill[]>([]);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState("");
    const [error, setError] = useState("");
    const [search, setSearch] = useState("");
    const [group, setGroup] = useState("");
    const [status, setStatus] = useState("");
    const [installOpen, setInstallOpen] = useState(false);
    const [installing, setInstalling] = useState(false);
    const [installError, setInstallError] = useState("");
    const [progress, setProgress] = useState(0);
    const [url, setUrl] = useState("");
    const [subdir, setSubdir] = useState("");
    const [origin, setOrigin] = useState("");
    const refresh = useCallback(async () => {
        setLoading(true);
        try {
            const result = await listEcommerceManagedSkills();
            setSkills([...result.skills].sort((a, b) => Number(b.origin === "user-installed") - Number(a.origin === "user-installed")));
            setError("");
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
        } finally {
            setLoading(false);
        }
    }, []);
    useEffect(() => {
        void refresh();
    }, [refresh]);
    const filtered = useMemo(
        () =>
            skills.filter(
                (skill) =>
                    (!origin || skill.origin === origin) &&
                    (!group || skill.group === group) &&
                    (!status || skill.enabled === (status === "enabled")) &&
                    [skill.name, skill.description, skill.group, skill.sourceUrl, skill.sourceSubdir, ...skill.terms].join(" ").toLowerCase().includes(search.trim().toLowerCase()),
            ),
        [skills, group, status, search, origin],
    );
    const install = async (file?: File) => {
        if (file && !/\.(zip|md|markdown)$/i.test(file.name)) {
            setInstallError("请选择 ZIP 或 Markdown 技能文件。");
            return;
        }
        if (file && file.size > 1024 ** 3) {
            setInstallError("文件太大，电商 Skills 最大支持 1GB，请缩小后重试。");
            return;
        }
        setInstalling(true);
        setInstallError("");
        setProgress(file ? 0 : -1);
        try {
            if (file) await installEcommerceSkillFile(file, setProgress);
            else await installEcommerceSkillGitHub(url.trim(), subdir.trim());
            await refresh();
            setInstallOpen(false);
            setUrl("");
            setSubdir("");
            message.success("Skills 安装完成，已默认启用，Agent 将自动分析并按需调用");
        } catch (cause) {
            setInstallError(cause instanceof Error ? cause.message : String(cause));
        } finally {
            setInstalling(false);
        }
    };
    const rename = async (skill: EcommerceManagedSkill, name: string) => {
        try {
            await renameEcommerceSkill(skill.id, name);
            await refresh();
            message.success("技能名称已保存");
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : String(cause));
        }
    };
    const toggle = async (skill: EcommerceManagedSkill, enabled: boolean) => {
        setSaving(skill.id);
        try {
            const result = await setEcommerceManagedSkillEnabled(skill.id, enabled);
            setSkills((current) => current.map((entry) => (entry.id === skill.id ? { ...entry, enabled: result.enabled } : entry)));
            message.success(`${skill.name}已${result.enabled ? "启用" : "关闭"}`);
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : String(cause));
        } finally {
            setSaving("");
        }
    };
    return (
        <EcommerceLibraryPanel
            description="按商品、参考方式、提示词与已选风格调用适用的技能方法，并交给已配置的图片模型执行。"
            actions={
                <>
                    <Button icon={<RefreshCw size={14} />} loading={loading} onClick={() => void refresh()}>
                        刷新
                    </Button>
                    <Button
                        type="primary"
                        icon={<Download size={14} />}
                        onClick={() => {
                            setInstallError("");
                            setInstallOpen(true);
                        }}
                    >
                        安装电商 Skills
                    </Button>
                </>
            }
        >
            {error ? <Alert type="error" showIcon title={error} /> : null}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--admin-text-secondary)]">
                <Space wrap size={12}>
                    <span className="inline-flex items-center gap-1.5 font-medium text-[var(--admin-text)]">
                        <Sparkles size={13} className="text-[var(--admin-text-muted)]" />
                        已安装 <span className="tabular-nums">{skills.length.toLocaleString()}</span>
                    </span>
                    <span>
                        已启用 <strong className="tabular-nums text-[var(--admin-text)]">{skills.filter((skill) => skill.enabled).length.toLocaleString()}</strong>
                    </span>
                    <span className="text-[var(--admin-text-muted)]">
                        内置精选 <span className="tabular-nums">{skills.filter((skill) => skill.origin === "github-curated").length.toLocaleString()}</span> · 用户安装{" "}
                        <span className="tabular-nums">{skills.filter((skill) => skill.origin === "user-installed").length.toLocaleString()}</span>
                    </span>
                </Space>
                <span className="text-[var(--admin-text-muted)]">每轮按需调用最多 8 项 · 已提交任务保留技能快照</span>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, width: "100%", minWidth: 0 }}>
                <Input.Search allowClear placeholder="搜索技能、用途或来源" value={search} onChange={(event) => setSearch(event.target.value)} style={{ width: 300, minWidth: 0, maxWidth: "100%", flex: "0 1 300px" }} />
                <Select
                    aria-label="技能来源"
                    value={origin}
                    onChange={setOrigin}
                    style={{ width: 150 }}
                    options={[
                        { value: "", label: "全部来源" },
                        { value: "user-installed", label: "用户安装" },
                        { value: "github-curated", label: "GitHub 内置精选" },
                    ]}
                />
                <Select value={group} onChange={setGroup} style={{ width: 160 }} options={[{ value: "", label: "全部用途" }, ...[...new Set(skills.map((skill) => skill.group))].map((value) => ({ value, label: value }))]} />
                <Select
                    value={status}
                    onChange={setStatus}
                    style={{ width: 132 }}
                    options={[
                        { value: "", label: "全部状态" },
                        { value: "enabled", label: "已启用" },
                        { value: "disabled", label: "已关闭" },
                    ]}
                />
            </div>
            <AdminDataTable<EcommerceManagedSkill>
                table={{
                    rowKey: "id",
                    size: "small",
                    loading,
                    dataSource: filtered,
                    tableLayout: "fixed",
                    scroll: { x: 820 },
                    rowClassName: (skill) => (skill.origin === "user-installed" ? "ecommerce-skill-installed" : ""),
                    pagination: filtered.length > 15 ? { pageSize: 15, showSizeChanger: false } : false,
                    expandable: { expandedRowRender: (skill) => <Typography.Paragraph style={{ whiteSpace: "pre-wrap", margin: 0 }}>{skill.instructions}</Typography.Paragraph> },
                    columns: [
                        {
                            title: "技能与用途",
                            key: "skill",
                            width: "38%",
                            render: (_, skill) => (
                                <div className="flex min-w-0 flex-col gap-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        <Typography.Text strong editable={skill.origin === "user-installed" ? { onChange: (name) => void rename(skill, name), tooltip: "编辑技能名称", maxLength: 80 } : false}>
                                            {skill.name}
                                        </Typography.Text>
                                        {skill.origin === "user-installed" ? (
                                            <Tag color="cyan" className="m-0" icon={<Sparkles size={11} />}>
                                                用户安装
                                            </Tag>
                                        ) : null}
                                    </div>
                                    <div className="line-clamp-2 text-[12px] leading-snug text-[var(--admin-text-muted)]" title={skill.description}>
                                        {skill.description}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1">
                                        <AdminFieldTag>{skill.origin === "user-installed" ? "电商自装技能" : skill.group}</AdminFieldTag>
                                        {skill.types.map((type) => (
                                            <AdminFieldTag key={type}>{type}</AdminFieldTag>
                                        ))}
                                    </div>
                                </div>
                            ),
                        },
                        {
                            title: "来源与版本",
                            key: "source",
                            width: "46%",
                            render: (_, skill) => {
                                const shortCommit = skill.sourceCommit ? skill.sourceCommit.slice(0, 12) : "";
                                const showRef = Boolean(skill.sourceRef) && (!shortCommit || !skill.sourceCommit.startsWith(skill.sourceRef));
                                const checkedText = formatSkillDateTime(skill.lastCheckedAt);
                                return (
                                    <div className="flex min-w-0 flex-col gap-1 text-[12px]">
                                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                            {skill.autoUpdate ? (
                                                <>
                                                    <span className="shrink-0 whitespace-nowrap font-medium text-[var(--admin-text)]">GitHub{showRef ? ` · ${skill.sourceRef}` : ""}</span>
                                                    <span className="min-w-0 truncate text-[var(--admin-text-secondary)]">
                                                        <GitHubSkillSource skill={skill} />
                                                    </span>
                                                </>
                                            ) : (
                                                <span className="whitespace-nowrap font-medium text-[var(--admin-text)]">本地文件 · 重新上传更新</span>
                                            )}
                                            {skill.syncError ? (
                                                <Tooltip
                                                    title={
                                                        <div className="max-w-[360px] break-words text-[12px]">
                                                            <div className="font-medium">更新失败，继续使用上次版本</div>
                                                            <div className="mt-0.5 opacity-90">{skill.syncError}</div>
                                                        </div>
                                                    }
                                                >
                                                    <span className="inline-flex shrink-0 cursor-help whitespace-nowrap">
                                                        <AdminStatusBadge label="更新失败" tone="warning" />
                                                    </span>
                                                </Tooltip>
                                            ) : null}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[var(--admin-text-muted)]">
                                            <span className="whitespace-nowrap">
                                                {skill.license ? `${skill.license} · ` : ""}v{skill.version}
                                            </span>
                                            {shortCommit ? (
                                                <code className="shrink-0 whitespace-nowrap rounded bg-[var(--admin-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--admin-text-secondary)]" title={skill.sourceCommit}>
                                                    {shortCommit}
                                                </code>
                                            ) : null}
                                            {checkedText ? (
                                                <span className="shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums" title={skill.lastCheckedAt}>
                                                    最近检查 {checkedText}
                                                </span>
                                            ) : null}
                                        </div>
                                    </div>
                                );
                            },
                        },
                        {
                            title: "调用状态",
                            key: "enabled",
                            width: "16%",
                            align: "center",
                            render: (_, skill) => (
                                <Switch
                                    checked={skill.enabled}
                                    checkedChildren="启用"
                                    unCheckedChildren="关闭"
                                    loading={saving === skill.id}
                                    disabled={loading || Boolean(saving && saving !== skill.id)}
                                    onChange={(enabled) => void toggle(skill, enabled)}
                                />
                            ),
                        },
                    ],
                }}
            />
            <AppModal title="安装电商 Skills" open={installOpen} onCancel={() => !installing && setInstallOpen(false)} closable={!installing} mask={{ closable: !installing }} footer={null}>
                <Space orientation="vertical" size={16} style={{ width: "100%" }}>
                    <Alert
                        type="info"
                        showIcon
                        title="支持超过 500MB 的技能包，最大 1GB"
                        description="安装后默认启用并显示发光标识。ZIP 可含素材附件，SKILL.md 与引用的策划文本合计不超过 32KB。本地文件需重新上传更新。后台安装的技能对本站电商 Agent 生效。"
                    />
                    {installError ? <Alert type="error" showIcon title={installError} /> : null}
                    <Upload
                        accept=".zip,.md,.markdown"
                        showUploadList={false}
                        disabled={installing}
                        beforeUpload={(file) => {
                            void install(file);
                            return false;
                        }}
                    >
                        <Button loading={installing}>选择 ZIP / Markdown 安装</Button>
                    </Upload>
                    {installing ? progress < 0 ? <Typography.Text role="status">正在读取 GitHub 并安装技能…</Typography.Text> : <Progress percent={progress} status="active" format={(value) => (value === 100 ? "解析中" : `${value}%`)} /> : null}
                    <label htmlFor="ecommerce-skill-url">GitHub 仓库或技能目录地址</label>
                    <Input id="ecommerce-skill-url" value={url} onChange={(event) => setUrl(event.target.value)} disabled={installing} placeholder="https://github.com/owner/repo" />
                    <label htmlFor="ecommerce-skill-subdir">技能子目录（合集仓库必填）</label>
                    <Input id="ecommerce-skill-subdir" value={subdir} onChange={(event) => setSubdir(event.target.value)} disabled={installing} placeholder="skills/product-photography" />
                    <Typography.Text type="secondary">GitHub 来源每 6 小时检查更新，跟随安装地址的分支。请使用分支地址，固定提交或标签不会持续产生新版本。更新保留自定义名称和启用状态。</Typography.Text>
                    <Button type="primary" loading={installing} disabled={!url.trim()} onClick={() => void install()}>
                        从 GitHub 安装并自动更新
                    </Button>
                </Space>
            </AppModal>
        </EcommerceLibraryPanel>
    );
}
