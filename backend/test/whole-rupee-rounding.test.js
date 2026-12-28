import test from "node:test";
import assert from "node:assert/strict";
import { calculatePurchaseFinancials, calculateSalesFinancials, wholeRupeeCreditNote, wholeRupeeRounding, wholeRupeeSale } from "../financialValidation.js";
import { nearestWholeRupee } from "../../shared/moneyRounding.js";

test("round-off brings a total to a whole rupee and keeps a valid entered round-off", () => {
  for (const [amount, entered, expected] of [[164.59, 0, 0.41], [472.4, 0, -0.4], [472.5, 0, 0.5], [500, 0, 0], [472.4, 0.6, 0.6], [472.4, 0.1, -0.4], [0.3, 0, 0], [0, 0, 0]]) {
    assert.equal(wholeRupeeRounding(amount, entered), expected, `${amount} with ${entered}`);
  }
});

test("nearest whole-rupee policy is symmetric and handles decimals safely", () => {
  for (const [amount, expected] of [
    [232.10, 232], [232.49, 232], [232.50, 233], [232.70, 233],
    [999.99, 1000], [1250, 1250], [-232.49, -232],
    [-232.50, -233], [-232.70, -233], [0, 0],
  ]) {
    assert.equal(nearestWholeRupee(amount), expected, `${amount}`);
  }
  assert.throws(() => wholeRupeeRounding("not-a-number"));
});

test("sales bills save whole rupees without changing lines or taxes", () => {
  const sale = calculateSalesFinancials({}, [{ qty: 3, rate: 157.33, gst: 18 }]);
  const saved = wholeRupeeSale(sale);
  assert.deepEqual([sale.NetAmount, saved.NetAmount, saved.OriginalNetAmount], [556.95, 557, 557]);
  for (const key of ["items", "GrossAmount", "TaxableValue", "CGSTAmount", "SGSTAmount", "IGSTAmount"]) assert.deepEqual(saved[key], sale[key]);
  const noted = wholeRupeeSale({ ...sale, NetAmount: 456.95 }, 100);
  assert.deepEqual([noted.OriginalNetAmount, noted.NetAmount], [557, 457]);
  const older = wholeRupeeSale({ ...sale, NetAmount: 456.7 }, 100.25);
  assert.deepEqual([older.OriginalNetAmount, older.NetAmount], [557.25, 457]);
});

test("mandatory 232.70 sales fixture and symmetric negative rounding", () => {
  const sale = wholeRupeeSale({ OriginalNetAmount: 232.70, NetAmount: 232.70 });
  assert.deepEqual([sale.OriginalNetAmount, sale.NetAmount, sale.RoundingAmount], [233, 233, 0.30]);
  assert.equal(wholeRupeeRounding(-232.49), 0.49);
  assert.equal(wholeRupeeRounding(-232.50), -0.50);
  assert.equal(wholeRupeeRounding(-232.70), -0.30);
});

test("a bill already received at its exact amount is not rounded below the receipt", () => {
  const sale = { OriginalNetAmount: 472.4, NetAmount: 472.4 };
  assert.equal(wholeRupeeSale(sale, 0, 472.4).NetAmount, 472.4);
  assert.equal(wholeRupeeSale(sale, 0, 100).NetAmount, 472);
});

test("a fully returned bill can still be opened and saved", () => {
  const sale = calculateSalesFinancials({ CreditNoteAmount: 473 }, [{ qty: 1, rate: 472.5 }]);
  assert.equal(wholeRupeeSale(sale, 473).NetAmount, 0);
  assert.equal(wholeRupeeSale({ OriginalNetAmount: 371.3 }, 371).NetAmount, 0);
  assert.throws(() => calculateSalesFinancials({ CreditNoteAmount: 474 }, [{ qty: 1, rate: 472.5 }]), /cannot exceed/);
});

test("credit notes are whole rupees and rounding never exceeds the bill balance", () => {
  assert.equal(wholeRupeeCreditNote(100.25), 100);
  assert.equal(wholeRupeeCreditNote(472.5, 472.5), 472.5);
  assert.equal(wholeRupeeCreditNote(10.5, 10), 10);
  assert.equal(wholeRupeeCreditNote(12, 10), 12);
});

test("the Purchase form gets a whole-rupee total; other callers keep theirs", () => {
  const rows = [{ qty: 3, purRate: 157.33, mrp: 200, gst: 18 }];
  const totals = (body, options) => { const r = calculatePurchaseFinancials(body, rows, options); return [r.rounding, r.netAmt]; };
  assert.deepEqual(totals({}), [undefined, 556.95]);
  assert.deepEqual(totals({ autoRounding: true }), [0.05, 557]);
  assert.deepEqual(totals({ autoRounding: true, rounding: -0.95 }), [-0.95, 556]);
  assert.deepEqual(totals({ autoRounding: true, _desktopImport: true, rounding: 0.01 }), [undefined, 556.96]);
  assert.deepEqual(totals({ autoRounding: true, diBc3: 0.55 }, { paidAmount: 556.4 }), [undefined, 556.4]);
});
