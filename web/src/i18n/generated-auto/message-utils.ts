type MessageMap = Record<string, unknown>;

export function nonEmptyTranslations(messages: MessageMap): Record<string, string> {
    return Object.fromEntries(
        Object.entries(messages).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim().length > 0),
    );
}

export interface AutoTranslator {
    t(key: string, options: Record<string, unknown>): unknown;
}

export interface AutoTranslator {
    t(key: string, options: Record<string, unknown>): unknown;
    language?: string;
    getResource(locale: string, namespace: string, key: string, options?: Record<string, unknown>): unknown;
}

export function translateAuto(translator: AutoTranslator, text: string): string {
    const key = `auto.${text}`;
    const lookupOptions = { keySeparator: false, nsSeparator: false };
    const current = translator.getResource(translator.language || "zh-CN", "translation", key, lookupOptions);
    if (typeof current === "string" && current.trim()) return current;
    const chinese = translator.getResource("zh-CN", "translation", key, lookupOptions);
    if (typeof chinese === "string" && chinese.trim()) return chinese;
    return text;
}
