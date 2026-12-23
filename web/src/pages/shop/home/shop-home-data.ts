import { hasOnlyMarketingFeature, type CommerceFeatureFlags } from "@/lib/commerce-route-scope";

export const DEFAULT_SHOP_BRAND_NAME = "Caelum AI";
export const SHOP_HOME_RECENT_WORKS_LIMIT = 6;

export type ShopQuickActionFeature = "ecommerceEnabled" | "videoReplicationEnabled" | "ecommerceVideoEnabled" | "douyinHotEnabled" | "shopWorkflowsEnabled" | "marketingWorkbenchEnabled";

export type ShopQuickActionIconKey = "image" | "detail" | "batch" | "covers" | "agent" | "video" | "script" | "hot" | "canvas" | "marketing";

export interface ShopQuickAction {
    id: string;
    title: string;
    description: string;
    to: string;
    feature: ShopQuickActionFeature;
    badge?: string;
    cover?: string;
    iconKey: ShopQuickActionIconKey;
}

export const SHOP_QUICK_ACTIONS: readonly ShopQuickAction[] = [
    {
        id: "shop-image",
        title: "电商生图与换装",
        description: "多图融合、模特试穿与场景替换，一键生成高转化商拍图",
        to: "/shop/image",
        feature: "ecommerceEnabled",
        badge: "高频推荐",
        cover: "/shop-covers/outfit.webp",
        iconKey: "image",
    },
    {
        id: "shop-detail",
        title: "商业主图与详情页",
        description: "围绕卖点规划整套主图与长图详情页，统一视觉规范",
        to: "/shop/detail",
        feature: "ecommerceEnabled",
        badge: "成套出图",
        cover: "/shop-covers/detail.webp",
        iconKey: "detail",
    },
    {
        id: "shop-batch",
        title: "批量生图",
        description: "按 SKU 与多场景并行批量出图，大幅缩短上新周期",
        to: "/shop/batch",
        feature: "ecommerceEnabled",
        cover: "/shop-covers/background.webp",
        iconKey: "batch",
    },
    {
        id: "shop-covers",
        title: "封面制作工作室",
        description: "内置商用中文字体与爆款排版版式，快速产出吸睛封面",
        to: "/shop/covers",
        feature: "ecommerceEnabled",
        cover: "/shop-covers/chat.webp",
        iconKey: "covers",
    },
    {
        id: "ecommerce-agent",
        title: "电商 Agent 中枢",
        description: "对话式拆解商品卖点、规划视觉方案并联动生成交付物",
        to: "/ecommerce",
        feature: "ecommerceEnabled",
        badge: "AI 规划",
        cover: "/shop-covers/repaint.webp",
        iconKey: "agent",
    },
    {
        id: "shop-video",
        title: "爆款视频 1:1 复刻",
        description: "保留参考镜头节奏与运镜，替换自有商品与出镜形象",
        to: "/shop/video",
        feature: "videoReplicationEnabled",
        badge: "爆款同款",
        cover: "/shop-covers/fashion.webp",
        iconKey: "video",
    },
    {
        id: "shop-script",
        title: "电商带货剧本",
        description: "从商品图提炼卖点钩子，生成分镜脚本与带货成片",
        to: "/shop/script",
        feature: "ecommerceVideoEnabled",
        cover: "/shop-covers/drink.webp",
        iconKey: "script",
    },
    {
        id: "shop-hot",
        title: "抖音爆款中心",
        description: "追踪行业热榜结构与高赞脚本，直接发起同款创作",
        to: "/shop/hot",
        feature: "douyinHotEnabled",
        cover: "/shop-covers/watch.webp",
        iconKey: "hot",
    },
    {
        id: "shop-canvas",
        title: "电商画布",
        description: "可视化串联抠图、重绘、高清放大与多版本比对工作流",
        to: "/shop/canvas",
        feature: "shopWorkflowsEnabled",
        cover: "/shop-covers/upscale.webp",
        iconKey: "canvas",
    },
    {
        id: "marketing",
        title: "多平台营销发布",
        description: "汇总图文与视频成品，排期并一键分发至各大内容平台",
        to: "/marketing",
        feature: "marketingWorkbenchEnabled",
        cover: "/shop-covers/cutout.webp",
        iconKey: "marketing",
    },
];

