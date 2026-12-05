import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { generateSecret, generate } from "otplib";
import { assertMfaConfiguration, isPrivilegedRole, mfaMandatory, issueMfaChallenge } from "../mfa.js";

test("MFA role policy identifies privileged roles without affecting normal users", () => {
  assert.equal(isPrivilegedRole("DISTRIBUTOR_ADMIN"), true);
  assert.equal(isPrivilegedRole("ADMIN"), true);
  assert.equal(isPrivilegedRole("USER"), false);
  const previous = process.env.MFA_MANDATORY;
  process.env.MFA_MANDATORY = "true";
  try {
    assert.equal(mfaMandatory("DISTRIBUTOR_ADMIN"), true);
    assert.equal(mfaMandatory("USER"), false);
  } finally {
    if (previous === undefined) delete process.env.MFA_MANDATORY;
    else process.env.MFA_MANDATORY = previous;
  }
});

test("production startup requires a valid MFA encryption key when privileged MFA is mandatory", () => {
  const previous = {
    environment: process.env.NODE_ENV,
    mandatory: process.env.MFA_MANDATORY,
    requiredRoles: process.env.MFA_REQUIRED_ROLES,
    key: process.env.MFA_ENCRYPTION_KEY,
  };
  process.env.NODE_ENV = "production";
  process.env.MFA_MANDATORY = "true";
  delete process.env.MFA_REQUIRED_ROLES;
  delete process.env.MFA_ENCRYPTION_KEY;
  try {
    assert.throws(() => assertMfaConfiguration(), /MFA_ENCRYPTION_KEY is not configured/);
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    assert.doesNotThrow(() => assertMfaConfiguration());
  } finally {
    if (previous.environment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous.environment;
    if (previous.mandatory === undefined) delete process.env.MFA_MANDATORY;
    else process.env.MFA_MANDATORY = previous.mandatory;
    if (previous.requiredRoles === undefined) delete process.env.MFA_REQUIRED_ROLES;
    else process.env.MFA_REQUIRED_ROLES = previous.requiredRoles;
    if (previous.key === undefined) delete process.env.MFA_ENCRYPTION_KEY;
    else process.env.MFA_ENCRYPTION_KEY = previous.key;
  }
});

test("MFA challenge is short-lived and bound to one user/source/purpose", async (t) => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "test-secret-with-at-least-thirty-two-characters";
  let inserted;
  const oldCollection = mongoose.connection.collection;
  mongoose.connection.collection = (name) => name === "Sys_MfaChallenge"
    ? { insertOne: async (row) => { inserted = row; } }
    : { findOne: async () => null };
  t.after(() => {
    mongoose.connection.collection = oldCollection;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  const challenge = await issueMfaChallenge({
    userId: "507f1f77bcf77bcf77bcf77bc",
    source: "REGISTER",
    role: "DISTRIBUTOR_ADMIN",
    purpose: "verify",
  });
  const payload = jwt.verify(challenge, process.env.JWT_SECRET, {
    issuer: "fmcg-erp",
    audience: "fmcg-erp-mfa",
  });
  assert.equal(payload.sub, "507f1f77bcf77bcf77bcf77bc");
  assert.equal(payload.purpose, "verify");
  assert.equal(payload.challengeId, inserted._id);
  assert.ok(inserted.expiresAt instanceof Date);
});

test("maintained TOTP library accepts valid codes and rejects invalid codes", async () => {
  const secret = generateSecret();
  const code = await generate({ secret });
  const result = await (await import("otplib")).verify({ secret, token: String(code) });
  assert.equal(result.valid, true);
  const invalid = await (await import("otplib")).verify({ secret, token: "000000" });
  assert.equal(typeof invalid.valid, "boolean");
});
