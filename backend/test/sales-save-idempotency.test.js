import test from "node:test";
import assert from "node:assert/strict";
import { submitSalesSave } from "../../src/utils/salesSave.js";

function setup(fetch) {
  const entries = new Map();
  return {
    fetch,
    apiUrl: "/api",
    scope: ["D1", "F1"],
    body: { items: [1] },
    storage: {
      getItem: (key) => entries.get(key),
      setItem: (key, value) => entries.set(key, value),
      removeItem: (key) => entries.delete(key),
    },
  };
}

const response = (body, status = 200) => Response.json(body, { status });

test("a lost Sales response is confirmed without a second invoice submission", async () => {
  const calls = [];
  const input = setup(async (url, options) => {
    calls.push({ url, options });
    if (options.method === "POST") throw new TypeError("Failed to fetch");
    return response({ success: true, committed: true, savedBillId: "bill-1" });
  });
  const result = await submitSalesSave(input);
  assert.equal(result.success, true);
  assert.equal(result.savedBillId, "bill-1");
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.endsWith(calls[0].options.headers["Idempotency-Key"]));
});

test("an unconfirmed Sales save reuses its operation ID after checking status", async () => {
  const keys = [];
  const methods = [];
  const input = setup(async (_url, options) => {
    methods.push(options.method || "GET");
    if (options.method !== "POST") return response({ success: true, committed: false });
    keys.push(options.headers["Idempotency-Key"]);
    return keys.length === 1
      ? response({ success: false, outcome: "unconfirmed" }, 503)
      : response({ success: true, savedBillId: "bill-2" });
  });
  assert.equal((await submitSalesSave(input)).success, false);
  assert.equal((await submitSalesSave(input)).success, true);
  assert.deepEqual(methods, ["POST", "GET", "GET", "POST"]);
  assert.equal(keys[0], keys[1]);
});

test("changed Sales entries are not submitted while an earlier operation is unconfirmed", async () => {
  let submissions = 0;
  const input = setup(async (_url, options) => {
    if (options.method !== "POST") return response({ success: true, committed: false });
    submissions++;
    throw new TypeError("Failed to fetch");
  });
  await submitSalesSave(input);
  const changed = await submitSalesSave({ ...input, body: { items: [2] } });
  assert.equal(changed.success, false);
  assert.match(changed.message, /previous Sales save is still unconfirmed/);
  assert.equal(submissions, 1);
});

test("a confirmed Sales rejection allows corrected entries to use a new operation ID", async () => {
  const keys = [];
  const input = setup(async (_url, options) => {
    assert.equal(options.method, "POST");
    keys.push(options.headers["Idempotency-Key"]);
    return keys.length === 1
      ? response({ success: false, outcome: "rejected", message: "Invalid item." }, 400)
      : response({ success: true, savedBillId: "bill-3" });
  });
  assert.equal((await submitSalesSave(input)).message, "Invalid item.");
  assert.equal((await submitSalesSave({ ...input, body: { items: [2] } })).success, true);
  assert.notEqual(keys[0], keys[1]);
});

test("Sales is not sent when the browser cannot persist an operation ID", async () => {
  let submissions = 0;
  const input = setup(async () => {
    submissions++;
    return response({ success: true });
  });
  input.storage.setItem = () => {
    throw new Error("storage disabled");
  };
  const result = await submitSalesSave(input);
  assert.equal(result.success, false);
  assert.match(result.message, /Sales save was not sent/);
  assert.equal(submissions, 0);
});

test("storage cleanup failure does not turn a committed Sales save into a failure", async () => {
  const input = setup(async () => response({ success: true, savedBillId: "bill-4" }, 201));
  input.storage.removeItem = () => {
    throw new Error("storage disabled");
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    const result = await submitSalesSave(input);
    assert.equal(result.success, true);
    assert.equal(result.savedBillId, "bill-4");
  } finally {
    console.error = originalError;
  }
});
