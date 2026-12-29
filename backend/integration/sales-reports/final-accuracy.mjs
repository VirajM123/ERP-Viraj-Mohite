// Final accuracy check of all 16 Sales Reports, column by column.
// Expected figures are added here from the saved documents in whole paise. Nothing
// from the report engine, its line reader or its totals is used.
//   node final-accuracy.mjs <state.json> <evidence.json>      DRIFT=1 must make it fail
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { SALES_REPORTS, defaultSalesFilters } from "../../../shared/salesReportDefinitions.js";
import { hashPassword } from "../../auth.js";
import { PASSWORD, TENANTS, connect, login } from "./seed.mjs";

const db = await connect(process.argv[2]); const started = Date.now();
let seedValue = 20261228; const rnd = () => { seedValue = (seedValue * 1103515245 + 12345) % 2147483648; return seedValue / 2147483648; };
const int = (from, to) => from + Math.floor(rnd() * (to - from + 1)); const one = (list) => list[int(0, list.length - 1)]; const chance = (part) => rnd() < part;
const P = (value) => { const n = Number(value || 0); const s = Math.round(Math.abs(n) * 100 + 1e-7); return n < 0 ? -s : s; }; // rupees to paise
const Q = (value) => Math.round(Number(value || 0) * 10000);
const R = (value) => value / 100;

// ---------------------------------------------------------------- made-up firm
const scope = TENANTS.audit; const COMPANIES = ["CA", "CB", "CC"]; const GODOWNS = ["G1", "G2"]; const MEN = Array.from({ length: 6 }, (_, i) => `M${i}`); const AREAS = Array.from({ length: 8 }, (_, i) => `R${i}`);
const PARTIES = Array.from({ length: 40 }, (_, i) => ({ code: `K${i}`, name: `CUSTOMER ${i % 35}`, area: AREAS[i % 8] })); // some share a name
const PRODUCTS = Array.from({ length: 30 }, (_, i) => ({ code: `I${i}`, name: `ITEM ${i}`, company: COMPANIES[i % 3], group: ["SOAP", "FOOD"][i % 2], category: `CAT${i % 4}`, brand: `BR${i % 5}`, pack: [1, 6, 10, 12][i % 4], gst: [0, 5, 12, 18][i % 4], rate: 11.37 + i * 7.91, mrp: 20 + i * 9 }));
const day = (from, to) => new Date(int(Date.parse(from) / 864e5, Date.parse(to) / 864e5) * 864e5).toISOString().slice(0, 10);
const OPENING = 100000;

