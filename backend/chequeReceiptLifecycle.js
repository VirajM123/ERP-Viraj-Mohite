import mongoose from "mongoose";
import { ChequeInstrument, ChequeLifecycleEvent } from "./bankReconciliationModels.js";
import { businessDateIST } from "./businessDate.js";
import { receiptVoucherSeries } from "./receiptIdentity.js";

const clean = value => String(value ?? "").trim();
const modeKey = value => clean(value).toUpperCase().replace(/[\s_-]+/g, "_");
const transferModes = /^(?:CASH(?:_IN_HAND)?|UPI|NEFT|RTGS|IMPS|NACH|ECS|ACH|(?:ONLINE|BANK|WIRE|ELECTRONIC|FUNDS?)_(?:PAYMENT|TRANSFER)|NET_?BANKING|CARD|ONLINE|OTHER)(?:_.*)?$/;
const nonChequeBankKeys = /^(?:CASH(?:_IN_HAND)?|UPI|NEFT|RTGS|IMPS|NACH|ECS|ACH)$/;
const chequeModes = /^(?:CHEQUE|CHECK|CHQ|PDC|POST_DATED_CHEQUE)$/;

export const isNonChequePayment = receipt => {
  const bank = modeKey(receipt?.bankCash);
  const reference = clean(receipt?.chequeNo);
  const mode = modeKey(receipt?.receiptMode || receipt?.paymentMode);
  return nonChequeBankKeys.test(bank) || nonChequeBankKeys.test(modeKey(receipt?.bankCashGroup)) || transferModes.test(mode) ||
    /^(?:UPI|NEFT|RTGS|IMPS|NACH|ECS|ACH)(?:$|[^a-z])/i.test(reference) || Boolean(receipt?.upiId) ||
    Boolean(receipt?.transactionNo && !receipt?.drawerBankName && !chequeModes.test(mode));
};

export const receiptHasCheque = receipt => {
  if (!clean(receipt?.chequeNo) || isNonChequePayment(receipt)) return false;
  return chequeModes.test(modeKey(receipt.receiptMode || receipt.paymentMode)) ||
    Boolean(clean(receipt.chequeDate || receipt.drawerBankName || receipt.drawerBank || receipt.micr));
};

export const chequeScope = ({ distributorId, firmId, userId }) => {
  if (![distributorId, firmId, userId].every(value => clean(value))) {
    throw Object.assign(new Error("Authenticated cheque tenant and user are required."), { statusCode: 403 });
  }
  return { distributorId, firmId };
};

export const receiptChequeLabel = receipt => `Receipt ${receiptVoucherSeries(receipt) || "RC"}-${receipt.rno}, cheque ${receipt.chequeNo}`;

export const findChequeBankAccount = async (auth, bankKey, session) => {
  const scope = chequeScope(auth);
  const bank = clean(bankKey);
  const pattern = new RegExp(`^\\s*${bank.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i");
  const accounts = bank ? await mongoose.connection.collection("Mas_OtherAccount").find({
    ...scope,
    accountGroup: /^\s*bank\s+accounts?\s*$/i,
    isActive: { $ne: false },
    $or: [
      { accountCode: pattern }, { accountName: pattern },
      ...(mongoose.isObjectIdOrHexString(bank) ? [{ _id: new mongoose.Types.ObjectId(bank) }] : []),
    ],
  }, { session, projection: { accountName: 1, accountCode: 1 } }).limit(2).toArray() : [];
  return accounts.length === 1 ? accounts[0] : null;
};

export const resolveChequeHouseBank = async (auth, receipt, session, validatedHouseBanks) => {
  const bank = clean(receipt.bankCash);
  if (validatedHouseBanks?.has(bank)) return bank;
  if (!await findChequeBankAccount(auth, bank, session)) {
    throw Object.assign(new Error(`${receiptChequeLabel(receipt)}: map the receipt to one active house bank in this firm.`), { statusCode: 422 });
  }
  // Reconciliation and the existing receipt journal both use the recorded bank key.
  validatedHouseBanks?.add(bank);
  return bank;
};

export const appendChequeEvent = (req, values, session) => ChequeLifecycleEvent.create([{
  ...values,
  ...chequeScope(req.auth),
  userId: req.auth.userId,
}], { session });

export async function flushNewReceiptCheques(pendingCheques, session) {
  if (!pendingCheques.length) return;
  const instruments = await ChequeInstrument.insertMany(pendingCheques.map(({ instrument }) => instrument), { ordered: true, session });
  const events = await ChequeLifecycleEvent.insertMany(pendingCheques.map(({ event }) => event), { ordered: true, session });
  if (instruments.length !== pendingCheques.length || events.length !== pendingCheques.length) {
    throw new Error("Incomplete settlement cheque posting.");
  }
  pendingCheques.length = 0;
}

export const createHeldChequeInstrument = async (req, receipt, session, {
  status = "HELD", eventType = "RECEIVED", reason = "", validatedHouseBanks, newlyInsertedReceipt = false, pendingCheques,
} = {}) => {
  if (!receiptHasCheque(receipt)) {
    if (clean(receipt.chequeNo) && !isNonChequePayment(receipt)) {
      console.warn(JSON.stringify({
        event: "CHEQUE_PAYMENT_MODE_REVIEW_REQUIRED", ...chequeScope(req.auth),
        sourceReceiptId: String(receipt._id), receiptSource: receipt.receiptSource,
      }));
    }
    return null;
  }
  const scope = chequeScope(req.auth);
  if (!session?.inTransaction() || receipt.distributorId !== scope.distributorId || receipt.firmId !== scope.firmId) {
    throw new Error("Cheque instrument creation requires the receipt tenant transaction.");
  }
  const filter = { ...scope, sourceReceiptId: receipt._id };
  if (!newlyInsertedReceipt) {
    const existing = await ChequeInstrument.findOne(filter).session(session);
    if (existing) return existing;
  }
  const bank = await resolveChequeHouseBank(req.auth, receipt, session, validatedHouseBanks);
  const instrumentData = {
    ...filter, houseBankAccountId: bank, status, accountingMode: "LEGACY_BANK_POSTED",
  };
  const eventData = () => ({
    eventType, toStatus: status,
    effectiveDate: eventType === "RECEIVED" ? String(receipt.receiptDate || businessDateIST()) : businessDateIST(),
    reason,
  });
  if (newlyInsertedReceipt && pendingCheques) {
    const createdAt = new Date();
    const instrument = new ChequeInstrument({ ...instrumentData, createdAt, updatedAt: createdAt });
    pendingCheques.push({ instrument, event: {
      ...eventData(), ...scope, userId: req.auth.userId, chequeInstrumentId: instrument._id, createdAt,
    } });
    return instrument;
  }
  const [instrument] = await ChequeInstrument.create([instrumentData], { session });
  await appendChequeEvent(req, { ...eventData(), chequeInstrumentId: instrument._id }, session);
  return instrument;
};
