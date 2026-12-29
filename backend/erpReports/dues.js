// Customers, suppliers, receipts and what is still open between them.
//
// A bill keeps its present balance. An earlier date is reached by putting back what was
// settled after it. Money without a bill is shown as a separate credit, never hidden in a bill.
import { ACTIVE, ACTIVE_BILL, NAME, Tally, byText, collection, column, day, loadMasters, money, numbered, paise, rupees, text, today, upTo, within } from "./common.js";
import { WAYS, bouncedReceipts, loadReceipts } from "./receipts.js";

const REVERSED = /^(reversed|cancelled)$/i;
const add = (map, key, amount) => map.set(key, (map.get(key) || 0) + amount);
const days = (from, to) => { const gap = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000); return Number.isFinite(gap) ? gap : 0; };

async function accountsOf(scope) {
  const fields = { projection: { accountCode: 1, accountName: 1, areaCode: 1, areaName: 1, creditDays: 1, creditBills: 1, creditAmt: 1, blackListed: 1, isLock: 1, isActive: 1, mobileNo: 1, town: 1, accountGroup: 1, openingBal: 1, openingBalType: 1 } };
  const [customers, suppliers, areas] = await Promise.all([collection("Mas_Account").find(scope, fields).toArray(), collection("Mas_OtherAccount").find(scope, fields).toArray(), collection("Mas_Area").find(scope, { projection: { areaCode: 1, areaName: 1 } }).toArray()]);
  const map = (rows) => new Map(rows.map((row) => [text(row.accountCode), row]));
  return { customers: map(customers), suppliers: map(suppliers), ids: { customers: new Set(customers.map((row) => String(row._id))), suppliers: new Set(suppliers.map((row) => String(row._id))) }, areas: new Map(areas.map((row) => [text(row.areaCode), text(row.areaName)])) };
}

