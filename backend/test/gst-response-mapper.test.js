import test from "node:test";
import assert from "node:assert/strict";
import { normalizeGstResponse } from "../services/gst/gstResponseMapper.js";

test("synthetic GST response normalization preserves exact document identifiers", () => {
  const normalized = normalizeGstResponse({
    IRN: "123456789012345678901234567890",
    AckNo: "100000000001",
    AckDate: "16-12-2026",
    SignedQRCode: "synthetic-signed-qr",
    EwayBillNo: "12345678901234",
  });
  assert.equal(normalized.irn, "123456789012345678901234567890");
  assert.equal(normalized.ackNo, "100000000001");
  assert.equal(normalized.signedQrCode, "synthetic-signed-qr");
  assert.equal(normalized.ewayBillNo, "12345678901234");
});

test("unknown provider response remains an outcome unknown rather than official", () => {
  const normalized = normalizeGstResponse({});
  assert.equal(normalized.status, "Outcome Unknown");
  assert.equal(normalized.irn, "");
  assert.equal(normalized.ewayBillNo, "");
});
