// Damage vouchers are marked damaged in the stock movement ledger, and the ledger moves
// saleable and damaged stock by the same quantities as the stock itself, also after an edit.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { startDisposableApi } from "./disposable-api.js";

const a = { distributorId: "D1", firmId: "F1" };

test("damage vouchers in the movement ledger", { timeout: 170000 }, async (t) => {
  const products = ["X", "Y", "Z", "OLD", "P", "Q", "R"];
  const api = await startDisposableApi(t, { name: "damage_movement_test", users: { a, other: { distributorId: "D1", firmId: "F2" } }, seed: async (d) => {
    const put = (name, ...rows) => d.collection(name).insertMany(rows.map((row) => ({ ...a, isActive: true, ...row })));
    await put("Mas_Company", { companyCode: "C", companyName: "Company" });
    await put("Mas_Godown", { godownCode: "G1", godownName: "Main" });
    await put("Mas_Product", ...products.map((productCode) => ({ productCode, productName: `Product ${productCode}`, companyCode: "C", basicUnit: "PCS", boxPack: 1 })));
    await put("Mas_Stock", ...products.map((ProdCode) => ({ GDCode: "G1", ProdCode, Batch: "B1", MRP: 100, Qty: 100, SRate: 90, PRate: 80, IsLocked: "N", BoxPack: 1, InBoxPack: 1 })));
    await put("Inv_StockMovement", ...products.map((productCode) => ({ sourceType: "OPENING_STOCK", sourceId: productCode, godown: "G1", productCode, batch: "B1", mrp: 100, quantityIn: 100, quantityOut: 0, movementDate: "2026-04-01" })));
  } });
  const { db } = api; const day = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const call = (method, route, body, options) => api.call(method, route, body, { key: crypto.randomUUID(), ...options });
  const ok = async (...args) => { const r = await call(...args); assert.ok([200, 201].includes(r.status), `${args[1]} ${r.status} ${r.message}`); return r; };
  const line = (adjustmentType, prodCode, quantity, fields) => ({ requestId: crypto.randomUUID(), adjustmentType, prodCode, productName: `Product ${prodCode}`, quantity, freeQuantity: 0, gdCode: "G1", godownName: "Main", companyCode: "C", batch: "B1", mrp: 100, purchaseRate: 80, salesRate: 90, unit: "PCS", voucherDate: day, ...a, ...fields });
  const adjust = async (type, code, quantity, fields) => { await ok("POST", "/stock/adjust", line(type, code, quantity, fields)); return db.collection("T_Stock_Adjustment").findOne({ ...a, ProdCode: code }, { sort: { _id: -1 } }); };
  const moved = async (code) => { const total = { saleable: 0, damaged: 0 }; for (const row of await db.collection("Inv_StockMovement").find({ ...a, productCode: code }).toArray()) total[row.sourceType.endsWith("_DAMAGE_RETURN") ? "damaged" : "saleable"] += row.quantityIn - row.quantityOut; return total; };
  const held = async (code) => { const [good, bad] = await Promise.all(["Mas_Stock", "Mas_DamStock"].map((name) => db.collection(name).findOne({ ...a, ProdCode: code }))); return { saleable: good?.Qty || 0, damaged: bad?.Qty || 0 }; };
  const agrees = async (code, expected) => { assert.deepEqual(await held(code), expected, `${code} stock`); assert.deepEqual(await moved(code), expected, `${code} movements`); };
  const report = async (slug, filters) => { const { json } = await ok("POST", `/reports/erp/${slug}/search`, { filters, pageSize: "all" }); return json.rows.map((values) => Object.fromEntries(json.keys.map((key, at) => [key, values[at]]))); };
  const range = { fromDate: "2026-04-01", toDate: day };

  await t.test("Self Damage and Damage Out: save", async () => {
    await adjust("DAMAGE_IN", "X", 10); await agrees("X", { saleable: 90, damaged: 10 });
    await adjust("DAMAGE_OUT", "X", 4); await agrees("X", { saleable: 90, damaged: 6 });
    await adjust("IN", "X", 7); await adjust("OUT", "X", 2); await agrees("X", { saleable: 95, damaged: 6 });
    const types = (await db.collection("Inv_StockMovement").find({ ...a, productCode: "X", sourceType: /^STOCK/ }).sort({ _id: 1 }).toArray()).map((row) => `${row.sourceType} ${row.quantityIn}/${row.quantityOut}`);
    assert.deepEqual(types.sort(), ["STOCK_ADJUSTMENT 0/10", "STOCK_ADJUSTMENT 0/2", "STOCK_ADJUSTMENT 7/0", "STOCK_ADJUSTMENT_DAMAGE_RETURN 0/4", "STOCK_ADJUSTMENT_DAMAGE_RETURN 10/0"]);
  });
  await t.test("edit one line, and cancel", async () => {
    const saved = await adjust("DAMAGE_IN", "Y", 10);
    await ok("PUT", `/stock/adjustments/${saved._id}`, line("DAMAGE_IN", "Y", 6)); await agrees("Y", { saleable: 94, damaged: 6 });
    await ok("DELETE", `/stock/adjustments/${saved._id}`, { reason: "test" }); await agrees("Y", { saleable: 100, damaged: 0 });
    const out = await adjust("DAMAGE_IN", "Y", 8).then(() => adjust("DAMAGE_OUT", "Y", 5)); await agrees("Y", { saleable: 92, damaged: 3 });
    await ok("PUT", `/stock/adjustments/${out._id}`, line("DAMAGE_OUT", "Y", 1)); await agrees("Y", { saleable: 92, damaged: 7 });
    await ok("DELETE", `/stock/adjustments/${out._id}`, { reason: "test" }); await agrees("Y", { saleable: 92, damaged: 8 });
  });
  await t.test("a voucher with several lines, saved and cancelled", async () => {
    const before = [await moved("X"), await moved("Z")];
    const made = await ok("POST", "/stock/adjust", { voucherRequestId: crypto.randomUUID(), rows: [line("DAMAGE_IN", "X", 3), line("DAMAGE_IN", "Z", 5), line("DAMAGE_IN", "Z", 1, { batch: "B1" })], ...a });
    assert.ok(made); await agrees("Z", { saleable: 94, damaged: 6 }); await agrees("X", { saleable: 92, damaged: 9 });
    const voucher = await db.collection("T_StockAdjustmentVoucher").findOne({ ...a }, { sort: { _id: -1 } });
    await ok("DELETE", `/stock/adjustments/${voucher._id}`, { reason: "test" }); assert.deepEqual([await moved("X"), await moved("Z")], before); await agrees("Z", { saleable: 100, damaged: 0 });
  });
  await t.test("the screen's edit of a whole voucher: quantity, lines and a second edit", async () => {
    for (const [type, start, sign] of [["DAMAGE_IN", { saleable: 100, damaged: 0 }, -1], ["DAMAGE_OUT", null, 0]]) {
      if (!start) await adjust("DAMAGE_IN", "Z", 20);
      const base = await held("Z"); const other = await held("X"); const expected = (n) => ({ saleable: base.saleable + sign * n, damaged: base.damaged + (sign ? n : -n) });
      await ok("POST", "/stock/adjust", { voucherRequestId: crypto.randomUUID(), rows: [line(type, "Z", 5)] });
      const voucher = await db.collection("T_StockAdjustmentVoucher").findOne({ ...a }, { sort: { _id: -1 } });
      await ok("PUT", `/stock/adjustments/${voucher._id}`, { rows: [line(type, "Z", 3), line(type, "X", 2)] }); await agrees("Z", expected(3)); assert.deepEqual(await moved("X"), await held("X"));
      await ok("PUT", `/stock/adjustments/${voucher._id}`, { rows: [line(type, "Z", 4, { freeQuantity: 1 })] }); await agrees("Z", expected(5)); await agrees("X", other);
      await ok("DELETE", `/stock/adjustments/${voucher._id}`, { reason: "test" }); await agrees("Z", base);
    }
  });
  await t.test("Stock In and Stock Out: the screen's edit, a second edit and cancel", async () => {
    for (const [type, sign] of [["IN", 1], ["OUT", -1]]) {
      const stock = (n) => ({ saleable: 100 + sign * n, damaged: 0 });
      await ok("POST", "/stock/adjust", { voucherRequestId: crypto.randomUUID(), rows: [line(type, "P", 10), line(type, "Q", 4)] }); await agrees("P", stock(10));
      const voucher = await db.collection("T_StockAdjustmentVoucher").findOne({ ...a }, { sort: { _id: -1 } });
      await ok("PUT", `/stock/adjustments/${voucher._id}`, { rows: [line(type, "P", 7), line(type, "Q", 4)] }); await agrees("P", stock(7)); await agrees("Q", stock(4));
      await ok("PUT", `/stock/adjustments/${voucher._id}`, { rows: [line(type, "P", 5, { freeQuantity: 1 })] }); await agrees("P", stock(6)); await agrees("Q", stock(0));
      const { json } = await ok("GET", `/p0/reports/stock-movement?fromDate=2026-04-01&toDate=${day}&product=P`);
      assert.equal(json.rows.filter((row) => row.ProductCode === "P").reduce((sum, row) => sum + row.StockIn - row.StockOut, 0), stock(6).saleable);
      await ok("DELETE", `/stock/adjustments/${voucher._id}`, { reason: "test" }); await agrees("P", stock(0)); await agrees("Q", stock(0));
    }
    // One left edited, so the reports below cover it.
    await ok("POST", "/stock/adjust", { voucherRequestId: crypto.randomUUID(), rows: [line("IN", "P", 10)] }); const voucher = await db.collection("T_StockAdjustmentVoucher").findOne({ ...a }, { sort: { _id: -1 } });
    await ok("PUT", `/stock/adjustments/${voucher._id}`, { rows: [line("IN", "P", 7)] }); await agrees("P", { saleable: 107, damaged: 0 });
  });
  await t.test("a voucher older than the movement ledger is recorded once when it is edited", async () => {
    const { insertedId } = await db.collection("T_Stock_Adjustment").insertOne({ ...a, RequestId: "old-in", VoucherNo: "STI-OLD", VoucherDate: "2026-05-01", AdjustmentType: "IN", GDCode: "G1", ProdCode: "R", ProductName: "Product R", CompanyCode: "C", Batch: "B1", MRP: 100, PRate: 80, Qty: 9, FreeQty: 0, TotalQty: 9, Status: "COMPLETED", createdAt: new Date("2026-05-01") });
    await db.collection("Mas_Stock").updateOne({ ...a, ProdCode: "R" }, { $inc: { Qty: 9 } });
    await ok("PUT", `/stock/adjustments/${insertedId}`, { rows: [line("IN", "R", 5)] }); await agrees("R", { saleable: 105, damaged: 0 });
  });
  await t.test("a refused edit changes neither stock nor movements", async () => {
    const saved = await adjust("IN", "Q", 3); const count = await db.collection("Inv_StockMovement").countDocuments();
    assert.notEqual((await call("PUT", `/stock/adjustments/${saved._id}`, { rows: [line("IN", "Q", 2), line("IN", "NONE", 1)] })).status, 200);
    assert.equal(await db.collection("Inv_StockMovement").countDocuments(), count); await agrees("Q", { saleable: 103, damaged: 0 });
  });
  await t.test("a refused voucher leaves no movement", async () => {
    const count = await db.collection("Inv_StockMovement").countDocuments(); assert.equal((await call("POST", "/stock/adjust", line("DAMAGE_OUT", "Z", 50))).status, 409); assert.equal(await db.collection("Inv_StockMovement").countDocuments(), count);
  });
  await t.test("the reports count old and new vouchers once each", async () => {
    // As the older program saved a Self Damage voucher of 9: one movement, not marked, looking like stock coming in.
    const { insertedId } = await db.collection("T_Stock_Adjustment").insertOne({ ...a, VoucherNo: "DMI-OLD", VoucherDate: "2026-05-01", AdjustmentType: "DAMAGE_IN", GDCode: "G1", ProdCode: "OLD", ProductName: "Product OLD", Batch: "B1", MRP: 100, PRate: 80, Qty: 9, FreeQty: 0, TotalQty: 9, Status: "COMPLETED", createdAt: new Date("2026-05-01") });
    await db.collection("Inv_StockMovement").insertOne({ ...a, sourceType: "STOCK_ADJUSTMENT", sourceId: String(insertedId), documentNo: "DMI-OLD", godown: "G1", productCode: "OLD", batch: "B1", mrp: 100, quantityIn: 9, quantityOut: 0, movementDate: "2026-05-01", createdAt: new Date("2026-05-01") });
    await db.collection("Mas_Stock").updateOne({ ...a, ProdCode: "OLD" }, { $inc: { Qty: -9 } }); await db.collection("Mas_DamStock").insertOne({ ...a, GDCode: "G1", ProdCode: "OLD", Batch: "B1", MRP: 100, Qty: 9, isActive: true });
    const sums = async (code) => (await report("stock-movement", { ...range, productCodes: [code], entryType: "all" })).reduce((total, row) => { total[row.stock.toLowerCase()] += Number(row.inward || 0) - Number(row.outward || 0); return total; }, { saleable: 0, damaged: 0 });
    for (const code of products) assert.deepEqual(await sums(code), await held(code), `Stock Movement ${code}`);
    await ok("DELETE", `/stock/adjustments/${insertedId}`, { reason: "old voucher cancelled by the new program" });
    assert.deepEqual(await held("OLD"), { saleable: 100, damaged: 0 }); assert.deepEqual(await sums("OLD"), { saleable: 100, damaged: 0 });
    for (const code of products) { const rows = await report("product-ledger", { ...range, productCode: code }); assert.equal(rows.at(-1).balance, (await held(code)).saleable, `Product Ledger ${code}`); }
  });
  await t.test("stock as on an earlier date is the opening quantity, whatever was edited since", async () => {
    for (const code of ["P", "Q", "X", "Z"]) { const rows = await report("stock-as-on", { productCodes: [code], asOnDate: "2026-04-01", show: "all", reportLevel: "batch" }); assert.equal(rows.reduce((sum, row) => sum + Number(row.quantity ?? row.units ?? NaN), 0), 100, `${code} ${JSON.stringify(rows)}`); }
    //PROBE
  });
  await t.test("another firm cannot cancel the voucher", async () => {
    const saved = await adjust("DAMAGE_IN", "Z", 1); const count = await db.collection("Inv_StockMovement").countDocuments();
    assert.equal((await call("DELETE", `/stock/adjustments/${saved._id}`, { reason: "x" }, { user: "other" })).status, 404); assert.equal(await db.collection("Inv_StockMovement").countDocuments(), count);
  });
});