export type SampleCategory = "all" | "main-image" | "detail-page" | "model-tryon" | "retouch";

export const SAMPLE_CATEGORIES: ReadonlyArray<{ key: SampleCategory; label: string }> = [
    { key: "all", label: "全部样片" },
    { key: "main-image", label: "商拍主图" },
    { key: "detail-page", label: "详情排版" },
    { key: "model-tryon", label: "模特试穿" },
    { key: "retouch", label: "精修工具" },
];

export interface ShowcaseSampleItem {
    id: string;
    preset: string;
    title: string;
    category: Exclude<SampleCategory, "all">;
    categoryLabel: string;
    targetPath: "/shop/image" | "/shop/detail";
    imageUrl: string;
    aspectRatio: string;
    resolution: string;
    prompt: string;
    tags: string[];
}

export const SHOWCASE_SAMPLES: readonly ShowcaseSampleItem[] = [
    {
        id: "white-diffuser",
        preset: "white-diffuser",
        title: "香薰扩香瓶纯白棚拍",
        category: "main-image",
        categoryLabel: "商拍主图",
        targetPath: "/shop/image",
        imageUrl: "/commerce-workflows/images/perfume-white.webp",
        aspectRatio: "1:1",
        resolution: "2048×2048",
        prompt: "商业级纯白无缝背景静物棚拍，柔光箱两侧勾勒玻璃瓶身通透边缘，保留真实自然倒影与清晰材质纹理。",
        tags: ["白底主图", "棚拍柔光"],
    },
    {
        id: "studio-chat",
        preset: "studio-chat",
        title: "多图融合质感主图",
        category: "main-image",
        categoryLabel: "商拍主图",
        targetPath: "/shop/image",
        imageUrl: "/shop-covers/chat.webp",
        aspectRatio: "3:4",
        resolution: "1536×2048",
        prompt: "高端商业主图构图，主体居中突出，背景采用柔和石材纹理与定向侧逆光，呈现立体层次与品牌高级感。",
        tags: ["对话生图", "高质感"],
    },
    {
        id: "luxury-detail",
        preset: "luxury-detail",
        title: "旗舰款详情页首屏",
        category: "detail-page",
        categoryLabel: "详情排版",
        targetPath: "/shop/detail",
        imageUrl: "/shop-covers/detail.webp",
        aspectRatio: "3:4",
        resolution: "1536×2048",
        prompt: "电商详情页视觉方案：首屏主视觉聚焦核心卖点，预留清晰标题安全区与参数对比排版空间。",
        tags: ["详情页", "卖点排版"],
    },
    {
        id: "drink-poster",
        preset: "drink-poster",
        title: "饮品清爽光影海报",
        category: "detail-page",
        categoryLabel: "详情排版",
        targetPath: "/shop/detail",
        imageUrl: "/shop-covers/drink.webp",
        aspectRatio: "3:4",
        resolution: "1536×2048",
        prompt: "冰饮商业海报，水珠凝结与清澈折射高光，明亮通透色彩氛围，搭配简洁爽感视觉留白。",
        tags: ["食品饮品", "氛围海报"],
    },
    {
        id: "model-outfit",
        preset: "model-outfit",
        title: "服装一键上身试穿",
        category: "model-tryon",
        categoryLabel: "模特试穿",
        targetPath: "/shop/image",
        imageUrl: "/shop-covers/outfit.webp",
        aspectRatio: "3:4",
        resolution: "1536×2048",
        prompt: "自然光时尚商拍，保持服装面料垂感、走线与版型细节一致，人物姿态松弛自然。",
        tags: ["AI 换装", "面料保真"],
    },
    {
        id: "model-cn-woman",
        preset: "model-cn-woman",
        title: "都市女装棚拍展示",
        category: "model-tryon",
        categoryLabel: "模特试穿",
        targetPath: "/shop/image",
        imageUrl: "/commerce-workflows/images/apparel-editorial.webp",
        aspectRatio: "3:4",
        resolution: "1536×2048",
        prompt: "干净柔和的商业棚拍背景，自然肤质与清晰眼神光，突出日常通勤女装廓形与穿搭层次。",
        tags: ["预设模特", "通勤穿搭"],
    },
    {
        id: "watch-macro",
        preset: "watch-macro",
        title: "腕表微距金属精修",
        category: "retouch",
        categoryLabel: "精修工具",
        targetPath: "/shop/image",
        imageUrl: "/shop-covers/watch.webp",
        aspectRatio: "1:1",
        resolution: "2048×2048",
        prompt: "奢品微距摄影风格，强化金属拉丝与表盘折射细节，去除杂光反光，营造沉稳暗调质感。",
        tags: ["微距精修", "材质增强"],
    },
    {
        id: "scene-background",
        preset: "scene-background",
        title: "一键场景光影替换",
        category: "retouch",
        categoryLabel: "精修工具",
        targetPath: "/shop/image",
        imageUrl: "/shop-covers/background.webp",
        aspectRatio: "1:1",
        resolution: "2048×2048",
        prompt: "锁定商品本体与原有透视，智能融合全新商业陈列场景与环境光影，边缘过渡自然无抠图痕迹。",
        tags: ["场景替换", "光影融合"],
    },
    {
        id: "inpaint-retouch",
        preset: "inpaint-retouch",
        title: "局部涂抹重绘优化",
        category: "retouch",
        categoryLabel: "精修工具",
        targetPath: "/shop/image",
        imageUrl: "/shop-covers/inpaint.webp",
        aspectRatio: "1:1",
        resolution: "2048×2048",
        prompt: "针对选中区域进行语义重绘，补齐陈列道具并优化光斑细节，保持周边画面色彩与构图一致。",
        tags: ["局部重绘", "高效改图"],
    },
    {
        id: "upscale-hd",
        preset: "upscale-hd",
        title: "高清放大与透明抠图",
        category: "retouch",
        categoryLabel: "精修工具",
        targetPath: "/shop/image",
        imageUrl: "/shop-covers/upscale.webp",
        aspectRatio: "1:1",
        resolution: "4096×4096",
        prompt: "电商印刷级超清放大，锐化织物纹理与产品边缘，配合精细主体抠图直出透明 PNG。",
        tags: ["超清放大", "透明抠图"],
    },
];

