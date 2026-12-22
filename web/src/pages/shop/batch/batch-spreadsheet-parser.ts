import ExcelJS from "exceljs";
import Papa from "papaparse";

export const BATCH_MAX_ROWS = 50;
export const BATCH_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const REQUIRED_COLUMNS = ["sku_id", "product_name", "prompt"] as const;
export const OPTIONAL_COLUMNS = ["scene", "language", "ratio"] as const;

export type BatchSpreadsheetColumn = (typeof REQUIRED_COLUMNS)[number] | (typeof OPTIONAL_COLUMNS)[number];

export interface ParsedBatchRow {
    rowIndex: number;
    skuId: string;
    productName: string;
    prompt: string;
    scene?: string;
    language?: string;
    ratio?: string;
    errors: string[]; // 缺失必填列或格式错误逐行标红
}

export interface ParseBatchSpreadsheetResult {
    sourceType: "csv" | "xlsx";
    rows: ParsedBatchRow[];
    fileError?: string;
}

const COLUMN_ALIAS_MAP: Record<string, BatchSpreadsheetColumn> = {
    skuid: "sku_id",
    sku: "sku_id",
    sku编号: "sku_id",
    sku编码: "sku_id",
    货号: "sku_id",
    商品编号: "sku_id",
    款号: "sku_id",
    productname: "product_name",
    product: "product_name",
    name: "product_name",
    商品名: "product_name",
    商品名称: "product_name",
    产品名: "product_name",
    产品名称: "product_name",
    prompt: "prompt",
    提示词: "prompt",
    生图提示词: "prompt",
    画面描述: "prompt",
    描述词: "prompt",
    ai提示词: "prompt",
    scene: "scene",
    场景: "scene",
    拍摄场景: "scene",
    使用场景: "scene",
    风格场景: "scene",
    language: "language",
    lang: "language",
    语言: "language",
    文案语言: "language",
    ratio: "ratio",
    aspectratio: "ratio",
    画幅: "ratio",
    比例: "ratio",
    画幅比例: "ratio",
    尺寸比例: "ratio",
};

const TEMPLATE_COLUMNS: ReadonlyArray<{ key: BatchSpreadsheetColumn; width: number }> = [
    { key: "sku_id", width: 18 },
    { key: "product_name", width: 24 },
    { key: "prompt", width: 54 },
    { key: "scene", width: 20 },
    { key: "language", width: 12 },
    { key: "ratio", width: 12 },
];

const TEMPLATE_EXAMPLE_ROWS: ReadonlyArray<Record<BatchSpreadsheetColumn, string>> = [
    {
        sku_id: "SKU-001",
        product_name: "极简陶瓷香薰瓶",
        prompt: "哑光米白陶瓷香薰瓶置于原木桌面，清晨窗边柔和斜射光，商业棚拍质感，留白构图",
        scene: "居家卧室",
        language: "zh-CN",
        ratio: "1:1",
    },
    {
        sku_id: "SKU-002",
        product_name: "便携保温咖啡杯",
        prompt: "雾面深灰不锈钢咖啡杯特写，水滴微光，极简浅灰石材背景，高清商业产品摄影",
        scene: "都市通勤",
        language: "zh-CN",
        ratio: "3:4",
    },
];

const RATIO_FORMAT_RE = /^\d{1,3}:\d{1,3}$/;

function stripBom(value: string): string {
    return value.replace(/^\uFEFF/, "");
}

function normalizeHeaderToken(raw: string): string {
    return stripBom(raw)
        .trim()
        .toLowerCase()
        .replace(/[\s_\-()（）]+/g, "");
}

function resolveColumnKey(rawHeader: string): BatchSpreadsheetColumn | undefined {
    const normalized = normalizeHeaderToken(rawHeader);
    if (!normalized) return undefined;
    if (COLUMN_ALIAS_MAP[normalized]) return COLUMN_ALIAS_MAP[normalized];
    // 兼容 "SKU编号(sku_id)" 这类组合表头，优先匹配括号内英文键
    const parenMatch = rawHeader.match(/[（(]([^）)]+)[）)]/);
    if (parenMatch?.[1]) {
        const inner = normalizeHeaderToken(parenMatch[1]);
        if (COLUMN_ALIAS_MAP[inner]) return COLUMN_ALIAS_MAP[inner];
    }
    return undefined;
}

