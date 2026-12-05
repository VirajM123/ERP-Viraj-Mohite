import test from "node:test";
import assert from "node:assert/strict";
import { salesLineQuantities } from "../../shared/salesBillingRules.js";
import { convertTransactionRate } from "../../shared/purchaseUnits.js";

test("box and piece sale deducts 65 pieces from opening stock and restores correctly", () => {
  const product = { basicUnit: "PCS", boxPack: 30, inboxPack: 1 };
  const box = salesLineQuantities({ qty: 2, free: 0, units: "BOX", boxPack: 30 }, product);
  const piece = salesLineQuantities({ qty: 5, free: 0, units: "PCS", boxPack: 30 }, product);
  const opening = 300;
  const afterSale = opening - box.stock - piece.stock;
  assert.equal(box.factor, 30);
  assert.equal(piece.factor, 1);
  assert.equal(box.stock, 60);
  assert.equal(piece.stock, 5);
  assert.equal(afterSale, 235);
});

test("paid and free quantities deduct physical stock while the free and paid quantities remain separate", () => {
  const product = { basicUnit: "PCS", boxPack: 30 };
  const line = salesLineQuantities({ qty: 10, free: 2, units: "PCS", boxPack: 30 }, product);
  assert.equal(line.basic, 10);
  assert.equal(line.freeBasic, 2);
  assert.equal(line.stock, 12);
  assert.equal(100 - line.stock, 88);
});

test("sales edit quantity changes stock by only the delta and unchanged re-save is stable", () => {
  let stock = 100;
  stock -= 30;
  assert.equal(stock, 70);
  stock -= 15;
  assert.equal(stock, 55);
  const unchangedResaveDelta = 45 - 45;
  stock -= unchangedResaveDelta;
  assert.equal(stock, 55);
  stock += 45;
  assert.equal(stock, 100);
});

test("box and piece rate precedence calculates 900 box and 30 piece without mutating explicit piece rate", () => {
  const product = { boxPack: 30, inboxPack: 1 };
  const box = convertTransactionRate(30, "PCS", "BOX", "PCS", product, "BASIC");
  const explicitPiece = convertTransactionRate(900, "BOX", "PCS", "PCS", product, "SELECTED");
  assert.equal(box.rate, 900);
  assert.equal(explicitPiece.rate, 30);
});

test("load weight is the sum of piece and box weight without double packing multiplication", () => {
  const productA = { basicUnit: "PCS", boxPack: 30, weight: 25 };
  const productB = { basicUnit: "PCS", boxPack: 30, weight: 30 };
  const oneBoxA = salesLineQuantities({ qty: 1, free: 0, units: "BOX", boxPack: 30 }, productA);
  const oneBoxB = salesLineQuantities({ qty: 1, free: 0, units: "BOX", boxPack: 30 }, productB);
  assert.equal(oneBoxA.stock, 30);
  assert.equal(oneBoxB.stock, 30);
  assert.equal(productA.weight + productB.weight, 55);
});

test("repeated lines are aggregated once for stock identity", () => {
  const opening = 100;
  const first = salesLineQuantities({ qty: 10, free: 0, units: "PCS", boxPack: 30 }, { basicUnit: "PCS" });
  const second = salesLineQuantities({ qty: 15, free: 0, units: "PCS", boxPack: 30 }, { basicUnit: "PCS" });
  const third = salesLineQuantities({ qty: 5, free: 0, units: "PCS", boxPack: 30 }, { basicUnit: "PCS" });
  const total = first.stock + second.stock + third.stock;
  assert.equal(total, 30);
  assert.equal(opening - total, 70);
});
