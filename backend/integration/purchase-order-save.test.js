import test from "node:test";
import assert from "node:assert/strict";
import { submitPurchaseOrderConversion } from "../../src/utils/purchaseOrderSave.js";

const response = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    values,
  };
}

const scope = ["synthetic-distributor", "synthetic-firm", "synthetic-po"];
const body = { poId: "synthetic-po", invoiceNumber: "SUP-1", items: [{ quantity: 30 }] };
const storageKey = `erp:purchase-order-save:pending:${JSON.stringify(scope)}`;

async function fingerprint(value) {
  const serialized = JSON.stringify(value);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

test("persists one operation ID before submitting and clears it after success", async () => {
  const storage = createStorage();
  let requestOptions;
  const result = await submitPurchaseOrderConversion({
    apiUrl: "/api",
    storage,
    scope,
    body,
    fetch: async (url, options) => {
      assert.equal(url, "/api/purchase");
      requestOptions = options;
      assert.ok(storage.getItem(storageKey), "operation must be durable before the request");
      return response({ success: true, data: { header: { _id: "purchase-1" } }, nextVouNo: 2 }, 201);
    },
  });

  assert.equal(result.success, true);
  assert.equal(requestOptions.method, "POST");
  assert.equal(requestOptions.headers["Idempotency-Key"].length, 36);
  assert.deepEqual(JSON.parse(requestOptions.body), body);
  assert.equal(storage.getItem(storageKey), null);
});

test("recovers a committed operation after a lost response without resubmitting", async () => {
  const operationId = "9db9058e-5e98-4a46-8642-2c5bc986d9f0";
  const payloadFingerprint = await fingerprint(body);
  const storage = createStorage({
    [storageKey]: JSON.stringify({ operationId, fingerprint: payloadFingerprint }),
  });
  const result = await submitPurchaseOrderConversion({
    apiUrl: "/api",
    storage,
    scope,
    body,
    fetch: async (url) => {
      assert.equal(url, `/api/purchase/save-status/${operationId}`);
      return response({
        success: true,
        committed: true,
        payloadFingerprint,
        data: { header: { _id: "purchase-recovered" } },
        nextVouNo: 2,
      });
    },
  });

  assert.equal(result.success, true);
  assert.equal(result.duplicate, true);
  assert.equal(result.data.header._id, "purchase-recovered");
  assert.equal(storage.getItem(storageKey), null);
});

test("checks commit status when the save response is lost in flight", async () => {
  const storage = createStorage();
  const payloadFingerprint = await fingerprint(body);
  let operationId;
  let statusChecked = false;
  const result = await submitPurchaseOrderConversion({
    apiUrl: "/api",
    storage,
    scope,
    body,
    fetch: async (url, options) => {
      if (url === "/api/purchase") {
        operationId = options.headers["Idempotency-Key"];
        throw new TypeError("Connection closed after commit");
      }
      assert.equal(url, `/api/purchase/save-status/${operationId}`);
      statusChecked = true;
      return response({
        success: true,
        committed: true,
        payloadFingerprint,
        data: { header: { _id: "purchase-after-timeout" } },
        nextVouNo: 2,
      });
    },
  });

  assert.equal(statusChecked, true);
  assert.equal(result.success, true);
  assert.equal(result.data.header._id, "purchase-after-timeout");
  assert.equal(storage.getItem(storageKey), null);
});

test("does not submit changed entries while an earlier operation is unconfirmed", async () => {
  const operationId = "9db9058e-5e98-4a46-8642-2c5bc986d9f0";
  const storage = createStorage({
    [storageKey]: JSON.stringify({ operationId, fingerprint: "old-payload" }),
  });
  let postCount = 0;
  const result = await submitPurchaseOrderConversion({
    apiUrl: "/api",
    storage,
    scope,
    body,
    fetch: async (url) => {
      if (url === "/api/purchase") postCount += 1;
      return response({ success: true, committed: false });
    },
  });

  assert.equal(result.success, false);
  assert.match(result.message, /Restore its exact entries/);
  assert.equal(postCount, 0);
  assert.ok(storage.getItem(storageKey));
});