/** Bill by bill, in paise. balance > 0 is owed to the firm by a customer, or by the firm to a supplier. */
export async function customerBills(scope, asOn, masters, accounts) {
  const now = today(); const past = asOn < now;
  const [bills, notes, openings, receipts, bounced] = await Promise.all([
    collection("T_Sal_Header").find({ ...scope, ...ACTIVE_BILL, BillDate: upTo(asOn) }, { projection: { BillDate: 1, DueDate: 1, BillSeries: 1, BillNo: 1, PartyCode: 1, PartyName: 1, CompanyCode: 1, CompanyName: 1, AreaCode: 1, AreaName: 1, SalesmanCode: 1, SalesmanName: 1, NetAmount: 1, BillAmount: 1, OriginalNetAmount: 1, receiptAllocated: 1, CreditNoteAmount: 1 } }).toArray(),
    collection("T_CreditNote_Header").find({ ...scope, ...ACTIVE }, { projection: { items: 0, historicalSnapshot: 0 } }).toArray(),
    collection("T_OpeningTransaction").find({ ...scope, status: "POSTED", mode: "OPENING", ledgerOnly: { $ne: true }, postingDate: upTo(asOn) }).toArray(),
    loadReceipts(scope, past ? {} : { $or: [{ unadjustedAmount: { $gt: 0 } }, { receiptDate: { $gt: asOn } }] }), bouncedReceipts(scope),
  ]);
  const later = new Map(); // What was settled after the date, by bill or opening id.
  const loose = new Map(bills.map((bill) => [`${text(bill.BillSeries)}|${bill.BillNo}|${day(bill.BillDate)}`, String(bill._id)]));
  for (const receipt of receipts) {
    if (!past && receipt.date <= asOn) continue;
    const settledNow = !receipt.returned; const settledThen = receipt.date <= asOn && (!receipt.returned || receipt.returnDate > asOn); if (settledNow === settledThen) continue;
    for (const part of receipt.allocations) { const id = part.openingTransactionId || part.salesInvoiceId || loose.get(`${part.series}|${part.number}|${part.date}`); if (id && !part.unmatched) add(later, id, (settledNow ? 1 : -1) * (part.received + part.discount)); }
  }
  // A note without the bill's id names it by number. Numbers restart each year, so it is the latest such bill up to the note's date.
  const byNumber = new Map(); for (const bill of bills) { const key = `${text(bill.BillSeries)}|${Number(bill.BillNo)}`; if (byNumber.has(key)) byNumber.get(key).push(bill); else byNumber.set(key, [bill]); }
  const named = (note) => (Number(note.BillNo) > 0 ? (byNumber.get(`${text(note.BillSeries)}|${Number(note.BillNo)}`) || []).filter((bill) => day(bill.BillDate) <= day(note.VDate)).sort((a, b) => (day(a.BillDate) < day(b.BillDate) ? 1 : -1))[0] : null);
  const ids = new Set(bills.map((bill) => String(bill._id))); const laterNotes = new Map(); const rows = [];
  const party = (code, name) => { const account = accounts.customers.get(code); return { code, name: text(account?.accountName, name) || code, areaCode: text(account?.areaCode), areaName: text(accounts.areas.get(text(account?.areaCode)), account?.areaName) }; };
  // Usually the bill already carries the reduction. A note imported from the Desktop software only names its bill, which stays in full.
  const linked = new Set(notes.filter((note) => note.salesInvoiceId || paise(named(note)?.CreditNoteAmount) > 0));
  for (const note of linked) if (day(note.VDate) > asOn) { const id = ids.has(String(note.salesInvoiceId)) ? String(note.salesInvoiceId) : note.salesInvoiceId ? "" : named(note)?._id; if (id) add(laterNotes, String(id), paise(note.NetAmount ?? note.amount)); }
  for (const bill of bills) {
    const id = String(bill._id); const net = paise(bill.NetAmount ?? bill.BillAmount) + (laterNotes.get(id) || 0); const settled = paise(bill.receiptAllocated) - (later.get(id) || 0); const company = masters.company(bill.CompanyCode, bill.CompanyName); const who = party(text(bill.PartyCode), text(bill.PartyName));
    rows.push({ id, kind: "Bill", ...who, areaCode: text(bill.AreaCode, who.areaCode), areaName: text(bill.AreaName, who.areaName), document: numbered(bill.BillSeries, bill.BillNo), date: day(bill.BillDate), due: day(bill.DueDate) || day(bill.BillDate), companyCode: company.code, companyName: company.name, salesmanCode: text(bill.SalesmanCode), salesmanName: text(bill.SalesmanName), original: paise(bill.OriginalNetAmount) || net, settled, balance: net - settled });
  }
  for (const note of notes) if (!linked.has(note) && day(note.VDate) <= asOn) { const company = masters.company(note.CompanyCode, note.CompanyName); const amount = paise(note.NetAmount ?? note.amount); rows.push({ id: String(note._id), kind: "Credit note", ...party(text(note.PartyCode), text(note.PartyName)), document: numbered(note.CreditNoteSeries, note.CreditNoteNo), date: day(note.VDate), due: day(note.VDate), companyCode: company.code, companyName: company.name, salesmanCode: text(note.SalesmanCode), salesmanName: text(note.SalesmanName), original: amount, settled: 0, balance: -amount }); }
  // An account that is in neither master counts once: a debit here, a credit with the suppliers.
  for (const opening of openings) if (accounts.ids.customers.has(String(opening.accountId)) || (!accounts.ids.suppliers.has(String(opening.accountId)) && opening.balanceType !== "Cr")) rows.push(openingRow(opening, party(text(opening.accountCode), text(opening.accountName)), later, masters, 1));
  for (const receipt of receipts) {
    // Settle Load and imported receipts follow their own rules, as in the receipt screens.
    if (!receipt.unadjusted || receipt.source === "SETTLE_LOAD" || receipt.imported || receipt.date > asOn) continue;
    if (receipt.returned && !(bounced.get(receipt.id) > asOn)) continue;
    rows.push({ id: receipt.id, kind: "Unallocated receipt", ...party(receipt.partyCode, receipt.partyName), document: receipt.document, date: receipt.date, due: receipt.date, companyCode: "", companyName: "", salesmanCode: receipt.salesmanCode, salesmanName: receipt.salesmanName, original: receipt.amount, settled: receipt.amount - receipt.unadjusted, balance: -receipt.unadjusted });
  }
  return rows.filter((row) => row.balance);
}

