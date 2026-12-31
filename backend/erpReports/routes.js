// Lookups and paged results of every report outside Sales Reports. Everything is
// read-only and limited to the signed-in user's firm; no firm value is taken from the browser.
import crypto from "node:crypto";
import express from "express";
import { erpReportBySlug, readErpFilters } from "../../shared/erpReportDefinitions.js";
import { viewTable } from "../../shared/salesReportTable.js";
import { adminReport } from "./admin.js";
import { ACTIVE_BILL, collection, column, compareText, loadMasters, refuse, text } from "./common.js";
import { billProfitReport } from "./billProfit.js";
import { duesReport } from "./dues.js";
import { financialReport, loadBooks } from "./financial.js";
import { gstReport, gstr1Sections } from "./gst.js";
import { loadReport } from "./load.js";
import { purchaseReport } from "./purchase.js";
import { stockReport } from "./stock.js";

const SOURCES = { "Purchase Reports": purchaseReport, "Load Reports": loadReport, "Inventory and Stock": stockReport, "Customers and Receivables": duesReport, "Suppliers and Payables": duesReport, "GST and Tax": gstReport, "Financial and Accounting": financialReport, "Banking and Cheques": adminReport, "Distribution and Delivery": loadReport, "Product and Master Data": adminReport, Administration: adminReport };
const LEDGERS = ["party-ledger", "customer-statement", "supplier-statement"];
const sourceOf = (report) => (LEDGERS.includes(report.slug) ? financialReport : report.slug === "supplier-debit-notes" ? purchaseReport : report.slug === "bill-profit" ? billProfitReport : SOURCES[report.category]);

async function generate(req, scope, report, filters) {
  for (const [field, source, key] of [["companyCode", "Mas_Company", "companyCode"], ["godownCode", "Mas_Godown", "godownCode"]]) {
    // A company or godown that has left its master can still be chosen while documents use it.
    if (filters[field] && !await collection(source).findOne({ ...scope, [key]: filters[field] }, { projection: { _id: 1 } }) && !(await lookups(scope, report, ""))[field].some((row) => row.code === filters[field])) throw refuse(`The selected ${field === "companyCode" ? "company" : "godown"} is not available in this firm.`);
  }
  const result = await sourceOf(report)({ slug: report.slug, scope, filters, auth: req.auth, req });
  // An optional column is left out while no row has a value in it.
  const columns = [column("sr", "Sr No", "serial"), ...result.columns.map((entry) => (entry.optional && !result.rows.some((row) => row[entry.key]) ? { ...entry, unused: true } : entry))];
  result.rows.forEach((row, index) => { row.sr = index + 1; });
  return { ...result, columns, generatedAt: new Date().toISOString() };
}

// Results are kept briefly so that paging, sorting and searching do not read the
// records again. The key holds the firm and the user's own limits.
const KEEP_MS = 5 * 60_000; const KEEP_ROWS = 120_000; const kept = new Map(); const pending = new Map();
const keepResult = (key, result) => {
  kept.delete(key); kept.set(key, { result, at: Date.now() }); let rows = 0;
  for (const [id, entry] of [...kept].reverse()) { rows += entry.result.rows.length; if ((rows > KEEP_ROWS || Date.now() - entry.at > KEEP_MS) && id !== key) kept.delete(id); }
};
async function resultFor(req, scope, report, filters, snapshot) {
  const own = req.auth.role === "SALESMAN" ? req.auth.salesmanCode || "unassigned" : "";
  const key = crypto.createHash("sha256").update(JSON.stringify([scope.distributorId, scope.firmId, own, report.slug, filters])).digest("hex"); const entry = kept.get(key);
  if (snapshot && entry?.result.generatedAt === snapshot && Date.now() - entry.at < KEEP_MS) return entry.result;
  // Two presses of Generate share one read.
  if (!pending.has(key)) pending.set(key, generate(req, scope, report, filters).then((result) => { keepResult(key, result); return result; }).finally(() => pending.delete(key)));
  return pending.get(key);
}

