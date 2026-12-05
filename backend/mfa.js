import crypto from "node:crypto";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import QRCode from "qrcode";
import { generateSecret, generateURI, generate, verify } from "otplib";

const CHALLENGE_SECONDS = 5 * 60;
const MAX_ATTEMPTS = 5;
const RECOVERY_CODE_COUNT = 10;
const PRIVILEGED_ROLES = new Set(["DISTRIBUTOR_ADMIN", "ADMIN", "MANAGER"]);

const jwtSecret = () => {
  const secret = String(process.env.JWT_SECRET || "");
  if (secret.length < 32) throw new Error("JWT_SECRET must contain at least 32 characters.");
  return secret;
};

const mfaKey = () => {
  const encoded = String(process.env.MFA_ENCRYPTION_KEY || "");
  if (!encoded) throw Object.assign(new Error("MFA_ENCRYPTION_KEY is not configured."), { statusCode: 503 });
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw Object.assign(new Error("MFA_ENCRYPTION_KEY must encode exactly 32 bytes."), { statusCode: 503 });
  return key;
};

export const isPrivilegedRole = (role) =>
  PRIVILEGED_ROLES.has(String(role || "").trim().toUpperCase());

export const mfaMandatory = (role) => {
  if (!isPrivilegedRole(role)) return false;
  const forced = String(process.env.MFA_REQUIRED_ROLES || "").split(",").map((value) => value.trim().toUpperCase()).filter(Boolean);
  if (forced.length) return forced.includes(String(role).trim().toUpperCase());
  return process.env.MFA_MANDATORY === "true";
};

export const assertMfaConfiguration = () => {
  if (process.env.NODE_ENV !== "production") return;
  const mandatory = ["DISTRIBUTOR_ADMIN", "ADMIN", "MANAGER"].some(mfaMandatory);
  if (mandatory) mfaKey();
};

const encryptSecret = (secret) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", mfaKey(), iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    content: encrypted.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
};

const decryptSecret = (value) => {
  if (!value?.iv || !value?.content || !value?.tag) throw new Error("MFA secret is not configured.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", mfaKey(), Buffer.from(value.iv, "base64"));
  decipher.setAuthTag(Buffer.from(value.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(value.content, "base64")), decipher.final()]).toString("utf8");
};

const recoveryCode = () => crypto.randomBytes(5).toString("hex").toUpperCase();
const recoveryDigest = (code) => crypto.createHash("sha256").update(code.replace(/\s|-/g, "").toUpperCase()).digest("hex");

export const issueMfaChallenge = async ({ userId, source, role, purpose = "verify" }) => {
  const challengeId = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + CHALLENGE_SECONDS * 1000);
  await mongoose.connection.collection("Sys_MfaChallenge").insertOne({
    _id: challengeId,
    userId: String(userId),
    source,
    role,
    purpose,
    attempts: 0,
    expiresAt,
  });
  const challenge = jwt.sign(
    { sub: String(userId), src: source, purpose, challengeId, mfa: "pending" },
    jwtSecret(),
    { issuer: "fmcg-erp", audience: "fmcg-erp-mfa", expiresIn: CHALLENGE_SECONDS },
  );
  return challenge;
};

