import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { authenticateApi, issueAccessToken } from "../auth.js";
import createSecuritySetupRouter from "../securitySetup.js";
import createPurchaseOrdersRouter, {
  authorizeLinkedPurchaseOrderConversion,
} from "../purchaseOrders.js";
import XLSX from "xlsx-js-style";
import {
  buildPurchaseOrderOutput,
  createPurchaseOrderExcel,
  createPurchaseOrderPdf,
} from "../../src/utils/purchaseOrderOutput.js";

test("Purchase Order print and export documents contain calculated transaction data", async () => {
  const output = buildPurchaseOrderOutput({
    poSeries: "PO",
    poNumber: "00012",
    poDate: "2026-12-19",
    supplierName: "Synthetic Supplier",
    companyName: "Synthetic Company",
    godownName: "Synthetic Godown",
    approvalStatus: "Approved",
    fulfillmentStatus: "Not Purchased",
    lines: [{
      productCode: "PROD-1",
      productName: "Synthetic Product",
      unit: "PCS",
      orderedQuantity: 2,
      purchaseRate: 10,
      discountPercent: 5,
      gstRate: 18,
    }],
  }, "Synthetic Firm");

  assert.equal(output.title, "PURCHASE ORDER");
  assert.deepEqual(output.lines[0], {
    "Sl. No.": 1,
    "Product Code": "PROD-1",
    Product: "Synthetic Product",
    Unit: "PCS",
    Pack: "",
    "Stock Units / Order Unit": 1,
    "Batch Reference": "",
    MRP: 0,
    "Ordered Qty": 2,
    "Free Qty": 0,
    "Purchased Qty": 0,
    "Purchased Free Qty": 0,
    "Pending Qty": 2,
    "Pending Free Qty": 0,
    "Purchase Rate": 10,
    "Discount %": 5,
    "Discount Amount": 1,
    "GST %": 18,
    "Taxable Amount": 19,
    "Estimated GST": 3.42,
    "Estimated Amount": 22.42,
  });

  const excel = await createPurchaseOrderExcel(output);
  const workbook = XLSX.read(excel, { type: "array" });
  const summaryRows = XLSX.utils.sheet_to_json(workbook.Sheets["Purchase Order"], { header: 1 });
  const lineRows = XLSX.utils.sheet_to_json(workbook.Sheets["Order Lines"], { header: 1 });
  assert.equal(summaryRows[0][0], "PURCHASE ORDER");
  assert.ok(summaryRows.some((row) => row[0] === "Estimated Order Total" && row[1] === 22.42));
  assert.equal(lineRows[1][1], "PROD-1");

  const pdf = Buffer.from(await createPurchaseOrderPdf(output));
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.ok(pdf.includes(Buffer.from("PURCHASE ORDER")));
  assert.ok(pdf.includes(Buffer.from("PROD-1")));
  const packed = buildPurchaseOrderOutput({ poSeries: "PO", poNumber: 13, lines: [{
    productCode: "PROD-1", productName: "Synthetic Product", unit: "BOX", boxPack: 24, unitFactor: 24,
    batchNo: "PROPOSED", orderedQuantity: 10, freeQuantity: 2,
    convertedPaidQuantity: 144, convertedFreeQuantity: 24, purchaseRate: 100,
  }] }, "Synthetic Firm");
  assert.equal(packed.lines[0]["Purchased Qty"], 6);
  assert.equal(packed.lines[0]["Purchased Free Qty"], 1);
  assert.equal(packed.lines[0]["Pending Qty"], 4);
  assert.equal(packed.lines[0]["Pending Free Qty"], 1);
  assert.equal(packed.lines[0]["Batch Reference"], "PROPOSED");
});

const grant = (operation, action) => ({
  [operation]: {
    view: action === "view",
    add: action === "add",
    edit: action === "edit",
    delete: action === "delete",
    print: action === "print",
    export: action === "export",
  },
});

