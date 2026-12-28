import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitFor(fn, label, timeoutMs = 30000) {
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

const matrixEnv = () => Object.fromEntries(
  ["PATH", "SystemRoot", "ComSpec", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "ProgramFiles"]
    .filter(key => process.env[key])
    .map(key => [key, process.env[key]])
);

test("remaining transaction lists render and navigate consistently in one browser session", { timeout: 360000 }, async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const backend = path.join(root, "backend");
  const evidenceDir = process.env.BATCH5_MATRIX_DIR;
  assert.ok(evidenceDir, "Set BATCH5_MATRIX_DIR to the existing Batch 5 results directory.");
  await mkdir(evidenceDir, { recursive: true });

  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, ip: "127.0.0.1", name: "erpBatch5TransactionMatrix", storageEngine: "wiredTiger" },
  });
  const mongoUri = replica.getUri("erp_batch5_visual_matrix");
  let apiProcess, viteProcess, chrome, profile, socket;
  const browserErrors = [];
  const matrix = [];

  try {
    assert.match(mongoUri, /^mongodb:\/\/127\.0\.0\.1:/, "Use only local disposable MongoDB.");
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    assert.ok(hello.setName && hello.isWritablePrimary, "Use a writable local replica set.");

    const db = mongoose.connection.db;
    const scope = { distributorId: "BATCH5-MATRIX-DIST", firmId: "BATCH5-MATRIX-FIRM" };
    const username = "batch5-matrix-admin";
    const password = "SyntheticMatrix1!";
    const id = () => new mongoose.Types.ObjectId();
    const records = {
      receipt: id(),
      chequeBounce: id(),
      pdc: id(),
      journal: id(),
      contra: id(),
      payment: id(),
      collection: id(),
    };

    await db.collection("Mas_Register").insertOne({
      ...scope,
      userName: username,
      password: await hashPassword(password),
      firmCode: "MATRIX",
      firmName: "Synthetic Matrix Firm",
      role: "DISTRIBUTOR_ADMIN",
      isActive: true,
    });
    await db.collection("Mas_Company").insertOne({
      ...scope, companyCode: "C1", code: "C1", companyName: "Synthetic Company", name: "Synthetic Company", isActive: true,
    });
    await db.collection("Mas_Godown").insertOne({
      ...scope, godownCode: "G1", gdCode: "G1", code: "G1", godownName: "Synthetic Godown", name: "Synthetic Godown", isActive: true,
    });
    await db.collection("Mas_Account").insertOne({
      ...scope, accountCode: "CUS-1", accountName: "Synthetic Customer", isActive: true,
    });
    await db.collection("Mas_OtherAccount").insertMany([
      { ...scope, accountCode: "SUP-1", accountName: "Synthetic Supplier", accountGroup: "SUNDRY CREDITORS", isActive: true },
      { ...scope, accountCode: "CASH", accountName: "Synthetic Cash", accountGroup: "CASH IN HAND", isActive: true },
      { ...scope, accountCode: "BANK", accountName: "Synthetic Bank", accountGroup: "BANK ACCOUNTS", isActive: true },
    ]);

    await db.collection("T_Receipt").insertOne({
      ...scope, _id: records.receipt, receiptDate: "2026-12-07", rno: 901, receiptSeries: "RC",
      billSeries: "S", billNo: "101", partyId: "CUS-1", partyName: "Synthetic Customer",
      bankCash: "BANK", receiptMode: "Cheque", chequeNo: "MATRIX-CHQ-1", chequeDate: "2026-12-07",
      receiptAmount: 125, receiptBills: [], status: "POSTED",
    });
    await db.collection("T_ChequeBounce").insertOne({
      ...scope, _id: records.chequeBounce, chqBounceDate: "2026-12-07", trnSeries: "CB", trnNo: 901,
      chqBounceNo: "CB-901", partyId: "CUS-1", partyName: "Synthetic Customer",
      chequeNo: "MATRIX-CHQ-2", chequeDate: "2026-12-01", chequeAmt: 125,
      chqBounceCharges: 10, totalAmt: 135, receiptNo: "RC-901", status: "ACTIVE",
    });
    await db.collection("T_PDCDocket").insertOne({
      ...scope, _id: records.pdc, depositDate: "2026-12-07", docSeries: "PDC", docVNo: 901,
      houseBank: "Synthetic Bank", houseBankName: "Synthetic Bank", fromDate: "2026-12-01",
      toDate: "2026-12-31", documentStatus: "DRAFT", status: "ACTIVE", totalAmount: 125,
      totalCheques: 1, cheques: [{
        srNo: 1, receiptId: String(records.receipt), chequeNo: "MATRIX-CHQ-1",
        chequeDate: "2026-12-07", amount: 125, status: "HELD", receiptSeries: "RC",
        receiptNo: 901, partyCode: "CUS-1", partyName: "Synthetic Customer",
      }],
    });
    await db.collection("T_JournalVoucher").insertOne({
      ...scope, _id: records.journal, vDate: "2026-12-07", vNo: 901,
      narration: "Synthetic visual fixture", reference: "MATRIX-JV-1",
      lines: [{ accountCode: "CASH", debit: 125, credit: 0 }, { accountCode: "BANK", debit: 0, credit: 125 }],
      status: "POSTED",
    });
    await db.collection("T_Contra").insertOne({
      ...scope, _id: records.contra, transactionDate: "2026-12-07", tranVNo: 901,
      transactionType: "CASH DEPOSIT", amount: 125, narration: "Synthetic visual fixture", status: "ACTIVE",
    });
    await db.collection("T_Payment").insertOne({
      ...scope, _id: records.payment, vDate: "2026-12-07", vNo: 901,
      partyCode: "SUP-1", partyName: "Synthetic Supplier", bankCash: "BANK",
      amount: 125, drAmt: 125, crAmt: 125, narration: "Synthetic visual fixture",
      reference: "MATRIX-PAY-1", allocations: [], status: "POSTED",
    });
    await db.collection("T_CollectionVoucher").insertOne({
      ...scope, _id: records.collection, collectionDate: "2026-12-07", colVNo: 901,
      collectionType: "Bill wise", narration: "Synthetic visual fixture",
      totalCollectionAmount: 125, totalCashCollection: 125, totalChequeCollection: 0,
      totalBills: 1, partyAccountCode: "CUS-1", cashAccountCode: "CASH",
      bankAccountCode: "BANK", bills: [{ billSeries: "S", billNo: "101", partyCode: "CUS-1", collectionAmount: 125 }],
      status: "ACTIVE",
    });
    const addVisualRow = async (collection, sourceId, changes) => {
      const source = await db.collection(collection).findOne({ _id: sourceId });
      assert.ok(source, `Missing synthetic fixture in ${collection}.`);
      const { _id: _sourceId, ...fields } = source;
      await db.collection(collection).insertOne({ ...fields, _id: id(), ...changes });
    };
    await addVisualRow("T_Receipt", records.receipt, { rno: 902, billNo: "102", chequeNo: "MATRIX-CHQ-3" });
    // Bank Reconciliation lists the posted entries of the bank ledger.
    await db.collection("Acc_Journal").insertMany([1, 2].map((number) => ({
      ...scope, sourceType: "JOURNAL_VOUCHER", sourceId: `matrix-bank-${number}`, postingVersion: 1, documentNo: String(number), documentDate: "2026-12-07",
      status: "POSTED", reversalOf: null, createdBy: "matrix", createdAt: new Date(), lines: [{ accountCode: "BANK", debit: 10 * number, credit: 0 }, { accountCode: "CASH", debit: 0, credit: 10 * number }],
    })));
    await addVisualRow("T_ChequeBounce", records.chequeBounce, { trnNo: 902, chqBounceNo: "CB-902", chequeNo: "MATRIX-CHQ-4" });
    await addVisualRow("T_PDCDocket", records.pdc, { docVNo: 902, cheques: [{ ...((await db.collection("T_PDCDocket").findOne({ _id: records.pdc })).cheques[0]), chequeNo: "MATRIX-CHQ-3", receiptNo: 902 }] });
    await addVisualRow("T_JournalVoucher", records.journal, { vNo: 902, reference: "MATRIX-JV-2", narration: "Synthetic visual duplicate" });
    await addVisualRow("T_Contra", records.contra, { tranVNo: 902, narration: "Synthetic visual duplicate" });
    await addVisualRow("T_Payment", records.payment, { vNo: 902, reference: "MATRIX-PAY-2", narration: "Synthetic visual duplicate" });
    await addVisualRow("T_CollectionVoucher", records.collection, { colVNo: 902, narration: "Synthetic visual duplicate", bills: [{ billSeries: "S", billNo: "102", partyCode: "CUS-1", collectionAmount: 125 }] });
    await mongoose.disconnect();

    const apiPort = await freePort();
    const vitePort = await freePort();
    const chromePort = await freePort();
    const api = `http://127.0.0.1:${apiPort}`;
    const frontend = `http://127.0.0.1:${vitePort}`;
    const systemEnv = matrixEnv();
    let apiLogs = "";
    let viteLogs = "";

    apiProcess = spawn(process.execPath, ["server.js"], {
      cwd: backend,
      env: {
        ...systemEnv,
        NODE_ENV: "test",
        MONGODB_URI: mongoUri,
        DISPOSABLE_MONGODB_URI: mongoUri,
        JWT_SECRET: "synthetic-matrix-local-secret-at-least-32",
        CORS_ORIGINS: frontend,
        PORT: String(apiPort),
        BCRYPT_ONLY: "true",
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    apiProcess.stdout.on("data", chunk => { apiLogs = (apiLogs + chunk).slice(-6000); });
    apiProcess.stderr.on("data", chunk => { apiLogs = (apiLogs + chunk).slice(-6000); });
    viteProcess = spawn(process.execPath, [
      "node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(vitePort), "--strictPort",
    ], {
      cwd: root,
      env: { ...systemEnv, VITE_API_ROOT: api },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    viteProcess.stdout.on("data", chunk => { viteLogs = (viteLogs + chunk).slice(-3000); });
    viteProcess.stderr.on("data", chunk => { viteLogs = (viteLogs + chunk).slice(-3000); });

    try {
      await waitFor(async () => { try { return (await fetch(`${api}/health/ready`)).ok; } catch { return false; } }, "isolated API", 120000);
      await waitFor(async () => { try { return (await fetch(frontend)).ok; } catch { return false; } }, "local Vite");
    } catch (error) {
      throw new Error(`${error.message}; api=${apiLogs}; vite=${viteLogs}`);
    }

    profile = await mkdtemp(path.join(tmpdir(), "erp-batch5-module-matrix-"));
    chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe", [
      "--headless=new", "--disable-gpu", "--no-sandbox", `--remote-debugging-port=${chromePort}`,
      `--user-data-dir=${profile}`, "about:blank",
    ], { env: systemEnv, stdio: "ignore", windowsHide: true });
    const target = await waitFor(async () => {
      try {
        const targets = await (await fetch(`http://127.0.0.1:${chromePort}/json`, { signal: AbortSignal.timeout(1000) })).json();
        return targets.find(row => row.type === "page");
      } catch {
        return null;
      }
    }, "Chrome CDP");

    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let callId = 0;
    const pending = new Map();
    const networkRequests = new Map();
    const navigationSamples = [];
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === "Runtime.exceptionThrown") browserErrors.push(message.params.exceptionDetails.text);
      if (message.method === "Network.requestWillBeSent" && message.params.request.url.includes("/api/")) {
        const entry = networkRequests.get(message.params.requestId) || { url: message.params.request.url, startedAt: performance.now(), completedAt: null, status: null, duplicates: 0 };
        entry.startedAt = Math.min(entry.startedAt, performance.now());
        networkRequests.set(message.params.requestId, entry);
      }
      if (message.method === "Network.responseReceived" && message.params.response.url.includes("/api/")) {
        const entry = networkRequests.get(message.params.requestId);
        if (entry) entry.status = message.params.response.status;
      }
      if (message.method === "Network.loadingFinished" || message.method === "Network.loadingFailed") {
        const entry = networkRequests.get(message.params.requestId);
        if (entry) entry.completedAt = performance.now();
      }
      if (message.method === "Network.responseReceived" && message.params.response.status >= 400 && message.params.response.url.includes("/api/")) {
        browserErrors.push(`${message.params.response.status} ${message.params.response.url}`);
      }
      if (message.id && pending.has(message.id)) {
        const promise = pending.get(message.id);
        pending.delete(message.id);
        message.error ? promise.reject(new Error(message.error.message)) : promise.resolve(message.result);
      }
    };
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++callId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Chrome DevTools call timed out: ${method}`));
      }, method === "Page.navigate" ? 60000 : 15000);
      pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evalJS = async expression => {
      const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    };
    const visibleSaveButton = `(() => [...document.querySelectorAll('.transaction-page button')].find(button => { let current=button; while(current&&current.nodeType===1){const style=getComputedStyle(current);if(style.display==='none'||style.visibility==='hidden'||Number(style.opacity)===0)return false;current=current.parentElement;} const rect=button.getBoundingClientRect(); return rect.width>0&&rect.height>0&&/\\b(save|update)\\b/i.test(button.textContent.trim()); }))()`;
    const hasVisibleSave = `Boolean(${visibleSaveButton})`;
    await call("Page.enable");
    await call("Runtime.enable");
    await call("Network.enable");
    await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await call("Page.navigate", { url: frontend });
    try {
      await waitFor(() => evalJS('!!document.querySelector(".landing-login")'), "login landing", 90000);
    } catch (error) {
      const page = await evalJS('JSON.stringify({url:location.href,title:document.title,text:document.body?.innerText?.slice(0,500)})').catch(() => "unavailable");
      throw new Error(`${error.message}; page=${page}; browser=${browserErrors.slice(-8).join(" | ")}`);
    }
    await evalJS('document.querySelector(".landing-login").click()');
    await waitFor(() => evalJS('!!document.querySelector("input[name=userName]")'), "login form");
    await evalJS('document.querySelector("input[name=userName]").focus()');
    await call("Input.insertText", { text: username });
    await evalJS('document.querySelector("input[name=password]").focus()');
    await call("Input.insertText", { text: password });
    await evalJS('document.querySelector("input[name=password]").blur()');
    await waitFor(() => evalJS('document.querySelectorAll("select[name=firmId] option").length > 1'), "synthetic firm option");
    await evalJS(`(() => { const field=document.querySelector('select[name="firmId"]'); field.value=${JSON.stringify(scope.firmId)}; field.dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('form').requestSubmit(); })()`);
    await waitFor(() => evalJS('!document.querySelector("input[name=userName]") && !!document.querySelector(".nav-menu")'), "authenticated dashboard", 90000);

    const openTransactions = async () => {
      await evalJS(`(() => { const header=[...document.querySelectorAll('.nav-header')].find(node=>node.querySelector('.nav-title')?.textContent.trim()==='Transactions'); if(!header) throw new Error('Transactions parent menu missing'); header.click(); })()`);
      await waitFor(() => evalJS('[...document.querySelectorAll(".nav-subitem .submenu-text")].some(node=>node.textContent.trim()==="Receipt" && node.getClientRects().length)'), "Transactions submenu");
    };
    const selectText = async item => {
      await openTransactions();
      await evalJS(`(() => { const node=[...document.querySelectorAll('.nav-subitem .submenu-text')].find(element=>element.textContent.trim()===${JSON.stringify(item)} && element.getClientRects().length); if(!node) throw new Error('Text menu missing: '+${JSON.stringify(item)}); node.click(); })()`);
    };
    const visiblePage = async expected => evalJS(`(() => { const roots=[...document.querySelectorAll('.erp-transaction-list-page,.bank-reconciliation')].filter(root=>root.getClientRects().length); const page=roots.find(root=>root.innerText.includes(${JSON.stringify(expected)})); return page ? {title:page.querySelector('h1,h2')?.textContent.trim()||'',className:page.className||page.tagName} : null; })()`);
    const selectList = async (item, expected) => {
      const startedAt = performance.now();
      await selectText(item);
      const shell = await waitFor(() => visiblePage(expected), `${item} list via text menu`);
      const shellTime = performance.now() - startedAt;
      await sleep(500);
      const dataReadyTime = performance.now() - startedAt;
      const apiRequests = [...networkRequests.values()].filter(entry =>
        entry.completedAt !== null &&
        entry.completedAt >= startedAt - 1000
      );
      navigationSamples.push({
        screen: item,
        shellTimeMs: Math.round(shellTime),
        dataReadyTimeMs: Math.round(dataReadyTime),
        apiRequestCount: apiRequests.length,
        apiDurationsMs: apiRequests.map(entry =>
          entry.completedAt && entry.startedAt
            ? Math.round(entry.completedAt - entry.startedAt)
            : null
        ).filter(Number.isFinite),
      });
      return shell;
    };
    const modules = [
      { menu: "Receipt", title: "Receipt List", file: "receipt-list", editMarker: "MATRIX-CHQ-" },
      { menu: "Cheque Bounce", title: "Cheque Bounce List", file: "cheque-bounce-list", editMarker: "MATRIX-CHQ-" },
      { menu: "PDC Docket", title: "PDC Docket List", file: "pdc-docket-list", editMarker: "MATRIX-CHQ-" },
      { menu: "Journal Voucher", title: "Journal Voucher List", file: "journal-voucher-list", editMarker: "Synthetic visual" },
      { menu: "Contra", title: "Contra Voucher List", file: "contra-list", editMarker: "Synthetic visual" },
      { menu: "Payment", title: "Payment List", file: "payment-list", editMarker: "Synthetic visual" },
      { menu: "Collection Voucher", title: "Collection Voucher List", file: "collection-voucher-list", editMarker: "Synthetic visual" },
      { menu: "Bank Reconciliation / Unreconciliation", title: "Bank Reconciliation / Unreconciliation", file: "bank-reconciliation-list", noPlus: true },
    ];

    for (const module of modules) {
      const errorStart = browserErrors.length;
      await selectList(module.menu, module.title);
      await sleep(500);
      if (module.noPlus) {
        await evalJS(`(() => { const select=document.querySelector('.bank-reconciliation .br-field select'); const option=[...(select?.options||[])].find(item=>item.value); if(option){select.value=option.value;select.dispatchEvent(new Event('change',{bubbles:true}));} })()`);
        await sleep(500);
      }
      const rendered = await evalJS(`(async () => {
        await document.fonts.ready;
        const root=[...document.querySelectorAll('.erp-transaction-list-page,.bank-reconciliation')].find(element=>element.getClientRects().length && element.innerText.includes(${JSON.stringify(module.title)}));
        if(!root) throw new Error('Visible list root missing: ${module.menu}');
        const table=root.querySelector('table');
        const header=table?.querySelector('thead th');
        const rows=[...(table?.querySelectorAll('tbody tr')||[])];
        const dataRow=rows.find(row=>row.querySelector('td button')) || rows.find(row=>row.querySelectorAll('td').length>1 && !/no .*found|no records|loading/i.test(row.innerText));
        const cell=dataRow?.querySelector('td');
        const style=element=>element?getComputedStyle(element):null;
        const rect=element=>element?.getBoundingClientRect();
        const rowActions=[...(dataRow?.querySelectorAll('button')||[])].map(button=>({label:button.title||button.getAttribute('aria-label')||button.textContent.trim(),color:style(button).color,background:style(button).backgroundColor,border:style(button).borderColor,height:style(button).height}));
        const search=root.querySelector('.br-search input') || root.querySelector('input[type=search],input[placeholder*="Search" i],input[aria-label*="Search" i]');
        const searchIcon=root.querySelector('.ts-reference-list-search > svg,.ts-load-search-box > svg,.receipt-premium-search-box > svg,.journal-search-box > svg,.payment-search-box > svg,.cheque-bounce-search-box > svg,.pdc-docket-search-box > svg,.contra-search-box > svg,.collection-voucher-search-box > svg,.br-search svg,.br-input-wrapper > svg');
        const searchRect=search?.getBoundingClientRect();
        const searchStyle=search?getComputedStyle(search):null;
        const iconRect=searchIcon?.getBoundingClientRect();
        const canvas=document.createElement('canvas');
        const context=canvas.getContext('2d');
        if(context && searchStyle){context.font=searchStyle.fontWeight+' '+searchStyle.fontSize+' '+searchStyle.fontFamily;}
        const placeholderTextX=searchRect ? searchRect.left + parseFloat(searchStyle?.paddingLeft || '0') : null;
        const iconGap=iconRect && searchRect ? Math.max(0, placeholderTextX-iconRect.right) : null;
        const pagination=root.querySelector('.ts-pagination,.receipt-premium-pagination,.journal-pagination-controls,.payment-pagination-controls,.cheque-bounce-pagination,.pdc-docket-pagination,.contra-pagination,.collection-voucher-pagination,.br-pages,[class*="pagination"]');
        const headerButtons=[...root.querySelectorAll('button')].filter(button=>/new |add |excel|pdf|export|print/i.test(button.textContent.trim())).map(button=>({text:button.textContent.trim(),color:style(button).color,background:style(button).backgroundColor,border:style(button).borderColor,height:style(button).height}));
        const heading=root.querySelector('h1,h2');
        const evenCell=table?.querySelector('tbody tr:nth-child(even) td');
        return {title:heading?.textContent.trim()||'',titleFontSize:heading?style(heading).fontSize:null,className:root.className||root.tagName,listPadding:style(root).padding,listMargin:style(root).margin,headerHeight:rect(header)?.height??null,headerCssHeight:header?style(header).height:null,headerMinHeight:header?style(header).minHeight:null,headerLineHeight:header?style(header).lineHeight:null,headerBoxSizing:header?style(header).boxSizing:null,headerBorderTop:header?style(header).borderTopWidth:null,headerBorderBottom:header?style(header).borderBottomWidth:null,headerFont:header?style(header).fontFamily:null,headerFontSize:header?style(header).fontSize:null,headerBackground:header?style(header).backgroundColor:null,rowHeight:dataRow?rect(dataRow)?.height??null:null,cellPadding:cell?style(cell).padding:null,cellFont:cell?style(cell).fontFamily:null,cellFontSize:cell?style(cell).fontSize:null,oddRowBackground:cell?style(cell).backgroundColor:null,evenRowBackground:evenCell?style(evenCell).backgroundColor:null,hasDataActionRow:Boolean(dataRow?.querySelector('td button')),searchHeight:rect(search)?.height??null,searchWidth:searchRect?.width??null,searchFont:search?style(search).fontFamily:null,searchFontSize:search?style(search).fontSize:null,searchPaddingLeft:searchStyle?.paddingLeft||null,searchPaddingRight:searchStyle?.paddingRight||null,searchPaddingShorthand:searchStyle?.padding||null,searchOuterHTML:search?.outerHTML||null,searchTextStartX:placeholderTextX,searchIconRect:iconRect?{left:iconRect.left,top:iconRect.top,width:iconRect.width,height:iconRect.height,right:iconRect.right}:null,searchIconToTextGap:iconGap,paginationPresent:Boolean(pagination),paginationText:pagination?.innerText.trim().slice(0,120)||'',headerButtons,rowActions,interLoaded:document.fonts.check('12px Inter'),pageText:root.innerText.slice(0,220)};
      })()`);
      const screenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
      await writeFile(path.join(evidenceDir, `${module.file}.png`), Buffer.from(screenshot.data, "base64"));
      console.log("BATCH5_SEARCH_GEOMETRY " + JSON.stringify({module: module.menu, rendered}));
      if (rendered.searchIconRect && rendered.searchTextStartX !== null) {
        assert.ok(rendered.searchIconToTextGap >= 8, `${module.menu}: search icon overlaps usable text area`);
        assert.equal(rendered.searchHeight, 32, `${module.menu}: search height`);
        assert.ok(rendered.searchIconRect.width <= 14.5 && rendered.searchIconRect.height <= 14.5, `${module.menu}: search icon size`);
      }

      let editOpens = module.noPlus ? "not applicable" : "no data action";
      let editRecordConfirmed = module.noPlus ? "not applicable" : "not tested";
      let editReturnsToList = module.noPlus ? "not applicable" : "not tested";
      if (!module.noPlus && rendered.hasDataActionRow) {
        const clicked = await evalJS(`(() => { const root=[...document.querySelectorAll('.erp-transaction-list-page')].find(element=>element.getClientRects().length && element.innerText.includes(${JSON.stringify(module.title)})); const row=[...root.querySelectorAll('tbody tr')].find(element=>element.querySelector('td button')); const button=[...(row?.querySelectorAll('button')||[])].find(element=>/edit/i.test((element.title||element.getAttribute('aria-label')||element.textContent).trim())); if(!button)return false;button.click();return true; })()`);
        if (clicked) {
          try {
            await waitFor(() => evalJS(hasVisibleSave), `${module.menu} edit form`, 15000);
            editOpens = "PASS";
            await waitFor(() => evalJS(`(() => { const marker=${JSON.stringify(module.editMarker)}; const values=[...document.querySelectorAll('.transaction-page input,.transaction-page textarea,.transaction-page select')].map(field=>field.value||'').join(' '); return (document.querySelector('.transaction-page')?.innerText||'').includes(marker)||values.includes(marker); })()`), `${module.menu} edited record data`, 15000);
            editRecordConfirmed = "PASS";
          } catch {
            if (editOpens !== "PASS") editOpens = "FAIL";
            else editRecordConfirmed = "FAIL";
          }
          await selectList(module.menu, module.title);
          editReturnsToList = await evalJS(`(() => Boolean([...document.querySelectorAll('.erp-transaction-list-page,.bank-reconciliation')].find(element=>element.getClientRects().length && element.innerText.includes(${JSON.stringify(module.title)}))) && !${hasVisibleSave})()`) ? "PASS" : "FAIL";
        }
      }

      let saveColor = "N/A", saveBackground = "N/A", saveHeight = "N/A";
      let saveClass = "N/A";
      let plusOpens = module.noPlus ? "not applicable" : "FAIL";
      let staleModeCleared = module.noPlus ? "not applicable" : "FAIL";
      if (!module.noPlus) {
        await openTransactions();
        const plusClicked = await evalJS(`(() => { const node=[...document.querySelectorAll('.plus-icon[role="button"]')].find(element=>element.getAttribute('aria-label')===${JSON.stringify(`Add ${module.menu}`)} && element.getClientRects().length); if(!node)return false;node.click();return true; })()`);
        if (plusClicked) {
          try {
            await waitFor(() => evalJS(hasVisibleSave), `${module.menu} plus entry form`, 15000);
            plusOpens = "PASS";
            await sleep(250);
            const save = await evalJS(`(() => { const button=${visibleSaveButton}; if(!button)return null; const computed=getComputedStyle(button); return {color:computed.color,background:computed.backgroundColor,height:computed.height,className:button.className,text:button.textContent.trim()}; })()`);
            if (save) { saveColor = save.color; saveBackground = save.background; saveHeight = save.height; saveClass = save.className; }
            if (module.menu === "Payment") {
              const entryScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
              await writeFile(path.join(evidenceDir, "payment-entry-before.png"), Buffer.from(entryScreenshot.data, "base64"));
              for (const viewport of [
                { width: 1366, height: 768, name: "1366x768" },
                { width: 1600, height: 900, name: "1600x900" },
                { width: 1024, height: 768, name: "1024x768" },
                { width: 768, height: 900, name: "768x900" },
              ]) {
                await call("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });
                await sleep(250);
                const responsiveScreenshot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
                await writeFile(path.join(evidenceDir, `payment-entry-${viewport.name}.png`), Buffer.from(responsiveScreenshot.data, "base64"));
              }
              await call("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
            }
            await selectList(module.menu, module.title);
            staleModeCleared = await evalJS(`(() => { const root=[...document.querySelectorAll('.erp-transaction-list-page,.bank-reconciliation')].find(element=>element.getClientRects().length && element.innerText.includes(${JSON.stringify(module.title)})); return Boolean(root) && !${hasVisibleSave}; })()`) ? "PASS" : "FAIL";
          } catch (error) {
            plusOpens = `FAIL: ${error.message}`;
            await selectList(module.menu, module.title).catch(() => {});
          }
        } else {
          plusOpens = "missing plus icon";
        }
      }

      matrix.push({
        module: module.menu,
        saveColor,
        saveBackground,
        saveHeight,
        saveClass,
        editDeleteColors: rendered.rowActions,
        headerButtons: rendered.headerButtons,
        titleFontSize: rendered.titleFontSize,
        headerHeight: rendered.headerHeight,
        headerBackground: rendered.headerBackground,
        rowHeight: rendered.rowHeight,
        cellPadding: rendered.cellPadding,
        cellFontSize: rendered.cellFontSize,
        oddRowBackground: rendered.oddRowBackground,
        evenRowBackground: rendered.evenRowBackground,
        listPadding: rendered.listPadding,
        listMargin: rendered.listMargin,
        searchHeight: rendered.searchHeight,
        searchWidth: rendered.searchWidth,
        searchFont: rendered.searchFont,
        searchFontSize: rendered.searchFontSize,
        searchPaddingLeft: rendered.searchPaddingLeft,
        searchPaddingRight: rendered.searchPaddingRight,
        searchTextStartX: rendered.searchTextStartX,
        searchIconRect: rendered.searchIconRect,
        searchIconToTextGap: rendered.searchIconToTextGap,
        paginationPresent: rendered.paginationPresent,
        interLoaded: rendered.interLoaded,
        menuTextOpensList: "PASS",
        plusOpens,
        editOpens,
        editRecordConfirmed,
        editReturnsToList,
        staleModeCleared,
        dataActionRow: rendered.hasDataActionRow,
        apiErrors: browserErrors.slice(errorStart),
      });
    }

    console.log("BATCH5_NAVIGATION_TIMINGS " + JSON.stringify(navigationSamples));
    await writeFile(path.join(evidenceDir, "transaction-list-matrix.json"), JSON.stringify({
      isolatedMongo: true,
      browserErrors,
      navigationSamples,
      modules: matrix,
    }, null, 2));
    console.log("BATCH5_MODULE_MATRIX " + JSON.stringify(matrix));
    assert.equal(matrix.length, modules.length);
    assert.ok(matrix.every(row => row.menuTextOpensList === "PASS"), "Transaction text-menu navigation must open each intended list.");
    const editableLists = matrix.filter(row => row.plusOpens !== "not applicable");
    assert.ok(editableLists.every(row => row.plusOpens === "PASS" && row.editOpens === "PASS" && row.editRecordConfirmed === "PASS" && row.editReturnsToList === "PASS" && row.staleModeCleared === "PASS"), "Each explicit add/edit action must open the intended existing record and return to its list.");
    assert.ok(editableLists.every(row => row.saveColor === "rgb(255, 255, 255)" && row.saveBackground === "rgb(36, 84, 154)" && row.saveHeight === "32px"), "Entry Save/Update buttons must render in the approved blue 32px style.");
    assert.ok(matrix.every(row => row.headerHeight === 32 && row.headerBackground === "rgb(7, 89, 235)" && row.rowHeight === 36 && row.cellPadding === "3px 10px" && row.cellFontSize === "12px" && row.titleFontSize === "16px" && row.listPadding === "8px 12px" && row.listMargin === "8px 10px" && row.searchHeight === 32 && row.paginationPresent && row.interLoaded && row.oddRowBackground === "rgb(255, 255, 255)" && row.evenRowBackground === "rgb(247, 250, 255)"), "Every transaction list must match the compact reference dimensions, alternating row colors, and loaded font.");
    assert.ok(matrix.every(row => {
      const buttons = row.headerButtons;
      const add = buttons.find(button => /^New |^Add /i.test(button.text));
      const excel = buttons.find(button => /Excel/i.test(button.text));
      const pdf = buttons.find(button => /PDF/i.test(button.text));
      const print = buttons.find(button => /Print/i.test(button.text));
      return (!add || add.background === "rgb(36, 84, 154)") &&
        (!excel || excel.color === "rgb(21, 128, 61)") &&
        (!pdf || pdf.color === "rgb(220, 38, 38)") &&
        (!print || print.color === "rgb(71, 85, 105)");
    }), "Toolbar actions must use the approved semantic colors.");
    assert.ok(editableLists.every(row =>
      row.editDeleteColors.some(button => /Edit/i.test(button.label) && button.color === "rgb(180, 83, 9)") &&
      row.editDeleteColors.some(button => /Delete/i.test(button.label) && button.color === "rgb(220, 38, 38)")
    ), "Edit and Delete row actions must use the approved semantic colors.");
  } finally {
    socket?.close();
    if (chrome && chrome.exitCode === null) chrome.kill("SIGTERM");
    if (apiProcess && apiProcess.exitCode === null) apiProcess.kill("SIGTERM");
    if (viteProcess && viteProcess.exitCode === null) viteProcess.kill("SIGTERM");
    await mongoose.disconnect().catch(() => {});
    await replica.stop({ doCleanup: true, force: true });
    if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
  }
});
