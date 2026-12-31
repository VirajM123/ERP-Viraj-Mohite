// GST registers, GST Summary and GSTR-1 against documents typed here, scenario by scenario. The expected
// figures are added from the typed lines (or written by hand); no report function is used for them.
// Writes only the synthetic firm D48/F48 of the disposable database; needs the API.
//   node gst.mjs <state.json> [evidence.json]
import { writeFileSync } from "node:fs";
import mongoose from "mongoose";
import { hashPassword } from "../../auth.js";
import { report } from "../erp-reports/helpers.mjs";
import { signInAs } from "../final-audit/workload.mjs";
import { PASSWORD, connect } from "../sales-reports/seed.mjs";

const [, , statePath, out] = process.argv; const db = await connect(statePath); const checks = []; const evidence = {}; const id = () => new mongoose.Types.ObjectId();
const P = (value) => Math.sign(value) * Math.round(Math.abs(Number(value || 0)) * 100 + 1e-6); const sum = (list, read) => list.reduce((total, row) => total + read(row), 0);
const same = (group, what, expected, actual) => checks.push({ group, what, expected, actual, ok: JSON.stringify(expected) === JSON.stringify(actual) });
const scope = { distributorId: "D48", firmId: "F48" }; for (const { name } of await db.listCollections().toArray()) await db.collection(name).deleteMany(scope);
const put = (name, rows) => db.collection(name).insertMany(rows.map((row) => ({ _id: id(), ...scope, isActive: true, ...row })));
await put("Mas_Register", [{ userName: "user-gst48", password: await hashPassword(PASSWORD), firmCode: "F48", firmName: "Synthetic GST", role: "DISTRIBUTOR_ADMIN", sessionVersion: 0, state: "Maharashtra", gstNo: "27AAAAA0000A1Z5" }]);
await put("Mas_Company", [{ companyCode: "C1", companyName: "ALPHA" }]);
await put("Mas_Account", [["R1", "REGISTERED HERE", "27BBBBB1111B1Z5", "Maharashtra"], ["R2", "REGISTERED AWAY", "29CCCCC2222C1Z5", "Karnataka"], ["U1", "SHOP HERE", "", "Maharashtra"], ["U2", "SHOP AWAY", "", "Karnataka"]].map(([accountCode, accountName, gstNo, state]) => ({ accountCode, accountName, gstNo, state })));
await put("Mas_OtherAccount", [["V1", "SUPPLIER HERE", "27DDDDD3333D1Z5", "Maharashtra", "SUNDRY CREDITORS"], ["V2", "SUPPLIER AWAY", "29EEEEE4444E1Z5", "Karnataka", "SUNDRY CREDITORS"], ["V3", "SMALL SUPPLIER", "", "Maharashtra", "SUNDRY CREDITORS"], ["ROUND_OFF", "Round Off", "", "", "EXPENSES INDIRECT"], ["CASH1", "Cash", "", "", "CASH IN HAND"]].map(([accountCode, accountName, gstNo, state, accountGroup]) => ({ accountCode, accountName, gstNo, state, accountGroup })));
// The rate in the product master is deliberately wrong: only the rate saved on a document may count.
await put("Mas_Product", ["P1", "P2", "P3"].map((productCode) => ({ productCode, productName: productCode, companyCode: "C1", basicUnit: "PCS", boxPack: 10, gst: 40, hsn: `10${productCode}` })));

