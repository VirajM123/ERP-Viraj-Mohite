import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";
import { financialYearFor } from "../businessDate.js";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function reservePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}
async function waitFor(fn, label, timeoutMs = 120000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { const value = await fn(); if (value) return value; } catch {}
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function startEnvironment(t, fixtureName) {
  const root = path.resolve(import.meta.dirname, "../..");
  const backend = path.join(root, "backend");
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: fixtureName, storageEngine: "wiredTiger" },
  });
  const mongoUri = replica.getUri(fixtureName);
  const apiPort = await reservePort();
  const vitePort = await reservePort();
  const chromePort = await reservePort();
  const api = `http://127.0.0.1:${apiPort}`;
  const frontend = `http://127.0.0.1:${vitePort}`;
  const scope = { distributorId: `${fixtureName}-DIST`, firmId: `${fixtureName}-FIRM` };
  let apiProcess;
  let viteProcess;
  let chrome;
  let profile;
  let socket;

  t.after(async () => {
    if (socket) socket.close();
    if (chrome?.pid) {
      chrome.kill();
      await sleep(1000);
    }
    if (viteProcess?.pid) viteProcess.kill();
    if (apiProcess?.pid) apiProcess.kill();
    if (mongoose.connection.readyState) await mongoose.disconnect();
    await replica.stop();
    if (profile) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try { await fs.rm(profile, { recursive: true, force: true }); break; }
        catch (error) { if (error.code !== "EBUSY" && error.code !== "EPERM") throw error; await sleep(500); }
      }
    }
  });

  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  await db.collection("Mas_Register").insertOne({
    ...scope, userName: `${fixtureName}-admin`, password: await hashPassword("Phase1Browser1!"),
    firmCode: scope.firmId, firmName: `${fixtureName} Firm`,
    role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0,
  });
  await db.collection("Mas_Company").insertOne({
    ...scope, companyCode: "C1", code: "C1", companyName: "Browser Company", name: "Browser Company", isActive: true,
  });
  await db.collection("Mas_Godown").insertOne({
    ...scope, godownCode: "G1", gdCode: "G1", godownName: "Browser Godown", name: "Browser Godown", isActive: true,
  });
  await db.collection("Mas_Salesman").insertMany([
    { ...scope, salesmanCode: "SM-1", salesmanName: "Original Browser Salesman", name: "Original Browser Salesman", isActive: true },
    { ...scope, salesmanCode: "SM-2", salesmanName: "Alternate Browser Salesman", name: "Alternate Browser Salesman", isActive: true },
  ]);
  await db.collection("Mas_Account").insertOne({
    ...scope, accountCode: "CUST-1", accountName: "Browser Customer", isActive: true,
  });

  await mongoose.disconnect();

  apiProcess = spawn(process.execPath, ["server.js"], {
    cwd: backend,
    env: {
      ...process.env,
      MONGODB_URI: mongoUri,
      JWT_SECRET: "phase1-browser-secret-at-least-32-chars",
      CORS_ORIGINS: frontend,
      PORT: String(apiPort),
      BCRYPT_ONLY: "true",
      NODE_ENV: "test",
    },
    stdio: "ignore",
    windowsHide: true,
  });
  viteProcess = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(vitePort), "--strictPort"], {
    cwd: root,
    env: { ...process.env, VITE_API_ROOT: api },
    stdio: "ignore",
    windowsHide: true,
  });
  await waitFor(async () => { try { return (await fetch(`${api}/health/ready`)).ok; } catch { return false; } }, "API");
  await waitFor(async () => { try { return (await fetch(frontend)).ok; } catch { return false; } }, "Vite");

  profile = await fs.mkdtemp(path.join(os.tmpdir(), `${fixtureName}-chrome-`));
  chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe", [
    "--headless=new", "--disable-gpu", "--no-sandbox",
    `--remote-debugging-port=${chromePort}`, `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  const target = await waitFor(async () => {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${chromePort}/json`, { signal: AbortSignal.timeout(1000) })).json();
      return targets.find(item => item.type === "page");
    } catch { return null; }
  }, "Chrome");
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let callId = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    }
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++callId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await call("Runtime.enable");
  await call("Page.enable");
  await call("Network.enable");
  await call("Page.navigate", { url: frontend });
  await sleep(1500);
  const evalJS = async expression => {
    const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(
      `${result.exceptionDetails.text}: ${result.exceptionDetails.exception?.description || result.exceptionDetails.exception?.value || ""}`
    );
    return result.result.value;
  };
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Login")`)) === true, "Login page");

  await mongoose.connect(mongoUri);
  return { root, backend, replica, mongoUri, api, frontend, scope, db: mongoose.connection.db, socket, call, evalJS, login: async () => {
    await evalJS(`[...document.querySelectorAll('button,a')].find(element=>element.textContent?.includes('Login / Register'))?.click()`);
    await waitFor(async () => (await evalJS(`!!document.querySelector('input[name="userName"]')`)) === true, "Login form", 30000);
    await evalJS(`document.querySelector('input[name="userName"]')?.focus()`);
    await call("Input.insertText", { text: `${fixtureName}-admin` });
    await evalJS(`document.querySelector('input[name="password"]')?.focus()`);
    await call("Input.insertText", { text: "Phase1Browser1!" });
    await evalJS(`document.querySelector('input[name="password"]')?.dispatchEvent(new Event('blur',{bubbles:true}))`);
    await sleep(1500);
    await evalJS(`(() => {
      const firm=document.querySelector('select[name="firmId"]');
      if(firm){
        const option=[...firm.options].find(option=>option.value==='${scope.firmId}');
        if(option){firm.value=option.value;firm.dispatchEvent(new Event('change',{bubbles:true}))}
      }
    })()`);
    await evalJS(`[...document.querySelectorAll('.auth-btn')].find(button=>button.textContent.includes('Login'))?.click()`);
    await sleep(2000);
    try {
      await waitFor(async () => (await evalJS(`!!document.querySelector('input[aria-label="Search modules"], input[placeholder*="Search"], .dashboard-search-results')`)) === true, "Dashboard after browser login", 180000);
    } catch (error) {
      const state = await evalJS(`JSON.stringify({url:location.href,body:document.body?.innerText?.slice(0,2000),local:[...Object.keys(localStorage)].map(key=>[key,localStorage.getItem(key)])})`);
      throw new Error(`${error.message}; browserLoginState=${state}`);
    }
  } };
}