export type VideoTheaterCategory = "all" | "drama-commerce" | "pain-solve" | "talking-sell" | "brand-tvc";

export const VIDEO_THEATER_CATEGORIES: ReadonlyArray<{ key: VideoTheaterCategory; label: string }> = [
    { key: "all", label: "全部剧场" },
    { key: "drama-commerce", label: "短剧带货" },
    { key: "pain-solve", label: "痛点解决" },
    { key: "talking-sell", label: "口播测评" },
    { key: "brand-tvc", label: "品牌大片" },
];

export interface VideoTheaterItem {
    id: string;
    preset: string;
    title: string;
    category: Exclude<VideoTheaterCategory, "all">;
    categoryLabel: string;
    durationText: string;
    aspectRatio: string;
    badge: string;
    posterUrl: string;
    hookLine: string;
    description: string;
    scriptPrompt: string;
    preferredTarget: "script" | "video";
}

export const VIDEO_THEATER_ITEMS: readonly VideoTheaterItem[] = [
    {
        id: "fashion-lookbook-hook",
        preset: "fashion-lookbook-hook",
        title: "早春穿搭反差换装短剧",
        category: "drama-commerce",
        categoryLabel: "短剧带货",
        durationText: "00:42",
        aspectRatio: "9:16",
        badge: "完播飙升",
        posterUrl: "/shop-covers/fashion.webp",
        hookLine: "前 3 秒用「出门焦虑」制造冲突，卡点切换三套廓形穿搭。",
        description: "节奏紧凑的短剧式换装结构，适合服饰、包袋与鞋履新品冷启动投流。",
        scriptPrompt: "开场 3 秒展现衣柜前犹豫场景，中景卡点切镜展示新品上身垂感与行走摆动，结尾自然给出穿搭结论与转化引导。",
        preferredTarget: "script",
    },
    {
        id: "drink-cool-solve",
        preset: "drink-cool-solve",
        title: "夏日饮品冰爽特写拆解",
        category: "pain-solve",
        categoryLabel: "痛点解决",
        durationText: "00:35",
        aspectRatio: "9:16",
        badge: "高互动率",
        posterUrl: "/shop-covers/drink.webp",
        hookLine: "微距开罐气泡声效抓耳，直击午后犯困与解腻痛点。",
        description: "结合感官特写与真实饮用场景，30 秒内完成卖点可视化与下单推动。",
        scriptPrompt: "高速微距拍摄水珠滑落与冰块碰撞画面，切换明亮桌面冲泡/倒杯镜头，配简洁字幕强化配料与低糖卖点。",
        preferredTarget: "video",
    },
    {
        id: "watch-macro-tvc",
        preset: "watch-macro-tvc",
        title: "暗调腕表光影品牌 TVC",
        category: "brand-tvc",
        categoryLabel: "品牌大片",
        durationText: "00:50",
        aspectRatio: "16:9",
        badge: "质感标杆",
        posterUrl: "/shop-covers/watch.webp",
        hookLine: "低照度流光扫过表盘金属边缘，建立旗舰级品质认知。",
        description: "适合客单价较高的 3C、珠宝、腕表与家居电器品牌形象展示。",
        scriptPrompt: "低角度慢推镜头展现金属拉丝与表镜折射光泽，节奏随低沉鼓点逐步加速，最后定格品牌主视觉与礼盒场景。",
        preferredTarget: "video",
    },
    {
        id: "detail-selling-review",
        preset: "detail-selling-review",
        title: "爆品卖点口播实测对比",
        category: "talking-sell",
        categoryLabel: "口播测评",
        durationText: "01:08",
        aspectRatio: "9:16",
        badge: "强转化",
        posterUrl: "/shop-covers/detail.webp",
        hookLine: "直抛常见踩坑问题，用前后对比画面和参数卡片快速建立信任。",
        description: "口播脚本搭配可视化信息条，适合日百、个护与美妆核心单品长期投放。",
        scriptPrompt: "前 5 秒直陈消费者高频疑问，中段插入两项清晰对比画面与关键数据标注，尾段总结适用人群并引导点击详情。",
        preferredTarget: "script",
    },
];

