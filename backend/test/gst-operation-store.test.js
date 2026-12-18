import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { createGstOperation, updateGstOperation } from "../services/gst/gstOperationStore.js";

test("GST operation records retain invoice financial year for reconciliation", async (t) => {
  let inserted;
  let capturedUpdate;
  t.mock.method(mongoose.connection, "collection", (name) => {
    assert.equal(name, "GST_Operations");
    return {
      findOne: async () => null,
      insertOne: async (row) => { inserted = row; },
      updateOne: async (filter, update) => { capturedUpdate = { filter, update }; },
    };
  });

  await createGstOperation({
    operationId: "operation-1",
    distributorId: "D-A",
    firmId: "F-A",
    sellerGstin: "27ABCDE1234F1Z5",
    invoiceIdentity: "507f1f77bcf86cd799439011",
    financialYear: "2026-27",
    environment: "production",
    documentType: "E-Invoice",
    operationType: "einvoice",
  });
  await updateGstOperation({
    distributorId: "D-A",
    firmId: "F-A",
    operationId: "operation-1",
    financialYear: "2026-27",
  });

  assert.equal(inserted.financialYear, "2026-27");
  assert.equal(inserted.environment, "production");
  assert.equal(capturedUpdate.filter.operationId, "operation-1");
  assert.equal(capturedUpdate.update.$set.financialYear, "2026-27");
});
