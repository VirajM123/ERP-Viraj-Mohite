import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import mongoose from "mongoose";
import { AuditEvent } from "../audit.js";
import createTransactionRouter from "../transaction.js";
import { PeriodControl } from "../financialPeriods.js";
import { Journal } from "../accounting.js";
import { BankReconciliationMatch, BankStatementLine, ChequeInstrument, ChequeLifecycleEvent } from "../bankReconciliationModels.js";
import { createHeldChequeInstrument } from "../chequeReceiptLifecycle.js";

const exec = promisify(execFile);
const port = process.env.CHEQUE_TEST_MONGO_PORT;
const script = fileURLToPath(new URL("../scripts/chequeLifecycleMigration.js", import.meta.url));

test("disposable replica set rolls back cheque writes and applies legacy migration once", { skip: !port, timeout: 90_000 }, async () => {
  assert.match(port, /^\d{4,5}$/);
  const name = `erp_cheque_test_${randomUUID().replaceAll("-", "")}`;
  const uri = `mongodb://127.0.0.1:${port}/${name}?directConnection=true`;
  await mongoose.connect(uri, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 3000 });
  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    assert.ok(hello.setName && hello.isWritablePrimary, "Use a writable disposable local replica set");
    const receipts = mongoose.connection.collection("T_Receipt");
    const bank = mongoose.connection.collection("Mas_OtherAccount");
    await ChequeInstrument.createCollection();
    await ChequeInstrument.createIndexes();
    await ChequeLifecycleEvent.createCollection();
    await Journal.createCollection();
    const router = createTransactionRouter({ authorizeRequest: () => (_req, _res, next) => next() });
    const Docket = mongoose.models.T_PDCDocket;
    await Docket.createCollection();
    await Docket.createIndexes();
    await AuditEvent.createCollection();
    await BankStatementLine.createCollection();
    await BankReconciliationMatch.createCollection();
    await BankReconciliationMatch.createIndexes();

    const tenant = { distributorId: "DIST-TEST", firmId: "FIRM-TEST" };
    const req = { auth: { ...tenant, userId: "fixture-operator", id: String(new mongoose.Types.ObjectId()) } };
    await bank.insertOne({ ...tenant, accountCode: "BANK", accountName: "Test Bank", accountGroup: "BANK ACCOUNTS" });
    const newReceipt = (rno, chequeNo, receiptMode = "Cheque") => ({
      ...tenant, _id: new mongoose.Types.ObjectId(), receiptMode, chequeNo, rno, receiptSeries: "RC",
      bankCash: "BANK", receiptAmount: 4450, status: "POSTED", chequeDate: "2025-01-01", receiptDate: "2025-01-01",
    });
    const transaction = async work => {
      const session = await mongoose.startSession();
      try { return await session.withTransaction(() => work(session)); }
      finally { await session.endSession(); }
    };
    const save = (receipt, fail = false) => transaction(async session => {
      await receipts.insertOne(receipt, { session });
      const instrument = await createHeldChequeInstrument(req, receipt, session);
      if (fail) throw new Error("Simulated later receipt journal failure");
      return instrument;
    });

    const rollback = newReceipt(1, "000001");
    await assert.rejects(save(rollback, true), /journal failure/);
    assert.equal(await receipts.countDocuments({ ...tenant, _id: rollback._id }), 0);
    assert.equal(await ChequeInstrument.countDocuments({ ...tenant, sourceReceiptId: rollback._id }), 0);
    assert.equal(await ChequeLifecycleEvent.countDocuments(tenant), 0);

    const existing = newReceipt(2, "000002");
    const original = await save(existing);
    const nonCheque = newReceipt(3, "1234", "UPI");
    assert.equal(await save(nonCheque), null);
    const concurrent = newReceipt(4, "000004");
    await receipts.insertOne(concurrent);
    const ensure = () => transaction(session => createHeldChequeInstrument(req, concurrent, session));
    const attempts = await Promise.allSettled([ensure(), ensure()]);
    assert.ok(attempts.some(attempt => attempt.status === "fulfilled"));
    for (const attempt of attempts.filter(attempt => attempt.status === "rejected")) assert.equal(attempt.reason.code, 11000);
    assert.equal(String((await ensure()).sourceReceiptId), String(concurrent._id));
    assert.equal(await ChequeInstrument.countDocuments({ ...tenant, sourceReceiptId: concurrent._id }), 1);

    const historical = newReceipt(5, "082981");
    await receipts.insertOne(historical);
    await Journal.collection.insertOne({
      ...tenant, sourceType: "RECEIPT", sourceId: String(historical._id), status: "POSTED", reversalOf: null,
      lines: [{ accountCode: "BANK", debit: 4450 }, { accountCode: "PARTY", credit: 4450 }],
    });
    const migrate = async (...args) => {
      const { stdout } = await exec(process.execPath, [script, "--distributor", tenant.distributorId, "--firm", tenant.firmId, ...args], {
        env: { ...process.env, CHEQUE_MIGRATION_MONGO_URI: uri },
      });
      return stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    };
    const preview = await migrate();
    assert.equal(preview.at(-1).mode, "preview");
    assert.deepEqual(preview.at(-1).summaries[0].counts, {
      HELD: 2, NON_CHEQUE: 1, MISSING_INSTRUMENT: 1,
    });
    assert.equal(await ChequeInstrument.countDocuments({ ...tenant, sourceReceiptId: historical._id }), 0);
    const apply = await migrate("--apply", "--operator", "fixture-operator");
    assert.equal(apply.at(-1).summaries[0].counts.CREATED_UNVERIFIED, 1);
    const repeated = await migrate("--apply", "--operator", "fixture-operator");
    assert.equal(repeated.at(-1).summaries[0].counts.LEGACY_UNVERIFIED, 1);
    assert.equal(await ChequeInstrument.countDocuments({ ...tenant, sourceReceiptId: historical._id }), 1);
    assert.equal(await Journal.countDocuments(tenant), 1);
    assert.equal((await ChequeInstrument.findById(original._id).lean()).status, "HELD");

    const request = async (method, path, body, params = {}, auth = req.auth) => {
      const route = router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route;
      const response = {
        code: 200, status(code) { this.code = code; return this; }, json(result) { this.result = result; return this; },
      };
      await route.stack.at(-1).handle({ auth, body, params, headers: {} }, response);
      return response;
    };
    const verify = { receiptIds: [String(historical._id)], confirmedHeld: true, reason: "Physical cheque and history reviewed" };
    for (const unrelated of [{ firmId: "OTHER" }, { distributorId: "OTHER" }]) {
      assert.equal((await request("post", "/pdc-docket/legacy-cheques/verify", verify, {}, { ...req.auth, ...unrelated })).code, 404);
    }
    const verified = await request("post", "/pdc-docket/legacy-cheques/verify", verify);
    assert.equal(verified.code, 200, verified.result.message);
    const instrumentId = verified.result.data[0].instrumentId;
    const draft = docVNo => request("post", "/pdc-docket", {
      docVNo, _desktopImport: true, docSeries: "PDC", houseBank: "Test Bank",
      fromDate: "2025-01-01", toDate: "2025-01-31", depositDate: "2025-01-01",
      cheques: [{ receiptId: String(historical._id), amount: 4450 }],
    });
    const firstDraft = await draft(1);
    assert.equal(firstDraft.code, 201, firstDraft.result.message);
    assert.equal((await draft(2)).code, 409);
    const cancelled = await request("delete", "/pdc-docket/:id", {}, { id: String(firstDraft.result.data._id) });
    assert.equal(cancelled.code, 200, cancelled.result.message);
    assert.equal((await ChequeInstrument.findById(instrumentId).lean()).status, "HELD");
    const secondDraft = await draft(2);
    assert.equal(secondDraft.code, 201, secondDraft.result.message);
    const docketId = String(secondDraft.result.data._id);
    const presented = await request("post", "/pdc-docket/:id/present", { presentedDate: "2025-01-01" }, { id: docketId });
    assert.equal(presented.code, 200, presented.result.message);
    assert.equal((await ChequeInstrument.findById(instrumentId).lean()).status, "PRESENTED");
    const statement = await BankStatementLine.create({
      ...tenant, houseBankAccountId: "BANK", statementDate: "2025-01-02",
      reference: "082981", direction: "CREDIT", amount: "4450.00",
    });
    const match = { instrumentId: String(instrumentId), statementLineId: String(statement._id) };
    const blocked = await request("post", "/bank-reconciliation/matches", match);
    assert.equal(blocked.code, 409, blocked.result.message);
    assert.match(blocked.result.message, /open financial period/);
    await PeriodControl.create({
      ...tenant, configurationState: "CONFIGURED", policyVersion: 1, revision: 1, timezone: "Asia/Kolkata",
      coverageStart: "2025-01-01", coverageEnd: "2025-01-31", periods: [{
        id: "2025-01", startDate: "2025-01-01", endDate: "2025-01-31", financialYear: "2024-25", status: "OPEN",
      }],
    });
    const cleared = await request("post", "/bank-reconciliation/matches", match);
    assert.equal(cleared.code, 201, cleared.result.message);
    assert.equal((await ChequeInstrument.findById(instrumentId).lean()).status, "CLEARED");
    assert.equal((await Docket.findById(docketId).lean()).documentStatus, "CLOSED");
    assert.equal(await Journal.countDocuments(tenant), 1, "Legacy clearance must retain exactly the original bank journal.");
  } finally {
    await mongoose.disconnect();
  }
});
