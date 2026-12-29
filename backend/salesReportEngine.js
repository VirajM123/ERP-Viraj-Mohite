// Turns saved sales bills and credit notes into Sales Report rows.
//
// Amounts come from the saved invoice lines. A credit note reduces the bill's
// header Gross, Taxable, GST and Net, but not its discounts or original total, and
// saving the bill again restores only some of them. The header is therefore used
// only for what the lines cannot show: Display, Coupon, Add/Less, Round Off and
// the original invoice total.
import { getPartySalesDetailValues } from "./partySalesReportData.js";
import { calculateLoadBillWeights } from "./printLoadData.js";
import { compareText, fromUnits, toUnits } from "../shared/salesReportTable.js";

const paise = (value) => toUnits("money", value);
const text = (...values) => String(values.find((value) => value !== undefined && value !== null && String(value).trim() !== "") ?? "").trim();
const pick = (source, keys) => { for (const key of keys) { const value = source?.[key]; if (value !== undefined && value !== null && value !== "") return value; } return undefined; };
const numberOf = (source, keys) => { const value = Number(pick(source, keys)); return Number.isFinite(value) ? value : 0; };

export const LINE_MONEY = ["gross", "tpr", "scheme", "star", "cd", "taxable", "cgst", "sgst", "igst", "gst", "lineNet"];
const BILL_MONEY = ["display", "coupon", "addLess", "roundOff", "net"];
// Older line fields that the reports have always listed. Shown only when used.
const OTHER_MONEY = {
  lessOther: ["lessOther", "LessOther", "otherDiscount", "OtherDiscount", "avDisc1", "AVDisc1"], addOther: ["addOther", "AddOther", "otherAdd", "OtherAdd"],
  surCharge: ["surChargeAmount", "SurChargeAmount", "surcharge"], cess1: ["cess1", "Cess1", "cess", "Cess"], cess2: ["cess2", "Cess2", "cessAmount", "CessAmount"],
  returnAmount: ["retAmount", "RetAmount", "retailAmount"], returnTax: ["retVatAmount", "RetVatAmount"],
};

export const readLine = (item = {}, withWeight = false) => {
  const values = getPartySalesDetailValues(item);
  const batch = item.selectedBatch && typeof item.selectedBatch === "object" ? item.selectedBatch : {};
  const combined = text(item.product, item.Product, item.productDisplay);
  const cut = combined.indexOf(" - ");
  const basis = item.salesUnitBasis;
  const qty = numberOf(item, ["qty", "Qty", "quantity", "Quantity", "saleQty", "SaleQty"]);
  const free = numberOf(item, ["free", "Free", "freeQty", "FreeQty", "freeQuantity", "FrQty", "frQty"]);
  const unit = text(item.units, item.unit, item.Units, item.Unit, basis?.basicUnit);
  const baseQty = Number.isFinite(Number(basis?.basicQuantity ?? NaN)) ? Number(basis.basicQuantity) : values.reportQty;
  const baseFree = Number.isFinite(Number(basis?.freeBasicQuantity ?? NaN)) ? Number(basis.freeBasicQuantity) : free;
  const rate = numberOf(item, ["rate", "Rate", "salesRate", "SalesRate", "SRate", "sRate"]) || numberOf(batch, ["SRate", "salesRate", "SalesRate"]);
  const star = numberOf(item, ["starAmt", "StarAmt", "starAmount", "StarAmount", "starDiscountAmount", "StarDiscountAmount", "StarProdLevel", "starProdLevel"]);
  const bottom = numberOf(item, ["btmAmount", "BtmAmount", "btmAmt", "BtmAmt", "btmDiscountAmount", "BtmDiscountAmount", "BtmProdLevel", "btmProdLevel"]);
  const cgst = paise(values.cgstAmount); const sgst = paise(values.sgstAmount); const igst = paise(values.igstAmount);
  return {
    productCode: text(item.productCode, item.ProductCode, item.prodCode, item.ProdCode, item.productId, item.code) || (cut >= 0 ? combined.slice(0, cut).trim() : ""),
    productName: text(item.productName, item.ProductName, item.prodName, item.ProdName, item.name) || (cut >= 0 ? combined.slice(cut + 3).trim() : combined),
    batch: text(item.batchNo, item.BatchNo, item.batch, item.Batch, batch.batchNo, batch.Batch) || ".",
    mrp: numberOf(item, ["mrp", "MRP"]) || numberOf(batch, ["mrp", "MRP"]),
    purchaseRate: numberOf(item, ["purchaseRate", "PurchaseRate", "PRate", "pRate"]) || numberOf(batch, ["purchaseRate", "PRate", "pRate"]),
    unit, qty, free, baseQty, baseFree, boxPack: values.boxPack,
    rate, baseRate: basis?.rateBasis === "SELECTED" && Number(basis.factor) > 0 ? rate / Number(basis.factor) : rate,
    weight: withWeight ? calculateLoadBillWeights([{ items: [item] }])[0] || 0 : 0,
    money: {
      gross: paise(values.grossAmount), tpr: paise(values.tprAmount), scheme: paise(values.schemeAmount), star: paise(star) + paise(bottom), cd: paise(values.cashDiscountAmount),
      taxable: paise(values.taxableAmount), cgst, sgst, igst, gst: cgst + sgst + igst || paise(values.gstAmount), lineNet: paise(values.netAmount),
    },
    other: Object.fromEntries(Object.entries(OTHER_MONEY).map(([key, names]) => [key, paise(numberOf(item, names))]).filter(([, amount]) => amount)),
  };
};

