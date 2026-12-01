import { parseArgs } from "node:util";
import mongoose from "mongoose";
import { ChequeInstrument, ChequeLifecycleEvent } from "../bankReconciliationModels.js";
import { createHeldChequeInstrument, findChequeBankAccount, isNonChequePayment } from "../chequeReceiptLifecycle.js";
import { Journal } from "../accounting.js";
import { inspectLegacyCheque } from "../legacyChequeVerification.js";

const { values } = parseArgs({ options: {
  distributor: { type: "string" }, firm: { type: "string" }, receipt: { type: "string" },
  apply: { type: "boolean" }, operator: { type: "string" }, batch: { type: "string" },
} });
const uri = process.env.CHEQUE_MIGRATION_MONGO_URI;
const batchSize = Number(values.batch || 100);
if (!uri || [values.distributor, values.firm].some(value => value !== undefined && !value.trim()) ||
    (values.firm && !values.distributor) ||
    (values.receipt && (!values.firm || !mongoose.isValidObjectId(values.receipt))) ||
    (values.apply && !values.operator?.trim()) || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
  throw new Error("Set CHEQUE_MIGRATION_MONGO_URI. Use --distributor ID [--firm ID [--receipt ObjectId]], --batch 1–500, and --apply --operator ID only for authorized apply.");
}

const scope = {
  ...(values.distributor ? { distributorId: values.distributor } : {}),
  ...(values.firm ? { firmId: values.firm } : {}),
};
const receiptId = values.receipt ? new mongoose.Types.ObjectId(values.receipt) : null;
const filter = { ...scope, ...(receiptId ? { _id: receiptId } : {}) };
const summaries = new Map();
const report = (record, category, extra = {}) => {
  const { distributorId, firmId } = record;
  const key = JSON.stringify([distributorId, firmId]);
  const summary = summaries.get(key) || { distributorId, firmId, counts: {} };
  summary.counts[category] = (summary.counts[category] || 0) + 1;
  summaries.set(key, summary);
  if (category !== "NON_CHEQUE") {
    console.log(JSON.stringify({ distributorId, firmId, id: record._id, receiptNo: record.rno, category, ...extra }));
  }
};

mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);
try {
  await mongoose.connect(uri);
  const receipts = mongoose.connection.collection("T_Receipt");
  const dockets = mongoose.connection.collection("T_PDCDocket");
  if (values.apply) {
    const indexes = await ChequeInstrument.listIndexes();
    const expectedKey = JSON.stringify({ distributorId: 1, firmId: 1, sourceReceiptId: 1 });
    if (!indexes.some(index => index.unique && !index.sparse && !index.partialFilterExpression && JSON.stringify(index.key) === expectedKey)) {
      throw new Error("Apply requires the existing unique cheque instrument index.");
    }
  }
  const session = values.apply ? await mongoose.startSession() : null;
  try {
    for await (const receipt of receipts.find(filter).sort({ _id: 1 }).batchSize(batchSize)) {
      try {
        const tenant = { distributorId: receipt.distributorId, firmId: receipt.firmId };
        const auth = { ...tenant, userId: values.operator?.trim() || "CHEQUE_DIAGNOSTIC" };
        const { category } = await inspectLegacyCheque(receipt, auth);
        report(receipt, category);
        if (category !== "MISSING_INSTRUMENT" || !session) continue;
        let applied = false;
        await session.withTransaction(async () => {
          applied = false;
          const current = await receipts.findOne({ ...tenant, _id: receipt._id }, { session });
          if (!current) return;
          const assessment = await inspectLegacyCheque(current, auth, session);
          if (assessment.category !== "MISSING_INSTRUMENT") return;
          await createHeldChequeInstrument({ auth }, assessment.payment, session, {
            status: "LEGACY_UNVERIFIED", eventType: "MIGRATED",
            reason: "Created during legacy migration. Physical cheque verification required.",
          });
          applied = true;
        });
        report(receipt, applied ? "CREATED_UNVERIFIED" : "CHANGED_DURING_APPLY");
      } catch (error) {
        report(receipt, "REVIEW_ERROR", { errorType: error.name, code: error.code });
        process.exitCode = 1;
      }
    }
    const instrumentFilter = { ...scope, ...(receiptId ? { sourceReceiptId: receiptId } : {}) };
    const statuses = ChequeInstrument.schema.path("status").enumValues;
    for await (const duplicate of Journal.aggregate([
      { $match: { ...scope, sourceType: "RECEIPT", status: "POSTED", reversalOf: null, ...(receiptId ? { sourceId: String(receiptId) } : {}) } },
      { $group: { _id: { distributorId: "$distributorId", firmId: "$firmId", sourceId: "$sourceId" }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ]).cursor({ batchSize })) {
      const { distributorId, firmId, sourceId } = duplicate._id;
      if (!mongoose.isValidObjectId(sourceId)) continue;
      const instrument = await ChequeInstrument.exists({ distributorId, firmId, sourceReceiptId: sourceId });
      if (instrument) report({ distributorId, firmId, _id: sourceId }, "POSSIBLE_DUPLICATE_RECEIPT_POSTING", { count: duplicate.count });
    }
    const bankMappings = new Map();
    for await (const instrument of ChequeInstrument.find(instrumentFilter).lean().cursor({ batchSize })) {
      const tenant = { distributorId: instrument.distributorId, firmId: instrument.firmId };
      if (!tenant.distributorId || !tenant.firmId) {
        report(instrument, "INVALID_TENANT");
        continue;
      }
      const receipt = await receipts.findOne({ ...tenant, _id: instrument.sourceReceiptId });
      if (!receipt) report(instrument, "SOURCE_RECEIPT_MISSING_OR_CROSS_TENANT");
      if (!statuses.includes(instrument.status)) report(instrument, "INVALID_INSTRUMENT_STATUS");
      if (!(await ChequeLifecycleEvent.exists({ ...tenant, chequeInstrumentId: instrument._id }))) {
        report(instrument, "MISSING_LIFECYCLE_EVENTS");
      }
      if (receipt) {
        if (isNonChequePayment(receipt)) report(instrument, "NON_CHEQUE_WITH_INSTRUMENT");
        if (String(receipt.pdcDocketId || "") !== String(instrument.currentDocketId || "")) {
          report(instrument, "RECEIPT_DOCKET_MISMATCH");
        }
        if (String(receipt.bankCash || "").trim() !== instrument.houseBankAccountId) {
          report(instrument, "BANK_KEY_REVIEW");
        }
      }
      const bankKey = JSON.stringify([tenant.distributorId, tenant.firmId, instrument.houseBankAccountId]);
      if (!bankMappings.has(bankKey)) {
        const bank = await findChequeBankAccount({ ...tenant, userId: "CHEQUE_DIAGNOSTIC" }, instrument.houseBankAccountId);
        bankMappings.set(bankKey, Boolean(bank));
      }
      if (!bankMappings.get(bankKey)) report(instrument, "INSTRUMENT_BANK_MAPPING_REQUIRED");
      if (instrument.currentDocketId && !(await dockets.findOne({
        ...tenant, _id: instrument.currentDocketId, "cheques.chequeInstrumentId": instrument._id,
      }, { projection: { _id: 1 } }))) {
        report(instrument, "INSTRUMENT_DOCKET_MISMATCH");
      }
    }
    const docketFilter = {
      ...scope, status: { $ne: "REVERSED" }, documentStatus: { $ne: "CANCELLED" },
      ...(receiptId ? { "cheques.receiptId": String(receiptId) } : {}),
    };
    for await (const docket of dockets.find(docketFilter).batchSize(batchSize)) {
      const tenant = { distributorId: docket.distributorId, firmId: docket.firmId };
      if (!tenant.distributorId || !tenant.firmId || !Array.isArray(docket.cheques)) {
        report(docket, "INVALID_DOCKET");
        continue;
      }
      const rows = docket.cheques.filter(row => !receiptId || row.receiptId === String(receiptId));
      const ids = rows.map(row => row.chequeInstrumentId).filter(id => mongoose.isValidObjectId(id));
      const instruments = await ChequeInstrument.find({ ...tenant, _id: { $in: ids } }).select("_id sourceReceiptId currentDocketId status").lean();
      const byId = new Map(instruments.map(instrument => [String(instrument._id), instrument]));
      const mismatches = rows.filter(row => {
        const instrument = byId.get(String(row.chequeInstrumentId));
        return !instrument || String(instrument.currentDocketId) !== String(docket._id) ||
          String(instrument.sourceReceiptId) !== row.receiptId || instrument.status !== row.status;
      }).length;
      if (mismatches) report(docket, "DOCKET_INSTRUMENT_MISMATCH", { rows: mismatches });
    }
  } finally {
    if (session) await session.endSession();
  }
} finally {
  await mongoose.disconnect();
}
console.log(JSON.stringify({ mode: values.apply ? "apply" : "preview", summaries: [...summaries.values()] }));
