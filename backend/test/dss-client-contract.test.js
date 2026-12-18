import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const configNames = [
  "DSS_AUTH_KEY_1", "DSS_AUTH_KEY_2",
];
const previous = Object.fromEntries(configNames.map((name) => [name, process.env[name]]));
const invoiceKey = randomUUID();
const ewayKey = randomUUID();
Object.assign(process.env, {
  DSS_AUTH_KEY_1: invoiceKey,
  DSS_AUTH_KEY_2: ewayKey,
});
const {
  dssRegistrationStatus,
  getDssEwayBillByIrn,
  getDssIrn,
  getDssIrnByDocument,
  submitDssDocument,
  verifyDssGstin,
} = await import("../services/gst/dssClient.js");
for (const [name, value] of Object.entries(previous)) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

const originalFetch = globalThis.fetch;
const requests = [];
test.beforeEach(() => {
  requests.length = 0;
  globalThis.fetch = async (url, options) => {
    requests.push({ url: new URL(url), options });
    return new Response(JSON.stringify({
      status: "1",
      data: {
        Gstin: "27ABCDE1234F1Z5",
        Status: "Active",
        BlkStatus: "N",
        Irn: "provider-irn",
        EwbNo: 123,
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
});
test.after(() => {
  globalThis.fetch = originalFetch;
});

test("DSS submits documented E-Invoice and E-Way Bill operations with isolated service keys", async () => {
  await submitDssDocument({
    service: "einvoice",
    sellerGstin: "27ABCDE1234F1Z5",
    payload: { DocDtls: { No: "INV-1" } },
  });
  await submitDssDocument({
    service: "ewaybill",
    operation: "ewaybill",
    sellerGstin: "27ABCDE1234F1Z5",
    payload: { docNo: "INV-1" },
  });
  await submitDssDocument({
    service: "ewaybill",
    operation: "ewaybillForIrn",
    sellerGstin: "27ABCDE1234F1Z5",
    payload: { Irn: "provider-irn" },
  });

  assert.deepEqual(requests.map(({ url, options }) => [url.pathname, options.method]), [
    ["/prod/api/invoice/create", "POST"],
    ["/prod/api/eWaybill/createEwaybill", "POST"],
    ["/prod/api/invoice/ewaybill", "POST"],
  ]);
  assert.ok(requests.every(({ url }) => url.origin === "https://einv.dsserp.in"));
  assert.equal(requests[0].options.headers["dss-Subscription-Key"], invoiceKey);
  assert.equal(requests[1].options.headers["dss-Subscription-Key"], ewayKey);
  assert.equal(requests[2].options.headers["dss-Subscription-Key"], ewayKey);
  assert.ok(requests.every(({ options }) => options.headers.gstin === "27ABCDE1234F1Z5"));
  assert.ok(requests.every(({ options }) => options.redirect === "error"));
  assert.equal(JSON.parse(requests[0].options.body).DocDtls.No, "INV-1");
});

test("DSS taxpayer and document lookups fail closed until the request parameter contract is verified", async () => {
  await assert.rejects(
    verifyDssGstin({ sellerGstin: "27ABCDE1234F1Z5" }),
    (error) => error.code === "DSS_CONTRACT_UNVERIFIED",
  );
  await assert.rejects(
    getDssIrn({ sellerGstin: "27ABCDE1234F1Z5", irn: "provider-irn" }),
    (error) => error.code === "DSS_CONTRACT_UNVERIFIED",
  );
  await assert.rejects(
    getDssIrnByDocument({
      sellerGstin: "27ABCDE1234F1Z5",
      documentType: "INV",
      documentNumber: "INV-1",
      documentDate: "17/12/2026",
    }),
    (error) => error.code === "DSS_CONTRACT_UNVERIFIED",
  );
  await assert.rejects(
    getDssEwayBillByIrn({ sellerGstin: "27ABCDE1234F1Z5", irn: "provider-irn" }),
    (error) => error.code === "DSS_CONTRACT_UNVERIFIED",
  );
  assert.equal(requests.length, 0);
});

test("automatic submission stays disabled until provider GSTIN verification is usable", async () => {
  const status = await dssRegistrationStatus(
    { distributorId: "test-distributor", firmId: "test-firm" },
    { gstNo: "27ABCDE1234F1Z5" },
  );
  assert.equal(status.status, "CONTRACT_UNVERIFIED");
  assert.equal(status.automaticSubmissionEnabled, false);
  assert.equal(requests.length, 0);
});

test("provider failures never return response bodies or credentials in error messages", async () => {
  globalThis.fetch = async () => new Response(invoiceKey, { status: 403 });
  await assert.rejects(
    submitDssDocument({ service: "einvoice", sellerGstin: "27ABCDE1234F1Z5", payload: { DocDtls: {} } }),
    (error) => error.code === "DSS_PROVIDER_ERROR" && !error.message.includes(invoiceKey),
  );
});

test("DSS requests fail closed when TLS certificate verification is disabled", async () => {
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    await assert.rejects(
      submitDssDocument({ service: "einvoice", sellerGstin: "27ABCDE1234F1Z5", payload: { DocDtls: {} } }),
      (error) => error.code === "DSS_NOT_CONFIGURED",
    );
    assert.equal(requests.length, 0);
  } finally {
    if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous;
  }
});
