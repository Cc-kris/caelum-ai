/**
 * i18n 自动提取器边界测试。
 *
 * 目标：证明「模块级 UI 常量里的中文字符串」被安全覆盖，同时不越界到普通业务字符串。
 * 验收点：
 *  1) `const PIPELINE = ["…"]` 且被 JSX 渲染 → 5 条候选，重写后仍是数组字面量且每项为 __t("原文")；
 *  2) `STATUS_FILTERS` 只翻 label，逻辑字段 value 一律不动；
 *  3) 未被 JSX 渲染的同类常量（哪怕同名）→ 0 候选（不扩大抽取范围）；
 *  4) switch case / data 字段 / 比较操作数等既有保护仍然生效；
 *  5) 重写幂等：对重写结果再分析，候选数为 0。
 */
import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";

import { analyzeSource, rewriteWithCandidates } from "../scripts/i18n-auto/extract";

const require = createRequire(import.meta.url);
const parser = require("@babel/parser");
const traverse = require("@babel/traverse").default;

const RUNTIME = "@/i18n/generated-auto/runtime";

function parseOk(code: string) {
    expect(() => parser.parse(code, { sourceType: "unambiguous", plugins: ["jsx", "typescript", "decorators-legacy", "classProperties", "importAttributes"] })).not.toThrow();
}

const PIPELINE_FIXTURE = `
const PIPELINE = ["解析章节", "建立角色、道具与场景", "分集改编与段提示词", "按剧情段生成视频", "合成成片"];
const STATUS_FILTERS: Array<{ value: string; label: string }> = [
    { value: "all", label: "全部" },
    { value: "running", label: "制作中" },
];
const TOTAL_LABEL = "共 xx 部";

export default function Page() {
    return (
        <div aria-label="短剧浏览工具">
            {PIPELINE.map((step, index) => (
                <span key={step}>
                    <b>{index + 1}</b>
                    {step}
                </span>
            ))}
            {STATUS_FILTERS.map((item) => (
                <button key={item.value} type="button">
                    {item.label}
                </button>
            ))}
            <p>{TOTAL_LABEL}</p>
        </div>
    );
}
`;

describe("i18n-auto extract: module-level UI constants rendered by JSX", () => {
    test("covers PIPELINE items and STATUS_FILTERS labels, writes valid __t() calls", () => {
        const analysis = analyzeSource(PIPELINE_FIXTURE, "fixture/pipeline.tsx");

        const pipeline = analysis.candidates.filter((c) => c.context === "jsx-rendered-collection:PIPELINE");
        expect(pipeline.map((c) => c.text)).toEqual(["解析章节", "建立角色、道具与场景", "分集改编与段提示词", "按剧情段生成视频", "合成成片"]);

        const filters = analysis.candidates.filter((c) => c.context === "jsx-rendered-collection:STATUS_FILTERS");
        expect(filters.map((c) => c.text)).toEqual(["全部", "制作中"]);

        const { code } = rewriteWithCandidates(PIPELINE_FIXTURE, analysis, { runtime: RUNTIME });

        // 结构未改变：仍然是同一个 const 声明、同一个数组字面量、元素个数一致
        expect(code).toContain('const PIPELINE = [__t("解析章节"), __t("建立角色、道具与场景")');
        expect(code).toContain('{ value: "all", label: __t("全部") }');
        // 逻辑字段 value 不得被翻译
        expect(code).not.toContain("value: __t(");
        // 普通字符串常量（未被渲染到固定位置）保持原样
        expect(code).toContain('const TOTAL_LABEL = "共 xx 部"');

        parseOk(code);
    });

    test("is idempotent: re-analyzing rewritten output yields no candidates", () => {
        const first = analyzeSource(PIPELINE_FIXTURE, "fixture/pipeline.tsx");
        const { code } = rewriteWithCandidates(PIPELINE_FIXTURE, first, { runtime: RUNTIME });
        expect(analyzeSource(code, "fixture/pipeline.tsx").candidates).toHaveLength(0);
    });

    test("does not touch UI constants that are never rendered into JSX", () => {
        const source = `
const PIPELINE = ["解析章节", "合成成片"];

export function steps() {
    return PIPELINE.map((step) => step.toUpperCase());
}
`;
        const analysis = analyzeSource(source, "fixture/unrendered.ts");
        expect(analysis.candidates).toHaveLength(0);
        expect(analysis.protected.some((p) => p.reason === "collection-literal" && p.text.includes("解析章节"))).toBe(true);
    });

    test("keeps switch-case values, data fields and comparison operands protected", () => {
        const source = `
const DATA = { status: "制作中", label: "制作中" };

export function pick(value: string) {
    switch (value) {
        case "制作中":
            return "制作中";
        default:
            return value === "已完成" ? "ok" : "no";
    }
}

export default function View() {
    return <div>{DATA.status}</div>;
}
`;
        const analysis = analyzeSource(source, "fixture/guards.tsx");
        const reasons = new Set(analysis.protected.map((p) => p.reason));
        expect(reasons.has("switch-case-value")).toBe(true);
        expect(reasons.has("comparison-operand")).toBe(true);
        // "制作中" 作为 switch 分支和比较操作数出现，不得进入候选
        expect(analysis.candidates.some((c) => c.text === "制作中")).toBe(false);
        expect(analysis.candidates.some((c) => c.text === "已完成")).toBe(false);
    });
});

