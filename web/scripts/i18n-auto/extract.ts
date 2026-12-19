/**
 * 唯一 AST 提取器（冻结接口 T2）。
 *   analyzeSource(source, id) -> Analysis   单文件：候选文案 + 确切替换范围 + 保护项
 *   scanProject(root)         -> ProjectScan 全项目聚合去重
 * 键：`auto.` + 归一化原文（保留点号/冒号，不拆 namespace）
 */
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";

/** 依赖从目标工程解析（本文件可能位于任意证据/临时目录，不能以自身位置为模块根）。 */
let deps: { parser: any; traverse: any; MagicString: any } | null = null;
function loadDeps(root?: string) {
    if (deps) return deps;
    const anchor = path.resolve(root ?? process.cwd(), "package.json");
    const req = createRequire(anchor);
    const parser = req("@babel/parser");
    const _traverse = req("@babel/traverse");
    // magic-string 是 ESM-only 包：在 bun 下 createRequire 拿到的是模块命名空间，
    // 需要取 .default，否则 `new MagicString` 会报 "Module is not a constructor"。
    const _magic = req("magic-string");
    const MagicString = _magic.MagicString ?? _magic.default ?? _magic;
    deps = { parser, traverse: _traverse.default || _traverse, MagicString };
    return deps;
}
const parseModule = (source: string, root?: string) => loadDeps(root).parser.parse(source, { sourceType: "unambiguous", plugins: ["jsx", "typescript", "decorators-legacy", "classProperties", "importAttributes"], errorRecovery: false });
const traverseAst = (ast: any, visitor: any, root?: string) => loadDeps(root).traverse(ast, visitor);

export const CJK_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
export const hasCJK = (text: string): boolean => CJK_PATTERN.test(text || "");
/** 只折叠空白，不改文字内容。 */
export const normalizeText = (text: string): string => String(text).replace(/\s+/g, " ").trim();
export const autoKeyOf = (text: string): string => "auto." + normalizeText(text);

export interface Candidate {
    text: string;
    key: string;
    /** 改写区间；start === end 表示「只入字典、不改写」（用于集合字面量中的原文）。 */
    start: number;
    end: number;
    context: string;
    line: number;
    column: number;
    /** 模板文本段：仅入字典，实际改写由 templates 单元整段重建。 */
    templateOnly?: boolean;
    /** 自定义注入代码，缺省为 __t(JSON.stringify(text))。 */
    code?: string | ((localName: string) => string);
}
export interface Protected {
    start: number;
    end: number;
    reason: string;
    text: string;
    line: number;
}
export interface Dynamic {
    start: number;
    end: number;
    text: string;
    context: string;
    line: number;
}
export type TemplateSegment = { kind: "text"; value: string } | { kind: "raw"; value: string } | { kind: "expr"; value: string; start: number; end: number };
export interface TemplateUnit {
    start: number;
    end: number;
    segments: TemplateSegment[];
    texts: string[];
    context: string;
    line: number;
}
export interface Analysis {
    id: string;
    candidates: Candidate[];
    protected: Protected[];
    dynamic: Dynamic[];
    templates: TemplateUnit[];
    parseError?: string;
}

export const DEFAULT_WHITELIST = {
    // actionLabel（#102）：WorkspaceErrorState/WorkspaceState 等空态组件的操作按钮文案属性，
    // 是纯展示位（如 actionLabel="重试"）。此前不在名单，导致页面错误态按钮五语残留中文。
    translatableAttrs: ["aria-label", "aria-description", "placeholder", "title", "alt", "label", "description", "tooltip", "hint", "actionLabel"],
    dataFields: ["id", "key", "type", "status", "value", "code", "kind", "role", "stage", "case", "event", "action", "variant", "slug", "route"],
    nonUiCallees: ["console", "warn", "error", "log", "debug", "info", "assert", "require", "captureException", "track", "report"],
    /** 显式点名的 UI 常量（模块级数组/对象字面量，且被渲染到 JSX）才翻译其中文案。 */
    uiConstantNames: ["PIPELINE", "STATUS_FILTERS"] as string[],
    /** 上述常量对象里被视为界面文案的字段；value/id/key/status 等逻辑字段一律不动。 */
    uiObjectTextFields: [
        "label",
        "title",
        "description",
        "placeholder",
        "hint",
        "tooltip",
        "text",
        "caption",
        "content",
        "message",
        "tip",
        "tips",
        "note",
        "notes",
        "summary",
        "subtitle",
        "heading",
        "emptyText",
        "okText",
        "cancelText",
        "confirmText",
    ] as string[],
    /** 这些调用只产生界面提示/弹窗，其字符串实参必然是 UI 文案（不含提示词协议与业务数据）。 */
    uiCallObjects: ["message", "notification", "toast", "Modal", "modal", "Toast", "Notify"] as string[],
    /** 状态设置器（React setState）实参必然是待展示文案：setStage("项目恢复失败…")。 */
    uiStateSetters: ["setStage", "setLoadError", "setDownloadError", "setPlanningSaveError", "setError", "setMessage"] as string[],
    /** 返回"展示文案"的函数名后缀：其 return 字面量最终会渲染到步骤条/空态。 */
    uiTextFunctionSuffixes: ["Detail"] as string[],
    /**
     * return 通道只在这些目录下启用（UI 表现层）。
     * 严禁扩到 lib/ 下的算法、提示词编译、媒体规格模块：
     * 那里的 *Label 函数（timeOfDayLabel / mediaSpecLabel …）返回值会拼进 LLM 提示词，
     * 翻译后等于改变送入模型的内容，属功能风险而非翻译收益。
     */
    uiTextFunctionPathHints: ["/pages/", "/components/"] as string[],
    manualSkipTexts: [] as string[],
    manualIncludeTexts: [] as string[],
    exclude: ["src/i18n/**", "**/*.test.ts", "**/*.test.tsx", "**/*.spec.ts", "**/*.spec.tsx", "**/*.d.ts", "**/__mocks__/**", "**/fixtures/**"],
};
export type Whitelist = typeof DEFAULT_WHITELIST;

function lineIndex(source: string) {
    const starts = [0];
    for (let i = 0; i < source.length; i += 1) if (source.charCodeAt(i) === 10) starts.push(i + 1);
    return (offset: number) => {
        let lo = 0;
        let hi = starts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (starts[mid] <= offset) lo = mid;
            else hi = mid - 1;
        }
        return { line: lo + 1, column: offset - starts[lo] + 1 };
    };
}

export function isExcluded(relPath: string, patterns: string[]): boolean {
    const target = relPath.replace(/\\/g, "/");
    return patterns.some((pattern) => {
        const escaped = pattern
            .replace(/[.+^${}()|[\]\\]/g, "\\$&")
            .replace(/\*\*/g, "\u0000")
            .replace(/\*/g, "[^/]*")
            .replace(/\u0000/g, ".*");
        return new RegExp("^" + escaped + "$").test(target);
    });
}

/**
 * 通道 G（#102）：被 JSX 渲染的展示标签变量里的条件/逻辑分支字面量。
 * 例：`const sortLabel = sort === "name" ? "按名称" : sort === "nodes" ? "按节点" : "最近更新";`
 *     `const projectFilterLabel = p === "all" ? "全部画布" : names.get(p) || "项目画布";`
 * 这些字面量不在 JSX 内（renderedPosition 会判定 not-jsx-eligible），但变量本身在 JSX 子树里渲染。
 *
 * 准入条件（全部满足才收）：
 *  1) 变量名像"展示标签"（/Label|LabelText|Caption|Heading|Placeholder|Hint|Empty|Text$/i）
 *     或字面量位于对象文案字段（textFields）的取值位上；
 *  2) 向上只穿过三元/逻辑/括号/数组/对象/useMemo|useCallback 回调；
 *  3) 三元里字面量必须在 consequent/alternate（不能是 test）；比较运算里不能在右侧（比较值属逻辑）；
 *  4) 终点必须是 VariableDeclarator，且该名字在 JSX 渲染子树里被使用。
 * 返回变量名，否则 null。
 */
