// Purchase Reports: from the amounts saved on each purchase line and debit note line.
import { ACTIVE, LEAN, NAME, OPTIONAL, Tally, byText, collection, column, day, itemsOf, loadMasters, money, numberOf, numbered, paise, pick, qty, readItem, rupees, text, upTo, within } from "./common.js";

const AMOUNTS = ["gross", "tpr", "scheme", "cd", "otherDiscount", "taxable", "cgst", "sgst", "igst", "gst", "net"];

/** One purchase line in whole paise. The taxable value decides the total discount. */
export const readPurchaseLine = (item) => {
  const line = readItem(item);
  const rate = numberOf(item, "purRate", "purchaseRate", "PurchaseRate", "PRate", "pRate", "rate", "Rate") || numberOf(line.batchRow, "PRate", "purchaseRate");
  const cgst = paise(numberOf(item, "cgst", "CGST", "cgstAmount", "CGSTAmount")); const sgst = paise(numberOf(item, "sgst", "SGST", "sgstAmount", "SGSTAmount")); const igst = paise(numberOf(item, "igst", "IGST", "igstAmount", "IGSTAmount"));
  const gross = paise(numberOf(item, "grossAmount", "GrossAmount", "grossAmt", "GrossAmt"));
  const savedTaxable = pick(item, "taxable", "Taxable", "taxableValue", "TaxableValue", "taxableAmount");
  const taxable = savedTaxable === undefined ? gross : paise(savedTaxable);
  const gst = cgst + sgst + igst || paise(numberOf(item, "gstAmount", "GSTAmount", "gstAmt"));
  const tpr = paise(numberOf(item, "tprAmt", "tprAmount")); const scheme = paise(numberOf(item, "schemeAmt", "schemeAmount")); const cd = paise(numberOf(item, "cdAmt", "cashDiscountAmount"));
  const savedNet = pick(item, "amount", "Amount", "netAmount", "NetAmount");
  return {
    ...line, rate, baseRate: Number(line.basis?.basicRate) || (line.basis?.rateBasis === "SELECTED" && Number(line.basis.factor) > 0 ? rate / Number(line.basis.factor) : rate),
    cess: paise(numberOf(item, "CessAmount", "cessAmount", "cessAmt")), hsn: text(item.hsn, item.HSNCode, item.hsnCode), gstRate: numberOf(item, "gst", "GST", "gstPercent", "tax"), boxPack: numberOf(item, "boxPack", "BoxPack") || numberOf(line.batchRow, "BoxPack") || 1,
    paise: { gross, tpr, scheme, cd, otherDiscount: gross - taxable - tpr - scheme - cd, taxable, cgst, sgst, igst, gst, net: savedNet === undefined ? taxable + gst : paise(savedNet) },
  };
};

const finish = (document) => {
  document.lineNet = document.lines.reduce((sum, line) => sum + line.paise.net, 0);
  // What the saved total holds beyond its lines and its own additions. Never put into Round Off.
  document.unexplained = document.net - document.lineNet - document.addLess - document.roundOff;
  return document;
};

export const readPurchase = (bill, masters) => {
  const company = masters.company(bill.companyCode, bill.company, bill.companyName); const items = itemsOf(bill); const net = paise(bill.netAmt); const roundOff = paise(bill.rounding);
  const addLess = paise(bill.tcbAmount) - paise(bill.diBc1) - paise(bill.diBc2) - paise(bill.diBc3);
  const cgst = paise(bill.cgstAmt); const sgst = paise(bill.sgstAmt); const igst = paise(bill.igstAmt); const gross = paise(bill.grossAmount); const lineNet = net - roundOff - addLess; const gst = cgst + sgst + igst;
  return finish({
    kind: "PURCHASE", sign: 1, id: String(bill._id), date: day(bill.invoiceDate), series: text(bill.vouSer), number: bill.vouNo ?? "", document: numbered(bill.vouSer, bill.vouNo), invoiceNo: text(bill.invoiceNumber), against: "", isIgst: /^y/i.test(text(bill.isIgst)),
    supplierCode: text(bill.supplierCode), supplierName: text(bill.supplierName), companyCode: company.code, companyName: company.name, godownCode: text(bill.gdCode), godownName: masters.godown(bill.gdCode, bill.godownName), narration: text(bill.narration), status: "",
    head: { mrp: paise(bill.mrpTotal), cess: paise(bill.ceBsAmt), tcs: paise(bill.tcbAmount), tds: paise(bill.tdsAmount), otherLess: paise(bill.diBc1) + paise(bill.diBc2) + paise(bill.diBc3), surcharge: paise(bill.surcharge) },
    net, roundOff, addLess,
    lines: items.length ? items.map(readPurchaseLine) : [{ ...readItem(), productName: "(Bill saved without product lines)", rate: 0, baseRate: 0, hsn: "", gstRate: 0, boxPack: 1, paise: { gross, tpr: 0, scheme: 0, cd: 0, otherDiscount: gross + gst - lineNet, taxable: lineNet - gst, cgst, sgst, igst, gst, net: lineNet } }],
  });
};

