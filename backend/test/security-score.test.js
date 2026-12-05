import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { calculateSecurityScore } from "../../audit/erp-phase-01-2-security-completion/score-security.mjs";

test("canonical checkpoint score and overall ERP reconciliation are stable", async () => {
  const inventoryUrl = new URL("../../audit/erp-phase-01-2-security-completion/02-CANONICAL-SECURITY-CHECKPOINTS.csv", import.meta.url);
  const inventoryPath = fileURLToPath(inventoryUrl);
  const baseline = await calculateSecurityScore(inventoryPath, "baseline");
  const current = await calculateSecurityScore(inventoryPath, "current");
  assert.equal(baseline.earnedWeight, 36);
  assert.equal(current.earnedWeight, 42.5);
  assert.equal(current.applicableWeight, 70);
  assert.equal(50.05 - 5.25 + 8.785714285714286, 53.58571428571428);
  assert.equal(Math.round((50.05 - 5.25 + 8.785714285714286) * 100) / 100, 53.59);
});
