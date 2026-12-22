import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import createPurchaseOrdersRouter, {
  allocatePurchaseOrder,
  authorizeLinkedPurchaseOrderMutation,
  releasePurchaseOrderAllocation,
  replacePurchaseOrderAllocation,
} from "../purchaseOrders.js";

test("disabled PO conversion blocks new conversions but permits persisted PO allocation maintenance", { timeout: 60000 }, async (t) => {
  const previousConversionSetting = process.env.PURCHASE_ORDER_CONVERSION_ENABLED;
  const previousGrnSetting = process.env.GRN_ENABLED;
  process.env.PURCHASE_ORDER_CONVERSION_ENABLED = "false";
  process.env.GRN_ENABLED = "false";
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "purchaseOrderLinkedMaintenance", storageEngine: "wiredTiger" },
  });
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (mongoose.connection.readyState) await mongoose.disconnect();
    await replica.stop();
    if (previousConversionSetting === undefined) delete process.env.PURCHASE_ORDER_CONVERSION_ENABLED;
    else process.env.PURCHASE_ORDER_CONVERSION_ENABLED = previousConversionSetting;
    if (previousGrnSetting === undefined) delete process.env.GRN_ENABLED;
    else process.env.GRN_ENABLED = previousGrnSetting;
  });

  await mongoose.connect(replica.getUri());
  const scope = { distributorId: "MAINTENANCE-TEST-DIST", firmId: "MAINTENANCE-TEST-FIRM" };
  const poId = new mongoose.Types.ObjectId();
  const purchaseId = new mongoose.Types.ObjectId();
  const unlinkedPurchaseId = new mongoose.Types.ObjectId();
  const grnId = new mongoose.Types.ObjectId();
  const line = {
    poLineId: "PO-LINE-1", productCode: "P-1", basicUnit: "PCS", unit: "PCS",
    orderedQuantity: 100, freeQuantity: 0, orderedBasicQuantity: 100, freeBasicQuantity: 0,
    convertedQuantity: 60, convertedPaidQuantity: 60, convertedFreeQuantity: 0, unitFactor: 1,
  };
  await mongoose.connection.db.collection("T_PurchaseOrder").insertOne({
    ...scope, _id: poId, poSeries: "PO", poNumber: 1, approvalStatus: "Approved",
    fulfillmentStatus: "Partially Purchased", allocationVersion: 1, revision: 1,
    supplierCode: "SUP-1", companyCode: "C-1", companyName: "Company", godownCode: "G-1",
    lines: [line],
  });
  await mongoose.connection.db.collection("T_Pur_Header").insertMany([
    { ...scope, _id: purchaseId, poId: String(poId), grnId: String(grnId), poRevision: 42 },
    { ...scope, _id: unlinkedPurchaseId },
  ]);
  await mongoose.connection.db.collection("T_PurchaseOrderAllocation").insertOne({
    ...scope, poId, purchaseId, poLineId: line.poLineId, productCode: line.productCode,
    quantity: 60, paidBasicQuantity: 60, freeBasicQuantity: 0, status: "ACTIVE",
  });

  const req = {
    auth: { ...scope, userId: "MAINTENANCE-TEST-USER" },
    body: { ...scope, supplierCode: "SUP-1", company: "C-1", gdCode: "G-1" },
  };
  const withTransaction = async operation => {
    const session = await mongoose.startSession();
    try {
      return await session.withTransaction(() => operation(session));
    } finally {
      await session.endSession();
    }
  };

  await assert.rejects(() => allocatePurchaseOrder({
    req, session: null, purchaseId: new mongoose.Types.ObjectId(), poId: String(poId), poRevision: 1,
    poLineAllocations: [{ poLineId: line.poLineId, paidBasicQuantity: 1, freeBasicQuantity: 0 }],
    purchaseItems: [{ productCode: "P-1", quantity: 1 }],
  }), /Purchase Order conversion is disabled/);

  await withTransaction(session => replacePurchaseOrderAllocation({
    req, session, purchaseId, poRevision: 42,
    purchaseItems: [{ productCode: "P-1", quantity: 50 }],
  }));
  let persistedPo = await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ ...scope, _id: poId });
  assert.equal(persistedPo.lines[0].convertedPaidQuantity, 50);
  assert.equal(persistedPo.fulfillmentStatus, "Partially Purchased");
  assert.equal(await mongoose.connection.db.collection("T_PurchaseOrderAllocation").countDocuments({ ...scope, purchaseId, status: "ACTIVE", paidBasicQuantity: 50 }), 1);
  assert.equal(String((await mongoose.connection.db.collection("T_Pur_Header").findOne({ ...scope, _id: purchaseId })).poId), String(poId));

  await withTransaction(session => releasePurchaseOrderAllocation({ req, session, purchaseId }));
  persistedPo = await mongoose.connection.db.collection("T_PurchaseOrder").findOne({ ...scope, _id: poId });
  assert.equal(persistedPo.lines[0].convertedPaidQuantity, 0);
  assert.equal(persistedPo.fulfillmentStatus, "Not Purchased");
  assert.equal(await mongoose.connection.db.collection("T_PurchaseOrderAllocation").countDocuments({ ...scope, purchaseId, status: "ACTIVE" }), 0);

  const securityResult = async (id, body) => {
    let nextCalled = false;
    let statusCode = 200;
    let responseBody;
    const response = {
      status(code) { statusCode = code; return this; },
      json(value) { responseBody = value; return this; },
    };
    await authorizeLinkedPurchaseOrderMutation({
      params: { id: String(id) }, auth: req.auth, body: { ...scope, ...body },
    }, response, () => { nextCalled = true; });
    return { nextCalled, statusCode, responseBody };
  };
  assert.equal((await securityResult(unlinkedPurchaseId, {})).nextCalled, true);
  assert.equal((await securityResult(unlinkedPurchaseId, { poId: String(poId) })).statusCode, 409);
  assert.equal((await securityResult(unlinkedPurchaseId, { grnId: String(grnId) })).statusCode, 409);
  assert.equal((await securityResult(purchaseId, { poId: String(poId) })).nextCalled, true);
  assert.equal((await securityResult(purchaseId, { poId: String(poId), grnId: "different-grn" })).statusCode, 403);

  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => { request.auth = req.auth; next(); });
  app.use("/api", createPurchaseOrdersRouter({ authorizeRequest: () => (_request, _response, next) => next() }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/purchase-orders/${poId}/conversion-draft`);
  assert.equal(response.status, 409);
  assert.match((await response.json()).message, /Purchase Order conversion is disabled/);
});
