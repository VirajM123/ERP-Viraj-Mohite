import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { convertTransactionRate } from "../../shared/purchaseUnits.js";

const source = fs.readFileSync(new URL("../../src/Dashboard.jsx", import.meta.url), "utf8");
const start = source.indexOf("  const handleProductSelect = (");
const end = source.indexOf("  // ========== DECLARATION OF saveInvoice", start);
assert.ok(start >= 0 && end > start, "Sales product selection handler must exist");

function selectProduct(product) {
  const noop = () => {};
  const context = {
    loadedBillProductReadOnly: false, invoiceItems: [{}],
    activeSubMenu: "Billing",
    getProductCode: (p) => p.productCode, getProductName: (p) => p.productName,
    convertTransactionRate, alert: message => { throw new Error(message); },
    cloneInvoiceDraftValue: (value) => structuredClone(value),
    createEmptyInvoiceRow: () => ({}), invoiceRound: (value) => value,
    recalculateInvoiceCashDiscount: (items) => items,
    setInvoiceItems: (items) => { context.result = items; },
    calcInvoiceSummary: noop, updateActiveInvoiceDraft: noop, setSelectedSalesDetailRow: noop,
    setActiveRow: noop, setShowProductList: noop, setCurrentProductIndex: noop,
    setProductListFilter: noop, setProductDropdownIndex: noop, setFilteredProductList: noop,
    focusSalesQty: noop, product,
  };
  vm.runInNewContext(`${source.slice(start, end)}\nhandleProductSelect(0, product);`, context);
  return context.result[0];
}

test("sales product selection copies BAG and pack size from product master", () => {
  const row = selectProduct({ productCode: "P1", productName: "Salt", basicUnit: "BAG", boxPack: 30, selectedBatch: { salesRate: 10 } });
  assert.equal(row.units, "BAG");
  assert.equal(row.boxPack, 30);
  assert.equal(row.rate, 10);
});

test("sales default package rate uses SRate per basic unit, not PRate", () => {
  const row = selectProduct({
    productCode: "P4",
    productName: "Tata Salt Powder",
    basicUnit: "PCS",
    defaultUnit: "BAG",
    boxPack: 30,
    selectedBatch: { salesRate: 30, purchaseRate: 28.0334444 },
  });
  assert.equal(row.units, "BAG");
  assert.equal(row.rate, 900);
  assert.equal(row.salesUnitBasis.rateBasis, "SELECTED");
  assert.equal(row.salesUnitBasis.basicRate, 30);
});

test("other product units and the default remain unchanged", () => {
  assert.equal(selectProduct({ productCode: "P2", productName: "Oil", basicUnit: "LTR" }).units, "LTR");
  assert.equal(selectProduct({ productCode: "P3", productName: "Item" }).units, "PCS");
});

test("unit rate switching is reversible for piece and weight-based packages", () => {
  const powder = { boxPack: 30, inboxPack: 1 };
  const bagRate = convertTransactionRate(30, "PCS", "BAG", "PCS", powder, "BASIC");
  const pieceRate = convertTransactionRate(bagRate.rate, "BAG", "PCS", "PCS", powder, bagRate.rateBasis);
  const nextBagRate = convertTransactionRate(pieceRate.rate, "PCS", "BAG", "PCS", powder, pieceRate.rateBasis);
  assert.equal(bagRate.rate, 900);
  assert.equal(pieceRate.rate, 30);
  assert.equal(nextBagRate.rate, 900);

  const plus = convertTransactionRate(26, "KG", "BAG", "KG", { boxPack: 25 }, "BASIC");
  assert.equal(plus.rate, 650);
});

test("BAG basic units convert to PCS, BOX and KG without repeating the pack factor", () => {
  const bag = { boxPack: 30, weight: 25 };
  const pieceRate = convertTransactionRate(900, "BAG", "PCS", "BAG", bag, "BASIC");
  assert.equal(pieceRate.rate, 30);
  const bagRate = convertTransactionRate(pieceRate.rate, "PCS", "BAG", "BAG", bag, pieceRate.rateBasis);
  assert.equal(bagRate.rate, 900);
  assert.equal(convertTransactionRate(900, "BAG", "BOX", "BAG", bag, "BASIC").rate, 900);
  assert.equal(convertTransactionRate(900, "BAG", "KG", "BAG", bag, "BASIC").rate, 36);
  assert.throws(() => convertTransactionRate(900, "BAG", "PCS", "BAG", {}, "BASIC"), /BoxPack/);
  assert.throws(() => convertTransactionRate(900, "BAG", "KG", "BAG", { boxPack: 30 }, "BASIC"), /Weight/);

  const pieceDefault = selectProduct({
    productCode: "P5",
    productName: "Bag-based item",
    basicUnit: "BAG",
    defaultUnit: "PCS",
    boxPack: 30,
    weight: 25,
    selectedBatch: { salesRate: 900 },
  });
  assert.equal(pieceDefault.rate, 30);
});
