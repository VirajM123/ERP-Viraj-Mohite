import mongoose from "mongoose";

const resultCollection = "GST_Results";

export const normalizeGstResponse = (response = {}) => ({
  irn: String(response.IRN || response.irn || "").trim(),
  ackNo: String(response.AckNo || response.ackNo || response.acknowledgementNo || "").trim(),
  ackDate: String(response.AckDate || response.ackDate || response.acknowledgementDate || "").trim(),
  signedInvoice: response.SignedInvoice || response.signedInvoice || null,
  signedQrCode: response.SignedQRCode || response.SignedQrCode || response.signedQrCode || null,
  ewayBillNo: String(response.EwayBillNo || response.ewayBillNo || response.EwbNo || "").trim(),
  ewayBillDate: String(response.EwayBillDate || response.ewayBillDate || response.ewbDate || "").trim(),
  validUntil: String(response.ValidUntil || response.validUntil || "").trim(),
  providerReference: String(response.ProviderReference || response.providerReference || "").trim(),
  documentNo: String(response.DocNo || response.DocumentNo || response.docNo || "").trim(),
  documentDate: String(response.DocDate || response.DocumentDate || response.docDate || "").trim(),
  status: String(response.Status || response.status || "Outcome Unknown").trim(),
});

export const persistGstResponse = async ({
  distributorId,
  firmId,
  sellerGstin,
  invoiceIdentity,
  documentType,
  operationId,
  response,
}) => {
  if (!mongoose.isValidObjectId(invoiceIdentity)) throw new Error("INVALID_INVOICE_ID");
  if (!distributorId || !firmId || !sellerGstin) throw new Error("INVALID_GST_SCOPE");
  const normalized = normalizeGstResponse(response);
  const row = {
    distributorId: String(distributorId),
    firmId: String(firmId),
    sellerGstin: String(sellerGstin).toUpperCase(),
    invoiceIdentity: String(invoiceIdentity),
    documentType: String(documentType),
    operationId: String(operationId),
    ...normalized,
    createdAt: new Date(),
  };
  await mongoose.connection.collection(resultCollection).insertOne(row);
  return row;
};

export const listGstResponses = async ({ distributorId, firmId, invoiceIdentity, documentType }) => {
  const filter = { distributorId: String(distributorId), firmId: String(firmId) };
  if (invoiceIdentity) filter.invoiceIdentity = String(invoiceIdentity);
  if (documentType) filter.documentType = String(documentType);
  return mongoose.connection.collection(resultCollection).find(filter).sort({ createdAt: -1 }).limit(100).toArray();
};
