import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import mongoose from "mongoose";
import { EJSON } from "bson";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const requiredCollections = [
  "Mas_Register",
  "Mas_Product",
  "Mas_Stock",
  "T_Sal_Header",
  "T_Pur_Header",
  "Inv_StockMovement",
  "Acc_Journal",
  "T_Load_Header",
  "T_SettleLoad",
  "T_Receipt",
  "T_Payment",
  "T_Cheque",
];

const loopbackUri = (uri) => {
  const parsed = new URL(uri);
  return ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
};

const outputDir = path.resolve(process.argv[2] || "D:\\ERP-BATCH5-RESULTS\\disposable-recovery");
await mkdir(outputDir, { recursive: true });

const sourceDbName = "erp_batch5_source_" + Date.now();
const targetDbName = "erp_batch5_restore_" + Date.now();
const replica = await MongoMemoryReplSet.create({
  replSet: { count: 1, name: "erpBatch5Recovery", ip: "127.0.0.1" },
});

let backupBytes = 0;
let restoreBytes = 0;
let backupMs = 0;
let restoreMs = 0;
let verificationMs = 0;

try {
  const uri = replica.getUri();
  if (!loopbackUri(uri)) throw new Error("Disposable recovery requires a loopback replica set");

  await mongoose.connect(uri, { dbName: sourceDbName });
  const source = mongoose.connection.db;
  const scope = { distributorId: "B5-D", firmId: "B5-F" };

  await source.collection("Mas_Product").insertMany([
    { ...scope, productCode: "B5-P1", productName: "Synthetic Product", basicUnit: "PCS", isActive: true },
  ]);
  await source.collection("Mas_Stock").insertMany([
    { ...scope, ProdCode: "B5-P1", GDCode: "B5-G", Batch: "B5-B1", MRP: 100, Qty: 75, BoxPack: 1, InBoxPack: 1 },
  ]);
  await source.collection("T_Sal_Header").insertOne({
    ...scope, BillSeries: "B5S", BillNo: 1, BillDate: "2026-12-08", PartyCode: "B5-C", NetAmount: 100,
  });
  await source.collection("T_Pur_Header").insertOne({
    ...scope, vouSer: "B5P", vouNo: 1, vouDate: "2026-12-08", SupCode: "B5-S", NetAmount: 80,
  });
  await source.collection("Inv_StockMovement").insertMany([
    { ...scope, sourceType: "SALES", sourceId: "B5-SALE", quantityOut: 25 },
    { ...scope, sourceType: "PURCHASE", sourceId: "B5-PURCHASE", quantityIn: 100 },
  ]);
  await source.collection("Acc_Journal").insertOne({
    ...scope, sourceType: "SALES", sourceId: "B5-SALE", lines: [
      { accountCode: "SALES", debit: 100, credit: 0 },
      { accountCode: "CUSTOMER", debit: 0, credit: 100 },
    ],
  });
  await source.collection("T_Load_Header").insertOne({
    ...scope, LoadSeries: "B5L", LoadNo: 1, TotalBills: 1, Bills: [{ BillSeries: "B5S", BillNo: 1 }],
  });
  await source.collection("T_SettleLoad").insertOne({
    ...scope, loadSeries: "B5L", loadNo: "1", status: "SETTLED", totalBills: 1,
  });
  await source.collection("T_Receipt").insertOne({
    ...scope, rno: 1, receiptSeries: "B5R", receiptAmount: 100, status: "POSTED",
  });
  await source.collection("T_Payment").insertOne({
    ...scope, trnVNo: 1, amount: 80, status: "POSTED",
  });
  await source.collection("T_Cheque").insertOne({
    ...scope, chequeNo: "B5-CH1", amount: 100, status: "HELD",
  });
  await source.collection("Mas_Register").insertOne({
    ...scope, userName: "batch5-recovery-user", isActive: true,
  });
  await source.collection("Mas_Product").createIndex(
    { distributorId: 1, firmId: 1, productCode: 1 },
    { unique: true, name: "batch5_product_tenant_code" },
  );
  await source.collection("Mas_Stock").createIndex(
    { distributorId: 1, firmId: 1, ProdCode: 1, GDCode: 1, Batch: 1, MRP: 1 },
    { unique: true, name: "batch5_stock_tenant_identity" },
  );
  await source.collection("T_Sal_Header").createIndex(
    { distributorId: 1, firmId: 1, BillSeries: 1, BillNo: 1 },
    { unique: true, name: "batch5_sales_tenant_invoice" },
  );
  await source.collection("Acc_Journal").createIndex(
    { distributorId: 1, firmId: 1, sourceId: 1, sourceType: 1 },
    { name: "batch5_journal_source" },
  );

  const backupStarted = performance.now();
  const collections = await source.listCollections({}, { nameOnly: true }).toArray();
  const manifest = {
    format: "ERP-disposable-logical-backup-v1",
    sourceDbName,
    createdAt: new Date().toISOString(),
    collections: [],
  };
  for (const collectionInfo of collections) {
    const name = collectionInfo.name;
    const collection = source.collection(name);
    const documents = await collection.find({}).toArray();
    const indexes = await collection.indexes();
    manifest.collections.push({
      name,
      documentCount: documents.length,
      indexes,
      documents: EJSON.stringify(documents, { relaxed: false }),
    });
  }
  const missing = requiredCollections.filter((name) => !manifest.collections.some((entry) => entry.name === name));
  if (missing.length) throw new Error(`Required backup collections missing: ${missing.join(", ")}`);
  manifest.sha256 = createHash("sha256").update(JSON.stringify({
    sourceDbName: manifest.sourceDbName,
    collections: manifest.collections.map((entry) => ({ name: entry.name, documentCount: entry.documentCount, documents: entry.documents })),
  })).digest("hex");

  const backupPath = path.join(outputDir, "disposable-backup.json");
  await writeFile(backupPath, EJSON.stringify(manifest, { relaxed: false }), "utf8");
  backupBytes = (await readFile(backupPath)).length;
  backupMs = performance.now() - backupStarted;

  const backupContent = EJSON.parse(await readFile(backupPath, "utf8"));
  const calculated = createHash("sha256").update(JSON.stringify({
    sourceDbName: backupContent.sourceDbName,
    collections: backupContent.collections.map((entry) => ({ name: entry.name, documentCount: entry.documentCount, documents: entry.documents })),
  })).digest("hex");
  if (calculated !== backupContent.sha256) throw new Error("Backup SHA-256 integrity validation failed");

  await mongoose.disconnect();
  await mongoose.connect(uri, { dbName: targetDbName });
  const target = mongoose.connection.db;
  const restoreStarted = performance.now();
  for (const entry of backupContent.collections) {
    if (!/^[A-Za-z0-9_]+$/.test(entry.name)) throw new Error(`Unsafe collection name: ${entry.name}`);
    const documents = EJSON.parse(entry.documents);
    if (documents.length) await target.collection(entry.name).insertMany(documents);
    for (const index of entry.indexes) {
      if (index.name === "_id_") continue;
      await target.collection(entry.name).createIndex(index.key, {
        name: index.name,
        unique: Boolean(index.unique),
        sparse: Boolean(index.sparse),
        ...(index.partialFilterExpression ? { partialFilterExpression: index.partialFilterExpression } : {}),
      });
    }
  }
  restoreMs = performance.now() - restoreStarted;

  const verificationStarted = performance.now();
  const reconciliation = {};
  for (const entry of backupContent.collections) {
    reconciliation[entry.name] = {
      source: entry.documentCount,
      restored: await target.collection(entry.name).countDocuments({}),
      indexes: (await target.collection(entry.name).indexes()).length,
    };
  }
  const mismatches = Object.entries(reconciliation).filter(([, counts]) => counts.source !== counts.restored);
  if (mismatches.length) throw new Error(`Document reconciliation mismatch: ${mismatches.map(([name]) => name).join(", ")}`);
  verificationMs = performance.now() - verificationStarted;

  const sourceStock = await target.collection("Mas_Stock").findOne({ ...scope, ProdCode: "B5-P1" });
  const sourceSale = await target.collection("T_Sal_Header").findOne({ ...scope, BillSeries: "B5S", BillNo: 1 });
  const sourceJournal = await target.collection("Acc_Journal").findOne({ ...scope, sourceType: "SALES" });
  if (!sourceStock || Number(sourceStock.Qty) !== 75) throw new Error("Stock reconciliation failed");
  if (!sourceSale || Number(sourceSale.NetAmount) !== 100) throw new Error("Sales reconciliation failed");
  if (!sourceJournal || sourceJournal.lines.length !== 2) throw new Error("Accounting reconciliation failed");

  const corrupted = backupContent;
  corrupted.collections[0].documents = "[]";
  const corruptedPath = path.join(outputDir, "corrupted-backup.json");
  await writeFile(corruptedPath, EJSON.stringify(corrupted, { relaxed: false }), "utf8");
  let corruptedRejected = false;
  try {
    const corruptedContent = EJSON.parse(await readFile(corruptedPath, "utf8"));
    const corruptedCalculated = createHash("sha256").update(JSON.stringify({
      sourceDbName: corruptedContent.sourceDbName,
      collections: corruptedContent.collections.map((entry) => ({ name: entry.name, documentCount: entry.documentCount, documents: entry.documents })),
    })).digest("hex");
    if (corruptedCalculated !== corruptedContent.sha256) corruptedRejected = true;
  } catch {
    corruptedRejected = true;
  }
  if (!corruptedRejected) throw new Error("Corrupted backup was not rejected");

  const result = {
    status: "PASS",
    sourceDbName,
    targetDbName,
    loopback: true,
    backupPath,
    backupBytes,
    backupMs: Math.round(backupMs),
    restoreMs: Math.round(restoreMs),
    verificationMs: Math.round(verificationMs),
    requiredCollectionsMissing: [],
    reconciliation,
    corruptedBackupRejected: corruptedRejected,
  };
  await writeFile(path.join(outputDir, "disposable-recovery-result.json"), JSON.stringify(result, null, 2), "utf8");
  console.log(JSON.stringify(result));
} finally {
  await mongoose.disconnect().catch(() => {});
  await replica.stop({ doCleanup: true, force: true });
}
