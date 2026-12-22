const PAGE_TITLE_KEYS: Record<string, string> = {
    create: "nav.pageTitles.home",
    projects: "nav.pageTitles.projects",
    canvas: "nav.pageTitles.canvas",
    tasks: "nav.pageTitles.tasks",
    assets: "nav.pageTitles.assets",
    skills: "nav.pageTitles.skills",
    plugins: "nav.pageTitles.plugins",
    settings: "nav.pageTitles.settings",
    ecommerce: "nav.sidebar.ecommerce",
    marketing: "nav.pageTitles.marketing",
    referral: "shell.account.referral",
};
const TOOLBOX_TITLE_KEYS: Record<string, string> = {
    image: "nav.pageTitles.toolboxImage",
    video: "nav.pageTitles.toolboxVideo",
};
const SHOP_TITLE_KEYS: Record<string, string> = {
    "": "nav.pageTitles.shopHome",
    image: "nav.pageTitles.shopImage",
    detail: "nav.pageTitles.shopDetail",
    batch: "nav.pageTitles.shopBatch",
    covers: "nav.pageTitles.shopCovers",
    video: "nav.pageTitles.shopVideo",
    script: "nav.pageTitles.shopScript",
    hot: "nav.pageTitles.shopHot",
    canvas: "nav.pageTitles.shopCanvas",
    works: "nav.pageTitles.shopWorks",
};
const COMMERCE_PAGE_TITLE_DEFAULTS: Record<string, string> = {
    "nav.pageTitles.shopHome": "电商工作台",
    "nav.pageTitles.shopImage": "电商生图与精细换装",
    "nav.pageTitles.shopDetail": "商业主图与详情页",
    "nav.pageTitles.shopBatch": "批量生图",
    "nav.pageTitles.shopCovers": "封面制作工作室",
    "nav.pageTitles.shopVideo": "爆款视频复刻",
    "nav.pageTitles.shopScript": "电商带货剧本",
    "nav.pageTitles.shopHot": "抖音爆款视频中心",
    "nav.pageTitles.shopCanvas": "电商画布",
    "nav.pageTitles.shopWorks": "电商作品库",
    "nav.pageTitles.marketing": "多平台营销发布工作台",
};

/** 电商/营销页面标题在词表尚未同步前使用的默认文案。 */
export function workspacePageTitleDefault(titleKey: string): string | undefined {
    return COMMERCE_PAGE_TITLE_DEFAULTS[titleKey];
}

/** 工作台路由对应的页面名称文案键：顶栏面包屑和浏览器标签页标题共用。未知路由返回 undefined。 */
export function workspacePageTitleKey(pathname: string) {
    const [slug, subSlug] = pathname.split("/").filter(Boolean);
    if (!slug) return "nav.pageTitles.home";
    // /toolbox/image 和 /toolbox/video 共用 toolbox 首段，标题按第二段区分。
    if (slug === "toolbox") return TOOLBOX_TITLE_KEYS[subSlug ?? ""];
    if (slug === "shop") return SHOP_TITLE_KEYS[subSlug ?? ""];
    return PAGE_TITLE_KEYS[slug];
}
