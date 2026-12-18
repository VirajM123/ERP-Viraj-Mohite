import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { validateGstImportCandidate, retainUnverifiedGstImport, hasTrustedGstImportEvidence } from "../services/gst/gstImportReview.js";

test("manual GST response requires matching seller and document and remains unverified", async (t) => {
  const bill = { BillSeries: "S", BillNo: 1, BillDate: "2026-04-01", IRNNo: "" };
  const firm = { gstNo: "27ABCDE1234F1Z5" };
  const response = { SellerGstin: firm.gstNo, DocNo: "S1", DocDate: "01/04/2026", IRN: "synthetic-irn", AckNo: "synthetic-ack" };
  assert.equal(validateGstImportCandidate({ response, bill, firm, documentType: "E-Invoice" }).normalized.irn, "synthetic-irn");
  assert.throws(() => validateGstImportCandidate({ response: { ...response, SellerGstin: "29ABCDE1234F1Z5" }, bill, firm, documentType: "E-Invoice" }), /SELLER_GSTIN_MISMATCH/);
  assert.throws(() => validateGstImportCandidate({ response: { ...response, DocNo: "S2" }, bill, firm, documentType: "E-Invoice" }), /DOCUMENT_NUMBER_MISMATCH/);
  assert.throws(() => validateGstImportCandidate({ response, bill: { ...bill, IRNNo: "other-irn" }, firm, documentType: "E-Invoice" }), /EXISTING_GST_METADATA_CONFLICT/);
  let inserted;
  t.mock.method(mongoose.connection, "collection", (name) => {
    assert.equal(name, "GST_ImportReviews");
    return { updateOne: async (_filter, update) => { inserted = update.$setOnInsert; return { upsertedCount: 1 }; } };
  });
  await retainUnverifiedGstImport({ distributorId: "D", firmId: "F", invoiceId: "id", documentType: "E-Invoice", response, normalized: validateGstImportCandidate({ response, bill, firm, documentType: "E-Invoice" }).normalized });
  assert.equal(inserted.verified, false);
  assert.equal(inserted.status, "Pending Review");
  assert.equal(hasTrustedGstImportEvidence(response), false);
  assert.equal(hasTrustedGstImportEvidence({ status: "1", ProviderReference: "provider-id", SignedInvoice: "signed-payload" }), false);
});
