import test from "node:test";
import assert from "node:assert/strict";
import { ChequeInstrument, BankReconciliationMatch, BankStatementLine } from "../bankReconciliationModels.js";

test("one cheque instrument per receipt and firm", () => {
  const index = ChequeInstrument.schema.indexes().find(([keys]) => keys.sourceReceiptId);
  assert.deepEqual(index[0], { distributorId: 1, firmId: 1, sourceReceiptId: 1 });
  assert.equal(index[1].unique, true);
});

test("only active matches are unique for each cheque and firm", () => {
  const index = BankReconciliationMatch.schema.indexes().find(([keys]) => keys.chequeInstrumentId);
  assert.equal(index[1].unique, true);
  assert.deepEqual(index[1].partialFilterExpression, { status: "ACTIVE" });
});

test("imported bank statement line numbers are unique within an import and firm", () => {
  const index = BankStatementLine.schema.indexes().find(([keys]) => keys.sourceLineNumber);
  assert.deepEqual(index[0], { distributorId: 1, firmId: 1, importId: 1, sourceLineNumber: 1 });
  assert.equal(index[1].unique, true);
});
