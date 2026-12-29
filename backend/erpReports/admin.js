// Master lists, cheque search and control reports.
import { text, collection, column, day, loadMasters, money, numbered, paise, qty, rupees, today, byText, NAME, OPTIONAL, refuse } from "./common.js";
import { allocationsOf } from "./receipts.js";
import { duesReport } from "./dues.js";
import { stockReport } from "./stock.js";

const MEDIUM = { medium: true };
const code = (label) => column("code", label, "text", { pin: true }); const name = (label) => column("name", label, "text", NAME); const status = column("status", "Status");
const CONTACT = [column("town", "Town"), column("state", "State"), column("mobile", "Mobile No."), column("gstNo", "GSTIN", "text", MEDIUM)];
const contact = (row) => ({ town: text(row.town), state: text(row.state), mobile: text(row.mobileNo, row.phoneNo), gstNo: text(row.gstNo) });
const LISTS = {
  "customer-list": ["Mas_Account", "accountCode", "accountName", [code("Party Code"), name("Party Name"), column("area", "Area", "text", MEDIUM), ...CONTACT, money("limit", "Credit Limit", { total: false }), column("creditDays", "Credit Days", "int", { total: false }), status], (row) => ({ ...contact(row), limit: Number(row.creditAmt) || 0, creditDays: Number(row.creditDays) || 0 })],
  "supplier-list": ["Mas_OtherAccount", "accountCode", "accountName", [code("Account Code"), name("Account Name"), column("group", "Account Group", "text", MEDIUM), ...CONTACT, status], (row) => ({ ...contact(row), group: text(row.accountGroup) })],
  "company-list": ["Mas_Company", "companyCode", "companyName", [code("Company Code"), name("Company Name"), column("state", "State"), column("gstNo", "GSTIN", "text", MEDIUM), status], (row) => ({ state: text(row.state), gstNo: text(row.gstNo) })],
  "area-list": ["Mas_Area", "areaCode", "areaName", [code("Area Code"), name("Area Name"), column("description", "Description", "text", MEDIUM), status], (row) => ({ description: text(row.description) })],
  "salesman-list": ["Mas_Salesman", "salesmanCode", "salesmanName", [code("Salesman Code"), name("Salesman Name"), column("type", "Type"), column("town", "Town"), column("mobile", "Mobile No."), status], (row) => ({ type: text(row.salesmanType), town: text(row.town), mobile: text(row.mobileNo, row.phoneNo) })],
  "godown-list": ["Mas_Godown", "godownCode", "godownName", [code("Godown Code"), name("Godown Name"), column("location", "Location", "text", MEDIUM), column("address", "Address", "text", { wide: true }), status], (row) => ({ location: text(row.location), address: text(row.address) })],
};
const isShown = (filters, row) => !filters.active || filters.active === "all" || (filters.active === "inactive") === (row.isActive === false);

