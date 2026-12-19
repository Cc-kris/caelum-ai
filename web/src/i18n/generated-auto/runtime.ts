import { i18n } from "@/i18n";

import { nonEmptyTranslations, translateAuto } from "./message-utils";
import deDE from "../messages/generated/de-DE.json";
import enUS from "../messages/generated/en-US.json";
import frFR from "../messages/generated/fr-FR.json";
import jaJP from "../messages/generated/ja-JP.json";
import koKR from "../messages/generated/ko-KR.json";
import zhCN from "../messages/generated/zh-CN.json";

const generatedMessages: Record<string, Record<string, unknown>> = {
    "zh-CN": zhCN,
    "en-US": enUS,
    "fr-FR": frFR,
    "de-DE": deDE,
    "ja-JP": jaJP,
    "ko-KR": koKR,
};

for (const [locale, messages] of Object.entries(generatedMessages)) {
    i18n.addResourceBundle(locale, "translation", nonEmptyTranslations(messages), false, true);
}

/** Translate build-injected exact source text using the application's shared i18next instance. */
export function __t(text: string): string {
    return translateAuto(i18n, text);
}
