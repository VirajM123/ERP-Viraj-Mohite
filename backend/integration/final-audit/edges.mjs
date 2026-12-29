// Unusual saved documents, each with the figure worked out by hand. Every one of these was
// wrong (or at risk) before the final audit.   node edges.mjs <state.json> [evidence.json]
import { writeFileSync } from "node:fs";
import mongoose from "mongoose";
import { hashPassword } from "../../auth.js";
import { report } from "../erp-reports/helpers.mjs";
import { PASSWORD, connect } from "../sales-reports/seed.mjs";
import { signInAs } from "./workload.mjs";

const [, , statePath, out] = process.argv; const db = await connect(statePath); const a = { distributorId: "D21", firmId: "F21" }; const id = () => new mongoose.Types.ObjectId();
const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10); const shift = (days) => new Date(Date.parse(today) + days * 864e5).toISOString().slice(0, 10);
for (const { name } of await db.listCollections().toArray()) await db.collection(name).deleteMany(a);
const put = (name, rows) => db.collection(name).insertMany(rows.map((row) => ({ _id: id(), ...a, isActive: true, ...row })));
await db.collection("Mas_Register").insertOne({ ...a, userName: "user-audit21", password: await hashPassword(PASSWORD), firmCode: a.firmId, firmName: "Synthetic Edge 21", role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0 });
const K1 = id(); const V1 = id();
await put("Mas_Company", [{ companyCode: "C1", companyName: "ALPHA" }]); await put("Mas_Godown", [{ godownCode: "G1", godownName: "MAIN" }]);
await put("Mas_Product", [{ productCode: "SOAP", productName: "SOAP 100G", companyCode: "C1", basicUnit: "PCS", boxPack: 12 }]);
await put("Mas_Account", [{ _id: K1, accountCode: "K1", accountName: "ANAND", accountGroup: "SUNDRY DEBTORS" }, { accountCode: "K2", accountName: "DEEPAK", accountGroup: "SUNDRY DEBTORS" }]);
await put("Mas_OtherAccount", [{ _id: V1, accountCode: "V1", accountName: "FACTORY", accountGroup: "SUNDRY CREDITORS" }, { accountCode: "SAL", accountName: "SALARY", accountGroup: "EXPENSES INDIRECT" }]);
const day1 = shift(-60); const bill = (no, party, net, more = {}) => ({ _id: id(), BillSeries: "A", BillNo: no, BillDate: day1, DueDate: day1, PartyCode: party, PartyName: party, CompanyCode: "C1", CompanyName: "ALPHA", GDCode: "G1", BillStatus: "ACTIVE", NetAmount: net, OriginalNetAmount: net, receiptAllocated: 0, items: [{ productCode: "SOAP", unit: "PCS", qty: 10, amount: net }], ...more });
const b1 = bill(1, "K1", 1000); const b3 = bill(3, "K1", 500);
await put("T_Sal_Header", [b1, bill(2, "K1", 300, { NetAmount: 260, CreditNoteAmount: 40 }), { ...b3, receiptAllocated: 200, items: [{ product: "SOAP - SOAP 100G", unit: "PCS", qty: 5, amount: 500 }] }, bill(9, "K2", 700)]);
const note = (no, billNo, net) => ({ CreditNoteSeries: "CN", CreditNoteNo: no, VDate: shift(-30), Status: "Approved", PartyCode: "K1", PartyName: "K1", CompanyCode: "C1", GDCode: "G1", BillSeries: "A", BillNo: billNo, NetAmount: net, items: [] });
// 1: imported, its bill was never lowered. 2: the bill already carries it. 3: imported, and its bill is not here at all.
await put("T_CreditNote_Header", [note(1, 1, 150), note(2, 2, 40), note(3, 77, 25)]);
await put("T_Receipt", [{ receiptSeries: "R", rno: 1, receiptDate: shift(5), partyId: "K1", partyName: "K1", receiptAmount: 200, unadjustedAmount: 0, status: "POSTED", receiptMode: "CASH", idempotencyKey: "e1", receiptBills: [{ salesInvoiceId: b3._id, trnSeries: "A", trnNo: "3", trnDate: day1, nowAdjust: 200, amount: 500 }] }]);
await put("T_Pur_Header", [{ vouSer: "PB", vouNo: 1, invoiceNumber: "X1", invoiceDate: day1, supplierCode: "V1", supplierName: "FACTORY", company: "C1", gdCode: "G1", netAmt: 900, paymentAllocated: 0, items: [{ productCode: "SOAP", unit: "PCS", qty: 100 }] }]);
await put("T_Payment", [{ vSeries: "PY", vNo: 1, vDate: shift(-20), partyCode: "SAL", partyName: "SALARY", amount: 120, status: "POSTED", allocations: [], idempotencyKey: "p1" }, { vSeries: "PY", vNo: 2, vDate: shift(-20), partyCode: "V1", partyName: "FACTORY", amount: 60, status: "POSTED", allocations: [], idempotencyKey: "p2" }]);
const opening = (accountId, accountCode, balanceType, balanceAmount) => ({ accountId, accountCode, accountName: accountCode, status: "POSTED", mode: "OPENING", balanceType, balanceAmount, allocatedAmount: 0, postingDate: day1, date: day1, transactionType: "OPENING", transactionSeries: "OP", transactionNo: accountCode, referenceKey: accountCode });
await put("T_OpeningTransaction", [opening(K1, "K1", "Dr", 80), opening(V1, "V1", "Dr", 45), opening(id(), "LOST1", "Cr", 33), opening(id(), "LOST2", "Dr", 21)]);
const adjust = (no, AdjustmentType, qty) => ({ RequestId: `E${no}`, VoucherRequestId: `E${no}`, VoucherNo: `S${no}`, VoucherDate: shift(-10), AdjustmentType, CompanyCode: "C1", GDCode: "G1", ProdCode: "SOAP", Batch: ".", MRP: 20, Unit: "PCS", Qty: qty, TotalQty: qty, Status: "COMPLETED" });
await put("T_Stock_Adjustment", [adjust(1, "DAMAGE_IN", 8), adjust(2, "DAMAGE_OUT", 3)]);
await put("Mas_Stock", [{ GDCode: "G1", ProdCode: "SOAP", Batch: ".", MRP: 20, PRate: 9, SRate: 12, Qty: 100 - 35 - 8, BoxPack: 12 }]);

