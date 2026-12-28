import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const stock = await readFile(new URL("../../src/StockManagement.jsx", import.meta.url), "utf8");
const effectStart = stock.indexOf("    const load = async () => {", stock.indexOf("const missing = matchedProducts.filter"));
const effectEnd = stock.indexOf("\n    load();", effectStart);
assert.ok(effectStart >= 0 && effectEnd > effectStart);

test("stock lookup retries a failure, caches genuine empty and rejects an obsolete success", async () => {
  const cache = {};
  const errors = [];
  const controller = new AbortController();
  let response = { ok: false, json: async () => ({ message: "Temporarily unavailable" }) };
  const context = vm.createContext({
    controller, URLSearchParams, API_URL: "/api", form: { companyCode: "C1", godownCode: "G1" },
    missing: ["P1"], productCode: code => code, stockType: "SALEABLE",
    tenantDistributorId: "DIST", tenantFirmId: "FIRM",
    batchCacheKey: (...parts) => parts.join("/"),
    setLoadingProducts() {},
    setBatchLoadError: message => errors.push(message),
    setBatchCache: update => Object.assign(cache, update(cache)),
    secureFetch: async () => response,
  });
  await vm.runInContext(stock.slice(effectStart, effectEnd) + "\nload();", context);
  assert.equal(errors.at(-1), "Temporarily unavailable");
  assert.deepEqual(cache, {});

  response = { ok: true, json: async () => ({ success: true, batchesByProduct: { P1: [] } }) };
  await vm.runInContext("load()", context);
  assert.equal(errors.at(-1), "");
  assert.deepEqual(cache["DIST/FIRM/C1/G1/P1/SALEABLE"], []);

  response = { ok: true, json: async () => ({ success: true, batchesByProduct: { P1: [{ batch: "B1" }] } }) };
  await vm.runInContext("load()", context);
  assert.deepEqual(cache["DIST/FIRM/C1/G1/P1/SALEABLE"], [{ batch: "B1" }]);

  controller.abort();
  response = { ok: true, json: async () => ({ success: true, batchesByProduct: { P1: [{ batch: "OBSOLETE" }] } }) };
  await vm.runInContext("load()", context);
  assert.deepEqual(cache["DIST/FIRM/C1/G1/P1/SALEABLE"], [{ batch: "B1" }]);
});

test("product sales criteria has one canonical protected server registration", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  const matches = [...server.matchAll(/app\.get\(\s*"\/api\/reports\/product-sales\/criteria",\s*([^]*?)async \(req, res\)/g)];
  assert.equal(matches.length, 1);
  assert.match(matches[0][1], /authorizeRequest\("REPORTS", "PRODUCT_WISE_SALES", "view"\)/);
});

test("legacy credit-note list avoids count while pagination retains total count", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  const routeStart = server.indexOf('// Get Credit Notes list');
  const routeEnd = server.indexOf("// ========================================================", routeStart);
  const route = server.slice(routeStart, routeEnd);
  const legacyReturn = route.indexOf("if (!paginated)");
  const countCall = route.indexOf("CreditNote.countDocuments");
  const paginatedReturn = route.indexOf("totalPages");
  assert.ok(legacyReturn >= 0);
  assert.ok(countCall > legacyReturn);
  assert.ok(paginatedReturn > countCall);
  assert.ok(route.indexOf("creditNotes.length", legacyReturn) > legacyReturn);
});

test("credit and debit paginated lists load count and page concurrently", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  const creditStart = server.indexOf('"/api/credit-note/list"');
  const creditRoute = server.slice(creditStart, server.indexOf('app.get(', creditStart + 20));
  assert.match(creditRoute, /const \[totalRecords, requestedCreditNotes\] = await Promise\.all\(/);
  assert.match(creditRoute, /CreditNote\.countDocuments\(filter\)/);
  assert.match(creditRoute, /loadCreditPage\(page\)/);
  assert.match(creditRoute, /loadCreditPage\(currentPage\)/);

  const debitStart = server.indexOf('"/api/debit-note/list"');
  const debitRoute = server.slice(debitStart, server.indexOf('app.get(', debitStart + 20));
  assert.match(debitRoute, /const \[totalRecords, requestedDebitNotes\] = await Promise\.all\(/);
  assert.match(debitRoute, /DebitNote\.countDocuments\(filter\)/);
  assert.match(debitRoute, /loadDebitPage\(page\)/);
  assert.match(debitRoute, /loadDebitPage\(currentPage\)/);
});

test("product master paginated list loads count and page concurrently", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  const routeStart = server.indexOf('"/api/products/list"');
  const routeEnd = server.indexOf('app.get(', routeStart + 20);
  const route = server.slice(routeStart, routeEnd);
  assert.match(route, /const \[totalRecords, requestedProducts\] = await Promise\.all\(/);
  assert.match(route, /Product\.countDocuments\(filter\)/);
  assert.match(route, /loadProductPage\(page\)/);
  assert.match(route, /loadProductPage\(currentPage\)/);
});

test("company group and category master lists load count and page concurrently", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  for (const [endpoint, model, pageName] of [
    ['"/api/companies/list"', "Company", "requestedCompanies"],
    ['"/api/groups/list"', "Group", "requestedGroups"],
    ['"/api/categories/list"', "Category", "requestedCategories"],
  ]) {
    const start = server.indexOf(endpoint);
    const end = server.indexOf("app.get(", start + 20);
    const route = server.slice(start, end);
    assert.match(route, new RegExp(`const \\[totalRecords, ${pageName}\\] = await Promise\\.all\\(`));
    assert.match(route, new RegExp(`${model}\\.countDocuments\\(filter\\)`));
  }
});

test("master list pagination metadata uses the clamped page offset", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  for (const [endpoint, rows] of [
    ['"/api/companies/list"', "companies"],
    ['"/api/groups/list"', "groups"],
    ['"/api/categories/list"', "categories"],
    ['"/api/products/list"', "products"],
  ]) {
    const start = server.indexOf(endpoint);
    const end = server.indexOf("app.get(", start + 20);
    const route = server.slice(start, end);
    assert.match(route, /startRecord:[\s\S]*?\(currentPage - 1\) \* limit \+ 1/);
    assert.match(route, new RegExp(`\\(currentPage - 1\\) \\* limit \\+ ${rows}\\.length`));
    assert.doesNotMatch(route, /\bskip\s*\+/);
  }
});

