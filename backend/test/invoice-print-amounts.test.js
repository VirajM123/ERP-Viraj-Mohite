import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { isBoxLikeSalesUnit } from "../../shared/salesBillingRules.js";

const source = readFileSync(new URL("../../src/Dashboard.jsx", import.meta.url), "utf8");
const start = source.indexOf("const normalizeInvoicePrintData =");
const end = source.indexOf("const generateInvoicePreviewHTML", start);
const normalize = runInNewContext(source.slice(start, end) + "\nnormalizeInvoicePrintData", {
  isBoxLikeSalesUnit,
  getInvoiceValue: (item, keys, fallback) => {
    for (const key of keys) {
      if (item[key] !== undefined && item[key] !== null && item[key] !== "") return item[key];
    }
    return fallback;
  },
});

test("invoice printing preserves saved package amounts and taxes across legacy and converted lines", () => {
  for (const units of ["BAG", "BOX", "PCS"]) {
    for (const basis of [undefined, { basicUnit: "PCS", rateBasis: "SELECTED", basicQuantity: 750 }]) {
      const line = { units, qty: 25, boxPack: 30, rate: 880, grossAmt: 22000,
        taxable: 21000, cgstAmount: 525, sgstAmount: 525, netAmount: 22050,
        salesUnitBasis: basis };
      const result = normalize({ items: [line] }).items[0];
      assert.equal(result.grossAmount, 22000);
      assert.equal(result.taxableAmount, 21000);
      assert.equal(result.netAmount, 22050);
      assert.equal(result.cgstAmount, 525);
      assert.equal(result.sgstAmount, 525);
    }
  }
});