/**
 * 通道 5 辅助：判断字面量是否位于"文案函数"的 return 语句中。
 * 准入（全部满足）：所在最近函数名以 Detail/Label/Text/Hint/Tip/Description/Message 结尾；
 * 且字面量向上只穿过 return/三元/逻辑/括号/模板，不进入其他函数体。
 * 这些函数的返回值最终被渲染成步骤说明、空态文案或错误提示。
 */
function currentTextFunctionName(p: any, suffixes: string[]): string | null {
    let cur = p.parentPath;
    let crossedReturn = false;
    for (let depth = 0; cur && depth < 12; depth += 1) {
        const t = cur.node?.type;
        if (t === "ReturnStatement") {
            crossedReturn = true;
            cur = cur.parentPath;
            continue;
        }
        if (t === "ConditionalExpression" || t === "LogicalExpression" || t === "ParenthesizedExpression" || t === "BinaryExpression" || t === "TemplateLiteral") {
            cur = cur.parentPath;
            continue;
        }
        if (t === "BlockStatement" || t === "SwitchCase" || t === "SwitchStatement" || t === "IfStatement") {
            cur = cur.parentPath;
            continue;
        }
        if (t === "FunctionDeclaration" || t === "FunctionExpression" || t === "ArrowFunctionExpression" || t === "ObjectMethod" || t === "ClassMethod") {
            if (!crossedReturn) return null;
            const name = cur.node.id?.name ?? cur.node.key?.name ?? "";
            if (!name) return null;
            return suffixes.some((s) => name.endsWith(s)) ? name : null;
        }
        return null;
    }
    return null;
}

const LABEL_VAR_RE = /(Label|LabelText|Caption|Heading|Placeholder|Hint|Empty|Text)$/i;
function renderedLabelVariable(p: any, renderedNames: Set<string>, textFields: string[], start: any, comparedNames?: Set<string>): string | null {
    let cur = p.parentPath;
    let crossedCallback = false;
    let textFieldHit = false;
    let branchPosition = false;
    while (cur) {
        const node = cur.node;
        const t = node?.type;
        if (!t) return null;
        if (t === "StringLiteral") {
            cur = cur.parentPath;
            continue;
        } // 起点
        if (t === "TemplateLiteral") return null;
        if (t === "ParenthesizedExpression") {
            cur = cur.parentPath;
            continue;
        }
        if (t === "ConditionalExpression") {
            // 只接受分支位置；test 里的字面量是逻辑比较值，必须排除。
            if (node.test && node.test.start <= start && node.test.end >= start) return null;
            branchPosition = true;
            cur = cur.parentPath;
            continue;
        }
        if (t === "LogicalExpression") {
            if (node.left && node.left.start <= start && node.left.end >= start && node.operator === "??") return null;
            branchPosition = true;
            cur = cur.parentPath;
            continue;
        }
        if (t === "BinaryExpression") return null; // ==/===/!== 的比较值一律不收
        if (t === "UnaryExpression") {
            cur = cur.parentPath;
            continue;
        }
        if (t === "ArrayExpression") {
            cur = cur.parentPath;
            continue;
        }
        if (t === "ObjectExpression") {
            cur = cur.parentPath;
            continue;
        }
        if (t === "ObjectProperty") {
            const keyName = String(node.key?.name ?? node.key?.value ?? "");
            const isValueSide = node.value && node.value.start <= start && node.value.end >= start;
            if (isValueSide) {
                // 值位：字段名必须是文案字段，否则视为数据映射（如 { all: "全部" } 之外的 key 映射）
                if (!textFields.includes(keyName)) return null;
                textFieldHit = true;
            }
            cur = cur.parentPath;
            continue;
        }
        if (t === "ArrowFunctionExpression" || t === "FunctionExpression") {
            if (crossedCallback) return null;
            const holder = cur.parentPath?.node;
            const calleeName = String(holder?.callee?.name ?? holder?.callee?.property?.name ?? "");
            if (holder?.type !== "CallExpression" || !["useMemo", "useCallback"].includes(calleeName)) return null;
            crossedCallback = true;
            cur = cur.parentPath;
            continue;
        }
        if (t === "CallExpression") {
            const calleeName = String(node.callee?.name ?? node.callee?.property?.name ?? "");
            if (!["useMemo", "useCallback"].includes(calleeName)) return null;
            cur = cur.parentPath;
            continue;
        }
        if (t === "VariableDeclarator") {
            const idName = node.id?.type === "Identifier" ? node.id.name : "";
            if (!idName) return null;
            if (!renderedNames.has(idName)) return null;
            // 硬门槛：必须确实经过条件分支，或位于对象文案字段的取值位。
            // 否则 `const { label } = props` 这类解构名会被误收（其值参与比较，注入即断逻辑）。
            if (!branchPosition && !textFieldHit) return null;
            // 变量名必须像展示标签，或字面量确实位于文案字段的取值位
            // （后者覆盖 `const items = [{ key, label: "全部画布" }]` 这类选项表变量：
            //  变量名可能叫 projectFilterItems/sortItems，但它整体渲染成下拉菜单）。
            // 目的：避免 `status`/`current`/`stage` 这类状态机变量被误收——
            //      它们只出现在条件/比较里，不会落在 label/title 等文案字段上。
            if (!LABEL_VAR_RE.test(idName) && !textFieldHit) return null;
            // 变量本身参与过比较运算 → 它是"逻辑值"而非"展示文案"，注入译文会破坏相等判断。
            if (comparedNames?.has(idName)) return null;
            return idName;
        }
        return null;
    }
    return null;
}

/**
 * 判断字符串字面量是否处于"会被渲染到界面"的位置。
 *  - 最近的 JSXExpressionContainer 必须是「文本位置」容器，或所在属性在白名单内；
 *  - 向上遍历遇到函数体（回调/内部函数）立即放弃：那类字符串是传参/协议/数据；
 *  - 中间出现非白名单 JSXAttribute（如 config={...}、style 对象）也放弃。
 * 返回上下文标签（用于报告），否则 null。
 */
function renderedPosition(p: any, translatableAttrs: string[]): string | null {
    if (!isRenderedExpressionValue(p)) return null;
    let cur = p.parentPath;
    while (cur) {
        const t = cur.node?.type;
        if (t === "FunctionDeclaration" || t === "FunctionExpression" || t === "ArrowFunctionExpression" || t === "ObjectMethod" || t === "ClassMethod") return null;
        if (t === "JSXAttribute") {
            const name = cur.node.name?.name ?? "";
            return translatableAttrs.includes(name) ? "attr-expr:" + name : null;
        }
        if (t === "JSXExpressionContainer") {
            // 属性容器（<X config={...} />）属传参数据，必须按属性名判定，不能当作渲染位置。
            const holder = cur.parent?.node;
            if (holder?.type === "JSXAttribute") {
                const name = holder.name?.name ?? "";
                return translatableAttrs.includes(name) ? "attr-expr:" + name : null;
            }
            return "jsx-expr";
        }
        if (t === "JSXElement" || t === "JSXFragment" || t === "Program") return null;
        cur = cur.parentPath;
    }
    return null;
}

