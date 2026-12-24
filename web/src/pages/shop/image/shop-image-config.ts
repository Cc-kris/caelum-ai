import type { ShopImageMode } from "@/services/api/shop-image";

export type ShopMediaSlotType = "product" | "model" | "garment" | "background" | "pattern_source";

export type ShopMediaPickerTab = "upload" | "assets" | "pose" | "garment";

export interface SelectedShopMedia {
    resourceId: string;
    name: string;
    url?: string;
    width?: number;
    height?: number;
}

export interface ShopImageModeSpec {
    mode: ShopImageMode;
    label: string;
    shortLabel: string;
    shortDesc: string;
    description: string;
    minCount: number;
    maxCount: number;
    fixedCount?: number;
    defaultCount: number;
    maxProductRefs: number;
    promptRequired: boolean;
    promptLabel: string;
    promptPlaceholder: string;
    defaultRatio: string;
}

export const SHOP_IMAGE_MODES: readonly ShopImageModeSpec[] = [
    {
        mode: "chat",
        label: "对话生图",
        shortLabel: "对话",
        shortDesc: "描述生成主图场景",
        description: "上传 1~5 张参考图并描述目标画面，灵活生成主图、场景图与创意变体。",
        minCount: 1,
        maxCount: 4,
        defaultCount: 1,
        maxProductRefs: 5,
        promptRequired: true,
        promptLabel: "画面描述",
        promptPlaceholder: "描述商品主体、场景光线、构图风格与质感要求，例如：商业棚拍柔光，米白色石材台面，自然接触阴影...",
        defaultRatio: "1:1",
    },
    {
        mode: "three_view",
        label: "模特三视图",
        shortLabel: "三视图",
        shortDesc: "正侧背固定 3 张",
        description: "上传 1 张主图，固定并行生成正面、侧面与背面 3 张一致性视角图。",
        minCount: 3,
        maxCount: 3,
        fixedCount: 3,
        defaultCount: 3,
        maxProductRefs: 1,
        promptRequired: false,
        promptLabel: "补充要求（可选）",
        promptPlaceholder: "可补充背景颜色、光线氛围或服装细节约束；留空将自动应用标准三视图提示词。",
        defaultRatio: "3:4",
    },
    {
        mode: "tryon",
        label: "AI 精细换装",
        shortLabel: "换装",
        shortDesc: "模特穿搭自然贴合",
        description: "1 张模特图（默认从姿势库选取）+ 1~3 张服装图（默认从服装库选取），保持面部与姿态自然贴合。",
        minCount: 1,
        maxCount: 4,
        defaultCount: 1,
        maxProductRefs: 0,
        promptRequired: false,
        promptLabel: "穿搭与光影说明（可选）",
        promptPlaceholder: "例如：街拍自然光、浅景深、保留牛仔裤水洗纹理与针织衫垂坠感...",
        defaultRatio: "3:4",
    },
    {
        mode: "background",
        label: "智能换背景",
        shortLabel: "换背景",
        shortDesc: "锁定主体智能换景",
        description: "锁定 1 张商品主体，搭配背景参考图或背景描述词，智能匹配透视与环境光影。",
        minCount: 1,
        maxCount: 4,
        defaultCount: 1,
        maxProductRefs: 1,
        promptRequired: false,
        promptLabel: "目标背景描述",
        promptPlaceholder: "上传背景参考图或在此描述目标场景，例如：阳光洒满的原木餐桌与亚麻桌布，虚化绿植背景...",
        defaultRatio: "1:1",
    },
    {
        mode: "pattern",
        label: "印花提取",
        shortLabel: "印花",
        shortDesc: "提取高清平铺印花",
        description: "从 1 张服装/纺织实拍图中去透视畸变与褶皱反光，提取高清平铺印花（透明 PNG 风格）。",
        minCount: 1,
        maxCount: 2,
        defaultCount: 1,
        maxProductRefs: 1,
        promptRequired: false,
        promptLabel: "提取补充说明（可选）",
        promptPlaceholder: "例如：仅保留胸前刺绣花卉主体，背景完全透明，边缘锐利清晰...",
        defaultRatio: "1:1",
    },
];

