// Cancelling or editing a credit note gives its sales bill back exactly what the note took
// off: net, gross, taxable value and GST, and never more than the bill had to begin with.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { periodControl, startDisposableApi } from "./disposable-api.js";

const a = { distributorId: "D1", firmId: "F1" };
const FIELDS = ["TaxableValue", "CGSTAmount", "SGSTAmount", "IGSTAmount"];

test("credit note tax on the sales bill", { timeout: 170000 }, async (t) => {
  const api = await startDisposableApi(t, { name: "credit_note_tax_test", users: { a, other: { distributorId: "D1", firmId: "F2" } }, seed: async (d) => {
    const put = (name, ...rows) => d.collection(name).insertMany(rows.map((row) => ({ ...a, isActive: true, ...row })));
    await put("Mas_Account", { accountCode: "P", accountName: "Customer P", accountGroup: "SUNDRY DEBTORS" });
    await put("Mas_Company", { companyCode: "C", companyName: "Company" });
    await put("Mas_Godown", { godownCode: "G1", godownName: "Main" });
    await put("Mas_Product", ...[["X", 18], ["Y", 5]].map(([productCode, gst]) => ({ productCode, productName: `Product ${productCode}`, companyCode: "C", basicUnit: "PCS", boxPack: 1, gst })));
    await put("Mas_Stock", ...["X", "Y"].map((ProdCode) => ({ GDCode: "G1", ProdCode, Batch: "B1", MRP: 200, Qty: 900, SRate: 157.33, PRate: 80, IsLocked: "N", BoxPack: 1, InBoxPack: 1 })));
    await put("Mas_OtherAccount", { accountCode: "ROUND_OFF", accountName: "Round Off", accountGroup: "Expenses Indirect" });
    await d.collection("Acc_PeriodControl").insertOne(periodControl(a));
  } });
  const { db } = api; const oid = (value) => new mongoose.Types.ObjectId(String(value));
  const call = (method, route, body, options) => api.call(method, route, body, { key: crypto.randomUUID(), ...options });
  const ok = async (...args) => { const r = await call(...args); assert.ok([200, 201].includes(r.status), `${args[1]} ${r.status} ${r.message}`); return r; };
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const paise = (value) => Math.round(Number(value || 0) * 100);
  const read = (id) => db.collection("T_Sal_Header").findOne({ _id: oid(id) });
  const header = async (id) => { const bill = await read(id); return Object.fromEntries([...FIELDS, "GrossAmount", "CreditNoteAmount", "NetAmount"].map((key) => [key, paise(bill[key])])); };
  const lines = (qtyX, qtyY) => [["X", qtyX], ["Y", qtyY]].filter(([, qty]) => qty).map(([productCode, qty]) => ({ productCode, batchNo: "B1", mrp: 200, units: "PCS", qty, free: 0, rate: 157.33 }));
  const sale = (x, y, fields) => ({ ...a, BillDate: day, BillSeries: "S", BillNo: 1, SalesEntryType: "COUNTER_SALES", CompanyCode: "C", PartyCode: "P", PartyName: "Customer P", GDCode: "G1", items: lines(x, y), ...fields });
  const create = async (x, y, fields) => { const r = await ok("POST", "/sales", sale(x, y, fields)); return (r.json.bill || r.data)._id; };
  let noteNo = 0;
  const note = async (id, x, y, fields) => { const bill = await read(id); return { ...a, CreditNoteSeries: "CN", CreditNoteNo: ++noteNo, VDate: day, BillSeries: "S", BillNo: bill.BillNo, PartyCode: "P", PartyName: "Customer P", GDCode: "G1", CompanyCode: "C",
    items: lines(x, y).map((line) => ({ ProductCode: line.productCode, Batch: "B1", MRP: 200, Qty: line.qty, PRate: 80, Rate: 157.33, TRN: "GDR" })), ...fields }; };
  const stock = async () => (await db.collection("Mas_Stock").find({ ...a }).sort({ ProdCode: 1 }).toArray()).map((row) => row.Qty);
  const ledger = async () => { const totals = {}; for (const { lines: rows } of await db.collection("Acc_Journal").find(a).toArray()) for (const row of rows) totals[row.accountCode] = (totals[row.accountCode] || 0) + paise(row.debit) - paise(row.credit); return Object.fromEntries(Object.entries(totals).filter(([, value]) => value)); };

  for (const [name, fields] of [["CGST and SGST", {}], ["IGST", { isIgst: "Y" }]]) await t.test(`${name}: save, edit and cancel`, async () => {
    const id = await create(5, 4, fields); const start = await header(id); const books = await ledger(); const held = await stock();
    assert.ok(start.TaxableValue > 0 && (name === "IGST" ? start.IGSTAmount > 0 && !start.CGSTAmount : start.CGSTAmount > 0 && !start.IGSTAmount));
    const body = await note(id, 1, 2, fields); const saved = await ok("POST", "/credit-note", body); const after = await header(id);
    assert.equal(start.TaxableValue - after.TaxableValue, 3 * 15733);
    await ok("PUT", `/credit-note/${saved.id}`, { ...(await note(id, 1, 0, fields)), CreditNoteNo: body.CreditNoteNo });
    const edited = await header(id); assert.equal(start.TaxableValue - edited.TaxableValue, 15733);
    assert.equal(start.CGSTAmount + start.SGSTAmount + start.IGSTAmount - edited.CGSTAmount - edited.SGSTAmount - edited.IGSTAmount, 2832);
    await ok("DELETE", `/credit-note/${saved.id}`, a);
    assert.deepEqual(await header(id), start); assert.deepEqual(await ledger(), books); assert.deepEqual(await stock(), held);
    // A second cancel is refused and changes nothing.
    assert.notEqual((await call("DELETE", `/credit-note/${saved.id}`, a)).status, 200); assert.deepEqual(await header(id), start);
  });

  await t.test("two notes on one bill are given back one at a time", async () => {
    const id = await create(6, 0); const start = await header(id);
    const one = await ok("POST", "/credit-note", await note(id, 1, 0)); const withOne = await header(id);
    const two = await ok("POST", "/credit-note", await note(id, 2, 0));
    await ok("DELETE", `/credit-note/${two.id}`, a); assert.deepEqual(await header(id), withOne);
    await ok("DELETE", `/credit-note/${one.id}`, a); assert.deepEqual(await header(id), start);
  });

  await t.test("a bill saved again after its note already has its full tax, so nothing is added twice", async () => {
    // Settle Load saves the bill again in the same way.
    for (const extra of [{}, { settleLoadAdjustment: true }]) {
      const id = await create(4, 0); const start = await header(id);
      const saved = await ok("POST", "/credit-note", await note(id, 1, 0)); const bill = await read(id);
      await ok("PUT", `/sales/${id}`, sale(4, 0, { BillNo: bill.BillNo, CreditNoteAmount: bill.CreditNoteAmount, ...extra }));
      await ok("DELETE", `/credit-note/${saved.id}`, a); assert.deepEqual(await header(id), start);
    }
  });

  const imported = async (id, x, y) => ok("POST", "/credit-note", { ...(await note(id, x, y)), _desktopImport: true }, { grant: "DesktopCreditNote" });
  await t.test("an imported note never took anything off the bill, so cancelling it adds nothing", async () => {
    const id = await create(3, 0); const start = await header(id); const books = await ledger(); const held = await stock();
    const saved = await imported(id, 1, 0); assert.deepEqual(await header(id), start);
    await ok("DELETE", `/credit-note/${saved.id}`, a);
    assert.deepEqual(await header(id), start); assert.deepEqual(await ledger(), books); assert.deepEqual(await stock(), held);
  });

  await t.test("an imported note that is edited is taken off once, and cancelling it gives that back", async () => {
    const id = await create(5, 0); const start = await header(id); const books = await ledger(); const held = await stock();
    const saved = await imported(id, 1, 0); const plain = await db.collection("T_CreditNote_Header").findOne({ _id: oid(saved.id) });
    await ok("PUT", `/credit-note/${saved.id}`, { ...(await note(id, 2, 0)), CreditNoteNo: plain.CreditNoteNo });
    const edited = await header(id); const now = await db.collection("T_CreditNote_Header").findOne({ _id: oid(saved.id) });
    assert.equal(start.NetAmount - edited.NetAmount, paise(now.NetAmount)); assert.equal(edited.CreditNoteAmount, paise(now.NetAmount)); assert.equal(start.GrossAmount - edited.GrossAmount, 2 * 15733);
    assert.equal(String(now.salesInvoiceId), String(id));
    await ok("DELETE", `/credit-note/${saved.id}`, a); assert.deepEqual(await header(id), start); assert.deepEqual(await ledger(), books); assert.deepEqual(await stock(), held);
  });

  await t.test("an imported and a normal note on one bill, cancelled in either order", async () => {
    for (const importedFirst of [true, false]) {
      const id = await create(6, 0); const start = await header(id);
      const old = await imported(id, 1, 0); const normal = await ok("POST", "/credit-note", await note(id, 2, 0)); const reduced = await header(id);
      await ok("DELETE", `/credit-note/${(importedFirst ? old : normal).id}`, a); assert.deepEqual(await header(id), importedFirst ? reduced : start);
      await ok("DELETE", `/credit-note/${(importedFirst ? normal : old).id}`, a); assert.deepEqual(await header(id), start);
    }
  });

  await t.test("a normal note saved before notes were linked to bills is still given back in full", async () => {
    const id = await create(4, 0); const start = await header(id); const saved = await ok("POST", "/credit-note", await note(id, 1, 0));
    await db.collection("T_CreditNote_Header").updateOne({ _id: oid(saved.id) }, { $unset: { salesInvoiceId: "" } });
    await ok("DELETE", `/credit-note/${saved.id}`, a); assert.deepEqual(await header(id), start);
  });

  await t.test("customer outstanding follows an imported note through save, edit and cancel", async () => {
    const due = async () => { const { json } = await ok("POST", "/reports/erp/party-outstanding/search", { filters: { partyKind: "all", asOnDate: day }, pageSize: "all" }); assert.ok(json.rows.length); return JSON.stringify(json.rows); };
    const owed = async () => (await ledger()).P; const id = await create(5, 0); const base = await owed(); const report = await due();
    const saved = await imported(id, 1, 0); assert.ok(await owed() < base); assert.notEqual(await due(), report);
    await ok("DELETE", `/credit-note/${saved.id}`, a); assert.equal(await owed(), base); assert.equal(await due(), report);
  });

  await t.test("a note saved by the older program is given back too, and older bills without line tax are left alone", async () => {
    const id = await create(3, 0); const start = await header(id); const saved = await ok("POST", "/credit-note", await note(id, 1, 0));
    assert.equal((await db.collection("T_CreditNote_Header").findOne({ _id: oid(saved.id) })).TaxableValue, undefined);
    await ok("DELETE", `/credit-note/${saved.id}`, a); assert.deepEqual(await header(id), start);
    const old = await create(3, 0); const plain = await ok("POST", "/credit-note", await note(old, 1, 0)); const reduced = await header(old);
    await db.collection("T_Sal_Header").updateOne({ _id: oid(old) }, { $unset: Object.fromEntries(["taxable", "cgst", "sgst", "igst", "grossAmt", "GrossAmount", "TaxableValue", "CGST", "SGST", "IGST"].map((key) => [`items.$[].${key}`, ""])) });
    await ok("DELETE", `/credit-note/${plain.id}`, a); const end = await header(old); for (const field of FIELDS) assert.equal(end[field], reduced[field], field);
    // Without gross on the lines, the note's own gross goes back as before.
    for (const field of ["GrossAmount", "CreditNoteAmount", "NetAmount"]) assert.equal(end[field], start[field], field);
  });

  await t.test("the same request twice, or from another firm, changes nothing", async () => {
    const id = await create(3, 0); const body = await note(id, 1, 0); const key = crypto.randomUUID();
    const saved = await ok("POST", "/credit-note", body, { key }); const once = await header(id);
    await call("POST", "/credit-note", body, { key }); assert.deepEqual(await header(id), once);
    assert.notEqual((await call("DELETE", `/credit-note/${saved.id}`, { distributorId: "D1", firmId: "F2" }, { user: "other" })).status, 200); assert.deepEqual(await header(id), once);
  });
});