export const readDebitNote = (note, masters) => {
  const company = masters.company(note.CompanyCode, note.CompanyName); const net = paise(note.NetAmount ?? note.amount); const roundOff = paise(note.RoundingAmount);
  const lines = itemsOf(note).map((item) => {
    const line = readPurchaseLine({ ...item, purRate: numberOf(item, "PRate", "purchaseRate", "Rate") });
    line.paise.net = line.paise.taxable + line.paise.gst + paise(item.CessAmount) - paise(item.AVDisc1) - paise(item.AVDisc2);
    return line;
  });
  const lineNet = lines.reduce((sum, line) => sum + line.paise.net, 0);
  return finish({
    kind: "DEBIT_NOTE", sign: -1, id: String(note._id), date: day(note.VDate), series: text(note.DebitNoteSeries), number: note.DebitNoteNo ?? "", document: numbered(note.DebitNoteSeries, note.DebitNoteNo), invoiceNo: "", against: numbered(note.BillSeries, note.BillNo || ""),
    supplierCode: text(note.SupplierCode), supplierName: text(note.SupplierName), companyCode: company.code, companyName: company.name, godownCode: text(note.GDCode), godownName: masters.godown(note.GDCode, note.Godown), narration: text(note.Narration), status: text(note.Status),
    // A note may carry an amount beyond its goods (a financial-only note is entirely that).
    net, roundOff, addLess: net - lineNet - roundOff, lines,
  });
};

export async function loadPurchases(scope, filters, masters, { purchases = true, notes = filters.withDebitNote === "yes", dates = within(filters) } = {}) {
  const documents = []; const wanted = new Set(filters.supplierCodes || []);
  const keep = (document) => (!filters.companyCode || document.companyCode === filters.companyCode) && (!wanted.size || wanted.has(document.supplierCode)) && (!filters.godownCode || document.godownCode === filters.godownCode);
  if (purchases) {
    const query = { ...scope, ...ACTIVE, invoiceDate: dates, ...(wanted.size ? { supplierCode: { $in: [...wanted] } } : {}), ...(filters.godownCode ? { gdCode: filters.godownCode } : {}) };
    for await (const bill of collection("T_Pur_Header").find(query, LEAN).sort({ invoiceDate: 1, vouSer: 1, vouNo: 1, _id: 1 }).allowDiskUse(true).batchSize(1000)) { const document = readPurchase(bill, masters); if (keep(document)) documents.push(document); }
  }
  if (notes) for await (const note of collection("T_DebitNote_Header").find({ ...scope, ...ACTIVE, VDate: dates }, LEAN).sort({ VDate: 1, DebitNoteSeries: 1, DebitNoteNo: 1, _id: 1 }).allowDiskUse(true)) { const document = readDebitNote(note, masters); if (keep(document)) documents.push(document); }
  return documents;
}

