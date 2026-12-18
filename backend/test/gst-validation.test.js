import test from "node:test";
import assert from "node:assert/strict";
import { validateEinvoiceGeneration } from "../../shared/gstValidation.js";

const bill = {
  _id: "507f1f77bcf86cd799439011",
  BillSeries: "UE-",
  BillNo: 245,
  BillDate: "2026-12-18",
  PartyCode: "A1",
  PartyName: "ABC Traders",
  TaxableValue: 100,
  CGSTAmount: 9,
  SGSTAmount: 9,
  IGSTAmount: 0,
  NetAmount: 118,
  items: [{ productCode: "P1", productName: "Motor", hsn: "8501", qty: 1, unit: "NOS", taxable: 100, gst: 18, cgst: 9, sgst: 9, igst: 0, amount: 118 }],
};
const firm = { gstNo: "27ABCDE1234F1Z5", firmName: "Seller", address1: "Address", city: "Pune", pinCode: "411001" };

test("missing customer master fields are collected together", () => {
  const party = { accountCode: "A1", accountName: "ABC Traders", gstNo: "", address: "", town: "", pinCode: "", state: "" };
  const result = validateEinvoiceGeneration({ bill, firm, party, productMap: new Map([["P1", { productName: "Motor", hsn: "8501", basicUnit: "NOS", gst: 18 }]]) });
  assert.equal(result.valid, false);
  const codes = result.errors.map((error) => error.code);
  assert.ok(codes.includes("CUSTOMER_GSTIN_MISSING"));
  assert.ok(codes.includes("CUSTOMER_ADDRESS_MISSING"));
  assert.ok(codes.includes("CUSTOMER_TOWN_MISSING"));
  assert.ok(codes.includes("CUSTOMER_PIN_INVALID"));
  assert.ok(codes.includes("CUSTOMER_STATE_MISSING"));
});

test("GST closing date before invoice date is rejected but empty closing date remains active", () => {
  const party = { accountName: "ABC Traders", gstNo: "27ABCDE1234F1Z5", address: "Address", town: "Pune", pinCode: "411001", state: "Maharashtra", gstClsDate: "2026-12-17" };
  const closed = validateEinvoiceGeneration({ bill, firm, party, productMap: new Map() });
  assert.ok(closed.errors.some((error) => error.code === "CUSTOMER_GST_CLOSED"));
  const active = validateEinvoiceGeneration({ bill, firm, party: { ...party, gstClsDate: "" }, productMap: new Map() });
  assert.equal(active.errors.some((error) => error.code === "CUSTOMER_GST_CLOSED"), false);
});

test("supplier, HSN and line tax mismatches are field-level validation errors", () => {
  const party = { accountName: "ABC Traders", gstNo: "27ABCDE1234F1Z5", address: "Address", town: "Pune", pinCode: "411001", state: "Maharashtra" };
  const badBill = {
    ...bill,
    TaxableValue: 200,
    CGSTAmount: 10,
    SGSTAmount: 10,
    items: [{ productCode: "P1", productName: "", hsn: "", qty: 0, unit: "", taxable: 100, gst: 18, cgst: 1, sgst: 1, igst: 0, amount: 118 }],
  };
  const badFirm = { ...firm, gstNo: "", address1: "" };
  const result = validateEinvoiceGeneration({ bill: badBill, firm: badFirm, party, productMap: new Map() });
  const codes = result.errors.map((error) => error.code);
  assert.ok(codes.includes("SUPPLIER_GSTIN_MISSING"));
  assert.ok(codes.includes("SUPPLIER_ADDRESS_MISSING"));
  assert.ok(codes.includes("PRODUCT_NAME_MISSING"));
  assert.ok(codes.includes("PRODUCT_HSN_MISSING"));
  assert.ok(codes.includes("PRODUCT_QUANTITY_INVALID"));
  assert.ok(codes.includes("INVOICE_TAXABLE_MISMATCH"));
});

test("CGST and SGST mismatch is reported when supplier and customer GSTIN states are evaluable", () => {
  const party = { accountName: "ABC Traders", gstNo: "27ABCDE1234F1Z5", address: "Address", town: "Pune", pinCode: "411001", state: "Maharashtra" };
  const badBill = {
    ...bill,
    items: [{ productCode: "P1", productName: "Motor", hsn: "8501", qty: 1, unit: "NOS", taxable: 100, gst: 18, cgst: 1, sgst: 1, igst: 0, amount: 118 }],
  };
  const result = validateEinvoiceGeneration({ bill: badBill, firm, party, productMap: new Map() });
  assert.ok(result.errors.some((error) => error.code === "LINE_CGST_SGST_MISMATCH"));
});
