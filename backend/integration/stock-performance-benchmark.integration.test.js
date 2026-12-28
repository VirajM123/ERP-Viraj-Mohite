import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const measure = async (operation) => {
  const start = process.hrtime.bigint();
  const result = await operation();
  const elapsedMs = Number(process.hrtime.bigint() - start) / 1_000_000;
  return { elapsedMs, result };
};

test("stock lookup and reconciliation benchmarks at 1000, 10000 and 50000 records", { timeout: 300_000 }, async () => {
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "stockPerformanceBenchmark", storageEngine: "wiredTiger" },
  });
  await mongoose.connect(replica.getUri("stock_performance"));
  const db = mongoose.connection.db;
  const measurements = [];

  try {
    for (const target of [1000, 10_000, 50_000]) {
      await db.collection("Mas_Stock").deleteMany({});
      const rows = [];
      for (let index = 0; index < target; index += 1) {
        rows.push({
          distributorId: "BENCH-DIST",
          firmId: "BENCH-FIRM",
          GDCode: `G${index % 20}`,
          ProdCode: `P${index % 500}`,
          Batch: `B${index % 100}`,
          MRP: 100 + (index % 10),
          Qty: index % 250,
          PRate: 40,
          SRate: 80,
          IsLocked: "N",
        });
      }
      for (let offset = 0; offset < rows.length; offset += 5000) {
        await db.collection("Mas_Stock").insertMany(rows.slice(offset, offset + 5000));
      }
      await db.collection("Mas_Stock").createIndex({ distributorId: 1, firmId: 1, GDCode: 1, ProdCode: 1, Batch: 1, MRP: 1 });

      const exact = await measure(() => db.collection("Mas_Stock").findOne({
        distributorId: "BENCH-DIST", firmId: "BENCH-FIRM",
        GDCode: "G0", ProdCode: "P0", Batch: "B0", MRP: 100,
      }));
      const godownList = await measure(() => db.collection("Mas_Stock").find({
        distributorId: "BENCH-DIST", firmId: "BENCH-FIRM", GDCode: "G10",
      }).limit(500).toArray());
      const aggregate = await measure(() => db.collection("Mas_Stock").aggregate([
        { $match: { distributorId: "BENCH-DIST", firmId: "BENCH-FIRM", GDCode: "G10" } },
        { $group: { _id: "$ProdCode", quantity: { $sum: "$Qty" } } },
        { $sort: { _id: 1 } },
      ]).toArray());

      assert.equal(await db.collection("Mas_Stock").countDocuments({}), target);
      assert.ok(exact.result);
      assert.ok(godownList.result.length > 0);
      assert.ok(aggregate.result.length > 0);
      measurements.push({
        records: target,
        exactLookupMs: Number(exact.elapsedMs.toFixed(3)),
        godownLimit500Ms: Number(godownList.elapsedMs.toFixed(3)),
        reconciliationAggregateMs: Number(aggregate.elapsedMs.toFixed(3)),
      });
    }
  } finally {
    console.log(JSON.stringify({ stockPerformance: measurements }));
    await mongoose.disconnect();
    await replica.stop();
  }
});
