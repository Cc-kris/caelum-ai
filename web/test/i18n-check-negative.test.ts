/**
 * i18n:check 负例测试（#43 / #44 / #45 交付的可运行版本）。
 *
 * 原实现位于证据目录的临时绝对路径；此版本改为 web/test 下的 bun 测试，
 * 使用 os.tmpdir() 构造隔离 fixture，不读写生产字典。
 *
 * 覆盖：正例 + 缺键 + 空串 + 仅空白 + zh 值不一致 + 假译文抄中文 + 缺文件 + 坏 JSON。
 */
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const WEB = path.resolve(import.meta.dir, "..");
const EXTRACTOR = path.join(WEB, "scripts/i18n-auto/extract.ts");

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;

type Expectation = "PASS" | { locale: string; field: string };

describe("i18n:check negative cases", () => {
    test("reports the exact locale + field for each defect class", async () => {
        const { checkMessages } = await import(path.join(WEB, "scripts/i18n-auto/check-messages.ts"));
        const { SUPPORTED_LOCALES } = await import(path.join(WEB, "scripts/i18n-auto/sync-messages.ts"));
        const extractor: any = await import(EXTRACTOR);
        const locales: readonly string[] = SUPPORTED_LOCALES.map((l: any) => l.code ?? l);

        const work = fs.mkdtempSync(path.join(os.tmpdir(), "i18n-check-negative-"));
        const root = path.join(work, "root");
        fs.mkdirSync(path.join(root, "src"), { recursive: true });
        fs.symlinkSync(path.join(WEB, "node_modules"), path.join(root, "node_modules"), "dir");
        fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture-root", private: true, version: "0.0.0" }));

        // 每条文案落在不同文件，避免归一化后撞同一个 key
        const A = "开始编辑文稿";
        const B = "结束导出任务";
        const C = "保存草稿副本";
        const D = "搜索历史记录";
        fs.writeFileSync(path.join(root, "src/a.tsx"), `export function A() {\n  return <span>${A}</span>;\n}\n`);
        fs.writeFileSync(path.join(root, "src/b.tsx"), `export function B() {\n  return <span>${B}</span>;\n}\n`);
        fs.writeFileSync(path.join(root, "src/c.tsx"), `export function C() {\n  return <button title="${C}">${C}</button>;\n}\n`);
        fs.writeFileSync(path.join(root, "src/d.tsx"), `export function D() {\n  return <input placeholder="${D}" />;\n}\n`);

        const scan = extractor.scanProject(root);
        const seen = new Set<string>();
        const entries: { key: string; text: string }[] = scan.entries.filter((e: any) => (seen.has(e.key) ? false : (seen.add(e.key), true)));
        expect(entries).toHaveLength(4);

        const base: Record<string, Record<string, string> | string> = {};
        for (const loc of locales) {
            const bundle: Record<string, string> = {};
            for (const e of entries) {
                bundle[e.key] = loc === "zh-CN" ? e.text : `${e.text.replace(CJK, "")} ${loc}`;
            }
            base[loc] = bundle;
        }

        const cases: { id: string; mutate: (b: any) => void; expect: Expectation }[] = [
            { id: "正例：六语齐全且无中文回抄", mutate: () => {}, expect: "PASS" },
            {
                id: "缺键：en-US 删掉一个 key",
                mutate: (b) => {
                    delete b["en-US"][entries[0].key];
                },
                expect: { locale: "en-US", field: "missingKeys" },
            },
            {
                id: "空值：de-DE 置空串",
                mutate: (b) => {
                    b["de-DE"][entries[1].key] = "";
                },
                expect: { locale: "de-DE", field: "emptyKeys" },
            },
            {
                id: "空值：fr-FR 仅空白",
                mutate: (b) => {
                    b["fr-FR"][entries[2].key] = "   ";
                },
                expect: { locale: "fr-FR", field: "emptyKeys" },
            },
            {
                id: "zhMismatch：zh-CN 与原文不一致",
                mutate: (b) => {
                    b["zh-CN"][entries[0].key] = "被篡改的译文";
                },
                expect: { locale: "zh-CN", field: "zhMismatchKeys" },
            },
            {
                id: "fakeCopy：ko-KR 直接抄中文原文",
                mutate: (b) => {
                    b["ko-KR"][entries[1].key] = entries[1].text;
                },
                expect: { locale: "ko-KR", field: "fakeCopyKeys" },
            },
            {
                id: "缺文件：ja-JP.json 不存在",
                mutate: (b) => {
                    delete b["ja-JP"];
                },
                expect: { locale: "ja-JP", field: "missingKeys" },
            },
            {
                id: "坏JSON：en-US 非法 JSON",
                mutate: (b) => {
                    b["en-US"] = "{{{broken";
                },
                expect: { locale: "en-US", field: "parseError" },
            },
        ];

        const failures: string[] = [];
        for (const [index, item] of cases.entries()) {
            const dir = path.join(work, `out-${index}`);
            fs.mkdirSync(dir, { recursive: true });
            const clone: any = JSON.parse(JSON.stringify(base));
            item.mutate(clone);
            for (const loc of locales) {
                if (!(loc in clone)) continue;
                const value = clone[loc];
                fs.writeFileSync(path.join(dir, `${loc}.json`), typeof value === "string" ? value : JSON.stringify(value, null, 1));
            }

            const report: any = await checkMessages({ root, outDir: dir, extractorPath: EXTRACTOR, jsonOutput: true, maxSamples: 10 });

            let actual: any = "PASS";
            if (!report.ok) {
                const bad = locales.filter((l) => !report.locales[l].ok);
                const detail: any = report.locales[bad[0]];
                const field = ["missingKeys", "emptyKeys", "zhMismatchKeys", "fakeCopyKeys"].find((f) => (detail[f] ?? []).length) ?? (detail.parseError ? "parseError" : "unknown");
                actual = { locale: bad[0], field };
            }

            const expected = item.expect;
            const pass = expected === "PASS" ? actual === "PASS" : actual !== "PASS" && actual.locale === expected.locale && actual.field === expected.field;
            if (!pass) failures.push(`${item.id} | 期望 ${JSON.stringify(expected)} | 实际 ${JSON.stringify(actual)}`);
        }

        expect(failures).toEqual([]);
        fs.rmSync(work, { recursive: true, force: true });
    }, 120000);
});
