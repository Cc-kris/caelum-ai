/**
 * 六语自动增量字典同步脚本（T2 冻结接口）。
 * - 消费唯一 AST 提取器 scripts/i18n-auto/extract.ts 的 scanProject(root)
 * - 生成/增量更新 src/i18n/messages/generated/{zh-CN,en-US,fr-FR,de-DE,ja-JP,ko-KR}.json
 * - 扁平键严格为 auto.<完整原文>（含点号/冒号不拆），按码点稳定排序
 * - 永不覆盖既有非空译文；优先复用 src/i18n/ 既有六语词典 TM
 * - 缺失增量仅允许调用本机 Ollama（127.0.0.1/localhost），严禁公网 API；不可用/失败时 fail-closed，绝不写假译文
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_FILE = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(SCRIPT_FILE);

export const SUPPORTED_LOCALES = ["zh-CN", "en-US", "fr-FR", "de-DE", "ja-JP", "ko-KR"] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];
export type TargetLocale = Exclude<AppLocale, "zh-CN">;
export const TARGET_LOCALES: ReadonlyArray<TargetLocale> = [
    "en-US",
    "fr-FR",
    "de-DE",
    "ja-JP",
    "ko-KR",
];

export interface ScanEntry {
    key: string;
    text: string;
    files: string[];
}

export interface ProjectScanResult {
    root: string;
    totals: { files: number; candidates: number; protected: number; dynamic: number; parseErrors: number };
    entries: ScanEntry[];
}

export interface ExtractorModule {
    scanProject: (root: string, options?: { include?: string[] }) => ProjectScanResult;
    normalizeText?: (text: string) => string;
    hasCJK?: (text: string) => boolean;
}

export type TranslatorProvider = "auto" | "ct2" | "ollama" | "none";

export interface SyncOptions {
    root: string;
    outDir: string;
    extractorPath: string;
    provider: TranslatorProvider;
    ct2Python?: string;
    ct2ModelsDir?: string;
    ct2CachePath?: string;
    ct2BeamSize: number;
    ollamaUrl: string;
    ollamaModel?: string;
    batchSize: number;
    allowIncomplete: boolean;
    noOllama: boolean;
    dryRun: boolean;
    jsonOutput: boolean;
}

export interface LocaleSyncStats {
    total: number;
    preserved: number;
    tmReused: number;
    ct2Translated: number;
    ollamaTranslated: number;
    missing: number;
    changed: boolean;
}

export interface SyncReport {
    root: string;
    outDir: string;
    extractorPath: string;
    scannedFiles: number;
    totalEntries: number;
    parseErrors: number;
    tmUniqueZh: number;
    ct2: {
        enabled: boolean;
        available: boolean;
        pythonPath: string | null;
        modelsDir: string | null;
        cachePath: string | null;
        beamSize: number;
        translatedItems: number;
        elapsedSec: number;
        error: string | null;
    };
    ollama: {
        enabled: boolean;
        url: string;
        model: string | null;
        reachable: boolean;
        availableModels: string[];
        batchesRun: number;
        error: string | null;
    };
    locales: Record<AppLocale, LocaleSyncStats>;
    incomplete: boolean;
    failClosedReason: string | null;
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const normalize = (text: string): string => String(text).replace(/\s+/g, " ").trim();

export function assertLocalhostUrl(rawUrl: string): URL {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error(`Invalid Ollama URL: ${rawUrl}`);
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
        throw new Error(`Refusing non-local translation endpoint (${parsed.hostname}): project text must never leave localhost.`);
    }
    return parsed;
}

export async function loadExtractor(extractorPath: string): Promise<ExtractorModule> {
    const resolved = path.resolve(extractorPath);
    if (!fs.existsSync(resolved)) {
        throw new Error(`Extractor not found at ${resolved}. Expected scripts/i18n-auto/extract.ts.`);
    }
    const mod = (await import(pathToFileURL(resolved).href)) as Partial<ExtractorModule>;
    if (typeof mod.scanProject !== "function") {
        throw new Error(`Extractor at ${resolved} does not export scanProject(root).`);
    }
    return mod as ExtractorModule;
}

function flattenStringLeaves(obj: unknown, prefix = "", out: Map<string, string> = new Map()): Map<string, string> {
    if (!obj || typeof obj !== "object") return out;
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        const nextKey = prefix ? `${prefix}.${k}` : k;
        if (typeof v === "string") {
            out.set(nextKey, v);
        } else if (v && typeof v === "object" && !Array.isArray(v)) {
            flattenStringLeaves(v, nextKey, out);
        }
    }
    return out;
}

/**
 * 从仓库现有 src/i18n/ 六语目录构建翻译记忆库（TM）：
 * 涵盖 messages/{zh-CN..ko-KR}.ts、areas/*、membership/personal-*-messages.ts。
 */
