import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePoGrnEligibility } from "../grnEligibility.js";

const canonicalLine = overrides => ({
  poLineId: "line-1",
  productCode: "P1",
  basicUnit: "PCS",
  unitFactor: 12,
  orderedBasicQuantity: 120,
  freeBasicQuantity: 12,
  convertedPaidQuantity: 0,
  convertedFreeQuantity: 0,
  ...overrides,
});

const approvedPo = overrides => ({
  approvalStatus: "Approved",
  fulfillmentStatus: "Not Purchased",
  allocationVersion: 1,
  lines: [canonicalLine()],
  ...overrides,
});

test("synthetic canonical and legacy Purchase Orders receive isolated GRN eligibility decisions", () => {
  const cases = [
    ["canonical unconverted PO", approvedPo(), true],
    ["canonical partially converted PO", approvedPo({ lines: [canonicalLine({ convertedPaidQuantity: 60, convertedFreeQuantity: 0 })] }), true],
    ["canonical fully converted PO", approvedPo({ fulfillmentStatus: "Fully Purchased", lines: [canonicalLine({ convertedPaidQuantity: 120, convertedFreeQuantity: 12 })] }), false],
    ["cancelled PO", approvedPo({ approvalStatus: "Approved", fulfillmentStatus: "Cancelled" }), false],
    ["legacy PO without canonical quantity fields", approvedPo({ allocationVersion: undefined, lines: [{ poLineId: "line-1", productCode: "P1", orderedQuantity: 10 }] }), false],
    ["legacy PO containing only convertedQuantity", approvedPo({ lines: [canonicalLine({ convertedQuantity: 10, orderedBasicQuantity: undefined })] }), false],
    ["synthetic legacy partially converted PO", approvedPo({ lines: [canonicalLine({ convertedQuantity: 5 })] }), true],
    ["synthetic legacy fully converted PO", approvedPo({ fulfillmentStatus: "Fully Purchased", lines: [canonicalLine({ convertedQuantity: 120 })] }), false],
    ["linked historical Purchase is not relevant to PO GRN eligibility", approvedPo({ linkedPurchaseId: "synthetic-purchase" }), true],
    ["normal Purchase without PO or GRN linkage is outside GRN eligibility", null, false],
  ];

  for (const [name, fixture, expected] of cases) {
    assert.equal(evaluatePoGrnEligibility(fixture).eligible, expected, name);
  }
});

test("ambiguous paid/free quantities are fail closed for new GRN linkage", () => {
  const fixture = approvedPo({
    lines: [canonicalLine({ freeBasicQuantity: undefined })],
  });
  const result = evaluatePoGrnEligibility(fixture);
  assert.equal(result.eligible, false);
  assert.match(result.reason, /ambiguous|canonical/i);
});
