import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Purchase Order routes remain separate and conversion is feature-gated", () => {
  const source = fs.readFileSync(path.join(root, "backend", "purchaseOrders.js"), "utf8");
  const server = fs.readFileSync(path.join(root, "backend", "server.js"), "utf8");
  assert.match(source, /\/purchase-orders/);
  assert.match(source, /PURCHASE_ORDER_CONVERSION_ENABLED/);
  assert.match(source, /approvalStatus !== "Approved"/);
  assert.match(server, /createPurchaseOrdersRouter/);
  assert.match(server, /allocatePurchaseOrder/);
});

test("normal Purchase save does not require a Purchase Order reference", () => {
  const server = fs.readFileSync(path.join(root, "backend", "server.js"), "utf8");
  assert.match(server, /app\.post\(\s*"\/api\/purchase"/);
  assert.match(server, /if \(poId\)/);
  assert.doesNotMatch(server.slice(server.indexOf('app.post(\n  "/api/purchase"'), server.indexOf('app.put(\n  "/api/purchase/:id"', server.indexOf('app.post(\n  "/api/purchase"'))), /if \(!poId\).*throw/i);
});

test("Purchase Order conversion keeps proposed batch reference available through a PO-specific batch opener", () => {
  const dashboard = fs.readFileSync(path.join(root, "src", "Dashboard.jsx"), "utf8");
  assert.match(dashboard, /openPurchaseOrderBatchModal/);
  assert.match(dashboard, /PO proposed batch reference:/);
  assert.match(dashboard, /poBatchReference:/);
  assert.match(dashboard, /Confirm the received batch in Batch Details/);
});

test("Dashboard feature previews receive component-scoped firm identifiers", () => {
  const dashboard = fs.readFileSync(path.join(root, "src", "Dashboard.jsx"), "utf8");
  assert.match(dashboard, /const \{ distributorId, firmId \} = getFirmSession\(\);/);
  assert.match(dashboard, /distributorId=\{distributorId\}/);
  assert.match(dashboard, /firmId=\{firmId\}/);
});
