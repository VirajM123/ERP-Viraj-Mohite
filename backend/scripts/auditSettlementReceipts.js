import { MongoClient, ObjectId } from "mongodb";
import { pathToFileURL } from "node:url";

const text = value => String(value ?? "").trim();
const key = value => text(value).toLowerCase();
const invoiceReference = bill => `${key(bill?.billSeries ?? bill?.BillSeries ?? bill?.trnSeries)}|${key(bill?.billNo ?? bill?.BillNo ?? bill?.trnNo)}`;
const loadReference = (series, number) => `${key(series)}|${key(number)}`;

const receiptSalesman = receipt => ({
  code: text(receipt.salesmanId || receipt.salesmanCode),
  name: text(receipt.salesmanName || receipt.salesman),
});

const settlementSalesman = bill => ({
  code: text(bill.salesmanCode),
  name: text(bill.salesmanName || bill.salesman),
});

const sameSalesman = (left, right) => {
  if (!left.code && !left.name && !right.code && !right.name) return true;
  if (left.code && right.code) return key(left.code) === key(right.code);
  if (left.name && right.name) return key(left.name) === key(right.name);
  return false;
};

export function analyzeSettlementReceipt(receipt, { settlements, salesmen, sourceInvoices }) {
  const receiptBills = (receipt.receiptBills || []).filter(bill => !bill.openingTransactionId);
  const refs = new Set(receiptBills.map(invoiceReference).filter(reference => !reference.startsWith("|")));
  const billMatches = settlement => (settlement.bills || []).filter(bill => refs.has(invoiceReference(bill)));
  const linkedSettlements = settlements
    .map(settlement => ({ settlement, bills: billMatches(settlement) }))
    .filter(({ bills }) => bills.length);
  const exactLoad = loadReference(receipt.loadSeries, receipt.loadNo);
  const exactMatches = linkedSettlements.filter(({ settlement }) =>
    loadReference(settlement.loadSeries, settlement.loadNo) === exactLoad);
  const candidates = exactMatches.length ? exactMatches : linkedSettlements;
  const hasReceiptLoad = Boolean(text(receipt.loadSeries) && text(receipt.loadNo));
  let linkage;
  if (!hasReceiptLoad) linkage = "MISSING_RECEIPT_LOAD_REFERENCE";
  else if (exactMatches.length === 1) linkage = "MATCHED";
  else if (exactMatches.length > 1 || linkedSettlements.length > 1) linkage = "AMBIGUOUS";
  else if (linkedSettlements.length === 1) linkage = "LOAD_REFERENCE_MISMATCH";
  else linkage = "MISSING_SETTLEMENT_OR_BILL_MATCH";

  const salesman = receiptSalesman(receipt);
  const salesmanByCode = salesmen.filter(master => salesman.code && key(master.salesmanCode) === key(salesman.code));
  const salesmanByName = salesmen.filter(master => salesman.name && key(master.salesmanName) === key(salesman.name));
  const masterMatches = salesman.code ? salesmanByCode : salesmanByName;
  const salesmanStatus = !salesman.code && !salesman.name
    ? "MISSING"
    : masterMatches.length === 1
      ? "VALID"
      : masterMatches.length > 1
        ? "AMBIGUOUS_REFERENCE"
        : "INVALID_REFERENCE";

  const salesmanMismatches = candidates.flatMap(({ settlement, bills }) => bills
    .filter(bill => !sameSalesman(salesman, settlementSalesman(bill)))
    .map(bill => ({
      settlementId: String(settlement._id),
      billSeries: text(bill.billSeries),
      billNo: text(bill.billNo),
      receiptSalesman: salesman,
      settlementSalesman: settlementSalesman(bill),
    })));

  const invoiceCodes = sourceInvoices.map(invoice => text(invoice?.SalesmanCode || invoice?.salesmanCode));
  const uniqueCodes = new Set(invoiceCodes.filter(Boolean).map(key));
  const sourceComplete = receiptBills.length > 0 &&
    sourceInvoices.length === receiptBills.length &&
    invoiceCodes.every(Boolean) &&
    uniqueCodes.size === 1;
  const sourceCode = sourceComplete ? invoiceCodes[0] : "";
  const sourceMasters = sourceCode
    ? salesmen.filter(master => key(master.salesmanCode) === key(sourceCode))
    : [];
  const proposedSalesman = sourceMasters.length === 1
    ? {
      salesmanCode: text(sourceMasters[0].salesmanCode),
      salesmanName: text(sourceMasters[0].salesmanName),
      source: "T_Sal_Header.SalesmanCode -> Mas_Salesman.salesmanName",
      sourceInvoiceIds: sourceInvoices.map(invoice => String(invoice._id)),
    }
    : null;

  const incorrectLinkage = linkage !== "MATCHED";
  const missingSalesman = salesmanStatus === "MISSING";
  const invalidSalesman = salesmanStatus === "INVALID_REFERENCE" || salesmanStatus === "AMBIGUOUS_REFERENCE";
  if (!incorrectLinkage && !missingSalesman && !invalidSalesman && !salesmanMismatches.length) return null;

  return {
    receiptId: String(receipt._id),
    receiptSeries: text(receipt.receiptSeries || receipt.billSeries),
    receiptNumber: receipt.rno ?? null,
    loadSeries: text(receipt.loadSeries),
    loadNo: text(receipt.loadNo),
    receiptSalesman: salesman,
    salesmanStatus,
    missingSalesman,
    invalidSalesman,
    incorrectLinkage,
    linkage,
    matchingSettlementIds: candidates.map(({ settlement }) => String(settlement._id)),
    salesmanMismatches,
    proposedSalesman: missingSalesman || invalidSalesman ? proposedSalesman : null,
  };
}