const openingRow = (opening, who, later, masters, sign) => {
  const side = (opening.balanceType === "Dr" ? 1 : -1) * sign; const company = opening.company ? masters.company(opening.company) : { code: "", name: "" }; const settled = paise(opening.allocatedAmount) - (later.get(String(opening._id)) || 0);
  return { id: String(opening._id), kind: "Opening", ...who, document: [text(opening.transactionType), numbered(opening.transactionSeries, opening.transactionNo)].filter(Boolean).join(" "), date: day(opening.date) || day(opening.postingDate), due: day(opening.date) || day(opening.postingDate), companyCode: company.code, companyName: company.name, salesmanCode: "", salesmanName: text(opening.salesman), original: paise(opening.originalAmount), settled, balance: side * (paise(opening.balanceAmount) - settled) };
};

export async function supplierBills(scope, asOn, masters, accounts) {
  const [bills, notes, openings, payments, bought] = await Promise.all([
    collection("T_Pur_Header").find({ ...scope, ...ACTIVE, invoiceDate: upTo(asOn) }, { projection: { invoiceDate: 1, vouSer: 1, vouNo: 1, invoiceNumber: 1, supplierCode: 1, supplierName: 1, company: 1, netAmt: 1, paymentAllocated: 1 } }).toArray(),
    collection("T_DebitNote_Header").find({ ...scope, ...ACTIVE, VDate: upTo(asOn) }, { projection: { items: 0, historicalSnapshot: 0 } }).toArray(),
    collection("T_OpeningTransaction").find({ ...scope, status: "POSTED", mode: "OPENING", ledgerOnly: { $ne: true }, postingDate: upTo(asOn) }).toArray(),
    collection("T_Payment").find({ ...scope, isActive: { $ne: false }, status: { $not: REVERSED } }).toArray(),
    collection("T_Pur_Header").distinct("supplierCode", scope),
  ]);
  // Expenses, salaries and bank charges are paid as well, but they are no advance to a supplier.
  const traders = new Set([...bought, ...notes.map((note) => note.SupplierCode), ...openings.map((opening) => opening.accountCode)].map((code) => text(code)));
  const supplies = (code) => { const account = accounts.suppliers.get(code); return Boolean(account) && (traders.has(code) || !text(account.accountGroup) || /creditor|supplier/i.test(text(account.accountGroup))) && !/bank|cash/i.test(text(account.accountGroup)); };
  const party = (code, name) => ({ code, name: text(accounts.suppliers.get(code)?.accountName, name) || code, areaCode: "", areaName: "" });
  const later = new Map(); const rows = []; const byNumber = new Map(bills.map((bill) => [`${text(bill.vouSer)}|${bill.vouNo}`, String(bill._id)])); const ids = new Set(byNumber.values());
  for (const payment of payments) {
    const parts = Array.isArray(payment.allocations) ? payment.allocations : []; const date = day(payment.vDate);
    if (date > asOn) { for (const part of parts) { const id = text(part.openingTransactionId, part.purchaseId) || byNumber.get(`${text(part.trnSeries)}|${text(part.voucherNo)}`); if (id) add(later, id, paise(part.allocatedAmount)); } continue; }
    // What the payment settles: the amount paid plus credit and less debit adjustments.
    const total = paise(payment.settlementAmount ?? payment.amount); const rest = total - parts.reduce((sum, part) => sum + paise(part.allocatedAmount), 0);
    if (rest > 0 && supplies(text(payment.partyCode)) && !/^desktop-/.test(text(payment.idempotencyKey))) rows.push({ id: String(payment._id), kind: "Unallocated payment", ...party(text(payment.partyCode), text(payment.partyName)), document: numbered(payment.vSeries, payment.vNo), invoiceNo: "", date, due: date, companyCode: "", companyName: "", original: total, settled: total - rest, returned: 0, balance: -rest });
  }
  const returned = new Map();
  for (const note of notes) {
    const id = ids.has(text(note.purchaseInvoiceId)) ? text(note.purchaseInvoiceId) : text(note.BillSeries) && Number(note.BillNo) ? byNumber.get(`${text(note.BillSeries)}|${text(note.BillNo)}`) : ""; const amount = paise(note.NetAmount ?? note.amount);
    if (id) add(returned, id, amount);
    else { const company = masters.company(note.CompanyCode, note.CompanyName); rows.push({ id: String(note._id), kind: "Debit note", ...party(text(note.SupplierCode), text(note.SupplierName)), document: numbered(note.DebitNoteSeries, note.DebitNoteNo), invoiceNo: "", date: day(note.VDate), due: day(note.VDate), companyCode: company.code, companyName: company.name, original: 0, settled: 0, returned: amount, balance: -amount }); }
  }
  for (const bill of bills) {
    const id = String(bill._id); const net = paise(bill.netAmt); const settled = paise(bill.paymentAllocated) - (later.get(id) || 0); const back = returned.get(id) || 0; const company = masters.company(bill.company);
    rows.push({ id, kind: "Bill", ...party(text(bill.supplierCode), text(bill.supplierName)), document: numbered(bill.vouSer, bill.vouNo), invoiceNo: text(bill.invoiceNumber), date: day(bill.invoiceDate), due: day(bill.invoiceDate), companyCode: company.code, companyName: company.name, original: net, settled, returned: back, balance: net - settled - back });
  }
  for (const opening of openings) if (accounts.ids.suppliers.has(String(opening.accountId)) || (!accounts.ids.customers.has(String(opening.accountId)) && opening.balanceType === "Cr")) rows.push({ ...openingRow(opening, party(text(opening.accountCode), text(opening.accountName)), later, masters, -1), invoiceNo: "", returned: 0 });
  return rows.filter((row) => row.balance);
}

