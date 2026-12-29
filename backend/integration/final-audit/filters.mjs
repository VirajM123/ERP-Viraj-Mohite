// Every filter of every report, value by value and in pairs, through the real API.
// A filter that reaches the database splits a report into parts, and the parts must add up to
// the whole, to the paisa. A filter that is ignored would give the whole every time.
//   node filters.mjs <state.json> <evidence.json> <firm> <part> <parts>
import { writeFileSync } from "node:fs";
import { ERP_LISTS, ERP_CHOICES } from "../../../shared/erpReportDefinitions.js";
import { SALES_REPORTS, defaultSalesFilters } from "../../../shared/salesReportDefinitions.js";
import { FIRMS, connect, signIn } from "../erp-reports/fixtures.mjs";
import { FIRM as TYPED, signInAs } from "./workload.mjs";
import { ERP_REPORTS, NEEDED, TODAY, YEAR, filtersFor } from "../erp-reports/helpers.mjs";

const [, , statePath, out, firm = "ledger", part = "0", parts = "1"] = process.argv; const db = await connect(statePath); const typed = firm === "typed"; const call = typed ? await signInAs("user-audit20", TYPED) : await signIn(firm);
const ledger = firm === "ledger"; const PICK = { ...NEEDED, ...(ledger ? { "product-ledger": { productCode: "IT5" }, "party-ledger": { accountCode: "CU5" }, "customer-statement": { accountCode: "CU5" }, "supplier-statement": { accountCode: "SU5" }, "account-ledger": { accountCode: "SALES" }, "find-cheque": { chequeNo: (await db.collection("T_Receipt").findOne({ ...FIRMS.ledger, chequeNo: /\d/ }))?.chequeNo } } : typed ? { "product-ledger": { productCode: "SOAP" }, "party-ledger": { accountCode: "K1" }, "customer-statement": { accountCode: "K1" }, "supplier-statement": { accountCode: "V1" }, "account-ledger": { accountCode: "SALES" }, "find-cheque": { chequeNo: (await db.collection("T_Receipt").findOne({ ...TYPED, chequeNo: /\d/ }))?.chequeNo || "1" } } : {}) };
const units = (type, value) => Math.round(Number(value || 0) * (type === "money" ? 100 : 10000)); const results = [];
const LISTS = new Set([...ERP_LISTS, "partyCodes", "productCodes", "areaCodes", "salesmanCodes"]);
const jobs = [...ERP_REPORTS.map((report) => ["erp", report]), ...SALES_REPORTS.filter((report) => !report.stock).map((report) => ["sales", report])].filter((_, index) => index % Number(parts) === Number(part));
for (const [family, report] of jobs) {
  const anyParty = typed ? "K1" : ledger ? "CU5" : "P1"; const { slug } = report; const entry = { slug: family === "sales" ? `sales/${slug}` : slug, filters: {}, checks: 0, failed: [], requests: 0 }; results.push(entry);
  const base = family === "erp" ? filtersFor(slug, PICK[slug]) : { ...defaultSalesFilters(report, TODAY), ...YEAR };
  const ask = async (given, view = {}) => { entry.requests += 1; const changes = given.reportLevel === "selectedParty" && !given.partyCodes ? { ...given, partyCodes: [anyParty] } : given; const { status, json } = await call("POST", `/reports/${family}/${slug}/search`, { filters: { ...base, ...changes }, pageSize: "all", ...view }); if (status !== 200) return { status, message: json.message, rows: [], count: 0, totals: {}, columns: [] }; return { status, ...json }; };
  const check = (what, ok, note = "") => { entry.checks += 1; if (!ok) entry.failed.push(`${what}${note ? `: ${note}` : ""}`); return ok; };
  const whole = await ask({}); if (!check("all values", whole.status === 200, whole.message)) continue; entry.rows = whole.count; const names = report.filters || Object.keys(base);
  const lookups = (await call("GET", `/reports/${family}/${slug}/lookup`)).json.lookups || {}; const total = (answer) => Object.fromEntries((whole.columns || []).filter((column) => ["money", "qty", "int"].includes(column.type) && column.key in (answer.totals || {})).map((column) => [column.key, units(column.type, answer.totals[column.key])]));
  const all = total(whole); const picks = {};
  for (const name of names) {
    const kind = LISTS.has(name) ? "list" : ERP_CHOICES.includes(name) || lookups[name] ? "choice" : (report.options || {})[name] ? "option" : name; const note = entry.filters[name] = { kind }; const as = (value) => (kind === "list" ? [value] : value);
    if (kind === "option") {
      const answers = []; for (const { value } of report.options[name]) { const answer = await ask({ [name]: value }); check(`${name}=${value}`, answer.status === 200, answer.message); answers.push(JSON.stringify([answer.count, answer.columns?.length, total(answer)])); } note.values = answers.length; note.different = new Set(answers).size; picks[name] = report.options[name].at(-1).value;
      check(`${name} refuses an unknown value`, (await ask({ [name]: "no-such-value" })).status === 400); continue;
    }
    if (kind === "list" || kind === "choice") {
      const values = (lookups[name] || []).map((row) => (typeof row === "string" ? row : row.code)); note.values = values.length; const used = values.slice(0, 80); if (!values.length) { note.note = "no value in this firm"; continue; }
      const sum = Object.fromEntries(Object.keys(all).map((key) => [key, 0])); let found = null; let hits = 0; const each = new Map();
      for (const value of used) { const answer = await ask({ [name]: as(value) }); if (!check(`${name}=${value}`, answer.status === 200, answer.message)) continue; const mine = total(answer); each.set(value, mine); if (answer.count) { hits += 1; found = value; } for (const key of Object.keys(sum)) sum[key] += mine[key] || 0; }
      note.withRows = hits; picks[name] = as(found ?? used[0]); if (!(report.required || []).includes(name)) {
        const money = Object.keys(all).filter((key) => (whole.columns.find((column) => column.key === key)).type !== "int"); const gaps = money.filter((key) => sum[key] !== all[key]); note.adds = used.length < values.length ? "not all values tried" : gaps.length ? gaps.map((key) => `${key} parts ${sum[key]} whole ${all[key]}`) : "exact";
        const none = await ask({ [name]: as("zz-none") }); check(`${name}: an unknown value is refused or gives nothing`, (kind === "choice" && none.status === 400) || (none.status === 200 && none.count === 0), `${none.status} rows ${none.count}`);
        if (kind === "list" && used.length > 1) { const [a, b] = [...each.keys()].filter((value) => Object.values(each.get(value)).some(Boolean)).slice(0, 2); if (b) { const two = total(await ask({ [name]: [a, b] })); const wrong = money.filter((key) => (two[key] || 0) !== (each.get(a)[key] || 0) + (each.get(b)[key] || 0)); check(`${name}: two values = one + one`, !wrong.length, wrong.map((key) => `${key} ${two[key]} / ${each.get(a)[key] + each.get(b)[key]}`).join()); } }
      }
      continue;
    }
    if (name === "fromDate" && names.includes("toDate")) { const early = await ask({ toDate: "2026-08-31" }); const late = await ask({ fromDate: "2026-09-01" }); const keys = Object.keys(all).filter((key) => whole.columns.find((column) => column.key === key).type !== "int"); const gaps = keys.filter((key) => (total(early)[key] || 0) + (total(late)[key] || 0) !== all[key]); note.adds = gaps.length ? gaps : "exact"; check("dates give an answer", early.status === 200 && late.status === 200); check("an impossible date is refused", (await ask({ fromDate: "2026-02-31" })).status === 400); check("from after to is refused", (await ask({ fromDate: "2027-03-31", toDate: "2026-04-01" })).status === 400); const empty = await ask({ fromDate: "2019-04-01", toDate: "2019-04-30" }); note.emptyRows = empty.count; check("dates before all data", empty.status === 200 && Object.values(total(empty)).every((value) => !value || /ledger|statement|book|balance|movement/.test(slug)), JSON.stringify(total(empty))); }
    if (name === "asOnDate") { const early = await ask({ asOnDate: "2025-01-01" }); check("as on an early date", early.status === 200); note.changes = JSON.stringify(total(early)) !== JSON.stringify(all); }
  }
  // Every pair together: the answer can never hold more than either filter alone.
  const chosen = Object.entries(picks); const alone = new Map(); for (const [name, value] of chosen) alone.set(name, await ask({ [name]: value })); entry.pairs = 0;
  for (let i = 0; i < chosen.length; i += 1) for (let j = i + 1; j < chosen.length; j += 1) {
    const [a, b] = [chosen[i], chosen[j]]; const both = await ask({ [a[0]]: a[1], [b[0]]: b[1] }); entry.pairs += 1; if (!check(`${a[0]} + ${b[0]}`, both.status === 200, both.message)) continue;
    const narrow = [a[0], b[0]].filter((name) => entry.filters[name].kind !== "option"); if (narrow.length === 2) check(`${a[0]} + ${b[0]} is no more than either`, both.count <= Math.min(alone.get(a[0]).count, alone.get(b[0]).count), `${both.count} of ${alone.get(a[0]).count} and ${alone.get(b[0]).count}`);
  }
}
const failed = results.filter((row) => row.failed.length); writeFileSync(out, JSON.stringify({ firm, results }, null, 1));
console.log(`${firm} part ${part}: ${results.length} reports, ${results.reduce((n, row) => n + row.requests, 0)} requests, ${results.reduce((n, row) => n + row.checks, 0)} checks, ${failed.length} reports with failures`);
for (const row of failed) console.log("FAIL", row.slug, row.failed.slice(0, 6).join(" | ")); for (const row of results) for (const [name, note] of Object.entries(row.filters)) { if (Array.isArray(note.adds)) console.log("ADDS", row.slug, name, note.adds.slice(0, 3).join("; ")); if (note.kind === "option" && note.different < 2) console.log("SAME", row.slug, name, note.values); if (note.kind !== "option" && note.values && !note.withRows) console.log("NOROWS", row.slug, name, note.values); }
process.exit(0);
