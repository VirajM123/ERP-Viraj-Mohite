import test from "node:test";
import assert from "node:assert/strict";
import { commitTransactionReliably, runRetryableTransaction } from "../transactionCommit.js";

test("transient conflicts replay the full transaction and stop at the bounded budget", async () => {
  let starts = 0;
  let aborts = 0;
  const session = { startTransaction() { starts++; }, inTransaction: () => true,
    async abortTransaction() { aborts++; }, async commitTransaction() {} };
  const conflict = () => Object.assign(new Error("conflict"), { errorLabels: ["TransientTransactionError"] });
  const result = await runRetryableTransaction(session, async attempt => {
    if (attempt < 2) throw conflict();
    return 42;
  }, { wait: async () => {}, jitter: () => 0 });
  assert.equal(result, 42);
  assert.equal(starts, 3);
  assert.equal(aborts, 2);
  await assert.rejects(runRetryableTransaction(session, async () => { throw conflict(); },
    { maxAttempts: 2, wait: async () => {} }), error => error.statusCode === 503);
});

test("an uncertain transaction commit acknowledgement is retried", async () => {
  let attempts = 0;
  const session = {
    async commitTransaction() {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error("commit acknowledgement interrupted");
        error.errorLabels = ["UnknownTransactionCommitResult"];
        throw error;
      }
    },
  };

  await commitTransactionReliably(session);
  assert.equal(attempts, 2);
});

test("a definite transaction failure is not retried", async () => {
  let attempts = 0;
  const session = { async commitTransaction() { attempts += 1; throw new Error("validation failed"); } };
  await assert.rejects(commitTransactionReliably(session), /validation failed/);
  assert.equal(attempts, 1);
});

test("write conflict errors replay the bounded transaction", async () => {
  let starts = 0;
  let aborts = 0;
  const session = {
    startTransaction() { starts += 1; },
    inTransaction: () => true,
    async abortTransaction() { aborts += 1; },
    async commitTransaction() {},
  };
  const writeConflict = Object.assign(
    new Error("Write conflict during plan execution"),
    { code: 112 },
  );
  const result = await runRetryableTransaction(session, async () => {
    if (starts === 1) throw writeConflict;
    return "committed";
  }, { wait: async () => {}, jitter: () => 0 });
  assert.equal(result, "committed");
  assert.equal(starts, 2);
  assert.equal(aborts, 1);
});