export interface OnboardingStep {
    step: string;
    title: string;
    description: string;
    ctaLabel: string;
    to: string;
    feature?: ShopQuickActionFeature;
}

export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
    {
        step: "01",
        title: "上传商品素材",
        description: "准备清晰的商品白底图或实拍图，支持一键抠图与参考图管理。",
        ctaLabel: "进入电商生图",
        to: "/shop/image",
        feature: "ecommerceEnabled",
    },
    {
        step: "02",
        title: "挑选场景或样片模板",
        description: "点击上方展厅「做同款」，自动带入构图参数生成主图或详情页。",
        ctaLabel: "规划商业详情页",
        to: "/shop/detail",
        feature: "ecommerceEnabled",
    },
    {
        step: "03",
        title: "成套导出与多平台分发",
        description: "在作品库沉淀资产，并可一键流转至视频复刻或营销发布工作台。",
        ctaLabel: "打开作品库",
        to: "/shop/works",
    },
];

export interface ShopWorkSummary {
    id: string;
    title: string;
    workType: string;
    thumbnailUrl?: string;
    status?: string;
    updatedAt?: string;
    href?: string;
}

/** 仅允许营销工作台时自动重定向至 /marketing。 */
export function shouldRedirectShopToMarketing(features: CommerceFeatureFlags): boolean {
    return hasOnlyMarketingFeature(features);
}

/** 严格按管理员下发的功能开关过滤快捷入口。 */
export function filterQuickActions(features: CommerceFeatureFlags, actions: readonly ShopQuickAction[] = SHOP_QUICK_ACTIONS): ShopQuickAction[] {
    return actions.filter((action) => Boolean(features[action.feature]));
}

/** 根据功能开关过滤新手引导中的可选动作链接。 */
export function filterOnboardingSteps(features: CommerceFeatureFlags, steps: readonly OnboardingStep[] = ONBOARDING_STEPS): OnboardingStep[] {
    return steps.map((step) => {
        if (!step.feature || features[step.feature]) return step;
        return { ...step, ctaLabel: "查看作品库", to: "/shop/works" };
    });
}

/** 生成带 preset Query 参数的「做同款」目标地址。 */
export function buildSamplePresetUrl(item: Pick<ShowcaseSampleItem, "targetPath" | "preset">): string {
    const params = new URLSearchParams({ preset: item.preset });
    return `${item.targetPath}?${params.toString()}`;
}

