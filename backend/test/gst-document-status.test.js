import test from "node:test";
import assert from "node:assert/strict";
import { matchesGstDocumentFilter } from "../../src/utils/gstDocumentStatus.js";

test("document filters keep E-Invoice and E-Way Bill status independent", () => {
  const invoice = { IRNNo: "verified-irn", EwayBillNo: "", EwayBillApplicability: "Required" };
  assert.equal(matchesGstDocumentFilter(invoice, "Pending E-Invoice"), false);
  assert.equal(matchesGstDocumentFilter(invoice, "Pending E-Way Bill"), true);
  assert.equal(matchesGstDocumentFilter(invoice, "Completed"), false);
  assert.equal(matchesGstDocumentFilter({ ...invoice, EwayBillApplicability: "Not Required" }, "Completed"), true);
  assert.equal(matchesGstDocumentFilter({ ...invoice, EwayBillApplicability: "Review Required" }, "Failed / Review Required"), true);
});