const LANGUAGE_OPTIONS_FIXTURE = `
const LANGUAGES = ["中文普通话", "粤语", "英语", "日语"];

export function LanguageSelect() {
    const [language] = useState(LANGUAGES[0]);
    return <Select value={language} options={LANGUAGES.map((value) => ({ value, label: value }))} />;
}
`;

describe("i18n-auto extract: option values and labels", () => {
    test("translates option labels at render time and preserves the submitted values", () => {
        const analysis = analyzeSource(LANGUAGE_OPTIONS_FIXTURE, "fixture/language-options.tsx");
        expect(analysis.candidates.filter((candidate) => candidate.context === "jsx-rendered-collection:LANGUAGES").map((candidate) => candidate.text)).toEqual(["中文普通话", "粤语", "英语", "日语"]);
        expect(analysis.candidates.filter((candidate) => candidate.context === "jsx-rendered-option-label:LANGUAGES")).toHaveLength(1);

        const { code } = rewriteWithCandidates(LANGUAGE_OPTIONS_FIXTURE, analysis, { runtime: RUNTIME });
        parseOk(code);
        expect(code).toContain('const LANGUAGES = ["中文普通话", "粤语", "英语", "日语"]');
        expect(code).toContain("({ value, label: __t(value) })");
        expect(code).not.toContain("value: __t(value)");

        const ast = parser.parse(code, { sourceType: "unambiguous", plugins: ["jsx", "typescript"] });
        let values: string[] = [];
        let mapperSource = "";
        traverse(ast, {
            VariableDeclarator(path: any) {
                if (path.node.id?.name === "LANGUAGES") values = path.node.init.elements.map((item: any) => item.value);
            },
            JSXAttribute(path: any) {
                if (path.node.name?.name !== "options") return;
                const callback = path.node.value.expression.arguments[0];
                mapperSource = code.slice(callback.start, callback.end);
            },
        });
        expect(values).toEqual(["中文普通话", "粤语", "英语", "日语"]);
        expect(mapperSource).toContain("label: __t(value)");

        const translations: Record<string, string> = {
            中文普通话: "Chinese Mandarin",
            粤语: "Cantonese",
            英语: "English",
            日语: "Japanese",
        };
        const makeOption = new Function("__t", `return (${mapperSource})`)((value: string) => translations[value] ?? value) as (value: string) => { value: string; label: string };
        const cantonese = makeOption("粤语");
        expect(cantonese.value).toBe("粤语");
        expect(cantonese.label).toBe("Cantonese");
        expect(analyzeSource(code, "fixture/language-options.tsx").candidates).toHaveLength(0);
    });
});

const BATCH_RECOVERY_FIXTURE = `
export function RecoveryResult({ item }: any) {
    return <div>{item.recovered ? "成功" : item.error?.startsWith("跳过") ? item.error : item.providerStatus ? \`仍在生成中（\${item.providerStatus}）\` : \`失败：\${item.error || "未恢复"}\`}</div>;
}
`;

describe("i18n-auto extract: JSX expressions with business conditions", () => {
    test("keeps skip prefixes and template interpolation values unchanged while translating display branches", () => {
        const analysis = analyzeSource(BATCH_RECOVERY_FIXTURE, "fixture/recovery-result.tsx");
        const texts = new Set(analysis.candidates.map((candidate) => candidate.text));
        expect(texts.has("跳过")).toBe(false);
        expect(texts.has("未恢复")).toBe(false);
        expect(texts.has("仍在生成中")).toBe(false);
        expect(texts.has("成功")).toBe(true);
        expect(texts.has("仍在生成中（")).toBe(true);
        expect(texts.has("失败：")).toBe(true);

        const { code } = rewriteWithCandidates(BATCH_RECOVERY_FIXTURE, analysis, { runtime: RUNTIME });
        parseOk(code);
        expect(code).toContain('startsWith("跳过")');
        expect(code).toContain('|| "未恢复"');
        expect(code).toContain('__t("成功")');
        expect(code).toContain('__t("仍在生成中（")');
        expect(code).toContain('__t("失败：")');
    });
});

/**
 * 负例：新增通道必须止步于"确切展示位"，不得越界到回调内的业务值、
 * UI 调用的配置字段、map 回调里的业务三元、以及同名但未被渲染的局部变量。
 */
const NEGATIVE_FIXTURE = `
const labels = { material: "准备素材", deliver: "导出交付" };
const other = { ok: "成功", fail: "失败" };

export default function Page({ mode, item }: { mode: string; item: { type: string } }) {
    const steps = ["准备素材", "导出交付"];
    const handler = () => {
        Modal.confirm({
            title: "确认删除",
            onOk: () => {
                save({ state: "待审核" });
                message.success("已保存");
            },
        });
        message.success({ content: "已复制", key: "copy", duration: 2 });
        save({ kind: "视频任务", mode: "严格" });
    };
    return (
        <div title="页面标题">
            {steps.map((step) => (
                <span key={step}>{item.type === "合成成片" ? "成片" : "分段"}</span>
            ))}
            {mode === "草稿" ? <b>草稿</b> : <i>正式</i>}
            <button onClick={handler}>保存</button>
        </div>
    );
}
`;

