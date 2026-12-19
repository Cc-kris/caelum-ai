/**
 * 六语自动字典校验脚本（i18n:check，T2 冻结接口）。
 * - 消费唯一 AST 提取器 scripts/i18n-auto/extract.ts 的 scanProject(root)
 * - 校验 src/i18n/messages/generated/{zh-CN,en-US,fr-FR,de-DE,ja-JP,ko-KR}.json：
 *   1) 文件存在且为合法 JSON 对象
 *   2) 源码提取出的每个 auto.<完整原文> 键在 6 语中均存在且非空
 *   3) zh-CN 值严格等于原文
 *   4) 非 zh-CN/ja-JP 语种不得直接抄写含中文的原文作为假译文
 *   5) 报告多余/过期键（warning，不阻断）
 * - 任意语种存在缺失、空值或假译文时返回非零退出码（exit 1）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadExtractor, SUPPORTED_LOCALES, type AppLocale } from "./sync-messages";

const SCRIPT_FILE = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(SCRIPT_FILE);
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

export interface CheckOptions {
    root: string;
    outDir: string;
    extractorPath: string;
    jsonOutput: boolean;
    maxSamples: number;
}

export interface LocaleCheckDetail {
    fileExists: boolean;
    parseError: string | null;
    totalExpected: number;
    presentCount: number;
    missingKeys: string[];
    emptyKeys: string[];
    zhMismatchKeys: string[];
    fakeCopyKeys: string[];
    placeholderMismatchKeys: string[];
    staleKeys: string[];
    ok: boolean;
}

export interface CheckReport {
    ok: boolean;
    root: string;
    outDir: string;
    extractorPath: string;
    totalEntries: number;
    parseErrors: number;
    locales: Record<AppLocale, LocaleCheckDetail>;
}

const STRICT_PLACEHOLDER_RE = /\{\{[^}]+\}\}|\{[a-zA-Z_][a-zA-Z0-9_.-]*\}|%(?:\d+\$)?[sdif]/g;

function extractPlaceholders(text: string): string[] {
    return (text.match(STRICT_PLACEHOLDER_RE) ?? []).sort();
}

function hasMatchingPlaceholders(sourceZh: string, candidate: string): boolean {
    const srcPhs = extractPlaceholders(sourceZh);
    if (srcPhs.length === 0) return true;
    const candPhs = extractPlaceholders(candidate);
    if (candPhs.length !== srcPhs.length) return false;
    return srcPhs.every((p, i) => candPhs[i] === p);
}

export async function checkMessages(options: CheckOptions): Promise<CheckReport> {
    const extractor = await loadExtractor(options.extractorPath);
    const scan = extractor.scanProject(options.root);
    const expectedKeys = new Set(scan.entries.map((e) => e.key));
    const locales = {} as Record<AppLocale, LocaleCheckDetail>;
    let allOk = scan.totals.parseErrors === 0;

    for (const loc of SUPPORTED_LOCALES) {
        const filePath = path.join(options.outDir, `${loc}.json`);
        const detail: LocaleCheckDetail = {
            fileExists: fs.existsSync(filePath),
            parseError: null,
            totalExpected: scan.entries.length,
            presentCount: 0,
            missingKeys: [],
            emptyKeys: [],
            zhMismatchKeys: [],
            fakeCopyKeys: [],
            placeholderMismatchKeys: [],
            staleKeys: [],
            ok: false,
        };

        if (!detail.fileExists) {
            detail.missingKeys = scan.entries.map((e) => e.key);
            locales[loc] = detail;
            allOk = false;
            continue;
        }

        let bundle: Record<string, unknown>;
        try {
            const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                throw new Error("JSON root must be a plain object");
            }
            bundle = parsed as Record<string, unknown>;
        } catch (err) {
            detail.parseError = String(err);
            locales[loc] = detail;
            allOk = false;
            continue;
        }

        for (const entry of scan.entries) {
            if (!Object.prototype.hasOwnProperty.call(bundle, entry.key)) {
                detail.missingKeys.push(entry.key);
                continue;
            }
            const val = bundle[entry.key];
            if (typeof val !== "string" || !val.trim()) {
                detail.emptyKeys.push(entry.key);
                continue;
            }
            if (loc === "zh-CN") {
                if (val !== entry.text) {
                    detail.zhMismatchKeys.push(entry.key);
                    continue;
                }
            } else {
                if (loc !== "ja-JP" && CJK_RE.test(entry.text) && val.trim() === entry.text.trim()) {
                    detail.fakeCopyKeys.push(entry.key);
                    continue;
                }
                if (!hasMatchingPlaceholders(entry.text, val)) {
                    detail.placeholderMismatchKeys.push(entry.key);
                    continue;
                }
            }
            detail.presentCount += 1;
        }

        for (const key of Object.keys(bundle)) {
            if (!expectedKeys.has(key)) detail.staleKeys.push(key);
        }

        detail.ok =
            detail.missingKeys.length === 0 &&
            detail.emptyKeys.length === 0 &&
            detail.zhMismatchKeys.length === 0 &&
            detail.fakeCopyKeys.length === 0 &&
            detail.placeholderMismatchKeys.length === 0;
        if (!detail.ok) allOk = false;
        locales[loc] = detail;
    }

    return {
        ok: allOk,
        root: options.root,
        outDir: options.outDir,
        extractorPath: path.resolve(options.extractorPath),
        totalEntries: scan.entries.length,
        parseErrors: scan.totals.parseErrors,
        locales,
    };
}

function parseArgs(argv: string[]): CheckOptions {
    const defaultRoot = path.resolve(SCRIPT_DIR, "../..");
    const opts: CheckOptions = {
        root: defaultRoot,
        outDir: "",
        extractorPath: process.env.I18N_EXTRACTOR_PATH ?? path.join(SCRIPT_DIR, "extract.ts"),
        jsonOutput: false,
        maxSamples: 10,
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === "--root" && argv[i + 1]) opts.root = path.resolve(argv[++i]);
        else if (arg === "--out-dir" && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
        else if (arg === "--extractor" && argv[i + 1]) opts.extractorPath = path.resolve(argv[++i]);
        else if (arg === "--json") opts.jsonOutput = true;
        else if (arg === "--max-samples" && argv[i + 1]) opts.maxSamples = Math.max(1, Number(argv[++i]) || 10);
    }
    if (!opts.outDir) opts.outDir = path.join(opts.root, "src", "i18n", "messages", "generated");
    return opts;
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === SCRIPT_FILE;
if (isMain) {
    const opts = parseArgs(process.argv.slice(2));
    checkMessages(opts)
        .then((report) => {
            if (opts.jsonOutput) {
                console.log(JSON.stringify(report, null, 2));
            } else {
                console.log(`[i18n:check] status=${report.ok ? "PASS" : "FAIL"} entries=${report.totalEntries} parseErrors=${report.parseErrors}`);
                for (const loc of SUPPORTED_LOCALES) {
                    const d = report.locales[loc];
                    const status = d.ok ? "OK" : "FAIL";
                    console.log(
                        `  ${loc} [${status}]: valid=${d.presentCount}/${d.totalExpected} missing=${d.missingKeys.length} empty=${d.emptyKeys.length} zhMismatch=${d.zhMismatchKeys.length} fakeCopy=${d.fakeCopyKeys.length} placeholderMismatch=${d.placeholderMismatchKeys.length} stale=${d.staleKeys.length}`,
                    );
                    if (!d.ok) {
                        if (d.parseError) console.error(`    parseError: ${d.parseError}`);
                        if (d.missingKeys.length) {
                            console.error(`    sample missing: ${JSON.stringify(d.missingKeys.slice(0, opts.maxSamples))}`);
                        }
                        if (d.emptyKeys.length) {
                            console.error(`    sample empty: ${JSON.stringify(d.emptyKeys.slice(0, opts.maxSamples))}`);
                        }
                        if (d.zhMismatchKeys.length) {
                            console.error(`    sample zhMismatch: ${JSON.stringify(d.zhMismatchKeys.slice(0, opts.maxSamples))}`);
                        }
                        if (d.fakeCopyKeys.length) {
                            console.error(`    sample fakeCopy: ${JSON.stringify(d.fakeCopyKeys.slice(0, opts.maxSamples))}`);
                        }
                        if (d.placeholderMismatchKeys.length) {
                            console.error(`    sample placeholderMismatch: ${JSON.stringify(d.placeholderMismatchKeys.slice(0, opts.maxSamples))}`);
                        }
                    }
                }
            }
            process.exit(report.ok ? 0 : 1);
        })
        .catch((err) => {
            console.error(`[i18n:check] ERROR: ${err instanceof Error ? err.message : String(err)}`);
            process.exit(1);
        });
}
