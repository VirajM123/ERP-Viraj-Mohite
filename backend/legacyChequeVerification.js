import mongoose from "mongoose";
import { Journal } from "./accounting.js";
import { ChequeInstrument, ChequeLifecycleEvent } from "./bankReconciliationModels.js";
import { appendChequeEvent, chequeScope, createHeldChequeInstrument, findChequeBankAccount, isNonChequePayment, receiptHasCheque } from "./chequeReceiptLifecycle.js";
import { businessDateIST, financialYearFor } from "./businessDate.js";
import { toPaise } from "./bankReconciliationRules.js";

// Receipt numbers restart each financial year, so an old docket row without a
// receipt link is not this receipt when its cheque date is in another year.
const otherChequeYear = (receipt) => {
  try {
    const year = Number(financialYearFor(String(receipt.chequeDate).slice(0, 10)).slice(0, 4));
    return { chequeDate: { $not: new RegExp(`^(?!${year}-(?:0[4-9]|1[0-2])-|${year + 1}-0[1-3]-)\\d{4}-\\d{2}-\\d{2}`) } };
  } catch { return {}; }
};

const activeDocket = (receipt, scope) => ({
  ...scope,
  status: { $ne: "REVERSED" },
  documentStatus: { $ne: "CANCELLED" },
  $or: [
    { "cheques.receiptId": String(receipt._id) },
    { cheques: { $elemMatch: {
      receiptId: { $in: [null, ""] }, receiptNo: { $in: [receipt.rno, String(receipt.rno)] }, chequeNo: receipt.chequeNo,
      ...otherChequeYear(receipt),
    } } },
  ],
});

export async function inspectLegacyCheque(receipt, auth, session) {
  const scope = chequeScope(auth);
  if (receipt.distributorId !== scope.distributorId || receipt.firmId !== scope.firmId) {
    throw new Error("Receipt is outside the cheque tenant.");
  }
  if (["REVERSED", "CANCELLED", "VOIDED"].includes(receipt.status)) return { category: "INACTIVE_RECEIPT" };
  let payment = receipt;
  if (receipt.receiptSource === "SETTLE_LOAD" && !receipt.receiptMode && !receipt.paymentMode && receipt.loadNo) {
    const bill = { billSeries: receipt.billSeries, billNo: receipt.billNo, receiptNo: String(receipt.rno) };
    const settlement = await mongoose.connection.collection("T_SettleLoad").findOne({
      ...scope, loadSeries: receipt.loadSeries || "", loadNo: String(receipt.loadNo), bills: { $elemMatch: bill },
    }, { session, projection: { bills: { $elemMatch: bill } } });
    const [detail] = settlement?.bills || [];
    if (detail) payment = { ...receipt, receiptMode: detail.receiptMode, upiId: detail.upiId, transactionNo: detail.transactionNo };
  }
  if (!String(payment.chequeNo || "").trim() || isNonChequePayment(payment)) return { category: "NON_CHEQUE" };
  if (!receiptHasCheque(payment)) return { category: "PAYMENT_MODE_REVIEW" };
  const instrument = await ChequeInstrument.findOne({ ...scope, sourceReceiptId: receipt._id }).session(session || null).lean();
  if (instrument && instrument.status !== "LEGACY_UNVERIFIED") return { category: instrument.status, instrument };
  if (receipt.pdcDocketId || instrument?.currentDocketId) return { category: "ALREADY_DOCKETED", instrument };
  const collection = name => mongoose.connection.collection(name);
  const options = { session, projection: { _id: 1 } };
  if (await collection("T_PDCDocket").findOne(activeDocket(receipt, scope), options)) return { category: "ALREADY_DOCKETED", instrument };
  if (await collection("T_ChequeBounce").findOne({
    ...scope, chequeNo: receipt.chequeNo, status: { $ne: "REVERSED" },
  }, options)) return { category: "POSSIBLE_BOUNCE", instrument };
  const bank = await findChequeBankAccount(auth, receipt.bankCash, session);
  if (!bank) return { category: "BANK_MAPPING_REQUIRED", instrument };
  const matchesBank = async key => {
    const candidate = await findChequeBankAccount(auth, key, session);
    return candidate && String(candidate._id) === String(bank._id);
  };
  const duplicates = await collection("T_Receipt").find({
    ...scope, _id: { $ne: receipt._id }, chequeNo: receipt.chequeNo,
    status: { $nin: ["REVERSED", "CANCELLED", "VOIDED"] },
  }, { session, projection: { bankCash: 1 } }).toArray();
  for (const duplicate of duplicates) {
    if (await matchesBank(duplicate.bankCash)) return { category: "POSSIBLE_DUPLICATE", instrument };
  }
  if (instrument && (instrument.accountingMode !== "LEGACY_BANK_POSTED" || !await matchesBank(instrument.houseBankAccountId))) {
    return { category: "INSTRUMENT_MAPPING_REVIEW", instrument };
  }
  const journals = await Journal.find({
    ...scope, sourceType: "RECEIPT", sourceId: String(receipt._id), status: "POSTED", reversalOf: null,
  }).limit(2).session(session || null).lean();
  const amount = toPaise(receipt.receiptAmount);
  if (amount > 0 && journals.length === 1) {
    for (const line of journals[0].lines) {
      if (toPaise(line.debit) === amount && !Number(line.credit) && await matchesBank(line.accountCode)) {
        return { category: instrument ? "LEGACY_UNVERIFIED" : "MISSING_INSTRUMENT", instrument, payment };
      }
    }
  }
  return { category: "ACCOUNTING_REVIEW", instrument };
}

