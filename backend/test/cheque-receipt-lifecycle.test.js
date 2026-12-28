import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import createRouter from "../transaction.js";
import { AuditEvent } from "../audit.js";
import { Journal } from "../accounting.js";
import { PeriodControl } from "../financialPeriods.js";
import { ChequeInstrument, ChequeLifecycleEvent } from "../bankReconciliationModels.js";
import { createHeldChequeInstrument, receiptHasCheque } from "../chequeReceiptLifecycle.js";
import { inspectLegacyCheque, verifyLegacyCheque, documentExistingCheque } from "../legacyChequeVerification.js";

const auth = { distributorId: "DIST-TEST", firmId: "FIRM-TEST", userId: "operator", id: "operator" };
const session = { inTransaction: () => true, withTransaction: async fn => fn(), endSession: async () => {} };
const receipt = {
  _id: new mongoose.Types.ObjectId(), ...auth, receiptSeries: "RC", rno: 122,
  chequeNo: "082981", chequeDate: "2026-01-10", receiptDate: "2026-01-01",
  bankCash: "TEST BANK", status: "POSTED", receiptAmount: 4450,
};

test("receipt classification prioritizes transfer modes and retains leading zeros", () => {
  assert.equal(receiptHasCheque(receipt), true);
  assert.equal(receiptHasCheque({ ...receipt, chequeDate: "", receiptMode: "Cheque" }), true);
  for (const receiptMode of ["Cash", "UPI", "NEFT", "RTGS", "IMPS", "Bank Transfer", "Other"]) {
    assert.equal(receiptHasCheque({ ...receipt, receiptMode, chequeNo: "1234" }), false, receiptMode);
  }
  assert.equal(receiptHasCheque({ ...receipt, receiptMode: "Cheque", chequeNo: "UPI" }), false);
  assert.equal(receiptHasCheque({ ...receipt, receiptMode: "Cheque", upiId: "customer@upi" }), false);
  assert.equal(receiptHasCheque({ ...receipt, chequeNo: "1234", chequeDate: "" }), false);
  assert.equal(receipt.chequeNo, "082981");
});

const query = value => ({
  session() { return this; }, limit() { return this; }, sort() { return this; }, select() { return this; },
  lean() { return value; }, then(resolve) { return Promise.resolve(value).then(resolve); },
});

function lifecycleFixture(t, { accounts = [{}], instrument = null, journal = true, history = null, event = false } = {}) {
  let current = instrument;
  const bankId = new mongoose.Types.ObjectId();
  const events = [];
  const filters = [];
  t.mock.method(mongoose.connection, "collection", name => ({
    find(filter, options) {
      filters.push(filter);
      assert.equal(options.session, session);
      if (name === "T_Receipt") {
        return { toArray: async () => history === name ? [{ bankCash: receipt.bankCash }] : [] };
      }
      assert.equal(name, "Mas_OtherAccount");
      assert.ok(filter.$or.some(alternative => alternative.accountName?.test(receipt.bankCash)));
      return { limit() { return this; }, toArray() { return accounts.map(account => ({ _id: bankId, ...account })); } };
    },
    async findOne(filter) {
      filters.push(filter);
      return name === history ? { _id: new mongoose.Types.ObjectId() } : null;
    },
  }));
  t.mock.method(ChequeInstrument, "findOne", filter => {
    filters.push(filter);
    return query(current);
  });
  t.mock.method(ChequeInstrument, "create", async ([entry], options) => {
    assert.equal(options.session, session);
    current = { ...entry, _id: new mongoose.Types.ObjectId(), __v: 0 };
    return [current];
  });
  t.mock.method(ChequeInstrument, "updateOne", async (filter, update, options) => {
    filters.push(filter);
    assert.equal(options.session, session);
    Object.assign(current, update.$set);
    return { modifiedCount: 1 };
  });
  t.mock.method(ChequeLifecycleEvent, "exists", filter => { filters.push(filter); return query(event); });
  t.mock.method(ChequeLifecycleEvent, "create", async ([entry], options) => {
    assert.equal(options.session, session);
    events.push(entry);
  });
  t.mock.method(Journal, "find", filter => {
    filters.push(filter);
    return query(journal ? [{ lines: [{ accountCode: receipt.bankCash, debit: receipt.receiptAmount }] }] : []);
  });
  return { events, filters };
}

