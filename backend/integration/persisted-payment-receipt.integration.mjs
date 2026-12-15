import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const freePort = async () => {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
};

let replica;
let api;
let dataDir;
try {
  dataDir = await mkdtemp(path.join(tmpdir(), "erp-payment-receipt-"));
  replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, ip: "127.0.0.1", name: "erpPaymentReceipt" },
    instanceOpts: [{ dbPath: dataDir }],
  });
  const uri = replica.getUri("erp_payment_receipt");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;
  const scope = { distributorId: "P-R-DIST", firmId: "P-R-FIRM" };
  const password = "SyntheticPaymentReceipt9!";

  await db.collection("Mas_Register").insertOne({
    ...scope, userName: "payment-receipt-fixture",
    password: await hashPassword(password), firmCode: "PR", firmName: "Synthetic PR Firm",
    role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0,
  });
  await db.collection("Mas_OtherAccount").insertMany([
    { ...scope, accountCode: "SUP-1", accountName: "Synthetic Supplier", accountGroup: "SUNDRY CREDITORS", isActive: true },
    { ...scope, accountCode: "CASH", accountName: "Synthetic Cash", accountGroup: "CASH IN HAND", isActive: true },
    { ...scope, accountCode: "BANK", accountName: "Synthetic Bank", accountGroup: "BANK ACCOUNTS", isActive: true },
  ]);
  await db.collection("Mas_Account").insertOne({
    ...scope, accountCode: "CUS-1", accountName: "Synthetic Customer", isActive: true,
  });
  await db.collection("T_Sal_Header").insertOne({
    ...scope, BillSeries: "PR", BillNo: 1, BillDate: "2026-12-01",
    PartyCode: "CUS-1", PartyName: "Synthetic Customer", NetAmount: 1000,
    BillAmount: 1000, receiptAllocated: 0, isActive: true, IsBillCancelled: false,
  });
  await db.collection("Sys_DocumentCounter").insertMany([
    { ...scope, documentType: "PAYMENT", value: 0 },
    { ...scope, documentType: "RECEIPT", value: 0 },
  ]);

  const port = await freePort();
  api = spawn(process.execPath, ["server.js"], {
    cwd: "D:\\ERP-Viraj-Mohite\\backend",
    env: {
      ...process.env, MONGODB_URI: uri, DISPOSABLE_MONGODB_URI: uri,
      JWT_SECRET: "synthetic-payment-receipt-secret-at-least-32",
      CORS_ORIGINS: "http://127.0.0.1", PORT: String(port),
      BCRYPT_ONLY: "true", NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let logs = "";
  api.stdout.on("data", chunk => { logs = (logs + chunk).slice(-6000); });
  api.stderr.on("data", chunk => { logs = (logs + chunk).slice(-6000); });
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 120 && api.exitCode === null; attempt++) {
    if (await fetch(`${base}/health/live`).then(r => r.ok).catch(() => false)) break;
    await sleep(250);
  }
  assert.equal(api.exitCode, null, logs);

  const login = await fetch(`${base}/api/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "payment-receipt-fixture", password, firmId: "P-R-FIRM" }),
  });
  assert.equal(login.status, 200, logs);
  const token = (await login.json()).token;
  const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };

  const paymentKey = "payment-replay-1";
  const payment = {
    vDate: "2026-12-07", drAmt: 500, crAmt: 500, amount: 500,
    partyCode: "SUP-1", partyName: "Synthetic Supplier", bankCash: "BANK",
    reference: "PR-PAYMENT", items: [],
  };
  const paymentHeaders = { ...headers, "Idempotency-Key": paymentKey };
  const first = await fetch(`${base}/api/transaction/payment`, { method: "POST", headers: paymentHeaders, body: JSON.stringify(payment) });
  assert.equal(first.status, 201, await first.text());
  const replay = await fetch(`${base}/api/transaction/payment`, { method: "POST", headers: paymentHeaders, body: JSON.stringify(payment) });
  assert.equal(replay.status, 200);
  const changed = await fetch(`${base}/api/transaction/payment`, { method: "POST", headers: paymentHeaders, body: JSON.stringify({ ...payment, amount: 501, drAmt: 501, crAmt: 501 }) });
  assert.equal(changed.status, 409);
  assert.equal(await db.collection("T_Payment").countDocuments({ ...scope, idempotencyKey: paymentKey }), 1);
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, sourceType: "PAYMENT" }), 1);

  const receiptKey = "receipt-replay-1";
  const receipt = {
    receiptDate: "2026-12-07", partyId: "CUS-1", partyName: "Synthetic Customer",
    bankCash: "BANK", receiptMode: "Cheque", chequeNo: "CHK-1", chequeDate: "2026-12-07",
    receiptAmount: 300, receiptBills: [{ trnSeries: "PR", trnNo: "1", nowAdjust: 300, discAmt: 0, remark: "" }],
  };
  const receiptHeaders = { ...headers, "Idempotency-Key": receiptKey };
  const receiptFirst = await fetch(`${base}/api/transaction/receipt`, { method: "POST", headers: receiptHeaders, body: JSON.stringify(receipt) });
  assert.equal(receiptFirst.status, 201, await receiptFirst.text());
  const receiptReplay = await fetch(`${base}/api/transaction/receipt`, { method: "POST", headers: receiptHeaders, body: JSON.stringify(receipt) });
  assert.equal(receiptReplay.status, 200);
  const receiptChanged = await fetch(`${base}/api/transaction/receipt`, { method: "POST", headers: receiptHeaders, body: JSON.stringify({ ...receipt, receiptAmount: 301 }) });
  assert.equal(receiptChanged.status, 409);
  assert.equal(await db.collection("T_Receipt").countDocuments({ ...scope, idempotencyKey: receiptKey }), 1);
  assert.equal(await db.collection("T_Sal_Header").countDocuments({ ...scope, receiptAllocated: 300 }), 1);
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, sourceType: "RECEIPT" }), 1);

  console.log(JSON.stringify({
    paymentInitial: 201, paymentReplay: replay.status, paymentChanged: changed.status,
    paymentCount: 1, paymentJournalCount: 1,
    receiptInitial: 201, receiptReplay: receiptReplay.status, receiptChanged: receiptChanged.status,
    receiptCount: 1, receiptAllocation: 300, receiptJournalCount: 1,
  }));
} finally {
  await mongoose.disconnect().catch(() => {});
  if (api && api.exitCode === null) api.kill("SIGTERM");
  if (replica) await replica.stop({ doCleanup: true, force: true });
  if (dataDir) await rm(dataDir, { recursive: true, force: true }).catch(() => {});
}
