import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildManualEWayBillJson, validateManualEWayBillInput } from "../services/gst/ewaybillManualBuilder.js";
import { dssRegistrationStatus, submitDssDocument } from "../services/gst/dssClient.js";

test("E-Way Bill manual JSON uses official bulk schema-compatible structure", () => {
  const bill = { BillSeries: "S", BillNo: 1, BillDate: "16/12/2026", TaxableValue: 100, NetAmount: 118, CGSTAmount: 9, SGSTAmount: 9, IGSTAmount: 0, items: [{ hsn: "1234", qty: 1, taxable: 100, gst: 18, cgst: 9, sgst: 9, igst: 0, productName: "Item" }] };
  const firm = { gstNo: "27ABCDE1234F1Z5", firmName: "Seller", address1: "Address", city: "Pune", pinCode: "411001" };
  const party = { gstNo: "29ABCDE1234F1Z6", accountName: "Buyer", address: "Address", town: "Bangalore", pinCode: "560001" };
  const transport = { supplyType: "O", subSupplyType: 1, docType: "INV", transType: 1, transMode: 1, transDistance: 100, vehicleNo: "MH12AB1234", vehicleType: "R" };
  assert.equal(validateManualEWayBillInput({ bill, firm, party, transport }).valid, true);
  assert.equal(buildManualEWayBillJson({ bill, firm, party, transport }).billLists[0].docNo, "S1");
});

test("DSS registration and submission remain disabled without configuration", async () => {
  const status = await dssRegistrationStatus();
  assert.equal(status.status, "NOT_CONFIGURED");
  assert.equal(status.automaticSubmissionEnabled, false);
  await assert.rejects(submitDssDocument(), (error) => error.code === "DSS_NOT_CONFIGURED");
});

test("manual portal response imports cannot be marked verified by browser input", () => {
  const source = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.match(source, /const verified = hasTrustedGstImportEvidence\(req\.body\.response\)/);
  assert.doesNotMatch(source, /const verified = Boolean\(req\.body\?\.verified/);
});