async function seedAudit() {
  const purchases = "T_Pur_Header";
  for (const { name } of await db.listCollections().toArray()) await db.collection(name).deleteMany(scope);
  const put = (name, rows) => rows.length && db.collection(name).insertMany(rows.map((row) => ({ ...scope, isActive: true, ...row })));
  await db.collection("Mas_Register").insertOne({ ...scope, userName: "user-audit", password: await hashPassword(PASSWORD), firmCode: scope.firmId, firmName: "Synthetic audit", role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0 });
  await put("Mas_Company", COMPANIES.map((companyCode) => ({ companyCode, companyName: `COMPANY ${companyCode}` })));
  await put("Mas_Area", AREAS.map((areaCode) => ({ areaCode, areaName: `ROUTE ${areaCode}` }))); await put("Mas_Salesman", MEN.map((salesmanCode) => ({ salesmanCode, salesmanName: `MAN ${salesmanCode}` })));
  await put("Mas_Godown", GODOWNS.map((godownCode) => ({ godownCode, godownName: `GODOWN ${godownCode}` })));
  await put("Mas_Account", PARTIES.map((party) => ({ accountCode: party.code, accountName: party.name, areaCode: party.area, accountGroup: "SUNDRY DEBTORS" })));
  await put("Mas_Product", PRODUCTS.map((p) => ({ productCode: p.code, productName: p.name, companyId: p.company, group: p.group, category: p.category, brand: p.brand, basicUnit: "PCS", boxPack: p.pack, gst: p.gst })));
  const stock = new Map(); const move = (godown, product, qty) => stock.set(`${godown}|${product}`, (stock.get(`${godown}|${product}`) ?? OPENING) + qty);
  for (const p of PRODUCTS) for (const g of GODOWNS) move(g, p.code, 0);
  const lineOf = (p, igst, returned) => {
    const box = !returned && p.pack > 1 && chance(0.3); const qty = int(1, 30); const free = chance(0.25) ? int(1, 4) : 0; const rate = Number(((box ? p.pack : 1) * p.rate).toFixed(2)); const gross = P(qty * rate);
    const pct = (share, max) => (chance(share) ? Math.round(gross * int(1, max) / 100) : 0); const tpr = pct(0.3, 5); const scheme = pct(0.3, 6); const star = pct(0.2, 2); const cd = pct(0.3, 3);
    const taxable = gross - tpr - scheme - star - cd; const gst = Math.round(taxable * p.gst / 100); const cgst = igst ? 0 : Math.round(gst / 2); const sgst = igst ? 0 : gst - cgst; const base = qty * (box ? p.pack : 1); const freeBase = free * (box ? p.pack : 1);
    const money = { grossAmt: R(gross), tprAmt: R(tpr), schemeAmt: R(scheme), starAmt: R(star), cdAmt: R(cd), taxable: R(taxable), cgst: R(cgst), sgst: R(sgst), igst: R(igst ? gst : 0), amount: R(taxable + gst) };
    return { base, freeBase, net: taxable + gst, item: { qty, free, rate, units: box ? "BOX" : "PCS", boxPack: p.pack, mrp: p.mrp, batchNo: one(["B1", "B2"]), purchaseRate: Number((p.rate * 0.9).toFixed(2)), ...money, salesUnitBasis: { basicUnit: "PCS", rateBasis: box ? "SELECTED" : "BASIC", factor: box ? p.pack : 1, basicQuantity: base, freeBasicQuantity: freeBase, basicRate: p.rate } } };
  };
  const bills = []; const notes = [];
  for (let number = 1; number <= 420; number += 1) {
    const company = one(COMPANIES); const party = one(PARTIES); const igst = chance(0.15); const counter = chance(0.1); const whole = !chance(0.15); const godown = one(GODOWNS); const own = PRODUCTS.filter((p) => p.company === company && p.code !== "I28");
    const lines = Array.from({ length: int(1, 6) }, () => { const p = one(own); const line = lineOf(p, igst); return { ...line, p, item: { ...line.item, productCode: p.code, productName: p.name, ...(chance(0.05) ? { cess1: R(int(1, 500)) } : {}), ...(chance(0.05) ? { lessOther: R(int(1, 900)) } : {}) } }; });
    const display = chance(0.15) ? int(100, 5000) : 0; const coupon = chance(0.1) ? int(100, 2000) : 0; const addLess = chance(0.2) ? int(-3000, 3000) : 0;
    const exact = lines.reduce((sum, line) => sum + line.net, 0) - display - coupon + addLess; const net = whole ? Math.round(exact / 100) * 100 : exact; const cancelled = chance(0.06);
    const sum = (key) => R(lines.reduce((total, { item }) => total + P(item[key]), 0));
    bills.push({ BillSeries: counter ? "CS" : "S", BillNo: number, BillDate: number <= 8 ? ["2026-03-31", "2026-04-01"][number % 2] : number <= 14 ? ["2026-09-30", "2026-10-01"][number % 2] : day("2026-02-01", "2026-12-28"), BillType: one(["Cash", "Credit"]), SalesEntryType: counter ? "COUNTER_SALES" : "BILLING", CompanyCode: company, CompanyName: `COMPANY ${company}`, PartyCode: party.code, PartyName: party.name, AreaCode: party.area, AreaName: `ROUTE ${party.area}`, SalesmanCode: one(MEN), SalesmanName: "", GDCode: godown, Godown: godown,
      GrossAmount: sum("grossAmt"), TaxableValue: sum("taxable"), DisplayAmount: R(display), CouponAmount: R(coupon), AddLessAmount: R(addLess), RoundingAmount: R(net - exact), OriginalNetAmount: R(net), NetAmount: R(net), CreditNoteAmount: 0, items: lines.map((line) => line.item), BillStatus: cancelled ? "CANCELLED" : "ACTIVE", IsBillCancelled: cancelled, isActive: !cancelled });
    const bill = bills.at(-1); bill.SalesmanName = `MAN ${bill.SalesmanCode}`; if (!cancelled) lines.forEach((line) => move(godown, line.p.code, -line.base - line.freeBase));
  }
  // The same kind of difference as INV-10: a saved total 132.30 below its own lines.
  const odd = bills.find((bill) => bill.isActive && bill.BillDate > "2026-05" && bill.SalesEntryType === "BILLING" && bill.OriginalNetAmount > 1000); odd.BillSeries = "ODD"; odd.OriginalNetAmount = odd.NetAmount = R(P(odd.OriginalNetAmount) - 13230);
  await put("T_Sal_Header", bills);
  const saved = await db.collection("T_Sal_Header").find({ ...scope, isActive: true }).toArray();
  for (let number = 1; number <= 90; number += 1) {
    const bill = one(saved); const picks = bill.items.filter(() => chance(0.6)); const cancelled = chance(0.12); const whole = chance(0.85); const date = new Date(Math.min(Date.parse("2026-12-28"), Date.parse(bill.BillDate) + int(0, 60) * 864e5)).toISOString().slice(0, 10);
    const lines = (picks.length ? picks : [bill.items[0]]).map((item) => { const p = PRODUCTS.find((entry) => entry.code === item.productCode); const line = lineOf(p, item.igst > 0, true); const { qty, free, rate, ...rest } = line.item; delete rest.salesUnitBasis; return { ...line, p, item: { ...rest, units: undefined, Unit: "PCS", ProductCode: p.code, ProductName: p.name, Batch: item.batchNo, batchNo: undefined, Qty: qty, Free: free, Rate: rate, MRP: p.mrp, TRN: "GDR", BoxPack: 1, boxPack: 1 } }; });
    const extra = chance(0.1) ? int(100, 9000) : 0; const exact = lines.reduce((sum, line) => sum + line.net, 0) + extra; const net = whole ? Math.round(exact / 100) * 100 : exact;
    notes.push({ CreditNoteSeries: "CN", CreditNoteNo: number, VDate: date, BillSeries: bill.BillSeries, BillNo: bill.BillNo, ...(chance(0.8) ? { salesInvoiceId: bill._id } : {}), PartyCode: bill.PartyCode, PartyName: bill.PartyName, CompanyCode: bill.CompanyCode, CompanyName: bill.CompanyName, SalesmanCode: bill.SalesmanCode, SalesmanName: bill.SalesmanName, GDCode: bill.GDCode, Godown: bill.GDCode, Rounding: R(net - exact), NetAmount: R(net), amount: R(net), items: lines.map((line) => JSON.parse(JSON.stringify(line.item))), Status: cancelled ? "Cancelled" : "Approved", isActive: !cancelled });
    if (cancelled) continue;
    lines.forEach((line) => move(bill.GDCode, line.p.code, line.base + line.freeBase));
    // As in the application, a return lowers the bill's own header.
    await db.collection("T_Sal_Header").updateOne({ _id: bill._id }, { $inc: { NetAmount: -R(net), CreditNoteAmount: R(net), GrossAmount: -R(lines.reduce((sum, line) => sum + P(line.item.grossAmt), 0)), TaxableValue: -R(lines.reduce((sum, line) => sum + P(line.item.taxable), 0)) } });
  }
  await put("T_CreditNote_Header", notes);
  const goods = (count, make) => Array.from({ length: count }, (_, i) => make(one(PRODUCTS), one(GODOWNS), int(1, 200), int(0, 9), day("2026-02-01", "2026-12-28"), i + 1));
  await put(purchases, goods(60, (p, g, qty, free, date, n) => { move(g, p.code, qty + free); return { invoiceDate: date, invoiceNo: `PB${n}`, vouSer: "PB", vouNo: n, companyCode: p.company, companyName: `COMPANY ${p.company}`, gdCode: g, items: [{ productCode: p.code, productName: p.name, qty, free, unit: "PCS" }] }; }));
  await put("T_DebitNote_Header", goods(25, (p, g, qty, free, date, n) => { move(g, p.code, -qty - free); return { VDate: date, DebitNoteNo: n, CompanyCode: p.company, GDCode: g, Status: "Approved", items: [{ ProductCode: p.code, Qty: qty, Free: free, TRN: "GDR", Unit: "PCS" }] }; }));
  await put("T_Stock_Adjustment", goods(80, (p, g, qty, _, date, n) => { const type = ["IN", "OUT", "DAMAGE_IN", "DAMAGE_OUT"][n % 4]; if (type !== "DAMAGE_OUT") move(g, p.code, type === "IN" ? qty : -qty); /* Damage Out leaves the damaged stock. */ return { RequestId: `R${n}`, VoucherRequestId: `VR${n}`, VoucherDate: date, VoucherNo: `V${n}`, AdjustmentType: type, CompanyCode: p.company, GDCode: g, ProdCode: p.code, ProductName: p.name, Unit: "PCS", Qty: qty, TotalQty: qty, Status: "COMPLETED" }; }));
  await put("T_Stock_Adjustment", [{ RequestId: "RX", VoucherRequestId: "VRX", VoucherDate: "2026-06-06", VoucherNo: "VX", AdjustmentType: "IN", CompanyCode: "CA", GDCode: "G1", ProdCode: "I0", Qty: 999, TotalQty: 999, Status: "CANCELLED" }]);
  await put("Mas_Stock", [...stock].map(([key, Qty]) => { const [GDCode, ProdCode] = key.split("|"); const p = PRODUCTS.find((entry) => entry.code === ProdCode); return { GDCode, ProdCode, Batch: "B1", MRP: p.mrp, SRate: p.rate, PRate: p.rate * 0.9, Qty, BoxPack: p.pack, IsLocked: "N" }; }));
  return { purchases, odd: `ODD-${odd.BillNo}` };
}
const { purchases, odd } = await seedAudit();
if (process.argv[4] === "seed-only") process.exit(0);