const AWAY = new Set(["R2", "U2", "V2"]); const REGISTERED = new Set(["R1", "R2", "V1", "V2"]); const typed = []; let turn = 0;
/** line: [product, taxable in rupees, rate, { off, cess, free, damaged }] */
const add = async (kind, date, party, lines, { cancelled = false, against, header = {}, whole = true } = {}) => {
  const own = lines.map(([product, taxable, rate, { off = 0, cess = 0, free = 0, damaged = false } = {}]) => { const value = P(taxable); const each = AWAY.has(party) ? 0 : Math.round((value * rate) / 200); const igst = AWAY.has(party) ? Math.round((value * rate) / 100) : 0; return { product, rate, off: P(off), cess: P(cess), free, damaged, taxable: value, cgst: each, sgst: each, igst, gst: 2 * each + igst }; });
  const plain = sum(own, (line) => line.taxable + line.gst + line.cess); const net = lines.length ? (whole ? Math.round(plain / 100) * 100 : plain) : P(header.NetAmount); const number = typed.length + 1; const _id = id(); const sale = kind === "sale" || kind === "credit";
  const items = own.map((line) => ({ productCode: line.product, productName: line.product, hsn: `10${line.product}`, batchNo: "B1", mrp: 0, units: "PCS", qty: 10, quantity: 10, free: line.free, rate: (line.taxable + line.off) / 1000, purRate: (line.taxable + line.off) / 1000, grossAmt: (line.taxable + line.off) / 100, grossAmount: (line.taxable + line.off) / 100, cdAmt: line.off / 100, taxable: line.taxable / 100, gst: line.rate, cgst: line.cgst / 100, sgst: line.sgst / 100, igst: line.igst / 100, ...(line.cess ? { cess1: line.cess / 100 } : {}), amount: (line.taxable + line.gst + line.cess) / 100, ...(sale ? { TRN: line.damaged ? "DGR" : kind === "credit" ? "GDR" : "SAL" } : {}) }));
  const round = lines.length ? (net - plain) / 100 : 0; const off = cancelled ? { isActive: false, Status: "Cancelled", BillStatus: "Cancelled", IsBillCancelled: true } : {}; const taxes = { CGSTAmount: sum(own, (l) => l.cgst) / 100, SGSTAmount: sum(own, (l) => l.sgst) / 100, IGSTAmount: sum(own, (l) => l.igst) / 100 };
  const row = { id: _id, kind, date, party, number, lines: own, net, cancelled, registered: REGISTERED.has(party), round: lines.length ? net - plain : 0, against }; typed.push(row);
  if (kind === "sale") await put("T_Sal_Header", [{ _id, BillSeries: "S", BillNo: number, BillDate: date, BillType: "Credit", PartyCode: party, PartyName: party, CompanyCode: "C1", OriginalNetAmount: net / 100, NetAmount: net / 100, RoundingAmount: round, items, ...taxes, ...off, ...header }]);
  if (kind === "credit") { await put("T_CreditNote_Header", [{ _id, CreditNoteSeries: "C", CreditNoteNo: number, VDate: date, PartyCode: party, PartyName: party, CompanyCode: "C1", NetAmount: net / 100, Rounding: round, items, ...taxes, ...(against ? { BillSeries: "S", BillNo: against.number, salesInvoiceId: String(against.id) } : {}), ...off, ...header }]);
    // A saved credit note lowers the header of its bill, as the software does; the lines of the bill stay as sold.
    if (against && !cancelled) await db.collection("T_Sal_Header").updateOne({ _id: against.id }, { $inc: { NetAmount: -net / 100, CreditNoteAmount: net / 100, CGSTAmount: -taxes.CGSTAmount, SGSTAmount: -taxes.SGSTAmount, IGSTAmount: -taxes.IGSTAmount } }); }
  if (kind === "purchase") await put("T_Pur_Header", [{ _id, vouSer: "PB", vouNo: number, invoiceDate: date, invoiceNumber: `INV-${number}`, supplierCode: party, supplierName: party, companyCode: "C1", netAmt: net / 100, rounding: round, items, ...off, ...header }]);
  if (kind === "debit") await put("T_DebitNote_Header", [{ _id, DebitNoteSeries: "D", DebitNoteNo: number, VDate: date, SupplierCode: party, SupplierName: party, CompanyCode: "C1", NetAmount: net / 100, RoundingAmount: round, items, ...off, ...header }]);
  if (!cancelled && lines.length) { // the ledger lines, as the software posts them
    const taxable = sum(own, (l) => l.taxable); const tax = sum(own, (l) => l.gst); const [main, gst] = { sale: ["SALES", "OUTPUT_GST"], credit: ["SALES_RETURN", "OUTPUT_GST_REVERSAL"], purchase: ["PURCHASE", "INPUT_GST"], debit: ["PURCHASE_RETURN", "INPUT_GST_REVERSAL"] }[kind]; const credit = kind === "sale" || kind === "debit"; const flip = (value) => (credit ? { debit: Math.max(-value, 0) / 100, credit: Math.max(value, 0) / 100 } : { debit: Math.max(value, 0) / 100, credit: Math.max(-value, 0) / 100 });
    await journal(date, { sale: "SALES", credit: "CREDIT_NOTE", purchase: "PURCHASE", debit: "DEBIT_NOTE" }[kind], [[main, flip(taxable)], [gst, flip(tax)], ["ROUND_OFF", flip(net - taxable - tax)], [party, flip(-net)]]);
  }
  return row;
};
async function journal(documentDate, sourceType, lines) { turn += 1; await put("Acc_Journal", [{ sourceType, sourceId: String(id()), postingVersion: 1, documentNo: String(turn), documentDate, status: "POSTED", reversalOf: null, createdAt: new Date(), lines: lines.map(([accountCode, sides]) => ({ accountCode, ...sides, narration: "" })).filter((line) => line.debit || line.credit) }]); }

