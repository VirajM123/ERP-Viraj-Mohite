import test from "node:test";
import assert from "node:assert/strict";
import { buildGstInvoiceResult, summarizeGstOperationResults, GST_OUTCOME } from "../services/gst/gstOperationResults.js";

test("GST operation results preserve invoice identity and independent document outcomes", () => {
  const bill = { _id: "507f1f77bcf86cd799439011", BillSeries: "UE-", BillNo: 245, BillDate: "2026-12-18", PartyName: "ABC Traders" };
  const einvoice = buildGstInvoiceResult({
    bill,
    documentType: "E-Invoice",
    outcome: GST_OUTCOME.SUCCESS,
    externalRegistrationConfirmed: true,
    databasePersistenceConfirmed: true,
  });
  const eway = buildGstInvoiceResult({
    bill,
    documentType: "E-Way Bill",
    outcome: GST_OUTCOME.FAILED,
    errorCode: "INVALID_TRANSPORT_DISTANCE",
    message: "Transport distance is invalid.",
    affectedField: "Transport distance",
    correctiveAction: "Enter a valid transport distance.",
    retryEligible: true,
  });
  assert.equal(einvoice.invoiceNumber, "UE-245");
  assert.equal(einvoice.customerName, "ABC Traders");
  assert.equal(eway.documentType, "E-Way Bill");
  assert.equal(eway.retryEligible, true);
  assert.deepEqual(summarizeGstOperationResults([einvoice, eway]), {
    total: 2,
    successful: 1,
    failed: 1,
    duplicate: 0,
    skipped: 0,
    pending: 0,
  });
});

test("GST operation summary counts duplicate, skipped and unconfirmed outcomes", () => {
  const summary = summarizeGstOperationResults([
    { outcome: GST_OUTCOME.DUPLICATE },
    { outcome: GST_OUTCOME.SKIPPED },
    { outcome: GST_OUTCOME.PENDING },
    { outcome: GST_OUTCOME.UNCONFIRMED },
  ]);
  assert.deepEqual(summary, { total: 4, successful: 0, failed: 0, duplicate: 1, skipped: 1, pending: 2 });
});
