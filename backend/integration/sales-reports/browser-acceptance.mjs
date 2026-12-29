// Opens every Sales Report in a real browser, as a user would.
//   node browser-acceptance.mjs <out-dir> <part> <parts>
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { SALES_REPORTS } from "../../../shared/salesReportDefinitions.js";
import { openBrowser, sleep } from "./browser.mjs";

const [out, part, parts] = [process.argv[2], Number(process.argv[3] || 0), Number(process.argv[4] || 1)];
const results = []; const SIZES = [[1366, 768, 14], [1600, 900, 19], [1920, 1080, 25]];
const main = await openBrowser("main"); const scale = await openBrowser("scale");
const gridReady = (b) => b.until(() => b.run(`return !document.querySelector('.sr-progress') && !!document.querySelector('.sr-grid,.sr-empty')`), "result", 25000);
const generate = async (b) => { await b.button("Generate Report"); await sleep(120); await gridReady(b); };
const setSelect = (b, label, value) => b.run(`const f=[...document.querySelectorAll('.sr-field')].find(f=>f.firstElementChild.textContent.startsWith(${JSON.stringify(label)})).querySelector('select,input'); const d=Object.getOwnPropertyDescriptor(f.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value'); d.set.call(f,${JSON.stringify(value)}); f.dispatchEvent(new Event(f.tagName==='SELECT'?'change':'input',{bubbles:true}));`);
// Whole rows between the header and the total row; clipped rows and group headings do not count.
const visibleRows = (b) => b.run(`const g=document.querySelector('.sr-grid'); g.scrollTop=0; const top=g.querySelector('thead').getBoundingClientRect().bottom, end=g.querySelector('tfoot td').getBoundingClientRect().top; return {rows:[...g.querySelectorAll('.sr-row')].filter(r=>{const x=r.getBoundingClientRect(); return x.top>=top-1&&x.bottom<=end+1}).length, pager:document.querySelector('.sr-pages').getBoundingClientRect().bottom<=innerHeight, pageScroll:document.documentElement.scrollHeight>innerHeight+1||document.querySelector('.content-body').scrollHeight>document.querySelector('.content-body').clientHeight+1};`);
const total = (b, label) => b.run(`const i=[...document.querySelectorAll('.sr-grid thead button')].findIndex(e=>e.textContent===${JSON.stringify(label)}); return document.querySelectorAll('.sr-grid tfoot td')[i]?.textContent`);

