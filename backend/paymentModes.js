const clean = (value) => String(value ?? "").trim();

export const normalizePaymentMode = (value) => {
  const normalized = clean(value).toUpperCase().replace(/[\s_-]+/g, " ");
  if (!normalized || normalized === "NOT SPECIFIED") return "";
  if (/^(CHEQUE|CHECK|CHQ|PDC)$/.test(normalized)) return "Cheque";
  if (normalized === "UPI") return "UPI";
  if (normalized === "NEFT") return "NEFT";
  if (normalized === "RTGS") return "RTGS";
  if (normalized === "IMPS") return "IMPS";
  if (/^(BANK TRANSFER|BANK)$/.test(normalized)) return "Bank Transfer";
  if (/^(DEBIT\/CREDIT CARD|DEBIT CREDIT CARD|DEBIT CARD|CREDIT CARD|CARD)$/.test(normalized)) return "Debit/Credit Card";
  if (normalized === "CASH") return "Cash";
  if (normalized === "OTHER") return "Other";
  return "";
};

export const isChequePaymentMode = (value) => normalizePaymentMode(value) === "Cheque";
