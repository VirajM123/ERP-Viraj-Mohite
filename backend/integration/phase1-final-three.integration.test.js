import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import mongoose from "mongoose";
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
    try { const value = await fn(); if (value) return value; } catch {}
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test("Phase 1 final three: damage modes and credit-note salesman data", { timeout: 300000 }, async t => {
  const root = path.resolve(import.meta.dirname, "../..");
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "phase1FinalThree", storageEngine: "wiredTiger" },
  });
  const mongoUri = replica.getUri("phase1_final_three");
  const port = await reservePort();
  const api = `http://127.0.0.1:${port}`;
  const scope = { distributorId: "PHASE1-DIST", firmId: "PHASE1-FIRM" };
  let server;
  let mongoConnected = false;

  t.after(async () => {
    if (server?.pid && server.exitCode === null) {
      await new Promise(resolve => { server.once("exit", resolve); server.kill(); });
    }
    if (mongoConnected) await mongoose.disconnect();
    await replica.stop();
  });

  await mongoose.connect(mongoUri);
  mongoConnected = true;
  let db = mongoose.connection.db;
  await db.collection("Mas_Register").insertOne({
    ...scope, userName: "phase1-admin", password: await hashPassword("Phase1Admin1!"),
    firmCode: "PHASE1-FIRM", firmName: "Phase One Firm",
    role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0,
  });
  await db.collection("Mas_Company").insertOne({
    ...scope, companyCode: "C1", code: "C1", companyName: "Phase One Company", name: "Phase One Company", isActive: true,
  });
  await db.collection("Mas_Godown").insertOne({
    ...scope, godownCode: "G1", gdCode: "G1", godownName: "Phase One Godown", name: "Phase One Godown", isActive: true,
  });
  await db.collection("Mas_Account").insertOne({
    ...scope, accountCode: "CUST-1", accountName: "Phase One Customer", accountGroup: "SUNDRY DEBTORS", isActive: true,
  });
  await db.collection("Mas_Salesman").insertMany([
    { ...scope, salesmanCode: "SM-1", salesmanName: "Original Salesman", name: "Original Salesman", isActive: true },
    { ...scope, salesmanCode: "SM-2", salesmanName: "Alternate Salesman", name: "Alternate Salesman", isActive: true },
  ]);
  const products = Array.from({ length: 50 }, (_, index) => ({
    ...scope,
    productCode: `P${String(index + 1).padStart(2, "0")}`,
    ProdCode: `P${String(index + 1).padStart(2, "0")}`,
    productName: `Phase One Product ${index + 1}`,
    ProdName: `Phase One Product ${index + 1}`,
    companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, inboxPack: 1,
    mrp: 100, MRP: 100, purchaseRate: 50, salesRate: 80, gst: 18, hsn: "1234", isActive: true,
  }));
  await db.collection("Mas_Product").insertMany(products);
  await db.collection("Mas_Stock").insertMany(products.map(product => ({
    ...scope, GDCode: "G1", ProdCode: product.ProdCode,
    Batch: `B-${product.ProdCode}`, MRP: 100, Qty: 100,
    PRate: 50, SRate: 80, BoxPack: 1, InBoxPack: 1, IsLocked: "N",
  })));
  await db.collection("Mas_DamStock").insertMany(products.map(product => ({
    ...scope, GDCode: "G1", ProdCode: product.ProdCode,
    Batch: `B-${product.ProdCode}`, MRP: 100, Qty: 20,
    PRate: 50, SRate: 80, BoxPack: 1, InBoxPack: 1, IsLocked: "N",
  })));
  await db.collection("T_Sal_Header").insertOne({
    ...scope,
    BillSeries: "SAL",
    BillNo: 101,
    BillDate: "2026-12-25",
    PartyCode: "CUST-1",
    PartyName: "Phase One Customer",
    CompanyCode: "C1",
    CompanyName: "Phase One Company",
    GDCode: "G1",
    GodownName: "Phase One Godown",
    SalesmanCode: "SM-1",
    SalesmanName: "Original Salesman",
    OriginalNetAmount: 188.8,
    NetAmount: 188.8,
    CreditNoteAmount: 0,
    isActive: true,
    items: [
      { productCode: "P01", ProductCode: "P01", productName: "Phase One Product 1", ProductName: "Phase One Product 1", batchNo: "B-P01", Batch: "B-P01", mrp: 100, MRP: 100, qty: 2, Qty: 2, free: 0, Free: 0, rate: 80, Rate: 80, gstPercent: 18, GSTPercent: 18, disc1: 5, Disc: 5, hsn: "1234" },
      { productCode: "P02", ProductCode: "P02", productName: "Phase One Product 2", ProductName: "Phase One Product 2", batchNo: "B-P02", Batch: "B-P02", mrp: 100, MRP: 100, qty: 1, Qty: 1, free: 0, Free: 0, rate: 80, Rate: 80, gstPercent: 18, GSTPercent: 18, disc1: 0, Disc: 0, hsn: "1234" },
    ],
  });
  await mongoose.disconnect();
  mongoConnected = false;

  server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(root, "backend"),
    env: {
      ...process.env,
      MONGODB_URI: mongoUri,
      JWT_SECRET: "phase1-final-three-secret-at-least-32-chars",
      PORT: String(port),
      BCRYPT_ONLY: "true",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  await waitFor(async () => {
    try { return (await fetch(`${api}/health/ready`)).ok; } catch { return false; }
  }, "API");
  await mongoose.connect(mongoUri);
  mongoConnected = true;
  db = mongoose.connection.db;
  await sleep(1000);

  const loginResponse = await fetch(`${api}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "phase1-admin", password: "Phase1Admin1!", firmId: scope.firmId }),
  });
  assert.equal(loginResponse.status, 200);
  const token = (await loginResponse.json()).token;
  const request = async (method, route, body, extraHeaders = {}) => {
    const response = await fetch(`${api}${route}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...extraHeaders },
      body: body ? JSON.stringify(body) : undefined,
    });
    const responseBody = await response.json();
    return { status: response.status, body: responseBody };
  };

  const selfRows = products.map((product, index) => ({
    requestId: `SELF-50-${index + 1}`,
    adjustmentType: "DAMAGE_IN",
    gdCode: "G1",
    godownName: "Phase One Godown",
    companyCode: "C1",
    prodCode: product.ProdCode,
    productName: product.productName,
    batch: `B-${product.ProdCode}`,
    mrp: 100,
    purchaseRate: 50,
    salesRate: 80,
    quantity: 2,
    freeQuantity: 0,
    voucherDate: "2026-12-25",
  }));
  const selfBefore = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" });
  const damagedBefore = await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" });
  const selfSave = await request("POST", "/api/stock/adjust", {
    voucherRequestId: "SELF-DAMAGE-50-VOUCHER",
    rows: selfRows,
  });
  assert.equal(selfSave.status, 200, JSON.stringify(selfSave.body));
  assert.equal(selfSave.body.count, 50);
  const selfVouchers = await db.collection("T_StockAdjustmentVoucher").find({
    ...scope, VoucherRequestId: "SELF-DAMAGE-50-VOUCHER",
  }).toArray();
  assert.equal(selfVouchers.length, 1);
  assert.equal(selfVouchers[0].Lines.length, 50);
  assert.equal(await db.collection("T_Stock_Adjustment").countDocuments({
    ...scope, VoucherId: String(selfVouchers[0]._id),
  }), 50);
  assert.equal(await db.collection("Inv_StockMovement").countDocuments({
    ...scope, sourceType: "STOCK_ADJUSTMENT", sourceId: { $in: (await db.collection("T_Stock_Adjustment").find({ ...scope, VoucherId: String(selfVouchers[0]._id) }).toArray()).map(row => String(row._id)) },
  }), 50);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty, selfBefore.Qty - 2);
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty, damagedBefore.Qty + 2);
  const selfReplay = await request("POST", "/api/stock/adjust", {
    voucherRequestId: "SELF-DAMAGE-50-VOUCHER",
    rows: selfRows,
  });
  assert.equal(selfReplay.status, 200);
  assert.equal(await db.collection("T_StockAdjustmentVoucher").countDocuments({ ...scope, VoucherRequestId: "SELF-DAMAGE-50-VOUCHER" }), 1);
  const selfCancel = await request("DELETE", `/api/stock/adjustments/${selfVouchers[0]._id}`, { reason: "Cancel 50-line Self Damage" });
  assert.equal(selfCancel.status, 200, JSON.stringify(selfCancel.body));
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty, selfBefore.Qty);
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty, damagedBefore.Qty);
  const selfNormalAfterCancel = (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty;
  const selfDamagedAfterCancel = (await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty;

  const damageOutRows = products.map((product, index) => ({
    requestId: `DMO-50-${index + 1}`,
    adjustmentType: "DAMAGE_OUT",
    gdCode: "G1",
    godownName: "Phase One Godown",
    companyCode: "C1",
    prodCode: product.ProdCode,
    productName: product.productName,
    batch: `B-${product.ProdCode}`,
    mrp: 100,
    purchaseRate: 50,
    salesRate: 80,
    quantity: 2,
    freeQuantity: 0,
    voucherDate: "2026-12-25",
  }));
  const normalBeforeDamageOut = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" });
  const damagedBeforeOut = await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" });
  const damageOutSave = await request("POST", "/api/stock/adjust", {
    voucherRequestId: "DAMAGE-OUT-50-VOUCHER",
    rows: damageOutRows,
  });
  assert.equal(damageOutSave.status, 200, JSON.stringify(damageOutSave.body));
  const damageOutVouchers = await db.collection("T_StockAdjustmentVoucher").find({
    ...scope, VoucherRequestId: "DAMAGE-OUT-50-VOUCHER",
  }).toArray();
  assert.equal(damageOutVouchers.length, 1);
  assert.equal(damageOutVouchers[0].Lines.length, 50);
  assert.equal(await db.collection("T_Stock_Adjustment").countDocuments({
    ...scope, VoucherId: String(damageOutVouchers[0]._id),
  }), 50);
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty, damagedBeforeOut.Qty - 2);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty, normalBeforeDamageOut.Qty);
  const damageOutCancel = await request("DELETE", `/api/stock/adjustments/${damageOutVouchers[0]._id}`, { reason: "Cancel 50-line Damage Stock Out" });
  assert.equal(damageOutCancel.status, 200, JSON.stringify(damageOutCancel.body));
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty, damagedBeforeOut.Qty);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty, normalBeforeDamageOut.Qty);
  const damageOutNormalAfterCancel = (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty;
  const damageOutDamagedAfterCancel = (await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01" })).Qty;

  const findBill = await request("GET", `/api/sales/find-bill?distributorId=${encodeURIComponent(scope.distributorId)}&firmId=${encodeURIComponent(scope.firmId)}&billSeries=SAL&billNo=101`);
  assert.equal(findBill.status, 200, JSON.stringify(findBill.body));
  const creditBill = findBill.body.bill || findBill.body.sale || findBill.body.salesBill || findBill.body.data;
  assert.equal(creditBill.SalesmanName || creditBill.salesmanName, "Original Salesman");
  assert.equal((creditBill.items || creditBill.Items || []).length, 2);

  const creditPayload = {
    VDate: "2026-12-25",
    CreditNoteSeries: "CN",
    CreditNoteNo: 1,
    BillSeries: "SAL",
    BillNo: 101,
    PartyCode: "CUST-1",
    PartyName: "Phase One Customer",
    GDCode: "G1",
    Godown: "Phase One Godown",
    CompanyCode: "C1",
    CompanyName: "Phase One Company",
    SalesmanCode: "SM-1",
    SalesmanName: "Original Salesman",
    ReturnType: "SALES RETURN",
    items: [
      { ProductCode: "P01", ProductName: "Phase One Product 1", Batch: "B-P01", MRP: 100, Qty: 1, Free: 0, TRN: "GDR", Rate: 80, GSTPercent: 18, Disc: 5, HSN: "1234" },
      { ProductCode: "P02", ProductName: "Phase One Product 2", Batch: "B-P02", MRP: 100, Qty: 1, Free: 0, TRN: "GDR", Rate: 80, GSTPercent: 18, Disc: 0, HSN: "1234" },
    ],
  };
  const creditOperationId = "11111111-2222-4333-8444-999999999999";
  const creditSave = await request("POST", "/api/credit-note", creditPayload, { "Idempotency-Key": creditOperationId });
  assert.ok([200, 201].includes(creditSave.status), JSON.stringify(creditSave.body));
  const creditHeader = creditSave.body.data || creditSave.body;
  assert.equal(creditHeader.SalesmanName || creditHeader.salesmanName, "Original Salesman");
  assert.equal((creditHeader.items || creditHeader.Items || []).length, 2);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P01", Batch: "B-P01" })).Qty, 101);
  const creditReplay = await request("POST", "/api/credit-note", creditPayload, { "Idempotency-Key": creditOperationId });
  if (![200, 201, 409].includes(creditReplay.status)) {
    throw new Error(`Unexpected Credit Note replay status ${creditReplay.status}: ${JSON.stringify(creditReplay.body)}`);
  }
  console.log(JSON.stringify({
    selfDamage: { vouchers: 1, lines: 50, normalBefore: selfBefore.Qty, normalAfterCancel: selfNormalAfterCancel, damagedBefore: damagedBefore.Qty, damagedAfterCancel: selfDamagedAfterCancel },
    damageOut: { vouchers: 1, lines: 50, damagedBefore: damagedBeforeOut.Qty, damagedAfterCancel: damageOutDamagedAfterCancel, normalAfterCancel: damageOutNormalAfterCancel },
    creditNote: { salesman: "Original Salesman", lines: 2, alternateSalesman: "SM-2" },
  }));
});
