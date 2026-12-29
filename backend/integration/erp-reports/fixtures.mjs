// Fixtures for the reports outside Sales Reports: one firm whose vouchers are saved
// through the real API, awkward older documents, a second firm with the same codes,
// and firms with many lines for speed checks. Needs the disposable database of
// ../sales-reports/environment.mjs with its Sales fixtures already in it.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { hashPassword } from "../../auth.js";
import { periodControl, withOpenedVersion } from "../disposable-api.js";
import { API_PORT } from "../sales-reports/environment.mjs";
import { PASSWORD, connect } from "../sales-reports/seed.mjs";

export { PASSWORD, connect };
export const FIRMS = { books: { distributorId: "D8", firmId: "F8" }, twin: { distributorId: "D8", firmId: "F8B" }, rival: { distributorId: "D9", firmId: "F8" }, ledger: { distributorId: "D10", firmId: "F10" }, vast: { distributorId: "D11", firmId: "F11" } };
const base = `http://127.0.0.1:${API_PORT}/api`;
export async function signIn(user, firmId = (FIRMS[user] || FIRMS.books).firmId, distributorId) {
  const answer = await (await fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userName: `user-${user}`, password: PASSWORD, firmId, distributorId }) })).json();
  assert.ok(answer.token, `login ${user}: ${JSON.stringify(answer)}`);
  const call = async (method, route, body, key) => { const response = await fetch(base + route, { method, headers: { authorization: `Bearer ${answer.token}`, "content-type": "application/json", "Idempotency-Key": key || crypto.randomUUID() }, body: body && JSON.stringify(body) }); return { status: response.status, json: await response.json().catch(() => ({})) }; };
  call.token = answer.token; return call;
}
const RATE = { X: 157.33, Y: 41.37, Z: 22.5 };
const id = () => new mongoose.Types.ObjectId();
const chart = (accountCode, accountName, accountType, normalSide, cashBankType = "NONE", more = {}) => ({ accountCode, accountName, accountType, normalSide, cashBankType, taxControlType: "NONE", ...more });

async function users(db) {
  const password = await hashPassword(PASSWORD);
  for (const [key, scope] of Object.entries(FIRMS)) await db.collection("Mas_Register").insertOne({ ...scope, userName: `user-${key}`, password, firmCode: scope.firmId, firmName: `Synthetic ${key}`, role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0 });
  // Users who may see nothing, and purchase reports only.
  for (const [name, permissions] of [["nobody", {}], ["buyer", { reports: { PURCHASE_REPORT: { view: true } } }]]) {
    await db.collection("Mas_User").insertOne({ ...FIRMS.books, userName: `user-${name}`, password, firmName: "Synthetic books", role: "USER", isActive: true, sessionVersion: 0 });
    await db.collection("Mas_SecuritySetup").insertOne({ ...FIRMS.books, userId: `user-${name}`, userName: `user-${name}`, role: "USER", isActive: true, permissions });
  }
}