// ---------------------------------------------------------------- expected figures, straight from the documents
const first = (source, ...names) => { for (const name of names) if (source?.[name] !== undefined && source[name] !== null && source[name] !== "") return source[name]; return undefined; };
const LINE = { gross: ["grossAmt"], tpr: ["tprAmt"], scheme: ["schemeAmt"], star: ["starAmt"], cd: ["cdAmt"], taxable: ["taxable"], cgst: ["cgst"], sgst: ["sgst"], igst: ["igst"], lineNet: ["amount"], cess1: ["cess1"], lessOther: ["lessOther"] };
const HEAD = { gross: "GrossAmount", tpr: "TPRAmount", scheme: "SchemeAmount", star: "StarDiscountAmount", cd: "CashDiscountAmount", taxable: "TaxableValue", cgst: "CGSTAmount", sgst: "SGSTAmount", igst: "IGSTAmount" };
const LINE_KEYS = [...Object.keys(LINE), "gst"]; const DOC_KEYS = ["display", "coupon", "addLess", "roundOff", "net"];

async function read(who) {
  const [bills, notes, products] = await Promise.all([db.collection("T_Sal_Header").find(who).toArray(), db.collection("T_CreditNote_Header").find(who).toArray(), db.collection("Mas_Product").find(who).toArray()]);
  const byId = new Map(bills.map((bill) => [String(bill._id), bill])); const byNo = new Map(bills.map((bill) => [`${bill.BillSeries}|${bill.BillNo}`, bill]));
  const lineOf = (item) => {
    const basis = item.salesUnitBasis; const qty = Number(first(item, "qty", "Qty") || 0); const free = Number(first(item, "free", "Free") || 0); const unit = first(item, "units", "unit", "Unit") || ""; const rate = Number(first(item, "rate", "Rate") || 0); const factor = unit === "BOX" ? Number(item.boxPack) : 1;
    const money = Object.fromEntries(Object.entries(LINE).map(([key, names]) => [key, P(first(item, ...names))])); money.gst = money.cgst + money.sgst + money.igst;
    const productCode = first(item, "productCode", "ProductCode") || String(item.product || "").split(" - ")[0]; const baseQty = basis ? basis.basicQuantity : qty * factor; const baseFree = basis ? basis.freeBasicQuantity : free; const baseRate = rate / factor; const mrp = Number(first(item, "mrp", "MRP") || 0);
    return { ...money, productCode, unit, batch: first(item, "batchNo", "Batch") || ".", rate, mrp, qty: Q(qty), free: Q(free), baseQty: Q(baseQty), baseFree: Q(baseFree), baseRate, freeAt: { MRP: P(baseFree * mrp), SRate: P(baseFree * baseRate), PRate: P(baseFree * Number(first(item, "purchaseRate", "PRate") || item.selectedBatch?.PRate || 0)) } };
  };
  const make = (kind, doc, bill) => {
    const sale = kind === "SALE"; const from = (name) => first(doc, name) ?? first(bill, name) ?? ""; const lines = (doc.items || []).map(lineOf);
    const amounts = sale ? { display: P(doc.DisplayAmount), coupon: P(doc.CouponAmount), addLess: P(doc.AddLessAmount), roundOff: P(doc.RoundingAmount), net: P(doc.OriginalNetAmount) } : { display: 0, coupon: 0, roundOff: P(doc.Rounding), net: P(doc.NetAmount) };
    if (!lines.length) { const money = Object.fromEntries(Object.entries(HEAD).map(([key, name]) => [key, P(doc[name])])); money.gst = money.cgst + money.sgst + money.igst; const qty = Q(doc.TotalQty); lines.push({ ...money, lineNet: amounts.net - amounts.roundOff - amounts.addLess + amounts.display + amounts.coupon, cess1: 0, lessOther: 0, productCode: "", unit: "", batch: "", rate: 0, mrp: 0, qty, free: 0, baseQty: qty, baseFree: 0, baseRate: 0, freeAt: { MRP: 0, SRate: 0, PRate: 0 } }); }
    // A note worth more than its goods carries the rest as Add/Less.
    if (!sale) amounts.addLess = amounts.net - amounts.roundOff - lines.reduce((sum, line) => sum + line.lineNet, 0);
    return { kind, sign: sale ? 1 : -1, id: String(doc._id), date: String(sale ? doc.BillDate : doc.VDate).slice(0, 10), document: `${sale ? doc.BillSeries : doc.CreditNoteSeries}-${sale ? doc.BillNo : doc.CreditNoteNo}`, series: sale ? doc.BillSeries : doc.CreditNoteSeries, type: sale ? doc.BillType : "Credit Note", company: from("CompanyCode"), party: from("PartyCode"), partyName: from("PartyName"), area: from("AreaCode"), man: from("SalesmanCode"), manName: from("SalesmanName"), entry: (sale ? doc : bill)?.SalesEntryType, amounts, lines };
  };
  return { products, docs: [...bills.filter((bill) => bill.isActive && !bill.IsBillCancelled && bill.BillStatus !== "CANCELLED").map((bill) => make("SALE", bill)), ...notes.filter((note) => note.isActive && note.Status !== "Cancelled").map((note) => make("CRN", note, byId.get(String(note.salesInvoiceId)) || byNo.get(`${note.BillSeries}|${note.BillNo}`)))] };
}

