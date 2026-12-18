import mongoose from "mongoose";
import QRCode from "qrcode";
import { dateKey } from "../../../shared/einvoiceJson.js";
import { financialYearFor } from "../../businessDate.js";

const resultCollection = "GST_Results";
const GSTIN_PATTERN = /^\d{2}[A-Z0-9]{13}$/;

export const normalizeGstResponse = (response = {}) => {
  const root = response && typeof response === "object" ? response : {};
  const data = root.data && typeof root.data === "object"
    ? root.data
    : (root.Data && typeof root.Data === "object" ? root.Data : {});
  const source = { ...data, ...root };
  return {
  irn: String(source.IRN || source.Irn || source.irn || "").trim(),
  ackNo: String(source.AckNo || source.ackNo || source.acknowledgementNo || "").trim(),
  ackDate: String(source.AckDt || source.AckDate || source.ackDt || source.ackDate || source.acknowledgementDate || "").trim(),
  signedInvoice: source.SignedInvoice || source.signedInvoice || null,
  signedQrCode: source.SignedQRCode || source.SignedQrCode || source.signedQrCode || source.SignedQr || null,
  ewayBillNo: String(source.EwayBillNo || source.ewayBillNo || source.EwbNo || source.EWBillNo || source.ewbillNo || "").trim(),
  ewayBillDate: String(source.EwayBillDate || source.ewayBillDate || source.EwbDt || source.ewbDate || "").trim(),
  validUntil: String(source.ValidUntil || source.validUntil || source.EwbValidTill || source.validUpto || "").trim(),
  providerReference: String(source.ProviderReference || source.providerReference || "").trim(),
  documentNo: String(source.DocNo || source.DocumentNo || source.docNo || "").trim(),
  documentDate: String(source.DocDate || source.DocumentDate || source.docDate || "").trim(),
  status: String(source.Status || source.status || "Outcome Unknown").trim(),
  };
};

export const normalizeGstStatus = (status) => {
  const text = String(status || "").trim();
  if (text === "1" || /^success$/i.test(text)) return "Success";
  if (!text) return "Outcome Unknown";
  return text;
};

export const gstFinancialYearForInvoiceDate = (invoiceDate) => {
  const key = dateKey(String(invoiceDate || ""));
  if (!key) throw new Error("INVALID_INVOICE_DATE");
  return financialYearFor(key);
};

export const hasRequiredGstResponse = (response, documentType) => {
  const normalized = normalizeGstResponse(response);
  if (normalizeGstStatus(normalized.status) !== "Success") return false;
  if (documentType === "E-Invoice") {
    return Boolean(normalized.irn && normalized.ackNo && normalized.ackDate && normalized.signedQrCode);
  }
  if (documentType === "E-Way Bill") return Boolean(normalized.ewayBillNo);
  return false;
};

export const signedQrCodeImage = async (signedQrCode) => {
  const payload = String(signedQrCode || "").trim();
  if (!payload) throw new Error("SIGNED_QR_CODE_REQUIRED");
  return QRCode.toDataURL(payload, { errorCorrectionLevel: "Q", scale: 3 });
};