function cellValueToString(value: unknown): string {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return stripBom(value).trim();
    if (typeof value === "number" || typeof value === "boolean") return String(value).trim();
    if (value instanceof Date) return value.toISOString();
    if (typeof value !== "object") return String(value).trim();

    const record = value as Record<string, unknown>;
    // ExcelJS 富文本单元格 { richText: [{ text: "..." }] }
    if (Array.isArray(record.richText)) {
        return record.richText
            .map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text ?? "") : ""))
            .join("")
            .trim();
    }
    // ExcelJS 公式单元格 { formula, result } / { sharedFormula, result }
    if ("result" in record) {
        return cellValueToString(record.result);
    }
    // ExcelJS 超链接单元格 { text, hyperlink }
    if ("text" in record && typeof record.text !== "undefined") {
        return cellValueToString(record.text);
    }
    // ExcelJS 错误值单元格 { error: "#REF!" }
    if ("error" in record) {
        return "";
    }
    return "";
}

function buildParsedRow(rowIndex: number, rawFields: Partial<Record<BatchSpreadsheetColumn, string>>): ParsedBatchRow {
    const skuId = (rawFields.sku_id ?? "").trim();
    const productName = (rawFields.product_name ?? "").trim();
    const prompt = (rawFields.prompt ?? "").trim();
    const scene = (rawFields.scene ?? "").trim() || undefined;
    const language = (rawFields.language ?? "").trim() || undefined;
    const ratio = (rawFields.ratio ?? "").trim() || undefined;

    const errors: string[] = [];
    if (!skuId) errors.push("缺少必填列 sku_id（SKU编号）");
    if (!productName) errors.push("缺少必填列 product_name（商品名）");
    if (!prompt) errors.push("缺少必填列 prompt（提示词）");
    if (ratio && !RATIO_FORMAT_RE.test(ratio)) {
        errors.push(`画幅比例格式无效（${ratio}），请使用如 1:1、3:4`);
    }

    return {
        rowIndex,
        skuId,
        productName,
        prompt,
        scene,
        language,
        ratio,
        errors,
    };
}

function isRowEmpty(fields: Partial<Record<BatchSpreadsheetColumn, string>>): boolean {
    return Object.values(fields).every((value) => !value || !value.trim());
}

function detectSourceType(filename: string): "csv" | "xlsx" | null {
    const lower = filename.trim().toLowerCase();
    if (lower.endsWith(".csv")) return "csv";
    if (lower.endsWith(".xlsx")) return "xlsx";
    return null;
}

function finalizeRows(sourceType: "csv" | "xlsx", mappedRows: Array<Partial<Record<BatchSpreadsheetColumn, string>>>): ParseBatchSpreadsheetResult {
    const nonEmptyRows = mappedRows.filter((row) => !isRowEmpty(row));
    if (nonEmptyRows.length === 0) {
        return {
            sourceType,
            rows: [],
            fileError: "表格为空或仅有表头，未检测到有效数据行",
        };
    }
    if (nonEmptyRows.length > BATCH_MAX_ROWS) {
        return {
            sourceType,
            rows: [],
            fileError: `单批最多支持 ${BATCH_MAX_ROWS} 行（当前检测到 ${nonEmptyRows.length} 行），请拆分后上传`,
        };
    }
    return {
        sourceType,
        rows: nonEmptyRows.map((fields, idx) => buildParsedRow(idx + 1, fields)),
    };
}

async function parseCsvFile(file: File): Promise<ParseBatchSpreadsheetResult> {
    const rawText = stripBom(await file.text());
    if (!rawText.trim()) {
        return {
            sourceType: "csv",
            rows: [],
            fileError: "CSV 文件内容为空",
        };
    }
    const parsed = Papa.parse<Record<string, unknown>>(rawText, {
        header: true,
        skipEmptyLines: "greedy",
        transformHeader: (header) => stripBom(header).trim(),
    });
    if (parsed.errors.length > 0 && parsed.data.length === 0) {
        return {
            sourceType: "csv",
            rows: [],
            fileError: `CSV 解析失败：${parsed.errors[0].message}`,
        };
    }
    const headers = parsed.meta.fields ?? [];
    const headerMapping: Array<{ raw: string; key: BatchSpreadsheetColumn }> = [];
    for (const raw of headers) {
        const key = resolveColumnKey(raw);
        if (key) headerMapping.push({ raw, key });
    }
    if (headerMapping.length === 0) {
        return {
            sourceType: "csv",
            rows: [],
            fileError: "未识别到有效表头列，请下载模板后按格式填写（必填：sku_id、product_name、prompt）",
        };
    }

    const mappedRows: Array<Partial<Record<BatchSpreadsheetColumn, string>>> = parsed.data.map((record) => {
        const row: Partial<Record<BatchSpreadsheetColumn, string>> = {};
        for (const entry of headerMapping) {
            const value = cellValueToString(record[entry.raw]);
            if (value && !row[entry.key]) {
                row[entry.key] = value;
            }
        }
        return row;
    });
    return finalizeRows("csv", mappedRows);
}

