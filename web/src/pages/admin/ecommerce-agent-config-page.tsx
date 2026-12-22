import { Button } from "antd";
import { ArrowUpRight, Clapperboard, Globe, Image as ImageIcon, Layers3, ListChecks, RefreshCw, ShieldCheck, ShoppingBag } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { getAdminFeatureAvailability } from "@/services/api/auth";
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
    const [loadError, setLoadError] = useState("");
    const [diagError, setDiagError] = useState("");
    const [loading, setLoading] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const [availability, setting, modelsResult, catalogResult] = await Promise.all([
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
            ]);
            setFeatures(availability.features);
            setAgentSetting(setting);
            setLogicalModels(modelsResult.ok ? modelsResult.value.models : null);
            setCatalog(catalogResult.ok ? catalogResult.value : null);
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

    const searchEnvRows: EnvCheckRow[] = [
        {
            key: "volc-web-search",
            title: "火山引擎联网搜索",
            envName: "VOLC_WEB_SEARCH_API_KEY",
            description: "服务端环境变量（.env / docker-compose.deploy.yml）。当前后端未提供密钥探测接口，不会向浏览器下发密钥值；请在宿主机部署配置中核查。",
            badge: { label: "仅服务端配置", tone: "info" },
        },
        {
            key: "brave-web-search",
            title: "Brave 联网搜索",
            envName: "BRAVE_SEARCH_API_KEY",
            description: "备用联网搜索源环境变量。同上，密钥仅保留在后端进程中，不在前端页面回显或存储。",
            badge: { label: "仅服务端配置", tone: "info" },
        },
    ];

    const channelEnvRows: EnvCheckRow[] = [
        {
            key: "channel-promotion",
            title: "推广 / 标准出图通道（promotion）",
            envName: "ECOMMERCE_PROMOTION_CHANNEL_ID",
            description: `默认出图通道；要求 OpenAI Images 编辑协议、固定按次计费（fixed_request）且支持 ≥1 张参考图。当前目录可用符合条件的系统图模 ${imageCatalogStats.fixedEditReady} 个，逻辑模型 ${logicalImageFixedCount} 个。`,
            badge: imageCatalogStats.fixedEditReady > 0 || logicalImageFixedCount > 0 ? { label: "有可选模型", tone: "success" } : { label: "待补渠道模型", tone: "warning" },
            action: { label: "渠道管理", run: openChannels },
        },
        {
            key: "channel-premium",
            title: "精品 / 高阶出图通道（premium）",
            envName: "ECOMMERCE_PREMIUM_CHANNEL_ID",
            description: "高阶出图通道（独立计费档位与渠道 ID），协议与参考图要求同上。环境变量本身需在服务端核查。",
            badge: { label: "仅服务端绑定", tone: "info" },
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
        <AdminPageFrame title="电商 Agent 配置" description="按清单补齐开放状态和阶段模型，并核查联网搜索环境变量与出图通道绑定要求。" scroll>
            <div className="admin-settings-stack eac-page">
                <SettingsSectionCard
                    className="eac-section"
                    layout="stacked"
                    icon={<ListChecks className="size-4" aria-hidden="true" />}
                    title="上线检查"
                    description="必需项全部就绪后，用户才能完整走完「上传商品 → 选方向 → 确认方案 → 出图 → 导出」。原生工具箱已与电商完全解耦。"
                    status={features ? <AdminStatusBadge label={missing ? `还差 ${missing} 项` : "可以使用"} tone={missing ? "warning" : "success"} /> : undefined}
                    footer={
                        <>
                            <span className="eac-save-state">{loadError ? `读取失败：${loadError}` : features ? "以服务端当前配置为准" : "正在读取…"}</span>
                            <div className="eac-save-actions">
                                <Button icon={<RefreshCw className="size-4" />} loading={loading} onClick={() => void load()}>
                                    刷新
                                </Button>
                            </div>
                        </>
                    }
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
                    title="联网搜索环境变量（只读）"
                    description="密钥仅保存在服务端环境配置中，后端未暴露探测接口时本页只展示核查清单，不回显敏感值。"
                    status={<AdminStatusBadge label="只读状态" tone="info" />}
                >
                    {renderEnvRows(searchEnvRows, <Globe className="size-4" aria-hidden="true" />)}
                </SettingsSectionCard>

                <SettingsSectionCard
                    className="eac-section"
                    layout="stacked"
                    icon={<ShieldCheck className="size-4" aria-hidden="true" />}
                    title="出图通道与逻辑模型绑定校验"
                    description="核查 promotion / premium 通道计费与协议要求，以及当前阶段模型在逻辑模型/渠道目录中的绑定状态。"
                    status={<AdminStatusBadge label={diagError ? "部分校验失败" : agentSetting ? "已实时核验" : "读取中"} tone={diagError ? "warning" : agentSetting ? "success" : "neutral"} />}
                    footer={
                        <>
                            <span className="eac-save-state">{diagError ? `目录校验提示：${diagError}` : "数据来自 /admin/logical-models 与 /model-catalog"}</span>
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

                <div id={stageModelsAnchor}>
                    <SettingsSectionCard className="eac-section" layout="stacked" icon={<Layers3 className="size-4" aria-hidden="true" />} title="阶段模型" description="电商页按下面的顺序调用模型，所有用户共用，前台不展示也不能更改。">
                        <EcommerceStageModels embedded onSaved={() => void load()} />
                    </SettingsSectionCard>
                </div>
            </div>
        </AdminPageFrame>
    );
}