export async function adminReport({ slug, scope, filters, req }) {
  if (slug === "find-cheque") return findCheque({ scope, filters });
  if (slug === "permission-audit") return permissions({ scope, filters });
  if (slug === "audit-trail") return auditTrail({ scope, filters });
  if (slug === "dashboard-reconciliation") return dashboard({ scope, filters, req });
  if (slug === "inactive-masters") return inactive({ scope });
  if (slug === "price-list") return priceList({ scope, filters });
  if (slug === "product-list") {
    const { products } = await loadMasters(scope);
    return { columns: [code("Product Code"), name("Product Name"), column("companyName", "Company", "text", MEDIUM), column("group", "Group"), column("category", "Category"), column("hsn", "HSN"), column("gst", "GST %", "percent"), column("unit", "Basic Unit"), column("pack", "Box Pack", "int", { total: false }), qty("weight", "Weight", { total: false }), column("reorder", "Reorder Level", "int", { total: false, ...OPTIONAL }), status],
      rows: products.filter((row) => isShown(filters, row) && (!filters.companyCode || row.companyCode === filters.companyCode)).map((row) => ({ code: row.productCode, name: row.productName, companyName: row.companyName, group: text(row.group), category: text(row.category), hsn: text(row.hsn), gst: Number(row.gst) || 0, unit: text(row.basicUnit), pack: Number(row.boxPack) || 0, weight: Number(row.weight) || 0, reorder: Number(row.Reorder_Level) || 0, status: row.isActive === false ? "Inactive" : row.locked ? "Locked" : "Active" })).sort(byText("name", "code")) };
  }
  const [source, codeField, nameField, columns, more] = LISTS[slug]; const [found, areas] = await Promise.all([collection(source).find(scope).toArray(), slug === "customer-list" ? collection("Mas_Area").find(scope, { projection: { areaCode: 1, areaName: 1 } }).toArray() : []]); const areaNames = new Map(areas.map((row) => [text(row.areaCode), text(row.areaName)]));
  return { columns, rows: found.filter((row) => isShown(filters, row) && (!filters.areaCodes?.length || filters.areaCodes.includes(text(row.areaCode)))).map((row) => ({ code: text(row[codeField]), name: text(row[nameField]), ...more(row), area: areaNames.get(text(row.areaCode)) || text(row.areaName), status: row.isActive === false ? "Inactive" : "Active" })).sort(byText("name", "code")) };
}

async function priceList({ scope, filters }) {
  const [masters, stocks] = await Promise.all([loadMasters(scope), collection("Mas_Stock").find({ ...scope, ...(filters.godownCode ? { GDCode: filters.godownCode } : {}), ...(filters.productCodes.length ? { ProdCode: { $in: filters.productCodes } } : {}) }).toArray()]);
  const rows = stocks.map((stock) => { const product = masters.find(text(stock.ProdCode)) || {}; return { code: text(stock.ProdCode), name: product.productName || text(stock.ProdCode), companyCode: product.companyCode, companyName: product.companyName || "Unassigned", batch: text(stock.Batch) || ".", godownName: masters.godown(stock.GDCode), unit: text(product.basicUnit), mrp: Number(stock.MRP) || 0, prate: Number(stock.PRate) || 0, srate: Number(stock.SRate) || Number(product.Rate_Per_Unit) || 0, quantity: Number(stock.Qty) || 0 }; }).filter((row) => !filters.companyCode || row.companyCode === filters.companyCode);
  return { columns: [code("Product Code"), name("Product Name"), column("batch", "Batch"), money("mrp", "MRP", { total: false }), column("prate", "Purchase Rate", "rate"), column("srate", "Sales Rate", "rate"), column("unit", "Unit"), qty("quantity", "Stock Qty"), column("godownName", "Godown"), column("companyName", "Company", "text", MEDIUM)], rows: rows.sort(byText("name", "code", "batch", "mrp", "godownName")) };
}

async function inactive({ scope }) {
  const blocked = { ...scope, $or: [{ isActive: false }, { isLock: /^yes$/i }, { blackListed: /^yes$/i }] }; const [products, customers, others] = await Promise.all([collection("Mas_Product").find({ ...scope, $or: [{ isActive: false }, { locked: true }] }).toArray(), collection("Mas_Account").find(blocked).toArray(), collection("Mas_OtherAccount").find(blocked).toArray()]);
  const account = (type) => (row) => ({ type, code: text(row.accountCode), name: text(row.accountName), status: row.isActive === false ? "Inactive" : /^yes$/i.test(text(row.blackListed)) ? "Blacklisted" : "Blocked" });
  return { columns: [column("type", "Type"), code("Code"), name("Name"), status], rows: [...products.map((row) => ({ type: "Product", code: text(row.productCode), name: text(row.productName), status: row.isActive === false ? "Inactive" : "Blocked" })), ...customers.map(account("Customer")), ...others.map(account("Supplier / other account"))].sort(byText("type", "name", "code")) };
}

