// GST registers. Tax comes from the saved lines of each document: a credit note lowers the
// saved header of its bill, so a header would count the return a second time.
import { buildAccountMap, buildGstr1Sections } from "../gstReports.js";
import { readBill, readCreditNote } from "../salesReportEngine.js";
import { ACTIVE, ACTIVE_BILL, LEAN, NAME, OPTIONAL, Tally, byText, collection, column, day, itemsOf, loadMasters, money, numbered, numberOf, qty, readItem, rupees, text, within, worth } from "./common.js";
import { loadPurchases } from "./purchase.js";

const USUAL = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];
/** The saved rate, or the rate that the saved tax itself shows. */
const rateOf = (item, taxable, gst) => {
  const saved = numberOf(item, "GSTPercent", "gstPercent", "gst", "GST", "tax", "VatPer", "vatPercent"); if (saved && (gst || !taxable)) return saved;
  if (!taxable || !gst) return 0; const found = (gst / taxable) * 100; return USUAL.find((rate) => Math.abs(rate - found) < 0.15) ?? Number(found.toFixed(2));
};
const mrpValue = (items) => items.reduce((sum, item) => sum + Math.round((numberOf(item, "mrp", "MRP") || numberOf(item.selectedBatch, "MRP")) * (Number(item.salesUnitBasis?.basicQuantity ?? item.purchaseUnitBasis?.basicQuantity) || numberOf(item, "qty", "Qty", "quantity")) * 100), 0);
const accountsOf = async (scope) => { const fields = { projection: { accountCode: 1, accountName: 1, gstNo: 1, gstType: 1, gstDate: 1, gstClsDate: 1, tinNo: 1, address: 1, billToAdd1: 1, add2: 1, town: 1, state: 1 } }; const [customers, suppliers] = await Promise.all([collection("Mas_Account").find(scope, fields).toArray(), collection("Mas_OtherAccount").find(scope, fields).toArray()]); return { customers: buildAccountMap(customers), suppliers: buildAccountMap(suppliers) }; };

const split = (lines) => { const rates = new Map(); for (const { rate, taxable, gst } of lines) { const sum = rates.get(rate) || { taxable: 0, gst: 0 }; sum.taxable += taxable; sum.gst += gst; rates.set(rate, sum); } return rates; };
/** One shape for sales, credit notes, purchases and debit notes: everything in paise. */
const shape = (document, items, account, extra) => {
  const purchase = Boolean(document.lines[0]?.paise); const lines = document.lines.map((line, index) => { const m = purchase ? line.paise : line.money; return { taxable: m.taxable, cgst: m.cgst, sgst: m.sgst, igst: m.igst, gst: m.gst, rate: rateOf(items[index] || {}, m.taxable, m.gst) }; });
  const total = (key) => lines.reduce((sum, line) => sum + line[key], 0); const net = purchase ? document.net : document.bill.net; const roundOff = purchase ? document.roundOff : document.bill.roundOff; const taxable = total("taxable"); const gst = total("gst");
  return { id: document.id, date: document.date, document: numbered(document.series, document.number), series: document.series, companyCode: document.companyCode, companyName: document.companyName, gstNo: text(account?.gstNo), gstType: text(account?.gstType) || (text(account?.gstNo) ? "Registered" : "Unregistered"), state: text(account?.state), address: [text(account?.address, account?.billToAdd1), text(account?.add2), text(account?.town)].filter(Boolean).join(", "), taxable, cgst: total("cgst"), sgst: total("sgst"), igst: total("igst"), gst, roundOff, other: net - taxable - gst - roundOff, net, rates: split(lines), mrpValue: mrpValue(items), lines, ...extra };
};

