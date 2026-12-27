import { describe, expect, test } from "bun:test";

import { logicalModelCatalogChannels } from "../src/lib/user-session";
import { groupModelsForPicker } from "../src/lib/model-picker-groups";
import type { CapabilitySpec, PublicLogicalModel } from "../src/services/api/logical-models";
import { defaultConfig, normalizeConfigSnapshot, PUBLIC_MODEL_CATALOG_ID, selectableModelsByCapability } from "../src/stores/use-config-store";

function spec(capability: CapabilitySpec["capability"], overrides: Partial<CapabilitySpec> = {}): CapabilitySpec {
    return { version: 1, capability, ...overrides };
}

function logicalModel(overrides: Partial<PublicLogicalModel> = {}): PublicLogicalModel {
    return {
        id: "logical-a",
        code: "seedream",
        name: "Seedream 4.0",
        description: "双供应商图片模型",
        capability: "image",
        sortOrder: 10,
        pricePolicy: "unified",
        billingMode: "fixed_request",
        unitPriceMicrocredits: 900_000,
        inputPriceMicrocredits: 1_000_000,
        outputPriceMicrocredits: 2_000_000,
        cachedPriceMicrocredits: 100_000,
        priceTiers: [
            {
                selector: { resolution: "2K" },
                resolution: "2K",
                videoSeconds: 0,
                billingMode: "fixed_request",
                unitPriceMicrocredits: 1_200_000,
                inputTokenPriceMicrocredits: 0,
                outputTokenPriceMicrocredits: 0,
                cachedTokenPriceMicrocredits: 0,
            },
        ],
        legacyModelIds: [],
        capabilitySpec: spec("image"),
        capabilityProfiles: [spec("image")],
        defaultOptions: { size: "2K" },
        available: true,
        ...overrides,
    };
}

describe("前台模型目录转换为前端渠道", () => {
    test("多个逻辑模型合并为一个平台渠道，模型按排序值排列", () => {
        const channels = logicalModelCatalogChannels([logicalModel({ id: "logical-b", code: "veo", name: "Veo 3", capability: "video", sortOrder: 20 }), logicalModel()]);

        expect(channels).toHaveLength(1);
        const [channel] = channels;
        expect(channel!.id).toBe(PUBLIC_MODEL_CATALOG_ID);
        expect(channel!.scope).toBe("system");
        expect(channel!.models).toEqual(["seedream", "veo"]);
    });

    test("模型成本带上逻辑模型标识、父目录 ID 与档位，供选择器按逻辑模型下单", () => {
        const capabilitySpec = spec("image", { inputs: { image: { min: 0, max: 3 } }, options: { size: { values: ["1:1", "16:9"] } } });
        const [channel] = logicalModelCatalogChannels([
            logicalModel({
                capabilitySpec,
                directoryCategoryId: "child-1",
                directoryCategoryName: "写实",
                directoryParentId: "root-1",
                directoryParentName: "生图",
            }),
        ]);
        const cost = channel!.modelCosts?.[0];

        expect(cost?.model).toBe("seedream");
        expect(cost?.displayName).toBe("Seedream 4.0");
        expect(cost?.logicalModelId).toBe("logical-a");
        expect(cost?.sortOrder).toBe(10);
        expect(cost?.directoryCategoryId).toBe("child-1");
        expect(cost?.directoryParentId).toBe("root-1");
        expect(cost?.capability).toBe("image");
        expect(cost?.capabilityConfig?.image?.references.maxImages).toBe(3);
        expect(cost?.capabilityConfig?.image?.size.values).toEqual(["1:1", "16:9"]);
        expect(cost?.logicalPriceTiers).toHaveLength(1);
        expect(cost?.logicalPriceTiers?.[0]?.unitPriceMicrocredits).toBe(1_200_000);
        expect(cost?.logicalCapabilityProfiles).toHaveLength(1);
        expect(cost?.defaultOptions).toEqual({ size: "2K" });
        // 标量价格用于旧配置兼容，取第一档价格。
        expect(cost?.unitPriceMicrocredits).toBe(1_200_000);
    });

    test("不可用模型不进入目录", () => {
        const channels = logicalModelCatalogChannels([logicalModel({ available: false })]);
        expect(channels).toEqual([]);
    });

    test("全链路排序严格遵循 sortOrder 升序（而非 ID 字典序）", () => {
        // ID 与 sortOrder 故意相反：id="aaa" sortOrder=20，id="zzz" sortOrder=5
        const channels = logicalModelCatalogChannels([
            logicalModel({ id: "aaa", code: "model-late", name: "后置模型", capability: "video", sortOrder: 20, directoryCategoryId: "cat-1", capabilitySpec: spec("video") }),
            logicalModel({ id: "zzz", code: "model-early", name: "前置模型", capability: "video", sortOrder: 5, directoryCategoryId: "cat-1", capabilitySpec: spec("video") }),
        ]);
        const config = normalizeConfigSnapshot({
            config: {
                ...defaultConfig,
                channels,
                directoryGroups: [{ id: "cat-1", name: "视频目录", sortOrder: 0 }],
            },
        }).config;
        const groups = groupModelsForPicker(config, selectableModelsByCapability(config, "video"));
        expect(groups).toHaveLength(1);
        expect(groups[0].kind).toBe("directory");
        expect(groups[0].models.map((item) => item.label)).toEqual(["前置模型", "后置模型"]);
    });
});
