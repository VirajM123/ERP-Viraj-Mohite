import test from "node:test";
import assert from "node:assert/strict";
import { buildPrintLoadPartyRows, buildPrintLoadProductRows, calculateLoadWeight, calculatePrintLoadTotal } from "../printLoadData.js";

test("product load shows a 20-piece pack as 20 units, 20 quantity and one case", () => {
  const rows = buildPrintLoadProductRows([{ items: [{ productCode: "P", productName: "Salt", qty: 20, units: "PCS", boxPack: 20, mrp: 34, netAmount: 100 }] }]);
  assert.deepEqual([rows[0].unitQty, rows[0].qty, rows[0].cases, rows[0].totalQty, rows[0].netAmt], [20, 20, 1, 20, 100]);
});

test("product load aggregates cases across bills, respects BOX, free pieces and distinct pack sizes", () => {
  const bills = [{ items: [
    { productCode: "P", productName: "Salt", qty: 1, units: "BOX", boxPack: 20, free: 2 },
    { productCode: "P", productName: "Salt", qty: 18, units: "PCS", boxPack: 20 },
    { productCode: "P", productName: "Salt", qty: 12, units: "PCS", boxPack: 12 },
  ] }];
  const rows = buildPrintLoadProductRows(bills);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].unitQty, rows[0].qty, rows[0].freeQty, rows[0].totalQty, rows[0].cases], [20, 38, 2, 40, 2]);
  assert.equal(buildPrintLoadProductRows(bills, [], false)[0].totalQty, 38);
  assert.equal(rows[1].cases, 1);
});

test("product master supplies missing pack and unknown BOX quantities are not fabricated", () => {
  const bills = [{ items: [{ productCode: "P", productName: "Salt", qty: 1, units: "BOX" }] }];
  assert.equal(buildPrintLoadProductRows(bills, [{ productCode: "P", boxPack: 20 }])[0].totalQty, 20);
  const unknown = buildPrintLoadProductRows(bills)[0];
  assert.equal(unknown.totalQty, null);
  assert.equal(unknown.cases, null);
});

test("load weight uses master kg per piece, converts boxes, and includes free pieces when requested", () => {
  const products = [{ productCode: "P", weight: 1, boxPack: 18, basicUnit: "PCS" }, { productCode: "S", weight: 0.07, basicUnit: "PCS" }];
  const bills = [{ items: [{ productCode: "P", qty: 180, units: "PCS" }, { productCode: "S", qty: 1, free: 2, units: "PCS" }] }];
  assert.equal(buildPrintLoadProductRows(bills, products)[0].weight, 180);
  assert.equal(calculateLoadWeight(bills, products), 180.21);
  assert.equal(calculateLoadWeight(bills, products, false), 180.07);
  assert.equal(calculateLoadWeight([{ items: [{ productCode: "P", qty: 10, units: "BOX" }] }], products), 180);
  assert.equal(calculateLoadWeight([{ items: [{ productCode: "P", qty: 1, units: "PCS" }] }], []), null);
  assert.equal(calculateLoadWeight([{ items: [] }], products), null);
});

test("historical bag packing does not multiply an entire bag's weight", () => {
  const products = [
    { productCode: "A", basicUnit: "BAG", weight: 25, boxPack: 1 },
    { productCode: "B", basicUnit: "BAG", weight: 30, boxPack: 1 },
  ];
  const invoice = { NetAmount: 1550, items: [
    { productCode: "A", qty: 1, units: "BAG", boxPack: 1, amount: 650 },
    { productCode: "B", qty: 1, units: "BAG", boxPack: 30, selectedBatch: { boxPack: 30 }, rate: 30, amount: 900 },
  ] };
  const original = structuredClone(invoice);
  assert.equal(calculateLoadWeight([invoice], products), 55);
  assert.deepEqual(buildPrintLoadProductRows([invoice], products).map((row) => row.weight), [25, 30]);
  assert.equal(invoice.NetAmount, 1550);
  assert.deepEqual(invoice, original);
  const thirtyThreeBags = [{ items: [{ productCode: "B", qty: 33, units: "BAG", boxPack: 30 }] }];
  assert.equal(calculateLoadWeight(thirtyThreeBags, products), 990);
});

test("basic units, free quantities, multiple batches and invalid conversions", () => {
  const products = [
    { productCode: "BAG", basicUnit: "BAG", weight: 30, boxPack: 1 },
    { productCode: "BOX", basicUnit: "BOX", weight: 12, boxPack: 6 },
    { productCode: "PCS", basicUnit: "PCS", weight: 0.5, boxPack: 6 },
    { productCode: "KG", basicUnit: "KG", weight: 1 },
  ];
  const bill = { items: [
    { productCode: "BAG", qty: 1, free: 1, units: "BAG", boxPack: 30 },
    { productCode: "BOX", qty: 1, units: "BOX", boxPack: 6 },
    { productCode: "PCS", qty: 2, free: 1, units: "BOX", boxPack: 6 },
    { productCode: "PCS", qty: 2, units: "PCS", boxPack: 12 },
    { productCode: "KG", qty: 3, units: "KG" },
  ] };
  assert.equal(calculateLoadWeight([bill], products), 82.5);
  assert.equal(calculateLoadWeight([bill], products, false), 52);
  assert.equal(calculateLoadWeight([{ items: [{ productCode: "BAG", qty: 1, units: "PCS", boxPack: 30 }] }], products), null);
  assert.equal(calculateLoadWeight([{ items: [{ productCode: "BAG", qty: 1, units: "BAG" }] }], [{ productCode: "BAG", basicUnit: "BAG", weight: -1 }]), null);
  assert.equal(calculateLoadWeight([{ items: [{ productCode: "BAG", qty: 1, units: "BAG" }] }], [{ productCode: "BAG", weight: 30 }]), null);
});

