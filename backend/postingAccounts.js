import mongoose from "mongoose";
import { POSTING_ROLES } from "./chartOfAccounts.js";
import { exactKey } from "./ledgerIdentity.js";

// A voucher entered now may post only to an account of its own firm: an active
// Account Master account, an account set up in Chart of Accounts, or one of the
// ledgers the system itself posts to. Imported vouchers and accounts already on
// a saved voucher are not checked again.
const text = (value) => String(value ?? "").trim();
const key = (value) => text(value).toLowerCase();
const systemCodes = new Set([
  ...POSTING_ROLES, "CASH", "BANK", "SALES", "SALES_RETURN", "PURCHASE", "PURCHASE_RETURN", "SUNDRY_DEBTORS", "SUNDRY_CREDITORS",
  "DISCOUNT_ALLOWED", "CREDIT_NOTE_ALLOWED", "INPUT_GST", "INPUT_GST_REVERSAL", "OUTPUT_GST", "OUTPUT_GST_REVERSAL",
].map(key));
const refuse = (message) => { throw Object.assign(new Error(message), { statusCode: 400 }); };

/** Account code to post for a code (or, for older callers, a name). */
export async function requirePostingAccount(auth, value, session, { saved = [], label = "account" } = {}) {
  const recorded = text(value);
  if (!recorded) refuse(`Select the ${label} from the list.`);
  if (saved.some((code) => key(code) === key(recorded))) return recorded;
  const tenant = { distributorId: auth.distributorId, firmId: auth.firmId };
  const find = async (field) => (await Promise.all(["Mas_OtherAccount", "Mas_Account"].map((name) => mongoose.connection.collection(name)
    .find({ ...tenant, [field]: exactKey(recorded) }, { session, projection: { accountCode: 1, accountName: 1, isActive: 1 } }).toArray()))).flat();
  const byCode = await find("accountCode");
  if (byCode.some((row) => row.isActive !== false)) return recorded;
  if (byCode.length) refuse(`Account ${text(byCode[0].accountName) || recorded} is inactive. Select an active ${label}.`);
  if (systemCodes.has(key(recorded)) || await mongoose.connection.collection("Acc_ChartOfAccounts")
    .findOne({ ...tenant, accountCode: exactKey(recorded) }, { session, projection: { _id: 1 } })) return recorded;
  const active = (await find("accountName")).filter((row) => row.isActive !== false && text(row.accountCode));
  const codes = [...new Map(active.map((row) => [key(row.accountCode), text(row.accountCode)])).values()];
  if (codes.length > 1) refuse(`More than one account is named ${recorded}. Select the ${label} from the list.`);
  if (!codes.length) refuse(`Account ${recorded} was not found in this firm. Select the ${label} from the list.`);
  return codes[0];
}
