import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { SHOP_QUICK_ACTIONS, SHOWCASE_SAMPLES, VIDEO_THEATER_ITEMS } from "./shop-home-data";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(currentDir, "../../../../public");

function collectLocalAssetPaths(): Array<{ source: string; url: string }> {
    const entries: Array<{ source: string; url: string }> = [];
    for (const action of SHOP_QUICK_ACTIONS) {
        if (action.cover?.startsWith("/")) entries.push({ source: `SHOP_QUICK_ACTIONS[${action.id}].cover`, url: action.cover });
    }
    for (const sample of SHOWCASE_SAMPLES) {
        if (sample.imageUrl.startsWith("/")) entries.push({ source: `SHOWCASE_SAMPLES[${sample.id}].imageUrl`, url: sample.imageUrl });
    }
    for (const video of VIDEO_THEATER_ITEMS) {
        if (video.posterUrl.startsWith("/")) entries.push({ source: `VIDEO_THEATER_ITEMS[${video.id}].posterUrl`, url: video.posterUrl });
    }
    return entries;
}

describe("shop-home-data static assets", () => {
    it("all local '/' asset URLs exist under web/public/", () => {
        const assets = collectLocalAssetPaths();
        assert.ok(assets.length > 0, "expected local static asset URLs in shop-home-data.ts");
        const missing = assets.filter(({ url }) => {
            const cleanUrl = url.split("?")[0].split("#")[0];
            const absolutePath = path.join(publicDir, cleanUrl.replace(/^\/+/, ""));
            return !existsSync(absolutePath);
        });
        assert.deepEqual(missing, [], `missing public assets: ${missing.map((item) => `${item.source} -> ${item.url}`).join(", ")}`);
    });

    it("does not reference legacy missing sample paths", () => {
        const urls = collectLocalAssetPaths().map((item) => item.url);
        assert.equal(
            urls.some((url) => url.startsWith("/commerce/examples/") || url.startsWith("/ecommerce-models/")),
            false,
        );
    });
});
