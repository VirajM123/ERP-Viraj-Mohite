import { validateBusinessDate } from "./businessDate.js";

const reject = (message) => { throw Object.assign(new Error(message), { statusCode: 400 }); };

// Work in paise so that split deposits cannot accumulate floating point error.
export function toPaise(value) {
  const text = String(value?.toString?.() ?? value ?? "").trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(text)) reject("Enter a valid positive amount with at most two decimal places.");
  const [whole, fraction = ""] = text.split(".");
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(paise) || paise <= 0) reject("Amount must be greater than zero and within the supported range.");
  return paise;
}

export function validateMatch({ instrument, receipt, statement, allocatedPaise = 0, amount, clearanceDate }) {
  if (!instrument || !receipt || !statement) reject("The cheque or bank statement line was not found.");
  if (instrument.status !== "PRESENTED") reject("Only presented cheques can be reconciled.");
  if (receipt.status === "REVERSED") reject("A reversed receipt cannot be reconciled.");
  if (String(instrument.sourceReceiptId) !== String(receipt._id)) reject("Cheque and receipt do not match.");
  if (String(instrument.houseBankAccountId) !== String(statement.houseBankAccountId)) reject("The cheque and statement must belong to the same bank.");
  if (statement.direction !== "CREDIT") reject("A received cheque must match a bank credit.");
  const date = validateBusinessDate(String(clearanceDate || ""));
  const statementDate = validateBusinessDate(String(statement.statementDate || ""));
  if (date !== statementDate) reject("The clearance date must match the bank statement date.");
  if (instrument.presentedDate && date < instrument.presentedDate) reject("Clearance cannot precede the cheque presentation date.");
  if (receipt.receiptDate && date < receipt.receiptDate) reject("Clearance cannot precede the receipt date.");
  const chequePaise = toPaise(receipt.receiptAmount);
  const matchPaise = toPaise(amount);
  const statementPaise = toPaise(statement.amount);
  if (matchPaise !== chequePaise) reject("The match amount must equal the cheque amount.");
  if (!Number.isSafeInteger(allocatedPaise) || allocatedPaise < 0 || allocatedPaise + matchPaise > statementPaise) reject("The bank statement line cannot be over-allocated.");
  return { amountPaise: matchPaise, clearanceDate: date };
}

export function validateUnreconcile({ match, instrument, reason }) {
  if (!match || match.status !== "ACTIVE") reject("The reconciliation is no longer active.");
  if (!instrument || instrument.status !== "CLEARED" || String(instrument.currentReconciliationId) !== String(match._id)) reject("The cheque has a later or conflicting event; resolve it first.");
  const cleanReason = String(reason || "").trim();
  if (!cleanReason) reject("A reason is required to unreconcile.");
  if (cleanReason.length > 1000) reject("The reason is too long.");
  return cleanReason;
}
