import test from "node:test";
import assert from "node:assert/strict";
import { calculatePurchaseFinancials } from "../financialValidation.js";

const basis = (quantity, free, enteredRate) => ({
  basicUnit: "PCS",
  enteredQuantity: quantity,
  enteredFreeQuantity: free,
  enteredRate,
  rateBasis: "BASIC",
});

test("purchase GST matrix covers intra, inter, zero-rated, multi-rate and paid/free quantities", () => {
  const rows = [
    { unitId: "PCS", quantity: 10, free: 1, purRate: 28.0334444, tax: 18, disc1: 10, purchaseUnitBasis: basis(10, 1, 28.0334444) },
    { unitId: "PCS", quantity: 10, free: 0, purRate: 12.345678, tax: 5, disc1: 5, purchaseUnitBasis: basis(10, 0, 12.345678) },
    { unitId: "PCS", quantity: 10, free: 0, purRate: 8.25, tax: 0, purchaseUnitBasis: basis(10, 0, 8.25) },
  ];

  const intra = calculatePurchaseFinancials({ isIgst: "N", rounding: 0.01 }, rows, { purchaseUnitConversion: true });
  assert.ok(intra.cgstAmt > 0);
  assert.ok(intra.sgstAmt > 0);
  assert.equal(intra.igstAmt, 0);

  const inter = calculatePurchaseFinancials({ isIgst: "Y", rounding: 0.01 }, rows, { purchaseUnitConversion: true });
  assert.equal(inter.cgstAmt, 0);
  assert.equal(inter.sgstAmt, 0);
  assert.ok(inter.igstAmt > 0);

  const zero = calculatePurchaseFinancials({ isIgst: "N" }, [
    { unitId: "PCS", quantity: 10, free: 0, purRate: 8.25, tax: 0, purchaseUnitBasis: basis(10, 0, 8.25) },
  ], { purchaseUnitConversion: true });
  assert.equal(zero.cgstAmt, 0);
  assert.equal(zero.sgstAmt, 0);
  assert.equal(zero.igstAmt, 0);
});

test("BOX conversion and high-precision selected-unit rates retain existing Purchase rounding", () => {
  const result = calculatePurchaseFinancials({ isIgst: "N" }, [{
    unitId: "BOX",
    quantity: 2,
    free: 1,
    boxPack: 30,
    purRate: 841.003332,
    tax: 18,
    disc1: 2,
    purchaseUnitBasis: {
      basicUnit: "PCS",
      enteredQuantity: 2,
      enteredFreeQuantity: 1,
      enteredRate: 841.003332,
      rateBasis: "SELECTED",
    },
  }], { purchaseUnitConversion: true });

  assert.equal(result.items[0].quantity, 60);
  assert.equal(result.items[0].purchaseUnitBasis.basicQuantity, 60);
  assert.equal(result.items[0].purRate, 28.0334444);
  assert.ok(Number.isFinite(result.netAmt));
});
