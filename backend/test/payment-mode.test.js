import test from "node:test";
import assert from "node:assert/strict";
import { normalizePaymentMode, isChequePaymentMode } from "../paymentModes.js";

test("payment modes normalize to the supported canonical values", () => {
  assert.equal(normalizePaymentMode("upi"), "UPI");
  assert.equal(normalizePaymentMode("bank-transfer"), "Bank Transfer");
  assert.equal(normalizePaymentMode("debit/credit card"), "Debit/Credit Card");
  assert.equal(normalizePaymentMode("not specified"), "");
});

test("only cheque canonical mode enables cheque-specific requirements", () => {
  assert.equal(isChequePaymentMode("Cheque"), true);
  assert.equal(isChequePaymentMode("UPI"), false);
  assert.equal(isChequePaymentMode("NEFT"), false);
});
