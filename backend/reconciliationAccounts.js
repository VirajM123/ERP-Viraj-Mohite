import mongoose from "mongoose";
import { ChartAccount, validateChartAccountMapping } from "./chartOfAccounts.js";

const definitions = {
  PDC_CLEARING: { code: "PDC_CLEARING", name: "Cheques in Hand / PDC Clearing", group: "CURRENT ASSETS", type: "ASSET" },
  BANK_CHARGES: { code: "BANK_CHARGES", name: "Bank Charges", group: "EXPENSES INDIRECT", type: "EXPENSE" },
};

// Caller must commit account creation and the associated posting together.
export async function ensureReconciliationAccount({ distributorId, firmId, role }, session) {
  const definition = definitions[role];
  if (!definition || !distributorId || !firmId) throw new Error("Invalid reconciliation account request.");
  if (!session?.inTransaction()) throw new Error("Reconciliation account setup requires a database transaction.");
  const scope = { distributorId, firmId };
  const OtherAccount = mongoose.models.Mas_OtherAccount;
  if (!OtherAccount) throw new Error("Other Account model is unavailable.");
  const mapped = await ChartAccount.findOne({ ...scope, postingRole: role }).session(session).lean();
  if (mapped) {
    validateChartAccountMapping(mapped);
    const account = await OtherAccount.findOne({ ...scope, accountCode: mapped.accountCode, isActive: { $ne: false } }).session(session).lean();
    if (!account) throw Object.assign(new Error(`${role} is mapped to an inactive or missing Other Account.`), { statusCode: 409 });
    return account.accountCode;
  }
  const sameCode = await OtherAccount.findOne({ ...scope, accountCode: definition.code }).session(session).lean();
  if (sameCode && (sameCode.isActive === false || sameCode.accountName !== definition.name)) {
    throw Object.assign(new Error(`Account code ${definition.code} is already used. Map ${role} in Chart of Accounts Setup.`), { statusCode: 409 });
  }
  const escapedName = definition.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const candidates = await OtherAccount.find({ ...scope, accountName: new RegExp(`^${escapedName}$`, "i"), isActive: { $ne: false } }).limit(2).session(session).lean();
  if (candidates.length > 1) throw Object.assign(new Error(`More than one ${definition.name} account exists. Map ${role} in Chart of Accounts Setup.`), { statusCode: 409 });
  const existing = candidates[0] || sameCode;
  const accountCode = existing?.accountCode || definition.code;
  const existingMapping = await ChartAccount.findOne({ ...scope, accountCode }).session(session).lean();
  if (existingMapping) {
    throw Object.assign(new Error(`Account ${accountCode} is already classified. Map ${role} in Chart of Accounts Setup.`), { statusCode: 409 });
  }
  if (!existing) await OtherAccount.create([{ ...scope, accountCode: definition.code, accountName: definition.name, accountGroup: definition.group }], { session });
  const classification = validateChartAccountMapping({ accountType: definition.type, normalSide: "DEBIT", cashBankType: "NONE", taxControlType: "NONE", postingRole: role });
  await ChartAccount.create([{ ...scope, accountCode, accountName: definition.name, ...classification }], { session });
  return accountCode;
}

// Cheque-return charges are the firm's own expense. They go only to a Bank
// Charges account the owner has already set up: none is created or substituted.
export async function requireBankChargesAccount({ distributorId, firmId }, session) {
  const scope = { distributorId, firmId };
  const setUp = "Create a Bank Charges account in the Expenses Indirect group in Account Master, or map one as Bank Charges in Chart of Accounts Setup, then record the bounce again.";
  const refuse = (message) => { throw Object.assign(new Error(message), { statusCode: 409 }); };
  const OtherAccount = mongoose.models.Mas_OtherAccount;
  if (!OtherAccount) throw new Error("Other Account model is unavailable.");
  const { code, name } = definitions.BANK_CHARGES;
  const mapped = await ChartAccount.findOne({ ...scope, postingRole: "BANK_CHARGES" }).session(session).lean();
  const accounts = await OtherAccount.find({
    ...scope, isActive: { $ne: false },
    ...(mapped ? { accountCode: mapped.accountCode } : { $or: [{ accountCode: code }, { accountName: new RegExp(`^\\s*${name}\\s*$`, "i") }] }),
  }).limit(2).session(session).lean();
  if (!accounts.length) refuse(`The bank charges cannot be posted: no active Bank Charges account is set up. ${setUp}`);
  if (accounts.length > 1) refuse("More than one Bank Charges account exists. Map the right one as Bank Charges in Chart of Accounts Setup, then record the bounce again.");
  const [account] = accounts;
  if (!/expense/i.test(String(account.accountGroup || "")) && mapped?.accountType !== "EXPENSE") {
    refuse(`Account ${account.accountName || account.accountCode} is not an expense account, so bank charges cannot be posted to it. ${setUp}`);
  }
  return account.accountCode;
}