/** The Other Account screen keeps an opening balance without posting it, so no ledger or bill holds it. */
async function unpostedOpenings(scope, accounts, customer, supplier) {
  const rows = [...(customer ? accounts.customers.values() : []), ...(supplier ? accounts.suppliers.values() : [])].filter((row) => Number(row.openingBal) && !/bank|cash|expense|income|capital|asset/i.test(text(row.accountGroup))); if (!rows.length) return [];
  const posted = new Set((await collection("T_OpeningTransaction").distinct("accountCode", { ...scope, status: "POSTED" })).map((code) => text(code))); const missing = rows.filter((row) => !posted.has(text(row.accountCode)));
  return missing.length ? [`${missing.length} ${missing.length === 1 ? "account has" : "accounts have"} an opening balance in the master that was never posted, so it is not in this report: ${missing.slice(0, 5).map((row) => `${text(row.accountName)} (${text(row.accountCode)}) ${rupees(paise(row.openingBal)).toFixed(2)} ${text(row.openingBalType) || "Dr"}`).join(", ")}${missing.length > 5 ? "…" : ""}`] : [];
}

const BUCKETS = [["notDue", "Not Due", -Infinity, 0], ["d30", "1 to 30 Days", 1, 30], ["d60", "31 to 60 Days", 31, 60], ["d90", "61 to 90 Days", 61, 90], ["over", "Over 90 Days", 91, Infinity]];
const bucketOf = (age) => BUCKETS.find(([, , from, to]) => age >= from && age <= to)[0];
const C = { code: column("code", "Code"), name: column("name", "Name", "text", NAME), kind: column("kind", "Type", "text", { medium: true }), document: column("document", "Bill No."), date: column("date", "Date", "date"), companyName: column("companyName", "Company", "text", { medium: true }), areaName: column("areaName", "Area", "text", { medium: true }), salesmanName: column("salesmanName", "Salesman", "text", { medium: true }) };

