import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";
import { financialRows } from "../p0Features.js";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function reservePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(fn, label, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {}
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function startFixture(t, { name, scope, purchaseOrderEnabled, grnEnabled }) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const backend = path.join(root, "backend");
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name, storageEngine: "wiredTiger" },
  });
  const mongoUri = replica.getUri("procurement_lifecycle");
  const port = await reservePort();
  const api = `http://127.0.0.1:${port}`;
  const username = `${name}-admin`;
  const password = "SyntheticProcurement9!";
  let server;
  let serverLogs = "";
  let mongoConnected = false;

  t.after(async () => {
    if (server?.pid && server.exitCode === null) {
      await new Promise(resolve => {
        server.once("exit", resolve);
        server.kill();
      });
    }
    if (mongoConnected && mongoose.connection.readyState) await mongoose.disconnect();
    await replica.stop();
  });

  await mongoose.connect(mongoUri);
  mongoConnected = true;
  const db = mongoose.connection.db;
  await db.collection("Acc_ChartOfAccounts").insertOne({
    ...scope,
    accountCode: "ROUND_OFF",
    accountName: "Round Off",
    accountType: "EXPENSE",
    normalSide: "DEBIT",
    cashBankType: "NONE",
    taxControlType: "NONE",
    postingRole: "ROUND_OFF",
    isActive: true,
  });
  const { insertedId: supplierId } = await db.collection("Mas_OtherAccount").insertOne({
    ...scope,
    accountCode: "SUP-1",
    accountName: "Synthetic Supplier",
    accountGroup: "SUNDRY CREDITORS",
    isActive: true,
  });
  await db.collection("Mas_Register").insertOne({
    ...scope,
    userName: username,
    password: await hashPassword(password),
    firmCode: name,
    firmName: "Synthetic Procurement Firm",
    role: "DISTRIBUTOR_ADMIN",
    isActive: true,
    sessionVersion: 0,
  });
  await db.collection("Mas_Company").insertOne({
    ...scope,
    companyCode: "C1",
    code: "C1",
    companyName: "Synthetic Company",
    name: "Synthetic Company",
    isActive: true,
  });
  await db.collection("Mas_Godown").insertOne({
    ...scope,
    godownCode: "G1",
    gdCode: "G1",
    code: "G1",
    godownName: "Synthetic Godown",
    name: "Synthetic Godown",
    isActive: true,
  });
  await db.collection("Mas_Product").insertOne({
    ...scope,
    productCode: "P-1",
    ProdCode: "P-1",
    productName: "Synthetic Product",
    ProdName: "Synthetic Product",
    companyCode: "C1",
    companyId: "C1",
    companyName: "Synthetic Company",
    basicUnit: "PCS",
    defaultUnit: "BAG",
    DefaultUnit: "BAG",
    boxPack: 30,
    BoxPack: 30,
    inboxPack: 1,
    InBoxPack: 1,
    gst: 18,
    hsn: "1234",
    salesRate: 30,
    purchaseRate: 28.0334444,
    Rate_Per_Unit: 28.0334444,
    mrp: 900,
    MRP: 900,
    isActive: true,
    active: true,
  });
  await db.collection("Mas_Stock").insertOne({
    ...scope,
    GDCode: "G1",
    ProdCode: "P-1",
    Batch: "BATCH-1",
    MRP: 900,
    PRate: 28.0334444,
    SRate: 30,
    Qty: 500,
    BoxPack: 30,
    InBoxPack: 1,
    IsLocked: "N",
  });
  await db.collection("Inv_StockMovement").insertOne({
    ...scope,
    godown: "G1",
    productCode: "P-1",
    batch: "BATCH-1",
    mrp: 900,
    quantityIn: 500,
    quantityOut: 0,
    movementDate: "2026-12-20",
    sourceType: "OPENING_STOCK",
  });
  await mongoose.disconnect();
  mongoConnected = false;

  server = spawn(process.execPath, ["server.js"], {
    cwd: backend,
    env: {
      ...process.env,
      MONGODB_URI: mongoUri,
      JWT_SECRET: "synthetic-procurement-secret-at-least-32-chars",
      PORT: String(port),
      BCRYPT_ONLY: "true",
      NODE_ENV: "test",
      PURCHASE_ORDER_CONVERSION_ENABLED: String(purchaseOrderEnabled),
      GRN_ENABLED: String(grnEnabled),
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  server.stdout.on("data", chunk => { serverLogs = (serverLogs + chunk).slice(-12000); });
  server.stderr.on("data", chunk => { serverLogs = (serverLogs + chunk).slice(-12000); });
  server.on("error", error => { serverLogs = `${serverLogs}\n${error.stack || error.message}`.slice(-12000); });

  try {
    await waitFor(async () => (await fetch(`${api}/health/ready`)).ok, "isolated procurement API");
  } catch (error) {
    throw new Error(`${error.message}; apiExit=${server.exitCode}; apiLogs=${serverLogs}`);
  }

  const loginResponse = await fetch(`${api}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: username, password, firmId: scope.firmId }),
  });
  const login = await loginResponse.json();
  assert.equal(loginResponse.status, 200, JSON.stringify(login));
  assert.ok(login.token);

  await mongoose.connect(mongoUri);
  mongoConnected = true;
  const activeDb = mongoose.connection.db;
  const request = async (url, method = "GET", body, extraHeaders = {}) => {
    const response = await fetch(`${api}${url}`, {
      method,
      headers: {
        authorization: `Bearer ${login.token}`,
        ...(body ? { "content-type": "application/json" } : {}),
        ...extraHeaders,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error(`${method} ${url} returned non-JSON (${response.status}): ${text}`);
    }
    return { status: response.status, body: payload };
  };
  return { api, db: activeDb, request, scope, supplierId };
}

const toId = value => new mongoose.Types.ObjectId(String(value));

test("authenticated PO-GRN-Purchase lifecycle persists exact paid/free stock and allocation states", { timeout: 300000 }, async t => {
  const scope = { distributorId: "PROC-GRN-DIST", firmId: "PROC-GRN-FIRM" };
  const { db, request, supplierId } = await startFixture(t, {
    name: "procurementGrnExact",
    scope,
    purchaseOrderEnabled: true,
    grnEnabled: true,
  });
  const stockKey = { ...scope, GDCode: "G1", ProdCode: "P-1", Batch: "BATCH-1", MRP: 900 };
  const openingMovementCount = 1;
  const snapshot = async () => {
    const [stock, po, grns, purchases, poAllocations, journals, movements] = await Promise.all([
      db.collection("Mas_Stock").findOne(stockKey),
      db.collection("T_PurchaseOrder").findOne({ ...scope, _id: toId(poId) }),
      db.collection("T_GRN").find(scope).sort({ grnNo: 1 }).toArray(),
      db.collection("T_Pur_Header").find(scope).sort({ vouNo: 1 }).toArray(),
      db.collection("T_PurchaseOrderAllocation").find(scope).toArray(),
      db.collection("Acc_Journal").find({ ...scope, sourceType: "PURCHASE" }).toArray(),
      db.collection("Inv_StockMovement").find(scope).toArray(),
    ]);
    const grnAllocations = await db.collection("T_GRNReceiptAllocation").find(scope).toArray();
    const grnLinks = await db.collection("T_GRNPurchaseLink").find(scope).toArray();
    const supplierOutstanding = journals.flatMap(journal => journal.lines)
      .filter(line => line.accountCode === "SUP-1")
      .reduce((balance, line) => balance + Number(line.credit || 0) - Number(line.debit || 0), 0);
    const activePurchaseAmount = purchases
      .filter(purchase => purchase.isActive !== false)
      .reduce((amount, purchase) => amount + Number(purchase.netAmt || 0), 0);
    return {
      stock: Number(stock?.Qty),
      po,
      grns,
      grnAllocations,
      purchases,
      poAllocations,
      grnLinks,
      journals,
      movements,
      supplierOutstanding,
      activePurchaseAmount,
    };
  };
  const assertState = async ({
    stock,
    receivedPaid,
    receivedFree,
    convertedPaid,
    convertedFree,
    pendingReceiptPaid,
    pendingReceiptFree,
    pendingInvoicePaid,
    pendingInvoiceFree,
    invoicedByGrn = {},
    activePurchaseCount,
    activePoAllocationCount,
    activeGrnLinkCount,
    expectedMovementCount,
  }) => {
    const state = await snapshot();
    const line = state.po.lines[0];
    const trialBalanceRows = await financialRows({ auth: scope, query: {} });
    const trialBalanceDebit = trialBalanceRows.reduce((total, row) => total + Number(row.debit || 0), 0);
    const trialBalanceCredit = trialBalanceRows.reduce((total, row) => total + Number(row.credit || 0), 0);
    const trialBalanceSupplierBalance = trialBalanceRows
      .filter(row => row.accountCode === "SUP-1")
      .reduce((balance, row) => balance + Number(row.credit || 0) - Number(row.debit || 0), 0);
    assert.equal(state.stock, stock);
    assert.equal(Number(line.receivedPaidBasicQuantity || 0), receivedPaid);
    assert.equal(Number(line.receivedFreeBasicQuantity || 0), receivedFree);
    assert.equal(Number(line.convertedPaidQuantity ?? line.convertedQuantity ?? 0), convertedPaid);
    assert.equal(Number(line.convertedFreeQuantity || 0), convertedFree);
    assert.equal(Number(line.orderedBasicQuantity) - receivedPaid, pendingReceiptPaid);
    assert.equal(Number(line.freeBasicQuantity) - receivedFree, pendingReceiptFree);
    assert.equal(receivedPaid - convertedPaid, pendingInvoicePaid);
    assert.equal(receivedFree - convertedFree, pendingInvoiceFree);
    assert.equal(
      state.grnAllocations.reduce((sum, allocation) => sum + Number(allocation.paidBasicQuantity || 0), 0),
      receivedPaid,
    );
    assert.equal(
      state.grnAllocations.reduce((sum, allocation) => sum + Number(allocation.freeBasicQuantity || 0), 0),
      receivedFree,
    );
    assert.equal(
      state.grnAllocations.reduce((sum, allocation) =>
        sum + Number(allocation.paidBasicQuantity || 0) - Number(allocation.invoicedPaidBasicQuantity || 0), 0),
      pendingInvoicePaid,
    );
    assert.equal(
      state.grnAllocations.reduce((sum, allocation) =>
        sum + Number(allocation.freeBasicQuantity || 0) - Number(allocation.invoicedFreeBasicQuantity || 0), 0),
      pendingInvoiceFree,
    );
    assert.equal(state.purchases.filter(purchase => purchase.isActive !== false).length, activePurchaseCount);
    assert.equal(state.poAllocations.filter(allocation => allocation.status === "ACTIVE").length, activePoAllocationCount);
    assert.equal(state.grnLinks.filter(link => link.status === "Active").length, activeGrnLinkCount);
    assert.equal(state.movements.length, expectedMovementCount);
    assert.equal(
      state.movements.reduce((sum, movement) =>
        sum + Number(movement.quantityIn || 0) - Number(movement.quantityOut || 0), 0),
      stock,
    );
    assert.equal(
      state.poAllocations.filter(allocation => allocation.status === "ACTIVE")
        .reduce((sum, allocation) => sum + Number(allocation.paidBasicQuantity || 0), 0),
      convertedPaid,
    );
    assert.equal(
      state.poAllocations.filter(allocation => allocation.status === "ACTIVE")
        .reduce((sum, allocation) => sum + Number(allocation.freeBasicQuantity || 0), 0),
      convertedFree,
    );
    assert.equal(Math.round(state.supplierOutstanding * 100), Math.round(state.activePurchaseAmount * 100));
    assert.equal(Math.round(trialBalanceDebit * 100), Math.round(trialBalanceCredit * 100));
    assert.equal(Math.round(trialBalanceSupplierBalance * 100), Math.round(state.supplierOutstanding * 100));
    for (const [grnNumber, amounts] of Object.entries(invoicedByGrn)) {
      const grn = state.grns.find(record => record.grnNo === Number(grnNumber));
      assert.ok(grn, `GRN ${grnNumber} must persist`);
      const allocation = state.grnAllocations.find(row => String(row.grnId) === String(grn._id));
      assert.ok(allocation, `GRN ${grnNumber} allocation must persist`);
      assert.equal(Number(allocation.invoicedPaidBasicQuantity || 0), amounts.paid);
      assert.equal(Number(allocation.invoicedFreeBasicQuantity || 0), amounts.free);
    }
    for (const purchase of state.purchases) {
      const purchaseJournals = state.journals.filter(journal => journal.sourceId === String(purchase._id));
      assert.ok(purchaseJournals.length >= 1, `Purchase ${purchase.vouNo} must have persisted journal history`);
      for (const journal of purchaseJournals) {
        const debits = journal.lines.reduce((sum, line) => sum + Number(line.debit || 0), 0);
        const credits = journal.lines.reduce((sum, line) => sum + Number(line.credit || 0), 0);
        assert.equal(Math.round(debits * 100), Math.round(credits * 100));
      }
      const purchaseMovements = state.movements.filter(movement =>
        movement.sourceId === String(purchase._id) && movement.sourceType === "PURCHASE");
      assert.equal(purchaseMovements.length, 1);
      const allocation = state.poAllocations.find(row => String(row.purchaseId) === String(purchase._id));
      assert.ok(allocation, `Purchase ${purchase.vouNo} must retain its PO allocation history`);
    }
    return state;
  };

  assert.equal((await db.collection("Mas_Stock").findOne(stockKey)).Qty, 500);
  assert.equal(await db.collection("Inv_StockMovement").countDocuments({ ...scope, sourceType: "OPENING_STOCK" }), openingMovementCount);
  const stockSequence = [500];

  const poPayload = {
    poSeries: "PO",
    poDate: "2026-12-20",
    expectedDeliveryDate: "2099-12-31",
    supplierCode: "SUP-1",
    companyCode: "C1",
    godownCode: "G1",
    lines: [{
      productCode: "P-1",
      productName: "Synthetic Product",
      unit: "PCS",
      mrp: 900,
      orderedQuantity: 100,
      freeQuantity: 10,
      purchaseRate: 28.0334444,
      gstRate: 18,
    }],
  };
  const createdPo = await request("/api/purchase-orders", "POST", poPayload);
  assert.equal(createdPo.status, 201, JSON.stringify(createdPo.body));
  const poId = String(createdPo.body.record._id);
  let persistedPo = await db.collection("T_PurchaseOrder").findOne({ ...scope, _id: toId(poId) });
  assert.equal(persistedPo.approvalStatus, "Draft");
  assert.equal(Number(persistedPo.lines[0].receivedPaidBasicQuantity || 0), 0);
  assert.equal(Number(persistedPo.lines[0].receivedFreeBasicQuantity || 0), 0);
  assert.equal(Number((await db.collection("Mas_Stock").findOne(stockKey)).Qty), 500);
  const submittedPo = await request(`/api/purchase-orders/${poId}/submit`, "POST", {});
  assert.equal(submittedPo.status, 200, JSON.stringify(submittedPo.body));
  persistedPo = await db.collection("T_PurchaseOrder").findOne({ ...scope, _id: toId(poId) });
  assert.equal(persistedPo.approvalStatus, "Pending Approval");
  assert.equal(Number((await db.collection("Mas_Stock").findOne(stockKey)).Qty), 500);
  const approval = await request(`/api/purchase-orders/${poId}/approve`, "POST", {});
  assert.equal(approval.status, 200, JSON.stringify(approval.body));
  const approvedPo = await request(`/api/purchase-orders/${poId}`);
  assert.equal(approvedPo.status, 200);
  const poLineId = approvedPo.body.record.lines[0].poLineId;
  let state = await assertState({
    stock: 500, receivedPaid: 0, receivedFree: 0, convertedPaid: 0, convertedFree: 0,
    pendingReceiptPaid: 100, pendingReceiptFree: 10, pendingInvoicePaid: 0, pendingInvoiceFree: 0,
    activePurchaseCount: 0, activePoAllocationCount: 0, activeGrnLinkCount: 0,
    expectedMovementCount: 1,
  });
  assert.equal(state.po.approvalStatus, "Approved");
  stockSequence.push(state.stock);

  const makeGrn = async (paid, free) => {
    const stockBeforeReceipt = Number((await db.collection("Mas_Stock").findOne(stockKey)).Qty);
    const created = await request("/api/grns", "POST", {
      poId,
      receiptDate: "2026-12-20",
      series: "GRN",
      lines: [{ poLineId, paidBasicQuantity: paid, freeBasicQuantity: free }],
    }, { "Idempotency-Key": randomUUID() });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const grnId = String(created.body.record._id);
    const beforeApproval = await request(`/api/grns/${grnId}`);
    assert.equal(beforeApproval.status, 200);
    assert.equal(beforeApproval.body.record.status, "Draft");
    assert.equal(Number(beforeApproval.body.allocations[0].paidBasicQuantity), paid);
    assert.equal(Number(beforeApproval.body.allocations[0].freeBasicQuantity), free);
    assert.equal(Number(beforeApproval.body.allocations[0].invoicedPaidBasicQuantity || 0), 0);
    assert.equal(Number(beforeApproval.body.allocations[0].invoicedFreeBasicQuantity || 0), 0);
    const persistedReceipt = await db.collection("T_GRNReceiptAllocation").findOne({
      ...scope, grnId: toId(grnId), poLineId,
    });
    assert.equal(Number(persistedReceipt.paidBasicQuantity), paid);
    assert.equal(Number(persistedReceipt.freeBasicQuantity), free);
    const poBeforeApproval = await db.collection("T_PurchaseOrder").findOne({ ...scope, _id: toId(poId) });
    assert.equal(Number(poBeforeApproval.lines[0].receivedPaidBasicQuantity || 0), Number(state.po.lines[0].receivedPaidBasicQuantity || 0));
    assert.equal(Number(poBeforeApproval.lines[0].receivedFreeBasicQuantity || 0), Number(state.po.lines[0].receivedFreeBasicQuantity || 0));
    assert.equal(Number((await db.collection("Mas_Stock").findOne(stockKey)).Qty), stockBeforeReceipt);
    const approved = await request(`/api/grns/${grnId}/approve`, "POST", {});
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const reopened = await request(`/api/grns/${grnId}`);
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.record.status, "Approved");
    return grnId;
  };

  const grn1Id = await makeGrn(60, 6);
  state = await assertState({
    stock: 500, receivedPaid: 60, receivedFree: 6, convertedPaid: 0, convertedFree: 0,
    pendingReceiptPaid: 40, pendingReceiptFree: 4, pendingInvoicePaid: 60, pendingInvoiceFree: 6,
    invoicedByGrn: { 1: { paid: 0, free: 0 } },
    activePurchaseCount: 0, activePoAllocationCount: 0, activeGrnLinkCount: 0,
    expectedMovementCount: 1,
  });
  stockSequence.push(state.stock);

  const purchaseBody = (paid, free, invoiceNumber, grnId, draft, vouNo) => ({
    ...scope,
    firmName: "Synthetic Procurement Firm",
    invoiceDate: "2026-12-20",
    vouSer: "PUR",
    vouNo,
    vno: invoiceNumber,
    supplierId: String(supplierId),
    supplierCode: "SUP-1",
    supplierName: "Synthetic Supplier",
    company: "C1",
    companyCode: "C1",
    companyName: "Synthetic Company",
    gdCode: "G1",
    godownName: "Synthetic Godown",
    isIgst: "N",
    invoiceNumber,
    narration: "Synthetic PO-GRN lifecycle",
    purchaseUnitVersion: 1,
    poId,
    poRevision: draft.poRevision,
    grnId,
    poLineAllocations: [{ poLineId, paidBasicQuantity: paid, freeBasicQuantity: free }],
    grnLineAllocations: [{ poLineId, paidBasicQuantity: paid, freeBasicQuantity: free }],
    items: [{
      sr: 1,
      product: "P-1 - Synthetic Product",
      productId: "P-1",
      productCode: "P-1",
      productName: "Synthetic Product",
      poLineId,
      batchNo: "BATCH-1",
      mfgDate: "",
      expDate: "",
      unit: "PCS",
      unitId: "PCS",
      quantity: paid,
      free,
      mrp: 900,
      purRate: 28.0334444,
      salesRate: 30,
      tax: 18,
      disc1: 0,
      disc2: 0,
      disc3: 0,
      boxPack: 30,
      inboxPack: 1,
      purchaseUnitBasis: {
        basicUnit: "PCS",
        enteredQuantity: paid,
        enteredFreeQuantity: free,
        enteredRate: 28.0334444,
        rateBasis: "BASIC",
      },
    }],
  });
  const saveAgainstGrn = async (grnId, paid, free, invoiceNumber, vouNo) => {
    const draftResponse = await request(`/api/grns/${grnId}/purchase-draft`);
    assert.equal(draftResponse.status, 200, JSON.stringify(draftResponse.body));
    const draft = draftResponse.body.draft;
    assert.ok(paid <= Number(draft.lines[0].remainingPaidBasicQuantity));
    assert.ok(free <= Number(draft.lines[0].remainingFreeBasicQuantity));
    const saved = await request("/api/purchase", "POST", purchaseBody(paid, free, invoiceNumber, grnId, draft, vouNo), {
      "Idempotency-Key": randomUUID(),
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    return saved.body.data.header;
  };

  const purchase1 = await saveAgainstGrn(grn1Id, 25, 2, "PROC-GRN-INV-1", 1);
  assert.equal(String(purchase1.grnId), grn1Id);
  assert.equal(Number(purchase1.items[0].quantity), 25);
  assert.equal(Number(purchase1.items[0].free), 2);
  state = await assertState({
    stock: 527, receivedPaid: 60, receivedFree: 6, convertedPaid: 25, convertedFree: 2,
    pendingReceiptPaid: 40, pendingReceiptFree: 4, pendingInvoicePaid: 35, pendingInvoiceFree: 4,
    invoicedByGrn: { 1: { paid: 25, free: 2 } },
    activePurchaseCount: 1, activePoAllocationCount: 1, activeGrnLinkCount: 1,
    expectedMovementCount: 2,
  });
  stockSequence.push(state.stock);
  assert.equal(state.purchases[0].vouNo, 1);

  const purchase2 = await saveAgainstGrn(grn1Id, 35, 4, "PROC-GRN-INV-2", 2);
  state = await assertState({
    stock: 566, receivedPaid: 60, receivedFree: 6, convertedPaid: 60, convertedFree: 6,
    pendingReceiptPaid: 40, pendingReceiptFree: 4, pendingInvoicePaid: 0, pendingInvoiceFree: 0,
    invoicedByGrn: { 1: { paid: 60, free: 6 } },
    activePurchaseCount: 2, activePoAllocationCount: 2, activeGrnLinkCount: 2,
    expectedMovementCount: 3,
  });
  stockSequence.push(state.stock);
  assert.deepEqual(
    state.purchases.map(purchase => Number(purchase.vouNo)).sort((a, b) => a - b),
    [1, 2],
  );
  assert.equal(state.po.fulfillmentStatus, "Partially Purchased");

  const grn2Id = await makeGrn(40, 4);
  state = await assertState({
    stock: 566, receivedPaid: 100, receivedFree: 10, convertedPaid: 60, convertedFree: 6,
    pendingReceiptPaid: 0, pendingReceiptFree: 0, pendingInvoicePaid: 40, pendingInvoiceFree: 4,
    invoicedByGrn: { 1: { paid: 60, free: 6 }, 2: { paid: 0, free: 0 } },
    activePurchaseCount: 2, activePoAllocationCount: 2, activeGrnLinkCount: 2,
    expectedMovementCount: 3,
  });
  stockSequence.push(state.stock);
  const purchase3 = await saveAgainstGrn(grn2Id, 40, 4, "PROC-GRN-INV-3", 3);
  state = await assertState({
    stock: 610, receivedPaid: 100, receivedFree: 10, convertedPaid: 100, convertedFree: 10,
    pendingReceiptPaid: 0, pendingReceiptFree: 0, pendingInvoicePaid: 0, pendingInvoiceFree: 0,
    invoicedByGrn: { 1: { paid: 60, free: 6 }, 2: { paid: 40, free: 4 } },
    activePurchaseCount: 3, activePoAllocationCount: 3, activeGrnLinkCount: 3,
    expectedMovementCount: 4,
  });
  stockSequence.push(state.stock);
  assert.equal(state.po.fulfillmentStatus, "Fully Purchased");
  assert.equal(state.purchases.find(purchase => String(purchase._id) === String(purchase3._id)).vouNo, 3);

  const cancellation = await request(`/api/purchase/${purchase3._id}`, "DELETE", {
    ...scope,
    reason: "Synthetic third Purchase cancellation",
  });
  assert.equal(cancellation.status, 200, JSON.stringify(cancellation.body));
  state = await assertState({
    stock: 566, receivedPaid: 100, receivedFree: 10, convertedPaid: 60, convertedFree: 6,
    pendingReceiptPaid: 0, pendingReceiptFree: 0, pendingInvoicePaid: 40, pendingInvoiceFree: 4,
    invoicedByGrn: { 1: { paid: 60, free: 6 }, 2: { paid: 0, free: 0 } },
    activePurchaseCount: 2, activePoAllocationCount: 2, activeGrnLinkCount: 2,
    expectedMovementCount: 5,
  });
  stockSequence.push(state.stock);
  const cancelledPurchase = state.purchases.find(purchase => String(purchase._id) === String(purchase3._id));
  assert.equal(cancelledPurchase.isActive, false);
  const cancelledAllocation = state.poAllocations.find(row => String(row.purchaseId) === String(purchase3._id));
  assert.equal(cancelledAllocation.status, "REVERSED");
  const cancelledGrnLink = state.grnLinks.find(link => String(link.purchaseId) === String(purchase3._id));
  assert.equal(cancelledGrnLink.status, "Cancelled");
  const cancelledJournals = state.journals.filter(journal => journal.sourceId === String(purchase3._id));
  assert.equal(cancelledJournals.length, 2);
  assert.equal(cancelledJournals.filter(journal => journal.status === "REVERSED").length, 1);
  assert.ok(cancelledJournals.some(journal => journal.reversalOf));
  assert.equal(state.po.fulfillmentStatus, "Partially Purchased");

  assert.deepEqual(stockSequence, [500, 500, 500, 527, 566, 566, 610, 566]);
  console.log("PROCUREMENT_PO_GRN_LIFECYCLE", JSON.stringify({
    stockSequence,
    receivedPaidFree: [state.po.lines[0].receivedPaidBasicQuantity, state.po.lines[0].receivedFreeBasicQuantity],
    convertedPaidFreeAfterCancel: [state.po.lines[0].convertedPaidQuantity, state.po.lines[0].convertedFreeQuantity],
    activePurchases: state.purchases.filter(purchase => purchase.isActive !== false).length,
    supplierOutstanding: state.supplierOutstanding,
  }));
});

test("Normal Purchase save, unit conversion, edit, numbering and cancellation work with PO/GRN disabled", { timeout: 300000 }, async t => {
  const scope = { distributorId: "PROC-NORMAL-DIST", firmId: "PROC-NORMAL-FIRM" };
  const { db, request, supplierId } = await startFixture(t, {
    name: "procurementNormalNoFeatures",
    scope,
    purchaseOrderEnabled: false,
    grnEnabled: false,
  });
  const existingBatchKey = { ...scope, GDCode: "G1", ProdCode: "P-1", Batch: "BATCH-1", MRP: 900 };
  const newBatchKey = { ...scope, GDCode: "G1", ProdCode: "P-1", Batch: "BATCH-NEW", MRP: 900 };
  assert.equal((await request("/api/grns")).status, 404);
  const supplierOutstanding = async () => {
    const journals = await db.collection("Acc_Journal").find({ ...scope, sourceType: "PURCHASE" }).toArray();
    return journals.flatMap(journal => journal.lines)
      .filter(line => line.accountCode === "SUP-1")
      .reduce((balance, line) => balance + Number(line.credit || 0) - Number(line.debit || 0), 0);
  };

  const payload = (batchNo, paid, free, rate, invoiceNumber, vouNo, rounding = 0, discounts = {}) => ({
    ...scope,
    firmName: "Synthetic Procurement Firm",
    invoiceDate: "2026-12-20",
    vouSer: "NORMAL",
    vouNo,
    vno: invoiceNumber,
    supplierId: String(supplierId),
    supplierCode: "SUP-1",
    supplierName: "Synthetic Supplier",
    company: "C1",
    companyCode: "C1",
    companyName: "Synthetic Company",
    gdCode: "G1",
    godownName: "Synthetic Godown",
    isIgst: "N",
    invoiceNumber,
    narration: "Synthetic Normal Purchase regression",
    purchaseUnitVersion: 1,
    rounding,
    items: [{
      sr: 1,
      product: "P-1 - Synthetic Product",
      productId: "P-1",
      productCode: "P-1",
      productName: "Synthetic Product",
      batchNo,
      mfgDate: "",
      expDate: "",
      unit: paid === 10 ? "PCS" : "BAG",
      unitId: paid === 10 ? "PCS" : "BAG",
      quantity: paid,
      free,
      mrp: 900,
      purRate: rate,
      salesRate: 30,
      tax: 18,
      disc1: discounts.disc1 || 0,
      disc2: discounts.disc2 || 0,
      disc3: discounts.disc3 || 0,
      boxPack: 30,
      inboxPack: 1,
      purchaseUnitBasis: {
        basicUnit: "PCS",
        enteredQuantity: paid,
        enteredFreeQuantity: free,
        enteredRate: rate,
        rateBasis: paid === 10 ? "BASIC" : "SELECTED",
      },
    }],
  });
  const createExisting = await request("/api/purchase", "POST", payload(
    "BATCH-1", 2, 1, 841, "NORMAL-EXISTING", 1, 0.01, { disc1: 5, disc2: 2 },
  ));
  assert.equal(createExisting.status, 201, JSON.stringify(createExisting.body));
  const first = createExisting.body.data.header;
  const firstId = String(first._id);
  assert.equal(first.vouNo, 1);
  assert.equal(first.company, "C1");
  assert.equal(first.items[0].productCode, "P-1");
  assert.equal(first.items[0].productName, "Synthetic Product");
  assert.equal(first.items[0].batchNo, "BATCH-1");
  assert.equal(first.items[0].mrp, 900);
  assert.equal(first.items[0].purchaseUnitBasis.factor, 30);
  assert.equal(first.items[0].purchaseUnitBasis.basicQuantity, 60);
  assert.equal(first.items[0].purchaseUnitBasis.freeBasicQuantity, 30);
  assert.equal(first.items[0].purchaseUnitBasis.enteredRate, 841);
  assert.equal(Math.round(Number(first.items[0].purRate) * 10000), 280333);
  assert.equal(first.items[0].gst, 18);
  assert.equal(first.items[0].disc1, 5);
  assert.equal(first.items[0].disc2, 2);
  assert.equal(first.items[0].grossAmount, 1682);
  assert.equal(first.items[0].taxable, 1565.94);
  assert.equal(first.items[0].cgst, 140.94);
  assert.equal(first.items[0].sgst, 140.93);
  assert.equal(first.rounding, 0.01);
  assert.equal(first.netAmt, 1847.82);
  assert.equal(first.poId, undefined);
  assert.equal(first.grnId, undefined);
  assert.equal(Number((await db.collection("Mas_Stock").findOne(existingBatchKey)).Qty), 590);
  assert.equal(await db.collection("Mas_Stock").countDocuments(newBatchKey), 0);
  assert.equal(Math.round((await supplierOutstanding()) * 100), Math.round(Number(first.netAmt) * 100));

  const createNewBatch = await request("/api/purchase", "POST", payload(
    "BATCH-NEW", 10, 2, 28.03, "NORMAL-NEW-BATCH", 1,
  ));
  assert.equal(createNewBatch.status, 201, JSON.stringify(createNewBatch.body));
  const second = createNewBatch.body.data.header;
  assert.equal(second.vouNo, 2);
  assert.equal(second.items[0].batchNo, "BATCH-NEW");
  assert.equal(second.items[0].mrp, 900);
  assert.equal(Number(second.items[0].quantity), 10);
  assert.equal(Number(second.items[0].free), 2);
  assert.equal(second.items[0].purchaseUnitBasis.factor, 1);
  assert.equal(Number((await db.collection("Mas_Stock").findOne(newBatchKey)).Qty), 12);
  assert.equal(Number((await db.collection("Mas_Stock").findOne(existingBatchKey)).Qty), 590);
  assert.equal(
    Math.round((await supplierOutstanding()) * 100),
    Math.round((Number(first.netAmt) + Number(second.netAmt)) * 100),
  );
  const nextNumber = await request("/api/purchase/next-vou-no?vouSer=NORMAL");
  assert.equal(nextNumber.status, 200, JSON.stringify(nextNumber.body));
  assert.equal(nextNumber.body.nextVouNo, 3);

  const editedPayload = payload(
    "BATCH-1", 3, 1, 841, "NORMAL-EXISTING-EDITED", first.vouNo, 0.01, { disc1: 5, disc2: 2 },
  );
  const update = await request(`/api/purchase/${firstId}`, "PUT", editedPayload);
  assert.equal(update.status, 200, JSON.stringify(update.body));
  const edited = update.body.data.header;
  assert.equal(edited.vouNo, first.vouNo);
  assert.equal(edited.invoiceNumber, "NORMAL-EXISTING-EDITED");
  assert.equal(Number(edited.items[0].quantity), 90);
  assert.equal(Number(edited.items[0].free), 30);
  assert.equal(edited.netAmt, 2771.72);
  assert.equal(Number((await db.collection("Mas_Stock").findOne(existingBatchKey)).Qty), 620);
  const firstMovement = await db.collection("Inv_StockMovement").findOne({
    ...scope, sourceType: "PURCHASE", sourceId: firstId,
  });
  assert.equal(Number(firstMovement.quantityIn), 120);
  const firstJournalsAfterEdit = await db.collection("Acc_Journal").find({
    ...scope, sourceType: "PURCHASE", sourceId: firstId,
  }).sort({ postingVersion: 1 }).toArray();
  assert.equal(firstJournalsAfterEdit.length, 3);
  assert.equal(firstJournalsAfterEdit[0].status, "REVERSED");
  assert.ok(firstJournalsAfterEdit[1].reversalOf);
  assert.equal(Number(firstJournalsAfterEdit[2].lines.find(line => line.accountCode === "SUP-1").credit), edited.netAmt);
  assert.equal(
    Math.round((await supplierOutstanding()) * 100),
    Math.round((Number(edited.netAmt) + Number(second.netAmt)) * 100),
  );

  const cancel = await request(`/api/purchase/${firstId}`, "DELETE", {
    ...scope,
    reason: "Synthetic Normal Purchase regression cancellation",
  });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  const cancelled = await db.collection("T_Pur_Header").findOne({ ...scope, _id: toId(firstId) });
  assert.equal(cancelled.isActive, false);
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(cancelled.poId, undefined);
  assert.equal(cancelled.grnId, undefined);
  assert.equal(Number((await db.collection("Mas_Stock").findOne(existingBatchKey)).Qty), 500);
  assert.equal(Number((await db.collection("Mas_Stock").findOne(newBatchKey)).Qty), 12);
  assert.equal(Number((await db.collection("Inv_StockMovement").findOne({
    ...scope, sourceType: "PURCHASE_CANCEL", sourceId: firstId,
  })).quantityOut), 120);
  assert.equal(Math.round((await supplierOutstanding()) * 100), Math.round(Number(second.netAmt) * 100));
  assert.equal((await request("/api/purchase/next-vou-no?vouSer=NORMAL")).body.nextVouNo, 3);
});
