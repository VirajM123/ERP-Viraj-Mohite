import mongoose from "mongoose";
import { BankLedgerReconciliation } from "./bankLedgerReconciliation.js";
import { CollectionReconciliation } from "./collectionVouchers.js";
import { ChequeInstrument } from "./bankReconciliationModels.js";
import { accountGroupKey } from "./paymentAccounts.js";
import { exactKey } from "./ledgerIdentity.js";

// Checks shared by the Transaction Management vouchers only (Receipt, Payment,
// Contra and Journal). Sales, Purchase, Stock and Masters do not use this file.
const refuse = (message, statusCode = 409) => { throw Object.assign(new Error(message), { statusCode }); };
const text = (value) => String(value ?? "").trim();
const key = (value) => text(value).toLowerCase();
const scopeOf = (auth) => ({ distributorId: auth.distributorId, firmId: auth.firmId });

export const requireVoucherId = (id, label) => {
  if (!mongoose.isObjectIdOrHexString(text(id))) refuse(`This ${label} reference is not valid. Refresh the list and open it again.`, 400);
};

/** A voucher that posts money needs a key, so a repeated save cannot post twice. */
export const requireRequestKey = (req) => {
  if (req.body?._desktopImport === true) return;
  const requestKey = text(req.get?.("Idempotency-Key") || req.body?.idempotencyKey);
  if (requestKey.length < 16 || requestKey.length > 200) refuse("A stable Idempotency-Key is required.", 400);
};

/**
 * Refuses an edit made on an older copy of the voucher. The form sends back the
 * updatedAt it opened. Called inside the transaction that saves the edit, so
 * two edits of the same copy cannot both succeed.
 */
export const requireCurrentVersion = (body, voucher, label) => {
  if (body?.expectedUpdatedAt === undefined || body.expectedUpdatedAt === null) {
    refuse(`This ${label} was opened without its version. Reload the list, open it again and repeat your change.`, 400);
  }
  const saved = voucher.updatedAt ? new Date(voucher.updatedAt).getTime() : 0;
  const opened = text(body.expectedUpdatedAt) ? new Date(body.expectedUpdatedAt).getTime() : 0;
  if (saved !== opened) refuse(`This ${label} was changed by another user after you opened it. Your change was not saved. Reload it, check the new values and enter your change again.`);
};

export const requireSameNumber = (voucher, field, value, label) => {
  const saved = Number(voucher[field]);
  if (voucher.manualNumber !== true && saved > 0 && Number(value) !== saved) {
    refuse(`${label} number ${saved} was given automatically and cannot be changed.`, 400);
  }
};

/** Cancelling (or reversing) is refused until every active reconciliation of the voucher is reversed. */
export async function requireUnreconciled(req, { sourceType, sourceId, label, action = "cancel" }, session) {
  const scope = scopeOf(req.auth);
  const inBank = await BankLedgerReconciliation.exists({ ...scope, sourceType, sourceId: text(sourceId), status: "ACTIVE" }).session(session)
    || (sourceType === "RECEIPT" && await ChequeInstrument.exists({ ...scope, sourceReceiptId: sourceId, status: "CLEARED" }).session(session));
  const inCollection = sourceType === "RECEIPT"
    && await CollectionReconciliation.exists({ ...scope, receiptId: text(sourceId), status: "ACTIVE" }).session(session);
  const places = [inBank && "Bank Reconciliation", inCollection && "Collection Reconciliation"].filter(Boolean);
  if (places.length) refuse(`This ${label} is reconciled in ${places.join(" and ")}. Unreconcile it there first, then ${action} it.`);
}