for (const report of SALES_REPORTS.filter((_, index) => index % parts === part)) {
  const entry = { report: report.title, checks: {}, rows: {} };
  const step = async (name, run) => { try { await run(); entry.checks[name] = "PASS"; } catch (error) { entry.checks[name] = `FAIL ${error.message.slice(0, 220)}`; } };
  const shot = (b, name) => b.shot(path.join(out, "screenshots", "after", `${report.slug}-${name}.png`));
  await main.size(1366, 768); await main.openReport(report.title);
  await step("opens with filters shown", async () => { await main.until(() => main.run(`return document.querySelector('.sr-title h1')?.textContent===${JSON.stringify(report.title)} && !!document.querySelector('.sr-form') && document.querySelector('.sr-empty')?.textContent.includes('No report generated yet')`), "initial"); });
  await step("lists load by themselves", async () => {
    await main.until(() => main.run(`return !/Loading|Retry/.test(document.querySelector('.sr-form-end p').textContent)`), "lookups");
    assert.equal(await main.run(`return [...document.querySelectorAll('.sr-field')].find(f=>f.textContent.startsWith('Company')).querySelectorAll('select option').length`), 3, "Company: All and two companies");
    const expected = { Area: 3, Salesman: 4, "Selected Parties": 5, Products: 4, Godown: 2 };
    for (const [label, count] of Object.entries(expected)) {
      if (!await main.run(`return !!document.querySelector('.sr-pick-open[aria-label=${JSON.stringify(label)}]')`)) continue;
      await main.button(label); const found = await main.run(`return document.querySelectorAll('.sr-pick-options > button').length - (${JSON.stringify(label)}==='Godown'?1:0)`); assert.equal(found, count, label);
      await main.run(`document.querySelector('.sr-pick-options').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(40);
    }
  });
  await step("collapses only after success", async () => {
    await setSelect(main, "From Date", "2026-12-31"); await setSelect(main, "To Date", "2026-04-01"); await main.button("Generate Report"); await sleep(150);
    assert.equal(await main.run(`return !!document.querySelector('.sr-form') && document.querySelector('.sr-message')?.textContent.includes('later than')`), true, "bad dates must keep filters open");
    await setSelect(main, "From Date", "2026-04-01"); await setSelect(main, "To Date", "2026-12-25"); await generate(main);
    assert.equal(await main.run(`return !document.querySelector('.sr-form') && !!document.querySelector('.sr-grid') && document.querySelector('.sr-summary').textContent.includes('01/04/2026 to 25/12/2026')`), true);
  });
  await step("shown total is the calculated total", async () => {
    const [label, value] = report.stock ? ["Closing", null] : report.slug === "return-register" ? ["Return Value", "1,529.00"] : report.slug === "return-analysis" ? ["Return Value (incl. GST)", "1,528.64"] : report.slug === "counter-sales" ? ["Net Amt", "174.00"] : ["product-wise", "all-product", "top-products"].includes(report.slug) ? ["Line Net (incl. GST)", "13,011.46"] : ["Net Amt", report.netOfReturns ? "11,468.62" : "12,997.62"];
    const shown = await total(main, label); if (value) assert.equal(shown, value); else assert.ok(shown); entry.total = `${label} ${shown}`;
  });
  await step("nothing cut off in the total row", async () => { assert.equal(await main.run(`return [...document.querySelectorAll('.sr-grid tfoot td.is-right')].filter(c=>c.scrollWidth>c.clientWidth+1).map(c=>c.textContent).join()`), ""); });
  await step("header, total and name column stay in place", async () => {
    const moved = await main.run(`const g=document.querySelector('.sr-grid'); const at=()=>[g.querySelector('thead th').getBoundingClientRect().top,g.querySelector('tfoot td').getBoundingClientRect().bottom,g.querySelector('.is-last-pinned').getBoundingClientRect().left].map(Math.round).join(); g.scrollTo(0,0); const wide=g.scrollWidth-g.clientWidth; const before=at(); g.scrollTo(wide,9999); await new Promise(r=>setTimeout(r,60)); const after=at(); g.scrollTo(0,0); return before===after?'':before+' / '+after`); assert.equal(moved, "");
  });
  await step("edit filters keeps choices and results", async () => {
    await main.button("Edit Filters"); await sleep(80);
    assert.equal(await main.run(`return document.querySelectorAll('.sr-field input[type=date]')[1].value==='2026-12-25' && !!document.querySelector('.sr-grid')`), true);
    await setSelect(main, "From Date", "2026-06-01"); await sleep(80); assert.equal(await main.run(`return document.querySelector('.sr-message')?.textContent.includes('previous filters')`), true); await main.button("Undo changes"); await sleep(60);
  });
  await step("company filter", async () => {
    await setSelect(main, "Company", "NES"); await sleep(350); const before = await main.run(`return document.querySelector('.sr-count').textContent`); await generate(main);
    assert.equal(await main.run(`return document.querySelector('.sr-summary').textContent.includes('NESTLE FOODS')`), true); entry.company = `${before} -> ${await main.run(`return document.querySelector('.sr-count')?.textContent`)}`;
    const values = await main.run(`const i=[...document.querySelectorAll('.sr-grid thead button')].findIndex(e=>e.textContent==='Company'); return i<0?[]:[...new Set([...document.querySelectorAll('.sr-row')].map(r=>r.children[i].textContent))]`); assert.ok(values.every((name) => name.startsWith("NESTLE")), values.join());
  });
  await step("reset", async () => { if (await main.run(`return !document.querySelector('.sr-form')`)) await main.button("Edit Filters"); await main.button("Reset"); await sleep(120); assert.equal(await main.run(`return !!document.querySelector('.sr-form') && !document.querySelector('.sr-grid') && [...document.querySelectorAll('.sr-field')].find(f=>f.textContent.startsWith('Company')).querySelector('select').value===''`), true); });

  // Enough rows to fill the largest screen. Reports with few groups cannot fill it.
  if (!report.slug.startsWith("return-") && report.slug !== "counter-sales") {
    await scale.size(1366, 768); await scale.openReport(report.title); await scale.until(() => scale.run(`return document.querySelector('.sr-title h1')?.textContent===${JSON.stringify(report.title)} && /^$/.test(document.querySelector('.sr-form-end p')?.textContent ?? '-')`), 'scale screen'); await shot(scale, "filters-1366");
    if (report.slug === "party-wise") { await setSelect(scale, "Report Level", "salesSummary"); }
    await setSelect(scale, "To Date", "2026-12-06"); await generate(scale); entry.rowsAvailable = await scale.run(`return document.querySelector('.sr-count')?.textContent`);
    for (const maximized of [false, true]) {
      if (maximized) await scale.button("Maximize");
      for (const [width, height, wanted] of SIZES) {
        await scale.size(width, height); await sleep(160); const seen = await visibleRows(scale); const name = `${width}x${height}${maximized ? " maximized" : ""}`; entry.rows[name] = seen.rows;
        await step(`${name}: rows and pager visible`, async () => { assert.ok(seen.rows >= Math.min(wanted, parseInt(entry.rowsAvailable.replace(/,/g, ""), 10)), `${seen.rows} of ${wanted}`); assert.equal(seen.pager, true, "pager"); assert.equal(seen.pageScroll, false, "page scroll"); });
        if (!maximized || width === 1366) await shot(scale, `${maximized ? "maximized-" : ""}${width}`);
      }
    }
    await scale.button("Exit Maximized"); await scale.size(1366, 768);
    if (await scale.run(`return !document.querySelector('[aria-label="Next page"]').disabled`)) await step("paging, page size, sorting and search", async () => {
      const first = await scale.run(`return document.querySelector('.sr-row').children[0].textContent`); const totals = await scale.run(`return document.querySelector('.sr-grid tfoot').textContent`);
      await scale.button("Next page"); await sleep(80); await gridReady(scale); assert.notEqual(await scale.run(`return document.querySelector('.sr-row').children[0].textContent`), first); assert.equal(await scale.run(`return document.querySelector('.sr-grid tfoot').textContent`), totals, "total must not change with the page");
      await scale.button("Last page"); await sleep(80); await gridReady(scale); assert.equal(await scale.run(`return document.querySelector('[aria-label="Next page"]').disabled`), true);
      await scale.run(`const s=document.querySelector('.sr-pages select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'250'); s.dispatchEvent(new Event('change',{bubbles:true}))`); await sleep(120); await gridReady(scale); assert.ok(await scale.run(`return document.querySelectorAll('.sr-row').length`) > 50);
      await scale.click(`document.querySelectorAll('.sr-grid thead button')[1]`); await sleep(100); await gridReady(scale); assert.equal(await scale.run(`return document.querySelectorAll('.sr-grid thead th')[1].getAttribute('aria-sort')`), "ascending");
      const all = await scale.run(`return document.querySelector('.sr-count').textContent`); const word = await scale.run(`return document.querySelector('.sr-row').children[1].textContent`);
      await scale.type(`document.querySelector('.sr-search input')`, word); await sleep(500); await gridReady(scale); const found = await scale.run(`return document.querySelector('.sr-count').textContent`); assert.ok(found.includes(" of "), `${all} / ${found}`); assert.match(await scale.run(`return document.querySelector('.sr-grid tfoot').textContent`), /TOTAL of .* found/);
    });
  }
  results.push(entry); console.log(report.title, Object.entries(entry.checks).filter(([, result]) => result !== "PASS").map(([name, result]) => `\n   ${name}: ${result}`).join("") || "ok", JSON.stringify(entry.rows));
}
const errors = [...main.errors, ...scale.errors]; if (errors.length) console.log("page errors", errors.slice(0, 5));
await fs.writeFile(path.join(out, `browser-acceptance-${part}.json`), `${JSON.stringify({ results, errors, requests: part ? undefined : main.requests.slice(0, 40) }, null, 1)}\n`);
await Promise.all([main.close(), scale.close()]);
process.exit(errors.length || results.some((entry) => Object.values(entry.checks).some((result) => result !== "PASS")) ? 1 : 0);