// ---- the scenarios
await add("sale", "2026-06-01", "R1", [["P1", 1000.1, 5], ["P2", 2000.55, 18], ["P3", 333.33, 12]]); // three rates in one bill, fractions, whole-rupee bill
const plainBill = await add("sale", "2026-06-02", "R1", [["P1", 4000, 18]]);
await add("sale", "2026-06-02", "R2", [["P2", 3000, 18]]); // another state
await add("sale", "2026-06-03", "U1", [["P1", 500, 5, { off: 100, free: 2 }]]); // discount and free goods
const large = await add("sale", "2026-06-04", "U2", [["P2", 150000, 18]]); // 1,77,000.00: B2C Large
const small = await add("sale", "2026-06-05", "U2", [["P2", 1000, 18]]);
await add("sale", "2026-06-05", "U1", [["P3", 750.25, 0]], { whole: false }); // exempt, and an old bill with paise
await add("sale", "2026-06-06", "U1", [["P3", 100, 40, { cess: 12 }]]); // cess
await add("sale", "2026-06-07", "R1", [["P1", 9999, 18]], { cancelled: true });
await add("credit", "2026-06-10", "R1", [["P1", 200, 18]], { against: plainBill }); await add("credit", "2026-06-11", "U2", [["P2", 10000, 18]], { against: large }); await add("credit", "2026-06-12", "U2", [["P2", 100, 18]], { against: small });
await add("credit", "2026-06-13", "U1", [["P1", 50, 5, { damaged: true }]]); await add("credit", "2026-06-14", "R1", [], { header: { NetAmount: 300 } }); /* financial note, no GST */ await add("credit", "2026-06-15", "R1", [["P1", 777, 18]], { cancelled: true });
await add("purchase", "2026-06-01", "V1", [["P1", 5000.35, 5], ["P2", 2500, 18, { free: 5 }]]); await add("purchase", "2026-06-02", "V2", [["P3", 1200, 12]]); await add("purchase", "2026-06-03", "V3", [["P3", 640, 0]]); await add("purchase", "2026-06-04", "V1", [["P1", 8888, 18]], { cancelled: true });
await add("debit", "2026-06-20", "V1", [["P2", 400, 18]]); await add("debit", "2026-06-21", "V2", [["P3", 100, 12]]); await add("debit", "2026-06-22", "V1", [], { header: { NetAmount: 80 } });
// An open Purchase Order and GRN are not purchases.
await put("T_PO_Header", [{ PONo: 1, PODate: "2026-06-01", supplierCode: "V1", items: [{ productCode: "P1", taxable: 5555, gst: 18 }] }]); await put("T_GRN_Header", [{ grnNo: 1, grnDate: "2026-06-01", supplierCode: "V1", items: [{ productCode: "P1", taxable: 5555, gst: 18 }] }]);
// The limit for B2C Large changed on 1 August 2024: one invoice value (2,12,400.00) on both sides of that day.
await add("sale", "2024-07-31", "U2", [["P2", 180000, 18]]); const after = await add("sale", "2024-08-01", "U2", [["P2", 180000, 18]]); await add("credit", "2024-09-10", "U2", [["P2", 1000, 18]], { against: after }); // the bill is outside the period of the note
const JUNE = { fromDate: "2026-06-01", toDate: "2026-06-30" };

