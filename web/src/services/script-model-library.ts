import { scopedLocalStorage } from "@/lib/user-scope";
import type { ShopScriptSkill } from "@/services/api/viral-plan";
import { encodeChannelModel, modelOptionName } from "@/stores/config-model-options";
import { modelDisplayName, resolveModelChannel, selectableModelsByCapability, type AiConfig } from "@/stores/use-config-store";

export interface ScriptModelOption {
    value: string;
    label: string;
    logicalModelId: string;
    channelModelId: string;
    channelName: string;
    priceLabel?: string;
    available: boolean;
}

export type SkillCategoryKey = "all" | "hook" | "conversion" | "rhythm" | "persona" | "visual" | "compliance";

export interface SkillCategoryDef {
    key: SkillCategoryKey;
    label: string;
}

export const SKILL_CATEGORIES: ReadonlyArray<SkillCategoryDef> = [
    { key: "all", label: "全部技能" },
    { key: "hook", label: "钩子开场" },
    { key: "conversion", label: "转化成交" },
    { key: "rhythm", label: "叙事节奏" },
    { key: "persona", label: "人设口播" },
    { key: "visual", label: "视觉场景" },
    { key: "compliance", label: "合规质检" },
];

const PREFERRED_MODEL_STORAGE_KEY = "caelum.shop.script.preferredModel";

/** 从当前有效配置中提取可用于剧本工作室的文本模型列表。 */
export function listSelectableScriptModels(config: AiConfig): ScriptModelOption[] {
    const rawValues = selectableModelsByCapability(config, "text");
    const options: ScriptModelOption[] = [];
    const seen = new Set<string>();

    for (const raw of rawValues) {
        if (!raw || seen.has(raw)) continue;
        seen.add(raw);
        const channel = resolveModelChannel(config, raw);
        const modelKey = modelOptionName(raw);
        const cost = channel.modelCosts?.find((item) => item.model === modelKey);
        const canonicalValue = encodeChannelModel(channel.id, modelKey);
        options.push({
            value: canonicalValue,
            label: modelDisplayName(config, raw),
            logicalModelId: cost?.logicalModelId || "",
            channelModelId: cost?.channelModelId || "",
            channelName: channel.name || "默认渠道",
            available: cost?.available !== false,
        });
    }
    return options;
}

/** 解析所选文本模型对应的 logicalModelId / channelModelId。 */
export function resolveScriptModelSelection(config: AiConfig, value: string): { logicalModelId: string; channelModelId: string; label: string } {
    const trimmed = value.trim();
    if (!trimmed) {
        return { logicalModelId: "", channelModelId: "", label: "" };
    }
    const channel = resolveModelChannel(config, trimmed);
    const modelKey = modelOptionName(trimmed);
    const cost = channel.modelCosts?.find((item) => item.model === modelKey);
    return {
        logicalModelId: cost?.logicalModelId || "",
        channelModelId: cost?.channelModelId || "",
        label: modelDisplayName(config, trimmed),
    };
}

export function pickDefaultScriptModel(options: readonly ScriptModelOption[], preferredValue?: string): string {
    if (preferredValue && options.some((item) => item.value === preferredValue && item.available)) {
        return preferredValue;
    }
    const firstAvailable = options.find((item) => item.available);
    if (firstAvailable) return firstAvailable.value;
    return options[0]?.value || "";
}

export function readPreferredScriptModel(): string {
    try {
        return scopedLocalStorage.getItem(PREFERRED_MODEL_STORAGE_KEY) || "";
    } catch {
        return "";
    }
}

export function savePreferredScriptModel(value: string): void {
    try {
        if (value.trim()) {
            scopedLocalStorage.setItem(PREFERRED_MODEL_STORAGE_KEY, value.trim());
        } else {
            scopedLocalStorage.removeItem(PREFERRED_MODEL_STORAGE_KEY);
        }
    } catch {
        // ignore storage quota errors
    }
}