const FLAT = ["product-wise"]; const PRODUCTISH = ["product-wise", "all-product", "top-products", "return-analysis"];
/** { rows: Map(key → amounts), totals, unexplained } for one report and its filters. */
function expect(source, slug, f) {
  const has = (list, value) => !list?.length || list.includes(value); const returns = slug.startsWith("return-"); const productOf = (code, company) => { const found = source.products.filter((p) => p.productCode === code); return found.length === 1 ? found[0] : found.find((p) => p.companyId === company); };
  const docs = source.docs.filter((d) => (returns ? d.kind === "CRN" : d.kind === "SALE" || f.withCreditNote === "yes") && d.date >= f.fromDate && d.date <= f.toDate && (!f.companyCode || d.company === f.companyCode) && has(f.areaCodes, d.area) && has(f.salesmanCodes, d.man) && has(f.partyCodes, d.party) && (slug !== "counter-sales" || d.entry === "COUNTER_SALES"));
  const party = slug === "party-wise" || slug === "all-party"; const details = (party && f.reportLevel !== "salesSummary") || slug === "product-wise" || (slug === "all-product" && f.reportLevel === "details"); const byLine = details || PRODUCTISH.includes(slug) || (party && f.productWise === "yes");
  const split = f.billWiseSalesman === "yes"; const rows = new Map(); const sold = new Set();
  const row = (key) => { const id = key.join("|"); if (!rows.has(id)) rows.set(id, { invoices: new Set(), creditNote: 0, freeValue: 0, qty: 0, free: 0, baseQty: 0, baseFree: 0, lines: 0, ...Object.fromEntries([...LINE_KEYS, ...DOC_KEYS].map((name) => [name, 0])) }); return rows.get(id); };
  const add = (to, line, sign) => { for (const key of LINE_KEYS) to[key] += sign * line[key]; for (const key of ["qty", "free", "baseQty", "baseFree"]) to[key] += sign * line[key]; to.freeValue += sign * (line.freeAt[f.freeValueOn] || 0); to.lines += 1; };
  for (const d of docs) {
    const sign = returns ? 1 : d.sign;
    if (byLine) for (const line of d.lines) {
      if (f.productCodes?.length && !f.productCodes.includes(line.productCode)) continue;
      if (slug === "all-product" && ![["productGroup", "group"], ["category", "category"], ["brand", "brand"]].every(([name, field]) => !f[name] || productOf(line.productCode, d.company)?.[field] === f[name])) continue;
      if (d.kind === "SALE") sold.add(line.productCode);
      const key = details ? [d.document, line.productCode, line.batch, line.unit, line.rate] : party ? [d.party, line.productCode, ...(slug === "all-party" ? [line.batch, line.unit, line.rate] : []), split ? d.man : ""] : slug === "return-analysis" ? [line.productCode, d.party] : slug === "top-products" ? [line.productCode] : [line.productCode, ...(f.reportLevel === "units" ? [line.unit, line.batch, line.mrp, line.rate] : []), split ? d.man : ""];
      const to = row(key); add(to, line, sign); to.net += sign * line.lineNet; if (d.kind === "SALE" || returns) to.invoices.add(d.id); else to.creditNote += line.lineNet;
    } else {
      const key = { "sales-register": [d.document], "return-register": [d.document], "sales-summary": [d.date, d.company, d.series, d.type], "daily-sales": [d.date], "counter-sales": [d.date], "monthly-sales": [d.date.slice(0, 7)], "salesman-sales": [d.man], "area-sales": [d.area], "company-sales": [d.company] }[slug] || [d.party, split ? d.man : ""];
      const to = row(key); d.lines.forEach((line) => add(to, line, sign)); for (const name of DOC_KEYS) to[name] += sign * d.amounts[name]; if (d.kind === "SALE" || returns) to.invoices.add(d.id); else to.creditNote += d.amounts.net;
    }
  }
  if (f.showZeroSales === "yes") for (const p of source.products) if (!sold.has(p.productCode) && (!f.companyCode || p.companyId === f.companyCode) && (!f.productCodes?.length || f.productCodes.includes(p.productCode)) && (!f.productGroup || p.group === f.productGroup) && (!f.category || p.category === f.category) && (!f.brand || p.brand === f.brand)) row(["zero", p.productCode]);
  for (const to of rows.values()) { to.invoices = to.invoices.size; to.totalQty = to.baseQty + to.baseFree; if (byLine) to.lineLevel = true; }
  const off = docs.map((d) => [d, d.amounts.net - (d.lines.reduce((sum, line) => sum + line.lineNet, 0) - d.amounts.display - d.amounts.coupon + d.amounts.addLess + d.amounts.roundOff)]).filter(([, amount]) => amount);
  return { rows, details, byLine, party, docs, unexplained: off.reduce((sum, [d, amount]) => sum + (returns ? 1 : d.sign) * amount, 0), unexplainedDocuments: off.map(([d]) => d.document).sort(), net: docs.reduce((sum, d) => sum + (returns ? 1 : d.sign) * d.amounts.net, 0) };
}
const keyOfRow = (slug, f, r, codes) => {
  const split = f.billWiseSalesman === "yes"; const man = split ? codes.man.get(r.salesmanName) ?? r.salesmanName : "";
  // The grouped layouts have no Trn column; there an unsold product is a row without invoice, return or quantity.
  if (r.kind === "NO SALE" || (slug === "all-product" && f.showZeroSales === "yes" && !r.invoices && !r.creditNote && !r.baseQty && !r.baseFree)) return ["zero", r.productCode];
  if (slug === "party-wise" || slug === "all-party") { if (f.reportLevel !== "salesSummary") return [r.document, r.productCode, r.batch, r.unit, r.rate]; return f.productWise === "yes" ? [r.partyCode, r.productCode, ...(slug === "all-party" ? [r.batch, r.unit, r.rate] : []), man] : [r.partyCode, man]; }
  if (slug === "product-wise" || (slug === "all-product" && f.reportLevel === "details")) return [r.document, r.productCode, r.batch, r.unit, r.rate];
  if (slug === "all-product") return [r.productCode, ...(f.reportLevel === "units" ? [r.unit, r.batch, r.mrp, r.rate] : []), man];
  return { "top-products": [r.productCode], "return-analysis": [r.productCode, r.partyCode], "sales-register": [r.document], "return-register": [r.document], "sales-summary": [r.date, codes.company.get(r.companyName), r.series, r.type], "daily-sales": [r.date], "counter-sales": [r.date], "monthly-sales": [r.month], "salesman-sales": [r.salesmanCode], "area-sales": [r.areaCode], "company-sales": [r.companyCode] }[slug];
};