export async function verifyLegacyCheque(req, receipt, reason, session) {
  const { category, instrument, payment } = await inspectLegacyCheque(receipt, req.auth, session);
  const scope = chequeScope(req.auth);
  if (category === "HELD" && instrument) return { instrumentId: instrument._id, status: "HELD", alreadyVerified: true };
  if (category === "MISSING_INSTRUMENT") {
    const created = await createHeldChequeInstrument(req, payment, session, { eventType: "LEGACY_VERIFIED", reason });
    return { instrumentId: created._id, status: created.status };
  }
  if (category !== "LEGACY_UNVERIFIED") {
    throw Object.assign(new Error(`Receipt ${receipt.rno}, cheque ${receipt.chequeNo}: review required (${category}).`), { statusCode: 409 });
  }
  const changed = await ChequeInstrument.updateOne(
    { ...scope, _id: instrument._id, status: "LEGACY_UNVERIFIED", currentDocketId: null, __v: instrument.__v },
    { $set: { status: "HELD" }, $inc: { __v: 1 } }, { session },
  );
  if (changed.modifiedCount !== 1) throw Object.assign(new Error("The cheque changed. Reload and retry."), { statusCode: 409 });
  await appendChequeEvent(req, {
    chequeInstrumentId: instrument._id, eventType: "LEGACY_VERIFIED", fromStatus: category, toStatus: "HELD",
    effectiveDate: businessDateIST(), reason,
  }, session);
  return { instrumentId: instrument._id, status: "HELD" };
}

export async function documentExistingCheque(req, receipt, reason, session) {
  const scope = chequeScope(req.auth);
  const instrument = await ChequeInstrument.findOne({ ...scope, sourceReceiptId: receipt._id }).session(session);
  if (!instrument || instrument.status === "LEGACY_UNVERIFIED") {
    throw Object.assign(new Error("Verify the cheque before documenting its lifecycle."), { statusCode: 409 });
  }
  const eventFilter = { ...scope, chequeInstrumentId: instrument._id };
  if (await ChequeLifecycleEvent.exists(eventFilter).session(session)) return { instrumentId: instrument._id, alreadyDocumented: true };
  const changed = await ChequeInstrument.updateOne(
    { ...scope, _id: instrument._id, __v: instrument.__v }, { $inc: { __v: 1 } }, { session },
  );
  if (changed.modifiedCount !== 1) throw Object.assign(new Error("The cheque changed. Reload and retry."), { statusCode: 409 });
  await appendChequeEvent(req, {
    ...eventFilter, eventType: "CURRENT_STATUS_DOCUMENTED", fromStatus: instrument.status, toStatus: instrument.status,
    effectiveDate: businessDateIST(), reason,
  }, session);
  return { instrumentId: instrument._id, status: instrument.status };
}
