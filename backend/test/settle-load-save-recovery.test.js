import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { submitSettleLoad } from "../../src/utils/settleLoadSave.js";
import { normalizeSettlementWriteResult } from "../settlementAllocation.js";

function setup(fetch) {
  const entries = new Map();
  return {
    fetch, apiUrl: "/api", scope: ["D1", "F1", "UE", "1"], body: { items: [1] },
    storage: {
      getItem: key => entries.get(key),
      setItem: (key, value) => entries.set(key, value),
      removeItem: key => entries.delete(key),
    },
  };
}

const response = (body, status = 200) => Response.json(body, { status });

test("settlement status verifies the committed settlement and failure logging preserves execution state", () => {
  const source = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  const statusStart = source.indexOf('"/api/settle-load/save-status/:operationId"');
  const statusBlock = source.slice(statusStart, statusStart + 1800);
  assert.match(statusBlock, /SettleLoad\.findOne/);
  assert.match(statusBlock, /const committed = Boolean\(operation && settlement\)/);
  assert.match(source, /event: "settlement\.save\.failure"/);
  assert.match(source, /executionStage: saveStage/);
  assert.match(source, /commitState: saveStage === "committed"/);
  assert.match(source, /event: "settlement\.session\.cleanup\.failure"/);
});

test("a lost save response is confirmed without a second mutation", async () => {
  const calls = [];
  const input = setup(async (url, options) => {
    calls.push({ url, options });
    if (options.method === "POST") throw new TypeError("Failed to fetch");
    return response({ success: true, committed: true });
  });
  assert.equal((await submitSettleLoad(input)).success, true);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.endsWith(calls[0].options.headers["Idempotency-Key"]));
});

test("a retry verifies the outcome before resending the same operation key", async () => {
  const keys = [];
  const methods = [];
  const input = setup(async (_url, options) => {
    methods.push(options.method || "GET");
    if (options.method !== "POST") return response({ success: true, committed: false });
    keys.push(options.headers["Idempotency-Key"]);
    if (keys.length === 1) return response("Unavailable", 502);
    return response({ success: true });
  });
  assert.equal((await submitSettleLoad(input)).success, false);
  assert.equal((await submitSettleLoad({ ...input })).success, true);
  assert.deepEqual(methods, ["POST", "GET", "GET", "POST"]);
  assert.equal(keys[0], keys[1]);
});

test("changed entries retry with the same operation ID after an uncommitted attempt", async () => {
  const keys = [];
  const input = setup(async (_url, options) => {
    if (options.method !== "POST") return response({ success: true, committed: false });
    keys.push(options.headers["Idempotency-Key"]);
    return keys.length === 1 ? response({ outcome: "unconfirmed" }, 500) : response({ success: true });
  });
  assert.equal((await submitSettleLoad(input)).success, false);
  const changed = await submitSettleLoad({ ...input, body: { items: [2] } });
  assert.equal(changed.success, true);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
});

test("changed entries do not post when the previous operation committed", async () => {
  let writes = 0;
  const input = setup(async (_url, options) => {
    if (options.method !== "POST") return response({ success: true, committed: true });
    writes++;
    throw new TypeError("Failed to fetch");
  });
  assert.equal((await submitSettleLoad(input)).success, true);
  // Simulate an unconfirmed response retained by the browser before status became visible.
  input.storage.setItem(`erp:settle-load:pending:${JSON.stringify(input.scope)}`,
    JSON.stringify({ operationId: crypto.randomUUID(), fingerprint: "old" }));
  const changed = await submitSettleLoad({ ...input, body: { items: [2] } });
  assert.equal(changed.success, false);
  assert.match(changed.message, /previous settlement was saved/);
  assert.equal(writes, 1);
});

test("settlement receipt writes accept Mongoose document and metadata result shapes", () => {
  const document = { _id: "receipt-1" };
  assert.equal(normalizeSettlementWriteResult(document), document);
  assert.equal(normalizeSettlementWriteResult({ value: document }), document);
  assert.equal(normalizeSettlementWriteResult({ value: null }), null);
});

test("a confirmed validation failure permits correction and starts a new operation", async () => {
  const keys = [];
  const input = setup(async (_url, options) => {
    assert.equal(options.method, "POST");
    keys.push(options.headers["Idempotency-Key"]);
    return keys.length === 1
      ? response({ outcome: "rejected", message: "Invalid receipt amount." }, 400)
      : response({ success: true });
  });
  assert.equal((await submitSettleLoad(input)).message, "Invalid receipt amount.");
  assert.equal((await submitSettleLoad({ ...input, body: { items: [2] } })).success, true);
  assert.notEqual(keys[0], keys[1]);
});
