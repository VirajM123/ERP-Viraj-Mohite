import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  gstFinancialYearForInvoiceDate,
  hasRequiredGstResponse,
  normalizeGstResponse,
  persistGstResponse,
  normalizeGstStatus,
  redactGstError,
  signedQrCodeImage,
  syncVerifiedGstMetadata,
} from "../services/gst/gstResponseMapper.js";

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

test("unverified provider responses cannot be persisted", async () => {
  await assert.rejects(
    persistGstResponse({
      distributorId: "D-A",
      firmId: "F-A",
      sellerGstin: "27ABCDE1234F1Z5",
      invoiceIdentity: "507f1f77bcf86cd799439011",
      documentType: "E-Invoice",
      operationId: "operation-a",
      response: { IRN: "synthetic" },
      verified: false,
    }),
    /UNVERIFIED_PROVIDER_RESPONSE/,
  );
});

test("desktop DSS response aliases and nested data are normalized", () => {
  const normalized = normalizeGstResponse({
    status: "1",
    data: {
      Irn: "123456789012345678901234567890",
      AckNo: "100000000001",
      AckDt: "17-12-2026",
      SignedQRCode: "signed-payload",
      EwbNo: "123456789012",
      EwbDt: "17-12-2026",
      EwbValidTill: "24-12-2026",
    },
  });
  assert.equal(normalized.irn, "123456789012345678901234567890");
  assert.equal(normalized.ackDate, "17-12-2026");
  assert.equal(normalized.signedQrCode, "signed-payload");
  assert.equal(normalized.ewayBillNo, "123456789012");
  assert.equal(normalized.validUntil, "24-12-2026");
  assert.equal(normalizeGstStatus("1"), "Success");
});

test("official response completeness is service-specific and derives fiscal year from invoice date", () => {
  const invoiceResponse = {
    status: "1",
    data: {
      Irn: "synthetic-irn",
      AckNo: "synthetic-ack",
      AckDt: "17-12-2026",
      SignedQRCode: "synthetic-signed-qr",
    },
  };
  assert.equal(hasRequiredGstResponse(invoiceResponse, "E-Invoice"), true);
  assert.equal(hasRequiredGstResponse({ ...invoiceResponse, data: { Irn: "synthetic-irn" } }, "E-Invoice"), false);
  assert.equal(hasRequiredGstResponse({ status: "1", data: { EwbNo: "12345" } }, "E-Way Bill"), true);
  assert.equal(hasRequiredGstResponse({ status: "1" }, "E-Way Bill"), false);
  assert.equal(gstFinancialYearForInvoiceDate("2026-12-17"), "2026-27");
  assert.throws(() => gstFinancialYearForInvoiceDate("invalid-date"), /INVALID_INVOICE_DATE/);
});

test("verified E-Invoice metadata is date-scoped, creates a QR image, and leaves E-Way status independent", async (t) => {
  let captured;
  t.mock.method(mongoose.connection, "collection", (name) => {
    assert.equal(name, "T_Sal_Header");
    return {
      updateOne: async (filter, update) => {
        captured = { filter, update };
        return { matchedCount: 1, modifiedCount: 1 };
      },
    };
  });
  const result = await syncVerifiedGstMetadata({
    distributorId: "D-A",
    firmId: "F-A",
    sellerGstin: "27ABCDE1234F1Z5",
    invoiceIdentity: "507f1f77bcf86cd799439011",
    invoiceDate: "2026-12-17",
    documentType: "E-Invoice",
    response: {
      status: "1",
      data: {
        Irn: "synthetic-irn",
        AckNo: "synthetic-ack",
        AckDt: "17-12-2026",
        SignedQRCode: "synthetic-signed-qr",
        SignedInvoice: "synthetic-signed-invoice",
      },
    },
  });
  assert.equal(result.financialYear, "2026-27");
  assert.equal(captured.filter.BillDate, "2026-12-17");
  assert.equal(captured.filter.distributorId, "D-A");
  assert.equal(captured.filter.firmId, "F-A");
  assert.equal(captured.update.$set.EInvoiceStatus, "Success");
  assert.equal(captured.update.$set.EwayBillStatus, undefined);
  assert.equal(captured.update.$set.SignedQRCode, "synthetic-signed-qr");
  assert.match(captured.update.$set.QRCode, /^data:image\/png;base64,/);
  assert.equal(await signedQrCodeImage("synthetic-signed-qr").then((image) => image.startsWith("data:image/png;base64,")), true);
});

test("verified E-Way metadata sync leaves IRN and E-Invoice status independent", async (t) => {
  let captured;
  t.mock.method(mongoose.connection, "collection", (name) => {
    assert.equal(name, "T_Sal_Header");
    return {
      updateOne: async (filter, update) => {
        captured = { filter, update };
        return { matchedCount: 1, modifiedCount: 1 };
      },
    };
  });
  await syncVerifiedGstMetadata({
    distributorId: "D-A",
    firmId: "F-A",
    sellerGstin: "27ABCDE1234F1Z5",
    invoiceIdentity: "507f1f77bcf86cd799439011",
    invoiceDate: "2026-12-17",
    documentType: "E-Way Bill",
    response: {
      status: "1",
      data: {
        EwbNo: "123456789012",
        EwbDt: "17-12-2026",
        EwbValidTill: "24-12-2026",
      },
    },
  });
  assert.equal(captured.update.$set.EwayBillNo, "123456789012");
  assert.equal(captured.update.$set.EwayBillDate, "17-12-2026");
  assert.equal(captured.update.$set.EwayBillValidUntil, "24-12-2026");
  assert.equal(captured.update.$set.EwayBillStatus, "Success");
  assert.equal(captured.update.$set.IRNNo, undefined);
  assert.equal(captured.update.$set.EInvoiceStatus, undefined);
});

test("provider errors are shortened and secrets or URLs are redacted", () => {
  const redacted = redactGstError("Authorization: Bearer secret https://provider.invalid/test");
  assert.doesNotMatch(redacted, /secret|provider\.invalid|Bearer/);
  assert.match(redacted, /\[REDACTED\]/);
});
