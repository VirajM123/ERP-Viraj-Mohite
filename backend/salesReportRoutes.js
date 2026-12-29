// Sales Reports: lookups and paged results for every report in the category.
// Everything is read-only and limited to the signed-in user's firm; no tenant
// value from the browser is used.
import crypto from "node:crypto";
import express from "express";
import mongoose from "mongoose";
import { buildSalesReport, readBill, readCreditNote } from "./salesReportEngine.js";
import { LIST_FILTERS, readSalesFilters, salesReportBySlug } from "../shared/salesReportDefinitions.js";
import { viewTable } from "../shared/salesReportTable.js";

const code = (value) => String(value ?? "").trim();
const refuse = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const collection = (name) => mongoose.connection.collection(name);
const ACTIVE_BILL = { isActive: { $ne: false }, IsBillCancelled: { $ne: true }, BillStatus: { $not: /^cancelled$/i } };
const ACTIVE_NOTE = { isActive: { $ne: false }, Status: { $not: /^cancelled$/i } };
// Large fields that no report reads.
const LEAN = { projection: { historicalSnapshot: 0, creditControl: 0, QRCode: 0, SignedQRCode: 0, SignedInvoice: 0 } };
const nextDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
// "Before the next day" also keeps older documents that saved a time with the date.
const within = ({ fromDate, toDate }) => ({ $gte: fromDate, $lt: nextDay(toDate) });

async function loadProducts(scope) {
  const [products, companies] = await Promise.all([
    collection("Mas_Product").find(scope, { projection: { productCode: 1, productName: 1, companyId: 1, companyCode: 1, companyName: 1, group: 1, category: 1, brand: 1, basicUnit: 1, boxPack: 1, isActive: 1 } }).toArray(),
    collection("Mas_Company").find(scope, { projection: { companyCode: 1, companyName: 1 } }).toArray(),
  ]);
  // A product stores its company as a master id, a code or a name.
  const companyByAny = new Map();
  for (const company of companies) for (const key of [company.companyName, company._id, company.companyCode]) if (code(key)) companyByAny.set(code(key).toLowerCase(), company);
  const byCode = new Map();
  for (const product of products) {
    const company = [product.companyCode, product.companyId, product.companyName].map((value) => companyByAny.get(code(value).toLowerCase())).find(Boolean);
    Object.assign(product, { productCode: code(product.productCode), companyCode: code(company?.companyCode ?? product.companyCode ?? product.companyId), companyName: code(company?.companyName ?? product.companyName) });
    if (!product.productCode) continue;
    if (!byCode.has(product.productCode)) byCode.set(product.productCode, []);
    byCode.get(product.productCode).push(product);
  }
  return {
    all: products,
    find: (productCode, companyCode) => { const found = byCode.get(productCode) || []; return found.find((product) => product.companyCode === companyCode) || (found.length === 1 ? found[0] : undefined); },
  };
}