const call = await signInAs("user-gst48", scope); const get = async (slug, changes = JUNE) => { const page = await report(call, slug, changes); if (page.status !== 200) throw new Error(`${slug}: ${page.status} ${page.message}`); return page; };
const live = (kind, { fromDate, toDate } = JUNE) => typed.filter((row) => row.kind === kind && !row.cancelled && row.date >= fromDate && row.date <= toDate); const linesOf = (rows) => rows.flatMap((row) => row.lines); const TAX = ["taxable", "cgst", "sgst", "igst", "gst"]; const totalsOf = (rows) => Object.fromEntries(TAX.map((key) => [key, sum(linesOf(rows), (line) => line[key])]));

// ---- reconciliations 1 to 3: every document of every register, and its footer
for (const [slug, kind] of [["gst-sales", "sale"], ["gst-purchase", "purchase"], ["gst-credit-notes", "credit"]]) {
  const page = await get(slug); const own = live(kind); same(slug, "documents listed", own.map((row) => row.number).sort((a, b) => a - b), page.rows.map((row) => Number(row.number)).sort((a, b) => a - b));
  for (const row of own) { const seen = page.rows.find((entry) => Number(entry.number) === row.number) || {}; same(slug, `document ${row.number}`, { ...totalsOf([row]), cess: sum(row.lines, (l) => l.cess), roundOff: row.round, net: row.net }, Object.fromEntries([...TAX, "cess", "roundOff", "net"].map((key) => [key, P(seen[key])]))); for (const rate of new Set(row.lines.map((l) => l.rate))) same(slug, `document ${row.number} at ${rate}%`, sum(row.lines.filter((l) => l.rate === rate), (l) => l.taxable), P(seen[`t${rate}`])); }
  same(slug, "footer", { ...totalsOf(own), net: sum(own, (row) => row.net) }, Object.fromEntries([...TAX, "net"].map((key) => [key, P(page.totals[key])])));
  for (const registration of ["registered", "unregistered"]) { const part = await get(slug, { ...JUNE, registration }); same(slug, registration, sum(own.filter((row) => row.registered === (registration === "registered")), (row) => row.net), P(part.totals.net)); }
}
// ---- 4. registers and GST Summary
const summary = await get("gst-summary"); const row = (page, name) => page.rows.find((entry) => entry.name === name) || {}; const figures = (entry) => Object.fromEntries([...TAX, "cess"].map((key) => [key, P(entry[key])]));
const SECTIONS = [["Sales", "sale"], ["Purchase", "purchase"], ["Sales Return", "credit"], ["Purchase Return", "debit"]];
for (const [name, kind] of SECTIONS) { same("gst-summary", `Total ${name}`, { ...totalsOf(live(kind)), cess: sum(linesOf(live(kind)), (l) => l.cess) }, figures(row(summary, `Total ${name}`)));
  const rates = [...new Set(linesOf(live(kind)).map((l) => l.rate))].sort((a, b) => a - b); same("gst-summary", `${name} by rate`, rates.map((rate) => [rate, sum(linesOf(live(kind)).filter((l) => l.rate === rate), (l) => l.taxable), sum(linesOf(live(kind)).filter((l) => l.rate === rate), (l) => l.gst)]), summary.rows.filter((entry) => entry.section === name && entry.kind === "").map((entry) => [entry.rate, P(entry.taxable), P(entry.gst)])); }
