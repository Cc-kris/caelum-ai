import { describe, expect, test } from "bun:test";
import { projectPlan, projectSourceModule, type EcommerceProject } from "../src/services/api/ecommerce";
import {
    buildDefaultSuiteOutline,
    buildEcommerceAgentGenerateType,
    buildEcommerceAgentPlatform,
    clearEcommerceAgentRunReceipt,
    extractEcommerceAgentFacts,
    getEcommerceAgentRunReceipt,
    isProductVideoAvailable,
    parseEcommerceAgentSseChunk,
    productVideoTarget,
    saveEcommerceAgentRunReceipt,
} from "../src/services/api/ecommerce-agent";

function createMemoryStorage(): Storage {
    const store = new Map<string, string>();
    return {
        get length() {
            return store.size;
        },
        clear() {
            store.clear();
        },
        getItem(key: string) {
            return store.get(key) ?? null;
        },
        key(index: number) {
            return Array.from(store.keys())[index] ?? null;
        },
        removeItem(key: string) {
            store.delete(key);
        },
        setItem(key: string, value: string) {
            store.set(key, value);
        },
    };
}

describe("CE-035 product video target regression to /toolbox/video", () => {
    test("productVideoAvailable requires both ecommerceVideoEnabled and videoWorkbenchEnabled", () => {
        expect(isProductVideoAvailable({ ecommerceVideoEnabled: false, videoWorkbenchEnabled: false })).toBe(false);
        expect(isProductVideoAvailable({ ecommerceVideoEnabled: true, videoWorkbenchEnabled: false })).toBe(false);
        expect(isProductVideoAvailable({ ecommerceVideoEnabled: false, videoWorkbenchEnabled: true })).toBe(false);
        expect(isProductVideoAvailable({ ecommerceVideoEnabled: true, videoWorkbenchEnabled: true })).toBe(true);
    });

    test("productVideoTarget points to /toolbox/video with encoded ref", () => {
        expect(productVideoTarget()).toBe("/toolbox/video");
        expect(productVideoTarget("res-123/a?b")).toBe("/toolbox/video?ref=res-123%2Fa%3Fb");
    });
});

describe("CE-035 legacy EcommerceProject compatibility", () => {
    test("handles projects missing source_module, sourceModule, and activeRoundId", () => {
        const legacy: EcommerceProject = {
            id: "legacy-1",
            name: "旧项目",
            status: "draft",
            revision: 1,
            draftJson: "{}",
            planJson: JSON.stringify({ images: [{ id: "img-1", prompt: "test" }] }),
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
        };
        expect(projectSourceModule(legacy)).toBe("ecommerce");
        expect(legacy.activeRoundId).toBeUndefined();
        const plan = projectPlan(legacy);
        expect(plan).not.toBeNull();
        expect(plan?.images).toHaveLength(1);
        expect(plan?.confirmedFacts).toEqual([]);
        expect(plan?.uncertainFacts).toEqual([]);
        expect(plan?.qualityChecks).toEqual([]);
    });

    test("respects legacy snake_case source_module and safely handles invalid planJson", () => {
        const legacy: EcommerceProject = {
            id: "legacy-2",
            name: "旧快照",
            status: "draft",
            revision: 2,
            draftJson: "{}",
            planJson: "{broken",
            source_module: "shop_image",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
        };
        expect(projectSourceModule(legacy)).toBe("shop_image");
        expect(projectPlan(legacy)).toBeNull();
        expect(projectSourceModule(null)).toBe("ecommerce");
    });
});