export type RepoTM = Map<string, Partial<Record<AppLocale, string>>>;

export async function buildRepoTM(root: string): Promise<RepoTM> {
    const tm = new Map<string, Partial<Record<AppLocale, string>>>();
    const i18nRoot = path.join(root, "src", "i18n");
    if (!fs.existsSync(i18nRoot)) return tm;

    const mergeLocaleMaps = (byLocale: Partial<Record<AppLocale, unknown>>) => {
        const zhMap = flattenStringLeaves(byLocale["zh-CN"]);
        const targetMaps = new Map<TargetLocale, Map<string, string>>();
        for (const loc of TARGET_LOCALES) {
            targetMaps.set(loc, flattenStringLeaves(byLocale[loc]));
        }
        for (const [leafKey, zhVal] of zhMap.entries()) {
            const normZh = normalize(zhVal);
            if (!normZh) continue;
            const existing = tm.get(normZh) ?? { "zh-CN": normZh };
            for (const loc of TARGET_LOCALES) {
                if (existing[loc]) continue;
                const tVal = targetMaps.get(loc)?.get(leafKey);
                if (typeof tVal === "string" && tVal.trim()) {
                    existing[loc] = tVal.trim();
                }
            }
            tm.set(normZh, existing);
        }
    };

    const tryImport = async (rel: string): Promise<Record<string, unknown> | null> => {
        const full = path.join(i18nRoot, rel);
        if (!fs.existsSync(full)) return null;
        try {
            return (await import(pathToFileURL(full).href)) as Record<string, unknown>;
        } catch {
            return null;
        }
    };

    // 1. Core messages/{locale}.ts
    const coreFiles: Array<[AppLocale, string, string]> = [
        ["zh-CN", "messages/zh-CN.ts", "zhCN"],
        ["en-US", "messages/en-US.ts", "enUS"],
        ["fr-FR", "messages/fr-FR.ts", "frFR"],
        ["de-DE", "messages/de-DE.ts", "deDE"],
        ["ja-JP", "messages/ja-JP.ts", "jaJP"],
        ["ko-KR", "messages/ko-KR.ts", "koKR"],
    ];
    const coreByLocale: Partial<Record<AppLocale, unknown>> = {};
    for (const [loc, rel, exportName] of coreFiles) {
        const mod = await tryImport(rel);
        if (mod && mod[exportName]) coreByLocale[loc] = mod[exportName];
    }
    if (coreByLocale["zh-CN"]) mergeLocaleMaps(coreByLocale);

    // 2. Area catalogs (src/i18n/areas.ts)
    const areasMod = await tryImport("areas.ts");
    if (areasMod?.AREA_CATALOGS && typeof areasMod.AREA_CATALOGS === "object") {
        for (const catalog of Object.values(areasMod.AREA_CATALOGS as Record<string, Record<string, unknown>>)) {
            if (catalog && typeof catalog === "object") {
                mergeLocaleMaps(catalog as Partial<Record<AppLocale, unknown>>);
            }
        }
    }

    // 3. Extra locale-keyed modules
    const extraModules: Array<[string, string]> = [
        ["membership-messages.ts", "membershipMessages"],
        ["personal-appearance-messages.ts", "personalAppearanceMessages"],
        ["personal-avatar-messages.ts", "personalAvatarMessages"],
    ];
    for (const [rel, exportName] of extraModules) {
        const mod = await tryImport(rel);
        if (mod && mod[exportName] && typeof mod[exportName] === "object") {
            mergeLocaleMaps(mod[exportName] as Partial<Record<AppLocale, unknown>>);
        }
    }

    return tm;
}

