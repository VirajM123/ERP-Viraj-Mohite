import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { Service, voucherPayload } from "../service.js";

const partyId = "507f1f77bcf86cd799439011";
const serviceId = "507f1f77bcf86cd799439012";
const scope = { distributorId: "D", firmId: "F" };

function stubLookups(t) {
  t.mock.method(mongoose.connection, "collection", (name) => ({
    findOne: async (filter) => {
      assert.equal(filter.distributorId, scope.distributorId);
      assert.equal(filter.firmId, scope.firmId);
      if (name === "Mas_Account") return { _id: partyId, accountCode: "C1", accountName: "Customer", state: "MH" };
      if (name === "Mas_Register") return { state: "MH" };
      throw new Error(`Unexpected collection ${name}`);
    },
  }));
  t.mock.method(Service, "find", () => ({ lean: async () => [{
    _id: serviceId, serviceCode: "S1", serviceName: "Service", gstPercent: 0,
  }] }));
}

function body(overrides = {}) {
  return { partyId, items: [{ serviceId, amount: 100 }], ...overrides };
}

test("service amounts permit normal and exactly zero net totals", async (t) => {
  stubLookups(t);
  assert.equal((await voucherPayload(body({ addAmount: 10, lessAmount: 5 }), scope)).netAmount, 105);
  assert.equal((await voucherPayload(body({ lessAmount: 100 }), scope)).netAmount, 0);
});

test("service amount validation rejects an excessive deduction and invalid adjustments", async (t) => {
  stubLookups(t);
  for (const input of [{ lessAmount: 100.01 }, { lessAmount: -1 }, { addAmount: "bad" }, { lessAmount: "Infinity" }]) {
    await assert.rejects(voucherPayload(body(input), scope), (error) => error.status === 400);
  }
});
