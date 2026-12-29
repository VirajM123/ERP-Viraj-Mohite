import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nearestWholeRupee } from "../../shared/moneyRounding.js";

const source = readFileSync(new URL("../../src/Dashboard.jsx", import.meta.url), "utf8");
const salesmanStart = source.indexOf('    if (name === "salesman") {');
const salesmanEnd = source.indexOf('    if (name === "area") {', salesmanStart);
const salesmanHandler = new Function("name", "cleanValue", "invoiceFormData", "setIsInvoiceSalesmanFirstSelection", "setInvoiceFormData", source.slice(salesmanStart, salesmanEnd));

test("changing salesman after outlet selection retains the chosen area and party", () => {
  let form = { area: "A1", party: "P1", partyCode: "P1", partyName: "Buyer", salesman: "Mapped" };
  let salesmanFirst = true;
  salesmanHandler("salesman", "Replacement", form, (value) => { salesmanFirst = value; }, (update) => { form = update(form); });
  assert.deepEqual(form, { area: "A1", party: "P1", partyCode: "P1", partyName: "Buyer", salesman: "Replacement" });
  assert.equal(salesmanFirst, false);
});

test("choosing salesman first still enables the existing mapped-area filtering", () => {
  let form = { area: "", party: "", salesman: "" };
  let salesmanFirst = false;
  salesmanHandler("salesman", "S1", form, (value) => { salesmanFirst = value; }, (update) => { form = update(form); });
  assert.equal(form.salesman, "S1");
  assert.equal(salesmanFirst, true);
});

const totalsStart = source.indexOf("  const invoiceNetBeforeCreditNote =");
const totalsEnd = source.indexOf("  const getActiveInvoiceEntryType", totalsStart);
const totals = new Function("nearestWholeRupee", "invoiceRound", "invoiceSummary", `${source.slice(totalsStart, totalsEnd)}\nreturn { invoiceNetBeforeCreditNote, invoiceNetPayable };`).bind(null, nearestWholeRupee);
const roundPaise = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

test("sales bill payable rounds at fifty paise to whole rupees", () => {
  for (const [value, expected] of [[1250.49, 1250], [1250.50, 1251], [1250.60, 1251]]) {
    assert.deepEqual(totals(roundPaise, { originalNet: value, creditNote: 0 }), { invoiceNetBeforeCreditNote: expected, invoiceNetPayable: expected });
  }
  assert.deepEqual(totals(roundPaise, { originalNet: 1250.49, creditNote: 0.51 }), { invoiceNetBeforeCreditNote: 1250.51, invoiceNetPayable: 1250 });
});
