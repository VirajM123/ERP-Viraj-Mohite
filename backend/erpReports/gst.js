// GST registers. Tax comes from the saved lines of each document: a credit note lowers the
// saved header of its bill, so a header would count the return a second time.
import { buildAccountMap, buildGstr1Sections, isLargeInvoice } from "../gstReports.js";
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
  const purchase = !document.bill; const lines = document.lines.map((line, index) => { const m = purchase ? line.paise : line.money; return { gross: m.gross, cess: purchase ? line.cess || 0 : cessOf(items[index] || {}), mrp: mrpValue(items[index] ? [items[index]] : []), taxable: m.taxable, cgst: m.cgst, sgst: m.sgst, igst: m.igst, gst: m.gst, rate: rateOf(items[index] || {}, m.taxable, m.gst) }; });
  const total = (key) => lines.reduce((sum, line) => sum + line[key], 0); const net = purchase ? document.net : document.bill.net; const roundOff = purchase ? document.roundOff : document.bill.roundOff; const taxable = total("taxable"); const gst = total("gst");
  return { id: document.id, date: document.date, document: numbered(document.series, document.number), series: document.series, companyCode: document.companyCode, companyName: document.companyName, gstNo: text(account?.gstNo), gstType: text(account?.gstType) || (text(account?.gstNo) ? "Registered" : "Unregistered"), gstDate: day(account?.gstDate), gstClose: day(account?.gstClsDate), tin: text(account?.tinNo), number: document.number, cess: total("cess"), state: text(account?.state), address: [text(account?.address, account?.billToAdd1), text(account?.add2), text(account?.town)].filter(Boolean).join(", "), taxable, cgst: total("cgst"), sgst: total("sgst"), igst: total("igst"), gst, roundOff, other: net - taxable - gst - roundOff, net, rates: split(lines), mrpValue: mrpValue(items), lines, ...extra };
};

async function readSide(scope, filters, side, accounts, masters) {
  const chosen = (row) => (filters.registration === "registered" ? Boolean(row.gstNo) : filters.registration === "unregistered" ? !row.gstNo : true) && (!filters.companyCode || row.companyCode === filters.companyCode) && (!filters.series || row.series === filters.series) && (!filters.partyCodes?.length || filters.partyCodes.includes(row.partyCode)) && (!filters.supplierCodes?.length || filters.supplierCodes.includes(row.partyCode));
  const rows = [];
  if (side === "sales") for await (const bill of collection("T_Sal_Header").find({ ...scope, ...ACTIVE_BILL, BillDate: within(filters) }, LEAN).sort({ BillDate: 1, BillSeries: 1, BillNo: 1 }).allowDiskUse(true).batchSize(1000)) {
    if (filters.billType && filters.billType !== "all" && text(bill.BillType).toLowerCase() !== filters.billType) continue; const document = readBill(bill); const account = accounts.customers.get(document.partyCode);
    rows.push(shape(document, itemsOf(bill), account, { partyCode: document.partyCode, partyName: document.partyName || text(account?.accountName), type: document.type, creditNote: Math.round((Number(bill.CreditNoteAmount) || 0) * 100), surcharge: Math.round((Number(bill.Surcharge) || 0) * 100), taxOn: text(bill.TaxOn, bill.taxOn, ...itemsOf(bill).map((item) => text(item.TaxOn, item.taxOn)), "GST ON SALES PRICE") }));
  } else if (side === "credits") for await (const note of collection("T_CreditNote_Header").find({ ...scope, ...ACTIVE, VDate: within(filters) }, LEAN).sort({ VDate: 1, CreditNoteSeries: 1, CreditNoteNo: 1 }).allowDiskUse(true)) {
    const document = readCreditNote(note); const account = accounts.customers.get(document.partyCode); const company = masters.company(document.companyCode, document.companyName); if (!document.lines.length) document.lines = [];
    rows.push(shape({ ...document, companyCode: company.code, companyName: company.name }, itemsOf(note), account, { partyCode: document.partyCode, partyName: document.partyName || text(account?.accountName), against: document.against }));
  } else for (const document of await loadPurchases(scope, { ...filters, supplierCodes: [] }, masters, side === "purchases" ? { notes: false } : { purchases: false, notes: true })) {
    const account = accounts.suppliers.get(document.supplierCode) || accounts.customers.get(document.supplierCode);
    // Lines were already read; the saved rate travels with them.
    rows.push(shape(document, document.lines.map((line) => ({ gst: line.gstRate, mrp: line.mrp, qty: line.baseQty })), account, { partyCode: document.supplierCode, partyName: document.supplierName, invoiceNo: document.invoiceNo, invoiceDate: document.date, against: document.against, head: document.head || {} }));
  }
  return rows.filter(chosen);
}