describe("CE-035 suite agent helpers & SSE parsing", () => {
    test("maps platform names and generateType accurately", () => {
        expect(buildEcommerceAgentPlatform("taobao")).toBe("淘宝");
        expect(buildEcommerceAgentPlatform("pdd")).toBe("拼多多");
        expect(buildEcommerceAgentPlatform("tiktok-shop")).toBe("TikTok Shop");
        expect(buildEcommerceAgentPlatform("amazon")).toBe("Amazon");

        expect(buildEcommerceAgentGenerateType("detail", 9)).toBe(200);
        expect(buildEcommerceAgentGenerateType("set", 5)).toBe(102);
        expect(buildEcommerceAgentGenerateType("set", 8)).toBe(103);
        expect(buildEcommerceAgentGenerateType("marketing", 3)).toBe(400);
        expect(buildEcommerceAgentGenerateType("white", 1)).toBe(101);
        expect(buildEcommerceAgentGenerateType("single", 1)).toBe(100);
    });

    test("extracts confirmedFacts and uncertainFacts with visual risks highlighted", () => {
        const facts = extractEcommerceAgentFacts({
            category: "便携香薰机",
            confidence: 0.45,
            material: [],
            structure: ["圆形机身"],
            colorway: ["奶白"],
            surface: "磨砂",
            craft: [],
            keywordsZh: [],
            keywordsEn: [],
            targetUser: "",
            usageScenes: [],
            painPoints: [],
            visualRisks: ["无法确认电池容量"],
            textOnImage: "",
            sellingPoints: ["轻音雾化"],
        });
        expect(facts.confirmedFacts.some((item) => item.includes("便携香薰机"))).toBe(true);
        expect(facts.confirmedFacts.some((item) => item.includes("轻音雾化"))).toBe(true);
        expect(facts.uncertainFacts.some((item) => item.includes("置信度偏低"))).toBe(true);
        expect(facts.uncertainFacts.some((item) => item.includes("无法确认电池容量"))).toBe(true);
        expect(facts.uncertainFacts.some((item) => item.includes("材质"))).toBe(true);
    });

    test("builds editable suite outline within safe bounds", () => {
        const pages = buildDefaultSuiteOutline({ id: "r1", label: "极简", style: "干净", why: "清晰", aspectRatio: "3:4", pages: 6, needText: true, previewPrompt: "" }, 6, { sellingPoints: ["卖点A", "卖点B"] });
        expect(pages).toHaveLength(6);
        expect(pages[0]?.aspectRatio).toBe("3:4");
        expect(pages[0]?.needText).toBe(false);
        expect(pages[1]?.needText).toBe(true);
        expect(pages[1]?.sellingPoints).toBe("卖点B");
    });

    test("parses streamed SSE events including comments, partial frames, and errors", () => {
        const chunk1 = ': preparing\n\ndata: {"event":"workflow_started","task_id":"run-1","conversation_id":"proj-1"}\n\ndata: {"event":"iteration_comp';
        const first = parseEcommerceAgentSseChunk(chunk1);
        expect(first.events).toHaveLength(1);
        expect(first.events[0]).toMatchObject({ event: "workflow_started", task_id: "run-1" });

        const chunk2 = `${first.rest}leted","data":{"page":{"index":1,"url":"/api/resources/r1/file"},"progress":0.2}}\n\ndata: {"event":"message","answer":"ERROR: 断线","data":{"done":true,"error":true}}\n\n`;
        const second = parseEcommerceAgentSseChunk(chunk2);
        expect(second.events).toHaveLength(2);
        expect(second.events[0]?.event).toBe("iteration_completed");
        expect(second.events[1]?.data?.error).toBe(true);
        expect(second.rest).toBe("");
    });

    test("persists and clears runId receipt for reconnect recovery", () => {
        const prevSession = globalThis.sessionStorage;
        const prevLocal = globalThis.localStorage;
        Object.defineProperty(globalThis, "sessionStorage", { value: createMemoryStorage(), configurable: true });
        Object.defineProperty(globalThis, "localStorage", { value: createMemoryStorage(), configurable: true });
        try {
            saveEcommerceAgentRunReceipt("user-1", "proj-9", {
                runId: "run-abc",
                idempotencyKey: "idem-xyz",
                projectId: "proj-9",
                pageCount: 5,
                aspectRatio: "1:1",
                updatedAt: "2026-12-22T00:00:00Z",
            });
            const loaded = getEcommerceAgentRunReceipt("user-1", "proj-9");
            expect(loaded?.runId).toBe("run-abc");
            expect(loaded?.idempotencyKey).toBe("idem-xyz");
            expect(loaded?.pageCount).toBe(5);
            clearEcommerceAgentRunReceipt("user-1", "proj-9");
            expect(getEcommerceAgentRunReceipt("user-1", "proj-9")).toBeNull();
        } finally {
            Object.defineProperty(globalThis, "sessionStorage", { value: prevSession, configurable: true });
            Object.defineProperty(globalThis, "localStorage", { value: prevLocal, configurable: true });
        }
    });
});
