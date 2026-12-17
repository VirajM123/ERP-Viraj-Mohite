import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateDocumentActions,
  evaluateEwaybillEligibility,
  requiresOneLakhConfirmation,
  safeInvoiceAmount,
} from "../services/gst/ewaybillEligibility.js";

test("₹1 lakh confirmation is strictly greater than 100000", () => {
  for (const value of [0, 49999.99, 50000, 50000.01, 75000, 99999.99, 100000]) {
    assert.equal(requiresOneLakhConfirmation(value), false, String(value));
  }
  for (const value of [100000.01, 125000, 500000]) {
    assert.equal(requiresOneLakhConfirmation(value), true, String(value));
  }
  assert.equal(requiresOneLakhConfirmation("invalid"), false);
  assert.equal(requiresOneLakhConfirmation(undefined), false);
});

test("safe invoice amount rejects invalid and negative values", () => {
  assert.equal(safeInvoiceAmount("100000.01"), 100000.01);
  assert.equal(safeInvoiceAmount("-1"), null);
  assert.equal(safeInvoiceAmount("not-money"), null);
  assert.equal(safeInvoiceAmount(undefined), null);
});

test("statutory eligibility remains review-required without confirmed movement data", () => {
  const review = evaluateEwaybillEligibility({ NetAmount: 125000 }, {});
  assert.equal(review.status, "Review Required");
  assert.equal(review.manualReviewRequired, true);
  assert.equal(review.businessConfirmationRequired, true);

  const required = evaluateEwaybillEligibility(
    { NetAmount: 50000.01 },
    { goodsTransported: true, dispatchState: "27", deliveryState: "29", supplyType: "Outward", documentType: "INV", verifiedRule: "INTERSTATE_VERIFIED" },
  );
  assert.equal(required.status, "Required");

  const notRequired = evaluateEwaybillEligibility(
    { NetAmount: 50000 },
    { goodsTransported: true, dispatchState: "27", deliveryState: "27", supplyType: "Outward", documentType: "INV", verifiedRule: "INTRASTATE_VERIFIED" },
  );
  assert.equal(notRequired.status, "Not Required");
});

test("action-specific eligibility distinguishes IRN and E-Way Bill status", () => {
  assert.deepEqual(evaluateDocumentActions({}), { irnPresent: false, ewayStatus: "Pending", cancelled: false });
  assert.deepEqual(evaluateDocumentActions({ IRNNo: "IRN-1", EwayBillNo: "" }), { irnPresent: true, ewayStatus: "Pending", cancelled: false });
  assert.equal(evaluateDocumentActions({ EwayBillNo: "EWB-1" }).ewayStatus, "Generated");
  assert.equal(evaluateDocumentActions({ BillStatus: "CANCELLED" }).cancelled, true);
  assert.equal(evaluateDocumentActions({ EwayBillStatus: "Expired", EwayBillNo: "EWB-OLD" }).ewayStatus, "Expired");
});

test("batch eligibility evaluates 1000 normal-size records within the target", () => {
  const invoices = Array.from({ length: 1000 }, (_, index) => ({ NetAmount: 50000 + index, BillStatus: "ACTIVE" }));
  const started = performance.now();
  for (const invoice of invoices) evaluateEwaybillEligibility(invoice, {});
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 100, `Eligibility batch took ${elapsed.toFixed(2)} ms`);
});
