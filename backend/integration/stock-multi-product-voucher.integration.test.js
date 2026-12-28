import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reservePort = async () => {
  const listener = net.createServer();
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const value = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return value;
};
const waitFor = async (probe, label, timeoutMs = 120000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { if (await probe()) return; } catch {}
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

test("Stock In and Stock Out create one five-line voucher per save", { timeout: 300000 }, async () => {
  const root = path.resolve(import.meta.dirname, "../..");
  const backend = path.join(root, "backend");
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "stockMultiProductVoucher", storageEngine: "wiredTiger" },
  });
  const mongoUri = replica.getUri("stock_multi_product_voucher");
  const port = await reservePort();
  const api = `http://127.0.0.1:${port}`;
  const scope = { distributorId: "VOUCHER-DIST", firmId: "VOUCHER-FIRM" };
  const secondFirm = { distributorId: scope.distributorId, firmId: "VOUCHER-FIRM-2" };
  let server;
  let mongoConnected = false;

  try {
    await mongoose.connect(mongoUri);
    mongoConnected = true;
    let db = mongoose.connection.db;
    await db.collection("Mas_Register").insertOne({
      ...scope, userName: "voucher-admin", password: await hashPassword("SyntheticVoucher1!"),
      firmCode: "VOUCHER-FIRM", firmName: "Voucher Synthetic Firm",
      role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0,
    });
    await db.collection("Mas_Register").insertOne({
      ...secondFirm, userName: "voucher-admin-2", password: await hashPassword("SyntheticVoucher2!"),
      firmCode: "VOUCHER-FIRM-2", firmName: "Voucher Synthetic Firm Two",
      role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0,
    });
    await db.collection("Mas_Company").insertOne({
      ...scope, companyCode: "C1", code: "C1", companyName: "Voucher Company", name: "Voucher Company", isActive: true,
    });
    await db.collection("Mas_Godown").insertOne({
      ...scope, godownCode: "G1", gdCode: "G1", code: "G1", godownName: "Voucher Godown", name: "Voucher Godown", isActive: true,
    });
    for (let index = 1; index <= 50; index += 1) {
      await db.collection("Mas_Product").insertOne({
        ...scope, productCode: `P${index}`, ProdCode: `P${index}`,
        productName: `Voucher Product ${index}`, ProdName: `Voucher Product ${index}`,
        companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1,
        mrp: 100 + index, MRP: 100 + index, purchaseRate: 50 + index, salesRate: 90 + index, isActive: true,
      });
      await db.collection("Mas_Stock").insertOne({
        ...scope, GDCode: "G1", ProdCode: `P${index}`, Batch: `B${index}`,
        MRP: 100 + index, Qty: 100, PRate: 50 + index, SRate: 90 + index, BoxPack: 1, InBoxPack: 1, IsLocked: "N",
      });
    }
    await db.collection("Mas_Company").insertOne({
      ...secondFirm, companyCode: "C1", code: "C1", companyName: "Second Firm Company", name: "Second Firm Company", isActive: true,
    });
    await db.collection("Mas_Godown").insertOne({
      ...secondFirm, godownCode: "G1", gdCode: "G1", code: "G1", godownName: "Second Firm Godown", name: "Second Firm Godown", isActive: true,
    });
    await db.collection("Mas_Product").insertOne({
      ...secondFirm, productCode: "P1", ProdCode: "P1", productName: "Second Firm Product", ProdName: "Second Firm Product",
      companyCode: "C1", companyId: "C1", basicUnit: "PCS", boxPack: 1, isActive: true,
    });
    await db.collection("Mas_Stock").insertOne({
      ...secondFirm, GDCode: "G1", ProdCode: "P1", Batch: "B1", MRP: 100, Qty: 10,
      PRate: 50, SRate: 90, BoxPack: 1, InBoxPack: 1, IsLocked: "N",
    });
    await db.createCollection("T_StockAdjustmentVoucher");
    await mongoose.disconnect();
    mongoConnected = false;

    server = spawn(process.execPath, ["server.js"], {
      cwd: backend,
      env: {
        ...process.env, MONGODB_URI: mongoUri, JWT_SECRET: "synthetic-voucher-secret-at-least-32-characters",
        PORT: String(port), BCRYPT_ORIGIN: "true", BCRYPT_ONLY: "true", NODE_ENV: "test",
      },
      stdio: "ignore",
      windowsHide: true,
    });
    await waitFor(async () => {
      try { return (await fetch(`${api}/health/ready`)).ok; } catch { return false; }
    }, "API");

    await mongoose.connect(mongoUri);
    mongoConnected = true;
    db = mongoose.connection.db;
    const login = await fetch(`${api}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userName: "voucher-admin", password: "SyntheticVoucher1!", firmId: scope.firmId }),
    });
    assert.equal(login.status, 200);
    const token = (await login.json()).token;
    const request = async (method, route, body, authToken = token) => {
      const response = await fetch(`${api}${route}`, {
        method,
        headers: { authorization: `Bearer ${authToken}`, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    };
    let voucherIndexes = [];
    await waitFor(async () => {
      voucherIndexes = await db.collection("T_StockAdjustmentVoucher").listIndexes().toArray();
      return voucherIndexes.some((index) =>
        index.unique === true &&
        index.key.distributorId === 1 &&
        index.key.firmId === 1 &&
        index.key.VoucherRequestId === 1
      );
    }, "tenant-scoped stock voucher request index");
    assert.ok(voucherIndexes.some((index) =>
      index.unique === true &&
      index.key.distributorId === 1 &&
      index.key.firmId === 1 &&
      index.key.VoucherRequestId === 1
    ), JSON.stringify(voucherIndexes));

    const voucherRequestId = "11111111-2222-4333-8444-555555555555";
    const stockInRows = Array.from({ length: 5 }, (_, index) => ({
      ...scope,
      requestId: `STI-LINE-${index + 1}`,
      adjustmentType: "IN",
      gdCode: "G1",
      godownName: "Voucher Godown",
      companyCode: "C1",
      prodCode: `P${index + 1}`,
      productName: `Voucher Product ${index + 1}`,
      batch: `B${index + 1}`,
      mrp: 100 + index + 1,
      purchaseRate: 50 + index + 1,
      salesRate: 90 + index + 1,
      quantity: 10,
      freeQuantity: 0,
      unit: "PCS",
      voucherDate: "2026-12-24",
      narration: "Five-line Stock In",
    }));
    const savedIn = await request("POST", "/api/stock/adjust", { rows: stockInRows, voucherRequestId });
    assert.equal(savedIn.status, 200, JSON.stringify(savedIn.body));
    assert.equal(savedIn.body.count, 5);

    const inList = await request("GET", "/api/stock/adjustments?adjustmentType=IN");
    assert.equal(inList.status, 200);
    assert.equal(inList.body.adjustments.length, 1);
    assert.equal(inList.body.adjustments[0].LineCount, 5);
    assert.equal(inList.body.adjustments[0].VoucherNo.startsWith("STI-"), true);

    const inDetail = await request("GET", `/api/stock/adjustments/${inList.body.adjustments[0]._id}`);
    assert.equal(inDetail.status, 200);
    assert.equal(inDetail.body.lines.length, 5);
    for (let index = 1; index <= 5; index += 1) {
      const stock = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: `P${index}`, Batch: `B${index}` });
      assert.equal(stock.Qty, 110);
    }

    const replayIn = await request("POST", "/api/stock/adjust", { rows: stockInRows, voucherRequestId });
    assert.equal(replayIn.status, 200);
    assert.equal((await db.collection("T_StockAdjustmentVoucher").countDocuments(scope)), 1);

    for (const lineCount of [1, 10, 50]) {
      const scaleRequestId = `scale-stock-in-${lineCount}`;
      const scaleRows = Array.from({ length: lineCount }, (_, index) => ({
        ...scope,
        requestId: `scale-${lineCount}-line-${index + 1}`,
        adjustmentType: "IN",
        gdCode: "G1",
        godownName: "Voucher Godown",
        companyCode: "C1",
        prodCode: `P${index + 1}`,
        productName: `Voucher Product ${index + 1}`,
        batch: `B${index + 1}`,
        mrp: 100 + index + 1,
        purchaseRate: 50 + index + 1,
        salesRate: 90 + index + 1,
        quantity: 1,
        freeQuantity: 0,
        unit: "PCS",
        voucherDate: "2026-12-24",
        narration: `Scale Stock In ${lineCount}`,
      }));
      const scaleSave = await request("POST", "/api/stock/adjust", {
        rows: scaleRows,
        voucherRequestId: scaleRequestId,
      });
      assert.equal(scaleSave.status, 200, JSON.stringify(scaleSave.body));
      assert.equal(scaleSave.body.count, lineCount);
      const scaleHeaders = await db.collection("T_StockAdjustmentVoucher").find({
        ...scope,
        VoucherRequestId: scaleRequestId,
        Status: "COMPLETED",
      }).toArray();
      assert.equal(scaleHeaders.length, 1);
      assert.equal(scaleHeaders[0].Lines.length, lineCount);
      assert.equal(await db.collection("T_Stock_Adjustment").countDocuments({
        ...scope,
        VoucherId: String(scaleHeaders[0]._id),
        Status: "COMPLETED",
      }), lineCount);
      const replayScale = await request("POST", "/api/stock/adjust", {
        rows: scaleRows,
        voucherRequestId: scaleRequestId,
      });
      assert.equal(replayScale.status, 200);
      assert.equal(await db.collection("T_StockAdjustmentVoucher").countDocuments({
        ...scope,
        VoucherRequestId: scaleRequestId,
      }), 1);
      assert.equal(await db.collection("T_Stock_Adjustment").countDocuments({
        ...scope,
        VoucherId: String(scaleHeaders[0]._id),
      }), lineCount);
      const scaleList = await request("GET", `/api/stock/adjustments?adjustmentType=IN&q=${encodeURIComponent(scaleHeaders[0].VoucherNo)}`);
      assert.equal(scaleList.body.adjustments.filter(row => row.VoucherNo === scaleHeaders[0].VoucherNo).length, 1);
    }

    const secondFirmLogin = await fetch(`${api}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userName: "voucher-admin-2", password: "SyntheticVoucher2!", firmId: secondFirm.firmId }),
    });
    assert.equal(secondFirmLogin.status, 200);
    const secondFirmToken = (await secondFirmLogin.json()).token;
    const secondFirmSave = await request("POST", "/api/stock/adjust", {
      rows: [{
        ...secondFirm, requestId: "second-firm-stock-in", adjustmentType: "IN", gdCode: "G1", godownName: "Second Firm Godown",
        companyCode: "C1", prodCode: "P1", productName: "Second Firm Product", batch: "B1", mrp: 100,
        purchaseRate: 50, salesRate: 90, quantity: 1, freeQuantity: 0, voucherDate: "2026-12-24",
      }],
      voucherRequestId,
    }, secondFirmToken);
    assert.equal(secondFirmSave.status, 200, JSON.stringify(secondFirmSave.body));
    const secondFirmList = await request("GET", "/api/stock/adjustments?adjustmentType=IN", undefined, secondFirmToken);
    assert.equal(secondFirmList.body.adjustments.length, 1);
    assert.equal(secondFirmList.body.adjustments[0].VoucherNo, inList.body.adjustments[0].VoucherNo);
    assert.equal((await db.collection("Mas_Stock").findOne({ ...secondFirm, GDCode: "G1", ProdCode: "P1", Batch: "B1" })).Qty, 11);
    assert.equal((await request("GET", "/api/stock/adjustments?adjustmentType=IN")).body.adjustments.length, 4);

    const stockOutRows = stockInRows.map((row, index) => ({
      ...row,
      requestId: `STO-LINE-${index + 1}`,
      adjustmentType: "OUT",
      quantity: 5,
      freeQuantity: 0,
      narration: "Five-line Stock Out",
    }));
    const stockBeforeOut = [];
    for (let index = 1; index <= 5; index += 1) {
      const stock = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: `P${index}`, Batch: `B${index}` });
      stockBeforeOut[index] = stock.Qty;
    }
    const savedOut = await request("POST", "/api/stock/adjust", {
      rows: stockOutRows,
      voucherRequestId: "11111111-2222-4333-8444-666666666666",
    });
    assert.equal(savedOut.status, 200, JSON.stringify(savedOut.body));

    const outList = await request("GET", "/api/stock/adjustments?adjustmentType=OUT");
    assert.equal(outList.status, 200);
    assert.equal(outList.body.adjustments.length, 1);
    assert.equal(outList.body.adjustments[0].LineCount, 5);
    const outDetail = await request("GET", `/api/stock/adjustments/${outList.body.adjustments[0]._id}`);
    assert.equal(outDetail.status, 200);
    assert.equal(outDetail.body.lines.length, 5);

    for (let index = 1; index <= 5; index += 1) {
      const stock = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: `P${index}`, Batch: `B${index}` });
      assert.equal(stock.Qty, stockBeforeOut[index] - 5);
    }

    const cancelOut = await request("DELETE", `/api/stock/adjustments/${outList.body.adjustments[0]._id}`, {
      ...scope, reason: "Cancel complete five-line Stock Out",
    });
    assert.equal(cancelOut.status, 200, JSON.stringify(cancelOut.body));
    for (let index = 1; index <= 5; index += 1) {
      const stock = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: `P${index}`, Batch: `B${index}` });
      assert.equal(stock.Qty, stockBeforeOut[index]);
    }
    assert.equal((await request("GET", "/api/stock/adjustments?adjustmentType=OUT")).body.adjustments.length, 0);

    const duplicateHeaderRequestId = "atomic-voucher-header-write";
    await db.collection("T_StockAdjustmentVoucher").insertOne({
      ...scope, VoucherRequestId: duplicateHeaderRequestId, VoucherNo: "STI-OLD", VoucherDate: "2026-12-24",
      AdjustmentType: "IN", GDCode: "G1", Status: "CANCELLED", Lines: [],
    });
    const beforeHeaderFailure = {
      stock: (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P1", Batch: "B1" })).Qty,
      adjustments: await db.collection("T_Stock_Adjustment").countDocuments(scope),
      movements: await db.collection("Inv_StockMovement").countDocuments(scope),
      vouchers: await db.collection("T_StockAdjustmentVoucher").countDocuments(scope),
    };
    const failedHeaderInsert = await request("POST", "/api/stock/adjust", {
      rows: [{
        ...scope, requestId: "atomic-voucher-line", adjustmentType: "IN", gdCode: "G1", godownName: "Voucher Godown",
        companyCode: "C1", prodCode: "P1", batch: "B1", mrp: 101, purchaseRate: 51, salesRate: 91, quantity: 2,
      }],
      voucherRequestId: duplicateHeaderRequestId,
    });
    assert.equal(failedHeaderInsert.status, 409, JSON.stringify(failedHeaderInsert.body));
    assert.deepEqual({
      stock: (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P1", Batch: "B1" })).Qty,
      adjustments: await db.collection("T_Stock_Adjustment").countDocuments(scope),
      movements: await db.collection("Inv_StockMovement").countDocuments(scope),
      vouchers: await db.collection("T_StockAdjustmentVoucher").countDocuments(scope),
    }, beforeHeaderFailure);

    const historicalLines = [
      { ...scope, RequestId: "historic-in-1", VoucherNo: "STI-HIST-1", VoucherDate: "2026-12-20", AdjustmentType: "IN", GDCode: "G1", GodownName: "Voucher Godown", CompanyCode: "C1", ProdCode: "P1", ProductName: "Voucher Product 1", Unit: "PCS", Batch: "B1", MRP: 101, PRate: 51, SRate: 91, Qty: 3, FreeQty: 0, TotalQty: 3, Status: "COMPLETED" },
      { ...scope, RequestId: "historic-in-2", VoucherNo: "STI-HIST-1", VoucherDate: "2026-12-20", AdjustmentType: "IN", GDCode: "G1", GodownName: "Voucher Godown", CompanyCode: "C1", ProdCode: "P2", ProductName: "Voucher Product 2", Unit: "PCS", Batch: "B2", MRP: 102, PRate: 52, SRate: 92, Qty: 4, FreeQty: 0, TotalQty: 4, Status: "COMPLETED" },
      { ...scope, RequestId: "historic-in-unrelated", VoucherNo: "STI-HIST-1", VoucherDate: "2025-12-20", AdjustmentType: "IN", GDCode: "G1", GodownName: "Voucher Godown", CompanyCode: "C1", ProdCode: "P3", ProductName: "Voucher Product 3", Unit: "PCS", Batch: "B3", MRP: 103, PRate: 53, SRate: 93, Qty: 1, FreeQty: 0, TotalQty: 1, Status: "COMPLETED" },
    ];
    const historicalP1Before = (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P1", Batch: "B1", MRP: 101 })).Qty;
    const historicalP2Before = (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P2", Batch: "B2", MRP: 102 })).Qty;
    await db.collection("Mas_Stock").updateOne({ ...scope, GDCode: "G1", ProdCode: "P1", Batch: "B1", MRP: 101 }, { $inc: { Qty: 3 } });
    await db.collection("Mas_Stock").updateOne({ ...scope, GDCode: "G1", ProdCode: "P2", Batch: "B2", MRP: 102 }, { $inc: { Qty: 4 } });
    await db.collection("Mas_Stock").updateOne({ ...scope, GDCode: "G1", ProdCode: "P3", Batch: "B3", MRP: 103 }, { $inc: { Qty: 1 } });
    await db.collection("T_Stock_Adjustment").insertMany(historicalLines);
    const historicalList = await request("GET", "/api/stock/adjustments?adjustmentType=IN");
    const historicalVouchers = historicalList.body.adjustments.filter(row => row.VoucherNo === "STI-HIST-1");
    assert.equal(historicalVouchers.length, 2);
    const historicalVoucher = historicalVouchers.find(row => row.VoucherDate === "2026-12-20");
    assert.equal(historicalVoucher.LineCount, 2);
    const historicalDetail = await request("GET", `/api/stock/adjustments/${historicalVoucher._id}`);
    assert.equal(historicalDetail.body.lines.length, 2);
    assert.equal((await request("GET", "/api/stock/adjustments?adjustmentType=IN&q=P2")).body.adjustments.some(row => row.VoucherNo === "STI-HIST-1"), true);
    const historicalEdit = await request("PUT", `/api/stock/adjustments/${historicalVoucher._id}`, {
      adjustmentType: "IN",
      rows: [
        { requestId: "historic-in-1", voucherDate: "2026-12-20", gdCode: "G1", companyCode: "C1", prodCode: "P1", productName: "Voucher Product 1", batch: "B1", mrp: 101, purchaseRate: 51, salesRate: 91, quantity: 5, freeQuantity: 0 },
        { requestId: "historic-in-2", voucherDate: "2026-12-20", gdCode: "G1", companyCode: "C1", prodCode: "P2", productName: "Voucher Product 2", batch: "B2", mrp: 102, purchaseRate: 52, salesRate: 92, quantity: 6, freeQuantity: 0 },
      ],
    });
    assert.equal(historicalEdit.status, 200, JSON.stringify(historicalEdit.body));
    const activeHistoricalDetail = await request("GET", `/api/stock/adjustments/${historicalVoucher._id}`);
    assert.equal(activeHistoricalDetail.body.lines.length, 2);
    assert.deepEqual(activeHistoricalDetail.body.lines.map(line => line.Qty).sort((left, right) => left - right), [5, 6]);
    const activeHistoricalVoucher = (await request("GET", "/api/stock/adjustments?adjustmentType=IN"))
      .body.adjustments.find(row => row.VoucherNo === "STI-HIST-1" && row.VoucherDate === "2026-12-20");
    const cancelHistorical = await request("DELETE", `/api/stock/adjustments/${activeHistoricalVoucher._id}`, { reason: "Cancel historical grouped voucher" });
    assert.equal(cancelHistorical.status, 200, JSON.stringify(cancelHistorical.body));
    assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P1", Batch: "B1", MRP: 101 })).Qty, historicalP1Before);
    assert.equal((await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P2", Batch: "B2", MRP: 102 })).Qty, historicalP2Before);
    assert.equal(await db.collection("T_Stock_Adjustment").countDocuments({ ...scope, VoucherNo: "STI-HIST-1", VoucherDate: "2026-12-20", Status: "CANCELLED" }), 4);

  } finally {
    if (server?.pid && server.exitCode === null) server.kill();
    if (mongoConnected) await mongoose.disconnect().catch(() => {});
    await replica.stop();
  }
});
