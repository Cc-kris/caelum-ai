import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { normalizeAdminLogicalModel, type AdminLogicalModel } from "../src/services/api/logical-models";
import { CapabilitySummary } from "../src/pages/admin/logical-models/model-routing-capabilities";

function legacyModel() {
    return {
        id: "model-1",
        code: "seedance",
        name: "Seedance",
        description: "",
        capability: "video",
        sortOrder: 0,
        pricePolicy: "channel",
        billingMode: "fixed_request",
        unitPriceMicrocredits: 0,
        inputPriceMicrocredits: 0,
        outputPriceMicrocredits: 0,
        cachedPriceMicrocredits: 0,
        capabilitySpec: { version: 1, capability: "video" },
        enabled: true,
        activeRevisionId: "revision-1",
        revisionVersion: 1,
        available: false,
    } as AdminLogicalModel;
}

describe("后台前台模型响应归一化", () => {
    test("兼容旧响应中缺失的集合字段", () => {
        const model = normalizeAdminLogicalModel(legacyModel());

        expect(model.routes).toEqual([]);
        expect(model.priceTiers).toEqual([]);
        expect(model.legacyModelIds).toEqual([]);
        expect(model.capabilityProfiles).toEqual([]);
        expect(model.defaultOptions).toEqual({});
    });

    test("保留当前响应中的线路和价格档", () => {
        const input = legacyModel();
        input.routes = [{ id: "route-1" } as AdminLogicalModel["routes"][number]];
        input.priceTiers = [{ selector: { resolution: "720p" } } as AdminLogicalModel["priceTiers"][number]];

        const model = normalizeAdminLogicalModel(input);

        expect(model.routes).toHaveLength(1);
        expect(model.priceTiers).toHaveLength(1);
    });

    test("归一化损坏或空 capabilitySpec（闭环 Issue #64）", () => {
        const input = {
            ...legacyModel(),
            capability: "image" as const,
            capabilitySpec: { version: 0, capability: "" } as unknown as AdminLogicalModel["capabilitySpec"],
        };
        const normalized = normalizeAdminLogicalModel(input);
        expect(normalized.capabilitySpec).toEqual({
            version: 1,
            capability: "image",
            operations: [],
            inputs: {},
            options: {},
        });

        const missing = { ...legacyModel(), capability: "audio" as const, capabilitySpec: undefined as unknown as AdminLogicalModel["capabilitySpec"] };
        expect(normalizeAdminLogicalModel(missing).capabilitySpec).toEqual({
            version: 1,
            capability: "audio",
            operations: [],
            inputs: {},
            options: {},
        });
    });

    test("CapabilitySummary 面对空、非法或原型链键名 capability 不抛异常", () => {
        const htmlEmpty = renderToStaticMarkup(createElement(CapabilitySummary, { spec: { version: 0, capability: "" } as unknown as AdminLogicalModel["capabilitySpec"] }));
        expect(htmlEmpty).toContain("基础能力");

        const htmlMissing = renderToStaticMarkup(createElement(CapabilitySummary, { spec: undefined }));
        expect(htmlMissing).toContain("基础能力");

        const htmlProto = renderToStaticMarkup(createElement(CapabilitySummary, { spec: { version: 1, capability: "constructor" } as unknown as AdminLogicalModel["capabilitySpec"] }));
        expect(htmlProto).toContain("基础能力");

        const htmlToString = renderToStaticMarkup(createElement(CapabilitySummary, { spec: { version: 1, capability: "toString" } as unknown as AdminLogicalModel["capabilitySpec"] }));
        expect(htmlToString).toContain("基础能力");
    });
});
