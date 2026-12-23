import { http } from "@/services/api/request";

export type EcommerceAgentFileInfo = { url: string };

export type EcommerceAgentBrand = {
    brandName: string;
    styleDesc: string;
    themeColors: string;
};

export type EcommerceAgentRequest = {
    fileInfoList: EcommerceAgentFileInfo[];
    query: string;
    platform: string;
    language: string;
    panelType?: string;
    generateType: number;
    imageCount: number;
    aspectRatio: string;
    selectedRecommendationId?: string;
    modelKey?: string;
    channel?: "promotion" | "premium" | "";
    needText?: boolean;
    userSellingPoints?: string;
    brand?: EcommerceAgentBrand;
    projectId?: string;
    idempotencyKey?: string;
};

export type EcommerceAgentBrief = {
    category: string;
    confidence: number;
    material: string[];
    structure: string[];
    colorway: string[];
    surface: string;
    craft: string[];
    keywordsZh: string[];
    keywordsEn: string[];
    targetUser: string;
    usageScenes: string[];
    painPoints: string[];
    visualRisks: string[];
    textOnImage: string;
    sellingPoints?: string[];
};

export type EcommerceAgentVisualSystem = {
    palette?: string[];
    typography?: string;
    lighting?: string;
    background?: string;
};

export type EcommerceAgentRecommendation = {
    id: string;
    label: string;
    style: string;
    why: string;
    aspectRatio: string;
    pages: number;
    needText: boolean;
    previewPrompt: string;
    visualSystem?: EcommerceAgentVisualSystem;
};

export type EcommerceAgentStyle = {
    name: string;
    desc: string;
};

export type EcommerceAgentAnalysis = {
    brief: EcommerceAgentBrief;
    recommendations: EcommerceAgentRecommendation[];
    styleLibrary: EcommerceAgentStyle[];
};

export type EcommerceAgentPage = {
    index: number;
    role: string;
    title: string;
    goal?: string;
    shot?: string;
    textZone?: string;
    mustShow?: string[];
    avoid?: string[];
    headline?: string;
    subline?: string;
    bullets?: string[];
    url: string;
    error: string;
    status?: string;
    aspectRatio: string;
    needText: boolean;
    prompt?: string;
    imagePrompt?: string;
    negativePrompt?: string;
    latencyMs?: number;
};

export type EcommerceAgentQuote = {
    pageCount: number;
    unitMicrocredits: number;
    totalMicrocredits: number;
    modelKey: string;
    channel?: string;
};

export type EcommerceAgentRun = {
    id: string;
    projectId: string;
    sourceModule?: string;
    searchUsed?: boolean;
    status: string;
    mode?: string;
    platform: string;
    language: string;
    generateType: number;
    pageCount: number;
    successPages: number;
    cancelRequested?: boolean;
    unitMicrocredits: number;
    errorCode?: string;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
};

export type EcommerceAgentTaskView = {
    task: EcommerceAgentRun;
    pages: EcommerceAgentPage[];
};

export type EcommerceAgentEvent = {
    event: string;
    task_id?: string;
    conversation_id?: string;
    answer?: string;
    data?: Record<string, unknown>;
};

export type EcommerceAgentOutlinePage = {
    id: string;
    index: number;
    role: string;
    title: string;
    sellingPoints: string;
    composition: string;
    needText: boolean;
    aspectRatio: string;
};

export type EcommerceAgentRunReceipt = {
    runId: string;
    idempotencyKey: string;
    projectId?: string;
    pageCount: number;
    aspectRatio: string;
    recommendationId?: string;
    updatedAt: string;
};

/** 解除 productVideoAvailable 对原生 videoWorkbenchEnabled 的耦合，任一电商视频能力开启即可使用。 */
export function isProductVideoAvailable(features: { ecommerceVideoEnabled?: boolean; videoReplicationEnabled?: boolean }): boolean {
    return Boolean(features.ecommerceVideoEnabled || features.videoReplicationEnabled);
}

