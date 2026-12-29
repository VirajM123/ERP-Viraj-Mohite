// All 87 reports on the "vast" firm as it stands: lookup, first result (median and slowest of
// several fresh runs), next page, search and size of the answer.
//   node sizes.mjs <state.json> <evidence.json> <label> [runs] [slug,slug]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { SALES_REPORTS, defaultSalesFilters } from "../../../shared/salesReportDefinitions.js";
import { FIRMS, connect, signIn } from "../erp-reports/fixtures.mjs";
import { ERP_REPORTS, NEEDED, filtersFor } from "../erp-reports/helpers.mjs";

const [, , statePath, out, label, runCount = "3", chosen] = process.argv; const db = await connect(statePath); const call = await signIn("vast"); const scope = FIRMS.vast; const runs = Number(runCount);
const lines = async (name) => (await db.collection(name).aggregate([{ $match: scope }, { $group: { _id: 0, n: { $sum: { $size: { $ifNull: ["$items", []] } } } } }]).toArray())[0]?.n || 0;
const size = { purchaseLines: await lines("T_Pur_Header"), saleLines: await lines("T_Sal_Header"), journals: await db.collection("Acc_Journal").countDocuments(scope), movements: await db.collection("Inv_StockMovement").countDocuments(scope), customers: await db.collection("Mas_Account").countDocuments(scope) };
const cheque = (await db.collection("T_Receipt").findOne({ ...scope, chequeNo: /7/ }))?.chequeNo || "7"; const needed = { ...NEEDED, "product-ledger": { productCode: "IT5" }, "party-ledger": { accountCode: "CU5" }, "customer-statement": { accountCode: "CU5" }, "supplier-statement": { accountCode: "SU5" }, "account-ledger": { accountCode: "SALES" }, "find-cheque": { chequeNo: cheque } };
const time = async (work) => { const from = performance.now(); const answer = await work(); if (answer.status !== 200) throw new Error(`${answer.status} ${JSON.stringify(answer.json).slice(0, 200)}`); return [Math.round(performance.now() - from), answer.json]; };
const middle = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]; const last = (run) => `2027-03-${31 - run}`; const rows = [];
for (const [family, list] of [["erp", ERP_REPORTS], ["sales", SALES_REPORTS]]) for (const report of list) {
  const { slug } = report; if (chosen && !chosen.split(",").includes(slug)) continue; const first = []; let answer; const row = { slug: family === "sales" ? `sales/${slug}` : slug, title: report.title };
  try {
    // A different last day each time, after every document, so that no kept result is used and the work is the same.
    if (report.stock) {
      for (let run = 0; run < runs; run += 1) { const [ms, json] = await time(() => call("GET", `/reports/stock-and-sales?${new URLSearchParams({ ...scope, fromDate: "2026-04-01", toDate: last(run) })}`)); first.push(ms); answer = json; }
      row.rows = answer.data.length;
    } else {
      const filters = (run) => (family === "erp" ? filtersFor(slug, { fromDate: "2025-04-01", toDate: last(run), asOnDate: last(run), ...needed[slug] }) : { ...defaultSalesFilters(report, last(run)), fromDate: "2026-04-01", toDate: last(run) });
      const ask = (run, body) => call("POST", `/reports/${family}/${slug}/search`, { filters: filters(run), page: 1, pageSize: 50, ...body });
      [row.lookup] = await time(() => call("GET", `/reports/${family}/${slug}/lookup`));
      for (let run = 0; run < runs; run += 1) { const [ms, json] = await time(() => ask(run, {})); first.push(ms); answer = json; }
      const kept = { snapshot: answer.generatedAt }; [row.page] = await time(() => ask(runs - 1, { ...kept, page: Math.min(2, answer.pages || 1) })); [row.search] = await time(() => ask(runs - 1, { ...kept, search: "CUSTOMER 7" })); row.rows = answer.unfilteredCount ?? answer.count;
    }
    row.first = middle(first); row.slowest = Math.max(...first); row.kilobytes = Math.round(JSON.stringify(answer).length / 1000);
  } catch (error) { row.error = error.message; }
  rows.push(row);
}
const all = existsSync(out) ? JSON.parse(readFileSync(out)) : {}; all[label] = { runs, size, rows }; writeFileSync(out, JSON.stringify(all, null, 1));
const top = (key, n) => rows.filter((row) => row[key]).sort((a, b) => b[key] - a[key]).slice(0, n).map((row) => `${row.slug} ${row[key]}`).join(", ");
console.log(label, JSON.stringify(size), rows.length, "reports", rows.filter((row) => row.error).map((row) => `${row.slug}: ${row.error}`)); for (const key of ["first", "slowest", "lookup", "page", "search", "kilobytes"]) console.log("  ", key.padEnd(9), top(key, 7)); process.exit(0);
