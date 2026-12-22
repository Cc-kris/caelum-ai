import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import { ADMIN_BILLING_RESOLVE_ROUTE, ADMIN_VIDEO_AGENT_SECTIONS, VIDEO_AGENT_ENV_PROBES, isAdminVideoAgentSection, isVideoAgentTaskCancelable, normalizeVideoAgentSettings, validateVideoAgentSettings } from "../src/services/api/admin-video-agent";

const webRoot = resolve(import.meta.dir, "..");
const readWebFile = (relativePath: string) => readFileSync(resolve(webRoot, relativePath), "utf8");

describe("CE-048 admin video-agent API helpers and contract", () => {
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

    it("defines the 6 core environment health probes and canonical billing resolve route", () => {
        assert.deepEqual(
            VIDEO_AGENT_ENV_PROBES.map((probe) => probe.id),
            ["ffmpeg", "chromium", "tesseract", "whisper", "sandbase", "webSearch"],
        );
        for (const probe of VIDEO_AGENT_ENV_PROBES) {
            assert.ok(probe.label.trim().length > 0);
            assert.ok(probe.missingImpact.trim().length > 0);
        }
        assert.equal(ADMIN_BILLING_RESOLVE_ROUTE, "/api/admin/billing-orders/:id/resolve");
    });

    it("normalizes and validates video-agent settings bounds", () => {
        const normalized = normalizeVideoAgentSettings({
            analysisFeeMicrocredits: -500,
            maxDurationSec: 999,
            maxSegments: 99,
            comparisonLayout: "top_bottom",
            enabledModels: [" m1 ", "m1", "", "m2"],
        });
        assert.equal(normalized.analysisFeeMicrocredits, 0);
        assert.equal(normalized.maxDurationSec, 120);
        assert.equal(normalized.maxSegments, 15);
        assert.equal(normalized.comparisonLayout, "top_bottom");
        assert.deepEqual(normalized.enabledModels, ["m1", "m2"]);

        assert.equal(validateVideoAgentSettings(normalized), null);
        assert.ok(validateVideoAgentSettings({ ...normalized, analysisFeeMicrocredits: -1 }));
        assert.ok(validateVideoAgentSettings({ ...normalized, maxDurationSec: 0 }));
        assert.ok(validateVideoAgentSettings({ ...normalized, maxDurationSec: 121 }));
        assert.ok(validateVideoAgentSettings({ ...normalized, maxSegments: 0 }));
        assert.ok(validateVideoAgentSettings({ ...normalized, maxSegments: 16 }));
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

    it("mounts the real AdminVideoAgentPage without banned APIs or legacy brand terms", () => {
        const routesSrc = readWebFile("src/routes/commerce-admin-routes.tsx");
        assert.ok(routesSrc.includes('import("@/pages/admin/video-agent")'));
        assert.equal(routesSrc.includes("CommerceRoutePlaceholder"), false);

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
            assert.equal(/axios\.create/.test(src), false, `Forbidden axios.create in ${file}`);
            assert.equal(/request\s*\(\s*apiClient/.test(src), false, `Forbidden request(apiClient.*) in ${file}`);
            assert.equal(/import\s*\{[^}]*\bEmpty\b[^}]*\}\s*from\s*["']antd["']/.test(src), false, `Forbidden antd Empty import in ${file}`);
        }
    });
});
