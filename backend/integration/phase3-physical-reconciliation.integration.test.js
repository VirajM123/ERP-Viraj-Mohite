import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";
import crypto from "node:crypto";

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

test("physical reconciliation persists snapshots, drafts and stock postings", { timeout: 900000 }, async t => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const backend = path.join(root, "backend");
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "phase3PhysicalReconciliation", storageEngine: "wiredTiger" },
  });
  const mongoUri = replica.getUri("phase3_reconciliation");
  const port = await reservePort();
  const api = `http://127.0.0.1:${port}`;
  const scope = { distributorId: "PSR-DIST", firmId: "PSR-FIRM" };
  let server;
  let mongoConnected = false;


  t.after(async () => {
    if (logs) console.log(JSON.stringify({ serverLogs: logs }));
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
    ...scope, userName: "psr-admin", password: await hashPassword("SyntheticPsr1!"),
    firmCode: "PSR-FIRM", firmName: "Physical Stock Firm",
    role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0,
  });
  await db.collection("Mas_Register").insertOne({
    ...scope, userName: "psr-sales", password: await hashPassword("SyntheticSales1!"),
    firmCode: "PSR-FIRM", firmName: "Physical Stock Firm",
    role: "SALESMAN", isActive: true, sessionVersion: 0,
  });
  const companyId = new mongoose.Types.ObjectId();
  await db.collection("Mas_Company").insertMany([
    { _id: companyId, ...scope, companyCode: "C1", code: "C1", companyName: "Physical Company", name: "Physical Company", isActive: true },
    { ...scope, companyCode: "C2", code: "C2", companyName: "Other Company", name: "Other Company", isActive: true },
  ]);
  await db.collection("Mas_Godown").insertMany([
    { ...scope, godownCode: "G1", gdCode: "G1", godownName: "Physical Godown", name: "Physical Godown", isActive: true },
    { ...scope, godownCode: "G2", gdCode: "G2", godownName: "Second Physical Godown", name: "Second Physical Godown", isActive: true },
  ]);
  await db.collection("Mas_OtherAccount").insertMany([
    { ...scope, accountCode: "INVENTORY", accountName: "Inventory", accountGroup: "CURRENT ASSETS", isActive: true },
    { ...scope, accountCode: "INVENTORY_GAIN", accountName: "Inventory Adjustment Gain", accountGroup: "INCOME", isActive: true },
    { ...scope, accountCode: "INVENTORY_LOSS", accountName: "Inventory Adjustment Loss", accountGroup: "EXPENSES INDIRECT", isActive: true },
  ]);
  await db.collection("Acc_ChartOfAccounts").insertMany([
    { ...scope, accountCode: "INVENTORY", accountName: "Inventory", accountType: "ASSET", normalSide: "DEBIT", cashBankType: "NONE", taxControlType: "NONE", postingRole: "INVENTORY" },
    { ...scope, accountCode: "INVENTORY_GAIN", accountName: "Inventory Adjustment Gain", accountType: "INCOME", normalSide: "CREDIT", cashBankType: "NONE", taxControlType: "NONE", postingRole: "INVENTORY_GAIN" },
    { ...scope, accountCode: "INVENTORY_LOSS", accountName: "Inventory Adjustment Loss", accountType: "EXPENSE", normalSide: "DEBIT", cashBankType: "NONE", taxControlType: "NONE", postingRole: "INVENTORY_LOSS" },
  ]);
  await db.collection("Mas_Product").insertMany([
    { ...scope, productCode: "A", ProdCode: "A", productName: "Product A", ProdName: "Product A", companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, mrp: 10, MRP: 10, purchaseRate: 5, Reorder_Level: 200, Min_Stock_Holding: 50, isActive: true },
    { ...scope, productCode: "B", ProdCode: "B", productName: "Product B", ProdName: "Product B", companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, mrp: 20, MRP: 20, purchaseRate: 8, Reorder_Level: 100, Min_Stock_Holding: 20, isActive: true },
    { ...scope, productCode: "Q", ProdCode: "Q", productName: "ObjectId Company Product", ProdName: "ObjectId Company Product", companyId: String(companyId), basicUnit: "PCS", boxPack: 1, mrp: 5, MRP: 5, purchaseRate: 2, Reorder_Level: 5, Min_Stock_Holding: 2, isActive: true },
    { ...scope, productCode: "N", ProdCode: "N", productName: "Negative Stock Product", ProdName: "Negative Stock Product", companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, mrp: 30, MRP: 30, purchaseRate: 3, Reorder_Level: 20, Min_Stock_Holding: 10, isActive: true },
    { ...scope, productCode: "E", ProdCode: "E", productName: "Excess Stock Product", ProdName: "Excess Stock Product", companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, mrp: 35, MRP: 35, purchaseRate: 3.5, isActive: true },
    { ...scope, productCode: "U", ProdCode: "U", productName: "Uncounted Stock Product", ProdName: "Uncounted Stock Product", companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, mrp: 36, MRP: 36, purchaseRate: 3.6, isActive: true },
    { ...scope, productCode: "Z", ProdCode: "Z", productName: "Zero Count Product", ProdName: "Zero Count Product", companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, mrp: 37, MRP: 37, purchaseRate: 3.7, isActive: true },
    { ...scope, productCode: "X", ProdCode: "X", productName: "Other Company Product", ProdName: "Other Company Product", companyCode: "C2", companyId: "C2", basicUnit: "PCS", boxPack: 1, mrp: 40, MRP: 40, purchaseRate: 4, Reorder_Level: 10, Min_Stock_Holding: 5, isActive: true },
    { ...scope, productCode: "AA", ProdCode: "AA", productName: "Aggregated Batch Product", ProdName: "Aggregated Batch Product", companyCode: "C2", companyId: "C2", basicUnit: "PCS", boxPack: 1, mrp: 60, MRP: 60, purchaseRate: 6, Reorder_Level: 60, Min_Stock_Holding: 20, isActive: true },
    { ...scope, productCode: "M", ProdCode: "M", productName: "Mismatched Company Product", ProdName: "Mismatched Company Product", companyCode: "C1", companyId: "C2", basicUnit: "PCS", boxPack: 1, mrp: 50, MRP: 50, purchaseRate: 5, Reorder_Level: 10, Min_Stock_Holding: 5, isActive: true },
  ]);
  await db.collection("Mas_Stock").insertMany([
    { ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10, Qty: 500, PRate: 5, SRate: 12, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G1", ProdCode: "B", Batch: "B1", MRP: 20, Qty: 96, PRate: 8, SRate: 15, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G1", ProdCode: "Q", Batch: "Q1", MRP: 5, Qty: 0, PRate: 2, SRate: 6, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G1", ProdCode: "N", Batch: "N1", MRP: 30, Qty: -10, PRate: 3, SRate: 8, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G1", ProdCode: "E", Batch: "E1", MRP: 35, Qty: 100, PRate: 3.5, SRate: 9, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G1", ProdCode: "U", Batch: "U1", MRP: 36, Qty: 100, PRate: 3.6, SRate: 9, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G1", ProdCode: "Z", Batch: "Z1", MRP: 37, Qty: 100, PRate: 3.7, SRate: 9, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G1", ProdCode: "X", Batch: "X1", MRP: 40, Qty: 7, PRate: 4, SRate: 9, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G1", ProdCode: "AA", Batch: "AA1", MRP: 60, Qty: 30, PRate: 6, SRate: 12, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G1", ProdCode: "AA", Batch: "AA2", MRP: 60, Qty: 20, PRate: 6, SRate: 12, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G1", ProdCode: "M", Batch: "M1", MRP: 50, Qty: 4, PRate: 5, SRate: 10, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G2", ProdCode: "A", Batch: "A2", MRP: 10, Qty: 30, PRate: 5, SRate: 12, BoxPack: 1, InBoxPack: 1, IsLocked: "N" },
  ]);
  await mongoose.disconnect();
  mongoConnected = false;

  let logs = "";
  server = spawn(process.execPath, ["server.js"], {
    cwd: backend,
    env: {
      ...process.env,
      MONGODB_URI: mongoUri,
      JWT_SECRET: "synthetic-phase3-secret-at-least-32-characters",
      PORT: String(port),
      BCRYPT_ONLY: "true",
      NODE_ENV: "test",
      PURCHASE_ORDER_CONVERSION_ENABLED: "true",
      GRN_ENABLED: "true",
      RECONCILIATION_ACCOUNTING_POSTING_ENABLED: "true",
      RECONCILIATION_ACCOUNTING_POLICY_APPROVED: "true",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  server.stdout.on("data", chunk => { logs = (logs + chunk).slice(-12000); });
  server.stderr.on("data", chunk => { logs = (logs + chunk).slice(-12000); });

  await waitFor(async () => {
    try { return (await fetch(`${api}/health/ready`)).ok; } catch { return false; }
  }, "Phase 3 API", 120000);
  await mongoose.connect(mongoUri);
  mongoConnected = true;
  db = mongoose.connection.db;

  const loginResponse = await fetch(`${api}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "psr-admin", password: "SyntheticPsr1!", firmId: scope.firmId }),
  });
  const login = await loginResponse.json();
  assert.equal(loginResponse.status, 200, JSON.stringify(login));
  const viewerLoginResponse = await fetch(`${api}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "psr-sales", password: "SyntheticSales1!", firmId: scope.firmId }),
  });
  const viewerLogin = await viewerLoginResponse.json();
  assert.equal(viewerLoginResponse.status, 200, JSON.stringify(viewerLogin));
  const accountingJournalsBefore = await db.collection("Acc_Journal").countDocuments(scope);

  const request = async (path, method = "GET", body, authToken = login.token) => {
    const response = await fetch(`${api}${path}`, {
      method,
      headers: { authorization: `Bearer ${authToken}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };

  const lookups = await request("/api/stock/reconciliation/lookups");
  assert.equal(lookups.status, 200);
  assert.ok(lookups.body.companies.some(company => company.companyCode === "C1"));
  assert.equal(lookups.body.godowns[0].godownCode, "G1");
  assert.ok(lookups.body.godowns.some(godown => godown.godownCode === "G2"));
  const reorder = await request("/api/stock/reorder?companyCode=C1&godownCode=G1");
  assert.equal(reorder.status, 200, JSON.stringify(reorder.body));
  const reorderByCode = Object.fromEntries(reorder.body.rows.map(row => [row.productCode, row]));
  assert.equal(reorderByCode.A.currentStock, 500);
  assert.equal(reorderByCode.A.belowReorderLevel, false);
  assert.equal(reorderByCode.B.currentStock, 96);
  assert.equal(reorderByCode.B.belowReorderLevel, true);
  assert.ok(reorderByCode.Q, JSON.stringify(reorder.body.rows));
  assert.equal(reorderByCode.Q.currentStock, 0);
  assert.equal(reorderByCode.N.currentStock, -10);
  assert.equal(reorderByCode.N.belowReorderLevel, true);
  assert.equal(reorderByCode.X, undefined);
  assert.equal(reorderByCode.M, undefined);
  const reorderSecondGodown = await request("/api/stock/reorder?companyCode=C1&godownCode=G2");
  assert.equal(reorderSecondGodown.status, 200);
  assert.equal(reorderSecondGodown.body.rows.find(row => row.productCode === "A").currentStock, 30);
  const reorderOtherCompany = await request("/api/stock/reorder?companyCode=C2&godownCode=G1");
  assert.equal(reorderOtherCompany.status, 200);
  const aggregatedReorder = reorderOtherCompany.body.rows.find(row => row.productCode === "AA");
  assert.equal(aggregatedReorder.currentStock, 50);
  assert.equal(aggregatedReorder.belowReorderLevel, true);
  const batchLookup = await request("/api/stock/batches?gdCode=G1&prodCode=A");
  assert.equal(batchLookup.status, 200);
  assert.equal(batchLookup.body.batches.find(row => row.batch === "A1").stockQty, 500);
  assert.equal(batchLookup.body.batches.find(row => row.batch === "A1").purchaseRate, 5);
  assert.equal(batchLookup.body.batches.find(row => row.batch === "A1").salesRate, 12);
  assert.equal(batchLookup.body.batches.find(row => row.batch === "A1").mrp, 10);
  const unauthenticatedAdjustments = await fetch(`${api}/api/stock/adjustments`);
  assert.equal(unauthenticatedAdjustments.status, 401);
  const tenantTamper = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, firmId: "OTHER-FIRM", requestId: "11111111-2222-4333-8444-141414141414", adjustmentType: "IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 1 }],
  });
  assert.equal(tenantTamper.status, 403);
  const viewerStockAdjustment = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-191919191919", adjustmentType: "IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 1 }],
  }, viewerLogin.token);
  assert.equal(viewerStockAdjustment.status, 403);
  const companyTamper = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-151515151515", adjustmentType: "IN", gdCode: "G1", prodCode: "X", companyCode: "C1", batch: "X1", mrp: 40, quantity: 1 }],
  });
  assert.equal(companyTamper.status, 400, JSON.stringify(companyTamper.body));
  const inconsistentCompanyTamper = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-262626262626", adjustmentType: "IN", gdCode: "G1", prodCode: "M", companyCode: "C1", batch: "M1", mrp: 50, quantity: 1 }],
  });
  assert.equal(inconsistentCompanyTamper.status, 400);
  const unknownBatch = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-252525252525", adjustmentType: "OUT", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "UNKNOWN", mrp: 10, quantity: 1 }],
  });
  assert.equal(unknownBatch.status, 409);

  const snapshot = await request("/api/stock/reconciliation/snapshot?companyCode=C1&godownCode=G1");
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.body.lines.length, 7);
  const byCode = Object.fromEntries(snapshot.body.lines.map(line => [line.productCode, line]));
  assert.equal(byCode.A.erpQuantity, 500);
  assert.equal(byCode.B.erpQuantity, 96);
  assert.equal(byCode.Q.erpQuantity, 0);
  assert.equal(byCode.N.erpQuantity, -10);
  assert.equal(byCode.E.erpQuantity, 100);
  assert.equal(byCode.U.erpQuantity, 100);
  assert.equal(byCode.Z.erpQuantity, 100);
  assert.equal(byCode.N.verificationStatus, "Negative ERP Stock");
  assert.equal(byCode.X, undefined);
  assert.equal(byCode.M, undefined);

  const lines = snapshot.body.lines.map(line => ({
    ...line,
    physicalQuantity: line.productCode === "A" ? 500 : line.productCode === "B" ? 92 : line.productCode === "N" ? 5 : line.productCode === "E" ? 120 : line.productCode === "Z" ? 0 : "",
  }));
  const forgedReconciliation = await request("/api/stock/reconciliation", "POST", {
    companyCode: "C1", godownCode: "G1", reconciliationDate: "2026-12-23",
    countedBy: "Warehouse Staff", narration: "Cross-company product rejection",
    lines: [{ productCode: "X", batch: "X1", mrp: 40, physicalQuantity: 0 }],
  });
  assert.equal(forgedReconciliation.status, 400, JSON.stringify(forgedReconciliation.body));
  const inconsistentReconciliation = await request("/api/stock/reconciliation", "POST", {
    companyCode: "C1", godownCode: "G1", reconciliationDate: "2026-12-23",
    countedBy: "Warehouse Staff", narration: "Mismatched product ownership",
    lines: [{ productCode: "M", batch: "M1", mrp: 50, physicalQuantity: 0 }],
  });
  assert.equal(inconsistentReconciliation.status, 400);
  const saved = await request("/api/stock/reconciliation", "POST", {
    companyCode: "C1", godownCode: "G1", reconciliationDate: "2026-12-23",
    countedBy: "Warehouse Staff", narration: "Synthetic count", lines,
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));

  const reconciliationId = saved.body.record._id;
  const draftNoEffectBaseline = {
    quantityA: (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty,
    movements: await db.collection("Inv_StockMovement").countDocuments(scope),
    journals: await db.collection("Acc_Journal").countDocuments(scope),
  };
  assert.equal(draftNoEffectBaseline.quantityA, 500);
  const editedReconciliation = await request(`/api/stock/reconciliation/${reconciliationId}`, "PUT", {
    narration: "Reviewed synthetic count",
    lines: saved.body.record.Lines.map(line => ({ ...line, reason: line.productCode === "B" ? "Verified count shortage" : line.reason })),
  });
  assert.equal(editedReconciliation.status, 200, JSON.stringify(editedReconciliation.body));
  const generated = await request(`/api/stock/reconciliation/${reconciliationId}/generate`, "POST", { reason: "Count approved" });
  assert.equal(generated.status, 200, JSON.stringify(generated.body));
  assert.equal(generated.body.count, 3);
  assert.deepEqual({
    quantityA: (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty,
    movements: await db.collection("Inv_StockMovement").countDocuments(scope),
    journals: await db.collection("Acc_Journal").countDocuments(scope),
  }, draftNoEffectBaseline);
  assert.equal(await db.collection("T_Stock_Adjustment").countDocuments({ ...scope, SourceReconciliationId: reconciliationId, Status: "PENDING" }), 3);
  const reconciliationVoucherHeaders = await db.collection("T_StockAdjustmentVoucher").find({
    ...scope, SourceReconciliationId: reconciliationId,
  }).toArray();
  assert.equal(reconciliationVoucherHeaders.length, 2);
  assert.equal(reconciliationVoucherHeaders.find(voucher => voucher.AdjustmentType === "IN").Lines.length, 1);
  assert.equal(reconciliationVoucherHeaders.find(voucher => voucher.AdjustmentType === "OUT").Lines.length, 2);
  const unauthorizedApproval = await request(`/api/stock/reconciliation/${reconciliationId}/post`, "POST", {}, viewerLogin.token);
  assert.equal(unauthorizedApproval.status, 403);

  const beforeA = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 });
  const beforeB = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "B", Batch: "B1", MRP: 20 });
  const beforeE = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "E", Batch: "E1", MRP: 35 });
  const beforeZ = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "Z", Batch: "Z1", MRP: 37 });
  assert.equal(beforeA.Qty, 500);
  assert.equal(beforeB.Qty, 96);
  assert.equal(beforeE.Qty, 100);
  assert.equal(beforeZ.Qty, 100);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "Q", Batch: "Q1", MRP: 5 })).Qty, 0);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "N", Batch: "N1", MRP: 30 })).Qty, -10);

  const posted = await request(`/api/stock/reconciliation/${reconciliationId}/post`, "POST");
  assert.equal(posted.status, 200, JSON.stringify(posted.body));
  const afterA = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 });
  const afterB = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "B", Batch: "B1", MRP: 20 });
  const afterE = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "E", Batch: "E1", MRP: 35 });
  const afterZ = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "Z", Batch: "Z1", MRP: 37 });
  assert.equal(afterA.Qty, 500);
  assert.equal(afterB.Qty, 92);
  assert.equal(afterE.Qty, 120);
  assert.equal(afterZ.Qty, 0);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "Q", Batch: "Q1", MRP: 5 })).Qty, 0);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "N", Batch: "N1", MRP: 30 })).Qty, -10);

  const replay = await request(`/api/stock/reconciliation/${reconciliationId}/post`, "POST");
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replayed, true);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 500);

  const postedRecord = await db.collection("T_PhysicalStockReconciliation").findOne({ ...scope, _id: new mongoose.Types.ObjectId(reconciliationId) });
  assert.equal(postedRecord.Status, "Posted");
  assert.equal(postedRecord.Lines.find(line => line.productCode === "A").difference, 0);
  assert.equal(postedRecord.Lines.find(line => line.productCode === "Q").countStatus, "Not Counted");
  assert.equal(postedRecord.Lines.find(line => line.productCode === "U").countStatus, "Not Counted");
  assert.equal(postedRecord.Lines.find(line => line.productCode === "N").adjustmentType, "Requires Investigation");
  assert.equal(postedRecord.Lines.find(line => line.productCode === "E").adjustmentType, "Stock In");
  assert.equal(postedRecord.Lines.find(line => line.productCode === "Z").adjustmentQuantity, 100);
  const postedDrafts = await db.collection("T_Stock_Adjustment").find({ ...scope, SourceReconciliationId: reconciliationId }).toArray();
  assert.deepEqual(postedDrafts.map(draft => draft.AdjustmentType).sort(), ["IN", "OUT", "OUT"]);
  assert.ok(postedDrafts.every(draft => draft.Status === "COMPLETED"));
  const reconciliationList = await request("/api/stock/reconciliation");
  assert.equal(reconciliationList.status, 200);
  assert.ok(reconciliationList.body.records.some(record => record._id === reconciliationId && record.Status === "Posted"));
  const reconciliationPostingJournal = await db.collection("Acc_Journal").findOne({
    ...scope,
    sourceType: "PHYSICAL_STOCK_RECONCILIATION",
    sourceId: reconciliationId,
  });
  assert.ok(reconciliationPostingJournal);
  assert.equal(reconciliationPostingJournal.documentDate, "2026-12-23");
  const reconciliationDebit = reconciliationPostingJournal.lines.reduce((sum, line) => sum + Number(line.debit || 0), 0);
  const reconciliationCredit = reconciliationPostingJournal.lines.reduce((sum, line) => sum + Number(line.credit || 0), 0);
  assert.equal(reconciliationDebit, reconciliationCredit);
  assert.equal(reconciliationPostingJournal.lines.find(line => line.accountCode === "INVENTORY_GAIN")?.credit, 70);
  assert.equal(reconciliationPostingJournal.lines.find(line => line.accountCode === "INVENTORY_LOSS")?.debit, 402);
  assert.equal(reconciliationPostingJournal.lines.find(line => line.accountCode === "INVENTORY" && line.debit > 0)?.debit, 70);
  assert.equal(reconciliationPostingJournal.lines.find(line => line.accountCode === "INVENTORY" && line.credit > 0)?.credit, 402);
  const cancelPostedReconciliation = await request(`/api/stock/reconciliation/${reconciliationId}/cancel`, "POST", { reason: "Posted records reverse through adjustment documents" });
  assert.equal(cancelPostedReconciliation.status, 200, JSON.stringify(cancelPostedReconciliation.body));
  assert.equal((await db.collection("T_PhysicalStockReconciliation").findOne({ _id: new mongoose.Types.ObjectId(reconciliationId), ...scope })).Status, "Reversed");
  const reconciliationReversalJournal = await db.collection("Acc_Journal").findOne({
    ...scope,
    sourceType: "PHYSICAL_STOCK_RECONCILIATION",
    sourceId: reconciliationId,
    reversalOf: reconciliationPostingJournal._id,
  });
  assert.ok(reconciliationReversalJournal);

  const cancelDraftSnapshot = await request("/api/stock/reconciliation/snapshot?companyCode=C1&godownCode=G1");
  const cancelDraftLines = cancelDraftSnapshot.body.lines.map(line => ({
    ...line,
    physicalQuantity: line.productCode === "B" ? 91 : line.erpQuantity < 0 ? "" : line.erpQuantity,
  }));
  const cancelDraftRecord = await request("/api/stock/reconciliation", "POST", {
    companyCode: "C1", godownCode: "G1", reconciliationDate: "2026-12-23",
    countedBy: "Warehouse Staff", narration: "Draft cancellation test", lines: cancelDraftLines,
  });
  assert.equal(cancelDraftRecord.status, 201);
  const cancelDraftId = cancelDraftRecord.body.record._id;
  const cancelDraftGenerated = await request(`/api/stock/reconciliation/${cancelDraftId}/generate`, "POST", { reason: "Draft cancellation test" });
  assert.equal(cancelDraftGenerated.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "B", Batch: "B1", MRP: 20 })).Qty, 96);
  const cancelDraft = await request(`/api/stock/reconciliation/${cancelDraftId}/cancel`, "POST", { reason: "Discard test draft" });
  assert.equal(cancelDraft.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "B", Batch: "B1", MRP: 20 })).Qty, 96);
  assert.equal((await db.collection("T_Stock_Adjustment").findOne({ ...scope, SourceReconciliationId: cancelDraftId })).Status, "CANCELLED");

  const staleSnapshot = await request("/api/stock/reconciliation/snapshot?companyCode=C1&godownCode=G1");
  assert.equal(staleSnapshot.status, 200);
  const staleLines = staleSnapshot.body.lines.map(line => ({
    ...line,
    physicalQuantity: line.productCode === "A" ? 495 : line.productCode === "U" || line.erpQuantity < 0 ? "" : line.erpQuantity,
  }));
  const staleSaved = await request("/api/stock/reconciliation", "POST", {
    companyCode: "C1", godownCode: "G1", reconciliationDate: "2026-12-23",
    countedBy: "Warehouse Staff", narration: "Stale snapshot test", lines: staleLines,
  });
  assert.equal(staleSaved.status, 201);
  const staleGenerated = await request(`/api/stock/reconciliation/${staleSaved.body.record._id}/generate`, "POST", { reason: "Stale test" });
  assert.equal(staleGenerated.status, 200);
  const concurrentStockIn = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-333333333333", adjustmentType: "IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 1, freeQuantity: 0, purchaseRate: 5, salesRate: 12, voucherDate: "2026-12-23", narration: "Concurrent movement for stale snapshot test" }],
  });
  assert.equal(concurrentStockIn.status, 200, JSON.stringify(concurrentStockIn.body));
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 501);
  const stalePost = await request(`/api/stock/reconciliation/${staleSaved.body.record._id}/post`, "POST");
  assert.equal(stalePost.status, 409);
  assert.match(stalePost.body.message, /Stock changed since the count/);
  const concurrentStockInDoc = await db.collection("T_Stock_Adjustment").findOne({ ...scope, RequestId: "11111111-2222-4333-8444-333333333333" });
  const cancelConcurrentStockIn = await request(`/api/stock/adjustments/${concurrentStockInDoc._id}`, "DELETE", { ...scope, reason: "Restore stale snapshot test quantity" });
  assert.equal(cancelConcurrentStockIn.status, 200, JSON.stringify(cancelConcurrentStockIn.body));
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 500);

  const rollbackBefore = {
    quantity: (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty,
    adjustments: await db.collection("T_Stock_Adjustment").countDocuments(scope),
    movements: await db.collection("Inv_StockMovement").countDocuments(scope),
    audit: await db.collection("Sys_AuditEvent").countDocuments({ ...scope, entityType: "STOCK_ADJUSTMENT" }),
  };
  const failedBatch = await request("/api/stock/adjust", "POST", {
    rows: [
      { ...scope, requestId: "11111111-2222-4333-8444-161616161616", adjustmentType: "IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 1, purchaseRate: 5, salesRate: 12 },
      { ...scope, requestId: "11111111-2222-4333-8444-171717171717", adjustmentType: "OUT", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 502, purchaseRate: 5, salesRate: 12 },
    ],
  });
  assert.equal(failedBatch.status, 409);
  assert.deepEqual({
    quantity: (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty,
    adjustments: await db.collection("T_Stock_Adjustment").countDocuments(scope),
    movements: await db.collection("Inv_StockMovement").countDocuments(scope),
    audit: await db.collection("Sys_AuditEvent").countDocuments({ ...scope, entityType: "STOCK_ADJUSTMENT" }),
  }, rollbackBefore);

  const insufficientStockOut = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-181818181818", adjustmentType: "OUT", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 501, purchaseRate: 5, salesRate: 12 }],
  });
  assert.equal(insufficientStockOut.status, 409);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 500);

  const directStockIn = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-888888888888", adjustmentType: "IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 50, freeQuantity: 0, purchaseRate: 5, salesRate: 12, voucherDate: "2026-12-23", narration: "Direct Stock In test" }],
  });
  assert.equal(directStockIn.status, 200, JSON.stringify(directStockIn.body));
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 550);
  const reorderAfterStockIn = await request("/api/stock/reorder?companyCode=C1&godownCode=G1");
  assert.equal(reorderAfterStockIn.body.rows.find(row => row.productCode === "A").currentStock, 550);
  const adjustmentList = await request("/api/stock/adjustments?adjustmentType=IN");
  assert.equal(adjustmentList.status, 200);
  assert.ok(adjustmentList.body.adjustments.some(adjustment => adjustment.RequestId === "11111111-2222-4333-8444-888888888888"));
  const adjustmentCountAfterFirstSave = await db.collection("T_Stock_Adjustment").countDocuments(scope);
  const directStockInReplay = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-888888888888", adjustmentType: "IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 50, freeQuantity: 0, purchaseRate: 5, salesRate: 12, voucherDate: "2026-12-23", narration: "Direct Stock In test" }],
  });
  assert.equal(directStockInReplay.status, 200);
  assert.equal(await db.collection("T_Stock_Adjustment").countDocuments(scope), adjustmentCountAfterFirstSave);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 550);
  const changedStockInReplay = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-888888888888", adjustmentType: "IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 51, freeQuantity: 0, purchaseRate: 5, salesRate: 12 }],
  });
  assert.equal(changedStockInReplay.status, 409);
  const directInDoc = await db.collection("T_Stock_Adjustment").findOne({ ...scope, RequestId: "11111111-2222-4333-8444-888888888888" });
  const editIn = await request(`/api/stock/adjustments/${directInDoc._id}`, "PUT", {
    ...scope, adjustmentType: "IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 70, freeQuantity: 0, purchaseRate: 5, salesRate: 12, voucherDate: "2026-12-23", narration: "Edit direct Stock In",
  });
  assert.equal(editIn.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 570);
  const cancelIn = await request(`/api/stock/adjustments/${directInDoc._id}`, "DELETE", { ...scope, reason: "Cancel direct Stock In test" });
  assert.equal(cancelIn.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 500);
  const reorderAfterStockInCancel = await request("/api/stock/reorder?companyCode=C1&godownCode=G1");
  assert.equal(reorderAfterStockInCancel.body.rows.find(row => row.productCode === "A").currentStock, 500);

  const directStockOut = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-999999999999", adjustmentType: "OUT", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 50, freeQuantity: 0, purchaseRate: 5, salesRate: 12, voucherDate: "2026-12-23", narration: "Direct Stock Out test" }],
  });
  assert.equal(directStockOut.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 450);
  const reorderAfterStockOut = await request("/api/stock/reorder?companyCode=C1&godownCode=G1");
  assert.equal(reorderAfterStockOut.body.rows.find(row => row.productCode === "A").currentStock, 450);
  const directOutDoc = await db.collection("T_Stock_Adjustment").findOne({ ...scope, RequestId: "11111111-2222-4333-8444-999999999999" });
  const editOut = await request(`/api/stock/adjustments/${directOutDoc._id}`, "PUT", {
    ...scope, adjustmentType: "OUT", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 70, freeQuantity: 0, purchaseRate: 5, salesRate: 12, voucherDate: "2026-12-23", narration: "Edit direct Stock Out",
  });
  assert.equal(editOut.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 430);
  const cancelOut = await request(`/api/stock/adjustments/${directOutDoc._id}`, "DELETE", { ...scope, reason: "Cancel direct Stock Out test" });
  assert.equal(cancelOut.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 500);
  const reorderAfterStockOutCancel = await request("/api/stock/reorder?companyCode=C1&godownCode=G1");
  assert.equal(reorderAfterStockOutCancel.body.rows.find(row => row.productCode === "A").currentStock, 500);
  const paidFreeStockOut = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-282828282828", adjustmentType: "OUT", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 2, freeQuantity: 3, unit: "PCS", purchaseRate: 5, salesRate: 12 }],
  });
  assert.equal(paidFreeStockOut.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 495);
  const paidFreeOutDoc = await db.collection("T_Stock_Adjustment").findOne({ ...scope, RequestId: "11111111-2222-4333-8444-282828282828" });
  assert.deepEqual([paidFreeOutDoc.Qty, paidFreeOutDoc.FreeQty, paidFreeOutDoc.TotalQty], [2, 3, 5]);
  const cancelPaidFreeStockOut = await request(`/api/stock/adjustments/${paidFreeOutDoc._id}`, "DELETE", { ...scope, reason: "Restore paid and free stock out test" });
  assert.equal(cancelPaidFreeStockOut.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 500);

  const damageIn = await request("/api/stock/adjust", "POST", {
    rows: [{
      ...scope,
      requestId: "11111111-2222-4333-8444-666666666666",
      adjustmentType: "DAMAGE_IN",
      gdCode: "G1",
      prodCode: "A",
      companyCode: "C1",
      batch: "A1",
      mrp: 10,
      quantity: 20,
      freeQuantity: 0,
      purchaseRate: 5,
      salesRate: 12,
      voucherDate: "2026-12-23",
      narration: "Synthetic self damage",
    }],
  });
  assert.equal(damageIn.status, 200, JSON.stringify(damageIn.body));
  const afterSaleableDamage = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 });
  const afterDamagedDamage = await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 });
  assert.equal(afterSaleableDamage.Qty, 480);
  assert.equal(afterDamagedDamage.Qty, 20);
  const damagedBatchLookup = await request("/api/stock/batches?gdCode=G1&prodCode=A&stockType=DAMAGE");
  assert.equal(damagedBatchLookup.status, 200);
  assert.equal(damagedBatchLookup.body.batches.find(batch => batch.batch === "A1").stockQty, 20);
  const damageInReplay = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-666666666666", adjustmentType: "DAMAGE_IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 20, freeQuantity: 0, purchaseRate: 5, salesRate: 12 }],
  });
  assert.equal(damageInReplay.status, 200);
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 20);

  const selfDamageDoc = await db.collection("T_Stock_Adjustment").findOne({ ...scope, RequestId: "11111111-2222-4333-8444-666666666666" });
  const editSelfDamage = await request(`/api/stock/adjustments/${selfDamageDoc._id}`, "PUT", {
    ...scope, adjustmentType: "DAMAGE_IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 25, freeQuantity: 0, purchaseRate: 5, salesRate: 12, narration: "Edit self damage",
  });
  assert.equal(editSelfDamage.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 475);
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 25);
  const excessiveDamageOut = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-272727272727", adjustmentType: "DAMAGE_OUT", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 26, purchaseRate: 5, salesRate: 12 }],
  });
  assert.equal(excessiveDamageOut.status, 409);
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 25);
  const cancelSelfDamage = await request(`/api/stock/adjustments/${selfDamageDoc._id}`, "DELETE", { ...scope, reason: "Cancel first self damage" });
  assert.equal(cancelSelfDamage.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 500);
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 0);

  const secondSelfDamage = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-101010101010", adjustmentType: "DAMAGE_IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 20, freeQuantity: 0, purchaseRate: 5, salesRate: 12, voucherDate: "2026-12-23", narration: "Self damage for damage out" }],
  });
  assert.equal(secondSelfDamage.status, 200, JSON.stringify(secondSelfDamage.body));
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 480);
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 20);

  const damageOut = await request("/api/stock/adjust", "POST", {
    rows: [{
      ...scope,
      requestId: "11111111-2222-4333-8444-777777777777",
      adjustmentType: "DAMAGE_OUT",
      gdCode: "G1",
      prodCode: "A",
      companyCode: "C1",
      batch: "A1",
      mrp: 10,
      quantity: 5,
      freeQuantity: 0,
      purchaseRate: 5,
      salesRate: 12,
      voucherDate: "2026-12-23",
      narration: "Synthetic damage stock out",
    }],
  });
  assert.equal(damageOut.status, 200, JSON.stringify(damageOut.body));
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 15);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 480);
  const damageOutDoc = await db.collection("T_Stock_Adjustment").findOne({ ...scope, RequestId: "11111111-2222-4333-8444-777777777777" });
  const editDamageOut = await request(`/api/stock/adjustments/${damageOutDoc._id}`, "PUT", {
    ...scope, adjustmentType: "DAMAGE_OUT", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 8, freeQuantity: 0, purchaseRate: 5, salesRate: 12, narration: "Edit damage stock out",
  });
  assert.equal(editDamageOut.status, 200);
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 12);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 480);
  const cancelDamageOut = await request(`/api/stock/adjustments/${damageOutDoc._id}`, "DELETE", { ...scope, reason: "Cancel damage stock out" });
  assert.equal(cancelDamageOut.status, 200);
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 20);
  const secondSelfDamageDoc = await db.collection("T_Stock_Adjustment").findOne({ ...scope, RequestId: "11111111-2222-4333-8444-101010101010" });
  const cancelSecondSelfDamage = await request(`/api/stock/adjustments/${secondSelfDamageDoc._id}`, "DELETE", { ...scope, reason: "Cancel self damage after damage stock out" });
  assert.equal(cancelSecondSelfDamage.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 500);
  assert.equal((await db.collection("Mas_DamStock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 0);

  await db.collection("Mas_Stock").insertOne({
    ...scope, GDCode: "G1", ProdCode: "A", Batch: "RACE", MRP: 11,
    Qty: 50, PRate: 5, SRate: 12, BoxPack: 1, InBoxPack: 1, IsLocked: "N",
  });
  const concurrentStockOuts = await Promise.all([
    request("/api/stock/adjust", "POST", { rows: [{ ...scope, requestId: "11111111-2222-4333-8444-202020202020", adjustmentType: "OUT", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "RACE", mrp: 11, quantity: 40, purchaseRate: 5, salesRate: 12 }] }),
    request("/api/stock/adjust", "POST", { rows: [{ ...scope, requestId: "11111111-2222-4333-8444-212121212121", adjustmentType: "OUT", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "RACE", mrp: 11, quantity: 40, purchaseRate: 5, salesRate: 12 }] }),
  ]);
  assert.deepEqual(concurrentStockOuts.map(result => result.status).sort(), [200, 409], JSON.stringify(concurrentStockOuts));
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "RACE", MRP: 11 })).Qty, 10);
  const concurrentWinner = await db.collection("T_Stock_Adjustment").findOne({
    ...scope, RequestId: { $in: ["11111111-2222-4333-8444-202020202020", "11111111-2222-4333-8444-212121212121"] }, Status: "COMPLETED",
  });
  const cancelConcurrentStockOut = await request(`/api/stock/adjustments/${concurrentWinner._id}`, "DELETE", { ...scope, reason: "Restore concurrent stock test lot" });
  assert.equal(cancelConcurrentStockOut.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "RACE", MRP: 11 })).Qty, 50);

  const paidFreeIn = await request("/api/stock/adjust", "POST", {
    rows: [{ ...scope, requestId: "11111111-2222-4333-8444-222222222222", adjustmentType: "IN", gdCode: "G1", prodCode: "A", companyCode: "C1", batch: "A1", mrp: 10, quantity: 2, freeQuantity: 3, unit: "PCS", purchaseRate: 5, salesRate: 12 }],
  });
  assert.equal(paidFreeIn.status, 200, JSON.stringify(paidFreeIn.body));
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 505);
  const paidFreeDoc = await db.collection("T_Stock_Adjustment").findOne({ ...scope, RequestId: "11111111-2222-4333-8444-222222222222" });
  assert.deepEqual([paidFreeDoc.Qty, paidFreeDoc.FreeQty, paidFreeDoc.TotalQty], [2, 3, 5]);
  const cancelPaidFreeIn = await request(`/api/stock/adjustments/${paidFreeDoc._id}`, "DELETE", { ...scope, reason: "Restore paid and free quantity test" });
  assert.equal(cancelPaidFreeIn.status, 200);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "A", Batch: "A1", MRP: 10 })).Qty, 500);
  const stockMovements = await db.collection("Inv_StockMovement").find(scope).toArray();
  assert.ok(stockMovements.some(movement => movement.sourceType === "STOCK_ADJUSTMENT"));
  assert.ok(stockMovements.some(movement => movement.sourceType === "STOCK_ADJUSTMENT_CANCEL"));
  assert.ok(stockMovements.some(movement => movement.sourceType === "STOCK_ADJUSTMENT_EDIT_REVERSE"));

  const importPreview = await request("/api/stock/reconciliation/import", "POST", {
    companyCode: "C1",
    godownCode: "G1",
    rows: [
      { "Product Code": "A", "Batch": "A1", "MRP": 10, "Physical Quantity": 176 },
      { "Product Code": "A", "Batch": "A1", "MRP": 10, "Physical Quantity": 175 },
      { "Product Code": "UNKNOWN", "Batch": "X", "MRP": 999, "Physical Quantity": 1 },
      { "Product Code": "B", "Batch": "B1", "MRP": 20, "Physical Quantity": "" },
      { "Product Code": "X", "Batch": "X1", "MRP": 40, "Physical Quantity": 1 },
      { "Product Code": "M", "Batch": "M1", "MRP": 50, "Physical Quantity": 1 },
    ],
  });
  assert.equal(importPreview.status, 200, JSON.stringify(importPreview.body));
  assert.equal(importPreview.body.preview.accepted.length, 2);
  assert.equal(importPreview.body.preview.duplicates.length, 1);
  assert.equal(importPreview.body.preview.rejected.length, 3);
  assert.equal(importPreview.body.preview.uncounted, 1);

  const linkedVoucherProducts = [
    ...Array.from({ length: 5 }, (_, index) => ({ code: `AUTO-IN-${index + 1}`, quantity: 101, expected: 101 })),
    ...Array.from({ length: 3 }, (_, index) => ({ code: `AUTO-OUT-${index + 1}`, quantity: 99, expected: 99 })),
  ];
  await db.collection("Mas_Product").insertMany(linkedVoucherProducts.map((product, index) => ({
    ...scope, productCode: product.code, ProdCode: product.code, productName: product.code, ProdName: product.code,
    companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, mrp: 100 + index, MRP: 100 + index,
    purchaseRate: 10, isActive: true,
  })));
  await db.collection("Mas_Stock").insertMany(linkedVoucherProducts.map((product, index) => ({
    ...scope, GDCode: "G1", ProdCode: product.code, Batch: "AUTO-BATCH", MRP: 100 + index,
    Qty: 100, PRate: 10, SRate: 20, BoxPack: 1, InBoxPack: 1, IsLocked: "N",
  })));
  const linkedSnapshot = await request("/api/stock/reconciliation/snapshot?companyCode=C1&godownCode=G1");
  assert.equal(linkedSnapshot.status, 200);
  const linkedLines = linkedSnapshot.body.lines.map(line => {
    const target = linkedVoucherProducts.find(product => product.code === line.productCode);
    if (!target) return { ...line, physicalQuantity: "" };
    return {
      ...line,
      physicalQuantity: target.quantity,
      reason: "Authorized synthetic reconciliation verification",
    };
  });
  const linkedDraft = await request("/api/stock/reconciliation", "POST", {
    companyCode: "C1", godownCode: "G1", reconciliationDate: "2026-12-24",
    countedBy: "Warehouse Staff", narration: "Five excess and three shortage integration test", lines: linkedLines,
  });
  assert.equal(linkedDraft.status, 201, JSON.stringify(linkedDraft.body));
  const linkedReconciliationId = linkedDraft.body.record._id;
  const noEffectStockBeforeAutoApproval = await db.collection("Mas_Stock").find({
    ...scope, GDCode: "G1", ProdCode: { $in: linkedVoucherProducts.map(product => product.code) },
  }).sort({ ProdCode: 1 }).toArray();
  assert.ok(noEffectStockBeforeAutoApproval.every(stock => stock.Qty === 100));
  const linkedDraftGenerated = await request(`/api/stock/reconciliation/${linkedReconciliationId}/generate`, "POST", {
    reason: "Authorized synthetic reconciliation verification",
  });
  assert.equal(linkedDraftGenerated.status, 200, JSON.stringify(linkedDraftGenerated.body));
  assert.equal(linkedDraftGenerated.body.count, 8);
  const linkedVoucherHeaders = await db.collection("T_StockAdjustmentVoucher").find({
    ...scope, SourceReconciliationId: linkedReconciliationId,
  }).toArray();
  assert.equal(linkedVoucherHeaders.length, 2);
  assert.equal(linkedVoucherHeaders.find(voucher => voucher.AdjustmentType === "IN").Lines.length, 5);
  assert.equal(linkedVoucherHeaders.find(voucher => voucher.AdjustmentType === "OUT").Lines.length, 3);
  assert.ok((await db.collection("Mas_Stock").find({
    ...scope, GDCode: "G1", ProdCode: { $in: linkedVoucherProducts.map(product => product.code) },
  }).toArray()).every(stock => stock.Qty === 100));
  const linkedPost = await request(`/api/stock/reconciliation/${linkedReconciliationId}/post`, "POST");
  assert.equal(linkedPost.status, 200, JSON.stringify(linkedPost.body));
  const linkedPostedVouchers = await db.collection("T_StockAdjustmentVoucher").find({
    ...scope, SourceReconciliationId: linkedReconciliationId, Status: "COMPLETED",
  }).toArray();
  assert.equal(linkedPostedVouchers.length, 2);
  const independentChildCancellation = await request(
    `/api/stock/adjustments/${linkedPostedVouchers[0]._id}`,
    "DELETE",
    { reason: "Independent child cancellation must be rejected" },
  );
  assert.equal(independentChildCancellation.status, 409, JSON.stringify(independentChildCancellation.body));
  const postedLinkedStock = await db.collection("Mas_Stock").find({
    ...scope, GDCode: "G1", ProdCode: { $in: linkedVoucherProducts.map(product => product.code) },
  }).toArray();
  const postedLinkedByProduct = new Map(postedLinkedStock.map(stock => [stock.ProdCode, stock.Qty]));
  for (const product of linkedVoucherProducts) assert.equal(postedLinkedByProduct.get(product.code), product.expected);
  const linkedAdjustmentIds = (await db.collection("T_Stock_Adjustment").find({
    ...scope, SourceReconciliationId: linkedReconciliationId, Status: "COMPLETED",
  }).toArray()).map(adjustment => adjustment._id.toString());
  assert.equal(linkedAdjustmentIds.length, 8);
  const linkedMovements = await db.collection("Inv_StockMovement").countDocuments({
    ...scope, sourceType: "STOCK_ADJUSTMENT", sourceId: { $in: linkedAdjustmentIds },
  });
  assert.equal(linkedMovements, 8);
  const linkedReplay = await request(`/api/stock/reconciliation/${linkedReconciliationId}/post`, "POST");
  assert.equal(linkedReplay.status, 200);
  assert.equal(linkedReplay.body.replayed, true);
  assert.equal(await db.collection("Inv_StockMovement").countDocuments({
    ...scope, sourceType: "STOCK_ADJUSTMENT", sourceId: { $in: linkedAdjustmentIds },
  }), linkedMovements);
  for (const product of linkedVoucherProducts) {
    assert.equal(
      (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: product.code, Batch: "AUTO-BATCH" })).Qty,
      product.expected,
    );
  }

  const scaleMeasurements = [];
  for (const scale of [100, 500, 1000, 2500, 5000, 10000]) {
    const scaleLines = Array.from({ length: scale }, (_, index) => ({
      lineId: `scale-${scale}-${index}`,
      productCode: "A",
      batch: "A1",
      mrp: 10,
      physicalQuantity: 500,
    }));
    const scaleStarted = Date.now();
    const scaleSession = await request("/api/stock/reconciliation/upload/session", "POST", {
      companyCode: "C1",
      godownCode: "G1",
      reconciliationDate: "2026-12-25",
      countedBy: "Scale Test",
      narration: `Staged scale ${scale}`,
      totalLines: scale,
    });
    assert.equal(scaleSession.status, 201, JSON.stringify(scaleSession.body));
    const chunkSize = scaleSession.body.chunkSize;
    for (let chunkIndex = 0; chunkIndex < scaleSession.body.chunkCount; chunkIndex += 1) {
      const chunk = scaleLines.slice(chunkIndex * chunkSize, (chunkIndex + 1) * chunkSize);
      const checksum = crypto.createHash("sha256").update(JSON.stringify(chunk)).digest("hex");
      const stagedChunk = await request(
        `/api/stock/reconciliation/upload/${encodeURIComponent(scaleSession.body.sessionId)}/chunk/${chunkIndex}`,
        "PUT",
        { checksum, lines: chunk },
      );
      assert.equal(stagedChunk.status, 200, JSON.stringify(stagedChunk.body));
      if (chunkIndex === 0) {
        const duplicateChunk = await request(
          `/api/stock/reconciliation/upload/${encodeURIComponent(scaleSession.body.sessionId)}/chunk/${chunkIndex}`,
          "PUT",
          { checksum, lines: chunk },
        );
        assert.equal(duplicateChunk.status, 200);
        assert.equal(duplicateChunk.body.duplicate, true);
      }
    }
    const status = await request(`/api/stock/reconciliation/upload/${encodeURIComponent(scaleSession.body.sessionId)}/status`);
    assert.equal(status.status, 200);
    assert.equal(status.body.session.status, "Ready");
    const finalized = await request(`/api/stock/reconciliation/upload/${encodeURIComponent(scaleSession.body.sessionId)}/finalize`, "POST", {});
    assert.ok([200, 201].includes(finalized.status), JSON.stringify(finalized.body));
    assert.equal(finalized.body.record.Lines.length, scale);
    const replayFinalized = await request(`/api/stock/reconciliation/upload/${encodeURIComponent(scaleSession.body.sessionId)}/finalize`, "POST", {});
    assert.equal(replayFinalized.status, 200, JSON.stringify(replayFinalized.body));
    assert.equal(replayFinalized.body.replayed, true);
    scaleMeasurements.push({ scale, elapsedMs: Date.now() - scaleStarted, replayed: true });
  }

  const accountingJournalsAfter = await db.collection("Acc_Journal").countDocuments(scope);
  assert.ok(accountingJournalsAfter >= accountingJournalsBefore);
  const reconciliationJournal = await db.collection("Acc_Journal").findOne({
    ...scope,
    sourceType: "PHYSICAL_STOCK_RECONCILIATION",
  });
  assert.ok(reconciliationJournal, "A reconciliation posting journal is required");
  const finalReconciliationDebit = reconciliationJournal.lines.reduce((sum, line) => sum + Number(line.debit || 0), 0);
  const finalReconciliationCredit = reconciliationJournal.lines.reduce((sum, line) => sum + Number(line.credit || 0), 0);
  assert.equal(finalReconciliationDebit, finalReconciliationCredit);
  console.log(JSON.stringify({
    stockBefore: [500, 96],
    stockAfter: [afterA.Qty, afterB.Qty, afterE.Qty, afterZ.Qty],
    generatedDrafts: generated.body.count,
    replaySafe: true,
    accountingJournalsBefore,
    accountingJournalsAfter,
    scaleMeasurements,
  }));
});