async function readSide(scope, filters, side, accounts, masters) {
  const chosen = (row) => (filters.registration === "registered" ? Boolean(row.gstNo) : filters.registration === "unregistered" ? !row.gstNo : true) && (!filters.companyCode || row.companyCode === filters.companyCode) && (!filters.series || row.series === filters.series) && (!filters.partyCodes?.length || filters.partyCodes.includes(row.partyCode)) && (!filters.supplierCodes?.length || filters.supplierCodes.includes(row.partyCode));
  const rows = [];
  if (side === "sales") for await (const bill of collection("T_Sal_Header").find({ ...scope, ...ACTIVE_BILL, BillDate: within(filters) }, LEAN).sort({ BillDate: 1, BillSeries: 1, BillNo: 1 }).allowDiskUse(true).batchSize(1000)) {
    if (filters.billType && filters.billType !== "all" && text(bill.BillType).toLowerCase() !== filters.billType) continue; const document = readBill(bill); const account = accounts.customers.get(document.partyCode);
    rows.push(shape(document, itemsOf(bill), account, { partyCode: document.partyCode, partyName: document.partyName || text(account?.accountName), type: document.type, creditNote: Math.round((Number(bill.CreditNoteAmount) || 0) * 100) }));
  } else if (side === "credits") for await (const note of collection("T_CreditNote_Header").find({ ...scope, ...ACTIVE, VDate: within(filters) }, LEAN).sort({ VDate: 1, CreditNoteSeries: 1, CreditNoteNo: 1 }).allowDiskUse(true)) {
    const document = readCreditNote(note); const account = accounts.customers.get(document.partyCode); const company = masters.company(document.companyCode, document.companyName); if (!document.lines.length) document.lines = [];
    rows.push(shape({ ...document, companyCode: company.code, companyName: company.name }, itemsOf(note), account, { partyCode: document.partyCode, partyName: document.partyName || text(account?.accountName), against: document.against }));
  } else for (const document of await loadPurchases(scope, { ...filters, supplierCodes: [] }, masters, side === "purchases" ? { notes: false } : { purchases: false, notes: true })) {
    const account = accounts.suppliers.get(document.supplierCode) || accounts.customers.get(document.supplierCode);
    // Lines were already read; the saved rate travels with them.
    rows.push(shape(document, document.lines.map((line) => ({ gst: line.gstRate, mrp: line.mrp, qty: line.baseQty })), account, { partyCode: document.supplierCode, partyName: document.supplierName, invoiceNo: document.invoiceNo, against: document.against }));
  }
  return rows.filter(chosen);
}

const PARTS = [money("taxable", "Taxable Value"), money("cgst", "CGST"), money("sgst", "SGST"), money("igst", "IGST"), money("gst", "Total GST")];
const named = (rate) => `${Number(rate)}%`;

export async function gstReport({ slug, scope, filters }) {
  if (slug === "gstr1") return gstr1({ scope, filters });
  if (slug === "e-invoice" || slug === "eway-bill") return portal({ slug, scope, filters });
  const [accounts, masters] = await Promise.all([accountsOf(scope), loadMasters(scope)]);
  if (slug === "gst-summary") {
    const columns = [column("kind", "Transaction", "text", { pin: true }), column("rate", "GST Rate", "percent"), column("documents", "Documents", "int", { total: false }), ...["out", "in"].flatMap((side) => PARTS.map((part) => money(side + part.key, `${side === "out" ? "Output" : "Input"} ${part.label.replace("Total ", "")}`)))]; const tally = new Tally(columns);
    const sides = await Promise.all(["sales", "credits", "purchases", "debits"].map((side) => readSide(scope, filters, side, accounts, masters)));
    [["1", "Sales", "out", 1], ["2", "Less: Credit notes", "out", -1], ["3", "Purchases", "in", 1], ["4", "Less: Debit notes", "in", -1]].forEach(([place, kind, side, sign], index) => sides[index].forEach((document) => document.lines.forEach((line) => { const entry = tally.at(`${place}|${line.rate}`, () => ({ place, kind, rate: line.rate })); tally.add(entry, Object.fromEntries(PARTS.map(({ key }) => [side + key, rupees(line[key])])), sign); tally.count(entry, "documents", document.id); })));
    const rows = tally.rows().sort((a, b) => a.place.localeCompare(b.place) || a.rate - b.rate); const sum = (key) => rows.reduce((total, row) => total + Math.round(row[key] * 100), 0);
    return { columns, rows, info: true, notices: [`Output GST ${rupees(sum("outgst")).toFixed(2)} less Input GST ${rupees(sum("ingst")).toFixed(2)} = ${rupees(sum("outgst") - sum("ingst")).toFixed(2)}, from the saved documents of this period. This is not a tax return.`] };
  }
  const side = { "gst-sales": "sales", "gst-purchase": "purchases", "gst-credit-notes": "credits" }[slug]; const rows = await readSide(scope, filters, side, accounts, masters);
  // Every rate that occurs gets its own pair of columns; no rate is left out.
  const rates = [...new Set(rows.flatMap((row) => [...row.rates.keys()]))].sort((a, b) => a - b);
  const columns = [column("date", "Date", "date"), column("document", side === "credits" ? "Credit Note" : side === "sales" ? "Invoice No." : "Voucher No.", "text", { pin: true }), ...(side === "purchases" ? [column("invoiceNo", "Supplier Invoice")] : []), ...(side === "credits" ? [column("against", "Against Bill")] : []), column("partyCode", side === "purchases" ? "Supplier Code" : "Party Code"), column("partyName", side === "purchases" ? "Supplier Name" : "Party Name", "text", { wide: true }), column("gstNo", "GSTIN", "text", { medium: true }), column("gstType", "GST Type"), column("state", "State"),
    ...rates.flatMap((rate) => [money(`t${rate}`, `Taxable ${named(rate)}`), ...(rate ? [money(`g${rate}`, `GST ${named(rate)}`)] : [])]), ...PARTS, money("other", "Add / Less"), money("roundOff", "Round Off"), money("net", side === "credits" ? "Credit Note Value" : "Bill Value"), ...(side === "sales" ? [money("creditNote", "Credit Note in Bill", OPTIONAL), column("type", "Bill Type")] : []), money("mrpValue", "MRP Value", { startHidden: true }), column("companyName", "Company", "text", { medium: true }), column("address", "Address", "text", { wide: true, startHidden: true })];
  const paiseKeys = ["taxable", "cgst", "sgst", "igst", "gst", "other", "roundOff", "net", "creditNote", "mrpValue"];
  return { columns, rows: rows.map(({ rates: byRate, lines, ...row }) => ({ ...row, ...Object.fromEntries(paiseKeys.map((key) => [key, rupees(row[key] || 0)])), ...Object.fromEntries(rates.flatMap((rate) => [[`t${rate}`, rupees(byRate.get(rate)?.taxable || 0)], [`g${rate}`, rupees(byRate.get(rate)?.gst || 0)]])) })).sort(byText("date", "document")) };
}

