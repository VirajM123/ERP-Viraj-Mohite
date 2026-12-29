// The heaviest reports of the 100,000-line firm in a real browser: time, longest freeze, complete files.
//   node scale.mjs <evidence.json> <slug,slug>
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import XLSX from "xlsx";
import { openBrowser, sleep } from "../sales-reports/browser.mjs";
import { TENANTS } from "../sales-reports/seed.mjs";
import { FIRMS } from "./fixtures.mjs";
import { ERP_REPORTS } from "./helpers.mjs";

const [, , out, chosen] = process.argv; TENANTS.vast = FIRMS.vast; const folder = await fs.mkdtemp(path.join(os.tmpdir(), "erp-report-scale-")); const b = await openBrowser("vast"); const results = []; const json = JSON.stringify;
await b.call("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder });
await b.run("window.__long=0; new PerformanceObserver(l=>l.getEntries().forEach(e=>window.__long=Math.max(window.__long,e.duration))).observe({type:'longtask'})");
await sleep(9000); // the Dashboard loads its own figures after signing in
const freeze = async () => { await sleep(150); return Math.round(await b.run("const v=window.__long; window.__long=0; return v")); };
const idle = () => b.until(() => b.run("return !document.querySelector('.sr-progress')"), "idle", 90000); const text = (selector) => b.run(`return document.querySelector(${json(selector)})?.textContent||''`);
const timed = async (run) => { await freeze(); const from = performance.now(); const value = await run(); return { ms: Math.round(performance.now() - from), freeze: await freeze(), value }; };
const saved = async (extension) => b.until(async () => { const name = (await fs.readdir(folder)).find((file) => file.endsWith(extension)); if (!name) return null; const data = await fs.readFile(path.join(folder, name)); if (!data.length) return null; await fs.rm(path.join(folder, name)); return data; }, `${extension} file`, 90000);
const set = (label, value) => b.run(`const f=[...document.querySelectorAll('.sr-field')].find(f=>f.firstElementChild.textContent.replace(' *','')===${json(label)})?.querySelector('input'); if(!f) return; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(f,${json(value)}); f.dispatchEvent(new Event('input',{bubbles:true}))`);
const open = async (title) => { await b.hover("document.querySelector('.nav-item-reports .nav-header')"); const names = await b.run("return [...document.querySelectorAll('.report-category-row')].map(e=>e.textContent.trim())"); const item = `[...document.querySelectorAll('.report-subreport-item')].find(e=>e.textContent.trim()===${json(title)}&&e.offsetParent)`; for (const name of names) { await b.hover(`[...document.querySelectorAll('.report-category-row')].find(e=>e.textContent.trim()===${json(name)})`); await sleep(40); if (await b.run(`return !!(${item})`)) { await b.click(item); await b.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 700, y: 5 }); return; } } throw new Error(title); };
const plain = (value) => Number(String(value).replace(/[,₹]/g, ""));
for (const slug of chosen.split(",")) {
  const report = ERP_REPORTS.find((row) => row.slug === slug); const entry = { slug, title: report.title }; await open(report.title); await sleep(1200); await idle(); await set("From Date", "2026-01-01");
  const first = await timed(async () => { await b.button("Generate Report"); await sleep(50); await idle(); }); entry.generate = first.ms; entry.generateFreeze = first.freeze; const count = Number((/of ([\d,]+)/.exec(await text(".sr-pages, .sr-footer, .sr-pager")) || [])[1]?.replace(/,/g, "") || 0);
  entry.drawnRows = await b.run("return document.querySelectorAll('.sr-grid tbody tr').length"); entry.status = (await b.run("return document.querySelector('.sr-workspace,.sr-page,main')?.innerText.match(/[\\d,]+ (rows|records)/)?.[0]||''")); entry.count = count;
  const labels = await b.run("return [...document.querySelectorAll('.sr-grid thead th')].map(e=>e.textContent.trim())"); const foot = await b.run("return [...document.querySelectorAll('.sr-grid tfoot td')].map(e=>e.textContent.trim())");
  const page = await timed(async () => { await b.button("Next page"); await sleep(30); await idle(); }); entry.page = page.ms; entry.pageFreeze = page.freeze;
  for (const [format, extension] of [["Excel", ".xlsx"], ["CSV", ".csv"]]) { await b.until(() => b.run(`return [...document.querySelectorAll("button")].some(e=>e.textContent.trim()===${json(format)}&&!e.disabled)`), `${format} can be pressed`); await sleep(300);
    const file = await timed(async () => { await b.button(format); return saved(extension); }); entry[format] = { ms: file.ms, freeze: file.freeze, megabytes: Math.round(file.value.length / 1e5) / 10 }; await idle();
    if (format === "Excel") { const book = XLSX.read(file.value, { dense: true, sheets: 0, cellStyles: false, cellHTML: false, cellText: false }); const sheet = book.Sheets[book.SheetNames[0]]; const data = sheet["!data"]; const head = data.findIndex((row) => row?.[0]?.v === labels[0].replace(/[▲▼]/g, "").trim()); const rows = data.slice(head + 1).filter((row) => typeof row?.[0]?.v === "number"); entry.Excel.rows = rows.length; const names = data[head].map((cell) => cell?.v); entry.Excel.checked = 0; for (const [index, label] of names.entries()) { const at = labels.findIndex((name) => name.replace(/[▲▼]/g, "").trim() === label); if (at < 0 || !/^-?[\d,]+(\.\d+)?$/.test(foot[at] || "") || !/amount|net|debit|credit|taxable|total|value|balance|qty|in$|out$/i.test(label)) continue; const sum = rows.reduce((all, row) => all + Math.round(Number(row[index]?.v || 0) * 10000), 0); assert.equal(sum, Math.round(plain(foot[at]) * 10000), `${slug} Excel ${label}`); entry.Excel.checked += 1; } }
    else { let quoted = false; let lines = 0; for (const byte of file.value) { if (byte === 34) quoted = !quoted; else if (byte === 10 && !quoted) lines += 1; } entry.CSV.lines = lines; } }
  await b.button("PDF"); await sleep(400); await idle(); entry.pdfMessage = (await b.run("return document.body.innerText.match(/This report has [^\\n]*/)?.[0]||''")); entry.heapMB = Math.round((await b.run("return performance.memory.usedJSHeapSize")) / 1e6); results.push(entry); console.log(json(entry));
}
await fs.writeFile(out, JSON.stringify(results, null, 1)); await fs.rm(folder, { recursive: true, force: true }); await b.close();
