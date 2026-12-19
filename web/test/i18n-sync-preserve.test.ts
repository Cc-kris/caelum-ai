import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkMessages } from "../scripts/i18n-auto/check-messages";
import { extractPlaceholders, hasMatchingPlaceholders, syncMessages, TARGET_LOCALES } from "../scripts/i18n-auto/sync-messages";

const WEB_ROOT = path.resolve(import.meta.dir, "..");
const GENERATED_DIR = path.join(WEB_ROOT, "src", "i18n", "messages", "generated");
const GLOSSARY_PATH = path.join(WEB_ROOT, "scripts", "i18n-auto", "glossary.json");

function writeMiniFixture(tmpRoot: string, tsxContent: string, glossary: Record<string, Record<string, string>>) {
    fs.mkdirSync(path.join(tmpRoot, "src"), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, "scripts", "i18n-auto"), { recursive: true });
    fs.symlinkSync(path.join(WEB_ROOT, "node_modules"), path.join(tmpRoot, "node_modules"), "dir");
    fs.writeFileSync(path.join(tmpRoot, "package.json"), JSON.stringify({ name: "fixture-root", private: true }), "utf8");
    fs.writeFileSync(path.join(tmpRoot, "src", "Demo.tsx"), tsxContent, "utf8");
    fs.writeFileSync(path.join(tmpRoot, "scripts", "i18n-auto", "glossary.json"), JSON.stringify(glossary, null, 2), "utf8");
}