/** The account a stored value (code, account id or unique name) belongs to. */
async function accountIdentity(auth, value, session) {
  const recorded = text(value);
  if (!recorded) return { code: "", known: false };
  const find = async (filter) => (await Promise.all(["Mas_Account", "Mas_OtherAccount"].map((name) => mongoose.connection.collection(name)
    .find({ ...scopeOf(auth), ...filter }, { session, projection: { accountCode: 1 } }).toArray()))).flat();
  for (const filter of [
    { accountCode: exactKey(recorded) },
    ...(mongoose.isObjectIdOrHexString(recorded) ? [{ _id: new mongoose.Types.ObjectId(recorded) }] : []),
    { accountName: exactKey(recorded) },
  ]) {
    const codes = [...new Set((await find(filter)).map((row) => key(row.accountCode)).filter(Boolean))];
    if (codes.length === 1) return { code: codes[0], known: true };
    if (codes.length > 1) return { code: key(recorded), known: false };
  }
  return { code: key(recorded), known: false };
}

/**
 * Every sales bill a receipt settles must belong to the customer it credits, be
 * active and match the date shown. An imported receipt may hold accounts that
 * no longer exist, so it is refused only when both accounts are known and differ.
 */
export async function receiptBillCheck(req, party, session, { imported = false } = {}) {
  const customer = await accountIdentity(req.auth, party, session);
  const owners = new Map();
  return async (invoice, bill) => {
    const label = [text(bill.trnSeries), text(bill.trnNo)].filter(Boolean).join("-");
    if (!imported && (invoice.isActive === false || invoice.IsBillCancelled === true || /^cancelled$/i.test(text(invoice.BillStatus)))) {
      refuse(`Sales bill ${label} is cancelled. Remove it from the receipt.`);
    }
    const recorded = text(invoice.partyCode || invoice.PartyCode || invoice.AccountCode || invoice.PartyName);
    if (!owners.has(recorded)) owners.set(recorded, await accountIdentity(req.auth, recorded, session));
    const owner = owners.get(recorded);
    const different = owner.code !== customer.code;
    if (imported ? different && owner.known && customer.known : different || !owner.code) {
      refuse(`Sales bill ${label} belongs to ${text(invoice.PartyName) || recorded || "another customer"}, not to the selected customer. Reload the customer's bills.`);
    }
    const day = (value) => (/^\d{4}-\d{2}-\d{2}/.test(text(value)) ? text(value).slice(0, 10) : "");
    if (!imported && day(bill.trnDate) && day(invoice.BillDate) && day(bill.trnDate) !== day(invoice.BillDate)) {
      refuse(`Sales bill ${label} is dated ${day(invoice.BillDate)}, not ${day(bill.trnDate)}. Reload the customer's bills.`);
    }
  };
}
export const receiptBillFields = { isActive: 1, IsBillCancelled: 1, BillStatus: 1, partyCode: 1, PartyCode: 1, AccountCode: 1, PartyName: 1, BillDate: 1 };

const contraSides = {
  "CASH DEPOSIT": { credit: "cash", debit: "bank", rule: "from a cash account to a bank account" },
  "CASH WITHDRAWAL": { credit: "bank", debit: "cash", rule: "from a bank account to a cash account" },
  "BANK TRANSFER": { credit: "bank", debit: "bank", rule: "from one bank account to another bank account" },
};

/** The transfer type must agree with the accounts, which decide the posting. */
export async function requireContraType(req, type, accounts, session) {
  const sides = contraSides[text(type).toUpperCase()];
  if (!sides) refuse("Select Cash Deposit, Cash Withdrawal or Bank Transfer.", 400);
  const kind = async (code) => {
    const rows = await mongoose.connection.collection("Mas_OtherAccount").find({ ...scopeOf(req.auth), accountCode: exactKey(code) }, { session, projection: { accountGroup: 1 } }).toArray();
    const groups = rows.map((row) => accountGroupKey(row.accountGroup));
    if (groups.includes("CASH IN HAND") || (!rows.length && key(code) === "cash")) return "cash";
    return groups.some((group) => /^BANK ACCOUNTS?$/.test(group)) ? "bank" : "";
  };
  if (await kind(accounts.creditAccountCode) !== sides.credit || await kind(accounts.debitAccountCode) !== sides.debit) {
    refuse(`A ${text(type).toLowerCase()} moves money ${sides.rule}. Correct the transaction type or the accounts.`, 400);
  }
}
