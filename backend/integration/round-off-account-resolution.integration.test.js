import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { periodControl, startDisposableApi } from "./disposable-api.js";

const scope = { distributorId: "D1", firmId: "F1" };

test("sales resolves the active Round Off ledger from the scoped Account Master", { timeout: 120000 }, async (t) => {
  const api = await startDisposableApi(t, {
    name: "round_off_account_resolution",
    users: { a: scope },
    seed: async (db) => {
      const put = (collection, ...rows) => db.collection(collection).insertMany(rows.map((row) => ({ ...scope, isActive: true, ...row })));
      await put("Mas_Account", { accountCode: "P", accountName: "Customer", accountGroup: "SUNDRY DEBTORS" });
      await put("Mas_Company", { companyCode: "C", companyName: "Company" });
      await put("Mas_Godown", { godownCode: "G1", godownName: "Main" });
      await put("Mas_Product",
        { productCode: "ROUND", productName: "Rounded item", companyCode: "C", basicUnit: "PCS", boxPack: 1, gst: 4.3309352518 },
        { productCode: "EXACT", productName: "Exact item", companyCode: "C", basicUnit: "PCS", boxPack: 1, gst: 4.3333333333 });
      await put("Mas_Stock",
        { GDCode: "G1", ProdCode: "ROUND", Batch: "B1", MRP: 7000, Qty: 10, SRate: 6255, PRate: 6000, IsLocked: "N", BoxPack: 1, InBoxPack: 1 },
        { GDCode: "G1", ProdCode: "EXACT", Batch: "B1", MRP: 7000, Qty: 10, SRate: 6000, PRate: 5500, IsLocked: "N", BoxPack: 1, InBoxPack: 1 });
      await db.collection("Inv_StockMovement").insertMany(["ROUND", "EXACT"].map((productCode) => ({
        ...scope, sourceType: "OPENING_STOCK", sourceId: productCode, godown: "G1", productCode, batch: "B1",
        mrp: 7000, quantityIn: 10, quantityOut: 0, movementDate: "2026-04-01",
      })));
      await db.collection("Mas_OtherAccount").insertMany([
        { ...scope, accountCode: "WRONG_GROUP", accountName: "Round Off", accountGroup: "Indirect Expenses", isActive: true },
        { distributorId: "D1", firmId: "F2", accountCode: "OTHER_FIRM", accountName: "Round Off", accountGroup: "Expenses Indirect", isActive: true },
      ]);
      await db.collection("Acc_PeriodControl").insertOne(periodControl(scope));
    },
  });
  const { db } = api;
  const request = (method, route, body) => api.call(method, route, body, { key: crypto.randomUUID() });
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const invoice = (productCode, rate, billNo = 1) => ({
    ...scope, BillDate: day, BillSeries: "S", BillNo: billNo, SalesEntryType: "COUNTER_SALES",
    CompanyCode: "C", PartyCode: "P", PartyName: "Customer", GDCode: "G1",
    items: [{ productCode, batchNo: "B1", mrp: 7000, units: "PCS", qty: 1, free: 0, rate }],
  });
  const createFailure = async (message) => {
    const result = await request("POST", "/sales", invoice("ROUND", 6255));
    assert.equal(result.status, 422, result.message);
    assert.match(result.message, message);
  };

  await createFailure(/No active Round Off account/i);
  const accounts = db.collection("Mas_OtherAccount");
  await accounts.insertOne({ ...scope, accountCode: "ROFF", accountName: "Round Off", accountGroup: "Expenses Indirect", isActive: false });
  await createFailure(/inactive/i);
  await accounts.updateOne({ ...scope, accountCode: "ROFF" }, { $set: { isActive: true } });
  await accounts.insertOne({ ...scope, accountCode: "ROFF2", accountName: "Round Off", accountGroup: "Expenses Indirect", isActive: true });
  await createFailure(/more than one active Round Off/i);
  await accounts.deleteOne({ ...scope, accountCode: "ROFF2" });

  const created = await request("POST", "/sales", invoice("ROUND", 6255));
  assert.ok([200, 201].includes(created.status), created.message);
  const id = created.json.bill._id;
  const read = () => db.collection("T_Sal_Header").findOne({ _id: new mongoose.Types.ObjectId(id) });
  let saved = await read();
  assert.deepEqual(
    [saved.TaxableValue, saved.CGSTAmount, saved.SGSTAmount, saved.OriginalNetAmount, saved.RoundingAmount, saved.NetAmount],
    [6255, 135.45, 135.45, 6526, 0.1, 6526],
  );
  assert.equal(saved.items.reduce((sum, item) => sum + item.amount, 0), 6525.9);
  assert.equal((await db.collection("Mas_Stock").findOne({ ProdCode: "ROUND" })).Qty, 9);

  const updated = await request("PUT", `/sales/${id}`, invoice("ROUND", 6255, saved.BillNo));
  assert.ok([200, 201].includes(updated.status), updated.message);
  saved = await read();
  assert.deepEqual(
    [saved.TaxableValue, saved.CGSTAmount, saved.SGSTAmount, saved.OriginalNetAmount, saved.RoundingAmount, saved.NetAmount],
    [6255, 135.45, 135.45, 6526, 0.1, 6526],
  );
  assert.equal((await db.collection("Mas_Stock").findOne({ ProdCode: "ROUND" })).Qty, 9);

  const journals = await db.collection("Acc_Journal").find(scope).toArray();
  for (const journal of journals) {
    assert.ok(Math.abs(journal.lines.reduce((sum, line) => sum + line.debit - line.credit, 0)) < 0.005);
  }
  const customerBalance = journals.flatMap(({ lines }) => lines)
    .reduce((balances, line) => {
      balances[line.accountCode] = (balances[line.accountCode] || 0) + line.debit - line.credit;
      return balances;
    }, {});
  for (const [accountCode, amount] of [["P", 6526], ["SALES", -6255], ["OUTPUT_GST", -270.9], ["ROFF", -0.1]]) {
    assert.equal(Math.round(customerBalance[accountCode] * 100) / 100, amount, accountCode);
  }

  await accounts.deleteOne({ ...scope, accountCode: "ROFF" });
  const exact = await request("POST", "/sales", invoice("EXACT", 6000, 2));
  assert.ok([200, 201].includes(exact.status), exact.message);
  const exactBill = exact.json.bill;
  assert.deepEqual([exactBill.NetAmount, exactBill.RoundingAmount], [6260, 0]);
});
