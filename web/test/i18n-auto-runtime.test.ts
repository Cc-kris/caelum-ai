import { describe, expect, test } from "bun:test";
import i18next from "i18next";

import { nonEmptyTranslations, translateAuto } from "@/i18n/generated-auto/message-utils";

describe("generated auto i18n runtime helpers", () => {
    test("filters missing, empty, whitespace, and non-string translations", () => {
        expect(
            nonEmptyTranslations({
                "auto.keep": "Translated",
                "auto.empty": "",
                "auto.whitespace": " \t\n",
                "auto.missing": undefined,
                "auto.number": 42,
            }),
        ).toEqual({ "auto.keep": "Translated" });
    });

    test("preserves full dot/colon keys and falls back for empty or absent locale entries", async () => {
        const instance = i18next.createInstance();
        await instance.init({
            lng: "en-US",
            fallbackLng: "zh-CN",
            initAsync: false,
            resources: {
                "en-US": { translation: nonEmptyTranslations({ "auto.alpha.beta:gamma": "English" }) },
                "zh-CN": {
                    translation: nonEmptyTranslations({
                        "auto.alpha.beta:gamma": "中文",
                        "auto.fallback": "中文回退",
                        "auto.empty": "",
                    }),
                },
            },
            returnNull: false,
        });

        expect(translateAuto(instance, "alpha.beta:gamma")).toBe("English");
        expect(translateAuto(instance, "fallback")).toBe("中文回退");
        expect(translateAuto(instance, "empty")).toBe("empty");
        expect(translateAuto(instance, "not-in-any-catalog")).toBe("not-in-any-catalog");
    });
});
