import mongoose from "mongoose";

// Owner-approved Payment account rules (2026-12-26). Groups are the ones the
// Account Master form offers; transfers between cash and bank stay in Contra.
export const PAYMENT_SOURCE_GROUPS = ["BANK ACCOUNTS", "BANK ACCOUNT", "CASH IN HAND"];
export const PAYMENT_BENEFICIARY_GROUPS = [
  "SUNDRY CREDITORS", "EXPENSES", "EXPENSES DIRECT", "EXPENSES INDIRECT", "TRADING EXPENSES",
  "CURRENT LIABILITIES", "LIABILITIES", "TAXES & DUTIES", "FIXED ASSETS", "CURRENT ASSETS", "ASSETS",
];
// An adjustment is a ledger entry only, so a supplier (whose bills it would
// not settle) cannot be one. Income accounts are needed for discount received.
export const PAYMENT_ADJUSTMENT_GROUPS = [
  ...PAYMENT_BENEFICIARY_GROUPS.filter((group) => group !== "SUNDRY CREDITORS"), "INCOMES", "INCOMES DIRECT",
];
const groupsByPurpose = {
  beneficiary: PAYMENT_BENEFICIARY_GROUPS, source: PAYMENT_SOURCE_GROUPS, adjustment: PAYMENT_ADJUSTMENT_GROUPS,
  // The two sides of a Contra voucher.
  cash: ["CASH IN HAND"], bank: ["BANK ACCOUNTS", "BANK ACCOUNT"],
};
const purposeError = {
  beneficiary: "cannot be paid from a Payment voucher. Select a supplier, expense or payable account",
  source: "is not a cash or bank account",
  adjustment: "cannot be used as an adjustment account",
};
// Receipt and Settle Load already post cash under this ledger name.
export const DEFAULT_CASH_ACCOUNT = { accountCode: "Cash", accountName: "Cash", accountGroup: "CASH IN HAND" };

const text = (value) => String(value ?? "").trim();
export const accountGroupKey = (value) => text(value).replace(/\s+/g, " ").toUpperCase();
const escapeRegex = (value) => text(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const exactly = (value) => new RegExp(`^\\s*${escapeRegex(value)}\\s*$`, "i");
const groupFilter = (groups) => ({ $in: groups.map((group) => new RegExp(`^\\s*${escapeRegex(group).replace(/ /g, "\\s+")}\\s*$`, "i")) });
const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });
const accounts = () => mongoose.connection.collection("Mas_OtherAccount");
const tenant = (auth) => ({ distributorId: auth.distributorId, firmId: auth.firmId });
const projection = { accountCode: 1, accountName: 1, accountGroup: 1, isActive: 1 };
const publicAccount = (row) => ({
  accountCode: text(row.accountCode), accountName: text(row.accountName), accountGroup: accountGroupKey(row.accountGroup),
});

const hasCashAccount = async (auth, session) => Boolean(await accounts().findOne(
  { ...tenant(auth), isActive: { $ne: false }, accountGroup: groupFilter(["CASH IN HAND"]) }, { session, projection: { _id: 1 } },
));

export async function searchPaymentAccounts(auth, { purpose, search = "", limit = 40 }) {
  if (!Object.hasOwn(groupsByPurpose, purpose)) throw badRequest("Select a valid account type.");
  const query = text(search).slice(0, 100);
  const pattern = new RegExp(escapeRegex(query), "i");
  const rows = await accounts().find({
    ...tenant(auth), isActive: { $ne: false }, accountGroup: groupFilter(groupsByPurpose[purpose]),
    accountCode: { $nin: ["", null] }, ...(query ? { $or: [{ accountName: pattern }, { accountCode: pattern }] } : {}),
  }, { projection }).sort({ accountName: 1, accountCode: 1 }).limit(limit).toArray();
  const found = rows.map(publicAccount);
  if (["source", "cash"].includes(purpose) && "cash".includes(query.toLowerCase()) && !(await hasCashAccount(auth))) found.unshift(DEFAULT_CASH_ACCOUNT);
  return found;
}