// What a line adds as cess. A field that holds only the percentage is not an amount.
const cessOf = (item) => Math.round((numberOf(item, "cess1", "Cess1") + numberOf(item, "cess2", "Cess2", "CessAmount", "cessAmount", "cessAmt")) * 100);
const PARTS = [money("taxable", "Taxable Value"), money("cgst", "CGST"), money("sgst", "SGST"), money("igst", "IGST"), money("gst", "Total GST")];
const named = (rate) => `${Number(rate)}%`;

export async function gstReport({ slug, scope, filters }) {
  if (slug === "gstr1") return gstr1({ scope, filters });
  if (slug === "e-invoice" || slug === "eway-bill") return portal({ slug, scope, filters });
  const [accounts, masters] = await Promise.all([accountsOf(scope), loadMasters(scope)]);
  if (slug === "gst-summary") return gstSummary({ scope, filters, accounts, masters });
  const side = { "gst-sales": "sales", "gst-purchase": "purchases", "gst-credit-notes": "credits" }[slug]; const rows = await readSide(scope, filters, side, accounts, masters);
  // Every rate that occurs gets its own pair of columns; no rate is left out.
  const rates = [...new Set(rows.flatMap((row) => [...row.rates.keys()]))].sort((a, b) => a - b);
  const buying = side === "purchases"; const label = { sales: "Sales", purchases: "Purchase", credits: "CRN" }[side]; const pairs = rates.flatMap((rate) => [money(`t${rate}`, `${label} ${named(rate)}`), ...(rate ? [money(`g${rate}`, `GST ${named(rate)}`)] : [])]); const TAX = [money("cgst", "CGST"), money("sgst", "SGST"), money("igst", "IGST")];
  const gstNo = column("gstNo", "GSTNo", "text", { medium: true }); const gstType = column("gstType", "GSTType"); const partyName = column("partyName", "Party Name", "text", { wide: true }); const address = column("address", "Address", "text", { wide: true }); const mrp = money("mrpValue", "MRPValue"); const roundOff = money("roundOff", "Rounding"); const surcharge = money("surcharge", "Surcharge", OPTIONAL);
  // The columns of the Desktop register in its own order; CGST, SGST and IGST are added beside Total GST.
  const columns = [column("series", "TrnSeries"), column("date", "Date", "date"), column("number", "TrnNo", "right", { pin: true }), ...{
    sales: () => [gstNo, gstType, column("gstDate", "GstRegDate", "date", { startHidden: true }), column("gstClose", "GSTCloseDate", "date", { startHidden: true }), partyName, column("tin", "Tin", "text", OPTIONAL), address, money("deemed", "Deemed Taxable Value", { startHidden: true }), money("taxable", "Sales Value"), ...pairs, ...TAX, money("gst", "Total GST"), money("returnValue", "GSTR1 Value"), money("less", "AddLess (-)"), money("plus", "AddLess (+)"), money("net", "Bill Value"), money("creditNote", "CRN In Bill"), money("grossAmt", "Gross Amt"), roundOff, surcharge, column("taxOn", "Tax On", "text", { medium: true }), money("cess", "Cess"), mrp],
    purchases: () => [partyName, column("invoiceNo", "InvNo", "text", { medium: true }), column("invoiceDate", "InvDate", "date"), gstNo, gstType, address, mrp, money("taxable", "Taxable"), money("purchaseValue", "GST Purchase Value", { startHidden: true }), money("cess", "Cess1"), ...pairs, ...TAX, money("gst", "Total GST"), money("tcs", "Total TCS"), money("tds", "TDS", OPTIONAL), money("otherLess", "OtherLess"), roundOff, money("net", "Bill Amt"), surcharge],
    credits: () => [partyName, gstNo, gstType, address, column("against", "Against Bill"), money("taxable", "Taxable"), ...pairs, ...TAX, money("gst", "Total Tax"), money("cess", "CessAMT"), roundOff, money("net", "Bill Amt"), mrp],
  }[side](), column("partyCode", buying ? "Supplier Code" : "Party Code"), column("state", "State"), column("companyName", "Company", "text", { medium: true }), ...(side === "sales" ? [column("type", "Bill Type")] : []), money("other", "Other additions and deductions", { startHidden: true }), column("document", "Voucher", "text", { startHidden: true })];
  const paiseKeys = ["taxable", "cgst", "sgst", "igst", "gst", "cess", "other", "roundOff", "net", "creditNote", "mrpValue", "surcharge", "deemed", "purchaseValue", "returnValue", "less", "plus", "grossAmt", "tcs", "tds", "otherLess"];
  const empty = rows.filter((row) => row.net && !row.taxable && !row.gst); const listed = rows.map(({ head = {}, ...row }) => {
    // Cess and the bill-level additions are part of "other", which is what the bill value holds beyond taxable value, GST and round off.
    const cess = row.cess || head.cess || 0; const added = row.other - cess;
    return { ...row, cess, ...(head.mrp ? { mrpValue: head.mrp } : {}), tcs: head.tcs || 0, tds: head.tds || 0, otherLess: (head.otherLess || 0), surcharge: row.surcharge || head.surcharge || 0, deemed: row.taxable, purchaseValue: row.taxable, returnValue: row.taxable + row.gst + cess, less: Math.max(-added, 0), plus: Math.max(added, 0), grossAmt: row.net - (row.creditNote || 0) };
  });
  return { columns, info: true, notices: empty.length ? [`${empty.length} ${empty.length === 1 ? "document carries" : "documents carry"} an amount without any taxable value or GST (${rupees(empty.reduce((sum, row) => sum + row.net, 0)).toFixed(2)} in all): ${empty.slice(0, 5).map((row) => row.document).join(", ")}${empty.length > 5 ? "…" : ""}.`] : [],
    rows: listed.map(({ rates: byRate, lines, ...row }) => ({ ...row, ...Object.fromEntries(paiseKeys.map((key) => [key, rupees(row[key] || 0)])), ...Object.fromEntries(rates.flatMap((rate) => [[`t${rate}`, rupees(byRate.get(rate)?.taxable || 0)], [`g${rate}`, rupees(byRate.get(rate)?.gst || 0)]])) })).sort(byText("date", "series", "number")) };
}

