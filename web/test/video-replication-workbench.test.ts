import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import {
    buildMergeRunPayload,
    buildQuoteRequestSignature,
    computeCompareSeekTargets,
    computeCompareSyncPlan,
    evaluateLaunchQuoteGuard,
    extractPackageVerifiedFromProject,
    isRunBelongsToProject,
    mapScriptProjectToSegments,
    resolveMergeFeedback,
    resolveSegmentsAfterReferenceImport,
} from "../src/pages/shop/video/video-helpers";
import { shouldReconnectVideoReplicationStream } from "../src/services/api/video-replication";

const webRoot = resolve(import.meta.dir, "..");
const readWebFile = (relativePath: string) => readFileSync(resolve(webRoot, relativePath), "utf8");

describe("GAP-F2 video replication helpers", () => {
    it("maps script productInfoJson and shotsJson into sequential segment drafts", () => {
        const result = mapScriptProjectToSegments(
            {
                id: "sp-1",
                title: "春夏防晒衣脚本",
                productInfoJson: JSON.stringify({
                    name: "冰丝凉感防晒衣",
                    category: "服饰",
                    sellingPoints: ["UPF50+", "透气速干"],
                    priceOrPromo: "限时 99 元",
                    targetAudience: "通勤女生",
                    notes: "重点展示冰丝垂感",
                }),
                shotsJson: JSON.stringify([
                    { index: 1, title: "开场钩子", durationSec: 3.5, shotSize: "近景", visual: "阳光街头", action: "抬手遮阳", dialogue: "大太阳出门不怕晒" },
                    { index: 2, title: "面料特写", durationSec: 4, shotSize: "特写", camera: "慢推", visual: "冰丝纹路", productFocus: "防晒指数吊牌", dialogue: "UPF50+ 凉感面料" },
                    { index: 3, title: "全景收尾", durationSec: 5, shotSize: "全景", action: "转身展示版型", dialogue: "限时 99 元带走", notes: "左下角挂车" },
                ]),
            },
            { maxSegments: 10, maxDurationSec: 60, defaultModelId: "video-pro", defaultProductResourceId: "res-img-1" },
        );

        assert.equal(result.productName, "冰丝凉感防晒衣");
        assert.deepEqual(result.sellingPoints, ["UPF50+", "透气速干"]);
        assert.match(result.packageSummary, /冰丝凉感防晒衣/);
        assert.match(result.packageSummary, /UPF50\+/);
        assert.equal(result.totalShots, 3);
        assert.equal(result.truncatedCount, 0);
        assert.equal(result.totalDurationSec, 12.5);
        assert.deepEqual(result.warnings, []);
        assert.equal(result.segments.length, 3);

        assert.equal(result.segments[0].startSec, 0);
        assert.equal(result.segments[0].endSec, 3.5);
        assert.equal(result.segments[0].shotType, "medium_close");
        assert.equal(result.segments[0].scriptText, "大太阳出门不怕晒");
        assert.equal(result.segments[0].videoModelId, "video-pro");
        assert.equal(result.segments[0].productResourceId, "res-img-1");
        assert.match(result.segments[0].prompt, /开场钩子/);
        assert.match(result.segments[0].prompt, /抬手遮阳/);

        assert.equal(result.segments[1].startSec, 3.5);
        assert.equal(result.segments[1].endSec, 7.5);
        assert.equal(result.segments[1].shotType, "close_up");
        assert.match(result.segments[1].prompt, /慢推/);
        assert.match(result.segments[1].prompt, /防晒指数吊牌/);

        assert.equal(result.segments[2].startSec, 7.5);
        assert.equal(result.segments[2].endSec, 12.5);
        assert.equal(result.segments[2].shotType, "wide");
        assert.match(result.segments[2].prompt, /左下角挂车/);
    });

    it("warns explicitly instead of silently dropping shots over effective maxSegments and maxDurationSec", () => {
        const shots = Array.from({ length: 5 }, (_, i) => ({
            index: i + 1,
            title: `镜头 ${i + 1}`,
            durationSec: 6,
            shotSize: "中景",
            visual: `画面 ${i + 1}`,
            dialogue: `台词 ${i + 1}`,
        }));

        const result = mapScriptProjectToSegments(
            {
                id: "sp-long",
                title: "超长剧本",
                shotsJson: JSON.stringify(shots),
            },
            { maxSegments: 3, maxDurationSec: 15 },
        );

        assert.equal(result.totalShots, 5);
        assert.equal(result.segments.length, 3);
        assert.equal(result.truncatedCount, 2);
        assert.equal(result.totalDurationSec, 18);
        assert.equal(result.warnings.length, 2);
        assert.match(result.warnings[0], /5 个镜头.*上限 3 段.*剩余 2 个镜头/);
        assert.match(result.warnings[1], /18s.*上限 15s/);
    });

    it("aligns compare player strictly by currentTime seconds by default with 0.25s drift threshold", () => {
        const seekSeconds = computeCompareSeekTargets("seconds", 0.5, 30, 20);
        assert.equal(seekSeconds.timelineTime, 10);
        assert.equal(seekSeconds.targetSourceTime, 10);
        assert.equal(seekSeconds.targetResultTime, 10);

        const withinDrift = computeCompareSyncPlan({
            mode: "seconds",
            sourceDuration: 30,
            resultDuration: 20,
            sourceTime: 10.2,
            resultTime: 10,
            anchor: "result",
        });
        assert.equal(withinDrift.timelineDuration, 20);
        assert.equal(withinDrift.targetSourceTime, 10);
        assert.equal(withinDrift.shouldCorrectSource, false);
        assert.equal(withinDrift.reachedEnd, false);

        const beyondDrift = computeCompareSyncPlan({
            mode: "seconds",
            sourceDuration: 30,
            resultDuration: 20,
            sourceTime: 10.35,
            resultTime: 10,
            anchor: "result",
        });
        assert.equal(beyondDrift.shouldCorrectSource, true);
        assert.equal(beyondDrift.targetSourceTime, 10);

        const endPlan = computeCompareSyncPlan({
            mode: "seconds",
            sourceDuration: 30,
            resultDuration: 20,
            sourceTime: 19.98,
            resultTime: 19.98,
            anchor: "result",
        });
        assert.equal(endPlan.reachedEnd, true);

        const seekRatio = computeCompareSeekTargets("ratio", 0.5, 30, 20);
        assert.equal(seekRatio.targetSourceTime, 15);
        assert.equal(seekRatio.targetResultTime, 10);

        const ratioPlan = computeCompareSyncPlan({
            mode: "ratio",
            sourceDuration: 30,
            resultDuration: 20,
            sourceTime: 12,
            resultTime: 10,
            anchor: "result",
        });
        assert.equal(ratioPlan.fraction, 0.5);
        assert.equal(ratioPlan.targetSourceTime, 15);
        assert.equal(ratioPlan.shouldCorrectSource, true);
    });

    it("keeps SSE reconnecting when a regenerated run is active despite historical terminal events", () => {
        assert.equal(
            shouldReconnectVideoReplicationStream({
                aborted: false,
                follow: false,
                sawTerminalEvent: true,
                runStatus: "running",
            }),
            true,
        );
        assert.equal(
            shouldReconnectVideoReplicationStream({
                aborted: false,
                follow: true,
                sawTerminalEvent: true,
                runStatus: "pending",
            }),
            true,
        );
        assert.equal(
            shouldReconnectVideoReplicationStream({
                aborted: false,
                follow: true,
                sawTerminalEvent: true,
                runStatus: "succeeded",
            }),
            false,
        );
        assert.equal(
            shouldReconnectVideoReplicationStream({
                aborted: false,
                follow: true,
                sawTerminalEvent: true,
                runStatus: "failed",
            }),
            false,
        );
        assert.equal(
            shouldReconnectVideoReplicationStream({
                aborted: true,
                follow: true,
                sawTerminalEvent: false,
                runStatus: "running",
            }),
            false,
        );
        assert.equal(
            shouldReconnectVideoReplicationStream({
                aborted: false,
                follow: true,
                sawTerminalEvent: false,
            }),
            true,
        );
        assert.equal(
            shouldReconnectVideoReplicationStream({
                aborted: false,
                follow: true,
                sawTerminalEvent: true,
            }),
            false,
        );
    });

    it("reads packageVerified strictly from backend boolean or briefJson", () => {
        assert.equal(extractPackageVerifiedFromProject({ packageVerified: false, briefJson: JSON.stringify({ packageVerified: true }) }), false);
        assert.equal(extractPackageVerifiedFromProject({ packageVerified: true, briefJson: "{}" }), true);
        assert.equal(extractPackageVerifiedFromProject({ briefJson: JSON.stringify({ packageVerified: true }) }), true);
        assert.equal(extractPackageVerifiedFromProject({ briefJson: JSON.stringify({ scriptProjectId: "sp-1" }) }), false);
        assert.equal(extractPackageVerifiedFromProject({ briefJson: "invalid-json" }), false);
    });

    it("distinguishes merge succeeded, comparison failed, and comparison skipped feedback", () => {
        const ok = resolveMergeFeedback({ mergeStatus: "succeeded", comparisonStatus: "succeeded" });
        assert.equal(ok.level, "success");
        assert.equal(ok.hideComparisonDownload, false);
        assert.match(ok.message, /成片与并排对比/);

        const fail = resolveMergeFeedback({ mergeStatus: "succeeded", comparisonStatus: "failed", comparisonError: "ffmpeg timeout" });
        assert.equal(fail.level, "warning");
        assert.equal(fail.hideComparisonDownload, true);
        assert.match(fail.message, /合片成功，但并排对比生成失败：ffmpeg timeout/);

        const skipped = resolveMergeFeedback({ mergeStatus: "succeeded", comparisonStatus: "skipped" });
        assert.equal(skipped.level, "success");
        assert.equal(skipped.hideComparisonDownload, true);
        assert.match(skipped.message, /跳过并排对比/);
    });

    it("preserves script and custom segments on reference video import and flags duration mismatch", () => {
        const scriptSegs = [
            {
                key: "script-0",
                segmentIndex: 0,
                startSec: 0,
                endSec: 4,
                shotType: "close_up",
                prompt: "特写防晒衣面料",
                scriptText: "冰丝凉感",
                productResourceId: "img-1",
                padProductImage: true,
                videoModelId: "model-a",
            },
            {
                key: "script-1",
                segmentIndex: 1,
                startSec: 4,
                endSec: 10,
                shotType: "medium",
                prompt: "模特转身展示",
                scriptText: "UPF50+ 透气",
                productResourceId: "img-1",
                padProductImage: true,
                videoModelId: "model-a",
            },
        ];

        const keptWithWarning = resolveSegmentsAfterReferenceImport({
            currentSource: "script",
            currentSegments: scriptSegs,
            referenceDurationMs: 25_000,
            productName: "防晒衣",
            defaultModelId: "model-a",
        });
        assert.equal(keptWithWarning.preserved, true);
        assert.equal(keptWithWarning.nextSource, "script");
        assert.deepEqual(keptWithWarning.nextSegments, scriptSegs);
        assert.match(keptWithWarning.durationWarning || "", /剧本分镜.*10s.*25s/);

        const keptWithoutWarning = resolveSegmentsAfterReferenceImport({
            currentSource: "script",
            currentSegments: scriptSegs,
            referenceDurationMs: 10_500,
        });
        assert.equal(keptWithoutWarning.preserved, true);
        assert.equal(keptWithoutWarning.durationWarning, null);

        const keptCustom = resolveSegmentsAfterReferenceImport({
            currentSource: "custom",
            currentSegments: scriptSegs,
            referenceDurationMs: 18_000,
        });
        assert.equal(keptCustom.preserved, true);
        assert.equal(keptCustom.nextSource, "custom");
        assert.match(keptCustom.durationWarning || "", /已编辑分镜.*10s.*18s/);

        const replacedDefault = resolveSegmentsAfterReferenceImport({
            currentSource: "default",
            currentSegments: scriptSegs,
            referenceDurationMs: 15_000,
            productName: "防晒衣",
            defaultModelId: "model-b",
        });
        assert.equal(replacedDefault.preserved, false);
        assert.equal(replacedDefault.nextSource, "default");
        assert.equal(replacedDefault.durationWarning, null);
        assert.notEqual(replacedDefault.nextSegments[0].prompt, scriptSegs[0].prompt);
    });

    it("validates Run ownership against the current projectId before selecting or subscribing SSE", () => {
        assert.equal(isRunBelongsToProject({ projectId: "proj-a" }, "proj-a"), true);
        assert.equal(isRunBelongsToProject({ projectId: "proj-b" }, "proj-a"), false);
        assert.equal(isRunBelongsToProject({ projectId: "" }, "proj-a"), false);
        assert.equal(isRunBelongsToProject({ projectId: "proj-a" }, ""), false);
        assert.equal(isRunBelongsToProject(null, "proj-a"), false);
    });

    it("omits layout in merge request payload when user has not explicitly picked a layout", () => {
        const autoPayload = buildMergeRunPayload({});
        assert.equal("layout" in autoPayload, false);
        assert.equal(autoPayload.leftLabel, "原片");
        assert.equal(autoPayload.rightLabel, "复刻");

        const pickedPayload = buildMergeRunPayload({ userSelectedLayout: "top_bottom" });
        assert.equal(pickedPayload.layout, "top_bottom");
    });

    it("matches quote signature against current config and blocks launch on missing/stale/failed quote", () => {
        const baseSegs = [
            { segmentIndex: 0, videoModelId: "m1", durationMs: 5000, productResourceId: "img-1" },
            { segmentIndex: 1, videoModelId: "m1", durationMs: 5000, productResourceId: "img-1" },
        ];
        const sigA = buildQuoteRequestSignature({ projectId: "proj-1", defaultVideoModelId: "m1", voiceId: "v1", segments: baseSegs });
        const sigB = buildQuoteRequestSignature({
            projectId: "proj-1",
            defaultVideoModelId: "m1",
            voiceId: "v1",
            segments: [baseSegs[0], { ...baseSegs[1], durationMs: 8000 }],
        });
        assert.notEqual(sigA, sigB);

        const validQuote = {
            taskCount: 2,
            totalMicrocredits: 2000,
            availableMicrocredits: 5000,
            sufficient: true,
        };

        assert.equal(
            evaluateLaunchQuoteGuard({
                hasProject: false,
                hasModel: true,
                hasSegments: true,
                quoteLoading: false,
                quoteError: null,
                quote: null,
                quoteSignature: "",
                currentSignature: sigA,
            }).ready,
            false,
        );

        const stale = evaluateLaunchQuoteGuard({
            hasProject: true,
            hasModel: true,
            hasSegments: true,
            quoteLoading: false,
            quoteError: null,
            quote: validQuote,
            quoteSignature: sigA,
            currentSignature: sigB,
        });
        assert.equal(stale.ready, false);
        assert.match(stale.reason || "", /配置已变更/);

        const loading = evaluateLaunchQuoteGuard({
            hasProject: true,
            hasModel: true,
            hasSegments: true,
            quoteLoading: true,
            quoteError: null,
            quote: validQuote,
            quoteSignature: sigA,
            currentSignature: sigA,
        });
        assert.equal(loading.ready, false);

        const failed = evaluateLaunchQuoteGuard({
            hasProject: true,
            hasModel: true,
            hasSegments: true,
            quoteLoading: false,
            quoteError: "网络超时",
            quote: null,
            quoteSignature: "",
            currentSignature: sigA,
        });
        assert.equal(failed.ready, false);
        assert.match(failed.reason || "", /网络超时/);

        const insufficient = evaluateLaunchQuoteGuard({
            hasProject: true,
            hasModel: true,
            hasSegments: true,
            quoteLoading: false,
            quoteError: null,
            quote: { ...validQuote, sufficient: false },
            quoteSignature: sigA,
            currentSignature: sigA,
        });
        assert.equal(insufficient.ready, false);
        assert.match(insufficient.reason || "", /余额|积分不足/);

        const ready = evaluateLaunchQuoteGuard({
            hasProject: true,
            hasModel: true,
            hasSegments: true,
            quoteLoading: false,
            quoteError: null,
            quote: validQuote,
            quoteSignature: sigA,
            currentSignature: sigA,
        });
        assert.equal(ready.ready, true);
        assert.equal(ready.reason, null);
    });
});