export const redactGstError = (value) => {
  let text = String(value || "").trim();
  if (!text) return "GST provider validation failed.";
  text = text
    .replace(/(?:authorization|auth|api[_ -]?key|password|token)[=:][^\r\n]*$/gi, "[REDACTED]")
    .replace(/\bbearer\s+[A-Za-z0-9._~+/=-]+/gi, "[REDACTED]")
    .replace(/https?:\/\/[^\s"'}]+/gi, "[REDACTED_URL]")
    .replace(/[\r\n]+/g, " ");
  if (text.length > 500) text = text.slice(0, 500).trim();
  return text || "GST provider validation failed.";
};

export const persistGstResponse = async ({
  distributorId,
  firmId,
  sellerGstin,
  invoiceIdentity,
  invoiceDate,
  documentType,
  operationId,
  response,
  verified = false,
}) => {
  if (verified !== true) throw new Error("UNVERIFIED_PROVIDER_RESPONSE");
  if (!mongoose.isValidObjectId(invoiceIdentity)) throw new Error("INVALID_INVOICE_ID");
  const normalizedSellerGstin = String(sellerGstin || "").trim().toUpperCase();
  if (!distributorId || !firmId || !GSTIN_PATTERN.test(normalizedSellerGstin)) throw new Error("INVALID_GST_SCOPE");
  const financialYear = gstFinancialYearForInvoiceDate(invoiceDate);
  if (!hasRequiredGstResponse(response, documentType)) throw new Error("INCOMPLETE_OFFICIAL_GST_RESPONSE");
  const normalized = normalizeGstResponse(response);
  const row = {
    distributorId: String(distributorId),
    firmId: String(firmId),
    sellerGstin: normalizedSellerGstin,
    invoiceIdentity: String(invoiceIdentity),
    invoiceDate: String(invoiceDate),
    financialYear,
    documentType: String(documentType),
    operationId: String(operationId),
    ...normalized,
    verified: true,
    createdAt: new Date(),
  };
  const collection = mongoose.connection.collection(resultCollection);
  const identity = {
    distributorId: row.distributorId,
    firmId: row.firmId,
    sellerGstin: row.sellerGstin,
    invoiceIdentity: row.invoiceIdentity,
    financialYear: row.financialYear,
    documentType: row.documentType,
  };
  await collection.updateOne(
    identity,
    { $set: row },
    { upsert: true },
  );
  return row;
};

export const listGstResponses = async ({ distributorId, firmId, invoiceIdentity, documentType }) => {
  const filter = { distributorId: String(distributorId), firmId: String(firmId) };
  if (invoiceIdentity) filter.invoiceIdentity = String(invoiceIdentity);
  if (documentType) filter.documentType = String(documentType);
  return mongoose.connection.collection(resultCollection).find(filter).sort({ createdAt: -1 }).limit(100).toArray();
};

export const syncVerifiedGstMetadata = async ({
  distributorId,
  firmId,
  sellerGstin,
  invoiceIdentity,
  invoiceDate,
  documentType,
  response,
}) => {
  if (!mongoose.isValidObjectId(invoiceIdentity)) throw new Error("INVALID_INVOICE_ID");
  const normalizedSellerGstin = String(sellerGstin || "").trim().toUpperCase();
  if (!distributorId || !firmId || !GSTIN_PATTERN.test(normalizedSellerGstin)) throw new Error("INVALID_GST_SCOPE");
  const financialYear = gstFinancialYearForInvoiceDate(invoiceDate);
  if (!hasRequiredGstResponse(response, documentType)) throw new Error("INCOMPLETE_OFFICIAL_GST_RESPONSE");
  const normalized = normalizeGstResponse(response);
  const update = { $set: {} };
  let officialIdentifierFound = false;
  if (documentType === "E-Invoice") {
    if (normalized.irn) {
      update.$set.IRNNo = normalized.irn;
      officialIdentifierFound = true;
    }
    if (normalized.ackNo) update.$set.AckNo = normalized.ackNo;
    if (normalized.ackDate) update.$set.AckDate = normalized.ackDate;
    if (normalized.signedQrCode) {
      update.$set.SignedQRCode = String(normalized.signedQrCode);
      update.$set.QRCode = await signedQrCodeImage(normalized.signedQrCode);
    }
    if (normalized.signedInvoice) update.$set.SignedInvoice = String(normalized.signedInvoice);
    update.$set.EInvoiceStatus = normalizeGstStatus(normalized.status);
  }
  if (documentType === "E-Way Bill" && normalized.ewayBillNo) {
    update.$set.EwayBillNo = normalized.ewayBillNo;
    officialIdentifierFound = true;
  }
  if (documentType === "E-Way Bill") {
    if (normalized.ewayBillDate) update.$set.EwayBillDate = normalized.ewayBillDate;
    if (normalized.validUntil) update.$set.EwayBillValidUntil = normalized.validUntil;
    update.$set.EwayBillStatus = normalizeGstStatus(normalized.status);
  }
  if (normalized.providerReference) update.$set.GstProviderReference = normalized.providerReference;
  if (!officialIdentifierFound) throw new Error("MISSING_OFFICIAL_GST_IDENTIFIERS");
  const collection = mongoose.connection.collection("T_Sal_Header");
  const result = await collection.updateOne(
    {
      _id: new mongoose.Types.ObjectId(String(invoiceIdentity)),
      distributorId: String(distributorId),
      firmId: String(firmId),
      BillDate: String(invoiceDate),
      isActive: { $ne: false },
    },
    update,
  );
  if (Number(result.modifiedCount || result.matchedCount || 0) < 1) throw new Error("INVOICE_GST_SYNC_FAILED");
  return { ...normalized, financialYear };
};