/** GST on the vouchers that are entered straight on a GST account. Bills and notes are counted from their own lines. */
async function gstVouchers(scope, filters) {
  const chart = await collection("Acc_ChartOfAccounts").find({ ...scope, taxControlType: { $in: ["GST_INPUT", "GST_OUTPUT"] } }, { projection: { accountCode: 1, accountName: 1 } }).toArray(); const names = new Map([["INPUT_GST", "Input GST"], ["INPUT_GST_REVERSAL", "Input GST reversal"], ["OUTPUT_GST", "Output GST"], ["OUTPUT_GST_REVERSAL", "Output GST reversal"], ...chart.map((row) => [text(row.accountCode), text(row.accountName, row.accountCode)])]);
  const cents = (field) => ({ $sum: { $round: [{ $multiply: [{ $ifNull: [field, 0] }, 100] }, 0] } });
  const found = await collection("Acc_Journal").aggregate([{ $match: { ...scope, documentDate: within(filters), status: { $in: ["POSTED", "REVERSED"] }, sourceType: { $in: ["JOURNAL_VOUCHER", "PAYMENT", "RECEIPT", "CONTRA"] }, "lines.accountCode": { $in: [...names.keys()] } } }, { $unwind: "$lines" }, { $match: { "lines.accountCode": { $in: [...names.keys()] } } }, { $group: { _id: "$lines.accountCode", debit: cents("$lines.debit"), credit: cents("$lines.credit") } }]).toArray();
  return found.map((row) => ({ name: names.get(row._id), debit: row.debit, credit: row.credit })).sort(byText("name"));
}

