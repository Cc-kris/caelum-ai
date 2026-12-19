/**
 * build/i18n-auto-plugin.ts —— 冻结接口 T2 要求的 Vite 插件。
 * 判定/改写全部复用 scripts/i18n-auto/extract.ts（唯一 extractor），不另写规则。
 * 只在构建内存中改写，磁盘源码零改动；runtime 自身模块被排除。
 */
import fs from "node:fs";
import path from "node:path";
import type { Plugin, ResolvedConfig } from "vite";
import { analyzeSource, rewriteWithCandidates, isExcluded, DEFAULT_WHITELIST, type Whitelist } from "../scripts/i18n-auto/extract";

const MODULE_RE = /\.(?:[cm]?[jt]sx?)$/;

export interface I18nAutoPluginOptions {
    include?: string[];      // 默认 ["src/"]
    runtime?: string;        // 默认 "/src/i18n/generated-auto/runtime.ts"
    whitelist?: Whitelist;
    reportPath?: string;     // 默认 node_modules/.cache/i18n-auto-report.json
    dryRun?: boolean;
}

export function i18nAutoPlugin(options: I18nAutoPluginOptions = {}): Plugin {
    let config: ResolvedConfig | null = null;
    const reports: Record<string, { units: number; skipped: number; dynamic: number; keys: string[]; skipReasons: Record<string, number> }> = {};
    const include = options.include ?? ["src/"];
    const whitelist = options.whitelist ?? DEFAULT_WHITELIST;
    const runtime = options.runtime ?? "/src/i18n/generated-auto/runtime.ts";

    return {
        name: "caelum:i18n-auto",
        enforce: "pre", // 必须早于 @vitejs/plugin-react，否则 JSXText 已被消费
        configResolved(resolved) { config = resolved; },
        transform(code, id) {
            const root = config?.root ?? process.cwd();
            const cleanId = id.split("?")[0];
            if (!MODULE_RE.test(cleanId) || cleanId.includes("/node_modules/")) return null;
            const rel = path.relative(root, cleanId).replace(/\\/g, "/");
            if (rel === runtime.replace(/^\//, "") || rel.startsWith("src/i18n/generated-auto/")) return null;
            if (!include.some((prefix) => rel.startsWith(prefix))) return null;
            if (isExcluded(rel, whitelist.exclude)) return null;

            const analysis = analyzeSource(code, rel, whitelist);
            if (analysis.parseError) this.warn(`[i18n-auto] parse failed, skipped: ${rel}: ${analysis.parseError}`);
            const skipReasons: Record<string, number> = {};
            for (const item of analysis.protected) skipReasons[item.reason] = (skipReasons[item.reason] ?? 0) + 1;
            reports[rel] = { units: analysis.candidates.length, skipped: analysis.protected.length, dynamic: analysis.dynamic.length, keys: analysis.candidates.map((c) => c.key), skipReasons };
            if (options.dryRun || !analysis.candidates.length) return null;
            const out = rewriteWithCandidates(code, analysis, { runtime });
            return out.changed ? { code: out.code, map: null } : null;
        },
        buildEnd() {
            const root = config?.root ?? process.cwd();
            const reportPath = path.resolve(root, options.reportPath ?? "node_modules/.cache/i18n-auto-report.json");
            fs.mkdirSync(path.dirname(reportPath), { recursive: true });
            const totals = { units: 0, skipped: 0, dynamic: 0, keys: new Set<string>() };
            for (const item of Object.values(reports)) {
                totals.units += item.units; totals.skipped += item.skipped; totals.dynamic += item.dynamic;
                for (const key of item.keys) totals.keys.add(key);
            }
            fs.writeFileSync(reportPath, JSON.stringify({ totals: { ...totals, keys: [...totals.keys] }, files: reports }, null, 2));
            if (process.env.I18N_AUTO_LOG) console.log(`[i18n-auto] files=${Object.keys(reports).length} units=${totals.units} keys=${totals.keys.size} dynamic=${totals.dynamic}`);
        },
    };
}
export default i18nAutoPlugin;
