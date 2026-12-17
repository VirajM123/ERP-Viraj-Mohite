const BUSINESS_CONFIRMATION_THRESHOLD = 100000;

const text = (value) => String(value ?? "").trim();

export function safeInvoiceAmount(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.round((number + Number.EPSILON) * 100) / 100;
}

export function requiresOneLakhConfirmation(value) {
  const amount = safeInvoiceAmount(value);
  return amount !== null && amount > BUSINESS_CONFIRMATION_THRESHOLD;
}

export function getExistingEwayStatus(invoice = {}) {
  const value = text(invoice.EwayBillNo || invoice.ewayBillNo || invoice.EWayBillNo);
  if (!value) return "Pending";
  const status = text(invoice.EwayBillStatus || invoice.ewayBillStatus).toLowerCase();
  if (status.includes("cancel")) return "Cancelled";
  if (status.includes("expire")) return "Expired";
  return "Generated";
}

export function evaluateEwaybillEligibility(invoice = {}, transport = {}) {
  const amount = safeInvoiceAmount(invoice.NetAmount);
  const existingStatus = getExistingEwayStatus(invoice);
  const reasonCodes = [];
  const reasons = [];

  if (amount === null) {
    reasonCodes.push("MISSING_INVOICE_AMOUNT");
    reasons.push("The authoritative invoice amount is missing or invalid.");
  }

  if (!text(invoice.BillStatus) || text(invoice.BillStatus).toUpperCase() === "ACTIVE") {
  } else if (/cancel/i.test(text(invoice.BillStatus))) {
    reasonCodes.push("CANCELLED_INVOICE");
    reasons.push("A cancelled invoice cannot generate a new GST document.");
  }
  if (invoice.IsBillCancelled === true || invoice.IsCancelled === true) {
    reasonCodes.push("CANCELLED_INVOICE");
    reasons.push("A cancelled invoice cannot generate a new GST document.");
  }

  if (existingStatus === "Generated") {
    reasonCodes.push("EWAY_ALREADY_GENERATED");
    reasons.push("An E-Way Bill already exists; duplicate generation is blocked.");
  } else if (existingStatus === "Expired" || existingStatus === "Cancelled") {
    reasonCodes.push("EWAY_LIFECYCLE_REVIEW_REQUIRED");
    reasons.push("The existing E-Way Bill is cancelled or expired and requires an approved lifecycle operation.");
  }

  const dispatchState = text(transport.dispatchState || invoice.DispatchState || invoice.dispatchState);
  const deliveryState = text(transport.deliveryState || invoice.DeliveryState || invoice.deliveryState);
  const supplyType = text(transport.supplyType || invoice.SupplyType || invoice.supplyType);
  const documentType = text(transport.documentType || invoice.BillType || invoice.DocumentType);
  const goodsTransported = transport.goodsTransported ?? invoice.GoodsTransported;

  if (!dispatchState || !deliveryState) {
    reasonCodes.push("MOVEMENT_STATES_NOT_CONFIRMED");
    reasons.push("Dispatch and delivery states have not been confirmed from authoritative dispatch data.");
  }
  if (!supplyType || !documentType) {
    reasonCodes.push("SUPPLY_OR_DOCUMENT_TYPE_MISSING");
    reasons.push("Supply type or document type is unavailable.");
  }
  if (goodsTransported !== true) {
    reasonCodes.push("GOODS_MOVEMENT_NOT_CONFIRMED");
    reasons.push("This invoice does not confirm that goods are being transported.");
  }

  let status = "Review Required";
  const verifiedRule = transport.verifiedRule === "INTERSTATE_VERIFIED"
    || transport.verifiedRule === "INTRASTATE_VERIFIED"
    || transport.verifiedRule === "EXEMPTION_VERIFIED";
  if (reasonCodes.includes("CANCELLED_INVOICE") || reasonCodes.includes("EWAY_ALREADY_GENERATED") || reasonCodes.includes("EWAY_LIFECYCLE_REVIEW_REQUIRED")) {
    status = "Review Required";
  } else if (verifiedRule && amount !== null && goodsTransported === true && dispatchState && deliveryState && supplyType && documentType) {
    if (transport.verifiedRule === "EXEMPTION_VERIFIED") status = "Not Required";
    else status = amount > 50000 ? "Required" : "Not Required";
  }

  return {
    status,
    reasonCodes: [...new Set(reasonCodes)],
    reasons: [...new Set(reasons)],
    existingEwayStatus: existingStatus,
    businessConfirmationRequired: requiresOneLakhConfirmation(amount),
    manualReviewRequired: status === "Review Required",
  };
}

export function evaluateDocumentActions(invoice = {}) {
  const irnPresent = Boolean(text(invoice.IRNNo || invoice.irnNo || invoice.IrnNo));
  const ewayStatus = getExistingEwayStatus(invoice);
  const cancelled = invoice.IsBillCancelled === true || invoice.IsCancelled === true || /cancel/i.test(text(invoice.BillStatus));
  return { irnPresent, ewayStatus, cancelled };
}
