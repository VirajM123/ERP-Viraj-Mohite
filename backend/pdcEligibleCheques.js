import { receiptVoucherSeries } from "./receiptIdentity.js";
import { financialYearFor } from "./businessDate.js";
import { receiptHasCheque } from "./chequeReceiptLifecycle.js";

const clean = (value) => String(value ?? "").trim().toLowerCase();

// Older dockets did not save a receipt ID. Their receipt number and cheque
// number are the best available link; do not rely on cheque number alone.
export const docketRowMatchesReceipt = (row, receipt) => {
  if (row.receiptId) return String(row.receiptId) === String(receipt._id);
  return Boolean(String(row.receiptNo || "").trim() && String(row.chequeNo || "").trim()) &&
    String(row.receiptNo).trim() === String(receipt.rno || "").trim() &&
    clean(row.chequeNo) === clean(receipt.chequeNo) &&
    !chequesFromDifferentYears(row.chequeDate, receipt.chequeDate);
};

// Receipt numbers restart each financial year. A missing or unreadable cheque
// date proves nothing, so such a row still counts as this receipt.
const chequesFromDifferentYears = (first, second) => {
  try {
    const dates = [first, second].map(normalizePdcChequeDate);
    return dates.every(Boolean) && financialYearFor(dates[0]) !== financialYearFor(dates[1]);
  } catch { return false; }
};

export const receiptUsedInDockets = (receipt, dockets, excludeDocketId = "") =>
  dockets.some((docket) => String(docket._id) !== String(excludeDocketId) &&
    docket.status !== "REVERSED" && (docket.cheques || []).some((row) => docketRowMatchesReceipt(row, receipt)));

export const normalizePdcChequeDate = (value) => {
  const rawValue = String(value ?? "").trim();
  if (!rawValue) return "";

  const isoMatch = rawValue.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

  const dayFirstMatch = rawValue.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!dayFirstMatch) return "";

  return `${dayFirstMatch[3]}-${String(dayFirstMatch[2]).padStart(2, "0")}-${String(dayFirstMatch[1]).padStart(2, "0")}`;
};

export const buildEligiblePdcChequeRows = (receipts, criteria = {}) => {
  const fromDate = normalizePdcChequeDate(criteria.fromDate);
  const toDate = normalizePdcChequeDate(criteria.toDate);
  const houseBank = clean(criteria.houseBank || criteria.houseBankName || criteria.bankName);
  const bankAliases = new Set([houseBank, ...(criteria.bankAliases || []).map(clean)].filter(Boolean));
  const clearingType = clean(criteria.clearingType).replace(/\s+/g, " ");

  if (!houseBank || !fromDate || !toDate || fromDate > toDate) return [];

  return (Array.isArray(receipts) ? receipts : [])
    .filter((receipt) => {
      const chequeNo = String(receipt?.chequeNo || "").trim();
      const chequeDate = normalizePdcChequeDate(receipt?.chequeDate);
      const receiptBank = clean(receipt?.bankCash);
      const drawerBank = clean(receipt?.drawerBankName || receipt?.drawerBank);

      if (!receiptHasCheque(receipt) || !chequeNo || !chequeDate || chequeDate < fromDate || chequeDate > toDate) return false;
      if (!receiptBank || receiptBank === "cash" || !bankAliases.has(receiptBank)) return false;
      if (clearingType === "same bank") return drawerBank === houseBank;
      if (clearingType === "local bank") return drawerBank !== houseBank;
      return true;
    })
    .map((receipt, index) => ({
      id: receipt._id || receipt.id || `${receipt.rno || "REC"}-${index}`,
      receiptId: String(receipt._id || receipt.id || ""),
      srNo: index + 1,
      chequeNo: receipt.chequeNo || "",
      chequeDate: receipt.chequeDate || "",
      amount: Number(receipt.receiptAmount || 0),
      clearingDate: criteria.clearingDate || "",
      // This deliberately follows the existing PDC behaviour: its "Rec Series"
      // column has always used billSeries, not the receipt's document series.
      receiptSeries: receiptVoucherSeries(receipt) || "REC",
      receiptNo: receipt.rno || "",
      receiptTrnBank: receipt.drawerBankName || receipt.drawerBank || "",
      branch: receipt.drawerBankBranch || receipt.branch || "",
      partyCode: receipt.partyId || receipt.partyCode || "",
      partyName: receipt.partyName || "",
    }));
};