// ---------------------------------------------------------------- comparison
const evidence = { checks: 0, amountsCompared: 0, failures: [], perReport: {}, notCovered: {}, totals: {}, largestDifferencePaise: 0 };
const stat = (slug) => (evidence.perReport[slug] ||= { scenarios: 0, checks: 0, failed: 0, rows: 0, amounts: 0, filters: 0 });
const check = (slug, name, actual, expected) => { evidence.checks += 1; stat(slug).checks += 1; try { assert.deepEqual(actual, expected); } catch (error) { stat(slug).failed += 1; evidence.failures.push(`${slug} ${name}: ${error.message.slice(0, 420)}`); } };
const QTY = new Set(["qty", "free", "baseQty", "baseFree", "totalQty"]); const scale = (key, value) => (key === "invoices" ? value ?? 0 : QTY.has(key) ? Q(value) : P(value));
const TEXTUAL = new Set(["sr", "mrp", "rate", "baseRate", "change", "changePercent", "weight"]);
const calls = { main: await login("main"), audit: await login("audit"), huge: await login("huge") };

async function compare(user, source, codes, report, filters, label, { rowsToo = true, purpose = "scenario" } = {}) {
  const { slug } = report; const f = { ...defaultSalesFilters(report, "2026-12-25"), ...filters }; const { status, json } = await calls[user]("POST", `/reports/sales/${slug}/search`, { filters: f, pageSize: rowsToo ? "all" : 50 });
  const s = stat(slug); s.scenarios += 1; if (purpose === "filter") s.filters += 1; const name = `${user} ${label}`; check(slug, `${name} status`, status, 200); if (status !== 200) return null;
  const want = expect(source, slug, f); const numeric = json.columns.filter((c) => ["money", "qty", "int"].includes(c.type) && !TEXTUAL.has(c.key)).map((c) => c.key); const known = numeric.filter((key) => want.rows.size === 0 || key in [...want.rows.values()][0]); const missing = numeric.filter((key) => !known.includes(key) && json.totals[key]); if (missing.length) evidence.notCovered[slug] = missing;
  const total = {}; for (const key of known) total[key] = [...want.rows.values()].reduce((sum, r) => sum + (r[key] || 0), 0);
  const totalled = known.filter((key) => key in json.totals); const got = Object.fromEntries(totalled.map((key) => [key, scale(key, json.totals[key])]));
  for (const key of totalled) if (!QTY.has(key) && key !== "invoices") evidence.largestDifferencePaise = Math.max(evidence.largestDifferencePaise, Math.abs(got[key] - total[key]));
  check(slug, `${name} grand total`, got, Object.fromEntries(totalled.map((key) => [key, total[key]]))); s.amounts += totalled.length; evidence.amountsCompared += totalled.length;
  check(slug, `${name} saved bills that differ from their lines`, [P(json.bridge.unexplained), json.bridge.unexplainedCount], [want.unexplained, want.unexplainedDocuments.length]);
  check(slug, `${name} invoice total incl. Round Off once`, P(json.bridge.net), want.net);
  if (rowsToo) {
    const rows = json.rows.map((values) => Object.fromEntries(json.keys.map((key, i) => [key, values[i]]))); const seen = new Map();
    for (const r of rows) { const id = keyOfRow(slug, f, r, codes).join("|"); const at = seen.get(id) || Object.fromEntries(known.map((key) => [key, 0])); for (const key of known) at[key] += scale(key, r[key]); seen.set(id, at); }
    const sorted = (map) => [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    check(slug, `${name} rows`, sorted(seen), sorted(new Map([...want.rows].map(([id, r]) => [id, Object.fromEntries(known.map((key) => [key, key === "invoices" && want.details ? Number(r[key]) * 1 : r[key] || 0]))])))); s.rows += rows.length; s.amounts += rows.length * known.length; evidence.amountsCompared += rows.length * known.length;
    if (want.details) check(slug, `${name} number of lines`, json.count, [...want.rows].reduce((sum, [id, r]) => sum + (id.startsWith("zero|") ? 1 : r.lines), 0));
    if (json.groupKey) { const byParty = {}; for (const d of want.docs) for (const line of d.lines) { const to = (byParty[d.party] ||= { count: 0, net: 0, taxable: 0, gst: 0, baseQty: 0, baseFree: 0 }); to.count += 1; to.net += d.sign * line.lineNet; for (const key of ["taxable", "gst", "baseQty", "baseFree"]) to[key] += d.sign * line[key]; } check(slug, `${name} customer subtotals`, Object.fromEntries(json.groups.map((g) => [g.key, { count: g.count, ...Object.fromEntries(["net", "taxable", "gst", "baseQty", "baseFree"].map((key) => [key, scale(key, g.totals[key])])) }]).sort()), Object.fromEntries(Object.entries(byParty).sort())); }
    if (slug === "monthly-sales") rows.forEach((r, i) => check(slug, `${name} change ${r.month}`, r.change === null ? null : P(r.change), i ? P(r.net) - P(rows[i - 1].net) : null));
    const falling = { netDesc: "net", grossDesc: "gross", qtyDesc: "baseQty", rateDesc: "rate" }[f.orderBy]; if (falling && !json.groupKey) { const list = rows.map((r) => r[falling] || 0); check(slug, `${name} order ${f.orderBy}`, list, list.toSorted((a, b) => b - a)); }
    if (slug === "top-products") { const list = rows.map((r) => r.totalQty); check(slug, `${name} order`, list, list.toSorted((a, b) => b - a)); }
  }
  return { totals: json.totals, count: json.count, expected: Object.fromEntries(totalled.map((key) => [key, QTY.has(key) ? total[key] / 10000 : key === "invoices" ? total[key] : R(total[key])])), bridge: json.bridge };
}

const [main, audit] = await Promise.all([read(TENANTS.main), read(scope)]);
// Self-test: one saved line moves by one paisa after the expected figures were read.
if (process.env.DRIFT) await db.collection("T_Sal_Header").updateOne({ ...scope, isActive: true, BillDate: "2026-04-01" }, { $inc: { "items.0.taxable": 0.01 } });
const codesOf = async (who) => ({ man: new Map((await db.collection("T_Sal_Header").find(who, { projection: { SalesmanCode: 1, SalesmanName: 1 } }).toArray()).map((b) => [b.SalesmanName, b.SalesmanCode])), company: new Map((await db.collection("T_Sal_Header").find(who, { projection: { CompanyCode: 1, CompanyName: 1 } }).toArray()).map((b) => [b.CompanyName, b.CompanyCode])) });
const [mainCodes, auditCodes] = [await codesOf(TENANTS.main), await codesOf(scope)];
const reports = SALES_REPORTS.filter((report) => !report.stock);

// 1. The firm used for the screen and the files, exactly as the export check asks for it.
for (const report of reports) for (const level of ["party-wise", "all-party"].includes(report.slug) ? ["", "salesDetails"] : [""]) {
  const answer = await compare("main", main, mainCodes, report, { ...(level ? { reportLevel: level } : {}), ...(report.filters.includes("withCreditNote") ? { withCreditNote: "yes" } : {}) }, `export criteria ${level}`);
  evidence.totals[`${report.slug}${level ? "-details" : ""}`] = answer;
}
// 2. Fixed cases on the varied firm: every level and option, credit note yes and no, financial years and boundary days.
const YEARS = [{ fromDate: "2025-04-01", toDate: "2026-03-31" }, { fromDate: "2026-04-01", toDate: "2027-03-31" }, { fromDate: "2026-03-31", toDate: "2026-03-31" }, { fromDate: "2026-04-01", toDate: "2026-04-01" }, { fromDate: "2026-09-30", toDate: "2026-10-01" }];
const work = [];
for (const report of reports) {
  const levels = report.options.reportLevel?.map((o) => o.value) || [undefined]; const credit = report.filters.includes("withCreditNote") ? ["no", "yes"] : [undefined];
  for (const reportLevel of levels) for (const productWise of report.options.productWise ? ["no", "yes"] : [undefined]) for (const billWiseSalesman of report.options.billWiseSalesman ? ["no", "yes"] : [undefined]) for (const withCreditNote of credit) work.push([report, clean({ reportLevel, productWise, billWiseSalesman, withCreditNote, ...(reportLevel === "selectedParty" ? { partyCodes: PARTIES.slice(0, 9).map((p) => p.code) } : {}) }), "option"]);
  for (const period of YEARS) for (const withCreditNote of credit) work.push([report, clean({ ...period, withCreditNote }), "period"]);
  // 3. Forty random mixtures of every filter the report has.
  for (let i = 0; i < 40; i += 1) {
    const some = (list, max) => (chance(0.5) ? [...new Set(Array.from({ length: int(1, max) }, () => one(list)))] : []); const [a, b] = [day("2026-02-01", "2026-12-28"), day("2026-02-01", "2026-12-28")].sort(); const f = chance(0.7) ? { fromDate: a, toDate: b } : { fromDate: "2026-04-01", toDate: "2026-12-28" };
    const pool = { companyCode: () => (chance(0.5) ? one(COMPANIES) : ""), areaCodes: () => some(AREAS, 5), salesmanCodes: () => some(MEN, 4), partyCodes: () => some(PARTIES.map((p) => p.code), 25), productCodes: () => some(PRODUCTS.map((p) => p.code), 14), productGroup: () => (chance(0.3) ? one(["SOAP", "FOOD"]) : ""), category: () => (chance(0.3) ? `CAT${int(0, 3)}` : ""), brand: () => (chance(0.3) ? `BR${int(0, 4)}` : "") };
    for (const name of report.filters) if (pool[name]) f[name] = pool[name](); else if (report.options[name]) f[name] = one(report.options[name]).value;
    if (f.reportLevel === "selectedParty" && !f.partyCodes.length) f.partyCodes = ["K1", "K2", "K3"];
    work.push([report, f, "mix"]);
  }
}
function clean(value) { return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)); }
let next = 0; await Promise.all(Array.from({ length: 6 }, async () => { while (next < work.length) { const [report, f, kind] = work[next++]; await compare("audit", audit, auditCodes, report, f, `${kind} ${JSON.stringify(f)}`, { purpose: "filter" }); } }));
const flagged = await compare("audit", audit, auditCodes, reports.find((r) => r.slug === "sales-register"), { withCreditNote: "no" }, "warning"); check("sales-register", "the 132.30 difference is reported by name, not hidden", [flagged.bridge.unexplained, flagged.bridge.unexplainedDocuments], [-132.3, [odd]]); evidence.warning = flagged.bridge;

