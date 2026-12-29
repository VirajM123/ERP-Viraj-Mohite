// Load, dispatch and settlement reports. Each bill of a load is counted once.
import mongoose from "mongoose";
import { NAME, Tally, byText, collection, column, day, itemsOf, loadMasters, money, numbered, paise, qty, readItem, rupees, text, within } from "./common.js";
import { WAYS, loadReceipts, receiptWay } from "./receipts.js";

const pick = (bill, ...keys) => text(...keys.map((key) => bill?.[key]));
const isCancelled = (bill, sale) => (sale ? sale.IsBillCancelled === true || /^cancelled$/i.test(text(sale.BillStatus)) : bill.invoiceAction === "CANCEL_INVOICE");
const isRemoved = (bill) => bill.cancel === "Y" || /^cancelled$/i.test(text(bill.status));
// A credit note lowers the saved net amount of its bill; the original total stays beside it.
const totals = (bill, sale) => {
  const credit = paise(sale?.CreditNoteAmount); const net = sale ? paise(sale.NetAmount ?? sale.BillAmount) : paise(pick(bill, "originalBillAmount", "billAmount", "Amount", "BillAmount"));
  const original = sale ? paise(sale.OriginalNetAmount) || net + credit : net;
  return { original, credit: original - net, net };
};

async function readLoads(scope, filters, auth) {
  const query = { DistributorId: scope.distributorId, FirmId: scope.firmId, IsCancelled: { $ne: true }, LoadDate: within(filters), ...(filters.loadSeries ? { LoadSeries: filters.loadSeries } : {}), ...(filters.loadNo ? { LoadNo: Number(filters.loadNo) } : {}) };
  const loads = await collection("T_Load_Header").find(query).sort({ LoadDate: 1, LoadSeries: 1, LoadNo: 1, _id: 1 }).toArray();
  const numbers = [...new Set(loads.map((load) => String(load.LoadNo)))];
  const settlements = numbers.length ? await collection("T_SettleLoad").find({ ...scope, isActive: true, loadNo: { $in: numbers } }).toArray() : [];
  // Load numbers can restart, so the load date decides between settlements of the same number.
  const settlementOf = (load) => { const same = settlements.filter((row) => text(row.loadSeries) === text(load.LoadSeries) && text(row.loadNo) === String(load.LoadNo)); return same.find((row) => day(row.loadDate) === day(load.LoadDate)) || (same.length === 1 && !day(same[0].loadDate) ? same[0] : undefined); };
  const list = loads.map((load) => { const settlement = settlementOf(load); return { load, settlement, saved: settlement?.bills?.length ? settlement.bills : load.Bills || [] }; });
  const all = list.flatMap((entry) => entry.saved); const ids = all.map((bill) => pick(bill, "SalesBillId", "salesBillId")).filter((id) => mongoose.isObjectIdOrHexString(id)).map((id) => new mongoose.Types.ObjectId(id));
  const loose = [...new Set(all.filter((bill) => !pick(bill, "SalesBillId", "salesBillId")).map((bill) => Number(pick(bill, "billNo", "BillNo"))).filter(Boolean))];
  const own = auth.role === "SALESMAN" ? { SalesmanCode: auth.salesmanCode || "__UNASSIGNED__" } : {};
  const sales = ids.length || loose.length ? await collection("T_Sal_Header").find({ ...scope, ...own, $or: [{ _id: { $in: ids } }, { BillNo: { $in: loose } }] }, { projection: { historicalSnapshot: 0 } }).toArray() : [];
  const byId = new Map(sales.map((sale) => [String(sale._id), sale])); const byNumber = new Map(); sales.forEach((sale) => { const key = `${text(sale.BillSeries)}|${sale.BillNo}`; byNumber.set(key, [...(byNumber.get(key) || []), sale]); });
  const saleOf = (bill) => {
    const id = pick(bill, "SalesBillId", "salesBillId"); if (id) return byId.get(id);
    const date = day(pick(bill, "billDate", "BillDate")); const party = pick(bill, "partyCode", "PartyCode");
    const same = (byNumber.get(`${pick(bill, "billSeries", "BillSeries", "Series")}|${pick(bill, "billNo", "BillNo")}`) || []).filter((sale) => (!date || day(sale.BillDate) === date) && (!party || text(sale.PartyCode) === party));
    return same.length === 1 ? same[0] : undefined;
  };
  for (const entry of list) {
    const seen = new Set();
    entry.bills = entry.saved.map((bill) => {
      const sale = saleOf(bill); const document = numbered(pick(bill, "billSeries", "BillSeries", "Series") || sale?.BillSeries, pick(bill, "billNo", "BillNo") || sale?.BillNo);
      return { bill, sale, id: sale ? String(sale._id) : pick(bill, "SalesBillId", "salesBillId") || `${document}|${pick(bill, "billDate", "BillDate")}`, document, date: day(text(pick(bill, "billDate", "BillDate"), sale?.BillDate)), partyCode: text(pick(bill, "partyCode", "PartyCode"), sale?.PartyCode), partyName: text(sale?.PartyName, pick(bill, "partyName", "PartyName")), type: text(pick(bill, "billType", "BillType"), sale?.BillType), cancelled: isCancelled(bill, sale), removed: isRemoved(bill), ...totals(bill, sale) };
    }).filter((bill) => (auth.role !== "SALESMAN" || bill.sale) && !seen.has(bill.id) && seen.add(bill.id));
  }
  return { list: list.filter((entry) => auth.role !== "SALESMAN" || entry.bills.length), missing: list.flatMap((entry) => entry.bills).filter((bill) => !bill.sale).map((bill) => bill.document) };
}