for (const receiptSource of ["DIRECT", "SETTLE_LOAD", "MOBILE"]) {
  test(`${receiptSource} cheque creation is transactional, tenant-scoped and idempotent`, async t => {
    const { events, filters } = lifecycleFixture(t);
    const currentReceipt = { ...receipt, receiptSource };
    const first = await createHeldChequeInstrument({ auth }, currentReceipt, session);
    const second = await createHeldChequeInstrument({ auth }, currentReceipt, session);
    assert.equal(first, second);
    assert.equal(first.status, "HELD");
    assert.equal(first.accountingMode, "LEGACY_BANK_POSTED");
    assert.equal(first.sourceReceiptId, receipt._id);
    assert.equal(first.houseBankAccountId, receipt.bankCash);
    assert.equal(events.length, 1);
    assert.equal(events[0].eventType, "RECEIVED");
    assert.equal(events[0].userId, auth.userId);
    assert.ok(filters.every(filter => filter.distributorId === auth.distributorId && filter.firmId === auth.firmId));
  });
}

test("cash and numeric UPI skip all instrument writes", async t => {
  const find = t.mock.method(ChequeInstrument, "findOne", () => assert.fail("Unexpected instrument lookup"));
  for (const receiptMode of ["Cash", "UPI"]) {
    assert.equal(await createHeldChequeInstrument({ auth }, { ...receipt, receiptMode, chequeNo: "1234" }, session), null);
  }
  assert.equal(find.mock.callCount(), 0);
});

test("bank resolution rejects missing or ambiguous mappings before writing", async t => {
  const { events } = lifecycleFixture(t, { accounts: [] });
  await assert.rejects(createHeldChequeInstrument({ auth }, receipt, session), { statusCode: 422, message: /RC-122, cheque 082981/ });
  assert.equal(events.length, 0);
  assert.equal(ChequeInstrument.create.mock.callCount(), 0);
});

test("creation rejects cross-distributor, cross-firm and non-transactional writes", async () => {
  for (const changes of [{ distributorId: "other" }, { firmId: "other" }]) {
    await assert.rejects(createHeldChequeInstrument({ auth }, { ...receipt, ...changes }, session), /tenant transaction/);
  }
  await assert.rejects(createHeldChequeInstrument({ auth }, receipt, { inTransaction: () => false }), /tenant transaction/);
});

test("desktop import starts unverified and authorized verification changes state without posting", async t => {
  const { events } = lifecycleFixture(t);
  const instrument = await createHeldChequeInstrument({ auth }, receipt, session, { status: "LEGACY_UNVERIFIED", eventType: "IMPORTED" });
  assert.equal(instrument.status, "LEGACY_UNVERIFIED");
  assert.equal((await verifyLegacyCheque({ auth }, receipt, "Physical cheque inspected", session)).status, "HELD");
  assert.equal((await verifyLegacyCheque({ auth }, receipt, "Physical cheque inspected", session)).alreadyVerified, true);
  assert.deepEqual(events.map(event => event.eventType), ["IMPORTED", "LEGACY_VERIFIED"]);
});

test("unmatched bank accounting prevents legacy verification", async t => {
  lifecycleFixture(t, { journal: false });
  assert.equal((await inspectLegacyCheque(receipt, auth, session)).category, "ACCOUNTING_REVIEW");
  await assert.rejects(verifyLegacyCheque({ auth }, receipt, "Physical cheque inspected", session), { statusCode: 409 });
  assert.equal(ChequeInstrument.create.mock.callCount(), 0);
});

for (const [history, category] of [["T_PDCDocket", "ALREADY_DOCKETED"], ["T_ChequeBounce", "POSSIBLE_BOUNCE"], ["T_Receipt", "POSSIBLE_DUPLICATE"]]) {
  test(`legacy ${category} is reported and remains untouched`, async t => {
    lifecycleFixture(t, { history });
    assert.equal((await inspectLegacyCheque(receipt, auth, session)).category, category);
    await assert.rejects(verifyLegacyCheque({ auth }, receipt, "Physical cheque inspected", session), { statusCode: 409 });
    assert.equal(ChequeInstrument.create.mock.callCount(), 0);
  });
}