/** Everything saved with one cheque number: receipts and their bills, returns, and PDC dockets. */
async function findCheque({ scope, filters }) {
  const number = new RegExp(`^\\s*${filters.chequeNo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i"); const current = { ...scope, status: { $ne: "REVERSED" } };
  const [receipts, bounces, dockets] = await Promise.all([collection("T_Receipt").find({ ...current, chequeNo: number }).sort({ receiptDate: 1, rno: 1 }).toArray(), collection("T_ChequeBounce").find({ ...current, chequeNo: number }).sort({ chqBounceDate: 1 }).toArray(), collection("T_PDCDocket").find({ ...current, "cheques.chequeNo": number }).sort({ depositDate: 1 }).toArray()]);
  const instruments = await collection("T_ChequeInstrument").find({ ...scope, sourceReceiptId: { $in: receipts.flatMap((row) => [row._id, String(row._id)]) } }).toArray();
  const state = new Map(instruments.map((row) => [String(row.sourceReceiptId), text(row.status).toLowerCase().replace(/_/g, " ").replace(/^./, (letter) => letter.toUpperCase())])); const rows = [];
  for (const receipt of receipts) {
    const who = { party: text(receipt.partyId), name: text(receipt.partyName), bank: text(receipt.bankCashName, receipt.bankCash), drawer: text(receipt.drawerBankName, receipt.drawerBank) };
    rows.push({ kind: "Receipt", date: day(receipt.receiptDate), document: numbered(receipt.receiptSeries || receipt.billSeries, receipt.rno), ...who, chequeDate: day(receipt.chequeDate), status: state.get(String(receipt._id)) || "", received: Number(receipt.receiptAmount) || 0, narration: text(receipt.narration) });
    for (const part of allocationsOf(receipt)) rows.push({ kind: "Adjusted bill", date: part.date, document: numbered(part.series, part.number), ...who, adjusted: rupees(part.received), discount: rupees(part.discount) });
  }
  for (const bounce of bounces) rows.push({ kind: "Returned cheque", date: day(bounce.chqBounceDate), document: numbered(bounce.trnSeries, bounce.trnNo || bounce.chqBounceNo), party: text(bounce.partyId), name: text(bounce.partyName), bank: text(bounce.bankName), chequeDate: day(bounce.chequeDate), returned: Number(bounce.chequeAmt) || 0, charges: Number(bounce.chqBounceCharges) || 0, narration: text(bounce.narration) });
  for (const docket of dockets) for (const cheque of docket.cheques || []) if (number.test(text(cheque.chequeNo))) rows.push({ kind: "PDC docket", date: day(docket.depositDate), document: numbered(docket.docSeries || "PDC", docket.docVNo), party: text(cheque.partyCode), name: text(cheque.partyName), bank: text(docket.houseBankName, docket.bankName, docket.houseBank), drawer: text(cheque.receiptTrnBank), chequeDate: day(cheque.chequeDate), status: [text(cheque.status), day(cheque.clearingDate || docket.clearingDate) && `clearing ${day(cheque.clearingDate || docket.clearingDate).split("-").reverse().join("/")}`].filter(Boolean).join(", "), docket: Number(cheque.amount) || 0, narration: text(docket.narration) });
  return { columns: [column("kind", "Entry", "text", { pin: true }), column("date", "Date", "date"), column("document", "Number"), column("party", "Party Code"), column("name", "Party Name", "text", { wide: true }), column("chequeDate", "Cheque Date", "date"), column("bank", "Our Bank", "text", MEDIUM), column("drawer", "Party Bank", "text", MEDIUM), column("status", "Status"), money("received", "Received"), money("adjusted", "Adjusted to Bill"), money("discount", "Discount"), money("returned", "Returned"), money("charges", "Return Charges"), money("docket", "In PDC Docket"), column("narration", "Narration", "text", { wide: true })], rows };
}

async function permissions({ scope, filters }) {
  const users = await collection("Mas_SecuritySetup").find({ ...scope, isActive: { $ne: false } }).toArray(); const RIGHTS = ["view", "add", "edit", "delete", "print", "export"];
  const rows = users.filter((user) => !filters.userCodes.length || filters.userCodes.includes(text(user.userId, user.userName))).flatMap((user) => Object.entries(user.permissions || {}).flatMap(([module, operations]) => Object.entries(operations && typeof operations === "object" ? operations : {}).map(([operation, given]) => ({ user: text(user.userId, user.userName), userName: text(user.userName), role: text(user.role), module: module.toUpperCase(), operation, ...Object.fromEntries(RIGHTS.map((right) => [right, given?.[right] ? "Yes" : "No"])) }))));
  return { columns: [column("user", "User Id", "text", { pin: true }), column("userName", "User Name", "text", MEDIUM), column("role", "Role"), column("module", "Module"), column("operation", "Screen / Operation", "text", MEDIUM), ...RIGHTS.map((right) => column(right, right[0].toUpperCase() + right.slice(1)))], rows: rows.filter((row) => !filters.moduleName || row.module === filters.moduleName).sort(byText("userName", "user", "module", "operation")), notices: ["These are the rights saved for each user. An administrator can have access without them."], info: true };
}

const INDIA = 5.5 * 3_600_000;
async function auditTrail({ scope, filters }) {
  // The chosen days are Indian days; the saved time is UTC.
  const from = new Date(Date.parse(`${filters.fromDate}T00:00:00Z`) - INDIA); const to = new Date(Date.parse(`${filters.toDate}T00:00:00Z`) + 86_400_000 - INDIA);
  const events = await collection("Sys_AuditEvent").find({ ...scope, createdAt: { $gte: from, $lt: to }, ...(filters.userCodes.length ? { userId: { $in: filters.userCodes } } : {}), ...(filters.entityType ? { entityType: filters.entityType } : {}), ...(filters.auditAction ? { action: filters.auditAction } : {}) }, { projection: { before: 0, after: 0 } }).sort({ createdAt: -1 }).allowDiskUse(true).toArray();
  return { columns: [column("date", "Date", "date"), column("time", "Time"), column("user", "User", "text", MEDIUM), column("action", "Action"), column("type", "Record Type", "text", MEDIUM), column("id", "Record", "text", MEDIUM), column("reason", "Reason", "text", { wide: true }), column("ip", "Address", "text", { startHidden: true })], rows: events.map((event) => { const at = new Date(event.createdAt.getTime() + INDIA).toISOString(); return { date: at.slice(0, 10), time: at.slice(11, 19), user: text(event.userId), action: text(event.action), type: text(event.entityType), id: text(event.entityId), reason: text(event.reason), ip: text(event.ip) }; }) };
}

/** What the dashboard shows, beside the same figure added up again from the saved records. */
async function dashboard({ scope, filters, req }) {
  const date = filters.asOnDate; const headers = Object.fromEntries(["authorization", "cookie"].filter((key) => req.headers[key]).map((key) => [key, req.headers[key]]));
  // The dashboard's own service is asked, so a mistake in it cannot hide here.
  const answer = await fetch(`http://127.0.0.1:${req.socket.localPort}/api/p0/dashboard/summary?date=${date}`, { headers, signal: AbortSignal.timeout(60_000) }).then(async (response) => ({ ok: response.ok, status: response.status, body: await response.json() })).catch(() => null);
  if (!answer?.ok || !answer.body?.data) throw refuse(answer?.body?.message || "The dashboard figures could not be read.", answer?.status || 503);
  const shown = answer.body.data; const card = shown.flashCard || {}; const month = date.slice(0, 7);
  const live = { ...scope, isActive: { $ne: false } }; const active = (row) => row.IsBillCancelled !== true && !/^cancelled$/i.test(text(row.BillStatus, row.Status, row.status));
  const [bills, purchases, receipts, notes, debits, payments, damage, dues, stock] = await Promise.all([
    collection("T_Sal_Header").find(live, { projection: { BillDate: 1, NetAmount: 1, BillAmount: 1, IsBillCancelled: 1, BillStatus: 1 } }).toArray(), collection("T_Pur_Header").find(live, { projection: { invoiceDate: 1, netAmt: 1, status: 1 } }).toArray(), collection("T_Receipt").find({ ...live, status: { $ne: "REVERSED" } }, { projection: { receiptAmount: 1 } }).toArray(),
    collection("T_CreditNote_Header").find(live, { projection: { VDate: 1, NetAmount: 1, Status: 1 } }).toArray(), collection("T_DebitNote_Header").find(live, { projection: { VDate: 1, NetAmount: 1, Status: 1 } }).toArray(), collection("T_Payment").find({ ...live, status: { $ne: "REVERSED" } }, { projection: { amount: 1 } }).toArray(), stockReport({ slug: "damage-stock", scope, filters: { show: "all", productCodes: [] } }),
    duesReport({ slug: "bill-outstanding", scope, filters: { asOnDate: today(), ageBy: "due" } }), stockReport({ slug: "stock-valuation", scope, filters: { reportLevel: "batch", productCodes: [] } }),
  ]);
  const add = (rows, value, keep = () => true) => rows.reduce((sum, row) => (active(row) && keep(row) ? sum + paise(value(row)) : sum), 0); const net = (row) => row.NetAmount ?? row.BillAmount; const onDay = (field) => (row) => day(row[field]) === date; const inMonth = (field) => (row) => day(row[field]).startsWith(month);
  const lines = [
    ["Sales on this day", "Saved invoices, after their credit notes", card.todaySales, add(bills, net, onDay("BillDate"))], ["Sales in this month", "Saved invoices, after their credit notes", card.monthlySales, add(bills, net, inMonth("BillDate"))], ["Sales, all dates", "Saved invoices, after their credit notes", shown.totalSales, add(bills, net)],
    ["Purchases on this day", "Saved purchase bills", card.todayPurchase, add(purchases, (row) => row.netAmt, onDay("invoiceDate"))], ["Purchases in this month", "Saved purchase bills", card.monthlyPurchase, add(purchases, (row) => row.netAmt, inMonth("invoiceDate"))], ["Purchases, all dates", "Saved purchase bills", shown.totalPurchase, add(purchases, (row) => row.netAmt)],
    ["Sales returns in this month", "Saved credit notes", card.monthlySalesReturns, add(notes, (row) => row.NetAmount, inMonth("VDate"))], ["Purchase returns in this month", "Saved debit notes", card.monthlyPurchaseReturns, add(debits, (row) => row.NetAmount, inMonth("VDate"))],
    ["Receipts, all dates", "Saved receipts that are not reversed", shown.collection, add(receipts, (row) => row.receiptAmount)], ["Payments, all dates", "Saved payments that are not reversed", card.totalPayments, add(payments, (row) => row.amount)],
    ["Customer outstanding now", "Bill Wise Outstanding Report, open bills and openings", shown.outstanding, dues.rows.reduce((sum, row) => sum + paise(row.due_), 0)],
    ["Stock value now", "Stock Valuation Report", shown.stockValue, stock.rows.reduce((sum, row) => sum + paise(row.value), 0)], ["Damaged stock value now", "Damage Stock Report", card.damageStockValue, damage.rows.reduce((sum, row) => sum + paise(row.value), 0)],
  ];
  return { columns: [name("Figure"), column("source", "Compared With", "text", { wide: true }), money("dashboard", "Dashboard", { total: false }), money("records", "Records", { total: false }), money("difference", "Difference", { total: false }), status], rows: lines.map(([label, source, value, units]) => { const difference = paise(value) - units; return { name: label, source, dashboard: rupees(paise(value)), records: rupees(units), difference: rupees(difference), status: difference ? "Different" : "Same" }; }), notices: ["The day and month figures follow the chosen date. Outstanding and stock are always the present figures."], info: true };
}