test("selected load total is the sum of independently calculated invoice weights", () => {
  const products = [{ productCode: "B", basicUnit: "BAG", weight: 30 }];
  const bills = Array.from({ length: 33 }, (_, i) => ({ BillNo: 116 + i, items: [{ productCode: "B", qty: i % 3 + 1, units: "BAG", boxPack: i % 2 ? 30 : 1 }] }));
  const individual = bills.map((bill) => calculateLoadWeight([bill], products));
  assert.equal(individual.length, 33);
  assert.equal(calculateLoadWeight(bills, products), individual.reduce((a, b) => a + b, 0));
});

test("party load uses bill, area, salesman and receipt values without double-counting settlement", () => {
  const load = [{ Series: "UE", BillNo: 1, Amount: 500, PartyName: "Shop" }];
  const sales = [{ BillSeries: "UE", BillNo: 1, BillDate: "2026-11-26", AreaName: "Pune", SalesmanName: "Vilas" }];
  const receipts = [{ billSeries: "UE", billNo: "1", receiptAmount: 125, bankCashGroup: "CASH" }, { billSeries: "UE", billNo: "1", receiptAmount: 75, chequeNo: "123" }, { billSeries: "UE", billNo: "1", receiptAmount: 50, bankCashName: "UPI" }];
  const rows = buildPrintLoadPartyRows(load, sales, receipts, [{ billSeries: "UE", billNo: "1", receiptAmount: 250, receiptMode: "CASH" }]);
  assert.deepEqual([rows[0].billSeries, rows[0].billNo, rows[0].billDate, rows[0].areaName, rows[0].salesmanName], ["UE", 1, "2026-11-26", "Pune", "Vilas"]);
  assert.deepEqual([rows[0].amount, rows[0].cash, rows[0].cheque, rows[0].upi, rows[0].pending], [500, 125, 75, 50, 250]);
});

test("party load uses persisted zero or rounded bill values and falls back to settlement or unpaid balance", () => {
  const bills = [{ Series: "S", BillNo: 1, Amount: 100 }, { Series: "S", BillNo: 2, Amount: 0 }];
  const rows = buildPrintLoadPartyRows(bills, [{ BillSeries: "S", BillNo: 2, NetAmount: 90 }], [], [{ billSeries: "S", billNo: "1", receiptAmount: 30, receiptMode: "UPI" }]);
  assert.deepEqual([rows[0].upi, rows[0].pending, rows[1].amount, rows[1].pending], [30, 70, 90, 90]);
});

test("party load uses persisted rounded Sales NetAmount instead of fractional load snapshots", () => {
  const rows = buildPrintLoadPartyRows(
    [{ BillSeries: "S", BillNo: 1, Amount: 1250.49 }],
    [{ BillSeries: "S", BillNo: 1, NetAmount: 1250, BillAmount: 1250.49 }],
    [
      { billSeries: "S", billNo: "1", receiptAmount: 500, receiptBills: [{ trnSeries: "S", trnNo: "1", nowAdjust: 500 }] },
      { billSeries: "S", billNo: "1", receiptAmount: 100, status: "REVERSED" },
    ],
  );
  assert.deepEqual([rows[0].amount, rows[0].pending], [1250, 750]);
});

test("party load applies only each invoice allocation from a shared receipt", () => {
  const bills = [1, 2].map((BillNo) => ({ BillSeries: "S", BillNo, Amount: 1250.49 }));
  const sales = [1, 2].map((BillNo) => ({ BillSeries: "S", BillNo, NetAmount: 1250 }));
  const receipt = {
    billSeries: "S", billNo: "1", receiptAmount: 800, bankCashGroup: "CASH",
    receiptBills: [
      { trnSeries: "S", trnNo: "1", nowAdjust: 500 },
      { trnSeries: "S", trnNo: "2", nowAdjust: 300 },
    ],
  };
  const rows = buildPrintLoadPartyRows(bills, sales, [receipt]);
  assert.deepEqual(rows.map(({ amount, cash, pending }) => [amount, cash, pending]), [[1250, 500, 750], [1250, 300, 950]]);
});

test("print load header total uses persisted Sales amounts and preserves zero amounts", () => {
  const total = calculatePrintLoadTotal(
    [
      { SalesBillId: "persisted-1", BillSeries: "S", BillNo: 1, Amount: 1000.49 },
      { BillSeries: "S", BillNo: 2, Amount: 1000.25 },
    ],
    [
      { _id: "persisted-1", BillSeries: "S", BillNo: 1, NetAmount: 1000 },
      { BillSeries: "S", BillNo: 2, NetAmount: 0, BillAmount: 1000.25 },
    ],
  );
  assert.equal(total, 1000);
});

test("historical load weight uses the saved basis and pack after the master changes", () => {
  const master = [{ productCode: "P", basicUnit: "BAG", boxPack: 25, weight: 25 }];
  const bill = { items: [
    { productCode: "P", units: "BAG", qty: 1, boxPack: 30, loadWeightBasis: { basicUnit: "PCS", weight: 1 } },
  ] };
  assert.equal(calculateLoadWeight([bill], master), 30);
});
