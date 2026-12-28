import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Physical Stock Reconciliation is backed by real APIs instead of illustrative rows", () => {
  const server = fs.readFileSync(path.join(root, "backend", "server.js"), "utf8");
  const frontend = fs.readFileSync(path.join(root, "src", "features", "uiPreview", "FeaturePreview.jsx"), "utf8");
  assert.match(server, /\/api\/stock\/reconciliation\/lookups/);
  assert.match(server, /\/api\/stock\/reconciliation\/snapshot/);
  assert.match(server, /T_PhysicalStockReconciliation/);
  assert.match(server, /Unable to save reconciliation/);
  assert.match(server, /Stock quantity or batch PRate changed since the count/);
  assert.match(server, /\/api\/stock\/reorder/);
  assert.match(server, /Reorder_Level/);
  assert.match(server, /\/api\/stock\/reconciliation\/import/);
  assert.match(server, /adjustmentType === "DAMAGE_IN"/);
  assert.match(server, /saleable units are available for Self Damage/);
  assert.match(frontend, /stock\/reconciliation\/snapshot/);
  assert.match(frontend, /downloadTemplate/);
  assert.match(frontend, /cancelReconciliation/);
  assert.match(frontend, /const \{dirty,markDirty,resetDirty,requestCancel,dialog:exitDialog\}=useFormExitGuard\(\)/);
  assert.match(frontend, /window\.addEventListener\("beforeunload",protectUnsavedChanges\)/);
  assert.match(frontend, /onClick=\{cancelEntry\}>Back to List/);
  assert.match(frontend, /Saving & Posting…/);
  assert.doesNotMatch(frontend.slice(frontend.indexOf("function PhysicalStockReconciliation"), frontend.indexOf("function ProfitabilityReports")), /Count values are illustrative|Demo: Shortage|Sample ADJ-/);
});

test("Stock adjustment and reconciliation preserve inventory-only accounting policy", () => {
  const server = fs.readFileSync(path.join(root, "backend", "server.js"), "utf8");
  assert.ok(server.includes("/api/stock/adjust"));
  assert.ok(server.includes("/api/stock/reconciliation/:id/post"));
  assert.ok(server.includes("/api/stock/reconciliation/:id/cancel"));
  assert.match(server, /RECONCILIATION_ACCOUNTING_POSTING_ENABLED/);
  assert.match(server, /reconciliationAccountingEnabled/);
  assert.match(server, /RECONCILIATION_ACCOUNTING_POLICY_APPROVED/);
  assert.match(server, /reconciliationAccountingPolicyApproved/);
});
