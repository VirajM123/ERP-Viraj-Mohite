import mongoose from "mongoose";
import { financialYearFor } from "./businessDate.js";

const counterSchema = new mongoose.Schema({
  distributorId: { type: String, required: true }, firmId: { type: String, required: true },
  financialYear: { type: String, required: true }, documentType: { type: String, required: true },
  series: { type: String, default: "" }, value: { type: Number, default: 0 },
  typedNumbers: { type: Number },
}, { timestamps: true, collection: "Sys_DocumentCounter" });
counterSchema.index({ distributorId: 1, firmId: 1, financialYear: 1, documentType: 1, series: 1 }, { unique: true });
const DocumentCounter = mongoose.models.Sys_DocumentCounter || mongoose.model("Sys_DocumentCounter", counterSchema);
const documentCounterFilter = ({ distributorId, firmId, documentType, series = "", documentDate }) =>
  ({ distributorId, firmId, financialYear: financialYearFor(documentDate), documentType, series });

// Reads the counter without moving it.
export const lastIssuedNumber = async (options) =>
  Number((await DocumentCounter.findOne(documentCounterFilter(options)).select({ value: 1 }).lean())?.value || 0);

export const nextDocumentNumber = async ({ distributorId, firmId, documentType, series = "", documentDate, session, minimumValue = 0, transactionValues }) => {
  const counterFilter = documentCounterFilter({ distributorId, firmId, documentType, series, documentDate });
  const counterKey = JSON.stringify(Object.values(counterFilter));
  const knownValues = transactionValues && session?.inTransaction() ? transactionValues : undefined;
  const previous = knownValues?.get(counterKey);
  const minimum = Number(minimumValue || 0);

  // Keep an existing counter at least level with the latest saved document.
  // A value already incremented in this transaction can satisfy that floor.
  if (!Number.isFinite(previous) || !(previous >= minimum)) {
    try {
      await DocumentCounter.updateOne(
        counterFilter,
        // Mongoose adds insert defaults to this object, including __v.
        { $max: { value: minimum }, $setOnInsert: { ...counterFilter } },
        { upsert: true, session }
      );
    } catch (error) {
      // Outside a transaction, retry against the counter created by the winner.
      if (error?.code !== 11000 || session) throw error;

      await DocumentCounter.updateOne(counterFilter, { $max: { value: minimum } });
    }
  }

  const counter = await DocumentCounter.findOneAndUpdate(
    counterFilter,
    { $inc: { value: 1 } },
    { new: true, session, runValidators: true }
  );
  knownValues?.set(counterKey, counter.value);
  return counter.value;
};

// Makes vouchers with typed numbers and new automatic numbers of one series wait
// for each other inside their transactions. The counter's value does not move.
export const lockDocumentCounter = ({ minimumValue = 0, session, ...options }) => DocumentCounter.updateOne(
  documentCounterFilter(options), { $inc: { typedNumbers: 1 }, $setOnInsert: { value: Number(minimumValue || 0) } }, { upsert: true, session },
);

export async function reserveDocumentNumberRange(options, count) {
  const { session } = options;
  if (!session?.inTransaction() || !Number.isSafeInteger(count) || count < 2) {
    throw new Error("A document number range requires an active transaction and at least two documents.");
  }
  const first = await nextDocumentNumber(options);
  const remaining = count - 1;
  // Historical non-integral counters retain their original one-at-a-time path.
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(first + remaining)) {
    return { first, last: first };
  }
  const filter = documentCounterFilter(options);
  const result = await DocumentCounter.updateOne(
    { ...filter, value: first }, { $inc: { value: remaining } }, { session, runValidators: true },
  );
  if (result.matchedCount === 0) return { first, last: first };
  if (result.modifiedCount !== 1) throw new Error("Could not reserve the document number range.");
  const last = first + remaining;
  options.transactionValues?.set(JSON.stringify(Object.values(filter)), last);
  return { first, last };
}