const addTo = (target, source, keys, sign = 1) => { for (const key of keys) target[key] = (target[key] || 0) + sign * (source[key] || 0); return target; };
const emptyLine = { productCode: "", productName: "", batch: "", mrp: 0, purchaseRate: 0, unit: "", qty: 0, free: 0, baseQty: 0, baseFree: 0, boxPack: 1, rate: 0, baseRate: 0, weight: 0, other: {} };

const finish = (document, lines) => {
  document.lines = lines;
  document.money = lines.reduce((sum, line) => addTo(sum, line.money, LINE_MONEY), Object.fromEntries(LINE_MONEY.map((key) => [key, 0])));
  // What the saved total contains beyond its own parts. Zero for a sound document;
  // never hidden inside Round Off.
  document.unexplained = document.bill.net - (document.money.lineNet - document.bill.display - document.bill.coupon + document.bill.addLess + document.bill.roundOff);
  return document;
};

export const readBill = (bill, withWeight = false) => {
  const items = Array.isArray(bill.items) ? bill.items.filter((item) => item && typeof item === "object") : [];
  const original = paise(bill.OriginalNetAmount); const credit = paise(bill.CreditNoteAmount); const after = paise(bill.NetAmount ?? bill.BillAmount);
  const amounts = {
    display: paise(bill.DisplayAmount), coupon: paise(bill.CouponAmount), addLess: paise(bill.AddLessAmount),
    roundOff: paise(bill.RoundingAmount || bill.Rounding), net: original || after === 0 ? original : after + credit,
  };
  const document = {
    kind: "SALE", sign: 1, id: String(bill._id), date: text(bill.BillDate).slice(0, 10), series: text(bill.BillSeries), number: bill.BillNo ?? "",
    type: text(bill.BillType), companyCode: text(bill.CompanyCode), companyName: text(bill.CompanyName), partyCode: text(bill.PartyCode), partyName: text(bill.PartyName),
    areaCode: text(bill.AreaCode), areaName: text(bill.AreaName), salesmanCode: text(bill.SalesmanCode), salesmanName: text(bill.SalesmanName), bill: amounts,
  };
  if (items.length) return finish(document, items.map((item) => readLine(item, withWeight)));
  // A migrated header without its lines: the header is all there is.
  const cgst = paise(bill.CGSTAmount); const sgst = paise(bill.SGSTAmount); const igst = paise(bill.IGSTAmount);
  const qty = Number(bill.TotalQty) || 0; const free = Number(bill.TotalFreeQty) || 0;
  return finish(document, [{ ...emptyLine, productName: "(Bill saved without product lines)", qty, baseQty: qty, free, baseFree: free, money: {
    gross: paise(bill.GrossAmount), tpr: paise(bill.TPRAmount), scheme: paise(bill.SchemeAmount), star: paise(bill.StarDiscountAmount), cd: paise(bill.CashDiscountAmount), taxable: paise(bill.TaxableValue),
    cgst, sgst, igst, gst: cgst + sgst + igst, lineNet: amounts.net - amounts.roundOff - amounts.addLess + amounts.display + amounts.coupon,
  } }]);
};

