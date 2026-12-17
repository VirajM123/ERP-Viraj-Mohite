import crypto from "node:crypto";
import jwt from "jsonwebtoken";

const AUDIENCE = "fmcg-erp-einvoice-confirmation";
const ISSUER = "fmcg-erp";
const DEFAULT_EXPIRY_SECONDS = 300;

const secret = () => {
  const value = String(process.env.JWT_SECRET || "").trim();
  if (value.length < 32) throw new Error("JWT_SECRET must contain at least 32 characters.");
  return value;
};

function stableKeySort(value) {
  if (Array.isArray(value)) return value.map(stableKeySort);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableKeySort(value[key])]));
}

export const stableConfirmationJson = (value) => JSON.stringify(stableKeySort(value));

export const confirmationFingerprint = (value) => crypto.createHash("sha256")
  .update(stableConfirmationJson(value))
  .digest("hex");

export const issueEinvoiceConfirmation = ({ auth, invoiceIds, invoiceValues, actions, transport, eligibilityVersion = "phase32-v1" }) => {
  const jti = crypto.randomUUID();
  const fingerprint = confirmationFingerprint({ invoiceIds: [...invoiceIds].sort(), invoiceValues, actions, transport, eligibilityVersion });
  const expiresIn = Math.max(60, Number(process.env.EINVOICE_CONFIRMATION_EXPIRY_SECONDS || DEFAULT_EXPIRY_SECONDS));
  const token = jwt.sign({
    purpose: "einvoice-json-confirmation",
    jti,
    sub: String(auth.id || ""),
    distributorId: String(auth.distributorId || ""),
    firmId: String(auth.firmId || ""),
    invoiceIds: [...invoiceIds],
    invoiceValues,
    actions,
    transport,
    fingerprint,
    eligibilityVersion,
  }, secret(), { algorithm: "HS256", issuer: ISSUER, audience: AUDIENCE, expiresIn });
  return { token, jti, fingerprint, expiresIn };
};

export const verifyEinvoiceConfirmation = ({ token, auth, invoiceIds, invoiceValues, actions, transport, eligibilityVersion = "phase32-v1" }) => {
  if (!token) {
    const error = new Error("This invoice requires E-Way Bill confirmation before E-Invoice JSON generation.");
    error.code = "CONFIRMATION_REQUIRED";
    throw error;
  }
  let payload;
  try {
    payload = jwt.verify(token, secret(), { algorithms: ["HS256"], issuer: ISSUER, audience: AUDIENCE });
  } catch (cause) {
    const error = new Error(cause.name === "TokenExpiredError" ? "The confirmation expired. Review the current invoices again." : "The confirmation authorization is invalid.");
    error.code = cause.name === "TokenExpiredError" ? "CONFIRMATION_EXPIRED" : "CONFIRMATION_INVALID";
    throw error;
  }
  if (payload.purpose !== "einvoice-json-confirmation") {
    const error = new Error("The confirmation authorization is invalid.");
    error.code = "CONFIRMATION_INVALID";
    throw error;
  }
  if (payload.sub !== String(auth.id || "") || payload.distributorId !== String(auth.distributorId || "") || payload.firmId !== String(auth.firmId || "")) {
    const error = new Error("The confirmation authorization does not belong to this user or firm.");
    error.code = "CONFIRMATION_SCOPE_MISMATCH";
    throw error;
  }
  const currentFingerprint = confirmationFingerprint({ invoiceIds: [...invoiceIds].sort(), invoiceValues, actions, transport, eligibilityVersion });
  if (payload.eligibilityVersion !== eligibilityVersion || payload.fingerprint !== currentFingerprint) {
    const error = new Error("The invoice or document actions changed after review. Please review the current invoices again.");
    error.code = "INVOICE_CHANGED";
    throw error;
  }
  return payload;
};
