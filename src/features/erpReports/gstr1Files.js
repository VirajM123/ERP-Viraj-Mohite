// The whole GSTR1 return in one file: a sheet, a CSV file or a list for each section.
import { strToU8, zipSync } from "fflate";
import { csvCell } from "../../../shared/spreadsheetSafety.js";
import { showCell, showDate } from "../salesReports/format.js";
import { download } from "../salesReports/exporters.js";

const plain = (column, value) => (column.type === "date" ? showDate(value) : value ?? "");
export const saveGstr1 = async (format, { sections, filters }) => {
  const name = `GSTR1_Report_${filters.fromDate}_to_${filters.toDate}`;
  if (format === "json") return download(JSON.stringify(Object.fromEntries(sections.map(({ name: section, rows }) => [section, rows])), null, 2), "application/json", `${name}.json`);
  if (format === "csv") {
    const files = Object.fromEntries(sections.map(({ name: section, columns, rows }) => [`${section.toLowerCase()}.csv`, strToU8(`\uFEFF${[columns.map((column) => csvCell(column.label)).join(","), ...rows.map((row) => columns.map((column) => { const value = plain(column, row[column.key]); return typeof value === "number" ? (column.type === "money" ? value.toFixed(2) : String(value)) : csvCell(value); }).join(","))].join("\r\n")}\r\n`)]));
    return download(zipSync(files, { level: 6 }), "application/zip", `${name}.zip`);
  }
  const XLSX = (await import("xlsx-js-style")).default; const book = XLSX.utils.book_new();
  for (const { name: section, columns, rows } of sections) {
    // Every text cell is stored as text, so it cannot run as a formula.
    const cells = rows.map((row) => columns.map((column) => { const value = plain(column, row[column.key]); return typeof value === "number" ? { t: "n", v: value, ...(column.type === "money" ? { z: "#,##0.00" } : {}) } : { t: "s", v: String(value) }; }));
    const sheet = XLSX.utils.aoa_to_sheet([columns.map((column) => ({ t: "s", v: column.label, s: { font: { bold: true, color: { rgb: "FFFFFF" } }, fill: { patternType: "solid", fgColor: { rgb: "24549A" } }, alignment: { wrapText: true, vertical: "center" } } })), ...cells]);
    sheet["!cols"] = columns.map((column) => ({ wch: Math.min(38, Math.max(11, column.label.length + 2, ...rows.slice(0, 500).map((row) => showCell(column, row[column.key]).length + 2))) }));
    XLSX.utils.book_append_sheet(book, sheet, section.slice(0, 31));
  }
  return download(XLSX.write(book, { bookType: "xlsx", type: "array" }), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", `${name}_all_sections.xlsx`);
};