/**
 * JSX 表达式中的字符串只有在表达式结果本身是展示值时才可翻译。
 * 条件测试、函数实参、对象/数组数据和模板插值都不是展示值。
 */
function isRenderedExpressionValue(p: any): boolean {
    let cur = p;
    while (cur?.parentPath) {
        const parent = cur.parentPath.node;
        const child = cur.node;
        if (parent?.type === "JSXExpressionContainer") return parent.expression === child;
        if (["ParenthesizedExpression", "TSAsExpression", "TSTypeAssertion", "TypeCastExpression"].includes(parent?.type)) {
            if (parent.expression !== child) return false;
            cur = cur.parentPath;
            continue;
        }
        if (parent?.type === "ConditionalExpression") {
            if (parent.test === child) return false;
            if (parent.consequent !== child && parent.alternate !== child) return false;
            cur = cur.parentPath;
            continue;
        }
        if (parent?.type === "LogicalExpression") {
            if (parent.right !== child) return false;
            cur = cur.parentPath;
            continue;
        }
        if (parent?.type === "BinaryExpression") {
            if (parent.operator !== "+" || (parent.left !== child && parent.right !== child)) return false;
            cur = cur.parentPath;
            continue;
        }
        return false;
    }
    return false;
}

interface StringOptionLabelSite {
    start: number;
    end: number;
    parameter: string;
    sourceText: string;
    translated: boolean;
}

/** Find safe string-option maps where one callback value feeds both value and label. */
function stringOptionLabelSites(declarationPath: any, initializer: any): StringOptionLabelSite[] {
    if (declarationPath.parentPath?.node?.kind !== "const") return [];
    if (!initializer?.elements?.length || !initializer.elements.every((item: any) => item?.type === "StringLiteral")) return [];
    const firstText = initializer.elements.find((item: any) => hasCJK(item.value))?.value;
    if (!firstText) return [];

    const name = declarationPath.node.id?.name;
    const binding = name ? declarationPath.scope.getBinding?.(name) : null;
    if (!binding || !binding.referencePaths.length) return [];

    const sites: StringOptionLabelSite[] = [];
    let safeReferenceCount = 0;
    for (const reference of binding.referencePaths) {
        const member = reference.parentPath;
        if (
            member?.node?.type === "MemberExpression" &&
            member.node.object === reference.node &&
            member.node.computed &&
            member.node.property?.type === "NumericLiteral" &&
            Number.isInteger(member.node.property.value) &&
            member.node.property.value >= 0 &&
            member.node.property.value < initializer.elements.length
        ) {
            safeReferenceCount += 1;
            continue;
        }
        const call = member?.parentPath;
        const callback = call?.node?.arguments?.[0];
        if (
            member?.node?.type !== "MemberExpression" ||
            member.node.computed ||
            member.node.object !== reference.node ||
            member.node.property?.name !== "map" ||
            call?.node?.type !== "CallExpression" ||
            call.node.callee !== member.node ||
            call.node.arguments.length !== 1 ||
            !callback ||
            callback.type !== "ArrowFunctionExpression" ||
            callback.params.length !== 1 ||
            callback.params[0]?.type !== "Identifier" ||
            callback.body?.type !== "ObjectExpression"
        ) {
            return [];
        }

        const containerPath = call.parentPath;
        const attributePath = containerPath?.parentPath;
        if (containerPath?.node?.type !== "JSXExpressionContainer" || attributePath?.node?.type !== "JSXAttribute" || attributePath.node.name?.name !== "options") {
            return [];
        }

        const properties = callback.body.properties;
        if (properties.length !== 2 || properties.some((property: any) => property?.type !== "ObjectProperty" || property.computed)) return [];
        const valueProperty = properties.find((property: any) => (property.key?.name ?? property.key?.value) === "value");
        const labelProperty = properties.find((property: any) => (property.key?.name ?? property.key?.value) === "label");
        const parameter = callback.params[0].name;
        if (valueProperty?.value?.type !== "Identifier" || valueProperty.value.name !== parameter) return [];
        const labelValue = labelProperty?.value;
        const translated =
            labelValue?.type === "CallExpression" && ["__t", "t", "i18nT"].includes(labelValue.callee?.name) && labelValue.arguments.length === 1 && labelValue.arguments[0]?.type === "Identifier" && labelValue.arguments[0].name === parameter;
        if (!(labelValue?.type === "Identifier" && labelValue.name === parameter) && !translated) return [];

        sites.push({ start: labelValue.start, end: labelValue.end, parameter, sourceText: normalizeText(firstText), translated });
        safeReferenceCount += 1;
    }
    return sites.length > 0 && safeReferenceCount === binding.referencePaths.length ? sites : [];
}

/**
 * 向上找"直接包住该实参"的 UI 反馈调用，且不得跨越函数边界
 * （Modal.confirm 的 onOk 回调、map 回调里的 message 属于用户交互逻辑，仍按回调内文案处理）。
 */
function directUiCallObject(p: any, uiCallObjects: string[], node: any, textFields: string[]): string | null {
    let cur = p.parentPath;
    while (cur) {
        const t = cur.node?.type;
        if (t === "FunctionDeclaration" || t === "FunctionExpression" || t === "ArrowFunctionExpression" || t === "ObjectMethod" || t === "ClassMethod") return null;
        if (t === "CallExpression") {
            const args = cur.node.arguments ?? [];
            const isArg = args.some((a: any) => a && a.start <= node.start && a.end >= node.end);
            if (!isArg) return null;
            // 只看**最近一层**调用：更外层的 UI 调用不能把内层普通调用的实参（业务数据/协议）拉进来。
            const callee = cur.node.callee;
            // 实参若是配置对象（message.success({ content, key, duration })），
            // 只有文案字段算 UI；key/id/type 等配置字段是逻辑值，必须保护。
            {
                let walker = p.parentPath;
                while (walker && walker.node !== cur.node) {
                    if (walker.node?.type === "ObjectProperty") {
                        const f = String(walker.node.key?.name ?? walker.node.key?.value ?? "");
                        if (!textFields.includes(f)) return null;
                    }
                    walker = walker.parentPath;
                }
            }
            const objectName = callee?.type === "MemberExpression" ? (callee.object?.name ?? "") : "";
            return uiCallObjects.includes(objectName) ? objectName : null;
        }
        cur = cur.parentPath;
    }
    return null;
}

/** 仅 import 说明符 / export…from 的 source / require 说明符视为模块路径（不是 UI 文案）。 */
function isModuleSpecifier(p: any): boolean {
    const parent = p.parent;
    if (!parent) return false;
    if (parent.type === "ImportDeclaration" || parent.type === "ExportAllDeclaration" || parent.type === "ExportNamedDeclaration") {
        return parent.source === p.node;
    }
    if (parent.type === "ImportSpecifier" || parent.type === "ImportDefaultSpecifier" || parent.type === "ImportNamespaceSpecifier") return true;
    if (parent.type === "CallExpression" && (parent.callee?.name === "require" || parent.callee?.name === "import")) return true;
    return false;
}

/**
 * 归一化 JSX 文本节点，并返回源码中"首/末个保留字符"之间的精确区间，用于改写。
 * - 解码常见 JSX/HTML 实体（&nbsp; &amp; &lt; &gt; &quot; &apos; &#N; &#xH;）
 * - 连续空白（换行/缩进）压缩为单个空格并去掉首尾空白，使 key 与 normalizeText 口径一致，
 *   从而 `{__t("…")}` 重写后不会被再次采集（幂等）。
 */
