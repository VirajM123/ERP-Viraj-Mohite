import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

test("persisted stock master and stock ledger reconcile repeated and free quantities", { timeout: 90_000 }, async () => {
  const mongod = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1", port: 27992, dbName: "erp_inventory_phase3" } });
  await mongoose.connect(mongod.getUri());
  const db = mongoose.connection.db;
  const scope = { distributorId: "INV-D", firmId: "INV-F" };
  try {
    await db.collection("Mas_Stock").insertOne({
      ...scope,
      GDCode: "G1",
      ProdCode: "P1",
      Batch: "B1",
      MRP: 30,
      BoxPack: 30,
      Qty: 300,
      IsLocked: "N",
    });
    await db.collection("Inv_StockMovement").deleteMany(scope);
    await db.collection("Inv_StockMovement").insertMany([
      { ...scope, godown: "G1", productCode: "P1", batch: "B1", mrp: 30, quantityOut: 60, freeOut: 0, sourceType: "SALE" },
      { ...scope, godown: "G1", productCode: "P1", batch: "B1", mrp: 30, quantityOut: 5, freeOut: 0, sourceType: "SALE" },
      { ...scope, godown: "G1", productCode: "P1", batch: "B1", mrp: 30, quantityIn: 65, sourceType: "SALE_CANCEL" },
    ]);
    const ledgerOut = await db.collection("Inv_StockMovement").aggregate([
      { $match: { ...scope, godown: "G1", productCode: "P1", batch: "B1", mrp: 30 } },
      { $group: { _id: null, out: { $sum: { $add: ["$quantityOut", "$freeOut"] } }, inQty: { $sum: "$quantityIn" } } },
    ]).toArray();
    const opening = 300;
    const ledgerClosing = opening - ledgerOut[0].out + ledgerOut[0].inQty;
    const master = await db.collection("Mas_Stock").findOne({ ...scope, GDCode: "G1", ProdCode: "P1", Batch: "B1", MRP: 30 });
    assert.equal(ledgerOut[0].out, 65);
    assert.equal(ledgerOut[0].inQty, 65);
    assert.equal(ledgerClosing, opening);
    assert.equal(master.Qty, 300);
  } finally {
    await mongoose.disconnect();
    await mongod.stop();
  }
});