async function masters(db) {
  const a = FIRMS.books; const put = (name, rows, scope = a) => db.collection(name).insertMany(rows.map((row) => ({ ...scope, isActive: true, ...row })));
  await put("Mas_Company", [{ _id: id(), companyCode: "C1", companyName: "ALPHA FOODS" }, { _id: id(), companyCode: "C2", companyName: "BETA CARE" }]);
  await put("Mas_Area", [{ areaCode: "A1", areaName: "NORTH" }, { areaCode: "A2", areaName: "SOUTH" }, { areaCode: "A3", areaName: "CLOSED AREA", isActive: false }]);
  await put("Mas_Salesman", [{ salesmanCode: "S1", salesmanName: "RAVI" }, { salesmanCode: "S2", salesmanName: "SUNIL" }]);
  await put("Mas_Godown", [{ godownCode: "G1", godownName: "Main Godown" }, { godownCode: "G2", godownName: "Annex" }]);
  await put("Mas_Account", [
    { accountCode: "P1", accountName: "SHREE TRADERS", areaCode: "A1", gstNo: "27AAAAA0000A1Z5", gstType: "Registered", state: "Maharashtra", creditAmt: 1000, creditDays: 15, creditBills: 3 }, { accountCode: "P2", accountName: "SHREE TRADERS", areaCode: "A2", state: "Maharashtra" },
    { accountCode: "P3", accountName: "GUJARAT STORES", areaCode: "A2", gstNo: "24AAAAA0000A1Z5", gstType: "Registered", state: "Gujarat" }, { accountCode: "P4", accountName: "=CMD|'x'!A1", areaCode: "A1", blackListed: "YES" }, { accountCode: "P5", accountName: "CLOSED CUSTOMER", areaCode: "A1", isActive: false },
  ].map((row) => ({ accountGroup: "SUNDRY DEBTORS", ...row })));
  await put("Mas_OtherAccount", [
    ["V1", "SAME NAME SUPPLY", "SUNDRY CREDITORS", { gstNo: "27BBBBB0000B1Z5", state: "Maharashtra" }], ["V2", "SAME NAME SUPPLY", "SUNDRY CREDITORS", { gstNo: "24CCCCC0000C1Z5", state: "Gujarat" }], ["V3", "SMALL VENDOR", "SUNDRY CREDITORS"], ["V9", "OLD VENDOR", "SUNDRY CREDITORS", { isActive: false }],
    ["CASH1", "Main Cash", "CASH IN HAND"], ["HDFC01", "HDFC BANK", "BANK ACCOUNTS"], ["ICICI1", "ICICI BANK", "BANK ACCOUNTS"], ["SAL", "Salary", "EXPENSES INDIRECT"], ["DISC", "Discount Received", "INCOMES"], ["BANK_CHARGES", "Bank Charges", "EXPENSES INDIRECT"], ["ROUND_OFF", "Round Off", "EXPENSES INDIRECT"], ["CAPITAL", "Owner Capital", "CAPITAL ACCOUNT"],
  ].map(([accountCode, accountName, accountGroup, more]) => ({ accountCode, accountName, accountGroup, ...more })));
  await put("Mas_Product", [
    { productCode: "X", productName: "XTRA SOAP 100G", companyId: "C1", srateSelection: "SALES_RATE", basicUnit: "PCS", boxPack: 12, gst: 18, hsn: "3401", weight: 0.1, Reorder_Level: 5000, Min_Stock_Holding: 10 }, { productCode: "Y", productName: "YUMMY BISCUIT", companyId: "C1", srateSelection: "SALES_RATE", basicUnit: "PCS", boxPack: 10, gst: 5, hsn: "1905" },
    { productCode: "Z", productName: "ZERO RATED SALT", companyId: "C2", srateSelection: "SALES_RATE", basicUnit: "PCS", boxPack: 1, gst: 0, hsn: "2501" }, { productCode: "N", productName: "NEVER STOCKED", companyId: "C2", srateSelection: "SALES_RATE", basicUnit: "PCS", boxPack: 1, gst: 5, hsn: "2501", Reorder_Level: 7 }, { productCode: "L", productName: "LOCKED PRODUCT", companyId: "C2", srateSelection: "SALES_RATE", basicUnit: "PCS", boxPack: 1, gst: 5, locked: true },
  ]);
  // Opening stock, with its movement, before the first voucher.
  const stock = [["X", "B1", 200, 100.255, "G1", 500, "2027-01-15"], ["X", "B1", 200, 100.255, "G2", 100, "2027-01-15"], ["X", "B2", 210, 101.5, "G1", 40, "2026-10-31"], ["Y", "B1", 60, 31.37, "G1", 300, "2027-06-30"], ["Z", "B1", 30, 12.345, "G2", 200, ""], ["Z", "B7", 0, 0, "G2", 3, "12/2026"]];
  await put("Mas_Stock", stock.map(([ProdCode, Batch, MRP, PRate, GDCode, Qty, ExpDt]) => ({ GDCode, ProdCode, Batch, MRP, SRate: RATE[ProdCode], PRate, Qty, ExpDt, IsLocked: "N", BoxPack: { X: 12, Y: 10, Z: 1 }[ProdCode], InBoxPack: 1 })));
  await db.collection("Inv_StockMovement").insertMany(stock.map(([productCode, batch, mrp, , godown, quantityIn]) => ({ ...a, sourceType: "OPENING_STOCK", sourceId: `${productCode}${batch}${godown}`, godown, productCode, batch, mrp, quantityIn, quantityOut: 0, movementDate: "2026-04-01" })));
  await db.collection("Acc_ChartOfAccounts").insertMany([
    chart("P1", "SHREE TRADERS", "ASSET", "DEBIT"), chart("P2", "SHREE TRADERS", "ASSET", "DEBIT"), chart("P3", "GUJARAT STORES", "ASSET", "DEBIT"), chart("P4", "P FOUR", "ASSET", "DEBIT"), chart("V1", "SAME NAME SUPPLY", "LIABILITY", "CREDIT"), chart("V2", "SAME NAME SUPPLY", "LIABILITY", "CREDIT"), chart("V3", "SMALL VENDOR", "LIABILITY", "CREDIT"),
    chart("CASH1", "Main Cash", "ASSET", "DEBIT", "CASH"), chart("HDFC01", "HDFC BANK", "ASSET", "DEBIT", "BANK"), chart("SAL", "Salary", "EXPENSE", "DEBIT"), chart("DISC", "Discount Received", "INCOME", "CREDIT"), chart("BANK_CHARGES", "Bank Charges", "EXPENSE", "DEBIT"), chart("CAPITAL", "Owner Capital", "EQUITY", "CREDIT"), chart("ROUND_OFF", "Round Off", "EXPENSE", "DEBIT"),
    ...[["PURCHASE", "EXPENSE"], ["INPUT_GST", "ASSET"], ["PURCHASE_RETURN", "INCOME"], ["INPUT_GST_REVERSAL", "LIABILITY"], ["SALES", "INCOME"], ["OUTPUT_GST", "LIABILITY"], ["SALES_RETURN", "EXPENSE"], ["OUTPUT_GST_REVERSAL", "ASSET"], ["DISCOUNT_ALLOWED", "EXPENSE"], ["OPENING_BALANCE_EQUITY", "EQUITY"]].map(([code, type]) => chart(code, code, type, ["ASSET", "EXPENSE"].includes(type) ? "DEBIT" : "CREDIT")),
  ].map((row) => ({ ...a, ...row })));
  await db.collection("Acc_PeriodControl").insertMany(Object.values(FIRMS).slice(0, 3).map((scope) => periodControl(scope)));
}

