// Which indexes the reports really use, read from the disposable database's own profiler.
//   node plans.mjs <state.json> <evidence.json>
import { writeFileSync } from "node:fs";
import mongoose from "mongoose";
import { FIRMS, connect, signIn } from "./fixtures.mjs";
import { ERP_REPORTS, NEEDED, filtersFor } from "./helpers.mjs";

const db = await connect(process.argv[2]); const call = await signIn("vast"); const scope = FIRMS.vast; const found = {};
const needed = { ...NEEDED, "product-ledger": { productCode: "IT5" }, "party-ledger": { accountCode: "CU5" }, "customer-statement": { accountCode: "CU5" }, "supplier-statement": { accountCode: "SU5" }, "account-ledger": { accountCode: "SALES" }, "find-cheque": { chequeNo: "7" } };
await db.command({ profile: 0 }); await db.collection("system.profile").drop().catch(() => {}); await db.createCollection("system.profile", { capped: true, size: 64e6 }); await db.command({ profile: 2 });
for (const { slug } of ERP_REPORTS) {
  const from = new Date(); const answer = await call("POST", `/reports/erp/${slug}/search`, { filters: filtersFor(slug, { fromDate: "2026-12-01", ...needed[slug] }), page: 1, pageSize: 50 }); if (answer.status !== 200) console.log(slug, answer.json.message);
  for (const row of await db.collection("system.profile").find({ ts: { $gte: from }, op: { $in: ["query", "command", "getmore"] }, ns: { $not: /system/ } }).toArray()) { if (!JSON.stringify(row.command || {}).includes(scope.distributorId) || !row.planSummary) continue; const name = row.ns.split(".")[1]; const key = `${name} | ${row.planSummary.replace(/\s+/g, " ")}`; const entry = (found[key] ||= { queries: 0, slowest: 0, examined: 0, returned: 0, reports: [] }); entry.queries += 1; entry.slowest = Math.max(entry.slowest, row.millis); entry.examined = Math.max(entry.examined, row.docsExamined || 0); entry.returned = Math.max(entry.returned, row.nreturned || 0); if (!entry.reports.includes(slug)) entry.reports.push(slug); }
}
await db.command({ profile: 0 }); await db.collection("system.profile").drop(); writeFileSync(process.argv[3], JSON.stringify(found, null, 1));
for (const [key, row] of Object.entries(found).sort((a, b) => b[1].slowest - a[1].slowest).slice(0, 30)) console.log(row.slowest, "ms", key.slice(0, 170), "read", row.examined, "gave", row.returned, "in", row.reports.length);
await mongoose.disconnect();
