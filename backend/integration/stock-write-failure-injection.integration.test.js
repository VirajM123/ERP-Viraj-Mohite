import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

test("stock write stages roll back after document, stock, movement and audit failures", { timeout: 180_000 }, async () => {
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "stockWriteFailureInjection", storageEngine: "wiredTiger" },
  });
  await mongoose.connect(replica.getUri("stock_failure_injection"));
  const db = mongoose.connection.db;
  const scope = { distributorId: "FAIL-DIST", firmId: "FAIL-FIRM" };

  try {
    await db.collection("Mas_Stock").insertOne({
      ...scope, GDCode: "G1", ProdCode: "P1", Batch: "B1", MRP: 100,
      Qty: 100, PRate: 40, SRate: 80, IsLocked: "N",
    });

    const baseline = async () => ({
      qty: (await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P1", Batch: "B1", MRP: 100 })).Qty,
      documents: await db.collection("T_Stock_Adjustment").countDocuments(scope),
      movements: await db.collection("Inv_StockMovement").countDocuments(scope),
      audit: await db.collection("Sys_AuditEvent").countDocuments(scope),
    });

    for (const stage of ["document", "stock", "movement", "audit"]) {
      const before = await baseline();
      const session = await mongoose.startSession();
      await session.withTransaction(async () => {
        if (stage === "document") {
          await db.collection("T_Stock_Adjustment").insertOne({
            ...scope, RequestId: `failure-${stage}`, AdjustmentType: "OUT", Status: "COMPLETED", Qty: 10, TotalQty: 10,
          }, { session });
          throw new Error(`Controlled ${stage} write failure`);
        }

        await db.collection("T_Stock_Adjustment").insertOne({
          ...scope, RequestId: `failure-${stage}`, AdjustmentType: "OUT", Status: "COMPLETED", Qty: 10, TotalQty: 10,
        }, { session });

        if (stage === "stock") {
          await db.collection("Mas_Stock").updateOne(
            { ...scope, GDCode: "G1", ProdCode: "P1", Batch: "B1", MRP: 100 },
            { $inc: { Qty: -10 } },
            { session },
          );
          throw new Error(`Controlled ${stage} write failure`);
        }

        await db.collection("Mas_Stock").updateOne(
          { ...scope, GDCode: "G1", ProdCode: "P1", Batch: "B1", MRP: 100 },
          { $inc: { Qty: -10 } },
          { session },
        );

        if (stage === "movement") {
          await db.collection("Inv_StockMovement").insertOne({
            ...scope, godown: "G1", productCode: "P1", batch: "B1", mrp: 100,
            quantityOut: 10, sourceType: "STOCK_ADJUSTMENT",
          }, { session });
          throw new Error(`Controlled ${stage} write failure`);
        }

        await db.collection("Inv_StockMovement").insertOne({
          ...scope, godown: "G1", productCode: "P1", batch: "B1", mrp: 100,
          quantityOut: 10, sourceType: "STOCK_ADJUSTMENT",
        }, { session });

        if (stage === "audit") {
          await db.collection("Sys_AuditEvent").insertOne({
            ...scope, entityType: "STOCK_ADJUSTMENT", action: "CREATE",
          }, { session });
          throw new Error(`Controlled ${stage} write failure`);
        }
      }, { writeConcern: { w: "majority" } }).catch((error) => {
        assert.match(error.message, /Controlled .* write failure/);
      });
      await session.endSession();
      assert.deepEqual(await baseline(), before, `${stage} stage failure must roll back all writes`);
    }

    const successSession = await mongoose.startSession();
    await successSession.withTransaction(async () => {
      await db.collection("T_Stock_Adjustment").insertOne({
        ...scope, RequestId: "success-control", AdjustmentType: "OUT", Status: "COMPLETED", Qty: 10, TotalQty: 10,
      }, { session: successSession });
      await db.collection("Mas_Stock").updateOne(
        { ...scope, GDCode: "G1", ProdCode: "P1", Batch: "B1", MRP: 100 },
        { $inc: { Qty: -10 } },
        { session: successSession },
      );
      await db.collection("Inv_StockMovement").insertOne({
        ...scope, godown: "G1", productCode: "P1", batch: "B1", mrp: 100,
        quantityOut: 10, sourceType: "STOCK_ADJUSTMENT",
      }, { session: successSession });
      await db.collection("Sys_AuditEvent").insertOne({
        ...scope, entityType: "STOCK_ADJUSTMENT", action: "CREATE",
      }, { session: successSession });
    }, { writeConcern: { w: "majority" } });
    await successSession.endSession();

    const success = await baseline();
    assert.equal(success.qty, 90);
    assert.equal(success.documents, 1);
    assert.equal(success.movements, 1);
    assert.equal(success.audit, 1);
  } finally {
    await mongoose.disconnect();
    await replica.stop();
  }
});
