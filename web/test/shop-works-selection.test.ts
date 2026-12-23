import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseIncomingMarketingMedia } from "../src/lib/marketing-navigation";
import { buildMarketingHandoffUrl, validateClipSelection, validateMarketingSelection, type ShopWorkSelectionCandidate } from "../src/pages/shop/works/selection-guard";

function makeImage(index: number): ShopWorkSelectionCandidate {
    return {
        id: `img-${index}`,
        sourceType: "shop_image",
        workType: "image",
        resourceId: `res-img-${index}`,
        title: `主图 ${index}`,
    };
}

function makeVideo(index: number, sourceType: "video_replication" | "shop_clip" = "shop_clip"): ShopWorkSelectionCandidate {
    return {
        id: `vid-${index}`,
        sourceType,
        workType: sourceType === "shop_clip" ? "clip" : "replication",
        resourceId: `res-vid-${index}`,
        durationMs: 12_000,
        title: `视频 ${index}`,
    };
}

describe("CE-047 shop works marketing handoff selection guard", () => {
    it("allows 9 images with zero videos", () => {
        const items = Array.from({ length: 9 }, (_, i) => makeImage(i + 1));
        const result = validateMarketingSelection(items);
        assert.equal(result.allowed, true);
        assert.equal(result.code, "ok");
        assert.equal(result.mediaKind, "image");
        assert.equal(result.imageCount, 9);
        assert.equal(result.videoCount, 0);
        assert.equal(result.mediaResourceIds.length, 9);
        const url = buildMarketingHandoffUrl(result.mediaResourceIds, { kind: "image", source: "shop_works" });
        const parsedUrl = new URL(url, "http://local");
        assert.equal(parsedUrl.searchParams.has("mediaResourceIds"), false);
        const incoming = parseIncomingMarketingMedia(parsedUrl.searchParams, null);
        assert.ok(incoming);
        assert.equal(incoming.kind, "image");
        assert.deepEqual(incoming.resourceIds, result.mediaResourceIds);
        assert.equal(incoming.source, "shop_works");
        assert.equal(incoming.truncatedCount, 0);
    });

    it("blocks 10 images", () => {
        const items = Array.from({ length: 10 }, (_, i) => makeImage(i + 1));
        const result = validateMarketingSelection(items);
        assert.equal(result.allowed, false);
        assert.equal(result.code, "too_many_images");
        assert.ok(result.reason && result.reason.includes("9"));
    });

    it("allows 1 video with zero images", () => {
        const result = validateMarketingSelection([makeVideo(1, "video_replication")]);
        assert.equal(result.allowed, true);
        assert.equal(result.code, "ok");
        assert.equal(result.mediaKind, "video");
        assert.deepEqual(result.mediaResourceIds, ["res-vid-1"]);
        const url = buildMarketingHandoffUrl(result.mediaResourceIds, { kind: "video", source: "shop_works" });
        const parsedUrl = new URL(url, "http://local");
        assert.equal(parsedUrl.searchParams.has("mediaResourceIds"), false);
        const incoming = parseIncomingMarketingMedia(parsedUrl.searchParams, null);
        assert.ok(incoming);
        assert.equal(incoming.kind, "video");
        assert.deepEqual(incoming.resourceIds, ["res-vid-1"]);
        assert.equal(incoming.source, "shop_works");
        assert.equal(incoming.truncatedCount, 0);
    });

    it("blocks 2 videos", () => {
        const result = validateMarketingSelection([makeVideo(1, "video_replication"), makeVideo(2, "shop_clip")]);
        assert.equal(result.allowed, false);
        assert.equal(result.code, "too_many_videos");
        assert.ok(result.reason && result.reason.includes("1"));
    });

    it("blocks mixed selection of 1 image + 1 video", () => {
        const result = validateMarketingSelection([makeImage(1), makeVideo(1)]);
        assert.equal(result.allowed, false);
        assert.equal(result.code, "mixed");
        assert.ok(result.reason && result.reason.includes("混选"));
    });

    it("blocks empty selection, batch items, and items missing resourceId", () => {
        assert.equal(validateMarketingSelection([]).code, "empty");
        assert.equal(validateMarketingSelection([{ id: "b-1", sourceType: "shop_batch", workType: "batch", title: "批次" }]).code, "unsupported");
        assert.equal(validateMarketingSelection([{ id: "c-1", sourceType: "shop_clip", workType: "clip", title: "未渲染成片" }]).code, "missing_resource");
    });

    it("uses mergedResourceId fallback for video replication runs", () => {
        const result = validateMarketingSelection([{ id: "vr-1", sourceType: "video_replication", workType: "replication", mergedResourceId: "res-merged-1", title: "复刻成片" }]);
        assert.equal(result.allowed, true);
        assert.deepEqual(result.mediaResourceIds, ["res-merged-1"]);
    });

    it("validates clip studio import selection and preserves real or pending durationMs", () => {
        assert.equal(validateClipSelection([]).allowed, true);
        const withDuration = validateClipSelection([makeVideo(1), makeVideo(2)]);
        assert.equal(withDuration.allowed, true);
        assert.equal(withDuration.clips[0]?.durationMs, 12_000);
        const missingDuration = validateClipSelection([
            {
                id: "vid-unknown",
                sourceType: "video_replication",
                workType: "replication",
                resourceId: "res-vid-unknown",
                title: "待探测时长视频",
            },
        ]);
        assert.equal(missingDuration.allowed, true);
        assert.equal(missingDuration.clips[0]?.durationMs, 0);
        assert.equal(validateClipSelection([makeImage(1)]).allowed, false);
        assert.equal(validateClipSelection(Array.from({ length: 11 }, (_, i) => makeVideo(i + 1))).allowed, false);
    });
});