async function findSourceInvoice(sales, scope, bill) {
  if (bill.salesInvoiceId && ObjectId.isValid(String(bill.salesInvoiceId))) {
    return sales.findOne({
      ...scope,
      _id: new ObjectId(String(bill.salesInvoiceId)),
    }, {
      projection: { SalesmanCode: 1, salesmanCode: 1 },
    });
  }

  const series = text(bill.trnSeries);
  const number = text(bill.trnNo);
  if (!series || !number) return null;
  const billNumbers = [number];
  const numericNumber = Number(number);
  if (Number.isFinite(numericNumber)) billNumbers.push(numericNumber);
  const clauses = [
    { BillSeries: series, BillNo: { $in: billNumbers } },
    { billSeries: series, billNo: number },
  ];
  const matches = await sales.find({ ...scope, $or: clauses }, {
    projection: { SalesmanCode: 1, salesmanCode: 1 },
  }).limit(2).toArray();
  return matches.length === 1 ? matches[0] : null;
}

export async function auditSettlementReceiptTenant(db, { distributorId, firmId }) {
  const scope = {
    distributorId: text(distributorId),
    firmId: text(firmId),
  };
  if (!scope.distributorId || !scope.firmId) {
    throw new Error("Both distributorId and firmId are required for a tenant-scoped audit.");
  }

  const [receipts, settlements, salesmen, chequeInstruments, pdcs, bounces, journals] = await Promise.all([
    db.collection("T_Receipt").find({
      ...scope,
      receiptSource: "SETTLE_LOAD",
    }, {
      projection: {
        receiptSeries: 1, billSeries: 1, rno: 1, receiptSource: 1, loadSeries: 1, loadNo: 1,
        salesman: 1, salesmanId: 1, salesmanCode: 1, salesmanName: 1, receiptBills: 1,
        bankCash: 1, receiptMode: 1, paymentMode: 1, chequeNo: 1, chequeDate: 1,
        drawerBankId: 1, drawerBank: 1, drawerBankName: 1, upiId: 1, transactionNo: 1,
        receiptAmount: 1, partyId: 1, partyName: 1, status: 1,
      },
    }).toArray(),
    db.collection("T_SettleLoad").find({
      ...scope,
      isActive: { $ne: false },
    }, {
      projection: { loadSeries: 1, loadNo: 1, bills: 1 },
    }).toArray(),
    db.collection("Mas_Salesman").find(scope, {
      projection: { salesmanCode: 1, salesmanName: 1 },
    }).toArray(),
    db.collection("T_ChequeInstrument").find(scope, {
      projection: { sourceReceiptId: 1, status: 1, houseBankAccountId: 1, currentDocketId: 1, currentReconciliationId: 1 },
    }).toArray(),
    db.collection("T_PDCDocket").find(scope, {
      projection: { status: 1, documentStatus: 1, bills: 1, cheques: 1 },
    }).toArray(),
    db.collection("T_ChequeBounce").find(scope, {
      projection: { receiptId: 1, chequeNo: 1, status: 1 },
    }).toArray(),
    db.collection("Acc_Journal").find({ ...scope, sourceType: "RECEIPT" }, {
      projection: { sourceId: 1, status: 1, postingVersion: 1, lines: 1 },
    }).toArray(),
  ]);
  const sales = db.collection("T_Sal_Header");
  const issues = [];

  for (const receipt of receipts) {
    const receiptBills = (receipt.receiptBills || []).filter(bill => !bill.openingTransactionId);
    const sourceInvoices = [];
    for (const bill of receiptBills) {
      const invoice = await findSourceInvoice(sales, scope, bill);
      if (invoice) sourceInvoices.push(invoice);
    }
    const issue = analyzeSettlementReceipt(receipt, { settlements, salesmen, sourceInvoices });
    const receiptRef = new Set(receiptBills.map(invoiceReference).filter(reference => !reference.startsWith("|")));
    const candidates = settlements
      .filter(settlement => (settlement.bills || []).some(bill => receiptRef.has(invoiceReference(bill))))
      .filter(settlement => !text(receipt.loadSeries) || !text(receipt.loadNo) ||
        loadReference(settlement.loadSeries, settlement.loadNo) === loadReference(receipt.loadSeries, receipt.loadNo));

    const paymentMismatchFields = [];
    for (const settlement of candidates) {
      for (const bill of (settlement.bills || [])) {
        if (!receiptRef.has(invoiceReference(bill))) continue;
        for (const field of ["bankCash", "receiptMode", "chequeNo", "drawerBankId", "upiId", "transactionNo"]) {
          const receiptValue = text(receipt[field]);
          const billValue = text(field === "chequeNo" ? bill.chequeNo : bill[field]);
          if (receiptValue !== billValue) paymentMismatchFields.push({
            field,
            receiptValue,
            settlementValue: billValue,
            settlementId: String(settlement._id),
          });
        }
      }
    }

    const mode = text(receipt.receiptMode || receipt.paymentMode).toUpperCase();
    const bank = text(receipt.bankCash).toUpperCase();
    const numericUpiReference = /^\d+$/.test(text(receipt.chequeNo));
    const incorrectUpiClassification = /UPI/.test(mode) || /UPI/.test(bank)
      ? numericUpiReference && text(receipt.receiptMode).toUpperCase() !== "UPI"
      : false;

    const instrument = chequeInstruments.find(row => text(row.sourceReceiptId) === text(receipt._id));
    const activePdc = pdcs.find(row =>
      text(row.status).toUpperCase() !== "REVERSED" &&
      text(row.documentStatus).toUpperCase() !== "CANCELLED" &&
      ((row.cheques || []).some(bill => text(bill.receiptId) === text(receipt._id)) ||
       (row.bills || []).some(bill => text(bill.receiptId) === text(receipt._id))));
    const invalidChequePdcEligibility = instrument
      ? /UPI/.test(mode) || /UPI/.test(bank)
        ? instrument.status !== "CANCELLED"
        : false
      : Boolean(activePdc && (/UPI/.test(mode) || /UPI/.test(bank)));

    const allocationMismatch = [];
    for (const bill of receiptBills) {
      const source = sourceInvoices.find(invoice =>
        invoice && text(invoice.BillSeries || invoice.billSeries) === text(bill.trnSeries) &&
        text(invoice.BillNo || invoice.billNo) === text(bill.trnNo));
      if (!source) continue;
      const persistedAllocated = Number(source.receiptAllocated || 0);
      const allocatedByReceipt = Number(bill.nowAdjust || 0) + Number(bill.discAmt || 0);
      const allOtherReceipts = await db.collection("T_Receipt").find({
        ...scope,
        _id: { $ne: receipt._id },
        status: { $ne: "REVERSED" },
        receiptBills: { $elemMatch: {
          $or: [
            { trnSeries: bill.trnSeries, trnNo: bill.trnNo },
            { salesInvoiceId: text(source._id) },
          ],
        } },
      }, { projection: { receiptBills: 1 } }).toArray();
      const otherAllocation = allOtherReceipts.reduce((sum, row) =>
        sum + (row.receiptBills || []).filter(item =>
          text(item.trnSeries) === text(bill.trnSeries) && text(item.trnNo) === text(bill.trnNo))
          .reduce((lineSum, item) => lineSum + Number(item.nowAdjust || 0) + Number(item.discAmt || 0), 0), 0);
      if (persistedAllocated !== otherAllocation + allocatedByReceipt) {
        allocationMismatch.push({
          billSeries: text(bill.trnSeries),
          billNo: text(bill.trnNo),
          persistedAllocated,
          receiptAllocation: allocatedByReceipt,
          otherReceiptAllocation: otherAllocation,
        });
      }
    }

    const receiptJournals = journals.filter(row => text(row.sourceId) === text(receipt._id));
    const postedJournals = receiptJournals.filter(row => row.status === "POSTED");
    const journalMismatch = postedJournals.length > 1 ||
      (postedJournals.length === 1 &&
        postedJournals[0].lines.reduce((sum, line) => sum + Number(line.debit || 0) - Number(line.credit || 0), 0) !== 0);

    const enriched = issue ? { ...issue } : {
      receiptId: text(receipt._id),
      receiptSeries: text(receipt.receiptSeries || receipt.billSeries),
      receiptNumber: receipt.rno ?? null,
      loadSeries: text(receipt.loadSeries),
      loadNo: text(receipt.loadNo),
      linkage: "MATCHED",
      missingSalesman: false,
      invalidSalesman: false,
      incorrectLinkage: false,
    };
    if (paymentMismatchFields.length || incorrectUpiClassification || invalidChequePdcEligibility ||
        allocationMismatch.length || journalMismatch) {
      enriched.paymentMismatchFields = paymentMismatchFields;
      enriched.incorrectUpiClassification = incorrectUpiClassification;
      enriched.invalidChequePdcEligibility = invalidChequePdcEligibility;
      enriched.chequeInstrumentStatus = instrument ? instrument.status : "NO_INSTRUMENT";
      enriched.activePdcStatus = activePdc ? (activePdc.documentStatus || activePdc.status) : "NO_ACTIVE_PDC";
      enriched.allocationMismatch = allocationMismatch;
      enriched.journalMismatch = journalMismatch;
      enriched.postedJournalCount = postedJournals.length;
      enriched.automatedRepairSafe = false;
      issues.push(enriched);
    } else if (issue) {
      issue.automatedRepairSafe = false;
      issues.push(issue);
    }
  }

  return {
    tenant: scope,
    readOnly: true,
    totalSettleLoadReceipts: receipts.length,
    issueCount: issues.length,
    counts: {
      missingSalesman: issues.filter(issue => issue.missingSalesman).length,
      invalidSalesmanReferences: issues.filter(issue => issue.invalidSalesman).length,
      incorrectSettlementLinkage: issues.filter(issue => issue.incorrectLinkage).length,
      salesmanMismatches: issues.filter(issue => issue.salesmanMismatches.length).length,
      unambiguousSalesmanProposals: issues.filter(issue => issue.proposedSalesman).length,
      paymentMismatchFields: issues.reduce((sum, issue) => sum + (issue.paymentMismatchFields?.length || 0), 0),
      incorrectUpiClassification: issues.filter(issue => issue.incorrectUpiClassification).length,
      invalidChequePdcEligibility: issues.filter(issue => issue.invalidChequePdcEligibility).length,
      allocationMismatch: issues.filter(issue => issue.allocationMismatch?.length).length,
      journalMismatch: issues.filter(issue => issue.journalMismatch).length,
    },
    issues,
  };
}

async function main() {
  const uri = text(process.env.MONGODB_URI);
  const distributorId = text(process.env.AUDIT_DISTRIBUTOR_ID);
  const firmId = text(process.env.AUDIT_FIRM_ID);
  if (!uri || !distributorId || !firmId) {
    throw new Error("Set MONGODB_URI, AUDIT_DISTRIBUTOR_ID, and AUDIT_FIRM_ID before running this read-only audit.");
  }

  const client = new MongoClient(uri, { readConcern: { level: "majority" } });
  try {
    await client.connect();
    const report = await auditSettlementReceiptTenant(client.db(), { distributorId, firmId });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(`Settlement receipt audit failed: ${error.message}`);
    process.exitCode = 1;
  });
}
