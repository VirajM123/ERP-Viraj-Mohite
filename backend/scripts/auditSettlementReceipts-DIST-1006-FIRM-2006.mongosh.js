// Read-only mongosh audit for the initial target tenant.
// Administrator executes only with explicit production authorization.
// It does not read or modify other tenants and does not apply repairs.

const distributorId = "DIST-1006";
const firmId = "FIRM-2006";
const scope = { distributorId, firmId };

const receipts = db.T_Receipt.find({
  ...scope,
  receiptSource: "SETTLE_LOAD",
}).toArray();

printjson({
  tenant: scope,
  readOnly: true,
  scannedAt: new Date(),
  totalSettleLoadReceipts: receipts.length,
  records: receipts.map(receipt => {
    const id = String(receipt._id);
    const bills = (receipt.receiptBills || []).filter(bill => !bill.openingTransactionId);
    const settlementCandidates = db.T_SettleLoad.find({
      ...scope,
      isActive: { $ne: false },
      loadSeries: receipt.loadSeries,
      loadNo: receipt.loadNo,
      bills: {
        $elemMatch: {
          $or: bills.map(bill => ({
            billSeries: bill.trnSeries,
            billNo: bill.trnNo,
          })),
        },
      },
    }).toArray();
    const matchingSettlement = settlementCandidates.length === 1 ? settlementCandidates[0] : null;
    const instrument = db.T_ChequeInstrument.findOne({ ...scope, sourceReceiptId: receipt._id });
    const postedJournals = db.Acc_Journal.find({
      ...scope,
      sourceType: "RECEIPT",
      sourceId: id,
      status: "POSTED",
    }).toArray();
    const drawerBankId = String(receipt.drawerBankId || "");
    const validDrawerBank = !drawerBankId || !!db.Mas_CustomerBank.findOne({
      ...scope,
      $or: [
        { _id: drawerBankId },
        { bankCode: receipt.drawerBank },
        { bankName: receipt.drawerBankName || receipt.drawerBank },
      ],
    });
    const mode = String(receipt.receiptMode || receipt.paymentMode || "").toUpperCase();
    const bank = String(receipt.bankCash || "").toUpperCase();
    const uPIReference = String(receipt.chequeNo || receipt.transactionNo || "");
    const incorrectUpiClassification = (
      mode === "UPI" || bank.includes("UPI")
    ) && String(receipt.receiptMode || "").toUpperCase() !== "UPI";
    const activePdc = db.T_PDCDocket.findOne({
      ...scope,
      status: { $ne: "REVERSED" },
      documentStatus: { $ne: "CANCELLED" },
      $or: [
        { cheques: { $elemMatch: { receiptId: id } } },
        { bills: { $elemMatch: { receiptId: id } } },
      ],
    });
    const allocationMismatch = bills.map(bill => {
      const salesInvoiceId = String(bill.salesInvoiceId || "");
      const invoice = salesInvoiceId
        ? db.T_Sal_Header.findOne({ ...scope, _id: salesInvoiceId })
        : db.T_Sal_Header.findOne({ ...scope, BillSeries: bill.trnSeries, BillNo: bill.trnNo });
      const persistedAllocated = Number(invoice?.receiptAllocated || 0);
      const ownAllocation = Number(bill.nowAdjust || 0) + Number(bill.discAmt || 0);
      const otherAllocations = db.T_Receipt.find({
        ...scope,
        _id: { $ne: receipt._id },
        status: { $ne: "REVERSED" },
        receiptBills: {
          $elemMatch: {
            $or: [
              { trnSeries: bill.trnSeries, trnNo: bill.trnNo },
              ...(salesInvoiceId ? [{ salesInvoiceId }] : []),
            ],
          },
        },
      }).toArray();
      const otherAllocation = otherAllocations.reduce((sum, other) =>
        sum + (other.receiptBills || []).reduce((lineSum, item) =>
          lineSum + (
            String(item.trnSeries) === String(bill.trnSeries) &&
            String(item.trnNo) === String(bill.trnNo)
              ? Number(item.nowAdjust || 0) + Number(item.discAmt || 0)
              : 0
          ), 0), 0);
      return persistedAllocated !== ownAllocation + otherAllocation ? {
        billSeries: bill.trnSeries,
        billNo: bill.trnNo,
        persistedAllocated,
        ownAllocation,
        otherAllocation,
      } : null;
    }).filter(Boolean);
    const paymentMismatches = matchingSettlement
      ? (matchingSettlement.bills || []).filter(settlementBill =>
          bills.some(bill =>
            String(settlementBill.billSeries) === String(bill.trnSeries) &&
            String(settlementBill.billNo) === String(bill.trnNo)))
        .flatMap(settlementBill => [
          ["bankCash", receipt.bankCash, settlementBill.bankCash],
          ["receiptMode", receipt.receiptMode, settlementBill.receiptMode],
          ["chequeNo", receipt.chequeNo, settlementBill.chequeNo],
          ["drawerBankId", receipt.drawerBankId, settlementBill.drawerBankId],
          ["upiId", receipt.upiId, settlementBill.upiId],
          ["transactionNo", receipt.transactionNo, settlementBill.transactionNo],
        ].filter(([, receiptValue, settlementValue]) =>
          String(receiptValue || "") !== String(settlementValue || "") &&
          !(String(receiptValue || "") === "" && String(settlementValue || "") === "") ))
        .map(([field, receiptValue, settlementValue]) => ({ field, receiptValue, settlementValue }))
      : [];
    const journalMismatch = postedJournals.length !== 1 ||
      postedJournals.some(journal =>
        journal.lines.reduce((sum, line) => sum + Number(line.debit || 0) - Number(line.credit || 0), 0) !== 0);
    const missingSettlement = settlementCandidates.length === 0;
    const duplicateSettlement = settlementCandidates.length > 1;
    const salesman = receipt.salesmanName || receipt.salesman || receipt.salesmanCode || "";
    const salesmanValid = !!salesman;
    const invalidChequePdcEligibility = !!instrument &&
      (mode === "UPI" || bank.includes("UPI") || !!receipt.upiId) &&
      instrument.status !== "CANCELLED";
    return {
      receiptId: id,
      receiptSeries: receipt.receiptSeries || receipt.billSeries,
      receiptNumber: receipt.rno,
      party: receipt.partyName || receipt.partyId,
      loadReference: `${receipt.loadSeries || ""}/${receipt.loadNo || ""}`,
      salesInvoices: bills.map(bill => ({ billSeries: bill.trnSeries, billNo: bill.trnNo })),
      salesman: {
        id: receipt.salesmanId || "",
        code: receipt.salesmanCode || "",
        name: receipt.salesmanName || receipt.salesman || "",
      },
      payment: {
        bankCash: receipt.bankCash,
        receiptMode: receipt.receiptMode,
        chequeNo: receipt.chequeNo,
        drawerBankId: receipt.drawerBankId,
        upiId: receipt.upiId,
        transactionNo: receipt.transactionNo,
      },
      settlementId: matchingSettlement ? String(matchingSettlement._id) : null,
      settlementFound: !!matchingSettlement,
      missingSettlement,
      duplicateReceiptLinkage: duplicateSettlement,
      paymentMismatches,
      incorrectUpiClassification,
      upiReference: uPIReference,
      invalidDrawerBankReference: !validDrawerBank,
      invalidChequePdcEligibility,
      activePdcStatus: activePdc ? (activePdc.documentStatus || activePdc.status) : "NO_ACTIVE_PDC",
      chequeInstrumentStatus: instrument ? instrument.status : "NO_INSTRUMENT",
      postedJournalCount: postedJournals.length,
      journalMismatch,
      allocationMismatch,
      missingSalesman: !salesmanValid,
      automatedRepairSafe: false,
    };
  }),
});