describe("GAP-F2 source red-line checks", () => {
    const files = [
        "src/services/api/video-replication.ts",
        "src/pages/shop/video/index.tsx",
        "src/pages/shop/video/segment-editor.tsx",
        "src/pages/shop/video/run-monitor-panel.tsx",
        "src/pages/shop/video/replication-compare-player.tsx",
        "src/pages/shop/video/video-helpers.ts",
    ];

    it("uses backend model catalog and capabilities instead of config channel list or admin-only health probe", () => {
        const indexSource = readWebFile("src/pages/shop/video/index.tsx");
        assert.ok(indexSource.includes("getVideoReplicationModels"));
        assert.ok(indexSource.includes("getVideoReplicationCapabilities"));
        assert.ok(!indexSource.includes("selectableModelsByCapability"));
        assert.ok(!indexSource.includes("getAdminVideoAgentEnvHealth"));
        assert.ok(!indexSource.includes("Boolean(p.packageText?.trim())"));
        assert.ok(indexSource.includes("sseGeneration"));
        assert.ok(indexSource.includes("entryInFlightRef"));
        assert.ok(indexSource.includes("resolveSegmentsAfterReferenceImport"));
        assert.ok(indexSource.includes("isRunBelongsToProject"));
        assert.ok(indexSource.includes("buildMergeRunPayload"));
        assert.ok(indexSource.includes("quoteSeqRef"));
        assert.ok(indexSource.includes("capabilitiesReady"));
        assert.ok(indexSource.includes("ensureProjectSavedRef.current"));
    });

    it("contains zero forbidden axios imports or legacy brand strings", () => {
        for (const file of files) {
            const source = readWebFile(file);
            assert.doesNotMatch(source, /\bfrom\s+["']axios["']/);
            assert.doesNotMatch(source, /meiye|美业|\bMye\b/);
        }
    });
});
