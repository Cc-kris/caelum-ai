import { describe, expect, test } from "bun:test";

import { getAntThemeConfig, getWorkspaceAntThemeConfig } from "../src/lib/app-theme";
import { DEFAULT_CLASSIC_SKIN, duplicateSkinDefinition } from "../src/lib/skin-themes";
import { getIsolatedAdminAntTheme } from "../src/pages/admin/theme/admin-ant-theme";

describe("shared action colors and focus feedback", () => {
    for (const dark of [false, true]) {
        test(`classic solid tokens remain monochrome beneath the button fill adapter in ${dark ? "dark" : "light"} mode`, () => {
            const product = getAntThemeConfig(dark, DEFAULT_CLASSIC_SKIN);
            const admin = getIsolatedAdminAntTheme(dark, DEFAULT_CLASSIC_SKIN);
            expect(product.components?.Button?.colorPrimary).toBe(dark ? "#f5f5f5" : "#171717");
            expect(admin.components?.Button?.colorPrimary).toBe(product.components?.Button?.colorPrimary);
            expect(admin.components?.Button?.primaryColor).toBe(product.components?.Button?.primaryColor);
        });

        test(`custom primary action states reach product and admin in ${dark ? "dark" : "light"} mode`, () => {
            const skin = duplicateSkinDefinition(DEFAULT_CLASSIC_SKIN, ["classic"]);
            Object.assign(skin.tokens[dark ? "dark" : "light"], {
                primary: "#123456",
                primaryHover: "#234567",
                primaryActive: "#345678",
                primaryForeground: "#abcdef",
            });
            for (const theme of [getAntThemeConfig(dark, skin), getIsolatedAdminAntTheme(dark, skin)]) {
                expect(theme.components?.Button).toMatchObject({
                    colorPrimary: "#123456",
                    colorPrimaryHover: "#234567",
                    colorPrimaryActive: "#345678",
                    primaryColor: "#abcdef",
                });
                expect(theme.token?.controlOutlineWidth).toBe(0);
                expect(theme.components?.Input?.activeShadow).toBe("none");
                expect(theme.components?.InputNumber?.activeShadow).toBe("none");
                expect(theme.components?.DatePicker?.activeShadow).toBe("none");
                expect(theme.components?.Select?.activeOutlineColor).toBe("transparent");
            }
        });
    }

    test("workspace density overrides inherit action colors and shadow-free focus", () => {
        const theme = getWorkspaceAntThemeConfig();
        expect(theme.components?.Button?.colorPrimary).toBeUndefined();
        expect(theme.components?.Button?.primaryColor).toBeUndefined();
        expect(theme.components?.Input?.activeShadow).toBe("none");
    });

    for (const dark of [false, true]) {
        test(`classic skin omits optional color override keys instead of setting undefined in ${dark ? "dark" : "light"} mode`, () => {
            const token = getAntThemeConfig(dark).token ?? {};
            for (const key of ["colorBgContainer", "colorText", "colorTextSecondary", "colorIcon", "colorIconHover"] as const) {
                expect(Object.prototype.hasOwnProperty.call(token, key)).toBe(false);
            }
            const undefinedKeys = Object.entries(token)
                .filter(([, value]) => value === undefined)
                .map(([key]) => key);
            expect(undefinedKeys).toEqual([]);
        });

        test(`custom skin propagates optional color override keys in ${dark ? "dark" : "light"} mode`, () => {
            const skin = duplicateSkinDefinition(DEFAULT_CLASSIC_SKIN, ["classic"]);
            Object.assign(skin.tokens[dark ? "dark" : "light"], {
                text: "#111111",
                textMuted: "#555555",
                icon: "#222222",
                iconActive: "#333333",
                control: "#f8f8f8",
            });
            const token = getAntThemeConfig(dark, skin).token ?? {};
            expect(token.colorText).toBe("#111111");
            expect(token.colorTextSecondary).toBe("#555555");
            expect(token.colorIcon).toBe("#222222");
            expect(token.colorIconHover).toBe("#333333");
            expect(token.colorBgContainer).toBe("#f8f8f8");
        });
    }
});
