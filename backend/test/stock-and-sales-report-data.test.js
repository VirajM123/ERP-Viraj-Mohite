import test from "node:test";
import assert from "node:assert/strict";
import { reverseLaterStockMovement, stockReportLineQuantities } from "../stockAndSalesReportData.js";

test("stock reports use persisted basic quantities for sales and purchases", () => {
  const basis = { basicQuantity: 300, freeBasicQuantity: 60, factor: 30 };
  const sale = stockReportLineQuantities({ qty: 10, free: 2, totalQty: 12, salesUnitBasis: basis });
  const purchase = stockReportLineQuantities({ quantity: 300, free: 60, purchaseUnitBasis: basis });
  assert.deepEqual(sale, { paid: 300, free: 60, total: 360 });
  assert.deepEqual(purchase, sale);
  assert.equal(reverseLaterStockMovement(640, "SALE", sale.total), 1000);
  assert.equal(reverseLaterStockMovement(1360, "PURCHASE", purchase.total), 1000);
  assert.deepEqual(stockReportLineQuantities({ Qty: 10, FreeQty: 2, TotalQty: 15 }), { paid: 10, free: 2, total: 15 });
});

test("reverses later inventory movements to the selected To Date balance", () => {
  const current = 500;
  const historical = [
    ["SALE", 30, 530],
    ["PURCHASE", 50, 450],
    ["CREDIT_NOTE", 5, 495],
    ["DEBIT_NOTE", 3, 503],
    ["IN", 12, 488],
    ["OUT", 7, 507],
    ["DAMAGE_IN", 2, 502],
    ["DAMAGE_OUT", 1, 499],
  ];

  historical.forEach(([type, quantity, expected]) => {
    assert.equal(reverseLaterStockMovement(current, type, quantity), expected);
  });
});

test("rejects unknown movement types instead of silently reporting live stock", () => {
  assert.throws(
    () => reverseLaterStockMovement(10, "UNPOSTED_MOVEMENT", 1),
    /Unsupported stock movement type/
  );
});
