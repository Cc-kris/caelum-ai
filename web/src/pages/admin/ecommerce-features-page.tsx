import { App, Button } from "antd";
import { ArrowUpRight, Clapperboard, Film, Flame, Image as ImageIcon, Megaphone, RefreshCw, Scissors, ShoppingBag, Video, Workflow } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";

import { getAdminFeatureAvailability, patchCommerceFeatureAvailability, type CommerceFeaturePatch } from "@/services/api/auth";
import { useUserStore, type FeatureAvailability } from "@/stores/use-user-store";
import { AdminPageFrame } from "./components/admin-shell";
import { AdminStatusBadge, SettingsSectionCard } from "./components/admin-ui";
import { AdminSwitch, Callout } from "./ui/controls";

type CommerceFeatureKey = keyof CommerceFeaturePatch;

type CommerceSwitchItem = {
    key: CommerceFeatureKey;
    title: string;
    location: string;
    description: string;
    icon: ReactNode;
    link?: { to: string; label: string };
};

const COMMERCE_SWITCH_KEYS: CommerceFeatureKey[] = ["ecommerceEnabled", "ecommerceVideoEnabled", "videoReplicationEnabled", "shopWorkflowsEnabled", "shopClipEnabled", "douyinHotEnabled", "marketingWorkbenchEnabled"];

const COMMERCE_ITEMS: CommerceSwitchItem[] = [
    {
        key: "ecommerceEnabled",
        title: "电商 Agent",
        location: "侧栏 · 电商板块",
        description: "开放商品图策划与电商 Agent 对话中枢；关闭后隐藏入口并阻止新建创作，已有项目和作品保留。",
        icon: <ShoppingBag className="size-4" aria-hidden="true" />,
        link: { to: "/admin/ecommerce/agent", label: "Agent 配置" },
    },
    {
        key: "ecommerceVideoEnabled",
        title: "商品视频",
        location: "电商 Agent 内",
        description: "允许从商品图片继续制作电商视频；独立于原生视频工具箱开关。",
        icon: <Clapperboard className="size-4" aria-hidden="true" />,
    },
    {
        key: "videoReplicationEnabled",
        title: "爆款视频复刻",
        location: "电商侧栏 · 视频生成",
        description: "开放爆款视频 1:1 换品复刻流程；独立于原生视频工具箱开关。",
        icon: <Film className="size-4" aria-hidden="true" />,
    },
    {
        key: "shopWorkflowsEnabled",
        title: "电商工作流",
        location: "电商侧栏 · 电商画布",
        description: "开放电商画布与店铺工作流编排；关闭后引导前往自由画布。",
        icon: <Workflow className="size-4" aria-hidden="true" />,
    },
    {
        key: "shopClipEnabled",
        title: "电商剪辑",
        location: "电商工作台 · 剪辑",
        description: "开放商品短视频剪辑与成片包装能力。",
        icon: <Scissors className="size-4" aria-hidden="true" />,
    },
    {
        key: "douyinHotEnabled",
        title: "抖音热点",
        location: "电商侧栏 · 视频生成",
        description: "开放抖音爆款视频中心与热点选题。",
        icon: <Flame className="size-4" aria-hidden="true" />,
    },
    {
        key: "marketingWorkbenchEnabled",
        title: "营销工作台",
        location: "电商侧栏 · 营销发布",
        description: "开放多平台营销内容排期与发布工作台。",
        icon: <Megaphone className="size-4" aria-hidden="true" />,
    },
];

const NATIVE_TOOLBOX_ITEMS: CommerceSwitchItem[] = [
    {
        key: "imageWorkbenchEnabled",
        title: "原生图片工具箱",
        location: "已从导航隐藏 · /toolbox/image",
        description: "仅控制遗留原生图片工作台直达入口，不影响电商生图与商品图生成。",
        icon: <ImageIcon className="size-4" aria-hidden="true" />,
    },
    {
        key: "videoWorkbenchEnabled",
        title: "原生视频工具箱",
        location: "已从导航隐藏 · /toolbox/video",
        description: "仅控制遗留原生视频工作台直达入口，不影响电商视频生成与爆款复刻。",
        icon: <Video className="size-4" aria-hidden="true" />,
    },
];