async function loadDocuments(scope, report, filters) {
  const documents = [];
  const lists = { partyCodes: "PartyCode", areaCodes: "AreaCode", salesmanCodes: "SalesmanCode" };
  const withWeight = ["all-party", "all-product", "product-wise"].includes(report.slug);
  const returnsOnly = report.slug.startsWith("return-");
  const counter = report.slug === "counter-sales";
  if (!returnsOnly) {
    const query = { ...scope, ...ACTIVE_BILL, BillDate: within(filters) };
    if (filters.companyCode) query.CompanyCode = filters.companyCode;
    if (counter) query.SalesEntryType = "COUNTER_SALES";
    for (const [name, field] of Object.entries(lists)) if (filters[name]?.length) query[field] = { $in: filters[name] };
    // Read as a stream, so raw bills are not all held in memory together.
    for await (const bill of collection("T_Sal_Header").find(query, LEAN).sort({ BillDate: 1, BillSeries: 1, BillNo: 1, _id: 1 }).allowDiskUse(true).batchSize(1000)) documents.push(readBill(bill, withWeight));
  }
  if (returnsOnly || filters.withCreditNote === "yes") {
    const notes = await collection("T_CreditNote_Header").find({ ...scope, ...ACTIVE_NOTE, VDate: within(filters) }).sort({ VDate: 1, CreditNoteSeries: 1, CreditNoteNo: 1, _id: 1 }).toArray();
    // The note's own bill supplies its area, salesman and entry type.
    const ids = notes.map((note) => note.salesInvoiceId).filter(Boolean);
    const numbers = [...new Set(notes.filter((note) => !note.salesInvoiceId).map((note) => Number(note.BillNo)).filter((number) => number > 0))];
    const bills = ids.length || numbers.length
      ? await collection("T_Sal_Header").find({ ...scope, $or: [{ _id: { $in: ids } }, { BillNo: { $in: numbers } }] }, { projection: { BillSeries: 1, BillNo: 1, CompanyCode: 1, CompanyName: 1, PartyCode: 1, PartyName: 1, AreaCode: 1, AreaName: 1, SalesmanCode: 1, SalesmanName: 1, SalesEntryType: 1 } }).toArray()
      : [];
    const byId = new Map(bills.map((bill) => [String(bill._id), bill]));
    const byNumber = new Map(bills.map((bill) => [`${code(bill.BillSeries)}|${bill.BillNo}`, bill]));
    for (const note of notes) {
      const bill = byId.get(String(note.salesInvoiceId)) || byNumber.get(`${code(note.BillSeries)}|${note.BillNo}`);
      if (counter && bill?.SalesEntryType !== "COUNTER_SALES") continue;
      const document = readCreditNote(note, bill, withWeight);
      if (filters.companyCode && document.companyCode !== filters.companyCode) continue;
      if (filters.partyCodes?.length && !filters.partyCodes.includes(document.partyCode)) continue;
      if (filters.areaCodes?.length && !filters.areaCodes.includes(document.areaCode)) continue;
      if (filters.salesmanCodes?.length && !filters.salesmanCodes.includes(document.salesmanCode)) continue;
      documents.push(document);
    }
  }
  return documents;
}

async function generate(scope, report, filters) {
  if (filters.companyCode) {
    const known = await collection("Mas_Company").findOne({ ...scope, companyCode: filters.companyCode }, { projection: { _id: 1 } })
      || await collection("T_Sal_Header").findOne({ ...scope, CompanyCode: filters.companyCode }, { projection: { _id: 1 } });
    if (!known) throw refuse("The selected company is not available in this firm.");
  }
  const [documents, products] = await Promise.all([loadDocuments(scope, report, filters), loadProducts(scope)]);
  return {
    ...buildSalesReport(report.slug, filters, documents, {
      find: products.find,
      forZeroSales: () => products.all.filter((product) => product.isActive !== false && product.productCode && (!filters.companyCode || product.companyCode === filters.companyCode)),
    }),
    generatedAt: new Date().toISOString(),
  };
}

// Results are kept briefly so that paging, sorting and searching do not read the
// bills again. The key holds the firm, so one firm can never receive another's.
const KEEP_MS = 5 * 60_000;
const KEEP_ROWS = 120_000;
const kept = new Map();
const keepResult = (key, result) => {
  kept.set(key, { result, at: Date.now() });
  let rows = 0;
  for (const [id, entry] of [...kept].reverse()) { rows += entry.result.rows.length; if ((rows > KEEP_ROWS || Date.now() - entry.at > KEEP_MS) && id !== key) kept.delete(id); }
};
const pending = new Map();
async function resultFor(scope, report, filters, snapshot) {
  const key = crypto.createHash("sha256").update(JSON.stringify([scope.distributorId, scope.firmId, report.slug, filters])).digest("hex");
  const entry = kept.get(key);
  if (snapshot && entry?.result.generatedAt === snapshot && Date.now() - entry.at < KEEP_MS) return entry.result;
  // Two presses of Generate share one read.
  if (!pending.has(key)) pending.set(key, generate(scope, report, filters).then((result) => { keepResult(key, result); return result; }).finally(() => pending.delete(key)));
  return pending.get(key);
}