for (const [name, slug] of [["Sales", "gst-sales"], ["Purchase", "gst-purchase"], ["Sales Return", "gst-credit-notes"]]) same("gst-summary", `${name} agrees with its register`, figures(row(summary, `Total ${name}`)).gst, P((await get(slug)).totals.gst));
const of = (kind, key) => sum(linesOf(live(kind)), (l) => l[key]); const final = Object.fromEntries(["gst", "cgst", "sgst", "igst", "cess"].map((key) => [key, of("sale", key) - of("credit", key) - of("purchase", key) + of("debit", key)])); same("gst-summary", "Final Total, each tax apart", final, Object.fromEntries(Object.keys(final).map((key) => [key, P(row(summary, "Final Total")[key])])));
same("gst-summary", "Net GST", final.gst + final.cess, P(row(summary, "Net GST (output less input)").gst)); same("gst-summary", "the two notes without GST are told, not counted", true, summary.notices.some((text) => /1 credit notes of 300\.00, 1 debit notes of 80\.00/.test(text)));
{ // against the GST accounts of the ledger
  const trial = await get("trial-balance", { asOnDate: "2026-06-30" }); const balance = (code) => { const seen = trial.rows.find((entry) => entry.code === code) || {}; return P(seen.credit) - P(seen.debit); }; const page = summary; same("gst-summary", "output GST accounts", P(row(page, "Total Sales").gst) - P(row(page, "Total Sales Return").gst), balance("OUTPUT_GST") + balance("OUTPUT_GST_REVERSAL")); same("gst-summary", "input GST accounts", P(row(page, "Total Purchase").gst) - P(row(page, "Total Purchase Return").gst), -balance("INPUT_GST") - balance("INPUT_GST_REVERSAL"));
}
// ---- 5. GSTR-1, the sections written out by hand
const gstr = async (section, changes = JUNE) => (await get("gstr1", { ...changes, section })); const taxable = (page) => sum(page.rows, (entry) => P(entry.Taxable)); const taxed = (page) => sum(page.rows, (entry) => P(entry.IGSTValue) + P(entry.CGSTValue) + P(entry.SGSTValue));
const parts = {}; for (const section of ["B2B", "B2CL", "B2CS", "Cdnr", "Cdnur", "HSN"]) parts[section] = await gstr(section);
same("gstr1", "B2B", 100010 + 200055 + 33333 + 400000 + 300000, taxable(parts.B2B)); same("gstr1", "B2C Large", 15000000, taxable(parts.B2CL)); same("gstr1", "Cdnr", 20000, taxable(parts.Cdnr)); same("gstr1", "Cdnur: only the note against the B2C Large invoice", 1000000, taxable(parts.Cdnur));
const listed = parts.B2CS.columns.some((column) => column.key === "Taxable") ? taxable(parts.B2CS) : null; const nil = await gstr("EXEMP").catch(() => null); evidence.sections = Object.fromEntries(Object.entries(parts).map(([key, page]) => [key, taxable(page) / 100])); evidence.exempt = nil?.rows;
same("gstr1", "B2CS: the small bills less their notes", 50000 + 100000 + 75025 + 10000 - 10000 - 5000, listed);
same("gstr1", "sections together = Sales register less Credit Note register, taxable", of("sale", "taxable") - of("credit", "taxable"), taxable(parts.B2B) + taxable(parts.B2CL) + listed - taxable(parts.Cdnr) - taxable(parts.Cdnur));
const tax = (page) => (page.columns.some((column) => column.key === "IGSTValue") ? taxed(page) : sum(page.rows, (entry) => P(entry.IGST) + P(entry.CGST) + P(entry.SGST))); evidence.tax = Object.fromEntries(Object.entries(parts).map(([key, page]) => [key, tax(page) / 100])); evidence.columns = Object.fromEntries(Object.entries(parts).map(([key, page]) => [key, page.columns.map((column) => column.key)]));
same("gstr1", "HSN = sales less returns, taxable", of("sale", "taxable") - of("credit", "taxable"), taxable(parts.HSN)); same("gstr1", "HSN = sales less returns, GST", of("sale", "gst") - of("credit", "gst"), tax(parts.HSN));
{ const no = await get("gstr1", { ...JUNE, section: "B2CS", withDamage: "no" }); same("gstr1", "With Damage = No leaves only the damaged line out", listed + 5000, taxable(no)); const docs = await gstr("Docs"); same("gstr1", "documents issued and cancelled", [15, 2], [docs.totals.total, docs.totals.cancelled].map(Number)); }
const DAY = (date) => ({ fromDate: date, toDate: date }); same("gstr1", "2,12,400 on 31/07/2024 is below 2,50,000", [0, 18000000], [taxable(await gstr("B2CL", DAY("2024-07-31"))), taxable(await gstr("B2CS", DAY("2024-07-31")))]); same("gstr1", "2,12,400 on 01/08/2024 is above 1,00,000", [18000000, 0], [taxable(await gstr("B2CL", DAY("2024-08-01"))), taxable(await gstr("B2CS", DAY("2024-08-01")))]);
{ const SEP = { fromDate: "2024-09-01", toDate: "2024-09-30" }; same("gstr1", "a note against a B2C Large invoice of an earlier period", [100000, 0], [taxable(await gstr("Cdnur", SEP)), taxable(await gstr("B2CS", SEP))]); }

