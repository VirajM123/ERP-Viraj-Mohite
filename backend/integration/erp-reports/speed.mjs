// Time and size of every report, as the browser asks for it (50 rows a page).
//   node speed.mjs <state.json> <evidence.json> <firm> [slug,slug]
import { writeFileSync } from "node:fs";
import mongoose from "mongoose";
import { API_PORT } from "../sales-reports/environment.mjs";
import { connect, signIn } from "./fixtures.mjs";
import { ERP_REPORTS, NEEDED, filtersFor } from "./helpers.mjs";

const [, , statePath, out, firm = "vast", chosen] = process.argv; const db = await connect(statePath); const call = await signIn(firm); const rows = [];
const cheque = (await db.collection("T_Receipt").findOne({ distributorId: { vast: "D11", ledger: "D10" }[firm], chequeNo: /7/ }))?.chequeNo; const needed = { ...NEEDED, "product-ledger": { productCode: "IT5" }, "party-ledger": { accountCode: "CU5" }, "customer-statement": { accountCode: "CU5" }, "supplier-statement": { accountCode: "SU5" }, "account-ledger": { accountCode: "SALES" }, "find-cheque": { chequeNo: cheque } };
const timed = async (run) => { const from = performance.now(); const answer = await run(); return [Math.round(performance.now() - from), answer]; };
for (const { slug } of ERP_REPORTS) {
  if (chosen && !chosen.split(",").includes(slug)) continue; const filters = filtersFor(slug, { fromDate: "2025-04-01", ...needed[slug] }); const ask = (body) => call("POST", `/reports/erp/${slug}/search`, { filters, page: 1, pageSize: 50, ...body });
  const [lookup] = await timed(() => call("GET", `/reports/erp/${slug}/lookup`)); const [first, answer] = await timed(() => ask({})); if (answer.status !== 200) { rows.push({ slug, error: answer.json.message }); console.log(slug, answer.status, answer.json.message); continue; }
  const snapshot = answer.json.generatedAt; const [page] = await timed(() => ask({ snapshot, page: Math.min(2, answer.json.totalPages || 1) })); const money = answer.json.columns.find((column) => column.type === "money")?.key || answer.json.columns[1].key; const [sort] = await timed(() => ask({ snapshot, sortKey: money, sortDirection: -1 })); const [search] = await timed(() => ask({ snapshot, search: "5" }));
  rows.push({ slug, lookup, first, page, sort, search, rows: answer.json.matched ?? answer.json.totalRecords ?? answer.json.rowCount ?? answer.json.count, bytes: JSON.stringify(answer.json).length }); console.log(slug.padEnd(28), "lookup", lookup, "first", first, "page", page, "sort", sort, "search", search, "rows", rows.at(-1).rows);
}
writeFileSync(out, JSON.stringify({ firm, port: API_PORT, rows }, null, 1)); await mongoose.disconnect();