const CATEGORY_RULES: ReadonlyArray<{ key: Exclude<SkillCategoryKey, "all">; keywords: readonly string[] }> = [
    {
        key: "compliance",
        keywords: ["合规", "违禁", "质检", "审核", "审查", "风控", "事实", "证据", "边界", "compliance", "audit", "review", "fact", "guard", "safety", "check"],
    },
    {
        key: "hook",
        keywords: ["钩子", "开头", "开场", "黄金3秒", "黄金", "反差", "悬念", "吸睛", "留人", "hook", "open", "intro", "retention", "scroll"],
    },
    {
        key: "conversion",
        keywords: ["转化", "成交", "卖点", "痛点", "逼单", "促销", "价值", "信任", "种草", "对比", "convert", "cta", "offer", "pain", "sell", "proof", "trust", "deal", "promo"],
    },
    {
        key: "persona",
        keywords: ["口播", "人设", "对话", "台词", "语气", "情绪", "主播", "达人", "角色", "voice", "tone", "talk", "persona", "dialogue", "character", "spoken", "host", "avatar"],
    },
    {
        key: "visual",
        keywords: ["画面", "镜头", "运镜", "分镜", "景别", "花字", "视觉", "场景", "构图", "布光", "光影", "音效", "配乐", "bgm", "visual", "camera", "shot", "storyboard", "scene", "lighting", "audio", "caption", "subtitle", "text", "frame"],
    },
    {
        key: "rhythm",
        keywords: ["节奏", "结构", "剧情", "叙事", "故事", "转场", "高潮", "反转", "时长", "编排", "pacing", "rhythm", "story", "drama", "structure", "beat", "arc", "twist", "script", "plan"],
    },
];

/** 按技能 ID、名称和说明自动归类，用于 33 项技能的分类筛选与推荐。 */
export function categorizeSkill(skill: Pick<ShopScriptSkill, "id" | "name" | "description">): Exclude<SkillCategoryKey, "all"> {
    const haystack = `${skill.id} ${skill.name} ${skill.description}`.toLowerCase();
    for (const rule of CATEGORY_RULES) {
        if (rule.keywords.some((kw) => haystack.includes(kw))) {
            return rule.key;
        }
    }
    return "rhythm";
}

export function skillCategoryLabel(key: SkillCategoryKey): string {
    return SKILL_CATEGORIES.find((item) => item.key === key)?.label || "全部技能";
}

export function filterSkills(skills: readonly ShopScriptSkill[], query: string, category: SkillCategoryKey): ShopScriptSkill[] {
    const q = query.trim().toLowerCase();
    return skills.filter((skill) => {
        if (category !== "all" && categorizeSkill(skill) !== category) {
            return false;
        }
        if (!q) return true;
        return `${skill.id} ${skill.name} ${skill.description}`.toLowerCase().includes(q);
    });
}

const DIRECTOR_RECOMMENDATION_HINTS: Record<string, readonly SkillCategoryKey[]> = {
    "drama-ad": ["hook", "rhythm", "persona"],
    "douyin-viral": ["hook", "rhythm", "conversion"],
    "cross-border": ["visual", "compliance", "conversion"],
    "creator-talking": ["persona", "hook", "conversion"],
    unboxing: ["visual", "hook", "rhythm"],
    "brand-tvc": ["visual", "rhythm", "compliance"],
    "ai-visual": ["visual", "hook", "rhythm"],
    "editorial-quality": ["visual", "rhythm", "compliance"],
    "fashion-tryon": ["visual", "persona", "conversion"],
    "lifestyle-seed": ["rhythm", "visual", "persona"],
    "social-creative": ["hook", "rhythm", "persona"],
    "talking-seed": ["persona", "conversion", "hook"],
    "effect-proof": ["compliance", "conversion", "visual"],
    "science-commerce": ["compliance", "persona", "conversion"],
    "store-visit": ["rhythm", "conversion", "visual"],
    wuxia: ["hook", "rhythm", "persona"],
};

/** 根据当前导演方法与商品卖点文本推荐最多 maxCount 项高匹配技能 ID。 */
export function recommendSkillsForMethod(skills: readonly ShopScriptSkill[], methodId: string, productText: string, maxCount = 5): string[] {
    if (!skills.length) return [];
    const preferredCats = DIRECTOR_RECOMMENDATION_HINTS[methodId] || ["hook", "conversion", "visual"];
    const tokens = productText
        .toLowerCase()
        .split(/[\s,，;；。!！?？/]+/)
        .map((token) => token.trim())
        .filter((token) => token.length >= 2);

    const scored = skills.map((skill, idx) => {
        const cat = categorizeSkill(skill);
        const catRank = preferredCats.indexOf(cat);
        let score = catRank >= 0 ? (preferredCats.length - catRank) * 10 : 1;
        const haystack = `${skill.id} ${skill.name} ${skill.description}`.toLowerCase();
        for (const token of tokens) {
            if (haystack.includes(token)) score += 6;
        }
        return { id: skill.id, score, idx };
    });

    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
    return scored.slice(0, Math.max(1, Math.min(maxCount, skills.length))).map((item) => item.id);
}