async function parseXlsxFile(file: File): Promise<ParseBatchSpreadsheetResult> {
    const workbook = new ExcelJS.Workbook();
    try {
        const buffer = await file.arrayBuffer();
        await workbook.xlsx.load(buffer);
    } catch {
        return {
            sourceType: "xlsx",
            rows: [],
            fileError: "无法读取 .xlsx 文件，请确认文件未损坏且为标准 Excel 工作簿",
        };
    }
    const worksheet = workbook.worksheets[0];
    if (!worksheet || worksheet.rowCount === 0) {
        return {
            sourceType: "xlsx",
            rows: [],
            fileError: "工作簿首个工作表为空，请填入数据后重新上传",
        };
    }

    // 提取第 1 行作为表头，建立列索引 -> 标准字段映射
    const headerRow = worksheet.getRow(1);
    const columnMapping: Array<{ colIndex: number; key: BatchSpreadsheetColumn }> = [];
    headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const rawHeader = cellValueToString(cell.value);
        const key = resolveColumnKey(rawHeader);
        if (key) {
            columnMapping.push({ colIndex: colNumber, key });
        }
    });
    if (columnMapping.length === 0) {
        return {
            sourceType: "xlsx",
            rows: [],
            fileError: "未在首个工作表首行识别到有效表头，请下载模板后填写（必填：sku_id、product_name、prompt）",
        };
    }

    const mappedRows: Array<Partial<Record<BatchSpreadsheetColumn, string>>> = [];
    for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
        const wsRow = worksheet.getRow(rowNumber);
        const row: Partial<Record<BatchSpreadsheetColumn, string>> = {};
        let hasAnyMappedValue = false;
        for (const mapping of columnMapping) {
            const value = cellValueToString(wsRow.getCell(mapping.colIndex).value);
            if (value) {
                if (!row[mapping.key]) row[mapping.key] = value;
                hasAnyMappedValue = true;
            }
        }
        if (hasAnyMappedValue) {
            mappedRows.push(row);
        }
    }
    return finalizeRows("xlsx", mappedRows);
}

/** 解析批量生图表格文件（支持 .xlsx 与 .csv，最大 5MB、50 行）。 */
export async function parseBatchSpreadsheet(file: File): Promise<ParseBatchSpreadsheetResult> {
    const sourceType = detectSourceType(file.name);
    if (!sourceType) {
        return {
            sourceType: "csv",
            rows: [],
            fileError: "仅支持上传 .xlsx 或 .csv 格式表格文件",
        };
    }
    if (file.size > BATCH_MAX_FILE_BYTES) {
        return {
            sourceType,
            rows: [],
            fileError: "文件大小超过 5 MB 上限，请精简或拆分后上传",
        };
    }
    if (file.size === 0) {
        return {
            sourceType,
            rows: [],
            fileError: "上传的文件为空，请检查后重试",
        };
    }
    if (sourceType === "csv") {
        return parseCsvFile(file);
    }
    return parseXlsxFile(file);
}

function triggerBlobDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 动态生成标准批量生图模板（带表头与 2 行示例数据）并触发浏览器下载。 */
export async function downloadBatchTemplate(format: "xlsx" | "csv"): Promise<void> {
    if (format === "csv") {
        const csvBody = Papa.unparse(
            {
                fields: TEMPLATE_COLUMNS.map((col) => col.key),
                data: TEMPLATE_EXAMPLE_ROWS.map((row) => TEMPLATE_COLUMNS.map((col) => row[col.key])),
            },
            { quotes: false },
        );
        const blob = new Blob([`\uFEFF${csvBody}`], { type: "text/csv;charset=utf-8;" });
        triggerBlobDownload(blob, "caelum-batch-template.csv");
        return;
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Caelum AI";
    const sheet = workbook.addWorksheet("批量生图模板");
    sheet.columns = TEMPLATE_COLUMNS.map((col) => ({
        header: col.key,
        key: col.key,
        width: col.width,
    }));
    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true };
    headerRow.alignment = { vertical: "middle" };
    for (const example of TEMPLATE_EXAMPLE_ROWS) {
        sheet.addRow(example);
    }
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    triggerBlobDownload(blob, "caelum-batch-template.xlsx");
}
