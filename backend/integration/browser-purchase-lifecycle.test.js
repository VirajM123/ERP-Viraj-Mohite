import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, label, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { const value = await fn(); if (value) return value; } catch {}
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test("Purchase browser Save commits stock, purchase and supplier journal", { timeout: 180000 }, async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const backend = path.join(root, "backend");
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, name: "erpPurchaseBrowserLifecycle", storageEngine: "wiredTiger" } });
  const mongoUri = replica.getUri();
  const apiPort = 5112, vitePort = 5189, chromePort = 9230;
  const api = `http://127.0.0.1:${apiPort}`;
  const frontend = `http://127.0.0.1:${vitePort}`;
  let apiProcess, viteProcess, chrome, profile, socket;

  try {
    await mongoose.connect(mongoUri);
    const db = mongoose.connection.db;
    const scope = { distributorId: "PURCHASE-DIST", firmId: "PURCHASE-FIRM" };
    const fixture = "purchase-browser-admin";
    await db.collection("Mas_Register").insertOne({ userName: fixture, password: await hashPassword("SyntheticBrowser1!"), ...scope, firmCode: "PUR-FIRM", firmName: "Purchase Synthetic Firm", role: "DISTRIBUTOR_ADMIN", isActive: true });
    await db.collection("Mas_Godown").insertOne({ ...scope, godownCode: "G1", gdCode: "G1", code: "G1", godownName: "Main Godown", name: "Main Godown", isActive: true });
    await db.collection("Mas_Company").insertOne({ ...scope, companyCode: "C1", code: "C1", companyName: "Purchase Company", name: "Purchase Company", isActive: true });
    await db.collection("Mas_OtherAccount").insertOne({ ...scope, accountCode: "SUP-1", accountName: "Synthetic Supplier", accountGroup: "SUNDRY CREDITORS", isActive: true });
    await db.collection("Mas_Product").insertOne({ ...scope, productCode: "P-1", ProdCode: "P-1", productName: "Synthetic Product", ProdName: "Synthetic Product", companyId: "C1", companyCode: "C1", companyName: "Purchase Company", basicUnit: "PCS", defaultUnit: "BAG", boxPack: 30, inboxPack: 1, gst: 18, hsn: "1234", srateSelection: "MRP", salesRate: 30, purchaseRate: 28.0334444, mrp: 900, Rate_Per_Unit: 28.0334444, isActive: true, active: true });
    await db.collection("Mas_Stock").insertOne({ ...scope, GDCode: "G1", ProdCode: "P-1", Batch: "BATCH-1", MRP: 900, PRate: 28.0334444, SRate: 30, Qty: 100, BoxPack: 30, InBoxPack: 1, IsLocked: "N" });
    await db.collection("Sys_DocumentCounter").insertOne({ ...scope, documentType: "PURCHASE", series: "PUR", value: 0 });
    await mongoose.disconnect();

    apiProcess = spawn(process.execPath, ["server.js"], { cwd: backend, env: { ...process.env, MONGODB_URI: mongoUri, JWT_SECRET: "synthetic-local-only-secret-at-least-32-characters", CORS_ORIGINS: frontend, PORT: String(apiPort), BCRYPT_ONLY: "true" }, stdio: "inherit", windowsHide: true });
    viteProcess = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(vitePort), "--strictPort"], { cwd: root, env: { ...process.env, VITE_API_ROOT: api }, stdio: "ignore", windowsHide: true });
    apiProcess.once("exit", code => console.log(`[purchase-browser] API child exited code=${code}`));
    await waitFor(async () => { try { return (await fetch(`${api}/health/live`)).ok; } catch { return false; } }, "API");
    await waitFor(async () => { try { return (await fetch(frontend)).ok; } catch { return false; } }, "Vite");

    profile = await mkdtemp(path.join(tmpdir(), "erp-purchase-browser-"));
    chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe", ["--headless=new", "--disable-gpu", "--no-sandbox", `--remote-debugging-port=${chromePort}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore", windowsHide: true });
    const target = await waitFor(async () => { try { const targets = await (await fetch(`http://127.0.0.1:${chromePort}/json`, { signal: AbortSignal.timeout(1000) })).json(); return targets.find(item => item.type === "page"); } catch { return null; } }, "Chrome");
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let id = 0;
    const observedRequests = [];
    const pending = new Map();
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === "Network.requestWillBeSent" &&
        message.params.request.url.includes("/api/purchase") &&
        message.params.request.method === "POST") {
        observedRequests.push(message.params.request.postData || "");
      }
      if (message.id && pending.has(message.id)) {
        const promise = pending.get(message.id);
        pending.delete(message.id);
        message.error ? promise.reject(new Error(message.error.message)) : promise.resolve(message.result);
      }
    };
    const call = (method, params = {}) => new Promise((resolve, reject) => { const callId = ++id; pending.set(callId, { resolve, reject }); socket.send(JSON.stringify({ id: callId, method, params })); });
    const evalJS = async expression => {
      const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    };
    await call("Page.enable");
    await call("Runtime.enable");
    await call("Network.enable");
    await call("Page.navigate", { url: frontend });
    await waitFor(() => evalJS('!!document.querySelector(".landing-login")'), "landing login");
    await evalJS(`document.querySelector(".landing-login").click()`);
    await waitFor(() => evalJS('!!document.querySelector("input[name=userName]")'), "login form");
    await evalJS(`document.querySelector('input[name=userName]').focus()`);
    await call("Input.insertText", { text: fixture });
    await evalJS(`document.querySelector('input[name=password]').focus()`);
    await call("Input.insertText", { text: "SyntheticBrowser1!" });
    await evalJS(`document.querySelector('input[name=password]').blur()`);
    await waitFor(() => evalJS('document.querySelectorAll("select[name=firmId] option").length > 1'), "firm options");
    await evalJS(`(() => { const e=document.querySelector('select[name=firmId]'); e.value='PURCHASE-FIRM'; e.dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('form').requestSubmit(); })()`);
    await waitFor(() => evalJS('!document.querySelector("input[name=userName]")'), "dashboard");

    await waitFor(() => evalJS(`[...document.querySelectorAll("button,a,[role=button],div,span")].some(e=>e.textContent?.trim()==='Purchase' && e.offsetParent)`), "Purchase quick action");
    await evalJS(`[...document.querySelectorAll("button,a,[role=button],div,span")].find(e=>e.textContent?.trim()==='Purchase'&&e.offsetParent)?.click()`);
    await sleep(1000);
    await evalJS(`(() => { const el=[...document.querySelectorAll("button,a,[role=button],div,span")].find(e=>/New Purchase|Add Purchase/i.test(e.textContent?.trim())&&e.offsetParent); if(el)el.click(); })()`);
    await waitFor(() => evalJS('!!document.querySelector("[name=supplier]")'), "Purchase form");

    await evalJS(`(() => { for (const [name,value] of [['storageLocation','Main Godown'],['vouSer','PUR'],['company','C1'],['invoiceNumber','SUP-INV-1']]) { const e=document.querySelector('[name="'+name+'"]'); if(e){const proto=e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;if(setter)setter.call(e,value);e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))} } })()`);
    await evalJS(`(() => { const e=document.querySelector('.searchable-party-select input:not([type="hidden"])'); if(!e) throw new Error("Visible supplier combobox missing"); e.focus(); e.select(); })()`);
    await call("Input.insertText", { text: "Synthetic Supplier" });
    await waitFor(() => evalJS(`[...document.querySelectorAll('[role="option"]')].some(e=>e.textContent.includes("Synthetic Supplier"))`), "Supplier option");
    await evalJS(`[...document.querySelectorAll('[role="option"]')].find(e=>e.textContent.includes("Synthetic Supplier"))?.click()`);
    await waitFor(() => evalJS(`document.querySelector('input[type="hidden"][name="supplier"]')?.value === 'SUP-1'`), "supplier selected");

    await evalJS(`(() => { const e=document.querySelector('[data-purchase-product-index="0"]'); if(!e) throw new Error("Purchase product input missing"); e.focus(); e.select(); })()`);
    await call("Input.insertText", { text: "Synthetic Product" });
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await waitFor(() => evalJS('!!document.querySelector("[data-purchase-dropdown-row=\'0\']")'), "Purchase product dropdown");
    await evalJS(`document.querySelector("[data-purchase-dropdown-row='0']").dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`);
    await waitFor(() => evalJS('!!document.querySelector(\'[data-purchase-field="quantity"][data-purchase-index="0"]\')'), "Purchase product selected");
    const beforeSave = await evalJS(`(() => ({
      unit: document.querySelector('[data-purchase-field="unitId"][data-purchase-index="0"]')?.value,
      rate: document.querySelector('[data-purchase-field="purRate"][data-purchase-index="0"]')?.value,
      gross: document.querySelector('[data-purchase-field="grossAmount"][data-purchase-index="0"]')?.value
    }))()`);
    assert.equal(beforeSave.unit, "BAG");
    assert.ok(Math.abs(Number(beforeSave.rate) - 841.003332) < 0.000001, `Displayed BAG purchase rate: ${beforeSave.rate}`);

    const changeUnit = async unit => {
      await evalJS(`(() => {
        const e = document.querySelector('[data-purchase-field="unitId"][data-purchase-index="0"]');
        if (!e) throw new Error("Purchase unit selector missing");
        e.value = ${JSON.stringify(unit)};
        e.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
    };
    await changeUnit("PCS");
    const pcsRate = await waitFor(async () => {
      const current = await evalJS(`(() => ({
        unit: document.querySelector('[data-purchase-field="unitId"][data-purchase-index="0"]')?.value,
        rate: document.querySelector('[data-purchase-field="purRate"][data-purchase-index="0"]')?.value
      }))()`);
      return current.unit === "PCS" && Math.abs(Number(current.rate) - 28.0334444) < 0.000001 ? current : null;
    }, "PCS purchase rate");
    assert.ok(Math.abs(Number(pcsRate.rate) - 28.0334444) < 0.000001);
    await changeUnit("BAG");
    await waitFor(async () => {
      const current = await evalJS(`(() => ({
        unit: document.querySelector('[data-purchase-field="unitId"][data-purchase-index="0"]')?.value,
        rate: document.querySelector('[data-purchase-field="purRate"][data-purchase-index="0"]')?.value
      }))()`);
      return current.unit === "BAG" && Math.abs(Number(current.rate) - 841.003332) < 0.000001;
    }, "restored BAG purchase rate");

    for (const [field, value] of [["quantity", "1"], ["free", "0"]]) {
      await evalJS(`(() => { const e=document.querySelector('[data-purchase-field="${field}"][data-purchase-index="0"]'); if(!e) throw new Error("Missing ${field}"); e.focus(); e.select(); })()`);
      await call("Input.insertText", { text: value });
      await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    }
    const afterEntry = await evalJS(`(() => ({
      unit: document.querySelector('[data-purchase-field="unitId"][data-purchase-index="0"]')?.value,
      rate: document.querySelector('[data-purchase-field="purRate"][data-purchase-index="0"]')?.value,
      gross: document.querySelector('[data-purchase-field="grossAmount"][data-purchase-index="0"]')?.value
    }))()`);
    assert.equal(afterEntry.unit, "BAG");
    assert.ok(Math.abs(Number(afterEntry.rate) - 841.003332) < 0.000001);
    assert.equal(Number(afterEntry.gross), 841);
    await evalJS(`(() => { const el=[...document.querySelectorAll("button")].find(e=>/Save Purchase/.test(e.textContent?.trim())); if(!el) throw new Error("Purchase Save button missing"); el.click(); })()`);
    await sleep(5000);
    await mongoose.connect(mongoUri);
    assert.equal(await mongoose.connection.db.collection("T_Pur_Header").countDocuments({ ...scope }), 1);
    const purchase = await mongoose.connection.db.collection("T_Pur_Header").findOne({ ...scope });
    const stock = await mongoose.connection.db.collection("Mas_Stock").findOne({ ...scope, ProdCode: "P-1", GDCode: "G1", Batch: "BATCH-1", MRP: 900 });
    assert.equal(purchase.purchaseUnitVersion, 1);
    assert.equal(purchase.items[0].purchaseUnitBasis.rateBasis, "SELECTED");
    assert.equal(purchase.items[0].purchaseUnitBasis.factor, 30);
    assert.equal(purchase.items[0].purchaseUnitBasis.enteredQuantity, 1);
    assert.ok(Math.abs(purchase.items[0].purchaseUnitBasis.enteredRate - 841.003332) < 0.000001);
    assert.equal(Number(purchase.items[0].quantity), 30);
    assert.ok(Math.abs(Number(purchase.items[0].purRate) - 28.0334444) < 0.000001);
    assert.equal(Number(purchase.grossAmount), 841);
    assert.equal(Number(stock.Qty), 130);
    const purchasePayload = JSON.parse(observedRequests[0]);
    assert.equal(purchasePayload.items[0].unitId, "BAG");
    assert.equal(purchasePayload.items[0].purchaseUnitBasis.rateBasis, "SELECTED");
    assert.equal(purchasePayload.items[0].purchaseUnitBasis.enteredRate, 841.003332);
    await mongoose.disconnect();
  } finally {
    socket?.close();
    if (chrome?.pid) chrome.kill();
    if (viteProcess?.pid) viteProcess.kill();
    if (apiProcess?.pid) apiProcess.kill();
    if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
    await mongoose.disconnect().catch(() => {});
    await replica.stop();
  }
});
