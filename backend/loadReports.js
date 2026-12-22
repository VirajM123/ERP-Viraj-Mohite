const value = (item, ...keys) => {
  for (const key of keys) if (item?.[key] !== undefined && item[key] !== null && item[key] !== "") return item[key];
  return "";
};
const number = (v) => Number.isFinite(Number(v)) ? Number(v) : 0;
const key = (series, no) => `${String(series || "").trim().toUpperCase()}|${String(no || "").trim()}`;
const billKey = (b) => key(value(b, "billSeries", "BillSeries", "Series"), value(b, "billNo", "BillNo"));
const hasRemovalFlag = (bill) => bill.cancel === "Y" || /^cancelled$/i.test(bill.status || "");
const isCancelled = (bill, sale) => sale
  ? sale.IsBillCancelled === true || /^cancelled$/i.test(sale.BillStatus || "")
  : bill.invoiceAction === "CANCEL_INVOICE";
const billAmount = (bill, sale = {}) => number(
  sale.NetAmount ?? sale.netAmount ?? sale.BillAmount ?? sale.billAmount ??
  value(bill, "originalBillAmount", "billAmount", "Amount", "BillAmount")
);

export function buildLoadReports({ type, loads = [], settlements = [], sales = [], receipts = [], products = [], accounts = [] }) {
  const salesById = new Map(sales.filter((sale) => sale._id).map((sale) => [String(sale._id), sale]));
  const salesByKey = new Map();
  for (const sale of sales) {
    const reference = billKey(sale);
    const matches = salesByKey.get(reference) ?? [];
    matches.push(sale);
    salesByKey.set(reference, matches);
  }
  const findSale = (bill) => {
    const invoiceId = value(bill, "SalesBillId", "salesBillId");
    if (invoiceId) return salesById.get(String(invoiceId));
    const date = value(bill, "billDate", "BillDate");
    const party = value(bill, "partyCode", "PartyCode");
    const matches = (salesByKey.get(billKey(bill)) ?? []).filter((sale) =>
      (!date || sale.BillDate === date) && (!party || sale.PartyCode === party));
    return matches.length === 1 ? matches[0] : undefined;
  };
  const settlementByKey = new Map(settlements.map((s) => [key(s.loadSeries, s.loadNo), s]));
  const productByCode = new Map(products.map((p) => [String(p.productCode || "").trim(), p]));
  const accountByCode = new Map(accounts.map((p) => [String(p.accountCode || "").trim(), p]));
  const rows = [];
  for (const load of loads) {
    const settlement = settlementByKey.get(key(load.LoadSeries, load.LoadNo));
    const bills = settlement?.bills?.length ? settlement.bills : (load.Bills || []);
    if (type === "summary") {
      const row = { loadSeries: load.LoadSeries || "", loadNo: load.LoadNo, loadDate: load.LoadDate || "", totalBill: bills.length, totalBillAmt: 0, cashBill: 0, cashBillAmt: 0, creditBill: 0, creditBillAmt: 0, adjustBill: 0, adjustBillAmt: 0, pendingBill: 0, pendingBillAmt: 0, cancelBill: 0, cancelBillAmt: 0, recBill: 0, recBillAmt: 0, narration: settlement?.narration || load.Narration || "" };
      for (const bill of bills) {
        const sale = findSale(bill);
        const amt = billAmount(bill, sale);
        const received = number(value(bill, "receiptAmount", "ReceiptAmount"));
        row.totalBillAmt += amt;
        if (isCancelled(bill, sale)) { row.cancelBill++; row.cancelBillAmt += amt; continue; }
        if (hasRemovalFlag(bill)) continue;
        if (String(value(bill, "billType", "BillType")).toLowerCase() === "cash") { row.cashBill++; row.cashBillAmt += amt; }
        else { row.creditBill++; row.creditBillAmt += amt; }
        if (received > 0) { row.recBill++; row.recBillAmt += received; }
        else if (bill.adjust === "Y") { row.adjustBill++; row.adjustBillAmt += amt; }
        if (bill.pending === "Y") { row.pendingBill++; row.pendingBillAmt += number(value(bill, "pendingAmount", "billAmount", "Amount")); }
      }
      rows.push(row);
      continue;
    }
    for (const bill of bills) {
      const matchedSale = findSale(bill);
      const sale = matchedSale || {};
      const cancelled = isCancelled(bill, matchedSale);
      const inactiveCollection = cancelled || hasRemovalFlag(bill);
      const partyCode = value(bill, "partyCode", "PartyCode") || sale.PartyCode || "";
      const party = accountByCode.get(String(partyCode).trim()) || {};
      const base = { billDate: value(bill, "billDate", "BillDate") || sale.BillDate || "", billSeries: value(bill, "billSeries", "BillSeries", "Series"), billNo: value(bill, "billNo", "BillNo"), partyCode, partyName: party.accountName || value(bill, "partyName", "PartyName") || sale.PartyName || "" };
      if (type === "cancel") {
        if (inactiveCollection && !cancelled) continue;
        const loadedItems = value(bill, "loadedItems", "items", "Items");
        const snapshot = Array.isArray(loadedItems) ? loadedItems : null;
        const detailItems = new Map();
        for (const item of [...(snapshot || []), ...(sale.items || [])]) {
          const code = String(value(item, "productCode", "ProductCode", "productId", "ProdCode")).trim();
          if (code && !detailItems.has(code)) detailItems.set(code, item);
        }
        for (const item of detailItems.values()) {
          const code = String(value(item, "productCode", "ProductCode", "productId", "ProdCode")).trim();
          const master = productByCode.get(code) || {};
          const sumQty = (items) => items.filter((i) => String(value(i, "productCode", "ProductCode", "productId", "ProdCode")).trim() === code).reduce((sum, i) => sum + number(value(i, "qty", "Qty", "quantity")), 0);
          const delivered = cancelled ? 0 : sumQty(sale.items || []);
          const loadQty = snapshot ? sumQty(snapshot) : null;
          rows.push({ ...base, productCode: code, productName: master.productName || value(item, "productName", "ProductName", "product"), localProduct: value(master, "localProduct", "localProductName"), hsn: value(master, "hsn", "hsnCode") || value(item, "hsn", "HSNCode"), salesmanCode: sale.SalesmanCode || "", salesmanName: sale.SalesmanName || value(bill, "salesman", "SalesmanName"), loadQty, deliverQty: delivered, cancelQty: loadQty === null ? null : Math.max(0, loadQty - delivered) });
        }
        continue;
      }
      const matching = (inactiveCollection ? [] : receipts).flatMap((receipt) => {
        const allocations = Array.isArray(receipt.receiptBills) ? receipt.receiptBills : [];
        const allocation = allocations.find((a) => key(a.trnSeries, a.trnNo) === billKey(bill));
        if (allocation) return [{ receipt, amount: number(value(allocation, "appliedAmount", "nowAdjust", "adjustAmt")) }];
        return billKey(receipt) === billKey(bill) ? [{ receipt, amount: number(receipt.receiptAmount) }] : [];
      });
      let cash = 0, cheque = 0, online = 0;
      for (const { receipt, amount } of matching) {
        const mode = `${receipt.receiptMode || ""} ${receipt.bankCash || ""} ${receipt.bankCashGroup || ""}`.toUpperCase();
        if (/UPI|ONLINE|NEFT|IMPS|RTGS/.test(mode)) online += amount;
        else if (/CASH/.test(mode)) cash += amount;
        else if (/CHEQUE|BANK/.test(mode) || receipt.chequeNo) cheque += amount;
      }
      const amt = billAmount(bill, sale);
      rows.push({ ...base, billAmount: amt, adjustedAmount: null, finalAmount: inactiveCollection ? 0 : amt, cash, cheque, online, receiptSeries: matching.map(({ receipt }) => receipt.receiptSeries || "").filter(Boolean).join(", "), receiptNo: matching.map(({ receipt }) => receipt.rno || "").filter(Boolean).join(", "), creditAmt: null, pendingAmount: inactiveCollection ? 0 : Math.max(0, amt - matching.reduce((sum, entry) => sum + entry.amount, 0)), billType: value(bill, "billType", "BillType") || sale.BillType || "", cashierName: matching.map(({ receipt }) => receipt.addUser || "").filter(Boolean).join(", "), currentOs: null, ledgerOs: null });
    }
  }
  return rows.map((row, index) => ({ sr: index + 1, ...row }));
}
