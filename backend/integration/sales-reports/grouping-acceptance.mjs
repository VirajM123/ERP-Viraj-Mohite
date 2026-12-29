// Customer grouping on, off, open and closed must give the same money, and a page must stay small.
//   node grouping-acceptance.mjs <out-dir> [folder for the Excel files]
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { SALES_REPORTS, defaultSalesFilters } from "../../../shared/salesReportDefinitions.js";
import { buildWorkbook } from "../../../src/features/salesReports/excelWorkbook.js";
import { describeFilters } from "../../../src/features/salesReports/format.js";
import { login } from "./seed.mjs";

const [out, folder] = process.argv.slice(2); const evidence = { comparisons: [], timings: [], excel: [] }; const failures = []; let checks = 0;
const same = (name, actual, expected) => { checks += 1; try { assert.deepEqual(actual, expected); } catch (error) { failures.push(`${name}: ${error.message.slice(0, 300)}`); } };
const paise = (value) => Math.round((value || 0) * 100);
const by = (slug) => SALES_REPORTS.find((report) => report.slug === slug);

for (const [user, toDate] of [["main", "2026-12-25"], ["scale", "2026-12-06"], ["huge", "2026-12-06"]]) {
  const call = await login(user);
  for (const slug of user === "huge" ? ["all-party"] : ["party-wise", "all-party"]) {
    const filters = { ...defaultSalesFilters(by(slug), toDate), reportLevel: "salesDetails", withCreditNote: "yes" }; let snapshot = "";
    const ask = async (label, body) => { const started = performance.now(); const { status, json } = await call("POST", `/reports/sales/${slug}/search`, { filters, page: 1, pageSize: 50, snapshot, ...body }); const ms = Math.round(performance.now() - started); if (status !== 200) throw new Error(`${label} ${status} ${json.message}`); if (label) evidence.timings.push({ firm: user, report: slug, step: label, ms }); return json; };
    const grouped = await ask("generate", {}); snapshot = grouped.generatedAt; const name = `${user} ${slug}`;
    const flat = await ask("group by none", { group: "none" }); const closed = await ask("collapse all", { collapseAll: true });
    same(`${name}: can be grouped`, [grouped.groupable, grouped.groupKey, flat.groupable, flat.groupKey], [true, "groupKey", true, ""]);
    for (const [label, answer] of Object.entries({ flat, closed })) same(`${name}: ${label} totals and count`, [answer.totals, answer.count, answer.bridge, answer.generatedAt], [grouped.totals, grouped.count, grouped.bridge, snapshot]);
    same(`${name}: a closed page has no rows`, [closed.rows.length, closed.groups.length, closed.pages], [0, Math.min(50, closed.groupCount), Math.ceil(closed.groupCount / 50)]);
    // Every customer once, over all closed pages; their subtotals add up to the grand total.
    const every = []; for (let page = 1; page <= (user === "huge" ? 0 : closed.pages); page += 1) every.push(...(await ask("", { collapseAll: true, page })).groups);
    const whole = await ask("all rows (file)", { pageSize: "all", collapseAll: true, toggled: [closed.groups[0].key] }); const at = Object.fromEntries(whole.keys.map((key, index) => [key, index]));
    same(`${name}: a file has every row whatever is closed`, [whole.rows.length, whole.groups.length], [whole.count, closed.groupCount]);
    if (every.length) same(`${name}: closed pages list every customer once`, every.map((group) => [group.key, group.totals]), whole.groups.map((group) => [group.key, group.totals]));
    const units = new Map(); for (const row of whole.rows) units.set(row[at.groupKey], (units.get(row[at.groupKey]) || 0) + paise(row[at.net]));
    same(`${name}: each subtotal is the sum of its rows`, whole.groups.map((group) => paise(group.totals.net)), whole.groups.map((group) => units.get(group.key)));
    same(`${name}: subtotals add up to the grand total`, whole.groups.reduce((sum, group) => sum + paise(group.totals.net), 0), paise(whole.totals.net));
    const plain = await ask("", { pageSize: "all", group: "none" }); same(`${name}: grouping on or off, the same rows in the same order`, plain.rows, whole.rows.map((row) => row.slice(0, plain.keys.length)));
    // Open one customer in the middle of the closed list, then walk every page of a small firm.
    const target = whole.groups[Math.floor(whole.groups.length * 0.7)]; const opened = await ask("open one customer", { collapseAll: true, toggled: [target.key], focusGroup: target.key });
    same(`${name}: opening shows that customer`, [opened.groups.some((group) => group.key === target.key && !group.collapsed && group.startsHere), opened.rows.every((row) => row[opened.keys.indexOf("groupKey")] === target.key), opened.rows.length + opened.groups.filter((group) => group.collapsed).length <= 50], [true, true, true]);
    const seen = []; for (let page = 1; page <= (user === "main" ? opened.pages : 0); page += 1) seen.push(...(await ask("", { collapseAll: true, toggled: [target.key], page, pageSize: 25 })).rows); if (seen.length) same(`${name}: the open customer's rows are complete`, seen.length, target.count);
    await ask("sort", { sortKey: "net", sortDirection: -1 }); const found = await ask("search", { search: target.label.split(" - ")[0], collapseAll: true }); assert.ok(found.count);
    const bad = await call("POST", `/reports/sales/${slug}/search`, { filters, toggled: { $ne: 1 } }); same(`${name}: a wrong group list is refused`, bad.status, 400);
    evidence.comparisons.push({ firm: user, report: slug, rows: grouped.count, customers: closed.groupCount, grouped: grouped.totals.net, flat: flat.totals.net, closed: closed.totals.net, sumOfSubtotals: whole.groups.reduce((sum, group) => sum + paise(group.totals.net), 0) / 100, difference: (paise(grouped.totals.net) - paise(flat.totals.net)) / 100 });
    for (const [mode, data] of [["customer", whole], ["none", plain]]) {
      const columns = data.columns.filter((column) => !column.unused && !column.startHidden); const started = performance.now();
      const pieces = buildWorkbook({ report: { title: by(slug).title }, data, columns, summary: describeFilters(by(slug), filters), search: "", filters, groupBy: mode }); const ms = Math.round(performance.now() - started);
      evidence.excel.push({ firm: user, report: slug, mode, rows: data.count, ms, MB: Number((pieces.reduce((sum, piece) => sum + piece.length, 0) / 1e6).toFixed(1)) });
      if (folder) await fs.writeFile(path.join(folder, `${user}-${slug}-${mode}.xlsx`), Buffer.concat(pieces));
    }
  }
}
console.table(evidence.comparisons); console.table(evidence.timings); console.table(evidence.excel);
console.log(`${checks} checks, ${failures.length} failed`); failures.forEach((failure) => console.log(" - ", failure));
await fs.writeFile(path.join(out, "grouping-acceptance.json"), `${JSON.stringify({ checks, failures, ...evidence }, null, 1)}\n`);
process.exit(failures.length ? 1 : 0);