const TYPES = { SrNo: "serial", Rate: "percent", GSTPER: "percent", Qty: "qty", FromBillNo: "right", ToBillNo: "right", TotalBills: "int", CancelledBills: "int" };
const MONEY_KEY = /value|taxable|cess|^[cis]gst$/i;
/** The sections of the return, made by the rules the GSTR1 report already had. */
export async function gstr1Sections({ scope, filters }) {
  const [sales, credits, accounts] = await Promise.all([collection("T_Sal_Header").find({ ...scope, BillDate: within(filters) }, { projection: { creditControl: 0, QRCode: 0, SignedQRCode: 0, SignedInvoice: 0 } }).sort({ BillDate: 1, BillSeries: 1, BillNo: 1 }).allowDiskUse(true).toArray(), collection("T_CreditNote_Header").find({ ...scope, VDate: within(filters) }).sort({ VDate: 1, CreditNoteSeries: 1, CreditNoteNo: 1 }).toArray(), accountsOf(scope)]);
  // A date saved with a time is compared by its day.
  sales.forEach((bill) => { bill.BillDate = day(bill.BillDate); }); credits.forEach((note) => { note.VDate = day(note.VDate); });
  // A credit note lowers the tax in the header of its bill, and the return would read that header for
  // any tax the lines have as zero. Lines that carry tax therefore decide alone. Quantities are in basic units.
  for (const document of [...sales, ...credits]) {
    const items = itemsOf(document); if (!items.length) continue;
    if (items.some((item) => ["cgst", "CGST", "sgst", "SGST", "igst", "IGST"].some((key) => Number(item[key])))) for (const key of ["CGSTAmount", "SGSTAmount", "IGSTAmount"]) document[key] = 0;
    document.items = items.map((item) => { const line = readItem(item); return line.basis ? { ...item, TotalQty: line.baseQty + line.baseFree, MRPValue: rupees(worth(line.baseQty + line.baseFree, line.mrp)) } : item; });
  }
  // With Damage = No keeps only the lines of good returned goods, the rule of the Desktop GSTR1. Sales and Documents Issued never change.
  const counted = filters.withDamage !== "no" ? credits : credits.flatMap((note) => { const items = itemsOf(note); const good = items.filter((item) => !readItem(item).damaged); return good.length === items.length ? [note] : good.length ? [{ ...note, items: good }] : []; });
  return buildGstr1Sections(sales, counted, accounts.customers, { fromDate: filters.fromDate, toDate: filters.toDate }).map((section) => {
    const { name } = section; if (name === "Docs") return { name, ...documentsIssued(sales, credits) };
    // An invoice with two rates has two rows that both carry its value, so that value is not added up.
    const repeated = name === "B2CS" ? [] : ["InvoiceValue", "CreditNoteValue"];
    const columns = section.columns.map(({ key, label }) => { const type = TYPES[key] || (MONEY_KEY.test(key) ? "money" : "text"); return column(key, label.replace(/\s+/g, " "), type, { ...(type === "money" && repeated.includes(key) ? { total: false } : {}), ...(/PartyName|Description/.test(key) ? { wide: true } : {}), ...(/^(InvoiceNo|CreditNoteNo|HSNCode)$/.test(key) || (key === "PlaceOfSupply" && name === "B2CS") ? { pin: true } : {}) }); });
    return { name, columns, rows: section.rows.filter((row) => row.RowType !== "total").map(({ RowType, ...row }) => row) };
  });
}
const gstr1 = async ({ scope, filters }) => { const { columns, rows } = (await gstr1Sections({ scope, filters })).find(({ name }) => name === filters.section); return { columns: columns.filter(({ key }) => key !== "SrNo"), rows, info: true, notices: ["Prepared from the saved invoices for checking and for the return. It has not been compared with the GST portal.", ...(filters.withDamage === "no" ? ["With Damage is No: credit note lines for damaged goods are left out, so the credit is lower. Sales and Documents Issued are not affected."] : [])] }; };
const documentsIssued = (sales, credits) => {
  const columns = [column("Nature", "Nature of Document", "text", { wide: true, pin: true }), column("series", "Series"), column("from", "From No.", "right"), column("to", "To No.", "right"), column("total", "Total Issued", "int"), column("cancelled", "Cancelled", "int"), column("net", "Net Issued", "int")]; const groups = new Map();
  const add = (nature, series, number, cancelled) => { const key = `${nature}|${series}`; const row = groups.get(key) || { Nature: nature, series, from: number, to: number, total: 0, cancelled: 0, net: 0 }; row.from = Math.min(row.from, number); row.to = Math.max(row.to, number); row.total += 1; if (cancelled) row.cancelled += 1; else row.net += 1; groups.set(key, row); };
  sales.forEach((bill) => add("Invoice for outward supply", text(bill.BillSeries), Number(bill.BillNo) || 0, bill.isActive === false || bill.IsBillCancelled === true || /^cancelled$/i.test(text(bill.BillStatus)))); credits.forEach((note) => add("Credit Note", text(note.CreditNoteSeries), Number(note.CreditNoteNo) || 0, note.isActive === false || /^cancelled$/i.test(text(note.Status, note.status))));
  return { columns, rows: [...groups.values()].sort(byText("Nature", "series")) };
};