const list = () => { const map = new Map(); return { add(value, name) { const key = text(value); if (!key) return; const old = map.get(key); if (!old || old.name === key) map.set(key, { code: key, name: text(name) || old?.name || key }); }, sorted: () => [...map.values()].sort((a, b) => compareText(a.name, b.name) || compareText(a.code, b.code)) }; };
const distinct = (name, field, scope) => collection(name).distinct(field, scope);
const plain = (values) => [...new Set(values.map((value) => text(value)).filter(Boolean))].sort(compareText).map((value) => ({ code: value, name: value }));

async function lookups(scope, report, companyCode) {
  const has = (...names) => names.some((name) => report.filters.includes(name)); const result = {}; const jobs = [];
  const job = (needed, work) => { if (needed) jobs.push(work()); };
  const masters = has("companyCode", "godownCode", "productCodes", "productCode", "supplierCodes") ? await loadMasters(scope) : null;
  if (has("companyCode")) { const companies = list(); masters.companies.forEach((row) => companies.add(row.companyCode, row.companyName)); masters.products.forEach((row) => companies.add(row.companyCode, row.companyName)); result.companyCode = companies.sorted(); }
  if (has("productCodes", "productCode")) { const products = list(); masters.products.forEach((row) => { if (!companyCode || row.companyCode === companyCode) products.add(row.productCode, row.productName); }); result[has("productCode") ? "productCode" : "productCodes"] = products.sorted(); }
  job(has("godownCode"), async () => { const godowns = list(); (await collection("Mas_Godown").find(scope, { projection: { godownCode: 1, godownName: 1 } }).toArray()).forEach((row) => godowns.add(row.godownCode, row.godownName)); if (report.category === "Inventory and Stock") (await distinct("Mas_Stock", "GDCode", scope)).forEach((code) => godowns.add(code)); result.godownCode = godowns.sorted(); });
  job(has("supplierCodes"), async () => {
    const [accounts, bought] = await Promise.all([collection("Mas_OtherAccount").find(scope, { projection: { accountCode: 1, accountName: 1, accountGroup: 1 } }).toArray(), collection("T_Pur_Header").aggregate([{ $match: scope }, { $group: { _id: { code: "$supplierCode", company: "$company" }, name: { $last: "$supplierName" } } }]).toArray()]);
    const names = new Map(accounts.map((row) => [text(row.accountCode), text(row.accountName)])); const suppliers = list();
    if (!companyCode) accounts.filter((row) => !text(row.accountGroup) || /creditor|supplier/i.test(row.accountGroup)).forEach((row) => suppliers.add(row.accountCode, row.accountName));
    bought.forEach(({ _id, name }) => { if (!companyCode || masters.company(_id.company).code === companyCode) suppliers.add(_id.code, names.get(text(_id.code)) || name); }); result.supplierCodes = suppliers.sorted();
  });
  job(has("partyCodes", "areaCodes", "salesmanCodes"), async () => {
    const read = (name, fields, filter = {}) => collection(name).find({ ...scope, ...filter }, { projection: Object.fromEntries(fields.map((field) => [field, 1])) }).toArray(); const mapped = { companyCode, isActive: { $ne: false } };
    const [accounts, areas, salesmen, parties, routes, billed, received] = await Promise.all([read("Mas_Account", ["accountCode", "accountName", "areaCode"]), read("Mas_Area", ["areaCode", "areaName"]), has("salesmanCodes") ? read("Mas_Salesman", ["salesmanCode", "salesmanName"]) : [], companyCode ? read("Mas_AreaToPartyMapping", ["accountCode", "accountName", "areaCode", "areaName"], mapped) : [], companyCode ? read("Mas_SalesmanAreaMapping", ["areaCode", "areaName", "salesmanCode", "salesmanName"], mapped) : [],
      collection("T_Sal_Header").aggregate([{ $match: { ...scope, ...ACTIVE_BILL, ...(companyCode ? { CompanyCode: companyCode } : {}) } }, { $group: { _id: { party: "$PartyCode", area: "$AreaCode", salesman: "$SalesmanCode" }, party: { $last: "$PartyName" }, area: { $last: "$AreaName" }, salesman: { $last: "$SalesmanName" } } }], { allowDiskUse: true }).toArray(),
      report.filters.includes("receiptMode") || report.slug === "receipt-allocation" ? collection("T_Receipt").aggregate([{ $match: scope }, { $group: { _id: { party: "$partyId", salesman: "$salesmanId" }, party: { $last: "$partyName" }, salesman: { $last: "$salesmanName" } } }]).toArray() : []]);
    const names = (rows, key, name) => new Map(rows.map((row) => [text(row[key]), text(row[name])])); const party = list(); const area = list(); const salesman = list(); const linked = new Map();
    const partyNames = names(accounts, "accountCode", "accountName"); const areaNames = names(areas, "areaCode", "areaName"); const salesmanNames = names(salesmen, "salesmanCode", "salesmanName"); const link = (who, where) => { if (!text(who) || !text(where)) return; if (!linked.has(text(who))) linked.set(text(who), new Set()); linked.get(text(who)).add(text(where)); };
    const add = (target, known, code, name) => target.add(code, known.get(text(code)) || name);
    if (!companyCode) { accounts.forEach((row) => { party.add(row.accountCode, row.accountName); link(row.accountCode, row.areaCode); }); areas.forEach((row) => area.add(row.areaCode, row.areaName)); salesmen.forEach((row) => salesman.add(row.salesmanCode, row.salesmanName)); }
    parties.forEach((row) => { add(party, partyNames, row.accountCode, row.accountName); add(area, areaNames, row.areaCode, row.areaName); link(row.accountCode, row.areaCode); }); routes.forEach((row) => { add(area, areaNames, row.areaCode, row.areaName); add(salesman, salesmanNames, row.salesmanCode, row.salesmanName); });
    [...billed, ...received].forEach(({ _id, ...row }) => { add(party, partyNames, _id.party, row.party); add(area, areaNames, _id.area, row.area); add(salesman, salesmanNames, _id.salesman, row.salesman); link(_id.party, _id.area); });
    if (has("partyCodes")) result.partyCodes = party.sorted().map((row) => ({ ...row, areas: [...(linked.get(row.code) || [])] })); if (has("areaCodes")) result.areaCodes = area.sorted(); if (has("salesmanCodes")) result.salesmanCodes = salesman.sorted();
  });
  job(has("accountCode", "accountCodes"), async () => {
    const kind = report.accounts; const accounts = list();
    const [books, posted] = await Promise.all([loadBooks(scope), ["all", "cash", "bank"].includes(kind) ? distinct("Acc_Journal", "lines.accountCode", scope) : []]); const put = (code) => accounts.add(books.canonical(code), books.name(books.canonical(code)));
    const cashBank = (row) => books.cashBank(books.canonical(row.accountCode));
    if (kind !== "supplier" && kind !== "cash" && kind !== "bank") books.customers.forEach((row) => put(row.accountCode));
    if (kind !== "customer") books.others.filter((row) => (kind === "cash" || kind === "bank" ? cashBank(row) === kind.toUpperCase() : kind === "all" || cashBank(row) === "NONE")).forEach((row) => put(row.accountCode));
    if (["all", "cash", "bank"].includes(kind)) { books.chart.filter((row) => kind === "all" || cashBank(row) === kind.toUpperCase()).forEach((row) => put(row.accountCode)); posted.filter((code) => kind === "all" || books.cashBank(books.canonical(code)) === kind.toUpperCase()).forEach(put); }
    result[has("accountCode") ? "accountCode" : "accountCodes"] = accounts.sorted();
  });
  job(has("loadSeries"), async () => { result.loadSeries = plain(await distinct("T_Load_Header", "LoadSeries", { DistributorId: scope.distributorId, FirmId: scope.firmId })); });
  job(has("series"), async () => { const [name, field] = { "gst-sales": ["T_Sal_Header", "BillSeries"], "gst-purchase": ["T_Pur_Header", "vouSer"], "gst-credit-notes": ["T_CreditNote_Header", "CreditNoteSeries"] }[report.slug]; result.series = plain(await distinct(name, field, scope)); });
  job(has("userCodes"), async () => { const [setups, used] = await Promise.all([collection("Mas_SecuritySetup").find(scope, { projection: { userId: 1, userName: 1 } }).toArray(), report.slug === "audit-trail" ? distinct("Sys_AuditEvent", "userId", scope) : []]); const users = list(); setups.forEach((row) => users.add(text(row.userId, row.userName), row.userName)); used.forEach((id) => users.add(id)); result.userCodes = users.sorted(); });
  job(has("moduleName"), async () => { result.moduleName = plain((await collection("Mas_SecuritySetup").find(scope, { projection: { permissions: 1 } }).toArray()).flatMap((row) => Object.keys(row.permissions || {}).map((module) => module.toUpperCase()))); });
  job(has("entityType"), async () => { result.entityType = plain(await distinct("Sys_AuditEvent", "entityType", scope)); }); job(has("auditAction"), async () => { result.auditAction = plain(await distinct("Sys_AuditEvent", "action", scope)); });
  await Promise.all(jobs); return result;
}

