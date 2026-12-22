import { Popover } from "antd";
import { Bot, ChevronRight, Image as ImageIcon, LayoutGrid, PanelLeftClose, PanelLeftOpen, Video, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "react-router";

import { useMediaQuery } from "@/hooks/use-media-query";
import { hasAnyCommerceFeature, type CommerceFeatureFlags } from "@/lib/commerce-route-scope";
import { cn } from "@/lib/utils";
import { useUserStore } from "@/stores/use-user-store";

import "./commerce-sidebar-nav.css";

export const COMMERCE_SIDEBAR_COLLAPSED_KEY = "caelum:commerce-sidebar-collapsed";
export const COMMERCE_NAV_GROUPS_KEY = "caelum:commerce-nav-groups";

export type CommerceNavGroupKey = "agent" | "image" | "video" | "tools";

export const COMMERCE_NAV_GROUP_KEYS: readonly CommerceNavGroupKey[] = ["agent", "image", "video", "tools"];

export interface CommerceNavChild {
    id: string;
    labelKey: string;
    defaultLabel: string;
    path: string;
    feature: keyof CommerceFeatureFlags | "anyCommerce";
}

export interface CommerceNavGroup {
    key: CommerceNavGroupKey;
    labelKey: string;
    defaultLabel: string;
    icon: ComponentType<{ className?: string }>;
    children: CommerceNavChild[];
}

export interface CommerceSidebarNavProps {
    className?: string;
    features?: CommerceFeatureFlags;
    mobileOpen?: boolean;
    onMobileOpenChange?: (open: boolean) => void;
    onNavigate?: (path: string) => void;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;
type ShopPagePreloader = (path: string) => void | Promise<unknown>;

const WIDE_MEDIA_QUERY = "(min-width: 1280px)";
const MOBILE_MEDIA_QUERY = "(max-width: 1023px)";
const VALID_GROUP_KEY_SET = new Set<CommerceNavGroupKey>(COMMERCE_NAV_GROUP_KEYS);

export const COMMERCE_NAV_GROUPS: readonly CommerceNavGroup[] = [
    {
        key: "agent",
        labelKey: "nav.commerce.group.agent",
        defaultLabel: "电商 Agent",
        icon: Bot,
        children: [
            { id: "shop-home", labelKey: "nav.commerce.home", defaultLabel: "电商工作台首页", path: "/shop", feature: "anyCommerce" },
            { id: "ecommerce-agent", labelKey: "nav.commerce.agentHub", defaultLabel: "电商 Agent 对话中枢", path: "/ecommerce", feature: "ecommerceEnabled" },
        ],
    },
    {
        key: "image",
        labelKey: "nav.commerce.group.image",
        defaultLabel: "图片生成",
        icon: ImageIcon,
        children: [
            { id: "shop-image", labelKey: "nav.commerce.image", defaultLabel: "电商生图与精细换装", path: "/shop/image", feature: "ecommerceEnabled" },
            { id: "shop-detail", labelKey: "nav.commerce.detail", defaultLabel: "商业主图与详情页", path: "/shop/detail", feature: "ecommerceEnabled" },
            { id: "shop-batch", labelKey: "nav.commerce.batch", defaultLabel: "批量生图", path: "/shop/batch", feature: "ecommerceEnabled" },
            { id: "shop-covers", labelKey: "nav.commerce.covers", defaultLabel: "封面制作工作室", path: "/shop/covers", feature: "ecommerceEnabled" },
        ],
    },
    {
        key: "video",
        labelKey: "nav.commerce.group.video",
        defaultLabel: "视频生成",
        icon: Video,
        children: [
            { id: "shop-video", labelKey: "nav.commerce.video", defaultLabel: "爆款视频 1:1 换品复刻", path: "/shop/video", feature: "videoReplicationEnabled" },
            { id: "shop-script", labelKey: "nav.commerce.script", defaultLabel: "电商带货剧本", path: "/shop/script", feature: "ecommerceVideoEnabled" },
            { id: "shop-hot", labelKey: "nav.commerce.hot", defaultLabel: "抖音爆款视频中心", path: "/shop/hot", feature: "douyinHotEnabled" },
        ],
    },
    {
        key: "tools",
        labelKey: "nav.commerce.group.tools",
        defaultLabel: "画布与营销工具",
        icon: LayoutGrid,
        children: [
            { id: "shop-canvas", labelKey: "nav.commerce.canvas", defaultLabel: "电商画布", path: "/shop/canvas", feature: "shopWorkflowsEnabled" },
            { id: "shop-works", labelKey: "nav.commerce.works", defaultLabel: "电商作品库 & 抖音直发包装", path: "/shop/works", feature: "anyCommerce" },
            { id: "marketing", labelKey: "nav.commerce.marketing", defaultLabel: "多平台营销发布工作台", path: "/marketing", feature: "marketingWorkbenchEnabled" },
        ],
    },
];

let registeredShopPagePreloader: ShopPagePreloader | null = null;

/** Registers route preloading for commerce pages (hooked by lazy router setup in CE-008). */
export function registerShopPagePreloader(preloader: ShopPagePreloader | null): void {
    registeredShopPagePreloader = preloader;
}

export function preloadShopPage(path: string): void {
    if (!registeredShopPagePreloader) return;
    try {
        void Promise.resolve(registeredShopPagePreloader(path)).catch(() => undefined);
    } catch {
        // Preloading is strictly best-effort and must never interrupt navigation.
    }
}

function resolveStorage(storage?: StorageLike): StorageLike | undefined {
    if (storage) return storage;
    if (typeof window === "undefined") return undefined;
    try {
        return window.localStorage;
    } catch {
        return undefined;
    }
}

function normalizePathname(pathname: string): string {
    const base = pathname.split(/[?#]/, 1)[0] || "/";
    if (base.length > 1 && base.endsWith("/")) {
        return base.replace(/\/+$/, "");
    }
    return base;
}

function fallbackExpandedGroups(activeGroup?: CommerceNavGroupKey | null): CommerceNavGroupKey[] {
    const keys: CommerceNavGroupKey[] = [];
    if (activeGroup && VALID_GROUP_KEY_SET.has(activeGroup)) {
        keys.push(activeGroup);
    }
    if (!keys.includes("agent")) {
        keys.push("agent");
    }
    return keys;
}

export function isCommerceNavChildEnabled(child: CommerceNavChild, features: CommerceFeatureFlags): boolean {
    if (child.feature === "anyCommerce") {
        return hasAnyCommerceFeature(features);
    }
    return Boolean(features[child.feature]);
}

export function filterCommerceNavGroups(features: CommerceFeatureFlags, groups: readonly CommerceNavGroup[] = COMMERCE_NAV_GROUPS): CommerceNavGroup[] {
    return groups.map((group) => ({ ...group, children: group.children.filter((child) => isCommerceNavChildEnabled(child, features)) })).filter((group) => group.children.length > 0);
}

export function matchCommerceNavPath(pathname: string, childPath: string): boolean {
    const current = normalizePathname(pathname);
    const target = normalizePathname(childPath);
    if (current === target) return true;
    // /marketing/:tab routes stay highlighted under the /marketing parent entry.
    if (target === "/marketing" && current.startsWith("/marketing/")) {
        return true;
    }
    return false;
}

export function findActiveCommerceNav(pathname: string, groups: readonly CommerceNavGroup[] = COMMERCE_NAV_GROUPS): { groupKey: CommerceNavGroupKey; child: CommerceNavChild } | null {
    for (const group of groups) {
        for (const child of group.children) {
            if (matchCommerceNavPath(pathname, child.path)) {
                return { groupKey: group.key, child };
            }
        }
    }
    return null;
}

export function readCommerceSidebarCollapsed(storage?: StorageLike): boolean {
    try {
        return resolveStorage(storage)?.getItem(COMMERCE_SIDEBAR_COLLAPSED_KEY) === "1";
    } catch {
        return false;
    }
}

export function writeCommerceSidebarCollapsed(collapsed: boolean, storage?: StorageLike): void {
    try {
        resolveStorage(storage)?.setItem(COMMERCE_SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {
        // Ignore storage write errors (private mode / quota) so sidebar interaction never breaks.
    }
}

export function readCommerceNavExpandedGroups(activeGroup?: CommerceNavGroupKey | null, storage?: StorageLike): CommerceNavGroupKey[] {
    try {
        const raw = resolveStorage(storage)?.getItem(COMMERCE_NAV_GROUPS_KEY);
        if (!raw) return fallbackExpandedGroups(activeGroup);
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return fallbackExpandedGroups(activeGroup);
        const valid: CommerceNavGroupKey[] = [];
        for (const item of parsed) {
            if (typeof item === "string" && VALID_GROUP_KEY_SET.has(item as CommerceNavGroupKey) && !valid.includes(item as CommerceNavGroupKey)) {
                valid.push(item as CommerceNavGroupKey);
            }
        }
        return valid;
    } catch {
        return fallbackExpandedGroups(activeGroup);
    }
}

export function writeCommerceNavExpandedGroups(groups: readonly CommerceNavGroupKey[], storage?: StorageLike): void {
    try {
        const unique: CommerceNavGroupKey[] = [];
        for (const key of groups) {
            if (VALID_GROUP_KEY_SET.has(key) && !unique.includes(key)) {
                unique.push(key);
            }
        }
        resolveStorage(storage)?.setItem(COMMERCE_NAV_GROUPS_KEY, JSON.stringify(unique));
    } catch {
        // Ignore storage write errors so group expand/collapse keeps working in memory.
    }
}

export function CommerceSidebarNav({ className, features: featuresOverride, mobileOpen: mobileOpenProp, onMobileOpenChange, onNavigate }: CommerceSidebarNavProps) {
    const { pathname } = useLocation();
    const { t } = useTranslation();
    const storeFeatures = useUserStore((state) => state.features);
    const features = featuresOverride ?? storeFeatures;

    const isWide = useMediaQuery(WIDE_MEDIA_QUERY);
    const isMobile = useMediaQuery(MOBILE_MEDIA_QUERY);

    const [wideCollapsed, setWideCollapsed] = useState<boolean>(() => readCommerceSidebarCollapsed());
    // Narrow desktop (1024~1279px) defaults to collapsed 56px rail and keeps toggles strictly in memory.
    const [narrowExpanded, setNarrowExpanded] = useState<boolean>(false);
    const [internalMobileOpen, setInternalMobileOpen] = useState<boolean>(false);

    const isMobileControlled = mobileOpenProp !== undefined;
    const isMobileDrawerOpen = isMobileControlled ? mobileOpenProp : internalMobileOpen;

    const setMobileDrawerOpen = useCallback(
        (open: boolean) => {
            if (!isMobileControlled) {
                setInternalMobileOpen(open);
            }
            onMobileOpenChange?.(open);
        },
        [isMobileControlled, onMobileOpenChange],
    );

    const visibleGroups = useMemo(() => filterCommerceNavGroups(features), [features]);
    const activeMatch = useMemo(() => findActiveCommerceNav(pathname, visibleGroups), [pathname, visibleGroups]);
    const activeGroupKey = activeMatch?.groupKey ?? null;

    const [expandedGroups, setExpandedGroups] = useState<CommerceNavGroupKey[]>(() => readCommerceNavExpandedGroups(findActiveCommerceNav(pathname)?.groupKey ?? null));

    useEffect(() => {
        if (!activeGroupKey) return;
        setExpandedGroups((prev) => {
            if (prev.includes(activeGroupKey)) return prev;
            const next = [...prev, activeGroupKey];
            writeCommerceNavExpandedGroups(next);
            return next;
        });
    }, [activeGroupKey]);

    useEffect(() => {
        if (!isMobile || !isMobileDrawerOpen) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                setMobileDrawerOpen(false);
            }
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [isMobile, isMobileDrawerOpen, setMobileDrawerOpen]);

    if (isMobile && !isMobileDrawerOpen) {
        return null;
    }

    const isCollapsed = isMobile ? false : isWide ? wideCollapsed : !narrowExpanded;

    const handleToggleCollapse = () => {
        if (isMobile) {
            setMobileDrawerOpen(false);
            return;
        }
        if (isWide) {
            setWideCollapsed((prev) => {
                const next = !prev;
                writeCommerceSidebarCollapsed(next);
                return next;
            });
            return;
        }
        // Intentionally never writes localStorage["caelum:commerce-sidebar-collapsed"] on narrow screens.
        setNarrowExpanded((prev) => !prev);
    };

    const handleToggleGroup = (groupKey: CommerceNavGroupKey) => {
        setExpandedGroups((prev) => {
            const next = prev.includes(groupKey) ? prev.filter((item) => item !== groupKey) : [...prev, groupKey];
            writeCommerceNavExpandedGroups(next);
            return next;
        });
    };

    const handleChildClick = (path: string) => {
        if (isMobile) {
            setMobileDrawerOpen(false);
        }
        onNavigate?.(path);
    };

    const renderChildLink = (child: CommerceNavChild, inPopover = false) => {
        const isActive = matchCommerceNavPath(pathname, child.path);
        const label = t(child.labelKey, { defaultValue: child.defaultLabel });
        return (
            <Link
                key={child.id}
                to={child.path}
                aria-current={isActive ? "page" : undefined}
                data-commerce-nav-id={child.id}
                data-commerce-nav-path={child.path}
                data-commerce-nav-popover-item={inPopover ? "true" : undefined}
                className={cn("commerce-sidebar-link", isActive && "is-active")}
                onClick={() => handleChildClick(child.path)}
                onPointerEnter={() => preloadShopPage(child.path)}
                onFocus={() => preloadShopPage(child.path)}
            >
                <span className="commerce-sidebar-link-label">{label}</span>
            </Link>
        );
    };

    const toggleLabel = isMobile ? t("nav.commerce.closeSidebar", { defaultValue: "关闭导航菜单" }) : isCollapsed ? t("shell.expandSidebarMenu", { defaultValue: "展开侧栏" }) : t("shell.collapseSidebar", { defaultValue: "收起侧栏" });

    const navLabel = t("nav.commerce.ariaLabel", { defaultValue: "电商频道导航" });

    const aside = (
        <aside
            className={cn("commerce-sidebar-nav", isCollapsed && "is-collapsed", isMobile && "is-mobile is-mobile-open", className)}
            data-commerce-sidebar-mode={isMobile ? "mobile" : isWide ? "wide" : "narrow"}
            data-commerce-sidebar-collapsed={isCollapsed ? "true" : "false"}
            aria-label={navLabel}
        >
            <div className="commerce-sidebar-header">
                {!isCollapsed ? <span className="commerce-sidebar-heading">{t("nav.commerce.heading", { defaultValue: "电商工作台" })}</span> : null}
                <button type="button" className="commerce-sidebar-toggle" data-commerce-sidebar-toggle="" aria-label={toggleLabel} title={toggleLabel} onClick={handleToggleCollapse}>
                    {isMobile ? <X className="commerce-sidebar-icon" aria-hidden /> : isCollapsed ? <PanelLeftOpen className="commerce-sidebar-icon" aria-hidden /> : <PanelLeftClose className="commerce-sidebar-icon" aria-hidden />}
                </button>
            </div>

            <nav className="commerce-sidebar-scroll" aria-label={navLabel}>
                {visibleGroups.map((group) => {
                    const Icon = group.icon;
                    const groupLabel = t(group.labelKey, { defaultValue: group.defaultLabel });
                    const isGroupActive = activeGroupKey === group.key;
                    const isExpanded = expandedGroups.includes(group.key);
                    const panelId = `commerce-sidebar-group-${group.key}`;

                    if (isCollapsed) {
                        const popoverContent = (
                            <div className="commerce-sidebar-popover-panel" role="menu" aria-label={groupLabel}>
                                <div className="commerce-sidebar-popover-title">{groupLabel}</div>
                                <div className="commerce-sidebar-popover-list">{group.children.map((child) => renderChildLink(child, true))}</div>
                            </div>
                        );
                        return (
                            <div key={group.key} className="commerce-sidebar-group" data-commerce-nav-group={group.key}>
                                <Popover placement="rightTop" trigger={["hover", "click"]} arrow={false} rootClassName="commerce-sidebar-popover" content={popoverContent}>
                                    <button type="button" className={cn("commerce-sidebar-rail-btn", isGroupActive && "is-active")} aria-label={groupLabel} title={groupLabel} data-commerce-nav-rail-btn={group.key}>
                                        <Icon className="commerce-sidebar-icon" aria-hidden />
                                    </button>
                                </Popover>
                            </div>
                        );
                    }

                    return (
                        <section key={group.key} className="commerce-sidebar-group" data-commerce-nav-group={group.key}>
                            <button
                                type="button"
                                className={cn("commerce-sidebar-group-toggle", isGroupActive && "is-active")}
                                aria-expanded={isExpanded}
                                aria-controls={panelId}
                                data-commerce-nav-group-toggle={group.key}
                                onClick={() => handleToggleGroup(group.key)}
                            >
                                <span className="commerce-sidebar-group-main">
                                    <Icon className="commerce-sidebar-icon" aria-hidden />
                                    <span className="commerce-sidebar-group-label">{groupLabel}</span>
                                </span>
                                <ChevronRight className={cn("commerce-sidebar-chevron", isExpanded && "is-open")} aria-hidden />
                            </button>
                            <div id={panelId} className={cn("commerce-sidebar-children", isExpanded && "is-open")}>
                                <div className="commerce-sidebar-children-inner">{group.children.map((child) => renderChildLink(child, false))}</div>
                            </div>
                        </section>
                    );
                })}
            </nav>
        </aside>
    );

    if (isMobile) {
        return (
            <>
                <div className="commerce-sidebar-backdrop" data-commerce-sidebar-backdrop="" aria-hidden="true" onClick={() => setMobileDrawerOpen(false)} />
                {aside}
            </>
        );
    }

    return aside;
}
