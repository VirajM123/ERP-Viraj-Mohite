import { createHash } from "node:crypto";
import mongoose from "mongoose";

// Marks saved by Bank Reconciliation and Collection Reconciliation. They only
// record that an entry was checked: no voucher, journal, bill or balance is
// ever changed. One document per entry, whose id is derived from the entry, so
// the same entry can never be reconciled twice and its history stays together.
export const refuse = (message, statusCode = 409) => { throw Object.assign(new Error(message), { statusCode }); };
export const reconciliationId = (...parts) => new mongoose.Types.ObjectId(
  createHash("sha256").update(parts.map((part) => String(part ?? "").trim()).join("\0")).digest("hex").slice(0, 24));
export const paise = (value) => Math.round((Number(value) || 0) * 100);

export const reconciliationFields = {
  distributorId: { type: String, required: true }, firmId: { type: String, required: true },
  status: { type: String, enum: ["ACTIVE", "VOIDED"], required: true },
  revision: { type: Number, default: 1 },
  reconciledBy: String, reconciledAt: Date, remark: { type: String, default: "" },
  history: { type: [mongoose.Schema.Types.Mixed], default: [] },
};

const changed = "This entry was changed by another user. Refresh the list and try again.";

export async function saveReconciled(req, Model, _id, fields, event, session) {
  const scope = { distributorId: req.auth.distributorId, firmId: req.auth.firmId };
  const now = new Date();
  const current = await Model.findOne({ _id, ...scope }).session(session).lean();
  const entry = { action: "RECONCILED", at: now, by: req.auth.userId, ...event };
  const values = { ...fields, status: "ACTIVE", reconciledBy: req.auth.userId, reconciledAt: now };
  if (!current) {
    await Model.create([{ _id, ...scope, ...values, history: [entry] }], { session });
    return;
  }
  const result = await Model.updateOne({ _id, ...scope, revision: current.revision },
    { $set: values, $inc: { revision: 1 }, $push: { history: entry } }, { session });
  if (result.modifiedCount !== 1) refuse(changed);
}

export async function saveUnreconciled(req, Model, record, reason, session) {
  const result = await Model.updateOne(
    { _id: record._id, distributorId: req.auth.distributorId, firmId: req.auth.firmId, status: "ACTIVE", revision: record.revision },
    { $set: { status: "VOIDED" }, $inc: { revision: 1 }, $push: { history: { action: "UNRECONCILED", at: new Date(), by: req.auth.userId, reason } } }, { session });
  if (result.modifiedCount !== 1) refuse(changed);
}

export const requireReason = (value) => {
  const reason = String(value || "").trim();
  if (!reason) refuse("Enter a reason for unreconciling.", 400);
  if (reason.length > 500) refuse("The reason is too long.", 400);
  return reason;
};

export const plainText = (value, label, limit = 200) => {
  const text = String(value ?? "").trim();
  if (text.length > limit) refuse(`The ${label} is too long.`, 400);
  return text;
};

export function pageOf(rows, query) {
  const all = query.limit === "all";
  const limit = all ? Math.max(rows.length, 1) : Math.min(200, Math.max(1, Number.parseInt(query.limit, 10) || 20));
  const totalPages = Math.max(1, Math.ceil(rows.length / limit));
  const page = all ? 1 : Math.min(totalPages, Math.max(1, Number.parseInt(query.page, 10) || 1));
  return { rows: rows.slice((page - 1) * limit, page * limit), pagination: { page, limit, total: rows.length, totalPages } };
}

// Runs one action in a transaction and answers in plain words; an unexpected
// fault is logged here and never described to the caller.
export const inTransaction = (label, work) => async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => { result = await work(req, session); });
    res.json({ success: true, ...result });
  } catch (error) {
    if (!error?.statusCode && error?.code !== 11000) console.error(`${label} error:`, error);
    const status = error?.statusCode || (error?.code === 11000 ? 409 : 500);
    res.status(status).json({ success: false, message: error?.statusCode ? error.message : status === 409 ? changed : `${label} could not be completed.` });
  } finally { await session.endSession(); }
};

export const reading = (label, work) => async (req, res) => {
  try {
    const result = await work(req);
    res.set("Cache-Control", "no-store");
    res.json({ success: true, ...result });
  } catch (error) {
    if (!error?.statusCode) console.error(`${label} error:`, error);
    res.status(error?.statusCode || 500).json({ success: false, message: error?.statusCode ? error.message : `${label} could not be loaded.` });
  }
};