export const SHOP_IMAGE_MODE_MAP: Record<ShopImageMode, ShopImageModeSpec> = SHOP_IMAGE_MODES.reduce(
    (acc, spec) => {
        acc[spec.mode] = spec;
        return acc;
    },
    {} as Record<ShopImageMode, ShopImageModeSpec>,
);

export const SHOP_RATIO_OPTIONS: readonly string[] = ["1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2"];

export const SHOP_RESOLUTION_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
    { value: "1K", label: "1K 标准" },
    { value: "2K", label: "2K 高清" },
    { value: "4K", label: "4K 超清" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
];

export const SHOP_THREE_VIEW_LABELS = ["正视图", "侧视图", "背视图"] as const;

export interface ShopImagePreset {
    key: string;
    label: string;
    mode: ShopImageMode;
    ratio: string;
    resolution: string;
    prompt: string;
}

const SHOP_IMAGE_PRESETS: Record<string, ShopImagePreset> = {
    "white-diffuser": {
        key: "white-diffuser",
        label: "香薰扩香瓶纯白棚拍",
        mode: "background",
        ratio: "1:1",
        resolution: "2K",
        prompt: "商业级纯白无缝背景静物棚拍，柔光箱两侧勾勒玻璃瓶身通透边缘，保留真实自然倒影与清晰材质纹理。",
    },
    "studio-chat": {
        key: "studio-chat",
        label: "多图融合质感主图",
        mode: "chat",
        ratio: "3:4",
        resolution: "2K",
        prompt: "高端商业主图构图，主体居中突出，背景采用柔和石材纹理与定向侧逆光，呈现立体层次与品牌高级感。",
    },
    "model-outfit": {
        key: "model-outfit",
        label: "服装一键上身试穿",
        mode: "tryon",
        ratio: "3:4",
        resolution: "2K",
        prompt: "自然光时尚商拍，保持服装面料垂感、走线与版型细节一致，人物姿态松弛自然。",
    },
    "model-cn-woman": {
        key: "model-cn-woman",
        label: "都市女装棚拍展示",
        mode: "tryon",
        ratio: "3:4",
        resolution: "2K",
        prompt: "干净柔和的商业棚拍背景，自然肤质与清晰眼神光，突出日常通勤女装廓形与穿搭层次。",
    },
    "watch-macro": {
        key: "watch-macro",
        label: "腕表微距金属精修",
        mode: "chat",
        ratio: "1:1",
        resolution: "2K",
        prompt: "奢品微距摄影风格，强化金属拉丝与表盘折射细节，去除杂光反光，营造沉稳暗调质感。",
    },
    "scene-background": {
        key: "scene-background",
        label: "一键场景光影替换",
        mode: "background",
        ratio: "1:1",
        resolution: "2K",
        prompt: "锁定商品本体与原有透视，智能融合全新商业陈列场景与环境光影，边缘过渡自然无抠图痕迹。",
    },
    "inpaint-retouch": {
        key: "inpaint-retouch",
        label: "局部涂抹重绘优化",
        mode: "chat",
        ratio: "1:1",
        resolution: "2K",
        prompt: "针对选中区域进行语义重绘，补齐陈列道具并优化光斑细节，保持周边画面色彩与构图一致。",
    },
    "upscale-hd": {
        key: "upscale-hd",
        label: "高清放大与透明抠图",
        mode: "pattern",
        ratio: "1:1",
        resolution: "4K",
        prompt: "电商印刷级超清放大，锐化织物纹理与产品边缘，去除杂乱背景输出透明 PNG 质感素材。",
    },
};

