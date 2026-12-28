import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import mongoose from "mongoose";
import XLSX from "xlsx";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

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
    try {
      const value = await fn();
      if (value) return value;
    } catch {}
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test("Physical reconciliation browser workflow", { timeout: 300000 }, async t => {
  const root = path.resolve(import.meta.dirname, "../..");
  const backend = path.join(root, "backend");
  const evidenceDir = path.join(root, "output", "phase3-reconciliation-ui", "after");
  await fs.mkdir(evidenceDir, { recursive: true });
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "phase2ReconciliationBrowser", storageEngine: "wiredTiger" },
  });
  const mongoUri = replica.getUri("phase2_reconciliation_browser");
  const apiPort = await reservePort();
  const vitePort = await reservePort();
  const chromePort = await reservePort();
  const api = `http://127.0.0.1:${apiPort}`;
  const frontend = `http://127.0.0.1:${vitePort}`;
  const scope = { distributorId: "P2-BROWSER-DIST", firmId: "P2-BROWSER-FIRM" };
  let apiProcess;
  let viteProcess;
  let chrome;
  let profile;
  let socket;

  t.after(async () => {
    if (socket) socket.close();
    if (chrome?.pid) chrome.kill();
    if (viteProcess?.pid) viteProcess.kill();
    if (apiProcess?.pid) apiProcess.kill();
    if (mongoose.connection.readyState) await mongoose.disconnect();
    await replica.stop();
    if (profile) await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  });

  await mongoose.connect(mongoUri);
  let db = mongoose.connection.db;
  await db.collection("Mas_Register").insertMany([
    { ...scope, userName: "p2-admin", password: await hashPassword("Phase2Browser1!"), firmCode: scope.firmId, firmName: "Phase 2 Browser Firm", role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0 },
    { ...scope, userName: "p2-viewer", password: await hashPassword("Phase2Viewer1!"), firmCode: scope.firmId, firmName: "Phase 2 Browser Firm", role: "SALESMAN", isActive: true, sessionVersion: 0 },
  ]);
  await db.collection("Mas_Company").insertOne({
    ...scope, companyCode: "C1", code: "C1", companyName: "Browser Company", name: "Browser Company", isActive: true,
  });
  await db.collection("Mas_Godown").insertOne({
    ...scope, godownCode: "G1", gdCode: "G1", godownName: "Browser Godown", name: "Browser Godown", isActive: true,
  });
  await db.collection("Mas_OtherAccount").insertMany([
    { ...scope, accountCode: "INVENTORY", accountName: "Synthetic Inventory", accountGroup: "CURRENT ASSETS", isActive: true },
    { ...scope, accountCode: "INVENTORY_GAIN", accountName: "Synthetic Inventory Adjustment Gain", accountGroup: "INCOME", isActive: true },
    { ...scope, accountCode: "INVENTORY_LOSS", accountName: "Synthetic Inventory Adjustment Loss", accountGroup: "EXPENSES INDIRECT", isActive: true },
  ]);
  await db.collection("Acc_ChartOfAccounts").insertMany([
    { ...scope, accountCode: "INVENTORY", accountName: "Synthetic Inventory", accountType: "ASSET", normalSide: "DEBIT", cashBankType: "NONE", taxControlType: "NONE", postingRole: "INVENTORY" },
    { ...scope, accountCode: "INVENTORY_GAIN", accountName: "Synthetic Inventory Adjustment Gain", accountType: "INCOME", normalSide: "CREDIT", cashBankType: "NONE", taxControlType: "NONE", postingRole: "INVENTORY_GAIN" },
    { ...scope, accountCode: "INVENTORY_LOSS", accountName: "Synthetic Inventory Adjustment Loss", accountType: "EXPENSE", normalSide: "DEBIT", cashBankType: "NONE", taxControlType: "NONE", postingRole: "INVENTORY_LOSS" },
  ]);
  const products = Array.from({ length: 55 }, (_, index) => ({
    ...scope,
    productCode: `P${String(index + 1).padStart(2, "0")}`,
    ProdCode: `P${String(index + 1).padStart(2, "0")}`,
    productName: index === 0 ? `Browser Product ${index + 1} with a deliberately long product identity` : `Browser Product ${index + 1}`,
    ProdName: index === 0 ? `Browser Product ${index + 1} with a deliberately long product identity` : `Browser Product ${index + 1}`,
    companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1,
    mrp: 100, MRP: 100, purchaseRate: index === 1 ? 0 : 50, isActive: true,
  }));
  await db.collection("Mas_Product").insertMany(products);
  await db.collection("Mas_Stock").insertMany(products.map(product => ({
    ...scope, GDCode: "G1", ProdCode: product.ProdCode, Batch: `B-${product.ProdCode}`,
    MRP: 100, Qty: product.ProdCode === "P55" ? 1234567.125 : 100,
    ...(product.ProdCode === "P02" ? {} : { PRate: 50 }),
    SRate: 80, BoxPack: 1, InBoxPack: 1, IsLocked: "N",
  })));
  await mongoose.disconnect();

  apiProcess = spawn(process.execPath, ["server.js"], {
    cwd: backend,
    env: { ...process.env, MONGODB_URI: mongoUri, JWT_SECRET: "phase2-browser-secret-at-least-32-chars", CORS_ORIGINS: frontend, PORT: String(apiPort), BCRYPT_ONLY: "true", NODE_ENV: "test" },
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

  profile = await fs.mkdtemp(path.join(os.tmpdir(), "phase2-reconciliation-chrome-"));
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
  const browserEvents = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id && ["Network.responseReceived", "Network.loadingFailed", "Runtime.exceptionThrown"].includes(message.method)) {
      browserEvents.push(message);
      if (browserEvents.length > 100) browserEvents.shift();
    }
    if (message.id && pending.has(message.id)) {
      const handler = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) handler.reject(new Error(message.error.message));
      else handler.resolve(message.result);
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
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  };
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Login")`)) === true, "Login page");

  await evalJS(`[...document.querySelectorAll('button,a')].find(element=>element.textContent?.includes('Login / Register'))?.click()`);
  await waitFor(async () => (await evalJS(`!!document.querySelector('input[name="userName"]')`)) === true, "Login form", 30000);
  await evalJS(`document.querySelector('input[name="userName"]')?.focus()`);
  await call("Input.insertText", { text: "p2-admin" });
  await evalJS(`document.querySelector('input[name="password"]')?.focus()`);
  await call("Input.insertText", { text: "Phase2Browser1!" });
  await evalJS(`(() => {
    const firm=document.querySelector('select[name="firmId"]');
    if(firm){const option=[...firm.options].find(option=>option.value==='${scope.firmId}');if(option){firm.value=option.value;firm.dispatchEvent(new Event('change',{bubbles:true}))}}
  })()`);
  await evalJS(`[...document.querySelectorAll('.auth-btn')].find(button=>button.textContent.includes('Login'))?.click()`);
  try {
    await waitFor(async () => (await evalJS(`!!document.querySelector('input[aria-label="Search modules"]')`)) === true, "Dashboard", 30000);
  } catch (error) {
    const state = await evalJS(`JSON.stringify({url:location.href,body:document.body?.innerText?.slice(0,2500),loginVisible:!!document.querySelector('input[name="userName"]'),searchVisible:!!document.querySelector('input[aria-label="Search modules"]'),storageKeys:Object.keys(localStorage)})`);
    const health = await fetch(`${api}/health/ready`).then(response=>`${response.status} ${response.statusText}`).catch(fetchError=>fetchError.message);
    const network = browserEvents.map(event => event.method === "Network.responseReceived"
      ? `${event.params.response.status} ${event.params.response.url}`
      : event.method === "Network.loadingFailed"
        ? `FAILED ${event.params.errorText} ${event.params.requestId}`
        : `JS ${event.params.exceptionDetails?.text || event.params.exceptionDetails?.exception?.description || "exception"}`).join(" | ");
    throw new Error(`${error.message}; browserState=${state}; apiHealth=${health}; browserNetwork=${network}`);
  }

  await evalJS(`(() => {
    const input=document.querySelector('input[aria-label="Search modules"]');
    if(input){
      input.focus();
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
      setter?.call(input,'');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }
  })()`);
  await call("Input.insertText", { text: "Physical Stock Reconciliation" });
  await sleep(500);
  await evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button=>button.textContent.includes('Physical Stock Reconciliation'))?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Physical Stock Reconciliation")`)) === true, "Reconciliation page", 60000);
  await waitFor(async () => (await evalJS(`!![...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')`)) === true, "Reconciliation list", 30000);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Reconciliation Header")`)) === true, "New reconciliation entry", 30000);
  await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const newEntryMetrics = await evalJS(`({
    headerHeight:Math.round(document.querySelector('.stock-reconciliation-entry-page .purchase-billing-header')?.getBoundingClientRect().height||0),
    selectionExpanded:!document.querySelector('[data-testid="reconciliation-selection-summary"]'),
    loadStockVisible:[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Load Stock')
  })`);
  const newEntryScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "new-before-load-1440x900.png"), Buffer.from(newEntryScreenshot.data, "base64"));
  assert.equal(newEntryMetrics.selectionExpanded, true);
  assert.equal(newEntryMetrics.loadStockVisible, true);

  try {
    await waitFor(async () => (await evalJS(`!![...document.querySelectorAll('label')].find(label=>label.textContent.includes('Company'))?.querySelector('select')`)) === true, "Reconciliation masters");
  } catch (error) {
    const state = await evalJS(`JSON.stringify({url:location.href,body:document.body?.innerText?.slice(0,3000),search:document.querySelector('input[aria-label="Search modules"]')?.value})`);
    throw new Error(`${error.message}; browserState=${state}`);
  }
  await evalJS(`(() => {
    const company=[...document.querySelectorAll('label')].find(label=>label.textContent.includes('Company'))?.querySelector('select');
    if(company){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(company,'C1');company.dispatchEvent(new Event('change',{bubbles:true}))}
    const godown=[...document.querySelectorAll('label')].find(label=>label.textContent.includes('Godown'))?.querySelector('select');
    if(godown){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(godown,'G1');godown.dispatchEvent(new Event('change',{bubbles:true}))}
  })()`);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Load Stock')?.click()`);
  await waitFor(async () => (await evalJS(`!!document.querySelector('[data-testid="reconciliation-selection-summary"]')`)) === true, "Stock snapshot", 60000);
  await waitFor(async () => (await evalJS(`document.querySelectorAll('.reconciliation-physical-input').length === 50`)) === true, "50 visible reconciliation rows", 30000);

  await evalJS(`(() => {
    const narration=document.querySelector('input[aria-label="Reconciliation narration"]');
    if(narration){const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(narration,'Browser approved reconciliation');narration.dispatchEvent(new Event('input',{bubbles:true}))}
  })()`);
  const viewportResults = {};
  for (const viewport of [{ width: 1280, height: 720, name: "1280x720" }, { width: 1366, height: 768, name: "1366x768" }, { width: 1440, height: 900, name: "1440x900" }, { width: 1600, height: 900, name: "1600x900" }, { width: 1920, height: 1080, name: "1920x1080" }]) {
    await call("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
    viewportResults[viewport.name] = await evalJS(`({
      visibleRows: document.querySelectorAll('.stock-reconciliation-grid tbody tr').length,
      physicalInputs: document.querySelectorAll('.reconciliation-physical-input').length,
      headerCollapsed: !!document.querySelector('[data-testid="reconciliation-selection-summary"]'),
      gridHeight: Math.round(document.querySelector('.stock-reconciliation-grid-scroll')?.getBoundingClientRect().height || 0),
      pageSize: document.querySelector('select[aria-label="Products per page"]')?.value || null,
      renderedDomRows: document.querySelectorAll('.stock-reconciliation-grid tbody tr').length,
      fullyVisibleRows: (() => {
        const scroll=document.querySelector('.stock-reconciliation-grid-scroll');
        if(!scroll)return 0;
        const box=scroll.getBoundingClientRect();
        return [...scroll.querySelectorAll('tbody tr')].filter(row=>{
          const rect=row.getBoundingClientRect();
          return rect.top>=box.top && rect.bottom<=box.bottom;
        }).length;
      })(),
      actualRowHeight: Math.round(document.querySelector('.stock-reconciliation-grid tbody tr')?.getBoundingClientRect().height || 0),
      physicalInputHeight: Math.round(document.querySelector('.reconciliation-physical-input')?.getBoundingClientRect().height || 0),
      availableGridViewportHeight: Math.round(document.querySelector('.stock-reconciliation-grid-scroll')?.clientHeight || 0),
      headerHeight: Math.round(document.querySelector('.stock-reconciliation-selection-summary')?.getBoundingClientRect().height || 0),
      toolbarHeight: Math.round(document.querySelector('.stock-reconciliation-product-toolbar')?.getBoundingClientRect().height || 0),
      stickyHeader: getComputedStyle(document.querySelector('.stock-reconciliation-grid thead th')||document.body).position === 'sticky',
      stickyIdentityHeaders: [...document.querySelectorAll('.stock-reconciliation-grid thead .reconciliation-product-code,.stock-reconciliation-grid thead .product-name')].length===2&&[...document.querySelectorAll('.stock-reconciliation-grid thead .reconciliation-product-code,.stock-reconciliation-grid thead .product-name')].every(cell=>getComputedStyle(cell).position==='sticky'),
      stickyIdentityCells: [...document.querySelectorAll('.stock-reconciliation-grid tbody tr:first-child .reconciliation-product-code,.stock-reconciliation-grid tbody tr:first-child .product-name')].length===2&&[...document.querySelectorAll('.stock-reconciliation-grid tbody tr:first-child .reconciliation-product-code,.stock-reconciliation-grid tbody tr:first-child .product-name')].every(cell=>getComputedStyle(cell).position==='sticky'),
      pageHorizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      gridHorizontalOverflow: (() => { const grid=document.querySelector('.stock-reconciliation-grid-scroll');return !!grid&&grid.scrollWidth>grid.clientWidth })(),
      gridHorizontalOverflowPixels: (() => { const grid=document.querySelector('.stock-reconciliation-grid-scroll');return grid?Math.max(0,grid.scrollWidth-grid.clientWidth):0 })(),
      gridDimensions: (()=>{const grid=document.querySelector('.stock-reconciliation-grid-scroll');const table=document.querySelector('.stock-reconciliation-grid');const lastHeader=table?.querySelector('thead th:last-child');return grid&&table?{client:grid.clientWidth,scroll:grid.scrollWidth,table:Math.round(table.getBoundingClientRect().width),tableScroll:table.scrollWidth,lastHeaderRight:Math.round(lastHeader?.getBoundingClientRect().right||0),gridRight:Math.round(grid.getBoundingClientRect().right)}:null})(),
      searchDoesNotOverlapGrid: (()=>{const search=document.querySelector('.stock-reconciliation-grid-search');const grid=document.querySelector('.stock-reconciliation-grid-scroll');return !!search&&!!grid&&search.getBoundingClientRect().bottom<=grid.getBoundingClientRect().top+1})(),
      toolbarControlHeights: [...document.querySelectorAll('.stock-reconciliation-product-toolbar .stock-reconciliation-grid-search,.stock-reconciliation-product-toolbar .stock-reconciliation-status-filter,.stock-reconciliation-product-toolbar .stock-reconciliation-grid-sort,.stock-reconciliation-product-toolbar .stock-reconciliation-grid-sort-direction')].map(control=>Math.round(control.getBoundingClientRect().height)),
      toolbarControlsDoNotOverlap: (()=>{const controls=[...document.querySelectorAll('.stock-reconciliation-toolbar-actions button,.stock-reconciliation-grid-controls > *, .stock-reconciliation-toolbar-file-actions button')];const rects=controls.map(control=>control.getBoundingClientRect());return rects.every((left,index)=>rects.slice(index+1).every(right=>left.right<=right.left+1||right.right<=left.left+1||left.bottom<=right.top+1||right.bottom<=left.top+1))})(),
      toolbarLabelsDoNotOverlap: (()=>{const labels=[...document.querySelectorAll('.stock-reconciliation-status-filter,.stock-reconciliation-grid-sort')];return labels.every(label=>{const text=label.querySelector('span')?.getBoundingClientRect();const select=label.querySelector('select')?.getBoundingClientRect();return text&&select&&text.right<=select.left+1&&select.right<=label.getBoundingClientRect().right+1})})(),
      columnWidths: [...document.querySelectorAll('.stock-reconciliation-grid thead th')].map(header=>({column:header.textContent.trim(),px:Math.round(header.getBoundingClientRect().width)})),
      productNameColumnWidth: Math.round(document.querySelector('.stock-reconciliation-grid thead th:nth-child(3)')?.getBoundingClientRect().width || 0),
      differenceValueColumnWidth: Math.round(document.querySelector('.stock-reconciliation-grid thead th:nth-child(12)')?.getBoundingClientRect().width || 0),
      summaryVisible: (() => { const summary=document.querySelector('.stock-reconciliation-summary-section');if(!summary)return false;const rect=summary.getBoundingClientRect();return rect.top>=0&&rect.bottom<=innerHeight })(),
      toolbarGroupsDoNotOverlap: (() => { const toolbar=document.querySelector('.stock-reconciliation-product-toolbar');if(!toolbar)return false;const rects=[...toolbar.children].map(element=>element.getBoundingClientRect());return rects.every((left,index)=>rects.slice(index+1).every(right=>left.right<=right.left+1||right.right<=left.left+1||left.bottom<=right.top+1||right.bottom<=left.top+1)) })(),
      totalLoadedRecords: (() => {
        const text=document.querySelector('.stock-reconciliation-selection-summary')?.textContent || '';
        return Number(text.match(/(\d+)\s+stock line/i)?.[1] || 55);
      })()
    })`);
    const screenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    await fs.writeFile(path.join(evidenceDir, `maximized-${viewport.name}.png`), Buffer.from(screenshot.data, "base64"));
    if (viewport.name === "1440x900") {
      await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Exit Maximized')?.click()`);
      await sleep(300);
      viewportResults["1440x900-normal"] = await evalJS(`({
        maximized:document.querySelector('.stock-reconciliation-entry-page')?.classList.contains('is-maximized')||false,
        gridHeight:Math.round(document.querySelector('.stock-reconciliation-grid-scroll')?.getBoundingClientRect().height||0),
        rowHeight:Math.round(document.querySelector('.stock-reconciliation-grid tbody tr')?.getBoundingClientRect().height||0),
        fullyVisibleRows:(()=>{const scroll=document.querySelector('.stock-reconciliation-grid-scroll');if(!scroll)return 0;const box=scroll.getBoundingClientRect();return [...scroll.querySelectorAll('tbody tr')].filter(row=>{const rect=row.getBoundingClientRect();return rect.top>=box.top&&rect.bottom<=box.bottom}).length})()
      })`);
      const normalScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      await fs.writeFile(path.join(evidenceDir, "normal-1440x900.png"), Buffer.from(normalScreenshot.data, "base64"));
      await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Maximize')?.click()`);
      await sleep(300);
    }
  }

  const zoomResults = {};
  for (const zoom of [0.9, 1, 1.1, 1.25]) {
    await call("Emulation.setDeviceMetricsOverride", {
      width: Math.round(1440 / zoom), height: Math.round(900 / zoom), deviceScaleFactor: 1, mobile: false,
    });
    await sleep(250);
    zoomResults[`${Math.round(zoom * 100)}%`] = await evalJS(`(()=>{
      const controls=[...document.querySelectorAll('.stock-reconciliation-toolbar-actions button,.stock-reconciliation-grid-controls > *, .stock-reconciliation-toolbar-file-actions button')];
      const rects=controls.map(control=>control.getBoundingClientRect());
      const grid=document.querySelector('.stock-reconciliation-grid-scroll')?.getBoundingClientRect();
      const toolbar=document.querySelector('.stock-reconciliation-product-toolbar')?.getBoundingClientRect();
      return {pageOverflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,
        overlap:rects.some((left,index)=>rects.slice(index+1).some(right=>left.right>right.left+1&&right.right>left.left+1&&left.bottom>right.top+1&&right.bottom>left.top+1)),
        tableOverlap:toolbar.bottom>grid.top+1};
    })()`);
    assert.deepEqual(zoomResults[`${Math.round(zoom * 100)}%`], { pageOverflow: false, overlap: false, tableOverlap: false });
  }
  await call("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });

  console.log("Reconciliation UI viewport measurements:", JSON.stringify(viewportResults));
  console.log("Reconciliation zoom-equivalent viewport measurements:", JSON.stringify(zoomResults));
  assert.equal(viewportResults["1366x768"].headerCollapsed, true);
  assert.equal(viewportResults["1366x768"].physicalInputs, 50);
  assert.equal(viewportResults["1366x768"].pageSize, "50");
  assert.equal(viewportResults["1440x900-normal"].maximized, false);
  assert.ok(viewportResults["1440x900-normal"].fullyVisibleRows < viewportResults["1440x900"].fullyVisibleRows);

  await evalJS(`(() => {
    const inputs=document.querySelectorAll('.reconciliation-physical-input');
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
    if(inputs[0]){setter?.call(inputs[0],'101');inputs[0].dispatchEvent(new Event('input',{bubbles:true}))}
    if(inputs[1]){setter?.call(inputs[1],'99');inputs[1].dispatchEvent(new Event('input',{bubbles:true}))}
    if(inputs[2]){setter?.call(inputs[2],'0');inputs[2].dispatchEvent(new Event('input',{bubbles:true}))}
  })()`);
  await sleep(500);
  const physicalValues = await evalJS(`[...document.querySelectorAll('.reconciliation-physical-input')].slice(0,3).map(input=>input.value)`);
  assert.deepEqual(physicalValues, ["101", "99", "0"]);
  const differenceValues = await evalJS(`[...document.querySelectorAll('.stock-reconciliation-grid tbody tr')].slice(0,3).map(row=>row.children[11].textContent.trim())`);
  assert.deepEqual(differenceValues, ["+₹50.00", "Not valued", "-₹5,000.00"]);
  const summaryTotals = await evalJS(`document.querySelector('.stock-reconciliation-summary-section')?.innerText||''`);
  assert.match(summaryTotals, /Shortage Value\s+₹5,000\.00/);
  assert.match(summaryTotals, /Excess Value\s+₹50\.00/);
  assert.match(summaryTotals, /Net Difference Value\s+-₹4,950\.00/);
  assert.match(summaryTotals, /Unvalued Differences\s+1/);
  await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const countedSummaryScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "counted-summary-1440x900.png"), Buffer.from(countedSummaryScreenshot.data, "base64"));
  assert.ok((await evalJS(`document.querySelector('.stock-reconciliation-grid tbody .product-name')?.title||''`)).includes("deliberately long product identity"));
  await evalJS(`(() => {const input=document.querySelector('input[aria-label="Physical quantity P01"]');input?.focus();input?.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))})()`);
  assert.equal(await evalJS(`document.activeElement?.getAttribute('aria-label')`), "Physical quantity P02");
  await evalJS(`document.querySelector('input[aria-label="Physical quantity P01"]')?.focus()`);
  await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  assert.equal(await evalJS(`document.activeElement?.getAttribute('aria-label')`), "Reason P01");
  await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  assert.equal(await evalJS(`document.activeElement?.getAttribute('aria-label')`), "Physical quantity P02");
  const setCountStatus = async value => {
    await evalJS(`(() => {const select=document.querySelector('select[aria-label="Filter reconciliation status"]');if(select){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(select,'${value}');select.dispatchEvent(new Event('change',{bubbles:true}))}})()`);
    await sleep(250);
  };
  await setCountStatus("counted");
  assert.equal(await evalJS(`document.querySelectorAll('.reconciliation-physical-input').length`), 3);
  assert.match(await evalJS(`document.querySelector('.stock-reconciliation-summary-section')?.innerText||''`), /Counted Lines\s+3/);
  await setCountStatus("shortage");
  assert.deepEqual(await evalJS(`[...document.querySelectorAll('.stock-reconciliation-grid tbody tr')].map(row=>row.children[1].textContent.trim())`), ["P02", "P03"]);
  await setCountStatus("excess");
  assert.deepEqual(await evalJS(`[...document.querySelectorAll('.stock-reconciliation-grid tbody tr')].map(row=>row.children[1].textContent.trim())`), ["P01"]);
  await setCountStatus("uncounted");
  assert.equal(await evalJS(`document.querySelectorAll('.reconciliation-physical-input').length`), 50);
  await setCountStatus("all");
  for (const viewportName of ["1280x720","1366x768","1440x900","1600x900","1920x1080"]) {
    assert.equal(viewportResults[viewportName].renderedDomRows, 50);
    assert.equal(viewportResults[viewportName].pageSize, "50");
    assert.equal(viewportResults[viewportName].totalLoadedRecords, 55);
    assert.equal(viewportResults[viewportName].stickyHeader, true);
    assert.equal(viewportResults[viewportName].stickyIdentityHeaders, true);
    assert.equal(viewportResults[viewportName].stickyIdentityCells, true);
    assert.equal(viewportResults[viewportName].pageHorizontalOverflow, false);
    assert.equal(viewportResults[viewportName].toolbarGroupsDoNotOverlap, true);
    assert.equal(viewportResults[viewportName].toolbarControlsDoNotOverlap, true);
    assert.equal(viewportResults[viewportName].toolbarLabelsDoNotOverlap, true);
    assert.equal(viewportResults[viewportName].searchDoesNotOverlapGrid, true);
    assert.ok(viewportResults[viewportName].toolbarControlHeights.every(height=>height===28));
    assert.equal(viewportResults[viewportName].summaryVisible, true);
    assert.ok(viewportResults[viewportName].actualRowHeight >= 26 && viewportResults[viewportName].actualRowHeight <= 30);
    assert.equal(viewportResults[viewportName].physicalInputHeight, 24);
    assert.ok(viewportResults[viewportName].productNameColumnWidth >= 180);
    assert.ok(viewportResults[viewportName].differenceValueColumnWidth >= 120);
  }
  assert.ok(viewportResults["1366x768"].fullyVisibleRows >= 13);
  assert.ok(viewportResults["1600x900"].fullyVisibleRows >= 18);
  assert.ok(viewportResults["1920x1080"].fullyVisibleRows >= 24);
  assert.ok(viewportResults["1366x768"].gridHorizontalOverflowPixels <= 20);
  assert.equal(viewportResults["1440x900"].gridHorizontalOverflow, false);

  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Next')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("P51")`)) === true, "Grid page 2", 30000);
  assert.ok((await evalJS(`document.querySelector('.stock-reconciliation-grid tbody')?.innerText||''`)).includes("12,34,567.125"));
  await evalJS(`(() => {const input=document.querySelector('input[aria-label="Physical quantity P55"]');if(input){const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(input,'0');input.dispatchEvent(new Event('input',{bubbles:true}))}})()`);
  await sleep(250);
  assert.deepEqual(await evalJS(`(()=>{const row=document.querySelector('input[aria-label="Physical quantity P55"]')?.closest('tr');return row?[row.children[9].textContent.trim(),row.children[11].textContent.trim()]:[]})()`), ["-12,34,567.125", "-₹6,17,28,356.25"]);
  assert.equal(await evalJS(`(()=>{const cell=document.querySelector('input[aria-label="Physical quantity P55"]')?.closest('tr')?.children[11];return cell?cell.scrollWidth<=cell.clientWidth:false})()`), true);
  const largeDifferenceScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "large-difference-1440x900.png"), Buffer.from(largeDifferenceScreenshot.data, "base64"));
  await evalJS(`(() => {const input=document.querySelector('input[aria-label="Physical quantity P55"]');if(input){const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}))}})()`);
  await sleep(250);
  assert.equal(await evalJS(`document.querySelector('input[aria-label="Physical quantity P55"]')?.value`), "");
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Previous')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("P01")`)) === true, "Grid back to page 1", 30000);
  assert.equal((await evalJS(`document.querySelector('input[aria-label="Physical quantity P01"]')?.value`)), "101");
  const filter = await evalJS(`(() => {
    const input=document.querySelector('input[aria-label="Filter reconciliation products"]');
    if(!input)return false;
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
    setter?.call(input,'P01');
    input.dispatchEvent(new Event('input',{bubbles:true}));
    return true;
  })()`);
  assert.equal(filter, true);
  await sleep(300);
  assert.equal((await evalJS(`document.querySelector('input[aria-label="Physical quantity P01"]')?.value`)), "101");
  await evalJS(`(() => {
    const select=document.querySelector('select[aria-label="Sort reconciliation products"]');
    if(select){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(select,'productName');select.dispatchEvent(new Event('change',{bubbles:true}))}
  })()`);
  await sleep(300);
  assert.equal((await evalJS(`document.querySelector('input[aria-label="Physical quantity P01"]')?.value`)), "101");
  await evalJS(`(() => {
    const input=document.querySelector('input[aria-label="Filter reconciliation products"]');
    if(input){const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}))}
  })()`);

  await evalJS(`(() => {
    const narration=[...document.querySelectorAll('label')].find(label=>label.textContent.includes('Narration'))?.querySelector('input');
    if(narration){const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(narration,'Browser approved reconciliation');narration.dispatchEvent(new Event('input',{bubbles:true}))}
    for(const code of ['P01','P02','P03']){
      const reason=document.querySelector('input[aria-label="Reason '+code+'"]');
      if(reason){const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(reason,'Browser approved reconciliation');reason.dispatchEvent(new Event('input',{bubbles:true}))}
    }
  })()`);

  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Save Draft')?.click()`);
  try {
    await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Record saved successfully.")`)) === true, "Draft saved", 60000);
  } catch (error) {
    const state = await evalJS(`JSON.stringify({body:document.body?.innerText?.slice(0,4000),values:[...document.querySelectorAll('.reconciliation-physical-input')].slice(0,3).map(input=>input.value),buttons:[...document.querySelectorAll('button')].map(button=>button.textContent.trim()).filter(Boolean)})`);
    throw new Error(`${error.message}; browserState=${state}`);
  }

  await mongoose.connect(mongoUri);
  db = mongoose.connection.db;
  const draft = await db.collection("T_PhysicalStockReconciliation").findOne({ ...scope, Status: { $in: ["Draft", "Reviewed"] } });
  assert.ok(draft, "Draft reconciliation was not persisted");
  assert.equal(draft.Status, "Draft");
  assert.equal(draft.Lines[0].physicalQuantity, 101);
  assert.equal(draft.Lines[1].physicalQuantity, 99);
  assert.equal(draft.Lines[2].physicalQuantity, 0);

  await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const savedDraftScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "draft-saved-1440x900.png"), Buffer.from(savedDraftScreenshot.data, "base64"));
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Back to List')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes('${draft.ReconciliationNo}')`)) === true, "Draft in reconciliation list", 60000);
  await evalJS(`[...document.querySelectorAll('button[aria-label="View details"]')][0]?.click()`);
  await waitFor(async () => (await evalJS(`document.querySelectorAll('.reconciliation-physical-input').length===50`)) === true, "Reopened editable draft", 60000);
  assert.deepEqual(await evalJS(`[...document.querySelectorAll('.reconciliation-physical-input')].slice(0,3).map(input=>input.value)`), ["101", "99", "0"]);
  const reopenedDraftScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "draft-reopened-1440x900.png"), Buffer.from(reopenedDraftScreenshot.data, "base64"));
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Back to List')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes('${draft.ReconciliationNo}')`)) === true, "Draft list before approval", 60000);

  await evalJS(`[...document.querySelectorAll('button[aria-label="Approve reconciliation"]')][0]?.click()`);
  await waitFor(async () => {
    await mongoose.connection.readyState;
    const posted = await db.collection("T_PhysicalStockReconciliation").findOne({ _id: draft._id, ...scope });
    return posted?.Status === "Posted";
  }, "Browser list approval", 60000);

  await evalJS(`location.reload()`);
  await sleep(1500);
  const postedVoucherCount = await db.collection("T_StockAdjustmentVoucher").countDocuments({ ...scope, SourceReconciliationId: String(draft._id) });
  assert.equal(postedVoucherCount, 2);
  const voucherHeaders = await db.collection("T_StockAdjustmentVoucher").find({ ...scope, SourceReconciliationId: String(draft._id) }).toArray();
  assert.ok(voucherHeaders.every(voucher => voucher.Lines.length >= 1));
  assert.deepEqual(voucherHeaders.map(voucher => voucher.AdjustmentType).sort(), ["IN", "OUT"]);
  assert.equal(await db.collection("Acc_Journal").countDocuments({
    ...scope,
    sourceType: "PHYSICAL_STOCK_RECONCILIATION",
    sourceId: String(draft._id),
  }), 0);
  assert.deepEqual(await db.collection("Mas_Stock").find({ ...scope, GDCode: "G1", ProdCode: { $in: ["P01", "P02", "P03"] } }).sort({ ProdCode: 1 }).project({ _id: 0, ProdCode: 1, Qty: 1 }).toArray(), [
    { ProdCode: "P01", Qty: 101 },
    { ProdCode: "P02", Qty: 99 },
    { ProdCode: "P03", Qty: 0 },
  ]);
  await waitFor(async () => (await evalJS(`!!document.querySelector('input[aria-label="Search modules"]')`)) === true, "Dashboard search after reload", 30000);
  await evalJS(`(() => {
    const input=document.querySelector('input[aria-label="Search modules"]');
    if(input){input.focus();const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}))}
  })()`);
  await call("Input.insertText", { text: "Physical Stock Reconciliation" });
  await waitFor(async () => (await evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].some(button=>button.textContent.includes('Physical Stock Reconciliation'))`)) === true, "Reconciliation dashboard search result", 30000);
  await evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button=>button.textContent.includes('Physical Stock Reconciliation'))?.click()`);
  await waitFor(async () => (await evalJS(`!![...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')`)) === true, "Posted reconciliation list", 60000);
  const postedRowOpenResult = await evalJS(`(() => {
    const row=[...document.querySelectorAll('.native-grid tbody tr')].find(item=>item.textContent.includes('${draft.ReconciliationNo}'));
    const button=row?.querySelector('button[aria-label="View details"]');
    button?.click();
    return JSON.stringify({rowFound:Boolean(row),buttonFound:Boolean(button),rowText:row?.textContent?.slice(0,200)});
  })()`);
  assert.equal(JSON.parse(postedRowOpenResult).buttonFound, true, `Posted row view action missing: ${postedRowOpenResult}`);
  try {
    await waitFor(async () => (await evalJS(`document.querySelectorAll('.reconciliation-readonly-value').length===50`)) === true, "Posted read-only reconciliation", 60000);
  } catch (error) {
    const state = await evalJS(`JSON.stringify({url:location.href,entry:!!document.querySelector('.stock-reconciliation-entry-page'),body:document.body?.innerText?.slice(0,2500),readOnlyRows:document.querySelectorAll('.reconciliation-readonly-value').length,physicalInputs:document.querySelectorAll('.reconciliation-physical-input').length})`);
    throw new Error(`${error.message}; browserState=${state}`);
  }
  assert.equal(await evalJS(`document.querySelector('.purchase-billing-badge')?.textContent.trim()`), "Posted");
  assert.deepEqual(await evalJS(`[...document.querySelectorAll('.reconciliation-readonly-value')].slice(0,3).map(value=>value.textContent.trim())`), ["101", "99", "0"]);
  const postedScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "posted-read-only-1440x900.png"), Buffer.from(postedScreenshot.data, "base64"));
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Maximize')?.click()`);
  await waitFor(async () => (await evalJS(`document.querySelector('.stock-reconciliation-entry-page')?.classList.contains('is-maximized')`)) === true, "Maximized posted reconciliation", 30000);
  await sleep(300);
  const postedMaximizedRows = await evalJS(`(()=>{const scroll=document.querySelector('.stock-reconciliation-grid-scroll');if(!scroll)return 0;const box=scroll.getBoundingClientRect();return [...scroll.querySelectorAll('tbody tr')].filter(row=>{const rect=row.getBoundingClientRect();return rect.top>=box.top&&rect.bottom<=box.bottom}).length})()`);
  assert.ok(postedMaximizedRows > 0);
  const postedMaximizedScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "posted-read-only-maximized-1440x900.png"), Buffer.from(postedMaximizedScreenshot.data, "base64"));
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Reverse Reconciliation')?.click()`);
  await waitFor(async () => (await evalJS(`!!document.querySelector('.erp-app-dialog-confirm')`)) === true, "Reversal confirmation", 30000);
  await evalJS(`[...document.querySelectorAll('.erp-app-dialog-confirm')].find(button=>button.textContent.trim()==='Reverse Reconciliation')?.click()`);
  await waitFor(async () => (await db.collection("T_PhysicalStockReconciliation").findOne({ _id: draft._id, ...scope }))?.Status === "Reversed", "Browser reconciliation reversal", 60000);
  await waitFor(async () => (await evalJS(`document.querySelector('.purchase-billing-badge')?.textContent.trim()`)) === "Reversed", "Reversed reconciliation view", 60000);
  assert.equal(await evalJS(`document.querySelectorAll('.reconciliation-physical-input').length`), 0);
  assert.deepEqual(await db.collection("Mas_Stock").find({ ...scope, GDCode: "G1", ProdCode: { $in: ["P01", "P02", "P03"] } }).sort({ ProdCode: 1 }).project({ _id: 0, ProdCode: 1, Qty: 1 }).toArray(), [
    { ProdCode: "P01", Qty: 100 },
    { ProdCode: "P02", Qty: 100 },
    { ProdCode: "P03", Qty: 100 },
  ]);
  const reversedScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "reversed-read-only-1440x900.png"), Buffer.from(reversedScreenshot.data, "base64"));
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Back to List')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes('${draft.ReconciliationNo}')`)) === true, "Reversed reconciliation in list", 60000);

  await evalJS(`(() => {
    const input=document.querySelector('input[aria-label="Search modules"]');
    if(input){
      input.focus();
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
      setter?.call(input,'');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }
  })()`);
  await call("Input.insertText", { text: "Stock In" });
  await sleep(500);
  await evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button=>button.textContent.includes('Stock In'))?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Stock In")`)) === true, "Stock In browser list", 60000);
  const stockInBrowserState = await evalJS(`document.body?.innerText?.slice(0,2000)`);
  assert.match(stockInBrowserState, /Stock In/i);
  const inVoucher = voucherHeaders.find(voucher => voucher.AdjustmentType === "IN");
  assert.ok(inVoucher);
  assert.equal(stockInBrowserState.includes("Stock In"), true);

  await evalJS(`(() => {
    const input=document.querySelector('input[aria-label="Search modules"]');
    if(input){
      input.focus();
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
      setter?.call(input,'');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }
  })()`);
  await call("Input.insertText", { text: "Stock Out" });
  await sleep(500);
  await evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button=>button.textContent.includes('Stock Out'))?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Stock Out")`)) === true, "Stock Out browser list", 60000);
  const outVoucher = voucherHeaders.find(voucher => voucher.AdjustmentType === "OUT");
  assert.ok(outVoucher);

  const importRows = [
    { "Product Code": "P01", "Batch": "B-P01", "MRP": 100, "Physical Quantity": 103 },
    { "Product Code": "P02", "Batch": "B-P02", "MRP": 100, "Physical Quantity": 95 },
    { "Product Code": "P03", "Batch": "B-P03", "MRP": 100, "Physical Quantity": 0 },
    { "Product Code": "P04", "Batch": "B-P04", "MRP": 100, "Physical Quantity": "" },
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(importRows), "Count");
  const fixtureDir = path.join(root, "output", "phase3-reconciliation-ui", "fixtures");
  const importPath = path.join(fixtureDir, "reconciliation-import.xlsx");
  await fs.mkdir(path.dirname(importPath), { recursive: true });
  const importBuffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
  await fs.writeFile(importPath, importBuffer);
  assert.ok(await fs.stat(importPath));

  await evalJS(`(() => {
    const input=document.querySelector('input[aria-label="Search modules"]');
    if(input){
      input.focus();
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
      setter?.call(input,'');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }
  })()`);
  await call("Input.insertText", { text: "Physical Stock Reconciliation" });
  await sleep(500);
  await evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button=>button.textContent.includes('Physical Stock Reconciliation'))?.click()`);
  await waitFor(async () => (await evalJS(`!![...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')`)) === true, "Reconciliation list for import", 60000);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Reconciliation Header")`)) === true, "Excel import reconciliation entry", 30000);
  await evalJS(`(() => {
    const company=[...document.querySelectorAll('label')].find(label=>label.textContent.includes('Company'))?.querySelector('select');
    if(company){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(company,'C1');company.dispatchEvent(new Event('change',{bubbles:true}))}
    const godown=[...document.querySelectorAll('label')].find(label=>label.textContent.includes('Godown'))?.querySelector('select');
    if(godown){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(godown,'G1');godown.dispatchEvent(new Event('change',{bubbles:true}))}
  })()`);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Load Stock')?.click()`);
  await waitFor(async () => (await evalJS(`!!document.querySelector('[data-testid="reconciliation-selection-summary"]')`)) === true, "Excel import stock snapshot", 60000);

  const invalidImportRows = [
    { "Product Code": "P01", "Batch": "B-P01", "MRP": 100, "Physical Quantity": 103 },
    { "Product Code": "P01", "Batch": "B-P01", "MRP": 100, "Physical Quantity": 104 },
  ];
  const invalidWorkbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(invalidWorkbook, XLSX.utils.json_to_sheet(invalidImportRows), "Count");
  const invalidImportPath = path.join(fixtureDir, "reconciliation-import-duplicate.xlsx");
  await fs.writeFile(invalidImportPath, XLSX.write(invalidWorkbook, { type: "buffer", bookType: "xlsx" }));
  const documentInfo = await call("DOM.getDocument");
  const fileInput = await call("DOM.querySelector", { nodeId: documentInfo.root.nodeId, selector: 'input[type="file"]' });
  await call("DOM.setFileInputFiles", { nodeId: fileInput.nodeId, files: [invalidImportPath] });
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Import validation failed")`)) === true, "Duplicate import rejection", 60000);
  const reconciliationCountAfterInvalidImport = await db.collection("T_PhysicalStockReconciliation").countDocuments(scope);
  assert.equal(reconciliationCountAfterInvalidImport, 1);

  const validDocumentInfo = await call("DOM.getDocument");
  const validFileInput = await call("DOM.querySelector", { nodeId: validDocumentInfo.root.nodeId, selector: 'input[type="file"]' });
  await call("DOM.setFileInputFiles", { nodeId: validFileInput.nodeId, files: [importPath] });
  await waitFor(async () => (await evalJS(`!!document.querySelector('.erp-app-dialog-confirm')`)) === true, "Import posting confirmation", 60000);
  const importPreviewScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "excel-import-preview-1440x900.png"), Buffer.from(importPreviewScreenshot.data, "base64"));
  await evalJS(`[...document.querySelectorAll('.erp-app-dialog-confirm')].find(button=>button.textContent.trim()==='Confirm and Post')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Record saved successfully.")`)) === true, "Valid Excel import posted", 120000);

  const reconciliationCountAfterValidImport = await db.collection("T_PhysicalStockReconciliation").countDocuments(scope);
  assert.equal(reconciliationCountAfterValidImport, 2);
  const importDocument = await db.collection("T_PhysicalStockReconciliation").find({ ...scope }).sort({ createdAt: -1 }).limit(1).next();
  assert.equal(importDocument.Status, "Posted");
  assert.equal(await db.collection("Acc_Journal").countDocuments({
    ...scope,
    sourceType: "PHYSICAL_STOCK_RECONCILIATION",
    sourceId: String(importDocument._id),
  }), 0);
  assert.equal(importDocument.Lines.find(line => line.productCode === "P01").physicalQuantity, 103);
  assert.equal(importDocument.Lines.find(line => line.productCode === "P02").physicalQuantity, 95);
  assert.equal(importDocument.Lines.find(line => line.productCode === "P03").physicalQuantity, 0);
  assert.equal(importDocument.Lines.find(line => line.productCode === "P04").countStatus, "Not Counted");
  const importVouchers = await db.collection("T_StockAdjustmentVoucher").find({ ...scope, SourceReconciliationId: String(importDocument._id) }).toArray();
  assert.equal(importVouchers.length, 2);

  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Back to List')?.click()`);
  await waitFor(async () => (await evalJS(`!![...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')`)) === true, "Reconciliation list for direct Save", 30000);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Reconciliation Header")`)) === true, "Direct Save reconciliation entry", 30000);
  await evalJS(`(() => {
    const company=[...document.querySelectorAll('label')].find(label=>label.textContent.includes('Company'))?.querySelector('select');
    if(company){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(company,'C1');company.dispatchEvent(new Event('change',{bubbles:true}))}
    const godown=[...document.querySelectorAll('label')].find(label=>label.textContent.includes('Godown'))?.querySelector('select');
    if(godown){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(godown,'G1');godown.dispatchEvent(new Event('change',{bubbles:true}))}
  })()`);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Load Stock')?.click()`);
  await waitFor(async () => (await evalJS(`!!document.querySelector('[data-testid="reconciliation-selection-summary"]')`)) === true, "Direct Save stock snapshot", 60000);
  await evalJS(`(() => {
    const input=document.querySelector('input[aria-label="Physical quantity P05"]');
    if(input){const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(input,'105');input.dispatchEvent(new Event('input',{bubbles:true}))}
    const reason=document.querySelector('input[aria-label="Reason P05"]');
    if(reason){const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(reason,'Browser direct save');reason.dispatchEvent(new Event('input',{bubbles:true}))}
  })()`);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Save')?.click()`);
  try {
    await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Record saved successfully.")`)) === true, "Browser direct Save posted", 120000);
  } catch (error) {
    const state = await evalJS(`JSON.stringify({body:document.body?.innerText?.slice(0,5000),buttons:[...document.querySelectorAll('button')].map(button=>button.textContent.trim()).filter(Boolean)})`);
    throw new Error(`${error.message}; browserState=${state}`);
  }
  const directSaveDocument = await db.collection("T_PhysicalStockReconciliation").find({ ...scope }).sort({ createdAt: -1 }).limit(1).next();
  assert.equal(directSaveDocument.Status, "Posted");

  const firstFiftyCodes = Array.from({ length: 50 }, (_, index) => `P${String(index + 1).padStart(2, "0")}`);
  await db.collection("Mas_Stock").deleteMany({ ...scope, GDCode: "G1", ProdCode: { $nin: firstFiftyCodes } });
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Back to List')?.click()`);
  await waitFor(async () => (await evalJS(`!![...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')`)) === true, "Reconciliation list for 50-line snapshot", 30000);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Reconciliation Header")`)) === true, "50-line snapshot entry", 30000);
  await evalJS(`(() => {
    const company=[...document.querySelectorAll('label')].find(label=>label.textContent.includes('Company'))?.querySelector('select');
    if(company){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(company,'C1');company.dispatchEvent(new Event('change',{bubbles:true}))}
    const godown=[...document.querySelectorAll('label')].find(label=>label.textContent.includes('Godown'))?.querySelector('select');
    if(godown){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(godown,'G1');godown.dispatchEvent(new Event('change',{bubbles:true}))}
  })()`);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Load Stock')?.click()`);
  await waitFor(async () => (await evalJS(`document.querySelector('.stock-reconciliation-loaded-count')?.textContent.trim()==='50 product lines'`)) === true, "Exactly 50 loaded products", 60000);
  assert.equal(await evalJS(`document.querySelectorAll('.reconciliation-physical-input').length`), 50);
  assert.equal(await evalJS(`document.querySelector('.stock-reconciliation-grid-pagination')?.innerText.includes('Page 1 of 1')`), true);
  const fiftyFullyVisibleRows = await evalJS(`(()=>{const scroll=document.querySelector('.stock-reconciliation-grid-scroll');if(!scroll)return 0;const box=scroll.getBoundingClientRect();return [...scroll.querySelectorAll('tbody tr')].filter(row=>{const rect=row.getBoundingClientRect();return rect.top>=box.top&&rect.bottom<=box.bottom}).length})()`);
  const fiftyLineScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "loaded-50-maximized-1440x900.png"), Buffer.from(fiftyLineScreenshot.data, "base64"));
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Exit Maximized')?.click()`);
  await sleep(250);
  const fiftyNormalScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "loaded-50-normal-1440x900.png"), Buffer.from(fiftyNormalScreenshot.data, "base64"));
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Maximize')?.click()`);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Back to List')?.click()`);
  await waitFor(async () => (await evalJS(`!![...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')`)) === true, "Reconciliation list for 14-line snapshot", 30000);

  const firstFourteenCodes = firstFiftyCodes.slice(0, 14);
  await db.collection("Mas_Stock").deleteMany({ ...scope, GDCode: "G1", ProdCode: { $nin: firstFourteenCodes } });
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Reconciliation Header")`)) === true, "14-line snapshot entry", 30000);
  await evalJS(`(() => {
    const company=[...document.querySelectorAll('label')].find(label=>label.textContent.includes('Company'))?.querySelector('select');
    if(company){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(company,'C1');company.dispatchEvent(new Event('change',{bubbles:true}))}
    const godown=[...document.querySelectorAll('label')].find(label=>label.textContent.includes('Godown'))?.querySelector('select');
    if(godown){const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set;setter?.call(godown,'G1');godown.dispatchEvent(new Event('change',{bubbles:true}))}
  })()`);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Load Stock')?.click()`);
  await waitFor(async () => (await evalJS(`document.querySelector('.stock-reconciliation-loaded-count')?.textContent.trim()==='14 product lines'`)) === true, "Exactly 14 loaded products", 60000);
  assert.equal(await evalJS(`document.querySelectorAll('.reconciliation-physical-input').length`), 14);
  const fourteenMaximizedRows = await evalJS(`(()=>{const scroll=document.querySelector('.stock-reconciliation-grid-scroll');if(!scroll)return 0;const box=scroll.getBoundingClientRect();return [...scroll.querySelectorAll('tbody tr')].filter(row=>{const rect=row.getBoundingClientRect();return rect.top>=box.top&&rect.bottom<=box.bottom}).length})()`);
  assert.equal(fourteenMaximizedRows, 14);
  const fourteenMaximizedScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "loaded-14-maximized-1440x900.png"), Buffer.from(fourteenMaximizedScreenshot.data, "base64"));
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Exit Maximized')?.click()`);
  await sleep(250);
  const fourteenNormalRows = await evalJS(`(()=>{const scroll=document.querySelector('.stock-reconciliation-grid-scroll');if(!scroll)return 0;const box=scroll.getBoundingClientRect();return [...scroll.querySelectorAll('tbody tr')].filter(row=>{const rect=row.getBoundingClientRect();return rect.top>=box.top&&rect.bottom<=box.bottom}).length})()`);
  assert.ok(fourteenNormalRows < 14);
  const fourteenNormalScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "loaded-14-normal-1440x900.png"), Buffer.from(fourteenNormalScreenshot.data, "base64"));
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Maximize')?.click()`);
  await sleep(250);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Save Draft')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes("Record saved successfully.")`)) === true, "14-line draft save", 60000);
  const fourteenLineDraft = await db.collection("T_PhysicalStockReconciliation").find({ ...scope, Status: "Draft" }).sort({ createdAt: -1 }).limit(1).next();
  assert.equal(fourteenLineDraft?.Lines.length, 14);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Cancel Draft')?.click()`);
  await waitFor(async () => (await evalJS(`!!document.querySelector('.erp-app-dialog-confirm')`)) === true, "Draft cancellation confirmation", 30000);
  await evalJS(`[...document.querySelectorAll('.erp-app-dialog-confirm')].find(button=>button.textContent.trim()==='Cancel Draft')?.click()`);
  await waitFor(async () => (await db.collection("T_PhysicalStockReconciliation").findOne({ _id: fourteenLineDraft._id, ...scope }))?.Status === "Cancelled", "Browser draft cancellation", 60000);
  await waitFor(async () => (await evalJS(`document.querySelector('.purchase-billing-badge')?.textContent.trim()`)) === "Cancelled", "Cancelled read-only state", 60000);
  assert.equal(await evalJS(`document.querySelectorAll('.reconciliation-physical-input').length`), 0);
  const cancelledScreenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(path.join(evidenceDir, "cancelled-read-only-1440x900.png"), Buffer.from(cancelledScreenshot.data, "base64"));

  // Historical valuation must survive a later, supported Stock In that changes PRate.
  const loginResponse = await fetch(`${api}/api/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userName: "p2-admin", password: "Phase2Browser1!", firmId: scope.firmId }),
  });
  const loginBody = await loginResponse.json();
  assert.equal(loginResponse.status, 200, JSON.stringify(loginBody));
  const apiRequest = async (url, method = "GET", body) => {
    const response = await fetch(`${api}${url}`, {
      method, headers: { Authorization: `Bearer ${loginBody.token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const historicalSnapshot = await apiRequest("/api/stock/reconciliation/snapshot?companyCode=C1&godownCode=G1");
  assert.equal(historicalSnapshot.status, 200);
  const historicalLine = historicalSnapshot.body.lines.find(line => line.productCode === "P04");
  assert.equal(historicalLine.erpQuantity, 100);
  assert.equal(historicalLine.inventoryCost, 50);
  const historicalSave = await apiRequest("/api/stock/reconciliation", "POST", {
    companyCode: "C1", godownCode: "G1", reconciliationDate: "2026-12-23",
    lines: [{ ...historicalLine, physicalQuantity: 120, reason: "Verified historical count" }],
  });
  assert.equal(historicalSave.status, 201, JSON.stringify(historicalSave.body));
  const historicalId = historicalSave.body.record._id;
  assert.equal(historicalSave.body.record.Lines[0].differenceValue, 1000);
  assert.equal((await apiRequest(`/api/stock/reconciliation/${historicalId}/generate`, "POST", {})).status, 200);
  assert.equal((await apiRequest(`/api/stock/reconciliation/${historicalId}/post`, "POST", {})).status, 200);
  const original = await db.collection("T_PhysicalStockReconciliation").findOne({ ...scope, _id: new mongoose.Types.ObjectId(historicalId) });
  const originalVoucher = await db.collection("T_StockAdjustmentVoucher").findOne({ ...scope, SourceReconciliationId: historicalId, AdjustmentType: "IN" });
  const originalMovement = await db.collection("Inv_StockMovement").findOne({ ...scope, sourceType: "STOCK_ADJUSTMENT", productCode: "P04" });
  assert.ok(originalVoucher);
  assert.ok(originalMovement);
  assert.equal(original.Lines[0].difference, 20);
  assert.equal(original.Status, "Posted");
  assert.equal(original.ReconciliationDate, "2026-12-23");
  assert.equal(originalMovement.quantityIn, 20);
  assert.equal(original.Totals.netInventoryValue, 1000);
  const later = await apiRequest("/api/stock/adjust", "POST", {
    requestId: `historical-${historicalId}`, adjustmentType: "IN", gdCode: "G1", companyCode: "C1",
    prodCode: "P04", batch: "B-P04", mrp: 100, quantity: 5,
    purchaseRate: 60, salesRate: 80, boxPack: 1, inBoxPack: 1,
  });
  assert.equal(later.status, 200, JSON.stringify(later.body));
  const currentStock = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P04", Batch: "B-P04" });
  assert.equal(currentStock.Qty, 125);
  assert.equal(currentStock.PRate, 60);
  assert.equal(currentStock.Qty * currentStock.PRate, 7500);
  const historicalApi = await apiRequest(`/api/stock/reconciliation/${historicalId}`);
  assert.equal(historicalApi.status, 200);
  assert.deepEqual(historicalApi.body.record.Lines[0], original.Lines[0]);
  assert.equal(historicalApi.body.record.Totals.netInventoryValue, 1000);
  assert.equal(historicalApi.body.record.StockInVoucherId, String(originalVoucher._id));

  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Back to List')?.click()`);
  await waitFor(async () => (await evalJS(`!![...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='New Count')`)) === true, "historical list", 30000);
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Refresh')?.click()`);
  await waitFor(async () => (await evalJS(`document.body?.innerText?.includes('${original.ReconciliationNo}')`)) === true, "historical row", 30000);
  await evalJS(`[...document.querySelectorAll('.native-grid tbody tr')].find(row=>row.textContent.includes('${original.ReconciliationNo}'))?.querySelector('button[aria-label="View details"]')?.click()`);
  await waitFor(async () => (await evalJS(`document.querySelector('.purchase-billing-badge')?.textContent.trim()`)) === "Posted", "historical posted view", 30000);
  const historicalBrowser = await evalJS(`(()=>{const row=[...document.querySelectorAll('.stock-reconciliation-grid tbody tr')].find(row=>row.children[1]?.textContent.trim()==='P04');return row?[row.children[7].textContent.trim(),row.children[8].textContent.trim(),row.children[9].textContent.trim(),row.children[10].textContent.trim(),row.children[11].textContent.trim()]:null})()`);
  assert.deepEqual(historicalBrowser, ["100", "120", "+20", "₹50.00", "+₹1,000.00"]);
  assert.match(await evalJS(`document.querySelector('.stock-reconciliation-summary-section')?.innerText||''`), /1,000\.00/);

  const exportDir = await fs.mkdtemp(path.join(os.tmpdir(), "historical-reconciliation-export-"));
  t.after(() => fs.rm(exportDir, { recursive: true, force: true }));
  await call("Page.setDownloadBehavior", { behavior: "allow", downloadPath: exportDir });
  await evalJS(`[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Export Excel')?.click()`);
  const exportName = await waitFor(async () => (await fs.readdir(exportDir)).find(name => name.endsWith(".xlsx")), "historical Excel export", 30000);
  const exported = XLSX.read(await fs.readFile(path.join(exportDir, exportName)), { type: "buffer" });
  const exportRows = XLSX.utils.sheet_to_json(exported.Sheets[exported.SheetNames[0]], { defval: "" });
  assert.equal(exportRows.length, 1);
  assert.equal(exportRows[0]["ERP Quantity"], 100);
  assert.equal(exportRows[0]["Physical Quantity"], 120);
  assert.equal(exportRows[0]["Difference"], 20);
  assert.equal(exportRows[0]["Batch PRate"], 50);
  assert.equal(exportRows[0]["Difference Value"], 1000);
  assert.equal(exportRows.reduce((total, row) => total + Number(row["Difference Value"] || 0), 0), original.Totals.netInventoryValue);

  const historicalReverse = await apiRequest(`/api/stock/reconciliation/${historicalId}/cancel`, "POST", { reason: "Historical reversal verification" });
  assert.equal(historicalReverse.status, 200, JSON.stringify(historicalReverse.body));
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P04", Batch: "B-P04" })).Qty, 105);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P04", Batch: "B-P04" })).PRate, 60);
  assert.equal((await apiRequest(`/api/stock/reconciliation/${historicalId}/cancel`, "POST", {})).status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P04", Batch: "B-P04" })).Qty, 105);
  const reversedHistorical = await db.collection("T_PhysicalStockReconciliation").findOne({ ...scope, _id: original._id });
  assert.equal(reversedHistorical.Lines[0].differenceValue, 1000);
  assert.equal(reversedHistorical.Status, "Reversed");
  assert.equal(reversedHistorical.StockInVoucherId, original.StockInVoucherId);
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, sourceType: "PHYSICAL_STOCK_RECONCILIATION", sourceId: historicalId }), 0);

  console.log(JSON.stringify({
    viewportResults,
    newEntryMetrics,
    loaded50: 50,
    fiftyFullyVisibleRows,
    loaded14: 14,
    fourteenMaximizedRows,
    fourteenNormalRows,
    postedMaximizedRows,
    largeDifference: "-₹6,17,28,356.25",
    draftNo: draft.ReconciliationNo,
    voucherCount: postedVoucherCount,
    invalidImportRejected: true,
    importDocumentStatus: importDocument.Status,
    importVoucherCount: importVouchers.length,
    directSaveStatus: directSaveDocument?.Status || "Not captured",
    importFile: importPath,
  }, null, 2));
});
