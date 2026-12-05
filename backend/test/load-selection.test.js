import test from "node:test";
import assert from "node:assert/strict";
import { verifyLoadSelection } from "../loadSelection.js";

const id = "000000000000000000000001";
const scope = { distributorId: "D", firmId: "F" };
const verify = (bills, invoices) => verifyLoadSelection({ bills, scope, session: {}, sales: {
  find(filter) {
    assert.deepEqual(filter.distributorId, scope.distributorId);
    assert.deepEqual(filter.firmId, scope.firmId);
    return { session: () => ({ lean: async () => invoices }) };
  },
} });
test("load selection rejects invalid, duplicate, absent and ineligible invoices", async () => {
  for (const bills of [[], [{ SalesBillId: "bad" }], [{ SalesBillId: id }, { SalesBillId: id }]]) {
    await assert.rejects(verify(bills, []));
  }
  for (const invoice of [undefined, { isActive: false }, { isActive: true, IsBillCancelled: true }, { isActive: true, IsLoaded: true }]) {
    await assert.rejects(verify([{ SalesBillId: id }], invoice ? [{ _id: id, ...invoice }] : []));
  }
  for (const invoice of [
    { isActive: true, BillStatus: "CANCELLED" },
    { isActive: true, LoadNo: 3 },
    { isActive: true, LoadNo: "3" },
  ]) {
    await assert.rejects(verify([{ SalesBillId: id }], [{ _id: id, ...invoice }]));
  }
});
test("load snapshots use authoritative invoice values", async () => {
  const [bill] = await verify([{ SalesBillId: id, Amount: 1, PartyCode: "WRONG" }], [
    { _id: id, isActive: true, NetAmount: 22000, PartyCode: "P", BillNo: 4, items: [{ qty: 25 }] },
  ]);
  assert.equal(bill.Amount, 22000);
  assert.equal(bill.PartyCode, "P");
  assert.equal(bill.items[0].qty, 25);
});