/** 统一跳转到 /shop/video，携带 sourceImageId 参数供商品视频页承接首帧。 */
export function productVideoTarget(resourceId?: string): string {
    return resourceId ? `/shop/video?sourceImageId=${encodeURIComponent(resourceId)}` : "/shop/video";
}

const platformNameMap: Record<string, string> = {
    taobao: "淘宝",
    tmall: "淘宝",
    jd: "淘宝",
    "1688": "1688",
    pdd: "拼多多",
    pinduoduo: "拼多多",
    amazon: "Amazon",
    temu: "Temu",
    shopee: "Shopee",
    tiktok: "TikTok Shop",
    "tiktok-shop": "TikTok Shop",
    aliexpress: "AliExpress",
    ozon: "OZON",
    shein: "Temu",
};

export function buildEcommerceAgentPlatform(platform?: string): string {
    const raw = (platform || "").trim();
    if (!raw) return "淘宝";
    return platformNameMap[raw.toLowerCase()] || raw;
}

export function buildEcommerceAgentGenerateType(imageType: string, count: number): number {
    if (imageType === "detail") return 200;
    if (imageType === "marketing") return 400;
    if (imageType === "white") return 101;
    if (imageType === "single") return 100;
    if (imageType === "set") return count > 5 ? 103 : 102;
    return 102;
}

export function extractEcommerceAgentFacts(brief: Partial<EcommerceAgentBrief> | null | undefined): { confirmedFacts: string[]; uncertainFacts: string[] } {
    if (!brief) {
        return { confirmedFacts: [], uncertainFacts: ["尚未完成商品视觉分析，请确认商品外观与参数"] };
    }
    const confirmedFacts: string[] = [];
    const uncertainFacts: string[] = [];
    if (brief.category && brief.category !== "待确认商品") confirmedFacts.push(`品类：${brief.category}`);
    else uncertainFacts.push("商品品类待确认");
    if (brief.material?.length) confirmedFacts.push(`材质（图上可见）：${brief.material.join("、")}`);
    if (brief.structure?.length) confirmedFacts.push(`结构特征：${brief.structure.join("、")}`);
    if (brief.colorway?.length) confirmedFacts.push(`配色：${brief.colorway.join("、")}`);
    if (brief.surface && brief.surface !== "未知") confirmedFacts.push(`表面质感：${brief.surface}`);
    if (brief.craft?.length) confirmedFacts.push(`工艺细节：${brief.craft.join("、")}`);
    if (brief.sellingPoints?.length) confirmedFacts.push(`可见卖点：${brief.sellingPoints.join("；")}`);
    if (typeof brief.confidence === "number" && brief.confidence < 0.6) {
        uncertainFacts.push("视觉识别置信度偏低，请核对商品材质、规格及功能描述");
    }
    for (const risk of brief.visualRisks || []) {
        const cleaned = risk.trim();
        if (cleaned && !uncertainFacts.includes(cleaned)) uncertainFacts.push(cleaned);
    }
    if (!brief.material?.length && !uncertainFacts.some((item) => item.includes("材质"))) {
        uncertainFacts.push("未从图片确认具体材质，文案写入前请核实");
    }
    return { confirmedFacts, uncertainFacts };
}

const defaultOutlineTemplates: Array<{ role: string; title: string; composition: string; needText: boolean }> = [
    { role: "hero", title: "主图 / 首屏", composition: "居中完整商品，干净背景，留出视觉呼吸感", needText: false },
    { role: "selling", title: "核心卖点页", composition: "45° 近景三分构图，文字区置于左侧", needText: true },
    { role: "scene", title: "真实使用场景", composition: "生活化环境广角中景，自然窗光", needText: false },
    { role: "detail", title: "材质与工艺特写", composition: "微距侧光，突出纹理与边缘做工", needText: true },
    { role: "dimension", title: "尺寸规格说明", composition: "正视平拍，预留右侧标注空间", needText: true },
    { role: "compare", title: "外观与痛点对照", composition: "对称分栏构图，统一机位与光线", needText: true },
    { role: "package", title: "包装与配件清单", composition: "俯拍平铺展示已确认配件", needText: true },
    { role: "trust", title: "品质细节背书", composition: "简洁影棚顶光，突出真实做工", needText: true },
    { role: "lifestyle", title: "人群生活方式", composition: "纪实自然光氛围，贴合目标人群", needText: false },
];

