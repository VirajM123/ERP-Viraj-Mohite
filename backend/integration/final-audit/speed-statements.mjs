// Profit & Loss, Balance Sheet and Trial Balance on the "vast" firm: complete setup, then the same
// firm with the owner's kind of setup (only the accounts opened by hand are in the chart).
// Only the disposable database is written, and the chart rows removed are put back.
//   node speed-statements.mjs <state.json> <evidence.json> <label> [runs]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { FIRMS, connect, signIn } from "../erp-reports/fixtures.mjs";
import { filtersFor } from "../erp-reports/helpers.mjs";
const [, , statePath, out, label, runs = "5"] = process.argv; const db = await connect(statePath); const call = await signIn("vast"); const scope = FIRMS.vast; const chart = db.collection("Acc_ChartOfAccounts");
const lines = async (name) => (await db.collection(name).aggregate([{ $match: scope }, { $group: { _id: 0, n: { $sum: { $size: { $ifNull: ["$items", []] } } } } }]).toArray())[0]?.n || 0;
const size = { billLines: await lines("T_Pur_Header") + await lines("T_Sal_Header"), journals: await db.collection("Acc_Journal").countDocuments(scope), customers: await db.collection("Mas_Account").countDocuments(scope) };
const measure = async () => { const result = {}; for (const slug of ["profit-loss", "balance-sheet", "trial-balance"]) { const took = []; let answer; for (let run = 0; run < Number(runs); run += 1) { const last = `2027-03-${31 - run}`; const from = performance.now(); answer = await call("POST", `/reports/erp/${slug}/search`, { filters: filtersFor(slug, { fromDate: "2025-04-01", toDate: last, asOnDate: last }), page: 1, pageSize: 50 }); took.push(Math.round(performance.now() - from)); } took.sort((a, b) => a - b); result[slug] = { status: answer.status, median: took[Math.floor(took.length / 2)], slowest: took.at(-1), rows: answer.json.count, says: answer.status === 200 ? undefined : String(answer.json.message).slice(0, 160) }; } return result; };
const full = await measure(); const byHand = { ...scope, accountCode: { $in: ["CASHM", "BANKA", "BANKB", "RENT", "CAPITAL"] } }; const removed = await chart.find({ ...scope, accountCode: { $nin: byHand.accountCode.$in } }).toArray(); let partial;
await chart.deleteMany({ _id: { $in: removed.map((row) => row._id) } }); try { partial = await measure(); } finally { await chart.insertMany(removed); }
const all = existsSync(out) ? JSON.parse(readFileSync(out)) : {}; all[label] = { size, runs: Number(runs), completeSetup: full, ownersKindOfSetup: { chartRowsMissing: removed.length, ...partial } }; writeFileSync(out, JSON.stringify(all, null, 1));
console.log(label, JSON.stringify(size)); console.log(" complete", JSON.stringify(full)); console.log(" partial ", removed.length, JSON.stringify(partial)); process.exit(0);
