import test from "node:test";
import assert from "node:assert/strict";
import { previewLoadIntegrity } from "../loadIntegrityPreview.js";

test("load integrity preview flags active invoices, reports ambiguity and keeps other firms out", () => {
  const scope = { distributorId: "D", firmId: "F" };
  const sale = { ...scope, BillSeries: "UE", BillNo: 95, BillAmount: 4381, receiptAllocated: 81 };
  const snapshot = {
    T_Sal_Header: [
      { ...sale, _id: { $oid: "A" }, BillDate: "2026-11-30" },
      { ...sale, _id: "B", BillDate: "2025-11-30", IsBillCancelled: true },
      { ...sale, _id: "C", firmId: "OTHER" },
    ],
    T_Load_Header: [{
      DistributorId: "D", FirmId: "F", _id: "L", Bills: [{ BillSeries: "UE", BillNo: 95 }, { SalesBillId: "C" }],
    }],
    T_SettleLoad: [
      { ...scope, _id: "S", bills: [{ SalesBillId: "A", cancel: "Y" }, { SalesBillId: "B", cancel: "Y" }] },
      { ...scope, firmId: "OTHER", _id: "T", bills: [{ SalesBillId: "C", cancel: "Y" }] },
    ],
  };
  const before = structuredClone(snapshot);
  const result = previewLoadIntegrity(snapshot, scope);
  assert.deepEqual(result.counts, { sales: 2, loads: 1, settlements: 1 });
  assert.deepEqual(result.issues.map(({ finding }) => finding), ["AMBIGUOUS_INVOICE", "MISSING_INVOICE", "SETTLEMENT_FLAG_ON_ACTIVE_INVOICE"]);
  assert.equal(result.issues[2].recordedOutstanding, 4300);
  const preview = previewLoadIntegrity(snapshot, { ...scope, mode: "PREVIEW" });
  assert.equal(preview.issues[2].expectedPartyOutstanding, 4300);
  assert.equal(preview.issues[2].disposition, "REVIEW_SETTLEMENT_HISTORY");
  assert.throws(() => previewLoadIntegrity(snapshot, { ...scope, mode: "APPLY" }), /Mode must be/);
  assert.deepEqual(snapshot, before);
});
