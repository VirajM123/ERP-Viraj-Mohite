// Company list, salesman list, dropdown places, customer grouping and Excel of 100,000 lines, in a real browser.
//   node controls-acceptance.mjs <out-dir> lists|grouping
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SALES_REPORTS } from "../../../shared/salesReportDefinitions.js";
import { openBrowser, sleep } from "./browser.mjs";

const [out, part] = process.argv.slice(2); const b = await openBrowser(part === "lists" ? "scale" : "huge"); const checks = {}; const measured = {};
const step = async (name, run) => { try { await run(); checks[name] = "PASS"; } catch (error) { checks[name] = `FAIL ${error.message.slice(0, 300)}`; await b.shot(path.join(os.tmpdir(), `controls-${Object.keys(checks).length}.png`)); } if (checks[name] !== "PASS") console.log("FAIL", name, checks[name]); };
const shot = (name) => b.shot(path.join(out, "screenshots", "after", `${name}.png`)); const SIZES = [[1366, 768], [1600, 900], [1920, 1080]];
const open = async (title) => { await b.openReport(title); await b.until(() => b.run(`return document.querySelector('.sr-title h1')?.textContent===${JSON.stringify(title)} && document.querySelector('.sr-form-end p')?.textContent===''`), "screen", 20000); };
const set = (label, value, box = ".sr-field") => b.run(`const f=[...document.querySelectorAll(${JSON.stringify(box)})].find(f=>f.textContent.startsWith(${JSON.stringify(label)})).querySelector('select,input'); Object.getOwnPropertyDescriptor(f.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(f,${JSON.stringify(value)}); f.dispatchEvent(new Event(f.tagName==='SELECT'?'change':'input',{bubbles:true}));`);
const ready = async () => { await sleep(60); await b.until(() => b.run("return !document.querySelector('.sr-progress') && !!document.querySelector('.sr-grid,.sr-empty b') && !/Generating|No report/.test(document.querySelector('.sr-empty')?.textContent||'')"), "result", 40000); };
const still = async (what) => assert.deepEqual(await b.run("const e=document.scrollingElement; return [e.scrollWidth<=innerWidth, e.scrollHeight<=innerHeight, ...['.content-body','.main-content','.sr-workspace','.sr-main'].map(s=>document.querySelector(s).scrollLeft)]"), [true, true, 0, 0, 0, 0], `${what}: the page moved`);
const escape = () => b.run("document.querySelector('.sr-pick-options')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");