// 4. Stock And Sales against a ledger rebuilt from every document that moves stock.
{
  const events = []; const products = new Map(PRODUCTS.map((p) => [p.code, p]));
  for (const bill of await db.collection("T_Sal_Header").find({ ...scope, isActive: true }).toArray()) for (const item of bill.items) events.push([bill.BillDate, bill.GDCode, item.productCode, "sale", item.salesUnitBasis.basicQuantity, item.salesUnitBasis.freeBasicQuantity, P(item.amount)]);
  for (const note of await db.collection("T_CreditNote_Header").find({ ...scope, isActive: true }).toArray()) for (const item of note.items) events.push([note.VDate, note.GDCode, item.ProductCode, "CreditNote", item.Qty + item.Free]);
  for (const bill of await db.collection(purchases).find(scope).toArray()) for (const item of bill.items) events.push([bill.invoiceDate, bill.gdCode, item.productCode, "Purchase", item.qty + item.free]);
  for (const note of await db.collection("T_DebitNote_Header").find(scope).toArray()) for (const item of note.items) events.push([note.VDate, note.GDCode, item.ProductCode, "DebitNote", item.Qty + item.Free]);
  for (const row of await db.collection("T_Stock_Adjustment").find({ ...scope, Status: "COMPLETED" }).toArray()) events.push([row.VoucherDate, row.GDCode, row.ProdCode, { IN: "Increase", OUT: "Decrease", DAMAGE_IN: "Damage", DAMAGE_OUT: "DamageOut" }[row.AdjustmentType], row.TotalQty]);
  const effect = { sale: -1, CreditNote: 1, Purchase: 1, DebitNote: -1, Increase: 1, Decrease: -1, Damage: -1, DamageOut: 0 }; const FIELDS = ["Opening", "Purchase", "CreditNote", "Increase", "DamageOut", "Sales", "FreeQty", "DebitNote", "Decrease", "Damage", "Closing", "SalesAmount"];
  for (const [fromDate, toDate] of [["2026-04-01", "2026-12-28"], ["2026-04-01", "2027-03-31"], ["2025-04-01", "2026-03-31"], ["2026-09-30", "2026-10-01"], ["2026-07-15", "2026-07-15"], ["2026-06-10", "2026-11-20"]]) for (const reportLevel of ["unit", "product", "company"]) for (const reportWith of ["summary", "details"]) for (const companyCode of ["", "CB"]) for (const godownCode of ["", "G2"]) {
    const rows = {}; const at = (g, p) => (rows[[products.get(p).company, reportLevel === "company" ? "" : p, reportWith === "details" ? g : ""].join("|")] ||= Object.fromEntries(FIELDS.map((key) => [key, 0])));
    const wanted = (g, p) => (!companyCode || products.get(p).company === companyCode) && (!godownCode || g === godownCode);
    for (const g of GODOWNS) for (const p of products.keys()) if (wanted(g, p)) { const row = at(g, p); row.Opening += OPENING; row.Closing += OPENING; }
    for (const [date, g, p, kind, qty, free = 0, amount = 0] of events) { if (!wanted(g, p) || date > toDate) continue; const row = at(g, p); const moved = effect[kind] * (qty + free); row.Closing += moved; if (date < fromDate) row.Opening += moved; else if (kind === "sale") { row.Sales += qty; row.FreeQty += free; row.SalesAmount += amount; } else row[kind] += qty; }
    const { status, json } = await calls.audit("GET", `/reports/stock-and-sales?${new URLSearchParams({ ...scope, fromDate, toDate: `${toDate}T23:59:59.999Z`, reportLevel, reportWith, companyCode, godownCode, filter: "all", orderBy: "productName", stockWithFreeQty: "no" })}`); const label = `${fromDate}..${toDate} ${reportLevel} ${reportWith} ${companyCode} ${godownCode}`; check("stock-and-sales", `${label} status`, status, 200);
    const got = Object.fromEntries(json.data.map((r) => [[r.CompanyCode, r.ProductCode, r.GodownCode].join("|"), Object.fromEntries(FIELDS.map((key) => [key, key === "SalesAmount" ? P(r[key]) : r[key]]))])); check("stock-and-sales", `${label} rows`, Object.fromEntries(Object.entries(got).sort()), Object.fromEntries(Object.entries(rows).sort())); check("stock-and-sales", `${label} no doubled row`, json.data.length, Object.keys(rows).length);
    const s = stat("stock-and-sales"); s.scenarios += 1; s.filters += 1; s.rows += json.data.length; s.amounts += json.data.length * FIELDS.length; evidence.amountsCompared += json.data.length * FIELDS.length;
  }
  // The same for the firm used for the files: only sales and returns move its stock.
  const soldMain = main.docs.filter((d) => d.kind === "SALE" && d.date >= "2026-04-01" && d.date <= "2026-12-25"); const { json } = await calls.main("GET", `/reports/stock-and-sales?${new URLSearchParams({ ...TENANTS.main, fromDate: "2026-04-01", toDate: "2026-12-25T23:59:59.999Z", reportLevel: "unit", reportWith: "summary", filter: "all" })}`);
  const sum = (key) => json.data.reduce((total, r) => total + (key === "SalesAmount" ? P(r[key]) : r[key]), 0); const balance = (await db.collection("Mas_Stock").find(TENANTS.main).toArray()).reduce((total, r) => total + r.Qty, 0); const lines = soldMain.flatMap((d) => d.lines.filter((line) => line.productCode));
  const expected = { Closing: balance, Sales: lines.reduce((t, l) => t + l.baseQty, 0) / 10000, FreeQty: lines.reduce((t, l) => t + l.baseFree, 0) / 10000, SalesAmount: lines.reduce((t, l) => t + l.lineNet, 0) }; const actual = Object.fromEntries(Object.keys(expected).map((key) => [key, sum(key)])); check("stock-and-sales", "main firm totals", actual, expected);
  evidence.totals["stock-and-sales"] = { expected: { ...expected, SalesAmount: R(expected.SalesAmount) }, totals: { ...actual, SalesAmount: R(actual.SalesAmount) }, count: json.data.length };
}
// 5. Totals with 100,000 lines.
if (process.argv[4] !== "quick") { const huge = await read(TENANTS.huge); for (const report of reports) await compare("huge", huge, null, report, { toDate: "2026-12-28", ...(report.slug === "all-product" ? { reportLevel: "amount" } : {}) }, "100,000 lines", { rowsToo: false }); }

evidence.seconds = Math.round((Date.now() - started) / 1000);
for (const [slug, s] of Object.entries(evidence.perReport)) console.log(slug.padEnd(16), JSON.stringify(s)); console.log(`${evidence.checks} checks, ${evidence.failures.length} failed, ${evidence.amountsCompared} amounts, largest difference ${evidence.largestDifferencePaise} paise, ${evidence.seconds}s`, JSON.stringify(evidence.notCovered)); evidence.failures.slice(0, 8).forEach((line) => console.log(" -", line));
if (!process.env.DRIFT) writeFileSync(process.argv[3], `${JSON.stringify(evidence, null, 1)}\n`);
process.exit(evidence.failures.length ? 1 : 0);
