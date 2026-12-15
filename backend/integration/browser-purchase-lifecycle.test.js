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
    const { insertedId: supplierId } = await db.collection("Mas_OtherAccount").insertOne({ ...scope, accountCode: "SUP-1", accountName: "Synthetic Supplier", accountGroup: "SUNDRY CREDITORS", isActive: true });
    await db.collection("Mas_Product").insertOne({ ...scope, productCode: "P-1", ProdCode: "P-1", productName: "Synthetic Product", ProdName: "Synthetic Product", companyId: "C1", companyCode: "C1", companyName: "Purchase Company", basicUnit: "PCS", defaultUnit: "BAG", boxPack: 30, inboxPack: 1, gst: 18, hsn: "1234", srateSelection: "MRP", salesRate: 30, purchaseRate: 28.0334444, mrp: 900, Rate_Per_Unit: 28.0334444, isActive: true, active: true });
    await db.collection("Mas_Stock").insertOne({ ...scope, GDCode: "G1", ProdCode: "P-1", Batch: "BATCH-1", MRP: 900, PRate: 28.0334444, SRate: 30, Qty: 100, BoxPack: 30, InBoxPack: 1, IsLocked: "N" });
    await db.collection("Sys_DocumentCounter").insertOne({ ...scope, documentType: "PURCHASE", series: "PUR", value: 0 });
    await mongoose.disconnect();
    let apiLogs = "";
    apiProcess = spawn(process.execPath, ["server.js"], { cwd: backend, env: { ...process.env, MONGODB_URI: mongoUri, JWT_SECRET: "synthetic-local-only-secret-at-least-32-characters", CORS_ORIGINS: frontend, PORT: String(apiPort), BCRYPT_ONLY: "true" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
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
        browserErrors.push(message.params.exceptionDetails.text);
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
      if (message.method === "Page.javascriptDialogOpening" &&
          message.params.type === "confirm" && message.params.message.includes("delete this Purchase")) {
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
        }, method === "Page.navigate" ? 60000 :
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
    await call("Page.enable");
    await call("Runtime.enable");
    await call("Network.enable");
    await call("Page.navigate", { url: frontend });
    try {
      await waitFor(() => evalJS('!!document.querySelector(".landing-login")'), "landing login");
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
      await waitFor(() => evalJS(`[...document.querySelectorAll("button,a,[role=button],div,span")].some(e=>e.textContent?.trim()==='Purchase' && e.offsetParent)`), "Purchase quick action", 90000);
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
    await call("Input.insertText", { text: "Synthetic Product" });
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
    await waitFor(async () => (await mongoose.connection.db.collection("Mas_Stock").findOne({ _id: stock._id })).Qty === 100, "persisted cancellation stock");
    const cancellation = await mongoose.connection.db.collection("Inv_StockMovement").findOne({ ...posting, sourceType: "PURCHASE_CANCEL" });
    assert.equal(cancellation.quantityOut, 30);
    assert.equal((await mongoose.connection.db.collection("T_Pur_Header").findOne({ _id: purchase._id })).isActive, false);
    await verifyPurchaseReports({ quantity: 0, active: false });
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
