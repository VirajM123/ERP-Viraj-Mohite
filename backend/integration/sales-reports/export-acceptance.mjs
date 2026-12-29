// Saves every report in every format from the real screen and reads the files back.
//   node export-acceptance.mjs <out-dir> <part> <parts>
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import XLSX from "xlsx";
import { SALES_REPORTS } from "../../../shared/salesReportDefinitions.js";
import { openBrowser, sleep } from "./browser.mjs";
import { login } from "./seed.mjs";

const [out, part, parts] = [process.argv[2], Number(process.argv[3] || 0), Number(process.argv[4] || 1)];
const files = path.join(out, "exports"); await fs.mkdir(files, { recursive: true });
const folder = await fs.mkdtemp(path.join(os.tmpdir(), "sales-report-files-"));
const b = await openBrowser("main"); const call = await login("main"); const results = []; const seen = new Set();
await b.call("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder });
// The print dialog cannot be opened here; what is sent to it is kept instead.
await b.run(`window.__print=[]; const add=Element.prototype.append; Element.prototype.append=function(...n){ for(const f of n) if(f?.className==='sr-print-frame') window.__print.push(f.srcdoc); return add.apply(this,n); }`);
// Each report has its own file names, so nothing is deleted while Chrome may still hold it.
const saved = async (extension) => b.until(async () => { const name = (await fs.readdir(folder)).find((file) => file.endsWith(extension) && !seen.has(file)); if (!name) return null; const data = await fs.readFile(path.join(folder, name)); if (!data.length) return null; seen.add(name); return { name, data }; }, `${extension} file`, 25000);
const set = (label, value) => b.run(`const f=[...document.querySelectorAll('.sr-field')].find(f=>f.firstElementChild.textContent.startsWith(${JSON.stringify(label)}))?.querySelector('select,input'); if(!f) return; Object.getOwnPropertyDescriptor(f.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(f,${JSON.stringify(value)}); f.dispatchEvent(new Event(f.tagName==='SELECT'?'change':'input',{bubbles:true}));`);
const csvRows = (text) => { const rows = [[]]; let cell = ""; let quoted = false; for (let i = 0; i < text.length; i += 1) { const c = text[i]; if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += c; i += 1; } else if (c === '"') quoted = false; else cell += c; } else if (c === '"') quoted = true; else if (c === ",") { rows.at(-1).push(cell); cell = ""; } else if (c === "\n") { rows.at(-1).push(cell.replace(/\r$/, "")); cell = ""; rows.push([]); } else cell += c; } return rows; };
const cents = (value) => Math.round(value * 100);

