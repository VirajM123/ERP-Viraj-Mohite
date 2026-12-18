import mongoose from "mongoose";

const collectionName = "GST_Operations";

export const createGstOperation = async (operation) => {
  const now = new Date();
  const collection = mongoose.connection.collection(collectionName);
  const identity = {
    distributorId: String(operation.distributorId),
    firmId: String(operation.firmId),
    operationId: String(operation.operationId),
  };
  const existing = await collection.findOne(identity);
  if (existing) return existing;
  const row = {
    _id: identity.operationId,
    operationId: String(operation.operationId),
    distributorId: String(operation.distributorId),
    firmId: String(operation.firmId),
    sellerGstin: String(operation.sellerGstin || "").toUpperCase(),
    invoiceIdentity: String(operation.invoiceIdentity),
    financialYear: String(operation.financialYear || ""),
    documentType: String(operation.documentType),
    operationType: String(operation.operationType),
    environment: String(operation.environment || "sandbox"),
    status: String(operation.status || "Pending"),
    manualOrAutomatic: String(operation.manualOrAutomatic || "manual"),
    initiatingUserId: String(operation.initiatingUserId || ""),
    retryCount: 0,
    reconciliationStatus: String(operation.reconciliationStatus || "Not Required"),
    einvoiceStatus: "Pending",
    ewayBillStatus: "Not Applicable",
    createdAt: now,
    updatedAt: now,
  };
  try {
    await collection.insertOne(row);
    return row;
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const duplicate = await collection.findOne(identity);
    if (!duplicate) throw error;
    return duplicate;
  }
};

export const updateGstOperation = async ({ distributorId, firmId, operationId, status, reconciliationStatus, providerReference, errorCode, retryCount, einvoiceStatus, ewayBillStatus, financialYear }) => {
  const update = { $set: { updatedAt: new Date() } };
  if (status) update.$set.status = status;
  if (reconciliationStatus) update.$set.reconciliationStatus = reconciliationStatus;
  if (providerReference) update.$set.providerReference = String(providerReference);
  if (errorCode) update.$set.errorCode = String(errorCode);
  if (Number.isSafeInteger(retryCount) && retryCount >= 0) update.$set.retryCount = retryCount;
  if (einvoiceStatus) update.$set.einvoiceStatus = einvoiceStatus;
  if (ewayBillStatus) update.$set.ewayBillStatus = ewayBillStatus;
  if (financialYear) update.$set.financialYear = String(financialYear);
  return mongoose.connection.collection(collectionName).updateOne(
    { distributorId: String(distributorId), firmId: String(firmId), operationId: String(operationId) },
    update,
  );
};

export const claimGstOperation = async ({ distributorId, firmId, operationId }) => {
  return mongoose.connection.collection(collectionName).findOneAndUpdate(
    {
      distributorId: String(distributorId),
      firmId: String(firmId),
      operationId: String(operationId),
      status: { $in: ["Pending", "Queued", "Failed"] },
    },
    { $set: { status: "Submitting", updatedAt: new Date() }, $inc: { retryCount: 1 } },
    { returnDocument: "after" },
  );
};

export const listGstOperations = async ({ distributorId, firmId, limit = 100, status, documentType }) => {
  const filter = { distributorId: String(distributorId), firmId: String(firmId) };
  if (status) filter.status = String(status);
  if (documentType) filter.documentType = String(documentType);
  return mongoose.connection.collection(collectionName)
    .find(filter)
    .sort({ createdAt: -1 })
    .limit(Math.min(100, Math.max(1, Number(limit || 100))))
    .toArray();
};