describe("i18n-auto extract: narrowed boundaries", () => {
    test("keeps business values inside callbacks and UI-call config fields protected", () => {
        const a = analyzeSource(NEGATIVE_FIXTURE, "fixture/negative.tsx");
        const texts = new Set(a.candidates.map((c) => c.text));
        // 回调内的保存参数、业务动作参数都不是文案
        expect(texts.has("待审核")).toBe(false);
        expect(texts.has("视频任务")).toBe(false);
        expect(texts.has("严格")).toBe(false);
        // UI 调用实参对象里的逻辑配置字段（key）不是文案
        expect(texts.has("copy")).toBe(false);
        // map 回调里的业务三元比较值不是文案
        expect(texts.has("合成成片")).toBe(false);
        // 回调内的 toast 文案属于确切展示位
        expect(texts.has("已保存")).toBe(true);
        expect(texts.has("已复制")).toBe(true);
        // typeof 判断操作数不是文案
        expect(texts.has("string")).toBe(false);
    });

    test("collects only rendered local collections, not same-named business objects", () => {
        const a = analyzeSource(NEGATIVE_FIXTURE, "fixture/negative.tsx");
        const ctx = a.candidates.filter((c) => c.text === "准备素材").map((c) => c.context);
        // steps 被 JSX 渲染 → 覆盖；labels/other 未被渲染 → 不覆盖
        expect(ctx).toEqual(["jsx-rendered-collection:steps"]);
    });

    test("rewritten output stays valid JSX/TS and is idempotent", () => {
        const a = analyzeSource(NEGATIVE_FIXTURE, "fixture/negative.tsx");
        const { code } = rewriteWithCandidates(NEGATIVE_FIXTURE, a, { runtime: RUNTIME });
        parseOk(code);
        expect(analyzeSource(code, "fixture/negative.tsx").candidates).toHaveLength(0);
    });
});

/**
 * 渲染位「带插值的模板串」：静态片段必须可译，且不得被碎片化改写。
 * 正确产物是整串重建：`${__t("A")}${x}${__t("B")}`。
 */
const TEMPLATE_FIXTURE = `
export default function P({ type, name, live }: any) {
    return (
        <div>
            <textarea placeholder={\`描述这组\${type}：商品、场景、光线与要强调的细节。\`} />
            <div aria-label={\`\${type}短语，点击加入或移出描述\`} />
            <button title={live ? \`\${name} · 拖动可调整位置\` : "打开助手"} />
        </div>
    );
}
`;

describe("i18n-auto extract: interpolated templates in render position", () => {
    test("collects static segments as translatable text", () => {
        const a = analyzeSource(TEMPLATE_FIXTURE, "fixture/template.tsx");
        // 模板文本段以 templateOnly 登记（只入字典，改写由整串重建负责）
        const texts = a.candidates.map((c) => c.text);
        expect(texts).toContain("描述这组");
        expect(texts).toContain("：商品、场景、光线与要强调的细节。");
        expect(texts).toContain("短语，点击加入或移出描述");
        expect(texts).toContain("· 拖动可调整位置");
        expect(texts).toContain("打开助手");
        // 纯表达式片段不产生候选
        expect(texts).not.toContain("type");
        expect(a.templates.length).toBe(3);
    });

    test("rewrites the whole template literal instead of its fragments", () => {
        const a = analyzeSource(TEMPLATE_FIXTURE, "fixture/template.tsx");
        const { code } = rewriteWithCandidates(TEMPLATE_FIXTURE, a, { runtime: RUNTIME });
        parseOk(code);
        expect(code).not.toContain("`__t(");
        expect(code).toContain('`${__t("描述这组")}${type}');
        expect(code).toContain('${type}${__t("短语，点击加入或移出描述")}');
        expect(analyzeSource(code, "fixture/template.tsx").candidates).toHaveLength(0);
    });

    // 强断言：不是「有候选」就算过，而是每个静态文本段都真的被包进 __t(...)
    test("every static segment of an interpolated template is actually wrapped in __t", () => {
        const a = analyzeSource(TEMPLATE_FIXTURE, "fixture/template.tsx");
        const segments = a.templates.flatMap((t) => t.texts);
        expect(segments).toEqual(["描述这组", "：商品、场景、光线与要强调的细节。", "短语，点击加入或移出描述", "· 拖动可调整位置"]);
        const { code } = rewriteWithCandidates(TEMPLATE_FIXTURE, a, { runtime: RUNTIME });
        parseOk(code);
        for (const seg of segments) {
            expect(code).toContain(`__t(${JSON.stringify(seg)})`);
        }
        // 表达式占位符本身绝不能被翻译
        for (const hole of ["type", "name", "live"]) {
            expect(code).not.toContain(`__t("${hole}")`);
        }
    });
});
