import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAcceptance } from "./acceptance.mjs";

const passed = () => ({
  reportId: "SP001",
  overall: "PASS",
  calculation: "PASS",
  filters: "PASS",
  browser: "PASS",
  exports: "PASS",
  testsFailed: 0,
  evidence: ["disposable-fixture"],
});

test("all mandatory cases passed returns 0", () => {
  assert.equal(evaluateAcceptance({ inventoryCount: 22, selectedCount: 1, results: [passed()], mode: "acceptance" }).exitCode, 0);
});

test("failed mandatory case returns 1", () => {
  const item = { ...passed(), overall: "FAILED", testsFailed: 1 };
  assert.equal(evaluateAcceptance({ inventoryCount: 22, selectedCount: 1, results: [item], mode: "acceptance" }).exitCode, 1);
});

test("pending mandatory case returns 2", () => {
  assert.equal(evaluateAcceptance({ inventoryCount: 22, selectedCount: 1, results: [{ ...passed(), overall: "PENDING" }], mode: "acceptance" }).exitCode, 2);
});

test("blocked mandatory case returns 2", () => {
  assert.equal(evaluateAcceptance({ inventoryCount: 22, selectedCount: 1, results: [{ ...passed(), overall: "BLOCKED" }], mode: "acceptance" }).exitCode, 2);
});

test("missing execution evidence returns 2", () => {
  assert.equal(evaluateAcceptance({ inventoryCount: 22, selectedCount: 1, results: [{ ...passed(), evidence: [] }], mode: "acceptance" }).exitCode, 2);
});

test("invalidated evidence is rejected", () => {
  assert.equal(evaluateAcceptance({ inventoryCount: 22, selectedCount: 1, results: [{ ...passed(), evidence: null }], mode: "acceptance" }).exitCode, 2);
});

test("empty or incomplete manifest cannot return successful closure", () => {
  assert.equal(evaluateAcceptance({ inventoryCount: 0, selectedCount: 0, results: [], mode: "acceptance" }).exitCode, 2);
  assert.equal(evaluateAcceptance({ inventoryCount: 22, selectedCount: 1, results: [passed()], mode: "acceptance", manifestComplete: false }).exitCode, 2);
});

test("genuine non-applicable case is not required", () => {
  const item = { ...passed(), exports: "NOT APPLICABLE", notApplicableReason: "Source and UI do not expose PDF for this report." };
  const acceptance = evaluateAcceptance({
    inventoryCount: 22,
    selectedCount: 1,
    results: [item],
    mode: "acceptance",
  });
  assert.equal(acceptance.exitCode, 0);
});
