import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import createPurchaseOrdersRouter, { allocatePurchaseOrder } from "../purchaseOrders.js";
import { isPurchaseOrderExpired } from "../../shared/purchaseOrderExpiry.js";

test("Purchase Order expires only after its Expected Delivery business date", () => {
  assert.equal(isPurchaseOrderExpired("2026-12-20", "2026-12-21"), true);
  assert.equal(isPurchaseOrderExpired("2026-12-21", "2026-12-21"), false);
  assert.equal(isPurchaseOrderExpired("2026-12-22", "2026-12-21"), false);
});

test("missing and invalid Expected Delivery dates do not expire existing Purchase Orders", () => {
  assert.equal(isPurchaseOrderExpired("", "2026-12-21"), false);
  assert.equal(isPurchaseOrderExpired("2026-02-30", "2026-12-21"), false);
  assert.equal(isPurchaseOrderExpired("2026-12-20", "not-a-date"), false);
});

test("expired Purchase Orders are blocked by conversion APIs and allocation", { timeout: 60000 }, async (t) => {
  const previousConversionSetting = process.env.PURCHASE_ORDER_CONVERSION_ENABLED;
  process.env.PURCHASE_ORDER_CONVERSION_ENABLED = "true";
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "purchaseOrderExpiry", storageEngine: "wiredTiger" },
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
  const scope = { distributorId: "EXPIRY-TEST-DIST", firmId: "EXPIRY-TEST-FIRM" };
  await mongoose.connection.db.collection("Mas_Company").insertOne({ ...scope, companyCode: "C-1", companyName: "Test Company", isActive: true });
  await mongoose.connection.db.collection("Mas_Product").insertOne({ ...scope, productCode: "P-1", productName: "Test Product", companyCode: "C-1", basicUnit: "PCS", mrp: 10, isActive: true });
  const poId = new mongoose.Types.ObjectId();
  await mongoose.connection.db.collection("T_PurchaseOrder").insertOne({
    ...scope,
    _id: poId,
    poSeries: "PO",
    poNumber: 1,
    companyCode: "C-1",
    godownCode: "G-1",
    expectedDeliveryDate: "2000-01-01",
    approvalStatus: "Approved",
    fulfillmentStatus: "Not Purchased",
    allocationVersion: 1,
    revision: 1,
    lines: [{
      poLineId: "PO-LINE-1",
      productCode: "P-1",
      mrp: 10,
      orderedBasicQuantity: 10,
      freeBasicQuantity: 0,
      convertedPaidQuantity: 0,
      convertedFreeQuantity: 0,
      unitFactor: 1,
    }],
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { ...scope, userId: "EXPIRY-TEST-USER" };
    next();
  });
  app.use("/api", createPurchaseOrdersRouter({
    authorizeRequest: () => (_req, _res, next) => next(),
  }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}/api/purchase-orders`;
  for (const path of [`/${poId}/conversion-draft`, "/by-reference/1/conversion-draft"]) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 409);
    assert.match((await response.json()).message, /expired/i);
  }

  await assert.rejects(() => allocatePurchaseOrder({
    req: {
      auth: { ...scope, userId: "EXPIRY-TEST-USER" },
      body: {},
    },
    session: null,
    purchaseId: new mongoose.Types.ObjectId(),
    poId: String(poId),
    poRevision: 1,
    poLineAllocations: [],
    purchaseItems: [],
  }), error => error.statusCode === 409 && /expired/i.test(error.message));
});
