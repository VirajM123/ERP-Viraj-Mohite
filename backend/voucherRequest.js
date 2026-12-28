import { createHash } from "node:crypto";
import mongoose from "mongoose";

// A repeated save of the same voucher (double click, lost reply) returns the
// voucher saved the first time. The document id is derived from the request key,
// so the database's own _id index refuses a second copy and no new index is needed.
const failure = (message, statusCode) => Object.assign(new Error(message), { statusCode });
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const ordered = (value) => Array.isArray(value) ? value.map(ordered)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered(value[key])]))
  : value;

export function voucherRequest(req, { documentType, numberField }) {
  const { distributorId, firmId } = req.auth;
  const { idempotencyKey: bodyKey, [numberField]: number, ...content } = req.body || {};
  const key = String(req.get?.("Idempotency-Key") || bodyKey || "").trim();
  if (!key) return { fields: { _id: new mongoose.Types.ObjectId() }, replay: async () => null };
  if (key.length < 16 || key.length > 200) throw failure("A stable Idempotency-Key is required.", 400);
  const _id = new mongoose.Types.ObjectId(sha256([distributorId, firmId, documentType, key].join("\0")).slice(0, 24));
  const requestFingerprint = sha256(JSON.stringify(ordered(content)));
  return {
    fields: { _id, requestFingerprint },
    // The voucher this request saved earlier, or null.
    replay: async (Model, session = null) => {
      const saved = await Model.findOne({ _id, distributorId, firmId }).session(session);
      if (!saved) return null;
      if (saved.requestFingerprint !== requestFingerprint || (saved.manualNumber && Number(number) !== saved[numberField])) {
        throw failure("This request was already used to save a different voucher. Open a new voucher and enter it again.", 409);
      }
      if (saved.status === "REVERSED") throw failure("This voucher was already saved and later cancelled. Open a new voucher to enter it again.", 409);
      return saved;
    },
  };
}