export const made = {};
async function vouchers(db) {
  const a = FIRMS.books; const call = await signIn("books");
  const ok = async (method, route, body) => { const r = await call(method, route, await withOpenedVersion(db, method, route, body)); assert.ok([200, 201].includes(r.status), `${method} ${route}: ${r.status} ${JSON.stringify(r.json).slice(0, 500)}`); return { ...r.json, id: String(r.json.id || r.json.data?._id || r.json.receipt?._id || "") }; };
  const P = { X: { mrp: 200, boxPack: 12, tax: 18, name: "XTRA SOAP 100G" }, Y: { mrp: 60, boxPack: 10, tax: 5, name: "YUMMY BISCUIT" }, Z: { mrp: 30, boxPack: 1, tax: 0, name: "ZERO RATED SALT" } };
  // --- Openings, before anything is settled against them ---
  for (const [collectionName, route, code, rows] of [["Mas_Account", "account", "P1", [["SAL", "OLD", "11", "2026-01-10", 500.75, "Dr"], ["CRN", "OLD", "12", "2026-02-10", 50.25, "Cr"]]]]) {
    const account = await db.collection(collectionName).findOne({ ...a, accountCode: code }); const { _id, ...fields } = account;
    const body = { ...fields, openingDate: "2026-04-01", openingTransactions: rows.map(([transactionType, transactionSeries, transactionNo, date, amount, balanceType]) => ({ transactionType, transactionSeries, transactionNo, date, originalAmount: amount, balanceAmount: amount, balanceType, adjusted: "N", mode: "OPENING" })) };
    const routes = { account: ["/accounts", "/account"], "other-account": ["/other-accounts", "/other-account"] }[route]; let last;
    for (const path of routes) { last = await call("PUT", `${path}/${_id}`, body); if (last.status !== 404) break; } assert.equal(last.status, 200, `opening ${code}: ${JSON.stringify(last.json).slice(0, 400)}`);
  }
  // The Other Account screen keeps an opening balance without posting it. The second one has the posted form.
  await db.collection("Mas_OtherAccount").updateOne({ ...a, accountCode: "V1" }, { $set: { openingBal: 900.5, openingBalType: "Cr", openingDate: "2026-04-01" } });
  const second = await db.collection("Mas_OtherAccount").findOne({ ...a, accountCode: "V2" }); const opened = id();
  await db.collection("T_OpeningTransaction").insertOne({ _id: opened, ...a, accountId: second._id, accountCode: "V2", accountName: second.accountName, referenceKey: "PUR|OLD|21", transactionType: "PUR", transactionSeries: "OLD", transactionNo: "21", date: "2026-03-01", postingDate: "2026-04-01", originalAmount: 900.5, balanceAmount: 640.4, balanceType: "Cr", mode: "OPENING", allocatedAmount: 0, status: "POSTED" });
  await db.collection("Acc_Journal").insertOne({ ...a, sourceType: "OPENING_BALANCE", sourceId: String(opened), postingVersion: 1, documentNo: "PUR OLD/21", documentDate: "2026-04-01", status: "POSTED", reversalOf: null, createdBy: "x", createdAt: new Date(), lines: [{ accountCode: "OPENING_BALANCE_EQUITY", debit: 640.4, credit: 0, narration: "" }, { accountCode: "V2", debit: 0, credit: 640.4, narration: "" }] });
  // --- Purchases ---
  const buy = (supplier, company, godown, date, invoiceNumber, lines, more = {}) => ({ ...a, firmName: "Synthetic books", invoiceDate: date, vouSer: "PB", vouNo: 1, vno: invoiceNumber, supplierCode: supplier, supplierName: supplier === "V3" ? "SMALL VENDOR" : "SAME NAME SUPPLY", company, companyCode: company, companyName: company === "C1" ? "ALPHA FOODS" : "BETA CARE", gdCode: godown, godownName: godown === "G1" ? "Main Godown" : "Annex", isIgst: "N", invoiceNumber, purchaseUnitVersion: 1, rounding: 0, ...more,
    items: lines.map(([code, batchNo, quantity, free, rate, disc = {}, unit = "PCS"], index) => ({ sr: index + 1, product: `${code} - ${P[code].name}`, productId: code, productCode: code, productName: P[code].name, batchNo, mfgDate: "", expDate: "", unit, unitId: unit, quantity, free, mrp: P[code].mrp, purRate: rate, salesRate: RATE[code], tax: P[code].tax, disc1: disc.d1 || 0, disc2: disc.d2 || 0, disc3: disc.d3 || 0, boxPack: P[code].boxPack, inboxPack: 1, purchaseUnitBasis: { basicUnit: "PCS", enteredQuantity: quantity, enteredFreeQuantity: free, enteredRate: rate, rateBasis: unit === "PCS" ? "BASIC" : "SELECTED" } })) });
  const suppliers = new Map((await db.collection("Mas_OtherAccount").find(a).toArray()).map((row) => [row.accountCode, String(row._id)]));
  const purchase = async (name, body) => { made[name] = (await ok("POST", "/purchase", { ...body, supplierId: suppliers.get(body.supplierCode) })).data.header; };
  await purchase("buyBox", buy("V1", "C1", "G1", "2026-05-02", "INV/1", [["X", "B1", 2, 1, 841, { d1: 5, d2: 2 }, "BOX"], ["Y", "B1", 7, 0, 31.37]]));
  await purchase("buyIgst", buy("V2", "C1", "G1", "2026-05-31", "INV/1", [["X", "B3", 33, 3, 99.99, { d3: 1.5 }]], { isIgst: "Y", rounding: 0.13 }));
  await purchase("buyZero", buy("V3", "C2", "G2", "2026-06-01", "Z-9", [["Z", "B1", 11, 0, 12.35]]));
  await purchase("buyVoid", buy("V1", "C1", "G1", "2026-06-05", "INV/2", [["X", "B1", 5, 0, 100]]));
  await purchase("buyEdit", buy("V1", "C1", "G2", "2026-07-07", "INV/3", [["Y", "B1", 9, 1, 33.33]]));
  await purchase("buyLast", buy("V1", "C1", "G1", "2027-03-31", "INV/4", [["X", "B1", 1, 0, 100.01]])).catch((error) => { if (!/future|date/i.test(error.message)) throw error; });
  await ok("DELETE", `/purchase/${made.buyVoid._id}`, { ...a, cancelReason: "test cancellation" });
  await ok("PUT", `/purchase/${made.buyEdit._id}`, { ...buy("V1", "C1", "G2", "2026-07-07", "INV/3", [["Y", "B1", 6, 1, 33.33]]), vouNo: made.buyEdit.vouNo, supplierId: suppliers.get("V1") });
  const back = async (name, from, date, items) => { made[name] = (await ok("POST", "/debit-note", { ...a, DebitNoteSeries: "DN", DebitNoteNo: 1, VDate: date, BillSeries: from.vouSer, BillNo: from.vouNo, SupplierCode: from.supplierCode, SupplierName: from.supplierName, GDCode: from.gdCode, CompanyCode: "C1", CompanyName: "ALPHA FOODS",
    items: items.map(([code, Batch, Qty, rate]) => ({ ProductCode: code, ProductName: P[code].name, Batch, MRP: P[code].mrp, Qty, Free: 0, Unit: "PCS", PRate: rate, Rate: rate, GrossAmount: Math.round(Qty * rate * 100) / 100, TaxableAmount: Math.round(Qty * rate * 100) / 100, GST: P[code].tax, TRN: "GDR" })) })).data; };
  await back("dnOne", made.buyBox, "2026-06-15", [["X", "B1", 3, 65.25]]); await back("dnVoid", made.buyBox, "2026-06-16", [["Y", "B1", 1, 31.37]]);
  await ok("DELETE", `/debit-note/${made.dnVoid._id}`, a);
  // --- Sales and credit notes ---
  for (const [ProdCode, SRate] of Object.entries(RATE)) await db.collection("Mas_Stock").updateMany({ ...a, ProdCode }, { $set: { SRate } });
  const NAME = { P1: "SHREE TRADERS", P2: "SHREE TRADERS", P3: "GUJARAT STORES", P4: "=CMD|'x'!A1" };
  const sale = async (name, date, party, company, godown, man, lines, more = {}) => { made[name] = (await ok("POST", "/sales", { ...a, salesUnitVersion: 1, BillDate: date, BillSeries: "S", BillNo: 1, BillType: "Credit", SalesEntryType: "BILLING", CompanyCode: company, CompanyName: company === "C1" ? "ALPHA FOODS" : "BETA CARE", PartyCode: party, PartyName: NAME[party], AreaCode: party === "P1" ? "A1" : "A2", AreaName: party === "P1" ? "NORTH" : "SOUTH", SalesmanCode: man, SalesmanName: man === "S1" ? "RAVI" : "SUNIL", GDCode: godown, Godown: godown === "G1" ? "Main Godown" : "Annex", creditOverride: { approved: true, reason: "test" }, ...more,
    items: lines.map(([code, qty, free = 0, cd = 0]) => ({ productCode: code, productName: P[code].name, batchNo: "B1", mrp: P[code].mrp, boxPack: P[code].boxPack, units: "PCS", qty, free, rate: RATE[code], cdPct: cd, salesUnitBasis: { basicUnit: "PCS", rateBasis: "BASIC" } })) })).bill; };
  await sale("s1", "2026-05-10", "P1", "C1", "G1", "S1", [["X", 3, 1, 1.5], ["Y", 7]]); await sale("s2", "2026-05-31", "P2", "C1", "G1", "S2", [["Y", 13]], { BillType: "Cash" });
  await sale("s3", "2026-06-01", "P3", "C1", "G1", "S2", [["X", 11]], { isIgst: "Y" }); await sale("s4", "2026-06-20", "P2", "C2", "G2", "S1", [["Z", 9]]);
  await sale("s5", "2026-07-02", "P1", "C1", "G1", "S1", [["X", 20]]); await sale("sVoid", "2026-07-03", "P1", "C1", "G1", "S1", [["X", 50]]); await sale("s6", "2026-07-04", "P2", "C1", "G1", "S2", [["X", 2], ["Y", 1]]); await sale("s7", "2026-07-04", "P3", "C1", "G1", "S2", [["Y", 5]], { isIgst: "Y" });
  await ok("DELETE", `/sales/${made.sVoid._id}`, { ...a, cancelReason: "test cancellation" });
  const credit = async (name, bill, date, code, Qty, TRN = "GDR") => { made[name] = (await ok("POST", "/credit-note", { ...a, CreditNoteSeries: "CN", CreditNoteNo: 1, VDate: date, BillSeries: "S", BillNo: bill.BillNo, PartyCode: bill.PartyCode, PartyName: bill.PartyName, GDCode: "G1", Godown: "Main Godown", CompanyCode: "C1", CompanyName: "ALPHA FOODS", SalesmanCode: bill.SalesmanCode, SalesmanName: bill.SalesmanName,
    items: [{ ProductCode: code, ProductName: P[code].name, Batch: "B1", MRP: P[code].mrp, Unit: "PCS", Qty, PRate: 100.255, Rate: RATE[code], GrossAmount: Math.round(Qty * RATE[code] * 100) / 100, TaxableAmount: Math.round(Qty * RATE[code] * 100) / 100, GST: P[code].tax, TRN }] })).data; };
  await credit("c1", made.s3, "2026-07-10", "X", 2); await credit("c2", made.s5, "2026-08-01", "X", 1, "DGR");
  // --- Stock vouchers ---
  for (const [adjustmentType, quantity, voucherDate] of [["IN", 6, "2026-08-05"], ["OUT", 4, "2026-08-06"], ["DAMAGE_IN", 5, "2026-08-07"], ["DAMAGE_OUT", 2, "2026-08-08"]]) await ok("POST", "/stock/adjust", { rows: [{ ...a, requestId: `erp-${adjustmentType}`, adjustmentType, voucherDate, gdCode: "G1", godownName: "Main Godown", prodCode: "X", productName: P.X.name, companyCode: "C1", batch: "B1", mrp: 200, quantity, prate: 100.255, narration: `check ${adjustmentType}` }] });
  // --- Money ---
  const billOf = (bill, nowAdjust, discAmt = 0) => ({ trnSeries: bill.BillSeries, trnNo: String(bill.BillNo), trnDate: bill.BillDate, amount: bill.NetAmount, balanceAmt: bill.NetAmount, nowAdjust, discAmt });
  const receive = async (name, date, bill, amount, bills, more = {}) => { made[name] = await ok("POST", "/transaction/receipt", { receiptDate: date, partyId: bill.PartyCode, partyName: bill.PartyName, salesmanId: bill.SalesmanCode, salesmanName: bill.SalesmanName, bankCash: "Main Cash", receiptMode: "Cash", receiptAmount: amount, billSeries: "R", receiptBills: bills, ...more }); };
  const cheque = (chequeNo, chequeDate) => ({ receiptMode: "Cheque", bankCash: "HDFC BANK", chequeNo, chequeDate, drawerBankName: "SBI" });
  await receive("r1", "2026-06-10", made.s1, 400, [billOf(made.s1, 400, 1.5)]); await receive("r2", "2026-06-12", made.s2, 700.5, [billOf(made.s2, 300)], { receiptMode: "NEFT", bankCash: "HDFC BANK" });
  await receive("r3", "2026-07-15", made.s5, 1000, [billOf(made.s5, 1000)], cheque("112233", "2026-07-15")); await receive("r4", "2026-07-16", made.s7, 100.25, [billOf(made.s7, 100.25)], cheque("445566", "2026-09-30"));
  await receive("rVoid", "2026-07-17", made.s4, 50, [billOf(made.s4, 50)]); await ok("DELETE", `/transaction/receipt/${made.rVoid.id}`, { reason: "test reversal" });
  await ok("POST", "/transaction/pdc-docket", { docSeries: "PDC", docDate: "2026-07-18", pdcDate: "2026-07-18", depositDate: "2026-07-18", houseBank: "HDFC BANK", fromDate: "2026-07-01", toDate: "2026-12-31", cheques: [{ receiptId: made.r4.id, amount: 100.25 }] });
  const presented = await ok("POST", "/transaction/pdc-docket", { docSeries: "PDC", docDate: "2026-07-20", pdcDate: "2026-07-20", depositDate: "2026-07-20", houseBank: "HDFC BANK", fromDate: "2026-07-01", toDate: "2026-12-31", cheques: [{ receiptId: made.r3.id, amount: 1000 }] });
  await ok("POST", `/transaction/pdc-docket/${presented.id}/present`, { presentedDate: "2026-07-20" });
  await ok("POST", "/transaction/cheque-bounce", { receiptId: made.r3.id, trnSeries: "CB", chqBounceDate: "2026-08-20", chqBounceCharges: 0, narration: "insufficient funds" });
  const pay = async (name, body) => { made[name] = await ok("POST", "/transaction/payment", { vSeries: "PY", ...body }); };
  await pay("pay1", { vDate: "2026-06-25", partyCode: "V1", partyName: "SAME NAME SUPPLY", bankCash: "HDFC01", amount: 500, adjustments: [{ accountCode: "DISC", amount: 20.5, drCr: "Cr" }], allocations: [{ trn: "PUR", trnSeries: "PB", voucherNo: String(made.buyBox.vouNo), purchaseId: made.buyBox._id, amount: made.buyBox.netAmt, allocatedAmount: 510.25 }] });
  await pay("pay2", { vDate: "2026-07-25", partyCode: "V2", partyName: "SAME NAME SUPPLY", bankCash: "CASH1", amount: 90.1, allocations: [] }); await pay("pay3", { vDate: "2026-07-26", partyCode: "SAL", partyName: "Salary", bankCash: "CASH1", amount: 120, allocations: [] });
  await ok("POST", "/transaction/contra", { transactionDate: "2026-07-27", transactionType: "CASH DEPOSIT", amount: 75.5, creditAccountCode: "CASH1", debitAccountCode: "HDFC01" });
  made.jv = await ok("POST", "/p0/journal-voucher", { vDate: "2026-07-28", reference: "REF-1", narration: "Capital brought in", lines: [{ accountCode: "HDFC01", debit: 1000.1 }, { accountCode: "SAL", debit: 0.4 }, { accountCode: "CAPITAL", credit: 1000.5 }] });
  const gone = await ok("POST", "/p0/journal-voucher", { vDate: "2026-07-29", lines: [{ accountCode: "SAL", debit: 9 }, { accountCode: "CAPITAL", credit: 9 }] }); await ok("DELETE", `/p0/journal-voucher/${gone.id}`, { reason: "test" });
  // --- A load and its settlement ---
  const loaded = [made.s4, made.s6]; await db.collection("T_Sal_Header").updateMany({ _id: { $in: loaded.map((bill) => new mongoose.Types.ObjectId(String(bill._id))) } }, { $set: { IsLoaded: true, LoadSeries: "L", LoadNo: 7 } });
  await db.collection("T_Load_Header").insertMany([{ DistributorId: a.distributorId, FirmId: a.firmId, LoadSeries: "L", LoadNo: 7, LoadDate: "2026-07-06", CompanyCode: "C1", CompanyName: "ALPHA FOODS", VehicleNo: "MH12AB1234", DeliveryBoyName: "GANESH", SalesmanName: "SUNIL", IsCancelled: false, TotalBills: 2, Bills: loaded.map((bill) => ({ SalesBillId: String(bill._id), Series: "S", BillSeries: "S", BillNo: bill.BillNo, BillDate: bill.BillDate, PartyCode: bill.PartyCode, PartyName: bill.PartyName, Amount: bill.NetAmount })), TotalAmount: loaded.reduce((sum, bill) => sum + bill.NetAmount, 0) }, { DistributorId: a.distributorId, FirmId: a.firmId, LoadSeries: "L", LoadNo: 8, LoadDate: "2026-07-07", IsCancelled: true, Bills: [], TotalAmount: 99 }]);
  const settled = (bill, receiptAmount) => ({ billSeries: "S", billNo: bill.BillNo, billDate: bill.BillDate, partyCode: bill.PartyCode, partyName: bill.PartyName, originalBillAmount: bill.NetAmount, billAmount: bill.NetAmount, receiptAmount, pendingAmount: bill.NetAmount - receiptAmount, receiptSeries: "RC", receiptDate: "2026-07-08", receiptMode: "Cash", bankCash: "Main Cash", transactionNo: "", adjust: "N", pending: "N", cancel: "N" });
  await ok("POST", "/settle-load/save", { ...a, loadSeries: "L", loadNo: 7, loadDate: "2026-07-06", settlementDate: "2026-07-08", items: [settled(made.s4, 150), settled(made.s6, made.s6.NetAmount)] });
}