export function resolveShopImagePreset(presetKey?: string | null): ShopImagePreset | null {
    if (!presetKey) return null;
    const key = presetKey.trim();
    return SHOP_IMAGE_PRESETS[key] || null;
}

export function resolveShopSlotDefaultTab(slotType: ShopMediaSlotType): ShopMediaPickerTab {
    if (slotType === "model") return "pose";
    if (slotType === "garment") return "garment";
    return "upload";
}

export interface ShopImageDraftValidationInput {
    mode: ShopImageMode;
    productCount: number;
    hasModel: boolean;
    garmentCount: number;
    hasBackgroundRef: boolean;
    prompt: string;
    count: number;
    hasSelectedModel: boolean;
}

export interface ShopImageDraftValidationResult {
    valid: boolean;
    missingModel: boolean;
    missingGarment: boolean;
    missingProduct: boolean;
    missingBackground: boolean;
    missingPrompt: boolean;
    missingModelSelection: boolean;
    errors: string[];
}

export function validateShopImageDraft(input: ShopImageDraftValidationInput): ShopImageDraftValidationResult {
    const prompt = input.prompt.trim();
    const missingModelSelection = !input.hasSelectedModel;
    let missingModel = false;
    let missingGarment = false;
    let missingProduct = false;
    let missingBackground = false;
    let missingPrompt = false;
    const errors: string[] = [];

    switch (input.mode) {
        case "chat":
            if (input.productCount < 1 || input.productCount > 5) {
                missingProduct = true;
                errors.push("请上传或选择 1~5 张参考图");
            }
            if (!prompt) {
                missingPrompt = true;
                errors.push("请输入画面描述");
            }
            if (input.count < 1 || input.count > 4) {
                errors.push("对话生图数量须为 1~4 张");
            }
            break;

        case "three_view":
            if (input.productCount !== 1) {
                missingProduct = true;
                errors.push("三视图模式请提供 1 张参考图");
            }
            break;

        case "tryon":
            if (!input.hasModel) {
                missingModel = true;
                errors.push("缺少必填模特图（可从姿势库快速选取）");
            }
            if (input.garmentCount < 1 || input.garmentCount > 3) {
                missingGarment = true;
                errors.push("缺少必填服装图（需 1~3 张，可从服装库选取）");
            }
            if (input.count < 1 || input.count > 4) {
                errors.push("换装模式数量须为 1~4 张");
            }
            break;

        case "background":
            if (input.productCount !== 1) {
                missingProduct = true;
                errors.push("换背景模式请提供 1 张商品图");
            }
            if (!input.hasBackgroundRef && !prompt) {
                missingBackground = true;
                missingPrompt = true;
                errors.push("请上传背景参考图或填写目标背景描述");
            }
            if (input.count < 1 || input.count > 4) {
                errors.push("换背景模式数量须为 1~4 张");
            }
            break;

        case "pattern":
            if (input.productCount !== 1) {
                missingProduct = true;
                errors.push("印花提取模式请提供 1 张实拍图");
            }
            if (input.count < 1 || input.count > 2) {
                errors.push("印花提取数量须为 1~2 张");
            }
            break;
    }

    if (missingModelSelection) {
        errors.push("请选择可用的图片生成模型");
    }

    return {
        valid: errors.length === 0,
        missingModel,
        missingGarment,
        missingProduct,
        missingBackground,
        missingPrompt,
        missingModelSelection,
        errors,
    };
}

export function clampShopImageCount(mode: ShopImageMode, count: number): number {
    const spec = SHOP_IMAGE_MODE_MAP[mode];
    if (spec.fixedCount) return spec.fixedCount;
    if (!Number.isFinite(count)) return spec.defaultCount;
    return Math.min(spec.maxCount, Math.max(spec.minCount, Math.round(count)));
}

export function isShopImageMode(value?: string | null): value is ShopImageMode {
    return value === "chat" || value === "three_view" || value === "tryon" || value === "background" || value === "pattern";
}