async function portal({ slug, scope, filters }) {
  const invoice = slug === "e-invoice"; const accounts = await accountsOf(scope);
  const bills = await collection("T_Sal_Header").find({ ...scope, ...ACTIVE_BILL, BillDate: within(filters), ...(filters.companyCode ? { CompanyCode: filters.companyCode } : {}), ...(filters.partyCodes.length ? { PartyCode: { $in: filters.partyCodes } } : {}) }, { projection: { items: 0, QRCode: 0, SignedQRCode: 0, SignedInvoice: 0, creditControl: 0 } }).sort({ BillDate: 1, BillSeries: 1, BillNo: 1 }).allowDiskUse(true).toArray();
  const rows = bills.map((bill) => { const credit = Math.round((Number(bill.CreditNoteAmount) || 0) * 100); const net = Math.round((Number(bill.NetAmount ?? bill.BillAmount) || 0) * 100); return { date: day(bill.BillDate), document: numbered(bill.BillSeries, bill.BillNo), partyCode: text(bill.PartyCode), partyName: text(bill.PartyName), gstNo: text(bill.PartyGSTNo, accounts.customers.get(text(bill.PartyCode))?.gstNo), amount: rupees(Math.round((Number(bill.OriginalNetAmount) || 0) * 100) || net + credit), irn: text(bill.IRNNo, bill.irnNo, bill.IrnNo, bill.historicalSnapshot?.irnNo), ack: text(bill.AckNo, bill.AcknowledgementNo, bill.acknowledgementNo, bill.IRNAckNo), ackDate: day(text(bill.AckDate, bill.AckDt, bill.IRNAckDate)), eway: text(bill.EwayBillNo, bill.ewayBillNo, bill.EWayBillNo), vehicle: text(bill.VehicleNo), companyName: text(bill.CompanyName, bill.CompanyCode) }; })
    .map((row) => ({ ...row, status: (invoice ? row.irn : row.eway) ? "Generated" : invoice ? "Pending" : "Not generated" })).filter((row) => { const choice = invoice ? filters.irnStatus : filters.ewayStatus; return choice === "all" || (choice === "done") === (row.status === "Generated"); });
  return { columns: [column("date", "Date", "date"), column("document", "Invoice No.", "text", { pin: true }), column("partyCode", "Party Code"), column("partyName", "Party Name", "text", { wide: true }), column("gstNo", "GSTIN", "text", { medium: true }), money("amount", "Invoice Value"), column("status", "Status"), ...(invoice ? [column("irn", "IRN", "text", { wide: true }), column("ack", "Ack No."), column("ackDate", "Ack Date", "date")] : [column("eway", "E-Way Bill No.", "text", { medium: true }), column("vehicle", "Vehicle")]), column("companyName", "Company", "text", { medium: true })], rows };
}
