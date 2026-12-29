// A firm whose vouchers are all entered through the real API, with an independent record of
// what was typed. verify.mjs works out from that record alone what every report must show.
//   node workload.mjs <state.json> <model.json>
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { writeFileSync } from "node:fs";
import mongoose from "mongoose";
import { hashPassword } from "../../auth.js";
import { periodControl, withOpenedVersion } from "../disposable-api.js";
import { API_PORT } from "../sales-reports/environment.mjs";
import { PASSWORD, connect } from "../sales-reports/seed.mjs";

export const FIRM = { distributorId: "D20", firmId: "F20" };
const base = `http://127.0.0.1:${API_PORT}/api`;
export async function signInAs(userName, scope) {
  const answer = await (await fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userName, password: PASSWORD, firmId: scope.firmId, distributorId: scope.distributorId }) })).json();
  assert.ok(answer.token, `login ${userName}: ${JSON.stringify(answer)}`);
  const call = async (method, route, body) => { const response = await fetch(base + route, { method, headers: { authorization: `Bearer ${answer.token}`, "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: body && JSON.stringify(body) }); return { status: response.status, json: await response.json().catch(() => ({})) }; };
  call.token = answer.token; return call;
}
export const PRODUCTS = {
  SOAP: { name: "SOAP 100G", company: "C1", rate: 157.33, cost: 100.255, mrp: 200, pack: 12, gst: 18, hsn: "3401" }, BISC: { name: "BISCUIT", company: "C1", rate: 41.37, cost: 31.37, mrp: 60, pack: 10, gst: 5, hsn: "1905" },
  SALT: { name: "SALT", company: "C2", rate: 22.5, cost: 12.345, mrp: 30, pack: 1, gst: 0, hsn: "2501" }, OILS: { name: "OIL 1L", company: "C2", rate: 133.49, cost: 111.11, mrp: 160, pack: 6, gst: 12, hsn: "1512" },
  GONE: { name: "WITHDRAWN PRODUCT", company: "C1", rate: 10, cost: 7.77, mrp: 15, pack: 1, gst: 5, hsn: "1905" },
};
export const OPENING = 5000; const COMPANY = { C1: "ALPHA FOODS", C2: "BETA CARE" }; const GODOWN = { G1: "Main Godown", G2: "Annex" };
const CUSTOMERS = { K1: ["ANAND STORES", "A1"], K2: ["ANAND STORES", "A2"], K3: ["GUJARAT MART", "A2"], K4: ["DEEPAK TRADERS", "A1"], K5: ["EKTA PROVISION", "A2"] }; const SUPPLIERS = { V1: "FACTORY ONE", V2: "FACTORY ONE", V3: "LOCAL VENDOR" }; const MEN = { S1: "RAVI", S2: "SUNIL" }; const AREAS = { A1: "NORTH", A2: "SOUTH" };
const P = (value) => Math.sign(value) * Math.round(Math.abs(Number(value || 0)) * 100 + 1e-6);
let seed = 991; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }; const int = (a, b) => a + Math.floor(rnd() * (b - a + 1)); const one = (list) => list[int(0, list.length - 1)];
const dayOf = (index) => new Date(Date.UTC(2026, 3, 1 + index)).toISOString().slice(0, 10); // index 0 = 1 April 2026

async function main() {
  const [, , statePath, modelPath] = process.argv; const db = await connect(statePath); const a = FIRM; const id = () => new mongoose.Types.ObjectId();
  for (const { name } of await db.listCollections().toArray()) await db.collection(name).deleteMany({ $or: [a, { DistributorId: a.distributorId, FirmId: a.firmId }] });
  const put = (name, rows) => db.collection(name).insertMany(rows.map((row) => ({ ...a, isActive: true, ...row })));
  await db.collection("Mas_Register").insertOne({ ...a, userName: "user-audit20", password: await hashPassword(PASSWORD), firmCode: a.firmId, firmName: "Synthetic Audit 20", role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0 });
  await put("Mas_Company", Object.entries(COMPANY).map(([companyCode, companyName]) => ({ _id: id(), companyCode, companyName }))); await put("Mas_Area", Object.entries(AREAS).map(([areaCode, areaName]) => ({ areaCode, areaName }))); await put("Mas_Salesman", Object.entries(MEN).map(([salesmanCode, salesmanName]) => ({ salesmanCode, salesmanName }))); await put("Mas_Godown", Object.entries(GODOWN).map(([godownCode, godownName]) => ({ godownCode, godownName })));
  await put("Mas_Account", Object.entries(CUSTOMERS).map(([accountCode, [accountName, areaCode]]) => ({ accountCode, accountName, areaCode, accountGroup: "SUNDRY DEBTORS", state: accountCode === "K3" ? "Gujarat" : "Maharashtra", ...(accountCode === "K3" ? { gstNo: "24AAAAA0000A1Z5", gstType: "Registered" } : accountCode === "K1" ? { gstNo: "27AAAAA0000A1Z5", gstType: "Registered" } : {}) })));
  await put("Mas_OtherAccount", [...Object.entries(SUPPLIERS).map(([code, name]) => [code, name, "SUNDRY CREDITORS"]), ["CASH1", "Main Cash", "CASH IN HAND"], ["HDFC01", "HDFC BANK", "BANK ACCOUNTS"], ["SAL", "Salary", "EXPENSES INDIRECT"], ["DISC", "Discount Received", "INCOMES"], ["BANK_CHARGES", "Bank Charges", "EXPENSES INDIRECT"], ["ROUND_OFF", "Round Off", "EXPENSES INDIRECT"], ["CAPITAL", "Owner Capital", "CAPITAL ACCOUNT"]].map(([accountCode, accountName, accountGroup]) => ({ accountCode, accountName, accountGroup })));
  await put("Mas_Product", Object.entries(PRODUCTS).map(([productCode, p]) => ({ productCode, productName: p.name, companyId: p.company, srateSelection: "SALES_RATE", basicUnit: "PCS", boxPack: p.pack, gst: p.gst, hsn: p.hsn })));
  const stock = Object.entries(PRODUCTS).flatMap(([code, p]) => ["G1", "G2"].map((GDCode) => ({ GDCode, ProdCode: code, Batch: "B1", MRP: p.mrp, SRate: p.rate, PRate: p.cost, Qty: OPENING, ExpDt: "2027-12-31", IsLocked: "N", BoxPack: p.pack, InBoxPack: 1 }))); await put("Mas_Stock", stock);
  await db.collection("Inv_StockMovement").insertMany(stock.map((row) => ({ ...a, sourceType: "OPENING_STOCK", sourceId: row.ProdCode + row.GDCode, godown: row.GDCode, productCode: row.ProdCode, batch: "B1", mrp: row.MRP, quantityIn: OPENING, quantityOut: 0, movementDate: "2026-04-01" })));
  const chart = (accountCode, accountType, cashBankType = "NONE") => ({ ...a, accountCode, accountName: accountCode, accountType, normalSide: ["ASSET", "EXPENSE"].includes(accountType) ? "DEBIT" : "CREDIT", cashBankType, taxControlType: "NONE" });
  await db.collection("Acc_ChartOfAccounts").insertMany([...Object.keys(CUSTOMERS).map((code) => chart(code, "ASSET")), ...Object.keys(SUPPLIERS).map((code) => chart(code, "LIABILITY")), chart("CASH1", "ASSET", "CASH"), chart("HDFC01", "ASSET", "BANK"), chart("SAL", "EXPENSE"), chart("DISC", "INCOME"), chart("BANK_CHARGES", "EXPENSE"), chart("CAPITAL", "EQUITY"), chart("ROUND_OFF", "EXPENSE"), ...Object.entries({ PURCHASE: "EXPENSE", INPUT_GST: "ASSET", PURCHASE_RETURN: "INCOME", INPUT_GST_REVERSAL: "LIABILITY", SALES: "INCOME", OUTPUT_GST: "LIABILITY", SALES_RETURN: "EXPENSE", OUTPUT_GST_REVERSAL: "ASSET", DISCOUNT_ALLOWED: "EXPENSE", OPENING_BALANCE_EQUITY: "EQUITY" }).map(([code, type]) => chart(code, type))]);
  await db.collection("Acc_PeriodControl").insertOne(periodControl(a));

  const call = await signInAs("user-audit20", a); const refused = [];
  const ok = async (method, route, body) => { const r = await call(method, route, await withOpenedVersion(db, method, route, body)); if (![200, 201].includes(r.status)) throw new Error(`${method} ${route}: ${r.status} ${JSON.stringify(r.json).slice(0, 400)}`); return { ...r.json, id: String(r.json.id || r.json.data?._id || r.json.receipt?._id || "") }; };
  const model = { sales: [], credits: [], purchases: [], debits: [], receipts: [], payments: [], adjustments: [], contras: [], journals: [], openings: [], refused };
  const suppliers = new Map((await db.collection("Mas_OtherAccount").find(a).toArray()).map((row) => [row.accountCode, String(row._id)]));

  // Openings of one customer, entered in the account screen.
  const k4 = await db.collection("Mas_Account").findOne({ ...a, accountCode: "K4" }); const { _id, ...fields } = k4; const openings = [["SAL", "OLD", "11", "2026-01-10", 500.75, "Dr"], ["CRN", "OLD", "12", "2026-02-10", 50.25, "Cr"]];
  for (const path of ["/accounts", "/account"]) { const r = await call("PUT", `${path}/${_id}`, { ...fields, openingDate: "2026-04-01", openingTransactions: openings.map(([transactionType, transactionSeries, transactionNo, date, amount, balanceType]) => ({ transactionType, transactionSeries, transactionNo, date, originalAmount: amount, balanceAmount: amount, balanceType, adjusted: "N", mode: "OPENING" })) }); if (r.status === 200) break; if (r.status !== 404) throw new Error(JSON.stringify(r.json)); }
  model.openings.push({ date: "2026-04-01", party: "K4", amount: P(500.75) - P(50.25) });

  // What a bill must come to, worked out from what was typed.
  const billOf = (lines, igst) => { const parts = lines.map(({ code, qty, unit = "PCS", free = 0, cd = 0 }) => { const p = PRODUCTS[code]; const pack = unit === "BOX" ? p.pack : 1; const rate = unit === "BOX" ? Number((p.rate * p.pack).toFixed(4)) : p.rate; const gross = P(qty * rate); const off = Math.round(gross * cd / 100 + 1e-6); return { code, base: qty * pack, free: free * pack, gross, off, taxable: gross, tax: Math.round(gross * p.gst / 100 + 1e-6) }; }); return parts; };
  const saleBody = (bill) => ({ ...a, salesUnitVersion: 1, BillDate: bill.date, BillSeries: "S", BillNo: 1, BillType: bill.cash ? "Cash" : "Credit", SalesEntryType: "BILLING", CompanyCode: bill.company, CompanyName: COMPANY[bill.company], PartyCode: bill.party, PartyName: CUSTOMERS[bill.party][0], AreaCode: CUSTOMERS[bill.party][1], AreaName: AREAS[CUSTOMERS[bill.party][1]], SalesmanCode: bill.man, SalesmanName: MEN[bill.man], GDCode: bill.godown, Godown: GODOWN[bill.godown], creditOverride: { approved: true, reason: "test" }, ...(bill.igst ? { isIgst: "Y" } : {}),
    items: bill.lines.map(({ code, qty, unit = "PCS", free = 0, cd = 0 }) => { const p = PRODUCTS[code]; return { productCode: code, productName: p.name, batchNo: "B1", mrp: p.mrp, boxPack: p.pack, units: unit, qty, free, rate: unit === "BOX" ? Number((p.rate * p.pack).toFixed(4)) : p.rate, cdPct: cd, salesUnitBasis: { basicUnit: "PCS", rateBasis: unit === "BOX" ? "SELECTED" : "BASIC" } }; }) });
  const makeLines = (company) => { const codes = Object.keys(PRODUCTS).filter((code) => PRODUCTS[code].company === company); return codes.filter((_, i) => i === 0 || rnd() < 0.6).map((code) => ({ code, qty: int(1, 9), unit: rnd() < 0.25 && PRODUCTS[code].pack > 1 ? "BOX" : "PCS", free: rnd() < 0.3 ? int(1, 2) : 0, cd: rnd() < 0.4 ? one([1, 1.5, 2.25]) : 0 })); };
  for (let i = 0; i < 70; i += 1) {
    const company = one(["C1", "C2"]); const party = one(Object.keys(CUSTOMERS)); const bill = { date: dayOf(Math.floor(i * 268 / 70)), company, party, man: one(["S1", "S2"]), godown: one(["G1", "G2"]), igst: party === "K3", cash: rnd() < 0.15, lines: makeLines(company) };
    if (i === 0) bill.date = "2026-04-01"; if (i === 1) bill.date = "2026-04-30"; if (i === 69) bill.date = "2026-12-28";
    const saved = (await ok("POST", "/sales", saleBody(bill))).bill; Object.assign(bill, { id: String(saved._id), series: saved.BillSeries, number: saved.BillNo, net: P(saved.NetAmount), parts: billOf(bill.lines, bill.igst) }); model.sales.push(bill);
  }
  for (const i of [5, 22, 41]) { const bill = model.sales[i]; bill.lines[0].qty += 3; const saved = await ok("PUT", `/sales/${bill.id}`, { ...saleBody(bill), BillNo: bill.number }); bill.parts = billOf(bill.lines, bill.igst); const row = await db.collection("T_Sal_Header").findOne({ _id: new mongoose.Types.ObjectId(bill.id) }); bill.net = P(row.NetAmount); bill.edited = Boolean(saved); }
  for (const i of [9, 33, 50]) { await ok("DELETE", `/sales/${model.sales[i].id}`, { ...a, cancelReason: "test cancellation" }); model.sales[i].cancelled = true; }
  const live = () => model.sales.filter((bill) => !bill.cancelled);

  const buyBody = (bill) => ({ ...a, firmName: "Synthetic Audit 20", invoiceDate: bill.date, vouSer: "PB", vouNo: 1, vno: bill.invoice, supplierCode: bill.supplier, supplierId: suppliers.get(bill.supplier), supplierName: SUPPLIERS[bill.supplier], company: bill.company, companyCode: bill.company, companyName: COMPANY[bill.company], gdCode: bill.godown, godownName: GODOWN[bill.godown], isIgst: "N", invoiceNumber: bill.invoice, purchaseUnitVersion: 1, rounding: 0,
    items: bill.lines.map(({ code, qty, unit, free }, index) => { const p = PRODUCTS[code]; const rate = unit === "BOX" ? Number((p.cost * p.pack).toFixed(4)) : p.cost; return { sr: index + 1, product: `${code} - ${p.name}`, productId: code, productCode: code, productName: p.name, batchNo: "B1", mfgDate: "", expDate: "2027-12-31", unit, unitId: unit, quantity: qty, free, mrp: p.mrp, purRate: rate, salesRate: p.rate, tax: p.gst, disc1: 0, disc2: 0, disc3: 0, boxPack: p.pack, inboxPack: 1, purchaseUnitBasis: { basicUnit: "PCS", enteredQuantity: qty, enteredFreeQuantity: free, enteredRate: rate, rateBasis: unit === "PCS" ? "BASIC" : "SELECTED" } }; }) });
  for (let i = 0; i < 26; i += 1) {
    const company = one(["C1", "C2"]); const bill = { date: dayOf(Math.floor(i * 268 / 26) + 1), company, supplier: one(Object.keys(SUPPLIERS)), godown: one(["G1", "G2"]), invoice: `INV/${i}`, lines: makeLines(company).map(({ cd, ...line }) => line) };
    const saved = (await ok("POST", "/purchase", buyBody(bill))).data.header; Object.assign(bill, { id: String(saved._id), series: saved.vouSer, number: saved.vouNo, net: P(saved.netAmt) }); model.purchases.push(bill);
  }
  await ok("DELETE", `/purchase/${model.purchases[7].id}`, { ...a, cancelReason: "test cancellation" }); model.purchases[7].cancelled = true;
  const bought = () => model.purchases.filter((bill) => !bill.cancelled);
  const later = (date, days) => { const next = new Date(Date.parse(date) + days * 864e5).toISOString().slice(0, 10); return next > "2026-12-28" ? "2026-12-28" : next; };

  // Credit notes: good and damaged goods, one cancelled, one without a bill.
  const note = (kind, target, date, items, against) => { const sale = kind === "credit"; return { ...a, ...(sale ? { CreditNoteSeries: "CN", CreditNoteNo: 1, PartyCode: target.party, PartyName: CUSTOMERS[target.party][0], SalesmanCode: target.man, SalesmanName: MEN[target.man] } : { DebitNoteSeries: "DN", DebitNoteNo: 1, SupplierCode: target.supplier, SupplierName: SUPPLIERS[target.supplier] }), VDate: date, ...(against ? { BillSeries: target.series, BillNo: target.number } : {}), GDCode: target.godown, Godown: GODOWN[target.godown], CompanyCode: target.company, CompanyName: COMPANY[target.company],
    items: items.map(([code, Qty, TRN]) => { const p = PRODUCTS[code]; const Rate = sale ? p.rate : p.cost; const amount = P(Qty * Rate) / 100; return { ProductCode: code, ProductName: p.name, Batch: "B1", MRP: p.mrp, Unit: "PCS", Qty, Free: 0, PRate: p.cost, Rate, GrossAmount: amount, TaxableAmount: amount, GST: p.gst, TRN }; }) }; };
  const addNote = async (kind, target, date, items, against = true) => { const route = kind === "credit" ? "/credit-note" : "/debit-note"; try { const saved = (await ok("POST", route, note(kind, target, date, items, against))).data; const row = { id: String(saved._id), date, party: target.party, supplier: target.supplier, company: target.company, man: target.man, godown: target.godown, bill: against ? target.id : "", net: P(saved.NetAmount), items }; model[kind === "credit" ? "credits" : "debits"].push(row); return row; } catch (error) { refused.push(`${kind} ${against ? "" : "without bill "}${error.message}`); return null; } };
  const returned = live().filter((bill) => !bill.cash).filter((_, i) => i % 5 === 0).slice(0, 11);
  for (const [i, bill] of returned.entries()) await addNote("credit", bill, later(bill.date, int(1, 40)), [[bill.lines[0].code, 1, i % 4 === 1 ? "DGR" : "GDR"]]);
  await addNote("credit", live().find((bill) => bill.party === "K5"), "2026-09-09", [["SALT", 2, "GDR"]], false);
  if (model.credits[2]) { await ok("DELETE", `/credit-note/${model.credits[2].id}`, a); model.credits[2].cancelled = true; }
  for (const bill of bought().filter((_, i) => i % 5 === 1)) await addNote("debit", bill, later(bill.date, int(1, 30)), [[bill.lines[0].code, 1, "GDR"]]);
  await addNote("debit", bought()[0], "2026-08-08", [[bought()[0].lines[0].code, 2, "GDR"]], false);
  if (model.debits[1]) { await ok("DELETE", `/debit-note/${model.debits[1].id}`, a); model.debits[1].cancelled = true; }

  // Stock vouchers of all four kinds, on several dates.
  for (let i = 0; i < 16; i += 1) { const type = ["DAMAGE_IN", "IN", "DAMAGE_OUT", "OUT"][i % 4]; const row = { type, date: dayOf(20 + i * 15), code: i % 8 < 4 ? "SOAP" : "OILS", godown: "G1", qty: type === "DAMAGE_IN" ? int(8, 12) : int(1, 5) }; const p = PRODUCTS[row.code]; await ok("POST", "/stock/adjust", { rows: [{ ...a, requestId: `a20-${i}`, adjustmentType: type, voucherDate: row.date, gdCode: "G1", godownName: GODOWN.G1, prodCode: row.code, productName: p.name, companyCode: p.company, batch: "B1", mrp: p.mrp, quantity: row.qty, purchaseRate: p.cost, salesRate: p.rate, boxPack: p.pack, expiryDate: "2027-12-31", narration: `audit ${type}` }] }); model.adjustments.push(row); }

  // Receipts: part, full, with discount, more than the bills, cheques, one reversed, bounced cheques.
  const open = new Map(live().map((bill) => [bill.id, bill.net - model.credits.filter((n) => n.bill === bill.id && !n.cancelled).reduce((sum, n) => sum + n.net, 0)]));
  const firstDate = (bill) => [bill.date, ...model.credits.filter((n) => n.bill === bill.id).map((n) => n.date)].sort().at(-1);
  for (const [i, bill] of live().filter((_, index) => index % 3 !== 2).entries()) {
    const due = open.get(bill.id); if (due < 2000) continue; const mode = ["Cash", "Cheque", "NEFT", "Cash"][i % 4]; const discount = i % 6 === 0 ? 150 : 0; const applied = i % 2 ? due - discount : Math.floor(due / 3); const extra = i % 9 === 4 ? 12345 : 0; const date = later(firstDate(bill), int(0, 35)); const cheque = mode === "Cheque";
    const saved = await ok("POST", "/transaction/receipt", { receiptDate: date, partyId: bill.party, partyName: CUSTOMERS[bill.party][0], salesmanId: bill.man, salesmanName: MEN[bill.man], bankCash: mode === "Cash" ? "Main Cash" : "HDFC BANK", receiptMode: mode, receiptAmount: (applied + extra) / 100, billSeries: "R", receiptBills: [{ trnSeries: bill.series, trnNo: String(bill.number), trnDate: bill.date, amount: bill.net / 100, balanceAmt: due / 100, nowAdjust: applied / 100, discAmt: discount / 100 }], ...(cheque ? { chequeNo: String(500100 + i), chequeDate: date, drawerBankName: "SBI" } : {}) });
    model.receipts.push({ id: saved.id, date, party: bill.party, man: bill.man, mode, account: mode === "Cash" ? "CASH1" : "HDFC01", amount: applied + extra, applied, discount, bill: bill.id }); open.set(bill.id, due - applied - discount);
  }
  { const row = model.receipts[3]; await ok("DELETE", `/transaction/receipt/${row.id}`, { reason: "test reversal" }); row.reversed = true; }
  for (const [i, row] of model.receipts.filter((r) => r.mode === "Cheque" && !r.reversed).slice(0, 4).entries()) {
    const docket = await ok("POST", "/transaction/pdc-docket", { docSeries: "PDC", docDate: row.date, pdcDate: row.date, depositDate: row.date, houseBank: "HDFC BANK", fromDate: "2026-04-01", toDate: "2026-12-31", cheques: [{ receiptId: row.id, amount: row.amount / 100 }] });
    await ok("POST", `/transaction/pdc-docket/${docket.id}/present`, { presentedDate: row.date }); const back = later(row.date, 6 + i * 9); await ok("POST", "/transaction/cheque-bounce", { receiptId: row.id, trnSeries: "CB", chqBounceDate: back, chqBounceCharges: 0, narration: "insufficient funds" }); row.bounced = back;
  }
  // Payments: against bills, on account with a discount received, to an expense, one reversed.
  const pay = async (row, body) => { const saved = await ok("POST", "/transaction/payment", { vSeries: "PY", vDate: row.date, partyCode: row.party, partyName: SUPPLIERS[row.party] || "Salary", bankCash: row.account, amount: row.amount / 100, ...body }); model.payments.push({ ...row, id: saved.id }); };
  for (const [i, bill] of bought().filter((_, index) => index % 3 !== 1).entries()) { const back = model.debits.filter((n) => n.bill === bill.id && !n.cancelled).reduce((sum, n) => sum + n.net, 0); const applied = i % 2 ? bill.net - back : Math.floor((bill.net - back) / 2); const received = i % 5 === 0 ? 125 : 0; const date = later(bill.date, int(31, 60)); await pay({ date, party: bill.supplier, account: i % 3 ? "HDFC01" : "CASH1", amount: applied - received, settled: applied, applied, discount: received, bill: bill.id }, { ...(received ? { adjustments: [{ accountCode: "DISC", amount: received / 100, drCr: "Cr" }] } : {}), allocations: [{ trn: "PUR", trnSeries: "PB", voucherNo: String(bill.number), purchaseId: bill.id, amount: bill.net / 100, allocatedAmount: applied / 100 }] }); }
  await pay({ date: "2026-07-25", party: "V3", account: "CASH1", amount: 9010, settled: 9010, applied: 0, discount: 0 }, { allocations: [] }); await pay({ date: "2026-07-26", party: "SAL", account: "CASH1", amount: 12000, settled: 12000, applied: 0, discount: 0 }, { allocations: [] });
  { const row = model.payments[2]; await ok("DELETE", `/transaction/payment/${row.id}`, { reason: "test reversal" }); row.reversed = true; }
  for (const [date, amount] of [["2026-05-15", 7550], ["2026-10-01", 10001]]) { await ok("POST", "/transaction/contra", { transactionDate: date, transactionType: "CASH DEPOSIT", amount: amount / 100, creditAccountCode: "CASH1", debitAccountCode: "HDFC01" }); model.contras.push({ date, amount, from: "CASH1", to: "HDFC01" }); }
  for (const [date, lines, cancel] of [["2026-04-02", [["CASH1", 500000], ["HDFC01", 1000010], ["CAPITAL", -1500010]]], ["2026-08-31", [["SAL", 40], ["HDFC01", -40]]], ["2026-09-01", [["SAL", 900], ["CAPITAL", -900]], true]]) { const saved = await ok("POST", "/p0/journal-voucher", { vDate: date, narration: "audit", lines: lines.map(([accountCode, value]) => (value > 0 ? { accountCode, debit: value / 100 } : { accountCode, credit: -value / 100 })) }); if (cancel) await ok("DELETE", `/p0/journal-voucher/${saved.id}`, { reason: "test" }); model.journals.push({ date, lines, cancelled: Boolean(cancel) }); }
  // The product is withdrawn after it was traded; its stock and history remain.
  await db.collection("Mas_Product").updateOne({ ...a, productCode: "GONE" }, { $set: { isActive: false } });
  writeFileSync(modelPath, JSON.stringify(model)); console.log(Object.fromEntries(Object.entries(model).map(([key, rows]) => [key, rows.length])), refused); await mongoose.disconnect();
}
if (process.argv[1]?.endsWith("workload.mjs")) await main();