export default function createErpReportsRouter(securityRouter) {
  const router = express.Router();
  const allowed = (action) => (req, res, next) => {
    const report = erpReportBySlug(req.params.report); if (!report) return res.status(404).json({ success: false, message: "This report is not available." });
    req.erpReport = report;
    // Every listed permission is needed, one after the other.
    const check = (index) => (error) => { if (error) return next(error); const pair = report.permissions[index]; return pair ? securityRouter.authorizeRequest(pair[0], pair[1], action)(req, res, check(index + 1)) : next(); };
    return check(0)();
  };
  const permitted = allowed("view");
  // Only a file or a printout asks for every row at once, so those need their own right from Security Setup.
  const mayCopy = (req, res, next) => (req.body?.pageSize === "all" ? allowed(req.body.purpose === "print" ? "print" : "export")(req, res, next) : next());
  const handle = (work) => async (req, res) => {
    try {
      const { distributorId, firmId } = req.auth || {}; if (!distributorId || !firmId) throw refuse("Sign in again to open this report.", 401);
      res.json({ success: true, ...await work(req, { distributorId, firmId }) });
    } catch (error) { if (!error.statusCode) console.error("Report error:", error); res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "The report could not be generated. Try again." }); }
  };
  router.get("/:report/lookup", permitted, handle(async (req, scope) => ({ lookups: await lookups(scope, req.erpReport, typeof req.query.companyCode === "string" ? req.query.companyCode.trim() : "") })));
  // The whole return at once, read from the invoices a single time.
  router.post("/gstr1/sections", (req, res, next) => { req.params.report = "gstr1"; permitted(req, res, next); }, allowed("export"), handle(async (req, scope) => {
    const { filters, error } = readErpFilters(req.erpReport, req.body?.filters || {}); if (error) throw refuse(error); return { sections: await gstr1Sections({ scope, filters }) };
  }));
  router.post("/:report/search", permitted, mayCopy, handle(async (req, scope) => {
    const report = req.erpReport; const body = req.body || {}; const { filters, error } = readErpFilters(report, body.filters && typeof body.filters === "object" ? body.filters : {}); if (error) throw refuse(error);
    const everything = body.pageSize === "all"; const pageSize = everything ? 0 : Number(body.pageSize ?? 50); const page = Number(body.page ?? 1); const { toggled = [] } = body;
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 0 || pageSize > 250 || (!everything && pageSize === 0)) throw refuse("Page and rows per page are not valid.");
    if (!Array.isArray(toggled) || toggled.length > 5000 || toggled.some((key) => typeof key !== "string")) throw refuse("The opened and closed groups are not valid.");
    const result = await resultFor(req, scope, report, filters, text(body.snapshot)); const { columns, lineLevel = false, partialBills = false, bridge = null, notices = [], info = false, statement = false, groupName = "", generatedAt } = result; const groupKey = body.group === "none" ? "" : result.groupKey || "";
    // A file always gets every row, whatever is closed on the screen.
    const groups = groupKey && !everything ? { collapseAll: body.collapseAll === true, toggled, focusGroup: text(body.focusGroup) } : {};
    const { rows, ...view } = viewTable({ rows: result.rows, columns, groupKey, ...groups, search: String(body.search || "").slice(0, 200), sortKey: statement ? "" : text(body.sortKey), sortDirection: body.sortDirection === -1 ? -1 : 1, page, pageSize });
    const keys = [...new Set([...columns.map((entry) => entry.key), ...(statement ? ["kind", "bold", "section"] : []), ...(groupKey ? [groupKey] : [])])];
    return { ...view, columns, groupKey, groupable: Boolean(result.groupKey), groupName, lineLevel, partialBills, bridge, notices, info, statement, generatedAt, firmName: req.auth.firmName || "", filters, keys, rows: rows.map((row) => keys.map((key) => row[key] ?? null)) };
  }));
  return router;
}