test("previously corrected instrument is preserved and its current state can be explicitly documented", async t => {
  const instrument = { _id: new mongoose.Types.ObjectId(), status: "HELD", __v: 0, accountingMode: "LEGACY_BANK_POSTED" };
  const { events } = lifecycleFixture(t, { instrument });
  assert.equal((await verifyLegacyCheque({ auth }, receipt, "Physical cheque inspected", session)).alreadyVerified, true);
  assert.equal(ChequeInstrument.create.mock.callCount(), 0);
  assert.equal(ChequeInstrument.updateOne.mock.callCount(), 0);
  await documentExistingCheque({ auth }, receipt, "Current status verified by operator", session);
  assert.equal(instrument.status, "HELD");
  assert.equal(instrument.accountingMode, "LEGACY_BANK_POSTED");
  assert.equal(events[0].eventType, "CURRENT_STATUS_DOCUMENTED");
  assert.equal(events[0].fromStatus, events[0].toStatus);
});

test("legacy verification route requires reconciliation edit permission and rejects mixed-firm batches", async t => {
  const permissions = [];
  const router = createRouter({ authorizeRequest: (...args) => { permissions.push(args); return (_req, _res, next) => next(); } });
  const route = router.stack.find(layer => layer.route?.path === "/pdc-docket/legacy-cheques/verify").route;
  assert.ok(permissions.some(args => args.join("/") === "TRANSACTIONS/BANK_RECONCILIATION/edit"));
  t.mock.method(mongoose, "startSession", async () => ({ withTransaction: async fn => fn(), endSession: async () => {} }));
  t.mock.method(mongoose.models.T_Receipt, "find", filter => {
    assert.equal(filter.distributorId, auth.distributorId);
    assert.equal(filter.firmId, auth.firmId);
    return query([]);
  });
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await route.stack.at(-1).handle({ auth, body: { receiptIds: [String(receipt._id)], confirmedHeld: true, reason: "Verified physical cheque" } }, res);
  assert.equal(res.code, 404);
});

test("future-dated cheques cannot move from a draft to presented", async t => {
  const router = createRouter({ authorizeRequest: () => (_req, _res, next) => next() });
  const handler = router.stack.find(layer => layer.route?.path === "/pdc-docket/:id/present").route.stack.at(-1).handle;
  const id = new mongoose.Types.ObjectId();
  const instrumentId = new mongoose.Types.ObjectId();
  const row = { receiptId: String(receipt._id), chequeInstrumentId: instrumentId, status: "DRAFT_DOCKET" };
  const write = t.mock.method(ChequeInstrument, "updateOne", () => assert.fail("Future cheque must not transition"));
  t.mock.method(mongoose, "startSession", async () => session);
  t.mock.method(PeriodControl, "findOne", () => query(null));
  const bankId = new mongoose.Types.ObjectId();
  t.mock.method(mongoose.connection, "collection", () => ({
    find: () => ({ limit() { return this; }, toArray: async () => [{ _id: bankId }] }),
  }));
  t.mock.method(mongoose.models.T_PDCDocket, "findOne", () => query({
    _id: id, houseBank: receipt.bankCash, documentStatus: "DRAFT", depositDate: "2026-01-01", cheques: [row],
  }));
  t.mock.method(ChequeInstrument, "find", () => query([{ _id: instrumentId, sourceReceiptId: receipt._id, houseBankAccountId: receipt.bankCash }]));
  t.mock.method(mongoose.models.T_Receipt, "find", () => query([receipt]));
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ auth, params: { id: String(id) }, body: { presentedDate: "2026-01-09" } }, res);
  assert.equal(res.code, 409);
  assert.match(res.body.message, /082981.*presentation cannot precede/);
  assert.equal(write.mock.callCount(), 0);
  assert.equal(row.status, "DRAFT_DOCKET");
});

