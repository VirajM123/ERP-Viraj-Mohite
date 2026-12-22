import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import createPurchaseOrdersRouter, {
  allocatePurchaseOrder,
  releasePurchaseOrderAllocation,
  replacePurchaseOrderAllocation,
} from "../purchaseOrders.js";

test("Purchase Order lifecycle persists without posting stock or financial entries", { timeout: 180000 }, async (t) => {
  const previousConversionSetting = process.env.PURCHASE_ORDER_CONVERSION_ENABLED;
  process.env.PURCHASE_ORDER_CONVERSION_ENABLED = "true";
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "purchaseOrderApiLifecycle", storageEngine: "wiredTiger" },
  });
  let server;

  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (mongoose.connection.readyState) await mongoose.disconnect();
    await replica.stop();
    if (previousConversionSetting === undefined) delete process.env.PURCHASE_ORDER_CONVERSION_ENABLED;
    else process.env.PURCHASE_ORDER_CONVERSION_ENABLED = previousConversionSetting;
  });

  await mongoose.connect(replica.getUri());
  const scope = { distributorId: "PO-TEST-DIST", firmId: "PO-TEST-FIRM" };
  const db = mongoose.connection.db;
  await db.collection("Mas_OtherAccount").insertOne({
    ...scope, accountCode: "SUP-1", accountName: "Synthetic Supplier",
    accountGroup: "SUNDRY CREDITORS", isActive: true,
  });
  await db.collection("Mas_Company").insertOne({
    ...scope, companyCode: "C-1", companyName: "Synthetic Company", isActive: true,
  });
  await db.collection("Mas_Godown").insertOne({
    ...scope, godownCode: "G-1", godownName: "Synthetic Godown", isActive: true,
  });
  await db.collection("Mas_Product").insertOne({
    ...scope, productCode: "P-1", productName: "Synthetic Product",
    companyCode: "C-1", basicUnit: "PCS", boxPack: 1, mrp: 10, gst: 18, isActive: true,
  });
  await db.collection("Mas_Stock").insertOne({ ...scope, ProdCode: "P-1", GDCode: "G-1", Qty: 500 });
  await db.collection("T_Journal").insertOne({ ...scope, sourceType: "BASELINE" });
  await db.collection("T_OtherAccountBalance").insertOne({ ...scope, accountCode: "SUP-1", balance: 75 });
  const baseline = {
    stock: await db.collection("Mas_Stock").findOne(scope),
    journals: await db.collection("T_Journal").countDocuments(scope),
    outstanding: await db.collection("T_OtherAccountBalance").findOne(scope),
  };
  const persistedComparisons = [];
  const snapshot = async label => {
    const record = await db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(id) });
    persistedComparisons.push({
      label,
      convertedQuantity: record.lines[0].convertedQuantity,
      fulfillmentStatus: record.fulfillmentStatus,
      activeAllocationCount: await db.collection("T_PurchaseOrderAllocation").countDocuments({ ...scope, poId: record._id, status: "ACTIVE" }),
      stockQuantity: (await db.collection("Mas_Stock").findOne(scope)).Qty,
      journalCount: await db.collection("T_Journal").countDocuments(scope),
      supplierOutstanding: (await db.collection("T_OtherAccountBalance").findOne(scope)).balance,
    });
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = {
      distributorId: req.get("x-test-distributor") || scope.distributorId,
      firmId: req.get("x-test-firm") || scope.firmId,
      userId: "PO-TEST-USER",
    };
    next();
  });
  const securityRouter = { authorizeRequest: () => (_req, _res, next) => next() };
  app.use("/api", createPurchaseOrdersRouter(securityRouter));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/purchase-orders`;
  const request = async (path, method = "GET", body, extraHeaders = {}) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { ...(body ? { "content-type": "application/json" } : {}), ...extraHeaders },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const payload = {
    poSeries: "PO", poDate: "2026-12-19", supplierCode: "SUP-1",
    companyCode: "C-1", godownCode: "G-1",
    lines: [{
      productCode: "P-1", productName: "forged name", orderedQuantity: 100,
      mrp: 10, purchaseRate: 2, convertedQuantity: 100,
    }],
  };

  const created = await request("", "POST", payload);
  assert.equal(created.status, 201);
  const id = created.body.record._id;
  assert.equal(created.body.record.lines[0].convertedQuantity, 0);
  assert.equal(created.body.record.lines[0].productName, "Synthetic Product");
  assert.equal((await db.collection("Mas_Stock").findOne(scope)).Qty, baseline.stock.Qty);
  assert.equal(await db.collection("T_Journal").countDocuments(scope), baseline.journals);
  assert.deepEqual(await db.collection("T_OtherAccountBalance").findOne(scope), baseline.outstanding);
  await snapshot("PO created, edited, submitted, approved; conversion draft only");
  assert.equal((await request(`/${id}`, "GET", undefined, { "x-test-firm": "OTHER-FIRM" })).status, 404);
  const forgedProduct = await request("", "POST", {
    ...payload, lines: [{ ...payload.lines[0], productCode: "FORGED-PRODUCT" }],
  });
  assert.equal(forgedProduct.status, 400);

  const edited = await request(`/${id}`, "PUT", {
    ...payload, lines: [{ ...payload.lines[0], orderedQuantity: 100, convertedQuantity: 60 }],
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(edited.body.record.revision, 2);
  assert.equal(edited.body.record.lines[0].convertedQuantity, 0);

  assert.equal((await request(`/${id}/approve`, "POST", {})).status, 409);
  const submitted = await request(`/${id}/submit`, "POST", {});
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  assert.equal((await request(`/${id}/approve`, "POST", {})).status, 200);
  const conversionDraft = await request(`/${id}/conversion-draft`);
  assert.equal(conversionDraft.status, 200);
  assert.equal(conversionDraft.body.draft.lines[0].remainingQuantity, 100);
  assert.equal(await db.collection("T_PurchaseOrderAllocation").countDocuments(scope), 0);
  assert.equal((await db.collection("Mas_Stock").findOne(scope)).Qty, baseline.stock.Qty);
  assert.equal(await db.collection("T_Journal").countDocuments(scope), baseline.journals);
  assert.deepEqual(await db.collection("T_OtherAccountBalance").findOne(scope), baseline.outstanding);
  assert.equal((await request(`/${id}/submit`, "POST", {})).status, 409);

  const purchaseRequest = {
    auth: { ...scope, userId: "PO-TEST-USER" },
    body: { supplierCode: "SUP-1", company: "C-1", gdCode: "G-1" },
  };
  const poLineId = conversionDraft.body.draft.lines[0].poLineId;
  const approvedRevision = conversionDraft.body.draft.poRevision;
  const makePurchaseId = () => new mongoose.Types.ObjectId();
  const withTransaction = async (operation) => {
    const session = await mongoose.startSession();
    try {
      return await session.withTransaction(() => operation(session));
    } finally {
      await session.endSession();
    }
  };
  const convert = (purchaseId, quantity) => withTransaction(session => allocatePurchaseOrder({
    req: purchaseRequest, session, purchaseId, poId: id, poRevision: approvedRevision,
    poLineAllocations: [{ poLineId, quantity }],
    purchaseItems: [{ productCode: "P-1", quantity }],
  }));
  const firstPurchaseId = makePurchaseId();
  const secondPurchaseId = makePurchaseId();
  await convert(firstPurchaseId, 60);
  await db.collection("T_Pur_Header").insertOne({ ...scope, _id: firstPurchaseId, poId: id });
  assert.equal((await db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(id) })).lines[0].convertedQuantity, 60);
  await snapshot("first partial allocation 60");
  await convert(secondPurchaseId, 40);
  await db.collection("T_Pur_Header").insertOne({ ...scope, _id: secondPurchaseId, poId: id });
  let persistedPo = await db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(id) });
  assert.equal(persistedPo.lines[0].convertedQuantity, 100);
  assert.equal(persistedPo.fulfillmentStatus, "Fully Purchased");
  await snapshot("second allocation 40");
  await assert.rejects(() => convert(makePurchaseId(), 1), /no longer available for conversion/i);

  await withTransaction(session => releasePurchaseOrderAllocation({
    req: purchaseRequest, session, purchaseId: secondPurchaseId,
  }));
  persistedPo = await db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(id) });
  assert.equal(persistedPo.lines[0].convertedQuantity, 60);
  await snapshot("second allocation reversed");
  await withTransaction(session => replacePurchaseOrderAllocation({
    req: purchaseRequest, session, purchaseId: firstPurchaseId, poId: id,
    poRevision: approvedRevision, purchaseItems: [{ productCode: "P-1", quantity: 80 }],
  }));
  persistedPo = await db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(id) });
  assert.equal(persistedPo.lines[0].convertedQuantity, 80);
  assert.equal(persistedPo.fulfillmentStatus, "Partially Purchased");
  await snapshot("first Purchase allocation edited from 60 to 80");
  await convert(makePurchaseId(), 20);
  persistedPo = await db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(id) });
  assert.equal(persistedPo.lines[0].convertedQuantity, 100);
  assert.equal(persistedPo.fulfillmentStatus, "Fully Purchased");

  const concurrentCreated = await request("", "POST", payload);
  const concurrentId = concurrentCreated.body.record._id;
  assert.equal((await request(`/${concurrentId}/submit`, "POST", {})).status, 200);
  assert.equal((await request(`/${concurrentId}/approve`, "POST", {})).status, 200);
  const concurrentPo = await request(`/${concurrentId}/conversion-draft`);
  const concurrentLineId = concurrentPo.body.draft.lines[0].poLineId;
  const concurrentPurchaseRequest = {
    auth: purchaseRequest.auth,
    body: purchaseRequest.body,
  };
  const concurrentConvert = purchaseId => withTransaction(session => allocatePurchaseOrder({
    req: concurrentPurchaseRequest,
    session,
    purchaseId,
    poId: concurrentId,
    poRevision: concurrentPo.body.draft.poRevision,
    poLineAllocations: [{ poLineId: concurrentLineId, quantity: 80 }],
    purchaseItems: [{ productCode: "P-1", quantity: 80 }],
  }));
  const concurrentResults = await Promise.allSettled([
    concurrentConvert(makePurchaseId()),
    concurrentConvert(makePurchaseId()),
  ]);
  assert.equal(concurrentResults.filter(result => result.status === "fulfilled").length, 1);
  const concurrentPersisted = await db.collection("T_PurchaseOrder").findOne({
    _id: new mongoose.Types.ObjectId(concurrentId),
  });
  assert.ok(concurrentPersisted.lines[0].convertedQuantity <= 100);
  assert.equal(concurrentPersisted.lines[0].convertedQuantity, 80);
  await db.collection("Mas_Product").updateOne({ ...scope, productCode: "P-1" }, { $set: { boxPack: 24, inboxPack: 1 } });
  const boxOrder = await request("", "POST", { ...payload, lines: [{ productCode: "P-1", mrp: 10, unit: "BOX", pack: "24", orderedQuantity: 10, freeQuantity: 2, purchaseRate: 40 }] });
  assert.equal(boxOrder.status, 201, JSON.stringify(boxOrder.body));
  const boxId = boxOrder.body.record._id;
  assert.equal(boxOrder.body.record.lines[0].orderedBasicQuantity, 240);
  assert.equal(boxOrder.body.record.lines[0].freeBasicQuantity, 48);
  assert.equal((await request(`/${boxId}/submit`, "POST", {})).status, 200);
  assert.equal((await request(`/${boxId}/approve`, "POST", {})).status, 200);
  const boxDraft = (await request(`/${boxId}/conversion-draft`)).body.draft;
  const boxLineId = boxDraft.lines[0].poLineId;
  const boxConvert = (purchaseId, paid, free, unit, factor) => withTransaction(session => allocatePurchaseOrder({
    req: purchaseRequest, session, purchaseId, poId: boxId, poRevision: boxDraft.poRevision,
    poLineAllocations: [{ poLineId: boxLineId, paidBasicQuantity: paid * factor, freeBasicQuantity: free * factor }],
    purchaseItems: [{ productCode: "P-1", poLineId: boxLineId, unitId: unit, quantity: paid, free }],
  }));
  const boxFirstId = makePurchaseId();
  const boxSecondId = makePurchaseId();
  await boxConvert(boxFirstId, 4, 1, "BOX", 24);
  let boxPersisted = await db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(boxId) });
  assert.equal(boxPersisted.lines[0].convertedPaidQuantity, 96);
  assert.equal(boxPersisted.lines[0].convertedFreeQuantity, 24);
  assert.equal(boxPersisted.fulfillmentStatus, "Partially Purchased");
  await assert.rejects(() => boxConvert(makePurchaseId(), 6, 2, "BOX", 24), /remaining paid or free/i);
  await boxConvert(boxSecondId, 144, 24, "PCS", 1);
  boxPersisted = await db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(boxId) });
  assert.equal(boxPersisted.fulfillmentStatus, "Fully Purchased");
  await withTransaction(session => releasePurchaseOrderAllocation({ req: purchaseRequest, session, purchaseId: boxSecondId }));
  boxPersisted = await db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(boxId) });
  assert.equal(boxPersisted.lines[0].convertedPaidQuantity, 96);
  assert.equal(boxPersisted.lines[0].convertedFreeQuantity, 24);
  assert.equal(boxPersisted.fulfillmentStatus, "Partially Purchased");
  await boxConvert(makePurchaseId(), 6, 0, "BOX", 24);
  boxPersisted = await db.collection("T_PurchaseOrder").findOne({ _id: new mongoose.Types.ObjectId(boxId) });
  assert.equal(boxPersisted.fulfillmentStatus, "Partially Purchased", "all paid units do not satisfy outstanding free units");
  const operationId = "c5ecfa54-13af-4d45-81af-6650cd77a110";
  const keyed = await request("", "POST", payload, { "Idempotency-Key": operationId });
  assert.equal(keyed.status, 201);
  const replay = await request("", "POST", payload, { "Idempotency-Key": operationId });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.record._id, keyed.body.record._id);
  assert.equal((await request(`/save-status/${operationId}`)).body.record._id, keyed.body.record._id);
  assert.equal((await request("", "POST", { ...payload, narration: "changed" }, { "Idempotency-Key": operationId })).status, 409);
  const concurrentKey = "c5ecfa54-13af-4d45-81af-6650cd77a111";
  const concurrentSaves = await Promise.all([
    request("", "POST", payload, { "Idempotency-Key": concurrentKey }),
    request("", "POST", payload, { "Idempotency-Key": concurrentKey }),
  ]);
  assert.deepEqual(concurrentSaves.map(result => result.status).sort(), [200, 201]);
  assert.equal(concurrentSaves[0].body.record._id, concurrentSaves[1].body.record._id);
  const invalidNumeric = await request("", "POST", { ...payload, lines: [{ ...payload.lines[0], mrp: -1 }] });
  assert.equal(invalidNumeric.status, 400);
  const invalidRate = await request("", "POST", { ...payload, lines: [{ ...payload.lines[0], purchaseRate: "not a number" }] });
  assert.equal(invalidRate.status, 400);
  const priorFlag = process.env.PURCHASE_ORDER_CONVERSION_ENABLED;
  delete process.env.PURCHASE_ORDER_CONVERSION_ENABLED;
  assert.equal((await request(`/${id}/conversion-draft`)).status, 409);
  process.env.PURCHASE_ORDER_CONVERSION_ENABLED = "invalid";
  assert.equal((await request(`/${id}/conversion-draft`)).status, 409);
  process.env.PURCHASE_ORDER_CONVERSION_ENABLED = priorFlag;
  console.log("PO_PERSISTED_COMPARISONS", JSON.stringify({
    baseline: {
      stockQuantity: baseline.stock.Qty,
      journalCount: baseline.journals,
      supplierOutstanding: baseline.outstanding.balance,
    },
    primaryOrder: persistedComparisons,
    finalPrimaryOrder: {
      convertedQuantity: persistedPo.lines[0].convertedQuantity,
      pendingQuantity: Math.max(0, persistedPo.lines[0].orderedQuantity - persistedPo.lines[0].convertedQuantity),
      fulfillmentStatus: persistedPo.fulfillmentStatus,
    },
    concurrentOrder: {
      requestedTotal: 160,
      committedQuantity: concurrentPersisted.lines[0].convertedQuantity,
      fulfillmentStatus: concurrentPersisted.fulfillmentStatus,
    },
  }));
});