export const readCreditNote = (note, bill = {}, withWeight = false) => {
  const lines = (Array.isArray(note.items) ? note.items : []).filter((item) => item && typeof item === "object").map((item) => readLine(item, withWeight));
  const net = paise(note.NetAmount ?? note.amount);
  const roundOff = paise(note.Rounding ?? note.RoundingAmount);
  const lineNet = lines.reduce((sum, line) => sum + line.money.lineNet, 0);
  return finish({
    kind: "CREDIT_NOTE", sign: -1, id: String(note._id), date: text(note.VDate).slice(0, 10), series: text(note.CreditNoteSeries), number: note.CreditNoteNo ?? note.VNo ?? "",
    type: "Credit Note", status: text(note.Status), against: [text(note.BillSeries), note.BillNo || ""].filter(Boolean).join("-"),
    companyCode: text(note.CompanyCode, bill.CompanyCode), companyName: text(note.CompanyName, bill.CompanyName), partyCode: text(note.PartyCode, bill.PartyCode), partyName: text(note.PartyName, bill.PartyName),
    areaCode: text(note.AreaCode, bill.AreaCode), areaName: text(note.AreaName, bill.AreaName), salesmanCode: text(note.SalesmanCode, bill.SalesmanCode), salesmanName: text(note.SalesmanName, bill.SalesmanName),
    // A note may carry an amount beyond its goods (a financial-only note is entirely that).
    bill: { display: 0, coupon: 0, roundOff, net, addLess: net - lineNet - roundOff },
  }, lines);
};

const column = (key, label, type = "text", extra = {}) => ({ key, label, type, ...extra });
const optional = { optional: true };
const COL = {
  partyCode: column("partyCode", "Party Code"), partyName: column("partyName", "Party Name", "text", { wide: true, pin: true }),
  productCode: column("productCode", "Product Code"), productName: column("productName", "Product Name", "text", { wide: true }),
  companyName: column("companyName", "Company", "text", { medium: true }), areaName: column("areaName", "Area", "text", { medium: true }), salesmanName: column("salesmanName", "Salesman", "text", { medium: true }),
  date: column("date", "Date", "date"), document: column("document", "Bill No."), kind: column("kind", "Trn"),
  unit: column("unit", "Unit"), batch: column("batch", "Batch"), mrp: column("mrp", "MRP", "money", { total: false }), rate: column("rate", "Rate", "money", { total: false }), baseRate: column("baseRate", "Basic Rate", "rate"),
  baseQty: column("baseQty", "Qty", "qty"), baseFree: column("baseFree", "Free Qty", "qty"), boxes: column("boxes", "Box/Pcs", "right"),
  // Boxes and pieces cannot be added together, so only basic units are totalled.
  billedQty: column("qty", "Billed Qty", "qty", { total: false }), billedFree: column("free", "Billed Free", "qty", { total: false, startHidden: true }),
  weight: column("weight", "Weight", "qty", optional), invoices: column("invoices", "Invoices", "int"),
};
const moneyColumns = [
  column("gross", "Gross Amt", "money"), column("tpr", "TPR Amt", "money"), column("scheme", "Sch Amt", "money"), column("star", "Star Amt", "money", optional), column("cd", "CD Amt", "money"),
  column("taxable", "Taxable Amt", "money"), column("cgst", "CGST Amt", "money"), column("sgst", "SGST Amt", "money"), column("igst", "IGST Amt", "money"), column("gst", "Total GST", "money", { startHidden: true }),
];
const billColumns = [column("display", "Display Amt", "money", optional), column("coupon", "Coupon Amt", "money", optional), column("addLess", "Add/Less", "money", optional), column("roundOff", "Round Off", "money")];
const creditColumn = column("creditNote", "Credit Note (deducted)", "money");
const otherColumns = [["lessOther", "Less Other"], ["addOther", "Add Other"], ["surCharge", "Surcharge"], ["cess1", "Cess 1"], ["cess2", "Cess 2"], ["returnAmount", "Ret Amt"], ["returnTax", "Ret Tax"]].map(([key, label]) => column(key, label, "money", optional));
const LINE_NET = column("net", "Line Net (incl. GST)", "money");