const C = {
  date: column("date", "Date", "date"), document: column("document", "Voucher No."), kind: column("kind", "Trn"), invoiceNo: column("invoiceNo", "Supplier Invoice"), supplierCode: column("supplierCode", "Supplier Code"), supplierName: column("supplierName", "Supplier Name", "text", NAME),
  companyCode: column("companyCode", "Company Code", "text", { startHidden: true }), companyName: column("companyName", "Company", "text", { medium: true }), godownName: column("godownName", "Godown"), productCode: column("productCode", "Product Code"), productName: column("productName", "Product Name", "text", { wide: true }),
  batch: column("batch", "Batch"), mrp: money("mrp", "MRP", { total: false }), unit: column("unit", "Unit"), billedQty: qty("qty", "Billed Qty", { total: false }), billedFree: qty("free", "Billed Free", { total: false, startHidden: true }), rate: column("rate", "Rate", "rate"), baseRate: column("baseRate", "Basic Rate", "rate"), hsn: column("hsn", "HSN", "text", { startHidden: true }), gstRate: column("gstRate", "GST %", "percent"),
  baseQty: qty("baseQty", "Qty"), baseFree: qty("baseFree", "Free Qty"), invoices: column("invoices", "Bills", "int"),
};
const AMOUNT_COLUMNS = [money("gross", "Gross Amt"), money("tpr", "TPR Amt", OPTIONAL), money("scheme", "Sch Amt", OPTIONAL), money("cd", "CD Amt", OPTIONAL), money("otherDiscount", "Discount Amt"), money("taxable", "Taxable Amt"), money("cgst", "CGST Amt"), money("sgst", "SGST Amt"), money("igst", "IGST Amt"), money("gst", "Total GST")];
const BILL_COLUMNS = [money("addLess", "Other Bill Adj."), money("roundOff", "Round Off")];
const LINE_NET = money("net", "Line Net (incl. GST)"); const NET = money("net", "Net Amt"); const RETURNED = money("returned", "Debit Note (deducted)");
const amountsOf = (units) => Object.fromEntries(AMOUNTS.map((key) => [key, rupees(units[key])]));

/** From the lines to the saved totals, as the tally under the grid shows it. */
const bridgeOf = (documents) => {
  const sum = (read) => rupees(documents.reduce((total, document) => total + document.sign * read(document), 0)); const odd = documents.filter((document) => document.unexplained);
  return { lineNet: sum((d) => d.lineNet), display: 0, coupon: 0, addLess: sum((d) => d.addLess), roundOff: sum((d) => d.roundOff), unexplained: sum((d) => d.unexplained), net: sum((d) => d.net), unexplainedCount: odd.length, unexplainedDocuments: odd.slice(0, 10).map((document) => document.document) };
};

