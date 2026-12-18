export const GST_OUTCOME = Object.freeze({
  SUCCESS: "SUCCESS",
  FAILED: "FAILED",
  DUPLICATE: "DUPLICATE",
  SKIPPED: "SKIPPED",
  PENDING: "PENDING",
  UNCONFIRMED: "UNCONFIRMED",
});

export function gstInvoiceIdentity(bill = {}) {
  return {
    invoiceId: String(bill._id || bill.invoiceId || ""),
    invoiceNumber: `${String(bill.BillSeries || bill.invoiceSeries || "").trim()}${String(bill.BillNo ?? bill.invoiceNumber ?? "").trim()}`,
    invoiceSeries: String(bill.BillSeries || bill.invoiceSeries || "").trim(),
    invoiceDate: String(bill.BillDate || bill.invoiceDate || "").trim(),
    customerName: String(bill.PartyName || bill.customerName || "").trim(),
  };
}

export function buildGstInvoiceResult({
  bill,
  documentType,
  outcome,
  processingStage = "Completed",
  errorCode = "",
  message = "",
  affectedField = "",
  correctiveAction = "",
  retryEligible = false,
  externalRegistrationConfirmed = false,
  databasePersistenceConfirmed = false,
  existingReference = "",
  operationId = "",
  errors = [],
} = {}) {
  return {
    ...gstInvoiceIdentity(bill),
    documentType,
    outcome,
    processingStage,
    errorCode,
    message,
    affectedField,
    correctiveAction,
    retryEligible,
    externalRegistrationConfirmed,
    databasePersistenceConfirmed,
    existingReference,
    operationId,
    errors,
  };
}

export function summarizeGstOperationResults(results = []) {
  const summary = {
    total: results.length,
    successful: 0,
    failed: 0,
    duplicate: 0,
    skipped: 0,
    pending: 0,
  };
  for (const result of results) {
    if (result.outcome === GST_OUTCOME.SUCCESS) summary.successful += 1;
    else if (result.outcome === GST_OUTCOME.FAILED) summary.failed += 1;
    else if (result.outcome === GST_OUTCOME.DUPLICATE) summary.duplicate += 1;
    else if (result.outcome === GST_OUTCOME.SKIPPED) summary.skipped += 1;
    else summary.pending += 1;
  }
  return summary;
}
