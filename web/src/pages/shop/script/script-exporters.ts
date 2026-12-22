import { calculateTotalDurationSec, normalizeShot, type ShopScriptProductInfo, type ShopScriptShot } from "@/services/api/viral-plan";

export interface ScriptExportContext {
    title: string;
    productInfo: ShopScriptProductInfo;
    directorLabel?: string;
    characterName?: string;
    voiceLabel?: string;
    aspectRatio?: string;
    shots: readonly ShopScriptShot[];
}

function safeCell(value?: string | number): string {
    return String(value ?? "")
        .replace(/\|/g, "\\|")
        .replace(/\r?\n/g, "<br/>")
        .trim();
}

function escapeHtml(value?: string | number): string {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function formatFilename(title: string, ext: string): string {
    const cleaned = title
        .trim()
        .replace(/[\\/:*?"<>|]+/g, "-")
        .replace(/\s+/g, "_")
        .slice(0, 60);
    return `${cleaned || "ecommerce-script"}.${ext}`;
}

/** 生成标准 Markdown (.md) 电商带货剧本与分镜表。 */
export function buildScriptMarkdown(ctx: ScriptExportContext): string {
    const totalDuration = calculateTotalDurationSec(ctx.shots);
    const lines: string[] = [];

    lines.push(`# ${ctx.title.trim() || "电商带货剧本"}`);
    lines.push("");
    lines.push(`- **总时长**：${totalDuration} 秒（共 ${ctx.shots.length} 镜）`);
    if (ctx.aspectRatio) lines.push(`- **目标画幅**：${ctx.aspectRatio}`);
    if (ctx.directorLabel) lines.push(`- **导演方法**：${ctx.directorLabel}`);
    if (ctx.characterName) {
        lines.push(`- **出镜角色**：${ctx.characterName}${ctx.voiceLabel ? `（音色：${ctx.voiceLabel}）` : ""}`);
    }
    if (ctx.productInfo.name) lines.push(`- **商品名称**：${ctx.productInfo.name}`);
    if (ctx.productInfo.category) lines.push(`- **商品类目**：${ctx.productInfo.category}`);
    if (ctx.productInfo.targetAudience) lines.push(`- **目标人群**：${ctx.productInfo.targetAudience}`);
    if (ctx.productInfo.priceOrPromo) lines.push(`- **价格/促销**：${ctx.productInfo.priceOrPromo}`);
    if (ctx.productInfo.sellingPoints && ctx.productInfo.sellingPoints.length > 0) {
        lines.push(`- **核心卖点**：${ctx.productInfo.sellingPoints.join("；")}`);
    }
    if (ctx.productInfo.notes) lines.push(`- **补充约束**：${ctx.productInfo.notes}`);

    lines.push("");
    lines.push("## 结构化分镜表");
    lines.push("");
    lines.push("| 镜号 | 时长(s) | 景别 | 画面与动作 | 屏幕花字 | 口播台词 | BGM/情绪 | 卖点对应 |");
    lines.push("| :---: | :---: | :---: | :--- | :--- | :--- | :--- | :--- |");

    ctx.shots.forEach((shot, idx) => {
        const visualAction = [shot.visual, shot.action].filter((v) => v && v.trim()).join(" / ");
        lines.push(`| ${shot.index || idx + 1} | ${shot.durationSec} | ${safeCell(shot.shotSize)} | ${safeCell(visualAction)} | ${safeCell(shot.notes)} | ${safeCell(shot.dialogue)} | ${safeCell(shot.audio)} | ${safeCell(shot.productFocus)} |`);
    });

    lines.push("");
    lines.push("---");
    lines.push("_由 Caelum AI 电商带货剧本工作室导出_");
    return lines.join("\n");
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadScriptMarkdown(ctx: ScriptExportContext): void {
    const md = buildScriptMarkdown(ctx);
    downloadTextFile(formatFilename(ctx.title, "md"), md, "text/markdown;charset=utf-8");
}

/** 生成带 @media print 样式的纯前端排版 HTML 文档（不依赖重量级 PDF/Word 库）。 */
export function buildScriptPrintHtml(ctx: ScriptExportContext): string {
    const totalDuration = calculateTotalDurationSec(ctx.shots);
    const title = escapeHtml(ctx.title.trim() || "电商带货剧本");
    const sellingPoints = (ctx.productInfo.sellingPoints || []).filter(Boolean).join("、");

    const rowsHtml = ctx.shots
        .map((shot, idx) => {
            const visual = [shot.visual, shot.action].filter((v) => v && v.trim()).join("\n");
            return `
                <tr>
                    <td class="col-center"><strong>#${escapeHtml(shot.index || idx + 1)}</strong></td>
                    <td class="col-center">${escapeHtml(shot.durationSec)}s</td>
                    <td class="col-center">${escapeHtml(shot.shotSize || "—")}</td>
                    <td class="col-pre">${escapeHtml(visual || "—")}</td>
                    <td class="col-pre">${escapeHtml(shot.notes || "—")}</td>
                    <td class="col-pre">${escapeHtml(shot.dialogue || "—")}</td>
                    <td class="col-pre">${escapeHtml(shot.audio || "—")}</td>
                    <td class="col-pre">${escapeHtml(shot.productFocus || "—")}</td>
                </tr>
            `;
        })
        .join("");

    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title} - 分镜剧本打印版</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 32px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    color: #18181b;
    background: #ffffff;
    line-height: 1.55;
    font-size: 13px;
  }
  .print-toolbar {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
    margin-bottom: 16px;
  }
  .print-btn {
    padding: 7px 14px;
    border-radius: 8px;
    border: 1px solid #18181b;
    background: #18181b;
    color: #ffffff;
    font-size: 13px;
    cursor: pointer;
  }
  .doc-header {
    border-bottom: 2px solid #18181b;
    padding-bottom: 14px;
    margin-bottom: 18px;
  }
  .doc-eyebrow {
    font-size: 11px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #52525b;
    margin: 0 0 6px;
  }
  h1 {
    margin: 0;
    font-size: 22px;
    font-weight: 700;
  }
  .meta-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px 16px;
    padding: 14px 16px;
    border: 1px solid #e4e4e7;
    border-radius: 10px;
    background: #fafafa;
    margin-bottom: 20px;
  }
  .meta-item { font-size: 12px; }
  .meta-label { color: #71717a; display: block; margin-bottom: 2px; }
  .meta-value { font-weight: 600; color: #18181b; word-break: break-word; }
  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
    font-size: 12px;
  }
  th, td {
    border: 1px solid #d4d4d8;
    padding: 8px 9px;
    vertical-align: top;
    text-align: left;
    word-break: break-word;
  }
  th {
    background: #f4f4f5;
    font-weight: 600;
    color: #27272a;
  }
  tr { page-break-inside: avoid; break-inside: avoid; }
  .col-center { text-align: center; white-space: nowrap; }
  .col-pre { white-space: pre-wrap; }
  .doc-footer {
    margin-top: 20px;
    font-size: 11px;
    color: #71717a;
    text-align: right;
  }
  @media print {
    @page { size: A4 landscape; margin: 12mm; }
    body { padding: 0; font-size: 11px; }
    .print-toolbar { display: none !important; }
    .meta-grid { background: #ffffff !important; border-color: #a1a1aa; }
    th { background: #f4f4f5 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
  <div class="print-toolbar">
    <button type="button" class="print-btn" onclick="window.print()">打印 / 另存为 PDF</button>
  </div>
  <header class="doc-header">
    <p class="doc-eyebrow">Caelum AI · 电商带货剧本分镜单</p>
    <h1>${title}</h1>
  </header>
  <section class="meta-grid">
    <div class="meta-item"><span class="meta-label">总时长 / 镜头数</span><span class="meta-value">${escapeHtml(totalDuration)} 秒 · ${escapeHtml(ctx.shots.length)} 镜</span></div>
    <div class="meta-item"><span class="meta-label">目标画幅</span><span class="meta-value">${escapeHtml(ctx.aspectRatio || "9:16")}</span></div>
    <div class="meta-item"><span class="meta-label">导演方法</span><span class="meta-value">${escapeHtml(ctx.directorLabel || "默认")}</span></div>
    <div class="meta-item"><span class="meta-label">商品名称</span><span class="meta-value">${escapeHtml(ctx.productInfo.name || "—")}</span></div>
    <div class="meta-item"><span class="meta-label">出镜角色 / 音色</span><span class="meta-value">${escapeHtml(ctx.characterName || "—")}${ctx.voiceLabel ? ` / ${escapeHtml(ctx.voiceLabel)}` : ""}</span></div>
    <div class="meta-item"><span class="meta-label">目标人群 / 促销</span><span class="meta-value">${escapeHtml([ctx.productInfo.targetAudience, ctx.productInfo.priceOrPromo].filter(Boolean).join(" · ") || "—")}</span></div>
    ${sellingPoints ? `<div class="meta-item" style="grid-column: span 3;"><span class="meta-label">核心卖点</span><span class="meta-value">${escapeHtml(sellingPoints)}</span></div>` : ""}
  </section>
  <table>
    <thead>
      <tr>
        <th style="width: 50px; text-align: center;">镜号</th>
        <th style="width: 58px; text-align: center;">时长</th>
        <th style="width: 70px; text-align: center;">景别</th>
        <th style="width: 24%;">画面与动作</th>
        <th style="width: 14%;">屏幕花字</th>
        <th style="width: 22%;">口播台词</th>
        <th style="width: 12%;">BGM / 情绪</th>
        <th style="width: 12%;">卖点对应</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml || `<tr><td colspan="8" style="text-align: center; color: #71717a; padding: 24px;">暂无分镜内容</td></tr>`}
    </tbody>
  </table>
  <footer class="doc-footer">由 Caelum AI 电商带货剧本工作室生成</footer>
</body>
</html>`;
}

/** 打开带 @media print 样式的预览页并自动拉起 window.print() 导出 PDF；若弹窗被拦截则退回下载 HTML。 */
export function printScriptAsPdf(ctx: ScriptExportContext): "printed" | "downloaded" {
    const html = buildScriptPrintHtml(ctx);
    const win = window.open("", "_blank", "noopener,noreferrer,width=1160,height=780");
    if (!win) {
        downloadTextFile(formatFilename(ctx.title, "html"), html, "text/html;charset=utf-8");
        return "downloaded";
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    window.setTimeout(() => {
        try {
            win.print();
        } catch {
            // ignore if user already closed preview window
        }
    }, 280);
    return "printed";
}

/**
 * 从未闭合的流式 LLM JSON 文本中尽力提取已完成的分镜对象。
 * 这样在用户点击「停止生成」中断 SSE 流时，已生成的分镜仍可完整保留。
 */
export function extractPartialShotsFromStream(raw: string): ShopScriptShot[] {
    if (!raw) return [];
    const shotsKeyIdx = raw.indexOf('"shots"');
    if (shotsKeyIdx < 0) return [];
    const bracketStart = raw.indexOf("[", shotsKeyIdx);
    if (bracketStart < 0) return [];

    const results: ShopScriptShot[] = [];
    let inString = false;
    let escaped = false;
    let depth = 0;
    let objStart = -1;

    for (let i = bracketStart + 1; i < raw.length; i += 1) {
        const ch = raw[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (ch === "\\") {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
            continue;
        }
        if (ch === "{") {
            if (depth === 0) objStart = i;
            depth += 1;
            continue;
        }
        if (ch === "}") {
            if (depth > 0) {
                depth -= 1;
                if (depth === 0 && objStart >= 0) {
                    const snippet = raw.slice(objStart, i + 1);
                    try {
                        const parsed = JSON.parse(snippet) as Partial<ShopScriptShot>;
                        if (parsed && typeof parsed === "object") {
                            results.push(normalizeShot(parsed, results.length + 1));
                        }
                    } catch {
                        // skip incomplete/malformed fragment
                    }
                    objStart = -1;
                }
            }
            continue;
        }
        if (ch === "]" && depth === 0) {
            break;
        }
    }
    return results;
}

/** 尽力从流式 JSON 中解析单镜润色结果（支持 {"shot": {...}} 或直接 {...}）。 */
export function extractPolishedShotFromStream(raw: string, fallbackIndex: number): ShopScriptShot | null {
    const cleaned = raw
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/```\s*$/, "");
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1)) as { shot?: Partial<ShopScriptShot> } & Partial<ShopScriptShot>;
        if (parsed.shot && typeof parsed.shot === "object") {
            return normalizeShot(parsed.shot, fallbackIndex);
        }
        if (parsed.visual || parsed.action || parsed.dialogue || parsed.title) {
            return normalizeShot(parsed, fallbackIndex);
        }
    } catch {
        return null;
    }
    return null;
}

/** 将分镜转换为适合写入自由画布文本节点的排版内容。 */
export function buildCanvasOverviewContent(ctx: ScriptExportContext): string {
    return buildScriptMarkdown(ctx);
}

/** 将单条分镜转换为画布单镜卡片文本内容。 */
export function buildCanvasShotNodeContent(shot: ShopScriptShot, index: number): string {
    const parts: string[] = [`镜头 #${shot.index || index + 1} · ${shot.durationSec}s${shot.shotSize ? ` · ${shot.shotSize}` : ""}`];
    if (shot.title?.trim()) parts.push(`标题：${shot.title.trim()}`);
    if (shot.visual?.trim()) parts.push(`画面：${shot.visual.trim()}`);
    if (shot.action?.trim()) parts.push(`动作：${shot.action.trim()}`);
    if (shot.notes?.trim()) parts.push(`屏幕花字：${shot.notes.trim()}`);
    if (shot.dialogue?.trim()) parts.push(`口播台词：${shot.dialogue.trim()}`);
    if (shot.audio?.trim()) parts.push(`BGM / 情绪：${shot.audio.trim()}`);
    if (shot.productFocus?.trim()) parts.push(`卖点对应：${shot.productFocus.trim()}`);
    return parts.join("\n");
}