const about = ({ load, settlement }) => ({ date: day(load.LoadDate), load: numbered(load.LoadSeries, load.LoadNo), companyName: text(load.CompanyName, load.CompanyCode), vehicle: text(load.VehicleNo), delivery: text(load.DeliveryBoyName, load.DeliveryBy), salesmanName: text(load.SalesmanName, (load.SelectedSalesmen || []).map((row) => text(row?.name, row?.salesmanName, typeof row === "string" ? row : "")).filter(Boolean).join(", ")), status: settlement ? text(settlement.status) || "Settled" : "Not settled", narration: text(settlement?.narration, load.Narration) });
const LOAD = [column("load", "Load No.", "text", { pin: true }), column("date", "Load Date", "date")];
const PEOPLE = [column("vehicle", "Vehicle"), column("delivery", "Delivery Person", "text", { medium: true }), column("salesmanName", "Salesman", "text", { medium: true })];

export async function loadReport({ slug, scope, filters, auth }) {
  if (slug === "load-settlement" || slug === "load-settlement-collection") return settlements({ slug, scope, filters });
  const { list, missing } = await readLoads(scope, filters, auth); const notices = missing.length ? [`${missing.length} loaded ${missing.length === 1 ? "bill" : "bills"} cannot be matched to a saved invoice, so the amounts kept with the load are used: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? "…" : ""}`] : [];
  if (slug === "load-dispatch") {
    const columns = [...LOAD, column("companyName", "Company", "text", { medium: true }), ...PEOPLE, column("bills", "Bills", "int"), column("parties", "Parties", "int"), money("amount", "Load Amount"), column("status", "Status"), column("narration", "Narration", "text", { medium: true, startHidden: true })];
    const wanted = filters.companyCode;
    return { columns, notices, rows: list.filter(({ load }) => !wanted || text(load.CompanyCode) === wanted).map((entry) => ({ ...about(entry), status: text(entry.load.Status) || about(entry).status, bills: Number(entry.load.TotalBills || entry.load.LoadSummary?.totalBills) || entry.bills.length, parties: Number(entry.load.TotalParties || entry.load.LoadSummary?.totalParties) || new Set(entry.bills.map((bill) => bill.partyCode)).size, amount: rupees(paise(entry.load.TotalAmount || entry.load.LoadSummary?.totalAmount)) })) };
  }
  if (slug === "load-bill-summary") {
    const pair = (key, label) => [column(`${key}Bills`, `${label} Bills`, "int"), money(`${key}Amount`, `${label} Amt`)];
    const columns = [...LOAD, ...PEOPLE, column("totalBills", "Total Bills", "int"), money("totalAmount", "Total Amt"), ...pair("cash", "Cash"), ...pair("credit", "Credit"), ...pair("cancelled", "Cancelled"), ...pair("removed", "Removed"), money("creditNote", "Credit Note"), ...pair("received", "Collected"), ...pair("pending", "Pending"), column("status", "Settlement"), column("narration", "Narration", "text", { medium: true, startHidden: true })];
    const tally = new Tally(columns);
    list.forEach((entry, index) => {
      const row = tally.at(index, () => about(entry)); const add = (key, amount) => tally.add(row, { [`${key}Bills`]: 1, [`${key}Amount`]: rupees(amount) });
      for (const bill of entry.bills) {
        // Every bill is cash, credit, cancelled or removed, so those four add up to the total.
        add("total", bill.original); add(bill.cancelled ? "cancelled" : bill.removed ? "removed" : /cash/i.test(bill.type) ? "cash" : "credit", bill.original);
        if (bill.cancelled || bill.removed) continue;
        tally.add(row, { creditNote: rupees(bill.credit) });
        const received = paise(bill.bill.receiptAmount ?? bill.bill.ReceiptAmount); const pending = bill.bill.pending === "Y" ? paise(bill.bill.pendingAmount ?? bill.bill.billAmount) : 0;
        if (received) add("received", received); if (pending) add("pending", pending);
      }
    });
    return { columns, rows: tally.rows(), notices };
  }
  if (slug === "load-collection") {
    const bills = list.flatMap((entry) => entry.bills); const ids = [...new Set(bills.map((bill) => bill.id))]; const numbers = [...new Set(bills.map((bill) => text(bill.sale?.BillNo ?? bill.bill.billNo)))];
    const receipts = ids.length ? await loadReceipts(scope, { $or: [{ "receiptBills.salesInvoiceId": { $in: ids } }, { "receiptBills.trnNo": { $in: [...numbers, ...numbers.map(Number).filter(Number.isFinite)] } }] }) : [];
    const received = new Map(); const known = new Set(ids); const byNumber = new Map(); bills.forEach((bill) => { const key = `${text(bill.sale?.BillSeries)}|${bill.sale?.BillNo}|${bill.date}`; byNumber.set(key, bill.id); });
    for (const receipt of receipts) for (const part of receipt.allocations) {
      if (part.openingTransactionId || part.unmatched) continue;
      // Bill numbers restart every year, so an older receipt without the bill's id is matched by its date as well.
      const id = part.salesInvoiceId || byNumber.get(`${part.series}|${part.number}|${part.date}`); if (!known.has(id)) continue;
      const sum = received.get(id) || { cash: 0, cheque: 0, online: 0, discount: 0, returned: 0, receipts: new Set(), users: new Set() };
      if (receipt.returned) sum.returned += part.received; else { sum[receipt.way] += part.received; sum.discount += part.discount; }
      sum.receipts.add(receipt.document); if (receipt.user) sum.users.add(receipt.user); received.set(id, sum);
    }
    const columns = [column("document", "Bill No.", "text", { pin: true }), column("billDate", "Bill Date", "date"), column("partyCode", "Party Code"), column("partyName", "Party Name", "text", { wide: true }), column("type", "Bill Type"), money("bill", "Bill Amount"), money("creditNote", "Credit Note"), money("net", "Net Bill"), money("cash", "Cash"), money("cheque", "Cheque"), money("online", "Online / Bank"), money("discount", "Discount"), money("pending", "Pending"), money("returned", "Returned Cheque"), column("state", "Status"), column("receipts", "Receipt No."), column("users", "Received By")];
    const rows = list.flatMap((entry) => entry.bills.map((bill) => {
      const sum = received.get(bill.id) || { cash: 0, cheque: 0, online: 0, discount: 0, returned: 0, receipts: new Set(), users: new Set() }; const out = bill.cancelled; const net = out ? 0 : bill.net;
      return { groupKey: String(entry.load._id), groupLabel: `Load ${numbered(entry.load.LoadSeries, entry.load.LoadNo)} | ${day(entry.load.LoadDate).split("-").reverse().join("/")}${about(entry).vehicle ? ` | ${about(entry).vehicle}` : ""}`, document: bill.document, billDate: bill.date, partyCode: bill.partyCode, partyName: bill.partyName, type: bill.type, bill: out ? 0 : rupees(bill.original), creditNote: out ? 0 : rupees(bill.credit), net: rupees(net), ...Object.fromEntries(["cash", "cheque", "online", "discount", "returned"].map((key) => [key, rupees(sum[key])])), pending: rupees(net - sum.cash - sum.cheque - sum.online - sum.discount), state: out ? "Cancelled" : bill.removed ? "Removed from load" : "Active", receipts: [...sum.receipts].join(", "), users: [...sum.users].join(", ") };
    }));
    return { columns, rows, groupKey: "groupKey", groupName: "Load", notices };
  }
  // load-cancel: what was loaded, delivered and came back, product by product.
  const masters = await loadMasters(scope);
  const columns = [column("document", "Bill No."), column("billDate", "Bill Date", "date"), column("partyName", "Party Name", "text", { wide: true }), column("salesmanName", "Salesman", "text", { medium: true }), column("productCode", "Product Code"), column("productName", "Product Name", "text", NAME), column("hsn", "HSN", "text", { startHidden: true }), qty("loaded", "Loaded Qty"), qty("loadedFree", "Loaded Free"), qty("delivered", "Delivered Qty"), qty("deliveredFree", "Delivered Free"), qty("back", "Returned / Cancelled"), qty("backFree", "Returned Free"), column("state", "Status")];
  let unknown = 0;
  const rows = list.flatMap((entry) => entry.bills.filter((bill) => bill.cancelled || !bill.removed).flatMap((bill) => {
    const snapshot = [bill.bill.loadedItems, bill.bill.items, bill.bill.Items].find((items) => Array.isArray(items) && items.length); const products = new Map(); if (!snapshot) unknown += 1;
    const add = (items, side) => items.forEach((item) => { const line = readItem(item); if (!line.productCode) return; const row = products.get(line.productCode) || { line, loaded: 0, loadedFree: 0, delivered: 0, deliveredFree: 0 }; row[side] += line.baseQty; row[`${side}Free`] += line.baseFree; products.set(line.productCode, row); });
    const now = bill.sale ? itemsOf(bill.sale) : []; add(snapshot || now, "loaded"); if (!bill.cancelled) add(now, "delivered");
    return [...products].map(([productCode, row]) => { const master = masters.find(productCode, text(bill.sale?.CompanyCode)); return { groupKey: String(entry.load._id), groupLabel: `Load ${numbered(entry.load.LoadSeries, entry.load.LoadNo)} | ${day(entry.load.LoadDate).split("-").reverse().join("/")}`, document: bill.document, billDate: bill.date, partyName: bill.partyName, salesmanName: text(bill.sale?.SalesmanName, pick(bill.bill, "salesman", "SalesmanName")), productCode, productName: master?.productName || row.line.productName, hsn: text(master?.hsn), loaded: row.loaded, loadedFree: row.loadedFree, delivered: row.delivered, deliveredFree: row.deliveredFree, back: row.loaded - row.delivered, backFree: row.loadedFree - row.deliveredFree, state: bill.cancelled ? "Bill cancelled" : row.loaded - row.delivered || row.loadedFree - row.deliveredFree ? "Changed" : "Delivered" }; });
  }));
  if (unknown) notices.push(`${unknown} ${unknown === 1 ? "bill has" : "bills have"} no saved list of loaded goods. The quantities of the saved bill are shown as loaded.`);
  return { columns, rows, groupKey: "groupKey", groupName: "Load", notices };
}

