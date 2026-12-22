import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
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

test("Purchase browser save, quantity edits and cancellation commit stock and accounting", { timeout: 300000 }, async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const backend = path.join(root, "backend");
  const poScreenshotDir = process.env.PO_SCREENSHOT_DIR || path.join(root, "output", "verification-screenshots", "po-runtime");
  await mkdir(poScreenshotDir, { recursive: true });
  process.env.BATCH5_VISUAL_EVIDENCE = poScreenshotDir;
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
    await db.collection("Mas_Company").insertMany([
      { ...scope, companyCode: "C1", code: "C1", companyName: "Purchase Company", name: "Purchase Company", isActive: true },
      { ...scope, companyCode: "C2", code: "C2", companyName: "Other Company", name: "Other Company", isActive: true },
    ]);
    const { insertedId: supplierId } = await db.collection("Mas_OtherAccount").insertOne({ ...scope, accountCode: "SUP-1", accountName: "Synthetic Supplier", accountGroup: "SUNDRY CREDITORS", isActive: true });
    await db.collection("Mas_Product").insertMany([
      { ...scope, productCode: "P-1", ProdCode: "P-1", productName: "Synthetic Product", ProdName: "Synthetic Product", companyId: "C1", companyCode: "C1", companyName: "Purchase Company", basicUnit: "PCS", defaultUnit: "BAG", boxPack: 30, inboxPack: 1, gst: 18, hsn: "1234", srateSelection: "MRP", salesRate: 30, purchaseRate: 28.0334444, mrp: 900, Rate_Per_Unit: 28.0334444, isActive: true, active: true },
      { ...scope, productCode: "P-2", ProdCode: "P-2", productName: "Second Synthetic Product", ProdName: "Second Synthetic Product", companyId: "C1", companyCode: "C1", companyName: "Purchase Company", basicUnit: "PCS", defaultUnit: "PCS", boxPack: 1, inboxPack: 1, gst: 18, hsn: "2345", salesRate: 30, purchaseRate: 28, mrp: 900, isActive: true, active: true },
      { ...scope, productCode: "P-3", ProdCode: "P-3", productName: "Other Company Product", ProdName: "Other Company Product", companyId: "C2", companyCode: "C2", companyName: "Other Company", basicUnit: "PCS", defaultUnit: "PCS", boxPack: 1, inboxPack: 1, gst: 18, hsn: "3456", salesRate: 30, purchaseRate: 28, mrp: 900, isActive: true, active: true },
    ]);
    await db.collection("Mas_Stock").insertOne({ ...scope, GDCode: "G1", ProdCode: "P-1", Batch: "BATCH-1", MRP: 900, PRate: 28.0334444, SRate: 30, Qty: 100, BoxPack: 30, InBoxPack: 1, IsLocked: "N" });
    await db.collection("Sys_DocumentCounter").insertOne({ ...scope, documentType: "PURCHASE", series: "PUR", value: 0 });
    await mongoose.disconnect();
    let apiLogs = "";
    apiProcess = spawn(process.execPath, ["server.js"], { cwd: backend, env: { ...process.env, MONGODB_URI: mongoUri, JWT_SECRET: "synthetic-local-only-secret-at-least-32-characters", CORS_ORIGINS: frontend, PORT: String(apiPort), BCRYPT_ONLY: "true", PURCHASE_ORDER_CONVERSION_ENABLED: "true", GRN_ENABLED: "true" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    apiProcess.stdout.on("data", chunk => { apiLogs = (apiLogs + chunk).slice(-6000); });
    apiProcess.stderr.on("data", chunk => { apiLogs = (apiLogs + chunk).slice(-6000); });
    apiProcess.on("error", error => { apiLogs = `${apiLogs}\n${error.stack || error.message}`.slice(-6000); });
    viteProcess = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(vitePort), "--strictPort"], { cwd: root, env: { ...process.env, VITE_API_ROOT: api }, stdio: "ignore", windowsHide: true });
    apiProcess.once("exit", code => console.log(`[purchase-browser] API child exited code=${code}`));
    try {
      await waitFor(async () => { try { return (await fetch(`${api}/health/ready`)).ok; } catch { return false; } }, "API/MongoDB", 120000);
    } catch (error) {
      throw new Error(`${error.message}; apiExit=${apiProcess.exitCode}; apiLogs=${apiLogs}`);
    }
    await waitFor(async () => { try { return (await fetch(frontend)).ok; } catch { return false; } }, "Vite");

    profile = await mkdtemp(path.join(tmpdir(), "erp-purchase-browser-"));
    chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe", ["--headless=new", "--disable-gpu", "--no-sandbox", `--remote-debugging-port=${chromePort}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore", windowsHide: true });
    const target = await waitFor(async () => { try { const targets = await (await fetch(`http://127.0.0.1:${chromePort}/json`, { signal: AbortSignal.timeout(1000) })).json(); return targets.find(item => item.type === "page"); } catch { return null; } }, "Chrome");
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let id = 0;
    const observedRequests = [];
    const browserErrors = [];
    const pending = new Map();
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === "Runtime.exceptionThrown") {
        const details = message.params.exceptionDetails;
        browserErrors.push(`${details.text}: ${details.exception?.description || ""}`);
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        browserErrors.push(message.params.args.map(argument => argument.value || argument.description || "").join(" "));
      }
      if (message.method === "Network.loadingFailed") {
        browserErrors.push(`${message.params.errorText}: ${message.params.requestId}`);
      }
      if (message.method === "Network.responseReceived" && message.params.response.status >= 400) {
        browserErrors.push(`${message.params.response.status} ${message.params.response.url}`);
      }
      if (message.method === "Network.requestWillBeSent" &&
          (message.params.request.url.includes("/purchase-orders") || message.params.request.url.includes("/grns"))) {
        observedRequests.push(JSON.stringify({
          url: message.params.request.url,
          method: message.params.request.method,
          postData: message.params.request.postData || "",
        }));
      }
      if (message.method === "Network.responseReceived" &&
          (message.params.response.url.includes("/purchase-orders") || message.params.response.url.includes("/grns") || message.params.response.url.includes("/api/purchase"))) {
        browserErrors.push(`WORKFLOW_RESPONSE ${message.params.response.status} ${message.params.response.url}`);
      }
      if (message.method === "Page.javascriptDialogOpening" &&
          (message.params.type === "alert" || (message.params.type === "confirm" && message.params.message.includes("delete this Purchase")))) {
        browserErrors.push(`BROWSER_DIALOG ${message.params.type}: ${message.params.message}`);
        void call("Page.handleJavaScriptDialog", { accept: true });
      }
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
    socket.onclose = () => {
      for (const { reject } of pending.values()) reject(new Error("Chrome DevTools connection closed."));
      pending.clear();
    };
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const callId = ++id;
      const timer = setTimeout(() => {
        pending.delete(callId);
        const expression = method === "Runtime.evaluate" ? `; expression=${String(params.expression || "").slice(0,240)}` : "";
        reject(new Error(`Chrome DevTools call timed out: ${method}${expression}`));
        }, method === "Page.navigate" || method === "Input.dispatchKeyEvent" ? 60000 :
          method === "Runtime.evaluate" && String(params.expression || "").includes("/api/reports/")
          ? 60000
          : 15000);
      pending.set(callId, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      socket.send(JSON.stringify({ id: callId, method, params }));
    });
    const evalJS = async expression => {
      const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    };
    const replaceInputValue = async (selector, value) => {
      await evalJS(`(() => { const input=document.querySelector(${JSON.stringify(selector)}); if(!input)throw new Error('Missing input: '+${JSON.stringify(selector)}); input.focus(); input.select?.(); })()`);
      await call("Input.insertText", { text: String(value) });
    };
    const selectOptionByLabel = async (labelText, value) => {
      const optionIndex = await evalJS(`(() => {
        const label=[...document.querySelectorAll('label')].find(element=>element.textContent.includes(${JSON.stringify(labelText)}));
        const select=label?.parentElement?.querySelector('select');
        if(!select)throw new Error('Missing '+${JSON.stringify(labelText)}+' selector.');
        select.focus();
        return [...select.options].findIndex(option=>option.value===${JSON.stringify(value)});
      })()`);
      if (optionIndex < 0) throw new Error(`Missing ${labelText} option ${value}.`);
      const selectedIndex = await evalJS(`(() => {
        const label=[...document.querySelectorAll('label')].find(element=>element.textContent.includes(${JSON.stringify(labelText)}));
        return label.parentElement.querySelector('select').selectedIndex;
      })()`);
      for (let index = selectedIndex; index < optionIndex; index += 1) {
        await call("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
        await call("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
      }
      await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await waitFor(() => evalJS(`(() => {
        const label=[...document.querySelectorAll('label')].find(element=>element.textContent.includes(${JSON.stringify(labelText)}));
        return label?.parentElement?.querySelector('select')?.value===${JSON.stringify(value)};
      })()`), `${labelText} selected`);
    };
    await call("Page.enable");
    await call("Runtime.enable");
    await call("Network.enable");
    await call("Page.navigate", { url: frontend });
    try {
      await waitFor(() => evalJS('!!document.querySelector(".landing-login")'), "landing login", 120000);
    } catch (error) {
      const state = await evalJS(`JSON.stringify({url:location.href,title:document.title,body:document.body?.innerText?.slice(0,1000),html:document.body?.innerHTML?.slice(0,2000)})`).catch(() => "unavailable");
      throw new Error(`${error.message}; page=${state}; browserErrors=${JSON.stringify(browserErrors)}`);
    }
    await evalJS(`document.querySelector(".landing-login").click()`);
    await waitFor(() => evalJS('!!document.querySelector("input[name=userName]")'), "login form");
    await evalJS(`document.querySelector('input[name=userName]').focus()`);
    await call("Input.insertText", { text: fixture });
    await evalJS(`document.querySelector('input[name=password]').focus()`);
    await call("Input.insertText", { text: "SyntheticBrowser1!" });
    await evalJS(`document.querySelector('input[name=password]').blur()`);
    try {
      await waitFor(() => evalJS('document.querySelectorAll("select[name=firmId] option").length > 1'), "firm options");
    } catch (error) {
      const state = await evalJS(`JSON.stringify({
        body: document.body?.innerText?.slice(0, 1200),
        userName: document.querySelector('input[name="userName"]')?.value,
        firmOptions: [...document.querySelectorAll('select[name="firmId"] option')].map(option => ({ value: option.value, text: option.textContent.trim() })),
        loading: document.querySelector('select[name="firmId"]')?.disabled
      })`).catch(() => "unavailable");
      const firms = await evalJS(`fetch(${JSON.stringify(`${api}/api/login/firms`)}, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userName: ${JSON.stringify(fixture)}, password: "SyntheticBrowser1!" })
      }).then(async response => ({ status: response.status, body: await response.json() }))`).catch(error => error.message);
      throw new Error(`${error.message}; page=${state}; directFirmsResponse=${JSON.stringify(firms)}; browserErrors=${JSON.stringify(browserErrors)}; apiLogs=${apiLogs}`);
    }
    await evalJS(`(() => { const e=document.querySelector('select[name=firmId]'); e.value='PURCHASE-FIRM'; e.dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('form').requestSubmit(); })()`);
    await waitFor(() => evalJS('!document.querySelector("input[name=userName]")'), "dashboard");

    try {
      await waitFor(() => evalJS(`!!document.querySelector('input[aria-label="Search modules"]')`), "module search", 90000);
      await evalJS(`(() => { const input=document.querySelector('input[aria-label="Search modules"]'); if(!input)return; const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set; setter?.call(input,"Purchase"); input.dispatchEvent(new Event("input",{bubbles:true})); })()`);
      await waitFor(() => evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].some(e=>e.textContent?.trim()==='Purchase')`), "Purchase search result", 90000);
      await evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(e=>e.textContent?.trim()==='Purchase')?.click()`);
    } catch (error) {
      const state = await evalJS(`JSON.stringify({url:location.href,title:document.title,body:document.body?.innerText?.slice(0,2000),buttons:[...document.querySelectorAll("button,a,[role=button]")].filter(e=>e.offsetParent).map(e=>e.textContent.trim()).slice(0,80)})`).catch(() => "unavailable");
      throw new Error(`${error.message}; page=${state}; browserErrors=${JSON.stringify(browserErrors)}; apiLogs=${apiLogs}`);
    }
    await evalJS(`[...document.querySelectorAll("button,a,[role=button],div,span")].find(e=>e.textContent?.trim()==='Purchase'&&e.offsetParent)?.click()`);
    await sleep(1000);
    await evalJS(`(() => { const el=[...document.querySelectorAll("button,a,[role=button],div,span")].find(e=>/New Purchase|Add Purchase/i.test(e.textContent?.trim())&&e.offsetParent); if(el)el.click(); })()`);
    await waitFor(() => evalJS('!!document.querySelector("[name=supplier]")'), "Purchase form");

    await evalJS(`(() => { for (const [name,value] of [['storageLocation','Main Godown'],['vouSer','PUR'],['company','C1'],['invoiceNumber','SUP-INV-1']]) { const e=document.querySelector('[name="'+name+'"]'); if(e){const proto=e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;if(setter)setter.call(e,value);e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))} } })()`);
    await evalJS(`(() => { const e=document.querySelector('.searchable-party-select input:not([type="hidden"])'); if(!e) throw new Error("Visible supplier combobox missing"); e.focus(); e.select(); })()`);
    await call("Input.insertText", { text: "Synthetic Supplier" });
    await waitFor(() => evalJS(`[...document.querySelectorAll('[role="option"]')].some(e=>e.textContent.includes("Synthetic Supplier"))`), "Supplier option");
    await evalJS(`[...document.querySelectorAll('[role="option"]')].find(e=>e.textContent.includes("Synthetic Supplier"))?.click()`);
    await waitFor(() => evalJS(`document.querySelector('input[type="hidden"][name="supplier"]')?.value === ${JSON.stringify(String(supplierId))}`), "supplier selected");

    await evalJS(`(() => { const e=document.querySelector('[data-purchase-product-index="0"]'); if(!e) throw new Error("Purchase product input missing"); e.focus(); e.select(); })()`);
    await call("Input.insertText", { text: "P-1" });
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await waitFor(() => evalJS('!!document.querySelector("[data-purchase-dropdown-row=\'0\']")'), "Purchase product dropdown");
    await evalJS(`document.querySelector("[data-purchase-dropdown-row='0']").dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`);
    const batchRow = `[...document.querySelectorAll('tr')].find(row => [...row.cells].some(cell => cell.textContent.trim() === 'BATCH-1'))`;
    await waitFor(() => evalJS(`!!(${batchRow})`), "existing Purchase batch");
    await evalJS(`(${batchRow}).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
    await waitFor(() => evalJS(`Number(document.querySelector('[data-purchase-field="mrp"][data-purchase-index="0"]')?.value) === 900`), "Purchase batch MRP");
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
    const renderedEntryStyles = await evalJS(`(() => {
      const visible = (element) => element && element.offsetParent !== null;
      const save = [...document.querySelectorAll('button')].find((element) => visible(element) && /(Save|Update)/i.test(element.textContent));
      const close = [...document.querySelectorAll('button')].find((element) => visible(element) && (/Close/i.test(element.textContent) || element.getAttribute('aria-label') === 'Close'));
      const title = document.querySelector('.sales-billing-title') || [...document.querySelectorAll('h2')].find((element) => /Purchase|Sales|Stock|Receipt/i.test(element.textContent));
      const input = document.querySelector('[data-purchase-field="quantity"][data-purchase-index="0"]');
      const addRow = [...document.querySelectorAll('button')].find((element) => visible(element) && /Add Row/i.test(element.textContent));
      const rowDelete = [...document.querySelectorAll('button')].find((element) => visible(element) && (
        element.classList.contains('billing-delete-row-button') ||
        element.classList.contains('billing-row-delete-button') ||
        element.classList.contains('grid-row-delete-button')
      ));
      const style = (element) => element ? (() => {
        const computed = getComputedStyle(element);
        return {
          background: computed.backgroundColor,
          color: computed.color,
          width: computed.width,
          height: computed.height,
          padding: computed.padding,
          borderRadius: computed.borderRadius,
          fontFamily: computed.fontFamily,
          fontSize: computed.fontSize,
          fontWeight: computed.fontWeight,
        };
      })() : null;
      return {
        save: save ? { ...style(save), className: save.className, text: save.textContent.trim() } : null,
        close: style(close),
        title: title ? { ...style(title), className: title.className, text: title.textContent.trim() } : null,
        input: style(input),
        addRow: addRow ? { ...style(addRow), className: addRow.className, text: addRow.textContent.trim() } : null,
        rowDelete: rowDelete ? { ...style(rowDelete), className: rowDelete.className, iconSize: rowDelete.querySelector('svg') ? getComputedStyle(rowDelete.querySelector('svg')).width : null } : null,
      };
    })()`);
    console.log("BATCH5_RENDERED_ENTRY " + JSON.stringify(renderedEntryStyles));
    assert.equal(renderedEntryStyles.rowDelete?.height, "28px", "Purchase grid Delete height");
    assert.equal(renderedEntryStyles.rowDelete?.width, "28px", "Purchase grid Delete width");
    assert.equal(renderedEntryStyles.rowDelete?.borderRadius, "6px", "Purchase grid Delete radius");
    assert.equal(renderedEntryStyles.rowDelete?.color, "rgb(220, 38, 38)", "Purchase grid Delete icon colour");
    if (process.env.BATCH5_VISUAL_EVIDENCE) {
      await mkdir(process.env.BATCH5_VISUAL_EVIDENCE, { recursive: true });
      const beforeSaveScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
      await writeFile(path.join(process.env.BATCH5_VISUAL_EVIDENCE, "purchase-entry-before-save.png"), Buffer.from(beforeSaveScreenshot.data, "base64"));
    }
    await evalJS(`(() => {
      const el=[...document.querySelectorAll("button")].find(e =>
        e.offsetParent &&
        e.classList.contains("purchase-header-save-invoice") &&
        /^(Save|Update)$/.test(e.textContent?.trim())
      );
      if(!el) throw new Error("Visible Purchase Save/Update button missing");
      el.click();
    })()`);
    await sleep(5000);
    await mongoose.connect(mongoUri);
    assert.equal(await mongoose.connection.db.collection("T_Pur_Header").countDocuments({ ...scope }), 1);
    if (process.env.BATCH5_VISUAL_EVIDENCE) {
      const afterSaveScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
      await writeFile(path.join(process.env.BATCH5_VISUAL_EVIDENCE, "purchase-entry-after-save.png"), Buffer.from(afterSaveScreenshot.data, "base64"));
    }
    const purchase = await mongoose.connection.db.collection("T_Pur_Header").findOne({ ...scope });
    const verifyPurchaseReports = async ({ quantity, active }) => {
      const gross = active ? Math.round(841.003332 * quantity / 30 * 100) / 100 : 0;
      const tax = active ? Math.round(gross * 0.18 * 100) / 100 : 0;
      const base = {
        distributorId: scope.distributorId,
        firmId: scope.firmId,
        fromDate: purchase.invoiceDate,
        toDate: purchase.invoiceDate,
        companyCode: "C1",
      };
      const companyParams = new URLSearchParams({
        ...base, reportLevel: "details", selectedSupplierCodes: "SUP-1",
        productWise: "no", withCreditNote: "no", includeTax: "yes", includeDiscount: "yes",
        actualInvoice: "no", discountDetails: "no",
      });
      const voucherParams = new URLSearchParams({
        ...base, actualInvoice: "no", reportLevel: "all", reportWith: "category",
        orderBy: "voucher", discountDetails: "no",
      });
      const productParams = new URLSearchParams({
        ...base, actualInvoice: "no", reportLevel: "all", reportWith: "company",
        orderBy: "productName", discountDetails: "no",
      });
      let reportToken;
      const fetchReport = async (path) => {
        if (!reportToken) {
            const login = await fetch(`${api}/api/login`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                userName: "purchase-browser-admin",
                password: "SyntheticBrowser1!",
                firmId: "PURCHASE-FIRM",
              }),
            });
            const loginBody = await login.json();
            assert.equal(login.status, 200, `/api/login: ${JSON.stringify(loginBody)}`);
            reportToken = loginBody.token;
            assert.ok(reportToken, "Disposable report verification token missing");
        }
        const response = await fetch(`${api}${path}`, {
            headers: { Authorization: `Bearer ${reportToken}` },
            signal: AbortSignal.timeout(45000),
        });
        const body = await response.json();
        assert.equal(response.status, 200, `${path}: ${JSON.stringify(body)}`);
        assert.equal(body.success, true, `${path}: ${JSON.stringify(body)}`);
        return body.data || [];
      };
      const companyRows = await fetchReport(`/api/reports/company-wise-purchase?${companyParams}`);
      const voucherRows = await fetchReport(`/api/reports/purchase-analysis?${voucherParams}`);
      const productRows = await fetchReport(`/api/reports/purchase-analysis?${productParams}`);
      for (const [reportId, rows, quantityKey, grossKey, taxKey, amountKey, seriesKey, numberKey] of [
        ["SP006", companyRows, "Qty", "GrossAmount", "TaxAmount", "NetAmount", "BillSeries", "BillNo"],
        ["SP007", voucherRows, "Qty", "Gross", "VatAmt", "Amount", "VouSeries", "VouNo"],
        ["SP008", productRows, "Qty", "Gross", "VatAmt", "Amount", "VouSeries", "VouNo"],
      ]) {
        assert.equal(rows.length, active ? 1 : 0, `${reportId}: ${JSON.stringify(rows)}`);
        if (!active) continue;
        assert.equal(String(rows[0][seriesKey]), String(purchase.vouSer), `${reportId}: ${JSON.stringify(rows[0])}`);
        assert.equal(Number(rows[0][numberKey]), Number(purchase.vouNo), `${reportId}: ${JSON.stringify(rows[0])}`);
        assert.equal(rows.reduce((sum, row) => sum + Number(row[quantityKey] || 0), 0), quantity, `${reportId}: ${JSON.stringify(rows)}`);
        assert.equal(rows.reduce((sum, row) => sum + Number(row[grossKey] || 0), 0), gross, `${reportId}: ${JSON.stringify(rows)}`);
        assert.equal(rows.reduce((sum, row) => sum + Number(row[taxKey] || 0), 0), tax, `${reportId}: ${JSON.stringify(rows)}`);
        const expectedAmount = gross + tax;
        assert.equal(rows.reduce((sum, row) => sum + Number(row[amountKey] || 0), 0), expectedAmount, `${reportId}: ${JSON.stringify(rows)}`);
      }
    };
    const stock = await mongoose.connection.db.collection("Mas_Stock").findOne({ ...scope, ProdCode: "P-1", GDCode: "G1", Batch: "BATCH-1", MRP: 900 });
    assert.equal(purchase.items[0].purchaseUnitBasis.rateBasis, "SELECTED");
    assert.equal(purchase.items[0].purchaseUnitBasis.factor, 30);
    assert.equal(purchase.items[0].purchaseUnitBasis.enteredQuantity, 1);
    assert.ok(Math.abs(purchase.items[0].purchaseUnitBasis.enteredRate - 841.003332) < 0.000001);
    assert.equal(Number(purchase.items[0].quantity), 30);
    assert.ok(Math.abs(Number(purchase.items[0].purRate) - 28.0334444) < 0.000001);
    assert.equal(Number(purchase.grossAmount), 841);
    await verifyPurchaseReports({ quantity: 30, active: true });
    assert.equal(Number(stock.Qty), 130);
    const purchasePayload = JSON.parse(observedRequests[0]);
    assert.equal(purchasePayload.purchaseUnitVersion, 1);
    assert.equal(purchasePayload.items[0].unitId, "BAG");
    assert.equal(purchasePayload.items[0].purchaseUnitBasis.rateBasis, "SELECTED");
    assert.equal(purchasePayload.items[0].purchaseUnitBasis.enteredRate, 841.003332);
    const posting = { ...scope, sourceType: "PURCHASE", sourceId: String(purchase._id) };
    const movement = await mongoose.connection.db.collection("Inv_StockMovement").findOne(posting);
    const journal = await mongoose.connection.db.collection("Acc_Journal").findOne(posting);
    assert.equal(movement.quantityIn, 30);
    assert.equal(journal.lines.find(({ accountCode }) => accountCode === "SUP-1").credit, purchase.netAmt);

    const editButton = `document.querySelector('.is-purchase tbody button[title="Edit"]')`;
    const quantityInput = `document.querySelector('[data-purchase-field="quantity"][data-purchase-index="0"]')`;
    await evalJS(`document.querySelector('.purchase-billing-page .erp-form-cancel-button')?.click()`);
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitFor(() => evalJS(`!!(${editButton})`), "saved Purchase list");
    const renderedListStyles = await evalJS(`(async () => {
      await document.fonts.ready;
      const list = document.querySelector('.erp-transaction-list-page.is-purchase');
      const table = list?.querySelector('table');
      const header = table?.querySelector('thead th');
      const cell = table?.querySelector('tbody td');
      const action = table?.querySelector('tbody td:last-child button');
      const style = (element) => {
        if (!element) return null;
        const computed = getComputedStyle(element);
        return {
          height: computed.height,
          padding: computed.padding,
          fontSize: computed.fontSize,
          fontFamily: computed.fontFamily,
          background: computed.backgroundColor,
          color: computed.color,
          rectHeight: element.getBoundingClientRect().height,
        };
      };
      const interFaces = [...document.fonts]
        .filter((face) => face.family.replace(/["']/g, "").toLowerCase() === "inter")
        .map((face) => ({ status: face.status, weight: face.weight }));
      const actionButtons = [...(table?.querySelectorAll('tbody td:last-child button') || [])].map((button) => ({
        title: button.title,
        ...style(button),
      }));
      return {
        padding: getComputedStyle(list).padding,
        margin: getComputedStyle(list).margin,
        title: style(list.querySelector('.ts-sales-page-header h1')),
        search: style(list.querySelector('.ts-reference-list-search')),
        tableHeader: style(header),
        tableCell: style(cell),
        tableRow: style(table?.querySelector('tbody tr')),
        searchInput: style(list.querySelector('.ts-reference-list-search > input')),
        rowAction: style(action),
        actionButtons,
        footer: style(list.querySelector('.ts-grid-footer')),
        interFaces,
        interAvailable: document.fonts.check("12px Inter"),
      };
    })()`);
    console.log("BATCH5_RENDERED_LIST " + JSON.stringify(renderedListStyles));
    if (process.env.BATCH5_VISUAL_EVIDENCE) {
      const listScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
      await writeFile(path.join(process.env.BATCH5_VISUAL_EVIDENCE, "purchase-list.png"), Buffer.from(listScreenshot.data, "base64"));
    }
    assert.equal(renderedListStyles.padding, "8px 12px");
    assert.equal(renderedListStyles.margin, "8px 10px");
    assert.equal(renderedListStyles.tableHeader.height, "32px");
    assert.equal(renderedListStyles.tableCell.height, "36px");
    assert.equal(renderedListStyles.tableCell.rectHeight, 36);
    assert.equal(renderedListStyles.tableRow.rectHeight, 36);
    assert.equal(renderedListStyles.rowAction.height, "28px");
    assert.equal(renderedListStyles.searchInput.fontSize, "12px");
    assert.ok(renderedListStyles.interFaces.some((face) => face.status === "loaded"), "Inter font face must be loaded in the browser");
    assert.ok(renderedListStyles.actionButtons.some((button) => button.title === "Edit" && button.color === "rgb(180, 83, 9)"), "Edit action color");
    assert.ok(renderedListStyles.actionButtons.some((button) => button.title === "Delete" && button.color === "rgb(220, 38, 38)"), "Delete action color");
    await call("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
    for (const [originalQuantity, enteredQuantity, closing] of [[1, 2, 160], [2, 1, 130]]) {
      await evalJS(`document.querySelector('.purchase-billing-page .erp-form-cancel-button')?.click()`);
      await waitFor(() => evalJS(`!!(${editButton})`), "saved Purchase edit action");
      await evalJS(`(${editButton}).click()`);
      await waitFor(() => evalJS(`Number((${quantityInput})?.value) === ${originalQuantity}`), "saved Purchase quantity on reopen");
      await evalJS(`(${quantityInput}).focus(); (${quantityInput}).select()`);
      await call("Input.insertText", { text: String(enteredQuantity) });
      await evalJS(`[...document.querySelectorAll('button')].find(button => button.offsetParent && button.classList.contains('purchase-header-save-invoice') && /^(Save|Update)$/.test(button.textContent.trim())).click()`);
      await waitFor(async () => (await mongoose.connection.db.collection("Mas_Stock").findOne({ _id: stock._id })).Qty === closing, `persisted stock ${closing}`);
      const edited = await mongoose.connection.db.collection("T_Pur_Header").findOne({ _id: purchase._id });
      assert.equal(edited.items[0].purchaseUnitBasis.enteredQuantity, enteredQuantity);
      assert.equal((await mongoose.connection.db.collection("Inv_StockMovement").findOne(posting)).quantityIn, enteredQuantity * 30);
      await verifyPurchaseReports({
        quantity: enteredQuantity * 30,
        active: true,
      });
    }
    await evalJS(`document.querySelector('.purchase-billing-page .erp-form-cancel-button')?.click()`);
    const deleteButton = `document.querySelector('.is-purchase tbody button[title="Delete"]')`;
    await waitFor(() => evalJS(`!!(${deleteButton})`), "saved Purchase cancellation action");
    await evalJS(`setTimeout(() => (${deleteButton}).click(), 0)`);
    await waitFor(() => evalJS(`!!document.querySelector('.erp-app-dialog-confirm')`), "custom ERP delete confirmation");
    await evalJS(`document.querySelector('.erp-app-dialog-confirm')?.click()`);
    await sleep(1500);
    console.log("NORMAL_PURCHASE_CANCEL_DIAGNOSTIC " + JSON.stringify({
      stock: await mongoose.connection.db.collection("Mas_Stock").findOne({ _id: stock._id }),
      purchase: await mongoose.connection.db.collection("T_Pur_Header").findOne({ _id: purchase._id }),
      movements: await mongoose.connection.db.collection("Inv_StockMovement").find(posting).toArray(),
    }));
    await waitFor(async () => (await mongoose.connection.db.collection("Mas_Stock").findOne({ _id: stock._id })).Qty === 100, "persisted cancellation stock");
    const cancellation = await mongoose.connection.db.collection("Inv_StockMovement").findOne({ ...posting, sourceType: "PURCHASE_CANCEL" });
    assert.equal(cancellation.quantityOut, 30);
    assert.equal((await mongoose.connection.db.collection("T_Pur_Header").findOne({ _id: purchase._id })).isActive, false);
    await verifyPurchaseReports({ quantity: 0, active: false });
    await waitFor(() => evalJS(`!!document.querySelector('.erp-app-dialog-confirm')`), "normal Purchase deletion success dialog", 5000).catch(() => {});
    await evalJS(`[...document.querySelectorAll('.erp-app-dialog-confirm')].find(button => button.textContent.trim() === 'OK')?.click()`);
    await sleep(300);
    await evalJS(`document.querySelector('button[aria-label="Open Dashboard"]')?.click()`);
    await waitFor(() => evalJS(`!!document.querySelector('input[aria-label="Search modules"]')`), "Dashboard module search after Normal Purchase cancellation");
    await evalJS(`(() => { const input=document.querySelector('input[aria-label="Search modules"]'); if(!input)return; const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set; setter?.call(input,"Purchase Order"); input.dispatchEvent(new Event("input",{bubbles:true})); })()`);
    await waitFor(() => evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].some(button => button.textContent.trim() === 'Purchase Order')`), "Purchase Order search result");
    await evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button => button.textContent.trim() === 'Purchase Order')?.click()`);
    try {
      await waitFor(() => evalJS(`!![...document.querySelectorAll('h2')].find(element => element.textContent.trim() === 'Purchase Order List') || !![...document.querySelectorAll('*')].find(element => element.textContent?.trim() === 'Purchase Order List')`), "Purchase Order list");
    } catch (error) {
      const state = await evalJS(`JSON.stringify({ url:location.href, body:document.body?.innerText?.slice(0,2000), buttons:[...document.querySelectorAll('button,a,[role=button]')].filter(element=>element.offsetParent).map(element=>element.textContent.trim()).slice(0,80) })`).catch(() => "unavailable");
      throw new Error(`${error.message}; page=${state}; browserErrors=${JSON.stringify(browserErrors)}; apiLogs=${apiLogs}`);
    }
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.includes('New Purchase Order'))?.click()`);
    await waitFor(() => evalJS(`!!document.querySelector('.purchase-billing-page') && !![...document.querySelectorAll('label')].find(label => label.textContent.includes('Supplier'))`), "Purchase Order entry");

    await waitFor(() => evalJS(`(() => {
      const hasOption=(labelText,value)=>{
        const label=[...document.querySelectorAll('label')].find(element=>element.textContent.includes(labelText));
        return [...(label?.parentElement?.querySelector('select')?.options||[])].some(option=>option.value===value);
      };
      return hasOption('Supplier','SUP-1') && hasOption('Company','C1') && hasOption('Godown','G1');
    })()`), "Purchase Order supplier, company and godown lookup options");
    await selectOptionByLabel("Supplier", "SUP-1");
    await selectOptionByLabel("Company", "C1");
    await selectOptionByLabel("Godown", "G1");
    await waitFor(() => evalJS(`!!document.querySelector('.po-product-search')`), "PO inline product field");
    await evalJS(`(() => {
      const input=document.querySelector('.po-product-search');
      if(!input)return;
      input.scrollIntoView({block:'center'});
      input.focus();
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set;
      setter?.call(input,'P-1');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await waitFor(() => evalJS(`!!document.querySelector('.po-inline-product-dropdown')`), "PO inline product dropdown");
    const setPoProductSearch = query => evalJS(`(() => {
      const input=document.querySelector('.po-product-search');
      if(!input)return;
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
      setter.call(input,${JSON.stringify(query)});
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await waitFor(() => evalJS(`(() => {
      const dropdown=document.querySelector('.po-inline-product-dropdown');
      return dropdown?.getAttribute('aria-busy') === 'false' && dropdown.querySelectorAll('button[role="option"]').length === 1;
    })()`), "single company-matched PO product result");
    await setPoProductSearch("P-");
    await waitFor(() => evalJS(`(() => {
      const dropdown=document.querySelector('.po-inline-product-dropdown');
      return dropdown?.getAttribute('aria-busy') === 'false' && dropdown.querySelectorAll('button[role="option"]').length === 2;
    })()`), "multiple PO product search results");
    await setPoProductSearch("P-3");
    await waitFor(() => evalJS(`(() => {
      const dropdown=document.querySelector('.po-inline-product-dropdown');
      return dropdown?.getAttribute('aria-busy') === 'false' && dropdown.querySelectorAll('button[role="option"]').length === 0;
    })()`), "company-filtered PO product search with no results");
    await setPoProductSearch("P-1");
    await waitFor(() => evalJS(`(() => {
      const dropdown=document.querySelector('.po-inline-product-dropdown');
      return dropdown?.getAttribute('aria-busy') === 'false' && dropdown.querySelectorAll('button[role="option"]').length === 1;
    })()`), "PO product result restored after empty search");
    const poDropdownGeometry = await evalJS(`(() => {
      const input=document.querySelector('.po-product-search')?.getBoundingClientRect();
      const dropdown=document.querySelector('.po-inline-product-dropdown')?.getBoundingClientRect();
      return input && dropdown ? { inputBottom:input.bottom, dropdownTop:dropdown.top, dropdownBottom:dropdown.bottom, viewportHeight:window.innerHeight } : null;
    })()`);
    assert.ok(poDropdownGeometry && poDropdownGeometry.dropdownTop >= poDropdownGeometry.inputBottom, `PO product results should open below the search field when space is available: ${JSON.stringify(poDropdownGeometry)}`);
    await waitFor(() => evalJS(`(() => {
      const dropdown=document.querySelector('.po-inline-product-dropdown');
      const firstProduct=dropdown?.querySelector('button[role="option"] span:first-child');
      return dropdown?.getAttribute('aria-busy') === 'false' && firstProduct?.textContent.trim() === 'P-1';
    })()`), "PO product search result");
    const poInlineDropdownScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(path.join(poScreenshotDir, "po-inline-product-dropdown.png"), Buffer.from(poInlineDropdownScreenshot.data, "base64"));
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await waitFor(() => evalJS(`(() => {
      const search=document.querySelector('.po-product-search');
      const batchPicker=document.querySelector('.po-batch-picker');
      return search?.value.includes('Synthetic Product') && batchPicker && !batchPicker.disabled;
    })()`), "PO product selection");

    await evalJS(`(() => {
      const batchButton=[...document.querySelectorAll('.po-batch-picker')].find(button => button.offsetParent);
      batchButton?.click();
    })()`);
    await waitFor(() => evalJS(`!!document.querySelector('.po-purchase-batch-modal')`), "PO Batch Details modal");
    const poBatchScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(path.join(poScreenshotDir, "po-batch-existing.png"), Buffer.from(poBatchScreenshot.data, "base64"));
    await evalJS(`[...document.querySelectorAll('.po-batch-tabs button')].find(button => button.textContent.trim() === 'New Batch')?.click()`);
    await waitFor(() => evalJS(`!!document.querySelector('.po-prospective-batch')`), "PO New Batch tab");
    const poNewBatchScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(path.join(poScreenshotDir, "po-batch-new.png"), Buffer.from(poNewBatchScreenshot.data, "base64"));
    await evalJS(`[...document.querySelectorAll('.po-batch-tabs button')].find(button => button.textContent.trim() === 'Existing Batch')?.click()`);
    await waitFor(() => evalJS(`!![...document.querySelectorAll('.po-batch-table-wrap tbody tr')].length`), "PO existing batch row");
    await evalJS(`[...document.querySelectorAll('.po-batch-table-wrap tbody tr')][0]?.click()`);
    await waitFor(() => evalJS(`!document.querySelector('.po-purchase-batch-modal')`), "PO batch modal close");
    await evalJS(`(() => {
      const setInput=(labelText,value)=>{
        const input=[...document.querySelectorAll('input')].find(element=>element.getAttribute('aria-label')===labelText);
        if(!input)return;
        const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
        setter?.call(input,String(value));
        input.dispatchEvent(new Event('input',{bubbles:true}));
      };
      setInput('Order quantity row 1',100);
      setInput('Free quantity row 1',0);
      setInput('Purchase rate row 1',28.0334444);
      setInput('Discount row 1',0);
      setInput('GST row 1',18);
    })()`);
    await sleep(300);
    const poRowsScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(path.join(poScreenshotDir, "po-populated-row-summary.png"), Buffer.from(poRowsScreenshot.data, "base64"));
    const poSaveRect = await evalJS(`(() => { const button=[...document.querySelectorAll('.purchase-billing-header-actions button')].find(element => /Save Draft|Update Draft/.test(element.textContent)); if(!button)return null; button.scrollIntoView({block:'center'}); const rect=button.getBoundingClientRect(); return {x:rect.left+rect.width/2,y:rect.top+rect.height/2}; })()`);
    if (!poSaveRect) throw new Error("PO Save Draft button bounds unavailable.");
    console.log("PO_SAVE_DOM " + JSON.stringify(await evalJS(`(() => {
      const button=[...document.querySelectorAll('.purchase-billing-header-actions button')].find(element=>/Save Draft|Update Draft/.test(element.textContent));
      const form=button?.closest('form');
      return {disabled:button?.disabled, text:button?.textContent, rect:button?.getBoundingClientRect()?.toJSON(), validity:form ? [...form.elements].map(element=>({name:element.name,tag:element.tagName,value:element.value,disabled:element.disabled,required:element.required,valid:element.checkValidity?.(),validationMessage:element.validationMessage})) : [], formValid:form?.checkValidity()};
    })()`)));
    await call("Input.dispatchMouseEvent", { type: "mousePressed", x: poSaveRect.x, y: poSaveRect.y, button: "left", clickCount: 1 });
    await call("Input.dispatchMouseEvent", { type: "mouseReleased", x: poSaveRect.x, y: poSaveRect.y, button: "left", clickCount: 1 });
    await sleep(2000);
    console.log("PO_SAVE_DIAGNOSTIC " + JSON.stringify(await evalJS(`({
      body:document.body?.innerText?.slice(-2500),
      error:[...document.querySelectorAll('[role="alert"]')].map(element=>element.textContent),
      title:[...document.querySelectorAll('h2')].map(element=>element.textContent),
      poNumber:document.querySelector('[aria-label="Combined Purchase Order number"]')?.value
    })`)));
    console.log("PO_REQUESTS " + JSON.stringify(observedRequests));
    console.log("PO_DB_DIAGNOSTIC " + JSON.stringify({ count: await mongoose.connection.db.collection("T_PurchaseOrder").countDocuments({ ...scope }), records: await mongoose.connection.db.collection("T_PurchaseOrder").find({ ...scope }).toArray() }));
    await waitFor(() => evalJS(`[...document.querySelectorAll('*')].some(element => element.textContent?.includes('PO/') && element.textContent?.includes('Assigned on save') === false)`), "saved PO details");
    const poSavedScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(path.join(poScreenshotDir, "po-saved-details.png"), Buffer.from(poSavedScreenshot.data, "base64"));
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Submit for Approval')?.click()`);
    await sleep(1500);
    console.log("PO_SUBMIT_DIAGNOSTIC " + JSON.stringify(await evalJS(`({
      body:document.body?.innerText?.slice(-1800),
      buttons:[...document.querySelectorAll('button')].map(button=>button.textContent.trim()).filter(Boolean),
      alerts:[...document.querySelectorAll('[role="alert"]')].map(element=>element.textContent)
    })`)));
    console.log("PO_SUBMIT_DB " + JSON.stringify(await mongoose.connection.db.collection("T_PurchaseOrder").find({ distributorId:"PURCHASE-DIST", firmId:"PURCHASE-FIRM" }).toArray()));
    await waitFor(() => evalJS(`[...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Approve')`), "PO approve action");
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Approve')?.click()`);
    await sleep(1500);
    console.log("PO_APPROVE_DIAGNOSTIC " + JSON.stringify(await evalJS(`({body:document.body?.innerText?.slice(-1800),buttons:[...document.querySelectorAll('button')].map(button=>button.textContent.trim()).filter(Boolean),alerts:[...document.querySelectorAll('[role="alert"]')].map(element=>element.textContent)})`)));
    console.log("PO_APPROVE_DB " + JSON.stringify(await mongoose.connection.db.collection("T_PurchaseOrder").find({ distributorId:"PURCHASE-DIST", firmId:"PURCHASE-FIRM" }).toArray()));
    await waitFor(() => evalJS(`!![...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Convert to Purchase') || document.body?.innerText?.includes('Approved / Not Purchased')`), "PO approved");
    const poApprovedScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(path.join(poScreenshotDir, "po-approved-details.png"), Buffer.from(poApprovedScreenshot.data, "base64"));
    await evalJS(`(() => { const input=document.querySelector('input[aria-label="Search modules"]'); if(!input)return; const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set; setter?.call(input,"Goods Receipt Note"); input.dispatchEvent(new Event("input",{bubbles:true})); })()`);
    await waitFor(() => evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].some(button => button.textContent.trim() === 'Goods Receipt Note')`), "Goods Receipt Note search result");
    await evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button => button.textContent.trim() === 'Goods Receipt Note')?.click()`);
    await waitFor(() => evalJS(`document.body?.innerText?.includes('Goods Receipt Note') && !document.body?.innerText?.includes('Preview - Backend Disabled')`), "real Goods Receipt Note entry");
    await sleep(500);
    console.log("GRN_BROWSER_ENTRY " + JSON.stringify(await evalJS(`({body:document.body?.innerText?.slice(-2200), selects:[...document.querySelectorAll('.purchase-billing-card select')].map(select=>({text:select.closest('.labeled-input')?.textContent,options:[...select.options].map(option=>option.text)})), numbers:[...document.querySelectorAll('.purchase-billing-card input[type="number"]')].length})`)));
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'New GRN')?.click()`);
    await waitFor(() => evalJS(`!!document.querySelector('.grn-entry-page [data-testid="grn-po-reference"]')`), "GRN entry form");
    await waitFor(() => evalJS(`(() => {
      const button=document.querySelector('button[aria-label="Search eligible Purchase Orders"]');
      return button && !button.disabled;
    })()`), "enabled GRN Purchase Order picker action");
    await evalJS(`document.querySelector('button[aria-label="Search eligible Purchase Orders"]')?.click()`);
    const grnPoSelect = `.grn-po-picker-row button[aria-label="Select Purchase Order PO/1"]`;
    await waitFor(() => evalJS(`!!document.querySelector('.grn-po-picker[role="dialog"]')`), "GRN Purchase Order picker");
    try {
      await waitFor(() => evalJS(`!!document.querySelector(${JSON.stringify(grnPoSelect)}) && !document.querySelector(${JSON.stringify(grnPoSelect)})?.disabled`), "eligible GRN Purchase Order option");
    } catch (error) {
      console.log("GRN_PO_PICKER_TIMEOUT " + JSON.stringify({
        picker: await evalJS(`document.querySelector('.grn-po-picker')?.innerText`),
        requests: observedRequests.filter(item => item.includes("/grns/eligible-purchase-orders")),
        po: await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ ...scope, poSeries: "PO", poNumber: 1 }, { projection: { approvalStatus: 1, fulfillmentStatus: 1, supplierCode: 1, companyCode: 1, godownCode: 1 } }),
      }));
      throw error;
    }
    await evalJS(`document.querySelector(${JSON.stringify(grnPoSelect)})?.click()`);
    try {
      await waitFor(() => evalJS(`document.querySelector('[data-testid="grn-po-reference"]')?.value === 'PO/1' && document.querySelectorAll('[data-testid^="grn-paid-"]').length > 0`), "GRN Purchase Order details and product rows");
    } catch (error) {
      console.log("GRN_PO_SELECTION_TIMEOUT " + JSON.stringify({
        selected: await evalJS(`document.querySelector('[data-testid="grn-po-reference"]')?.value`),
        status: await evalJS(`document.body?.innerText?.slice(-1000)`),
        requests: observedRequests.filter(item => item.includes("/purchase-orders/") || item.includes("/grns")),
        browserErrors,
      }));
      throw error;
    }
    const grnSelectionDiagnostic = await evalJS(`({body:document.body?.innerText?.slice(-1400),selected:document.querySelector('[data-testid="grn-po-reference"]')?.value,rows:document.querySelectorAll('[data-testid^="grn-paid-"]').length,error:document.querySelector('[data-testid="grn-error"]')?.innerText})`);
    console.log("GRN_PO_SELECTION " + JSON.stringify(grnSelectionDiagnostic));
    if (!grnSelectionDiagnostic.rows) throw new Error(`GRN receipt line grid did not render: ${JSON.stringify(grnSelectionDiagnostic)}; requests=${JSON.stringify(observedRequests.filter(item => item.includes("/purchase-orders/") || item.includes("/grns")))}; browserErrors=${JSON.stringify(browserErrors)}`);
    await waitFor(() => evalJS(`!!document.querySelector('[data-testid="grn-paid-0"]') && !!document.querySelector('[data-testid="grn-free-0"]')`), "GRN receipt quantity inputs");
    await evalJS(`(() => {
      const inputs=[document.querySelector('[data-testid="grn-paid-0"]'),document.querySelector('[data-testid="grn-free-0"]')];
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
      if(inputs[0]){setter?.call(inputs[0],'35');inputs[0].dispatchEvent(new Event('input',{bubbles:true}));}
    })()`);
    const grnDraftEntryScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(path.join(poScreenshotDir, "grn-draft-entry.png"), Buffer.from(grnDraftEntryScreenshot.data, "base64"));
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.includes('Save Draft'))?.click()`);
    await waitFor(async () => (await mongoose.connection.db.collection("T_GRN").countDocuments({ ...scope })) === 1, "browser persisted Draft GRN");
    const draftAllocation = await mongoose.connection.db.collection("T_GRNReceiptAllocation").findOne({ ...scope });
    assert.equal(Number(draftAllocation?.paidBasicQuantity), 35);
    assert.equal(Number(draftAllocation?.freeBasicQuantity), 0);
    await evalJS(`([...document.querySelectorAll('.grn-details-page button')].find(button => button.textContent.trim() === 'Back to List'))?.click()`);
    await waitFor(() => evalJS(`!!document.querySelector('.grn-preview-page')`), "GRN list after draft save");
    await waitFor(() => evalJS(`!!document.querySelector('.grn-preview-page button[aria-label="Edit record"]')`), "Draft GRN edit action");
    await evalJS(`document.querySelector('.grn-preview-page button[aria-label="Edit record"]')?.click()`);
    await waitFor(() => evalJS(`document.querySelector('[data-testid="grn-paid-0"]')?.value === '35'`), "reopened GRN draft quantity");
    await evalJS(`(() => {
      const input=document.querySelector('[data-testid="grn-paid-0"]');
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
      if(input){setter?.call(input,'40');input.dispatchEvent(new Event('input',{bubbles:true}));}
    })()`);
    await waitFor(() => evalJS(`document.querySelector('[data-testid="grn-paid-0"]')?.value === '40'`), "edited GRN draft quantity");
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Update Draft')?.click()`);
    try {
      await waitFor(async () => Number((await mongoose.connection.db.collection("T_GRNReceiptAllocation").findOne({ ...scope }))?.paidBasicQuantity) === 40, "browser updated Draft GRN allocation");
    } catch (error) {
      console.log("GRN_DRAFT_UPDATE_TIMEOUT " + JSON.stringify({
        body: await evalJS("document.body?.innerText?.slice(-1800)"),
        allocation: await mongoose.connection.db.collection("T_GRNReceiptAllocation").findOne({ ...scope }),
        requests: observedRequests.filter(item => item.includes("/grns")),
        browserErrors,
      }));
      throw error;
    }
    assert.equal((await mongoose.connection.db.collection("T_GRN").findOne({ ...scope }))?.status, "Draft");
    await waitFor(() => evalJS(`[...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Approve')`), "GRN approve action after update");
    const grnDraftDetailsScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(path.join(poScreenshotDir, "grn-draft-details.png"), Buffer.from(grnDraftDetailsScreenshot.data, "base64"));
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Approve')?.click()`);
    await waitFor(async () => (await mongoose.connection.db.collection("T_GRN").findOne({ ...scope }))?.status === "Approved", "browser approved GRN");
    const grnApprovedScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(path.join(poScreenshotDir, "grn-approved-working-details.png"), Buffer.from(grnApprovedScreenshot.data, "base64"));
    await waitFor(() => evalJS(`[...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Convert to Purchase')`), "GRN conversion action");
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Convert to Purchase')?.click()`);
    const purchaseEntryReady = `document.querySelector('input[data-purchase-product-index="0"]')?.value?.includes('P-1 - Synthetic Product') && document.querySelector('.purchase-billing-badge')?.textContent.trim() === 'New GRN-linked Purchase' && !!document.querySelector('.purchase-link-banner')`;
    await waitFor(() => evalJS(`(${purchaseEntryReady}) || document.querySelector('#erp-discard-dialog-title')?.textContent.trim() === 'Unsaved changes'`), "GRN conversion routing");
    const conversionExitPrompt = await evalJS(`document.querySelector('#erp-discard-dialog-title')?.textContent.trim() === 'Unsaved changes'`);
    assert.equal(conversionExitPrompt, false, "clean approved GRN conversion must not prompt to discard changes");
    try {
      await waitFor(() => evalJS(`(${purchaseEntryReady})`), "GRN details loaded into Purchase Entry");
    } catch (error) {
      console.log("GRN_CONVERSION_TIMEOUT " + JSON.stringify({
        body: await evalJS("document.body?.innerText?.slice(-2400)"),
        alerts: await evalJS(`[...document.querySelectorAll('[role="alert"]')].map(element => element.textContent)`),
        requests: observedRequests.filter(item => item.includes("/grns/") || item.includes("/purchase-orders/product-lookup")),
        browserErrors,
      }));
      throw error;
    }
    assert.equal(await evalJS(`document.querySelector('.purchase-billing-page tbody tr select')?.value`), "PCS");
    assert.equal(await evalJS(`document.querySelector('select[name="company"]')?.disabled`), true);
    assert.equal(await evalJS(`document.querySelector('select[name="storageLocation"]')?.disabled`), true);
    assert.equal(await evalJS(`document.querySelector('input[data-purchase-product-index="0"]')?.readOnly`), true);
    assert.equal(await evalJS(`[...document.querySelectorAll('.purchase-billing-page .billing-toolbar-button')].some(button => button.textContent.includes('Add Product') && button.disabled)`), true);
    assert.equal(Number(await evalJS(`document.querySelector('[data-purchase-field="quantity"][data-purchase-index="0"]')?.value`)), 40);
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Confirm batch')?.click()`);
    await waitFor(() => evalJS(`[...document.querySelectorAll('h2')].some(heading => heading.textContent.trim() === 'Batch Details')`), "GRN Purchase Batch Details modal");
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Existing Batch')?.click()`);
    const grnBatchRow = `[...document.querySelectorAll('tr')].find(row => [...row.cells].some(cell => cell.textContent.trim() === 'BATCH-1'))`;
    await waitFor(() => evalJS(`!!(${grnBatchRow})`), "existing Purchase batch for GRN-linked entry");
    await evalJS(`(${grnBatchRow}).dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`);
    await waitFor(() => evalJS(`![...document.querySelectorAll('h2')].some(heading => heading.textContent.trim() === 'Batch Details')`), "GRN Purchase batch confirmation");
    await waitFor(() => evalJS(`Number(document.querySelector('[data-purchase-field="mrp"][data-purchase-index="0"]')?.value) === 900`), "GRN Purchase selected batch MRP");
    for (const [width, height] of [[1366, 768], [1440, 900], [1920, 1080]]) {
      await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      const screenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
      const filename = width === 1440
        ? "purchase-entry-from-grn.png"
        : `purchase-entry-from-grn-${width}x${height}.png`;
      await writeFile(path.join(poScreenshotDir, filename), Buffer.from(screenshot.data, "base64"));
    }
    await call("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
    await replaceInputValue('input[name="invoiceNumber"]', "GRN-BROWSER-40");
    await waitFor(() => evalJS(`document.querySelector('input[name="invoiceNumber"]')?.value === 'GRN-BROWSER-40'`), "GRN Purchase invoice number entry");
    const browserGrnRecord = await mongoose.connection.db.collection("T_GRN").findOne({ ...scope });
    await evalJS(`[...document.querySelectorAll('.purchase-billing-header-actions .purchase-header-save-invoice')].find(button => button.offsetParent)?.click()`);
    try {
      await waitFor(async () => {
        const purchase = await mongoose.connection.db.collection("T_Pur_Header").findOne({ ...scope, grnId: String(browserGrnRecord._id), isActive: true });
        return purchase?.grnId && Number((await mongoose.connection.db.collection("T_GRNReceiptAllocation").findOne({ ...scope, grnId: new mongoose.Types.ObjectId(purchase.grnId) }))?.invoicedPaidBasicQuantity) === 40;
      }, "GRN-linked Purchase saved with persisted allocation", 30000);
    } catch (error) {
      console.log("GRN_PURCHASE_SAVE_TIMEOUT " + JSON.stringify({
        body: await evalJS("document.body?.innerText?.slice(-1600)"),
        invoice: await evalJS(`document.querySelector('input[name="invoiceNumber"]')?.value`),
        grnId: String(browserGrnRecord._id),
        purchases: await mongoose.connection.db.collection("T_Pur_Header").find({ ...scope, isActive: true }, { projection: { invoiceNumber: 1, grnId: 1, poId: 1, items: 1 } }).toArray(),
        requests: observedRequests.slice(-8),
        browserErrors,
      }));
      throw error;
    }
    const grnPurchase = await mongoose.connection.db.collection("T_Pur_Header").findOne({ ...scope, grnId: String(browserGrnRecord._id), isActive: true });
    assert.equal(grnPurchase.invoiceNumber, "GRN-BROWSER-40");
    assert.equal(grnPurchase.items[0].batchNo, "BATCH-1");
    assert.equal(Number(grnPurchase.items[0].mrp), 900);
    assert.equal(Number((await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ ...scope, _id: new mongoose.Types.ObjectId(String(grnPurchase.poId)) })).lines[0].convertedPaidQuantity), 40);
    const grnPurchaseStock = await mongoose.connection.db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P-1", Batch: "BATCH-1" });
    assert.equal(Number(grnPurchaseStock.Qty), 140);
    assert.ok(await mongoose.connection.db.collection("Acc_Journal").countDocuments({ ...scope, sourceType: "PURCHASE", sourceId: String(grnPurchase._id) }));
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const grnPurchaseEntrySavedScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(path.join(poScreenshotDir, "purchase-entry-from-grn-saved.png"), Buffer.from(grnPurchaseEntrySavedScreenshot.data, "base64"));
    await call("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
    const grnPurchaseListRow = `([...document.querySelectorAll('.is-purchase tbody tr')].find(row => row.innerText.includes('SUP-1')))`;
    const grnPurchaseEditButton = `(${grnPurchaseListRow})?.querySelector('button[title="Edit"]')`;
    await evalJS(`document.querySelector('.purchase-billing-page .erp-form-cancel-button')?.click()`);
    await evalJS(`document.querySelector('button[aria-label="Open Dashboard"]')?.click()`);
    await waitFor(() => evalJS(`!!document.querySelector('input[aria-label="Search modules"]')`), "Dashboard before reopening GRN-linked Purchase");
    await evalJS(`(() => { const input=document.querySelector('input[aria-label="Search modules"]'); if(!input)return; const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set; setter?.call(input,"Purchase"); input.dispatchEvent(new Event("input",{bubbles:true})); })()`);
    await waitFor(() => evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].some(button => button.textContent.trim() === 'Purchase')`), "Purchase module search result for GRN-linked Purchase");
    await evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button => button.textContent.trim() === 'Purchase')?.click()`);
    await waitFor(() => evalJS(`!!document.querySelector('input[name="invoiceNumber"]')`), "Purchase Entry before opening Purchase List");
    await evalJS(`document.querySelector('.purchase-billing-page .erp-form-cancel-button')?.click()`);
    try {
      await waitFor(() => evalJS(`!!(${grnPurchaseEditButton})`), "saved GRN-linked Purchase edit action");
    } catch (error) {
      console.log("GRN_PURCHASE_LIST_DIAGNOSTIC " + JSON.stringify({
        page: await evalJS(`({url:location.href,body:document.body?.innerText?.slice(-1800),inputs:[...document.querySelectorAll('input')].map(input=>({name:input.name,label:input.getAttribute('aria-label'),value:input.value})),purchaseRows:[...document.querySelectorAll('.is-purchase tbody tr')].map(row=>row.innerText)})`),
        purchases: await mongoose.connection.db.collection("T_Pur_Header").find({ ...scope }, { projection: { invoiceNumber: 1, grnId: 1, isActive: 1, status: 1 } }).toArray(),
        browserErrors,
      }));
      throw error;
    }
    await evalJS(`(${grnPurchaseEditButton})?.click()`);
    await waitFor(() => evalJS(`document.querySelector('input[name="invoiceNumber"]')?.value === 'GRN-BROWSER-40'`), "GRN-linked Purchase reopened for update");
    assert.equal(await evalJS(`document.querySelector('.purchase-billing-badge')?.textContent.trim()`), "Edit GRN-linked Purchase");
    assert.equal(await evalJS(`document.querySelector('.purchase-link-banner strong')?.textContent.trim()`), "GRN GRN/1");
    assert.equal(await evalJS(`document.querySelectorAll('.purchase-batch-confirmation').length`), 0);
    await replaceInputValue('input[name="invoiceNumber"]', "GRN-BROWSER-40-EDIT");
    await evalJS(`[...document.querySelectorAll('.purchase-billing-header-actions .purchase-header-save-invoice')].find(button => button.offsetParent)?.click()`);
    await waitFor(async () => {
      const updated = await mongoose.connection.db.collection("T_Pur_Header").findOne({ ...scope, _id: grnPurchase._id });
      return updated?.invoiceNumber === "GRN-BROWSER-40-EDIT" && updated.isActive !== false;
    }, "GRN-linked Purchase update persisted", 30000);
    assert.equal(Number((await mongoose.connection.db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P-1", Batch: "BATCH-1" })).Qty), 140);
    await evalJS(`document.querySelector('.purchase-billing-page .erp-form-cancel-button')?.click()`);
    const updatedGrnPurchaseListRow = `([...document.querySelectorAll('.is-purchase tbody tr')].find(row => row.innerText.includes('SUP-1')))`;
    const grnPurchaseDeleteButton = `(${updatedGrnPurchaseListRow})?.querySelector('button[title="Delete"]')`;
    await waitFor(() => evalJS(`!!(${grnPurchaseDeleteButton})`), "updated GRN-linked Purchase cancellation action");
    await evalJS(`setTimeout(() => (${grnPurchaseDeleteButton})?.click(), 0)`);
    await waitFor(() => evalJS(`!!document.querySelector('.erp-app-dialog-confirm')`), "GRN-linked Purchase cancellation confirmation");
    await evalJS(`document.querySelector('.erp-app-dialog-confirm')?.click()`);
    await waitFor(async () => {
      const cancelled = await mongoose.connection.db.collection("T_Pur_Header").findOne({ ...scope, _id: grnPurchase._id });
      const stock = await mongoose.connection.db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P-1", Batch: "BATCH-1" });
      return cancelled?.isActive === false && Number(stock?.Qty) === 100;
    }, "GRN-linked Purchase cancellation restored stock", 30000);
    const cancelledGrnAllocation = await mongoose.connection.db.collection("T_GRNReceiptAllocation").findOne({ ...scope, grnId: browserGrnRecord._id });
    const cancelledGrnPo = await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ ...scope, _id: new mongoose.Types.ObjectId(String(grnPurchase.poId)) });
    const cancelledGrnLink = await mongoose.connection.db.collection("T_GRNPurchaseLink").findOne({ ...scope, purchaseId: grnPurchase._id });
    assert.equal(Number(cancelledGrnAllocation.invoicedPaidBasicQuantity), 0);
    assert.equal(Number(cancelledGrnAllocation.paidBasicQuantity) - Number(cancelledGrnAllocation.invoicedPaidBasicQuantity), 40);
    assert.equal(Number(cancelledGrnPo.lines[0].convertedPaidQuantity), 0);
    assert.equal(cancelledGrnLink.status, "Cancelled");
    assert.equal(await mongoose.connection.db.collection("T_PurchaseOrderAllocation").countDocuments({ ...scope, purchaseId: grnPurchase._id, status: "ACTIVE" }), 0);
    assert.ok(await mongoose.connection.db.collection("T_PurchaseOrderAllocation").countDocuments({ ...scope, purchaseId: grnPurchase._id, status: "REVERSED" }));
    const purchaseCancellationJournals = await mongoose.connection.db.collection("Acc_Journal").find({ ...scope, sourceId: String(grnPurchase._id) }).toArray();
    assert.equal(purchaseCancellationJournals.length, 4);
    assert.equal(purchaseCancellationJournals.filter(journal => journal.status === "REVERSED").length, 2);
    assert.equal(purchaseCancellationJournals.filter(journal => journal.reversalOf).length, 2);
    await waitFor(() => evalJS(`!![...document.querySelectorAll('.erp-app-dialog-confirm')].find(button => button.textContent.trim() === 'OK')`), "GRN-linked Purchase cancellation success dialog", 5000).catch(() => {});
    await evalJS(`[...document.querySelectorAll('.erp-app-dialog-confirm')].find(button => button.textContent.trim() === 'OK')?.click()`);
    await evalJS(`document.querySelector('button[aria-label="Open Dashboard"]')?.click()`);
    await waitFor(() => evalJS(`!!document.querySelector('input[aria-label="Search modules"]')`), "Dashboard after GRN-linked Purchase cancellation");
    await evalJS(`(() => { const input=document.querySelector('input[aria-label="Search modules"]'); if(!input)return; const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set; setter?.call(input,"Purchase"); input.dispatchEvent(new Event("input",{bubbles:true})); })()`);
    await waitFor(() => evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].some(button => button.textContent.trim() === 'Purchase')`), "Purchase module search result");
    await evalJS(`[...document.querySelectorAll('.dashboard-search-results button')].find(button => button.textContent.trim() === 'Purchase')?.click()`);
    await waitFor(() => evalJS(`!!document.querySelector('input[name="vno"]')`), "Purchase Entry with PO reference field");
    await evalJS(`(() => { const input=document.querySelector('input[name="vno"]'); if(!input)return; input.focus(); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set; setter?.call(input,'PO/1'); input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await waitFor(() => evalJS(`document.querySelector('input[data-purchase-product-index="0"]')?.value?.includes('P-1 - Synthetic Product') && document.querySelector('.purchase-billing-badge')?.textContent.trim() === 'New PO-linked Purchase' && !!document.querySelector('.purchase-link-banner')`), "PO product loaded into Purchase Entry");
    assert.equal(await evalJS(`document.querySelector('.purchase-billing-page tbody tr select')?.value`), "PCS");
    await evalJS(`document.querySelector('input[data-purchase-product-index="0"]')?.scrollIntoView({block:'center'})`);
    console.log("PO_DIRECT_LOOKUP_BROWSER " + JSON.stringify(await evalJS(`({
      url:location.href,
      poReference:document.querySelector('input[name="vno"]')?.value,
      supplier:document.querySelector('input[name="supplier"]')?.value || document.querySelector('[name="supplier"]')?.value,
      body:document.body?.innerText?.slice(-3000),
      poConversionText:document.querySelector('.purchase-link-banner')?.textContent || "",
      dialogs:[...document.querySelectorAll('.erp-app-dialog')].map(element=>element.textContent)
    })`)));
    console.log("PO_DIRECT_LOOKUP_REQUESTS " + JSON.stringify(observedRequests.filter((request) => String(request).includes("purchase-orders"))));
    const poLookupScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(path.join(poScreenshotDir, "purchase-entry-po-reference.png"), Buffer.from(poLookupScreenshot.data, "base64"));
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Confirm batch')?.click()`);
    await waitFor(() => evalJS(`[...document.querySelectorAll('h2')].some(heading => heading.textContent.trim() === 'Batch Details')`), "PO Purchase Batch Details modal");
    await evalJS(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Existing Batch')?.click()`);
    const poBatchRow = `[...document.querySelectorAll('tr')].find(row => [...row.cells].some(cell => cell.textContent.trim() === 'BATCH-1'))`;
    await waitFor(() => evalJS(`!!(${poBatchRow})`), "existing Purchase batch for PO-linked entry");
    await evalJS(`(${poBatchRow}).dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`);
    await waitFor(() => evalJS(`![...document.querySelectorAll('h2')].some(heading => heading.textContent.trim() === 'Batch Details')`), "PO Purchase batch confirmation");
    await evalJS(`(() => {
      const setValue=(element,value)=>{ const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set; setter.call(element,String(value)); element.dispatchEvent(new Event('input',{bubbles:true})); };
      setValue(document.querySelector('input[name="invoiceNumber"]'),'PO-BROWSER-100');
      setValue(document.querySelector('[data-purchase-field="quantity"][data-purchase-index="0"]'),100);
    })()`);
    await waitFor(() => evalJS(`Number(document.querySelector('[data-purchase-field="quantity"][data-purchase-index="0"]')?.value) === 100`), "full PO Purchase quantity");
    await evalJS(`[...document.querySelectorAll('.purchase-billing-header-actions .purchase-header-save-invoice')].find(button => button.offsetParent)?.click()`);
    await waitFor(async () => {
      const po = await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ ...scope, poSeries: "PO", poNumber: 1 });
      return Number(po?.lines?.[0]?.convertedQuantity) === 100 && po.fulfillmentStatus === "Fully Purchased";
    }, "browser saved full PO Purchase", 30000);
    assert.equal(await mongoose.connection.db.collection("T_PurchaseOrderAllocation").countDocuments({ ...scope, status: "ACTIVE" }), 1);

    console.log("PO_AUTH_BROWSER_ENTRY " + JSON.stringify(await evalJS(`({
      url:location.href,
      title:document.querySelector('.purchase-billing-title-wrap h2')?.textContent,
      poNumber:document.querySelector('[aria-label="Combined Purchase Order number"]')?.value,
      inlineDropdown:!!document.querySelector('.po-inline-product-dropdown'),
      batchModal:!!document.querySelector('.po-purchase-batch-modal')
    })`)));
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