test("an event write failure propagates to the receipt transaction", async t => {
  lifecycleFixture(t);
  ChequeLifecycleEvent.create.mock.mockImplementation(async () => { throw new Error("Event unavailable"); });
  await assert.rejects(createHeldChequeInstrument({ auth }, receipt, session), /Event unavailable/);
  assert.equal(ChequeInstrument.create.mock.callCount(), 1);
  assert.equal(ChequeInstrument.create.mock.calls[0].arguments[1].session, session);
});

function docketFixture(t, { status = "HELD", source = receipt, currentDocketId = null, historical = [] } = {}) {
  const router = createRouter({ authorizeRequest: () => (_req, _res, next) => next() });
  const handler = router.stack.find(layer => layer.route?.path === "/pdc-docket" && layer.route.methods.post).route.stack.at(-1).handle;
  const Docket = mongoose.models.T_PDCDocket;
  const Receipt = mongoose.models.T_Receipt;
  const instrument = { _id: new mongoose.Types.ObjectId(), sourceReceiptId: source._id, status, currentDocketId, houseBankAccountId: source.bankCash, __v: 0 };
  const fixture = lifecycleFixture(t, { instrument, accounts: [{ accountName: source.bankCash, accountCode: "BANK" }] });
  t.mock.method(mongoose, "startSession", async () => session);
  t.mock.method(PeriodControl, "findOne", () => query(null));
  t.mock.method(Docket, "findOne", () => query(null));
  t.mock.method(Docket, "find", () => query(historical));
  t.mock.method(Docket, "create", async ([entry], options) => {
    assert.equal(options.session, session);
    return [{ ...entry, toObject() { return entry; } }];
  });
  t.mock.method(Receipt, "find", filter => {
    assert.equal(filter.distributorId, auth.distributorId);
    assert.equal(filter.firmId, auth.firmId);
    return query([source]);
  });
  t.mock.method(Receipt, "updateOne", async (filter, _update, options) => {
    assert.equal(filter.firmId, auth.firmId);
    assert.equal(options.session, session);
    return { matchedCount: 1 };
  });
  t.mock.method(ChequeInstrument, "find", () => query(status ? [instrument] : []));
  t.mock.method(AuditEvent, "create", async () => []);
  const save = async (cheques = [{ receiptId: String(source._id), amount: source.receiptAmount }]) => {
    const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({
      auth, headers: {}, body: {
        docSeries: "PDC", docVNo: 1, _desktopImport: true, houseBank: source.bankCash,
        fromDate: "2026-01-01", toDate: "2026-01-31", cheques,
      },
    }, res);
    return res;
  };
  return { ...fixture, save, instrument, Docket };
}

test("verified legacy cheque reserves the original receipt with an authoritative amount", async t => {
  const { save, instrument, events } = docketFixture(t);
  const result = await save();
  assert.equal(result.code, 201, result.body.message);
  assert.equal(instrument.status, "DRAFT_DOCKET");
  assert.equal(result.body.data.totalAmount, 4450);
  assert.equal(result.body.data.cheques[0].chequeNo, "082981");
  assert.equal(events[0].eventType, "DOCKETED");
});

for (const status of [null, "LEGACY_UNVERIFIED", "DRAFT_DOCKET", "BOUNCED", "REPLACED", "CANCELLED"]) {
  test(`PDC reservation rejects cheque in state ${status || "missing instrument"}`, async t => {
    const { save, Docket } = docketFixture(t, { status });
    assert.equal((await save()).code, 409);
    assert.equal(Docket.create.mock.callCount(), 0);
  });
}

test("PDC reservation rejects duplicate rows and historical docket links", async t => {
  const { save, Docket } = docketFixture(t, {
    historical: [{ _id: new mongoose.Types.ObjectId(), cheques: [{ receiptNo: receipt.rno, chequeNo: receipt.chequeNo }] }],
  });
  const row = { receiptId: String(receipt._id), amount: receipt.receiptAmount };
  assert.match((await save([row, row])).body.message, /selected more than once/);
  assert.match((await save()).body.message, /another active docket/);
  assert.equal(Docket.create.mock.callCount(), 0);
});

test("cancelled original receipt cannot be reserved", async t => {
  const { save, Docket } = docketFixture(t, { source: { ...receipt, status: "CANCELLED" } });
  assert.equal((await save()).code, 400);
  assert.equal(Docket.create.mock.callCount(), 0);
});
