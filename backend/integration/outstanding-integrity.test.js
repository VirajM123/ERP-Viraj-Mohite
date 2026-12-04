import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import mongoose from "mongoose";
import createP0FeaturesRouter, { recordStockMovements, StockMovement } from "../p0Features.js";
import { activeSettlementInvoiceReference, resolveLoadedSalesInvoice } from "../settlementAllocation.js";
import { hashPassword } from "../auth.js";

const port = Number(process.env.OUTSTANDING_TEST_MONGO_PORT);
const browser = process.env.OUTSTANDING_TEST_BROWSER === "1";

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitFor(check, description) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await Promise.resolve().then(check).catch(() => false);
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function stopAfter(t, child) {
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill();
      await exit;
    }
  });
}

async function verifyDashboardInBrowser(t, { root, frontend, password, firmId, updateFixture }) {
  const vite = spawn(process.execPath, ["--input-type=module", "-e",
    "const {createServer}=await import('vite'); await (await createServer({server:{host:'127.0.0.1',port:Number(process.env.ERP_TEST_VITE_PORT),strictPort:true,open:false}})).listen();",
  ], {
    cwd: new URL("../../", import.meta.url), env: { ...process.env, VITE_API_ROOT: root, ERP_TEST_VITE_PORT: new URL(frontend).port }, stdio: "ignore", windowsHide: true,
  });
  stopAfter(t, vite);
  await waitFor(() => fetch(frontend).then((response) => response.ok), "React development server");
  const profile = await mkdtemp(path.join(tmpdir(), "erp-outstanding-browser-"));
  const chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe", [
    "--headless=new", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  stopAfter(t, chrome);
  const debugPort = await waitFor(async () => (await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0], "Chrome debugging port");
  const targets = await fetch(`http://127.0.0.1:${debugPort}/json`).then((response) => response.json());
  const socket = new WebSocket(targets.find(({ type }) => type === "page").webSocketDebuggerUrl);
  t.after(() => socket.close());
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const replies = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const reply = replies.get(message.id);
    if (!reply) return;
    replies.delete(message.id);
    if (message.error) reply.reject(new Error(message.error.message));
    else reply.resolve(message.result);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    replies.set(requestId, { resolve, reject });
    socket.send(JSON.stringify({ id: requestId, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    assert.equal(result.exceptionDetails, undefined);
    return result.result.value;
  };
  await call("Page.navigate", { url: frontend });
  await waitFor(() => evaluate('!!document.querySelector("button.landing-login")'), "ERP landing page");
  await evaluate('document.querySelector("button.landing-login").click()');
  await waitFor(() => evaluate('!!document.querySelector("input[name=userName]")'), "ERP login form");
  await evaluate('document.querySelector("input[name=userName]").focus()');
  await call("Input.insertText", { text: "settlement-fixture" });
  await evaluate('document.querySelector("input[name=password]").focus()');
  await call("Input.insertText", { text: password });
  await evaluate('document.querySelector("input[name=password]").blur()');
  await waitFor(() => evaluate('document.querySelectorAll("select[name=firmId] option").length > 1'), "firm selection");
  await evaluate(`(() => {
    const firm = document.querySelector("select[name=firmId]");
    firm.value = ${JSON.stringify(firmId)};
    firm.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector("form").requestSubmit();
  })()`);
  const displayedOutstanding = () => evaluate('document.querySelector(".flash-dashboard-metric.outstanding strong")?.textContent');
  await waitFor(async () => (await displayedOutstanding()) === "₹ 300", "rendered ERP outstanding balance of INR 300");
  await updateFixture();
  await evaluate('window.dispatchEvent(new Event("erp:settlement-committed"))');
  await waitFor(async () => (await displayedOutstanding()) === "₹ 301", "refreshed ERP outstanding balance of INR 301");
}

test("outstanding follows committed invoice state on a disposable MongoDB replica set", { skip: !port }, async (t) => {
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const database = `erp_outstanding_test_${process.pid}_${Date.now()}`;
  await mongoose.connect(`mongodb://127.0.0.1:${port}/${database}`, { serverSelectionTimeoutMS: 4000, replicaSet: "erpOutstandingTest" });
  const scope = { distributorId: "D1", firmId: "F1" };
  const fixtureModel = (name) => mongoose.model(name, new mongoose.Schema({
    distributorId: String, firmId: String, BillNo: Number, LoadNo: Number, LoadSeries: String,
  }, { strict: false, collection: name }));
  const Sales = fixtureModel("T_Sal_Header");
  fixtureModel("T_Pur_Header");
  const Settlement = fixtureModel("T_SettleLoad");
  const app = express();
  app.use((req, _res, next) => { req.auth = scope; next(); });
  app.use(createP0FeaturesRouter({ authorizeRequest: () => (_req, _res, next) => next() }));
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  const original = { ...scope, BillSeries: "UE", BillNo: 95, PartyCode: "P", LoadSeries: "L", LoadNo: 7 };
  const [sale] = await Sales.create([
    { ...original, BillDate: "2026-11-30", BillAmount: 4381, receiptAllocated: 81 },
    { ...original, BillDate: "2025-11-30", NetAmount: 50 },
    { ...original, BillNo: 96, NetAmount: 0, BillAmount: 90 },
    { ...original, BillNo: 97, NetAmount: 20, BillStatus: "Cancelled" },
    { ...original, firmId: "F2", NetAmount: 600 },
  ]);
  await Settlement.create({ ...scope, bills: [{ billSeries: "UE", billNo: "95", cancel: "Y" }] });
  assert.equal(await Settlement.exists({ ...scope, bills: activeSettlementInvoiceReference(sale) }), null);
  await Settlement.create({ ...scope, bills: [{ SalesBillId: sale.id, billSeries: "OLD", billNo: "96", cancel: "N" }] });
  assert.ok(await Settlement.exists({ ...scope, bills: activeSettlementInvoiceReference(sale) }));
  const read = async () => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/reports/party-outstanding?account=P`);
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await read()).summary.debit, 4350);
  const session = await mongoose.startSession();
  t.after(() => session.endSession());
  const load = { LoadSeries: "L", LoadNo: 7 };
  const resolve = (snapshot) => resolveLoadedSalesInvoice({ sales: Sales, scope, load, snapshot, session });
  await assert.rejects(resolve({ BillSeries: "UE", BillNo: 95 }), { statusCode: 409 });
  assert.equal(String((await resolve({ SalesBillId: sale.id }))._id), sale.id);
  await assert.rejects(session.withTransaction(async () => {
    await Sales.updateOne({ ...scope, _id: sale.id }, { $set: { BillStatus: "CANCELLED" } }, { session });
    assert.equal((await read()).summary.debit, 4350);
    throw new Error("rollback fixture");
  }), /rollback fixture/);
  assert.equal((await read()).summary.debit, 4350);
  await session.withTransaction(() => Sales.updateOne({ ...scope, _id: sale.id }, { $set: { BillStatus: "CANCELLED" } }, { session }));
  assert.equal((await read()).summary.debit, 50);
  await StockMovement.init();
  await session.withTransaction(() => recordStockMovements({
    ...scope, godown: "G", movementDate: "2026-11-30", sourceType: "SALES", sourceId: sale.id, session, direction: -1,
    items: [{ productCode: "P", qty: 3, freeQty: 2, salesStockKey: { batchNo: "B", mrp: 45 } }],
  }));
  const movement = await StockMovement.findOne({ ...scope, sourceId: sale.id }).lean();
  assert.deepEqual([movement.batch, movement.mrp, movement.quantityOut], ["B", 45, 5]);
});

test("real settlement endpoints release a selected load assignment without cancelling the invoice", { skip: !port, timeout: 85000 }, async (t) => {
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const dbName = `erp_settlement_test_${process.pid}_${Date.now()}`;
  const uri = `mongodb://127.0.0.1:${port}/${dbName}?replicaSet=erpOutstandingTest`;
  const client = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 4000 });
  await client.connect();
  const db = client.db(dbName);
  t.after(async () => { await db.dropDatabase(); await client.close(); });
  const apiPort = await freePort();
  const frontend = browser ? `http://127.0.0.1:${await freePort()}` : "";

  const scope = { distributorId: "SYNTHETIC", firmId: "TEST" };
  const password = "SyntheticSettlement9!";
  await db.collection("Mas_Register").insertOne({
    ...scope, userName: "settlement-fixture", password: await hashPassword(password),
    firmCode: "TEST", firmName: "Synthetic firm", role: "DISTRIBUTOR_ADMIN", isActive: true,
  });
  await db.collection("Mas_Account").insertOne({ ...scope, accountCode: "P", accountName: "Test Customer", isActive: true });
  const sales = db.collection("T_Sal_Header");
  const original = { ...scope, IsLoaded: true, isActive: true, NetAmount: 100, BillSeries: "UE", BillDate: "2026-11-30", PartyCode: "P" };
  const inserted = await sales.insertMany([
    { ...original, BillNo: 95, LoadSeries: "L", LoadNo: 7, NetAmount: null, BillAmount: 100 },
    { ...original, BillNo: 96, BillDate: "2026-10-01", CompanyCode: "PENDING-TEST", SalesmanName: "Legacy Salesman", LoadSeries: "L", LoadNo: 7 },
    { ...original, BillNo: 96, LoadSeries: "L", LoadNo: 8, BillDate: "2025-11-30" },
  ]);
  const [removedId, pendingId, otherId] = Object.values(inserted.insertedIds);
  await db.collection("T_Load_Header").insertOne({
    DistributorId: scope.distributorId, FirmId: scope.firmId, LoadSeries: "L", LoadNo: 7, LoadDate: "2026-11-30",
    Bills: [removedId, pendingId].map((invoiceId, index) => ({ SalesBillId: String(invoiceId), BillSeries: "UE", BillNo: 95 + index, PartyCode: "P" })),
  });

  const server = spawn(process.execPath, ["server.js"], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, MONGODB_URI: uri, PORT: String(apiPort), JWT_SECRET: "synthetic-settlement-local-test-secret-only", NODE_ENV: "test", CORS_ORIGINS: frontend || "http://127.0.0.1" },
    windowsHide: true,
  });
  let logs = "";
  server.stdout.on("data", (data) => { logs = (logs + data).slice(-4000); });
  server.stderr.on("data", (data) => { logs = (logs + data).slice(-4000); });
  server.on("error", (error) => { logs = `${logs}\n${error.stack || error.message}`.slice(-4000); });
  stopAfter(t, server);
  const root = `http://127.0.0.1:${apiPort}`;
  let ready = false;
  let lastReadyStatus = "unreachable";
  for (let attempt = 0; attempt < 900 && server.exitCode === null; attempt++) {
    const response = await fetch(`${root}/health/ready`).catch(() => null);
    lastReadyStatus = response?.status ?? "unreachable";
    if (response?.ok) { ready = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, `API readiness failed; status=${lastReadyStatus}; childExit=${server.exitCode}; logs=${logs}`);
  const request = async (path, { method = "GET", body, token, expectedStatus } = {}) => {
    const response = await fetch(`${root}/api${path}`, {
      method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (expectedStatus) {
      assert.equal(response.status, expectedStatus, JSON.stringify(result));
      return result;
    }
    assert.equal(response.ok, true, `${path} returned ${response.status}: ${JSON.stringify(result)}\n${logs}`);
    return result;
  };
  const { token } = await request("/login", { method: "POST", body: { userName: "settlement-fixture", password, firmId: scope.firmId } });
  assert.ok(token);
  const businessToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const shiftBusinessDate = (days) => {
    const date = new Date(`${businessToday}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  await db.collection("Mas_Company").insertOne({ ...scope, companyCode: "C1", companyName: "Stock Company", isActive: true });
  await db.collection("Mas_Product").insertOne({
    ...scope, productCode: "STOCK-REF", productName: "Stock Reference Product", companyCode: "C1",
    basicUnit: "PCS", boxPack: 1, Reorder_Level: 6, Min_Stock_Holding: 8, isActive: true,
  });
  await db.collection("Mas_Stock").insertMany([
    { ...scope, GDCode: "G1", ProdCode: "STOCK-REF", Batch: "NEAR", ExpDt: shiftBusinessDate(10), MRP: 100, PRate: 20, Qty: 5, BoxPack: 1 },
    { ...scope, GDCode: "G1", ProdCode: "STOCK-REF", Batch: "EXPIRED", ExpDt: shiftBusinessDate(-1), MRP: 100, PRate: 20, Qty: 4, BoxPack: 1 },
    { ...scope, GDCode: "G1", ProdCode: "STOCK-REF", Batch: "ZERO", ExpDt: shiftBusinessDate(10), MRP: 100, PRate: 20, Qty: 0, BoxPack: 1 },
    { ...scope, GDCode: "G1", ProdCode: "STOCK-REF", Batch: "NEGATIVE", ExpDt: shiftBusinessDate(10), MRP: 100, PRate: 20, Qty: -2, BoxPack: 1 },
    { distributorId: "OTHER", firmId: "OTHER", GDCode: "G1", ProdCode: "STOCK-REF", Batch: "OTHER-TENANT", ExpDt: shiftBusinessDate(10), MRP: 100, PRate: 20, Qty: 99, BoxPack: 1 },
  ]);
  await t.test("SP009 Current Stock includes only requested quantity classes", async () => {
    const positive = await request("/reports/current-stock?companyCode=C1&godownCode=G1", { token });
    assert.deepEqual(positive.rows.map((row) => row.Batch), ["EXPIRED", "NEAR"]);
    assert.equal(positive.rows.reduce((sum, row) => sum + row.TotalQty, 0), 9);
    const zero = await request("/reports/current-stock?reportFilter=zero&godownCode=G1", { token });
    assert.deepEqual(zero.rows.map((row) => row.Batch), ["ZERO"]);
    const negative = await request("/reports/current-stock?reportFilter=negative&godownCode=G1", { token });
    assert.deepEqual(negative.rows.map((row) => row.Batch), ["NEGATIVE"]);
    const all = await request("/reports/current-stock?includeZero=Y&includeNegative=Y&godownCode=G1", { token });
    assert.deepEqual(all.rows.map((row) => row.Batch).sort(), ["EXPIRED", "NEAR", "NEGATIVE", "ZERO"].sort());
  });
  await t.test("SP017 Near-Expiry Stock uses the business reference date and tenant", async () => {
    const report = await request("/p0/reports/catalog/near-expiry-stock?product=STOCK-REF&godownCode=G1&expiryDays=30", { token });
    assert.deepEqual(report.rows.map((row) => row.Batch), ["NEAR"]);
    assert.equal(report.rows[0].Quantity, 5);
    assert.equal(report.rows[0].Expiry, shiftBusinessDate(10));
  });
  await t.test("SP018 Expired Stock excludes zero and negative quantities", async () => {
    const report = await request("/p0/reports/catalog/expired-stock?product=STOCK-REF&godownCode=G1", { token });
    assert.deepEqual(report.rows.map((row) => row.Batch), ["EXPIRED"]);
    assert.equal(report.rows[0].Quantity, 4);
  });
  await t.test("SP019 Reorder Stock compares each batch with the saved reorder level", async () => {
    const report = await request("/p0/reports/catalog/reorder-stock?product=STOCK-REF&godownCode=G1", { token });
    assert.deepEqual(report.rows.map((row) => row.Batch).sort(), ["EXPIRED", "NEAR", "NEGATIVE", "ZERO"].sort());
    assert.ok(report.rows.every((row) => row.ReorderLevel === 6 && row.Quantity <= row.ReorderLevel));
  });
  await sales.insertOne({ ...scope, BillSeries: "26/27", BillNo: 1, PartyCode: "P", PartyName: "Test Customer", BillDate: "2026-11-30", NetAmount: 0, isActive: true });
  const slashLookup = await request(`/sales/find-bill?distributorId=${scope.distributorId}&firmId=${scope.firmId}&billSeries=${encodeURIComponent("26/27")}&billNo=1`, { token });
  assert.equal(slashLookup.bill.BillSeries, "26/27");
  const crossTenantLookup = await request(`/sales/find-bill?distributorId=OTHER&firmId=${scope.firmId}&billSeries=${encodeURIComponent("26/27")}&billNo=1`, { token, expectedStatus: 403 });
  assert.equal(crossTenantLookup.success, false);
  const creditNotes = db.collection("T_CreditNote_Header");
  await creditNotes.deleteMany(scope);
  const creditFixture = Array.from({ length: 11 }, (_, index) => ({
    ...scope,
    CreditNoteSeries: "CN",
    CreditNoteNo: index + 1,
    VDate: `2026-11-${String(index + 1).padStart(2, "0")}`,
    PartyCode: "P",
    PartyName: "Test Customer",
    NetAmount: index + 1,
    isActive: true,
  }));
  await creditNotes.insertMany(creditFixture);
  const creditQuery = (extra) => `/credit-note/list?distributorId=${scope.distributorId}&firmId=${scope.firmId}&${extra}`;
  const emptyCreditList = await request(creditQuery("page=1&limit=10&partyCode=NO-MATCH"), { token });
  assert.equal(emptyCreditList.success, true);
  assert.deepEqual(emptyCreditList.creditNotes, []);
  assert.equal(emptyCreditList.pagination.totalRecords, 0);
  const firstCreditPage = await request(creditQuery("page=1&limit=10"), { token });
  assert.equal(firstCreditPage.creditNotes.length, 10);
  assert.equal(firstCreditPage.pagination.startRecord, 1);
  assert.equal(firstCreditPage.pagination.endRecord, 10);
  const secondCreditPage = await request(creditQuery("page=2&limit=10"), { token });
  assert.equal(secondCreditPage.creditNotes.length, 1);
  assert.equal(secondCreditPage.pagination.startRecord, 11);
  assert.equal(secondCreditPage.pagination.endRecord, 11);
  const payload = {
    ...scope, loadSeries: "L", loadNo: 7, settlementDate: "2026-11-30",
    items: [
      { billSeries: "UE", billNo: 95, partyCode: "P", originalBillAmount: 100, cancel: "Y", cancelInvoice: false },
      { billSeries: "UE", billNo: 96, partyCode: "P", originalBillAmount: 100, pending: "Y" },
    ],
  };
  const ambiguous = structuredClone(payload);
  delete ambiguous.items[0].cancelInvoice;
  const rejected = await fetch(`${root}/api/settle-load`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(ambiguous),
  });
  assert.equal(rejected.status, 400);
  assert.equal((await sales.findOne({ _id: removedId })).LoadNo, 7);
  assert.equal(await db.collection("T_SettleLoad").countDocuments(scope), 0);
  const saved = await request("/settle-load", { method: "POST", body: payload, token });
  assert.equal((await sales.findOne({ _id: removedId })).LoadNo, null);
  assert.notEqual((await sales.findOne({ _id: removedId })).IsBillCancelled, true);
  assert.equal((await sales.findOne({ _id: pendingId })).LoadNo, 7);
  assert.equal((await sales.findOne({ _id: otherId })).LoadNo, 8);
  const persisted = await db.collection("T_SettleLoad").findOne({ _id: new mongoose.Types.ObjectId(saved.data._id) });
  assert.equal(persisted.bills[0].invoiceAction, "REMOVE_FROM_LOAD");
  assert.equal(persisted.bills[0].SalesBillId, String(removedId));
  await request(`/settle-load/${saved.data._id}`, {
    method: "PUT", body: { items: payload.items, narration: "Edited through the legacy route" }, token,
  });
  const edited = await db.collection("T_SettleLoad").findOne({ _id: persisted._id });
  assert.equal(edited.narration, "Edited through the legacy route");
  assert.equal(edited.bills[0].SalesBillId, String(removedId));
  const createLoadPath = `/create-load/sales-bills?distributorId=${scope.distributorId}&firmId=${scope.firmId}&company=Pending%20Company&companyCode=PENDING-TEST&salesmen=SM&salesmanNames=Legacy%20Salesman&fromDate=2026-09-10`;
  // Historical settled load still lists the invoice, although the sales header is unassigned.
  await sales.updateOne({ _id: pendingId }, { $set: { LoadSeries: "", LoadNo: null, IsLoaded: false } });
  const historicalPending = await request(`${createLoadPath}&toDate=2026-10-01`, { token });
  assert.deepEqual(historicalPending.bills.map((bill) => bill._id), [String(pendingId)]);
  await sales.updateOne({ _id: pendingId }, { $set: { LoadSeries: "L", LoadNo: 7, IsLoaded: true } });
  await request(`/settle-load/${saved.data._id}`, {
    method: "PUT", token, body: {
      items: [payload.items[0], { ...payload.items[1], billDate: "2026-10-01", transferToNextLoad: true }],
    },
  });
  const eligible = await request(`${createLoadPath}&toDate=2026-10-01`, { token });
  assert.deepEqual(eligible.bills.map((bill) => bill._id), [String(pendingId)]);
  const outsideRange = await request(`${createLoadPath}&toDate=2026-09-30`, { token });
  assert.deepEqual(outsideRange.bills, []);
  const differentSalesman = await request(`${createLoadPath.replace("salesmen=SM&salesmanNames=Legacy%20Salesman", "salesmen=OTHER")}&toDate=2026-10-01`, { token });
  assert.deepEqual(differentSalesman.bills, []);
  const differentCompany = await request(`${createLoadPath.replace("company=Pending%20Company&companyCode=PENDING-TEST", "company=OTHER")}&toDate=2026-10-01`, { token });
  assert.deepEqual(differentCompany.bills, []);
  await t.test("SP020 Party Outstanding", async () => {
    const report = await request("/p0/reports/party-outstanding", { token });
    assert.equal(report.summary.debit, 300);
  });
  await t.test("SP021 Customer Ageing", async () => {
    const report = await request("/p0/reports/catalog/customer-ageing", { token });
    assert.equal(report.rows.reduce((sum, row) => sum + row.Outstanding, 0), 300);
  });
  await t.test("SP022 Credit Control", async () => {
    const report = await request("/p0/reports/credit-control?account=P", { token });
    assert.equal(report.rows[0].outstanding, 300);
  });
  const billing = await request("/p0/sales/customer-details?accountCode=P", { token });
  assert.equal(billing.outstanding, 300);
  await request(`/settle-load/${saved.data._id}`, { method: "DELETE", body: scope, token });
  assert.equal((await sales.findOne({ _id: pendingId })).LoadNo, null);
  assert.equal((await sales.findOne({ _id: otherId })).LoadNo, 8);
  if (browser) {
    await verifyDashboardInBrowser(t, {
      root, frontend, password, firmId: scope.firmId,
      updateFixture: () => sales.updateOne({ ...scope, _id: removedId }, { $set: { BillAmount: 101 } }),
    });
  }
  const { insertedId: invoiceId } = await sales.insertOne({
    ...original, BillNo: 100, BillSeries: "DIRECT", NetAmount: 20000, IsLoaded: false,
  });
  const receiptPath = "/transaction/receipt";
  const receiptBody = {
    ...scope, idempotencyKey: "synthetic-direct-receipt-001", partyId: "P", partyName: "Test Customer",
    receiptDate: "2026-11-30", receiptSeries: "RC", bankCash: "Cash", receiptAmount: 5000,
    receiptBills: [{ trnSeries: "DIRECT", trnNo: "100", trnDate: "2026-11-30", nowAdjust: 5000 }],
  };
  const duplicates = await Promise.all([1, 2].map(() =>
    request(receiptPath, { method: "POST", body: receiptBody, token })));
  const receiptData = duplicates[0].data;
  assert.equal(duplicates[1].data._id, receiptData._id);
  assert.equal(receiptData.receiptBills[0].salesInvoiceId, String(invoiceId));
  assert.equal((await sales.findOne({ _id: invoiceId })).receiptAllocated, 5000);
  const directOutstanding = async () => (await request("/p0/reports/party-outstanding", { token }))
    .rows.find((row) => row.series === "DIRECT").debit;
  assert.equal(await directOutstanding(), 15000);
  await request(`${receiptPath}/${receiptData._id}`, {
    method: "PUT", token, body: {
      ...receiptBody, rno: receiptData.rno, receiptAmount: 8000,
      receiptBills: [{ ...receiptBody.receiptBills[0], nowAdjust: 8000 }],
    },
  });
  assert.equal((await sales.findOne({ _id: invoiceId })).receiptAllocated, 8000);
  assert.equal(await directOutstanding(), 12000);
  const journals = db.collection("Acc_Journal");
  // The financial reports include both the original event and its reversal.
  const journalFilter = { ...scope, sourceType: "RECEIPT", sourceId: receiptData._id };
  const partyCredit = async () => (await journals.find(journalFilter).toArray())
    .flatMap(({ lines }) => lines).filter(({ accountCode }) => accountCode === "P")
    .reduce((sum, { credit, debit }) => sum + credit - debit, 0);
  assert.equal(await partyCredit(), 8000);
  assert.equal(await journals.countDocuments(journalFilter), 3);
  await sales.updateOne({ _id: invoiceId }, { $set: { BillNo: 101, receiptAllocated: 0 } });
  assert.deepEqual(await request("/receipt/bill-balance?billSeries=DIRECT&billNo=101", { token }),
    { success: true, paidAmount: 8000, pendingAmount: 12000 });
  await sales.updateOne({ _id: invoiceId }, { $set: { receiptAllocated: 8000 } });
  await request(`${receiptPath}/${receiptData._id}`, { method: "DELETE", body: scope, token });
  assert.equal((await sales.findOne({ _id: invoiceId })).receiptAllocated, 0);
  assert.equal(await directOutstanding(), 20000);
  assert.equal(await partyCredit(), 0);
  assert.equal(await journals.countDocuments(journalFilter), 4);

  const { insertedId: alternateInvoiceId } = await sales.insertOne({
    ...original, BillNo: 102, BillSeries: "ALT", NetAmount: 10000, IsLoaded: false,
  });
  const alternateBody = {
    billSeries: "ALT", billNo: "102", receiptAmount: 3000, bankCode: "Cash",
    receiptDate: receiptBody.receiptDate, idempotencyKey: "synthetic-alternate-receipt-001",
    partyId: "OTHER", receiptSource: "SETTLE_LOAD",
  };
  await sales.insertOne({ ...original, firmId: "OTHER", BillSeries: "ALT", BillNo: 103 });
  await request("/receipt", { method: "POST", token, expectedStatus: 404, body: { ...alternateBody, billNo: "103" } });
  await request("/receipt", { method: "POST", token, expectedStatus: 409, body: { ...alternateBody, receiptAmount: 10001 } });
  assert.equal(Number((await sales.findOne({ _id: alternateInvoiceId })).receiptAllocated || 0), 0);
  const alternateResults = await Promise.all([1, 2].map(() =>
    request("/receipt", { method: "POST", body: alternateBody, token })));
  const alternateReceipt = alternateResults[0].receipt;
  assert.equal(alternateResults[1].receipt._id, alternateReceipt._id);
  assert.equal(alternateReceipt.partyId, "P");
  assert.equal(alternateReceipt.receiptSource, "DIRECT");
  assert.equal(alternateReceipt.receiptBills[0].salesInvoiceId, String(alternateInvoiceId));
  assert.equal((await sales.findOne({ _id: alternateInvoiceId })).receiptAllocated, 3000);
  assert.deepEqual(await request("/receipt/bill-balance?billSeries=ALT&billNo=102", { token }),
    { success: true, paidAmount: 3000, pendingAmount: 7000 });
  const alternateJournalFilter = { ...scope, sourceType: "RECEIPT", sourceId: alternateReceipt._id };
  const alternateJournals = await journals.find(alternateJournalFilter).toArray();
  assert.equal(alternateJournals.length, 1);
  assert.equal(alternateJournals[0].lines.find(({ accountCode }) => accountCode === "P").credit, 3000);
  await request(`${receiptPath}/${alternateReceipt._id}`, { method: "DELETE", token, body: scope });
  assert.equal((await sales.findOne({ _id: alternateInvoiceId })).receiptAllocated, 0);
  assert.equal(await journals.countDocuments(alternateJournalFilter), 2);

  await db.collection("Mas_Company").insertOne({ ...scope, companyCode: "STOCK", companyName: "Stock test" });
  await db.collection("Mas_Godown").insertMany([
    { ...scope, godownCode: "G1", godownName: "Stock test godown" },
    { ...scope, godownCode: "G2", godownName: "Replacement godown" },
  ]);
  await db.collection("Mas_Product").insertMany(["ST1", "ST2"].map((productCode) => ({
    ...scope, productCode, productName: productCode, companyCode: "STOCK", basicUnit: "PCS",
    gst: 0, isActive: true,
  })));
  const stock = db.collection("Mas_Stock");
  const originalKey = { ...scope, GDCode: "G1", ProdCode: "ST1", Batch: "B1", MRP: 110 };
  const replacementKey = { ...scope, GDCode: "G2", ProdCode: "ST2", Batch: "B2", MRP: 120 };
  await stock.insertMany([originalKey, replacementKey].map((key) => ({
    ...key, Qty: 500, SRate: 100, PRate: 80, IsLocked: "N", BoxPack: 1, InBoxPack: 1, isActive: true,
  })));
  const stockMovements = db.collection("Inv_StockMovement");
  await stockMovements.insertMany([originalKey, replacementKey].map((key) => ({
    ...scope, sourceType: "OPENING_STOCK", sourceId: key.ProdCode, godown: key.GDCode,
    productCode: key.ProdCode, batch: key.Batch, mrp: key.MRP, quantityIn: 500, quantityOut: 0,
    movementDate: "2026-01-01",
  })));
  const assertStockReports = async (key, expectedQty) => {
    const filter = `product=${key.ProdCode}&godownCode=${key.GDCode}`;
    for (const report of ["batch-stock", "godown-stock", "stock-valuation"]) {
      const { rows } = await request(`/p0/reports/catalog/${report}?${filter}`, { token });
      assert.equal(rows[0].Quantity, expectedQty, report);
      assert.equal(rows[0].StockValueAtPurchaseRate, expectedQty * 80, report);
    }
    const { rows } = await request(`/p0/reports/stock-movement?${filter}`, { token });
    assert.equal(rows.at(-1).BalanceQty, expectedQty);
  };
  const salePayload = (key, qty, free = 0) => ({
    ...scope, BillDate: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
    BillSeries: "STOCK", BillNo: 1, SalesEntryType: "COUNTER_SALES",
    CompanyCode: "STOCK", PartyCode: "P", PartyName: "Test Customer", GDCode: key.GDCode,
    items: [{ productCode: key.ProdCode, batchNo: key.Batch, mrp: key.MRP, units: "PCS", qty, free, rate: 100 }],
  });
  const stockQty = async (key) => (await stock.findOne(key)).Qty;
  const { bill: stockSale } = await request("/sales", { method: "POST", body: salePayload(originalKey, 100), token });
  const salePath = `/sales/${stockSale._id}`;
  const movement = (sourceType) => stockMovements.findOne({ ...scope, sourceId: stockSale._id, sourceType });
  const saleJournals = { ...scope, sourceType: "SALES", sourceId: stockSale._id };
  const netPartyDebit = async () => (await journals.find(saleJournals).toArray())
    .flatMap(({ lines }) => lines).filter(({ accountCode }) => accountCode === "P")
    .reduce((sum, { debit, credit }) => sum + debit - credit, 0);
  assert.equal(await stockQty(originalKey), 400);
  assert.equal((await movement("SALES")).quantityOut, 100);
  assert.equal(await netPartyDebit(), 10000);
  await request(salePath, { method: "PUT", body: salePayload(originalKey, 70), token });
  assert.equal(await stockQty(originalKey), 430);
  assert.equal((await movement("SALES")).quantityOut, 70);
  assert.equal(await netPartyDebit(), 7000);
  await assertStockReports(originalKey, 430);
  await request(salePath, { method: "PUT", body: salePayload(originalKey, 120), token });
  assert.equal(await stockQty(originalKey), 380);
  assert.equal(await netPartyDebit(), 12000);
  await request(salePath, { method: "PUT", body: salePayload(replacementKey, 501), token, expectedStatus: 500 });
  assert.equal(await stockQty(originalKey), 380);
  assert.equal(await stockQty(replacementKey), 500);
  assert.equal(await netPartyDebit(), 12000);
  await request(salePath, { method: "PUT", body: salePayload(replacementKey, 117, 3), token });
  assert.equal(await stockQty(originalKey), 500);
  assert.equal(await stockQty(replacementKey), 380);
  const outgoing = await movement("SALES");
  assert.deepEqual([outgoing.productCode, outgoing.batch, outgoing.mrp, outgoing.quantityOut], ["ST2", "B2", 120, 120]);
  await request(salePath, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(replacementKey), 500);
  assert.equal(await netPartyDebit(), 0);
  assert.equal((await movement("SALES_CANCEL")).quantityIn, 120);
  await assertStockReports(replacementKey, 500);
  await request(salePath, { method: "DELETE", body: scope, token, expectedStatus: 404 });
  assert.equal(await stockQty(replacementKey), 500);
  assert.equal(await stockMovements.countDocuments({ ...scope, sourceId: stockSale._id, sourceType: "SALES_CANCEL" }), 1);

  await db.collection("Mas_Product").updateOne({ ...scope, productCode: originalKey.ProdCode }, { $set: { boxPack: 30 } });
  await stock.updateOne(originalKey, { $set: { BoxPack: 30, Qty: 1000 } });
  const originalOpening = { ...scope, sourceType: "OPENING_STOCK", sourceId: originalKey.ProdCode };
  await stockMovements.updateOne(originalOpening, { $set: { quantityIn: 1000 } });
  const packedSale = (qty, units = "BAG", free = 0) => {
    const payload = salePayload(originalKey, qty, free);
    return {
      ...payload, BillSeries: "PACK", salesUnitVersion: 1,
      items: [{ ...payload.items[0], units, boxPack: 30, salesUnitBasis: { basicUnit: "PCS", rateBasis: "BASIC" } }],
    };
  };
  const { bill: packedBill } = await request("/sales", { method: "POST", body: packedSale(10), token });
  const packedPath = `/sales/${packedBill._id}`;
  const verifyPackedSale = async (closing, outgoing) => {
    assert.equal(await stockQty(originalKey), closing);
    assert.equal((await stockMovements.findOne({ ...scope, sourceId: packedBill._id, sourceType: "SALES" })).quantityOut, outgoing);
    await assertStockReports(originalKey, closing);
  };
  await verifyPackedSale(700, 300);
  const { rows: packedProductLedger } = await request(`/reports/product-ledger?product=${originalKey.ProdCode}&godownCode=G1`, { token });
  const packedLedgerEntry = packedProductLedger.find((row) => row.TrnSeries === "PACK");
  assert.equal(packedLedgerEntry.LessQty, 300);
  assert.equal(packedLedgerEntry.BalanceQty, 700);
  const previousDate = new Date(`${packedBill.BillDate}T00:00:00Z`);
  previousDate.setUTCDate(previousDate.getUTCDate() - 1);
  const toDate = previousDate.toISOString().slice(0, 10);
  const reportQuery = new URLSearchParams({ ...scope, fromDate: toDate, toDate, godownCode: "G1" });
  const { data: packedHistoricalStock } = await request(`/reports/stock-and-sales?${reportQuery}`, { token });
  assert.equal(packedHistoricalStock.find((row) => row.ProductCode === originalKey.ProdCode).StockQty, 1000);
  for (const [payload, closing, outgoing] of [
    [packedSale(15), 550, 450],
    [packedSale(5), 850, 150],
    [packedSale(150, "PCS"), 850, 150],
    [packedSale(5, "BAG", 2), 790, 210],
    [packedSale(5, "BAG", 4), 730, 270],
    [packedSale(5), 850, 150],
    [packedSale(5, "BAG", 2), 790, 210],
    [{ ...packedSale(5, "BAG", 2), Narration: "Stock-neutral edit" }, 790, 210],
    [{ ...packedSale(5, "BAG", 2), Narration: "Stock-neutral edit" }, 790, 210],
  ]) {
    await request(packedPath, { method: "PUT", body: payload, token });
    await verifyPackedSale(closing, outgoing);
  }
  await request(packedPath, { method: "DELETE", body: scope, token });
  await request(packedPath, { method: "DELETE", body: scope, token, expectedStatus: 404 });
  assert.equal(await stockQty(originalKey), 1000);
  assert.equal((await stockMovements.findOne({ ...scope, sourceId: packedBill._id, sourceType: "SALES_CANCEL" })).quantityIn, 210);
  const saleA = (qty) => ({ ...packedSale(qty, "PCS"), BillSeries: "PACKA" });
  const { bill: firstSale } = await request("/sales", { method: "POST", body: saleA(100), token });
  assert.equal(await stockQty(originalKey), 900);
  const { bill: secondSale } = await request("/sales", { method: "POST", body: { ...saleA(50), BillSeries: "PACKB" }, token });
  assert.equal(await stockQty(originalKey), 850);
  await request(`/sales/${firstSale._id}`, { method: "PUT", body: saleA(150), token });
  await assertStockReports(originalKey, 800);
  await request(`/sales/${firstSale._id}`, { method: "DELETE", body: scope, token });
  await assertStockReports(originalKey, 950);
  await request(`/sales/${secondSale._id}`, { method: "DELETE", body: scope, token });
  await assertStockReports(originalKey, 1000);
  await db.collection("Mas_Product").updateOne({ ...scope, productCode: originalKey.ProdCode }, { $unset: { boxPack: "" } });
  await stock.updateOne(originalKey, { $set: { BoxPack: 1, Qty: 500 } });
  await stockMovements.updateOne(originalOpening, { $set: { quantityIn: 500 } });

  const { bill: returnSale } = await request("/sales", { method: "POST", body: salePayload(originalKey, 100), token });
  const returnItem = (qty) => ({
    ProductCode: "ST1", Batch: "B1", MRP: 110, Qty: qty, PRate: 80, Rate: 100, TRN: "GDR",
  });
  const salesReturn = (quantities) => ({
    ...scope, CreditNoteSeries: "STCR", CreditNoteNo: 1, VDate: returnSale.BillDate,
    BillSeries: returnSale.BillSeries, BillNo: returnSale.BillNo,
    PartyCode: "P", PartyName: "Test Customer", GDCode: "G1", CompanyCode: "STOCK",
    items: quantities.map(returnItem),
  });
  const { data: credit } = await request("/credit-note", { method: "POST", body: salesReturn([20]), token });
  assert.equal(await stockQty(originalKey), 420);
  const netNoteAmount = async (sourceType, sourceId, accountCode) => {
    const entries = await journals.find({ ...scope, sourceType, sourceId }).toArray();
    for (const entry of entries) {
      assert.equal(entry.lines.reduce((net, line) => net + line.debit - line.credit, 0), 0);
    }
    return entries.flatMap(({ lines }) => lines).filter((line) => line.accountCode === accountCode)
      .reduce((sum, line) => sum + line.debit - line.credit, 0);
  };
  assert.equal(await netNoteAmount("CREDIT_NOTE", credit._id, "P"), -2000);
  const creditPath = `/credit-note/${credit._id}`;
  await request(creditPath, { method: "PUT", body: salesReturn([30]), token });
  assert.equal(await stockQty(originalKey), 430);
  assert.equal(await netNoteAmount("CREDIT_NOTE", credit._id, "P"), -3000);
  const salesOverReturn = await request("/credit-note", { method: "POST", body: salesReturn([40, 40]), token, expectedStatus: 400 });
  assert.match(salesOverReturn.message, /exceeds the remaining quantity/);
  assert.equal(await stockQty(originalKey), 430);
  await request(creditPath, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 400);
  assert.equal(await netNoteAmount("CREDIT_NOTE", credit._id, "P"), 0);
  await request(creditPath, { method: "DELETE", body: scope, token, expectedStatus: 404 });
  assert.equal(await stockQty(originalKey), 400);
  const { data: firstPartial } = await request("/credit-note", { method: "POST", body: salesReturn([40]), token });
  const { data: secondPartial } = await request("/credit-note", { method: "POST", body: salesReturn([30]), token });
  const thirdPartial = await request("/credit-note", { method: "POST", body: salesReturn([40]), token, expectedStatus: 400 });
  assert.match(thirdPartial.message, /exceeds the remaining quantity/);
  assert.equal(await stockQty(originalKey), 470);
  for (const note of [firstPartial, secondPartial]) {
    await request(`/credit-note/${note._id}`, { method: "DELETE", body: scope, token });
  }
  const damageReturn = salesReturn([20]);
  damageReturn.items[0].TRN = "DGR";
  const { data: damaged } = await request("/credit-note", { method: "POST", body: damageReturn, token });
  const damagedStock = db.collection("Mas_DamStock");
  const damageReportPath = `/reports/damage-stock?godownCode=G1&fromDate=${returnSale.BillDate}&toDate=${returnSale.BillDate}`;
  const assertDamageReturn = async (qty) => {
    assert.equal(await stockQty(originalKey), 400);
    assert.equal((await damagedStock.findOne(originalKey)).Qty, qty);
    const { rows } = await request(damageReportPath, { token });
    const damageRow = rows.find((row) => row.ProductCode === "ST1");
    assert.equal(damageRow.Qty, qty);
    assert.equal(damageRow.Amount, qty * 80);
    const { rows: ledger } = await request("/p0/reports/stock-movement?product=ST1&godownCode=G1", { token });
    assert.equal(ledger.filter((row) => row.Movement === "Damaged Stock In").at(-1).BalanceQty, qty);
    assert.equal(ledger.filter((row) => !row.Movement.startsWith("Damaged")).at(-1).BalanceQty, 400);
    assert.equal(await netNoteAmount("CREDIT_NOTE", damaged._id, "P"), -qty * 100);
  };
  await assertDamageReturn(20);
  damageReturn.CreditNoteNo = damaged.CreditNoteNo;
  damageReturn.items[0].Qty = 30;
  await request(`/credit-note/${damaged._id}`, { method: "PUT", body: damageReturn, token });
  await assertDamageReturn(30);
  const { rows: historicalStock } = await request("/reports/as-on-date-stock?godownCode=G1&asOnDate=2026-01-01", { token });
  assert.equal(historicalStock.find((row) => row.ProdCode === "ST1").TotalQty, 500);
  assert.equal(damaged.salesInvoiceId, returnSale._id);
  await sales.updateOne({ ...scope, BillSeries: returnSale.BillSeries, BillNo: returnSale.BillNo }, { $set: { BillNo: 800 } });
  await request(`/credit-note/${damaged._id}`, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 400);
  assert.equal((await damagedStock.findOne(originalKey)).Qty, 0);
  assert.equal(await netNoteAmount("CREDIT_NOTE", damaged._id, "P"), 0);
  assert.equal((await sales.findOne({ ...scope, BillSeries: returnSale.BillSeries, BillNo: 800 })).NetAmount, 10000);
  assert.equal((await request(damageReportPath, { token })).rows.length, 0);
  await request(`/sales/${returnSale._id}`, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 500);

  await db.collection("Mas_OtherAccount").insertOne({
    ...scope, accountCode: "STSUP", accountName: "Stock supplier", isActive: true,
  });
  const purchasePayload = (quantity) => ({
    ...scope, invoiceDate: salePayload(originalKey, 1).BillDate,
    company: "STOCK", gdCode: originalKey.GDCode,
    supplierCode: "STSUP", supplierName: "Stock supplier", vouSer: "STPUR", vouNo: 1,
    items: [{ productCode: originalKey.ProdCode, batchNo: originalKey.Batch, mrp: originalKey.MRP, quantity, purRate: 80, salesRate: 100 }],
  });
  await db.collection("Mas_Product").updateOne({ ...scope, productCode: originalKey.ProdCode }, { $set: { boxPack: 30 } });
  await stock.updateOne(originalKey, { $set: { BoxPack: 30, Qty: 1000 } });
  await stockMovements.updateOne(originalOpening, { $set: { quantityIn: 1000 } });
  const packedPurchase = (quantity, unitId = "BAG", free = 0, { purRate = 80, salesRate = 100, disc1 = 0 } = {}) => {
    const payload = purchasePayload(quantity);
    return {
      ...payload, vouSer: "PACKPUR", purchaseUnitVersion: 1,
      items: [{ ...payload.items[0], unitId, boxPack: 30, free, purRate, salesRate, disc1,
        purchaseUnitBasis: { basicUnit: "PCS", rateBasis: "BASIC", enteredQuantity: quantity, enteredFreeQuantity: free, enteredRate: purRate } }],
    };
  };
  const { data: { header: packedPurchaseBill } } = await request("/purchase", { method: "POST", body: packedPurchase(10), token });
  const packedPurchasePath = `/purchase/${packedPurchaseBill._id}`;
  const verifyPackedPurchase = async (closing, incoming) => {
    assert.equal(await stockQty(originalKey), closing);
    assert.equal((await stockMovements.findOne({ ...scope, sourceId: packedPurchaseBill._id, sourceType: "PURCHASE" })).quantityIn, incoming);
    const { rows: ledger } = await request(`/p0/reports/stock-movement?product=${originalKey.ProdCode}&godownCode=G1`, { token });
    assert.equal(ledger.at(-1).BalanceQty, closing);
  };
  await verifyPackedPurchase(1300, 300);
  for (const [payload, closing, incoming] of [
    [packedPurchase(15), 1450, 450],
    [packedPurchase(5), 1150, 150],
    [packedPurchase(150, "PCS"), 1150, 150],
    [packedPurchase(5, "BAG", 2), 1210, 210],
    [packedPurchase(5, "BAG", 4), 1270, 270],
    [packedPurchase(5), 1150, 150],
    [packedPurchase(5, "BAG", 0, { purRate: 81 }), 1150, 150],
    [packedPurchase(5, "BAG", 0, { purRate: 81, salesRate: 101 }), 1150, 150],
    [packedPurchase(5, "BAG", 0, { purRate: 81, salesRate: 101, disc1: 5 }), 1150, 150],
    [packedPurchase(5, "BAG", 2), 1210, 210],
    [{ ...packedPurchase(5, "BAG", 2), narration: "Stock-neutral edit" }, 1210, 210],
    [{ ...packedPurchase(5, "BAG", 2), narration: "Stock-neutral edit" }, 1210, 210],
  ]) {
    await request(packedPurchasePath, { method: "PUT", body: payload, token });
    await verifyPackedPurchase(closing, incoming);
  }
  await request(packedPurchasePath, { method: "DELETE", body: scope, token });
  await request(packedPurchasePath, { method: "DELETE", body: scope, token, expectedStatus: 404 });
  assert.equal(await stockQty(originalKey), 1000);
  assert.equal((await stockMovements.findOne({ ...scope, sourceId: packedPurchaseBill._id, sourceType: "PURCHASE_CANCEL" })).quantityOut, 210);
  const interveningPurchase = (quantity) => ({ ...packedPurchase(quantity, "PCS"), vouSer: "PACKP2" });
  const { data: { header: purchasedFirst } } = await request("/purchase", { method: "POST", body: interveningPurchase(100), token });
  assert.equal(await stockQty(originalKey), 1100);
  const { bill: soldAfterPurchase } = await request("/sales", { method: "POST", body: { ...saleA(50), BillSeries: "PACKC" }, token });
  assert.equal(await stockQty(originalKey), 1050);
  await request(`/purchase/${purchasedFirst._id}`, { method: "PUT", body: interveningPurchase(150), token });
  assert.equal(await stockQty(originalKey), 1100);
  await request(`/purchase/${purchasedFirst._id}`, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 950);
  await request(`/sales/${soldAfterPurchase._id}`, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 1000);
  await db.collection("Mas_Product").updateOne({ ...scope, productCode: originalKey.ProdCode }, { $unset: { boxPack: "" } });
  await stock.updateOne(originalKey, { $set: { BoxPack: 1, Qty: 500 } });
  await stockMovements.updateOne(originalOpening, { $set: { quantityIn: 500 } });

  const productKeys = ["A", "B", "C"].map((code) => ({ ...originalKey, ProdCode: `EDIT-${code}` }));
  const openingQuantities = [1000, 500, 300];
  await db.collection("Mas_Product").insertMany(productKeys.map(({ ProdCode }) => ({
    ...scope, productCode: ProdCode, productName: ProdCode, companyCode: "STOCK", basicUnit: "PCS", gst: 0, isActive: true,
  })));
  await stock.insertMany(productKeys.map((key, index) => ({
    ...key, Qty: openingQuantities[index], SRate: 100, PRate: 80, IsLocked: "N", BoxPack: 1, InBoxPack: 1,
  })));
  const initialLines = [[0, 40], [1, 50], [0, 60]];
  const editedLines = [[2, 30], [0, 150]];
  const verifyProductQuantities = async (expected) => assert.deepEqual(await Promise.all(productKeys.map(stockQty)), expected);
  const productSale = (lines) => ({
    ...salePayload(originalKey, 1), BillSeries: "GRIDSALE",
    items: lines.map(([index, qty]) => salePayload(productKeys[index], qty).items[0]),
  });
  const { bill: productSaleBill } = await request("/sales", { method: "POST", body: productSale(initialLines), token });
  await verifyProductQuantities([900, 450, 300]);
  await request(`/sales/${productSaleBill._id}`, { method: "PUT", body: productSale(editedLines), token });
  await verifyProductQuantities([850, 500, 270]);
  await request(`/sales/${productSaleBill._id}`, { method: "DELETE", body: scope, token });
  await verifyProductQuantities(openingQuantities);

  const productPurchase = (lines) => ({
    ...purchasePayload(1), vouSer: "GRIDPUR",
    items: lines.map(([index, quantity]) => ({ ...purchasePayload(quantity).items[0], productCode: productKeys[index].ProdCode })),
  });
  const { data: { header: productPurchaseBill } } = await request("/purchase", { method: "POST", body: productPurchase(initialLines), token });
  await verifyProductQuantities([1100, 550, 300]);
  await request(`/purchase/${productPurchaseBill._id}`, { method: "PUT", body: productPurchase(editedLines), token });
  await verifyProductQuantities([1150, 500, 330]);
  await request(`/purchase/${productPurchaseBill._id}`, { method: "DELETE", body: scope, token });
  await verifyProductQuantities(openingQuantities);

  const concurrentSales = await Promise.all([
    request("/sales", { method: "POST", body: { ...saleA(50), BillSeries: "CONCS1" }, token }),
    request("/sales", { method: "POST", body: { ...saleA(50), BillSeries: "CONCS2" }, token }),
  ]);
  assert.equal(concurrentSales.filter((result) => result.bill).length, 2);
  assert.equal(await stockQty(originalKey), 400);
  await Promise.all(concurrentSales.map((result) => request(`/sales/${result.bill._id}`, { method: "DELETE", body: scope, token })));
  assert.equal(await stockQty(originalKey), 500);
  const concurrentPurchases = await Promise.all([
    request("/purchase", { method: "POST", body: { ...purchasePayload(50), vouSer: "CONCP1" }, token }),
    request("/purchase", { method: "POST", body: { ...purchasePayload(50), vouSer: "CONCP2" }, token }),
  ]);
  assert.equal(concurrentPurchases.filter((result) => result.data?.header).length, 2);
  assert.equal(await stockQty(originalKey), 600);
  await Promise.all(concurrentPurchases.map((result) => request(`/purchase/${result.data.header._id}`, { method: "DELETE", body: scope, token })));
  assert.equal(await stockQty(originalKey), 500);

  const { data: { header: stockPurchase } } = await request("/purchase", { method: "POST", body: purchasePayload(50), token });
  const purchaseStockPath = `/purchase/${stockPurchase._id}`;
  assert.equal(await stockQty(originalKey), 550);
  await request(purchaseStockPath, { method: "PUT", body: purchasePayload(30), token });
  assert.equal(await stockQty(originalKey), 530);
  const purchaseReturn = (quantities) => ({
    ...scope, DebitNoteSeries: "STDN", DebitNoteNo: 1, VDate: stockPurchase.invoiceDate,
    BillSeries: stockPurchase.vouSer, BillNo: stockPurchase.vouNo,
    SupplierCode: "STSUP", SupplierName: "Stock supplier", GDCode: "G1", CompanyCode: "STOCK",
    items: quantities.map(returnItem),
  });
  const { data: debit } = await request("/debit-note", { method: "POST", body: purchaseReturn([20]), token });
  assert.equal(await stockQty(originalKey), 510);
  const debitPath = `/debit-note/${debit._id}`;
  assert.equal(debit.purchaseInvoiceId, stockPurchase._id);
  const purchaseDocuments = db.collection("T_Pur_Header");
  const purchaseFilter = { ...scope, vouSer: stockPurchase.vouSer };
  await purchaseDocuments.updateOne({ ...purchaseFilter, vouNo: stockPurchase.vouNo }, { $set: { vouNo: 800 } });
  assert.equal(await netNoteAmount("DEBIT_NOTE", debit._id, "STSUP"), 1600);
  const purchaseOverReturn = await request(debitPath, { method: "PUT", body: purchaseReturn([15, 16]), token, expectedStatus: 400 });
  assert.match(purchaseOverReturn.message, /exceeds the remaining quantity/);
  assert.equal(await stockQty(originalKey), 510);
  await request(debitPath, { method: "PUT", body: purchaseReturn([30]), token });
  assert.equal(await stockQty(originalKey), 500);
  assert.equal(await netNoteAmount("DEBIT_NOTE", debit._id, "STSUP"), 2400);
  await request(debitPath, { method: "DELETE", body: scope, token });
  assert.equal(await netNoteAmount("DEBIT_NOTE", debit._id, "STSUP"), 0);
  await request(debitPath, { method: "DELETE", body: scope, token, expectedStatus: 400 });
  assert.equal(await stockQty(originalKey), 530);
  await purchaseDocuments.updateOne({ ...purchaseFilter, vouNo: 800 }, { $set: { vouNo: stockPurchase.vouNo } });

  const purchaseJournals = { ...scope, sourceType: "PURCHASE", sourceId: stockPurchase._id };
  const netSupplierCredit = async () => (await journals.find(purchaseJournals).toArray())
    .flatMap(({ lines }) => lines).filter(({ accountCode }) => accountCode === "STSUP")
    .reduce((sum, { debit, credit }) => sum + credit - debit, 0);
  assert.equal(await netSupplierCredit(), 2400);
  const { data: purchasePayment } = await request("/transaction/payment", { method: "POST", token, body: {
    ...scope, vDate: purchasePayload(30).invoiceDate, partyCode: "STSUP", partyName: "Stock supplier", bankCash: "Cash",
    amount: 100, allocations: [{ voucherNo: String(stockPurchase.vouNo), trnSeries: "STPUR", allocatedAmount: 100 }],
  } });
  await request(purchaseStockPath, { method: "DELETE", body: scope, token, expectedStatus: 409 });
  assert.equal(await stockQty(originalKey), 530);
  assert.equal(await netSupplierCredit(), 2400);
  await request(`/transaction/payment/${purchasePayment._id}`, { method: "DELETE", body: scope, token });
  await request(purchaseStockPath, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 500);
  assert.equal(await netSupplierCredit(), 0);
  const purchaseCancellation = await stockMovements.findOne({ ...scope, sourceId: stockPurchase._id, sourceType: "PURCHASE_CANCEL" });
  assert.equal(purchaseCancellation.quantityOut, 30);
  await assertStockReports(originalKey, 500);

  const purchases = db.collection("T_Pur_Header");
  const { insertedId: purchaseId } = await purchases.insertOne({
    ...scope, supplierName: "Synthetic Supplier", supplierCode: "S", vouSer: "PUR", vouNo: 1,
    invoiceDate: "2026-11-30", netAmt: 20000, paymentAllocated: 0, isActive: true,
  });
  const paymentPath = "/transaction/payment";
  const payment = {
    ...scope, vDate: "2026-11-30", partyName: "Synthetic Supplier", partyCode: "S",
    bankCash: "Cash", amount: 5000, allocations: [{ voucherNo: "1", trnSeries: "PUR", allocatedAmount: 5000 }],
  };
  const { data: savedPayment } = await request(paymentPath, { method: "POST", body: payment, token });
  assert.equal(savedPayment.allocations[0].purchaseId, String(purchaseId));
  assert.equal((await purchases.findOne({ _id: purchaseId })).paymentAllocated, 5000);
  await purchases.updateOne({ _id: purchaseId }, { $set: { paymentAllocated: 4000 } });
  const rejectedPayment = await fetch(`${root}/api${paymentPath}/${savedPayment._id}`, {
    method: "DELETE", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(scope),
  });
  assert.equal(rejectedPayment.status, 409);
  assert.equal((await purchases.findOne({ _id: purchaseId })).paymentAllocated, 4000);
  assert.equal(await journals.countDocuments({ ...scope, sourceType: "PAYMENT", sourceId: savedPayment._id }), 1);
  await purchases.updateOne({ _id: purchaseId }, { $set: { paymentAllocated: 5000 } });
  await request(`${paymentPath}/${savedPayment._id}`, { method: "DELETE", body: scope, token });
  assert.equal((await purchases.findOne({ _id: purchaseId })).paymentAllocated, 0);
  assert.equal(await journals.countDocuments({ ...scope, sourceType: "PAYMENT", sourceId: savedPayment._id }), 2);
});
