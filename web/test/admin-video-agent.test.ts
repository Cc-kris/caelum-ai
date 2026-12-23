import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import {
    ADMIN_BILLING_RESOLVE_ROUTE,
    ADMIN_VIDEO_AGENT_SECTIONS,
    VIDEO_AGENT_ENV_PROBES,
    VIDEO_KNOWLEDGE_KINDS,
    classifyVideoAgentCancelReceipt,
    isAdminVideoAgentSection,
    isVideoAgentTaskCancelable,
    normalizeVideoAgentCancelReceipt,
    normalizeVideoAgentModelConfigs,
    normalizeVideoAgentSettings,
    normalizeVideoAgentStatusCounts,
    normalizeVideoKnowledgeItem,
    validateVideoAgentSettings,
} from "../src/services/api/admin-video-agent";

const webRoot = resolve(import.meta.dir, "..");
const readWebFile = (relativePath: string) => readFileSync(resolve(webRoot, relativePath), "utf8");

describe("admin video-agent API helpers and contract (GAP-F4)", () => {
    it("recognizes exactly the 6 valid sections and rejects invalid values", () => {
        assert.deepEqual([...ADMIN_VIDEO_AGENT_SECTIONS], ["overview", "features", "analysis-voice", "video-models", "knowledge", "tasks"]);
        for (const section of ADMIN_VIDEO_AGENT_SECTIONS) {
            assert.equal(isAdminVideoAgentSection(section), true);
        }
        assert.equal(isAdminVideoAgentSection("unknown"), false);
        assert.equal(isAdminVideoAgentSection(""), false);
        assert.equal(isAdminVideoAgentSection(null), false);
        assert.equal(isAdminVideoAgentSection(undefined), false);
    });

    it("defines the 6 core environment health probes with real env hints and billing resolve route", () => {
        assert.deepEqual(
            VIDEO_AGENT_ENV_PROBES.map((probe) => probe.id),
            ["ffmpeg", "chromium", "tesseract", "whisper", "sandbase", "webSearch"],
        );
        const chromiumProbe = VIDEO_AGENT_ENV_PROBES.find((probe) => probe.id === "chromium");
        for (const envVar of ["CANVAS_CHROMIUM_PATH", "CANVAS_VIDEO_PARSER_CHROMIUM", "CHROME_BIN", "CHROMIUM_PATH"]) {
            assert.ok(chromiumProbe?.envHint.includes(envVar), `chromium probe envHint missing ${envVar}`);
        }
        const whisperProbe = VIDEO_AGENT_ENV_PROBES.find((probe) => probe.id === "whisper");
        assert.ok(whisperProbe?.envHint.includes("CANVAS_WHISPER_BASE_URL"));
        for (const probe of VIDEO_AGENT_ENV_PROBES) {
            assert.ok(probe.label.trim().length > 0);
            assert.ok(probe.envHint.trim().length > 0);
            assert.ok(probe.missingImpact.trim().length > 0);
        }
        assert.equal(ADMIN_BILLING_RESOLVE_ROUTE, "/api/admin/billing-orders/:id/resolve");
    });

    it("normalizes and validates video-agent settings including 5 sub-controls, model bindings, and modelConfigs", () => {
        const normalized = normalizeVideoAgentSettings({
            analysisFeeMicrocredits: -500,
            maxDurationSec: 999,
            maxSegments: 99,
            comparisonLayout: "top_bottom",
            enabledModels: [" m1 ", "m1", "", "m2"],
            linkParsingEnabled: false,
            ocrEnabled: true,
            voiceCloningEnabled: false,
            comparisonExportEnabled: true,
            maxConcurrentRunsPerUser: 42,
            analysisLogicalModelId: " lm-analysis ",
            scriptLogicalModelId: " lm-script ",
            ttsLogicalModelId: " lm-tts ",
            voiceCloneChannelModelId: " cm-clone ",
            modelConfigs: {
                " m1 ": { recommended: true, tag: " 画质优先 ", maxSegmentMicrocredits: 500000 },
                " m2 ": { recommended: false, tag: " ", maxSegmentMicrocredits: -10 },
            },
        });
        assert.equal(normalized.analysisFeeMicrocredits, 0);
        assert.equal(normalized.maxDurationSec, 120);
        assert.equal(normalized.maxSegments, 15);
        assert.equal(normalized.comparisonLayout, "top_bottom");
        assert.deepEqual(normalized.enabledModels, ["m1", "m2"]);
        assert.equal(normalized.linkParsingEnabled, false);
        assert.equal(normalized.ocrEnabled, true);
        assert.equal(normalized.voiceCloningEnabled, false);
        assert.equal(normalized.comparisonExportEnabled, true);
        assert.equal(normalized.maxConcurrentRunsPerUser, 10);
        assert.equal(normalized.analysisLogicalModelId, "lm-analysis");
        assert.equal(normalized.scriptLogicalModelId, "lm-script");
        assert.equal(normalized.ttsLogicalModelId, "lm-tts");
        assert.equal(normalized.voiceCloneChannelModelId, "cm-clone");
        assert.deepEqual(normalized.modelConfigs, {
            m1: { recommended: true, tag: "画质优先", maxSegmentMicrocredits: 500000 },
            m2: { recommended: false, maxSegmentMicrocredits: 0 },
        });

        assert.equal(validateVideoAgentSettings(normalized), null);
        assert.ok(validateVideoAgentSettings({ ...normalized, analysisFeeMicrocredits: -1 }));
        assert.ok(validateVideoAgentSettings({ ...normalized, maxDurationSec: 0 }));
        assert.ok(validateVideoAgentSettings({ ...normalized, maxDurationSec: 121 }));
        assert.ok(validateVideoAgentSettings({ ...normalized, maxSegments: 0 }));
        assert.ok(validateVideoAgentSettings({ ...normalized, maxSegments: 16 }));
        assert.ok(validateVideoAgentSettings({ ...normalized, maxConcurrentRunsPerUser: 0 }));
        assert.ok(validateVideoAgentSettings({ ...normalized, maxConcurrentRunsPerUser: 11 }));
        assert.ok(
            validateVideoAgentSettings({
                ...normalized,
                modelConfigs: { bad: { recommended: false, maxSegmentMicrocredits: -1 } },
            }),
        );
        assert.deepEqual(normalizeVideoAgentModelConfigs(null), {});
    });

    it("normalizes all 3 knowledge kinds cleanly with independent override flags", () => {
        assert.deepEqual([...VIDEO_KNOWLEDGE_KINDS], ["model", "replication", "script"]);

        const modelItem = normalizeVideoKnowledgeItem(
            {
                id: "kling-v2",
                title: "Kling v2 指南",
                builtinContent: "default",
                effectiveContent: "override",
                overridden: true,
                enabled: false,
            },
            "model",
        );
        assert.equal(modelItem.kind, "model");
        assert.equal(modelItem.name, "Kling v2 指南");
        assert.equal(modelItem.defaultContent, "default");
        assert.equal(modelItem.content, "override");
        assert.equal(modelItem.hasOverride, true);
        assert.equal(modelItem.enabled, false);

        const repItem = normalizeVideoKnowledgeItem({ id: "hook-rewrite", defaultContent: "d", content: "c", hasOverride: false }, "replication");
        assert.equal(repItem.kind, "replication");
        assert.equal(repItem.hasOverride, false);
        assert.equal(repItem.enabled, true);

        const scriptItem = normalizeVideoKnowledgeItem({ id: "director:pain-point", kind: "script", name: "痛点法", category: "directorMethod", defaultContent: "d", content: "c", hasOverride: true }, "script");
        assert.equal(scriptItem.kind, "script");
        assert.equal(scriptItem.category, "directorMethod");
        assert.equal(scriptItem.hasOverride, true);
    });

    it("normalizes period status counts and classifies 6-field cancel receipts accurately", () => {
        assert.deepEqual(normalizeVideoAgentStatusCounts({ total: 10, succeeded: 6, failed: 1 }), {
            total: 10,
            succeeded: 6,
            failed: 1,
            canceled: 0,
            running: 0,
        });

        const clean = normalizeVideoAgentCancelReceipt({ terminatedCount: 1, refundedOrderCount: 1 });
        assert.deepEqual(clean, {
            terminatedCount: 1,
            cancelPendingCount: 0,
            cancelFailedCount: 0,
            refundedOrderCount: 1,
            uncertainOrderCount: 0,
            failedItems: [],
        });
        assert.equal(classifyVideoAgentCancelReceipt(clean), "success");

        const pending = normalizeVideoAgentCancelReceipt({ cancelPendingCount: 1, uncertainOrderCount: 1 });
        assert.equal(classifyVideoAgentCancelReceipt(pending), "warning");

        const failed = normalizeVideoAgentCancelReceipt({ cancelFailedCount: 1, failedItems: ["run-1: timeout"] });
        assert.equal(classifyVideoAgentCancelReceipt(failed), "error");
    });

    it("identifies cancelable task statuses accurately", () => {
        assert.equal(isVideoAgentTaskCancelable("pending"), true);
        assert.equal(isVideoAgentTaskCancelable("queued"), true);
        assert.equal(isVideoAgentTaskCancelable("running"), true);
        assert.equal(isVideoAgentTaskCancelable("succeeded"), false);
        assert.equal(isVideoAgentTaskCancelable("completed"), false);
        assert.equal(isVideoAgentTaskCancelable("failed"), false);
        assert.equal(isVideoAgentTaskCancelable("canceled"), false);
        assert.equal(isVideoAgentTaskCancelable(undefined), false);
    });

    it("wires all 6 sections to real backend APIs without banned patterns or stale placeholders", () => {
        const routesSrc = readWebFile("src/routes/commerce-admin-routes.tsx");
        assert.ok(routesSrc.includes('import("@/pages/admin/video-agent")'));
        assert.equal(routesSrc.includes("CommerceRoutePlaceholder"), false);

        const knowledgeSrc = readWebFile("src/pages/admin/video-agent/knowledge-section.tsx");
        assert.equal(knowledgeSrc.includes("后端接口待补齐"), false);
        assert.equal(knowledgeSrc.includes("只读目录"), false);
        assert.equal(knowledgeSrc.includes("getShopScriptCatalog"), false);
        assert.ok(knowledgeSrc.includes('listAdminVideoAgentKnowledge("model"'));
        assert.ok(knowledgeSrc.includes('listAdminVideoAgentKnowledge("replication"'));
        assert.ok(knowledgeSrc.includes('listAdminVideoAgentKnowledge("script"'));

        const featuresSrc = readWebFile("src/pages/admin/video-agent/features-section.tsx");
        assert.equal(featuresSrc.includes("假开关"), false);
        for (const field of ["linkParsingEnabled", "ocrEnabled", "voiceCloningEnabled", "comparisonExportEnabled", "maxConcurrentRunsPerUser"]) {
            assert.ok(featuresSrc.includes(field), `features-section.tsx missing ${field}`);
        }

        const modelsSrc = readWebFile("src/pages/admin/video-agent/video-models-section.tsx");
        assert.equal(modelsSrc.includes("listAdminAllChannelModels"), false);
        assert.equal(modelsSrc.includes("customModelId"), false);
        assert.ok(modelsSrc.includes("maxSegmentMicrocredits"));

        const analysisSrc = readWebFile("src/pages/admin/video-agent/analysis-voice-section.tsx");
        for (const field of ["analysisLogicalModelId", "scriptLogicalModelId", "ttsLogicalModelId", "voiceCloneChannelModelId", "defaultVoiceId", "analysisSystemPrompt"]) {
            assert.ok(analysisSrc.includes(field), `analysis-voice-section.tsx missing ${field}`);
        }

        const overviewSrc = readWebFile("src/pages/admin/video-agent/overview-section.tsx");
        assert.ok(overviewSrc.includes("overview?.today"));
        assert.ok(overviewSrc.includes("overview?.last7Days"));

        const tasksSrc = readWebFile("src/pages/admin/video-agent/tasks-section.tsx");
        assert.ok(tasksSrc.includes('useState<TasksViewTab>("run")'));
        assert.equal(tasksSrc.includes("Math.max(runsTotal"), false);
        assert.equal(tasksSrc.includes("页内上限"), false);
        assert.equal(tasksSrc.includes('value: "all", label: `全部'), false);
        assert.ok(tasksSrc.includes("kind: activeTaskKind"));
        assert.ok(tasksSrc.includes("复刻运行 (${runsTotal})"));
        assert.ok(tasksSrc.includes("参考分析 (${analysesTotal})"));
        assert.ok(tasksSrc.includes("抖音成片 (${clipsTotal})"));
        assert.ok(tasksSrc.includes('itemLabel="条"'));
        assert.ok(tasksSrc.includes("getAdminVideoAgentTask"));
        assert.ok(tasksSrc.includes("billingOrders"));
        assert.ok(tasksSrc.includes("resolveAdminBillingOrder"));
        assert.ok(tasksSrc.includes("terminatedCount"));
        assert.ok(tasksSrc.includes("cancelPendingCount"));
        assert.ok(tasksSrc.includes("cancelFailedCount"));
        assert.ok(tasksSrc.includes("refundedOrderCount"));
        assert.ok(tasksSrc.includes("uncertainOrderCount"));
        assert.ok(tasksSrc.includes("failedItems"));

        const files = [
            "src/services/api/admin-video-agent.ts",
            "src/pages/admin/video-agent/index.tsx",
            "src/pages/admin/video-agent/shared.tsx",
            "src/pages/admin/video-agent/overview-section.tsx",
            "src/pages/admin/video-agent/features-section.tsx",
            "src/pages/admin/video-agent/analysis-voice-section.tsx",
            "src/pages/admin/video-agent/video-models-section.tsx",
            "src/pages/admin/video-agent/knowledge-section.tsx",
            "src/pages/admin/video-agent/tasks-section.tsx",
        ];
        for (const file of files) {
            const src = readWebFile(file);
            assert.equal(/meiye|美业|\bMye\b/i.test(src), false, `Unexpected legacy brand string in ${file}`);
            assert.equal(/Modal\.confirm/.test(src), false, `Forbidden static Modal.confirm in ${file}`);
            assert.equal(/from\s+["']axios["']/.test(src), false, `Forbidden axios import in ${file}`);
            assert.equal(/request\s*\(\s*apiClient/.test(src), false, `Forbidden request(apiClient.*) in ${file}`);
            assert.equal(/import\s*\{[^}]*\bEmpty\b[^}]*\}\s*from\s*["']antd["']/.test(src), false, `Forbidden antd Empty import in ${file}`);
        }
    });
});