describe("i18n-auto sync preservation & placeholder guard", () => {
    it("extractPlaceholders & hasMatchingPlaceholders detect translated placeholder names", () => {
        expect(extractPlaceholders("AI 角色：{name}，共 {count} 项")).toEqual(["{count}", "{name}"]);
        expect(hasMatchingPlaceholders("AI 角色：{name}。", "AI Character: {name}.")).toBe(true);
        expect(hasMatchingPlaceholders("AI 角色：{name}。", "Rôle IA : {Nom}.")).toBe(false);
        expect(hasMatchingPlaceholders("AI 角色：{name}。", "AIロール：{名称}。")).toBe(false);
        expect(hasMatchingPlaceholders("第 {index} 页，共 {total} 页", "Seite {Index} von {total}")).toBe(false);
    });

    it("incremental sync (prebuild) preserves curated glossary & existing valid translations while isolating new keys", async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "i18n-sync-preserve-"));
        const outDir = path.join(tmpRoot, "out");
        fs.mkdirSync(outDir, { recursive: true });
        try {
            writeMiniFixture(
                tmpRoot,
                `export function Demo() {
                    return (
                        <div>
                            <span>确认方案</span>
                            <span>自定义按钮</span>
                            <span>新增未翻文案</span>
                        </div>
                    );
                }`,
                {
                    确认方案: {
                        "en-US": "Confirm Plan",
                        "fr-FR": "Confirmer le plan",
                        "de-DE": "Plan bestätigen",
                        "ja-JP": "プランを確定",
                        "ko-KR": "플랜 확정",
                    },
                },
            );

            // Pre-populate existing manual translation in generated/*.json (not in glossary)
            const existingZh: Record<string, string> = {
                "auto.确认方案": "确认方案",
                "auto.自定义按钮": "自定义按钮",
            };
            fs.writeFileSync(path.join(outDir, "zh-CN.json"), JSON.stringify(existingZh, null, 2));
            const manualCustom: Record<string, string> = {
                "en-US": "Custom Action Button",
                "fr-FR": "Bouton personnalisé",
                "de-DE": "Benutzerdefinierte Schaltfläche",
                "ja-JP": "カスタムボタン",
                "ko-KR": "사용자 지정 버튼",
            };
            for (const loc of TARGET_LOCALES) {
                fs.writeFileSync(
                    path.join(outDir, `${loc}.json`),
                    JSON.stringify(
                        {
                            "auto.确认方案": "Old Bad MT",
                            "auto.自定义按钮": manualCustom[loc],
                        },
                        null,
                        2,
                    ),
                );
            }

            const report = await syncMessages({
                root: tmpRoot,
                outDir,
                extractorPath: path.join(WEB_ROOT, "scripts", "i18n-auto", "extract.ts"),
                provider: "none",
                ct2BeamSize: 2,
                ollamaUrl: "http://127.0.0.1:11434",
                batchSize: 10,
                allowIncomplete: true,
                noOllama: true,
                dryRun: false,
                jsonOutput: false,
            });

            expect(report.totalEntries).toBe(3);
            expect(report.incomplete).toBe(true);
            expect(report.failClosedReason).toBeNull();

            for (const loc of TARGET_LOCALES) {
                const bundle = JSON.parse(fs.readFileSync(path.join(outDir, `${loc}.json`), "utf8")) as Record<string, string>;
                // Glossary overrides old bad MT
                expect(bundle["auto.确认方案"]).not.toBe("Old Bad MT");
                // Existing valid manual translation is preserved untouched
                expect(bundle["auto.自定义按钮"]).toBe(manualCustom[loc]);
                // New key stays empty under provider=none (never fake-copied)
                expect(bundle["auto.新增未翻文案"]).toBe("");
            }
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it("checkMessages fails when a placeholder is mangled in any target locale", async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "i18n-ph-check-"));
        const outDir = path.join(tmpRoot, "out");
        fs.mkdirSync(outDir, { recursive: true });
        try {
            writeMiniFixture(tmpRoot, `export function Demo() { return <div title="AI 角色：{name}。">{"AI 角色：{name}。"}</div>; }`, {});
            fs.writeFileSync(path.join(outDir, "zh-CN.json"), JSON.stringify({ "auto.AI 角色：{name}。": "AI 角色：{name}。" }));
            fs.writeFileSync(path.join(outDir, "en-US.json"), JSON.stringify({ "auto.AI 角色：{name}。": "AI Character: {name}." }));
            fs.writeFileSync(path.join(outDir, "fr-FR.json"), JSON.stringify({ "auto.AI 角色：{name}。": "Personnage IA : {Nom}." }));
            fs.writeFileSync(path.join(outDir, "de-DE.json"), JSON.stringify({ "auto.AI 角色：{name}。": "KI-Charakter: {name}." }));
            fs.writeFileSync(path.join(outDir, "ja-JP.json"), JSON.stringify({ "auto.AI 角色：{name}。": "AIキャラクター：{name}。" }));
            fs.writeFileSync(path.join(outDir, "ko-KR.json"), JSON.stringify({ "auto.AI 角色：{name}。": "AI 캐릭터: {name}." }));

            const report = await checkMessages({
                root: tmpRoot,
                outDir,
                extractorPath: path.join(WEB_ROOT, "scripts", "i18n-auto", "extract.ts"),
                jsonOutput: false,
                maxSamples: 5,
            });

            expect(report.ok).toBe(false);
            expect(report.locales["en-US"].ok).toBe(true);
            expect(report.locales["fr-FR"].ok).toBe(false);
            expect(report.locales["fr-FR"].placeholderMismatchKeys).toEqual(["auto.AI 角色：{name}。"]);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it("production dictionaries & glossary contain curated fixes for #65 critical examples and ecommerce steps", () => {
        const glossary = JSON.parse(fs.readFileSync(GLOSSARY_PATH, "utf8")) as Record<string, Record<string, string>>;
        const en = JSON.parse(fs.readFileSync(path.join(GENERATED_DIR, "en-US.json"), "utf8")) as Record<string, string>;
        const de = JSON.parse(fs.readFileSync(path.join(GENERATED_DIR, "de-DE.json"), "utf8")) as Record<string, string>;
        const ko = JSON.parse(fs.readFileSync(path.join(GENERATED_DIR, "ko-KR.json"), "utf8")) as Record<string, string>;

        expect(glossary["确认方案"]?.["en-US"]).toBe("Confirm Plan");
        expect(en["auto.确认方案"]).toBe("Confirm Plan");
        expect(ko["auto.确认方案"]).not.toBe("인증기관");

        expect(glossary["AI 短剧工作台"]?.["en-US"]).toBe("AI Short Drama Studio");
        expect(en["auto.AI 短剧工作台"]).toBe("AI Short Drama Studio");
        expect(de["auto.AI 短剧工作台"]).not.toContain("Kurzzeit");

        const fr = JSON.parse(fs.readFileSync(path.join(GENERATED_DIR, "fr-FR.json"), "utf8")) as Record<string, string>;
        const ja = JSON.parse(fs.readFileSync(path.join(GENERATED_DIR, "ja-JP.json"), "utf8")) as Record<string, string>;
        for (const locBundle of [en, fr, de, ja, ko]) {
            expect(locBundle["auto.确认方案"]).toBeTruthy();
            expect(locBundle["auto.AI 短剧工作台"]).toBeTruthy();
        }
        expect(fr["auto.确认方案"]).toBe("Confirmer le plan");
        expect(de["auto.确认方案"]).toBe("Plan bestätigen");
        expect(ja["auto.确认方案"]).toBe("プランを確定");
        expect(ko["auto.确认方案"]).toBe("플랜 확정");
    });
});