export async function purchaseReport({ slug, scope, filters }) {
  const masters = await loadMasters(scope); const wanted = new Set(filters.productCodes || []); const withNotes = filters.withDebitNote === "yes";
  if (slug === "purchase-rate") return lastRates({ scope, filters, masters, wanted });
  const returnsOnly = slug === "purchase-return-register" || slug === "purchase-return-analysis" || slug === "supplier-debit-notes";
  const documents = await loadPurchases(scope, filters, masters, returnsOnly ? { purchases: false, notes: true } : {});
  if (returnsOnly) documents.forEach((document) => { document.sign = 1; });
  const describeProduct = (document, line) => ({ productCode: line.productCode, productName: masters.find(line.productCode, document.companyCode)?.productName || line.productName || line.productCode });
  const describe = (document) => ({ date: document.date, document: document.document, kind: document.kind === "PURCHASE" ? "PUR" : "DBN", invoiceNo: document.invoiceNo, against: document.against, supplierCode: document.supplierCode, supplierName: document.supplierName, companyCode: document.companyCode, companyName: document.companyName, godownName: document.godownName, narration: document.narration, status: document.status });
  const included = (line) => !wanted.size || wanted.has(line.productCode);
  let columns; let rows; let order; let groupKey = ""; let groupName = ""; let lineLevel = true;
  const addLine = (tally, entry, document, line) => {
    tally.add(entry, { ...amountsOf(line.paise), baseQty: line.baseQty, baseFree: line.baseFree }, document.sign);
    if (document.kind === "DEBIT_NOTE") tally.add(entry, { returned: rupees(line.paise.net) }); if (document.kind === "PURCHASE" || returnsOnly) tally.count(entry, "invoices", document.id);
  };
  const lineRows = (extra = () => ({})) => {
    const tally = new Tally(columns);
    documents.forEach((document) => document.lines.forEach((line, index) => {
      if (!included(line)) return;
      const entry = tally.at(`${document.id}|${index}`, () => ({ ...describe(document), ...describeProduct(document, line), batch: line.batch, mrp: line.mrp, unit: line.unit, qty: document.sign * line.qty, free: document.sign * line.free, rate: line.rate, baseRate: line.baseRate, hsn: line.hsn, gstRate: line.gstRate, ...extra(document) }));
      tally.add(entry, { ...amountsOf(line.paise), baseQty: line.baseQty, baseFree: line.baseFree }, document.sign);
    }));
    return tally.rows();
  };
  const LINES = [C.productCode, C.productName, C.batch, C.mrp, C.unit, C.billedQty, C.billedFree, C.baseQty, C.baseFree, C.rate, C.baseRate, C.hsn, C.gstRate, ...AMOUNT_COLUMNS, LINE_NET];
  const details = filters.reportLevel === "details";
  const grouped = (keyOf, about, extraColumns = []) => {
    const tally = new Tally([...columns, ...extraColumns]);
    documents.forEach((document) => document.lines.forEach((line) => { if (included(line)) addLine(tally, tally.at(keyOf(document, line), () => about(document, line)), document, line); }));
    return tally.rows();
  };

  if (slug === "purchase-bill-wise" || (slug === "purchase-company-wise" && details)) {
    const byBill = slug === "purchase-bill-wise";
    columns = [C.date, C.document, C.kind, C.invoiceNo, C.supplierCode, { ...C.supplierName, pin: false }, ...LINES, C.companyName, C.godownName];
    groupKey = "groupKey"; groupName = byBill ? "Bill" : "Company";
    rows = lineRows((document) => (byBill ? { groupKey: document.id, groupLabel: `${document.document} | ${document.date.split("-").reverse().join("/")} | ${document.supplierName}${document.invoiceNo ? ` | ${document.invoiceNo}` : ""}` } : { groupKey: document.companyCode, groupLabel: document.companyName }));
    order = byBill ? null : byText("companyName", "date", "document");
  } else if (slug === "purchase-product-wise" && details) {
    columns = [C.productCode, { ...C.productName, pin: true }, C.date, C.document, C.kind, C.invoiceNo, C.supplierCode, { ...C.supplierName, pin: false }, ...LINES.slice(2), C.companyName, C.godownName];
    rows = lineRows(); order = byText("productName", "productCode", "date", "document");
  } else if (slug === "purchase-product-wise" || (slug === "purchase-company-wise" && filters.reportLevel === "product")) {
    const batchWise = filters.reportLevel === "batch"; const first = slug === "purchase-company-wise";
    columns = [...(first ? [C.companyName] : []), C.productCode, { ...C.productName, pin: true }, ...(batchWise ? [C.batch, C.mrp, C.unit, C.rate] : []), C.baseQty, C.baseFree, ...AMOUNT_COLUMNS, ...(withNotes ? [RETURNED] : []), LINE_NET, { ...C.invoices, total: false }, ...(first ? [] : [C.companyName])];
    rows = grouped((d, l) => [d.companyCode, l.productCode || l.productName, ...(batchWise ? [l.batch, l.mrp, l.unit, l.rate] : [])].join("\u0001"), (d, l) => ({ companyCode: d.companyCode, companyName: d.companyName, ...describeProduct(d, l), ...(batchWise ? { batch: l.batch, mrp: l.mrp, unit: l.unit, rate: l.rate } : {}) }));
    order = first ? byText("companyName", "productName", "productCode") : byText("productName", "productCode", "companyName", "batch", "rate");
  } else if (slug === "purchase-return-analysis") {
    columns = [C.productCode, { ...C.productName, pin: true }, C.supplierCode, { ...C.supplierName, pin: false }, { ...C.baseQty, label: "Return Qty" }, C.baseFree, ...AMOUNT_COLUMNS, { ...LINE_NET, label: "Return Value (incl. GST)" }, { ...C.invoices, label: "Debit Notes", total: false }, C.companyName];
    rows = grouped((d, l) => [d.companyCode, l.productCode || l.productName, d.supplierCode || d.supplierName].join("\u0001"), (d, l) => ({ ...describe(d), ...describeProduct(d, l) }));
    order = byText("productName", "productCode", "supplierName", "supplierCode");
  } else {
    // Bill level: the saved bill total, with its additions and round off, exactly once.
    lineLevel = false; const registers = slug === "purchase-register" || slug === "purchase-return-register" || slug === "supplier-debit-notes";
    const shape = {
      "purchase-register": [(d) => d.id, [C.date, { ...C.document, pin: true }, C.kind, C.invoiceNo, C.supplierCode, { ...C.supplierName, pin: false }], byText("date", "document")],
      "purchase-return-register": [(d) => d.id, [C.date, { ...C.document, label: "Debit Note", pin: true }, column("against", "Against Bill"), C.supplierCode, { ...C.supplierName, pin: false }], byText("date", "document")],
      "purchase-summary": [(d) => (filters.summaryBy === "date" ? d.date : d.date.slice(0, 7)), [filters.summaryBy === "date" ? { ...C.date, pin: true } : column("month", "Month", "month", { pin: true })], byText("date")],
      "purchase-supplier-wise": [(d) => d.supplierCode || d.supplierName, [C.supplierCode, C.supplierName], byText("supplierName", "supplierCode")],
      "purchase-company-supplier": [(d) => `${d.companyCode}\u0001${d.supplierCode || d.supplierName}`, [C.companyName, C.supplierCode, C.supplierName], byText("companyName", "supplierName", "supplierCode")],
      "purchase-company-wise": filters.reportLevel === "supplier" ? [(d) => `${d.companyCode}\u0001${d.supplierCode || d.supplierName}`, [C.companyName, C.supplierCode, C.supplierName], byText("companyName", "supplierName", "supplierCode")] : [(d) => d.companyCode, [column("companyCode", "Company Code"), { ...C.companyName, wide: true, medium: false, pin: true }], byText("companyName", "companyCode")],
    };
    shape["supplier-debit-notes"] = shape["purchase-return-register"];
    const [keyOf, head, sort] = shape[slug];
    columns = [...head, C.baseQty, C.baseFree, ...AMOUNT_COLUMNS, ...BILL_COLUMNS, ...(withNotes && !registers ? [RETURNED] : []), { ...NET, label: returnsOnly ? "Return Value" : NET.label }, ...(registers ? [...(returnsOnly ? [column("status", "Status")] : []), C.companyName, C.godownName, column("narration", "Narration", "text", { medium: true, startHidden: true })] : [C.invoices])];
    const tally = new Tally(columns);
    for (const document of documents) {
      const entry = tally.at(keyOf(document), () => ({ ...describe(document), month: document.date.slice(0, 7) }));
      for (const line of document.lines) tally.add(entry, { ...amountsOf({ ...line.paise, net: 0 }), baseQty: line.baseQty, baseFree: line.baseFree }, document.sign);
      tally.add(entry, { addLess: rupees(document.addLess + document.unexplained), roundOff: rupees(document.roundOff), net: rupees(document.net) }, document.sign);
      if (document.kind === "DEBIT_NOTE") tally.add(entry, { returned: rupees(document.net) }); else tally.count(entry, "invoices", document.id);
    }
    rows = tally.rows(); order = sort;
    if (!registers) rows.forEach((row) => { row.invoices ||= 0; });
  }
  if (order) rows.sort(order);
  return { columns, rows, groupKey, groupName, lineLevel, partialBills: wanted.size > 0, bridge: bridgeOf(documents), word: returnsOnly ? "debit note" : "bill" };
}

