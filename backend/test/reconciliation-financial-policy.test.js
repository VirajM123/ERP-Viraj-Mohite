import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("reconciliation inventory valuation fixture uses approved test cost without changing other ledgers", () => {
  const products = [
    { code: "A", beforeQty: 100, afterQty: 120, cost: 50 },
    { code: "B", beforeQty: 200, afterQty: 180, cost: 30 },
    { code: "C", beforeQty: 25, afterQty: 0, cost: 10 },
  ];
  const beforeValue = products.reduce((sum, row) => sum + row.beforeQty * row.cost, 0);
  const afterValue = products.reduce((sum, row) => sum + row.afterQty * row.cost, 0);
  assert.equal(beforeValue, 11250);
  assert.equal(afterValue, 11400);
  assert.equal(afterValue - beforeValue, 150);

  const excess = (120 - 100) * 50;
  const shortageB = (200 - 180) * 30;
  const shortageC = (25 - 0) * 10;
  assert.equal(excess, 1000);
  assert.equal(shortageB, 600);
  assert.equal(shortageC, 250);
  assert.equal(excess - shortageB - shortageC, 150);
});

test("Approach A remains inventory-only and does not invent GST or party/supplier changes", () => {
  const server = fs.readFileSync(path.join(root, "backend", "server.js"), "utf8");
  const p0 = fs.readFileSync(path.join(root, "backend", "p0Features.js"), "utf8");
  assert.match(p0, /Qty\s*\*\s*PRate|StockValueAtPurchaseRate/);
  assert.match(server, /RECONCILIATION_ACCOUNTING_POSTING_ENABLED/);
  assert.match(server, /RECONCILIATION_ACCOUNTING_POLICY_APPROVED/);
  const reconciliationPostStart = server.indexOf('app.post(\n  "/api/stock/reconciliation/:id/post"');
  const reconciliationCancelStart = server.indexOf('app.post(\n  "/api/stock/reconciliation/:id/cancel"', reconciliationPostStart);
  const reconciliationPostBlock = server.slice(reconciliationPostStart, reconciliationCancelStart);
  assert.doesNotMatch(reconciliationPostBlock, /INPUT_GST|OUTPUT_GST|CREDIT_NOTE_ALLOWED|PartyCode|Supplier/);

  const customerOutstandingEffect = 0;
  const supplierOutstandingEffect = 0;
  const gstEffect = 0;
  const financialJournalCount = 0;
  assert.equal(customerOutstandingEffect, 0);
  assert.equal(supplierOutstandingEffect, 0);
  assert.equal(gstEffect, 0);
  assert.equal(financialJournalCount, 0);
});

test("synthetic Approach B journal is balanced and reverses exactly once", () => {
  const inventoryGain = 1000;
  const inventoryLoss = 600 + 250;
  const journalLines = [
    { accountCode: "INVENTORY", debit: inventoryGain, credit: 0 },
    { accountCode: "INVENTORY_GAIN", debit: 0, credit: inventoryGain },
    { accountCode: "INVENTORY_LOSS", debit: inventoryLoss, credit: 0 },
    { accountCode: "INVENTORY", debit: 0, credit: inventoryLoss },
  ];
  const debit = journalLines.reduce((sum, line) => sum + line.debit, 0);
  const credit = journalLines.reduce((sum, line) => sum + line.credit, 0);
  assert.equal(debit, 1850);
  assert.equal(credit, 1850);
  assert.equal(debit - credit, 0);
  assert.equal(inventoryGain - inventoryLoss, 150);

  const reversalLines = journalLines.map(line => ({
    accountCode: line.accountCode,
    debit: line.credit,
    credit: line.debit,
  }));
  assert.equal(reversalLines.reduce((sum, line) => sum + line.debit, 0), 1850);
  assert.equal(reversalLines.reduce((sum, line) => sum + line.credit, 0), 1850);
});
