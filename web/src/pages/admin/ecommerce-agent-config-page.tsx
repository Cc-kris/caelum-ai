import { Button } from "antd";
import { ArrowUpRight, CheckCircle2, ChevronDown, Clapperboard, Globe, Image as ImageIcon, Layers3, ListChecks, RefreshCw, ShieldCheck, ShoppingBag, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { getAdminFeatureAvailability } from "@/services/api/auth";
import { getEcommerceAgentReadiness, type CommerceAgentReadiness, type CommerceReadinessComponent } from "@/services/api/ecommerce-agent";
import { getCommerceAgentSetting, type CommerceAgentModelRef, type CommerceAgentSetting } from "@/services/api/ecommerce-knowledge";
import { getModelCatalog, listAdminLogicalModels, type AdminLogicalModel, type ModelCatalogResponse } from "@/services/api/logical-models";
import type { FeatureAvailability } from "@/stores/use-user-store";
import { AdminPageFrame } from "./components/admin-shell";
import { AdminStatusBadge, SettingsSectionCard, type AdminStatusTone } from "./components/admin-ui";
import { EcommerceStageModels } from "./ecommerce-stage-models";
import "./ecommerce-agent-config.css";

type ReadinessRow = { key: string; title: string; description: string; icon: ReactNode; ready: boolean; required: boolean; action: { label: string; run: () => void } };
type EnvCheckRow = {
    key: string;
    title: string;
    envName?: string;
    description: string;
    badge: { label: string; tone: AdminStatusTone };
    action?: { label: string; run: () => void };
};

const stageModelsAnchor = "eac-stage-models";
const hasModel = (ref?: { logicalModelId?: string; channelModelId?: string }) => Boolean(ref?.logicalModelId || ref?.channelModelId);

function readinessBadge(component: CommerceReadinessComponent | undefined, loading: boolean, failed: boolean): { label: string; tone: AdminStatusTone } {
    if (failed) return { label: "探测失败", tone: "error" };
    if (!component) return { label: loading ? "探测中…" : "待探测", tone: "neutral" };
    return component.status === "configured" ? { label: "已配置", tone: "success" } : { label: "未配置", tone: "warning" };
}

function formatCheckedAt(value?: string): string {
    if (!value) return "尚未探测";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    return parsed.toLocaleString("zh-CN", { hour12: false });
}

function countCatalogImageModels(catalog: ModelCatalogResponse | null): { total: number; fixedEditReady: number } {
    if (!catalog || catalog.source !== "system" || !Array.isArray(catalog.channels)) return { total: 0, fixedEditReady: 0 };
    let total = 0;
    let fixedEditReady = 0;
    for (const channel of catalog.channels) {
        for (const model of channel.models || []) {
            if (model.capability !== "image") continue;
            total += 1;
            const cfg = model.capabilityConfig as { image?: { references?: { maxImages?: number } } } | undefined;
            const maxImages = Number(cfg?.image?.references?.maxImages || 0);
            const hasFixedPrice = Array.isArray(model.priceTiers) && model.priceTiers.some((tier) => tier.billingMode === "fixed_request" && tier.unitPriceMicrocredits > 0);
            if (model.available && maxImages >= 1 && hasFixedPrice) fixedEditReady += 1;
        }
    }
    return { total, fixedEditReady };
}

function validateStageModelBinding(label: string, ref: CommerceAgentModelRef | undefined, logicalModels: AdminLogicalModel[] | null, catalog: ModelCatalogResponse | null): EnvCheckRow {
    if (!ref || (!ref.logicalModelId && !ref.channelModelId)) {
        return {
            key: `binding-${label}`,
            title: `${label}模型绑定`,
            description: "尚未绑定可用文本识图模型，请在下方「阶段模型」中配置。",
            badge: { label: "未绑定", tone: "warning" },
        };
    }
    if (ref.logicalModelId) {
        const found = logicalModels?.find((item) => item.id === ref.logicalModelId);
        if (!logicalModels) {
            return {
                key: `binding-${label}`,
                title: `${label}逻辑模型绑定`,
                envName: ref.logicalModelId,
                description: "已引用逻辑模型 ID，但逻辑模型目录读取失败，暂无法核验可用性。",
                badge: { label: "待核验", tone: "neutral" },
            };
        }
        if (!found) {
            return {
                key: `binding-${label}`,
                title: `${label}逻辑模型绑定`,
                envName: ref.logicalModelId,
                description: "所绑定的逻辑模型不存在或已被删除，请重新绑定。",
                badge: { label: "绑定失效", tone: "error" },
            };
        }
        if (!found.enabled || !found.available || found.capability !== "text") {
            const reason = found.configurationError || found.availabilityError || (!found.enabled ? "已停用" : !found.available ? "暂无可用路由" : `能力为 ${found.capability}`);
            return {
                key: `binding-${label}`,
                title: `${label}逻辑模型 · ${found.name}`,
                envName: found.code || found.id,
                description: `绑定状态异常：${reason}。`,
                badge: { label: "异常", tone: "warning" },
            };
        }
        const imageMax = Number(found.capabilitySpec?.inputs?.image?.max || 0);
        return {
            key: `binding-${label}`,
            title: `${label}逻辑模型 · ${found.name}`,
            envName: found.code || found.id,
            description: imageMax > 0 ? `已启用且路由可用，支持最多 ${imageMax} 张识图输入。` : "已启用且路由可用，但未声明识图输入上限（需 ≥1）。",
            badge: imageMax > 0 ? { label: "已验证", tone: "success" } : { label: "缺识图能力", tone: "warning" },
        };
    }
    const channelModelId = ref.channelModelId || "";
    const catalogMatch = catalog?.channels?.flatMap((ch) => (ch.models || []).map((model) => ({ channel: ch, model }))).find((entry) => entry.model.id === channelModelId);
    if (!catalog) {
        return {
            key: `binding-${label}`,
            title: `${label}渠道模型绑定`,
            envName: ref.modelKey || channelModelId,
            description: "已引用渠道模型行 ID，但模型目录读取失败，暂无法核验。",
            badge: { label: "待核验", tone: "neutral" },
        };
    }
    if (!catalogMatch || !catalogMatch.model.available) {
        return {
            key: `binding-${label}`,
            title: `${label}渠道模型绑定`,
            envName: ref.modelKey || channelModelId,
            description: "所绑定的渠道模型已下架、停用或不可用，请在「阶段模型」重新选择。",
            badge: { label: "不可用", tone: "warning" },
        };
    }
    const imageMax = Number((catalogMatch.model.capabilityConfig as { text?: { references?: { maxImages?: number } } } | undefined)?.text?.references?.maxImages || 0);
    return {
        key: `binding-${label}`,
        title: `${label}渠道模型 · ${catalogMatch.model.displayName}`,
        envName: `${catalogMatch.channel.displayName} / ${catalogMatch.model.modelKey}`,
        description: imageMax > 0 ? `渠道模型在线，支持最多 ${imageMax} 张识图输入。` : "渠道模型在线，但未开启识图输入上限（需 ≥1）。",
        badge: imageMax > 0 ? { label: "已验证", tone: "success" } : { label: "缺识图能力", tone: "warning" },
    };
}

/**
 * 电商 Agent 上线配置：先看「还差什么」与只读环境/通道校验，再在同一页补齐阶段模型。
 * 电商功能开关在 /admin/ecommerce/features 局部更新，与原生工具箱完全解耦。
 */
export default function EcommerceAgentConfigPage() {
    const navigate = useNavigate();
    const [features, setFeatures] = useState<FeatureAvailability | null>(null);
    const [agentSetting, setAgentSetting] = useState<CommerceAgentSetting | null>(null);
    const [logicalModels, setLogicalModels] = useState<AdminLogicalModel[] | null>(null);
    const [catalog, setCatalog] = useState<ModelCatalogResponse | null>(null);
    const [readiness, setReadiness] = useState<CommerceAgentReadiness | null>(null);
    const [readinessError, setReadinessError] = useState("");
    const [loadError, setLoadError] = useState("");
    const [diagError, setDiagError] = useState("");
    const [loading, setLoading] = useState(false);
    const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
    const [refreshSignal, setRefreshSignal] = useState(0);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const [availability, setting, modelsResult, catalogResult, readinessResult] = await Promise.all([
                getAdminFeatureAvailability(),
                getCommerceAgentSetting(),
                listAdminLogicalModels().then(
                    (value) => ({ ok: true as const, value }),
                    (cause: unknown) => ({ ok: false as const, error: cause instanceof Error ? cause.message : "读取逻辑模型失败" }),
                ),
                getModelCatalog().then(
                    (value) => ({ ok: true as const, value }),
                    (cause: unknown) => ({ ok: false as const, error: cause instanceof Error ? cause.message : "读取模型目录失败" }),
                ),
                getEcommerceAgentReadiness().then(
                    (value) => ({ ok: true as const, value }),
                    (cause: unknown) => ({ ok: false as const, error: cause instanceof Error ? cause.message : "探测依赖就绪状态失败" }),
                ),
            ]);
            setFeatures(availability.features);
            setAgentSetting(setting);
            setLogicalModels(modelsResult.ok ? modelsResult.value.models : null);
            setCatalog(catalogResult.ok ? catalogResult.value : null);
            if (readinessResult.ok) {
                setReadiness(readinessResult.value);
                setReadinessError("");
            } else {
                setReadiness(null);
                setReadinessError(readinessResult.error);
            }
            const diagErrors = [modelsResult.ok ? "" : modelsResult.error, catalogResult.ok ? "" : catalogResult.error].filter(Boolean);
            setDiagError(diagErrors.join("；"));
            setLoadError("");
        } catch (cause) {
            setLoadError(cause instanceof Error ? cause.message : "读取上线状态失败");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const handleRefreshAll = useCallback(() => {
        setRefreshSignal((prev) => prev + 1);
        void load();
    }, [load]);

    const openFeatures = () => navigate("/admin/ecommerce/features");
    const openLogicalModels = () => navigate("/admin/models");
    const openChannels = () => navigate("/admin/channels");
    const openStageModels = () => document.getElementById(stageModelsAnchor)?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    // 运行时实际生效的模型：识别阶段缺省时沿用策划模型。
    const planningReady = hasModel(agentSetting ?? undefined);
    const visionReady = hasModel(agentSetting?.vision) || planningReady;

    const rows: ReadinessRow[] = features
        ? [
              {
                  key: "ecommerce",
                  title: "电商 Agent 已开放",
                  description: "前台侧栏显示电商 Agent，用户可以新建商品创作。关闭后入口隐藏，已有项目和作品保留。",
                  icon: <ShoppingBag className="size-4" aria-hidden="true" />,
                  ready: features.ecommerceEnabled,
                  required: true,
                  action: { label: "去电商开关", run: openFeatures },
              },
              {
                  key: "models",
                  title: "阶段模型已配置",
                  description: visionReady && planningReady ? "商品识别与整套策划都有可用的识图模型。" : "商品识别或整套策划还没有可用模型，用户点击创作会被拒绝。",
                  icon: <Layers3 className="size-4" aria-hidden="true" />,
                  ready: visionReady && planningReady,
                  required: true,
                  action: { label: "去配置", run: openStageModels },
              },
              {
                  key: "video",
                  title: "商品视频（可选）",
                  description: "开启后作品可以制作电商商品视频；与原生视频工具箱开关完全解耦。",
                  icon: <Clapperboard className="size-4" aria-hidden="true" />,
                  ready: features.ecommerceVideoEnabled,
                  required: false,
                  action: { label: "去电商开关", run: openFeatures },
              },
          ]
        : [];
    const missing = rows.filter((row) => row.required && !row.ready).length;

    const imageCatalogStats = useMemo(() => countCatalogImageModels(catalog), [catalog]);
    const logicalImageFixedCount = useMemo(
        () => (logicalModels ? logicalModels.filter((item) => item.capability === "image" && item.enabled && item.available && item.billingMode === "fixed_request" && Number(item.capabilitySpec?.inputs?.image?.max || 0) >= 1).length : 0),
        [logicalModels],
    );

    const probeBusy = loading;
    const searchFailed = Boolean(readinessError);
    const volcConfigured = readiness?.volcSearch?.status === "configured";
    const braveConfigured = readiness?.braveSearch?.status === "configured";
    const searchReadyCount = (volcConfigured ? 1 : 0) + (braveConfigured ? 1 : 0);
    const coreReadyCount = (features?.ecommerceEnabled ? 1 : 0) + (visionReady && planningReady ? 1 : 0) + (searchReadyCount > 0 ? 1 : 0);
    const summaryHint = loadError
        ? "读取上线状态失败"
        : !features
          ? "正在探测环境与依赖状态…"
          : missing > 0
            ? `必需项还差 ${missing} 项`
            : searchFailed
              ? "联网搜索探测异常"
              : searchReadyCount === 0
                ? "未配置联网搜索（将降级至内置知识库）"
                : "核心配置与依赖已就绪";

    const searchEnvRows: EnvCheckRow[] = [
        {
            key: "volc-web-search",
            title: "火山引擎联网搜索",
            envName: "VOLC_WEB_SEARCH_API_KEY",
            description: searchFailed
                ? `实时探测失败：${readinessError}。密钥仅保存在服务端环境配置中。`
                : volcConfigured
                  ? "服务端已检测到有效环境变量配置，详情页 AI 调研将优先启用火山引擎联网搜索。"
                  : "服务端尚未配置该环境变量；若 Brave 也未配置，详情页调研将自动降级至内置行业知识库。",
            badge: readinessBadge(readiness?.volcSearch, probeBusy, searchFailed),
        },
        {
            key: "brave-web-search",
            title: "Brave 联网搜索",
            envName: "BRAVE_SEARCH_API_KEY",
            description: searchFailed
                ? `实时探测失败：${readinessError}。密钥仅保留在后端进程中，不在浏览器回显或存储。`
                : braveConfigured
                  ? "服务端已检测到有效环境变量配置，可作为备用联网搜索源使用。"
                  : "服务端尚未配置该备用搜索环境变量；若火山搜索已配置则不受影响。",
            badge: readinessBadge(readiness?.braveSearch, probeBusy, searchFailed),
        },
    ];

    const visionComp = readiness?.visionModel;
    const promotionComp = readiness?.promotionChannel;
    const premiumComp = readiness?.premiumChannel;

    const channelEnvRows: EnvCheckRow[] = [
        {
            key: "vision-model-readiness",
            title: "商品识别模型（服务端探测）",
            envName: visionComp?.modelId || undefined,
            description: searchFailed
                ? `实时探测失败：${readinessError}`
                : visionComp?.status === "configured"
                  ? `已绑定识图模型${visionComp.modelId ? `（${visionComp.modelId}）` : ""}，可用于商品识别与卖点提取。`
                  : "服务端未检测到可用的商品识别模型绑定，请在下方「阶段模型」中配置。",
            badge: readinessBadge(visionComp, probeBusy, searchFailed),
            action: { label: "阶段模型", run: openStageModels },
        },
        {
            key: "channel-promotion",
            title: "推广 / 标准出图通道（promotion）",
            envName: promotionComp?.modelId ? `ECOMMERCE_PROMOTION_CHANNEL_ID · ${promotionComp.modelId}` : "ECOMMERCE_PROMOTION_CHANNEL_ID",
            description: `默认出图通道；要求 OpenAI Images 编辑协议、固定按次计费（fixed_request）且支持 ≥1 张参考图。当前目录可用符合条件的系统图模 ${imageCatalogStats.fixedEditReady} 个，逻辑模型 ${logicalImageFixedCount} 个。`,
            badge: readinessBadge(promotionComp, probeBusy, searchFailed),
            action: { label: "渠道管理", run: openChannels },
        },
        {
            key: "channel-premium",
            title: "精品 / 高阶出图通道（premium）",
            envName: premiumComp?.modelId ? `ECOMMERCE_PREMIUM_CHANNEL_ID · ${premiumComp.modelId}` : "ECOMMERCE_PREMIUM_CHANNEL_ID",
            description:
                premiumComp?.status === "configured"
                    ? `服务端已配置高阶出图通道环境变量${premiumComp.modelId ? `（模型：${premiumComp.modelId}）` : ""}；协议与参考图要求同 promotion。`
                    : "服务端尚未配置 ECOMMERCE_PREMIUM_CHANNEL_ID，高阶出图档位暂不可用。",
            badge: readinessBadge(premiumComp, probeBusy, searchFailed),
            action: { label: "逻辑模型", run: openLogicalModels },
        },
    ];

    const bindingRows: EnvCheckRow[] = agentSetting ? [validateStageModelBinding("商品识别", agentSetting.vision ?? agentSetting, logicalModels, catalog), validateStageModelBinding("整套策划", agentSetting, logicalModels, catalog)] : [];

    const renderEnvRows = (items: EnvCheckRow[], icon: ReactNode) => (
        <ul className="eac-availability">
            {items.map((row) => (
                <li key={row.key}>
                    <span className="eac-availability-icon">{icon}</span>
                    <div>
                        <strong className="eac-env-title">
                            <span>{row.title}</span>
                            {row.envName ? <code className="eac-env-code">{row.envName}</code> : null}
                        </strong>
                        <span>{row.description}</span>
                    </div>
                    <div className="eac-readiness-actions">
                        <AdminStatusBadge label={row.badge.label} tone={row.badge.tone} />
                        {row.action ? (
                            <Button size="small" icon={<ArrowUpRight className="size-3.5" />} iconPlacement="end" onClick={row.action.run}>
                                {row.action.label}
                            </Button>
                        ) : null}
                    </div>
                </li>
            ))}
        </ul>
    );

    return (
        <AdminPageFrame
            title="电商 Agent 配置"
            description="配置商品识别与整套策划阶段的默认模型，并按需展开查看环境与依赖诊断。"
            scroll
            actions={
                <Button icon={<RefreshCw className="size-4" aria-hidden="true" />} loading={loading} onClick={handleRefreshAll}>
                    刷新
                </Button>
            }
        >
            <div className="admin-settings-stack eac-page max-w-4xl">
                <section className="eac-readiness-bar" aria-label="环境就绪状态">
                    <div className="eac-readiness-bar-main">
                        {coreReadyCount === 3 && !loadError && !searchFailed ? (
                            <CheckCircle2 className="size-4 shrink-0 text-[var(--admin-status-success)]" aria-hidden="true" />
                        ) : (
                            <TriangleAlert className="size-4 shrink-0 text-[var(--admin-status-warning)]" aria-hidden="true" />
                        )}
                        <strong className="eac-readiness-bar-title tabular-nums">就绪度 {features ? `${coreReadyCount}/3` : "—/3"}</strong>
                        <span className="eac-readiness-bar-sep" aria-hidden="true">
                            ·
                        </span>
                        <span className="eac-readiness-bar-summary">{summaryHint}</span>
                    </div>
                    <Button size="small" type="text" aria-expanded={diagnosticsOpen} aria-controls="eac-diagnostics-panel" onClick={() => setDiagnosticsOpen((open) => !open)}>
                        <span>{diagnosticsOpen ? "收起依赖诊断" : "展开查看依赖诊断"}</span>
                        <ChevronDown className={`ml-1 size-3.5 transition-transform ${diagnosticsOpen ? "rotate-180" : ""}`} aria-hidden="true" />
                    </Button>
                </section>

                <div id={stageModelsAnchor}>
                    <SettingsSectionCard className="eac-section" layout="stacked" icon={<Layers3 className="size-4" aria-hidden="true" />} title="阶段模型绑定" description="电商页按以下顺序调用模型，所有用户共用，前台不展示也不能更改。">
                        <EcommerceStageModels embedded refreshSignal={refreshSignal} onSaved={() => void load()} />
                    </SettingsSectionCard>
                </div>

                {diagnosticsOpen ? (
                    <div id="eac-diagnostics-panel" className="admin-settings-stack">
                        <SettingsSectionCard
                            className="eac-section"
                            layout="stacked"
                            icon={<ListChecks className="size-4" aria-hidden="true" />}
                            title="上线检查"
                            description="必需项全部就绪后，用户才能完整走完「上传商品 → 选方向 → 确认方案 → 出图 → 导出」。"
                            status={features ? <AdminStatusBadge label={missing ? `还差 ${missing} 项` : "可以使用"} tone={missing ? "warning" : "success"} /> : undefined}
                            footer={<span className="eac-save-state">{loadError ? `读取失败：${loadError}` : features ? "以服务端当前配置为准" : "正在读取…"}</span>}
                        >
                            <ul className="eac-availability">
                                {rows.map((row) => (
                                    <li key={row.key}>
                                        <span className="eac-availability-icon">{row.icon}</span>
                                        <div>
                                            <strong>{row.title}</strong>
                                            <span>{row.description}</span>
                                        </div>
                                        <div className="eac-readiness-actions">
                                            <AdminStatusBadge label={row.ready ? "已就绪" : row.required ? "未完成" : "未开启"} tone={row.ready ? "success" : row.required ? "warning" : "neutral"} />
                                            {row.ready ? null : (
                                                <Button size="small" icon={<ArrowUpRight className="size-3.5" />} iconPlacement="end" onClick={row.action.run}>
                                                    {row.action.label}
                                                </Button>
                                            )}
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        </SettingsSectionCard>

                        <SettingsSectionCard
                            className="eac-section"
                            layout="stacked"
                            icon={<Globe className="size-4" aria-hidden="true" />}
                            title="联网搜索与依赖探测"
                            description="实时探测服务端环境变量配置状态，仅返回就绪结果，绝不回显密钥。"
                            status={
                                <AdminStatusBadge
                                    label={searchFailed ? "探测失败" : !readiness ? "探测中…" : searchReadyCount > 0 ? `${searchReadyCount}/2 搜索源就绪` : "未配置联网搜索"}
                                    tone={searchFailed ? "error" : !readiness ? "neutral" : searchReadyCount > 0 ? "success" : "warning"}
                                />
                            }
                            footer={<span className="eac-save-state">{searchFailed ? `探测失败：${readinessError}` : `最后检查时间：${formatCheckedAt(readiness?.checkedAt)}`}</span>}
                        >
                            {renderEnvRows(searchEnvRows, <Globe className="size-4" aria-hidden="true" />)}
                        </SettingsSectionCard>

                        <SettingsSectionCard
                            className="eac-section"
                            layout="stacked"
                            icon={<ShieldCheck className="size-4" aria-hidden="true" />}
                            title="出图通道与模型绑定校验"
                            description="核查标准与高阶出图通道的计费协议要求，以及当前阶段模型在目录中的绑定状态。"
                            status={
                                <AdminStatusBadge label={diagError || searchFailed ? "部分校验失败" : readiness && agentSetting ? "已实时核验" : "读取中"} tone={diagError || searchFailed ? "warning" : readiness && agentSetting ? "success" : "neutral"} />
                            }
                            footer={
                                <>
                                    <span className="eac-save-state">{diagError ? `目录校验提示：${diagError}` : readiness ? `通道探测时间：${formatCheckedAt(readiness.checkedAt)}` : "正在读取通道与逻辑模型目录…"}</span>
                                    <div className="eac-save-actions">
                                        <Button size="small" icon={<ImageIcon className="size-3.5" />} onClick={openChannels}>
                                            管理渠道
                                        </Button>
                                        <Button size="small" icon={<Layers3 className="size-3.5" />} onClick={openLogicalModels}>
                                            管理逻辑模型
                                        </Button>
                                    </div>
                                </>
                            }
                        >
                            {renderEnvRows(channelEnvRows, <ImageIcon className="size-4" aria-hidden="true" />)}
                            {bindingRows.length ? <div className="eac-divider-band">{renderEnvRows(bindingRows, <ShieldCheck className="size-4" aria-hidden="true" />)}</div> : null}
                        </SettingsSectionCard>
                    </div>
                ) : null}
            </div>
        </AdminPageFrame>
    );
}
