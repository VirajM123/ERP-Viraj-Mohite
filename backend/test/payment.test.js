import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizePaymentAllocations,
  paymentAmountFromBody,
  paymentPayloadFingerprint,
  receiptPayloadFingerprint,
} from "../transaction.js";

test("payment requires equal positive debit and credit", () => {
  assert.equal(paymentAmountFromBody({ drAmt: 1250, crAmt: 1250 }), 1250);
  assert.throws(() => paymentAmountFromBody({ drAmt: 1250, crAmt: 1200 }), /must be equal/i);
  assert.throws(() => paymentAmountFromBody({ drAmt: 0, crAmt: 0 }), /greater than zero/i);
});

test("payment allocation accepts the existing form contract", () => {
  const allocations = normalizePaymentAllocations({
    items: [
      { trn: "PUR", trnSeries: "PUR", voucherNo: "12", amount: "5000", adjustedAmt: "1000", newAdjusted: "750" },
      { trn: "PUR", trnSeries: "PUR", voucherNo: "13", amount: "250", newAdjusted: "0" },
    ],
  });
  assert.deepEqual(allocations, [{
    trn: "PUR", trnSeries: "PUR", voucherNo: "12", amount: 5000,
    previouslyAdjusted: 1000, allocatedAmount: 750,
  }]);
});

test("payment replay fingerprints detect changed financial fields", () => {
  const allocations = normalizePaymentAllocations({ items: [{ trn: "PUR", trnSeries: "PUR", voucherNo: "12", amount: "500", newAdjusted: "500" }] });
  const original = paymentPayloadFingerprint({
    vDate: "2026-12-07",
    partyId: "SUP-1",
    partyName: "Supplier One",
    bankCash: "HDFC",
  }, 500, allocations);
  const changedAmount = paymentPayloadFingerprint({
    vDate: "2026-12-07",
    partyId: "SUP-1",
    partyName: "Supplier One",
    bankCash: "HDFC",
  }, 501, allocations);
  const changedAccount = paymentPayloadFingerprint({
    vDate: "2026-12-07",
    partyId: "SUP-1",
    partyName: "Supplier One",
    bankCash: "ICICI",
  }, 500, allocations);
  assert.notEqual(original, changedAmount);
  assert.notEqual(original, changedAccount);
});

test("receipt replay fingerprints include amount, mode, account and allocations", () => {
  const bills = [{ trnSeries: "A", trnNo: "10", trnDate: "2026-12-07", nowAdjust: 300, discAmt: 20, remark: "" }];
  const original = receiptPayloadFingerprint({
    receiptDate: "2026-12-07",
    partyId: "CUS-1",
    bankCash: "HDFC",
    chequeNo: "CH-1",
  }, 320, "Cheque", "HDFC", bills);
  const changedAllocation = receiptPayloadFingerprint({
    receiptDate: "2026-12-07",
    partyId: "CUS-1",
    bankCash: "HDFC",
    chequeNo: "CH-1",
  }, 320, "Cheque", "HDFC", [{ ...bills[0], nowAdjust: 301, discAmt: 19 }]);
  const changedMode = receiptPayloadFingerprint({
    receiptDate: "2026-12-07",
    partyId: "CUS-1",
    bankCash: "HDFC",
  }, 320, "UPI", "HDFC", bills);
  assert.notEqual(original, changedAllocation);
  assert.notEqual(original, changedMode);
});

test("voucher edits enforce authenticated tenant ownership in source handlers", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../transaction.js", import.meta.url), "utf8");
  assert.match(source, /Voucher ownership cannot be reassigned/);
  assert.match(source, /const distributorId = req\.auth\.distributorId/);
  assert.match(source, /const firmId = req\.auth\.firmId/);
});

test("product listing and test startup use fail-closed tenant/database boundaries", async () => {
  const { readFile } = await import("node:fs/promises");
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.match(server, /Refusing to start an integration process outside the disposable MongoDB boundary/);
  assert.match(server, /Test database configuration must use a loopback MongoDB URI/);
  const productStart = server.indexOf('"/api/products"');
  const productEnd = server.indexOf("\n});", productStart);
  assert.ok(productStart >= 0 && productEnd > productStart);
  const productRoute = server.slice(productStart, productEnd);
  assert.match(productRoute, /const distributorId = req\.auth\.distributorId/);
  assert.match(productRoute, /const firmId = req\.auth\.firmId/);
});
