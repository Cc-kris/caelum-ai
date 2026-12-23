import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ShopDetailExecution } from "@/services/api/shop-detail";
import { isInFlightExecutionStatus, mergeExecutionsIntoScreens, resolveShopDetailPreset, type DetailScreenItem } from "./detail-types";

function makeScreen(id: string, override: Partial<DetailScreenItem> = {}): DetailScreenItem {
    return {
        id,
        imageType: "core_feature",
        platform: "taobao",
        language: "zh-CN",
        goal: `屏 ${id}`,
        title: `屏 ${id}`,
        theme: "",
        composition: "",
        mainVisual: "",
        verifiedClaims: "",
        copy: "",
        sellingPoints: [],
        needText: true,
        lighting: "",
        fidelity: "",
        prompt: "",
        negativePrompt: "",
        imageModel: "",
        ratio: "3:4",
        resolution: "1k",
        ...override,
    };
}

function makeExec(id: string, pageId: string, override: Partial<ShopDetailExecution> = {}): ShopDetailExecution {
    return {
        id,
        userId: "u1",
        projectId: "p1",
        pageId,
        sourceModule: "shop_detail",
        status: "pending",
        unitMicrocredits: 1000,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        ...override,
    };
}

describe("shop-detail execution merge and preset helpers", () => {
    it("detects pending executions as in-flight even without taskId", () => {
        assert.equal(isInFlightExecutionStatus("pending"), true);
        assert.equal(isInFlightExecutionStatus("queued"), true);
        assert.equal(isInFlightExecutionStatus("running"), true);
        assert.equal(isInFlightExecutionStatus("succeeded"), false);
        assert.equal(isInFlightExecutionStatus("failed"), false);
        assert.equal(isInFlightExecutionStatus("canceled"), false);

        const screens = [makeScreen("page-1")];
        const result = mergeExecutionsIntoScreens(screens, [makeExec("exec-1", "page-1", { status: "pending", taskId: "" })]);
        assert.equal(result.hasInFlight, true);
        assert.equal(result.changed, true);
        assert.equal(result.screens[0].execution?.status, "pending");
    });

    it("selects latest execution per pageId, triggers preview rehydration on new resourceId, and surfaces failure errors", () => {
        const screens = [makeScreen("page-1", { resourceId: "old-res", previewUrl: "https://old.example/1.png" }), makeScreen("page-2")];
        const execs: ShopDetailExecution[] = [
            makeExec("e1-old", "page-1", { status: "succeeded", resourceId: "old-res", updatedAt: "2026-01-01T00:01:00Z" }),
            makeExec("e1-new", "page-1", { status: "succeeded", taskId: "task-2", resourceId: "new-res", updatedAt: "2026-01-01T00:05:00Z" }),
            makeExec("e2-fail", "page-2", { status: "failed", taskId: "task-3", errorMessage: "上游超时", updatedAt: "2026-01-01T00:03:00Z" }),
        ];

        const merged = mergeExecutionsIntoScreens(screens, execs);
        assert.equal(merged.hasInFlight, false);
        assert.equal(merged.needsPreviewHydration, true);
        assert.equal(merged.screens[0].execution?.id, "e1-new");
        assert.equal(merged.screens[0].resourceId, "new-res");
        assert.equal(merged.screens[0].previewUrl, undefined);
        assert.equal(merged.screens[0].taskId, "task-2");
        assert.equal(merged.screens[1].execution?.status, "failed");
        assert.equal(merged.screens[1].errorMessage, "上游超时");
    });

    it("resolves valid presets and returns null for unknown keys", () => {
        const luxury = resolveShopDetailPreset("luxury-detail");
        assert.ok(luxury);
        assert.equal(luxury.ratio, "3:4");
        assert.equal(luxury.resolution, "2k");

        const drink = resolveShopDetailPreset("drink-poster");
        assert.ok(drink);
        assert.equal(drink.category, "食品饮品");

        assert.equal(resolveShopDetailPreset("does-not-exist"), null);
        assert.equal(resolveShopDetailPreset(""), null);
    });
});