const nameOr = (name, code) => name || code || "Unassigned";
const documentNumber = (document) => [document.series, document.number].filter((part) => part !== "").join("-");
// Credit notes and old bills save a pack of 1; the product master then knows the pack.
const boxesOf = (line, masterPack) => { const pack = line.boxPack > 1 ? line.boxPack : Number(masterPack) || 1; const boxes = Math.floor(line.baseQty / pack); return `${boxes}/${Number((line.baseQty - boxes * pack).toFixed(3))}`; };
const QTY = ["qty", "free", "baseQty", "baseFree", "weight"];

const MONEY_KEYS = new Set([...LINE_MONEY, ...BILL_MONEY, ...Object.keys(OTHER_MONEY), "creditNote", "freeValue"]);
/** Adds up rows while everything is still whole paise, then writes rupees. */
class Rows {
  constructor() { this.map = new Map(); }
  row(key, describe) { if (!this.map.has(key)) this.map.set(key, { ...describe(), documents: new Set() }); return this.map.get(key); }
  addDocument(row, document) {
    addTo(row, document.money, LINE_MONEY, document.sign); addTo(row, document.bill, BILL_MONEY, document.sign);
    if (document.kind === "SALE") row.documents.add(document.id); else row.creditNote = (row.creditNote || 0) + document.bill.net;
    for (const line of document.lines) this.addQuantity(row, line, document.sign);
  }
  addQuantity(row, line, sign) { for (const key of QTY) row[key] = (row[key] || 0) + sign * toUnits("qty", line[key]); addTo(row, line.other, Object.keys(line.other), sign); }
  addLine(row, document, line) {
    addTo(row, line.money, LINE_MONEY, document.sign); row.net = (row.net || 0) + document.sign * line.money.lineNet;
    if (document.kind === "SALE") row.documents.add(document.id); else row.creditNote = (row.creditNote || 0) + line.money.lineNet;
    this.addQuantity(row, line, document.sign);
  }
  list() {
    return [...this.map.values()].map(({ documents, ...row }) => {
      for (const key of Object.keys(row)) if (MONEY_KEYS.has(key)) row[key] = fromUnits("money", row[key]);
      row.totalQty = fromUnits("qty", (row.baseQty || 0) + (row.baseFree || 0));
      for (const key of QTY) row[key] = fromUnits("qty", row[key]);
      row.invoices = documents.size;
      return row;
    });
  }
}

// Codes such as 1526 and 01526 compare as equal numbers but are two accounts: their exact text then decides,
// so one party's rows stay together and every request gives the same order.
const byText = (...keys) => (a, b) => {
  const exact = (key) => { const x = String(a[key] ?? ""); const y = String(b[key] ?? ""); return x < y ? -1 : x > y ? 1 : 0; };
  for (const key of keys) { const order = compareText(a[key], b[key]) || (/code$/i.test(key) ? exact(key) : 0); if (order) return order; }
  for (const key of keys) { const order = exact(key); if (order) return order; } return 0;
};
const byAmount = (key, ...then) => (a, b) => (b[key] || 0) - (a[key] || 0) || byText(...then)(a, b);