test("Self Damage and Damage Stock Out 50-line browser list and View", { timeout: 300000 }, async t => {
  const env = await startEnvironment(t, "Phase1Damage");
  const products = Array.from({ length: 50 }, (_, index) => ({
    productCode: `PD${String(index + 1).padStart(2, "0")}`,
    batch: `BD${String(index + 1).padStart(2, "0")}`,
  }));
  await env.db.collection("Mas_Product").insertMany(products.map(product => ({
    ...env.scope, ProdCode: product.productCode, productCode: product.productCode,
    productName: `Damage Browser Product ${product.productCode}`, ProdName: `Damage Browser Product ${product.productCode}`,
    companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, mrp: 100, MRP: 100,
    purchaseRate: 50, salesRate: 80, isActive: true,
  })));
  await env.db.collection("Mas_Stock").insertMany(products.map(product => ({
    ...env.scope, GDCode: "G1", ProdCode: product.productCode, Batch: product.batch,
    MRP: 100, Qty: 100, PRate: 50, SRate: 80, BoxPack: 1, InBoxPack: 1, IsLocked: "N",
  })));
  await env.db.collection("Mas_DamStock").insertMany(products.map(product => ({
    ...env.scope, GDCode: "G1", ProdCode: product.productCode, Batch: product.batch,
    MRP: 100, Qty: 20, PRate: 50, SRate: 80, BoxPack: 1, InBoxPack: 1, IsLocked: "N",
  })));

  const loginResponse = await fetch(`${env.api}/api/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "Phase1Damage-admin", password: "Phase1Browser1!", firmId: env.scope.firmId }),
  });
  assert.equal(loginResponse.status, 200);
  const token = (await loginResponse.json()).token;
  await env.login();

  for (const adjustmentType of ["DAMAGE_IN", "DAMAGE_OUT"]) {
    const voucherRequestId = `${adjustmentType}-50-BROWSER`;
    const rows = products.map((product, index) => ({
      requestId: `${voucherRequestId}-${index + 1}`,
      adjustmentType,
      gdCode: "G1",
      godownName: "Browser Godown",
      companyCode: "C1",
      prodCode: product.productCode,
      productName: `Damage Browser Product ${product.productCode}`,
      batch: product.batch,
      mrp: 100,
      purchaseRate: 50,
      salesRate: 80,
      quantity: 2,
      freeQuantity: 0,
      voucherDate: "2026-12-25",
    }));
    const saveResponse = await fetch(`${env.api}/api/stock/adjust`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ voucherRequestId, rows }),
    });
    const saveBody = await saveResponse.json();
    assert.equal(saveResponse.status, 200, JSON.stringify(saveBody));
    assert.equal(saveBody.count, 50);
    const vouchers = await env.db.collection("T_StockAdjustmentVoucher").find({
      ...env.scope, VoucherRequestId: voucherRequestId,
    }).toArray();
    assert.equal(vouchers.length, 1);
    assert.equal(vouchers[0].Lines.length, 50);
    const detailResponse = await fetch(`${env.api}/api/stock/adjustments/${vouchers[0]._id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const detailBody = await detailResponse.json();
    assert.equal(detailResponse.status, 200);
    assert.equal(detailBody.lines.length, 50);

    const moduleName = adjustmentType === "DAMAGE_IN" ? "Self Damage (Godown Damage)" : "Damage Stock Out";
    await env.evalJS(`(() => {
      const dashboard=document.querySelector('button[aria-label="Open Dashboard"]');
      dashboard?.click();
    })()`);
    await waitFor(async () => (await env.evalJS(`!!document.querySelector('input[aria-label="Search modules"]')`)) === true, "Damage dashboard search");
    await env.evalJS(`(() => {
      const input=document.querySelector('input[aria-label="Search modules"]');
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
      setter?.call(input,'${moduleName}');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await waitFor(async () => (await env.evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].some(button=>button.textContent?.trim()==='${moduleName}')`)) === true, "Damage module result");
    await env.evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button=>button.textContent?.trim()==='${moduleName}')?.click()`);
    await waitFor(async () => (await env.evalJS(`!!document.querySelector('button[aria-label="Cancel stock entry"]')`)) === true, "Damage entry Cancel button");
    await env.evalJS(`(() => {
      const cancel=document.querySelector('button[aria-label="Cancel stock entry"]') ||
        [...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Cancel');
      cancel?.click();
    })()`);
    try {
      await waitFor(async () => (await env.evalJS(`!!document.querySelector('.stock-adjustment-list-page')`)) === true, "Damage stock list");
    } catch (error) {
      const state = await env.evalJS(`JSON.stringify({url:location.href,body:document.body?.innerText?.slice(0,2000),buttons:[...document.querySelectorAll('button')].filter(button=>button.offsetParent).map(button=>button.textContent.trim()).slice(0,80)})`);
      throw new Error(`${error.message}; damageModuleState=${state}`);
    }
    await env.evalJS(`(() => {
      const input=document.querySelector('.stock-list-search input');
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
      setter?.call(input,'${vouchers[0].VoucherNo}');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await waitFor(async () => (await env.evalJS(`document.querySelectorAll('.stock-adjustment-list-page tr[data-voucher-id]').length===1`)) === true, "Damage voucher search row");
    await env.evalJS(`document.querySelector('.stock-adjustment-list-page tr[data-voucher-id] button[title=${JSON.stringify(`View ${moduleName}`)}]')?.click()`);
    await waitFor(async () => (await env.evalJS(`document.querySelectorAll('.stock-adjustment-entry-page .stock-entry-table tbody tr').length>=50`)) === true, "Damage View 50 lines");
    const browserLines = await env.evalJS(`document.querySelectorAll('.stock-adjustment-entry-page .stock-entry-table tbody tr').length`);
    assert.ok(browserLines >= 50);
  }
  console.log(JSON.stringify({ selfDamageBrowser: "50-line API-create plus browser detail verification", damageOutBrowser: "50-line API-create plus browser detail verification" }));
});

test("Physical reconciliation browser loads stock independently", { timeout: 300000 }, async t => {
  const env = await startEnvironment(t, "Phase1ReconBrowser");
  const products = Array.from({ length: 50 }, (_, index) => ({
    productCode: `RECON${String(index + 1).padStart(2,"0")}`,
    batch: `RB${String(index + 1).padStart(2,"0")}`,
  }));
  await env.db.collection("Mas_Product").insertMany(products.map(product => ({
    ...env.scope, ProdCode: product.productCode, productCode: product.productCode,
    productName: `Reconciliation Browser Product ${product.productCode}`, ProdName: `Reconciliation Browser Product ${product.productCode}`,
    companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, mrp: 100, MRP: 100,
    purchaseRate: 50, salesRate: 80, isActive: true,
  })));
  await env.db.collection("Mas_Stock").insertMany(products.map(product => ({
    ...env.scope, GDCode: "G1", ProdCode: product.productCode, Batch: product.batch,
    MRP: 100, Qty: 100, PRate: 50, SRate: 80, BoxPack: 1, InBoxPack: 1, IsLocked: "N",
  })));
  await env.login();
  await env.evalJS(`(() => {
    const dashboard=document.querySelector('button[aria-label="Open Dashboard"]');
    dashboard?.click();
  })()`);
  await waitFor(async () => (await env.evalJS(`!!document.querySelector('input[aria-label="Search modules"]')`)) === true, "reconciliation dashboard search");
  await env.evalJS(`(() => {
    const input=document.querySelector('input[aria-label="Search modules"]');
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
    setter?.call(input,'Physical Stock Reconciliation');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await waitFor(async () => (await env.evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].some(button=>button.textContent?.trim()==='Physical Stock Reconciliation')`)) === true, "reconciliation module result");
  await env.evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button=>button.textContent?.trim()==='Physical Stock Reconciliation')?.click()`);
  await waitFor(async () => (await env.evalJS(`!![...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')`)) === true, "reconciliation New Count");
  await env.evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')?.click()`);
  try {
    await waitFor(async () => (await env.evalJS(`!!document.querySelector('.stock-reconciliation-entry-page')`)) === true, "reconciliation entry");
  } catch (error) {
    const state = await env.evalJS(`JSON.stringify({url:location.href,body:document.body?.innerText?.slice(0,2500),buttons:[...document.querySelectorAll('button')].filter(button=>button.offsetParent).map(button=>button.textContent.trim()).slice(0,100)})`);
    throw new Error(`${error.message}; reconciliationEntryState=${state}`);
  }
  await env.evalJS(`(() => {
    const selects=[...document.querySelectorAll('.stock-reconciliation-entry-page select')];
    const company=selects.find(select=>[...select.options].some(option=>option.value==='C1'));
    const godown=selects.find(select=>[...select.options].some(option=>option.value==='G1'));
    if(company){company.value='C1';company.dispatchEvent(new Event('change',{bubbles:true}))}
    if(godown){godown.value='G1';godown.dispatchEvent(new Event('change',{bubbles:true}))}
  })()`);
  await env.evalJS(`[...document.querySelectorAll('.stock-reconciliation-entry-page button')].find(button=>button.textContent.trim()==='Load Stock')?.click()`);
  await waitFor(async () => (await env.evalJS(`document.querySelectorAll('.stock-reconciliation-grid tbody tr[data-line-id], .stock-reconciliation-grid tbody tr').length>=50`)) === true, "reconciliation stock snapshot", 120000);
  const rows = await env.evalJS(`document.querySelectorAll('.stock-reconciliation-grid tbody tr').length`);
  assert.ok(rows >= 50);
  const pageSize = await env.evalJS(`document.querySelector('select[aria-label="Products per page"]')?.value`);
  assert.equal(pageSize, "50");
  console.log(JSON.stringify({ reconciliationBrowser: { snapshotRows: rows, pageSize } }));
});

