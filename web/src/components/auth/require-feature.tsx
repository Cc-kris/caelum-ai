import { useEffect, useState, type ReactNode } from "react";
import { Button } from "antd";
import { useNavigate } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceErrorState, WorkspaceLoadingState, WorkspaceState } from "@/components/layout/workspace-state";
import { refreshFeatureAvailability } from "@/lib/user-session";
import { useUserStore } from "@/stores/use-user-store";

type FeatureKey =
    | "shortDramaEnabled"
    | "taskCenterEnabled"
    | "creditsEnabled"
    | "teamsEnabled"
    | "frontendModelsEnabled"
    | "pluginCenterEnabled"
    | "imageWorkbenchEnabled"
    | "videoWorkbenchEnabled"
    | "ecommerceEnabled"
    | "ecommerceVideoEnabled"
    | "videoReplicationEnabled"
    | "shopWorkflowsEnabled"
    | "shopClipEnabled"
    | "douyinHotEnabled"
    | "marketingWorkbenchEnabled";

const featureNames: Record<FeatureKey, string> = {
    shortDramaEnabled: "短剧创作",
    taskCenterEnabled: "任务中心",
    creditsEnabled: "积分中心",
    teamsEnabled: "团队空间",
    frontendModelsEnabled: "前台模型",
    pluginCenterEnabled: "插件中心",
    imageWorkbenchEnabled: "生图",
    videoWorkbenchEnabled: "视频",
    ecommerceEnabled: "电商 Agent",
    ecommerceVideoEnabled: "商品视频",
    videoReplicationEnabled: "爆款视频复刻",
    shopWorkflowsEnabled: "电商工作流",
    shopClipEnabled: "电商剪辑",
    douyinHotEnabled: "抖音热点",
    marketingWorkbenchEnabled: "营销工作台",
};

export function RequireAnyFeature({ features: requiredFeatures, fallbackTitle, children }: { features: readonly FeatureKey[]; fallbackTitle?: string; children: ReactNode }) {
    const navigate = useNavigate();
    const user = useUserStore((state) => state.user);
    const features = useUserStore((state) => state.features);
    const featureKey = requiredFeatures.join("|");
    const [checking, setChecking] = useState(() => !requiredFeatures.some((key) => useUserStore.getState().features[key]));
    const [error, setError] = useState("");

    useEffect(() => {
        let cancelled = false;
        setError("");
        refreshFeatureAvailability()
            .catch((reason) => {
                if (!cancelled) setError(reason instanceof Error ? reason.message : "读取功能开放状态失败");
            })
            .finally(() => {
                if (!cancelled) setChecking(false);
            });
        return () => {
            cancelled = true;
        };
    }, [featureKey, user?.id]);

    const detail = fallbackTitle || requiredFeatures.map((key) => featureNames[key]).join(" / ");

    if (checking)
        return (
            <WorkspacePage>
                <WorkspaceLoadingState label="正在确认功能状态" detail={detail} rows={3} />
            </WorkspacePage>
        );
    if (error)
        return (
            <WorkspacePage>
                <WorkspaceErrorState title="无法确认功能状态" description={error} actionLabel="返回创作台" onRetry={() => navigate("/", { replace: true })} />
            </WorkspacePage>
        );
    if (!requiredFeatures.some((key) => features[key])) {
        // 管理员页面返回到管理后台首页，用户页面返回到创作台
        const isAdminFeature = requiredFeatures.length === 1 && requiredFeatures[0] === "frontendModelsEnabled";
        const backPath = isAdminFeature ? "/admin" : "/";
        const backLabel = isAdminFeature ? "返回管理后台" : "返回创作台";
        const secondaryAction = requiredFeatures.length === 1 && requiredFeatures[0] === "shopWorkflowsEnabled" ? <Button onClick={() => navigate("/canvas", { replace: true })}>前往自由画布</Button> : undefined;

        return (
            <WorkspacePage>
                <WorkspaceState
                    kind="forbidden"
                    icon="settings"
                    title={`${detail}暂未开放`}
                    description="当前功能已由平台管理员关闭。"
                    action={
                        <Button type="primary" onClick={() => navigate(backPath, { replace: true })}>
                            {backLabel}
                        </Button>
                    }
                    secondaryAction={secondaryAction}
                />
            </WorkspacePage>
        );
    }
    return children;
}

export function RequireFeature({ feature, children }: { feature: FeatureKey; children: ReactNode }) {
    return (
        <RequireAnyFeature features={[feature]} fallbackTitle={featureNames[feature]}>
            {children}
        </RequireAnyFeature>
    );
}