const NAMED_ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decodeEntity(body: string): string {
    if (body in NAMED_ENTITIES) return NAMED_ENTITIES[body];
    const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
}
export function normalizeJsxText(raw: string, baseOffset: number): { text: string; start: number; end: number } {
    // 逐字符扫描源码：实体整体作为一个"单元"（源宽 1..n，文本宽 1），其余字符源宽与文本宽相同。
    const units: { text: string; offset: number; width: number }[] = [];
    let i = 0;
    while (i < raw.length) {
        const rest = raw.slice(i);
        const m = /^&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/.exec(rest);
        if (m) {
            const body = m[1];
            let ch = m[0];
            if (body[0] === "#") {
                const cp = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
                if (Number.isFinite(cp)) ch = String.fromCodePoint(cp);
            } else {
                const named: Record<string, string> = { nbsp: "\u00a0", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
                if (named[body]) ch = named[body];
            }
            units.push({ text: ch, offset: i, width: m[0].length });
            i += m[0].length;
            continue;
        }
        units.push({ text: raw[i], offset: i, width: 1 });
        i += 1;
    }
    // 压缩空白并记录首/末保留单元的源码区间
    const kept: { text: string; offset: number; width: number }[] = [];
    let pendingSpace = false;
    for (const u of units) {
        if (/\s/.test(u.text)) {
            if (kept.length) pendingSpace = true;
            continue;
        }
        if (pendingSpace) {
            kept.push({ text: " ", offset: u.offset, width: 0 });
            pendingSpace = false;
        }
        kept.push(u);
    }
    if (!kept.length) return { text: "", start: baseOffset, end: baseOffset };
    const firstOffset = kept[0].offset + (kept[0].text === " " ? 0 : 0);
    const last = kept[kept.length - 1];
    const text = kept.map((u) => u.text).join("");
    return {
        text,
        start: baseOffset + kept[0].offset,
        end: baseOffset + last.offset + last.width,
    };
}

export function analyzeSource(source: string, id: string, whitelist: Whitelist = DEFAULT_WHITELIST): Analysis {
    const at = lineIndex(source);
    const candidates: Candidate[] = [];
    const protectedItems: Protected[] = [];
    const dynamic: Dynamic[] = [];
    const templates: TemplateUnit[] = [];
    const manualSkip = new Set(whitelist.manualSkipTexts.map(normalizeText));

    let ast: any;
    try {
        ast = parseModule(source);
    } catch (error) {
        return { id, candidates, protected: protectedItems, dynamic, templates, parseError: String(error) };
    }

    const protect = (node: any, reason: string) => {
        protectedItems.push({ start: node.start, end: node.end, reason, text: source.slice(node.start, node.end), line: at(node.start).line });
    };
    const add = (start: number, end: number, text: string, context: string, templateOnly = false, code?: Candidate["code"]) => {
        const pos = at(start);
        // templateOnly：文本段由 templates 单元负责整段重建，此处只登记键、不单独占编辑区间。
        candidates.push({ text, key: autoKeyOf(text), start, end, context, line: pos.line, column: pos.column, templateOnly, code });
    };

    // ---- 扩展覆盖：模块级常量集合被 JSX 渲染时，其中的静态文案也属于 UI 通道 ----
    // 背景：`const PIPELINE = ["解析章节", ...]` + `{PIPELINE.map(...)}` 只在 JSX 外定义，
    // 旧规则把所有集合字面量统一视为数据（collection-literal），导致英文界面残留中文。
    // 收敛条件：仅当该常量确实出现在某个 JSXExpressionContainer 子树中（即会被渲染）才启用，
    // 且跳过 dataFields（value/key/status…）与计算属性名，避免误伤业务数据与逻辑判断值。
    const collectionOwner = new Map<any, string>();
    const jsxRenderedNames = new Set<string>();
    const optionTableNames = new Set<string>();
    const displayOnlyOptionOwners = new Set<string>();
    const optionValueCandidateOwners = new Set<string>();
    const optionLabelUses: Array<{ owner: string; site: StringOptionLabelSite }> = [];
    // 预扫描：收集"在比较运算里出现过的标识符"（===/!==/==/!=）。
    // 通道 G 需要靠它排除源→目标映射变量：`const sourceLabel = x === "系统插件" ? "系统插件" : …`
    // 若把分支字面量改写为 __t("系统插件")，比较侧仍是原文，语义会瞬间改变（英文下永不相等）。
    const comparedNames = new Set<string>();
    traverseAst(ast, {
        BinaryExpression(p: any) {
            const op = p.node.operator;
            if (op !== "===" && op !== "!==" && op !== "==" && op !== "!=") return;
            for (const side of [p.node.left, p.node.right]) {
                if (side?.type === "Identifier") comparedNames.add(side.name);
            }
        },
    });
    // 预扫描：先收齐"出现在 JSX 渲染子树里的标识符名"，再做常量声明判定。
    // （单次遍历时声明常在 JSX 之前，集合为空会把被渲染的局部数组误判成业务数据。）
    traverseAst(ast, {
        JSXExpressionContainer(p: any) {
            p.traverse({
                Identifier(q: any) {
                    jsxRenderedNames.add(q.node.name);
                },
            });
        },
    });
    traverseAst(ast, {
        VariableDeclarator(p: any) {
            const idNode = p.node.id;
            if (idNode?.type !== "Identifier") return;
            // `const X = [...] as const` / `<T>[...]`：init 是 TSAsExpression / TSTypeAssertion，
            // 旧实现直接 return，导致整张「id → 展示名」表一张都采集不到（电商 catalog.ts 全军覆没）。
            const rawInit = p.node.init;
            const init = rawInit?.type === "TSAsExpression" || rawInit?.type === "TSTypeAssertion" ? rawInit.expression : rawInit;
            if (!init || (init.type !== "ArrayExpression" && init.type !== "ObjectExpression")) return;
            const named = whitelist.uiConstantNames.includes(idNode.name);
            const moduleScope = Boolean(p.parentPath?.parentPath?.isProgram?.());
            // 通道 A（原口径）：显式点名的模块级 UI 常量集合（数组/对象都可）。
            // 通道 B（扩展）：任何作用域的**数组**常量，只要该名字确实出现在 JSX 渲染子树中。
            //   对象常量（如 { status, label } 数据表）仍只在通道 A 下覆盖，避免把字段整体当文案。
            const renderedArray = !named && jsxRenderedNames.has(idNode.name) && init.type === "ArrayExpression";
            const optionSites = renderedArray ? stringOptionLabelSites(p, init) : [];
            if (optionSites.length) {
                displayOnlyOptionOwners.add(idNode.name);
                if (optionSites.some((site) => !site.translated)) optionValueCandidateOwners.add(idNode.name);
                for (const site of optionSites) {
                    if (!site.translated) optionLabelUses.push({ owner: idNode.name, site });
                }
            }
            // 通道 C（扩展）：模块级**选项表/标签页配置**——数组元素全是对象，且每个元素同时
            // 具备「视觉文案字段」(label/hint/choices/placeholder…) 与「逻辑字段」(value/id/key)。
            // 这类表常放在 .ts 里（如 previs-optics 的画幅选项、电商类型配置），JSX 侧只读取
            // item.label，故不要求名字出现在 JSX 子树；用结构形状做门控，防止把业务记录当文案。
            const textFields = whitelist.uiObjectTextFields;
            const listFields = ["choices", "options"];
            const optionTable = (() => {
                if (named) return false;
                if (init.type !== "ArrayExpression" || !init.elements.length) return false;
                return init.elements.every((el: any) => {
                    if (el?.type !== "ObjectExpression") return false;
                    const props = el.properties.filter((x: any) => x?.type === "ObjectProperty" && !x.computed);
                    const names = props.map((x: any) => String(x.key?.name ?? x.key?.value ?? ""));
                    const hasText = names.some((f: string) => textFields.includes(f) || listFields.includes(f));
                    const hasLogic = names.some((f: string) => whitelist.dataFields.includes(f));
                    return hasText && hasLogic;
                });
            })();
            // 通道 D（电商流程实证）：模块级「键 → 展示文案」纯字符串映射表，
            // 如 `const labels: Record<Step, string> = { material: "准备素材", … }`。
            // 只在两个条件同时成立时启用，避免误伤业务字典：
            //   1) 变量名以 label/text/title/copy/name 结尾（该族命名约定即“给人看的字”）；
            //   2) 每个属性值都是含中文的字符串字面量（只要有数字/布尔/表达式/空串就整体放弃）。
            // 防同名/死表误采：未被任何代码引用且未导出的常量表不进候选
            // （声明了却从未使用的文案表不构成展示位）。
            const exported = p.parentPath?.parentPath?.type === "ExportNamedDeclaration" || p.parentPath?.parentPath?.type === "ExportDefaultDeclaration";
            const referenced = exported || (p.scope.getBinding?.(idNode.name)?.referencePaths ?? []).length > 0;
            if (!named && !renderedArray && !optionTable && !referenced) return;
            const plainTextMap =
                !named &&
                moduleScope &&
                init.type === "ObjectExpression" &&
                /(?:labels?|texts?|titles?|copy|names?|msgs?|messages?)$/i.test(idNode.name) &&
                init.properties.length > 0 &&
                init.properties.every((x: any) => x?.type === "ObjectProperty" && !x.computed && x.value?.type === "StringLiteral" && hasCJK(x.value.value));
            if (plainTextMap) optionTableNames.add(idNode.name);
            if (plainTextMap) {
                for (const x of init.properties as any[]) collectionOwner.set(x.value, idNode.name);
                return;
            }
            // 通道 E（实证补口）：**对象数组的文案表**——每个元素都至少有一个 UI 文案字段
            // 且该字段值是中文；同时不含“长中文非文案字段”（提示词/指令模板的特征）。
            // 例：电商用途表 `[{ label: "主副图", imageType: "set", count: 2, summary: "…" }]`。
            const copyTable =
                !named &&
                init.type === "ArrayExpression" &&
                init.elements.length > 0 &&
                init.elements.every((el: any) => {
                    if (el?.type !== "ObjectExpression") return false;
                    const props = el.properties.filter((x: any) => x?.type === "ObjectProperty" && !x.computed);
                    const textHit = props.some((x: any) => textFields.includes(String(x.key?.name ?? x.key?.value ?? "")) && x.value?.type === "StringLiteral" && hasCJK(x.value.value));
                    if (!textHit) return false;
                    // 提示词/指令模板的特征：非文案字段里塞了长篇中文（>50 字），或字段名属 prompt 族。
                    return !props.some((x: any) => {
                        const f = String(x.key?.name ?? x.key?.value ?? "");
                        if (textFields.includes(f) || listFields.includes(f)) return false;
                        if (/prompt|instruction|system|template|protocol|schema/i.test(f)) return true;
                        return x.value?.type === "StringLiteral" && hasCJK(x.value.value) && x.value.value.length > 50;
                    });
                });
            // 通道 F（电商实证）：**二元组「id → 展示名」表**，如
            //   `const imageTypes = [["main", "电商主图"], …] as const;`
            // 生产 DOM 的 "Describe this groupAI 一键整套商品图" 就是「en 静态段 + 中文 label」，
            // 而这类表此前一张都没被采集（连 as const 都进不来）。
            // 门控：每个元素都是长度 ≥2 的纯字符串数组；下标 0 一律非中文（id/枚举）；
            //      下标 ≥1 至少有一个中文（展示名）。id 位置永远不产生候选。
            const tupleTable =
                !named &&
                init.type === "ArrayExpression" &&
                init.elements.length > 0 &&
                init.elements.every((el: any) => el?.type === "ArrayExpression" && el.elements.length >= 2 && el.elements.every((x: any) => x?.type === "StringLiteral")) &&
                init.elements.every((el: any) => !hasCJK(el.elements[0].value)) &&
                init.elements.some((el: any) => el.elements.slice(1).some((x: any) => hasCJK(x.value)));
            if (!named && !renderedArray && !optionTable && !plainTextMap && !copyTable && !tupleTable) return;
            if (named && !moduleScope) return;
            if (optionTable || copyTable || tupleTable) optionTableNames.add(idNode.name);
            if (tupleTable) {
                for (const el of init.elements as any[]) {
                    for (const item of el.elements.slice(1)) {
                        if (item?.type === "StringLiteral" && hasCJK(item.value)) collectionOwner.set(item, idNode.name);
                    }
                }
                return;
            }
            const walk = (n: any) => {
                if (!n || typeof n.type !== "string") return;
                if (n.type === "ArrayExpression") {
                    for (const el of n.elements) walk(el);
                    return;
                }
                if (n.type === "ObjectExpression") {
                    for (const prop of n.properties) {
                        if (prop?.type !== "ObjectProperty" || prop.computed) continue;
                        const field = prop.key?.name ?? prop.key?.value ?? "";
                        // 只翻界面文案字段；value/id/key/status 等逻辑字段与 dataFields 一律保持原样。
                        if (whitelist.dataFields.includes(field)) continue;
                        // 文案字段（label/hint…）直接取；choices/options 的值是"选项文案数组"，同样取。
                        if (!whitelist.uiObjectTextFields.includes(field) && !listFields.includes(field)) continue;
                        walk(prop.value);
                    }
                    return;
                }
                if (n.type === "StringLiteral") collectionOwner.set(n, idNode.name);
            };
            walk(init);
        },
    });

    for (const { owner, site } of optionLabelUses) {
        add(site.start, site.end, site.sourceText, "jsx-rendered-option-label:" + owner, false, (localName) => `${localName}(${site.parameter})`);
    }

    traverseAst(ast, {
        JSXText(p: any) {
            // Babel 的 JSXText.value 已做实体解码，字符偏移与源码不一致（node.end 按解码后长度计算），
            // 因此必须按源码重新截取：以 node.start 为起点向后扫描到下一个 '<' 为止。
            const nodeStart: number = p.node.start;
            // 用真实节点边界：node.end 在含实体/转义时会偏小，取后续内容直到下一个标签或表达式。
            const limit: number = Math.min(...[source.indexOf("<", nodeStart), source.indexOf("{", nodeStart)].filter((x) => x > nodeStart).concat([source.length]));
            const raw: string = source.slice(nodeStart, limit);
            // 已在表达式容器内的文本（含 `{__t("…")}`、`{"中文"}`）不是 UI 通道，跳过，
            // 保证重写结果再次分析时不再产生候选（幂等）。
            // 只有在 node.start 处就是 `{` 的才是表达式容器内的文本；文本中间的 `{expr}` 属正常插值，必须照常采集
            if (source[nodeStart] === "{") return;
            if (!hasCJK(raw)) return;
            // 归一化与源码位置映射：解码 JSX 实体并把空白（含换行/&nbsp;）压缩为单个空格，
            // 保证 key 与注入时传入的原文一致，且重写后不会再次被采集（幂等）。
            // 含 `{expr}` 插值时用 Babel children 精确切分：表达式节点的 source 区间已知，
            // 用它把文本段切成互不重叠的连续纯文本片段（正则切分会被表达式内的括号/字符串破坏）。
            const segs: { text: string; start: number; end: number }[] = [];
            const children: any[] = (p.parent?.node?.children ?? []).filter((c: any) => typeof c.start === "number" && typeof c.end === "number");
            if (children.some((c) => c.start > nodeStart && c.start < limit)) {
                let cur = nodeStart;
                for (const ch of children) {
                    if (ch.start <= nodeStart) continue;
                    if (ch.start > cur) segs.push(normalizeJsxText(source.slice(cur, ch.start), cur));
                    cur = Math.max(cur, ch.end);
                }
                if (cur < limit) segs.push(normalizeJsxText(source.slice(cur, limit), cur));
            } else {
                segs.push(normalizeJsxText(raw, nodeStart));
            }
            for (const seg of segs) {
                if (!seg.text) continue;
                if (manualSkip.has(normalizeText(seg.text))) {
                    protect(p.node, "manual-skip");
                    continue;
                }
                add(seg.start, seg.end, seg.text, "jsx-text");
            }
        },
        JSXAttribute(p: any) {
            const name: string = p.node.name?.name ?? "";
            if (!whitelist.translatableAttrs.includes(name)) return;
            let value = p.node.value;
            // 两种写法：title="中文"（裸字面量）与 title={"中文"}（表达式容器）；改写方式不同，必须区分
            let container = false;
            if (value?.type === "JSXExpressionContainer" && value.expression?.type === "StringLiteral") {
                value = value.expression;
                container = true;
            }
            // 属性表达式内的三元（label={cond ? "中文A" : "中文B"}）：两个分支都是 UI 文案，逐支登记。
            // 位置取各自字面量的 start/end，改写时各自替换成 __t("…")，不额外加花括号。
            if (value?.type === "JSXExpressionContainer") {
                const expr = value.expression;
                if (expr?.type === "ConditionalExpression") {
                    for (const branch of [expr.consequent, expr.alternate]) {
                        if (branch?.type !== "StringLiteral" || !hasCJK(branch.value)) continue;
                        const t = normalizeText(branch.value);
                        if (manualSkip.has(t)) {
                            protect(branch, "manual-skip");
                            continue;
                        }
                        add(branch.start, branch.end, t, "attr-expr:" + name);
                    }
                }
                return;
            }
            if (!value || value.type !== "StringLiteral" || !hasCJK(value.value)) return;
            if (manualSkip.has(normalizeText(value.value))) {
                protect(value, "manual-skip");
                return;
            }
            add(value.start, value.end, normalizeText(value.value), (container ? "attr-expr:" : "attr:") + name);
        },
        StringLiteral(p: any) {
            const node = p.node;
            if (!hasCJK(node.value)) return;
            const parent = p.parent;
            const normalized = normalizeText(node.value);
            if (manualSkip.has(normalized)) {
                protect(node, "manual-skip");
                return;
            }
            // 幂等性前置：已被 __t/t 包裹的字符串不得再登记（重写产物会被再次分析）。
            // 必须排在所有新增通道之前，否则渲染位置判定会把它重新收成候选。
            {
                const holder = p.parent;
                const callee = holder?.type === "CallExpression" ? holder.callee : null;
                const calleeName = callee?.name ?? callee?.property?.name ?? callee?.object?.name ?? "";
                if (callee && ["t", "i18nT", "__t"].includes(calleeName)) {
                    protect(node, "already-t");
                    return;
                }
            }
            if (isModuleSpecifier(p)) {
                protect(node, "module-specifier");
                return;
            }
            if (p.findParent((q: any) => q.isTSType() || q.isTSTypeAnnotation() || q.isTSLiteralType())) {
                protect(node, "ts-type");
                return;
            }
            // JSX 属性字面量统一由 JSXAttribute visitor 判定（避免重复登记/重复报告保护项）
            if (parent?.type === "JSXAttribute") return;
            if (parent?.type === "JSXExpressionContainer" && parent.parent?.type === "JSXAttribute") return; // 由 JSXAttribute 处理
            if (parent?.type === "SwitchCase" && parent.test === node) {
                protect(node, "switch-case-value");
                return;
            }
            if (parent?.type === "BinaryExpression" && ["==", "===", "!=", "!==", "in"].includes(parent.operator)) {
                protect(node, "comparison-operand");
                return;
            }
            if (parent?.type === "ObjectProperty" && parent.key === node) {
                protect(node, "object-key");
                return;
            }
            if (parent?.type === "ObjectProperty" && whitelist.dataFields.includes(parent.key?.name ?? parent.key?.value ?? "")) {
                protect(node, "data-field");
                return;
            }
            // 模块级常量集合中、且该集合确实被渲染到 JSX 的静态文案 → 视为 UI 通道。
            // 只改值不改结构：字面量本身位于数组/对象字面量内，替换成 __t("…") 仍是合法表达式。
            const owner = collectionOwner.get(node);
            if (owner && (jsxRenderedNames.has(owner) || optionTableNames.has(owner))) {
                if (!displayOnlyOptionOwners.has(owner) || optionValueCandidateOwners.has(owner)) {
                    const end = displayOnlyOptionOwners.has(owner) ? node.start : node.end;
                    add(node.start, end, normalized, "jsx-rendered-collection:" + owner);
                }
                return;
            }
            // ---- 新增通道 3（#102）：被 JSX 渲染的展示标签变量中的条件/逻辑分支 ----
            // 必须在 collection-literal 保护之前判定：`useMemo(() => [...])` 回调里的对象数组
            // 正是 collection-literal 的典型命中，但它最终渲染为下拉菜单 label。
            const labelVar = renderedLabelVariable(p, jsxRenderedNames, whitelist.uiObjectTextFields, node.start, comparedNames);
            if (labelVar) {
                add(node.start, node.end, normalized, "jsx-rendered-label:" + labelVar);
                return;
            }
            // ---- 新增通道 1：处于 JSX 渲染位置（花括号容器/白名单属性）内的静态字符串 ----
            // 覆盖：内联数组/对象里的 UI 文案、三元与逻辑分支、拼接、容器直写。
            // 边界：向上查找遇到函数体（回调/内部函数）即放弃——回调里的字符串通常是传参/协议；
            //       遇到非白名单 JSXAttribute 也放弃（配置对象/数据属性）。
            const rendered = renderedPosition(p, whitelist.translatableAttrs);
            if (rendered) {
                add(node.start, node.end, normalized, rendered);
                return;
            }
            // ---- 新增通道 2：UI 反馈调用（message.success / notification.error …）的实参 ----
            // 这类调用只产生界面提示（toast/弹窗），其字符串必然是文案，不是数据或协议。
            // 判定必须在 collection-literal 之前：toast 的对象实参本身也是"集合字面量"。
            const uiObj = directUiCallObject(p, whitelist.uiCallObjects, node, whitelist.uiObjectTextFields);
            if (uiObj) {
                add(node.start, node.end, normalized, "ui-call:" + uiObj);
                return;
            }
            // ---- 新增通道 4（#109）：状态设置器实参 ----
            // setStage("项目恢复失败：…") / setLoadError("…")：React setState 的字符串实参
            // 最终一定被渲染出来，属于纯展示文案；但它既不在 JSX 内，也不是 UI 调用对象。
            if (parent?.type === "CallExpression") {
                const setterName = parent.callee?.name ?? parent.callee?.property?.name ?? "";
                if (setterName && whitelist.uiStateSetters.includes(setterName) && whitelist.uiTextFunctionPathHints.some((h) => ("/" + id.replace(/\\/g, "/")).includes(h))) {
                    add(node.start, node.end, normalized, "ui-state-setter:" + setterName);
                    return;
                }
            }
            // ---- 新增通道 5（#109）：文案函数的 return 字面量 ----
            // `function stepDetail(){ switch(...){ case "material": return "添加商品图，并描述想要的画面" } }`
            // 函数名以 Detail/Label/Text 等结尾 ⇒ 返回值是展示文案，最终渲染到卡片/步骤条。
            {
                const inUiLayer = whitelist.uiTextFunctionPathHints.some((h) => ("/" + id.replace(/\\/g, "/")).includes(h));
                const fnName = inUiLayer ? currentTextFunctionName(p, whitelist.uiTextFunctionSuffixes) : null;
                if (fnName) {
                    add(node.start, node.end, normalized, "ui-text-return:" + fnName);
                    return;
                }
            }
            if (parent?.type === "ObjectProperty" || parent?.type === "ArrayExpression") {
                protect(node, "collection-literal");
                return;
            }
            const callee = parent?.type === "CallExpression" ? parent.callee : null;
            const calleeName = callee?.name ?? callee?.property?.name ?? callee?.object?.name ?? "";
            if (callee && whitelist.nonUiCallees.includes(calleeName)) {
                protect(node, "non-ui-call");
                return;
            }
            if (callee && ["t", "i18nT", "__t"].includes(calleeName)) {
                protect(node, "already-t");
                return;
            }
            const pos = at(node.start);
            // 冻结口径（T2 验收第 20 条）：仅 JSX 静态文本与白名单属性可注入；
            // 其余中文串一律只做统计，不生成候选（避免误译枚举/数据/普通实参）。
            protectedItems.push({ start: node.start, end: node.end, reason: "not-jsx-eligible", text: source.slice(node.start, node.end), line: pos.line });
            void calleeName;
        },
        TemplateLiteral(p: any) {
            const hasHole = p.node.expressions.length > 0;
            const quasisCJK = p.node.quasis.some((q: any) => hasCJK(q.value.cooked ?? q.value.raw));
            if (!hasHole) {
                // 无插值模板串（`中文`）：等价静态字面量，渲染位置/UI 反馈位置才登记，
                // 否则与普通字符串一致地只做统计（不误伤提示词模板协议）。
                if (!quasisCJK) return;
                const text = normalizeText(p.node.quasis.map((q: any) => q.value.cooked ?? q.value.raw).join(""));
                if (!text) return;
                const uiObj = directUiCallObject(p, whitelist.uiCallObjects, p.node, whitelist.uiObjectTextFields);
                if (uiObj) {
                    add(p.node.start, p.node.end, text, "ui-call:" + uiObj);
                    return;
                }
                const rendered = renderedPosition(p, whitelist.translatableAttrs);
                if (rendered) {
                    add(p.node.start, p.node.end, text, rendered);
                    return;
                }
                const pos0 = at(p.node.start);
                protectedItems.push({ start: p.node.start, end: p.node.end, reason: "not-jsx-eligible", text: source.slice(p.node.start, p.node.end), line: pos0.line });
                return;
            }
            if (!quasisCJK) return;
            const pos = at(p.node.start);
            // ---- 渲染位带插值模板：整串作为模板候选（templates），由重写阶段整段重建 ----
            // 例：placeholder={`描述这组${type}：商品、场景……`}。切成碎片会不可译且破坏语法，
            // 因此记下分段（文本段 + 表达式原文），重写时重建为 `${__t("A")}${x}${__t("B")}`。
            const tplRendered = renderedPosition(p, whitelist.translatableAttrs);
            const tplUiObj = !tplRendered && directUiCallObject(p, whitelist.uiCallObjects, p.node, whitelist.uiObjectTextFields);
            // 通道4b（#110）：setStage(`项目恢复失败：${errorText(cause)}，可从历史项目重试或新建项目`)
            // 只收录模板的**静态段**（`项目恢复失败：` / `，可从历史项目重试或新建项目`），
            // 动态插值 ${errorText(...)} 原样保留，不包裹、不翻译。
            const tplSetter =
                !tplRendered &&
                !tplUiObj &&
                (() => {
                    let cur = p.parentPath;
                    for (let d = 0; cur && d < 6; d += 1) {
                        if (cur.node?.type === "CallExpression") {
                            const n = cur.node.callee?.name ?? cur.node.callee?.property?.name ?? "";
                            return n && whitelist.uiStateSetters.includes(n) ? n : null;
                        }
                        if (cur.node?.type === "TemplateLiteral") {
                            cur = cur.parentPath;
                            continue;
                        }
                        return null;
                    }
                    return null;
                })();
            const inUiLayerTpl = whitelist.uiTextFunctionPathHints.some((h) => ("/" + id.replace(/\\/g, "/")).includes(h));
            const tplContext = tplRendered || (tplUiObj ? "ui-call:" + tplUiObj : null) || (tplSetter && inUiLayerTpl ? "ui-setter:" + tplSetter : null);
            if (tplContext) {
                const segments: TemplateSegment[] = [];
                const texts: string[] = [];
                let usable = true;
                for (let k = 0; k < p.node.quasis.length; k++) {
                    const q = p.node.quasis[k];
                    const raw: string = q.value.raw;
                    if ((q.value.cooked ?? raw) !== raw) {
                        usable = false;
                        break;
                    }
                    if (hasCJK(raw)) {
                        const trimmed = normalizeText(raw);
                        if (trimmed) {
                            segments.push({ kind: "text", value: trimmed });
                            texts.push(trimmed);
                        } else segments.push({ kind: "raw", value: raw });
                    } else {
                        segments.push({ kind: "raw", value: raw });
                    }
                    const expr = p.node.expressions[k];
                    if (expr) segments.push({ kind: "expr", value: source.slice(expr.start, expr.end), start: expr.start, end: expr.end });
                }
                if (usable && texts.length) {
                    templates.push({ start: p.node.start, end: p.node.end, segments, texts, context: tplContext, line: pos.line });
                    for (const t of texts) add(-1, -1, t, tplContext + ":part", true);
                    return;
                }
            }
            dynamic.push({ start: p.node.start, end: p.node.end, text: source.slice(p.node.start, p.node.end), context: "template-with-holes", line: pos.line });
        },
    });

    // 终局校验：同一文件内某文案一旦出现在 switch 分支或比较操作数位置，则它的**所有**出现都排除。
    // 理由：这类字符串是"逻辑键"，只要有一处被改写成 __t("…") 而另一处仍是原文，
    // 分支匹配/相等判断立刻失配（英文界面下永不命中）。宁可漏翻，不可断逻辑。
    const unquote = (s: string) => s.replace(/^[`"']|[`"']$/g, "");
    const logicTexts = new Set(protectedItems.filter((p) => p.reason === "switch-case-value" || p.reason === "comparison-operand").map((p) => unquote(p.text)));
    const keptCandidates = logicTexts.size ? candidates.filter((c) => !logicTexts.has(c.text)) : candidates;

    return { id, candidates: keptCandidates, protected: protectedItems, dynamic, templates };
}

export function scanProject(root: string, options: { include?: string[]; whitelist?: Whitelist } = {}) {
    const whitelist = options.whitelist ?? DEFAULT_WHITELIST;
    loadDeps(root); // 以目标工程为模块根解析 @babel/* 与 magic-string
    const include = (options.include ?? ["src/"]).map((p) => path.resolve(root, p));
    const files: string[] = [];
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (["node_modules", "dist", "build", ".git"].includes(entry.name)) continue;
                walk(full);
                continue;
            }
            if (!/\.(js|jsx|ts|tsx)$/.test(entry.name)) continue;
            const rel = path.relative(root, full).replace(/\\/g, "/");
            if (isExcluded(rel, whitelist.exclude)) continue;
            files.push(full);
        }
    };
    for (const dir of include) if (fs.existsSync(dir)) walk(dir);

    const analyses: Analysis[] = [];
    const byText = new Map<string, { key: string; text: string; files: string[] }>();
    const totals = { files: 0, candidates: 0, protected: 0, dynamic: 0, parseErrors: 0 };
    for (const file of files.sort()) {
        const rel = path.relative(root, file).replace(/\\/g, "/");
        const source = fs.readFileSync(file, "utf8");
        if (!hasCJK(source)) continue;
        const analysis = analyzeSource(source, rel, whitelist);
        analyses.push(analysis);
        totals.files += 1;
        totals.candidates += analysis.candidates.length;
        totals.protected += analysis.protected.length;
        totals.dynamic += analysis.dynamic.length;
        if (analysis.parseError) totals.parseErrors += 1;
        for (const c of analysis.candidates) {
            const hit = byText.get(c.text);
            if (hit) {
                if (!hit.files.includes(rel)) hit.files.push(rel);
            } else byText.set(c.text, { key: c.key, text: c.text, files: [rel] });
        }
    }
    const entries = [...byText.values()].sort((a, b) => a.key.localeCompare(b.key));
    return { root, totals, entries, analyses };
}

