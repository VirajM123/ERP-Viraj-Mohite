// Failures, slow and overtaken answers, dependent filters, groups and large files.
//   node states-acceptance.mjs <out-dir> faults|large
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openBrowser, sleep } from "./browser.mjs";

const out = process.argv[2]; const checks = {}; const timings = {}; const folder = await fs.mkdtemp(path.join(os.tmpdir(), "sales-report-large-"));
const part = process.argv[3]; const [b, big] = part === "large" ? [null, await openBrowser("scale")] : [await openBrowser("main"), null];
assert.ok(["faults", "large"].includes(part));
const step = async (name, run) => { try { await run(); checks[name] = "PASS"; } catch (error) { checks[name] = `FAIL ${error.message.slice(0, 300)}`; } console.log(checks[name] === "PASS" ? "ok  " : "FAIL", name, checks[name] === "PASS" ? "" : checks[name]); };
const has = (page, code, label) => page.until(() => page.run(`return Boolean(${code})`), label, 15000);
const open = async (page, title) => { await page.openReport(title); await has(page, `document.querySelector('.sr-title h1')?.textContent===${JSON.stringify(title)} && document.querySelector('.sr-form-end p')?.textContent===''`, "screen"); };
const set = (page, label, value) => page.run(`const f=[...document.querySelectorAll('.sr-field')].find(f=>f.firstElementChild.textContent.startsWith(${JSON.stringify(label)})).querySelector('select,input'); Object.getOwnPropertyDescriptor(f.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(f,${JSON.stringify(value)}); f.dispatchEvent(new Event(f.tagName==='SELECT'?'change':'input',{bubbles:true}));`);
const pick = async (page, label, text) => { await page.button(label); await page.click(`[...document.querySelectorAll('.sr-pick-options > button')].find(e=>e.textContent.includes(${JSON.stringify(text)}))`); if (await page.run(`return !!document.querySelector('.sr-pick-menu')`)) await page.run(`document.querySelector('.sr-pick-search input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(60); };
const ready = (page) => has(page, "!document.querySelector('.sr-progress') && document.querySelector('.sr-grid,.sr-empty')", "result");
if (b) {
await step("failed list shows why, and Retry loads it", async () => {
  await b.fault(() => ({ status: 500, body: JSON.stringify({ success: false, message: "Lists are not available just now." }) }));
  await b.openReport("Party Wise Sales Report"); await has(b, "document.querySelector('.sr-form-end p')?.textContent.includes('Lists are not available just now.')", "message"); await b.heal();
  await b.button("Retry"); await has(b, "document.querySelector('.sr-form-end p')?.textContent===''", "retry");
});
await step("failed Generate keeps the filters open", async () => {
  await b.fault(() => ({ fail: true })); await b.button("Generate Report"); await has(b, "document.querySelector('.sr-message')?.textContent.includes('could not be reached')", "message");
  assert.equal(await b.run("return !!document.querySelector('.sr-form') && !document.querySelector('.sr-grid')"), true); await b.heal(); await b.button("Try again"); await has(b, "document.querySelector('.sr-grid') && !document.querySelector('.sr-form')", "grid");
});
await step("failed Refresh keeps the earlier rows and says so", async () => {
  const before = await b.run("return document.querySelector('.sr-grid tbody').textContent"); await b.fault(() => ({ status: 502, body: "<html>secret stack</html>" })); await b.button("Refresh"); await has(b, "document.querySelector('.sr-message')?.textContent.includes('previous result')", "message");
  assert.equal(await b.run("return document.querySelector('.sr-grid tbody').textContent"), before); assert.equal(await b.run("return document.body.textContent.includes('secret stack')"), false); await b.heal(); await b.button("Dismiss message");
});
await step("double Generate sends one request", async () => {
  await b.button("Edit Filters"); await b.fault(() => ({ delay: 500 })); await b.run("const g=[...document.querySelectorAll('button')].find(e=>e.textContent==='Generate Report'); g.click(); g.click(); await new Promise(r=>setTimeout(r,60)); g.click();"); await has(b, "!document.querySelector('.sr-form')", "done"); assert.equal(await b.heal(), 1);
});
await step("a late list never replaces the newer company's list", async () => {
  await b.button("Edit Filters"); await b.fault((url) => (url.includes("companyCode=GPI") ? { delay: 900 } : null));
  await set(b, "Company", "GPI"); await set(b, "Company", "NES"); await sleep(1500); await b.heal(); await b.button("Selected Parties");
  assert.deepEqual(await b.run("return [...document.querySelectorAll('.sr-pick-options > button span')].map(e=>e.textContent)"), ['ANAND, "SUPER" MARKET']); await b.run("document.querySelector('.sr-pick-search input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
});
await step("leaving during a request makes no error", async () => { b.errors.length = 0; await b.fault(() => ({ delay: 500 })); await b.button("Generate Report"); await open(b, "Daily Sales Report"); await sleep(700); await b.heal(); assert.deepEqual(b.errors, []); assert.equal(await b.run("return !!document.querySelector('.sr-grid')"), false); });
await step("changing company removes only choices it does not have", async () => {
  await open(b, "Party Wise Sales Report"); await pick(b, "Selected Parties", "P1"); await pick(b, "Selected Parties", "P3"); await set(b, "Company", "GPI"); await has(b, "document.querySelector('.sr-form-end p')?.textContent.includes('Selected Parties')", "notice");
  assert.deepEqual(await b.run("return [...document.querySelectorAll('.sr-chip')].map(e=>e.title)"), ["SHREE TRADERS (P1)"]);
  await pick(b, "Area", "NARHE"); assert.deepEqual(await b.run("return [...document.querySelectorAll('.sr-chip')].map(e=>e.title)"), ["NARHE (A2)"]);
});
await step("two parties of one name stay separate", async () => {
  await b.button("Reset"); await sleep(400); await set(b, "To Date", "2026-12-25"); await pick(b, "Selected Parties", "P2"); await set(b, "Report Level", "selectedParty"); await b.button("Generate Report"); await sleep(100); await ready(b);
  assert.deepEqual(await b.run("return [...document.querySelectorAll('.sr-group button')].map(e=>e.firstChild.nextSibling.textContent)"), ["P2 - SHREE TRADERS"]);
  await b.shot(path.join(out, "screenshots", "after", "party-wise-selected-1366.png"));
});
await step("groups fold, with the full subtotal kept", async () => { const figures = "return [...document.querySelector(ROW).children].map(e=>e.textContent).filter(e=>/^-?[\\d,]+\\.\\d\\d$/.test(e))"; const total = await b.run(figures.replace("ROW", "'.sr-subtotal'")); await b.click("document.querySelector('.sr-group button')"); await has(b, "document.querySelector('.sr-group.is-closed') && !document.querySelector('.sr-progress')", "closed group"); assert.ok(total.length > 5); assert.deepEqual([await b.run("return document.querySelectorAll('.sr-row,.sr-subtotal').length"), await b.run(figures.replace("ROW", "'.sr-group.is-closed'"))], [0, total]); });
await step("columns can be hidden, remembered and restored", async () => {
  await b.button("Columns"); await b.click("[...document.querySelectorAll('.sr-menu-list label')].find(e=>e.textContent==='CGST Amt').querySelector('input')"); await sleep(60); const heads = "return [...document.querySelectorAll('.sr-grid thead button')].map(e=>e.textContent).includes('CGST Amt')"; assert.equal(await b.run(heads), false);
  await b.click("document.querySelector('.sr-title h1')"); await open(b, "Daily Sales Report"); await open(b, "Party Wise Sales Report"); await b.button("Generate Report"); await sleep(100); await ready(b); assert.equal(await b.run(heads), false); await b.button("Columns"); await b.button("Standard columns and widths"); await sleep(60); assert.equal(await b.run(heads), true);
});
await step("a column can be made wider", async () => {
  await b.click("document.querySelector('.sr-title h1')"); const at = await b.run("const r=document.querySelectorAll('.sr-resize')[1].getBoundingClientRect(); return {x:r.x+3,y:r.y+9,w:document.querySelectorAll('.sr-grid thead th')[1].offsetWidth}"); for (const [type, x] of [["mousePressed", at.x], ["mouseMoved", at.x + 60], ["mouseReleased", at.x + 60]]) await b.call("Input.dispatchMouseEvent", { type, x, y: at.y, button: "left", clickCount: 1 });
  const wide = await b.until(() => b.run(`const w=document.querySelectorAll('.sr-grid thead th')[1].offsetWidth; return w>${at.w}+25&&w`), `wider than ${JSON.stringify(at)}`, 3000).catch(async (error) => { throw new Error(`${error.message} now ${await b.run("return document.querySelectorAll('.sr-grid thead th')[1].offsetWidth+' at '+document.elementFromPoint(" + (at.x) + "," + at.y + ")?.className+' '+localStorage['salesReports.widths.party-wise']")}`); }); assert.ok(wide); await b.button("Columns"); await b.button("Standard columns and widths");
});
await step("no result is explained", async () => { await open(b, "Counter Sales Summary"); await set(b, "To Date", "2026-04-02"); await b.button("Generate Report"); await has(b, "document.querySelector('.sr-empty')?.textContent.includes('No sales found')", "empty"); });

}
// Large results: 10,000 bills and 50,000 lines.
if (big) {
await big.call("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder });
await big.run("window.__long=0; new PerformanceObserver(l=>l.getEntries().forEach(e=>window.__long=Math.max(window.__long,e.duration))).observe({type:'longtask'})");
const time = async (name, run) => { const start = performance.now(); await run(); timings[name] = Math.round(performance.now() - start); };
const longest = async (name) => { timings[`${name} (longest freeze)`] = Math.round(await big.run("const v=window.__long; window.__long=0; return v")); };
const file = (extension) => big.until(async () => { const name = (await fs.readdir(folder)).find((entry) => entry.endsWith(extension)); return name && (await fs.stat(path.join(folder, name))).size; }, extension, 60000);
await step("50,000 lines: generate, page, search, Excel, CSV", async () => {
  await open(big, "Product Wise Sales Report"); await set(big, "To Date", "2026-12-06"); await time("generate 50,000 lines", async () => { await big.button("Generate Report"); await has(big, "document.querySelector('.sr-grid')", "grid"); }); await longest("generate");
  await time("next page", async () => { await big.button("Next page"); await has(big, "document.querySelector('.sr-row td')?.textContent==='51'", "page 2"); });
  await big.shot(path.join(out, "screenshots", "after", "product-wise-50000-lines.png"));
  await time("search (includes 350 ms typing pause)", async () => { await big.type("document.querySelector('.sr-search input')", "BALAJI"); await has(big, "document.querySelector('.sr-count').textContent.includes(' of ')", "found"); }); await big.run("window.__long=0");
  await big.run("const i=document.querySelector('.sr-search input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,''); i.dispatchEvent(new Event('input',{bubbles:true}))"); await sleep(500); await ready(big);
  await time("CSV of 50,000 lines", async () => { await big.button("CSV"); timings.csvMB = Number((await file(".csv") / 1e6).toFixed(1)); }); await has(big, "!document.querySelector('.sr-progress')", "idle"); await longest("CSV");
  await time("Excel of 50,000 lines", async () => { await big.button("Excel"); timings.excelMB = Number((await file(".xlsx") / 1e6).toFixed(1)); }); await has(big, "!document.querySelector('.sr-progress')", "idle"); await longest("Excel");
  timings.browserMemoryMB = Math.round((await big.call("Runtime.getHeapUsage")).usedSize / 1e6);
  await big.button("PDF"); await has(big, "document.querySelector('.sr-message')?.textContent.includes('take up to 5,000')", "limit message");
});
await step("PDF of 1,200 parties", async () => { await open(big, "Party Wise Sales Report"); await big.button("Generate Report"); await sleep(100); await ready(big); await big.run("window.__long=0"); await time("PDF of 1,200 rows", async () => { await big.button("PDF"); await file(".pdf"); }); await longest("PDF 1,200"); await fs.copyFile(path.join(folder, (await fs.readdir(folder)).find((name) => name.endsWith(".pdf"))), path.join(out, "exports", "large-party-wise-1200.pdf")); });
}
if (big) console.table(timings); const errors = (b || big).errors; if (errors.length) console.log("page errors", errors.slice(0, 5));
await fs.writeFile(path.join(out, `states-acceptance-${part}.json`), `${JSON.stringify({ checks, timings, errors }, null, 1)}\n`);
await (b || big).close(); await fs.rm(folder, { recursive: true, force: true });
process.exit(errors.length || Object.values(checks).some((result) => result !== "PASS") ? 1 : 0);