const variants = SALES_REPORTS.flatMap((report) => (report.slug === "party-wise" || report.slug === "all-party" ? [{ report, level: "" }, { report, level: "salesDetails" }] : [{ report, level: "" }]));
for (const { report, level } of variants.filter((_, index) => index % parts === part)) {
  const name = `${report.slug}${level ? "-details" : ""}`; const entry = { report: report.title, level, checks: {} };
  const step = async (label, run) => { try { await run(); entry.checks[label] = "PASS"; } catch (error) { entry.checks[label] = `FAIL ${error.message.slice(0, 300)}`; } };
  await b.openReport(report.title); await b.until(() => b.run(`return document.querySelector('.sr-title h1')?.textContent===${JSON.stringify(report.title)} && document.querySelector('.sr-form-end p')?.textContent===''`), "screen");
  await set("To Date", "2026-12-25"); if (level) await set("Report Level", level); await set("With Credit Note", "yes"); await b.button("Generate Report"); await b.until(() => b.run(`return !!document.querySelector('.sr-grid')`), "grid");
  // What the screen shows is the reference for every file.
  const screen = await b.run(`const t=s=>[...document.querySelectorAll('.sr-grid '+s)]; return {heads:t('thead button').map(e=>e.textContent), rows:t('.sr-row').map(r=>[...r.children].map(c=>c.textContent)), total:t('tfoot td').map(c=>c.textContent), count:parseInt(document.querySelector('.sr-count').textContent), right:t('thead th').map(e=>e.classList.contains('is-right')), groups:t('.sr-group').length, subtotals:t('.sr-subtotal').map(r=>[...r.children].map(c=>c.textContent))}`);
  assert.equal(screen.rows.length, screen.count, "the fixture fits one page");
  const number = (text) => Number(text.replace(/[,%]/g, "")); const net = screen.heads.findIndex((head) => /^(Net Amt|Line Net|Return Value|Closing)/.test(head));
  const compare = (rows, what) => { const numeric = screen.right.map((right, i) => right && screen.heads[i] !== "Box/Pcs"); rows.forEach((row, r) => row.forEach((cell, c) => { const shown = screen.rows[r][c]; if (numeric[c]) assert.equal(cell === "" || cell === undefined ? "" : cents(Number(cell)), shown === "" ? "" : cents(number(shown)), `${what} row ${r + 1} ${screen.heads[c]}`); })); };

  // Every amount and quantity of the total row and of each customer subtotal, not only the net.
  const totalsMatch = (row, shown, what) => { screen.right.forEach((right, c) => { if (!right || !/\d/.test(shown[c]) || screen.heads[c] === "Box/Pcs") return; entry.totalCells = (entry.totalCells || 0) + 1; assert.equal(cents(Number(row[c])), cents(number(shown[c])), `${what} ${screen.heads[c]}`); }); };
  const subtotalRows = (rows) => rows.filter((row) => row.some((cell) => String(cell).startsWith("Subtotal:")));

  await step("Excel", async () => {
    await b.button("Excel"); const file = await saved(".xlsx"); await fs.writeFile(path.join(files, `${name}.xlsx`), file.data);
    const sheet = XLSX.read(file.data).Sheets.Report; const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", blankrows: true }); const head = rows.findIndex((row) => row[0] === screen.heads[0]);
    assert.deepEqual(rows[head].slice(0, screen.heads.length), screen.heads); assert.equal(rows[0][0], report.title); assert.equal(rows[1][0], "Synthetic main"); assert.ok(rows.slice(2, head).some((row) => /Period: 01\/04\/2026 to 25\/12\/2026/.test(row[0])));
    const body = rows.slice(head + 1).filter((row) => typeof row[0] === "number"); compare(body, "Excel"); assert.equal(body.length, screen.count);
    const total = rows.findIndex((row) => row.includes("TOTAL")); totalsMatch(rows[total], screen.total, "Excel total"); subtotalRows(rows).forEach((row, i) => totalsMatch(row, screen.subtotals[i], `Excel subtotal ${i + 1}`)); assert.equal(cents(rows[total][net]), cents(number(screen.total[net]))); assert.equal(cents(body.reduce((sum, row) => sum + (Number(row[net]) || 0), 0)), cents(rows[total][net]), "rows add up to the total");
    const heading = (r) => sheet[XLSX.utils.encode_cell({ r, c: 0 })]?.t === "s" && rows[r].slice(1).every((cell) => cell === "");
    for (let r = head + 1; r <= total; r += 1) if (!heading(r)) screen.right.forEach((right, c) => { const cell = sheet[XLSX.utils.encode_cell({ r, c })]; if (right && cell && cell.v !== "" && screen.heads[c] !== "Box/Pcs") assert.equal(cell.t, "n", `${screen.heads[c]} must be a number`); assert.ok(!cell?.f, "no formula"); });
    assert.equal(rows.filter((row) => String(row.find((cell) => String(cell).startsWith("Subtotal:")) || "")).length, screen.subtotals.length, "subtotals");
    entry.excelTotal = rows[total][net];
  });
  await step("CSV", async () => {
    await b.button("CSV"); const file = await saved(".csv"); if (["party-wise-details", "sales-register"].includes(name)) await fs.writeFile(path.join(files, `${name}.csv`), file.data);
    const rows = csvRows(file.data.toString("utf8").replace(/^\uFEFF/, "")); const head = rows.findIndex((row) => row[0] === screen.heads[0]); assert.deepEqual(rows[head], screen.heads);
    const body = rows.slice(head + 1).filter((row) => /^\d+$/.test(row[0]) && row.length === screen.heads.length); compare(body, "CSV"); assert.equal(body.length, screen.count);
    const total = rows.find((row) => row.includes("TOTAL")); totalsMatch(total, screen.total, "CSV total"); subtotalRows(rows).forEach((row, i) => totalsMatch(row, screen.subtotals[i], `CSV subtotal ${i + 1}`)); assert.equal(cents(Number(total[net])), cents(number(screen.total[net]))); assert.ok(!rows.flat().some((cell) => /^[=+@]/.test(cell)), "no cell may start a formula");
    const party = screen.heads.indexOf("Party Name"); if (party >= 0) { const names = body.map((row) => row[party]); const wanted = screen.rows.map((row) => row[party].replace(/^=/, "'=")); assert.deepEqual(names, wanted, "names with commas and quotes"); }
    entry.csvTotal = Number(total[net]);
  });
  await step("PDF", async () => { await b.button("PDF"); const file = await saved(".pdf"); assert.equal(file.data.subarray(0, 5).toString(), "%PDF-"); await fs.writeFile(path.join(files, `${name}.pdf`), file.data); });
  await step("Print", async () => {
    await b.run("window.__print.length=0"); await b.button("Print"); const html = await b.until(() => b.run("return window.__print[0]"), "print"); assert.doesNotMatch(html, /<button|<input|<nav|<script/);
    const printed = await b.run(`const d=new DOMParser().parseFromString(window.__print[0],'text/html'); return {heads:[...d.querySelectorAll('thead th')].map(e=>e.textContent), rows:[...d.querySelectorAll('tr.row')].map(r=>[...r.children].map(c=>c.textContent)), total:[...d.querySelectorAll('tr.total td')].map(c=>c.textContent), h1:d.querySelector('h1').textContent}`);
    assert.deepEqual([printed.heads, printed.rows, printed.total, printed.h1], [screen.heads, screen.rows, screen.total, report.title]);
    // Printed to paper size by the browser itself.
    await b.until(() => b.run(`return !document.querySelector(".sr-progress")`), "idle");
    await fs.writeFile(path.join(folder, `${name}.html`), html);
  });
  await fs.writeFile(path.join(files, `${name}.expected.json`), JSON.stringify({ heads: screen.heads, total: screen.total, net: screen.total[net], count: screen.count, rows: screen.rows }));
  results.push(entry); console.log(name, Object.entries(entry.checks).filter(([, result]) => result !== "PASS").map((item) => `\n   ${item.join(": ")}`).join("") || "ok", entry.excelTotal, entry.csvTotal);
}
for (const html of (await fs.readdir(folder)).filter((file) => file.endsWith(".html"))) { await b.call("Page.navigate", { url: `file:///${path.join(folder, html).replaceAll("\\", "/")}` }); await sleep(250); const pdf = await b.call("Page.printToPDF", { preferCSSPageSize: true, printBackground: true }); await fs.writeFile(path.join(files, html.replace(".html", ".print.pdf")), Buffer.from(pdf.data, "base64")); }
if (b.errors.length) console.log("page errors", b.errors.slice(0, 4));
await fs.writeFile(path.join(out, `export-acceptance-${part}.json`), `${JSON.stringify({ results, errors: b.errors }, null, 1)}\n`);
await b.close(); await fs.rm(folder, { recursive: true, force: true });
process.exit(b.errors.length || results.some((entry) => Object.values(entry.checks).some((result) => result !== "PASS")) ? 1 : 0);