async function settlements({ slug, scope, filters }) {
  const collected = slug === "load-settlement-collection";
  const rows = await collection("T_SettleLoad").find({ ...scope, isActive: { $ne: false }, settlementDate: within(filters), ...(filters.loadSeries ? { loadSeries: filters.loadSeries } : {}), ...(filters.loadNo ? { loadNo: filters.loadNo } : {}) }).sort({ settlementDate: 1, loadSeries: 1, loadNo: 1, _id: 1 }).toArray();
  const columns = [column("load", "Load No.", "text", { pin: true }), column("date", "Load Date", "date"), column("settled", "Settled On", "date"), column("bills", "Bills", "int"), money("amount", "Bill Amount"), ...(collected ? Object.entries(WAYS).map(([key, label]) => money(key, label)) : []), money("received", collected ? "Total Collected" : "Collected"), money("pending", "Pending"), column("cancelled", "Cancelled Bills", "int"), column("status", "Status"), column("narration", "Narration", "text", { medium: true })];
  const odd = [];
  const list = rows.map((row) => {
    const parts = { cash: 0, cheque: 0, online: 0 }; for (const bill of row.bills || []) { const amount = paise(bill.receiptAmount); if (amount) parts[receiptWay({ receiptMode: text(bill.receiptMode, bill.receiptType), bankCash: bill.bankCash, bankCashName: bill.bankCashName, chequeNo: bill.chequeNo })] += amount; }
    const received = paise(row.totalReceiptAmount); if (collected && parts.cash + parts.cheque + parts.online !== received) odd.push(numbered(row.loadSeries, row.loadNo));
    return { load: numbered(row.loadSeries, row.loadNo), date: day(row.loadDate), settled: day(row.settlementDate), bills: Number(row.totalBills) || (row.bills || []).length, amount: rupees(paise(row.totalAmount)), ...Object.fromEntries(Object.entries(parts).map(([key, value]) => [key, rupees(value)])), received: rupees(received), pending: rupees(paise(row.totalPendingAmount)), cancelled: Number(row.totalCancelBills) || 0, status: text(row.status), narration: text(row.narration) };
  });
  return { columns, rows: list.sort(byText("settled", "load")), notices: odd.length ? [`The saved collection total differs from the bills of ${odd.length} ${odd.length === 1 ? "load" : "loads"}: ${odd.slice(0, 10).join(", ")}`] : [] };
}