test("Purchase Order routes use real JWT authentication and operation permissions", { timeout: 180000 }, async (t) => {
  const previousJwtSecret = process.env.JWT_SECRET;
  const previousConversionSetting = process.env.PURCHASE_ORDER_CONVERSION_ENABLED;
  process.env.JWT_SECRET = "purchase-order-auth-integration-secret-2026";
  process.env.PURCHASE_ORDER_CONVERSION_ENABLED = "false";
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "purchaseOrderAuthorization", storageEngine: "wiredTiger" },
  });
  let server;

  t.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.readyState) await mongoose.disconnect();
    await replica.stop();
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwtSecret;
    if (previousConversionSetting === undefined) delete process.env.PURCHASE_ORDER_CONVERSION_ENABLED;
    else process.env.PURCHASE_ORDER_CONVERSION_ENABLED = previousConversionSetting;
  });

  await mongoose.connect(replica.getUri());
  const db = mongoose.connection.db;
  const scope = { distributorId: "PO-AUTH-DIST", firmId: "PO-AUTH-FIRM" };
  const User = mongoose.models.Mas_User || mongoose.model(
    "Mas_User",
    new mongoose.Schema({}, { strict: false, collection: "Mas_User" }),
  );
  const makeUser = async ({
    userId,
    distributorId = scope.distributorId,
    firmId = scope.firmId,
    permissions,
  }) => {
    const user = {
      _id: new mongoose.Types.ObjectId(),
      userId,
      userName: userId,
      role: "USER",
      isActive: true,
      distributorId,
      firmId,
      sessionVersion: 0,
    };
    await db.collection("Mas_User").insertOne(user);
    if (permissions) {
      await db.collection("Mas_SecuritySetup").insertOne({
        distributorId,
        firmId,
        userId,
        isActive: true,
        permissions: { vouchers: permissions },
      });
    }
    return issueAccessToken(user, "LOGIN");
  };
  const makerToken = await makeUser({ userId: "po-maker" });
  const approverToken = await makeUser({
    userId: "po-approver",
    permissions: {
      PURCHASE_ORDER_VIEW: { view: true },
      PURCHASE_ORDER_APPROVE: { edit: true },
    },
  });
  const otherTenantToken = await makeUser({
    userId: "po-other-tenant",
    firmId: "PO-OTHER-FIRM",
    permissions: { PURCHASE_ORDER_VIEW: { view: true } },
  });
  const otherDistributorScope = {
    distributorId: "PO-OTHER-DIST",
    firmId: "PO-OTHER-FIRM",
  };
  const otherDistributorToken = await makeUser({
    userId: "po-other-distributor",
    ...otherDistributorScope,
    permissions: {
      PURCHASE_ORDER_VIEW: { view: true },
      PURCHASE_ORDER_ADD: { add: true },
    },
  });
  const guardToken = await makeUser({
    userId: "po-tenant-guard",
    permissions: {
      ...grant("PURCHASE_ORDER_VIEW", "view"),
      ...grant("PURCHASE_ORDER_ADD", "add"),
      ...grant("PURCHASE_ORDER_EDIT", "edit"),
      ...grant("PURCHASE_ORDER_SUBMIT", "edit"),
      ...grant("PURCHASE_ORDER_APPROVE", "edit"),
      ...grant("PURCHASE_ORDER_REJECT", "edit"),
      ...grant("PURCHASE_ORDER_CANCEL", "delete"),
      ...grant("PURCHASE_ORDER_CLOSE", "edit"),
      PURCHASE_ORDER_CONVERT: { view: true, add: true },
      PURCHASE_ORDER_PRINT: { print: true },
      PURCHASE_ORDER_EXPORT: { export: true },
      PURCHASE: { add: true },
    },
  });
  const noPurchasePermissionToken = await makeUser({
    userId: "po-no-purchase-permission",
    permissions: { PURCHASE_ORDER_VIEW: { view: true } },
  });
  const { insertedId: supplierId } = await db.collection("Mas_OtherAccount").insertOne({
    ...scope,
    accountCode: "SUP-AUTH",
    accountName: "Synthetic Auth Supplier",
    accountGroup: "SUNDRY CREDITORS",
    isActive: true,
  });
  await db.collection("Mas_Company").insertOne({
    ...scope, companyCode: "COMP-AUTH", companyName: "Synthetic Auth Company", isActive: true,
  });
  await db.collection("Mas_Godown").insertOne({
    ...scope, godownCode: "GOD-AUTH", godownName: "Synthetic Auth Godown", isActive: true,
  });
  await db.collection("Mas_Product").insertOne({
    ...scope,
    productCode: "PROD-AUTH",
    productName: "Synthetic Auth Product",
    companyCode: "COMP-AUTH",
    basicUnit: "PCS",
    mrp: 10,
    boxPack: 1,
    gst: 18,
    isActive: true,
  });
  await db.collection("Mas_Register").insertOne({
    ...scope,
    userName: "po-output-fixture",
    firmCode: "PO-AUTH",
    firmName: "Synthetic Auth Firm",
  });
  await db.collection("Mas_OtherAccount").insertOne({
    ...otherDistributorScope,
    accountCode: "SUP-OTHER",
    accountName: "Other Distributor Supplier",
    accountGroup: "SUNDRY CREDITORS",
    isActive: true,
  });
  await db.collection("Mas_Company").insertOne({
    ...otherDistributorScope,
    companyCode: "COMP-OTHER",
    companyName: "Other Distributor Company",
    isActive: true,
  });
  await db.collection("Mas_Godown").insertOne({
    ...otherDistributorScope,
    godownCode: "GOD-OTHER",
    godownName: "Other Distributor Godown",
    isActive: true,
  });
  await db.collection("Mas_Product").insertOne({
    ...otherDistributorScope,
    productCode: "PROD-OTHER",
    productName: "Other Distributor Product",
    companyCode: "COMP-OTHER",
    basicUnit: "PCS",
    mrp: 10,
    boxPack: 1,
    gst: 18,
    isActive: true,
  });

  const securityRouter = createSecuritySetupRouter(User);
  const app = express();
  app.use(express.json());
  app.use(authenticateApi);
  app.use("/api", createPurchaseOrdersRouter(securityRouter));
  app.post(
    "/api/purchase",
    securityRouter.authorizeRequest("VOUCHERS", "PURCHASE", "add"),
    authorizeLinkedPurchaseOrderConversion(securityRouter),
    (_req, res) => res.status(201).json({ success: true }),
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/purchase-orders`;
  const request = async (path, token, method = "GET", body) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const updatePermissions = async (userId, nextPermissions) => {
    await db.collection("Mas_SecuritySetup").updateOne(
      { ...scope, userId },
      {
        $set: { permissions: { vouchers: nextPermissions } },
        $setOnInsert: { isActive: true, role: "USER", firmName: "Synthetic Auth Firm" },
      },
      { upsert: true },
    );
  };
  const payload = {
    poSeries: "PO-AUTH",
    poDate: "2026-12-19",
    supplierCode: "SUP-AUTH",
    supplierId: new mongoose.Types.ObjectId().toString(),
    companyCode: "COMP-AUTH",
    godownCode: "GOD-AUTH",
    approvalStatus: "Approved",
    fulfillmentStatus: "Fully Purchased",
    revision: 99,
    lines: [{
      productCode: "PROD-AUTH",
      mrp: 10,
      orderedQuantity: 100,
      purchaseRate: 2,
      gstRate: 18,
      poLineId: "forged-po-line",
      convertedQuantity: 100,
      pendingQuantity: 0,
      estimatedAmount: 999999,
    }],
    companyId: new mongoose.Types.ObjectId().toString(),
    godownId: new mongoose.Types.ObjectId().toString(),
  };

  assert.equal((await request("", null)).status, 401);
  assert.equal((await request("", makerToken)).status, 403);
  await updatePermissions("po-maker", {
    ...grant("PURCHASE_ORDER_VIEW", "view"),
    ...grant("PURCHASE_ORDER_ADD", "add"),
    ...grant("PURCHASE_ORDER_SUBMIT", "edit"),
    PURCHASE: { add: true },
  });
  assert.equal((await request("", makerToken)).status, 200);
  const createdResponse = await request("", makerToken, "POST", payload);
  assert.equal(createdResponse.status, 201, JSON.stringify(createdResponse.body));
  const created = await request("", makerToken);
  assert.equal(created.status, 200);
  assert.equal(created.body.pagination.totalRecords, 1);
  const poId = created.body.records[0]._id;
  const persistedDraft = await db.collection("T_PurchaseOrder").findOne({
    _id: new mongoose.Types.ObjectId(poId),
    ...scope,
  });
  assert.equal(String(persistedDraft.supplierId), String(supplierId));
  assert.equal(persistedDraft.approvalStatus, "Draft");
  assert.equal(persistedDraft.fulfillmentStatus, "Not Purchased");
  assert.equal(persistedDraft.revision, 1);
  assert.match(persistedDraft.lines[0].poLineId, /^[\da-f]{24}$/i);
  assert.equal(persistedDraft.lines[0].convertedQuantity, 0);
  assert.equal(persistedDraft.lines[0].estimatedAmount, 236);
  const normalPurchase = await fetch(`http://127.0.0.1:${server.address().port}/api/purchase`, {
    method: "POST",
    headers: { Authorization: `Bearer ${makerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(normalPurchase.status, 201);
  const linkedWithoutConversionPermission = await fetch(`http://127.0.0.1:${server.address().port}/api/purchase`, {
    method: "POST",
    headers: { Authorization: `Bearer ${makerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ poId }),
  });
  assert.equal(linkedWithoutConversionPermission.status, 403);
  await updatePermissions("po-maker", {
    PURCHASE_ORDER_VIEW: { view: true },
    PURCHASE_ORDER_ADD: { add: true },
    PURCHASE_ORDER_SUBMIT: { edit: true },
    PURCHASE_ORDER_CONVERT: { add: true },
    PURCHASE: { add: true },
  });
  const linkedWithBothPermissions = await fetch(`http://127.0.0.1:${server.address().port}/api/purchase`, {
    method: "POST",
    headers: { Authorization: `Bearer ${makerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ poId, ...scope }),
  });
  assert.equal(linkedWithBothPermissions.status, 201);
  const linkedToForgedTenant = await fetch(`http://127.0.0.1:${server.address().port}/api/purchase`, {
    method: "POST",
    headers: { Authorization: `Bearer ${makerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ poId, ...scope, firmId: "PO-OTHER-FIRM" }),
  });
  assert.equal(linkedToForgedTenant.status, 403);

  assert.equal((await request(`/${poId}`, approverToken)).status, 200);
  assert.equal((await request(`/${poId}`, otherTenantToken)).status, 404);
  assert.equal((await request(`/${poId}/submit`, approverToken, "POST", {})).status, 403);
  const submitted = await request(`/${poId}/submit`, makerToken, "POST", {});
  assert.equal(submitted.status, 200);
  assert.equal((await request(`/${poId}/approve`, makerToken, "POST", {})).status, 403);
  const approved = await request(`/${poId}/approve`, approverToken, "POST", {});
  assert.equal(approved.status, 200);

  assert.equal((await request(`/${poId}/conversion-draft`, approverToken)).status, 403);
  await updatePermissions("po-approver", {
    PURCHASE_ORDER_VIEW: { view: true },
    PURCHASE_ORDER_APPROVE: { edit: true },
    PURCHASE_ORDER_CONVERT: { view: true },
  });
  assert.equal((await request(`/${poId}/conversion-draft`, approverToken)).status, 403);
  await updatePermissions("po-approver", {
    PURCHASE_ORDER_VIEW: { view: true },
    PURCHASE_ORDER_APPROVE: { edit: true },
    PURCHASE_ORDER_CONVERT: { view: true },
    PURCHASE: { add: true },
  });
  const conversion = await request(`/${poId}/conversion-draft`, approverToken);
  assert.equal(conversion.status, 409);
  assert.match(conversion.body.message, /disabled/i);

  const purchaseWithoutPermission = await fetch(`http://127.0.0.1:${server.address().port}/api/purchase`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${noPurchasePermissionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ...scope, poId }),
  });
  assert.equal(purchaseWithoutPermission.status, 403);
  assert.equal((await request(`/${poId}/print-data`, makerToken)).status, 403);
  assert.equal((await request(`/${poId}/export-data`, makerToken)).status, 403);
  const permittedPrint = await request(`/${poId}/print-data`, guardToken);
  assert.equal(permittedPrint.status, 200, JSON.stringify(permittedPrint.body));
  assert.equal(permittedPrint.body.firmName, "Synthetic Auth Firm");
  assert.equal(permittedPrint.body.record.approvalStatus, "Approved");
  assert.equal(permittedPrint.body.record.lines[0].orderedQuantity, 100);
  const permittedExport = await request(`/${poId}/export-data`, guardToken);
  assert.equal(permittedExport.status, 200, JSON.stringify(permittedExport.body));
  assert.equal(String(permittedExport.body.record._id), poId);

  const poCountBeforeInvalidMasters = await db.collection("T_PurchaseOrder").countDocuments(scope);
  const invalidMasterBodies = [
    { ...payload, supplierCode: "SUP-FORGED" },
    { ...payload, companyCode: "COMP-FORGED" },
    { ...payload, godownCode: "GOD-FORGED" },
    { ...payload, lines: [{ ...payload.lines[0], productCode: "PROD-FORGED" }] },
  ];
  for (const invalidBody of invalidMasterBodies) {
    assert.equal((await request("", guardToken, "POST", invalidBody)).status, 400);
  }
  assert.equal(await db.collection("T_PurchaseOrder").countDocuments(scope), poCountBeforeInvalidMasters);

  const foreignOrder = await request("", otherDistributorToken, "POST", {
    poSeries: "PO-OTHER",
    poDate: "2026-12-19",
    supplierCode: "SUP-OTHER",
    companyCode: "COMP-OTHER",
    godownCode: "GOD-OTHER",
    lines: [{
      productCode: "PROD-OTHER",
      mrp: 10,
      orderedQuantity: 25,
      purchaseRate: 4,
      gstRate: 18,
    }],
  });
  assert.equal(foreignOrder.status, 201, JSON.stringify(foreignOrder.body));
  const foreignPoId = String(foreignOrder.body.record._id);
  const primaryList = await request("", guardToken);
  const foreignList = await request("", otherDistributorToken);
  assert.equal(primaryList.body.pagination.totalRecords, 1);
  assert.equal(foreignList.body.pagination.totalRecords, 1);
  assert.equal((await request(`/${foreignPoId}`, guardToken)).status, 404);
  assert.equal((await request(`/${poId}`, otherDistributorToken)).status, 404);
  const foreignBefore = await db.collection("T_PurchaseOrder").findOne({
    _id: new mongoose.Types.ObjectId(foreignPoId),
    ...otherDistributorScope,
  });
  for (const [action, body] of [
    ["approve", {}],
    ["reject", { reason: "cross-distributor attempt" }],
    ["cancel", {}],
    ["close", {}],
  ]) {
    assert.equal((await request(`/${foreignPoId}/${action}`, guardToken, "POST", body)).status, 404);
  }
  assert.equal((await request(`/${foreignPoId}`, guardToken, "PUT", payload)).status, 404);
  assert.equal((await request(`/${foreignPoId}/print-data`, guardToken)).status, 404);
  assert.equal((await request(`/${foreignPoId}/export-data`, guardToken)).status, 404);
  process.env.PURCHASE_ORDER_CONVERSION_ENABLED = "true";
  try {
    assert.equal((await request(`/${foreignPoId}/conversion-draft`, guardToken)).status, 404);
  } finally {
    process.env.PURCHASE_ORDER_CONVERSION_ENABLED = "false";
  }
  const foreignAfter = await db.collection("T_PurchaseOrder").findOne({
    _id: new mongoose.Types.ObjectId(foreignPoId),
    ...otherDistributorScope,
  });
  assert.deepEqual(foreignAfter, foreignBefore);
});