export async function duesReport({ slug, scope, filters }) {
  if (["collection-register", "salesman-collection", "receipt-allocation"].includes(slug)) return receiptsReport({ slug, scope, filters });
  const [masters, accounts] = await Promise.all([loadMasters(scope), accountsOf(scope)]); const asOn = filters.asOnDate || today(); const notices = [];
  if (slug === "credit-control") return creditControl({ scope, filters, masters, accounts });
  const customer = slug === "customer-ageing" || slug === "bill-outstanding"; const lists = (row) => (!filters.companyCode || row.companyCode === filters.companyCode) && [["partyCodes", "code"], ["supplierCodes", "code"], ["accountCodes", "code"], ["areaCodes", "areaCode"], ["salesmanCodes", "salesmanCode"]].every(([name, field]) => !filters[name]?.length || filters[name].includes(row[field]));
  notices.push(...await unpostedOpenings(scope, accounts, customer || (slug === "party-outstanding" && filters.partyKind !== "supplier"), !customer && filters.partyKind !== "customer"));
  if (slug === "party-outstanding") {
    const [receivable, payable] = await Promise.all([filters.partyKind === "supplier" ? [] : customerBills(scope, asOn, masters, accounts), filters.partyKind === "customer" ? [] : supplierBills(scope, asOn, masters, accounts)]);
    const rows = [...receivable.map((row) => ({ ...row, party: "Customer" })), ...payable.map((row) => ({ ...row, party: "Supplier", balance: -row.balance }))].filter(lists).sort(byText("name", "code", "date", "document"));
    const loose = (row) => row.kind.startsWith("Unallocated");
    return {
      columns: [C.code, C.name, column("party", "Party Type"), C.kind, C.document, C.date, money("original", "Original Amount", { total: false }), money("settled", "Settled", { total: false }), money("debit", "Receivable (Dr)"), money("credit", "Payable (Cr)"), money("unallocated", "Unallocated (Dr -, Cr +)"), C.companyName],
      rows: rows.map((row) => ({ groupKey: `${row.party}|${row.code || row.name}`, groupLabel: `${row.code} - ${row.name}`, code: row.code, name: row.name, party: row.party, kind: row.kind, document: row.document, date: row.date, original: rupees(row.original), settled: rupees(row.settled), debit: !loose(row) && row.balance > 0 ? rupees(row.balance) : 0, credit: !loose(row) && row.balance < 0 ? rupees(-row.balance) : 0, unallocated: loose(row) ? rupees(-row.balance) : 0, companyName: row.companyName })),
      groupKey: "groupKey", groupName: "Party", notices,
    };
  }
  const rows = (customer ? await customerBills(scope, asOn, masters, accounts) : await supplierBills(scope, asOn, masters, accounts)).filter(lists).map((row) => ({ ...row, age: days(filters.ageBy === "bill" || !customer ? row.date : row.due, asOn) }));
  if (filters.companyCode) notices.push(`${customer ? "Receipts" : "Payments"} without a bill and openings without a company are not in this result. Choose All Companies to see them.`);
  if (slug === "bill-outstanding" || slug === "bill-payables") {
    const columns = [C.code, C.name, C.kind, C.document, ...(customer ? [] : [column("invoiceNo", "Supplier Invoice")]), C.date, ...(customer ? [column("due", "Due Date", "date")] : []), column("age", customer && filters.ageBy !== "bill" ? "Days Overdue" : "Age (days)", "int", { total: false }), money("original", "Original Amount"), money("settled", customer ? "Received / Adjusted" : "Paid / Adjusted"), ...(customer ? [money("returned", "Credit Note")] : [money("returned", "Debit Note")]), money("due_", "Outstanding"), money("credit", "Unadjusted Credit"), money("net", "Net"), C.companyName, ...(customer ? [C.areaName, C.salesmanName] : [])];
    return { columns, rows: rows.sort(byText("name", "code", "date", "document")).map((row) => ({ ...row, groupKey: row.code || row.name, groupLabel: `${row.code} - ${row.name}`, age: Math.max(0, row.age), original: rupees(row.original), settled: rupees(row.settled), returned: rupees(customer ? (row.kind === "Bill" ? row.original - row.settled - row.balance : row.kind === "Credit note" ? row.original : 0) : row.returned), due_: rupees(Math.max(0, row.balance)), credit: rupees(Math.max(0, -row.balance)), net: rupees(row.balance), balance: undefined })), groupKey: "groupKey", groupName: customer ? "Customer" : "Supplier", notices };
  }
  // One line for each party, aged.
  const columns = [C.code, C.name, column("bills", "Open Bills", "int"), ...BUCKETS.map(([key, label]) => money(key, !customer || filters.ageBy === "bill" ? (key === "notDue" ? "Same Day" : label) : label)), money("due", "Total Outstanding"), money("credit", "Unadjusted Credit"), money("net", "Net"), ...(customer ? [C.areaName, C.salesmanName] : [])];
  const tally = new Tally(columns);
  for (const row of rows.sort(byText("name", "code"))) {
    const entry = tally.at(row.code || row.name, () => ({ code: row.code, name: row.name, areaName: row.areaName, salesmanName: row.salesmanName }));
    if (row.balance > 0) tally.add(entry, { bills: 1, [bucketOf(row.age)]: rupees(row.balance), due: rupees(row.balance), net: rupees(row.balance) }); else tally.add(entry, { credit: rupees(-row.balance), net: rupees(row.balance) });
  }
  return { columns, rows: tally.rows(), notices };
}

