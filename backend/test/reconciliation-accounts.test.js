import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { ChartAccount, validateChartAccountMapping } from "../chartOfAccounts.js";
import { ensureReconciliationAccount } from "../reconciliationAccounts.js";

test("PDC clearing classification is a debit asset, not a bank or tax account", () => {
  const mapping = { postingRole: "PDC_CLEARING", accountType: "ASSET", normalSide: "DEBIT", cashBankType: "NONE", taxControlType: "NONE" };
  assert.equal(validateChartAccountMapping(mapping).postingRole, "PDC_CLEARING");
  for (const change of [{ accountType: "EXPENSE" }, { normalSide: "CREDIT" }, { cashBankType: "BANK" }, { taxControlType: "GST_INPUT" }]) {
    assert.throws(() => validateChartAccountMapping({ ...mapping, ...change }), /PDC clearing/);
  }
});

test("new accounts are created and classified inside the caller's transaction", async t => {
  const OtherAccount = mongoose.models.Mas_OtherAccount || mongoose.model("Mas_OtherAccount", new mongoose.Schema({}, { strict: false }));
  const accountRows = [], mappings = [];
  const query = result => ({ session() { return this; }, async lean() { return result; } });
  t.mock.method(OtherAccount, "findOne", filter => query(accountRows.find(row => row.accountCode === filter.accountCode) || null));
  t.mock.method(OtherAccount, "find", filter => ({ limit() { return this; }, session() { return this; }, async lean() { return accountRows.filter(row => filter.accountName.test(row.accountName)); } }));
  t.mock.method(OtherAccount, "create", async rows => { accountRows.push(...rows); return rows; });
  t.mock.method(ChartAccount, "findOne", filter => query(mappings.find(row => filter.postingRole ? row.postingRole === filter.postingRole : row.accountCode === filter.accountCode) || null));
  t.mock.method(ChartAccount, "create", async rows => { mappings.push(...rows); return rows; });
  const session = { inTransaction: () => true };
  const args = { distributorId: "D", firmId: "F", role: "PDC_CLEARING" };
  assert.equal(await ensureReconciliationAccount(args, session), "PDC_CLEARING");
  assert.equal(await ensureReconciliationAccount(args, session), "PDC_CLEARING");
  assert.equal(accountRows.length, 1);
  assert.equal(mappings.length, 1);
  assert.equal(mappings[0].accountType, "ASSET");
  assert.equal(await ensureReconciliationAccount({ ...args, role: "BANK_CHARGES" }, session), "BANK_CHARGES");
  assert.equal(mappings[1].accountType, "EXPENSE");
  await assert.rejects(ensureReconciliationAccount(args, { inTransaction: () => false }), /requires a database transaction/);
});
