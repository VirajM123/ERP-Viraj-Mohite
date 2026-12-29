// Receipts and cheques as several reports need them.
import { receiptVoucherSeries } from "../receiptIdentity.js";
import { collection, day, numbered, paise, text } from "./common.js";

/** Every receipt belongs to exactly one of these, so the parts always add up to the whole. */
export const receiptWay = (receipt) => {
  const way = `${text(receipt.receiptMode)} ${text(receipt.paymentMode)}`.toUpperCase(); const account = `${text(receipt.bankCashGroup)} ${text(receipt.bankCashName)} ${text(receipt.bankCash)}`.toUpperCase();
  if (/UPI|ONLINE|NEFT|IMPS|RTGS|TRANSFER|CARD/.test(way)) return "online";
  if (/CHEQUE|CHQ/.test(way) || text(receipt.chequeNo)) return "cheque";
  if (/CASH/.test(way) || /CASH/.test(account)) return "cash";
  return "online";
};
export const WAYS = { cash: "Cash", cheque: "Cheque", online: "Online / bank" };

/** receipt id → the date on which its cheque came back, for cheques that are returned now. */
export async function bouncedReceipts(scope) {
  const rows = await collection("T_ChequeInstrument").find({ ...scope, status: "BOUNCED" }, { projection: { sourceReceiptId: 1, returnDate: 1 } }).toArray();
  return new Map(rows.map((row) => [String(row.sourceReceiptId), day(row.returnDate)]));
}

export const allocationsOf = (receipt) => (Array.isArray(receipt.receiptBills) ? receipt.receiptBills : []).map((bill) => {
  // An imported receipt for more than its bill keeps the part that was really applied.
  const over = Boolean(bill.legacyOverAllocation); const entered = bill.nowAdjust === undefined || bill.nowAdjust === null || bill.nowAdjust === "";
  const received = paise(over || entered ? bill.appliedAmount : bill.nowAdjust); const discount = over ? 0 : paise(bill.discAmt);
  return {
    salesInvoiceId: text(bill.salesInvoiceId), openingTransactionId: text(bill.openingTransactionId), unmatched: Boolean(bill.legacyUnmatched), bill: numbered(bill.trnSeries, bill.trnNo), series: text(bill.trnSeries), number: text(bill.trnNo), date: day(bill.trnDate),
    received, discount, billAmount: paise(bill.amount),
  };
});

export async function loadReceipts(scope, query, { withReversed = false } = {}) {
  const [rows, bounced] = await Promise.all([collection("T_Receipt").find({ ...scope, isActive: { $ne: false }, ...(withReversed ? {} : { status: { $ne: "REVERSED" } }), ...query }).sort({ receiptDate: 1, rno: 1, _id: 1 }).toArray(), bouncedReceipts(scope)]);
  return rows.map((row) => ({
    id: String(row._id), date: day(row.receiptDate), series: receiptVoucherSeries(row) || "", number: row.rno ?? "", document: numbered(receiptVoucherSeries(row), row.rno), partyCode: text(row.partyId), partyName: text(row.partyName), salesmanCode: text(row.salesmanId), salesmanName: text(row.salesmanName, row.salesman) || "Unassigned",
    amount: paise(row.receiptAmount), unadjusted: paise(row.unadjustedAmount), way: receiptWay(row), account: text(row.bankCashName, row.bankCash), chequeNo: text(row.chequeNo), chequeDate: day(row.chequeDate), drawer: text(row.drawerBankName, row.drawerBank), load: numbered(row.loadSeries, row.loadNo), source: text(row.receiptSource), narration: text(row.narration), user: text(row.addUser),
    returned: bounced.has(String(row._id)), returnDate: bounced.get(String(row._id)) || "", imported: /^desktop-/.test(text(row.idempotencyKey)), allocations: allocationsOf(row),
  }));
}
