import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Mongo startup logs print the database name", async () => {
  const source = await readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.match(source, /mongodb connected succesfully/);
  assert.match(source, /DB name: \$\{mongoose\.connection\.name\}/);
});

test("credit and debit product portals use measured available viewport height", async () => {
  const source = await readFile(new URL("../../src/Dashboard.jsx", import.meta.url), "utf8");
  assert.match(source, /const spaceBelow = Math\.max\(120, window\.innerHeight - rect\.bottom - 14\)/);
  assert.match(source, /const spaceAbove = Math\.max\(120, rect\.top - 14\)/);
  assert.match(source, /maxHeight: `\$\{creditProductDropdownPos\.maxHeight \|\| 280\}px`/);
  assert.match(source, /maxHeight: `\$\{debitProductDropdownPos\.maxHeight \|\| 280\}px`/);
});

test("debit note item additions use functional state updates", async () => {
  const source = await readFile(new URL("../../src/Dashboard.jsx", import.meta.url), "utf8");
  assert.match(source, /setDebitNoteItems\(\(previous\) => \[/);
});

test("debit note edit loads explicit UOM packing values without duplicate object keys", async () => {
  const source = await readFile(new URL("../../src/Dashboard.jsx", import.meta.url), "utf8");
  const start = source.indexOf("  const loadDebitNoteForEdit =");
  const end = source.indexOf("  const saveDebitNote =", start);
  assert.ok(start >= 0 && end > start);
  const section = source.slice(start, end);
  assert.match(section, /const loadedBasicUnit = String\(/);
  assert.match(section, /const loadedBoxPack =/);
  assert.match(section, /const loadedInboxPack =/);
  assert.doesNotMatch(section, /boxPack:\s*\n\s*Number\(/);
  assert.doesNotMatch(section, /inboxPack:\s*\n\s*Number\(/);
});

test("disposable NODE_ENV=test processes still start MongoDB while route-only inspection skips the listener", async () => {
  const serverSource = await readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.match(serverSource, /if \(process\.env\.ERP_SKIP_SERVER_START !== "1"\) connectDB\(\)\.then/);
  const runtimeInventory = await readFile(new URL("../integration/runtime-route-inventory.mjs", import.meta.url), "utf8");
  const mountInspection = await readFile(new URL("../integration/inspect-route-mounts.mjs", import.meta.url), "utf8");
  assert.match(runtimeInventory, /ERP_SKIP_SERVER_START = "1"/);
  assert.match(mountInspection, /ERP_SKIP_SERVER_START = "1"/);
});

test("disposable browser fixture launches Chrome with diagnostics and test-only sandbox compatibility", async () => {
  const fixture = await readFile(new URL("../integration/outstanding-integrity.test.js", import.meta.url), "utf8");
  assert.match(fixture, /--no-sandbox/);
  assert.match(fixture, /RuntimeExceptions=/);
  assert.match(fixture, /FailedRequests=/);
  assert.match(fixture, /VITE_API_ROOT: root/);
});
