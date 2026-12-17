import test from "node:test";
import assert from "node:assert/strict";
import { buildManualEWayBillJson, validateManualEWayBillInput } from "../services/gst/ewaybillManualBuilder.js";

const bill = {
  BillSeries: "S",
  BillNo: 101,
  BillDate: "16/12/2026",
  PartyCode: "P1",
  PartyName: "Buyer",
  TaxableValue: 100000,
  CGSTAmount: 9000,
  SGSTAmount: 9000,
  IGSTAmount: 0,
  NetAmount: 118000,
  items: [{ hsn: "1234", qty: 1, taxable: 100000, gst: 18, cgst: 9000, sgst: 9000, igst: 0, productName: "Item", unit: "NOS", rate: 100000, amount: 118000 }],
};
const firm = { gstNo: "27ABCDE1234F1Z5", firmName: "Seller", address1: "Address", city: "Pune", pinCode: "411001" };
const party = { gstNo: "29ABCDE1234F1Z6", accountName: "Buyer", address: "Address", town: "Bangalore", pinCode: "560001" };
const transport = { supplyType: "O", subSupplyType: 1, docType: "INV", transType: 1, transMode: 1, transDistance: 100, vehicleNo: "MH12AB1234", vehicleType: "R" };

test("official manual bulk E-Way Bill builder uses authoritative invoice and transport values", () => {
  const validation = validateManualEWayBillInput({ bill, firm, party, transport });
  assert.equal(validation.valid, true);
  const exported = buildManualEWayBillJson({ bill, firm, party, transport });
  assert.equal(exported.version, "1.0.1118");
  assert.equal(exported.billLists[0].userGstin, "27ABCDE1234F1Z5");
  assert.equal(exported.billLists[0].toGstin, "29ABCDE1234F1Z6");
  assert.equal(exported.billLists[0].docNo, "S101");
  assert.equal(exported.billLists[0].totInvValue, 118000);
  assert.equal(exported.billLists[0].itemList[0].hsnCode, "1234");
});

test("non-road transport requires document number and date", () => {
  const result = validateManualEWayBillInput({
    bill,
    firm,
    party,
    transport: { ...transport, transMode: 2, vehicleNo: "" },
  });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => /Transport document/.test(error)));
});

test("invalid supply/document mapping and PIN are rejected", () => {
  const result = validateManualEWayBillInput({
    bill,
    firm,
    party,
    transport: { ...transport, subSupplyType: 1, docType: "BOE" },
  });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => /Document type/.test(error)));
});