export function buildDefaultSuiteOutline(recommendation: EcommerceAgentRecommendation | undefined, count: number, brief?: Partial<EcommerceAgentBrief> | null): EcommerceAgentOutlinePage[] {
    const safeCount = Math.max(1, Math.min(15, count || recommendation?.pages || 5));
    const selling = brief?.sellingPoints || [];
    const fallbackRatio = recommendation?.aspectRatio || "1:1";
    const needTextDefault = recommendation ? recommendation.needText : true;
    return Array.from({ length: safeCount }, (_, index) => {
        const template = defaultOutlineTemplates[index % defaultOutlineTemplates.length];
        return {
            id: `suite-page-${index + 1}`,
            index: index + 1,
            role: template.role,
            title: index < defaultOutlineTemplates.length ? template.title : `扩展展示屏 ${index + 1}`,
            sellingPoints: selling[index] || (index === 0 ? "突出完整外观与真实颜色" : "聚焦可见结构与细节"),
            composition: template.composition,
            needText: index === 0 ? false : needTextDefault && template.needText,
            aspectRatio: fallbackRatio,
        };
    });
}

export function quoteEcommerceAgent(req: EcommerceAgentRequest, signal?: AbortSignal): Promise<EcommerceAgentQuote> {
    return http.post<EcommerceAgentQuote>("/agent/quote", req, { signal, timeout: 20_000 });
}

export function analyzeEcommerceAgent(req: EcommerceAgentRequest, signal?: AbortSignal): Promise<EcommerceAgentAnalysis> {
    return http.post<EcommerceAgentAnalysis>("/agent/analyze", req, { signal, timeout: 60_000 });
}

export function getEcommerceAgentTask(taskId: string, signal?: AbortSignal): Promise<EcommerceAgentTaskView> {
    return http.get<EcommerceAgentTaskView>(`/task/${encodeURIComponent(taskId)}`, { signal, timeout: 20_000 });
}

export function getLatestEcommerceAgentProjectTask(projectId: string, signal?: AbortSignal): Promise<EcommerceAgentTaskView> {
    return http.get<EcommerceAgentTaskView>(`/agent/projects/${encodeURIComponent(projectId)}/task`, { signal, timeout: 20_000 });
}

export function cancelEcommerceAgentTask(taskId: string): Promise<EcommerceAgentTaskView> {
    return http.post<EcommerceAgentTaskView>(`/task/${encodeURIComponent(taskId)}/cancel`, {}, { timeout: 20_000 });
}

