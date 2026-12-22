import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import createGrnRouter from "../grn.js";
import { allocateGrnPurchase } from "../grnPurchase.js";

test("isolated GRN lookup enforces master filters and expiry while invoice capacity is atomic", { timeout: 120000 }, async (t) => {
  const previousGrnSetting = process.env.GRN_ENABLED;
  process.env.GRN_ENABLED = "true";
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "grnProcurement", storageEngine: "wiredTiger" },
  });
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (mongoose.connection.readyState) await mongoose.disconnect();
    await replica.stop();
    if (previousGrnSetting === undefined) delete process.env.GRN_ENABLED;
    else process.env.GRN_ENABLED = previousGrnSetting;
  });

  await mongoose.connect(replica.getUri());
  const tenant = { distributorId: "GRN-TEST-DIST", firmId: "GRN-TEST-FIRM" };
  await mongoose.connection.collection("Mas_Company").insertOne({ ...tenant, companyCode: "CO-1", companyName: "Test Company", isActive: true });
  await mongoose.connection.collection("Mas_Product").insertOne({ ...tenant, productCode: "P-1", productName: "Test Product", companyCode: "CO-1", basicUnit: "PCS", mrp: 10, isActive: true });
  const poId = new mongoose.Types.ObjectId();
  const expiredPoId = new mongoose.Types.ObjectId();
  const fullPoId = new mongoose.Types.ObjectId();
  const draftPoId = new mongoose.Types.ObjectId();
  const otherTenantPoId = new mongoose.Types.ObjectId();
  const line = (overrides = {}) => ({
    poLineId: "PO-LINE-1",
    productCode: "P-1",
    productName: "Test Product",
    mrp: 10,
    basicUnit: "PCS",
    unit: "PCS",
    unitFactor: 1,
    orderedBasicQuantity: 100,
    freeBasicQuantity: 10,
    receivedPaidBasicQuantity: 20,
    receivedFreeBasicQuantity: 2,
    convertedPaidQuantity: 0,
    convertedFreeQuantity: 0,
    ...overrides,
  });
  const po = (id, series, number, fields = {}) => ({
    ...tenant,
    _id: id,
    poSeries: series,
    poNumber: number,
    poDate: "2026-12-01",
    expectedDeliveryDate: "2099-12-31",
    supplierCode: "SUP-1",
    supplierName: "Test Supplier",
    companyCode: "CO-1",
    companyName: "Test Company",
    godownCode: "GD-1",
    godownName: "Test Godown",
    approvalStatus: "Approved",
    fulfillmentStatus: "Not Purchased",
    allocationVersion: 1,
    revision: 1,
    lines: [line()],
    ...fields,
  });
  await mongoose.connection.collection("T_PurchaseOrder").insertMany([
    po(poId, "PO", 2),
    po(expiredPoId, "PO", 3, { expectedDeliveryDate: "2000-01-01" }),
    po(fullPoId, "PO", 4, {
      lines: [line({ receivedPaidBasicQuantity: 100, receivedFreeBasicQuantity: 10 })],
    }),
    po(draftPoId, "PO", 5, { approvalStatus: "Draft" }),
    { ...po(otherTenantPoId, "PO", 6), distributorId: "OTHER-DIST" },
  ]);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { ...tenant, userId: "GRN-TEST-USER" };
    next();
  });
  app.use("/api", createGrnRouter({
    authorizeRequest: () => (_req, _res, next) => next(),
  }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/grns`;
  const lookup = async (query) => {
    const response = await fetch(`${baseUrl}/eligible-purchase-orders?${new URLSearchParams(query)}`);
    return { response, body: await response.json() };
  };

  const filtered = await lookup({ supplierCode: "SUP-1", companyCode: "CO-1", godownCode: "GD-1" });
  assert.equal(filtered.response.status, 200);
  assert.deepEqual(filtered.body.records.map(record => String(record._id)), [String(poId)]);

  const direct = await lookup({ poReference: "PO/2" });
  assert.equal(direct.response.status, 200);
  assert.equal(String(direct.body.records[0]._id), String(poId));

  const mismatch = await lookup({ poReference: "PO/2", companyCode: "CO-OTHER" });
  assert.equal(mismatch.response.status, 409);
  assert.equal(mismatch.body.code, "MASTER_FILTER_MISMATCH");

  const expired = await lookup({ poReference: "PO/3" });
  assert.equal(expired.response.status, 409);
  assert.equal(expired.body.code, "PO_EXPIRED");

  const full = await lookup({ poReference: "PO/4" });
  assert.equal(full.response.status, 409);
  assert.equal(full.body.code, "NO_RECEIPT_CAPACITY");

  const unapproved = await lookup({ poReference: "PO/5" });
  assert.equal(unapproved.response.status, 409);
  assert.equal(unapproved.body.code, "PO_NOT_APPROVED");

  const foreignTenant = await lookup({ poReference: "PO/6" });
  assert.equal(foreignTenant.response.status, 404);
  assert.equal(foreignTenant.body.code, "PO_NOT_FOUND");

  const foreignGrnId = new mongoose.Types.ObjectId();
  await mongoose.connection.collection("T_GRN").insertOne({
    distributorId: "OTHER-DIST",
    firmId: "OTHER-FIRM",
    _id: foreignGrnId,
    grnNo: 90000,
    series: "GRN",
    poId: otherTenantPoId,
    status: "Approved",
    receiptDate: "2026-12-01",
  });
  const foreignGrnDetails = await fetch(`${baseUrl}/${foreignGrnId}`);
  const foreignGrnDraft = await fetch(`${baseUrl}/${foreignGrnId}/purchase-draft`);
  assert.equal(foreignGrnDetails.status, 404);
  assert.equal(foreignGrnDraft.status, 404);

  const grnCountBeforeTampering = await mongoose.connection.collection("T_GRN").countDocuments(tenant);
  const allocationCountBeforeTampering = await mongoose.connection.collection("T_GRNReceiptAllocation").countDocuments(tenant);
  const foreignPoTampering = await fetch(baseUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      distributorId: "OTHER-DIST",
      firmId: "OTHER-FIRM",
      poId: String(otherTenantPoId),
      lines: [{ poLineId: "PO-LINE-1", paidBasicQuantity: 1, freeBasicQuantity: 0 }],
    }),
  });
  assert.equal(foreignPoTampering.status, 409);
  const foreignLineTampering = await fetch(baseUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      distributorId: "OTHER-DIST",
      firmId: "OTHER-FIRM",
      poId: String(poId),
      lines: [{ poLineId: "FOREIGN-PO-LINE", paidBasicQuantity: 1, freeBasicQuantity: 0 }],
    }),
  });
  assert.equal(foreignLineTampering.status, 400);
  assert.equal(await mongoose.connection.collection("T_GRN").countDocuments(tenant), grnCountBeforeTampering);
  assert.equal(await mongoose.connection.collection("T_GRNReceiptAllocation").countDocuments(tenant), allocationCountBeforeTampering);

  const grnId = new mongoose.Types.ObjectId();
  await mongoose.connection.collection("T_GRN").insertOne({
    ...tenant,
    _id: grnId,
    grnNo: 90001,
    series: "GRN",
    poId: expiredPoId,
    status: "Approved",
    receiptDate: "1999-12-31",
  });
  await mongoose.connection.collection("T_GRNReceiptAllocation").insertOne({
    ...tenant,
    grnId,
    poId: expiredPoId,
    poLineId: "PO-LINE-1",
    paidBasicQuantity: 5,
    freeBasicQuantity: 0,
    invoicedPaidBasicQuantity: 0,
    invoicedFreeBasicQuantity: 0,
  });
  const priorReceiptDraft = await fetch(`${baseUrl}/${grnId}/purchase-draft`);
  assert.equal(priorReceiptDraft.status, 200);
  assert.equal((await priorReceiptDraft.json()).success, true);

  const lateGrnId = new mongoose.Types.ObjectId();
  await mongoose.connection.collection("T_GRN").insertOne({
    ...tenant,
    _id: lateGrnId,
    grnNo: 90002,
    series: "GRN",
    poId: expiredPoId,
    status: "Approved",
    receiptDate: "2001-01-01",
  });
  await mongoose.connection.collection("T_GRNReceiptAllocation").insertOne({
    ...tenant,
    grnId: lateGrnId,
    poId: expiredPoId,
    poLineId: "PO-LINE-1",
    paidBasicQuantity: 5,
    freeBasicQuantity: 0,
    invoicedPaidBasicQuantity: 0,
    invoicedFreeBasicQuantity: 0,
  });
  const lateReceiptDraft = await fetch(`${baseUrl}/${lateGrnId}/purchase-draft`);
  assert.equal(lateReceiptDraft.status, 409);

  const purchaseGrnId = new mongoose.Types.ObjectId();
  await mongoose.connection.collection("T_GRN").insertOne({
    ...tenant,
    _id: purchaseGrnId,
    grnNo: 90003,
    series: "GRN",
    poId,
    status: "Approved",
    receiptDate: "2026-12-01",
  });
  await mongoose.connection.collection("T_GRNReceiptAllocation").insertOne({
    ...tenant,
    grnId: purchaseGrnId,
    poId,
    poLineId: "PO-LINE-1",
    paidBasicQuantity: 100,
    freeBasicQuantity: 0,
    invoicedPaidBasicQuantity: 0,
    invoicedFreeBasicQuantity: 0,
  });

  const allocate = async (purchaseId) => {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(() => allocateGrnPurchase({
        req: { auth: { ...tenant }, body: { poId: String(poId) } },
        session,
        purchaseId,
        purchaseItems: [{ poLineId: "PO-LINE-1", productCode: "P-1", unit: "PCS", quantity: 60, free: 0 }],
        grnId: purchaseGrnId,
        grnLineAllocations: [{ poLineId: "PO-LINE-1", paidBasicQuantity: 60, freeBasicQuantity: 0 }],
      }));
      return true;
    } catch {
      return false;
    } finally {
      await session.endSession();
    }
  };
  const results = await Promise.all([
    allocate(new mongoose.Types.ObjectId()),
    allocate(new mongoose.Types.ObjectId()),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  const finalAllocation = await mongoose.connection.collection("T_GRNReceiptAllocation").findOne({
    ...tenant,
    grnId: purchaseGrnId,
    poLineId: "PO-LINE-1",
  });
  assert.equal(finalAllocation.invoicedPaidBasicQuantity, 60);
  assert.equal(await mongoose.connection.collection("T_GRNPurchaseLink").countDocuments({
    ...tenant,
    grnId: purchaseGrnId,
    status: "Active",
  }), 1);
});
