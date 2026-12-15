import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (check, label, timeoutMs = 30_000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch {}
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const freePort = async () => {
  const net = await import("node:net");
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  return address.port;
};

let replica;
let api;

try {
  replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, ip: "127.0.0.1", name: "erpInventoryLifecycle" },
  });
  const uri = replica.getUri();
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const scope = { distributorId: "INV-D", firmId: "INV-F" };
  const password = "SyntheticInventoryLifecycle9!";

  await db.collection("Mas_Register").insertOne({
    ...scope,
    userName: "inventory-lifecycle-admin",
    password: await hashPassword(password),
    firmCode: "INV",
    firmName: "Synthetic Inventory Firm",
    role: "DISTRIBUTOR_ADMIN",
    isActive: true,
  });
  await db.collection("Mas_Company").insertOne({
    ...scope,
    companyCode: "INV-C",
    companyName: "Inventory Company",
    isActive: true,
  });
  await db.collection("Mas_Godown").insertOne({
    ...scope,
    godownCode: "G1",
    godownName: "Inventory Godown",
    isActive: true,
  });
  await db.collection("Mas_Account").insertOne({
    ...scope,
    accountCode: "P1",
    accountName: "Inventory Customer",
    isActive: true,
  });
  await db.collection("Mas_OtherAccount").insertOne({
    ...scope,
    accountCode: "SUP1",
    accountName: "Inventory Supplier",
    accountGroup: "SUNDRY CREDITORS",
    isActive: true,
  });
  await db.collection("Mas_Product").insertOne({
    ...scope,
    productCode: "P-INV",
    productName: "Inventory Product",
    companyCode: "INV-C",
    basicUnit: "PCS",
    defaultUnit: "PCS",
    boxPack: 30,
    inboxPack: 1,
    gst: 0,
    isActive: true,
  });
  await db.collection("Mas_Stock").insertOne({
    ...scope,
    GDCode: "G1",
    ProdCode: "P-INV",
    Batch: "B1",
    MRP: 100,
    Qty: 100,
    SRate: 100,
    PRate: 80,
    BoxPack: 30,
    InBoxPack: 1,
    IsLocked: "N",
  });
  await db.collection("Inv_StockMovement").insertOne({
    ...scope,
    godown: "G1",
    productCode: "P-INV",
    batch: "B1",
    mrp: 100,
    quantityIn: 100,
    quantityOut: 0,
    movementDate: "2026-12-01",
    sourceType: "OPENING_STOCK",
  });
  await mongoose.disconnect();

  const apiPort = await freePort();
  const root = `http://127.0.0.1:${apiPort}`;
  api = spawn(process.execPath, ["server.js"], {
    cwd: "D:\\ERP-Viraj-Mohite\\backend",
    env: {
      ...process.env,
      MONGODB_URI: uri,
      PORT: String(apiPort),
      JWT_SECRET: "synthetic-inventory-lifecycle-local-secret",
      CORS_ORIGINS: "http://127.0.0.1:5187",
      BCRYPT_ONLY: "true",
      NODE_ENV: "development",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  let apiLogs = "";
  api.stdout.on("data", (chunk) => { apiLogs = (apiLogs + chunk).slice(-6000); });
  api.stderr.on("data", (chunk) => { apiLogs = (apiLogs + chunk).slice(-6000); });
  await waitFor(async () => {
    try { return (await fetch(`${root}/health/ready`)).ok; } catch { return false; }
  }, "inventory lifecycle API", 60_000);

  const loginResponse = await fetch(`${root}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      userName: "inventory-lifecycle-admin",
      password,
      firmId: "INV-F",
    }),
  });
  const loginBody = await loginResponse.json();
  assert.equal(loginResponse.status, 200, JSON.stringify(loginBody));
  const token = loginBody.token;

  const request = async (path, { method = "GET", body, idempotencyKey, expectedStatus } = {}) => {
    const response = await fetch(`${root}/api${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const payload = await response.json();
    if (expectedStatus) assert.equal(response.status, expectedStatus, JSON.stringify(payload));
    return payload;
  };

  await mongoose.connect(uri);
  const stockCollection = mongoose.connection.db.collection("Mas_Stock");
  const movementCollection = mongoose.connection.db.collection("Inv_StockMovement");
  const journalCollection = mongoose.connection.db.collection("Acc_Journal");
  const stockKey = { ...scope, GDCode: "G1", ProdCode: "P-INV", Batch: "B1", MRP: 100 };
  const stockQty = async () => (await stockCollection.findOne(stockKey))?.Qty ?? null;

  assert.equal(await stockQty(), 100);

  const salePayload = (quantity) => ({
    ...scope,
    BillDate: "2026-12-05",
    BillSeries: "INV-S",
    BillNo: 1,
    SalesEntryType: "COUNTER_SALES",
    CompanyCode: "INV-C",
    PartyCode: "P1",
    PartyName: "Inventory Customer",
    GDCode: "G1",
    Narration: "Inventory lifecycle sale",
    items: [{
      productCode: "P-INV",
      batchNo: "B1",
      mrp: 100,
      units: "PCS",
      boxPack: 30,
      qty: quantity,
      free: 0,
      rate: 100,
      salesUnitBasis: { basicUnit: "PCS", rateBasis: "BASIC", factor: 1, basicQuantity: quantity, freeBasicQuantity: 0, stock: quantity },
    }],
  });

  const saleCreate = await request("/sales", {
    method: "POST",
    body: salePayload(30),
    idempotencyKey: "11111111-2222-4333-8444-555555555555",
  });
  assert.equal(saleCreate.success, true, JSON.stringify(saleCreate));
  const saleId = saleCreate.bill?._id || saleCreate.savedBillId || saleCreate.data?._id;
  assert.ok(saleId);
  assert.equal(await stockQty(), 70);
  assert.equal((await movementCollection.findOne({ ...scope, sourceId: saleId, sourceType: "SALES" }))?.quantityOut, 30);
  const createdSale = await mongoose.connection.db.collection("T_Sal_Header").findOne({ _id: new mongoose.Types.ObjectId(saleId) });
  assert.equal(createdSale.items.length, 1);
  assert.equal(Number(createdSale.items[0].qty || 0), 30);

  const saleEdit = await request(`/sales/${saleId}`, {
    method: "PUT",
    body: salePayload(45),
  });
  assert.equal(saleEdit.success, true, JSON.stringify(saleEdit));
  assert.equal(await stockQty(), 55);
  assert.equal((await movementCollection.findOne({ ...scope, sourceId: saleId, sourceType: "SALES" }))?.quantityOut, 45);
  const editedSale = await mongoose.connection.db.collection("T_Sal_Header").findOne({ _id: new mongoose.Types.ObjectId(saleId) });
  assert.equal(Number(editedSale.items[0].qty || 0), 45);

  const unchangedEdit = await request(`/sales/${saleId}`, {
    method: "PUT",
    body: salePayload(45),
  });
  assert.equal(unchangedEdit.success, true);
  assert.equal(await stockQty(), 55);

  const persistedSale = await mongoose.connection.db.collection("T_Sal_Header").findOne({ _id: new mongoose.Types.ObjectId(saleId) });
  assert.ok(persistedSale);
  assert.ok(persistedSale.BillNo !== undefined && persistedSale.BillNo !== null, JSON.stringify(persistedSale));
  assert.ok(Number(persistedSale.BillNo) > 0, JSON.stringify(persistedSale));
  const cancel = await request(`/sales/${saleId}`, {
    method: "DELETE",
    body: { ...scope, reason: "Inventory lifecycle test" },
  });
  assert.equal(cancel.success, true, JSON.stringify(cancel));
  assert.equal(await stockQty(), 100);
  const cancelledSale = await mongoose.connection.db.collection("T_Sal_Header").findOne({ _id: new mongoose.Types.ObjectId(saleId) });
  assert.equal(cancelledSale.BillStatus, "CANCELLED");
  assert.equal((await movementCollection.findOne({ ...scope, sourceId: saleId, sourceType: "SALES_CANCEL" }))?.quantityIn, 45);
  const saleJournals = await journalCollection.find({ ...scope, sourceType: "SALES", sourceId: String(saleId) }).toArray();
  for (const journal of saleJournals) {
    assert.equal(journal.lines.reduce((sum, line) => sum + line.debit - line.credit, 0), 0);
  }
  const partyNet = saleJournals.flatMap((journal) => journal.lines)
    .filter((line) => line.accountCode === "P1")
    .reduce((sum, line) => sum + line.debit - line.credit, 0);
  assert.equal(partyNet, 0);

  const supplier = await mongoose.connection.db.collection("Mas_OtherAccount").findOne({ ...scope, accountCode: "SUP1" });
  const purchasePayload = (quantity) => ({
    ...scope,
    invoiceDate: "2026-12-05",
    vouSer: "INV-P",
    vouNo: 1,
    vno: "INV-SUP-1",
    supplierId: supplier._id.toString(),
    supplierCode: "SUP1",
    supplierName: "Inventory Supplier",
    company: "INV-C",
    gdCode: "G1",
    godownName: "Inventory Godown",
    isIgst: "N",
    purchaseUnitVersion: 1,
    invoiceNumber: "INV-SUP-1",
    narration: "Inventory lifecycle purchase",
    items: [{
      productCode: "P-INV",
      batchNo: "B1",
      mrp: 100,
      quantity,
      free: 0,
      purRate: 80,
      salesRate: 100,
      units: "PCS",
      unitId: "PCS",
      boxPack: 30,
      purchaseUnitBasis: { basicUnit: "PCS", rateBasis: "SELECTED", factor: 1, enteredQuantity: quantity, enteredFreeQuantity: 0, enteredRate: 80 },
    }],
  });

  const purchaseCreate = await request("/purchase", {
    method: "POST",
    body: purchasePayload(50),
  });
  assert.equal(purchaseCreate.success, true);
  const purchaseId = purchaseCreate.data?.header?._id || purchaseCreate.data?.header?.id || purchaseCreate.data?.purchase?._id;
  assert.ok(purchaseId);
  assert.equal(await stockQty(), 150);
  const createdPurchase = await mongoose.connection.db.collection("T_Pur_Header").findOne({ _id: new mongoose.Types.ObjectId(purchaseId) });
  assert.equal(createdPurchase.items.length, 1);
  assert.equal(Number(createdPurchase.items[0].quantity ?? createdPurchase.items[0].qty ?? 0), 50);
  const purchaseCreateMovement = await movementCollection.findOne({ ...scope, sourceId: purchaseId, sourceType: "PURCHASE" });
  assert.equal(purchaseCreateMovement.quantityIn, 50);

  const purchaseEdit = await request(`/purchase/${purchaseId}`, {
    method: "PUT",
    body: purchasePayload(80),
  });
  assert.equal(purchaseEdit.success, true);
  assert.equal(await stockQty(), 180);
  const editedPurchase = await mongoose.connection.db.collection("T_Pur_Header").findOne({ _id: new mongoose.Types.ObjectId(purchaseId) });
  assert.equal(Number(editedPurchase.items[0].quantity ?? editedPurchase.items[0].qty ?? 0), 80);

  const purchaseUnchanged = await request(`/purchase/${purchaseId}`, {
    method: "PUT",
    body: purchasePayload(80),
  });
  assert.equal(purchaseUnchanged.success, true);
  assert.equal(await stockQty(), 180);

  const purchaseCancel = await request(`/purchase/${purchaseId}`, {
    method: "DELETE",
    body: { ...scope, reason: "Inventory lifecycle test" },
  });
  assert.equal(purchaseCancel.success, true);
  assert.equal(await stockQty(), 100);
  const cancelledPurchase = await mongoose.connection.db.collection("T_Pur_Header").findOne({ _id: new mongoose.Types.ObjectId(purchaseId) });
  assert.equal(cancelledPurchase.isActive, false);

  console.log(JSON.stringify({
    salesCreateStock: 70,
    salesEditStock: 55,
    salesUnchangedStock: 55,
    salesCancelStock: 100,
    purchaseCreateStock: 150,
    purchaseEditStock: 180,
    purchaseUnchangedStock: 180,
    purchaseCancelStock: 100,
  }));
} finally {
  if (api && api.exitCode === null) api.kill("SIGTERM");
  await mongoose.disconnect().catch(() => {});
  if (replica) await replica.stop({ doCleanup: true, force: true });
}
