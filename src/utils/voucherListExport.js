import { writeListExcel, writeListPdf } from "./paymentListExport";

// Excel and PDF copies of the Receipt, Journal, Cheque Bounce, PDC Docket and
// Collection lists. They hold every row of the applied search and filters.
const amount = (value) => Math.round((Number(value) || 0) * 100) / 100;
const label = (series, number) => [series, number].filter(Boolean).join("-");
const isCancelled = (row) => /^(reversed|cancelled)$/i.test(row.status || "");

export const voucherStatus = (row) => isCancelled(row) ? "Cancelled" : "Posted";
export const docketStatus = (row) => isCancelled(row) ? "Cancelled"
  : ({ DRAFT: "Not presented", PRESENTED: "Presented", PARTIALLY_CLEARED: "Partly cleared", CLOSED: "Closed", CANCELLED: "Cancelled" }[String(row.documentStatus || "").toUpperCase()] || "Not verified");
export const missingReceipts = (row) => (row.bills || []).filter((bill) => !(bill.receiptId || bill.recVNo)).length;
export const collectionStatus = (row) => {
  if (isCancelled(row)) return "Cancelled";
  const missing = missingReceipts(row), total = (row.bills || []).length;
  return !missing ? "Receipts complete" : missing === total ? "Pending - without receipt" : `Pending - ${missing} of ${total} without receipt`;
};

// [heading, width, value of a row, "amount" when it is totalled]
const LISTS = {
  Receipt: { title: "Receipt List", file: "Receipt_List", columns: [
    ["Receipt No", 14, (r) => label(r.receiptSeries || r.billSeries, r.rno)], ["Date", 12, (r) => r.receiptDate],
    ["Party Code", 14, (r) => r.partyId], ["Party Name", 30, (r) => r.partyName], ["Bank/Cash", 20, (r) => r.bankCashName || r.bankCash],
    ["Mode", 14, (r) => r.receiptMode || r.paymentMode], ["Cheque / Reference No", 18, (r) => r.chequeNo || r.transactionNo || r.upiId], ["Cheque Date", 12, (r) => r.chequeDate],
    ["Amount", 15, (r) => amount(r.receiptAmount), "amount"], ["Status", 12, voucherStatus], ["Narration", 32, (r) => r.narration],
  ] },
  Journal: { title: "Journal Voucher List", file: "Journal_List", columns: [
    ["Voucher No", 12, (r) => r.vNo], ["Date", 12, (r) => r.vDate], ["Narration", 44, (r) => r.narration],
    ["Total Debit", 16, (r) => amount(r.totalDr), "amount"], ["Total Credit", 16, (r) => amount(r.totalCr), "amount"], ["Status", 12, voucherStatus],
  ] },
  ChequeBounce: { title: "Cheque Bounce List", file: "Cheque_Bounce_List", columns: [
    ["Bounce No", 14, (r) => label(r.trnSeries, r.chqBounceNo || r.trnNo)], ["Date", 12, (r) => r.chqBounceDate], ["Party Name", 30, (r) => r.partyName],
    ["Bank", 20, (r) => r.bankName], ["Cheque No", 14, (r) => r.chequeNo], ["Receipt No", 12, (r) => label(r.recSeries, r.receiptNo)],
    ["Cheque Amount", 15, (r) => amount(r.chequeAmt), "amount"], ["Charges", 12, (r) => amount(r.chqBounceCharges), "amount"], ["Status", 12, voucherStatus], ["Reason", 30, (r) => r.narration],
  ] },
  PDCDocket: { title: "PDC Docket List", file: "PDC_Docket_List", columns: [
    ["Docket No", 14, (r) => label(r.docSeries, r.docVNo)], ["Deposit Date", 12, (r) => r.depositDate], ["Presented Date", 14, (r) => r.presentedDate],
    ["House Bank", 26, (r) => r.houseBankName || r.houseBank], ["Clearing Type", 16, (r) => r.clearingType], ["Cheques", 9, (r) => (r.cheques || []).length],
    ["Amount", 15, (r) => amount(r.totalAmount ?? (r.cheques || []).reduce((sum, row) => sum + Number(row.amount || 0), 0)), "amount"], ["Status", 16, docketStatus],
  ] },
  Collection: { title: "Collection Voucher List", file: "Collection_List", columns: [
    ["Voucher No", 12, (r) => r.colVNo], ["Date", 12, (r) => r.collectionDate], ["Type", 16, (r) => r.collectionType], ["Bills", 8, (r) => (r.bills || []).length],
    ["Cash", 14, (r) => amount(r.totalCashCollection), "amount"], ["Cheque", 14, (r) => amount(r.totalChequeCollection), "amount"], ["Total", 15, (r) => amount(r.totalCollectionAmount), "amount"],
    ["Status", 30, collectionStatus], ["Narration", 32, (r) => r.narration],
  ] },
};

// Cancelled vouchers are listed with their status and left out of the totals.
export const voucherExportTable = (kind, vouchers) => {
  const list = [["SrNo", 6, null], ...LISTS[kind].columns];
  const rows = vouchers.map((voucher, index) => list.map(([, , value]) => (value ? value(voucher) ?? "" : index + 1)));
  const total = list.map(([, , , kindOfValue], column) => (kindOfValue ? amount(rows.reduce((sum, row, index) => sum + (isCancelled(vouchers[index]) ? 0 : row[column]), 0)) : ""));
  total[list.findIndex(([, , , kindOfValue]) => kindOfValue) - 1] = "Total";
  return { columns: list.map(([heading, width, , kindOfValue]) => ({ label: heading, width, amount: Boolean(kindOfValue) })), labels: list.map(([heading]) => heading), rows, total };
};

export const exportVouchers = (kind, format, vouchers, date, firmName = "") => {
  const { title, file } = LISTS[kind], table = voucherExportTable(kind, vouchers);
  return format === "excel" ? writeListExcel(table, title.slice(0, 31), `${file}_${date}`) : writeListPdf(table, title, `${file}_${date}`, firmName);
};
