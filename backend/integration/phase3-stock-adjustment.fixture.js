import assert from "node:assert/strict";

export async function verifyAtomicAdjustments({ request, db, scope, check }) {
  await db.collection("Mas_Godown").insertOne({ ...scope, godownCode: "G2", godownName: "Second warehouse", isActive: true });
  await db.collection("Mas_Stock").insertMany([
    { ...scope, GDCode: "G1", ProdCode: "A", Batch: "B2", MRP: 110, Qty: 10, IsLocked: "N" },
    { ...scope, GDCode: "G2", ProdCode: "A", Batch: "B1", MRP: 120, Qty: 15, IsLocked: "N" },
  ]);
  const item = (requestId, fields = {}) => ({
    ...scope, requestId, adjustmentType: "OUT", gdCode: "G1", prodCode: "A",
    companyCode: "FIX", batch: "B1", quantity: 1, mrp: 100, ...fields,
  });
  const post = (rows, scenario) => request("POST", "/api/stock/adjust", { body: { rows }, scenario });
  const state = async () => {
    const [lots, docs, movements, audit, journals] = await Promise.all([
      db.collection("Mas_Stock").find(scope).sort({ GDCode: 1, ProdCode: 1, Batch: 1, MRP: 1 }).toArray(),
      db.collection("T_Stock_Adjustment").countDocuments(scope),
      db.collection("Inv_StockMovement").countDocuments({ ...scope, sourceType: "STOCK_ADJUSTMENT" }),
      db.collection("Sys_AuditEvent").countDocuments({ ...scope, entityType: "STOCK_ADJUSTMENT" }),
      db.collection("Acc_Journal").countDocuments(scope),
    ]);
    return { quantities: lots.map(lot => lot.Qty), docs, movements, audit, journals };
  };
  for (const index of [0, 1, 2]) {
    const before = await state();
    const rows = Array.from({ length: 3 }, (_, i) => item("phase3-failure-" + index + "-" + i,
      i === index ? { quantity: 999 } : {}));
    const result = await post(rows, "Atomic adjustment row failure " + index);
    assert.equal(result.status, 409);
    assert.deepEqual(await state(), before);
    rows[index].quantity = 1;
    assert.equal((await post(rows, "Retry after failure " + index)).status, 200);
    const after = await state();
    assert.equal(after.quantities[0], before.quantities[0] - 3);
    assert.equal(after.docs - before.docs, 3);
    assert.equal(after.movements - before.movements, 3);
    assert.equal(after.audit - before.audit, 3);
    assert.equal(after.journals, before.journals);
    assert.equal((await post(rows, "Retry after success " + index)).status, 200);
    assert.deepEqual(await state(), after);
    check("ERP-01", "Atomic rollback and same-ID replay at failure position " + index, "PASS", JSON.stringify(after), "No effects on failure; exactly three effects on successful retry.");
  }

  for (const [label, fields, status] of [
    ["product", { prodCode: "INVALID" }, 400],
    ["godown", { gdCode: "INVALID" }, 400],
    ["batch", { batch: "INVALID" }, 409],
    ["firm", { firmId: "OTHER" }, 403],
    ["distributor", { distributorId: "OTHER" }, 403],
  ]) {
    const before = await state();
    const result = await post([item("valid-prefix-" + label), item("invalid-" + label, fields)], "Invalid " + label);
    assert.ok(result.status === status || (status === 400 && result.status === 404), JSON.stringify(result));
    assert.deepEqual(await state(), before);
    check("ERP-01", "Reject invalid " + label + " after a valid row", "PASS", String(result.status), "No stock, movement, journal or audit change.");
  }

  const diverse = [
    item("distinct-mrp", { batch: "B2", mrp: 110, adjustmentType: "IN", quantity: 2 }),
    item("distinct-godown", { gdCode: "G2", mrp: 120 }),
    item("distinct-product", { prodCode: "B", mrp: 200, adjustmentType: "IN" }),
  ];
  const before = await state();
  const results = await Promise.all([post(diverse, "Concurrent stock batch A"), post(diverse, "Concurrent stock batch B")]);
  assert.ok(results.every(r => [200, 409].includes(r.status)));
  assert.ok(results.some(r => r.status === 200));
  const committed = await state();
  assert.deepEqual(committed.quantities, before.quantities.map((qty, i) => qty + [0, 2, 1, -1][i]));
  assert.equal(committed.docs - before.docs, 3);
  assert.equal(committed.movements - before.movements, 3);
  assert.equal(committed.audit - before.audit, 3);
  assert.equal(committed.journals, before.journals);
  // Discard the confirmed response to simulate a caller that lost its acknowledgement.
  await post(diverse, "Replay without relying on original response");
  assert.deepEqual(await state(), committed);
  check("ERP-01", "Concurrent replay across products, lots, MRP and warehouses", "PASS", JSON.stringify({ statuses: results.map(r => r.status), quantities: committed.quantities }), "One set of business effects.");
}

