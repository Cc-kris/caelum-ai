import type { FeatureAvailability } from "@/stores/use-user-store";

export type CommerceFeatureFlags = Partial<FeatureAvailability> & {
    videoReplicationEnabled?: boolean;
    shopWorkflowsEnabled?: boolean;
    shopClipEnabled?: boolean;
    douyinHotEnabled?: boolean;
    marketingWorkbenchEnabled?: boolean;
};

const COMMERCE_CANVAS_EDITOR_RE = /^\/shop\/canvas\/[^/]+(?:\/|$)/;

export function isCommercePath(pathname: string): boolean {
    return pathname === "/shop" || pathname.startsWith("/shop/") || pathname === "/ecommerce" || pathname === "/marketing" || pathname.startsWith("/marketing/") || pathname === "/toolbox/video" || pathname.startsWith("/toolbox/video/");
}

export function isCommerceCanvasEditorPath(pathname: string): boolean {
    return COMMERCE_CANVAS_EDITOR_RE.test(pathname);
}

export function isCommerceNonCanvasPath(pathname: string): boolean {
    return isCommercePath(pathname) && !isCommerceCanvasEditorPath(pathname);
}

export function modeFromPath(pathname: string): "commerce" | "studio" {
    return isCommercePath(pathname) ? "commerce" : "studio";
}

function hasNonMarketingCommerceFeature(f: CommerceFeatureFlags): boolean {
    return Boolean(f.ecommerceEnabled || f.ecommerceVideoEnabled || f.videoReplicationEnabled || f.shopWorkflowsEnabled || f.shopClipEnabled || f.douyinHotEnabled);
}

export function hasAnyCommerceFeature(f: CommerceFeatureFlags): boolean {
    return hasNonMarketingCommerceFeature(f) || Boolean(f.marketingWorkbenchEnabled);
}

export function hasOnlyMarketingFeature(f: CommerceFeatureFlags): boolean {
    return Boolean(f.marketingWorkbenchEnabled) && !hasNonMarketingCommerceFeature(f);
}
