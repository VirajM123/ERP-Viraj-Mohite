// A sales bill with credit notes keeps the customer ledger equal to its balance.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { periodControl, startDisposableApi } from "./disposable-api.js";

const a = { distributorId: "D1", firmId: "F1" };

test("sales bill and credit note ledger", { timeout: 120000 }, async (t) => {
  const api = await startDisposableApi(t, { name: "sales_credit_note_test", users: { a }, seed: async (d) => {
    const put = (name, ...rows) => d.collection(name).insertMany(rows.map((row) => ({ ...a, isActive: true, ...row })));
    await put("Mas_Account", ...["P", "Q"].map((accountCode) => ({ accountCode, accountName: `Customer ${accountCode}`, accountGroup: "SUNDRY DEBTORS" })));
    await put("Mas_Company", { companyCode: "C", companyName: "Company" });
    await put("Mas_Godown", { godownCode: "G1", godownName: "Main" });
    await put("Mas_Product", { productCode: "X", productName: "Product", companyCode: "C", basicUnit: "PCS", boxPack: 1, gst: 18 });
    await put("Mas_Stock", { GDCode: "G1", ProdCode: "X", Batch: "B1", MRP: 200, Qty: 500, SRate: 157.33, PRate: 80, IsLocked: "N", BoxPack: 1, InBoxPack: 1 });
    await d.collection("Inv_StockMovement").insertOne({ ...a, sourceType: "OPENING_STOCK", sourceId: "X", godown: "G1", productCode: "X", batch: "B1", mrp: 200, quantityIn: 500, quantityOut: 0, movementDate: "2026-04-01" });
    await d.collection("Acc_ChartOfAccounts").insertOne({
      ...a, accountCode: "ROUND_OFF", accountName: "Round Off", accountType: "EXPENSE",
      normalSide: "DEBIT", cashBankType: "NONE", taxControlType: "NONE", postingRole: "ROUND_OFF", isActive: true,
    });
    await d.collection("Acc_PeriodControl").insertOne(periodControl(a));
  } });
  const { db } = api; const journals = db.collection("Acc_Journal");
  const call = (method, route, body) => api.call(method, route, body, { key: crypto.randomUUID() });
  const ok = async (...args) => { const r = await call(...args); assert.ok([200, 201].includes(r.status), `${args[1]} ${r.status} ${r.message}`); return r; };
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const read = (id) => db.collection("T_Sal_Header").findOne({ _id: new mongoose.Types.ObjectId(String(id)) });
  const balance = async (code) => {
    let total = 0;
    for (const { lines } of await journals.find(a).toArray()) {
      assert.ok(Math.abs(lines.reduce((sum, line) => sum + line.debit - line.credit, 0)) < 0.005);
      for (const line of lines) if (line.accountCode === code) total += line.debit - line.credit;
    }
    return Math.round(total * 100) / 100;
  };
  const stock = async () => (await db.collection("Mas_Stock").findOne({ ProdCode: "X" })).Qty;
  const sale = (qty, fields) => ({ ...a, BillDate: day, BillSeries: "S", BillNo: 1, SalesEntryType: "COUNTER_SALES", CompanyCode: "C", PartyCode: "P", PartyName: "Customer P", GDCode: "G1", items: [{ productCode: "X", batchNo: "B1", mrp: 200, units: "PCS", qty, free: 0, rate: 157.33 }], ...fields });
  const note = (bill, qty) => ({ ...a, CreditNoteSeries: "CN", CreditNoteNo: 1, VDate: day, BillSeries: "S", BillNo: bill.BillNo, PartyCode: "P", PartyName: "Customer P", GDCode: "G1", CompanyCode: "C", items: [{ ProductCode: "X", Batch: "B1", MRP: 200, Qty: qty, PRate: 80, Rate: 157.33, TRN: "GDR" }] });
  const resave = async (id, qty) => { const bill = await read(id); await ok("PUT", `/sales/${id}`, sale(qty, { BillNo: bill.BillNo, CreditNoteAmount: bill.CreditNoteAmount })); return read(id); };
  const create = async (qty) => { const r = await ok("POST", "/sales", sale(qty)); return read((r.json.bill || r.data)._id); };
  const matches = async (expected) => { assert.equal(await balance("P"), expected); };

  const bill = await create(3); await matches(557);
  let first; let second;
  await t.test("re-saving a bill does not deduct its credit note again", async () => {
    first = await ok("POST", "/credit-note", note(bill, 1));
    assert.equal((await read(bill._id)).NetAmount, 371); await matches(371);
    const sales = await balance("SALES"); const tax = await balance("OUTPUT_GST");
    for (let i = 0; i < 2; i += 1) { assert.equal((await resave(bill._id, 3)).NetAmount, 371); await matches(371); }
    assert.deepEqual([await balance("SALES"), await balance("OUTPUT_GST"), await balance("CREDIT_NOTE_ALLOWED"), await stock()], [sales, tax, 0, 498]);
  });
  await t.test("changed quantities, a second note, an edited note and a cancelled note agree", async () => {
    assert.equal((await resave(bill._id, 5)).NetAmount, 742); await matches(742);
    second = await ok("POST", "/credit-note", note(bill, 1)); await matches(556);
    assert.equal((await resave(bill._id, 5)).NetAmount, 556); await matches(556);
    const saved = await db.collection("T_CreditNote_Header").findOne({ _id: new mongoose.Types.ObjectId(String(second.id)) });
    await ok("PUT", `/credit-note/${second.id}`, { ...note(bill, 2), CreditNoteNo: saved.CreditNoteNo }); await matches((await read(bill._id)).NetAmount);
    await ok("DELETE", `/credit-note/${second.id}`, a); assert.equal((await read(bill._id)).NetAmount, 742); await matches(742);
    assert.equal((await resave(bill._id, 5)).NetAmount, 742); await matches(742);
  });
  await t.test("a posting made by the earlier method is corrected when the bill is saved again", async () => {
    const posted = await journals.findOne({ sourceType: "SALES", sourceId: String(bill._id), status: "POSTED", reversalOf: null }, { sort: { postingVersion: -1 } });
    const lines = posted.lines.map((line) => line.accountCode === "P" ? { ...line, debit: line.debit - 186 } : line);
    await journals.updateOne({ _id: posted._id }, { $set: { lines: [...lines, { accountCode: "CREDIT_NOTE_ALLOWED", debit: 186, credit: 0 }] } });
    await matches(556);
    assert.equal((await resave(bill._id, 5)).NetAmount, 742); await matches(742); assert.equal(await balance("CREDIT_NOTE_ALLOWED"), 0);
  });
  await t.test("a fully returned bill is posted once when saved again", async () => {
    const full = await create(2); await ok("POST", "/credit-note", note(full, 2));
    assert.equal((await read(full._id)).NetAmount, 0); await matches(742);
    assert.equal((await resave(full._id, 2)).NetAmount, 0); await matches(742);
    assert.equal((await resave(full._id, 3)).NetAmount, 186); await matches(928);
  });
  await t.test("a deduction without a credit note document posts as before", async () => {
    const plain = await create(3); await matches(1485);
    await ok("PUT", `/sales/${plain._id}`, sale(3, { BillNo: plain.BillNo, CreditNoteAmount: 57 }));
    assert.equal((await read(plain._id)).NetAmount, 500); await matches(1428); assert.equal(await balance("CREDIT_NOTE_ALLOWED"), 57);
  });
  await t.test("bills without credit notes are unchanged", async () => {
    const plain = await create(2); await matches(1799); await resave(plain._id, 1); await matches(1614);
  });
  await t.test("a bill is cancelled only after its credit note", async () => {
    const [ledger, quantity] = [await balance("P"), await stock()];
    const noted = await create(3); const credit = await ok("POST", "/credit-note", note(noted, 1));
    const refused = await call("DELETE", `/sales/${noted._id}`, a);
    assert.equal(refused.status, 409, refused.message); assert.match(refused.message, /Credit Note CN-\d+ is applied/);
    assert.equal((await read(noted._id)).isActive, true);
    assert.deepEqual([await balance("P"), await stock()], [ledger + 371, quantity - 2]);
    await ok("DELETE", `/credit-note/${credit.id}`, a); await ok("DELETE", `/sales/${noted._id}`, a);
    assert.deepEqual([await balance("P"), await stock()], [ledger, quantity]);
    const plain = await create(1); await ok("DELETE", `/sales/${plain._id}`, a);
    assert.deepEqual([await balance("P"), await stock()], [ledger, quantity]);
  });
});