function readExistingBundle(filePath: string): Record<string, string> {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Invalid JSON object in ${filePath}`);
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") out[k] = v;
    }
    return out;
}

function stableSerialize(bundle: Record<string, string>): string {
    const keys = Object.keys(bundle).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, string> = {};
    for (const k of keys) sorted[k] = bundle[k];
    return JSON.stringify(sorted, null, 2) + "\n";
}

async function probeOllama(ollamaUrl: string): Promise<{ reachable: boolean; models: string[]; error: string | null }> {
    const base = assertLocalhostUrl(ollamaUrl).toString().replace(/\/$/, "");
    try {
        const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(4000) });
        if (!res.ok) {
            return { reachable: false, models: [], error: `HTTP ${res.status} from ${base}/api/tags` };
        }
        const data = (await res.json()) as { models?: Array<{ name?: string }> };
        const models = (data.models ?? []).map((m) => m.name ?? "").filter(Boolean);
        return { reachable: true, models, error: null };
    } catch (err) {
        return { reachable: false, models: [], error: String(err) };
    }
}

const CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const HALLUCINATION_EXACT = new Set([
    "_Other Organiser",
    "_Autres organisateurs",
    "_Andere Organisatoren",
    "_その他の組織",
    "_기타",
    "Can not open message",
    "Kann keine Nachricht öffnen",
    "メッセージを開くことができません。",
    "메시지를 열 수 없습니다.",
    "Could not close temporary folder: %s",
    "Impossible de fermer le dossier temporaire : %s",
    "Es konnte kein temporärer Ordner geschlossen werden: %s",
    "一時的なフォルダを閉じることができません: %s",
    "이름 *",
    "제품정보",
    "제품 정보",
    "관련 기사",
    "관련 상품",
    "- 연혁",
    "자주 묻는 질문",
    "팟캐스트",
    "뚱 베어",
    "회사연혁",
    "회사 소개",
    "....",
    "지원하다",
    "페이스 북",
]);

const STRICT_PLACEHOLDER_RE = /\{\{[^}]+\}\}|\{[a-zA-Z_][a-zA-Z0-9_.-]*\}|%(?:\d+\$)?[sdif]/g;

export function extractPlaceholders(text: string): string[] {
    return (text.match(STRICT_PLACEHOLDER_RE) ?? []).sort();
}

export function hasMatchingPlaceholders(sourceZh: string, candidate: string): boolean {
    const srcPhs = extractPlaceholders(sourceZh);
    if (srcPhs.length === 0) return true;
    const candPhs = extractPlaceholders(candidate);
    if (candPhs.length !== srcPhs.length) return false;
    return srcPhs.every((p, i) => candPhs[i] === p);
}

function isValidTranslation(locale: TargetLocale, sourceZh: string, candidate: unknown): candidate is string {
    if (typeof candidate !== "string") return false;
    const trimmed = candidate.trim();
    if (!trimmed) return false;
    // 拦截解码残留、控制符与已知 Argos 模板幻觉
    if (trimmed.includes("\u2581") || trimmed.includes("<unk>") || trimmed.includes("ZXQPH")) return false;
    if (CTRL_RE.test(trimmed)) return false;
    if (trimmed.startsWith("_") && !sourceZh.trim().startsWith("_")) return false;
    if (HALLUCINATION_EXACT.has(trimmed)) return false;
    if (locale === "ko-KR" && (trimmed.includes("제품정보") || trimmed.includes("뚱 베어") || trimmed.startsWith("모델:"))) return false;
    const srcHasPct = /%(?:\d+\$)?[sdif]/.test(sourceZh);
    if (!srcHasPct && /%(?:\d+\$)?[sdif]/.test(trimmed)) return false;
    // 拦截占位符被机翻篡改（如 {name} -> {Nom}/{Name}/{名称}）
    if (!hasMatchingPlaceholders(sourceZh, trimmed)) return false;
    // 禁止假译文：非中文/非日语目标语种不允许含中文字符
    if (locale !== "ja-JP" && CJK_RE.test(trimmed)) {
        return false;
    }
    return true;
}

function loadGlossary(root: string): Map<string, Partial<Record<TargetLocale, string>>> {
    const out = new Map<string, Partial<Record<TargetLocale, string>>>();
    const glossaryPath = path.join(root, "scripts", "i18n-auto", "glossary.json");
    if (!fs.existsSync(glossaryPath)) return out;
    try {
        const parsed = JSON.parse(fs.readFileSync(glossaryPath, "utf8")) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            for (const [zh, row] of Object.entries(parsed as Record<string, unknown>)) {
                if (row && typeof row === "object" && !Array.isArray(row)) {
                    out.set(zh, row as Partial<Record<TargetLocale, string>>);
                }
            }
        }
    } catch {
        // Ignore malformed glossary
    }
    return out;
}

type OllamaBatchResult = Map<string, Partial<Record<TargetLocale, string>>>;

async function translateBatchViaOllama(
    ollamaUrl: string,
    model: string,
    items: Array<{ key: string; text: string; neededLocales: TargetLocale[] }>,
): Promise<OllamaBatchResult> {
    const base = assertLocalhostUrl(ollamaUrl).toString().replace(/\/$/, "");
    const payload: Record<string, string> = {};
    items.forEach((item, idx) => {
        payload[String(idx)] = item.text;
    });
    const systemPrompt =
        "You are a professional software UI localization translator for an AI video/image creation web app (Caelum AI). " +
        "Translate each numbered Chinese UI string into en-US, fr-FR, de-DE, ja-JP, and ko-KR. " +
        "Keep UI labels concise and idiomatic. Preserve placeholders, numbers, colons, dots, and ellipses. " +
        "Return ONLY a valid JSON object mapping each index string (\"0\", \"1\", ...) to an object with keys " +
        "\"en-US\", \"fr-FR\", \"de-DE\", \"ja-JP\", \"ko-KR\". No markdown, no explanations.";

    const res = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(180_000),
        body: JSON.stringify({
            model,
            stream: false,
            format: "json",
            options: { temperature: 0.1, num_ctx: 4096 },
            messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: JSON.stringify(payload) },
            ],
        }),
    });
    if (!res.ok) {
        throw new Error(`Ollama /api/chat failed with HTTP ${res.status}`);
    }
    const body = (await res.json()) as { message?: { content?: string } };
    const rawContent = body.message?.content ?? "";
    const parsed = JSON.parse(rawContent) as Record<string, Record<string, unknown>>;
    const result = new Map<string, Partial<Record<TargetLocale, string>>>();
    items.forEach((item, idx) => {
        const row = parsed[String(idx)];
        if (!row || typeof row !== "object") return;
        const validated: Partial<Record<TargetLocale, string>> = {};
        for (const loc of item.neededLocales) {
            const candidate = row[loc];
            if (isValidTranslation(loc, item.text, candidate)) {
                validated[loc] = candidate.trim();
            }
        }
        result.set(item.key, validated);
    });
    return result;
}

const DEFAULT_HIVE_TOOLS_DIR = "/Users/mac/Documents/Dev/galley/managed-ga/code/temp/hive_i18n/tools";

function resolveFirstExisting(candidates: Array<string | undefined>): string | null {
    for (const c of candidates) {
        if (c && fs.existsSync(c)) return c;
    }
    return null;
}

function resolveCt2Paths(options: SyncOptions): {
    pythonPath: string | null;
    modelsDir: string | null;
    cachePath: string | null;
    scriptPath: string | null;
} {
    const scriptPath = resolveFirstExisting([path.join(SCRIPT_DIR, "ct2-translate.py")]);
    const pythonPath = resolveFirstExisting([
        options.ct2Python,
        process.env.I18N_CT2_PYTHON,
        path.join(DEFAULT_HIVE_TOOLS_DIR, "ct2-venv", "bin", "python"),
        path.join(options.root, ".i18n-ct2", "venv", "bin", "python"),
    ]);
    const modelsDir = resolveFirstExisting([
        options.ct2ModelsDir,
        process.env.I18N_CT2_MODELS_DIR,
        path.join(DEFAULT_HIVE_TOOLS_DIR, "argos-models"),
        path.join(options.root, ".i18n-ct2", "argos-models"),
    ]);
    const cachePath =
        options.ct2CachePath ||
        process.env.I18N_CT2_CACHE_PATH ||
        (modelsDir ? path.join(path.dirname(modelsDir), "ct2-cache.json") : null);
    return { pythonPath, modelsDir, cachePath, scriptPath };
}

function translateViaCt2(
    pythonPath: string,
    scriptPath: string,
    modelsDir: string,
    cachePath: string | null,
    beamSize: number,
    items: Array<{ key: string; text: string; neededLocales: TargetLocale[] }>,
): { translations: Map<string, Partial<Record<TargetLocale, string>>>; elapsedSec: number } {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "i18n-ct2-"));
    const inFile = path.join(tmpDir, "input.json");
    const outFile = path.join(tmpDir, "output.json");
    try {
        const payload = {
            items: items.map((it) => ({ text: it.text, locales: it.neededLocales })),
            modelsDir,
            cachePath: cachePath ?? "",
            beamSize,
            batchSize: 64,
        };
        fs.writeFileSync(inFile, JSON.stringify(payload), "utf8");
        const t0 = Date.now();
        const proc = spawnSync(pythonPath, [scriptPath, "--input", inFile, "--output", outFile], {
            encoding: "utf8",
            timeout: 600_000,
            maxBuffer: 32 * 1024 * 1024,
        });
        const elapsedSec = Math.round(((Date.now() - t0) / 1000) * 100) / 100;
        if (proc.error) {
            throw new Error(`CT2 spawn error: ${proc.error.message}`);
        }
        if (proc.status !== 0) {
            const errTail = (proc.stderr || proc.stdout || "").slice(-600);
            throw new Error(`CT2 exited with code ${proc.status}: ${errTail}`);
        }
        const raw = fs.readFileSync(outFile, "utf8");
        const parsed = JSON.parse(raw) as {
            ok?: boolean;
            translations?: Record<string, Partial<Record<TargetLocale, string>>>;
        };
        if (!parsed.ok || !parsed.translations) {
            throw new Error("CT2 returned invalid payload (missing ok/translations).");
        }
        const result = new Map<string, Partial<Record<TargetLocale, string>>>();
        for (const item of items) {
            const row = parsed.translations[item.text];
            if (!row || typeof row !== "object") continue;
            const validated: Partial<Record<TargetLocale, string>> = {};
            for (const loc of item.neededLocales) {
                const candidate = row[loc];
                if (isValidTranslation(loc, item.text, candidate)) {
                    validated[loc] = candidate.trim();
                }
            }
            result.set(item.key, validated);
        }
        return { translations: result, elapsedSec };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

export async function syncMessages(options: SyncOptions): Promise<SyncReport> {
    const extractor = await loadExtractor(options.extractorPath);
    const scan = extractor.scanProject(options.root);
    if (scan.totals.parseErrors > 0) {
        throw new Error(`Extractor reported ${scan.totals.parseErrors} parse error(s); aborting sync.`);
    }

    const tm = await buildRepoTM(options.root);
    const bundles: Record<AppLocale, Record<string, string>> = {
        "zh-CN": {},
        "en-US": {},
        "fr-FR": {},
        "de-DE": {},
        "ja-JP": {},
        "ko-KR": {},
    };
    const existingBundles: Record<AppLocale, Record<string, string>> = {
        "zh-CN": {},
        "en-US": {},
        "fr-FR": {},
        "de-DE": {},
        "ja-JP": {},
        "ko-KR": {},
    };
    const stats = {} as Record<AppLocale, LocaleSyncStats>;
    for (const loc of SUPPORTED_LOCALES) {
        const filePath = path.join(options.outDir, `${loc}.json`);
        existingBundles[loc] = readExistingBundle(filePath);
        stats[loc] = {
            total: scan.entries.length,
            preserved: 0,
            tmReused: 0,
            ct2Translated: 0,
            ollamaTranslated: 0,
            missing: 0,
            changed: false,
        };
    }

    // L0/L1: 人工审校词典 glossary.json 优先覆盖 + 保留既有有效译文 + 仓库 TM 精确复用；zh-CN 始终为原文
    const glossary = loadGlossary(options.root);
    let pendingItems: Array<{ key: string; text: string; neededLocales: TargetLocale[] }> = [];
    for (const entry of scan.entries) {
        bundles["zh-CN"][entry.key] = entry.text;
        if (existingBundles["zh-CN"][entry.key] === entry.text) {
            stats["zh-CN"].preserved += 1;
        }
        const glossaryHit = glossary.get(entry.text) ?? glossary.get(normalize(entry.text));
        const tmHit = tm.get(normalize(entry.text));
        const neededLocales: TargetLocale[] = [];
        for (const loc of TARGET_LOCALES) {
            const prev = existingBundles[loc][entry.key];
            if (glossaryHit?.[loc] && isValidTranslation(loc, entry.text, glossaryHit[loc])) {
                bundles[loc][entry.key] = glossaryHit[loc]!;
                stats[loc].tmReused += 1;
            } else if (typeof prev === "string" && prev.trim() && isValidTranslation(loc, entry.text, prev)) {
                bundles[loc][entry.key] = prev;
                stats[loc].preserved += 1;
            } else if (tmHit?.[loc] && isValidTranslation(loc, entry.text, tmHit[loc])) {
                bundles[loc][entry.key] = tmHit[loc]!;
                stats[loc].tmReused += 1;
            } else {
                bundles[loc][entry.key] = "";
                neededLocales.push(loc);
            }
        }
        if (neededLocales.length > 0) {
            pendingItems.push({ key: entry.key, text: entry.text, neededLocales });
        }
    }

    // L2a: 本机离线 CTranslate2 + Argos 模型批推理（零外发，优先执行）
    const ct2Enabled = options.provider === "auto" || options.provider === "ct2";
    const ct2Paths = resolveCt2Paths(options);
    const ct2Available = Boolean(ct2Paths.pythonPath && ct2Paths.modelsDir && ct2Paths.scriptPath);
    const ct2Info: SyncReport["ct2"] = {
        enabled: ct2Enabled,
        available: ct2Available,
        pythonPath: ct2Paths.pythonPath,
        modelsDir: ct2Paths.modelsDir,
        cachePath: ct2Paths.cachePath,
        beamSize: options.ct2BeamSize,
        translatedItems: 0,
        elapsedSec: 0,
        error: null,
    };

    if (pendingItems.length > 0 && ct2Enabled) {
        if (!ct2Available) {
            ct2Info.error = `Local CT2 translator unavailable (python=${ct2Paths.pythonPath}, modelsDir=${ct2Paths.modelsDir}, script=${ct2Paths.scriptPath}).`;
        } else {
            try {
                const ct2Res = translateViaCt2(
                    ct2Paths.pythonPath!,
                    ct2Paths.scriptPath!,
                    ct2Paths.modelsDir!,
                    ct2Paths.cachePath,
                    options.ct2BeamSize,
                    pendingItems,
                );
                ct2Info.elapsedSec = ct2Res.elapsedSec;
                const stillPending: Array<{ key: string; text: string; neededLocales: TargetLocale[] }> = [];
                for (const item of pendingItems) {
                    const row = ct2Res.translations.get(item.key);
                    const remaining: TargetLocale[] = [];
                    for (const loc of item.neededLocales) {
                        const val = row?.[loc];
                        if (val) {
                            bundles[loc][item.key] = val;
                            stats[loc].ct2Translated += 1;
                            ct2Info.translatedItems += 1;
                        } else {
                            remaining.push(loc);
                        }
                    }
                    if (remaining.length > 0) {
                        stillPending.push({ key: item.key, text: item.text, neededLocales: remaining });
                    }
                }
                pendingItems = stillPending;
            } catch (err) {
                ct2Info.error = `CT2 translation failed: ${err instanceof Error ? err.message : String(err)}`;
            }
        }
    }

    // L2b: 本机 Ollama 增量翻译兜底（仅当仍有缺项且未禁用）
    const ollamaEnabled = !options.noOllama && (options.provider === "auto" || options.provider === "ollama");
    const ollamaInfo: SyncReport["ollama"] = {
        enabled: ollamaEnabled,
        url: options.ollamaUrl,
        model: options.ollamaModel ?? null,
        reachable: false,
        availableModels: [],
        batchesRun: 0,
        error: null,
    };

    if (pendingItems.length > 0 && ollamaEnabled) {
        const probe = await probeOllama(options.ollamaUrl);
        ollamaInfo.reachable = probe.reachable;
        ollamaInfo.availableModels = probe.models;
        if (!probe.reachable) {
            ollamaInfo.error = `Local Ollama unreachable at ${options.ollamaUrl}: ${probe.error}`;
        } else if (probe.models.length === 0) {
            ollamaInfo.error = `Local Ollama is running at ${options.ollamaUrl} but has 0 installed models.`;
        } else {
            const chosenModel = options.ollamaModel
                ? probe.models.find((m) => m === options.ollamaModel || m.startsWith(`${options.ollamaModel}:`)) ?? null
                : probe.models[0];
            if (!chosenModel) {
                ollamaInfo.error = `Requested Ollama model "${options.ollamaModel}" is not installed locally (available: ${probe.models.join(", ")}).`;
            } else {
                ollamaInfo.model = chosenModel;
                for (let i = 0; i < pendingItems.length; i += options.batchSize) {
                    const batch = pendingItems.slice(i, i + options.batchSize);
                    try {
                        const translated = await translateBatchViaOllama(options.ollamaUrl, chosenModel, batch);
                        ollamaInfo.batchesRun += 1;
                        for (const item of batch) {
                            const row = translated.get(item.key);
                            if (!row) continue;
                            for (const loc of item.neededLocales) {
                                const val = row[loc];
                                if (val) {
                                    bundles[loc][item.key] = val;
                                    stats[loc].ollamaTranslated += 1;
                                }
                            }
                        }
                    } catch (err) {
                        ollamaInfo.error = `Ollama batch ${Math.floor(i / options.batchSize) + 1} failed: ${String(err)}`;
                        break;
                    }
                }
            }
        }
    }

    // 统计剩余缺项并落盘（仅在内容变化时写盘）
    let anyMissing = false;
    for (const loc of TARGET_LOCALES) {
        let missing = 0;
        for (const entry of scan.entries) {
            if (!bundles[loc][entry.key]?.trim()) missing += 1;
        }
        stats[loc].missing = missing;
        if (missing > 0) anyMissing = true;
    }

    if (!options.dryRun) {
        fs.mkdirSync(options.outDir, { recursive: true });
        for (const loc of SUPPORTED_LOCALES) {
            const filePath = path.join(options.outDir, `${loc}.json`);
            const nextContent = stableSerialize(bundles[loc]);
            const prevContent = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : null;
            if (nextContent !== prevContent) {
                fs.writeFileSync(filePath, nextContent, "utf8");
                stats[loc].changed = true;
            }
        }
    }

    let failClosedReason: string | null = null;
    if (anyMissing && !options.allowIncomplete) {
        failClosedReason =
            ct2Info.error ??
            ollamaInfo.error ??
            "Incomplete non-zh translations remain after sync (refusing to write fake translations; fail-closed).";
    }

    return {
        root: options.root,
        outDir: options.outDir,
        extractorPath: path.resolve(options.extractorPath),
        scannedFiles: scan.totals.files,
        totalEntries: scan.entries.length,
        parseErrors: scan.totals.parseErrors,
        tmUniqueZh: tm.size,
        ct2: ct2Info,
        ollama: ollamaInfo,
        locales: stats,
        incomplete: anyMissing,
        failClosedReason,
    };
}

function parseArgs(argv: string[]): SyncOptions {
    const defaultRoot = path.resolve(SCRIPT_DIR, "../..");
    const envProvider = (process.env.I18N_PROVIDER || "auto") as TranslatorProvider;
    const opts: SyncOptions = {
        root: defaultRoot,
        outDir: "",
        extractorPath: process.env.I18N_EXTRACTOR_PATH ?? path.join(SCRIPT_DIR, "extract.ts"),
        provider: ["auto", "ct2", "ollama", "none"].includes(envProvider) ? envProvider : "auto",
        ct2Python: process.env.I18N_CT2_PYTHON || undefined,
        ct2ModelsDir: process.env.I18N_CT2_MODELS_DIR || undefined,
        ct2CachePath: process.env.I18N_CT2_CACHE_PATH || undefined,
        ct2BeamSize: Math.max(1, Number(process.env.I18N_CT2_BEAM_SIZE ?? "2") || 2),
        ollamaUrl: process.env.I18N_OLLAMA_URL ?? "http://127.0.0.1:11434",
        ollamaModel: process.env.I18N_OLLAMA_MODEL || undefined,
        batchSize: Number(process.env.I18N_OLLAMA_BATCH_SIZE ?? "25") || 25,
        allowIncomplete: false,
        noOllama: false,
        dryRun: false,
        jsonOutput: false,
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === "--root" && argv[i + 1]) opts.root = path.resolve(argv[++i]);
        else if (arg === "--out-dir" && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
        else if (arg === "--extractor" && argv[i + 1]) opts.extractorPath = path.resolve(argv[++i]);
        else if (arg === "--provider" && argv[i + 1]) {
            const p = argv[++i] as TranslatorProvider;
            if (["auto", "ct2", "ollama", "none"].includes(p)) opts.provider = p;
        } else if (arg === "--ct2-python" && argv[i + 1]) opts.ct2Python = path.resolve(argv[++i]);
        else if (arg === "--ct2-models-dir" && argv[i + 1]) opts.ct2ModelsDir = path.resolve(argv[++i]);
        else if (arg === "--ct2-cache" && argv[i + 1]) opts.ct2CachePath = path.resolve(argv[++i]);
        else if (arg === "--ct2-beam-size" && argv[i + 1]) opts.ct2BeamSize = Math.max(1, Number(argv[++i]) || 2);
        else if (arg === "--ollama-url" && argv[i + 1]) opts.ollamaUrl = argv[++i];
        else if (arg === "--model" && argv[i + 1]) opts.ollamaModel = argv[++i];
        else if (arg === "--batch-size" && argv[i + 1]) opts.batchSize = Math.max(1, Number(argv[++i]) || 25);
        else if (arg === "--allow-incomplete" || arg === "--skeleton") opts.allowIncomplete = true;
        else if (arg === "--no-ollama") opts.noOllama = true;
        else if (arg === "--dry-run") opts.dryRun = true;
        else if (arg === "--json") opts.jsonOutput = true;
    }
    if (!opts.outDir) opts.outDir = path.join(opts.root, "src", "i18n", "messages", "generated");
    return opts;
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === SCRIPT_FILE;
if (isMain) {
    const opts = parseArgs(process.argv.slice(2));
    syncMessages(opts)
        .then((report) => {
            if (opts.jsonOutput) {
                console.log(JSON.stringify(report, null, 2));
            } else {
                console.log(`[i18n:sync] root=${report.root} entries=${report.totalEntries} files=${report.scannedFiles} tmUniqueZh=${report.tmUniqueZh}`);
                for (const loc of SUPPORTED_LOCALES) {
                    const s = report.locales[loc];
                    console.log(
                        `  ${loc}: total=${s.total} preserved=${s.preserved} tmReused=${s.tmReused} ct2=${s.ct2Translated} ollama=${s.ollamaTranslated} missing=${s.missing} changed=${s.changed}`,
                    );
                }
                if (report.ct2.translatedItems > 0) {
                    console.log(`[i18n:sync] ct2: translated=${report.ct2.translatedItems} elapsed=${report.ct2.elapsedSec}s beam=${report.ct2.beamSize}`);
                }
                if (report.ct2.error) {
                    console.error(`[i18n:sync] ct2: ${report.ct2.error}`);
                }
                if (report.ollama.error) {
                    console.error(`[i18n:sync] ollama: ${report.ollama.error}`);
                }
                if (report.failClosedReason) {
                    console.error(`[i18n:sync] FAIL-CLOSED: ${report.failClosedReason}`);
                }
            }
            if (report.failClosedReason) process.exit(2);
        })
        .catch((err) => {
            console.error(`[i18n:sync] ERROR: ${err instanceof Error ? err.message : String(err)}`);
            process.exit(1);
        });
}