if (part === "lists") {
  let places = 0;
  for (const report of SALES_REPORTS) {
    await b.size(1366, 768); await open(report.title);
    await step(`${report.title}: Company is a plain list`, async () => assert.deepEqual(await b.run("const f=[...document.querySelectorAll('.sr-field')].find(f=>f.textContent.startsWith('Company')); return [f.querySelector('select').options[0].text, f.querySelector('select').options.length, !!f.querySelector('input,.sr-pick')]"), ["All Companies", 4, false]));
    for (const [width, height] of SIZES) {
      await b.size(width, height); await sleep(60);
      for (const label of await b.run("return [...document.querySelectorAll('.sr-pick-open')].map(e=>e.getAttribute('aria-label'))")) await step(`${report.title}: ${label} list inside ${width}x${height}`, async () => {
        await b.button(label); const at = await b.run("const m=document.querySelector('.sr-pick-menu').getBoundingClientRect(); return [m.left>=0, m.right<=innerWidth, m.top>=0, m.bottom<=innerHeight, m.width>=200, !!document.querySelector('.sr-pick-search')]");
        assert.deepEqual(at, [true, true, true, true, true, label !== "Salesman"]); await still(label); places += 1;
        if (report.slug === "sales-register" && label === "Salesman") await shot(`salesman-list-${width}`);
        await escape(); await sleep(30);
      });
    }
  }
  measured.dropdownsMeasured = places;
  await b.size(1366, 768); await open("Party Wise Sales Report");
  await step("Salesman: all shown, several, all and none", async () => {
    await b.button("Salesman"); assert.equal(await b.run("return document.querySelectorAll('.sr-pick-options > button input[type=checkbox]').length"), 12);
    for (const name of ["SALESMAN 3", "SALESMAN 5"]) await b.click(`[...document.querySelectorAll('.sr-pick-options > button')].find(e=>e.querySelector('span').textContent===${JSON.stringify(name)})`);
    const count = () => b.run("return document.querySelector('.sr-pick-actions span').textContent"); assert.equal(await count(), "2 selected"); await b.button("Select All"); assert.equal(await count(), "12 selected"); await b.button("Clear All"); assert.equal(await count(), "All Salesmen"); await escape();
  });
  await step("Salesman: keys work", async () => { await b.button("Salesman"); await sleep(40); for (const key of ["ArrowDown", "ArrowDown", "Enter"]) { for (const type of ["keyDown", "keyUp"]) await b.call("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: { ArrowDown: 40, Enter: 13 }[key], ...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }); await sleep(40); } assert.equal(await b.run("return document.querySelector('.sr-pick-actions span').textContent"), "1 selected"); await b.button("Clear All"); await escape(); });
  await step("customers and products can still be searched", async () => {
    await b.button("Selected Parties"); await b.type("document.querySelector('.sr-pick-search input')", "U1011"); await sleep(80); assert.equal(await b.run("return document.querySelectorAll('.sr-pick-options > button').length"), 1); await escape();
    await open("Product Wise Sales Report"); await b.button("Products"); await b.type("document.querySelector('.sr-pick-search input')", "PR27"); await sleep(80); assert.equal(await b.run("return document.querySelectorAll('.sr-pick-options > button').length"), 11); await escape();
  });
} else {
  await b.size(1366, 768); await open("All Party Wise Sales Report");
  await step("10,000 customers in the list do not fill the page", async () => { await open("Party Wise Sales Report"); await b.button("Selected Parties"); await sleep(60); assert.equal(await b.run("return document.querySelectorAll('.sr-pick-options > button').length"), 100); await b.type("document.querySelector('.sr-pick-search input')", "U10999"); await sleep(80); assert.equal(await b.run("return document.querySelectorAll('.sr-pick-options > button').length"), 1); await escape(); await open("All Party Wise Sales Report"); });
  await set("Report Level", "salesDetails"); await set("To Date", "2026-12-06"); let started = performance.now(); await b.button("Generate Report"); await ready(); measured.generateMs = Math.round(performance.now() - started);
  const total = await b.run("return [...document.querySelectorAll('.sr-grid tfoot td')].map(e=>e.textContent)"); const totals = async (what) => assert.deepEqual(await b.run("return [...document.querySelectorAll('.sr-grid tfoot td')].map(e=>e.textContent)"), total, what);
  const lines = () => b.run("return [document.querySelectorAll('.sr-row').length, document.querySelectorAll('.sr-group.is-closed').length, document.querySelectorAll('.sr-group').length]"); const timed = async (name, act) => { started = performance.now(); await act(); await ready(); measured[name] = Math.round(performance.now() - started); };
  await step("filters fold, first page only is drawn", async () => { assert.equal(await b.run("return !!document.querySelector('.sr-form')"), false); assert.equal((await lines())[0], 50); assert.match(await b.run("return document.querySelector('.sr-count').textContent"), /1,00,000/); });
  for (const [width, height] of SIZES) await step(`toolbar fits ${width}x${height}`, async () => { await b.size(width, height); await sleep(120); assert.equal(await b.run("const t=document.querySelector('.sr-tools'); return t.scrollWidth<=t.clientWidth && [...t.children].every(e=>e.getBoundingClientRect().right<=t.getBoundingClientRect().right+1)"), true); await still("grouped grid"); await shot(`grouped-open-${width}`); });
  await b.size(1366, 768);
  await step("Collapse All: one line for each customer", async () => { await timed("collapseAllMs", () => b.button("Collapse All")); assert.deepEqual(await lines(), [0, 50, 50]); await totals("closed"); assert.match(await b.run("return document.querySelector('.sr-pages').textContent"), /Customers 1 to 50 of 10,000 \(1,00,000 rows\)/); assert.match(await b.run("return document.querySelector('.sr-pages').textContent"), /of 200/); await shot("grouped-closed-1366"); });
  await step("closed lines carry quantity and amounts", async () => { const cells = await b.run("return [...document.querySelector('.sr-group.is-closed').children].map(e=>e.textContent)"); assert.ok(cells.filter((cell) => /\d\.\d\d$/.test(cell)).length >= 8, cells.join("|")); assert.ok(cells.some((cell) => /^\d+$/.test(cell)), "quantity"); });
  await step("subtotals line up with their columns", async () => assert.deepEqual(await b.run("const x=s=>{const l=document.querySelectorAll(s+' > :nth-last-child(5)')[0].getBoundingClientRect(); return [Math.round(l.left),Math.round(l.right)]}; return [x('.sr-group.is-closed'), x('.sr-grid thead tr')]").then(([a, c]) => a), await b.run("const l=document.querySelector('.sr-grid thead tr > :nth-last-child(5)').getBoundingClientRect(); return [Math.round(l.left),Math.round(l.right)]")));
  await step("paging and opening one customer", async () => {
    await timed("closedPageMs", () => b.button("Next page")); assert.deepEqual(await lines(), [0, 50, 50]); const name = await b.run("return document.querySelectorAll('.sr-group button')[4].title");
    await timed("openOneMs", () => b.click("document.querySelectorAll('.sr-group button')[4]")); const [rows, closed] = await lines(); assert.ok(rows > 0 && rows + closed === 50, `${rows} ${closed}`); assert.equal(await b.run("return document.querySelector('.sr-group button[aria-expanded=true]').title"), name); await totals("one open"); await shot("grouped-one-open-1366");
    await b.click("document.querySelector('.sr-group button[aria-expanded=true]')"); await ready(); assert.deepEqual(await lines(), [0, 50, 50]);
  });
  await step("Expand All stays within a page", async () => { await timed("expandAllMs", () => b.button("Expand All")); assert.deepEqual((await lines()).slice(0, 2), [50, 0]); await totals("open"); });
  await step("Group By None is a flat list with the same totals", async () => { await timed("groupNoneMs", () => set("Group By", "none", ".sr-group-by")); assert.deepEqual(await lines(), [50, 0, 0]); await totals("flat"); assert.equal(await b.run("return !!document.querySelector('[aria-label=\"Collapse All\"]')"), false); await shot("ungrouped-1366"); });
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "sales-report-huge-")); await b.call("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder });
  await step("Excel of 100,000 lines does not freeze the screen", async () => {
    await b.run("window.__gap=0; let last=performance.now(); const beat=()=>{const now=performance.now(); window.__gap=Math.max(window.__gap,now-last); last=now; if(!window.__stop) setTimeout(beat,10)}; beat();"); started = performance.now(); await b.button("Excel");
    const file = await b.until(async () => (await fs.readdir(folder)).find((name) => name.endsWith(".xlsx")), "file", 60000); await b.until(() => b.run("return !document.querySelector('.sr-progress')"), "done"); measured.excelMs = Math.round(performance.now() - started); measured.longestFreezeMs = Math.round(await b.run("window.__stop=true; return window.__gap"));
    measured.excelMB = Number(((await fs.stat(path.join(folder, file))).size / 1e6).toFixed(1)); assert.ok(measured.longestFreezeMs < 500, `${measured.longestFreezeMs} ms`);
  });
  measured.memoryMB = Math.round(await b.run("return performance.memory.usedJSHeapSize/1e6"));
}
console.log(Object.keys(checks).length, "checks,", Object.values(checks).filter((result) => result !== "PASS").length, "failed", JSON.stringify(measured)); if (b.errors.length) console.log("page errors", b.errors.slice(0, 4));
await fs.writeFile(path.join(out, `controls-acceptance-${part}.json`), `${JSON.stringify({ checks, measured, errors: b.errors }, null, 1)}\n`);
await b.close(); process.exit(b.errors.length || Object.values(checks).some((result) => result !== "PASS") ? 1 : 0);