async function lastRates({ scope, filters, masters, wanted }) {
  const documents = await loadPurchases(scope, filters, masters, { notes: false, dates: upTo(filters.asOnDate) }); const latest = new Map(); const byProduct = filters.reportLevel === "product";
  // Documents come in date and number order, so the last one seen is the latest purchase.
  for (const document of documents) for (const line of document.lines) {
    if (!line.productCode || (wanted.size && !wanted.has(line.productCode))) continue;
    const key = [document.companyCode, line.productCode, ...(byProduct ? [] : [line.batch, line.mrp])].join("\u0001"); const before = latest.get(key);
    latest.set(key, { productCode: line.productCode, productName: masters.find(line.productCode, document.companyCode)?.productName || line.productName, companyName: document.companyName, batch: line.batch, mrp: line.mrp, date: document.date, document: document.document, supplierCode: document.supplierCode, supplierName: document.supplierName, unit: line.unit, rate: line.rate, baseRate: line.baseRate, previousRate: before ? (before.baseRate === line.baseRate ? before.previousRate : before.baseRate) : null, gstRate: line.gstRate, qty: line.qty, free: line.free });
  }
  const columns = [C.productCode, { ...C.productName, pin: true }, C.batch, C.mrp, C.date, C.document, C.supplierCode, { ...C.supplierName, pin: false }, C.unit, { ...C.rate, label: "Purchase Rate" }, C.baseRate, column("previousRate", "Previous Basic Rate", "rate"), C.gstRate, C.billedQty, { ...C.billedFree, startHidden: false }, C.companyName];
  return { columns, rows: [...latest.values()].sort(byText("productName", "productCode", "batch", "mrp")) };
}
