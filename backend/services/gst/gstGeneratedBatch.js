import crypto from "node:crypto";
import mongoose from "mongoose";

const collection = () => mongoose.connection.collection("GST_GeneratedBatches");
const normalizedIds = (ids) => [...ids.map(String)].sort();
export const gstPayloadHash = (payload) => crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");

export async function createGeneratedGstBatch({ distributorId, firmId, sellerGstin, invoiceIds, documentType, payload, userId }) {
  const batch = {
    _id: crypto.randomUUID(),
    distributorId: String(distributorId), firmId: String(firmId),
    sellerGstin: String(sellerGstin || "").trim().toUpperCase(),
    invoiceIds: normalizedIds(invoiceIds), documentType,
    payloadHash: gstPayloadHash(payload),
    userId: String(userId || ""), status: "Generated", generatedAt: new Date(),
  };
  await collection().insertOne(batch);
  return { batchId: batch._id, generatedAt: batch.generatedAt };
}

export async function claimGeneratedGstBatch({ batchId, distributorId, firmId, sellerGstin, invoiceIds, documentType, payload }) {
  if (!/^[0-9a-f-]{36}$/i.test(String(batchId || ""))) return null;
  return collection().findOneAndUpdate({
    _id: batchId, distributorId: String(distributorId), firmId: String(firmId),
    sellerGstin: String(sellerGstin || "").trim().toUpperCase(),
    invoiceIds: normalizedIds(invoiceIds), documentType,
    payloadHash: gstPayloadHash(payload), status: "Generated",
  }, { $set: { status: "Submitting", submittedAt: new Date() } }, { returnDocument: "after" });
}

export async function completeGeneratedGstBatch({ batchId, distributorId, firmId, status }) {
  if (!["Completed", "Review Required"].includes(status)) throw new Error("Invalid GST batch status.");
  await collection().updateOne({ _id: batchId, distributorId: String(distributorId), firmId: String(firmId), status: "Submitting" }, { $set: { status, completedAt: new Date() } });
}
