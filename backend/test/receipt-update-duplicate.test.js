import { financialYearFor } from "../businessDate.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { isChequePaymentMode, normalizePaymentMode } from "../paymentModes.js";
import { requireCurrentVersion, requireSameNumber } from "../transactionGuards.js";

const source = (await readFile(new URL("../transaction.js", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const start = source.indexOf('router.put(\n  "/receipt/:id"');
const end = source.indexOf('\nrouter.get(\n  "/receipt/:id"', start);
assert.ok(start >= 0 && end > start);

async function updateReceipt({ series = "A", number = 1, others = [], saveError } = {}) {
  let handler;
  const receipt = {
    _id: "current", distributorId: "D", firmId: "F", billSeries: "A", rno: 1, updatedAt: "2026-12-01T00:00:00.000Z", manualNumber: true,
    status: "POSTED", receiptBills: [], receiptAmount: 100,
    toObject() { return { ...this }; },
    async save() { if (saveError) throw saveError; return this; },
  };
  const records = [receipt, ...others];
  const session = { async withTransaction(fn) { await fn(); }, async endSession() {} };
  const context = vm.createContext({
    router: { put(...args) { handler = args.at(-1); } },
    securityRouter: { authorizeRequest() {} },
    mongoose: {
      startSession: async () => session,
      Types: { ObjectId: { isValid: () => true } },
      connection: { collection: () => ({}) },
    },
    tenantFilter: (req, extra) => ({ ...extra, ...req.auth }),
    Receipt: {
      findOne(filter) {
        const found = records.find((row) => row.distributorId === filter.distributorId && row.firmId === filter.firmId &&
          (filter._id?.$ne ? row._id !== filter._id.$ne : row._id === filter._id) &&
          (filter.rno === undefined || row.rno === filter.rno) &&
          (filter.billSeries === undefined || row.billSeries === filter.billSeries) &&
          (filter.status === undefined || row.status === filter.status));
        return { then: (resolve, reject) => Promise.resolve(found).then(resolve, reject),
          lean: async () => found, session: async () => found };
      },
    },
    normalizePaymentMode, isChequePaymentMode, financialYearFor,
    requireVoucherId() {}, requireCurrentVersion, requireSameNumber, receiptBillCheck: async () => () => {},
    receiptHasCheque: () => false, releaseReceiptAllocationsForReversal: async () => {},
    postingLedgerCode: async (_auth, value) => value,
    requireVoucherDate() {}, requireOpenVoucherPeriod: async () => {},
    requirePostingAccount: async (_auth, value) => value, requireReceiptBank: async () => {},
    reverseOpeningAwareJournal: async () => {}, postBalancedJournal: async () => {}, writeAuditEvent: async () => {},
    console: { error() {} },
  });
  vm.runInContext(source.match(/^function receiptYearScope[\s\S]*?^}/m)[0] + source.slice(start, end), context);
  const req = { params: { id: "current" }, auth: { distributorId: "D", firmId: "F" },
    body: { rno: number, billSeries: series, bankCash: "Cash", partyId: "P", receiptAmount: 100, receiptBills: [], narration: "Updated", expectedUpdatedAt: "2026-12-01T00:00:00.000Z" } };
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handler(req, res);
  return { res, receipt };
}

test("editing a receipt succeeds when another series uses the same number", async () => {
  const { res, receipt } = await updateReceipt({ others: [{ _id: "other", distributorId: "D", firmId: "F", billSeries: "B", rno: 1 }] });
  assert.equal(res.statusCode, 200);
  assert.equal(receipt.narration, "Updated");
  assert.equal(receipt.billSeries, "A");
});

test("editing to an existing series and number is rejected", async () => {
  const { res } = await updateReceipt({ number: 2, others: [{ _id: "other", distributorId: "D", firmId: "F", billSeries: "A", rno: 2 }] });
  assert.equal(res.statusCode, 409);
});

test("an edit keeps the receipt's own series, whatever bill it settles", async () => {
  const { res, receipt } = await updateReceipt({ series: "B", others: [{ _id: "other", distributorId: "D", firmId: "F", billSeries: "B", rno: 1 }] });
  assert.equal(res.statusCode, 200);
  assert.equal(receipt.billSeries, "A");
});

test("a conflicting concurrent update returns a duplicate conflict", async () => {
  const { res } = await updateReceipt({ saveError: { code: 11000, keyPattern: { billSeries: 1, rno: 1 } } });
  assert.equal(res.statusCode, 409);
});
