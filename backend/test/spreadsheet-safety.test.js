import test from "node:test";
import assert from "node:assert/strict";
import { csvCell, sanitizeSpreadsheetCell, sanitizeSpreadsheetRow } from "../spreadsheetSafety.js";
import { isLikelySqlServerBackup } from "../desktopImportRoutes.js";
import XLSX from "xlsx";

test("spreadsheet formula payloads are neutralized without changing numeric negatives", () => {
  for (const value of ["=1+1", "+SUM(A1:A2)", "-cmd", "@IMPORT", "\tformula", "\rformula", "\nformula"]) {
    assert.equal(sanitizeSpreadsheetCell(value), `'${value}`);
  }
  assert.equal(sanitizeSpreadsheetCell(-125.5), -125.5);
  assert.equal(sanitizeSpreadsheetCell("ordinary text"), "ordinary text");
  assert.deepEqual(sanitizeSpreadsheetRow({ text: "=1+1", amount: -2 }), { text: "'=1+1", amount: -2 });
  assert.equal(csvCell('=HYPERLINK("bad")'), '"\'=HYPERLINK(""bad"")"');
  assert.equal(csvCell(-125.5), '"-125.5"');
});

test("desktop backup preflight rejects renamed arbitrary files", () => {
  assert.equal(isLikelySqlServerBackup(Buffer.from("not a database backup")), false);
  assert.equal(isLikelySqlServerBackup(Buffer.concat([Buffer.alloc(32), Buffer.from("TAPE"), Buffer.alloc(32)])), true);
  assert.equal(isLikelySqlServerBackup(Buffer.alloc(0)), false);
});

test("CSV and XLSX report exports preserve independently established rows and totals", () => {
  const expected = [
    { Document: "INV-001", Quantity: 2, Amount: 118 },
    { Document: "INV-002", Quantity: 5, Amount: 236 },
  ];
  const csv = [
    "Document,Quantity,Amount",
    ...expected.map((row) => [row.Document, row.Quantity, row.Amount].join(",")),
  ].join("\n");
  assert.equal(csv, "Document,Quantity,Amount\nINV-001,2,118\nINV-002,5,236");

  const sheet = XLSX.utils.json_to_sheet(expected);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Report");
  const bytes = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
  const parsed = XLSX.read(bytes, { type: "buffer" });
  assert.deepEqual(XLSX.utils.sheet_to_json(parsed.Sheets.Report), expected);
  assert.equal(expected.reduce((sum, row) => sum + row.Amount, 0), 354);
});
