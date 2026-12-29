// Times the Sales Reports on the 10,000-bill / 50,000-line firm.
//   node performance.mjs <state.json> [evidence.json]
import { writeFileSync } from "node:fs";
import { SALES_REPORTS, defaultSalesFilters } from "../../../shared/salesReportDefinitions.js";
import { login } from "./seed.mjs";
const call = await login("scale"); const TO = "2026-12-06";
const time = async (run) => { const start = performance.now(); const answer = await run(); if (answer.status !== 200) throw new Error(`${answer.status} ${JSON.stringify(answer.json).slice(0, 300)}`); return { ms: Math.round(performance.now() - start), answer }; };
const report = (slug) => SALES_REPORTS.find((entry) => entry.slug === slug);
const search = (slug, filters, body = {}) => call("POST", `/reports/sales/${slug}/search`, { filters: { ...defaultSalesFilters(report(slug), TO), ...filters }, page: 1, pageSize: 50, ...body });
const out = { sizes: [], reports: [], lookups: [] };
// 40 bills a day: 100, 1,000, 5,000 and 10,000 bills.
const lastDay = (days) => new Date(Date.UTC(2026, 3, days)).toISOString().slice(0, 10);
for (const [bills, days] of [[120, 3], [1000, 25], [5000, 125], [10000, 250]]) {
  const filters = { toDate: lastDay(days) };
  const generate = await time(() => search("product-wise", filters)); const snapshot = generate.answer.json.generatedAt;
  const page = await time(() => search("product-wise", filters, { page: 7, snapshot })); const found = await time(() => search("product-wise", filters, { search: "BALAJI", snapshot }));
  const all = await time(() => search("product-wise", filters, { pageSize: "all", snapshot }));
  out.sizes.push({ bills, lines: generate.answer.json.count, generateMs: generate.ms, pageMs: page.ms, searchMs: found.ms, fullExportMs: all.ms, exportMB: Number((JSON.stringify(all.answer.json).length / 1e6).toFixed(1)) });
}
for (const { slug, stock } of SALES_REPORTS) {
  const lookup = await time(() => call("GET", `/reports/sales/${slug}/lookup`)); out.lookups.push({ slug, ms: lookup.ms });
  if (stock) { const run = await time(() => call("GET", `/reports/stock-and-sales?${new URLSearchParams({ distributorId: "D5", firmId: "F5", fromDate: "2026-04-01", toDate: TO })}`)); out.reports.push({ slug, ms: run.ms }); continue; }
  const run = await time(() => search(slug, {})); out.reports.push({ slug, rows: run.answer.json.count, ms: run.ms });
}
console.table(out.sizes); console.table(out.reports); console.table(out.lookups);
if (process.argv[3]) writeFileSync(process.argv[3], `${JSON.stringify(out, null, 1)}\n`);
process.exit();
