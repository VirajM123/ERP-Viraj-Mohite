import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { calculatePurchaseFinancials, roundMoney } from "../financialValidation.js";

const file = process.argv[2];
if (!file) {
  console.error("Usage: node backend/scripts/auditPurchaseUnitBasis.js <purchase-export.ndjson>");
  process.exitCode = 1;
} else {
  const input = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of input) {
    if (!line.trim()) continue;
    const { invoice, movementQuantity, supplierJournalCredit } = JSON.parse(line);
    const checks = [];
    let classification = "Valid transaction";
    if (!invoice?.items?.length || invoice.items.some((item) => !item.purchaseUnitBasis)) {
      const packed = invoice?.items?.some((item) => !item.purchaseUnitBasis &&
        ["BOX", "INBOX", "INNER"].includes(String(item.unitId ?? item.unit ?? "").toUpperCase()));
      classification = packed ? "Potential discrepancy" : "Insufficient historical information";
      checks.push("One or more lines lack an explicit historical unit and rate basis.");
    } else {
      try {
        const expected = calculatePurchaseFinancials(invoice, invoice.items, { purchaseUnitConversion: true });
        const expectedQuantity = expected.items.reduce((sum, item) => sum + item.quantity + Number(item.free || 0), 0);
        for (const key of ["grossAmount", "cgstAmt", "sgstAmt", "igstAmt", "netAmt"]) {
          if (roundMoney(invoice[key]) !== expected[key]) checks.push(`Invoice ${key} differs from the recorded basis.`);
        }
        if (invoice.items.some((item, index) => Number(item.quantity) !== expected.items[index].quantity)) {
          checks.push("Stored line quantity differs from the recorded basis.");
        }
        if (movementQuantity != null && Math.abs(Number(movementQuantity) - expectedQuantity) > 1e-9) {
          checks.push("Stock movement differs from the recorded basis.");
        }
        if (supplierJournalCredit != null && roundMoney(supplierJournalCredit) !== expected.netAmt) {
          checks.push("Supplier posting differs from the recorded basis.");
        }
        if (checks.length) classification = "Confirmed discrepancy";
        else if (movementQuantity == null || supplierJournalCredit == null) {
          classification = "Insufficient historical information";
          checks.push("Stock movement or supplier posting totals were not supplied.");
        }
      } catch (error) {
        classification = "Insufficient historical information";
        checks.push(error.message);
      }
    }
    console.log(JSON.stringify({ id: invoice?._id, classification, checks }));
  }
}
