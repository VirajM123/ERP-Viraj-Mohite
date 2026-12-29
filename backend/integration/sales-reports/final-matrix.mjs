// Puts the independent totals beside what the API, the screen and the saved files hold.
//   node final-matrix.mjs <evidence-dir>       reads the results of final-accuracy, export-acceptance and check-pdf
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SALES_REPORTS } from "../../../shared/salesReportDefinitions.js";
const dir = process.argv[2]; const json = (name) => JSON.parse(readFileSync(path.join(dir, name), "utf8"));
const accuracy = json("final-accuracy.json"); const pdf = json("export-pdf-check.json"); const files = Array.from({ length: 6 }, (_, i) => json(`export-acceptance-${i}.json`).results).flat();
const LABEL = { gross: "Gross Amt", tpr: "TPR Amt", scheme: "Sch Amt", star: "Star Amt", cd: "CD Amt", taxable: "Taxable Amt", cgst: "CGST Amt", sgst: "SGST Amt", igst: "IGST Amt", display: "Display Amt", coupon: "Coupon Amt", addLess: "Add/Less", roundOff: "Round Off", creditNote: "Credit Note (deducted)", net: ["Net Amt", "Line Net (incl. GST)", "Return Value", "Return Value (incl. GST)"], baseQty: ["Qty", "Return Qty", "Paid Qty"], baseFree: "Free Qty", totalQty: "Total Qty", invoices: "Invoices", freeValue: "Free Value", Sales: "Sales", FreeQty: "Free Qty", Closing: "Closing", SalesAmount: "Sales Amt (incl. GST)" };
const number = (text) => Number(String(text).replaceAll(",", "")); const rows = []; let compared = 0; let failed = 0;
for (const report of SALES_REPORTS) for (const level of ["party-wise", "all-party"].includes(report.slug) ? ["", "salesDetails"] : [""]) {
  const name = `${report.slug}${level ? "-details" : ""}`; const own = accuracy.totals[name]; const screen = json(`exports/${name}.expected.json`); const file = files.find((entry) => entry.report === report.title && entry.level === level); const wrong = []; let columns = 0;
  for (const [key, expected] of Object.entries(own.expected)) {
    const head = screen.heads.findIndex((text) => [LABEL[key]].flat().includes(text)); if (Math.round(own.totals[key] * 1e4) !== Math.round(expected * 1e4)) wrong.push(`API ${key}`); compared += 1;
    if (head >= 0 && /\d/.test(screen.total[head])) { columns += 1; compared += 1; if (Math.round(number(screen.total[head]) * 1e4) !== Math.round(expected * 1e4)) wrong.push(`screen ${key} ${screen.total[head]} / ${expected}`); }
  }
  const main = report.stock ? "Closing" : "net"; const stat = accuracy.perReport[report.slug]; failed += wrong.length;
  rows.push({ name: `${report.title}${level ? " (details)" : ""}`, expected: own.expected[main], screen: number(screen.total[screen.heads.findIndex((text) => [LABEL[main]].flat().includes(text))]), excel: file.excelTotal, csv: file.csvTotal, difference: number(file.excelTotal) - own.expected[main], footerColumns: columns, checks: file.checks, pdf: pdf[`${name}.pdf`].ok, print: pdf[`${name}.print.pdf`].ok, pdfAmounts: pdf[`${name}.pdf`].amountsChecked, accuracy: stat, wrong });
}
writeFileSync(path.join(dir, "final-matrix.json"), `${JSON.stringify({ compared, failed, rows }, null, 1)}\n`);
for (const row of rows) console.log([row.name, row.expected, row.screen, row.excel, row.csv, row.difference.toFixed(2), row.footerColumns, Object.values(row.checks).join(","), row.pdf, row.print, row.pdfAmounts, row.accuracy.checks, row.accuracy.failed, row.accuracy.filters, row.wrong.join(";")].join(" | ")); console.log(compared, "compared,", failed, "failed");
process.exit(failed ? 1 : 0);
