// Product Master: creating and editing a product through the real API on a disposable database.
//   node --test integration/product-master.integration.test.js        (from backend/)
import assert from "node:assert/strict";
import test from "node:test";
import { startDisposableApi } from "./disposable-api.js";

const A = { distributorId: "D1", firmId: "F1" }; const SISTER = { distributorId: "D1", firmId: "F2" }; const RIVAL = { distributorId: "D2", firmId: "F9" };
// What the Product Master form sends for a new product: every figure is text.
const form = (code, more = {}) => ({
  code, name: `PRODUCT ${code}`, productCode: code, productName: `PRODUCT ${code}`, companyId: "C1", companyName: "ALPHA", group: "SOAP", category: "HOME", description: "", gst: "18", basicUnit: "PCS", defaultUnit: "", boxPack: "12", inboxPack: "1",
  retailerMargin: "0", distributorMargin: "0", hsn: "34011190", weight: "0", eanCode: "", Rate_Per_Unit: "1", srateSelection: "MRP", Reorder_Level: "0", Min_Stock_Holding: "0", cess: "0", cessAmt: "0", ExpDays: "0", create: "0", active: true, locked: false, isDrug: false, allowFraction: false, ...A, firmName: "Synthetic", ...more,
});

test("Product Master", { timeout: 180_000 }, async (t) => {
  const { db, call } = await startDisposableApi(t, {
    name: "product_master_check",
    users: { admin: A, sister: SISTER, rival: RIVAL, clerk: { ...A, role: "USER", permissions: {} } },
    seed: async (database) => {
      const put = (name, rows, scope = A) => database.collection(name).insertMany(rows.map((row) => ({ ...scope, isActive: true, ...row })));
      await put("Mas_Company", [{ companyCode: "C1", companyName: "ALPHA" }, { companyCode: "C2", companyName: "BETA" }]);
      await put("Mas_Product", [{ productCode: "OLD1", productName: "OLD ONE", companyId: "C1", gst: 5, boxPack: 10, Rate_Per_Unit: 1 }, { productCode: "GONE", productName: "DELETED ONE", companyId: "C1", isActive: false }]);
      await put("Mas_Stock", [{ GDCode: "G1", ProdCode: "OLD1", Batch: "B1", MRP: 60, SRate: 41.37, PRate: 31.37, Qty: 500 }]);
    },
  });
  const as = (user) => (method, route, body) => call(method, route, body, { user }); const admin = as("admin");
  const untouched = async () => JSON.stringify([await db.collection("Mas_Product").find({ ...A, productCode: { $in: ["OLD1", "GONE"] } }).sort({ productCode: 1 }).toArray(), await db.collection("Mas_Stock").find().toArray(), await db.collection("Acc_Journal").countDocuments(), await db.collection("Inv_StockMovement").countDocuments()]);
  const before = await untouched();
  const create = (body, who = admin) => who("POST", "/products", body);

  await t.test("a new product is saved as typed", async () => {
    const { status, json } = await create(form("NEW1")); assert.equal(status, 201, JSON.stringify(json));
    const saved = await db.collection("Mas_Product").findOne({ ...A, productCode: "NEW1" });
    assert.deepEqual([saved.productName, saved.gst, saved.boxPack, saved.hsn, saved.companyId, saved.basicUnit, saved.isActive], ["PRODUCT NEW1", 18, 12, "34011190", "C1", "PCS", true]);
  });
  await t.test("several products, another company, optional fields left empty, BOX and PCS", async () => {
    for (const [code, more] of [["NEW2", { companyId: "C2", companyName: "BETA", basicUnit: "BOX", defaultUnit: "BOX", gst: "0" }], ["NEW3", { gst: "5", hsn: "", eanCode: "8901234567890", weight: "", boxPack: "", cess: "" }], ["NEW4", { gst: "12", weight: "0.25" }]]) {
      const { status, json } = await create(form(code, more)); assert.equal(status, 201, JSON.stringify(json));
    }
  });
  await t.test("a code already in use is refused with 409 and a clear message", async () => {
    const { status, json } = await create(form("OLD1")); assert.equal(status, 409, JSON.stringify(json)); assert.match(json.message, /OLD1/); assert.match(json.message, /already/i);
  });
  await t.test("spaces around the code do not make a second product", async () => {
    const { status } = await create(form(" OLD1 ")); assert.equal(status, 409); assert.equal(await db.collection("Mas_Product").countDocuments({ ...A, productCode: /^\s*OLD1\s*$/ }), 1);
  });
  await t.test("the code of a deleted product is refused, and the message says why", async () => {
    const { status, json } = await create(form("GONE")); assert.equal(status, 409, JSON.stringify(json)); assert.match(json.message, /deleted/i);
  });
  await t.test("a wrong figure is refused with 400 and the field is named", async () => {
    const { status, json } = await create(form("BAD1", { boxPack: "1.2.3" })); assert.equal(status, 400, JSON.stringify(json)); assert.match(json.message, /box ?pack/i);
    assert.equal(await db.collection("Mas_Product").countDocuments({ productCode: "BAD1" }), 0);
  });
  await t.test("code and name are required, and a numeric code is accepted", async () => {
    assert.equal((await create(form("   "))).status, 400); assert.equal((await create(form("NONAME", { name: " ", productName: " " }))).status, 400);
    const { status, json } = await create(form(7001)); assert.equal(status, 201, JSON.stringify(json)); assert.equal(await db.collection("Mas_Product").countDocuments({ ...A, productCode: "7001" }), 1);
  });
  await t.test("two people saving one new code at once: one product, one refusal", async () => {
    const answers = await Promise.all(Array.from({ length: 6 }, () => create(form("RACE")))); assert.deepEqual(answers.map((row) => row.status).sort(), [201, 409, 409, 409, 409, 409]);
    assert.equal(await db.collection("Mas_Product").countDocuments({ ...A, productCode: "RACE" }), 1);
  });
  await t.test("the same code may exist in another firm, and no one can write into a firm that is not theirs", async () => {
    assert.equal((await create(form("OLD1", SISTER), as("sister"))).status, 201); assert.equal((await create(form("OLD1", RIVAL), as("rival"))).status, 201);
    const foreign = await create(form("PLANT", SISTER)); assert.ok(foreign.status >= 400 && foreign.status < 500, `another firm: ${foreign.status}`); assert.equal(await db.collection("Mas_Product").countDocuments({ productCode: "PLANT", ...SISTER }), 0);
    assert.equal((await create(form("CLERK"), as("clerk"))).status, 403);
  });
  await t.test("an edit still works and a clash on edit is still 409", async () => {
    const row = await db.collection("Mas_Product").findOne({ ...A, productCode: "NEW1" });
    assert.equal((await admin("PUT", `/products/${row._id}`, form("NEW1", { name: "RENAMED", productName: "RENAMED", gst: "5" }))).status, 200); assert.equal((await db.collection("Mas_Product").findOne({ _id: row._id })).productName, "RENAMED");
    assert.equal((await admin("PUT", `/products/${row._id}`, form("OLD1"))).status, 409);
  });
  await t.test("the new product is found by search, lookup and the list", async () => {
    const query = new URLSearchParams({ ...A, q: "NEW2" }); assert.equal((await admin("GET", `/products/lookup?${query}`)).json.products[0]?.productCode, "NEW2");
    const list = await admin("GET", `/products/list?${new URLSearchParams({ ...A, search: "NEW3", page: "1", limit: "20" })}`); assert.equal(list.json.products[0]?.productCode, "NEW3");
  });
  await t.test("older products, stock, ledger and movements are exactly as before", async () => { assert.equal(await untouched(), before); });
});