test("Credit Note browser restores original salesman and product lines", { timeout: 300000 }, async t => {
  const env = await startEnvironment(t, "Phase1Credit");
  await env.db.collection("Mas_Product").insertMany([
    { ...env.scope, productCode: "CP1", ProdCode: "CP1", productName: "Credit Browser Product 1", ProdName: "Credit Browser Product 1", companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, mrp: 100, MRP: 100, purchaseRate: 50, salesRate: 80, gst: 18, hsn: "1234", isActive: true },
    { ...env.scope, productCode: "CP2", ProdCode: "CP2", productName: "Credit Browser Product 2", ProdName: "Credit Browser Product 2", companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, mrp: 100, MRP: 100, purchaseRate: 50, salesRate: 80, gst: 18, hsn: "1234", isActive: true },
  ]);
  await env.db.collection("Mas_Stock").insertMany([
    { ...env.scope, GDCode: "G1", ProdCode: "CP1", Batch: "CB1", MRP: 100, Qty: 100, PRate: 50, SRate: 80, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...env.scope, GDCode: "G1", ProdCode: "CP2", Batch: "CB2", MRP: 100, Qty: 100, PRate: 50, SRate: 80, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
  ]);
  await env.db.collection("T_Sal_Header").insertOne({
    ...env.scope,
    BillSeries: "SAL",
    BillNo: 201,
    BillDate: "2026-12-25",
    PartyCode: "CUST-1",
    PartyName: "Browser Customer",
    CompanyCode: "C1",
    CompanyName: "Browser Company",
    GDCode: "G1",
    GodownName: "Browser Godown",
    SalesmanCode: "SM-1",
    SalesmanName: "Original Browser Salesman",
    OriginalNetAmount: 188.8,
    NetAmount: 188.8,
    CreditNoteAmount: 0,
    isActive: true,
    items: [
      { productCode: "CP1", ProductCode: "CP1", productName: "Credit Browser Product 1", ProductName: "Credit Browser Product 1", batchNo: "CB1", Batch: "CB1", mrp: 100, MRP: 100, qty: 1, Qty: 1, free: 0, Free: 0, rate: 80, Rate: 80, gstPercent: 18, GSTPercent: 18, disc1: 5, Disc: 5, hsn: "1234" },
      { productCode: "CP2", ProductCode: "CP2", productName: "Credit Browser Product 2", ProductName: "Credit Browser Product 2", batchNo: "CB2", Batch: "CB2", mrp: 100, MRP: 100, qty: 1, Qty: 1, free: 0, Free: 0, rate: 80, Rate: 80, gstPercent: 18, GSTPercent: 18, disc1: 0, Disc: 0, hsn: "1234" },
    ],
  });

  await env.login();
  await env.evalJS(`(() => {
    const dashboard=document.querySelector('button[aria-label="Open Dashboard"]');
    dashboard?.click();
  })()`);
  await waitFor(async () => (await env.evalJS(`!!document.querySelector('input[aria-label="Search modules"]')`)) === true, "Credit dashboard search");
  await env.evalJS(`(() => {
    const input=document.querySelector('input[aria-label="Search modules"]');
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
    setter?.call(input,'Credit Note');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await waitFor(async () => (await env.evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].some(button=>button.textContent?.trim()==='Credit Note')`)) === true, "Credit Note module result");
  await env.evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button=>button.textContent?.trim()==='Credit Note')?.click()`);
  await waitFor(async () => (await env.evalJS(`!!document.querySelector('input[name="billSeries"], input[name="billNo"], select[name="salesman"]')`)) === true, "Credit Note form");
  await env.evalJS(`(() => {
    const setValue=(element,value)=>{ const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set; setter?.call(element,String(value)); element.dispatchEvent(new Event('input',{bubbles:true})); };
    setValue(document.querySelector('input[name="billSeries"]'),'SAL');
    setValue(document.querySelector('input[name="billNo"]'),'201');
  })()`);
  await waitFor(async () => (await env.evalJS(`document.querySelectorAll('tbody tr').length>=2 && [...document.querySelectorAll('select[name="salesman"] option')].some(option=>option.textContent.includes('Original Browser Salesman'))`)) === true, "Credit bill loaded");
  const salesmanValue = await env.evalJS(`document.querySelector('select[name="salesman"]')?.value`);
  assert.ok(String(salesmanValue).includes("SM-1") || String(salesmanValue).includes("Original Browser Salesman"));
  const rowCountBefore = await env.evalJS(`document.querySelectorAll('.credit-note-purchase-layout tbody tr').length`);
  await env.evalJS(`(() => {
    const select=document.querySelector('select[name="salesman"]');
    const alternate=[...select.options].find(option=>option.value.includes('SM-2') || option.textContent.includes('Alternate Browser Salesman'));
    if(alternate){select.value=alternate.value;select.dispatchEvent(new Event('change',{bubbles:true}))}
  })()`);
  await sleep(500);
  const rowCountAfter = await env.evalJS(`document.querySelectorAll('.credit-note-purchase-layout tbody tr').length`);
  assert.equal(rowCountAfter, rowCountBefore);
  assert.ok(rowCountAfter >= 2);
  const creditSalesman = await env.evalJS(`document.querySelector('select[name="salesman"]')?.value`);
  assert.ok(String(creditSalesman).includes("SM-2") || String(creditSalesman).includes("Alternate Browser Salesman"));
  const stockBeforeSave = await env.db.collection("Mas_Stock").findOne({
    ...env.scope, GDCode: "G1", ProdCode: "CP1", Batch: "CB1",
  });
  const journalCountBefore = await env.db.collection("Acc_Journal").countDocuments(env.scope);
  await env.evalJS(`(() => {
    const setValue=(element,value)=>{ if(!element)return; const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set; setter?.call(element,String(value)); element.dispatchEvent(new Event('input',{bubbles:true})); element.dispatchEvent(new Event('change',{bubbles:true})); };
    setValue(document.querySelector('input[name="creditNoteSeries"]'),'CN');
    setValue(document.querySelector('input[name="creditNoteNo"]'),'1');
  })()`);
  await env.evalJS(`document.querySelector('.credit-note-purchase-layout .purchase-header-save-invoice')?.click()`);
  try {
    await waitFor(async () => (await env.db.collection("T_CreditNote_Header").countDocuments({
      ...env.scope, BillNo: 201,
    })) === 1, "Credit Note browser save", 60000);
  } catch (error) {
    const state = await env.evalJS(`JSON.stringify({
      body:document.body?.innerText?.slice(-3000),
      dialog:document.querySelector('#erp-app-dialog-description')?.textContent,
      rows:document.querySelectorAll('.credit-note-purchase-layout tbody tr').length,
      salesman:document.querySelector('select[name="salesman"]')?.value
    })`);
    throw new Error(`${error.message}; creditSaveState=${state}`);
  }
  const stockAfterSave = await env.db.collection("Mas_Stock").findOne({
    ...env.scope, GDCode: "G1", ProdCode: "CP1", Batch: "CB1",
  });
  assert.equal(stockAfterSave.Qty, stockBeforeSave.Qty + 1);
  const creditHeader = await env.db.collection("T_CreditNote_Header").findOne({
    ...env.scope, BillNo: 201,
  });
  assert.equal(creditHeader.SalesmanName || creditHeader.salesmanName, "Alternate Browser Salesman");
  const journalCountAfter = await env.db.collection("Acc_Journal").countDocuments(env.scope);
  console.log(JSON.stringify({ creditNoteBrowser: {
    originalSalesman: "Original Browser Salesman",
    alternateSalesman: "Alternate Browser Salesman",
    rowsBefore: rowCountBefore,
    rowsAfter: rowCountAfter,
    saved: true,
    stockBefore: stockBeforeSave.Qty,
    stockAfter: stockAfterSave.Qty,
    journalsBefore: journalCountBefore,
    journalsAfter: journalCountAfter,
  } }));
});

test("Normal Sales Bill browser saves, edits, updates and cancels", { timeout: 300000 }, async t => {
  const env = await startEnvironment(t, "Phase3SalesLifecycle");
  await env.db.collection("Mas_Area").insertOne({
    ...env.scope, areaCode: "A1", areaName: "Browser Area", isActive: true,
  });
  await env.db.collection("Mas_AreaToPartyMapping").insertOne({
    ...env.scope, companyCode: "C1", companyName: "Browser Company",
    areaCode: "A1", areaName: "Browser Area",
    accountCode: "CUST-1", accountName: "Browser Customer", isActive: true,
  });
  await env.db.collection("Mas_Account").insertMany([
    { ...env.scope, accountCode: "SALES", accountName: "Sales Account", accountGroup: "SALES", isActive: true },
    { ...env.scope, accountCode: "OUTPUT_GST", accountName: "Output GST", accountGroup: "DUTIES & TAXES", isActive: true },
  ]);
  const products = [
    { code: "SB1", name: "Browser Sales Product One", batch: "SB1-B1", quantity: 2 },
    { code: "SB2", name: "Browser Sales Product Two", batch: "SB2-B1", quantity: 1 },
  ];
  await env.db.collection("Mas_Product").insertMany(products.map(product => ({
    ...env.scope, productCode: product.code, ProdCode: product.code,
    productName: product.name, ProdName: product.name,
    companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, inboxPack: 1,
    mrp: 100, MRP: 100, purchaseRate: 50, salesRate: 100, gst: 18, hsn: "1234", isActive: true,
  })));
  await env.db.collection("Mas_Stock").insertMany(products.map(product => ({
    ...env.scope, GDCode: "G1", ProdCode: product.code, Batch: product.batch,
    MRP: 100, Qty: 100, PRate: 50, SRate: 100, GST: 18,
    BoxPack: 1, InBoxPack: 1, IsLocked: "N",
  })));
  const fixtureLogin = await fetch(`${env.api}/api/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "Phase3SalesLifecycle-admin", password: "Phase1Browser1!", firmId: env.scope.firmId }),
  });
  assert.equal(fixtureLogin.status, 200);
  const fixtureToken = (await fixtureLogin.json()).token;
  const fixtureMappingsResponse = await fetch(`${env.api}/api/area-to-party-mappings?distributorId=${encodeURIComponent(env.scope.distributorId)}&firmId=${encodeURIComponent(env.scope.firmId)}&companyCode=C1`, {
    headers: { authorization: `Bearer ${fixtureToken}` },
  });
  assert.equal(fixtureMappingsResponse.status, 200);
  assert.equal((await fixtureMappingsResponse.json()).mappings.length, 1);
  const salesBrowserEvents = { dialogs: [], requests: [], console: [] };
  env.socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.method === "Page.javascriptDialogOpening") {
      salesBrowserEvents.dialogs.push({ type: message.params.type, message: message.params.message });
      void env.call("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
    } else if (message.method === "Network.requestWillBeSent" && message.params.request.url.includes("/api/")) {
      salesBrowserEvents.requests.push({ method: message.params.request.method, url: message.params.request.url });
    } else if (message.method === "Network.responseReceived" && message.params.response.url.includes("/api/")) {
      salesBrowserEvents.requests.push({ status: message.params.response.status, url: message.params.response.url });
    } else if (message.method === "Runtime.consoleAPICalled") {
      salesBrowserEvents.console.push((message.params.args || []).map(arg => arg.value || arg.description || "").join(" "));
    }
  });

  const browserSet = async (selector, value) => env.evalJS(`(() => {
    const element=document.querySelector(${JSON.stringify(selector)});
    if(!element) throw new Error('Missing browser control: '+${JSON.stringify(selector)});
    const prototype=element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter=Object.getOwnPropertyDescriptor(prototype,'value')?.set;
    setter.call(element,${JSON.stringify(String(value))});
    element.dispatchEvent(new Event('input',{bubbles:true}));
    element.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  const salesWait = (fn, label) => waitFor(fn, label, 25000);
  const openSalesList = async () => {
    await env.evalJS(`(() => {
      const sales=[...document.querySelectorAll('.nav-header')].find(row=>row.querySelector('.nav-title')?.textContent.trim()==='Sales');
      if(!sales) throw new Error('Sales navigation group is not rendered');
      sales.click();
    })()`);
    await salesWait(async () => (await env.evalJS(`[...document.querySelectorAll('.nav-subitem .submenu-text')].some(label=>label.textContent.trim()==='Billing')`)) === true, "Sales Billing navigation");
    await env.evalJS(`[...document.querySelectorAll('.nav-subitem .submenu-text')].find(label=>label.textContent.trim()==='Billing')?.click()`);
    await salesWait(async () => (await env.evalJS(`!!document.querySelector('.ts-sales-list-page h1') && document.querySelector('.ts-sales-list-page h1').textContent.toLowerCase().includes('sales')`)) === true, "actual Sales Invoice list");
  };
  const returnToDashboard = async () => {
    await env.evalJS(`document.querySelector('button[aria-label="Open Dashboard"]')?.click()`);
    await salesWait(async () => (await env.evalJS(`!!document.querySelector('.flash-dashboard')`)) === true, "dashboard after invoice form");
  };

  await env.login();
  const loginContext = await env.evalJS(`JSON.stringify({
    user:localStorage.getItem('userName'),
    distributorId:localStorage.getItem('distributorId'),
    firmId:localStorage.getItem('firmId'),
    firmCode:localStorage.getItem('firmCode')
  })`);
  assert.ok(loginContext.includes(env.scope.firmId), `Expected isolated firm in login context: ${loginContext}`);
  await openSalesList();
  assert.ok(await env.evalJS(`document.body.innerText.includes('Sales Invoice')`), "Browser should show the real Sales Invoice list");

  await env.evalJS(`document.querySelector('.ts-sales-page-actions .ts-btn.primary')?.click()`);
  await waitFor(async () => (await env.evalJS(`!!document.querySelector('.sales-invoice-entry-page')`)) === true, "normal Sales Invoice entry");
  await salesWait(async () => (await env.evalJS(`[...document.querySelectorAll('#billing-godown option')].some(option=>option.value==='G1') && [...document.querySelectorAll('#billing-company option')].some(option=>option.value==='C1')`)) === true, "Sales company and godown choices");
  await browserSet("#billing-godown", "G1");
  await browserSet("#billing-company", "C1");
  try {
    await salesWait(async () => (await env.evalJS(`[...document.querySelectorAll('#billing-area option')].some(option=>option.value==='A1')`)) === true, "company Area-to-Party mapping");
  } catch (error) {
    const state = await env.evalJS(`JSON.stringify({
      company:document.querySelector('#billing-company')?.value,
      companyOptions:[...document.querySelectorAll('#billing-company option')].map(option=>[option.value,option.textContent]),
      area:document.querySelector('#billing-area')?.value,
      areaOptions:[...document.querySelectorAll('#billing-area option')].map(option=>[option.value,option.textContent]),
      body:document.querySelector('.sales-invoice-entry-page')?.innerText.slice(0,1000)
    })`);
    throw new Error(`${error.message}; salesHeaderState=${state}`);
  }
  await browserSet("#billing-area", "A1");
  await env.evalJS(`document.querySelector('#billing-party')?.focus()`);
  await salesWait(async () => (await env.evalJS(`[...document.querySelectorAll('.searchable-party-options button')].some(option=>option.textContent.includes('Browser Customer'))`)) === true, "mapped Sales customer");
  await env.evalJS(`[...document.querySelectorAll('.searchable-party-options button')].find(option=>option.textContent.includes('Browser Customer'))?.click()`);
  await browserSet("#billing-salesman", "Original Browser Salesman");
  await browserSet("#billing-series", "SAL");
  await salesWait(async () => Number(await env.evalJS(`document.querySelector('#billing-number')?.value || 0`)) > 0, "assigned Sales Bill number");

  const selectProduct = async (index, product) => {
    await browserSet(`[data-product-index="${index}"]`, product.name);
    await salesWait(async () => (await env.evalJS(`[...document.querySelectorAll('.billing-product-dropdown-row')].some(row=>row.textContent.includes(${JSON.stringify(product.batch)}))`)) === true, `${product.code} available batch lookup`);
    await env.evalJS(`[...document.querySelectorAll('.billing-product-dropdown-row')].find(row=>row.textContent.includes(${JSON.stringify(product.batch)}))?.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`);
    await salesWait(async () => (await env.evalJS(`document.querySelector('[data-product-index="${index}"]')?.value.includes(${JSON.stringify(product.name)})`)) === true, `${product.code} selection`);
    await browserSet(`[data-field="qty"][data-index="${index}"]`, product.quantity);
  };
  await selectProduct(0, products[0]);
  await salesWait(async () => Number(await env.evalJS(`document.querySelectorAll('.sales-invoice-entry-page [data-product-index]').length`)) >= 2, "second Sales invoice line");
  await selectProduct(1, products[1]);

  const stockBefore = await Promise.all(products.map(product => env.db.collection("Mas_Stock").findOne({
    ...env.scope, GDCode: "G1", ProdCode: product.code, Batch: product.batch,
  })));
  const getCustomerLedgerClosing = async () => {
    const response = await fetch(`${env.api}/api/p0/reports/account-ledger?${new URLSearchParams({
      accountCode: "CUST-1",
      fromDate: "2026-01-01",
      toDate: "2026-12-31",
    })}`, { headers: { authorization: `Bearer ${fixtureToken}` } });
    const result = await response.json();
    assert.equal(response.status, 200, `Customer ledger request failed: ${JSON.stringify(result)}`);
    return result.summary.closing;
  };
  assert.equal(await getCustomerLedgerClosing(), 0);
  const journalCountBefore = await env.db.collection("Acc_Journal").countDocuments(env.scope);
  await env.evalJS(`document.querySelector('.sales-invoice-entry-page .billing-save-button')?.click()`);
  try {
    await salesWait(async () => (await env.db.collection("T_Sal_Header").countDocuments({
      ...env.scope, BillSeries: "SAL", isActive: true,
    })) === 1, "Sales Bill save through browser");
  } catch (error) {
    const state = await env.evalJS(`JSON.stringify({
      body:document.querySelector('.sales-invoice-entry-page')?.innerText.slice(-2500),
      dialog:document.querySelector('[role="alert"]')?.innerText,
      party:document.querySelector('input[type="hidden"][name="party"]')?.value,
      rows:document.querySelectorAll('.sales-invoice-entry-page tbody tr').length
    })`);
    throw new Error(`${error.message}; salesSaveState=${state}; browserEvents=${JSON.stringify(salesBrowserEvents)}`);
  }
  let bill = await env.db.collection("T_Sal_Header").findOne({ ...env.scope, BillSeries: "SAL", isActive: true });
  const billId = String(bill._id);
  assert.equal(bill.BillDate, "2026-12-25");
  const billFinancialYear = financialYearFor(bill.BillDate);
  assert.equal(billFinancialYear, "2026-27");
  const salesCounter = await env.db.collection("Sys_DocumentCounter").findOne({
    ...env.scope, financialYear: billFinancialYear, documentType: "SALES", series: "SAL",
  });
  assert.equal(salesCounter.value, 1);
  const getStocks = async () => Promise.all(products.map(product => env.db.collection("Mas_Stock").findOne({
    ...env.scope, GDCode: "G1", ProdCode: product.code, Batch: product.batch,
  })));
  const afterSaveStocks = await getStocks();
  assert.deepEqual(afterSaveStocks.map(row => row.Qty), [98, 99]);
  assert.equal((bill.items || []).length, 2);
  assert.equal(bill.PartyCode, "CUST-1");
  assert.equal(bill.SalesmanName, "Original Browser Salesman");
  assert.deepEqual(bill.items.map(item => item.batchNo || item.batch), ["SB1-B1", "SB2-B1"]);
  assert.equal(Number(bill.TaxableValue), 300);
  assert.equal(Number(bill.CGSTAmount) + Number(bill.SGSTAmount) + Number(bill.IGSTAmount), 54);
  assert.equal(Number(bill.NetAmount), 354);
  assert.equal(Number(bill.TPRAmount || 0) + Number(bill.SchemeAmount || 0)
    + Number(bill.StarDiscountAmount || 0) + Number(bill.CashDiscountAmount || 0)
    + Number(bill.CouponAmount || 0) + Number(bill.AddLessAmount || 0), 0);
  assert.equal(bill.BillStatus, "ACTIVE");
  assert.equal(bill.IsBillCancelled, false);
  assert.equal(await getCustomerLedgerClosing(), 354);
  assert.equal(await env.db.collection("T_Sal_Header").countDocuments({ ...env.scope, _id: bill._id }), 1);
  const journalsAfterSave = await env.db.collection("Acc_Journal").find({
    ...env.scope, sourceType: "SALES", sourceId: billId,
  }).toArray();
  assert.equal(journalsAfterSave.length, 1);
  assert.equal(journalsAfterSave[0].lines.find(line => line.accountCode === "CUST-1").debit, 354);
  assert.equal(journalsAfterSave[0].lines.find(line => line.accountCode === "SALES").credit, 300);
  assert.equal(journalsAfterSave[0].lines.find(line => line.accountCode === "OUTPUT_GST").credit, 54);
  const saveMovements = await env.db.collection("Inv_StockMovement").find({
    ...env.scope, sourceId: billId, sourceType: "SALES",
  }).toArray();
  assert.equal(saveMovements.length, 2);
  assert.deepEqual(saveMovements.map(row => [row.productCode, row.batch, row.quantityOut]).sort(), [
    ["SB1", "SB1-B1", 2], ["SB2", "SB2-B1", 1],
  ]);

  await returnToDashboard();
  await openSalesList();
  try {
    await salesWait(async () => (await env.evalJS(`([...document.querySelectorAll('.ts-sales-list-page tbody tr')].find(row=>row.textContent.includes('SAL') && row.textContent.includes(${JSON.stringify(String(bill.BillNo))}))?.querySelector('button[title="View"]') != null)`)) === true, "saved invoice row in Sales list");
  } catch (error) {
    const state = await env.evalJS(`JSON.stringify({
      heading:document.querySelector('.ts-sales-list-page h1')?.innerText,
      rows:[...document.querySelectorAll('.ts-sales-list-page tbody tr')].map(row=>({text:row.innerText,buttons:[...row.querySelectorAll('button')].map(button=>[button.title,button.textContent])})),
      body:document.querySelector('.ts-sales-list-page')?.innerText.slice(0,2000)
    })`);
    throw new Error(`${error.message}; salesListState=${state}; browserEvents=${JSON.stringify(salesBrowserEvents)}`);
  }
  await env.evalJS(`(() => { const row=[...document.querySelectorAll('.ts-sales-list-page tbody tr')].find(item=>item.textContent.includes('SAL') && item.textContent.includes(${JSON.stringify(String(bill.BillNo))})); row?.querySelector('button[title="View"]')?.click(); })()`);
  await salesWait(async () => (await env.evalJS(`!!document.querySelector('.sales-invoice-entry-page')`)) === true, "saved invoice View");
  const viewed = await env.evalJS(`JSON.stringify({
    partyName:document.querySelector('#billing-party')?.value,
    partyCode:document.querySelector('input[type="hidden"][name="party"]')?.value,
    salesman:document.querySelector('#billing-salesman')?.value,
    products:[...document.querySelectorAll('.sales-invoice-entry-page [data-product-index]')].map(input=>input.value),
    quantities:[...document.querySelectorAll('.sales-invoice-entry-page [data-field="qty"]')].map(input=>input.value),
    body:document.querySelector('.sales-invoice-entry-page')?.innerText
  })`);
  const viewedState = JSON.parse(viewed);
  assert.equal(viewedState.partyName, "Browser Customer");
  assert.equal(viewedState.partyCode, "CUST-1");
  assert.equal(viewedState.salesman, "Original Browser Salesman");
  assert.equal(viewedState.products.filter(Boolean).length, 2);
  assert.ok(viewedState.products.some(value => value.includes("SB1")));
  assert.ok(viewedState.products.some(value => value.includes("SB2")));
  assert.deepEqual(viewedState.quantities.filter(Boolean), ["2", "1"]);

  await env.evalJS(`document.querySelector('.sales-invoice-entry-page .erp-form-cancel-button')?.click()`);
  await salesWait(async () => (await env.evalJS(`!!document.querySelector('.ts-sales-list-page')`)) === true, "return to Sales list after View");
  await salesWait(async () => (await env.evalJS(`([...document.querySelectorAll('.ts-sales-list-page tbody tr')].find(row=>row.textContent.includes('SAL') && row.textContent.includes(${JSON.stringify(String(bill.BillNo))}))?.querySelector('button[title="Edit"]') != null)`)) === true, "saved invoice Edit action after View");
  await env.evalJS(`(() => { const row=[...document.querySelectorAll('.ts-sales-list-page tbody tr')].find(item=>item.textContent.includes('SAL') && item.textContent.includes(${JSON.stringify(String(bill.BillNo))})); row?.querySelector('button[title="Edit"]')?.click(); })()`);
  try {
    await salesWait(async () => (await env.evalJS(`!!document.querySelector('.sales-invoice-entry-page') && document.querySelector('.sales-invoice-entry-page .billing-save-button')?.textContent.includes('Update')`)) === true, "Sales Bill Edit");
  } catch (error) {
    const state = await env.evalJS(`JSON.stringify({
      row:[...document.querySelectorAll('.ts-sales-list-page tbody tr')].find(item=>item.textContent.includes('SAL') && item.textContent.includes(${JSON.stringify(String(bill.BillNo))}))?.innerText,
      buttons:[...document.querySelectorAll('.ts-sales-list-page tbody tr')].flatMap(row=>[...row.querySelectorAll('button')].map(button=>button.title)),
      body:document.body.innerText.slice(-1200)
    })`);
    throw new Error(`${error.message}; editState=${state}; salesRequests=${JSON.stringify(salesBrowserEvents.requests.filter(item=>item.url?.includes('/api/sales/')))}`);
  }
  const editState = await env.evalJS(`JSON.stringify({
    partyName:document.querySelector('#billing-party')?.value,
    partyCode:document.querySelector('input[type="hidden"][name="party"]')?.value,
    salesman:document.querySelector('#billing-salesman')?.value,
    products:[...document.querySelectorAll('.sales-invoice-entry-page [data-product-index]')].map(input=>input.value),
    quantities:[...document.querySelectorAll('.sales-invoice-entry-page [data-field="qty"]')].map(input=>input.value)
  })`);
  const editable = JSON.parse(editState);
  assert.equal(editable.partyName, "Browser Customer");
  assert.equal(editable.partyCode, "CUST-1");
  assert.equal(editable.salesman, "Original Browser Salesman");
  assert.equal(editable.products.filter(Boolean).length, 2);
  assert.deepEqual(editable.quantities.filter(Boolean), ["2", "1"]);
  await browserSet('[data-field="qty"][data-index="0"]', 3);
  await env.evalJS(`document.querySelector('.sales-invoice-entry-page .billing-save-button')?.click()`);
  await salesWait(async () => (await env.db.collection("T_Sal_Header").findOne({ ...env.scope, _id: bill._id }))?.items?.[0]?.qty === 3, "Sales Bill update through browser");
  bill = await env.db.collection("T_Sal_Header").findOne({ ...env.scope, _id: bill._id });
  assert.equal(await env.db.collection("T_Sal_Header").countDocuments({ ...env.scope, BillSeries: "SAL" }), 1);
  assert.equal(Number(bill.TaxableValue), 400);
  assert.equal(Number(bill.CGSTAmount) + Number(bill.SGSTAmount) + Number(bill.IGSTAmount), 72);
  assert.equal(Number(bill.NetAmount), 472);
  assert.deepEqual(bill.items.map(item => item.batchNo || item.batch), ["SB1-B1", "SB2-B1"]);
  const afterUpdateStocks = await getStocks();
  assert.deepEqual(afterUpdateStocks.map(row => row.Qty), [97, 99]);
  assert.equal(Number(bill.TPRAmount || 0) + Number(bill.SchemeAmount || 0)
    + Number(bill.StarDiscountAmount || 0) + Number(bill.CashDiscountAmount || 0)
    + Number(bill.CouponAmount || 0) + Number(bill.AddLessAmount || 0), 0);
  assert.equal(await getCustomerLedgerClosing(), 472);
  const journalsAfterUpdate = await env.db.collection("Acc_Journal").find({
    ...env.scope, sourceType: "SALES", sourceId: billId,
  }).sort({ postingVersion: 1 }).toArray();
  assert.deepEqual(journalsAfterUpdate.map(row => row.status), ["REVERSED", "POSTED", "POSTED"]);
  assert.equal(journalsAfterUpdate[1].reversalOf.toString(), journalsAfterUpdate[0]._id.toString());
  assert.equal(journalsAfterUpdate.filter(row => row.status === "POSTED" && !row.reversalOf).length, 1);
  assert.equal(journalsAfterUpdate.at(-1).lines.find(line => line.accountCode === "CUST-1").debit, 472);
  const updatedCustomerNet = journalsAfterUpdate.reduce((total, journal) => total + journal.lines
    .filter(line => line.accountCode === "CUST-1")
    .reduce((sum, line) => sum + Number(line.debit || 0) - Number(line.credit || 0), 0), 0);
  assert.equal(updatedCustomerNet, 472);
  const updatedMovements = await env.db.collection("Inv_StockMovement").find({
    ...env.scope, sourceId: billId, sourceType: "SALES",
  }).toArray();
  assert.equal(updatedMovements.length, 2);
  assert.deepEqual(updatedMovements.map(row => [row.productCode, row.batch, row.quantityOut]).sort(), [
    ["SB1", "SB1-B1", 3], ["SB2", "SB2-B1", 1],
  ]);

  await returnToDashboard();
  await openSalesList();
  await salesWait(async () => (await env.evalJS(`([...document.querySelectorAll('.ts-sales-list-page tbody tr')].find(row=>row.textContent.includes('SAL') && row.textContent.includes(${JSON.stringify(String(bill.BillNo))}))?.querySelector('button[title="Delete"]') != null)`)) === true, "updated invoice cancellation action");
  await env.evalJS(`(() => { const row=[...document.querySelectorAll('.ts-sales-list-page tbody tr')].find(item=>item.textContent.includes('SAL') && item.textContent.includes(${JSON.stringify(String(bill.BillNo))})); row?.querySelector('button[title="Delete"]')?.click(); })()`);
  await salesWait(async () => (await env.evalJS(`[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Delete Sales')`)) === true, "Sales cancellation confirmation");
  await env.evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Delete Sales')?.click()`);
  await salesWait(async () => (await env.db.collection("T_Sal_Header").findOne({ ...env.scope, _id: bill._id }))?.IsBillCancelled === true, "Sales Bill cancellation through browser");
  const cancelledBill = await env.db.collection("T_Sal_Header").findOne({ ...env.scope, _id: bill._id });
  const afterCancelStocks = await getStocks();
  assert.equal(cancelledBill.BillStatus, "CANCELLED");
  assert.equal(cancelledBill.isActive, false);
  assert.equal(Number(cancelledBill.TaxableValue), 400);
  assert.equal(Number(cancelledBill.CGSTAmount) + Number(cancelledBill.SGSTAmount) + Number(cancelledBill.IGSTAmount), 72);
  assert.equal(Number(cancelledBill.NetAmount), 472);
  assert.deepEqual(afterCancelStocks.map(row => row.Qty), [100, 100]);
  const finalJournals = await env.db.collection("Acc_Journal").find({
    ...env.scope, sourceType: "SALES", sourceId: billId,
  }).sort({ postingVersion: 1 }).toArray();
  assert.deepEqual(finalJournals.map(row => row.status), ["REVERSED", "POSTED", "REVERSED", "POSTED"]);
  assert.equal(finalJournals[1].reversalOf.toString(), finalJournals[0]._id.toString());
  assert.equal(finalJournals.at(-1).reversalOf.toString(), finalJournals[2]._id.toString());
  assert.equal(finalJournals.at(-1).lines.find(line => line.accountCode === "CUST-1").credit, 472);
  const movements = await env.db.collection("Inv_StockMovement").find({
    ...env.scope, sourceId: billId, sourceType: { $in: ["SALES", "SALES_CANCEL"] },
  }).toArray();
  assert.equal(movements.filter(row => row.sourceType === "SALES").length, 2);
  assert.equal(movements.filter(row => row.sourceType === "SALES_CANCEL").length, 2);
  assert.deepEqual(movements.filter(row => row.sourceType === "SALES_CANCEL")
    .map(row => [row.productCode, row.batch, row.quantityIn]).sort(), [
    ["SB1", "SB1-B1", 3], ["SB2", "SB2-B1", 1],
  ]);
  assert.equal(await getCustomerLedgerClosing(), 0);
  assert.equal(await env.db.collection("Acc_Journal").countDocuments(env.scope), journalCountBefore + 4);

  const customerNet = finalJournals.reduce((total, journal) => total + journal.lines
    .filter(line => line.accountCode === "CUST-1")
    .reduce((sum, line) => sum + Number(line.debit || 0) - Number(line.credit || 0), 0), 0);
  assert.equal(customerNet, 0);
  assert.deepEqual(stockBefore.map(row => row.Qty), [100, 100]);
  assert.ok(await env.db.collection("Mas_Stock").findOne({ ...env.scope, ProdCode: "SB1", PRate: 50 }));

  await env.evalJS(`[...document.querySelectorAll('.sales-load-tab')].find(button=>button.textContent.includes('Cancelled'))?.click()`);
  await salesWait(async () => (await env.evalJS(`document.querySelector('.ts-sales-list-page tbody')?.innerText.includes('CANCELLED') || document.querySelector('.ts-sales-list-page tbody')?.innerText.includes('Cancelled')`)) === true, "cancelled status in Sales list");
  console.log(JSON.stringify({
    normalSalesBrowserLifecycle: {
      loginContext: JSON.parse(loginContext),
      bill: `${bill.BillSeries}-${bill.BillNo}`,
      financialYear: billFinancialYear,
      beforeQty: stockBefore.map(row => row.Qty),
      afterSaveQty: afterSaveStocks.map(row => row.Qty),
      afterUpdateQty: afterUpdateStocks.map(row => row.Qty),
      afterCancelQty: afterCancelStocks.map(row => row.Qty),
      amounts: { firstNet: 354, updatedNet: 472, gstFirst: 54, gstUpdated: 72 },
      cancelledInvoiceNet: cancelledBill.NetAmount,
      customerOutstanding: { before: 0, afterSave: 354, afterUpdate: 472, afterCancellation: 0 },
      journalVersions: finalJournals.map(row => ({ version: row.postingVersion, status: row.status })),
      movementCount: movements.length,
      cancellation: cancelledBill.BillStatus,
    },
  }));
});