// ---- entries straight on GST accounts, and service vouchers (July)
const JULY = { fromDate: "2026-07-01", toDate: "2026-07-31" }; await journal("2026-07-05", "JOURNAL_VOUCHER", [["INPUT_GST", { debit: 90.25, credit: 0 }], ["CASH1", { debit: 0, credit: 90.25 }]]); await journal("2026-07-06", "JOURNAL_VOUCHER", [["CASH1", { debit: 45, credit: 0 }], ["OUTPUT_GST", { debit: 0, credit: 45 }]]);
await put("T_SalesService", [{ voucherNo: 1, voucherDate: "2026-07-07", partyCode: "R1", totalAmount: 1000, items: [{ amount: 1000, gstPercent: 18, gstAmount: 180, cgstAmount: 90, sgstAmount: 90, igstAmount: 0 }] }]);
{ const page = await get("gst-summary", JULY); same("gst-summary", "journals and services have their own sections", [4500, 9025, 18000, 18000 + 4500 - 9025], [P(row(page, "Total Journal: GST accounts credited").gst), P(row(page, "Total Journal: GST accounts debited (GST in or paid)").gst), P(row(page, "Total Sales Service").gst), P(row(page, "Final Total").gst)]); const services = await gstr("B2B", JULY); same("gstr1", "service vouchers left out are told", true, services.notices.some((text) => /1 Sales Service voucher is not part/.test(text))); }
{ const page = await get("gst-summary", { fromDate: "2025-01-01", toDate: "2025-01-31" }); same("gst-summary", "a month without documents is zero", 0, P(row(page, "Final Total").gst)); }

// ---- one paisa changed in one saved line must be seen by every one of these comparisons
await db.collection("T_Sal_Header").updateOne({ _id: plainBill.id }, { $inc: { "items.0.cgst": 0.01 } }); const WIDER = { fromDate: "2026-05-31", toDate: "2026-06-30" };
{ const [register, page, hsn] = [await get("gst-sales", WIDER), await get("gst-summary", WIDER), await gstr("HSN", WIDER)]; same("one paisa", "seen by register, summary and GSTR-1", [1, 1, 1], [P(register.totals.gst) - of("sale", "gst"), P(row(page, "Final Total").gst) - final.gst, tax(hsn) - of("sale", "gst") + of("credit", "gst")]); }

const bad = checks.filter((entry) => !entry.ok); for (const entry of bad.slice(0, 20)) console.log("FAILED", entry.group, "|", entry.what, "\n   expected", JSON.stringify(entry.expected), "\n   actual  ", JSON.stringify(entry.actual)?.slice(0, 500));
console.log(`${checks.length} checks, ${bad.length} failed`); if (out) writeFileSync(out, JSON.stringify({ checks: checks.length, failed: bad.length, evidence, results: checks }, null, 1)); process.exit(0);
