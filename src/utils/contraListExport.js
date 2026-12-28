import { writeListExcel, writeListPdf } from "./paymentListExport";
import { voucherStatus } from "./voucherListExport";

// Excel and PDF copies of the Contra list for the applied search and filters.
const columns = [
  { label: "SrNo", width: 6 },
  { label: "Voucher No", width: 12 },
  { label: "Date", width: 12 },
  { label: "Transaction Type", width: 20 },
  { label: "From Account (Cr)", width: 30 },
  { label: "To Account (Dr)", width: 30 },
  { label: "Amount", width: 15, amount: true },
  { label: "Status", width: 12 },
  { label: "Narration", width: 36 },
];
const amount = (value) => Math.round((Number(value) || 0) * 100) / 100;

export const contraExportTable = (vouchers) => {
  const rows = vouchers.map((voucher, index) => [
    index + 1, voucher.tranVNo || "", voucher.transactionDate || "", voucher.transactionType || "",
    voucher.creditAccountName || voucher.creditAccountCode || "", voucher.debitAccountName || voucher.debitAccountCode || "",
    amount(voucher.amount), voucherStatus(voucher), voucher.narration || "",
  ]);
  // Cancelled vouchers are listed with their status and left out of the total.
  const total = amount(rows.reduce((sum, row) => sum + (row[7] === "Cancelled" ? 0 : row[6]), 0));
  return { labels: columns.map(({ label }) => label), rows, total: ["", "", "", "", "", "Total", total, "", ""] };
};

export const exportContraToExcel = (vouchers, date) =>
  writeListExcel({ columns, ...contraExportTable(vouchers) }, "Contra", `Contra_List_${date}`);
export const exportContraToPdf = (vouchers, date, firmName = "") =>
  writeListPdf({ columns, ...contraExportTable(vouchers) }, "Contra List", `Contra_List_${date}`, firmName);
