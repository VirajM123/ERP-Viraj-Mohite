import test from "node:test";
import assert from "node:assert/strict";
import { toPaise, validateMatch, validateUnreconcile } from "../bankReconciliationRules.js";

const fixture = () => ({
  instrument: { sourceReceiptId: "receipt-1", houseBankAccountId: "bank-1", status: "PRESENTED" },
  receipt: { _id: "receipt-1", status: "POSTED", receiptAmount: "100.25" },
  statement: { houseBankAccountId: "bank-1", direction: "CREDIT", statementDate: "2026-11-01", amount: "150.25" },
  allocatedPaise: 5000, amount: "100.25", clearanceDate: "2026-11-01",
});

test("amounts are exact positive paise", () => {
  assert.equal(toPaise("100.25"), 10025);
  for (const value of ["0", "-1", "1.001", "1e3", "Infinity", "", "9007199254740992"]) assert.throws(() => toPaise(value));
});
test("allows a full cheque in a split statement deposit without over-allocation", () => {
  assert.equal(validateMatch(fixture()).amountPaise, 10025);
  assert.throws(() => validateMatch({ ...fixture(), allocatedPaise: 5001 }), /over-allocated/);
  assert.throws(() => validateMatch({ ...fixture(), amount: "100.24" }), /equal the cheque/);
});
test("rejects wrong bank, credit direction, date, state and receipt", () => {
  for (const mutate of [
    f => { f.statement.houseBankAccountId = "bank-2"; },
    f => { f.statement.direction = "DEBIT"; },
    f => { f.clearanceDate = "2026-11-02"; },
    f => { f.instrument.status = "CLEARED"; },
    f => { f.receipt._id = "other"; },
    f => { f.receipt.status = "REVERSED"; },
  ]) { const f = fixture(); mutate(f); assert.throws(() => validateMatch(f)); }
});
test("unreconciliation requires an active current match and a reason", () => {
  const match = { _id: "match-1", status: "ACTIVE" };
  const instrument = { status: "CLEARED", currentReconciliationId: "match-1" };
  assert.equal(validateUnreconcile({ match, instrument, reason: "  wrong line  " }), "wrong line");
  assert.throws(() => validateUnreconcile({ match, instrument, reason: " " }), /reason/);
  assert.throws(() => validateUnreconcile({ match, instrument: { ...instrument, status: "BOUNCED" }, reason: "wrong line" }), /later or conflicting/);
  assert.throws(() => validateUnreconcile({ match: { ...match, status: "VOIDED" }, instrument, reason: "wrong line" }), /no longer active/);
});