/**
 * 电商与营销快捷开关页：仅通过 PATCH /api/admin/settings/features/commerce
 * 提交单字段或电商子集，避免覆写短剧、积分、插件等其他系统开关。
 */
export default function EcommerceFeaturesPage() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const [features, setFeatures] = useState<FeatureAvailability | null>(null);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [pendingKeys, setPendingKeys] = useState<Set<CommerceFeatureKey>>(() => new Set());
    // 串行化切换请求，防止快速连点不同开关时响应乱序覆盖最新状态。
    const queueRef = useRef<Promise<void>>(Promise.resolve());
    const inFlightKeysRef = useRef<Set<CommerceFeatureKey>>(new Set());

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const response = await getAdminFeatureAvailability();
            setFeatures(response.features);
            useUserStore.getState().setFeatures(response.features);
            setLoadError("");
        } catch (cause) {
            setLoadError(cause instanceof Error ? cause.message : "读取电商功能开关失败");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const applyPatch = useCallback(
        (keys: CommerceFeatureKey[], patch: CommerceFeaturePatch, successText: string) => {
            if (keys.some((key) => inFlightKeysRef.current.has(key))) return;
            for (const key of keys) inFlightKeysRef.current.add(key);
            setPendingKeys(new Set(inFlightKeysRef.current));

            const task = queueRef.current
                .catch(() => undefined)
                .then(async () => {
                    try {
                        const updated = await patchCommerceFeatureAvailability(patch);
                        setFeatures(updated);
                        useUserStore.getState().setFeatures(updated);
                        setLoadError("");
                        message.success(successText);
                    } catch (cause) {
                        message.error(cause instanceof Error ? cause.message : "保存功能开关失败");
                    } finally {
                        for (const key of keys) inFlightKeysRef.current.delete(key);
                        setPendingKeys(new Set(inFlightKeysRef.current));
                    }
                });
            queueRef.current = task;
        },
        [message],
    );

    const handleToggle = useCallback(
        (item: CommerceSwitchItem, checked: boolean) => {
            applyPatch([item.key], { [item.key]: checked }, `已${checked ? "开启" : "关闭"}「${item.title}」`);
        },
        [applyPatch],
    );

    const handleBatchCommerce = useCallback(
        (enabled: boolean) => {
            const patch: CommerceFeaturePatch = {};
            for (const key of COMMERCE_SWITCH_KEYS) patch[key] = enabled;
            applyPatch(COMMERCE_SWITCH_KEYS, patch, enabled ? "已开启全部 7 项电商与营销功能" : "已关闭全部 7 项电商与营销功能");
        },
        [applyPatch],
    );

    const busy = pendingKeys.size > 0;
    const enabledCommerceCount = features ? COMMERCE_SWITCH_KEYS.filter((key) => features[key]).length : 0;

    const renderRows = (items: CommerceSwitchItem[]) => (
        <ul className="m-0 list-none divide-y divide-[var(--admin-divider)] p-0">
            {items.map((item) => {
                const checked = features ? Boolean(features[item.key]) : false;
                const itemPending = pendingKeys.has(item.key);
                return (
                    <li key={item.key} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                        <span className="grid size-8 shrink-0 place-items-center rounded-[var(--admin-radius)] bg-[var(--admin-layer-2)] text-[var(--admin-text-secondary)]">{item.icon}</span>
                        <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                                <strong className="text-[13px] font-semibold text-[var(--admin-text-primary)]">{item.title}</strong>
                                <span className="text-[11px] text-[var(--admin-text-muted)]">{item.location}</span>
                                <AdminStatusBadge label={itemPending ? "保存中" : checked ? "已开启" : "已关闭"} tone={itemPending ? "info" : checked ? "success" : "neutral"} />
                            </div>
                            <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--admin-text-muted)]">{item.description}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                            {item.link ? (
                                <Button size="small" type="text" icon={<ArrowUpRight className="size-3.5" />} iconPlacement="end" onClick={() => navigate(item.link!.to)}>
                                    {item.link.label}
                                </Button>
                            ) : null}
                            <AdminSwitch size="sm" checked={checked} disabled={!features || itemPending} aria-label={`${checked ? "关闭" : "开启"} ${item.title}`} onChange={(next) => handleToggle(item, next)} />
                        </div>
                    </li>
                );
            })}
        </ul>
    );

    return (
        <AdminPageFrame
            title="电商功能开关"
            description="局部更新 9 项电商、营销与原生工具箱开关，与「功能开放」共享同一真源且不会覆写其他系统开关。"
            scroll
            actions={
                <div className="flex flex-wrap gap-2">
                    <Button icon={<ArrowUpRight className="size-4" />} iconPlacement="end" onClick={() => navigate("/admin/settings/features")}>
                        全局功能开放
                    </Button>
                    <Button icon={<RefreshCw className="size-4" />} loading={loading} disabled={busy} onClick={() => void load()}>
                        刷新
                    </Button>
                </div>
            }
        >
            <div className="admin-settings-stack max-w-[1080px] pb-8">
                <Callout tone="info" title="原生工具箱已从导航隐藏且与电商能力完全解耦">
                    原生 <code>imageWorkbenchEnabled</code> / <code>videoWorkbenchEnabled</code> 已从侧栏与命令面板隐藏，电商生图、商品视频与爆款复刻均不依赖这两个开关。本页每次切换仅提交单字段或电商子集至{" "}
                    <code>PATCH /api/admin/settings/features/commerce</code>，不会改动短剧、积分、插件等其余系统配置。
                </Callout>

                {loadError ? (
                    <Callout tone="error" title="读取功能开关失败">
                        {loadError}
                    </Callout>
                ) : null}

                <SettingsSectionCard
                    layout="stacked"
                    icon={<ShoppingBag className="size-4" aria-hidden="true" />}
                    title="电商与营销能力"
                    description="控制电商工作台、视频复刻、店铺工作流、剪辑、抖音热点与营销发布的入口可见性和准入。"
                    status={features ? <AdminStatusBadge label={`已开启 ${enabledCommerceCount} / ${COMMERCE_SWITCH_KEYS.length}`} tone={enabledCommerceCount > 0 ? "success" : "neutral"} /> : undefined}
                    footer={
                        <>
                            <span className="text-[12px] text-[var(--admin-text-muted)]">{busy ? "正在按顺序保存开关变更…" : features ? "切换后立即持久化并同步当前会话" : "正在读取…"}</span>
                            <div className="flex flex-wrap gap-2">
                                <Button size="small" disabled={!features || busy || enabledCommerceCount === COMMERCE_SWITCH_KEYS.length} onClick={() => handleBatchCommerce(true)}>
                                    全部开启
                                </Button>
                                <Button size="small" disabled={!features || busy || enabledCommerceCount === 0} onClick={() => handleBatchCommerce(false)}>
                                    全部关闭
                                </Button>
                            </div>
                        </>
                    }
                >
                    {renderRows(COMMERCE_ITEMS)}
                </SettingsSectionCard>

                <SettingsSectionCard
                    layout="stacked"
                    icon={<ImageIcon className="size-4" aria-hidden="true" />}
                    title="原生工具箱（遗留直达入口）"
                    description="默认保持关闭。即使开启或关闭，也不会影响任何电商生图、商品视频或爆款复刻任务。"
                    status={features ? <AdminStatusBadge label="已与电商解耦" tone="info" /> : undefined}
                >
                    {renderRows(NATIVE_TOOLBOX_ITEMS)}
                </SettingsSectionCard>
            </div>
        </AdminPageFrame>
    );
}