async function creditControl({ scope, filters, masters, accounts }) {
  const now = today(); const open = new Map();
  for (const row of await customerBills(scope, now, masters, accounts)) {
    const sum = open.get(row.code) || { due: 0, bills: 0, overdue: 0, credit: 0 }; if (row.balance > 0) { sum.due += row.balance; sum.bills += 1; if (row.due < now) sum.overdue += row.balance; } else sum.credit -= row.balance; open.set(row.code, sum);
  }
  const rows = [...accounts.customers.values()].filter((account) => account.isActive !== false && (!filters.partyCodes.length || filters.partyCodes.includes(text(account.accountCode))) && (!filters.areaCodes.length || filters.areaCodes.includes(text(account.areaCode)))).map((account) => {
    const code = text(account.accountCode); const sum = open.get(code) || { due: 0, bills: 0, overdue: 0, credit: 0 }; const limit = paise(account.creditAmt); const limitBills = Number(account.creditBills) || 0; const limitDays = Number(account.creditDays) || 0;
    // The same four rules that stop a credit bill from being saved.
    const problems = [/^yes$/i.test(text(account.blackListed)) && "Blacklisted", limit > 0 && sum.due > limit && "Over credit limit", limitBills > 0 && sum.bills >= limitBills && "Too many open bills", limitDays > 0 && sum.overdue > 0 && "Overdue bills"].filter(Boolean);
    return { code, name: text(account.accountName), areaName: text(accounts.areas.get(text(account.areaCode)), account.areaName), limit: rupees(limit), due: rupees(sum.due), overdue: rupees(sum.overdue), credit: rupees(sum.credit), available: limit > 0 ? rupees(limit - sum.due) : null, limitBills: limitBills || null, bills: sum.bills, limitDays: limitDays || null, state: problems.join(", ") || "OK", problem: problems.length > 0 };
  }).filter((row) => (filters.creditShow === "problem" ? row.problem : filters.creditShow === "open" ? row.due > 0 : true)).map(({ problem, ...row }) => row).sort(byText("name", "code"));
  return { columns: [C.code, C.name, column("state", "Credit Status", "text", { medium: true }), money("limit", "Credit Limit", { total: false }), money("due", "Outstanding"), money("available", "Limit Left", { total: false }), money("overdue", "Overdue"), money("credit", "Unadjusted Credit"), column("limitBills", "Bills Allowed", "int", { total: false }), column("bills", "Open Bills", "int"), column("limitDays", "Credit Days", "int", { total: false }), C.areaName], rows };
}