const call = await signInAs("user-audit21", a); const results = []; const same = (what, expected, actual) => results.push({ what, expected, actual, ok: JSON.stringify(expected) === JSON.stringify(actual) });
const get = async (slug, changes = {}) => { const answer = await report(call, slug, changes); if (answer.status !== 200) throw new Error(`${slug} ${answer.status} ${answer.message}`); return answer; };
const sum = (rows, key) => Math.round(rows.reduce((total, row) => total + Number(row[key] || 0) * 100, 0)) / 100;
const receivable = await get("bill-outstanding", { asOnDate: today }); const line = (kind) => receivable.rows.filter((row) => row.kind === kind).map((row) => row.net).sort((x, y) => x - y);
same("customer bills still open today; the receipt dated in five days does not settle bill 3 yet", [260, 500, 700, 1000], line("Bill"));
same("imported credit notes are listed as credits, the one its bill carries is not", [-150, -25], line("Credit note"));
same("customer openings: K1 and the unknown debit account", [21, 80], line("Opening"));
same("customer total", 2460 - 175 + 101, sum(receivable.rows, "net"));
const later = await get("bill-outstanding", { asOnDate: shift(6) }); same("six days on, the receipt has settled 200", 2386 - 200, sum(later.rows, "net"));
const payable = await get("bill-payables", { asOnDate: today });
same("supplier side: bill 900, advance 60, debit opening 45, unknown credit 33, and no salary", [["Bill", 900], ["Opening", -45], ["Opening", 33], ["Unallocated payment", -60]], payable.rows.map((row) => [row.kind, row.net]).sort((x, y) => (x[0] + x[1] > y[0] + y[1] ? 1 : -1)));
const both = await get("party-outstanding", { asOnDate: today }); same("an account in neither master is counted once", [1, 1], ["LOST1", "LOST2"].map((code) => both.rows.filter((row) => row.code === code).length));
const board = await call("GET", "/p0/dashboard/summary"); const total = board.json.data?.outstanding;
same("dashboard: customers' bills and openings, without the supplier's 45", 1000 + 260 + 300 + 700 + 80 + 21, total);
const stock = (await call("GET", `/reports/stock-and-sales?${new URLSearchParams({ ...a, fromDate: shift(-15), toDate: today, reportLevel: "unit", reportWith: "summary" })}`)).json.data;
same("stock and sales: one line, opening 65, damage 8 off, damage out 3 changes nothing", [1, 65, 8, 3, 57], [stock.length, stock[0].Opening, stock[0].Damage, stock[0].DamageOut, stock[0].Closing]);
const wider = (await call("GET", `/reports/stock-and-sales?${new URLSearchParams({ ...a, fromDate: day1, toDate: today, reportLevel: "unit", reportWith: "summary" })}`)).json.data;
same("stock and sales: the old text-only line belongs to its product", [1, 0, 100, 35, 57], [wider.length, wider[0].Opening, wider[0].Purchase, wider[0].Sales, wider[0].Closing]);
const failed = results.filter((row) => !row.ok); for (const row of failed) console.log(row.what, "\n  want", JSON.stringify(row.expected), "\n  got ", JSON.stringify(row.actual));
console.log(`${results.length} hand-worked cases, ${failed.length} failed`); if (out) writeFileSync(out, JSON.stringify({ checks: results.length, failed: failed.length, results }, null, 1)); process.exit(failed.length ? 1 : 0);
