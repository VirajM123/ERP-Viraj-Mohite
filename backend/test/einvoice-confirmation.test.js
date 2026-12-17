import test from "node:test";
import assert from "node:assert/strict";
import {
  confirmationFingerprint,
  issueEinvoiceConfirmation,
  verifyEinvoiceConfirmation,
} from "../services/gst/einvoiceConfirmation.js";

const auth = { id: "507f1f77bcf86cd799439011", distributorId: "D-A", firmId: "F-A" };
const ids = ["507f1f77bcf86cd799439012"];
const values = { "507f1f77bcf86cd799439012": { netAmount: 125000, billNo: 1 } };
const actions = { "507f1f77bcf86cd799439012": "E-Invoice Only" };
const transport = { transportMode: "Road", dispatchState: "27", deliveryState: "27" };

test("confirmation authorization binds tenant, invoice values, actions and transport", () => {
  process.env.JWT_SECRET = "Synthetic-JWT-Secret-Phase32-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890";
  const issued = issueEinvoiceConfirmation({ auth, invoiceIds: ids, invoiceValues: values, actions, transport });
  assert.ok(issued.token);
  assert.equal(issued.expiresIn, 300);
  const verified = verifyEinvoiceConfirmation({
    token: issued.token,
    auth,
    invoiceIds: ids,
    invoiceValues: values,
    actions,
    transport,
  });
  assert.equal(verified.jti, issued.jti);
});

test("cross-tenant, changed invoice and altered transport confirmations are rejected", () => {
  process.env.JWT_SECRET = "Synthetic-JWT-Secret-Phase32-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890";
  const issued = issueEinvoiceConfirmation({ auth, invoiceIds: ids, invoiceValues: values, actions, transport });
  assert.throws(() => verifyEinvoiceConfirmation({
    token: issued.token,
    auth: { ...auth, firmId: "F-B" },
    invoiceIds: ids,
    invoiceValues: values,
    actions,
    transport,
  }), /does not belong/);
  assert.throws(() => verifyEinvoiceConfirmation({
    token: issued.token,
    auth,
    invoiceIds: ids,
    invoiceValues: { ...values, [ids[0]]: { netAmount: 125001 } },
    actions,
    transport,
  }), /changed after review|invoice/);
  assert.throws(() => verifyEinvoiceConfirmation({
    token: issued.token,
    auth,
    invoiceIds: ids,
    invoiceValues: values,
    actions,
    transport: { ...transport, vehicleNumber: "MH12NEW" },
  }), /changed after review|invoice/);
});

test("missing and altered authorization are rejected before generation", () => {
  process.env.JWT_SECRET = "Synthetic-JWT-Secret-Phase32-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890";
  assert.throws(() => verifyEinvoiceConfirmation({
    token: "",
    auth,
    invoiceIds: ids,
    invoiceValues: values,
    actions,
    transport,
  }), /requires E-Way Bill confirmation/);
  const issued = issueEinvoiceConfirmation({ auth, invoiceIds: ids, invoiceValues: values, actions, transport });
  assert.throws(() => verifyEinvoiceConfirmation({
    token: `${issued.token}altered`,
    auth,
    invoiceIds: ids,
    invoiceValues: values,
    actions,
    transport,
  }), /invalid/);
});

test("confirmation fingerprint is stable for object key order", () => {
  assert.equal(
    confirmationFingerprint({ b: 2, a: { y: 2, x: 1 } }),
    confirmationFingerprint({ a: { x: 1, y: 2 }, b: 2 }),
  );
});