async function receiptsReport({ slug, scope, filters }) {
  const accounts = await accountsOf(scope); const wanted = (list, code) => !list?.length || list.includes(code);
  const receipts = (await loadReceipts(scope, { receiptDate: within(filters) })).filter((row) => wanted(filters.partyCodes, row.partyCode) && wanted(filters.salesmanCodes, row.salesmanCode) && (!filters.receiptMode || filters.receiptMode === "all" || row.way === filters.receiptMode));
  const nameOf = (receipt) => text(accounts.customers.get(receipt.partyCode)?.accountName, accounts.suppliers.get(receipt.partyCode)?.accountName, receipt.partyName); const discountOf = (receipt) => receipt.allocations.reduce((sum, part) => sum + part.discount, 0);
  const about = (receipt) => ({ date: receipt.date, document: receipt.document, partyCode: receipt.partyCode, partyName: nameOf(receipt), salesmanName: receipt.salesmanName });
  const head = [column("date", "Date", "date"), { ...C.document, label: "Receipt No." }, column("partyCode", "Party Code"), column("partyName", "Party Name", "text", NAME)];
  if (slug === "collection-register") return {
    columns: [...head, C.salesmanName, column("way", "Received By"), column("account", "Cash / Bank Account", "text", { medium: true }), column("chequeNo", "Cheque No."), column("chequeDate", "Cheque Date", "date"), column("drawer", "Party Bank"), column("load", "Load"), column("source", "Source"), money("amount", "Received"), money("returned", "Returned Cheque"), money("net", "Net Collected"), money("discount", "Discount"), column("status", "Status")],
    rows: receipts.map((receipt) => ({ ...about(receipt), way: WAYS[receipt.way], account: receipt.account, chequeNo: receipt.chequeNo, chequeDate: receipt.chequeDate, drawer: receipt.drawer, load: receipt.load, source: { SETTLE_LOAD: "Settle Load", DIRECT: "Receipt" }[receipt.source] || receipt.source, amount: rupees(receipt.amount), returned: receipt.returned ? rupees(receipt.amount) : 0, net: receipt.returned ? 0 : rupees(receipt.amount), discount: receipt.returned ? 0 : rupees(discountOf(receipt)), status: receipt.returned ? `Cheque returned${receipt.returnDate ? ` ${receipt.returnDate.split("-").reverse().join("/")}` : ""}` : "Received" })),
  };
  if (slug === "salesman-collection") {
    const columns = [column("salesmanCode", "Salesman Code"), { ...C.salesmanName, ...NAME, medium: false }, column("count", "Receipts", "int"), ...Object.entries(WAYS).map(([key, label]) => money(key, label)), money("amount", "Received"), money("returned", "Returned Cheque"), money("net", "Net Collected"), money("discount", "Discount")]; const tally = new Tally(columns);
    for (const receipt of receipts) tally.add(tally.at(receipt.salesmanCode || `name:${receipt.salesmanName}`, () => ({ salesmanCode: receipt.salesmanCode, salesmanName: receipt.salesmanName })), { count: 1, [receipt.way]: rupees(receipt.amount), amount: rupees(receipt.amount), returned: receipt.returned ? rupees(receipt.amount) : 0, net: receipt.returned ? 0 : rupees(receipt.amount), discount: receipt.returned ? 0 : rupees(discountOf(receipt)) });
    return { columns, rows: tally.rows().sort(byText("salesmanName", "salesmanCode")) };
  }
  // Applied + unallocated + returned always equals the amounts received.
  const rows = receipts.flatMap((receipt) => {
    if (receipt.returned) return [{ ...about(receipt), bill: "", billDate: "", applied: 0, discount: 0, unallocated: 0, returned: rupees(receipt.amount), status: "Cheque returned" }];
    const rest = receipt.amount - receipt.allocations.reduce((sum, part) => sum + part.received, 0);
    return [...receipt.allocations.map((part) => ({ ...about(receipt), bill: part.bill, billDate: part.date, applied: rupees(part.received), discount: rupees(part.discount), unallocated: 0, returned: 0, status: part.openingTransactionId ? "Opening bill" : part.unmatched ? "Bill not found" : "Allocated" })), ...(rest ? [{ ...about(receipt), bill: "", billDate: "", applied: 0, discount: 0, unallocated: rupees(rest), returned: 0, status: rest > 0 ? "Unallocated" : "Allocated above receipt" }] : [])];
  }).filter((row) => filters.allocationShow === "all" || (filters.allocationShow === "allocated" ? row.applied || row.discount : row.unallocated));
  return { columns: [...head, column("bill", "Bill No."), column("billDate", "Bill Date", "date"), money("applied", "Applied to Bill"), money("discount", "Discount"), money("unallocated", "Unallocated"), money("returned", "Returned Cheque"), column("status", "Status"), C.salesmanName], rows };
}
