import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
const helpers = source.slice(
  source.indexOf("const reconciliationCost ="),
  source.indexOf("const resolveReconciliationPostingAccounts ="),
);
const valuation = vm.runInNewContext(`${helpers}\n({ reconciliationStockCost, reconciliationLineDifferenceValue, reconciliationTotalsWithValues })`);

const counted = (erpQuantity, physicalQuantity, inventoryCost, boxPack = 1) => {
  const difference = physicalQuantity - erpQuantity;
  const line = {
    erpQuantity, physicalQuantity, difference, inventoryCost, boxPack,
    countStatus: "Counted",
    adjustmentType: difference > 0 ? "Stock In" : difference < 0 ? "Stock Out" : "Matched",
    adjustmentQuantity: Math.abs(difference),
  };
  line.differenceValue = valuation.reconciliationLineDifferenceValue(line, false);
  return line;
};

test("batch PRate preserves explicit zero and distinguishes missing cost", () => {
  assert.equal(valuation.reconciliationStockCost({ PRate: 0, purchaseRate: 99 }), 0);
  assert.equal(valuation.reconciliationStockCost({ purchaseRate: 99 }), null);
  assert.equal(counted(8352, 8000, 0).differenceValue, 0);
  assert.equal(counted(8352, 8000, null).differenceValue, null);
});

test("operational difference values use base unit quantity and batch cost", () => {
  assert.equal(counted(1, 5, 118.38).differenceValue, 473.52);
  assert.equal(counted(1319, 1300, 23.4).differenceValue, -444.6);
  assert.equal(counted(1849430, 1950000, 130.08).differenceValue, 13082145.6);
  assert.equal(counted(1, 5, 118.38, 24).differenceValue, 473.52);
  assert.equal(counted(1, 5, 10).differenceValue, 40);
  assert.equal(counted(1, 5, 20).differenceValue, 80);
  assert.equal(counted(1, 0, 23.4).differenceValue, -23.4);
  assert.equal(counted(1, 1, null).differenceValue, 0);
  assert.equal(valuation.reconciliationLineDifferenceValue({ countStatus: "Not Counted", difference: null, inventoryCost: 23.4 }, false), null);
});

test("document totals include all lines and retain stored historical values", () => {
  const lines = [counted(1, 5, 118.38), counted(1319, 1300, 23.4), counted(1849430, 1950000, 130.08), counted(8352, 8000, 0), counted(2, 2, 10), {
    countStatus: "Not Counted", adjustmentType: "Not Counted", difference: null, differenceValue: null,
  }];
  const totals = valuation.reconciliationTotalsWithValues(lines);
  assert.equal(totals.totalLines, 6);
  assert.equal(totals.counted, 5);
  assert.equal(totals.uncounted, 1);
  assert.equal(totals.matched, 1);
  assert.equal(totals.shortages, 2);
  assert.equal(totals.excesses, 2);
  assert.equal(totals.inventoryDecreaseValue, 444.6);
  assert.equal(totals.inventoryIncreaseValue, 13082619.12);
  assert.equal(totals.netInventoryValue, 13082174.52);
  lines[0].inventoryCost = 999;
  assert.equal(valuation.reconciliationLineDifferenceValue(lines[0]), 473.52);
});