const consumeChallenge = async (challenge, purpose) => {
  const payload = jwt.verify(challenge, jwtSecret(), { issuer: "fmcg-erp", audience: "fmcg-erp-mfa", algorithms: ["HS256"] });
  if (payload.purpose !== purpose) throw Object.assign(new Error("Invalid MFA challenge."), { statusCode: 403 });
  const collection = mongoose.connection.collection("Sys_MfaChallenge");
  const row = await collection.findOneAndUpdate(
    { _id: payload.challengeId, userId: String(payload.sub), purpose, expiresAt: { $gt: new Date() }, attempts: { $lt: MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { returnDocument: "after" },
  );
  if (!row) throw Object.assign(new Error("MFA challenge expired or exhausted."), { statusCode: 401 });
  return payload;
};

export const createMfaRouter = ({ issueAccessToken, createBrowserSession }) => {
  const router = express.Router();

  const accountCollection = (source) =>
    mongoose.connection.collection(source === "REGISTER" ? "Mas_Register" : "Mas_User");

  router.post("/enroll", async (req, res, next) => {
    try {
      const challenge = String(req.body.challenge || "");
      const payload = await consumeChallenge(challenge, "enroll");
      const collection = accountCollection(payload.src);
      const account = await collection.findOne({ _id: mongoose.Types.ObjectId.isValid(payload.sub) ? new mongoose.Types.ObjectId(payload.sub) : payload.sub });
      if (!account) return res.status(401).json({ success: false, message: "MFA account is unavailable." });
      if (account.mfa?.enabled) return res.status(409).json({ success: false, message: "MFA is already enabled." });
      const secret = generateSecret();
      const issuer = "Total Solution ERP";
      const otpauth = generateURI({
        secret,
        label: String(account.userName || account.userId || payload.sub),
        issuer,
      });
      const qr = await QRCode.toData64URL(otpauth);
      await mongoose.connection.collection("Sys_MfaChallenge").updateOne(
        { _id: payload.challengeId },
        { $set: { pendingEncryptedSecret: encryptSecret(secret) } },
      );
      res.json({ success: true, qr, otpauth, expiresIn: CHALLENGE_SECONDS });
    } catch (error) { next(error); }
  });

  router.post("/enroll/confirm", async (req, res, next) => {
    try {
      const challenge = String(req.body.challenge || "");
      const code = String(req.body.code || "").replace(/\s/g, "");
      const payload = await consumeChallenge(challenge, "enroll");
      const row = await mongoose.connection.collection("Sys_MfaChallenge").findOne({ _id: payload.challengeId });
      if (!row?.pendingEncryptedSecret) return res.status(400).json({ success: false, message: "MFA enrollment is not initialized." });
      const secret = decryptSecret(row.pendingEncryptedSecret);
      const confirmation = await verify({ token: code, secret });
      if (!confirmation.valid) return res.status(400).json({ success: false, message: "Invalid authenticator code." });
      const codes = Array.from({ length: RECOVERY_CODE_COUNT }, recoveryCode);
      const collection = accountCollection(payload.src);
      await collection.updateOne(
        { _id: mongoose.Types.ObjectId.isValid(payload.sub) ? new mongoose.Types.ObjectId(payload.sub) : payload.sub },
        { $set: { mfa: { enabled: true, encryptedSecret: row.pendingEncryptedSecret, recoveryCodeHashes: codes.map(recoveryDigest), version: 1 } }, $inc: { sessionVersion: 1 } },
      );
      await mongoose.connection.collection("Sys_MfaChallenge").deleteMany({ userId: String(payload.sub) });
      const account = await collection.findOne({ _id: mongoose.Types.ObjectId.isValid(payload.sub) ? new mongoose.Types.ObjectId(payload.sub) : payload.sub });
      const token = issueAccessToken(account, payload.src, { mfaVerified: true });
      if (req.headers["x-erp-browser"] === "1") {
        const csrf = await createBrowserSession(res, token);
        return res.json({
          success: true,
          csrf,
          recoveryCodes: codes,
          user: {
            id: account._id,
            userId: account.userId || account.userName,
            distributorId: account.distributorId,
            firmId: account.firmId,
            firmName: account.firmName,
            userName: account.userName,
            role: account.role,
            userSource: payload.src,
          },
          message: "MFA enrollment confirmed.",
        });
      }
      res.json({ success: true, token, recoveryCodes: codes, message: "MFA enrollment confirmed." });
    } catch (error) { next(error); }
  });

  router.post("/verify", async (req, res, next) => {
    try {
      const browserLogin = req.headers["x-erp-browser"] === "1";
      if (browserLogin && !req.body.challenge) return res.status(400).json({ success: false, message: "MFA challenge is required." });
      const challenge = String(req.body.challenge || "");
      const payload = await consumeChallenge(challenge, "verify");
      const collection = accountCollection(payload.src);
      const account = await collection.findOne({ _id: mongoose.Types.ObjectId.isValid(payload.sub) ? new mongoose.Types.ObjectId(payload.sub) : payload.sub });
      if (!account?.mfa?.enabled) return res.status(409).json({ success: false, message: "MFA is not enabled." });
      const secret = decryptSecret(account.mfa.encryptedSecret);
      const code = String(req.body.code || "").replace(/\s|-/g, "").toUpperCase();
      let valid = false;
      if (/^\d{6}$/.test(code)) {
        const verification = await verify({ token: code, secret });
        valid = verification.valid;
      }
      if (!valid) {
        const digest = recoveryDigest(code);
        const hashes = Array.isArray(account.mfa.recoveryCodeHashes) ? account.mfa.recoveryCodeHashes : [];
        const index = hashes.indexOf(digest);
        if (index >= 0) {
          hashes.splice(index, 1);
          await collection.updateOne(
            { _id: account._id },
            { $set: { "mfa.recoveryCodeHashes": hashes }, $inc: { sessionVersion: 1 } },
          );
          valid = true;
        }
      }
      if (!valid) return res.status(400).json({ success: false, message: "Invalid MFA code or recovery code." });
      const token = issueAccessToken(account, payload.src, { mfaVerified: true });
      await mongoose.connection.collection("Sys_MfaChallenge").deleteOne({ _id: payload.challengeId });
      if (browserLogin) {
        const csrf = await createBrowserSession(res, token);
        return res.json({ success: true, csrf, user: {
          id: account._id,
          userId: account.userId || account.userName,
          distributorId: account.distributorId,
          firmId: account.firmId,
          firmName: account.firmName,
          userName: account.userName,
          role: payload.role,
          userSource: payload.src,
        } });
      }
      res.json({ success: true, token });
    } catch (error) { next(error); }
  });

  return router;
};
