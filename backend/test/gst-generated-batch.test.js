import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { createGeneratedGstBatch, claimGeneratedGstBatch, completeGeneratedGstBatch } from "../services/gst/gstGeneratedBatch.js";

test("generated GST batch requires the same firm, selection and payload and is claimed once", async (t) => {
  let row;
  t.mock.method(mongoose.connection, "collection", (name) => {
    assert.equal(name, "GST_GeneratedBatches");
    return {
      insertOne: async (value) => { row = value; },
      findOneAndUpdate: async (filter, update) => {
        if (Object.entries(filter).some(([key, value]) => JSON.stringify(row[key]) !== JSON.stringify(value))) return null;
        Object.assign(row, update.$set);
        return row;
      },
      updateOne: async (filter, update) => {
        if (row._id === filter._id && row.status === filter.status) Object.assign(row, update.$set);
      },
    };
  });
  const base = { distributorId: "D1", firmId: "F1", sellerGstin: "27ABCDE1234F1Z5", invoiceIds: ["B", "A"], documentType: "E-Invoice", payload: [{ DocDtls: { No: "A" } }] };
  const { batchId } = await createGeneratedGstBatch(base);
  assert.equal(row.status, "Generated");
  assert.deepEqual(row.invoiceIds, ["A", "B"]);
  assert.equal(await claimGeneratedGstBatch({ ...base, batchId, firmId: "F2" }), null);
  assert.equal(await claimGeneratedGstBatch({ ...base, batchId, payload: [] }), null);
  assert.equal(await claimGeneratedGstBatch({ ...base, batchId, invoiceIds: ["A"] }), null);
  assert.equal((await claimGeneratedGstBatch({ ...base, batchId })).status, "Submitting");
  assert.equal(await claimGeneratedGstBatch({ ...base, batchId }), null);
  await completeGeneratedGstBatch({ ...base, batchId, status: "Completed" });
  assert.equal(row.status, "Completed");
});
