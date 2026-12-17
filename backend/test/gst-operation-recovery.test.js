import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import {
  claimGstOperation,
  createGstOperation,
  listGstOperations,
  updateGstOperation,
} from "../services/gst/gstOperationStore.js";

test("GST operation store persists, claims, retries and recovers independent statuses", async () => {
  const mongod = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1", dbName: "gst_operation_recovery" } });
  try {
    await mongoose.connect(mongod.getUri());
    const operation = {
      operationId: "op-1",
      distributorId: "D-A",
      firmId: "F-A",
      sellerGstin: "27ABCDE1234F1Z5",
      invoiceIdentity: "507f1f77bcf86cd799439011",
      documentType: "E-Invoice",
      operationType: "Mock Submit",
      status: "Pending",
    };
    const created = await createGstOperation(operation);
    assert.equal(created.operationId, "op-1");
    assert.equal((await createGstOperation(operation)).operationId, "op-1");

    const claimed = await claimGstOperation({
      distributorId: "D-A",
      firmId: "F-A",
      operationId: "op-1",
    });
    assert.equal(claimed.value?.status || claimed.status, "Submitting");
    await updateGstOperation({
      distributorId: "D-A",
      firmId: "F-A",
      operationId: "op-1",
      status: "Outcome Unknown",
      reconciliationStatus: "Reconciliation Required",
      einvoiceStatus: "Outcome Unknown",
      ewayBillStatus: "Pending",
    });
    const rows = await listGstOperations({ distributorId: "D-A", firmId: "F-A" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "Outcome Unknown");
    assert.equal(rows[0].einvoiceStatus, "Outcome Unknown");
    assert.equal(rows[0].ewayBillStatus, "Pending");
  } finally {
    await mongoose.disconnect();
    await mongod.stop();
  }
});
