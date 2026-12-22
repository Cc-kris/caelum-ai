import { expect, test } from "bun:test";

import { parseFeatureAvailability, toEditablePayload } from "../src/pages/admin/components/feature-availability-panel";
import { defaultFeatureAvailability } from "../src/stores/use-user-store";

test("new workbench entries stay closed until the backend explicitly opens them", () => {
    expect(defaultFeatureAvailability.imageWorkbenchEnabled).toBe(false);
    expect(defaultFeatureAvailability.videoWorkbenchEnabled).toBe(false);
    expect(defaultFeatureAvailability.teamsEnabled).toBe(false);
    expect(defaultFeatureAvailability.videoReplicationEnabled).toBe(false);
    expect(defaultFeatureAvailability.shopWorkflowsEnabled).toBe(false);
    expect(defaultFeatureAvailability.shopClipEnabled).toBe(false);
    expect(defaultFeatureAvailability.douyinHotEnabled).toBe(false);
    expect(defaultFeatureAvailability.marketingWorkbenchEnabled).toBe(false);
});

test("parseFeatureAvailability defaults missing new commerce flags to false for old backend payloads", () => {
    const legacyPayload = {
        welcomeEnabled: true,
        shortDramaEnabled: true,
        taskCenterEnabled: true,
        creditsEnabled: true,
        teamsEnabled: false,
        customChannelsEnabled: true,
        inspirationSourcesVisible: true,
        imageWorkbenchEnabled: false,
        videoWorkbenchEnabled: false,
        ecommerceEnabled: true,
        ecommerceVideoEnabled: false,
        frontendModelsEnabled: false,
        pluginCenterEnabled: true,
        systemPluginsVisibleToUsers: true,
        homeHallMode: "inspirations",
    };

    const parsed = parseFeatureAvailability(legacyPayload);
    expect(parsed.videoReplicationEnabled).toBe(false);
    expect(parsed.shopWorkflowsEnabled).toBe(false);
    expect(parsed.shopClipEnabled).toBe(false);
    expect(parsed.douyinHotEnabled).toBe(false);
    expect(parsed.marketingWorkbenchEnabled).toBe(false);
    expect(parsed.ecommerceEnabled).toBe(true);
});

test("parseFeatureAvailability rejects invalid non-boolean commerce flag values", () => {
    const invalidPayload = {
        ...defaultFeatureAvailability,
        videoReplicationEnabled: "true",
    };
    expect(() => parseFeatureAvailability(invalidPayload)).toThrow("功能开放配置响应缺少有效开关状态");
});

test("toEditablePayload preserves all 5 new commerce flags when toggling a system switch", () => {
    const current = {
        ...defaultFeatureAvailability,
        videoReplicationEnabled: true,
        shopWorkflowsEnabled: true,
        shopClipEnabled: false,
        douyinHotEnabled: true,
        marketingWorkbenchEnabled: true,
    };

    const payload = toEditablePayload({ ...current, taskCenterEnabled: false });
    expect(payload.taskCenterEnabled).toBe(false);
    expect(payload.videoReplicationEnabled).toBe(true);
    expect(payload.shopWorkflowsEnabled).toBe(true);
    expect(payload.shopClipEnabled).toBe(false);
    expect(payload.douyinHotEnabled).toBe(true);
    expect(payload.marketingWorkbenchEnabled).toBe(true);
});