export function buildMessageBundles(entries: Array<{ key: string; text: string }>, locales: string[]) {
    const bundles: Record<string, Record<string, string>> = {};
    for (const locale of locales) {
        const bundle: Record<string, string> = {};
        for (const entry of entries) bundle[entry.key] = locale === "zh-CN" ? entry.text : "";
        bundles[locale] = bundle;
    }
    return bundles;
}

/** 构建期内存改写：__t(...) 注入，不改磁盘源码。 */
export function rewriteWithCandidates(source: string, analysis: Analysis, options: { runtime?: string; localName?: string } = {}) {
    if (!analysis.candidates.length) return { code: source, changed: false };
    const localName = options.localName ?? "__t";
    const runtime = options.runtime ?? "/src/i18n/generated-auto/runtime.ts";
    const candidateCode = (candidate: Candidate) => (typeof candidate.code === "function" ? candidate.code(localName) : (candidate.code ?? localName + "(" + JSON.stringify(candidate.text) + ")"));
    const ms = new (loadDeps().MagicString)(source);
    // 区间治理：整句 JSX 文本可能包含内层表达式产生的候选，MagicString 不允许重叠编辑。
    // 按 start 升序、区间长的优先；被包含的子区间直接丢弃（已由整句覆盖）。
    const tplUnits = analysis.templates ?? [];
    const tplRanges = tplUnits.map((t) => [t.start, t.end] as const);
    // ${} 表达式内部的中文字面量（如 teamName || "当前团队"）同样要译，
    // 但它必须落在整段重建里，否则会与模板区间冲突。
    const escapeTplText = (text: string) => text.replace(/[`\\]/g, (m) => "\\" + m).replace(/\$\{/g, "\\${");
    // ${} 表达式内部可能还嵌着模板串：内层模板整段重建，普通候选只替换字面量。
    const rewriteExpr = (text: string, base: number, endPos: number, self: TemplateUnit) => {
        const innerTpl = tplUnits.filter((t) => t !== self && t.start >= base && t.end <= endPos).sort((a, b) => a.start - b.start);
        const inner = analysis.candidates.filter((c) => !c.templateOnly && c.start >= base && c.end <= endPos && !innerTpl.some((t) => c.start >= t.start && c.start < t.end)).sort((a, b) => a.start - b.start);
        const pieces = [...innerTpl.map((t) => ({ start: t.start, end: t.end, code: buildTemplate(t) })), ...inner.map((c) => ({ start: c.start, end: c.end, code: candidateCode(c) }))].sort((a, b) => a.start - b.start);
        if (!pieces.length) return text;
        let out = "";
        let at2 = base;
        for (const c of pieces) {
            if (c.start < at2) continue;
            out += source.slice(at2, c.start) + c.code;
            at2 = c.end;
        }
        return out + source.slice(at2, endPos);
    };
    function buildTemplate(unit: TemplateUnit): string {
        const body = unit.segments.map((seg) => (seg.kind === "text" ? "${" + localName + "(" + JSON.stringify(seg.value) + ")}" : seg.kind === "expr" ? "${" + rewriteExpr(seg.value, seg.start, seg.end, unit) + "}" : escapeTplText(seg.value))).join("");
        return "`" + body + "`";
    }
    // 模板文本段：整段重建，作为单个区间参与重叠治理。
    const tplCandidates: Candidate[] = tplUnits.map((t) => ({
        text: t.texts[0] ?? "",
        key: autoKeyOf(t.texts[0] ?? ""),
        start: t.start,
        end: t.end,
        context: t.context + ":template",
        line: t.line,
        column: 0,
        templateOnly: true,
    }));
    const ordered = [...analysis.candidates.filter((c) => !c.templateOnly), ...tplCandidates].sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
    const kept: Candidate[] = [];
    let cursor = -1;
    for (const c of ordered) {
        if (c.end <= c.start) continue;
        if (c.start < cursor) continue; // 与已保留区间重叠 → 丢弃
        kept.push(c);
        cursor = c.end;
    }
    // 区间落在模板内部的普通候选同样丢弃（已由整段重建覆盖）
    const inTemplate = (start: number) => tplRanges.some(([s, e]) => start >= s && start < e);
    const tplByStart = new Map(tplUnits.map((t) => [t.start, t] as const));
    for (const c of kept) {
        if (inTemplate(c.start)) {
            // 整段重建模板：文本段包 __t()，${} 表达式原样保留。
            const unit = tplByStart.get(c.start);
            if (!unit) continue;
            const body = unit.segments
                .map((seg) => {
                    if (seg.kind === "text") return "${" + localName + "(" + JSON.stringify(seg.value) + ")}";
                    if (seg.kind === "expr") return "${" + rewriteExpr(seg.value, seg.start, seg.end, unit) + "}";
                    return escapeTplText(seg.value);
                })
                .join("");
            ms.overwrite(unit.start, unit.end, "`" + body + "`");
            continue;
        }
        const call = candidateCode(c);
        // jsx-text / attr（裸字符串值）需要包成表达式容器；attr-expr 已在容器内，直接替换字面量。
        // jsx-expr / jsx-rendered-collection 本身就是表达式位置（数组元素、条件分支、表达式容器内），只替换字面量。
        const needsBraces = c.context === "jsx-text" || (c.context.startsWith("attr:") && !c.context.startsWith("attr-expr:"));
        ms.overwrite(c.start, c.end, needsBraces ? `{${call}}` : call);
    }
    ms.prepend(`import { ${localName} } from "${runtime}";\n`);
    return { code: ms.toString(), changed: true };
}
