import test from "node:test";
import assert from "node:assert/strict";
import { isBoxLikeSalesUnit, salesBillingHeaderError } from "../../shared/salesBillingRules.js";
import { calculatePurchaseFinancials, calculateSalesFinancials } from "../financialValidation.js";
import { getPartySalesDetailValues } from "../partySalesReportData.js";
import { buildPrintLoadProductRows } from "../printLoadData.js";

test("sales billing requires both a selected area and a salesman", () => {
  assert.match(salesBillingHeaderError({ areaCode: "", salesmanCode: "S1" }), /area/i);
  assert.match(salesBillingHeaderError({ areaCode: "A1", salesmanCode: "  " }), /salesman/i);
  assert.equal(salesBillingHeaderError({ areaCode: "A1", salesmanCode: "S1" }), "");
  assert.equal(salesBillingHeaderError({ entryType: "counter sales" }), "");
  assert.equal(salesBillingHeaderError({ desktopImport: true }), "");
});

test("BAG uses the same sales quantity, discounts and tax as BOX", () => {
  const row = { qty: 2, free: 1, boxPack: 12, rate: 5, gst: 18, schemePct: 5, cdPct: 2 };
  const box = calculateSalesFinancials({}, [{ ...row, units: "BOX" }]);
  const bag = calculateSalesFinancials({}, [{ ...row, units: "BAG" }]);
  assert.equal(bag.GrossAmount, 120);
  assert.equal(bag.TotalQty, 25);
  for (const key of ["GrossAmount", "SchemeAmount", "CashDiscountAmount", "TaxableValue", "CGSTAmount", "SGSTAmount", "NetAmount", "TotalQty"]) {
    assert.equal(bag[key], box[key], key);
  }
  assert.equal(bag.items[0].units, "BAG");
  assert.equal(calculateSalesFinancials({}, [{ ...row, units: "PCS" }]).GrossAmount, 10);
  assert.equal(isBoxLikeSalesUnit("bag"), true);
  assert.equal(isBoxLikeSalesUnit("PCS"), false);
});

test("package-rate billing keeps selected rates separate from basic stock quantity", () => {
  const sales = calculateSalesFinancials({}, [{
    qty: 1,
    free: 0,
    units: "BAG",
    boxPack: 30,
    rate: 900,
    salesUnitBasis: { basicUnit: "PCS", rateBasis: "SELECTED" },
  }], { salesUnitConversion: true });
  assert.equal(sales.GrossAmount, 900);
  assert.equal(sales.items[0].salesUnitBasis.basicQuantity, 30);
  assert.equal(sales.items[0].salesUnitBasis.basicRate, 30);

  const purchase = calculatePurchaseFinancials({}, [{
    unitId: "BAG",
    quantity: 1,
    free: 0,
    boxPack: 30,
    purRate: 841.003332,
    purchaseUnitBasis: {
      basicUnit: "PCS",
      enteredQuantity: 1,
      enteredRate: 841.003332,
      rateBasis: "SELECTED",
    },
  }], { purchaseUnitConversion: true });
  assert.equal(purchase.grossAmount, 841);
  assert.equal(purchase.items[0].quantity, 30);
  assert.equal(purchase.items[0].purRate, 28.0334444);
});

test("BAG basic-unit billing converts PCS, BOX and KG quantities to BAG stock", () => {
  const pcsSale = calculateSalesFinancials({}, [{
    qty: 30, free: 0, units: "PCS", boxPack: 30, weight: 25, rate: 30,
    salesUnitBasis: { basicUnit: "BAG", rateBasis: "SELECTED" },
  }], { salesUnitConversion: true });
  assert.equal(pcsSale.GrossAmount, 900);
  assert.equal(pcsSale.items[0].salesUnitBasis.basicQuantity, 1);

  const boxPurchase = calculatePurchaseFinancials({}, [{
    unitId: "BOX", quantity: 1, free: 0, boxPack: 30, weight: 25, purRate: 900,
    purchaseUnitBasis: {
      basicUnit: "BAG", enteredQuantity: 1, enteredRate: 900, rateBasis: "SELECTED",
    },
  }], { purchaseUnitConversion: true });
  assert.equal(boxPurchase.grossAmount, 900);
  assert.equal(boxPurchase.items[0].quantity, 1);

  const kgPurchase = calculatePurchaseFinancials({}, [{
    unitId: "KG", quantity: 25, free: 0, boxPack: 30, weight: 25, purRate: 26,
    purchaseUnitBasis: {
      basicUnit: "BAG", enteredQuantity: 25, enteredRate: 26, rateBasis: "SELECTED",
    },
  }], { purchaseUnitConversion: true });
  assert.equal(kgPurchase.grossAmount, 650);
  assert.equal(kgPurchase.items[0].quantity, 1);
});

test("BAG is reported as the same packed quantity as BOX", () => {
  const row = { productCode: "P", qty: 2, free: 1, boxPack: 12, rate: 5 };
  const box = { ...row, units: "BOX" };
  const bag = { ...row, units: "BAG" };
  assert.equal(getPartySalesDetailValues(bag).reportQty, 24);
  assert.equal(getPartySalesDetailValues(bag).reportQty, getPartySalesDetailValues(box).reportQty);
  assert.deepEqual(buildPrintLoadProductRows([{ items: [bag] }]), buildPrintLoadProductRows([{ items: [box] }]));
});
