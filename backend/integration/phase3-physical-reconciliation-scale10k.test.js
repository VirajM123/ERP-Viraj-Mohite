import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import mongoose from "mongoose";
import crypto from "node:crypto";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function reservePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}
async function waitFor(fn, label, timeoutMs = 180000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { if (await fn()) return; } catch {}
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test("10,000-line reconciliation actual HTTP posting", { timeout: 900000 }, async t => {
  const root = path.resolve(import.meta.dirname, "../..");
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "phase3Scale5k", storageEngine: "wiredTiger" },
  });
  const mongoUri = replica.getUri("phase3_scale_5k");
  const port = await reservePort();
  const api = `http://127.0.0.1:${port}`;
  const scope = { distributorId: "PSR-5K-DIST", firmId: "PSR-5K-FIRM" };
  let server;
  let db;

  t.after(async () => {
    if (server?.pid && server.exitCode === null) {
      await new Promise(resolve => { server.once("exit", resolve); server.kill(); });
    }
    if (mongoose.connection.readyState) await mongoose.disconnect();
    await replica.stop();
  });

  await mongoose.connect(mongoUri);
  db = mongoose.connection.db;
  await db.collection("Mas_Register").insertOne({
    ...scope, userName: "scale5k-admin", password: await hashPassword("Scale5kAdmin1!"),
    firmCode: scope.firmId, firmName: "Scale 5k Firm", role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0,
  });
  await db.collection("Mas_Company").insertOne({
    ...scope, companyCode: "C1", code: "C1", companyName: "Scale Company", name: "Scale Company", isActive: true,
  });
  await db.collection("Mas_Godown").insertOne({
    ...scope, godownCode: "G1", gdCode: "G1", godownName: "Scale Godown", name: "Scale Godown", isActive: true,
  });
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
  const scale = 10000;
  await db.collection("Mas_Product").insertMany(Array.from({ length: scale }, (_, index) => ({
    ...scope, productCode: ``, ProdCode: `S5-${index + 1}`,
    productName: `Scale Product ${index + 1}`, ProdName: `Scale Product ${index + 1}`,
    companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1,
    mrp: 100 + (index % 100), MRP: 100 + (index % 100), purchaseRate: 50, isActive: true,
  })), { ordered: true });
  await db.collection("Mas_Stock").insertMany(Array.from({ length: scale }, (_, index) => ({
    ...scope, GDCode: "G1", ProdCode: `S5-${index + 1}`, Batch: `B-S5-${index + 1}`,
    MRP: 100 + (index % 100), Qty: 100, PRate: 50, SRate: 80, BoxPack: 1, InBoxPack: 1, IsLocked: "N",
  })), { ordered: true });
  await mongoose.disconnect();

  server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(root, "backend"),
    env: {
      ...process.env, MONGODB_URI: mongoUri, JWT_SECRET: "scale5k-secret-at-least-32-characters",
      PORT: String(port), BCRYPT_ONLY: "true", NODE_ENV: "test",
      REQUEST_TIMEOUT_MS: "300000", RESPONSE_TIMEOUT_MS: "300000",
      RECONCILIATION_ACCOUNTING_POSTING_ENABLED: "true",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let logs = "";
  server.stdout.on("data", chunk => { logs = (logs + chunk).slice(-20000); });
  server.stderr.on("data", chunk => { logs = (logs + chunk).slice(-20000); });
  await waitFor(async () => { try { return (await fetch(`${api}/health/ready`)).ok; } catch { return false; } }, "API", 180000);
  await mongoose.connect(mongoUri);
  db = mongoose.connection.db;

  const login = await fetch(`${api}/api/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "scale5k-admin", password: "Scale5kAdmin1!", firmId: scope.firmId }),
  });
  assert.equal(login.status, 200);
  const token = (await login.json()).token;
  const request = async (route, method = "GET", body) => {
    const response = await fetch(`${api}${route}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(300000),
    });
    return { status: response.status, body: await response.json(), latencyMs: 0 };
  };

  const stagingStarted = Date.now();
  const session = await request("/api/stock/reconciliation/upload/session", "POST", {
    companyCode: "C1", godownCode: "G1", reconciliationDate: "2026-12-25",
    countedBy: "Scale 10k", narration: "Actual 10000-line posting", totalLines: scale,
  });
  assert.equal(session.status, 201, JSON.stringify(session.body));
  const lines = Array.from({ length: scale }, (_, index) => ({
    lineId: `scale-5k-${index}`,
    productCode: `S5-${index + 1}`,
    batch: `B-S5-${index + 1}`,
    mrp: 100 + (index % 100),
    physicalQuantity: index < scale / 2 ? 101 : 99,
    reason: "Actual 10000-line test",
  }));
  for (let chunkIndex = 0; chunkIndex < session.body.chunkCount; chunkIndex += 1) {
    const chunk = lines.slice(chunkIndex * session.body.chunkSize, (chunkIndex + 1) * session.body.chunkSize);
    const checksum = crypto.createHash("sha256").update(JSON.stringify(chunk)).digest("hex");
    const chunkResponse = await request(
      `/api/stock/reconciliation/upload/${encodeURIComponent(session.body.sessionId)}/chunk/${chunkIndex}`,
      "PUT",
      { checksum, lines: chunk },
    );
    assert.equal(chunkResponse.status, 200, JSON.stringify(chunkResponse.body));
  }
  const finalizeStarted = Date.now();
  const finalized = await request(`/api/stock/reconciliation/upload/${encodeURIComponent(session.body.sessionId)}/finalize`, "POST", {});
  assert.ok([200, 201].includes(finalized.status), JSON.stringify(finalized.body));
  const draftElapsedMs = Date.now() - finalizeStarted;
  const record = finalized.body.record;
  assert.equal(record.Lines.length, scale);

  const generateStarted = Date.now();
  const generated = await request(`/api/stock/reconciliation/${record._id}/generate`, "POST", { reason: "Actual 10000-line test" });
  assert.equal(generated.status, 200, JSON.stringify(generated.body));
  assert.equal(generated.body.count, scale);
  const generateElapsedMs = Date.now() - generateStarted;

  const postStarted = Date.now();
  const concurrentPosts = await Promise.all([
    request(`/api/stock/reconciliation/${record._id}/post`, "POST"),
    request(`/api/stock/reconciliation/${record._id}/post`, "POST"),
  ]);
  assert.deepEqual(concurrentPosts.map(result => result.status).sort(), [200, 200], JSON.stringify(concurrentPosts));
  const postElapsedMs = Date.now() - postStarted;

  const vouchers = await db.collection("T_StockAdjustmentVoucher").find({ ...scope, SourceReconciliationId: String(record._id) }).toArray();
  assert.equal(vouchers.length, 2);
  assert.equal(vouchers.find(voucher => voucher.AdjustmentType === "IN").Lines.length, scale / 2);
  assert.equal(vouchers.find(voucher => voucher.AdjustmentType === "OUT").Lines.length, scale / 2);
  assert.equal(await db.collection("T_Stock_Adjustment").countDocuments({ ...scope, SourceReconciliationId: String(record._id), Status: "COMPLETED" }), scale);
  assert.equal(await db.collection("Inv_StockMovement").countDocuments({ ...scope, sourceType: "STOCK_ADJUSTMENT" }), scale);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "S5-1" })).Qty, 101);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "S5-10000" })).Qty, 99);

  const replay = await request(`/api/stock/reconciliation/${record._id}/post`, "POST");
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replayed, true);
  assert.equal(await db.collection("Inv_StockMovement").countDocuments({ ...scope, sourceType: "STOCK_ADJUSTMENT" }), scale);

  const reversed = await request(`/api/stock/reconciliation/${record._id}/cancel`, "POST", { reason: "Scale 10000 reversal" });
  assert.equal(reversed.status, 200, JSON.stringify(reversed.body));
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "S5-1" })).Qty, 100);
  assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "S5-10000" })).Qty, 100);

  console.log(JSON.stringify({
    scale,
    stagingElapsedMs: finalizeStarted - stagingStarted,
    draftElapsedMs,
    generateElapsedMs,
    postElapsedMs,
    totalElapsedMs: Date.now() - stagingStarted,
    vouchers: 2,
    adjustmentLines: scale,
    movements: scale,
    replaySafe: true,
  }, null, 2));
});
