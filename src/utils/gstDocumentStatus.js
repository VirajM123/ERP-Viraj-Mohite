const present = (value) => Boolean(String(value ?? "").trim());

export function gstDocumentStatus(bill = {}) {
  const irn = present(bill.IRNNo || bill.irnNo || bill.IrnNo);
  const eway = present(bill.EwayBillNo || bill.ewayBillNo);
  const failed = /fail|reject|unknown/i.test(`${bill.EInvoiceStatus || ""} ${bill.EwayBillStatus || ""}`);
  const review = /review|reconcil/i.test(`${bill.EInvoiceStatus || ""} ${bill.EwayBillStatus || ""} ${bill.EwayBillApplicability || ""}`);
  // The invoice grid does not contain enough verified movement data to infer E-Way Bill applicability.
  const ewayApplicable = bill.EwayBillApplicability === "Required";
  return { irn, eway, failed, review, ewayApplicable };
}

export function matchesGstDocumentFilter(bill, filter) {
  const status = gstDocumentStatus(bill);
  if (filter === "Pending E-Invoice") return !status.irn;
  if (filter === "Pending E-Way Bill") return status.ewayApplicable && !status.eway;
  if (filter === "Both Pending") return !status.irn && status.ewayApplicable && !status.eway;
  if (filter === "Completed") return !status.failed && !status.review && status.irn && (!status.ewayApplicable || status.eway);
  if (filter === "Failed / Review Required") return status.failed || status.review;
  return true;
}