async function lookups(scope, report, companyCode) {
  const has = (name) => report.filters.includes(name);
  const master = (name, fields) => collection(name).find({ ...scope, isActive: { $ne: false } }, { projection: Object.fromEntries(fields.map((field) => [field, 1])) }).toArray();
  const mapping = (name) => (companyCode ? collection(name).find({ ...scope, companyCode, isActive: { $ne: false } }).toArray() : []);
  const people = has("partyCodes") || has("areaCodes") || has("salesmanCodes");
  const products = has("productCodes") || has("productGroup") ? loadProducts(scope) : null;
  const [companies, areas, salesmen, accounts, parties, routes, billed, godowns] = await Promise.all([
    master("Mas_Company", ["companyCode", "companyName"]),
    has("areaCodes") ? master("Mas_Area", ["areaCode", "areaName"]) : [],
    has("salesmanCodes") ? master("Mas_Salesman", ["salesmanCode", "salesmanName"]) : [],
    has("partyCodes") ? master("Mas_Account", ["accountCode", "accountName", "areaCode"]) : [],
    people ? mapping("Mas_AreaToPartyMapping") : [], people ? mapping("Mas_SalesmanAreaMapping") : [],
    // Whoever appears on a bill can be chosen, even if since unmapped or inactive.
    people ? collection("T_Sal_Header").aggregate([
      { $match: { ...scope, ...(companyCode ? { CompanyCode: companyCode } : {}) } },
      { $group: { _id: { party: "$PartyCode", area: "$AreaCode", salesman: "$SalesmanCode" }, partyName: { $last: "$PartyName" }, areaName: { $last: "$AreaName" }, salesmanName: { $last: "$SalesmanName" } } },
    ], { allowDiskUse: true }).toArray() : [],
    has("godownCode") ? master("Mas_Godown", ["godownCode", "godownName"]) : [],
  ]);
  const list = () => { const map = new Map(); return { map, add(value, name, extra) { const key = code(value); if (!key) return; const old = map.get(key); map.set(key, { code: key, name: old?.name || code(name) || key, ...old?.extra, ...extra }); } }; };
  const sorted = ({ map }) => [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }) || a.code.localeCompare(b.code));
  const area = list(); const salesman = list(); const party = list(); const partyAreas = new Map();
  const linkArea = (partyCode, areaCode) => { if (!code(partyCode) || !code(areaCode)) return; if (!partyAreas.has(code(partyCode))) partyAreas.set(code(partyCode), new Set()); partyAreas.get(code(partyCode)).add(code(areaCode)); };
  const masterName = (rows, key, name) => new Map(rows.map((row) => [code(row[key]), row[name]]));
  const areaNames = masterName(areas, "areaCode", "areaName"); const salesmanNames = masterName(salesmen, "salesmanCode", "salesmanName"); const accountNames = masterName(accounts, "accountCode", "accountName");
  if (!companyCode) {
    areas.forEach((row) => area.add(row.areaCode, row.areaName)); salesmen.forEach((row) => salesman.add(row.salesmanCode, row.salesmanName));
    accounts.forEach((row) => { party.add(row.accountCode, row.accountName); linkArea(row.accountCode, row.areaCode); });
  }
  parties.forEach((row) => { area.add(row.areaCode, areaNames.get(code(row.areaCode)) || row.areaName); party.add(row.accountCode, accountNames.get(code(row.accountCode)) || row.accountName); linkArea(row.accountCode, row.areaCode); });
  routes.forEach((row) => { area.add(row.areaCode, areaNames.get(code(row.areaCode)) || row.areaName); salesman.add(row.salesmanCode, salesmanNames.get(code(row.salesmanCode)) || row.salesmanName); });
  billed.forEach(({ _id, ...row }) => {
    area.add(_id.area, areaNames.get(code(_id.area)) || row.areaName); salesman.add(_id.salesman, salesmanNames.get(code(_id.salesman)) || row.salesmanName);
    party.add(_id.party, accountNames.get(code(_id.party)) || row.partyName); linkArea(_id.party, _id.area);
  });
  const catalogue = products ? (await products).all.filter((product) => product.productCode && (!companyCode || product.companyCode === companyCode)) : [];
  const unique = (field) => [...new Set(catalogue.map((product) => code(product[field])).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((value) => ({ code: value, name: value }));
  const productList = list(); if (has("productCodes")) catalogue.forEach((product) => productList.add(product.productCode, product.productName));
  const companyList = list(); companies.forEach((row) => companyList.add(row.companyCode, row.companyName));
  const godownList = list(); godowns.forEach((row) => godownList.add(row.godownCode, row.godownName));
  return {
    companyCode: sorted(companyList), godownCode: sorted(godownList),
    ...(has("areaCodes") ? { areaCodes: sorted(area) } : {}), ...(has("salesmanCodes") ? { salesmanCodes: sorted(salesman) } : {}),
    ...(has("partyCodes") ? { partyCodes: sorted(party).map((row) => ({ ...row, areas: [...(partyAreas.get(row.code) || [])] })) } : {}),
    ...(has("productCodes") ? { productCodes: sorted(productList) } : {}),
    ...(has("productGroup") ? { productGroup: unique("group"), category: unique("category"), brand: unique("brand") } : {}),
  };
}

export default function createSalesReportsRouter(securityRouter) {
  const router = express.Router();
  const allowed = (action) => (req, res, next) => {
    const report = salesReportBySlug(req.params.report);
    if (!report) return res.status(404).json({ success: false, message: "This report is not available." });
    req.salesReport = report;
    return securityRouter.authorizeRequest("REPORTS", report.permission, action)(req, res, next);
  };
  const permitted = allowed("view");
  // Only a file or a printout asks for every row at once, so those need their own right from Security Setup.
  const mayCopy = (req, res, next) => (req.body?.pageSize === "all" ? allowed(req.body.purpose === "print" ? "print" : "export")(req, res, next) : next());
  const handle = (work) => async (req, res) => {
    try {
      const { distributorId, firmId } = req.auth;
      if (!distributorId || !firmId) throw refuse("Sign in again to open this report.", 401);
      res.json({ success: true, ...await work(req, { distributorId, firmId }) });
    } catch (error) {
      if (!error.statusCode) console.error("Sales report error:", error);
      res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "The report could not be generated. Try again." });
    }
  };
  router.get("/:report/lookup", permitted, handle(async (req, scope) => ({ lookups: await lookups(scope, req.salesReport, code(req.query.companyCode)) })));
  // POST, because a long list of selected parties does not fit in a URL.
  router.post("/:report/search", permitted, mayCopy, handle(async (req, scope) => {
    const report = req.salesReport;
    if (report.stock) throw refuse("This report has its own source.");
    const { filters, error } = readSalesFilters(report, req.body.filters);
    if (error) throw refuse(error);
    if (LIST_FILTERS.some((name) => filters[name]?.length > 20_000)) throw refuse("Too many values are selected. Choose All instead.");
    const everything = req.body.pageSize === "all";
    const pageSize = everything ? 0 : Number(req.body.pageSize ?? 50); const page = Number(req.body.page ?? 1);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 0 || pageSize > 250 || (!everything && pageSize === 0)) throw refuse("Page and rows per page are not valid.");
    const { toggled = [] } = req.body;
    if (!Array.isArray(toggled) || toggled.length > 5000 || toggled.some((key) => typeof key !== "string")) throw refuse("The opened and closed groups are not valid.");
    const result = await resultFor(scope, report, filters, code(req.body.snapshot));
    // Grouping is a way of looking at the same rows, so it never reads the bills again.
    const { columns, lineLevel, partialBills, bridge, generatedAt } = result;
    const groupKey = req.body.group === "none" ? "" : result.groupKey;
    // A file always gets every row, whatever is closed on the screen.
    const groups = groupKey && !everything ? { collapseAll: req.body.collapseAll === true, toggled, focusGroup: code(req.body.focusGroup) } : {};
    const { rows, ...view } = viewTable({ rows: result.rows, columns, groupKey, ...groups, search: String(req.body.search || "").slice(0, 200), sortKey: code(req.body.sortKey), sortDirection: req.body.sortDirection === -1 ? -1 : 1, page, pageSize });
    const keys = [...columns.map((column) => column.key), ...(groupKey ? [groupKey] : [])];
    return { ...view, columns, groupKey, groupable: Boolean(result.groupKey), lineLevel, partialBills, bridge, generatedAt, firmName: req.auth.firmName || "", filters, keys, rows: rows.map((row) => keys.map((key) => row[key] ?? null)) };
  }));
  return router;
}
