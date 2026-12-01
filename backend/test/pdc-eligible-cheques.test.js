import test from "node:test";
import assert from "node:assert/strict";
import { buildEligiblePdcChequeRows, normalizePdcChequeDate, receiptUsedInDockets } from "../pdcEligibleCheques.js";

test("PDC cheque dates normalize legacy day-first values", () => {
  assert.equal(normalizePdcChequeDate("2026-11-04T10:00:00.000Z"), "2026-11-04");
  assert.equal(normalizePdcChequeDate("4/11/2026"), "2026-11-04");
  assert.equal(normalizePdcChequeDate("04-11-2026"), "2026-11-04");
  assert.equal(normalizePdcChequeDate("not-a-date"), "");
});

test("PDC returns only the requested bank, date range and clearing type", () => {
  const receipts = [
    {
      _id: "same", rno: 11, billSeries: "REC", partyId: "P-1", partyName: "Same Bank Party",
      bankCash: "  HDFC Main ", chequeNo: "1001", chequeDate: "2026-11-04", drawerBankName: "HDFC MAIN", receiptAmount: 1250,
    },
    {
      _id: "local", rno: 12, billSeries: "REC", partyId: "P-2", partyName: "Local Bank Party",
      bankCash: "HDFC Main", chequeNo: "1002", chequeDate: "05/11/2026", drawerBankName: "ICICI", receiptAmount: 2500,
    },
    {
      _id: "other-bank", rno: 13, billSeries: "REC", partyId: "P-3", partyName: "Other Bank Party",
      bankCash: "ICICI", chequeNo: "1003", chequeDate: "2026-11-05", drawerBankName: "ICICI", receiptAmount: 3000,
    },
    {
      _id: "other-date", rno: 14, billSeries: "REC", partyId: "P-4", partyName: "Old Party",
      bankCash: "HDFC Main", chequeNo: "1004", chequeDate: "2026-10-31", drawerBankName: "HDFC Main", receiptAmount: 4000,
    },
    {
      _id: "timestamp", rno: 15, billSeries: "REC", partyId: "P-5", partyName: "Timestamp Party",
      bankCash: "HDFC Main", chequeNo: "1005", chequeDate: "2026-11-05T18:30:00.000Z", drawerBankName: "HDFC Main", receiptAmount: 5000,
    },
  ];
  const criteria = {
    houseBank: "hdfc main", fromDate: "2026-11-04", toDate: "2026-11-05", clearingDate: "2026-11-06",
  };

  const sameBank = buildEligiblePdcChequeRows(receipts, { ...criteria, clearingType: "SAME BANK" });
  const localBank = buildEligiblePdcChequeRows(receipts, { ...criteria, clearingType: "LOCAL BANK" });
  const outsideBank = buildEligiblePdcChequeRows(receipts, { ...criteria, clearingType: "OUTSIDE BANK" });

  // These two legacy-compatible formats must remain eligible after the
  // request date range has been normalized, rather than being discarded by a
  // raw MongoDB string comparison.
  assert.deepEqual(sameBank.map((row) => row.id), ["same", "timestamp"]);
  assert.deepEqual(localBank.map((row) => row.id), ["local"]);
  assert.deepEqual(outsideBank.map((row) => row.id), ["same", "local", "timestamp"]);
  assert.deepEqual(sameBank[0], {
    id: "same", receiptId: "same", srNo: 1, chequeNo: "1001", chequeDate: "2026-11-04", amount: 1250,
    clearingDate: "2026-11-06", receiptSeries: "REC", receiptNo: 11,
    receiptTrnBank: "HDFC MAIN", branch: "", partyCode: "P-1", partyName: "Same Bank Party",
  });
});

test("active dockets reserve receipt cheques, including legacy rows, without confusing repeated cheque numbers", () => {
  const receipt = { _id: "receipt-1", rno: 25, chequeNo: " 00123 " };
  const otherReceipt = { _id: "receipt-2", rno: 26, chequeNo: "00123" };
  const linked = { _id: "docket-1", status: "ACTIVE", cheques: [{ receiptId: "receipt-1", receiptNo: 25, chequeNo: "00123" }] };
  const legacy = { _id: "docket-2", status: "ACTIVE", cheques: [{ receiptNo: 25, chequeNo: "00123" }] };
  assert.equal(receiptUsedInDockets(receipt, [linked]), true);
  assert.equal(receiptUsedInDockets(otherReceipt, [linked]), false);
  assert.equal(receiptUsedInDockets(receipt, [legacy]), true);
  assert.equal(receiptUsedInDockets(otherReceipt, [legacy]), false);
  assert.equal(receiptUsedInDockets(receipt, [{ ...legacy, status: "REVERSED" }]), false);
  assert.equal(receiptUsedInDockets(receipt, [linked], "docket-1"), false);
  assert.equal(receiptUsedInDockets(receipt, [linked, legacy], "docket-1"), true);
  assert.equal(receiptUsedInDockets(receipt, [{ _id: "unknown", cheques: [{ chequeNo: "00123" }] }]), false);
});
