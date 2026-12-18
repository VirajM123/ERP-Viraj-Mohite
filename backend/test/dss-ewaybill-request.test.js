import test from "node:test";
import assert from "node:assert/strict";
import { buildDssEWayBillRequest } from "../services/gst/dssEWayBillRequestAdapter.js";

test("DSS E-Way request adapter synchronizes desktop-compatible state and transaction aliases", () => {
  const request = buildDssEWayBillRequest({
    version: "1.0.1118",
    billLists: [{
      docNo: "S101",
      transType: 1,
      fromGstin: "27ABCDE1234F1Z5",
      fromStateCode: 27,
      actualFromStateCode: 27,
      toGstin: "29ABCDE1234F1Z6",
      toStateCode: 29,
      actualToStateCode: 29,
    }],
  }, "27ABCDE1234F1Z5");
  const bill = request.billLists[0];
  assert.equal(bill.userGstin, "27ABCDE1234F1Z5");
  assert.equal(bill.transactionType, 1);
  assert.equal(bill.actFromStateCode, 27);
  assert.equal(bill.actToStateCode, 29);
  assert.equal(bill.shipToStateCode, 29);
});

test("DSS E-Way request adapter rejects missing destination state instead of inventing one", () => {
  assert.throws(
    () => buildDssEWayBillRequest({
      billLists: [{ docNo: "S102", fromStateCode: 27, toGstin: "URP" }],
    }, "27ABCDE1234F1Z5"),
    /Invalid destination state/,
  );
});
