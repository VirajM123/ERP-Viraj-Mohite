import crypto from "node:crypto";
import mongoose from "mongoose";
import { normalizeGstResponse } from "./gstResponseMapper.js";

const dateKey = (value) => {
  const text = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(text)) return `${text.slice(6)}-${text.slice(3, 5)}-${text.slice(0, 2)}`;
  return "";
};

export function validateGstImportCandidate({ response, bill, firm, documentType }) {
  if (!response || typeof response !== "object" || Array.isArray(response) || !["E-Invoice", "E-Way Bill"].includes(documentType)) throw new Error("INVALID_RESPONSE_STRUCTURE");
  const source = response.data && typeof response.data === "object" ? { ...response.data, ...response } : response;
  const normalized = normalizeGstResponse(response);
  const seller = String(source.SellerGstin || source.sellerGstin || source.Gstin || source.gstin || source.userGstin || source.fromGstin || source.SellerDtls?.Gstin || "").trim().toUpperCase();
  const firmGstin = String(firm?.gstNo || "").trim().toUpperCase();
  if (!seller || seller !== firmGstin) throw new Error("SELLER_GSTIN_MISMATCH");
  const documentNo = String(normalized.documentNo || source.docNo || source.documentNo || "").trim();
  if (!documentNo || documentNo !== `${bill.BillSeries || ""}${bill.BillNo ?? ""}`) throw new Error("DOCUMENT_NUMBER_MISMATCH");
  const documentDate = dateKey(normalized.documentDate || source.docDate || source.documentDate);
  if (!documentDate || documentDate !== dateKey(bill.BillDate)) throw new Error("DOCUMENT_DATE_MISMATCH");
  const declaredType = String(source.DocumentType || source.documentType || source.DocType || "").trim();
  if (declaredType && declaredType !== documentType) throw new Error("DOCUMENT_TYPE_MISMATCH");
  const identifier = documentType === "E-Invoice" ? normalized.irn : normalized.ewayBillNo;
  if (!identifier) throw new Error("OFFICIAL_IDENTIFIER_MISSING");
  const existing = String(documentType === "E-Invoice" ? bill.IRNNo || "" : bill.EwayBillNo || "").trim();
  if (existing && existing !== identifier) throw new Error("EXISTING_GST_METADATA_CONFLICT");
  return { normalized, alreadyExisting: Boolean(existing), sellerGstin: seller, documentNo, documentDate };
}

export function hasTrustedGstImportEvidence(response) {
  if (!response || typeof response !== "object" || Array.isArray(response)) return false;
  const source = response.data && typeof response.data === "object"
    ? { ...response.data, ...response }
    : response;
  const signedInvoice = source.SignedInvoice || source.signedInvoice || "";
  const signedQrCode = source.SignedQRCode || source.SignedQrCode || source.signedQrCode || "";
  const providerReference = source.ProviderReference || source.providerReference || "";
  const cryptographicEvidence = typeof signedInvoice === "string" && signedInvoice.trim().length > 0
    ? signedInvoice
    : (typeof signedQrCode === "string" && /^.{40,}$/.test(signedQrCode.trim()) ? signedQrCode : "");
  if (!cryptographicEvidence || !providerReference) return false;
  return false;
}

export async function retainUnverifiedGstImport({ distributorId, firmId, invoiceId, documentType, response, normalized, userId }) {
  const payloadHash = crypto.createHash("sha256").update(JSON.stringify(response)).digest("hex");
  const filter = { distributorId: String(distributorId), firmId: String(firmId), invoiceId: String(invoiceId), documentType, payloadHash };
  const result = await mongoose.connection.collection("GST_ImportReviews").updateOne(filter, {
    $setOnInsert: { ...filter, response, normalized, status: "Pending Review", verified: false, importedBy: String(userId || ""), createdAt: new Date() },
  }, { upsert: true });
  return { alreadyImported: Number(result.upsertedCount || 0) === 0 };
}
