import assert from "node:assert/strict";
import { describe, test } from "node:test";
import ExcelJS from "exceljs";

import { BATCH_MAX_FILE_BYTES, BATCH_MAX_ROWS, parseBatchSpreadsheet } from "./batch-spreadsheet-parser";

async function buildXlsxFile(filename: string, headers: string[], rows: Array<Array<ExcelJS.CellValue>>): Promise<File> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("SKU");
    sheet.addRow(headers);
    for (const row of rows) {
        sheet.addRow(row);
    }
    const buffer = await workbook.xlsx.writeBuffer();
    return new File([buffer], filename, {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
}

describe("CE-038 batch spreadsheet parser", () => {
    test("parses a valid 3-row .xlsx with Chinese headers, richText, and formula cells", async () => {
        const file = await buildXlsxFile(
            "products.xlsx",
            ["SKU编号", "商品名", "提示词", "场景", "语言", "画幅"],
            [
                ["SKU-001", { richText: [{ text: "丝绒" }, { text: "口红礼盒" }] }, "大理石台面棚拍，柔光侧逆光，高级美妆氛围", "美妆棚拍", "zh-CN", "1:1"],
                [{ formula: 'CONCAT("SKU-","002")', result: "SKU-002" }, "极简陶瓷花瓶", { richText: [{ text: "清晨自然光，" }, { text: "亚麻桌布极简留白" }] }, "居家客厅", "zh-CN", "3:4"],
                ["SKU-003", "便携咖啡随行杯", "深灰磨砂杯身特写，冷暖对比光影", "都市通勤", "en-US", "4:3"],
            ],
        );

        const result = await parseBatchSpreadsheet(file);
        assert.equal(result.sourceType, "xlsx");
        assert.equal(result.fileError, undefined);
        assert.equal(result.rows.length, 3);
        for (const row of result.rows) {
            assert.deepEqual(row.errors, []);
        }
        assert.equal(result.rows[0].skuId, "SKU-001");
        assert.equal(result.rows[0].productName, "丝绒口红礼盒");
        assert.equal(result.rows[1].skuId, "SKU-002");
        assert.equal(result.rows[1].prompt, "清晨自然光，亚麻桌布极简留白");
        assert.equal(result.rows[2].ratio, "4:3");
    });

    test("blocks .xlsx and .csv files exceeding 50 data rows with explicit fileError", async () => {
        const tooManyRows = Array.from({ length: BATCH_MAX_ROWS + 1 }, (_, idx) => [`SKU-${idx + 1}`, `商品${idx + 1}`, `提示词内容 ${idx + 1}`]);
        const xlsxFile = await buildXlsxFile("too-many.xlsx", ["sku_id", "product_name", "prompt"], tooManyRows);
        const xlsxResult = await parseBatchSpreadsheet(xlsxFile);
        assert.equal(xlsxResult.sourceType, "xlsx");
        assert.ok(xlsxResult.fileError && xlsxResult.fileError.includes("50"), `Expected 50-row limit error, got: ${xlsxResult.fileError}`);
        assert.equal(xlsxResult.rows.length, 0);

        const csvLines = ["sku_id,product_name,prompt", ...tooManyRows.map((row) => row.join(","))];
        const csvFile = new File([csvLines.join("\n")], "too-many.csv", { type: "text/csv" });
        const csvResult = await parseBatchSpreadsheet(csvFile);
        assert.equal(csvResult.sourceType, "csv");
        assert.ok(csvResult.fileError && csvResult.fileError.includes("50"), `Expected 50-row limit error, got: ${csvResult.fileError}`);
        assert.equal(csvResult.rows.length, 0);
    });

    test("flags rows missing required prompt column with non-empty errors[]", async () => {
        const file = await buildXlsxFile(
            "missing-prompt.xlsx",
            ["sku_id", "product_name", "prompt"],
            [
                ["SKU-A", "正常商品", "干净白底棚拍"],
                ["SKU-B", "缺提示词商品", ""],
            ],
        );

        const result = await parseBatchSpreadsheet(file);
        assert.equal(result.fileError, undefined);
        assert.equal(result.rows.length, 2);
        assert.deepEqual(result.rows[0].errors, []);
        assert.ok(result.rows[1].errors.length > 0);
        assert.ok(result.rows[1].errors.some((err) => err.includes("prompt")));
    });

    test("strips UTF-8 BOM from .csv headers so sku_id is recognized cleanly", async () => {
        const csvContent = "\uFEFFsku_id,product_name,prompt,ratio\nSKU-BOM-1,香薰蜡烛,暖光木桌氛围摄影,1:1\nSKU-BOM-2,手工香皂,清新绿植背景,3:4\n";
        const file = new File([csvContent], "bom.csv", { type: "text/csv;charset=utf-8" });

        const result = await parseBatchSpreadsheet(file);
        assert.equal(result.sourceType, "csv");
        assert.equal(result.fileError, undefined);
        assert.equal(result.rows.length, 2);
        assert.equal(result.rows[0].skuId, "SKU-BOM-1");
        assert.equal(result.rows[0].productName, "香薰蜡烛");
        assert.deepEqual(result.rows[0].errors, []);
        assert.equal(result.rows[1].ratio, "3:4");
    });

    test("rejects files over 5 MB", async () => {
        const oversizedBytes = new Uint8Array(BATCH_MAX_FILE_BYTES + 1);
        const file = new File([oversizedBytes], "huge.csv", { type: "text/csv" });

        const result = await parseBatchSpreadsheet(file);
        assert.equal(result.sourceType, "csv");
        assert.ok(result.fileError && result.fileError.includes("5 MB"), `Expected 5 MB error, got: ${result.fileError}`);
        assert.equal(result.rows.length, 0);
    });

    test("rejects empty header-only spreadsheets and unsupported extensions", async () => {
        const emptyXlsx = await buildXlsxFile("header-only.xlsx", ["sku_id", "product_name", "prompt"], []);
        const emptyResult = await parseBatchSpreadsheet(emptyXlsx);
        assert.ok(emptyResult.fileError);
        assert.equal(emptyResult.rows.length, 0);

        const badFile = new File(["hello"], "notes.txt", { type: "text/plain" });
        const badResult = await parseBatchSpreadsheet(badFile);
        assert.ok(badResult.fileError);
        assert.equal(badResult.rows.length, 0);
    });
});