/**
 * documents: readBill / readCreditNote results already limited to the filters.
 * products: { find(code, companyCode), forZeroSales() } from the product master.
 */
export const buildSalesReport = (slug, filters, documents, products) => {
  const withCredit = filters.withCreditNote === "yes";
  const rows = new Rows();
  const partyKey = (document) => document.partyCode || `name:${document.partyName}`;
  const describeParty = (document) => ({ partyCode: document.partyCode, partyName: document.partyName, areaName: document.areaName, salesmanName: document.salesmanName });
  const describeProduct = (document, line) => ({ productCode: line.productCode, productName: products.find(line.productCode, document.companyCode)?.productName || line.productName || line.productCode, companyCode: document.companyCode, companyName: nameOr(document.companyName, document.companyCode) });
  const lineRow = (document, line, index, extra = {}) => {
    const row = rows.row(`${document.id}|${index}`, () => ({
      ...describeParty(document), ...describeProduct(document, line), kind: document.kind === "SALE" ? "SALE" : "CRN", date: document.date, document: documentNumber(document),
      unit: line.unit, batch: line.batch, mrp: line.mrp, rate: line.rate, baseRate: line.baseRate, boxes: `${document.sign < 0 ? "-" : ""}${boxesOf(line, products.find(line.productCode, document.companyCode)?.boxPack)}`, ...extra,
    }));
    rows.addLine(row, document, line);
    return row;
  };
  // Credit-note value that belongs to no product still has to reach the net.
  const eachLine = (visit) => documents.forEach((document) => document.lines.forEach((line, index) => visit(document, line, index)));
  const result = { groupKey: "", lineLevel: false, partialBills: false };
  const credit = withCredit ? [creditColumn] : [];
  let columns; let order;

  const partyOrder = { partyName: byText("partyName", "partyCode"), partyCode: byText("partyCode", "partyName"), netDesc: byAmount("net", "partyName", "partyCode"), billDate: byText("date", "partyName", "partyCode"), productName: byText("productName", "partyName", "partyCode") };
  const productOrder = { productName: byText("productName", "productCode"), productCode: byText("productCode", "productName"), grossDesc: byAmount("gross", "productName"), netDesc: byAmount("net", "productName"), qtyDesc: byAmount("baseQty", "productName"), rateDesc: byAmount("rate", "productName") };

  if (slug === "party-wise" || slug === "all-party") {
    const all = slug === "all-party"; const details = filters.reportLevel !== "salesSummary"; const productWise = details || filters.productWise === "yes";
    const splitSalesman = all && filters.billWiseSalesman === "yes";
    const freeRate = { MRP: "mrp", SRate: "baseRate", PRate: "purchaseRate" }[filters.freeValueOn];
    const addFreeValue = (row, document, line) => { if (all) row.freeValue = (row.freeValue || 0) + document.sign * paise(line.baseFree * line[freeRate]); };
    if (details) {
      eachLine((document, line, index) => addFreeValue(lineRow(document, line, index, { groupKey: partyKey(document), groupLabel: `${document.partyCode} - ${document.partyName}` }), document, line));
      result.groupKey = "groupKey"; result.lineLevel = true;
      columns = [COL.partyCode, COL.partyName, COL.kind, COL.date, COL.document, COL.productCode, COL.productName, COL.batch, COL.mrp, COL.unit, COL.billedQty, COL.billedFree, COL.baseQty, COL.baseFree, COL.boxes, COL.rate, ...moneyColumns, ...(all ? [column("freeValue", "Free Value", "money"), COL.weight, ...otherColumns] : []), ...credit, LINE_NET, COL.areaName, COL.salesmanName];
      const inside = { billDate: byText("date", "document"), productName: byText("productName", "date", "document"), netDesc: byAmount("net", "date", "document") }[filters.orderBy] || byText("date", "document");
      order = (list) => {
        const groups = new Map(); list.forEach((row) => { const group = groups.get(row.groupKey) || { partyName: row.partyName, partyCode: row.partyCode, paise: 0, rows: [] }; group.paise += paise(row.net); group.rows.push(row); groups.set(row.groupKey, group); });
        const between = filters.orderBy === "netDesc" ? (a, b) => b.paise - a.paise || partyOrder.partyName(a, b) : filters.orderBy === "partyCode" ? partyOrder.partyCode : partyOrder.partyName;
        return [...groups.values()].sort(between).flatMap((group) => group.rows.sort(inside));
      };
    } else {
      const keyOf = (document, line) => [partyKey(document), splitSalesman ? document.salesmanCode || document.salesmanName : "", ...(line ? [document.companyCode, line.productCode || line.productName] : []), ...(line && all ? [line.batch, line.unit, line.rate] : [])].join("\u0001");
      if (productWise) {
        eachLine((document, line) => { const row = rows.row(keyOf(document, line), () => ({ ...describeParty(document), ...describeProduct(document, line), batch: line.batch, unit: line.unit, rate: line.rate, mrp: line.mrp })); rows.addLine(row, document, line); addFreeValue(row, document, line); });
        result.lineLevel = true;
      } else documents.forEach((document) => { const row = rows.row(keyOf(document), () => describeParty(document)); rows.addDocument(row, document); document.lines.forEach((line) => addFreeValue(row, document, line)); });
      columns = [COL.partyCode, COL.partyName, ...(productWise ? [COL.productCode, COL.productName, ...(all ? [COL.batch, COL.unit, COL.rate] : []), COL.baseQty, COL.baseFree] : []), ...moneyColumns, ...(all ? [column("freeValue", "Free Value", "money"), COL.weight, ...otherColumns] : []), ...(productWise ? [...credit, LINE_NET] : [...billColumns, ...credit, column("net", "Net Amt", "money"), { ...COL.invoices, optional: false }]), ...(all || productWise ? [COL.areaName, COL.salesmanName] : [])];
      order = (list) => list.sort(partyOrder[filters.orderBy === "billDate" || (filters.orderBy === "productName" && !productWise) ? "partyName" : filters.orderBy] || partyOrder.partyName);
    }
  } else if (slug === "product-wise" || slug === "all-product") {
    const all = slug === "all-product"; const wanted = new Set(filters.productCodes || []);
    const matches = (field, value) => !filters[field] || String(value || "").trim().toLowerCase() === filters[field].toLowerCase();
    const master = (document, line) => products.find(line.productCode, document.companyCode) || {};
    const included = (document, line) => { if (!all) return !wanted.size || wanted.has(line.productCode); const product = master(document, line); return matches("productGroup", product.group) && matches("category", product.category) && matches("brand", product.brand); };
    result.partialBills = all ? Boolean(filters.productGroup || filters.category || filters.brand) : wanted.size > 0;
    result.lineLevel = true;
    const sold = new Set(); const level = all ? filters.reportLevel : "details";
    eachLine((document, line, index) => {
      if (!included(document, line)) return;
      if (document.kind === "SALE") { sold.add(`${document.companyCode}|${line.productCode}`); }
      if (level === "details") return void lineRow(document, line, index);
      const key = [document.companyCode, line.productCode || line.productName, ...(level === "units" ? [line.unit, line.batch, line.mrp, line.rate] : []), filters.billWiseSalesman === "yes" ? document.salesmanCode || document.salesmanName : ""].join("\u0001");
      rows.addLine(rows.row(key, () => ({ ...describeProduct(document, line), unit: line.unit, batch: line.batch, mrp: line.mrp, rate: line.rate, salesmanName: document.salesmanName })), document, line);
    });
    if (filters.showZeroSales === "yes") {
      for (const product of products.forZeroSales()) {
        if (sold.has(`${product.companyCode}|${product.productCode}`) || (!all && wanted.size && !wanted.has(product.productCode))) continue;
        if (all && !(matches("productGroup", product.group) && matches("category", product.category) && matches("brand", product.brand))) continue;
        rows.row(`zero|${product.companyCode}|${product.productCode}`, () => ({ productCode: product.productCode, productName: product.productName, companyName: product.companyName, unit: product.basicUnit, kind: "NO SALE" }));
      }
    }
    const productText = { ...COL.productName, pin: true };
    columns = level === "details"
      ? [COL.productCode, productText, COL.kind, COL.date, COL.document, COL.partyCode, { ...COL.partyName, pin: false }, COL.batch, COL.mrp, COL.unit, COL.billedQty, COL.billedFree, COL.baseQty, COL.baseFree, COL.rate, COL.baseRate, ...moneyColumns, COL.weight, ...(all ? otherColumns : []), ...credit, LINE_NET, COL.companyName, COL.areaName, COL.salesmanName]
      : [COL.productCode, productText, ...(level === "units" ? [COL.batch, COL.mrp, COL.unit, COL.rate, COL.billedQty, COL.billedFree, COL.baseQty, COL.baseFree] : [COL.baseQty, COL.baseFree]), ...moneyColumns, COL.weight, ...otherColumns, ...credit, LINE_NET, COL.invoices, COL.companyName, ...(filters.billWiseSalesman === "yes" ? [COL.salesmanName] : [])];
    order = (list) => list.sort((a, b) => (productOrder[filters.orderBy] || productOrder.productName)(a, b) || byText("date", "document", "batch", "rate")(a, b));
  } else if (slug === "top-products" || slug === "return-analysis") {
    const returns = slug === "return-analysis"; const wanted = new Set(filters.productCodes); result.lineLevel = true; result.partialBills = wanted.size > 0;
    eachLine((document, original) => {
      if (wanted.size && !wanted.has(original.productCode)) return;
      const key = [document.companyCode, original.productCode || original.productName, returns ? partyKey(document) : ""].join("\u0001");
      const row = rows.row(key, () => ({ ...describeProduct(document, original), ...(returns ? describeParty(document) : {}) }));
      rows.addLine(row, returns ? { ...document, sign: 1, kind: "SALE" } : document, original);
    });
    columns = [COL.productCode, { ...COL.productName, pin: true }, ...(returns ? [COL.partyCode, { ...COL.partyName, pin: false }] : []), { ...COL.baseQty, label: returns ? "Return Qty" : "Paid Qty" }, COL.baseFree, column("totalQty", "Total Qty", "qty"), ...moneyColumns, { ...LINE_NET, label: returns ? "Return Value (incl. GST)" : LINE_NET.label }, { ...COL.invoices, label: returns ? "Credit Notes" : "Invoices", total: false }, COL.companyName];
    order = (list) => list.sort(returns ? byText("productName", "productCode", "partyName", "partyCode") : byAmount("totalQty", "productName", "productCode"));
  } else if (slug === "sales-register" || slug === "return-register") {
    const returns = slug === "return-register";
    documents.forEach((document) => { const row = rows.row(document.id, () => ({ ...describeParty(document), kind: document.kind === "SALE" ? "SALE" : "CRN", date: document.date, document: documentNumber(document), against: document.against || "", type: document.type, status: document.status || "", companyName: nameOr(document.companyName, document.companyCode) })); rows.addDocument(row, returns ? { ...document, sign: 1, kind: "SALE" } : document); });
    columns = [COL.date, { ...COL.document, label: returns ? "Credit Note" : "Invoice", pin: true }, ...(returns ? [column("against", "Against Bill")] : [COL.kind, column("type", "Bill Type")]), COL.partyCode, { ...COL.partyName, pin: false }, ...(returns ? [COL.baseQty, COL.baseFree] : []), ...moneyColumns, ...billColumns, ...credit, column("net", returns ? "Return Value" : "Net Amt", "money"), COL.companyName, COL.areaName, COL.salesmanName, ...(returns ? [column("status", "Status")] : [])];
    order = (list) => list.sort(byText("date", "document"));
  } else {
    const dimension = {
      "sales-summary": [(d) => [d.date, d.companyCode, d.series, d.type], (d) => ({ date: d.date, companyName: nameOr(d.companyName, d.companyCode), series: d.series || "Unassigned", type: d.type || "Unspecified" }), [{ ...COL.date, pin: true }, COL.companyName, column("series", "Series"), column("type", "Bill Type")], byText("date", "companyName", "series", "type")],
      "daily-sales": [(d) => [d.date], (d) => ({ date: d.date }), [{ ...COL.date, pin: true }], byText("date")],
      "counter-sales": [(d) => [d.date], (d) => ({ date: d.date }), [{ ...COL.date, pin: true }], byText("date")],
      "monthly-sales": [(d) => [d.date.slice(0, 7)], (d) => ({ month: d.date.slice(0, 7) }), [column("month", "Month", "month", { pin: true })], byText("month")],
      "salesman-sales": [(d) => [d.salesmanCode || `name:${d.salesmanName}`], (d) => ({ salesmanCode: d.salesmanCode, salesmanName: nameOr(d.salesmanName, d.salesmanCode) }), [column("salesmanCode", "Salesman Code"), { ...COL.salesmanName, wide: true, pin: true }], byText("salesmanName", "salesmanCode")],
      "area-sales": [(d) => [d.areaCode || `name:${d.areaName}`], (d) => ({ areaCode: d.areaCode, areaName: nameOr(d.areaName, d.areaCode) }), [column("areaCode", "Area Code"), { ...COL.areaName, wide: true, pin: true }], byText("areaName", "areaCode")],
      "company-sales": [(d) => [d.companyCode || `name:${d.companyName}`], (d) => ({ companyCode: d.companyCode, companyName: nameOr(d.companyName, d.companyCode) }), [column("companyCode", "Company Code"), { ...COL.companyName, wide: true, pin: true }], byText("companyName", "companyCode")],
    }[slug];
    const [keyOf, describe, leading, sort] = dimension;
    documents.forEach((document) => rows.addDocument(rows.row(keyOf(document).join("\u0001"), () => describe(document)), document));
    const change = slug === "monthly-sales" ? [column("change", "Change vs Previous Month", "money", { total: false }), column("changePercent", "Change %", "percent")] : [];
    columns = [...leading, COL.invoices, ...moneyColumns, ...billColumns, ...credit, column("net", "Net Amt", "money"), ...change];
    order = (list) => {
      list.sort(sort);
      if (change.length) list.forEach((row, index) => { const before = list[index - 1]; if (!before) { row.change = null; row.changePercent = null; return; } const units = paise(row.net) - paise(before.net); row.change = fromUnits("money", units); row.changePercent = paise(before.net) ? Number((units * 100 / Math.abs(paise(before.net))).toFixed(2)) : null; });
      return list;
    };
  }

  const list = order(rows.list()).map((row, index) => ({ sr: index + 1, ...row }));
  // An optional column with nothing in it is listed as unused rather than shown.
  columns = [column("sr", "Sr No", "serial"), ...columns.map((entry) => (entry.optional ? { ...entry, unused: !list.some((row) => row[entry.key]) } : entry))];

  // From product lines to the invoice total, for the whole selection.
  const bridge = documents.reduce((sum, document) => { addTo(sum, document.money, ["lineNet"], document.sign); addTo(sum, document.bill, BILL_MONEY, document.sign); sum.unexplained += document.sign * document.unexplained; if (document.unexplained) sum.unexplainedDocuments.push(documentNumber(document)); return sum; }, { lineNet: 0, unexplained: 0, unexplainedDocuments: [] });
  for (const key of ["lineNet", ...BILL_MONEY, "unexplained"]) bridge[key] = fromUnits("money", slug.startsWith("return-") ? -(bridge[key] || 0) || 0 : bridge[key] || 0);
  bridge.unexplainedCount = bridge.unexplainedDocuments.length; bridge.unexplainedDocuments = bridge.unexplainedDocuments.slice(0, 10);
  return { columns, rows: list, ...result, bridge };
};