// The account code decides the ledger. A name is accepted only while it
// identifies exactly one account.
export async function resolvePaymentAccount(auth, value, purpose, session) {
  const key = text(value);
  if (!key) throw badRequest(purpose === "source" ? "Select the cash or bank account." : "Select the party or account to pay.");
  let matches = await accounts().find({ ...tenant(auth), accountCode: exactly(key) }, { session, projection }).toArray();
  if (!matches.length) matches = await accounts().find({ ...tenant(auth), accountName: exactly(key) }, { session, projection }).toArray();
  if (matches.length > 1) matches = matches.filter((row) => row.isActive !== false);
  if (matches.length > 1) throw badRequest(`More than one account is named ${key}. Select it from the list.`);
  if (!matches.length) {
    if (purpose === "source" && key.toLowerCase() === "cash" && !(await hasCashAccount(auth, session))) return DEFAULT_CASH_ACCOUNT;
    throw badRequest(`Account ${key} was not found in Account Master. Select it from the list.`);
  }
  const [account] = matches;
  if (account.isActive === false) throw badRequest(`Account ${text(account.accountName)} is inactive.`);
  if (!groupsByPurpose[purpose].includes(accountGroupKey(account.accountGroup))) {
    throw badRequest(`Account ${text(account.accountName)} ${purposeError[purpose]}.`);
  }
  return publicAccount(account);
}

const paise = (value, label) => {
  const amount = Number(value);
  const units = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amount <= 0) throw badRequest(`${label} must be greater than zero.`);
  if (Math.abs(amount * 100 - units) > 1e-4) throw badRequest(`${label} can have at most two decimals.`);
  return units;
};

export function normalizePaymentAdjustments(body) {
  const rows = (Array.isArray(body.adjustments) ? body.adjustments : [])
    .map((row) => ({ accountCode: text(row?.accountCode), amount: text(row?.amount), drCr: text(row?.drCr) }))
    .filter((row) => row.accountCode || Number(row.amount || 0) !== 0);
  if (rows.length > 2) throw badRequest("A payment can have at most two adjustment accounts.");
  return rows.map((row, index) => {
    if (!row.accountCode) throw badRequest(`Select adjustment account ${index + 1} or clear its amount.`);
    if (!["Dr", "Cr"].includes(row.drCr)) throw badRequest(`Select Dr or Cr for adjustment account ${index + 1}.`);
    return { accountCode: row.accountCode, amount: paise(row.amount, `Adjustment ${index + 1} amount`) / 100, drCr: row.drCr };
  });
}

// Settlement = cash/bank paid + credit adjustments - debit adjustments.
export function paymentSettlementAmount(amount, adjustments) {
  const total = adjustments.reduce(
    (sum, row) => sum + (row.drCr === "Cr" ? 1 : -1) * paise(row.amount, "Adjustment amount"), paise(amount, "Payment amount"),
  );
  if (total <= 0) throw badRequest("Debit adjustments cannot use up the whole payment amount.");
  return total / 100;
}

export function paymentJournalLines(payment, narration) {
  const line = (accountCode, side, amount) => ({
    accountCode: String(accountCode), debit: side === "Dr" ? amount : 0, credit: side === "Cr" ? amount : 0, narration,
  });
  return [
    line(payment.partyCode || payment.partyName, "Dr", payment.settlementAmount ?? payment.amount),
    ...(payment.adjustments || []).filter((row) => row.drCr === "Dr").map((row) => line(row.accountCode, "Dr", row.amount)),
    line(payment.bankCash, "Cr", payment.amount),
    ...(payment.adjustments || []).filter((row) => row.drCr === "Cr").map((row) => line(row.accountCode, "Cr", row.amount)),
  ];
}

export function normalizePaymentSeries(value) {
  const series = text(value).toUpperCase();
  if (series && !/^[A-Z0-9][A-Z0-9/_-]{0,9}$/.test(series)) {
    throw badRequest("Voucher Series can have up to 10 letters, numbers, / _ or -.");
  }
  return series;
}
