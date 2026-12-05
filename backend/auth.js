import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { readBrowserSession, validBrowserCsrf } from "./browserSessions.js";
import { assertMfaConfiguration, mfaMandatory } from "./mfa.js";

const BCRYPT_ROUNDS = 12;
const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;
const PUBLIC_API_PATHS = new Set([
  "/login",
  "/login/firms",
  "/register",
  "/mfa/enroll",
  "/mfa/enroll/confirm",
  "/mfa/verify",
  "/connection-status",
  "/bill-print/health",
]);

const TENANT_KEYS = new Map([
  ["firmid", "firmId"],
  ["distributorid", "distributorId"],
  ["x-firm-id", "firmId"],
  ["x-distributor-id", "distributorId"],
]);

export const validatePasswordStrength = (value) => {
  const password = String(value || "");
  // bcrypt silently ignores bytes after 72; reject new passwords that would
  // otherwise be indistinguishable from another password with the same prefix.
  if (password.length < 12 || Buffer.byteLength(password, "utf8") > 72) return false;
  return /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password) && /[^A-Za-z0-9]/.test(password);
};

export const isPasswordHash = (value = "") => /^\$2[aby]\$(?:0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/.test(String(value));

export const hashPassword = (value) => bcrypt.hash(String(value), BCRYPT_ROUNDS);

export const verifyPassword = async (candidate, stored) => {
  if (!stored) return false;
  // bcrypt ignores bytes after 72. Reject a longer candidate so appending
  // arbitrary characters cannot authenticate as the same password.
  if (isPasswordHash(stored) && Buffer.byteLength(String(candidate), "utf8") > 72) return false;
  if (isPasswordHash(stored)) return bcrypt.compare(String(candidate), String(stored));
  if (process.env.BCRYPT_ONLY === "true" || /^\$2/i.test(String(stored))) return false;
  return String(candidate) === String(stored);
};

// Legacy plaintext credentials are upgraded only after a successful login.
export const migrateLegacyPassword = async (model, id, candidate, stored) => {
  if (!isPasswordHash(stored)) {
    await model.updateOne(
      { _id: id, password: stored },
      { $set: { password: await hashPassword(candidate), oldPassword: "" } }
    );
  }
};

const jwtSecret = () => {
  const value = String(process.env.JWT_SECRET || "").trim();
  if (value.length < 32) {
    const error = new Error("JWT_SECRET must contain at least 32 characters.");
    error.code = "JWT_SECRET_INVALID";
    throw error;
  }
  return value;
};

export const assertSecurityConfiguration = () => {
  jwtSecret();
  if (process.env.NODE_ENV === "production") {
    const origins = String(process.env.CORS_ORIGINS || "").split(",").map((value) => value.trim()).filter(Boolean);
    if (origins.length === 0 || origins.some((origin) => /localhost|127\.0\.0\.1/i.test(origin))) {
      const error = new Error("Production CORS_ORIGINS must contain the deployed frontend origin.");
      error.code = "CORS_ORIGINS_INVALID";
      throw error;
    }
    assertMfaConfiguration();
  }
};

export const requireRoles = (...roles) => {
  const allowed = new Set(roles.map((role) => String(role).trim().toUpperCase()));
  return (req, res, next) => {
    if (!req.auth || !allowed.has(String(req.auth.role || "").toUpperCase())) {
      return res.status(403).json({ success: false, message: "Administrator permission is required." });
    }
    next();
  };
};

export const issueAccessToken = (user, source, assurance = {}) =>
  jwt.sign(
    {
      sub: String(user._id),
      src: source,
      firmId: String(user.firmId || ""),
      distributorId: String(user.distributorId || ""),
      ver: Number(user.sessionVersion || 0),
      amr: assurance.mfaVerified ? ["pwd", "mfa"] : ["pwd"],
    },
    jwtSecret(),
    { issuer: "fmcg-erp", audience: "fmcg-erp-web", expiresIn: SESSION_MAX_AGE_SECONDS }
  );

const resolvePrincipal = async (payload) => {
  if (!mongoose.isValidObjectId(payload.sub)) return null;
  const collectionName = payload.src === "REGISTER" ? "Mas_Register" : "Mas_User";
  const record = await mongoose.connection.collection(collectionName).findOne({
    _id: new mongoose.Types.ObjectId(payload.sub),
    isActive: true,
  });
  if (!record) return null;
  if (
    String(record.firmId || "") !== String(payload.firmId || "") ||
    String(record.distributorId || "") !== String(payload.distributorId || "") ||
    Number(record.sessionVersion || 0) !== Number(payload.ver || 0)
  ) return null;
  const assurance = Array.isArray(payload.amr) ? payload.amr : [];
  if (mfaMandatory(record.role) && !assurance.includes("mfa")) return null;
  return {
    id: String(record._id),
    userId: String(record.userId || record.userName || ""),
    userName: String(record.userName || ""),
    distributorId: String(record.distributorId || ""),
    firmId: String(record.firmId || ""),
    firmName: String(record.firmName || ""),
    role: String(record.role || "USER").trim().toUpperCase(),
    salesmanCode: String(record.salesmanCode || "").trim(),
    source: payload.src,
  };
};

export const hasTenantMismatch = (value, principal, seen = new WeakSet()) => {
  if (!value || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    const principalKey = TENANT_KEYS.get(String(key).toLowerCase());
    if (principalKey && child != null && String(child).trim() && String(child) !== String(principal[principalKey] || "")) {
      return true;
    }
    if (child && typeof child === "object" && hasTenantMismatch(child, principal, seen)) return true;
  }
  return false;
};

const rejectTenantMismatch = (req, principal) =>
  [req.body, req.query, req.params, req.headers].some((source) => hasTenantMismatch(source, principal));

export const authenticateApi = async (req, res, next) => {
  if (req.method === "OPTIONS" || PUBLIC_API_PATHS.has(req.path)) return next();
  try {
    const session = await readBrowserSession(req);
    const match = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
    if (!session && !match) return res.status(401).json({ success: false, message: "Authentication required." });
    if (!session && match && req.headers.origin && process.env.REJECT_BROWSER_BEARER === "true") return res.status(401).json({ success: false, message: "Browser session required." });
    if (session && !["GET", "HEAD", "OPTIONS"].includes(req.method) && !validBrowserCsrf(req, session)) return res.status(403).json({ success: false, message: "Invalid request origin or CSRF token." });
    const payload = jwt.verify(session ? session.token : match[1], jwtSecret(), {
      algorithms: ["HS256"],
      maxAge: SESSION_MAX_AGE_SECONDS,
      issuer: "fmcg-erp",
      audience: "fmcg-erp-web",
    });
    const principal = await resolvePrincipal(payload);
    if (!principal) return res.status(401).json({ success: false, message: "User session is no longer valid." });
    if (rejectTenantMismatch(req, principal)) {
      return res.status(403).json({ success: false, message: "Cross-firm access is not allowed." });
    }
    req.auth = principal;
    req.browserSession = session;
    req.security = principal;
    if (req.body && typeof req.body === "object") {
      req.body.distributorId ||= principal.distributorId;
      req.body.firmId ||= principal.firmId;
      req.body.firmName ||= principal.firmName;
      if (Object.prototype.hasOwnProperty.call(req.body, "DistributorId")) req.body.DistributorId = principal.distributorId;
      if (Object.prototype.hasOwnProperty.call(req.body, "FirmId")) req.body.FirmId = principal.firmId;
    }
    next();
  } catch (error) {
    const message = error?.name === "TokenExpiredError" ? "Session expired." : "Invalid authentication token.";
    return res.status(401).json({ success: false, message });
  }
};

export const createRateLimiter = ({ windowMs, max, paths = null }) => {
  const buckets = new Map();
  let indexReady = false;
  return async (req, res, next) => {
    if (paths && !paths.has(req.path)) return next();
    const now = Date.now();
    const accountKey = paths
      ? String(req.body?.userName || req.body?.firmCode || "").trim().toLowerCase()
      : "";
    const key = `${req.ip}:${req.path}:${accountKey}`;
    if (paths && process.env.NODE_ENV === "production" && mongoose.connection.readyState !== 1) {
      return res.status(503).json({ success: false, message: "Authentication protection is temporarily unavailable." });
    }
    if (process.env.NODE_ENV === "production" && mongoose.connection.readyState === 1) {
      try {
        const collection = mongoose.connection.collection("Sys_RateLimit");
        if (!indexReady) {
          await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
          indexReady = true;
        }
        const windowStart = Math.floor(now / windowMs) * windowMs;
        const distributed = await collection.findOneAndUpdate(
          { _id: `${req.path}:${req.ip}:${accountKey}:${windowStart}` },
          { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(windowStart + windowMs) } },
          { upsert: true, returnDocument: "after" }
        );
        const count = Number(distributed?.count || 0);
        res.setHeader("RateLimit-Limit", String(max));
        res.setHeader("RateLimit-Remaining", String(Math.max(0, max - count)));
        if (count > max) return res.status(429).json({ success: false, message: "Too many requests. Please try again later." });
        return next();
      } catch {
        if (paths) return res.status(503).json({ success: false, message: "Authentication protection is temporarily unavailable." });
      }
    }
    const current = buckets.get(key);
    const bucket = !current || current.resetAt <= now ? { count: 0, resetAt: now + windowMs } : current;
    bucket.count += 1;
    buckets.set(key, bucket);
    res.setHeader("RateLimit-Limit", String(max));
    res.setHeader("RateLimit-Remaining", String(Math.max(0, max - bucket.count)));
    if (bucket.count > max) return res.status(429).json({ success: false, message: "Too many requests. Please try again later." });
    if (buckets.size > 10000) {
      for (const [bucketKey, value] of buckets) if (value.resetAt <= now) buckets.delete(bucketKey);
    }
    next();
  };
};
