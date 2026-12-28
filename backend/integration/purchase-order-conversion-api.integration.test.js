import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import fs from "node:fs";
import os from "node:os";
import { hashPassword } from "../auth.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function reservePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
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

test("authenticated Purchase Order conversions post real Purchase stock and accounting", { timeout: 300000 }, async (t) => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const backend = path.join(root, "backend");
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "purchaseOrderActualSave", storageEngine: "wiredTiger" },
    instanceOpts: [{ args: ["--setParameter", "maxTransactionLockRequestTimeoutMillis=1000"] }],
  });
  const port = await reservePort();
  const api = `http://127.0.0.1:${port}`;
  const scope = { distributorId: "PO-ACTUAL-DIST", firmId: "PO-ACTUAL-FIRM" };
  const username = "po-actual-admin";
  const password = "SyntheticPurchase1!";
  const jwtSecret = "synthetic-purchase-order-test-secret-32chars";
  let server;
  let serverLogs = "";
  let mongoConnected = false;

  t.after(async () => {
    if (server?.pid && server.exitCode === null) {
      await new Promise((resolve) => {
        server.once("exit", resolve);
        server.kill();
      });
    }
    if (mongoConnected && mongoose.connection.readyState) await mongoose.disconnect();
    await replica.stop();
  });

  await mongoose.connect(replica.getUri());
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
  await db.collection("Mas_Register").insertOne({
    ...scope,
    userName: username,
    password: await hashPassword(password),
    firmCode: "PO-ACTUAL",
    firmName: "PO Actual Synthetic Firm",
    role: "DISTRIBUTOR_ADMIN",
    isActive: true,
  });
  const { insertedId: supplierId } = await db.collection("Mas_OtherAccount").insertOne({
    ...scope,
    accountCode: "SUP-1",
    accountName: "Synthetic Supplier",
    accountGroup: "SUNDRY CREDITORS",
    openingBal: 0,
    isActive: true,
  });
  await db.collection("Mas_Company").insertOne({
    ...scope, companyCode: "C1", code: "C1",
    companyName: "Synthetic Company", name: "Synthetic Company", isActive: true,
  });
  await db.collection("Mas_Godown").insertOne({
    ...scope, godownCode: "G1", gdCode: "G1", code: "G1",
    godownName: "Synthetic Godown", name: "Synthetic Godown", isActive: true,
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
  await db.collection("Mas_Product").insertMany([
    {
      ...scope, productCode: "P-ZERO", ProdCode: "P-ZERO", productName: "Synthetic Zero-Rated Product",
      ProdName: "Synthetic Zero-Rated Product", companyCode: "C1", companyId: "C1",
      companyName: "Synthetic Company", basicUnit: "PCS", defaultUnit: "PCS", DefaultUnit: "PCS",
      boxPack: 10, BoxPack: 10, inboxPack: 1, InBoxPack: 1, gst: 0, hsn: "0001",
      salesRate: 10, purchaseRate: 8.25, mrp: 10, MRP: 10, isActive: true, active: true,
    },
    {
      ...scope, productCode: "P-LOW", ProdCode: "P-LOW", productName: "Synthetic 5 Percent Product",
      ProdName: "Synthetic 5 Percent Product", companyCode: "C1", companyId: "C1",
      companyName: "Synthetic Company", basicUnit: "PCS", defaultUnit: "PCS", DefaultUnit: "PCS",
      boxPack: 12, BoxPack: 12, inboxPack: 1, InBoxPack: 1, gst: 5, hsn: "0002",
      salesRate: 20, purchaseRate: 12.345678, mrp: 20, MRP: 20, isActive: true, active: true,
    },
  ]);
  const { insertedId: stockId } = await db.collection("Mas_Stock").insertOne({
    ...scope,
    GDCode: "G1",
    ProdCode: "P-1",
    Batch: "BATCH-1",
    MRP: 900,
    PRate: 28.0334444,
    SRate: 30,
    Qty: 100,
    BoxPack: 30,
    InBoxPack: 1,
    IsLocked: "N",
  });
  await db.collection("Mas_Stock").insertMany([
    { ...scope, GDCode: "G1", ProdCode: "P-ZERO", Batch: "ZERO-BATCH", MRP: 10, PRate: 8.25, SRate: 10, Qty: 100, BoxPack: 10, InBoxPack: 1, IsLocked: "N" },
    { ...scope, GDCode: "G1", ProdCode: "P-LOW", Batch: "LOW-BATCH", MRP: 20, PRate: 12.345678, SRate: 20, Qty: 100, BoxPack: 12, InBoxPack: 1, IsLocked: "N" },
  ]);
  const foreignLinkedPurchaseId = new mongoose.Types.ObjectId();
  await db.collection("T_Pur_Header").insertOne({
    _id: foreignLinkedPurchaseId,
    distributorId: "PO-FOREIGN-DIST",
    firmId: "PO-FOREIGN-FIRM",
    poId: "foreign-po-reference",
    vouSer: "PUR",
    vouNo: 777,
    isActive: true,
    items: [],
  });
  await mongoose.disconnect();
  mongoConnected = false;

  server = spawn(process.execPath, ["server.js"], {
    cwd: backend,
    env: {
      ...process.env,
      MONGODB_URI: replica.getUri(),
      JWT_SECRET: jwtSecret,
      PORT: String(port),
      BCRYPT_ONLY: "true",
      PURCHASE_ORDER_CONVERSION_ENABLED: "true",
      GRN_ENABLED: "true",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  server.stdout.on("data", (chunk) => { serverLogs = (serverLogs + chunk).slice(-12000); });
  server.stderr.on("data", (chunk) => { serverLogs = (serverLogs + chunk).slice(-12000); });
  server.on("error", (error) => { serverLogs = `${serverLogs}\n${error.stack || error.message}`.slice(-12000); });

  try {
    await waitFor(async () => (await fetch(`${api}/health/ready`)).ok, "isolated ERP API");
  } catch (error) {
    throw new Error(`${error.message}; apiExit=${server.exitCode}; apiLogs=${serverLogs}`);
  }

  const loginResponse = await fetch(`${api}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userName: username, password, firmId: scope.firmId }),
  });
  const login = await loginResponse.json();
  assert.equal(loginResponse.status, 200, JSON.stringify(login));
  assert.ok(login.token, "Real login must issue an access token.");

  const request = async (url, method = "GET", body, extraHeaders = {}) => {
    const response = await fetch(`${api}${url}`, {
      method,
      headers: {
        Authorization: `Bearer ${login.token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...extraHeaders,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const foreignMutationBody = {
    ...scope,
    poId: "foreign-po-reference",
  };
  const foreignEdit = await request(`/api/purchase/${foreignLinkedPurchaseId}`, "PUT", foreignMutationBody);
  assert.equal(foreignEdit.status, 404);
  const foreignCancellation = await request(`/api/purchase/${foreignLinkedPurchaseId}`, "DELETE", foreignMutationBody);
  assert.equal(foreignCancellation.status, 404);
  const forgedForeignTenant = await request(`/api/purchase/${foreignLinkedPurchaseId}`, "DELETE", {
    distributorId: "PO-FOREIGN-DIST",
    firmId: "PO-FOREIGN-FIRM",
    poId: "foreign-po-reference",
  });
  assert.equal(forgedForeignTenant.status, 403);
  await mongoose.connect(replica.getUri());
  mongoConnected = true;
  assert.equal((await mongoose.connection.db.collection("T_Pur_Header").findOne({
    _id: foreignLinkedPurchaseId,
  })).isActive, true);
  await mongoose.disconnect();
  mongoConnected = false;

  const poPayload = {
    poSeries: "PO",
    poDate: "2026-12-19",
    supplierCode: "SUP-1",
    companyCode: "C1",
    godownCode: "G1",
    lines: [{
      productCode: "P-1",
      productName: "Synthetic Product",
      unit: "PCS",
      mrp: 900,
      orderedQuantity: 100,
      purchaseRate: 28.0334444,
      gstRate: 18,
    }],
  };
  const createdOrder = await request("/api/purchase-orders", "POST", poPayload);
  assert.equal(createdOrder.status, 201, JSON.stringify(createdOrder.body));
  const poId = String(createdOrder.body.record._id);
  assert.equal((await request(`/api/purchase-orders/${poId}/submit`, "POST", {})).status, 200);
  assert.equal((await request(`/api/purchase-orders/${poId}/approve`, "POST", {})).status, 200);

  const approvedPoResponse = await request(`/api/purchase-orders/${poId}`);
  assert.equal(approvedPoResponse.status, 200, JSON.stringify(approvedPoResponse.body));
  const grnPoLineId = approvedPoResponse.body.record.lines[0].poLineId;
  const grnCreate = await request("/api/grns", "POST", {
    poId,
    receiptDate: "2026-12-20",
    series: "GRN",
    lines: [{ poLineId: grnPoLineId, paidBasicQuantity: 10, freeBasicQuantity: 0 }],
  }, { "Idempotency-Key": randomUUID() });
  assert.equal(grnCreate.status, 201, JSON.stringify(grnCreate.body));
  const grnId = String(grnCreate.body.record._id);
  const grnEdit = await request(`/api/grns/${grnId}`, "PUT", {
    receiptDate: "2026-12-20",
    lines: [{ poLineId: grnPoLineId, paidBasicQuantity: 20, freeBasicQuantity: 0 }],
  });
  assert.equal(grnEdit.status, 200, JSON.stringify(grnEdit.body));
  const grnApprove = await request(`/api/grns/${grnId}/approve`, "POST", {});
  assert.equal(grnApprove.status, 200, JSON.stringify(grnApprove.body));
  const grnApproved = await request(`/api/grns/${grnId}`);
  assert.equal(grnApproved.status, 200, JSON.stringify(grnApproved.body));
  assert.equal(grnApproved.body.record.status, "Approved");

  await mongoose.connect(replica.getUri());
  mongoConnected = true;
  const scopedDb = mongoose.connection.db;
  const stockFilter = { _id: stockId, ...scope };
  const baseline = {
    stock: (await scopedDb.collection("Mas_Stock").findOne(stockFilter)).Qty,
    purchaseCount: await scopedDb.collection("T_Pur_Header").countDocuments(scope),
    journalCount: await scopedDb.collection("Acc_Journal").countDocuments(scope),
    movementCount: await scopedDb.collection("Inv_StockMovement").countDocuments(scope),
  };
  assert.deepEqual(baseline, { stock: 100, purchaseCount: 0, journalCount: 0, movementCount: 0 });
  await mongoose.disconnect();
  mongoConnected = false;

  const purchaseBody = (quantity, invoiceNumber, draft, vouNo = 1, targetPoId = poId) => {
    const line = draft.lines[0];
    return {
      ...scope,
      firmName: "PO Actual Synthetic Firm",
      invoiceDate: "2026-12-19",
      vouSer: "PUR",
      vouNo,
      vno: "PO-1",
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
      narration: "Synthetic PO conversion",
      purchaseUnitVersion: 1,
      poId: targetPoId,
      poRevision: draft.poRevision,
      poLineAllocations: [{ poLineId: line.poLineId, quantity }],
      items: [{
        sr: 1,
        product: "P-1 - Synthetic Product",
        productId: "P-1",
        productCode: "P-1",
        productName: "Synthetic Product",
        batchNo: "BATCH-1",
        mfgDate: "",
        expDate: "",
        unitId: "PCS",
        quantity,
        free: 0,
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
          enteredQuantity: quantity,
          enteredFreeQuantity: 0,
          enteredRate: 28.0334444,
          rateBasis: "BASIC",
        },
        poLineId: line.poLineId,
      }],
    };
  };
  const saveAgainstOrder = async (quantity, invoiceNumber) => {
    const conversion = await request(`/api/purchase-orders/${poId}/conversion-draft`);
    assert.equal(conversion.status, 200, JSON.stringify(conversion.body));
    const draft = conversion.body.draft;
    assert.equal(draft.lines.length, 1);
    assert.ok(quantity <= Number(draft.lines[0].remainingQuantity));
    const purchase = await request("/api/purchase", "POST", purchaseBody(quantity, invoiceNumber, draft), {
      "Idempotency-Key": randomUUID(),
    });
    assert.equal(purchase.status, 201, JSON.stringify(purchase.body));
    return purchase.body.data.header;
  };

  const grnDraft = await request(`/api/purchase-orders/${poId}/conversion-draft`);
  assert.equal(grnDraft.status, 200, JSON.stringify(grnDraft.body));
  const grnPurchasePayload = purchaseBody(20, "GRN-LINKED-INVOICE", grnDraft.body.draft, 1);
  grnPurchasePayload.grnId = grnId;
  grnPurchasePayload.grnLineAllocations = [{ poLineId: grnPoLineId, paidBasicQuantity: 20, freeBasicQuantity: 0 }];
  grnPurchasePayload.poLineAllocations = [{ poLineId: grnPoLineId, paidBasicQuantity: 20, freeBasicQuantity: 0 }];
  const grnPurchaseResponse = await request("/api/purchase", "POST", grnPurchasePayload, {
    "Idempotency-Key": randomUUID(),
  });
  assert.equal(grnPurchaseResponse.status, 201, JSON.stringify(grnPurchaseResponse.body));
  const grnPurchaseHeader = grnPurchaseResponse.body.data.header;
  const grnCancelWithPurchase = await request(`/api/grns/${grnId}/cancel`, "POST", {});
  assert.equal(grnCancelWithPurchase.status, 409);
  await mongoose.connect(replica.getUri());
  mongoConnected = true;
  const persistedGrnPurchase = await mongoose.connection.db.collection("T_Pur_Header").findOne({
    _id: new mongoose.Types.ObjectId(grnPurchaseHeader._id),
  });
  assert.equal(persistedGrnPurchase.grnId, grnId);
  const grnAllocation = await mongoose.connection.db.collection("T_GRNReceiptAllocation").findOne({ grnId: new mongoose.Types.ObjectId(grnId), ...scope });
  assert.equal(Number(grnAllocation.invoicedPaidBasicQuantity), 20);
  await mongoose.disconnect();
  mongoConnected = false;
  const editedGrnPurchasePayload = (quantity, invoiceNumber) => {
    const body = purchaseBody(quantity, invoiceNumber, grnDraft.body.draft);
    body.grnId = grnId;
    body.grnLineAllocations = [{ poLineId: grnPoLineId, paidBasicQuantity: quantity, freeBasicQuantity: 0 }];
    body.poLineAllocations = [{ poLineId: grnPoLineId, paidBasicQuantity: quantity, freeBasicQuantity: 0 }];
    return body;
  };
  const reduceGrnPurchase = await request(`/api/purchase/${grnPurchaseHeader._id}`, "PUT", editedGrnPurchasePayload(15, "GRN-LINKED-EDIT-15"));
  assert.equal(reduceGrnPurchase.status, 200, JSON.stringify(reduceGrnPurchase.body));
  await mongoose.connect(replica.getUri());
  mongoConnected = true;
  assert.equal(Number((await mongoose.connection.db.collection("T_GRNReceiptAllocation").findOne({ ...scope, grnId: new mongoose.Types.ObjectId(grnId) })).invoicedPaidBasicQuantity), 15);
  await mongoose.disconnect();
  mongoConnected = false;
  const increaseGrnPurchase = await request(`/api/purchase/${grnPurchaseHeader._id}`, "PUT", editedGrnPurchasePayload(20, "GRN-LINKED-EDIT-20"));
  assert.equal(increaseGrnPurchase.status, 200, JSON.stringify(increaseGrnPurchase.body));
  await mongoose.connect(replica.getUri());
  mongoConnected = true;
  assert.equal(Number((await mongoose.connection.db.collection("T_GRNReceiptAllocation").findOne({ ...scope, grnId: new mongoose.Types.ObjectId(grnId) })).invoicedPaidBasicQuantity), 20);
  await mongoose.disconnect();
  mongoConnected = false;

  const firstPurchase = await saveAgainstOrder(60, "SUP-INV-60");
  assert.ok(firstPurchase?._id, `Purchase response omitted persisted header ID: ${JSON.stringify(firstPurchase)}`);
  const tamperedPurchaseOrderLink = await request(`/api/purchase/${firstPurchase._id}`, "PUT", {
    ...scope,
    poId: "different-purchase-order",
  });
  assert.equal(tamperedPurchaseOrderLink.status, 403);
  assert.match(tamperedPurchaseOrderLink.body.message, /recorded Purchase Order/);
  await mongoose.connect(replica.getUri());
  mongoConnected = true;
  const afterFirst = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    po: await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(poId), ...scope }),
    purchase: await mongoose.connection.db.collection("T_Pur_Header").findOne({ _id: new mongoose.Types.ObjectId(firstPurchase._id) }),
    journal: await mongoose.connection.db.collection("Acc_Journal").findOne({ sourceType: "PURCHASE", sourceId: String(firstPurchase._id), ...scope }),
    movement: await mongoose.connection.db.collection("Inv_StockMovement").findOne({ sourceType: "PURCHASE", sourceId: String(firstPurchase._id), ...scope }),
  };
  assert.equal(afterFirst.stock, 180);
  assert.equal(String(afterFirst.purchase.poId), poId);
  assert.equal(Number(afterFirst.purchase.items[0].quantity), 60);
  assert.equal(Number(afterFirst.po.lines[0].convertedQuantity), 80);
  assert.equal(afterFirst.po.fulfillmentStatus, "Partially Purchased");
  assert.ok(afterFirst.journal, "First Purchase journal must persist.");
  assert.equal(Number(afterFirst.journal.lines.find((line) => line.accountCode === "SUP-1")?.credit), Number(afterFirst.purchase.netAmt));
  assert.equal(afterFirst.movement.godown, "G1");
  assert.equal(afterFirst.movement.productCode, "P-1");
  assert.equal(afterFirst.movement.batch, "BATCH-1");
  assert.equal(Number(afterFirst.movement.quantityIn), 60);
  await mongoose.disconnect();
  mongoConnected = false;

  const secondPurchase = await saveAgainstOrder(20, "SUP-INV-20");
  assert.ok(secondPurchase?._id, `Second Purchase response omitted persisted header ID: ${JSON.stringify(secondPurchase)}`);
  const cancellation = await request(`/api/purchase/${secondPurchase._id}`, "DELETE", {
    ...scope,
    reason: "Synthetic linked Purchase cancellation",
  });
  assert.equal(cancellation.status, 200, JSON.stringify(cancellation.body));
  assert.equal((await request(`/api/purchase/${secondPurchase._id}`, "DELETE", {
    ...scope,
    reason: "Repeated synthetic cancellation",
  })).status, 404);

  await mongoose.connect(replica.getUri());
  mongoConnected = true;
  const afterCancellation = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    po: await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(poId), ...scope }),
    second: await mongoose.connection.db.collection("T_Pur_Header").findOne({ _id: new mongoose.Types.ObjectId(secondPurchase._id) }),
    allocations: await mongoose.connection.db.collection("T_PurchaseOrderAllocation").find({ purchaseId: new mongoose.Types.ObjectId(secondPurchase._id), ...scope }).toArray(),
    journals: await mongoose.connection.db.collection("Acc_Journal").find({ sourceType: "PURCHASE", sourceId: String(secondPurchase._id), ...scope }).toArray(),
  };
  assert.equal(afterCancellation.stock, 180);
  assert.equal(afterCancellation.second.isActive, false);
  assert.equal(Number(afterCancellation.po.lines[0].convertedQuantity), 80);
  assert.equal(afterCancellation.allocations.filter((allocation) => allocation.status === "ACTIVE").length, 0);
  assert.equal(afterCancellation.allocations.filter((allocation) => allocation.status === "REVERSED").length, 1);
  assert.equal(afterCancellation.journals.filter((journal) => journal.status === "POSTED").length, 1);

  const latestDraft = await request(`/api/purchase-orders/${poId}/conversion-draft`);
  assert.equal(latestDraft.status, 200);
  const editResponse = await request(`/api/purchase/${firstPurchase._id}`, "PUT", {
    ...purchaseBody(80, "SUP-INV-60-EDIT", latestDraft.body.draft, firstPurchase.vouNo),
    poId,
    poRevision: latestDraft.body.draft.poRevision,
  });
  assert.equal(editResponse.status, 200, JSON.stringify(editResponse.body));

  await mongoose.disconnect();
  mongoConnected = false;
  await mongoose.connect(replica.getUri());
  mongoConnected = true;
  const finalState = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    po: await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(poId), ...scope }),
    purchases: await mongoose.connection.db.collection("T_Pur_Header").find({ poId, ...scope, isActive: true }).toArray(),
    allocations: await mongoose.connection.db.collection("T_PurchaseOrderAllocation").find({ poId: new mongoose.Types.ObjectId(poId), ...scope, status: "ACTIVE" }).toArray(),
    journals: await mongoose.connection.db.collection("Acc_Journal").find({ sourceType: "PURCHASE", ...scope }).toArray(),
    movements: await mongoose.connection.db.collection("Inv_StockMovement").find({ sourceType: "PURCHASE", ...scope }).toArray(),
  };
  assert.equal(finalState.stock, 200);
  assert.equal(finalState.purchases.length, 2);
  assert.equal(finalState.purchases.reduce((sum, purchase) => sum + Number(purchase.items[0].quantity), 0), 100);
  assert.equal(finalState.allocations.reduce((sum, allocation) => sum + Number(allocation.quantity), 0), 100);
  assert.equal(Number(finalState.po.lines[0].convertedQuantity), 100);
  assert.equal(finalState.po.fulfillmentStatus, "Fully Purchased");
  assert.ok(finalState.journals.length >= 5);
  const supplierLedgerBalance = finalState.journals
    .flatMap((journal) => journal.lines)
    .filter((line) => line.accountCode === "SUP-1")
    .reduce((sum, line) => sum + Number(line.credit || 0) - Number(line.debit || 0), 0);
  assert.equal(
    Math.round(supplierLedgerBalance * 100),
    Math.round(finalState.purchases.reduce((sum, purchase) => sum + Number(purchase.netAmt), 0) * 100),
    JSON.stringify(finalState.journals.map((journal) => ({ status: journal.status, sourceId: journal.sourceId, lines: journal.lines }))),
  );
  const blockedDraft = await request(`/api/purchase-orders/${poId}/conversion-draft`);
  assert.equal(blockedDraft.status, 409);

  const concurrentOrderResponse = await request("/api/purchase-orders", "POST", {
    ...poPayload,
    poSeries: "PO-CONCURRENT",
  });
  assert.equal(concurrentOrderResponse.status, 201, JSON.stringify(concurrentOrderResponse.body));
  const concurrentPoId = String(concurrentOrderResponse.body.record._id);
  assert.equal((await request(`/api/purchase-orders/${concurrentPoId}/submit`, "POST", {})).status, 200);
  assert.equal((await request(`/api/purchase-orders/${concurrentPoId}/approve`, "POST", {})).status, 200);
  const concurrentDraftResponse = await request(`/api/purchase-orders/${concurrentPoId}/conversion-draft`);
  assert.equal(concurrentDraftResponse.status, 200);
  const concurrentPurchasePayload = purchaseBody(80, "SUP-INV-CONCURRENT", concurrentDraftResponse.body.draft, 1, concurrentPoId);
  const concurrentOperationIds = [randomUUID(), randomUUID()];
  const concurrentResults = await Promise.all(concurrentOperationIds.map((operationId) =>
    request("/api/purchase", "POST", concurrentPurchasePayload, { "Idempotency-Key": operationId })
  ));
  assert.deepEqual(
    concurrentResults.map((result) => result.status).sort(),
    [201, 409],
    JSON.stringify(concurrentResults),
  );
  const winnerIndex = concurrentResults.findIndex((result) => result.status === 201);
  const replay = await request("/api/purchase", "POST", concurrentPurchasePayload, {
    "Idempotency-Key": concurrentOperationIds[winnerIndex],
  });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.duplicate, true);
  assert.equal(String(replay.body.data.header._id), String(concurrentResults[winnerIndex].body.data.header._id));
  const changedReplay = await request("/api/purchase", "POST", {
    ...concurrentPurchasePayload,
    invoiceNumber: "SUP-INV-CONCURRENT-CHANGED",
  }, { "Idempotency-Key": concurrentOperationIds[winnerIndex] });
  assert.equal(changedReplay.status, 409);
  assert.equal(changedReplay.body.outcome, "conflict");
  const concurrentState = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    po: await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(concurrentPoId), ...scope }),
    purchases: await mongoose.connection.db.collection("T_Pur_Header").find({ poId: concurrentPoId, ...scope, isActive: true }).toArray(),
    allocations: await mongoose.connection.db.collection("T_PurchaseOrderAllocation").find({ poId: new mongoose.Types.ObjectId(concurrentPoId), ...scope, status: "ACTIVE" }).toArray(),
  };
  assert.equal(concurrentState.stock, 280);
  assert.equal(Number(concurrentState.po.lines[0].convertedQuantity), 80);
  assert.equal(concurrentState.purchases.length, 1);
  assert.equal(concurrentState.allocations.reduce((sum, allocation) => sum + Number(allocation.quantity), 0), 80);

  const normalBase = purchaseBody(10, "SUP-INV-NORMAL", concurrentDraftResponse.body.draft, 1, concurrentPoId);
  const normalPurchasePayload = {
    ...normalBase,
    poId: undefined,
    poRevision: undefined,
    poLineAllocations: undefined,
    items: normalBase.items.map(({ poLineId: _poLineId, ...item }) => item),
  };
  const normalPurchaseResponse = await request("/api/purchase", "POST", normalPurchasePayload);
  assert.equal(normalPurchaseResponse.status, 201, JSON.stringify(normalPurchaseResponse.body));
  const normalPurchase = normalPurchaseResponse.body.data.header;
  assert.ok(normalPurchase?._id);
  assert.equal(normalPurchase.poId, undefined);
  const normalEditBase = purchaseBody(15, "SUP-INV-NORMAL-EDIT", concurrentDraftResponse.body.draft, normalPurchase.vouNo, concurrentPoId);
  const normalEditPayload = {
    ...normalEditBase,
    poId: undefined,
    poRevision: undefined,
    poLineAllocations: undefined,
    items: normalEditBase.items.map(({ poLineId: _poLineId, ...item }) => item),
  };
  const normalEdit = await request(`/api/purchase/${normalPurchase._id}`, "PUT", normalEditPayload);
  assert.equal(normalEdit.status, 200, JSON.stringify(normalEdit.body));
  assert.equal((await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty, 295);
  const normalCancellation = await request(`/api/purchase/${normalPurchase._id}`, "DELETE", {
    ...scope,
    reason: "Synthetic normal Purchase regression cancellation",
  });
  assert.equal(normalCancellation.status, 200, JSON.stringify(normalCancellation.body));
  const normalPersisted = await mongoose.connection.db.collection("T_Pur_Header").findOne({
    _id: new mongoose.Types.ObjectId(normalPurchase._id),
  });
  assert.equal(normalPersisted.isActive, false);
  assert.equal(normalPersisted.poId, undefined);
  assert.equal(await mongoose.connection.db.collection("T_PurchaseOrderAllocation").countDocuments({
    purchaseId: new mongoose.Types.ObjectId(normalPurchase._id),
  }), 0);
  assert.equal((await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty, 280);

  const matrixItem = (sr, code, name, quantity, mrp, rate, gst, discountPercent, unit = "PCS") => ({
    sr,
    product: `${code} - ${name}`,
    productId: code,
    productCode: code,
    productName: name,
    batchNo: code === "P-1" ? "BATCH-1" : code === "P-ZERO" ? "ZERO-BATCH" : "LOW-BATCH",
    mfgDate: "",
    expDate: "",
    unitId: unit,
    quantity,
    free: code === "P-1" ? 1 : 0,
    mrp,
    purRate: rate,
    salesRate: mrp,
    tax: gst,
    disc1: discountPercent,
    disc2: 0,
    disc3: 0,
    boxPack: code === "P-1" ? 30 : code === "P-ZERO" ? 10 : 12,
    inboxPack: 1,
    purchaseUnitBasis: {
      basicUnit: "PCS",
      enteredQuantity: quantity,
      enteredFreeQuantity: code === "P-1" ? 1 : 0,
      enteredRate: rate,
      rateBasis: "BASIC",
    },
  });
  const normalMatrixPayload = (isIgst, vouNo, invoiceNumber) => ({
    ...scope,
    firmName: "PO Actual Synthetic Firm",
    invoiceDate: "2026-12-20",
    vouSer: "PUR",
    vouNo,
    vno: "NORMAL-MATRIX",
    supplierId: String(supplierId),
    supplierCode: "SUP-1",
    supplierName: "Synthetic Supplier",
    company: "C1",
    companyCode: "C1",
    companyName: "Synthetic Company",
    gdCode: "G1",
    godownName: "Synthetic Godown",
    isIgst,
    invoiceNumber,
    narration: "Normal Purchase GST matrix",
    purchaseUnitVersion: 1,
    rounding: 0.01,
    items: [
      matrixItem(1, "P-1", "Synthetic Product", 10, 900, 28.0334444, 18, 10),
      matrixItem(2, "P-ZERO", "Synthetic Zero-Rated Product", 10, 10, 8.25, 0, 0),
      matrixItem(3, "P-LOW", "Synthetic 5 Percent Product", 10, 20, 12.345678, 5, 5),
    ],
  });

  const normalIntraMatrix = await request("/api/purchase", "POST", normalMatrixPayload("N", 10, "NORMAL-INTRA-MATRIX"), {
    "Idempotency-Key": randomUUID(),
  });
  assert.equal(normalIntraMatrix.status, 201, JSON.stringify(normalIntraMatrix.body));
  const normalIntraHeader = await mongoose.connection.db.collection("T_Pur_Header").findOne({
    _id: new mongoose.Types.ObjectId(normalIntraMatrix.body.data.header._id),
  });
  assert.equal(normalIntraHeader.cgstAmt > 0, true);
  assert.equal(normalIntraHeader.sgstAmt > 0, true);
  assert.equal(normalIntraHeader.igstAmt, 0);
  assert.equal(normalIntraHeader.rounding, 0.01);
  assert.equal(Number.isFinite(normalIntraHeader.netAmt), true);

  const normalIgstMatrix = await request("/api/purchase", "POST", normalMatrixPayload("Y", 11, "NORMAL-IGST-MATRIX"), {
    "Idempotency-Key": randomUUID(),
  });
  assert.equal(normalIgstMatrix.status, 201, JSON.stringify(normalIgstMatrix.body));
  const normalIgstHeader = await mongoose.connection.db.collection("T_Pur_Header").findOne({
    _id: new mongoose.Types.ObjectId(normalIgstMatrix.body.data.header._id),
  });
  assert.equal(normalIgstHeader.cgstAmt, 0);
  assert.equal(normalIgstHeader.sgstAmt, 0);
  assert.equal(normalIgstHeader.igstAmt > 0, true);

  const gstEvidence = {
    timestamp: "2026-12-21",
    intraState: {
      headerId: String(normalIntraHeader._id),
      taxableAmount: normalIntraHeader.items?.reduce((sum, item) => sum + Number(item.taxable || 0), 0),
      cgstAmt: normalIntraHeader.cgstAmt,
      sgstAmt: normalIntraHeader.sgstAmt,
      igstAmt: normalIntraHeader.igstAmt,
      grossAmount: normalIntraHeader.grossAmount,
      netAmt: normalIntraHeader.netAmt,
      rounding: normalIntraHeader.rounding,
      items: normalIntraHeader.items,
    },
    interState: {
      headerId: String(normalIgstHeader._id),
      cgstAmt: normalIgstHeader.cgstAmt,
      sgstAmt: normalIgstHeader.sgstAmt,
      igstAmt: normalIgstHeader.igstAmt,
      grossAmount: normalIgstHeader.grossAmount,
      netAmt: normalIgstHeader.netAmt,
      rounding: normalIgstHeader.rounding,
      items: normalIgstHeader.items,
    },
  };
  const checkpoint = "C:\\Users\\Admin\\AppData\\Local\\Temp\\grn-phase2-implementation-20261221";
  fs.mkdirSync(checkpoint, { recursive: true });
  fs.writeFileSync(`${checkpoint}\\GST_RECONCILIATION_EVIDENCE.json`, JSON.stringify(gstEvidence, null, 2));
  fs.writeFileSync(`${checkpoint}\\NORMAL_PURCHASE_BASELINE.json`, JSON.stringify({
    timestamp: "2026-12-21",
    normalIntraHeader,
    normalIgstHeader,
    normalAndPoEquivalentComparison: "recorded below",
  }, null, 2));

  const equivalentNormalBase = purchaseBody(60, "NORMAL-PO-EQUIVALENT", concurrentDraftResponse.body.draft, 12, concurrentPoId);
  const equivalentNormalPayload = {
    ...equivalentNormalBase,
    poId: undefined,
    poRevision: undefined,
    poLineAllocations: undefined,
    items: equivalentNormalBase.items.map(({ poLineId: _poLineId, ...item }) => item),
  };
  const equivalentNormalResponse = await request("/api/purchase", "POST", equivalentNormalPayload, {
    "Idempotency-Key": randomUUID(),
  });
  assert.equal(equivalentNormalResponse.status, 201, JSON.stringify(equivalentNormalResponse.body));
  const equivalentNormalHeader = await mongoose.connection.db.collection("T_Pur_Header").findOne({
    _id: new mongoose.Types.ObjectId(equivalentNormalResponse.body.data.header._id),
  });
  const equivalentPoHeader = afterFirst.purchase;
  for (const field of ["grossAmount", "cgstAmt", "sgstAmt", "igstAmt", "netAmt"]) {
    assert.equal(Number(equivalentNormalHeader[field]), Number(equivalentPoHeader[field]), `normal/PO-linked mismatch for ${field}`);
  }

  const rollbackOrderResponse = await request("/api/purchase-orders", "POST", {
    ...poPayload,
    poSeries: "PO-ROLLBACK",
  });
  assert.equal(rollbackOrderResponse.status, 201);
  const rollbackPoId = String(rollbackOrderResponse.body.record._id);
  assert.equal((await request(`/api/purchase-orders/${rollbackPoId}/submit`, "POST", {})).status, 200);
  assert.equal((await request(`/api/purchase-orders/${rollbackPoId}/approve`, "POST", {})).status, 200);
  const rollbackDraft = await request(`/api/purchase-orders/${rollbackPoId}/conversion-draft`);
  assert.equal(rollbackDraft.status, 200);
  const rollbackPayload = purchaseBody(25, "SUP-INV-ROLLBACK", rollbackDraft.body.draft, 1, rollbackPoId);
  rollbackPayload.poLineAllocations = [{ poLineId: "forged-line-id", quantity: 25 }];
  const beforeRollback = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    purchases: await mongoose.connection.db.collection("T_Pur_Header").countDocuments(scope),
    journals: await mongoose.connection.db.collection("Acc_Journal").countDocuments(scope),
    movements: await mongoose.connection.db.collection("Inv_StockMovement").countDocuments(scope),
  };
  const rejectedAllocation = await request("/api/purchase", "POST", rollbackPayload, {
    "Idempotency-Key": randomUUID(),
  });
  assert.equal(rejectedAllocation.status, 400, JSON.stringify(rejectedAllocation.body));
  const afterRollback = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    purchases: await mongoose.connection.db.collection("T_Pur_Header").countDocuments(scope),
    journals: await mongoose.connection.db.collection("Acc_Journal").countDocuments(scope),
    movements: await mongoose.connection.db.collection("Inv_StockMovement").countDocuments(scope),
    po: await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(rollbackPoId), ...scope }),
    allocations: await mongoose.connection.db.collection("T_PurchaseOrderAllocation").countDocuments({
      poId: new mongoose.Types.ObjectId(rollbackPoId),
      ...scope,
    }),
  };
  assert.deepEqual(
    { stock: afterRollback.stock, purchases: afterRollback.purchases, journals: afterRollback.journals, movements: afterRollback.movements },
    beforeRollback,
  );
  assert.equal(Number(afterRollback.po.lines[0].convertedQuantity), 0);
  assert.equal(afterRollback.allocations, 0);

  const postingFailureOrderResponse = await request("/api/purchase-orders", "POST", {
    ...poPayload,
    poSeries: "PO-POSTING-FAILURE",
  });
  assert.equal(postingFailureOrderResponse.status, 201);
  const postingFailurePoId = String(postingFailureOrderResponse.body.record._id);
  assert.equal((await request(`/api/purchase-orders/${postingFailurePoId}/submit`, "POST", {})).status, 200);
  assert.equal((await request(`/api/purchase-orders/${postingFailurePoId}/approve`, "POST", {})).status, 200);
  const postingFailureDraft = await request(`/api/purchase-orders/${postingFailurePoId}/conversion-draft`);
  assert.equal(postingFailureDraft.status, 200);
  const postingFailureKey = randomUUID();
  const postingFailurePayload = purchaseBody(25, "SUP-INV-POSTING-FAILURE", postingFailureDraft.body.draft, 1, postingFailurePoId);
  const postingFailureBefore = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    purchases: await mongoose.connection.db.collection("T_Pur_Header").countDocuments(scope),
    journals: await mongoose.connection.db.collection("Acc_Journal").countDocuments(scope),
    movements: await mongoose.connection.db.collection("Inv_StockMovement").countDocuments(scope),
    supplier: await mongoose.connection.db.collection("Mas_OtherAccount").findOne({ ...scope, accountCode: "SUP-1" }),
  };
  await mongoose.connection.db.command({
    collMod: "Mas_Stock",
    validator: { $expr: { $eq: ["$Qty", postingFailureBefore.stock] } },
    validationLevel: "strict",
    validationAction: "error",
  });
  let postingFailure;
  try {
    postingFailure = await request("/api/purchase", "POST", postingFailurePayload, {
      "Idempotency-Key": postingFailureKey,
    });
  } finally {
    await mongoose.connection.db.command({ collMod: "Mas_Stock", validator: {} });
  }
  assert.equal(postingFailure.status, 500, JSON.stringify(postingFailure.body));
  assert.equal((await request(`/api/purchase/save-status/${postingFailureKey}`)).body.committed, false);
  const postingFailureAfter = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    purchases: await mongoose.connection.db.collection("T_Pur_Header").countDocuments(scope),
    journals: await mongoose.connection.db.collection("Acc_Journal").countDocuments(scope),
    movements: await mongoose.connection.db.collection("Inv_StockMovement").countDocuments(scope),
    supplier: await mongoose.connection.db.collection("Mas_OtherAccount").findOne({ ...scope, accountCode: "SUP-1" }),
    po: await mongoose.connection.db.collection("T_PurchaseOrder")
      .findOne({ _id: new mongoose.Types.ObjectId(postingFailurePoId), ...scope }),
    allocations: await mongoose.connection.db.collection("T_PurchaseOrderAllocation")
      .countDocuments({ poId: new mongoose.Types.ObjectId(postingFailurePoId), ...scope }),
  };
  assert.deepEqual(
    {
      stock: postingFailureAfter.stock,
      purchases: postingFailureAfter.purchases,
      journals: postingFailureAfter.journals,
      movements: postingFailureAfter.movements,
      supplier: postingFailureAfter.supplier,
    },
    postingFailureBefore,
  );
  assert.equal(Number(postingFailureAfter.po.lines[0].convertedQuantity), 0);
  assert.equal(postingFailureAfter.allocations, 0);

  const fulfillmentFailureOrderResponse = await request("/api/purchase-orders", "POST", {
    ...poPayload,
    poSeries: "PO-FULFILLMENT-FAILURE",
  });
  assert.equal(fulfillmentFailureOrderResponse.status, 201);
  const fulfillmentFailurePoId = String(fulfillmentFailureOrderResponse.body.record._id);
  assert.equal((await request(`/api/purchase-orders/${fulfillmentFailurePoId}/submit`, "POST", {})).status, 200);
  assert.equal((await request(`/api/purchase-orders/${fulfillmentFailurePoId}/approve`, "POST", {})).status, 200);
  const fulfillmentFailureDraft = await request(`/api/purchase-orders/${fulfillmentFailurePoId}/conversion-draft`);
  assert.equal(fulfillmentFailureDraft.status, 200);
  const fulfillmentFailureKey = randomUUID();
  const fulfillmentFailurePayload = purchaseBody(25, "SUP-INV-FULFILLMENT-FAILURE", fulfillmentFailureDraft.body.draft, 1, fulfillmentFailurePoId);
  const fulfillmentFailureBefore = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    purchases: await mongoose.connection.db.collection("T_Pur_Header").countDocuments(scope),
    journals: await mongoose.connection.db.collection("Acc_Journal").countDocuments(scope),
    movements: await mongoose.connection.db.collection("Inv_StockMovement").countDocuments(scope),
    supplier: await mongoose.connection.db.collection("Mas_OtherAccount").findOne({ ...scope, accountCode: "SUP-1" }),
  };
  await mongoose.connection.db.command({
    collMod: "T_PurchaseOrder",
    validator: { $expr: { $ne: ["$fulfillmentStatus", "Partially Purchased"] } },
    validationLevel: "strict",
    validationAction: "error",
  });
  let fulfillmentFailure;
  try {
    fulfillmentFailure = await request("/api/purchase", "POST", fulfillmentFailurePayload, {
      "Idempotency-Key": fulfillmentFailureKey,
    });
  } finally {
    await mongoose.connection.db.command({ collMod: "T_PurchaseOrder", validator: {} });
  }
  assert.equal(fulfillmentFailure.status, 500, JSON.stringify(fulfillmentFailure.body));
  assert.equal((await request(`/api/purchase/save-status/${fulfillmentFailureKey}`)).body.committed, false);
  const fulfillmentFailureAfter = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    purchases: await mongoose.connection.db.collection("T_Pur_Header").countDocuments(scope),
    journals: await mongoose.connection.db.collection("Acc_Journal").countDocuments(scope),
    movements: await mongoose.connection.db.collection("Inv_StockMovement").countDocuments(scope),
    supplier: await mongoose.connection.db.collection("Mas_OtherAccount").findOne({ ...scope, accountCode: "SUP-1" }),
    po: await mongoose.connection.db.collection("T_PurchaseOrder")
      .findOne({ _id: new mongoose.Types.ObjectId(fulfillmentFailurePoId), ...scope }),
    allocations: await mongoose.connection.db.collection("T_PurchaseOrderAllocation")
      .countDocuments({ poId: new mongoose.Types.ObjectId(fulfillmentFailurePoId), ...scope }),
  };
  assert.deepEqual(
    {
      stock: fulfillmentFailureAfter.stock,
      purchases: fulfillmentFailureAfter.purchases,
      journals: fulfillmentFailureAfter.journals,
      movements: fulfillmentFailureAfter.movements,
      supplier: fulfillmentFailureAfter.supplier,
    },
    fulfillmentFailureBefore,
  );
  assert.equal(Number(fulfillmentFailureAfter.po.lines[0].convertedQuantity), 0);
  assert.equal(fulfillmentFailureAfter.po.fulfillmentStatus, "Not Purchased");
  assert.equal(fulfillmentFailureAfter.allocations, 0);

  const idempotencyOrderResponse = await request("/api/purchase-orders", "POST", {
    ...poPayload,
    poSeries: "PO-IDEMPOTENCY",
  });
  assert.equal(idempotencyOrderResponse.status, 201);
  const idempotencyPoId = String(idempotencyOrderResponse.body.record._id);
  assert.equal((await request(`/api/purchase-orders/${idempotencyPoId}/submit`, "POST", {})).status, 200);
  assert.equal((await request(`/api/purchase-orders/${idempotencyPoId}/approve`, "POST", {})).status, 200);
  const idempotencyDraftResponse = await request(`/api/purchase-orders/${idempotencyPoId}/conversion-draft`);
  assert.equal(idempotencyDraftResponse.status, 200);
  const idempotencyDraft = idempotencyDraftResponse.body.draft;
  const operationA = randomUUID();
  const purchaseA = purchaseBody(30, "SUP-INV-IDEMPOTENCY-A", idempotencyDraft, 1, idempotencyPoId);
  const operationBefore = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    purchases: await mongoose.connection.db.collection("T_Pur_Header").countDocuments(scope),
    journals: await mongoose.connection.db.collection("Acc_Journal").countDocuments(scope),
    movements: await mongoose.connection.db.collection("Inv_StockMovement").countDocuments(scope),
  };
  const droppedPurchaseResponse = await fetch(`${api}/api/purchase`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${login.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": operationA,
    },
    body: JSON.stringify(purchaseA),
  });
  assert.equal(droppedPurchaseResponse.status, 201);
  await droppedPurchaseResponse.body?.cancel();
  const recoveredStatus = await request(`/api/purchase/save-status/${operationA}`);
  assert.equal(recoveredStatus.status, 200, JSON.stringify(recoveredStatus.body));
  assert.equal(recoveredStatus.body.committed, true);
  assert.equal(recoveredStatus.body.payloadFingerprint.length, 64);
  const replayA = await request("/api/purchase", "POST", purchaseA, { "Idempotency-Key": operationA });
  assert.equal(replayA.status, 200, JSON.stringify(replayA.body));
  assert.equal(replayA.body.duplicate, true);
  assert.ok(replayA.body.data.header._id);
  const changedOperationA = await request("/api/purchase", "POST", {
    ...purchaseA,
    invoiceNumber: "SUP-INV-IDEMPOTENCY-A-CHANGED",
  }, { "Idempotency-Key": operationA });
  assert.equal(changedOperationA.status, 409);
  assert.equal(changedOperationA.body.outcome, "conflict");
  const operationAfterReplay = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    purchases: await mongoose.connection.db.collection("T_Pur_Header").countDocuments(scope),
    journals: await mongoose.connection.db.collection("Acc_Journal").countDocuments(scope),
    movements: await mongoose.connection.db.collection("Inv_StockMovement").countDocuments(scope),
    allocations: await mongoose.connection.db.collection("T_PurchaseOrderAllocation")
      .countDocuments({ poId: new mongoose.Types.ObjectId(idempotencyPoId), ...scope, status: "ACTIVE" }),
  };
  assert.equal(operationAfterReplay.stock, operationBefore.stock + 30);
  assert.equal(operationAfterReplay.purchases, operationBefore.purchases + 1);
  assert.equal(operationAfterReplay.journals, operationBefore.journals + 1);
  assert.equal(operationAfterReplay.movements, operationBefore.movements + 1);
  assert.equal(operationAfterReplay.allocations, 1);

  const operationBDraft = await request(`/api/purchase-orders/${idempotencyPoId}/conversion-draft`);
  assert.equal(operationBDraft.status, 200);
  const operationB = randomUUID();
  const purchaseB = purchaseBody(20, "SUP-INV-IDEMPOTENCY-B", operationBDraft.body.draft, 1, idempotencyPoId);
  const saveB = await request("/api/purchase", "POST", purchaseB, { "Idempotency-Key": operationB });
  assert.equal(saveB.status, 201, JSON.stringify(saveB.body));
  const operationCDraft = await request(`/api/purchase-orders/${idempotencyPoId}/conversion-draft`);
  assert.equal(operationCDraft.status, 200);
  const operationC = randomUUID();
  const purchaseC = purchaseBody(20, "SUP-INV-IDEMPOTENCY-C", operationCDraft.body.draft, 1, idempotencyPoId);
  const simultaneousSameKey = await Promise.all([
    request("/api/purchase", "POST", purchaseC, { "Idempotency-Key": operationC }),
    request("/api/purchase", "POST", purchaseC, { "Idempotency-Key": operationC }),
  ]);
  assert.deepEqual(
    simultaneousSameKey.map((result) => result.status).sort(),
    [200, 201],
    JSON.stringify(simultaneousSameKey),
  );
  assert.equal(
    String(simultaneousSameKey[0].body.data.header._id),
    String(simultaneousSameKey[1].body.data.header._id),
  );
  const idempotencyFinal = {
    stock: (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty,
    po: await mongoose.connection.db.collection("T_PurchaseOrder")
      .findOne({ _id: new mongoose.Types.ObjectId(idempotencyPoId), ...scope }),
    purchases: await mongoose.connection.db.collection("T_Pur_Header")
      .find({ poId: idempotencyPoId, ...scope, isActive: true }).toArray(),
    allocations: await mongoose.connection.db.collection("T_PurchaseOrderAllocation")
      .find({ poId: new mongoose.Types.ObjectId(idempotencyPoId), ...scope, status: "ACTIVE" }).toArray(),
  };
  assert.equal(idempotencyFinal.stock, operationBefore.stock + 70);
  assert.equal(idempotencyFinal.purchases.length, 3);
  assert.equal(
    idempotencyFinal.purchases.reduce((sum, purchase) => sum + Number(purchase.items[0].quantity), 0),
    70,
  );
  assert.equal(
    idempotencyFinal.allocations.reduce((sum, allocation) => sum + Number(allocation.quantity), 0),
    70,
  );
  assert.equal(Number(idempotencyFinal.po.lines[0].convertedQuantity), 70);
  assert.equal(
    Number(idempotencyFinal.po.lines[0].orderedQuantity) - Number(idempotencyFinal.po.lines[0].convertedQuantity),
    30,
  );

  const freeOrder = await request("/api/purchase-orders", "POST", { ...poPayload, poSeries: "PO-FREE", lines: [{ ...poPayload.lines[0], freeQuantity: 10 }] });
  assert.equal(freeOrder.status, 201, JSON.stringify(freeOrder.body));
  const freePoId = String(freeOrder.body.record._id);
  assert.equal((await request(`/api/purchase-orders/${freePoId}/submit`, "POST", {})).status, 200);
  assert.equal((await request(`/api/purchase-orders/${freePoId}/approve`, "POST", {})).status, 200);
  const freeDraft = (await request(`/api/purchase-orders/${freePoId}/conversion-draft`)).body.draft;
  const freeBody = (paid, free, invoice) => {
    const body = purchaseBody(paid, invoice, freeDraft, 1, freePoId);
    body.items[0].free = free;
    body.items[0].purchaseUnitBasis.enteredFreeQuantity = free;
    body.poLineAllocations = [{ poLineId: freeDraft.lines[0].poLineId, paidBasicQuantity: paid, freeBasicQuantity: free }];
    return body;
  };
  const freeStockBefore = (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty;
  const freeFirst = await request("/api/purchase", "POST", freeBody(60, 6, "SUP-INV-FREE-1"), { "Idempotency-Key": randomUUID() });
  assert.equal(freeFirst.status, 201, JSON.stringify(freeFirst.body));
  let freePersisted = await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(freePoId) });
  assert.equal(freePersisted.lines[0].convertedPaidQuantity, 60);
  assert.equal(freePersisted.lines[0].convertedFreeQuantity, 6);
  assert.equal((await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty, freeStockBefore + 66);

  const boxOrder = await request("/api/purchase-orders", "POST", { ...poPayload, poSeries: "PO-BOX-FREE", lines: [{ ...poPayload.lines[0], unit: "BOX", pack: 30, orderedQuantity: 10, freeQuantity: 2, purchaseRate: 841.003332 }] });
  assert.equal(boxOrder.status, 201, JSON.stringify(boxOrder.body));
  const boxPoId = String(boxOrder.body.record._id);
  assert.equal((await request(`/api/purchase-orders/${boxPoId}/submit`, "POST", {})).status, 200);
  assert.equal((await request(`/api/purchase-orders/${boxPoId}/approve`, "POST", {})).status, 200);
  const boxDraft = (await request(`/api/purchase-orders/${boxPoId}/conversion-draft`)).body.draft;
  const boxBody = purchaseBody(4, "SUP-INV-BOX-FREE", boxDraft, 1, boxPoId);
  boxBody.items[0].unitId = "BOX";
  boxBody.items[0].free = 1;
  boxBody.items[0].purRate = 841.003332;
  Object.assign(boxBody.items[0].purchaseUnitBasis, { enteredQuantity: 4, enteredFreeQuantity: 1, enteredRate: 841.003332, rateBasis: "SELECTED" });
  boxBody.poLineAllocations = [{ poLineId: boxDraft.lines[0].poLineId, paidBasicQuantity: 120, freeBasicQuantity: 30 }];
  const boxStockBefore = (await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty;
  const boxPurchase = await request("/api/purchase", "POST", boxBody, { "Idempotency-Key": randomUUID() });
  assert.equal(boxPurchase.status, 201, JSON.stringify(boxPurchase.body));
  const boxPosted = await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(boxPoId) });
  assert.equal(boxPosted.lines[0].convertedPaidQuantity, 120);
  assert.equal(boxPosted.lines[0].convertedFreeQuantity, 30);
  assert.equal((await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty, boxStockBefore + 150);
  const freeSecond = await request("/api/purchase", "POST", freeBody(40, 4, "SUP-INV-FREE-2"), { "Idempotency-Key": randomUUID() });
  assert.equal(freeSecond.status, 201, JSON.stringify(freeSecond.body));
  freePersisted = await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(freePoId) });
  assert.equal(freePersisted.fulfillmentStatus, "Fully Purchased");
  assert.equal((await request(`/api/purchase/${freeSecond.body.data.header._id}`, "DELETE", { ...scope, reason: "Free allocation reversal" })).status, 200);
  freePersisted = await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(freePoId) });
  assert.equal(freePersisted.lines[0].convertedPaidQuantity, 60);
  assert.equal(freePersisted.lines[0].convertedFreeQuantity, 6);
  assert.equal((await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty, freeStockBefore + 66 + 150);

  const grnPurchaseCancel = await request(`/api/purchase/${grnPurchaseHeader._id}`, "DELETE", { ...scope, reason: "GRN allocation reversal test" });
  assert.equal(grnPurchaseCancel.status, 200, JSON.stringify(grnPurchaseCancel.body));
  const grnAllocationAfterPurchaseCancel = await mongoose.connection.db.collection("T_GRNReceiptAllocation").findOne({ ...scope, grnId: new mongoose.Types.ObjectId(grnId) });
  assert.equal(Number(grnAllocationAfterPurchaseCancel.invoicedPaidBasicQuantity), 0);
  assert.equal((await mongoose.connection.db.collection("T_GRNPurchaseLink").findOne({ ...scope, purchaseId: new mongoose.Types.ObjectId(grnPurchaseHeader._id) })).status, "Cancelled");
  const stockBeforeGrnCancel = Number((await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty);
  const grnCancelAfterPurchase = await request(`/api/grns/${grnId}/cancel`, "POST", {});
  assert.equal(grnCancelAfterPurchase.status, 200, JSON.stringify(grnCancelAfterPurchase.body));
  assert.equal(Number((await mongoose.connection.db.collection("Mas_Stock").findOne(stockFilter)).Qty), stockBeforeGrnCancel);
  const poAfterGrnCancel = await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ ...scope, _id: new mongoose.Types.ObjectId(poId) });
  assert.equal(Number(poAfterGrnCancel.lines[0].receivedPaidBasicQuantity), 0);
  assert.equal(Number(poAfterGrnCancel.lines[0].convertedPaidQuantity), 80);

  console.log("PO_ACTUAL_PURCHASE_COMPARISONS", JSON.stringify({
    baseline,
    firstPurchase: {
      stock: afterFirst.stock,
      persistedQuantity: afterFirst.purchase.items[0].quantity,
      poConvertedQuantity: afterFirst.po.lines[0].convertedQuantity,
      fulfillmentStatus: afterFirst.po.fulfillmentStatus,
      journalCredit: afterFirst.journal.lines.find((line) => line.accountCode === "SUP-1")?.credit,
      movementQuantityIn: afterFirst.movement.quantityIn,
    },
    afterCancellation: {
      stock: afterCancellation.stock,
      cancelledPurchaseActive: afterCancellation.second.isActive,
      poConvertedQuantity: afterCancellation.po.lines[0].convertedQuantity,
      activeAllocationCount: afterCancellation.allocations.filter((allocation) => allocation.status === "ACTIVE").length,
      postedSupplierJournalCount: afterCancellation.journals.filter((journal) => journal.status === "POSTED").length,
    },
    final: {
      stock: finalState.stock,
      actualPurchaseCount: finalState.purchases.length,
      totalActivePurchaseQuantity: finalState.purchases.reduce((sum, purchase) => sum + Number(purchase.items[0].quantity), 0),
      actualJournalCount: finalState.journals.length,
      supplierLedgerBalance,
      allocatedQuantity: finalState.allocations.reduce((sum, allocation) => sum + Number(allocation.quantity), 0),
      pendingQuantity: Math.max(0, Number(finalState.po.lines[0].orderedQuantity) - Number(finalState.po.lines[0].convertedQuantity)),
      fulfillmentStatus: finalState.po.fulfillmentStatus,
    },
    idempotency: {
      operationAStatus: recoveredStatus.body.committed,
      operationAReplayPurchaseId: replayA.body.data.header._id,
      operationBStatus: saveB.status,
      simultaneousSameKeyStatuses: simultaneousSameKey.map((result) => result.status),
      activeQuantity: idempotencyFinal.purchases.reduce((sum, purchase) => sum + Number(purchase.items[0].quantity), 0),
      pendingQuantity: Number(idempotencyFinal.po.lines[0].orderedQuantity) - Number(idempotencyFinal.po.lines[0].convertedQuantity),
    },
    concurrent: {
      submittedRequests: concurrentResults.length,
      committedRequests: concurrentResults.filter((result) => result.status === 201).length,
      replayStatus: replay.status,
      stock: concurrentState.stock,
      allocatedQuantity: concurrentState.allocations.reduce((sum, allocation) => sum + Number(allocation.quantity), 0),
    },
    normalPurchase: {
      savedWithoutPoId: normalPurchase.poId === undefined,
      editedQuantity: normalEdit.body.data.header.items[0].quantity,
      cancelled: normalPersisted.isActive === false,
      allocations: 0,
      stockAfterCancellation: 280,
    },
    allocationRollback: {
      rejectedStatus: rejectedAllocation.status,
      stockUnchanged: afterRollback.stock === beforeRollback.stock,
      purchaseCountUnchanged: afterRollback.purchases === beforeRollback.purchases,
      journalCountUnchanged: afterRollback.journals === beforeRollback.journals,
      movementCountUnchanged: afterRollback.movements === beforeRollback.movements,
      convertedQuantity: afterRollback.po.lines[0].convertedQuantity,
      allocationCount: afterRollback.allocations,
    },
  }));
});
