import test from "node:test";
import assert from "node:assert/strict";
import { buildEInvoiceJson } from "../../shared/einvoiceJson.js";

test("E-Invoice JSON includes desktop-confirmed FreeQty item mapping", () => {
  const bill = {
    BillSeries: "S",
    BillNo: 101,
    BillDate: "17/12/2026",
    TaxableValue: 100,
    CGSTAmount: 9,
    SGSTAmount: 9,
    IGSTAmount: 0,
    GrossAmount: 118,
    AddLessAmount: 0,
    NetAmount: 118,
    items: [{
      hsn: "1234",
      qty: 10,
      freeQty: 2,
      taxable: 100,
      gst: 18,
      cgst: 9,
      sgst: 9,
      igst: 0,
      productName: "Item",
      unit: "UNT",
      rate: 10,
      amount: 118,
    }],
  };
  const firm = { gstNo: "27ABCDE1234F1Z5", firmName: "Seller", address1: "Address", city: "Pune", pinCode: "411001" };
  const party = { gstNo: "29ABCDE1234F1Z6", accountName: "Buyer", address: "Address", town: "Bangalore", pinCode: "560001" };
  const payload = buildEInvoiceJson(bill, firm, party);
  assert.equal(payload.Version, "1.1");
  assert.equal(payload.ItemList[0].FreeQty, 2);
  assert.equal(payload.DocDtls.No, "S101");
});

test("E-Invoice JSON uses the supplied desktop tag structure for a zero-free-qty invoice", () => {
  const bill = {
    BillSeries: "MLI",
    BillNo: 1,
    BillDate: "01/04/2026",
    TaxableValue: 11671.37,
    CGSTAmount: 1050.43,
    SGSTAmount: 1050.43,
    IGSTAmount: 0,
    GrossAmount: 11841.37,
    AddLessAmount: 0,
    NetAmount: 13602,
    items: [
      { hsn: "85169000", qty: 20, taxable: 6802.4, gst: 18, cgst: 612.22, sgst: 612.22, igst: 0, productName: "MOSQUITO RACKET", unit: "UNT", rate: 340.12, amount: 8026.84 },
      { hsn: "85131010", qty: 2, taxable: 823.32, gst: 18, cgst: 74.10, sgst: 74.10, igst: 0, productName: "GARUD RECHARGE 5W", unit: "UNT", rate: 411.66, amount: 971.52 },
      { hsn: "85131010", qty: 15, taxable: 681.45, gst: 18, cgst: 61.33, sgst: 61.33, igst: 0, productName: "RAY BLACK 0.75W", unit: "UNT", rate: 45.43, amount: 804.11 },
      { hsn: "85131010", qty: 15, taxable: 3364.20, gst: 18, cgst: 302.78, sgst: 302.78, igst: 0, productName: "THUNDER BOLT RECHARGE 6W", unit: "UNT", rate: 224.28, amount: 3969.76 },
    ],
  };
  const firm = {
    gstNo: "27AVCPP9685M1ZL",
    firmName: "RATNAHIRA ENTERPRISES",
    address1: "SHRAVANI BULD SR 135 GLOBAL EMPIRE",
    city: "PUNE",
    pinCode: "411023",
    phoneNo: "9823264968",
  };
  const party = {
    gstNo: "27BCLPB4615G1ZT",
    accountName: "PRABHU TELECOM AGENCY (Kopargaon)",
    address: "5118 Khadki Dwarkamai Nagar",
    town: "KOPARGAON",
    pinCode: "423601",
    phoneNo: "8698078484",
    emailId: "prabhubairagi2463@gmail.com",
  };
  const payload = buildEInvoiceJson(bill, firm, party);
  assert.deepEqual(Object.keys(payload), ["Version", "TranDtls", "DocDtls", "SellerDtls", "BuyerDtls", "ValDtls", "ItemList"]);
  assert.deepEqual(payload.TranDtls, { TaxSch: "GST", SupTyp: "B2B", IgstOnIntra: "N", RegRev: null, EcmGstin: null });
  assert.equal(payload.DocDtls.No, "MLI1");
  assert.equal(payload.SellerDtls.Gstin, "27AVCPP9685M1ZL");
  assert.equal(payload.BuyerDtls.Gstin, "27BCLPB4615G1ZT");
  assert.equal(payload.ValDtls.AssVal, 11671.37);
  assert.equal(payload.ValDtls.CgstVal, 1050.43);
  assert.equal(payload.ValDtls.SgstVal, 1050.43);
  assert.equal(payload.ValDtls.TotInvVal, 13602);
  assert.equal("FreeQty" in payload.ItemList[0], false);
});
