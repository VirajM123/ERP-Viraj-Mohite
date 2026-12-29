// The search box in every searchable list of every Sales Report: one border, one focus ring, search still works.
//   node search-field-acceptance.mjs <out-dir> before|after <part> <parts>
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { SALES_REPORTS } from "../../../shared/salesReportDefinitions.js";
import { openBrowser, sleep } from "./browser.mjs";

const [out, stage, part = 0, parts = 1] = process.argv.slice(2); const b = await openBrowser("scale"); const checks = {}; let measured = 0;
const step = async (name, run) => { try { await run(); checks[name] = "PASS"; } catch (error) { checks[name] = `FAIL ${error.message.slice(0, 260)}`; console.log("FAIL", name, checks[name]); } };
const open = async (title) => { await b.openReport(title); await b.until(() => b.run(`return document.querySelector('.sr-title h1')?.textContent===${JSON.stringify(title)} && document.querySelector('.sr-form-end p')?.textContent===''`), "screen", 25000); };
const escape = async () => { await b.run("document.querySelector('.sr-pick-options')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"); await sleep(40); };
const options = () => b.run("return [...document.querySelectorAll('.sr-pick-options > button')].map(e=>e.textContent)");
const clear = () => b.run("const i=document.querySelector('.sr-pick-search input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,''); i.dispatchEvent(new Event('input',{bubbles:true}))");
const look = (box) => b.run(`const o=document.querySelector(${JSON.stringify(box)}), i=o.querySelector('input'), s=o.querySelector('svg'), c=getComputedStyle(i), p=getComputedStyle(o), r=e=>e.getBoundingClientRect(), mid=e=>r(e).top+r(e).height/2;
  return {focused:document.activeElement===i, innerOutline:c.outlineStyle==='none'?0:parseFloat(c.outlineWidth), innerBorder:parseFloat(c.borderTopWidth)+parseFloat(c.borderLeftWidth), innerShadow:c.boxShadow, border:['Top','Right','Bottom','Left'].map(x=>parseFloat(p['border'+x+'Width'])), colour:p.borderTopColor, height:Math.round(r(o).height*10)/10, iconOff:Math.abs(mid(s)-mid(o)), textOff:Math.abs(mid(i)-mid(o)), inside:r(s).left>=r(o).left&&r(i).right<=r(o).right, placeholder:i.placeholder, gap:o.closest('.sr-pick-menu')?Math.round(r(o).left-r(o.closest('.sr-pick-menu')).left):null, scroll:document.documentElement.scrollWidth<=innerWidth}`);
const clip = async (name, selector) => { const r = await b.run(`const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x-40,y:r.y-60,width:r.width+80,height:Math.min(r.height+80,300)}`); const { data } = await b.call("Page.captureScreenshot", { format: "png", clip: { ...r, x: Math.max(0, r.x), scale: 2 } }); const file = path.join(out, "screenshots", "search-field", `${name}.png`); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, Buffer.from(data, "base64")); };

for (const report of SALES_REPORTS.filter((_, index) => index % Number(parts) === Number(part))) {
  await b.size(1366, 768); await open(report.title);
  for (const [width, height] of [[1366, 768], [1600, 900], [1920, 1080]]) {
    await b.size(width, height); await sleep(80);
    for (const label of await b.run("return [...document.querySelectorAll('.sr-pick-open')].map(e=>e.getAttribute('aria-label'))")) {
      await b.button(label); await sleep(60);
      if (label === "Salesman") { await step(`${report.title} ${width}: Salesman has no search`, async () => assert.equal(await b.run("return !!document.querySelector('.sr-pick-search')"), false)); await escape(); continue; }
      await step(`${report.title} ${width}: ${label} search box`, async () => {
        await b.click("document.querySelector('.sr-pick-search input')"); await b.call("Input.insertText", { text: "a" }); await sleep(180); const seen = await look(".sr-pick-search"); measured += 1;
        if (report.slug === "party-wise" && label === "Selected Parties") { await clip(`${stage}-${width}`, ".sr-pick-menu"); if (stage === "after") await b.shot(path.join(out, "screenshots", "search-field", `${stage}-screen-${width}.png`)); console.log(width, JSON.stringify(seen)); }
        const { colour, ...rest } = seen; assert.deepEqual({ ...rest, iconOff: seen.iconOff <= 0.5, textOff: seen.textOff <= 0.5, height: seen.height >= 30 && seen.height <= 32 }, { focused: true, innerOutline: 0, innerBorder: 0, innerShadow: "none", border: [1, 1, 1, 1], height: true, iconOff: true, textOff: true, inside: true, placeholder: "Type name or code", gap: 9, scroll: true });
        await b.run("document.querySelector('.sr-pick-control.is-open .sr-pick-open').focus()"); await sleep(180); assert.notEqual((await look(".sr-pick-search")).colour, colour, "the ring must show where the keyboard is");
        const place = await b.run("const m=document.querySelector('.sr-pick-menu').getBoundingClientRect(); return m.left>=0&&m.right<=innerWidth&&m.top>=0&&m.bottom<=innerHeight"); assert.equal(place, true, "list inside the window");
      });
      await escape();
    }
  }
}
if (Number(part) === 0) {
  await b.size(1366, 768); await open("Party Wise Sales Report");
  await step("search, several choices, all, none, keys, Generate", async () => {
    await b.button("Selected Parties"); await sleep(60); const all = await options(); await b.type("document.querySelector('.sr-pick-search input')", "U1011"); await sleep(100); assert.equal((await options()).length, 1); await b.click("document.querySelector('.sr-pick-options > button')");
    await clear(); await b.type("document.querySelector('.sr-pick-search input')", "U1012"); await sleep(100);
    for (const key of ["ArrowDown", "Enter"]) { for (const type of ["keyDown", "keyUp"]) await b.call("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: { ArrowDown: 40, Enter: 13 }[key], ...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }); await sleep(60); }
    assert.equal(await b.run("return document.querySelector('.sr-pick-actions span').textContent"), "2 selected"); await clear(); await sleep(80); assert.equal((await options()).length, all.length); await escape();
    await b.button("Generate Report"); await b.until(() => b.run("return !document.querySelector('.sr-form') && !!document.querySelector('.sr-grid tfoot')"), "result", 30000); assert.deepEqual(await b.run("return [...new Set([...document.querySelectorAll('.sr-row')].map(r=>r.children[1].textContent))].sort()"), ["U1011", "U1012"]);
    await b.button("Edit Filters"); await sleep(80); await b.button("Selected Parties"); await b.button("Clear All"); await b.type("document.querySelector('.sr-pick-search input')", "BALAJI"); await sleep(80); await b.click("document.querySelector('.sr-pick-actions button')"); await sleep(80); assert.equal(await b.run("return document.querySelector('.sr-pick-actions span').textContent"), "200 selected"); await b.button("Clear All"); await escape();
  });
  await step("result search box has one ring too", async () => { await b.click("document.querySelector('.sr-search input')"); await sleep(180); const seen = await look(".sr-search"); assert.deepEqual([seen.innerOutline, seen.innerBorder, seen.border], [0, 0, [1, 1, 1, 1]]); });
}
const failed = Object.values(checks).filter((result) => result !== "PASS").length; console.log(stage, "part", part, Object.keys(checks).length, "checks,", failed, "failed,", measured, "boxes measured", b.errors.slice(0, 3));
await fs.writeFile(path.join(out, `search-field-${stage}-${part}.json`), `${JSON.stringify({ checks, measured, errors: b.errors }, null, 1)}\n`);
await b.close(); process.exit(failed || b.errors.length ? 1 : 0);