/** Section after section as in the Desktop GST Summary, then the final total and the net GST. */
async function gstSummary({ scope, filters, accounts, masters }) {
  const whole = !filters.companyCode && filters.registration === "all"; const services = [];
  const [sales, credits, purchases, debits, vouchers] = await Promise.all([...["sales", "credits", "purchases", "debits"].map((side) => readSide(scope, filters, side, accounts, masters)), whole ? gstVouchers(scope, filters) : []]);
  if (!filters.companyCode) for (const row of await collection("T_SalesService").find({ ...scope, isActive: { $ne: false }, voucherDate: within(filters) }).toArray()) {
    const known = Boolean(text(accounts.customers.get(text(row.partyCode))?.gstNo)); if (filters.registration !== "all" && (filters.registration === "registered") !== known) continue; const p = (value) => Math.round((Number(value) || 0) * 100);
    services.push({ id: String(row._id), lines: (row.items || []).map((item) => ({ rate: Number(item.gstPercent) || 0, gross: p(item.amount), taxable: p(item.amount), gst: p(item.gstAmount), cgst: p(item.cgstAmount), sgst: p(item.sgstAmount), igst: p(item.igstAmount), cess: 0, mrp: 0 })) });
  }
  const TAXES = ["gst", "igst", "cgst", "sgst", "cess"]; const SUMS = ["gross", "discount", "taxable", ...TAXES, "deemed", "mrpValue"]; const final = Object.fromEntries(TAXES.map((key) => [key, 0])); const rows = [];
  const amounts = (sum) => Object.fromEntries(SUMS.map((key) => [key, rupees(sum[key] || 0)])); const blank = Object.fromEntries(SUMS.map((key) => [key, null])); const HEAD = { rate: null, documents: null, ...blank, salesType: "" };
  const section = (name, sign, entries) => {
    rows.push({ ...HEAD, section: name, name, kind: "title", bold: "left" }); const all = {};
    for (const { about, sum } of entries) { for (const key of SUMS) all[key] = (all[key] || 0) + (sum[key] || 0); rows.push({ ...HEAD, section: name, ...about, ...amounts(sum), kind: "", bold: "" }); }
    for (const key of TAXES) final[key] += sign * (all[key] || 0); rows.push({ ...HEAD, section: name, name: `Total ${name}`, ...amounts(all), kind: "subtotal", bold: "left" });
  };
  const byRate = (documents) => {
    const rates = new Map(); for (const document of documents) for (const line of document.lines) { const at = rates.get(line.rate) || { ids: new Set(), sum: {} }; rates.set(line.rate, at); at.ids.add(document.id); const add = (key, value) => { at.sum[key] = (at.sum[key] || 0) + value; }; for (const key of ["gross", "taxable", ...TAXES]) add(key, line[key]); add("discount", line.gross - line.taxable); add("deemed", line.taxable); add("mrpValue", line.mrp); }
    return [...rates].sort(([a], [b]) => a - b).map(([rate, { ids, sum }]) => ({ about: { name: rate ? `GST [${rate.toFixed(2)}%]` : "GST [0.00%] (nil rated or exempt)", rate, documents: ids.size, salesType: "GST ON SALES PRICE" }, sum }));
  };
  section("Sales", 1, byRate(sales)); section("Purchase", -1, byRate(purchases)); section("Sales Return", -1, byRate(credits)); section("Purchase Return", 1, byRate(debits)); if (services.length) section("Sales Service", 1, byRate(services));
  const side = (key) => vouchers.filter((row) => row[key]).map((row) => ({ about: { name: row.name }, sum: { gst: row[key] } })); const credited = side("credit"); const debited = side("debit");
  if (credited.length) section("Journal: GST accounts credited", 1, credited); if (debited.length) section("Journal: GST accounts debited (GST in or paid)", -1, debited);
  rows.push({ ...HEAD, section: "Final Total", name: "Final Total", ...amounts(final), gross: null, discount: null, taxable: null, deemed: null, mrpValue: null, kind: "total", bold: "left" });
  // CGST, SGST, IGST and Cess are never set off against one another here; how credit is used is decided in the return.
  const net = final.gst + final.cess; rows.push({ ...HEAD, section: "Summary", name: net < 0 ? "Net GST credit (input is more than output)" : "Net GST (output less input)", gst: rupees(Math.abs(net)), kind: "total", bold: "left" });
  const noTax = [["credit notes", credits], ["debit notes", debits]].map(([name, list]) => [name, list.filter((row) => row.net && !row.taxable && !row.gst)]).filter(([, list]) => list.length);
  return { statement: true, info: true, rows, columns: [column("name", "Account Name", "text", { ...NAME, side: "left" }), column("rate", "GST Rate", "percent", { startHidden: true }), column("documents", "Documents", "int", { total: false }), ...[["gross", "Gross"], ["discount", "Discount"], ["taxable", "Taxable"], ["gst", "GST Amt"], ["igst", "IGST"], ["cgst", "CGST"], ["sgst", "SGST"], ["cess", "Cess"]].map(([key, label]) => money(key, label, { total: false })), column("salesType", "SalesType", "text", { medium: true }), money("deemed", "Deemed Taxable Value", { total: false, startHidden: true }), money("mrpValue", "MRPValue", { total: false })],
    notices: ["Internal summary of the saved documents of this period, not a GST return and not the amount payable. Which input GST may be claimed is not checked; check the previous return before paying.",
      ...(noTax.length ? [`Not included, because they carry no goods and no GST: ${noTax.map(([name, list]) => `${list.length} ${name} of ${rupees(list.reduce((sum, row) => sum + row.net, 0)).toFixed(2)}`).join(", ")}.`] : []), ...(whole ? [] : ["Journal entries on GST accounts have no company or registration, so they are left out while these filters are set."])] };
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
  const largeCredits = await creditsOfLargeBills(scope, counted.filter((note) => !text(accounts.customers.get(text(note.PartyCode))?.gstNo)), sales);
  return buildGstr1Sections(sales, counted, accounts.customers, { fromDate: filters.fromDate, toDate: filters.toDate, largeCredits }).map((section) => {
    const { name } = section; if (name === "Docs") return { name, ...documentsIssued(sales, credits) };
    // An invoice with two rates has two rows that both carry its value, so that value is not added up.
    const repeated = name === "B2CS" ? [] : ["InvoiceValue", "CreditNoteValue"];
    const columns = section.columns.map(({ key, label }) => { const type = TYPES[key] || (MONEY_KEY.test(key) ? "money" : "text"); return column(key, label.replace(/\s+/g, " "), type, { ...(type === "money" && repeated.includes(key) ? { total: false } : {}), ...(/PartyName|Description/.test(key) ? { wide: true } : {}), ...(/^(InvoiceNo|CreditNoteNo|HSNCode)$/.test(key) || (key === "PlaceOfSupply" && name === "B2CS") ? { pin: true } : {}) }); });
    return { name, columns, rows: section.rows.filter((row) => row.RowType !== "total").map(({ RowType, ...row }) => row) };
  });
}
/** The credit notes of unregistered buyers that belong to a B2C Large invoice, whenever that invoice was made. */
async function creditsOfLargeBills(scope, notes, sales) {
  const taxed = notes.filter((note) => itemsOf(note).some((item) => numberOf(item, "igst", "IGST", "igstAmount", "IGSTAmount"))); if (!taxed.length) return new Set();
  const id = (note) => text(note.salesInvoiceId); const place = (row) => `${text(row.BillSeries)}\u0001${Number(row.BillNo) || 0}`; const near = new Map(sales.flatMap((bill) => [[String(bill._id), bill], [place(bill), bill]])); const missing = taxed.filter((note) => !near.has(id(note)) && !near.has(place(note)));
  if (missing.length) for (const bill of await collection("T_Sal_Header").find({ ...scope, $or: missing.map((note) => ({ BillSeries: text(note.BillSeries), BillNo: Number(note.BillNo) || 0 })) }, { projection: { BillSeries: 1, BillNo: 1, BillDate: 1, OriginalNetAmount: 1, NetAmount: 1, GrossAmount: 1 } }).toArray()) near.set(place(bill), bill);
  return new Set(taxed.filter((note) => { const bill = near.get(id(note)) || near.get(place(note)); return bill && isLargeInvoice(bill); }));
}
const gstr1 = async ({ scope, filters }) => { const [sections, services] = await Promise.all([gstr1Sections({ scope, filters }), collection("T_SalesService").countDocuments({ ...scope, isActive: { $ne: false }, voucherDate: within(filters) })]); const { columns, rows } = sections.find(({ name }) => name === filters.section); return { columns: columns.filter(({ key }) => key !== "SrNo"), rows, info: true, notices: ["Prepared from the saved invoices for checking and for the return. It has not been compared with the GST portal.", ...(services ? [`${services} Sales Service ${services === 1 ? "voucher is" : "vouchers are"} not part of this report. Add ${services === 1 ? "it" : "them"} to the return by hand.`] : []), ...(filters.section === "B2CS" ? ["Credit notes to unregistered buyers are listed here as minus rows. Only those against a B2C Large invoice are in Cdnur."] : []), ...(filters.withDamage === "no" ? ["With Damage is No: credit note lines for damaged goods are left out, so the credit is lower. Sales and Documents Issued are not affected."] : [])] }; };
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