/** 解析 SSE 数据块，返回已完整接收的事件列表和未闭合尾部。 */
export function parseEcommerceAgentSseChunk(buffer: string): { events: EcommerceAgentEvent[]; rest: string } {
    const normalized = buffer.replace(/\r\n/g, "\n");
    const blocks = normalized.split("\n\n");
    const rest = blocks.pop() ?? "";
    const events: EcommerceAgentEvent[] = [];
    for (const block of blocks) {
        const lines = block.split("\n");
        const dataLines: string[] = [];
        for (const line of lines) {
            if (!line || line.startsWith(":")) continue;
            if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        if (!dataLines.length) continue;
        try {
            const parsed = JSON.parse(dataLines.join("\n")) as EcommerceAgentEvent;
            if (parsed && typeof parsed.event === "string") events.push(parsed);
        } catch {
            /* Ignore malformed SSE heartbeats or partial lines. */
        }
    }
    return { events, rest };
}

export async function streamEcommerceAgentGenerate(
    req: EcommerceAgentRequest,
    handlers: {
        onEvent: (event: EcommerceAgentEvent) => void;
        signal?: AbortSignal;
    },
): Promise<void> {
    const baseUrl = (import.meta.env.VITE_CANVAS_BACKEND_URL || "/api").replace(/\/$/, "");
    const response = await fetch(`${baseUrl}/agent/generate/stream`, {
        method: "POST",
        credentials: "include",
        headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
        },
        body: JSON.stringify(req),
        signal: handlers.signal,
    });
    if (!response.ok) {
        let message = `套图生成启动失败（HTTP ${response.status}）`;
        try {
            const payload = (await response.json()) as { msg?: string };
            if (payload?.msg) message = payload.msg;
        } catch {
            /* Use fallback status text. */
        }
        throw new Error(message);
    }
    if (!response.body) {
        throw new Error("当前浏览器不支持流式响应，请刷新后重试");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const parsed = parseEcommerceAgentSseChunk(buffer);
            buffer = parsed.rest;
            for (const event of parsed.events) {
                if (event.event === "PING") continue;
                handlers.onEvent(event);
            }
        }
        if (buffer.trim()) {
            const trailing = parseEcommerceAgentSseChunk(`${buffer}\n\n`);
            for (const event of trailing.events) {
                if (event.event === "PING") continue;
                handlers.onEvent(event);
            }
        }
    } finally {
        reader.releaseLock();
    }
}

const RECEIPT_PREFIX = "ecommerce-agent-run:";

function receiptStorageKey(scope: string, projectId: string): string {
    return `${RECEIPT_PREFIX}${scope}:${projectId || "draft"}`;
}

export function saveEcommerceAgentRunReceipt(scope: string, projectId: string, receipt: EcommerceAgentRunReceipt): void {
    try {
        const payload = JSON.stringify(receipt);
        sessionStorage.setItem(receiptStorageKey(scope, projectId), payload);
        localStorage.setItem(receiptStorageKey(scope, projectId), payload);
    } catch {
        /* Storage quota errors should not block generation. */
    }
}

export function getEcommerceAgentRunReceipt(scope: string, projectId: string): EcommerceAgentRunReceipt | null {
    try {
        const key = receiptStorageKey(scope, projectId);
        const raw = sessionStorage.getItem(key) || localStorage.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<EcommerceAgentRunReceipt>;
        if (!parsed?.runId || !parsed?.idempotencyKey) return null;
        return {
            runId: parsed.runId,
            idempotencyKey: parsed.idempotencyKey,
            projectId: parsed.projectId,
            pageCount: typeof parsed.pageCount === "number" && parsed.pageCount > 0 ? parsed.pageCount : 1,
            aspectRatio: parsed.aspectRatio || "1:1",
            recommendationId: parsed.recommendationId,
            updatedAt: parsed.updatedAt || "",
        };
    } catch {
        return null;
    }
}

export function clearEcommerceAgentRunReceipt(scope: string, projectId: string): void {
    try {
        const key = receiptStorageKey(scope, projectId);
        sessionStorage.removeItem(key);
        localStorage.removeItem(key);
    } catch {
        /* Ignore storage cleanup failures. */
    }
}

export type CommerceReadinessStatus = "configured" | "missing";

export interface CommerceReadinessComponent {
    status: CommerceReadinessStatus;
    provider?: string;
    modelId?: string;
}

export interface CommerceAgentReadiness {
    checkedAt: string;
    volcSearch: CommerceReadinessComponent;
    braveSearch: CommerceReadinessComponent;
    visionModel: CommerceReadinessComponent;
    promotionChannel: CommerceReadinessComponent;
    premiumChannel: CommerceReadinessComponent;
}

/** 管理员探测电商 Agent 联网搜索、商品识别模型及 promotion/premium 通道就绪状态（不回显密钥）。 */
export function getEcommerceAgentReadiness(signal?: AbortSignal): Promise<CommerceAgentReadiness> {
    return http.get<CommerceAgentReadiness>("/admin/ecommerce/agent-readiness", { signal });
}