/** Older documents, and the same codes in two other firms. */
async function awkward(db) {
  const a = FIRMS.books; const put = (name, rows, scope = a) => db.collection(name).insertMany(rows.map((row) => ({ ...scope, isActive: true, ...row })));
  await put("T_Pur_Header", [
    // Fractional total, a time in the date, a bill discount kept only inside the total, and a bill without lines.
    { vouSer: "OLD", vouNo: 901, invoiceDate: "2026-04-15T18:30:00.000Z", supplierCode: "V3", supplierName: "SMALL VENDOR", company: "C2", gdCode: "G2", invoiceNumber: "H-1", rounding: 0, netAmt: 118.12, grossAmount: 100.1, cgstAmt: 9.01, sgstAmt: 9.01, igstAmt: 0, items: [{ productCode: "Z", productName: "OLD SALT", batchNo: "B1", unit: "PCS", quantity: 8, free: 0, mrp: 30, purRate: 12.5125, grossAmount: 100.1, taxable: 100.1, cgst: 9.01, sgst: 9.01, igst: 0, amount: 118.12, gst: 18 }] },
    { vouSer: "OLD", vouNo: 902, invoiceDate: "2026-04-16", supplierCode: "V3", supplierName: "SMALL VENDOR", company: "C2", gdCode: "G2", invoiceNumber: "H-2", rounding: 0, netAmt: 40, grossAmount: 50, cgstAmt: 0, sgstAmt: 0, igstAmt: 0, items: [{ productCode: "Z", productName: "OLD SALT", batchNo: "B1", unit: "PCS", quantity: 4, free: 0, mrp: 30, purRate: 12.5, grossAmount: 50, taxable: 50, cgst: 0, sgst: 0, igst: 0, amount: 50, gst: 0 }] },
    { vouSer: "OLD", vouNo: 903, invoiceDate: "2026-04-17", supplierCode: "V3", supplierName: "SMALL VENDOR", company: "C2", gdCode: "G2", invoiceNumber: "H-3", rounding: 0, netAmt: 73.5, grossAmount: 70, cgstAmt: 1.75, sgstAmt: 1.75, igstAmt: 0, items: [] },
  ]);
  // A batch below zero and one stored twice stay as they are.
  await put("Mas_Stock", [{ GDCode: "G1", ProdCode: "Y", Batch: "NEG", MRP: 60, SRate: 40, PRate: 30, Qty: -4, BoxPack: 10 }, { GDCode: "G1", ProdCode: "Y", Batch: "TWICE", MRP: 60, SRate: 40, PRate: 30.005, Qty: 1, BoxPack: 10 }, { GDCode: "G1", ProdCode: "Y", Batch: "TWICE", MRP: 60, SRate: 40, PRate: 30.005, Qty: 2, BoxPack: 10 }].map((row, index) => ({ ...row, _id: id(), SrNo: index }))).catch((error) => { if (error.code !== 11000) throw error; });
  for (const scope of [FIRMS.twin, FIRMS.rival]) {
    const secret = `SECRET ${scope.distributorId}${scope.firmId}`; const { distributorId, firmId } = scope;
    await put("Mas_Company", [{ companyCode: "C1", companyName: secret }], scope); await put("Mas_Product", [{ productCode: "X", productName: secret, companyId: "C1", Reorder_Level: 9 }], scope); await put("Mas_Account", [{ accountCode: "P1", accountName: secret }], scope); await put("Mas_OtherAccount", [{ accountCode: "V1", accountName: secret, accountGroup: "SUNDRY CREDITORS" }, { accountCode: "CASH1", accountName: secret, accountGroup: "CASH IN HAND" }], scope); await put("Mas_Area", [{ areaCode: "A1", areaName: secret }], scope); await put("Mas_Salesman", [{ salesmanCode: "S1", salesmanName: secret }], scope); await put("Mas_Godown", [{ godownCode: "G1", godownName: secret }], scope);
    await put("Mas_Stock", [{ GDCode: "G1", ProdCode: "X", Batch: secret, MRP: 200, PRate: 777, Qty: 777, ExpDt: "2026-12-30" }], scope); await put("Mas_DamStock", [{ GDCode: "G1", ProdCode: "X", Batch: secret, MRP: 200, PRate: 777, Qty: 777 }], scope);
    await put("T_Pur_Header", [{ vouSer: "PB", vouNo: 1, invoiceDate: "2026-05-02", supplierCode: "V1", supplierName: secret, company: "C1", gdCode: "G1", netAmt: 777777, items: [{ productCode: "X", productName: secret, quantity: 1, purRate: 777777, taxable: 777777, amount: 777777 }] }], scope);
    await put("T_DebitNote_Header", [{ DebitNoteSeries: "DN", DebitNoteNo: 1, VDate: "2026-06-15", SupplierCode: "V1", SupplierName: secret, CompanyCode: "C1", NetAmount: 777777, items: [{ ProductCode: "X", ProductName: secret, Qty: 1, TaxableAmount: 777777 }] }], scope);
    await put("T_Sal_Header", [{ BillSeries: "S", BillNo: 1, BillDate: "2026-05-10", DueDate: "2026-05-20", CompanyCode: "C1", PartyCode: "P1", PartyName: secret, NetAmount: 777777, receiptAllocated: 0, BillStatus: "ACTIVE", items: [{ productCode: "X", productName: secret, qty: 1, taxable: 777777, amount: 777777 }] }], scope);
    await put("T_CreditNote_Header", [{ CreditNoteSeries: "CN", CreditNoteNo: 1, VDate: "2026-07-10", PartyCode: "P1", PartyName: secret, NetAmount: 777, items: [{ ProductCode: "X", ProductName: secret, Qty: 1, TaxableAmount: 777 }] }], scope);
    await put("T_Receipt", [{ rno: 1, receiptDate: "2026-06-10", partyId: "P1", partyName: secret, receiptAmount: 777777, chequeNo: "112233", status: "POSTED", receiptBills: [] }], scope); await put("T_Payment", [{ vNo: 1, vDate: "2026-06-10", partyCode: "V1", partyName: secret, bankCash: "CASH1", amount: 777777, status: "POSTED" }], scope);
    await put("T_JournalVoucher", [{ vNo: 1, vDate: "2026-07-28", narration: secret, status: "POSTED", lines: [{ accountCode: "P1", debit: 777777 }, { accountCode: "CASH1", credit: 777777 }] }], scope);
    await db.collection("Acc_Journal").insertOne({ distributorId, firmId, sourceType: "RECEIPT", sourceId: "x", documentNo: secret, documentDate: "2026-06-10", status: "POSTED", reversalOf: null, createdBy: "x", createdAt: new Date(), lines: [{ accountCode: "CASH1", debit: 777777, credit: 0, narration: secret }, { accountCode: "P1", debit: 0, credit: 777777, narration: secret }] });
    await db.collection("T_Load_Header").insertOne({ DistributorId: distributorId, FirmId: firmId, LoadSeries: "SECRET", LoadNo: 7, LoadDate: "2026-07-06", IsCancelled: false, DeliveryBoyName: secret, Bills: [] }); await put("T_Stock_Adjustment", [{ VoucherNo: secret, VoucherDate: "2026-08-05", Status: "COMPLETED", AdjustmentType: "IN", GDCode: "G1", ProdCode: "X", Batch: "B1", MRP: 200, Qty: 777 }], scope);
    await db.collection("Sys_AuditEvent").insertOne({ distributorId, firmId, entityType: "SECRET", entityId: "x", action: "SECRET", userId: secret, reason: secret, createdAt: new Date() }); await db.collection("Inv_StockMovement").insertOne({ distributorId, firmId, sourceType: "PURCHASE", sourceId: "x", documentNo: secret, godown: "G1", productCode: "X", batch: "B1", mrp: 200, quantityIn: 777, quantityOut: 0, movementDate: "2026-06-10", createdAt: new Date() });
  }
}

if (process.argv[1]?.endsWith("fixtures.mjs")) {
  const db = await connect(process.argv[2]);
  // Only the synthetic firms of this file are cleared, and only in the disposable database.
  for (const { name } of await db.listCollections().toArray()) for (const { distributorId, firmId } of Object.values(FIRMS)) await db.collection(name).deleteMany({ $or: [{ distributorId, firmId }, { DistributorId: distributorId, FirmId: firmId }] });
  await users(db); await masters(db); await vouchers(db); await awkward(db);
  console.log("seeded", JSON.stringify(Object.fromEntries(await Promise.all(["T_Sal_Header", "T_Pur_Header", "T_DebitNote_Header", "T_CreditNote_Header", "T_Receipt", "T_Payment", "T_Stock_Adjustment", "T_SettleLoad", "Acc_Journal"].map(async (name) => [name, await db.collection(name).countDocuments(FIRMS.books)])))));
  await mongoose.disconnect();
}
