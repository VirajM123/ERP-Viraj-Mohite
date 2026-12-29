// Every way into and out of a report, checking that the old selection screen never appears.
//   node navigation-acceptance.mjs <out-dir>
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { openBrowser, sleep } from "./browser.mjs";

const out = process.argv[2]; const b = await openBrowser("main"); const checks = {};
const step = async (name, run) => { try { await run(); checks[name] = "PASS"; } catch (error) { checks[name] = `FAIL ${error.message.slice(0, 260)}`; await b.shot(path.join(process.env.TEMP, `nav-${Object.keys(checks).length}.png`)); } console.log(checks[name].slice(0, 200), "-", name); };
const title = (text) => b.until(() => b.run(`return document.querySelector('.sr-title h1')?.textContent===${JSON.stringify(text)}`), text);
const noOldScreen = async () => assert.equal(await b.run(`return !!document.querySelector('.report-catalog-categories,.report-catalog-list-card,.report-catalog-detail-empty') || /Select a report/.test(document.body.innerText)`), false, "old selection screen is showing");
const away = () => b.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 700, y: 5 });
const reports = () => b.click(`document.querySelector('.nav-item-reports .nav-header')`);
const search = async (text) => { await b.type(`document.querySelector('input[aria-label="Search modules"]')`, text); await b.click(`[...document.querySelectorAll('.dashboard-search-results button')].find(e=>e.textContent===${JSON.stringify(text)})`); await away(); };
const home = () => b.until(() => b.run(`return !document.querySelector('.report-catalog-page') && !!document.querySelector('.content-body').innerText.trim()`), "dashboard");

await step("Reports opens Party Wise Sales", async () => { await reports(); await title("Party Wise Sales Report"); await noOldScreen(); });
await step("menu stays usable, second click keeps the report", async () => { assert.equal(await b.run(`return document.querySelectorAll('.report-category-row').length > 3`), true); await reports(); await title("Party Wise Sales Report"); await away(); await sleep(450); await noOldScreen(); });
await step("Back goes to the Dashboard", async () => { await b.button("Back to Dashboard"); await home(); await noOldScreen(); });
await step("menu switches directly between reports", async () => { await b.openReport("Daily Sales Report"); await title("Daily Sales Report"); await b.openReport("Sales Register / Invoice Register"); await title("Sales Register / Invoice Register"); await noOldScreen(); });
await step("report list beside the results switches directly", async () => {
  if (await b.run(`return !!document.querySelector('[aria-label="Show report list"]')`)) await b.button("Show report list");
  await b.button("Company Wise Sales Report"); await title("Company Wise Sales Report"); await noOldScreen();
});
await step("search opens the report", async () => { await search("Top Selling Products Report"); await title("Top Selling Products Report"); await noOldScreen(); });
await step("starting credit note choice", async () => {
  const chosen = () => b.run(`return [...document.querySelectorAll('.sr-field')].find(f=>f.firstElementChild.textContent.startsWith('With Credit Note')).querySelector('select').value`);
  await search("Sales Summary Report"); await title("Sales Summary Report"); assert.equal(await chosen(), "yes"); await search("Product Wise Sales Report"); await title("Product Wise Sales Report"); assert.equal(await chosen(), "no");
});
const menu = await (async () => { const found = {}; await b.hover(`document.querySelector('.nav-item-reports .nav-header')`); for (const name of await b.run(`return [...document.querySelectorAll('.report-category-row')].map(e=>e.textContent.trim())`)) { await b.hover(`[...document.querySelectorAll('.report-category-row')].find(e=>e.textContent.trim()===${JSON.stringify(name)})`); found[name] = await b.run(`return [...document.querySelectorAll('.report-subreport-item')].map(e=>e.textContent.trim())`); } await away(); await sleep(450); return found; })();
for (const [category, names] of Object.entries(menu).filter(([name]) => name !== "Sales Reports")) await step(`${category}: first report opens, Back is safe`, async () => {
  await b.hover(`document.querySelector('.nav-item-reports .nav-header')`); await b.hover(`[...document.querySelectorAll('.report-category-row')].find(e=>e.textContent.trim()===${JSON.stringify(category)})`);
  await b.click(`[...document.querySelectorAll('.report-subreport-item')].find(e=>e.textContent.trim()===${JSON.stringify(names[0])})`); await away(); await sleep(700);
  const shown = await b.run(`return (document.querySelector('.report-catalog-detail')||document.querySelector('.content-body')).innerText.trim().length`); assert.ok(shown > 40, `${names[0]} is blank`); await noOldScreen();
  await reports(); await away(); await sleep(450);
  await noOldScreen();
});
await step("unsaved invoice is not closed without asking", async () => {
  await search("Billing"); await b.until(() => b.run(`return !!document.querySelector('.sales-billing-page input')`), "invoice", 20000); await sleep(600);
  await b.type(`[...document.querySelectorAll('.sales-billing-page input:not([readonly]):not([disabled])')].find(e=>e.type==='text' && e.getBoundingClientRect().width>40)`, "KEEP"); await sleep(200);
  await reports(); await away(); await sleep(500);
  assert.equal(await b.run(`return !!document.querySelector('.sales-billing-page') && !document.querySelector('.sr-title')`), true, "invoice was closed"); assert.ok(await b.run(`return /unsaved|discard/i.test(document.body.innerText)`), "no warning");
  await b.shot(path.join(process.env.TEMP, "nav-unsaved.png"));
  await b.click(`[...document.querySelectorAll('button')].find(e=>/discard|yes|leave/i.test(e.textContent) && e.getBoundingClientRect().width)`); await title("Party Wise Sales Report"); await noOldScreen();
});
await b.shot(path.join(out, "screenshots", "after", "reports-menu-click.png"));
const failed = Object.values(checks).filter((result) => result !== "PASS").length; if (b.errors.length) console.log("page errors", b.errors.slice(0, 5));
await fs.writeFile(path.join(out, "navigation-acceptance.json"), `${JSON.stringify({ checks, menu, errors: b.errors }, null, 1)}\n`);
await b.close(); process.exit(failed || b.errors.length ? 1 : 0);
