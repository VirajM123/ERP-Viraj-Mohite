import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import createTransactionRouter from "../transaction.js";

let replica;
let dataDir;
let server;
try {
  dataDir = await mkdtemp(path.join(tmpdir(), "erp-voucher-journal-"));
  replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, ip: "127.0.0.1", name: "erpVoucherJournal" },
    instanceOpts: [{ dbPath: dataDir }],
  });
  await mongoose.connect(replica.getUri("erp_voucher_journal"), { serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;
  const scope = { distributorId: "VOUCHER-D", firmId: "VOUCHER-F" };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { ...scope, id: "voucher-fixture", userId: "voucher-fixture", role: "DISTRIBUTOR_ADMIN" };
    next();
  });
  app.use(createTransactionRouter({ authorizeRequest: () => (_req, _res, next) => next() }));
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  await db.collection("Mas_OtherAccount").insertMany([
    { ...scope, accountCode: "CASH", accountName: "Cash", accountGroup: "CASH IN HAND", isActive: true },
    { ...scope, accountCode: "BANK", accountName: "Bank", accountGroup: "BANK ACCOUNTS", isActive: true },
  ]);
  await db.collection("Mas_Account").insertOne({ ...scope, accountCode: "CUS-1", accountName: "Customer", isActive: true });
  await db.collection("Sys_DocumentCounter").insertMany([
    { ...scope, documentType: "CONTRA", value: 0 },
    { ...scope, documentType: "COLLECTION_VOUCHER", value: 0 },
  ]);

  // As the Contra screen does: a new entry has its own request key and an edit the version it opened.
  let sequence = 0;
  const request = async (method, route, body) => {
    const id = method === "PUT" && route.match(/^\/contra\/([a-f\d]{24})$/)?.[1];
    const opened = id && await db.collection("T_Contra").findOne({ _id: new mongoose.Types.ObjectId(id) });
    return fetch(base + route, {
      method, headers: { "content-type": "application/json", "Idempotency-Key": `voucher-journal-${++sequence}-000000` },
      body: JSON.stringify(opened ? { ...body, expectedUpdatedAt: opened.updatedAt } : body),
    });
  };

  const contraSave = await request("POST", "/contra", {
    transactionDate: "2026-12-07", transactionType: "CASH WITHDRAWAL", amount: 1250,
    narration: "Opening transfer", debitAccountCode: "CASH", creditAccountCode: "BANK",
  });
  const contraSaveBody = await contraSave.text();
  assert.equal(contraSave.status, 201, contraSaveBody);
  const contra = (JSON.parse(contraSaveBody)).data;
  assert.equal(contra.tranVNo, 1);
  assert.equal(await db.collection("T_Contra").countDocuments({ ...scope, _id: new mongoose.Types.ObjectId(contra._id) }), 1);
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, sourceType: "CONTRA", sourceId: String(contra._id), status: "POSTED" }), 1);

  const contraEdit = await request("PUT", `/contra/${contra._id}`, {
    transactionDate: "2026-12-07", transactionType: "CASH WITHDRAWAL", amount: 1500,
    narration: "Corrected transfer", debitAccountCode: "CASH", creditAccountCode: "BANK",
  });
  assert.equal(contraEdit.status, 200, await contraEdit.text());
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, sourceType: "CONTRA", sourceId: String(contra._id), status: "POSTED" }), 2);
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, sourceType: "CONTRA", sourceId: String(contra._id), status: "REVERSED" }), 1);

  const contraCross = await request("PUT", `/contra/${contra._id}`, {
    distributorId: "OTHER-D", firmId: "OTHER-F", transactionDate: "2026-12-07",
    transactionType: "CASH WITHDRAWAL", amount: 2000,
    debitAccountCode: "CASH", creditAccountCode: "BANK",
  });
  assert.equal(contraCross.status, 403);
  assert.equal((await db.collection("T_Contra").findOne({ ...scope, _id: new mongoose.Types.ObjectId(contra._id) })).amount, 1500);

  const contraRollback = await request("POST", "/contra", {
    transactionDate: "2026-12-08", transactionType: "BANK TRANSFER", amount: 999,
    narration: "Rollback fixture", debitAccountCode: "", creditAccountCode: "BANK",
  });
  assert.equal(contraRollback.status, 400);
  assert.equal(await db.collection("T_Contra").countDocuments({ ...scope, tranVNo: 2 }), 0);
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, documentNo: "2", status: "POSTED" }), 0);

  await db.collection("T_Sal_Header").insertOne({ ...scope, BillSeries: "S", BillNo: 10, BillDate: "2026-12-01", PartyCode: "CUS-1", PartyName: "Customer", NetAmount: 1000, receiptAllocated: 0, isActive: true, IsBillCancelled: false });
  const collectionSave = await request("POST", "/collection-voucher", {
    collectionDate: "2026-12-07", collectionType: "Bill wise", narration: "Customer collection",
    totalCollectionAmount: 800, totalCashCollection: 300, totalChequeCollection: 500, totalBills: 1,
    partyAccountCode: "CUS-1", cashAccountCode: "CASH", bankAccountCode: "BANK",
    bills: [{ billSeries: "S", billNo: "10", partyCode: "CUS-1", collectionAmount: 800 }],
  });
  const collectionSaveBody = await collectionSave.text();
  assert.equal(collectionSave.status, 201, collectionSaveBody);
  const collection = (JSON.parse(collectionSaveBody)).data;
  assert.equal(collection.colVNo, 1);
  assert.equal(await db.collection("T_CollectionVoucher").countDocuments({ ...scope, _id: new mongoose.Types.ObjectId(collection._id) }), 1);
  // The bills' receipts post the money; the voucher itself never does.
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, sourceType: "COLLECTION_VOUCHER" }), 0);

  const collectionEdit = await request("PUT", `/collection-voucher/${collection._id}`, {
    collectionDate: "2026-12-07", collectionType: "Bill wise", narration: "Corrected collection",
    totalCollectionAmount: 900, totalCashCollection: 400, totalChequeCollection: 500, totalBills: 1,
    partyAccountCode: "CUS-1", cashAccountCode: "CASH", bankAccountCode: "BANK",
    bills: [{ billSeries: "S", billNo: "10", partyCode: "CUS-1", collectionAmount: 900 }],
  });
  assert.equal(collectionEdit.status, 200, await collectionEdit.text());
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, sourceType: "COLLECTION_VOUCHER" }), 0);

  const collectionCross = await request("PUT", `/collection-voucher/${collection._id}`, {
    distributorId: "OTHER-D", firmId: "OTHER-F", collectionDate: "2026-12-07",
    totalCollectionAmount: 1000, totalCashCollection: 1000, totalChequeCollection: 0,
    partyAccountCode: "CUS-1", bills: [],
  });
  assert.equal(collectionCross.status, 403);
  assert.equal((await db.collection("T_CollectionVoucher").findOne({ ...scope, _id: new mongoose.Types.ObjectId(collection._id) })).totalCollectionAmount, 900);

  const collectionRollback = await request("POST", "/collection-voucher", {
    collectionDate: "2026-12-08", totalCollectionAmount: 777,
    totalCashCollection: 777, totalChequeCollection: 0, partyAccountCode: "",
  });
  assert.equal(collectionRollback.status, 400);
  assert.equal(await db.collection("T_CollectionVoucher").countDocuments({ ...scope, colVNo: 2 }), 0);
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, documentNo: "2", status: "POSTED" }), 0);

  const contraDelete = await request("DELETE", `/contra/${contra._id}`);
  assert.equal(contraDelete.status, 200);
  const contraRepeatedDelete = await request("DELETE", `/contra/${contra._id}`);
  assert.equal(contraRepeatedDelete.status, 404);
  assert.equal((await db.collection("T_Contra").findOne({ ...scope, _id: new mongoose.Types.ObjectId(contra._id) })).status, "REVERSED");

  const collectionDelete = await request("DELETE", `/collection-voucher/${collection._id}`);
  assert.equal(collectionDelete.status, 200);
  const collectionRepeatedDelete = await request("DELETE", `/collection-voucher/${collection._id}`);
  assert.equal(collectionRepeatedDelete.status, 404);
  assert.equal((await db.collection("T_CollectionVoucher").findOne({ ...scope, _id: new mongoose.Types.ObjectId(collection._id) })).status, "REVERSED");

  console.log(JSON.stringify({
    contraSave: 201, contraEdit: 200, contraJournal: 1, contraCross: 403, contraRollback: 400,
    collectionSave: 201, collectionEdit: 200, collectionJournal: 0, collectionCross: 403, collectionRollback: 400,
  }));
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect().catch(() => {});
  if (replica) await replica.stop({ doCleanup: true, force: true });
  if (dataDir) await rm(dataDir, { recursive: true, force: true }).catch(() => {});
}
