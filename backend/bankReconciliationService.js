import mongoose from "mongoose";
import { ChequeInstrument, ChequeLifecycleEvent, BankStatementLine, BankReconciliationMatch } from "./bankReconciliationModels.js";
import { toPaise, validateMatch, validateUnreconcile } from "./bankReconciliationRules.js";
import { postBalancedJournal, reverseSourceJournal } from "./accounting.js";
import { validateFinancialOperation } from "./financialPeriods.js";
import { validateBusinessDate } from "./businessDate.js";
import { postingLedgerCode } from "./ledgerIdentity.js";

const fail = (message, statusCode = 409) => { throw Object.assign(new Error(message), { statusCode }); };
const tenantFor = req => {
  const { distributorId, firmId, userId } = req.auth || {};
  if (!distributorId || !firmId || !userId) fail("Authenticated firm and user are required.", 401);
  return { distributorId, firmId };
};
const transactionRequired = session => {
  if (!session?.inTransaction()) fail("Reconciliation requires a database transaction.");
};
const objectId = value => {
  if (!mongoose.isValidObjectId(value)) fail("Invalid reconciliation reference.", 400);
  return value;
};

// The caller owns the transaction, so matching, journal and events commit together.
export async function reconcileCheque(req, input, session, { allowUnconfigured = false } = {}) {
  transactionRequired(session);
  const tenant = tenantFor(req);
  const { instrumentId, statementLineId } = input || {};
  objectId(instrumentId); objectId(statementLineId);
  const instrument = await ChequeInstrument.findOne({ ...tenant, _id: instrumentId }).session(session);
  const line = await BankStatementLine.findOne({ ...tenant, _id: statementLineId }).session(session);
  if (!instrument || !line) fail("Cheque or bank statement line not found.", 404);
  const Receipt = mongoose.models.T_Receipt;
  if (!Receipt) fail("Receipt model is unavailable.", 500);
  const receipt = await Receipt.findOne({ ...tenant, _id: instrument.sourceReceiptId }).session(session);
  if (!receipt) fail("Receipt not found.", 404);

  // Competing allocations of the same statement line must conflict rather than
  // both commit from the same snapshot.
  const lock = await BankStatementLine.updateOne({ ...tenant, _id: line._id, allocationRevision: line.allocationRevision }, { $inc: { allocationRevision: 1 } }, { session });
  if (lock.modifiedCount !== 1) fail("The statement line changed. Reload and retry.");
  const existing = await BankReconciliationMatch.find({ ...tenant, statementLineId: line._id, status: "ACTIVE" }).session(session).lean();
  const allocatedPaise = existing.reduce((sum, row) => sum + toPaise(row.amount), 0);
  const checked = validateMatch({ instrument, receipt, statement: line, allocatedPaise, amount: receipt.receiptAmount, clearanceDate: line.statementDate });
  if (String(receipt.bankCash || "").trim() !== String(instrument.houseBankAccountId)) fail("The receipt bank changed. Review the cheque.");
  if (instrument.accountingMode === "PDC_CLEARING" && !instrument.clearingAccountCode) fail("The PDC clearing account is missing.");
  await validateFinancialOperation(req, { ...tenant, dates: [checked.clearanceDate], allowUnconfigured }, session);
  const matchId = new mongoose.Types.ObjectId();
  const changed = await ChequeInstrument.updateOne({ ...tenant, _id: instrument._id, status: "PRESENTED", __v: instrument.__v }, { $set: { status: "CLEARED", currentReconciliationId: matchId, actualClearanceDate: checked.clearanceDate }, $inc: { __v: 1 } }, { session });
  if (changed.modifiedCount !== 1) fail("The cheque changed. Reload and retry.");
  await BankReconciliationMatch.create([{ ...tenant, _id: matchId, chequeInstrumentId: instrument._id, statementLineId: line._id, amount: mongoose.Types.Decimal128.fromString((checked.amountPaise / 100).toFixed(2)), confirmedBy: req.auth.userId }], { session });
  if (instrument.accountingMode === "PDC_CLEARING") {
    const amount = checked.amountPaise / 100;
    await postBalancedJournal({ ...tenant, sourceType: "CHEQUE_CLEARANCE", sourceId: String(matchId), documentDate: checked.clearanceDate, createdBy: req.auth.userId, lines: [
      { accountCode: await postingLedgerCode(tenant, instrument.houseBankAccountId, session), debit: amount, credit: 0 },
      { accountCode: instrument.clearingAccountCode, debit: 0, credit: amount },
    ] }, session);
  } else if (instrument.accountingMode !== "LEGACY_BANK_POSTED") fail("The receipt accounting mode is unknown.");
  await ChequeLifecycleEvent.create([{ ...tenant, chequeInstrumentId: instrument._id, eventType: "CLEARED", fromStatus: "PRESENTED", toStatus: "CLEARED", effectiveDate: checked.clearanceDate, reconciliationMatchId: matchId, userId: req.auth.userId }], { session });
  return matchId;
}

export async function unreconcileCheque(req, input, session, { allowUnconfigured = false } = {}) {
  transactionRequired(session);
  const tenant = tenantFor(req);
  objectId(input?.matchId);
  const match = await BankReconciliationMatch.findOne({ ...tenant, _id: input.matchId }).session(session);
  if (!match) fail("Reconciliation not found.", 404);
  const instrument = await ChequeInstrument.findOne({ ...tenant, _id: match.chequeInstrumentId }).session(session);
  const reason = validateUnreconcile({ match, instrument, reason: input.reason });
  const date = validateBusinessDate(String(input.date || ""));
  if (date < instrument.actualClearanceDate) fail("Unreconciliation date cannot precede clearance.", 400);
  await validateFinancialOperation(req, { ...tenant, dates: [date], allowUnconfigured }, session);
  const lineLock = await BankStatementLine.updateOne({ ...tenant, _id: match.statementLineId }, { $inc: { allocationRevision: 1 } }, { session });
  if (lineLock.matchedCount !== 1) fail("The original bank statement line is missing.");
  const changed = await ChequeInstrument.updateOne({ ...tenant, _id: instrument._id, status: "CLEARED", currentReconciliationId: match._id, __v: instrument.__v }, { $set: { status: "PRESENTED", currentReconciliationId: null, actualClearanceDate: "" }, $inc: { __v: 1 } }, { session });
  if (changed.modifiedCount !== 1) fail("The cheque changed. Reload and retry.");
  if (instrument.accountingMode === "PDC_CLEARING") {
    const reversed = await reverseSourceJournal({ ...tenant, sourceType: "CHEQUE_CLEARANCE", sourceId: String(match._id), createdBy: req.auth.userId, documentDate: date, reason }, session);
    if (!reversed) fail("The clearance journal could not be reversed.");
  } else if (instrument.accountingMode !== "LEGACY_BANK_POSTED") fail("The receipt accounting mode is unknown.");
  match.status = "VOIDED"; match.voidReason = reason; match.voidedBy = req.auth.userId; match.voidedAt = new Date();
  await match.save({ session });
  await ChequeLifecycleEvent.create([{ ...tenant, chequeInstrumentId: instrument._id, eventType: "UNRECONCILED", fromStatus: "CLEARED", toStatus: "PRESENTED", effectiveDate: date, reconciliationMatchId: match._id, reason, userId: req.auth.userId }], { session });
}
