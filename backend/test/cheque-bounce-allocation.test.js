import test from "node:test";
import assert from "node:assert/strict";
import { bouncedReceiptDiscountTotal, releaseBouncedReceiptAllocations } from "../chequeBounceAllocation.js";

const session = { inTransaction: () => true };
const receipt = bills => ({ distributorId: "D1", firmId: "F1", receiptBills: bills });
const bill = (no, nowAdjust, discAmt = 0) => ({ trnSeries: "S", trnNo: String(no), nowAdjust, discAmt });
function sales(rows) {
  return {
    find(filter) { return { limit() { return this; }, async toArray() { return rows.filter(r => r.distributorId === filter.distributorId && r.firmId === filter.firmId && r.BillSeries === filter.BillSeries && r.BillNo === filter.BillNo); } }; },
    async updateOne(filter, update) {
      const row = rows.find(r => r._id === filter._id && r.receiptAllocated >= filter.receiptAllocated.$gte);
      if (!row) return { modifiedCount: 0 };
      row.receiptAllocated += update.$inc.receiptAllocated;
      return { modifiedCount: 1 };
    },
  };
}
test("bounce reopens each allocated bill, including its recorded discount", async () => {
  const rows = [1, 2].map(BillNo => ({ _id: BillNo, distributorId: "D1", firmId: "F1", BillSeries: "S", BillNo, receiptAllocated: BillNo === 1 ? 60 : 45 }));
  await releaseBouncedReceiptAllocations({ receipt: receipt([bill(1, 60), bill(2, 40, 5)]), distributorId: "D1", firmId: "F1", session, salesCollection: sales(rows) });
  assert.deepEqual(rows.map(row => row.receiptAllocated), [0, 0]);
});
test("bounce can reverse the exact discount credited to the party", () => {
  assert.equal(bouncedReceiptDiscountTotal(receipt([bill(1, 90, 10)])), 10);
  assert.equal(bouncedReceiptDiscountTotal(receipt([bill(1, 100, 0)])), 0);
});
test("bounce releases opening allocations and rejects ambiguous legacy data", async () => {
  const calls = [];
  const options = { distributorId: "D1", firmId: "F1", session, salesCollection: sales([]), releaseOpeningAllocation: async (...args) => calls.push(args) };
  await releaseBouncedReceiptAllocations({ ...options, receipt: receipt([{ openingTransactionId: "open", nowAdjust: 25, discAmt: 0 }]) });
  assert.equal(calls[0][1], 25);
  await assert.rejects(releaseBouncedReceiptAllocations({ ...options, receipt: receipt([{ ...bill(1, 10), legacyUnmatched: true }]) }), /manual allocation review/);
});
test("bounce rejects wrong tenant, missing invoices and operations outside a transaction", async () => {
  const options = { distributorId: "D1", firmId: "F1", session, salesCollection: sales([]) };
  await assert.rejects(releaseBouncedReceiptAllocations({ ...options, receipt: receipt([bill(1, 10)]) }), /identified uniquely/);
  await assert.rejects(releaseBouncedReceiptAllocations({ ...options, firmId: "F2", receipt: receipt([]) }), /does not belong/);
  await assert.rejects(releaseBouncedReceiptAllocations({ ...options, session: { inTransaction: () => false }, receipt: receipt([]) }), /requires a database transaction/);
});
