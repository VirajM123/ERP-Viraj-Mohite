import test from "node:test";
import assert from "node:assert/strict";
import { reserveSettlementAllocation, resolveLoadedSalesInvoice, settlementInvoiceAction } from "../settlementAllocation.js";

function fixture({ allocated = 0, prior = 0 } = {}) {
  const invoice = { _id: "bill", NetAmount: 1000, receiptAllocated: allocated, PartyCode: "P" };
  const sales = {
    async findOne(filter) { return filter.BillSeries === "S" && filter.BillNo === 1 ? { ...invoice } : null; },
    async updateOne(filter, update) {
      if (update.$max) invoice.receiptAllocated = Math.max(invoice.receiptAllocated, update.$max.receiptAllocated);
      if (update.$inc) {
        if (invoice.NetAmount - invoice.receiptAllocated < update.$inc.receiptAllocated) return { modifiedCount: 0 };
        invoice.receiptAllocated += update.$inc.receiptAllocated;
      }
      return { modifiedCount: 1 };
    },
  };
  const Receipt = { aggregate: () => ({ session: async () => [{ total: prior }] }) };
  return { invoice, args: { sales, Receipt, scope: { distributorId: "D", firmId: "F" }, session: {}, item: { billSeries: "S", billNo: "1", receiptAmount: 400 } } };
}

test("settlement allocates a receipt and exposes the remaining balance", async () => {
  const { invoice, args } = fixture();
  const result = await reserveSettlementAllocation(args);
  assert.equal(invoice.receiptAllocated, 400);
  assert.equal(result.pending, 600);
});

test("prior receipts reduce available balance and full allocation cannot be repeated", async () => {
  const { invoice, args } = fixture({ prior: 600 });
  assert.equal((await reserveSettlementAllocation(args)).pending, 0);
  assert.equal(invoice.receiptAllocated, 1000);
  await assert.rejects(reserveSettlementAllocation(args), /exceeds the pending amount/);
  assert.equal(invoice.receiptAllocated, 1000);
});

test("over-allocation, unknown invoices and invalid amounts are rejected", async () => {
  const { args } = fixture({ allocated: 700 });
  await assert.rejects(reserveSettlementAllocation(args), /exceeds the pending amount/);
  await assert.rejects(reserveSettlementAllocation({ ...args, item: { ...args.item, billNo: "2" } }), /not found/);
  await assert.rejects(reserveSettlementAllocation({ ...args, item: { ...args.item, receiptAmount: 1.001 } }), /two decimal/);
});

test("a settlement receipt reserves the trusted invoice and rejects ambiguous historical receipts", async () => {
  const { args, invoice } = fixture({ prior: 100 });
  const reads = [];
  invoice.BillSeries = "S";
  invoice.BillNo = 1;
  args.sales.findOne = async (filter) => {
    reads.push(filter);
    return typeof filter._id === "string" ? { ...invoice } : { _id: "another-invoice" };
  };
  await assert.rejects(reserveSettlementAllocation({ ...args, invoiceId: "bill" }), { statusCode: 409 });
  assert.equal(invoice.receiptAllocated, 0);
  assert.deepEqual(reads.map(({ _id }) => _id), ["bill", { $ne: "bill" }]);
  assert.ok(reads.every(({ distributorId, firmId }) => distributorId === "D" && firmId === "F"));

  args.sales.findOne = async (filter) => filter._id === "bill" ? { ...invoice } : null;
  assert.equal((await reserveSettlementAllocation({ ...args, invoiceId: "bill" })).pending, 500);
  assert.equal(invoice.receiptAllocated, 500);
});
test("a collection removal requires no invoice cancellation action", () => {
  assert.equal(settlementInvoiceAction({ cancel: "Y" }), "REMOVE_FROM_LOAD");
  assert.equal(settlementInvoiceAction({ cancel: "Y", cancelInvoice: true }), "CANCEL_INVOICE");
  assert.equal(settlementInvoiceAction({ pending: "Y", transferToNextLoad: true }), null);
});

test("settlement resolves an immutable invoice under the authenticated load and rejects ambiguous legacy rows", async () => {
  const scope = { distributorId: "D1", firmId: "F1" };
  const load = { LoadSeries: "L", LoadNo: 7 };
  const session = {};
  const invoice = { _id: "trusted-id" };
  let results = [invoice];
  let filter;
  const sales = {
    find(query) {
      filter = query;
      return { limit: (size) => {
        assert.equal(size, 2);
        return { session: (value) => {
          assert.equal(value, session);
          return Promise.resolve(results);
        } };
      } };
    },
  };
  const resolve = (snapshot) => resolveLoadedSalesInvoice({ sales, scope, load, snapshot, session });
  assert.equal(await resolve({ SalesBillId: invoice._id, BillNo: 999 }), invoice);
  assert.deepEqual(filter, {
    ...scope, _id: invoice._id, LoadSeries: "L", LoadNo: 7,
    isActive: { $ne: false }, IsBillCancelled: { $ne: true }, BillStatus: { $not: /^cancelled$/i },
  });
  results = [invoice, { _id: "other" }];
  await assert.rejects(resolve({ BillSeries: "UE", BillNo: 95, BillDate: "2026-01-02", PartyCode: "P" }), { statusCode: 409 });
  assert.equal(filter.BillDate, "2026-01-02");
  assert.equal(filter.PartyCode, "P");
  results = [];
  await assert.rejects(resolve({ SalesBillId: invoice._id }), { statusCode: 409 });
});