/** 为爆款视频剧场的「拍同款」按钮选择可用路由；均关闭时返回 null。 */
export function resolveVideoActionTarget(item: Pick<VideoTheaterItem, "preset" | "preferredTarget">, features: CommerceFeatureFlags): { to: string; label: string } | null {
    const params = new URLSearchParams({ preset: item.preset });
    const candidates: Array<{ enabled: boolean; to: string; label: string }> =
        item.preferredTarget === "video"
            ? [
                  { enabled: Boolean(features.videoReplicationEnabled), to: `/shop/video?${params.toString()}`, label: "复刻同款视频" },
                  { enabled: Boolean(features.ecommerceVideoEnabled), to: `/shop/script?${params.toString()}`, label: "用同款剧本开拍" },
              ]
            : [
                  { enabled: Boolean(features.ecommerceVideoEnabled), to: `/shop/script?${params.toString()}`, label: "用同款剧本开拍" },
                  { enabled: Boolean(features.videoReplicationEnabled), to: `/shop/video?${params.toString()}`, label: "复刻同款视频" },
              ];
    const match = candidates.find((candidate) => candidate.enabled);
    return match ? { to: match.to, label: match.label } : null;
}

/** 读取后台配置的品牌名；未配置或空白时统一回退为 Caelum AI。 */
export function resolveShopBrandName(brandName?: string | null): string {
    const trimmed = typeof brandName === "string" ? brandName.trim() : "";
    return trimmed || DEFAULT_SHOP_BRAND_NAME;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function pickString(record: Record<string, unknown>, keys: readonly string[]): string {
    for (const key of keys) {
        const value = record[key];
        if (typeof value === "string" && value.trim()) {
            return value.trim();
        }
    }
    return "";
}

function safeRelativeOrHttpUrl(value: string): string | undefined {
    if (!value) return undefined;
    if (value.startsWith("/") && !value.startsWith("//")) return value;
    try {
        const parsed = new URL(value);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            return parsed.toString();
        }
    } catch {
        return undefined;
    }
    return undefined;
}

function normalizeWorkTypeLabel(rawType: string): string {
    switch (rawType.toLowerCase()) {
        case "image":
        case "tryon":
        case "ecommerce_image":
            return "商拍图片";
        case "detail":
        case "detail_page":
            return "详情页";
        case "batch":
            return "批量生图";
        case "cover":
        case "covers":
            return "封面作品";
        case "video":
        case "replication":
            return "复刻视频";
        case "script":
        case "drama":
            return "带货剧本";
        case "canvas":
        case "workflow":
            return "电商画布";
        default:
            return rawType || "电商作品";
    }
}

/**
 * 兼容 CE-044 尚未合入前的列表响应形态：支持数组或 { items / works / list } 对象包装，
 * 并强制截断为最多 limit 条（默认 6 条）。
 */
export function normalizeRecentShopWorksResponse(payload: unknown, limit = SHOP_HOME_RECENT_WORKS_LIMIT): ShopWorkSummary[] {
    let rawList: unknown[] = [];
    if (Array.isArray(payload)) {
        rawList = payload;
    } else {
        const record = asRecord(payload);
        if (record) {
            if (Array.isArray(record.items)) rawList = record.items;
            else if (Array.isArray(record.works)) rawList = record.works;
            else if (Array.isArray(record.list)) rawList = record.list;
        }
    }

    const normalized: ShopWorkSummary[] = [];
    for (const entry of rawList) {
        if (normalized.length >= limit) break;
        const record = asRecord(entry);
        if (!record) continue;
        const id = pickString(record, ["id", "workId", "projectId"]);
        if (!id) continue;
        const title = pickString(record, ["title", "name", "projectName"]) || "未命名电商项目";
        const workType = normalizeWorkTypeLabel(pickString(record, ["workType", "type", "kind", "module"]));
        const thumbnailUrl = safeRelativeOrHttpUrl(pickString(record, ["thumbnailUrl", "coverUrl", "previewUrl", "posterUrl"]));
        const status = pickString(record, ["status", "state"]) || undefined;
        const updatedAt = pickString(record, ["updatedAt", "createdAt"]) || undefined;
        const rawHref = pickString(record, ["href", "route", "path"]);
        const href = rawHref.startsWith("/") && !rawHref.startsWith("//") ? rawHref : `/shop/works?highlight=${encodeURIComponent(id)}`;
        normalized.push({ id, title, workType, thumbnailUrl, status, updatedAt, href });
    }
    return normalized;
}
