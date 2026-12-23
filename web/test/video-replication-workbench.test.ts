import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import { computeCompareSeekTargets, computeCompareSyncPlan, extractPackageVerifiedFromProject, mapScriptProjectToSegments, resolveMergeFeedback } from "../src/pages/shop/video/video-helpers";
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
    });

    it("contains zero forbidden axios imports or legacy brand strings", () => {
        for (const file of files) {
            const source = readWebFile(file);
            assert.doesNotMatch(source, /\bfrom\s+["']axios["']/);
            assert.doesNotMatch(source, /meiye|美业|\bMye\b/);
        }
    });
});
