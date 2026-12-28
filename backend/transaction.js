import { receiptInvoiceReference } from "./receiptInvoiceReference.js";
import express from "express";
import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { lastIssuedNumber, nextDocumentNumber } from "./counters.js";
import { Journal, postBalancedJournal, reverseSourceJournal } from "./accounting.js";
import { writeAuditEvent } from "./audit.js";
import { openingOutstanding, openingBillRows, allocateOpening, releaseOpening, reverseOpeningAwareJournal } from './openingBalances.js';
import { buildPdcDocketUpdate } from "./pdcDocketUpdate.js";
import { buildEligiblePdcChequeRows, normalizePdcChequeDate, receiptUsedInDockets } from "./pdcEligibleCheques.js";
import { ChequeInstrument, ChequeLifecycleEvent, BankStatementImport, BankReconciliationMatch, BankStatementLine } from "./bankReconciliationModels.js";
import { appendChequeEvent, createHeldChequeInstrument, findChequeBankAccount, isNonChequePayment, receiptChequeLabel, receiptHasCheque, resolveChequeHouseBank } from "./chequeReceiptLifecycle.js";
import { reconcileCheque, unreconcileCheque } from "./bankReconciliationService.js";
import { toPaise } from "./bankReconciliationRules.js";
import { registerBankLedgerReconciliationRoutes } from "./bankLedgerReconciliation.js";
import { collectionEntry, ownPosting, refuseWhileReconciled, registerCollectionReconciliationRoutes } from "./collectionVouchers.js";
import { bouncedReceiptIds, releaseBouncedReceiptAllocations, restoreBouncedReceiptAllocations, bouncedReceiptDiscountTotal } from "./chequeBounceAllocation.js";
import { requireBankChargesAccount } from "./reconciliationAccounts.js";
import {
  receiptBillCheck, receiptBillFields, requireContraType, requireCurrentVersion, requireRequestKey, requireSameNumber, requireUnreconciled, requireVoucherId,
} from "./transactionGuards.js";
import { documentExistingCheque, verifyLegacyCheque } from "./legacyChequeVerification.js";
import { financialYearFor, businessDateIST, validateBusinessDate } from "./businessDate.js";
import { requireOpenVoucherPeriod, requireVoucherDate } from "./financialPeriods.js";
import { assignVoucherNumber, firmVoucherNumbers, firstFreeNumber, previewVoucherNumber } from "./voucherNumbering.js";
import { voucherRequest } from "./voucherRequest.js";
import { contains, countWhen, dateRange, every, pagedList, receiptIsCash, receiptTypeFilter, searchAcross } from "./transactionLists.js";
import { requirePostingAccount } from "./postingAccounts.js";
import { receiptVoucherSeries } from "./receiptIdentity.js";
import { postingLedgerCode } from "./ledgerIdentity.js";
import { normalizePaymentMode, isChequePaymentMode } from "./paymentModes.js";
import {
  normalizePaymentAdjustments, normalizePaymentSeries, paymentJournalLines, paymentSettlementAmount,
  resolvePaymentAccount, searchPaymentAccounts,
} from "./paymentAccounts.js";

export const paymentAmountFromBody = (body) => {
  const amount = Number(body.amount ?? body.drAmt ?? body.crAmt ?? body.summary?.totalDrAmt ?? 0);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw Object.assign(new Error("Payment amount must be greater than zero."), { statusCode: 400 });
  }
  const credit = Number(body.crAmt ?? amount);
  const debit = Number(body.drAmt ?? amount);
  if (!Number.isFinite(credit) || !Number.isFinite(debit) || Math.abs(credit - debit) > 0.01 || Math.abs(amount - debit) > 0.01) {
    throw Object.assign(new Error("Payment debit and credit amounts must be equal."), { statusCode: 400 });
  }
  return amount;
};

export const normalizePaymentAllocations = (body) => (Array.isArray(body.allocations) ? body.allocations : body.items || [])
  .map((item) => ({
    ...(item.openingTransactionId ? { openingTransactionId: String(item.openingTransactionId) } : {}),
    ...(item.purchaseId ? { purchaseId: String(item.purchaseId) } : {}),
    trn: String(item.trn || "PUR"),
    trnSeries: String(item.trnSeries || item.vouSer || "").trim(),
    voucherNo: String(item.voucherNo ?? item.vouNo ?? "").trim(),
    amount: Number(item.amount || 0),
    previouslyAdjusted: Number(item.previouslyAdjusted ?? item.adjustedAmt ?? 0),
    allocatedAmount: Number(item.allocatedAmount ?? item.newAdjusted ?? 0),
  }))
  .filter((item) => item.allocatedAmount > 0);

export const stableFingerprint = (value) => {
  const normalized = (input) => {
    if (Array.isArray(input)) return input.map(normalized);
    if (input && typeof input === "object") {
      return Object.keys(input).sort().reduce((result, key) => {
        if (input[key] !== undefined) result[key] = normalized(input[key]);
        return result;
      }, {});
    }
    return input;
  };
  return createHash("sha256").update(JSON.stringify(normalized(value))).digest("hex");
};

export const paymentPayloadFingerprint = (body, amount, allocations) =>
  stableFingerprint({
    amount,
    vDate: String(body.vDate || ""),
    partyCode: String(body.partyCode || body.partyId || ""),
    partyName: String(body.partyName || ""),
    bankCash: String(body.bankCash || ""),
    narration: String(body.narration || body.narr || ""),
    reference: String(body.reference || body.chqNo || ""),
    chequeNo: String(body.chequeNo || body.chqNo || ""),
    chequeDate: String(body.chequeDate || body.chqDate || ""),
    clearingDate: String(body.clearingDate || ""),
    partyBankName: String(body.partyBankName || ""),
    bankAccountNo: String(body.bankAccountNo || ""),
    // Added only when used, so requests saved before these fields still match.
    ...(body.vSeries ? { vSeries: String(body.vSeries) } : {}),
    ...(body.adjustments?.length ? { adjustments: body.adjustments } : {}),
    allocations: allocations.map((item) => ({
      ...(item.purchaseId ? { purchaseId: item.purchaseId } : {}),
      trn: item.trn,
      trnSeries: item.trnSeries,
      voucherNo: item.voucherNo,
      amount: item.amount,
      previouslyAdjusted: item.previouslyAdjusted,
      allocatedAmount: item.allocatedAmount,
      openingTransactionId: item.openingTransactionId || "",
    })),
  });

export const receiptPayloadFingerprint = (body, receiptAmount, receiptMode, bankCash, bills) =>
  stableFingerprint({
    receiptAmount,
    receiptDate: String(body.receiptDate || ""),
    partyId: String(body.partyId || body.partyName || ""),
    partyName: String(body.partyName || ""),
    bankCash,
    receiptMode,
    chequeNo: String(body.chequeNo || ""),
    chequeDate: String(body.chequeDate || ""),
    drawerBankName: String(body.drawerBankName || body.drawerBank || ""),
    micr: String(body.micr || ""),
    transactionNo: String(body.transactionNo || ""),
    upiId: String(body.upiId || ""),
    reference: String(body.reference || ""),
    narration: String(body.narration || ""),
    billSeries: String(body.billSeries || ""),
    billNo: String(body.billNo || ""),
    salesInvoiceId: String(body.salesInvoiceId || ""),
    allocations: bills.map((item) => ({
      openingTransactionId: item.openingTransactionId || "",
      trnSeries: item.trnSeries,
      trnNo: item.trnNo,
      trnDate: item.trnDate,
      nowAdjust: item.nowAdjust,
      discAmt: item.discAmt,
      remark: item.remark,
    })),
  });

// Not declared on the schema: Mongoose would then create it on whichever database
// the app starts against. connectDB creates it on a local database only; on any
// other database it is a separate, approved step.
export const RECEIPT_NUMBER_INDEX = { distributorId: 1, firmId: 1, financialYear: 1, billSeries: 1, rno: 1 };

// Same rule as RECEIPT_NUMBER_INDEX: replacing T_Payment's older
// { distributorId, firmId, vNo } index on a live database needs approval.
export const PAYMENT_NUMBER_INDEX = { distributorId: 1, firmId: 1, financialYear: 1, vSeries: 1, vNo: 1 };

export default function createTransactionRouter(securityRouter) {

const router = express.Router();

router.get('/receipt/opening-bills', securityRouter.authorizeRequest('TRANSACTIONS', 'RECEIPT', 'view'), async (req, res) => {
  res.json({ success: true, data: openingBillRows(await openingOutstanding(req, 'Dr')) });
});
const paise = (value) => Math.round((Number(value) || 0) * 100) / 100;
// Amounts settled on sales bills by active receipts whose cheque was not returned.
const settledSalesBills = async (req) => {
  const scope = { distributorId: req.auth.distributorId, firmId: req.auth.firmId };
  const saved = await Receipt.find({ ...scope, status: { $ne: 'REVERSED' }, 'receiptBills.0': { $exists: true } }).select('receiptBills').lean();
  const returned = new Set((await bouncedReceiptIds(scope, saved.map((receipt) => receipt._id))).map(String));
  const text = (value) => String(value ?? '').trim();
  const byId = new Map(), byNumber = new Map();
  for (const receipt of saved) {
    if (returned.has(String(receipt._id))) continue;
    for (const bill of receipt.receiptBills) {
      if (bill.openingTransactionId || bill.legacyUnmatched) continue;
      const amount = bill.legacyOverAllocation ? Number(bill.appliedAmount || 0) : Number(bill.nowAdjust || 0) + Number(bill.discAmt || 0);
      if (bill.salesInvoiceId) byId.set(String(bill.salesInvoiceId), (byId.get(String(bill.salesInvoiceId)) || 0) + amount);
      else {
        const number = `${text(bill.trnSeries)}|${text(bill.trnNo)}`;
        byNumber.set(number, [...(byNumber.get(number) || []), { date: text(bill.trnDate), amount }]);
      }
    }
  }
  return (sale) => {
    const date = text(sale.BillDate ?? sale.billDate);
    const unlinked = byNumber.get(`${text(sale.BillSeries ?? sale.billSeries)}|${text(sale.BillNo ?? sale.billNo)}`) || [];
    return paise((byId.get(String(sale._id)) || 0) + unlinked.filter((row) => !row.date || !date || row.date === date).reduce((sum, row) => sum + row.amount, 0));
  };
};
// Customer accounts for the Receipt form, also those without an open bill.
router.get('/receipt/parties', securityRouter.authorizeRequest('TRANSACTIONS', 'RECEIPT', 'view'), async (req, res) => {
  try {
    const data = await mongoose.connection.collection('Mas_Account').find(
      { distributorId: req.auth.distributorId, firmId: req.auth.firmId, isActive: { $ne: false }, accountGroup: /debtor/i, accountCode: { $nin: ['', null] } },
      { projection: { _id: 0, accountCode: 1, accountName: 1 } },
    ).sort({ accountName: 1 }).toArray();
    return res.json({ success: true, data });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'The customers could not be loaded.' });
  }
});
// Figures shown under the Receipt form for the chosen customer.
router.get('/receipt/party-summary', securityRouter.authorizeRequest('TRANSACTIONS', 'RECEIPT', 'view'), async (req, res) => {
  try {
    const partyCode = String(req.query.partyCode || '').trim(), partyName = String(req.query.partyName || '').trim();
    if (!partyCode && !partyName) return res.status(400).json({ success: false, message: 'Select a customer.' });
    const same = (value) => new RegExp(`^\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
    // Receipts saved before customer codes were kept are found by name.
    const customer = partyCode ? { $or: [{ partyId: same(partyCode) }, ...(partyName ? [{ partyId: { $in: [null, ''] }, partyName: same(partyName) }] : [])] } : { partyName: same(partyName) };
    const receipts = await Receipt.find({ ...customer, distributorId: req.auth.distributorId, firmId: req.auth.firmId, status: { $ne: 'REVERSED' } })
      .select('receiptAmount receiptDate receiptBills.trnNo').sort({ receiptDate: -1, createdAt: -1, _id: -1 }).lean();
    const [last] = receipts;
    return res.json({ success: true, data: { count: receipts.length, collected: paise(receipts.reduce((sum, row) => sum + Number(row.receiptAmount || 0), 0)), lastAmount: Number(last?.receiptAmount || 0), lastDate: last?.receiptDate || '', lastBillNo: last?.receiptBills?.[0]?.trnNo || '' } });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'The customer figures could not be loaded.' });
  }
});
router.get('/receipt/sales-bills', securityRouter.authorizeRequest('TRANSACTIONS', 'RECEIPT', 'view'), async (req, res) => {
  try {
    const filter = {
      distributorId: req.auth.distributorId, firmId: req.auth.firmId,
      isActive: { $ne: false }, IsBillCancelled: { $ne: true },
      ...(req.auth.role === 'SALESMAN' ? { SalesmanCode: req.auth.salesmanCode || '__UNASSIGNED__' } : {}),
    };
    const data = await mongoose.connection.collection('T_Sal_Header').find(filter, {
      projection: { receiptAllocated: 1, BillSeries: 1, billSeries: 1, BillNo: 1, billNo: 1, BillDate: 1, billDate: 1, NetAmount: 1, netAmount: 1, BillAmount: 1, billAmount: 1, PartyCode: 1, partyCode: 1, AccountCode: 1, PartyName: 1, partyName: 1, AccountName: 1, accountName: 1, SalesmanCode: 1, salesmanCode: 1, SalesmanName: 1, salesmanName: 1, AreaCode: 1, areaCode: 1, AreaName: 1, areaName: 1 },
    }).toArray();
    // What each bill has already received, by the same rule as /receipt/bill-balance.
    const settled = await settledSalesBills(req);
    res.json({ success: true, data: data.map(({ receiptAllocated, ...sale }) => ({ ...sale, settledAmount: Math.max(Number(receiptAllocated || 0), settled(sale)) })) });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Unable to load receipt invoices.' });
  }
});
router.get('/payment/opening-bills', securityRouter.authorizeRequest('TRANSACTIONS', 'PAYMENT', 'view'), async (req, res) => {
  res.json({ success: true, data: openingBillRows(await openingOutstanding(req, 'Cr')) });
});

const tenantFilter = (req, extra = {}) => ({
  ...extra,
  distributorId: req.auth.distributorId,
  firmId: req.auth.firmId,
});

// Lists show active vouchers; cancelled ones are listed only when asked for.
const listStatusFilter = (value) => {
  const status = String(value || "").trim().toUpperCase();
  return status === "ALL" ? {} : { status: status === "CANCELLED" ? "REVERSED" : { $ne: "REVERSED" } };
};


/* ==========================
   RECEIPT SCHEMA
========================== */


const receiptSchema = new mongoose.Schema(
    {
        receiptDate: String,
        rno: Number,
        manualNumber: Boolean,

        billSeries: String,
        billNo: String,
        billDate: String,
        bankCode: String,
        salesman: String,

        partyId: String,
        partyName: String,

        salesmanId: String,
        salesmanName: String,

        bankCash: String,
        bankCashName: String,
        bankCashGroup: String,
        receiptMode: String,
        paymentMode: String,
        upiId: String,
        transactionNo: String,
        receiptAmount: Number,
        receiptSource: { type: String, default: "DIRECT" },
        receiptSeries: String,
        financialYear: String,
        loadSeries: String,
        unadjustedAmount: { type: Number, default: 0 },

        chequeNo: String,
        chequeDate: String,
        pdcDocketId: { type: String, default: "" },

        drawerBankId: String,
        drawerBankName: String,

       micr: String,
narration: String,

loadNo: {
  type: String,
  default: ""
},

rloadNo: {
  type: String,
  default: ""
},

docketNo: {
  type: String,
  default: ""
},

addUser: {
  type: String,
  default: ""
},

editUser: {
  type: String,
  default: ""
},

receiptBills: [
  {
    salesInvoiceId: String,
    openingTransactionId: { type: String, default: '' },
    legacyUnmatched: { type: Boolean, default: false },
    trnSeries: {
      type: String,
      default: ""
    },

    trnNo: {
      type: String,
      required: true
    },

    trnDate: {
      type: String,
      default: ""
    },

    amount: {
      type: Number,
      default: 0
    },

    adjustAmt: {
      type: Number,
      default: 0
    },

    balanceAmt: {
      type: Number,
      default: 0
    },

    nowAdjust: {
      type: Number,
      default: 0
    },

    discountPercent: {
      type: Number,
      default: 0
    },

    discAmt: {
      type: Number,
      default: 0
    },

    appliedAmount: {
      type: Number,
      default: 0
    },

    legacyOverAllocation: {
      type: Boolean,
      default: false
    },

    remark: {
      type: String,
      default: ""
    }
  }
],
        companyId: String,
        firmId: String,
        distributorId: String,
        idempotencyKey: { type: String, default: "" },
        payloadFingerprint: { type: String, default: "" },
        status: { type: String, enum: ["POSTED", "REVERSED"], default: "POSTED" },
        reversedAt: { type: Date, default: null },
        reversedBy: { type: String, default: "" },
        reversalReason: { type: String, default: "" },
    },
    {
        timestamps: true,
        collection: "T_Receipt",
    }
);
receiptSchema.index({ distributorId: 1, firmId: 1, idempotencyKey: 1 }, {
  unique: true,
  partialFilterExpression: { idempotencyKey: { $type: "string", $gt: "" } },
});
receiptSchema.index({ distributorId: 1, firmId: 1, status: 1, receiptDate: -1, rno: -1 });
receiptSchema.index({ distributorId: 1, firmId: 1, partyId: 1, status: 1, receiptDate: -1 });
receiptSchema.index({ distributorId: 1, firmId: 1, chequeNo: 1, status: 1 });
// PDC looks up cheques by tenant and cheque-date range. Keeping the returned
// bank value in this index makes the new PDC lookup fast even for large firms.
receiptSchema.index({ distributorId: 1, firmId: 1, chequeDate: 1, bankCash: 1 });
receiptSchema.index({ distributorId: 1, firmId: 1, "receiptBills.trnSeries": 1, "receiptBills.trnNo": 1, status: 1 });

/* ==========================
   CHEQUE BOUNCE SCHEMA
========================== */

const chequeBounceSchema = new mongoose.Schema(
    
    {
        manualNumber: Boolean,
        distributorId: {
  type: String,
  default: "",
  trim: true,
},

firmId: {
  type: String,
  default: "",
  trim: true,
},
        chqBounceDate: String,
        trnSeries: {
            type: String,
            default: ""
        },

        trnNo: {
            type: Number,
            default: 0
        },

        chqBounceNo: String,

        partyId: String,
        partyName: String,

        chequeNo: String,
        chequeDate: String,
        chequeAmt: Number,

        chqBounceCharges: Number,
        totalAmt: Number,

        clearingDate: String,

        receiptNo: String,
        chequeInstrumentId: { type: mongoose.Schema.Types.ObjectId, default: null },

        bankId: String,
        bankName: String,
        bankReference: String,

        narration: String,

        companyId: String,
        companyName: String,

        reversedAt: { type: Date, default: null },
        reversedBy: { type: String, default: "" },
        reversalReason: { type: String, default: "" },

        status: {
            type: String,
            default: "ACTIVE"
        }
    },
    {
        timestamps: true,
        collection: "T_ChequeBounce"
    }
);

/* ==========================
   PDC DOQUET
========================== */

const pdcDocketSchema = new mongoose.Schema({
    manualNumber: Boolean,
    requestFingerprint: String,
    distributorId: {
        type: String,
        default: "",
        trim: true
    },

    firmId: {
        type: String,
        default: "",
        trim: true
    },
    depositDate: String,
    docSeries: String,
    docVNo: Number,

    houseBank: String,
    bankName: String,

    houseBankId: String,
    houseBankName: String,

    fromDate: String,
    toDate: String,

    clearingType: String,
    clearingDate: String,
    expectedClearingDate: String,
    documentStatus: { type: String, enum: ["DRAFT", "PRESENTED", "PARTIALLY_CLEARED", "CLOSED", "CANCELLED"], default: "DRAFT" },
    actualCompletionDate: { type: String, default: "" },
    presentedDate: { type: String, default: "" },

    narration: String,

    status: { type: String, enum: ["ACTIVE", "REVERSED"], default: "ACTIVE" },

    totalAmount: Number,
    totalCheques: Number,

    cheques: [
        {
            srNo: Number,
            receiptId: String,
            chequeInstrumentId: { type: mongoose.Schema.Types.ObjectId, default: null },
            chequeNo: String,
            chequeDate: String,
            amount: Number,
            clearingDate: String,
            status: String,
            actualClearanceDate: String,

            receiptSeries: String,
            receiptNo: Number,

            receiptTrnBank: String,
            branch: String,

            partyCode: String,
            partyName: String
        }
    ]
},



    {
        timestamps: true,
        collection: "T_PDCDocket"
    }



);
const PDCDocket =
    mongoose.models.T_PDCDocket ||
    mongoose.model(
        "T_PDCDocket",
        pdcDocketSchema
    );

chequeBounceSchema.index({ distributorId: 1, firmId: 1, trnSeries: 1, trnNo: 1 }, { unique: true });
pdcDocketSchema.index({ distributorId: 1, firmId: 1, docSeries: 1, docVNo: 1 }, { unique: true });
chequeBounceSchema.index({ distributorId: 1, firmId: 1, status: 1, chqBounceDate: -1, trnNo: -1 });
chequeBounceSchema.index({ distributorId: 1, firmId: 1, chequeNo: 1, status: 1 });
pdcDocketSchema.index({ distributorId: 1, firmId: 1, depositDate: -1, docVNo: -1 });
pdcDocketSchema.index({ distributorId: 1, firmId: 1, "cheques.chequeNo": 1 });

const ChequeBounce =
    mongoose.models.T_ChequeBounce ||
    mongoose.model(
        "T_ChequeBounce",
        chequeBounceSchema
    );

const Receipt =
    mongoose.models.T_Receipt ||
    mongoose.model("T_Receipt", receiptSchema);

const decimalText = (value) => String(value?.toString?.() ?? value ?? "").trim();
const reconciliationError = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });


const reversalError = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });

// A receipt allocation is denormalized onto the sales bill.  Never clamp that
// value or skip a missing bill while reversing: either action hides a damaged
// allocation and makes a later retry double-count the outstanding balance.
const releaseReceiptAllocationsForReversal = async (req, receipt, session) => {
  const items = Array.isArray(receipt?.receiptBills) ? receipt.receiptBills : [];
  if (items.some(item => item?.legacyUnmatched || item?.legacyOverAllocation)) {
    throw reversalError("This imported receipt has an unresolved allocation and must be reconciled before reversal.");
  }
  const sales = mongoose.connection.collection("T_Sal_Header");
  for (const item of items) {
    const cash = Number(item?.nowAdjust || 0);
    const discount = Number(item?.discAmt || 0);
    const allocation = cash + discount;
    if (!Number.isFinite(cash) || !Number.isFinite(discount) || cash < 0 || discount < 0) {
      throw reversalError("Receipt contains an invalid bill allocation.", 400);
    }
    if (!allocation) continue;
    const allocationPaise = toPaise(allocation);
    if (Math.abs(allocation * 100 - allocationPaise) > 1e-7) throw reversalError("Receipt contains an invalid bill allocation.", 400);
    if (!allocationPaise) continue;
    const amount = allocationPaise / 100;
    if (item.openingTransactionId) {
      await releaseOpening(item.openingTransactionId, amount, session, req.auth);
      continue;
    }
    const billFilter = tenantFilter(req, receiptInvoiceReference(item));
    const matches = await sales.find(billFilter, { session, projection: { _id: 1 } }).limit(2).toArray();
    if (matches.length !== 1) throw reversalError("The original sales bill is missing or ambiguous. Reconcile the receipt before reversal.");
    const released = await sales.updateOne(
      { ...billFilter, _id: matches[0]._id, receiptAllocated: { $gte: amount } },
      { $inc: { receiptAllocated: -amount } },
      { session },
    );
    if (released.modifiedCount !== 1) throw reversalError("The bill allocation changed or is insufficient. Reload and retry.");
  }
};

const cancelHeldChequeForReceiptReversal = async (req, receipt, session) => {
  const isCheque = receiptHasCheque(receipt);
  if (!isCheque && !String(receipt.chequeNo || "").trim()) return null;
  const instrument = await ChequeInstrument.findOne(tenantFilter(req, { sourceReceiptId: receipt._id })).session(session);
  if (!instrument && !isCheque) return null;
  if (!instrument) throw reversalError("This legacy cheque receipt has no lifecycle record and must be reconciled before reversal.");
  if (instrument.status !== "HELD") {
    throw reversalError("This cheque has progressed beyond receipt. Reverse its cheque/PDC workflow before reversing the receipt.");
  }
  if (receipt.pdcDocketId) throw reversalError("This cheque is linked to a PDC docket. Cancel the draft docket before reversing the receipt.");
  const changed = await ChequeInstrument.updateOne(
    tenantFilter(req, { _id: instrument._id, status: "HELD", currentDocketId: null, __v: instrument.__v }),
    { $set: { status: "CANCELLED" }, $inc: { __v: 1 } },
    { session },
  );
  if (changed.modifiedCount !== 1) throw reversalError("The cheque changed. Reload and retry.");
  await appendChequeEvent(req, {
    chequeInstrumentId: instrument._id, eventType: "RECEIPT_REVERSED", fromStatus: "HELD", toStatus: "CANCELLED",
    effectiveDate: String(receipt.receiptDate || ""), reason: "Receipt reversed",
  }, session);
  return instrument;
};

const recalculatePdcDocketStatus = async (req, docketId, session) => {
  if (!docketId || !mongoose.isValidObjectId(docketId)) return null;
  const docket = await PDCDocket.findOne(tenantFilter(req, { _id: docketId, status: { $ne: "REVERSED" } })).session(session);
  if (!docket || docket.documentStatus === "DRAFT" || docket.documentStatus === "CANCELLED") return docket;
  const instrumentIds = (docket.cheques || []).map(row => row.chequeInstrumentId).filter(Boolean);
  const instruments = instrumentIds.length
    ? await ChequeInstrument.find(tenantFilter(req, { _id: { $in: instrumentIds } })).session(session).lean()
    : [];
  const byId = new Map(instruments.map(item => [String(item._id), item]));
  const terminal = new Set(["CLEARED", "BOUNCED", "CANCELLED", "REPLACED"]);
  const allFinal = instruments.length > 0 && instruments.every(item => terminal.has(item.status));
  const hasFinalOutcome = instruments.some(item => ["CLEARED", "BOUNCED"].includes(item.status));
  docket.documentStatus = allFinal ? "CLOSED" : hasFinalOutcome ? "PARTIALLY_CLEARED" : "PRESENTED";
  docket.actualCompletionDate = allFinal
    ? instruments.map(item => item.actualClearanceDate || item.returnDate || "").filter(Boolean).sort().at(-1) || ""
    : "";
  docket.cheques = (docket.cheques || []).map(row => {
    const instrument = byId.get(String(row.chequeInstrumentId));
    return instrument ? {
      ...(row.toObject?.() || row),
      status: instrument.status,
      actualClearanceDate: instrument.actualClearanceDate || "",
    } : row;
  });
  await docket.save({ session });
  return docket;
};

const validateStatementLineInput = (input = {}) => {
  const houseBankAccountId = String(input.houseBankAccountId || input.bank || "").trim();
  const statementDate = validateBusinessDate(String(input.statementDate || ""));
  const reference = String(input.reference || "").trim();
  const direction = String(input.direction || "").trim().toUpperCase();
  const narration = String(input.narration || "").trim();
  const amountPaise = toPaise(input.amount);
  if (!houseBankAccountId) throw reconciliationError("Select a house bank.", 400);
  if (!reference || reference.length > 200) throw reconciliationError("A bank statement reference is required.", 400);
  if (!['CREDIT', 'DEBIT'].includes(direction)) throw reconciliationError("Statement direction must be CREDIT or DEBIT.", 400);
  if (narration.length > 2000) throw reconciliationError("Statement narration is too long.", 400);
  return { houseBankAccountId, statementDate, reference, direction, narration, amount: (amountPaise / 100).toFixed(2) };
};

const normalizedText = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Read-only reconciliation register. Historical receipts remain unverified
// until a bank statement has been reviewed; a docket date is not proof of clearance.
router.get("/bank-reconciliation/banks", securityRouter.authorizeRequest("TRANSACTIONS", "BANK_RECONCILIATION", "view"), async (req, res) => {
  try {
    const banks = await Receipt.distinct("bankCash", tenantFilter(req, { status: { $ne: "REVERSED" }, chequeNo: { $nin: [null, ""] } }));
    res.set("Cache-Control", "no-store");
    res.json({ success: true, banks: banks.map(value => String(value || "").trim()).filter(value => value && !/^cash$/i.test(value)).sort((a, b) => a.localeCompare(b)) });
  } catch (error) {
    console.error("Bank reconciliation bank lookup error:", error);
    res.status(500).json({ success: false, message: "Unable to load banks." });
  }
});

router.get("/bank-reconciliation/statement-lines", securityRouter.authorizeRequest("TRANSACTIONS", "BANK_RECONCILIATION", "view"), async (req, res) => {
  try {
    const houseBankAccountId = String(req.query.bank || "").trim();
    const fromDate = req.query.fromDate ? validateBusinessDate(String(req.query.fromDate)) : "";
    const toDate = req.query.toDate ? validateBusinessDate(String(req.query.toDate)) : "";
    if (!houseBankAccountId) return res.status(400).json({ success: false, message: "Select a house bank." });
    if (fromDate && toDate && fromDate > toDate) return res.status(400).json({ success: false, message: "Statement From date must be on or before To date." });
    const filter = tenantFilter(req, {
      houseBankAccountId,
      ...(fromDate || toDate ? { statementDate: { ...(fromDate ? { $gte: fromDate } : {}), ...(toDate ? { $lte: toDate } : {}) } } : {}),
    });
    const lines = await BankStatementLine.find(filter).sort({ statementDate: -1, createdAt: -1 }).limit(500).lean();
    const matches = lines.length ? await BankReconciliationMatch.find(tenantFilter(req, { statementLineId: { $in: lines.map(line => line._id) } })).lean() : [];
    const allocationByLine = new Map();
    for (const match of matches) {
      if (match.status !== "ACTIVE") continue;
      const key = String(match.statementLineId);
      allocationByLine.set(key, (allocationByLine.get(key) || 0) + toPaise(match.amount));
    }
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data: lines.map(line => {
      const amountPaise = toPaise(line.amount);
      const allocatedPaise = allocationByLine.get(String(line._id)) || 0;
      return { ...line, amount: decimalText(line.amount), allocatedAmount: (allocatedPaise / 100).toFixed(2), remainingAmount: ((amountPaise - allocatedPaise) / 100).toFixed(2) };
    }) });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "Unable to load bank statement lines." });
  }
});

router.post("/bank-reconciliation/statement-lines", securityRouter.authorizeRequest("TRANSACTIONS", "BANK_RECONCILIATION", "add"), async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let line;
    await session.withTransaction(async () => {
      const values = validateStatementLineInput(req.body || {});
      [line] = await BankStatementLine.create([{
        ...values,
        amount: mongoose.Types.Decimal128.fromString(values.amount),
        distributorId: req.auth.distributorId,
        firmId: req.auth.firmId,
      }], { session });
      await writeAuditEvent(req, { entityType: "BANK_STATEMENT_LINE", entityId: String(line._id), action: "CREATE", after: line.toObject() }, session);
    });
    res.status(201).json({ success: true, data: line });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "Unable to add the bank statement line." });
  } finally { await session.endSession(); }
});

// The browser parses CSV/XLSX and sends normalized rows.  The server remains
// authoritative for validation and derives the file hash itself, preventing
// duplicate imports without trusting a client-provided digest.
router.post("/bank-reconciliation/import", securityRouter.authorizeRequest("TRANSACTIONS", "BANK_RECONCILIATION", "add"), async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let imported;
    await session.withTransaction(async () => {
      const body = req.body || {};
      const rows = Array.isArray(body.lines) ? body.lines : [];
      if (!rows.length || rows.length > 5000) throw reconciliationError("Import must contain between 1 and 5,000 statement lines.", 400);
      const lines = rows.map((row, index) => ({ ...validateStatementLineInput({ ...row, bank: body.bank || row.houseBankAccountId }), sourceLineNumber: index + 1 }));
      const bank = String(body.bank || lines[0]?.houseBankAccountId || "").trim();
      if (lines.some(line => line.houseBankAccountId !== bank)) throw reconciliationError("Every imported line must use the selected house bank.", 400);
      const sourceHash = createHash("sha256").update(JSON.stringify({ bank, lines: lines.map(({ houseBankAccountId, statementDate, reference, direction, narration, amount }) => ({ houseBankAccountId, statementDate, reference, direction, narration, amount })) })).digest("hex");
      const duplicate = await BankStatementImport.findOne(tenantFilter(req, { houseBankAccountId: bank, sourceHash })).session(session);
      if (duplicate) throw reconciliationError("This bank statement file was already imported.");
      const dates = lines.map(line => line.statementDate).sort();
      [imported] = await BankStatementImport.create([{
        distributorId: req.auth.distributorId, firmId: req.auth.firmId,
        houseBankAccountId: bank, sourceFileName: String(body.fileName || "Statement import").slice(0, 255), sourceHash,
        fromDate: dates[0], toDate: dates.at(-1), importedBy: req.auth.userId,
      }], { session });
      await BankStatementLine.create(lines.map(line => ({
        ...line, amount: mongoose.Types.Decimal128.fromString(line.amount), importId: imported._id,
        distributorId: req.auth.distributorId, firmId: req.auth.firmId,
      })), { session });
      await writeAuditEvent(req, { entityType: "BANK_STATEMENT_IMPORT", entityId: String(imported._id), action: "CREATE", after: imported.toObject() }, session);
    });
    res.status(201).json({ success: true, data: imported });
  } catch (error) {
    res.status(error.statusCode || (error?.code === 11000 ? 409 : 500)).json({ success: false, message: error.statusCode ? error.message : error?.code === 11000 ? "This bank statement contains duplicate source lines." : "Unable to import the bank statement." });
  } finally { await session.endSession(); }
});

router.get("/bank-reconciliation/candidates", securityRouter.authorizeRequest("TRANSACTIONS", "BANK_RECONCILIATION", "view"), async (req, res) => {
  try {
    const houseBankAccountId = String(req.query.bank || "").trim();
    const statementLineId = String(req.query.statementLineId || "").trim();
    if (!houseBankAccountId) return res.status(400).json({ success: false, message: "Select a house bank." });
    let statement = null;
    if (statementLineId) {
      if (!mongoose.isValidObjectId(statementLineId)) return res.status(400).json({ success: false, message: "Invalid statement line." });
      statement = await BankStatementLine.findOne(tenantFilter(req, { _id: statementLineId, houseBankAccountId })).lean();
      if (!statement) return res.status(404).json({ success: false, message: "Bank statement line not found." });
    }
    const instruments = await ChequeInstrument.find(tenantFilter(req, { houseBankAccountId, status: "PRESENTED" })).sort({ presentedDate: 1, createdAt: 1 }).limit(500).lean();
    const receipts = instruments.length ? await Receipt.find(tenantFilter(req, { _id: { $in: instruments.map(item => item.sourceReceiptId) }, status: { $ne: "REVERSED" } }))
      .select("rno billSeries receiptSeries partyId partyName chequeNo chequeDate receiptAmount drawerBankName bankCash").lean() : [];
    const receiptById = new Map(receipts.map(receipt => [String(receipt._id), receipt]));
    const referenceText = normalizedText(`${statement?.reference || ""} ${statement?.narration || ""}`);
    const statementAmount = statement ? toPaise(statement.amount) : 0;
    const data = instruments.map(instrument => {
      const receipt = receiptById.get(String(instrument.sourceReceiptId));
      if (!receipt) return null;
      const chequeAmount = toPaise(receipt.receiptAmount);
      const exactAmount = !statement || chequeAmount === statementAmount;
      const chequeNumberFound = Boolean(statement && normalizedText(receipt.chequeNo) && referenceText.includes(normalizedText(receipt.chequeNo)));
      const sameDate = Boolean(statement && instrument.expectedClearingDate && statement.statementDate === instrument.expectedClearingDate);
      const score = (exactAmount ? 70 : 0) + (chequeNumberFound ? 25 : 0) + (sameDate ? 5 : 0);
      return { instrumentId: String(instrument._id), receiptId: String(receipt._id), receiptNo: receipt.rno, receiptSeries: receiptVoucherSeries(receipt) || "REC", partyId: receipt.partyId || "", partyName: receipt.partyName || "", chequeNo: receipt.chequeNo || "", chequeDate: receipt.chequeDate || "", amount: Number(receipt.receiptAmount || 0).toFixed(2), presentedDate: instrument.presentedDate || "", suggested: Boolean(statement && exactAmount && (chequeNumberFound || score >= 75)), score };
    }).filter(Boolean).sort((a, b) => b.score - a.score || a.presentedDate.localeCompare(b.presentedDate));
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data, statementLine: statement ? { ...statement, amount: decimalText(statement.amount) } : null });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "Unable to load reconciliation candidates." });
  }
});

router.post("/bank-reconciliation/matches", securityRouter.authorizeRequest("TRANSACTIONS", "BANK_RECONCILIATION", "edit"), async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let matchId;
    await session.withTransaction(async () => {
      matchId = await reconcileCheque(req, req.body || {}, session);
      const instrument = await ChequeInstrument.findOne(tenantFilter(req, { _id: req.body?.instrumentId })).session(session);
      await recalculatePdcDocketStatus(req, instrument?.currentDocketId, session);
      await writeAuditEvent(req, { entityType: "BANK_RECONCILIATION_MATCH", entityId: String(matchId), action: "CONFIRM_CLEAR" }, session);
    });
    res.status(201).json({ success: true, matchId: String(matchId) });
  } catch (error) {
    const periodMessage = {
      PERIOD_CONFIGURATION_REQUIRED: "Configure an open financial period for the bank statement date before reconciling.",
      PERIOD_CLOSED: "The bank statement date belongs to a closed financial period.",
    }[error.code];
    if (periodMessage) return res.status(409).json({ success: false, message: periodMessage });
    res.status(error.statusCode || (error?.code === 11000 ? 409 : 500)).json({ success: false, message: error.statusCode ? error.message : error?.code === 11000 ? "This cheque has already been reconciled." : "Unable to reconcile the cheque." });
  } finally { await session.endSession(); }
});

router.post("/bank-reconciliation/matches/:id/void", securityRouter.authorizeRequest("TRANSACTIONS", "BANK_RECONCILIATION", "delete"), async (req, res) => {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await unreconcileCheque(req, { ...(req.body || {}), matchId: req.params.id }, session);
      const match = await BankReconciliationMatch.findOne(tenantFilter(req, { _id: req.params.id })).session(session);
      const instrument = match ? await ChequeInstrument.findOne(tenantFilter(req, { _id: match.chequeInstrumentId })).session(session) : null;
      await recalculatePdcDocketStatus(req, instrument?.currentDocketId, session);
      await writeAuditEvent(req, { entityType: "BANK_RECONCILIATION_MATCH", entityId: String(req.params.id), action: "UNRECONCILE", reason: String(req.body?.reason || "") }, session);
    });
    res.json({ success: true });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "Unable to unreconcile the cheque." });
  } finally { await session.endSession(); }
});

router.get("/cheques/:id/history", securityRouter.authorizeRequest("TRANSACTIONS", "BANK_RECONCILIATION", "view"), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid cheque reference." });
    const data = await ChequeLifecycleEvent.find(tenantFilter(req, { chequeInstrumentId: req.params.id })).sort({ createdAt: 1, _id: 1 }).lean();
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: "Unable to load cheque history." });
  }
});

// A returned cheque leaves the ledger its receipt was posted to, even if the
// bank has since been renamed or another account now shares its name.
registerBankLedgerReconciliationRoutes(router, securityRouter, { updateDocket: recalculatePdcDocketStatus });
registerCollectionReconciliationRoutes(router, securityRouter);

const receiptBankLedger = async (req, receipt, instrument, session) => {
  const journal = instrument.accountingMode === "LEGACY_BANK_POSTED" ? await Journal.findOne(tenantFilter(req, {
    sourceType: "RECEIPT", sourceId: String(receipt._id), status: "POSTED", reversalOf: null,
  })).sort({ postingVersion: -1 }).session(session).lean() : null;
  const amount = toPaise(receipt.receiptAmount);
  const posted = journal?.lines.find((line) => !Number(line.credit) && toPaise(line.debit) === amount);
  return postingLedgerCode(req.auth, posted?.accountCode || instrument.houseBankAccountId, session);
};

const bounceCheque = async (req, res, input) => {
  const session = await mongoose.startSession();
  try {
    let bounced;
    await session.withTransaction(async () => {
      if (!mongoose.isValidObjectId(input.id)) throw reconciliationError("Invalid cheque reference.", 400);
      const returnDate = validateBusinessDate(String(input.returnDate || ""));
      const returnReason = String(input.returnReason || "").trim();
      const returnReasonCode = String(input.returnReasonCode || "").trim();
      const bankReference = String(input.bankReference || "").trim();
      if (!returnReason || returnReason.length > 1000) throw reconciliationError("A bank return reason is required.", 400);
      if (bankReference.length > 200) throw reconciliationError("Bank reference is too long.", 400);
      const chargeText = String(input.bankCharges ?? "").trim();
      // No bank charge is valid; the Cheque Bounce screen sends it as 0.00.
      const chargePaise = Number(chargeText) === 0 ? 0 : toPaise(chargeText);
      const instrument = await ChequeInstrument.findOne(tenantFilter(req, { _id: input.id })).session(session);
      if (!instrument) throw reconciliationError("Cheque was not found.", 404);
      if (instrument.status !== "PRESENTED") throw reconciliationError("Only a presented cheque can be marked returned. Cancel a draft docket instead.");
      const receipt = await Receipt.findOne(tenantFilter(req, { _id: instrument.sourceReceiptId, status: { $ne: "REVERSED" } })).session(session);
      if (!receipt) throw reconciliationError("The linked receipt is unavailable.", 404);
      if (returnDate < String(instrument.presentedDate || "")) throw reconciliationError("Return date cannot precede the presented date.", 400);
      await requireOpenVoucherPeriod(req, [returnDate], session, "cheque", { allowUnconfigured: false }).catch((error) => {
        if (error.message !== "No open financial period covers this voucher date.") throw error;
        throw reconciliationError("No open financial period is set up for the return date. Ask your administrator to set up the financial periods of this firm, then record the cheque bounce again.");
      });
      await releaseBouncedReceiptAllocations({
        receipt, distributorId: req.auth.distributorId, firmId: req.auth.firmId, session,
        salesCollection: mongoose.connection.collection("T_Sal_Header"),
      });
      const amount = toPaise(receipt.receiptAmount) / 100;
      const discountTotal = bouncedReceiptDiscountTotal(receipt);
      const houseBankLedger = await receiptBankLedger(req, receipt, instrument, session);
      const clearingAccount = instrument.accountingMode === "PDC_CLEARING" ? instrument.clearingAccountCode : houseBankLedger;
      if (!clearingAccount || !["PDC_CLEARING", "LEGACY_BANK_POSTED"].includes(instrument.accountingMode)) throw reconciliationError("The cheque accounting setup is incomplete.");
      const lines = [
        { accountCode: String(receipt.partyId || receipt.partyName || "SUNDRY_DEBTORS"), debit: amount + discountTotal, credit: 0, narration: "Cheque returned" },
        { accountCode: clearingAccount, debit: 0, credit: amount, narration: "Cheque returned" },
        ...(discountTotal > 0 ? [{ accountCode: "DISCOUNT_ALLOWED", debit: 0, credit: discountTotal, narration: "Reverse receipt discount on cheque return" }] : []),
      ];
      if (chargePaise) {
        const bankChargesAccount = await requireBankChargesAccount(req.auth, session);
        const charges = chargePaise / 100;
        lines.push(
          { accountCode: bankChargesAccount, debit: charges, credit: 0, narration: "Cheque return charges" },
          { accountCode: houseBankLedger, debit: 0, credit: charges, narration: "Cheque return charges" },
        );
      }
      await postBalancedJournal({
        distributorId: req.auth.distributorId, firmId: req.auth.firmId,
        sourceType: "CHEQUE_BOUNCE", sourceId: String(instrument._id), documentNo: String(receipt.rno || ""), documentDate: returnDate,
        createdBy: req.auth.userId, lines,
      }, session);
      const changed = await ChequeInstrument.updateOne(
        tenantFilter(req, { _id: instrument._id, status: "PRESENTED", __v: instrument.__v }),
        { $set: { status: "BOUNCED", returnDate, returnReasonCode, returnReason, bankReference }, $inc: { __v: 1 } },
        { session },
      );
      if (changed.modifiedCount !== 1) throw reconciliationError("The cheque changed. Reload and retry.");
      // The Cheque Bounce screen gives its own series; other callers use AUTO.
      const trnSeries = input.trnSeries || "AUTO";
      let bounceNo, manualNumber;
      if (input.trnSeries) {
        const numbers = firmVoucherNumbers(ChequeBounce, "trnNo", req.auth, { trnSeries }, session);
        ({ number: bounceNo, manualNumber } = await assignVoucherNumber(req.auth, {
          voucher: "cheque bounce", value: input.trnNo, session, takenFrom: numbers.takenFrom, minimumValue: await numbers.lastAutomatic(),
          counter: { documentType: "CHEQUE_BOUNCE", series: trnSeries, documentDate: returnDate },
        }));
      } else {
        bounceNo = await nextDocumentNumber({ distributorId: req.auth.distributorId, firmId: req.auth.firmId, documentType: "CHEQUE_BOUNCE", series: trnSeries, documentDate: returnDate, session });
      }
      [bounced] = await ChequeBounce.create([{
        distributorId: req.auth.distributorId, firmId: req.auth.firmId, trnSeries, trnNo: bounceNo, chqBounceNo: String(bounceNo), manualNumber,
        chqBounceDate: returnDate, partyId: receipt.partyId || "", partyName: receipt.partyName || "", chequeNo: receipt.chequeNo || "", chequeDate: receipt.chequeDate || "",
        chequeAmt: amount, chqBounceCharges: chargePaise / 100, totalAmt: amount + chargePaise / 100, receiptNo: String(receipt.rno || ""),
        chequeInstrumentId: instrument._id, bankId: instrument.houseBankAccountId, bankName: instrument.houseBankAccountId, bankReference, narration: returnReason, status: "ACTIVE",
      }], { session });
      await appendChequeEvent(req, {
        chequeInstrumentId: instrument._id, eventType: "BOUNCED", fromStatus: "PRESENTED", toStatus: "BOUNCED", effectiveDate: returnDate,
        docketId: instrument.currentDocketId, reason: returnReason, journalSourceType: "CHEQUE_BOUNCE", journalSourceId: String(instrument._id),
      }, session);
      await recalculatePdcDocketStatus(req, instrument.currentDocketId, session);
      await writeAuditEvent(req, { entityType: "CHEQUE_INSTRUMENT", entityId: String(instrument._id), action: "BOUNCE", reason: returnReason, after: { returnDate, returnReasonCode, bankReference } }, session);
    });
    res.status(201).json({ success: true, data: bounced });
  } catch (error) {
    res.status(error.statusCode || (error?.code === 11000 ? 409 : 500)).json({ success: false, message: error.statusCode ? error.message : error?.code === 11000 ? "This cheque has already been bounced." : "Unable to record the cheque return." });
  } finally { await session.endSession(); }
};
// Every active cheque receipt with this cheque number, for the operator to choose
// from. The same number can belong to several customers or banks.
router.get("/cheque-bounce/cheques", securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "view"), async (req, res) => {
  try {
    const chequeNo = String(req.query.chequeNo || "").trim();
    if (!chequeNo || chequeNo.length > 50) return res.status(400).json({ success: false, message: "Enter the cheque number." });
    const exact = new RegExp(`^\\s*${chequeNo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i");
    const receipts = (await Receipt.find(tenantFilter(req, { chequeNo: exact, status: { $ne: "REVERSED" } }))
      .select("rno receiptSeries billSeries receiptDate chequeNo chequeDate receiptAmount partyId partyName bankCash bankCashName drawerBankName receiptMode paymentMode")
      .sort({ receiptDate: -1, _id: -1 }).limit(100).lean()).filter((row) => !isNonChequePayment(row));
    const instruments = await ChequeInstrument.find(tenantFilter(req, { sourceReceiptId: { $in: receipts.map((row) => row._id) } })).select("sourceReceiptId status presentedDate actualClearanceDate expectedClearingDate").lean();
    const byReceipt = new Map(instruments.map((row) => [String(row.sourceReceiptId), row]));
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, data: receipts.map((row) => {
      const instrument = byReceipt.get(String(row._id));
      return {
        receiptId: String(row._id), receiptNo: String(row.rno || ""), receiptSeries: row.receiptSeries || row.billSeries || "", receiptDate: row.receiptDate || "",
        partyCode: row.partyId || "", partyName: row.partyName || "", chequeNo: row.chequeNo, chequeDate: row.chequeDate || "", chequeAmt: Number(row.receiptAmount || 0),
        bankName: row.bankCashName || row.bankCash || "", drawerBankName: row.drawerBankName || "",
        status: instrument?.status || "LEGACY_UNVERIFIED", presentedDate: instrument?.presentedDate || "", clearingDate: instrument?.actualClearanceDate || instrument?.expectedClearingDate || "",
      };
    }) });
  } catch (error) {
    console.error("Cheque lookup error:", error);
    return res.status(500).json({ success: false, message: "The cheque could not be searched." });
  }
});
// Undoes a bounce recorded by mistake. The bounce voucher, its journal and its
// history stay; the cheque returns to Presented and its receipt settles the
// same bills again. Refused while anything entered later depends on the bounce.
router.post("/cheque-bounce/:id/reverse", securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "delete"), async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let bounce;
    requireVoucherId(req.params.id, "cheque bounce");
    const reason = String(req.body?.reason || "").trim();
    if (reason.length < 5 || reason.length > 500) throw reconciliationError("Give a reason of 5 to 500 characters for reversing this bounce.", 400);
    await session.withTransaction(async () => {
      bounce = await ChequeBounce.findOne(tenantFilter(req, { _id: req.params.id })).session(session);
      if (!bounce) throw reconciliationError("Cheque Bounce record not found.", 404);
      if (bounce.status === "REVERSED") throw reconciliationError("This cheque bounce is already reversed.");
      if (bounce.status !== "ACTIVE" || !bounce.chequeInstrumentId) throw reconciliationError("This imported bounce record never posted an entry, so it cannot be reversed here.");
      const instrument = await ChequeInstrument.findOne(tenantFilter(req, { _id: bounce.chequeInstrumentId })).session(session);
      if (!instrument) throw reconciliationError("The cheque of this bounce was not found.", 404);
      if (instrument.status !== "BOUNCED") throw reconciliationError(`The cheque is now ${instrument.status.toLowerCase().replaceAll("_", " ")}. Undo that step first, then reverse this bounce.`);
      const receipt = await Receipt.findOne(tenantFilter(req, { _id: instrument.sourceReceiptId, status: { $ne: "REVERSED" } })).session(session);
      if (!receipt) throw reconciliationError("The receipt of this cheque was cancelled, so this bounce cannot be reversed.");
      await requireOpenVoucherPeriod(req, [bounce.chqBounceDate], session, "cheque bounce", { allowUnconfigured: true });
      await requireUnreconciled(req, { sourceType: "CHEQUE_BOUNCE", sourceId: instrument._id, label: "cheque bounce", action: "reverse" }, session);
      await restoreBouncedReceiptAllocations({ req, receipt, session, salesCollection: mongoose.connection.collection("T_Sal_Header"), receipts: Receipt });
      await reverseOpeningAwareJournal({
        distributorId: req.auth.distributorId, firmId: req.auth.firmId, sourceType: "CHEQUE_BOUNCE", sourceId: String(instrument._id),
        createdBy: req.auth.userId, documentDate: bounce.chqBounceDate, reason: `Cheque bounce reversed: ${reason}`, requirePostedJournal: true,
      }, receipt.receiptBills, session);
      const changed = await ChequeInstrument.updateOne(
        tenantFilter(req, { _id: instrument._id, status: "BOUNCED", __v: instrument.__v }),
        { $set: { status: "PRESENTED", returnDate: "", returnReasonCode: "", returnReason: "", bankReference: "" }, $inc: { __v: 1 } }, { session },
      );
      if (changed.modifiedCount !== 1) throw reconciliationError("The cheque changed. Reload and retry.");
      const before = bounce.toObject();
      Object.assign(bounce, { status: "REVERSED", reversedAt: new Date(), reversedBy: req.auth.userId, reversalReason: reason });
      await bounce.save({ session });
      await appendChequeEvent(req, {
        chequeInstrumentId: instrument._id, eventType: "BOUNCE_REVERSED", fromStatus: "BOUNCED", toStatus: "PRESENTED", effectiveDate: bounce.chqBounceDate,
        docketId: instrument.currentDocketId, reason, journalSourceType: "CHEQUE_BOUNCE", journalSourceId: String(instrument._id),
      }, session);
      await recalculatePdcDocketStatus(req, instrument.currentDocketId, session);
      await writeAuditEvent(req, { entityType: "CHEQUE_BOUNCE", entityId: String(bounce._id), action: "REVERSE", reason, before, after: bounce.toObject() }, session);
    });
    return res.json({ success: true, message: `Cheque bounce ${bounce.trnSeries}-${bounce.trnNo} reversed.`, data: bounce });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "The cheque bounce could not be reversed." });
  } finally { await session.endSession(); }
});
router.post("/cheques/:id/bounce", securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "add"),
  (req, res) => {
    const { returnDate, returnReason, returnReasonCode, bankReference, bankCharges } = req.body || {};
    return bounceCheque(req, res, { id: req.params.id, returnDate, returnReason, returnReasonCode, bankReference, bankCharges });
  });

router.get("/bank-reconciliation/register", securityRouter.authorizeRequest("TRANSACTIONS", "BANK_RECONCILIATION", "view"), async (req, res) => {
  try {
    const bank = String(req.query.bank || "").trim();
    if (!bank || bank.length > 200) return res.status(400).json({ success: false, message: "Select a bank." });
    const receipts = await Receipt.find(tenantFilter(req, { bankCash: bank, status: { $ne: "REVERSED" }, chequeNo: { $nin: [null, ""] } }))
      .select("rno billSeries receiptDate chequeNo chequeDate receiptAmount partyName bankCash pdcDocketId bankCashGroup receiptMode paymentMode upiId transactionNo drawerBankName")
      .sort({ receiptDate: -1, _id: -1 }).limit(201).lean();
    const visible = receipts.filter(row => !isNonChequePayment(row)).slice(0, 200);
    const instruments = await ChequeInstrument.find(tenantFilter(req, { sourceReceiptId: { $in: visible.map(row => row._id) } })).lean();
    const byReceipt = new Map(instruments.map(row => [String(row.sourceReceiptId), row]));
    const docketIds = [...new Set(visible.map(row => String(byReceipt.get(String(row._id))?.currentDocketId || row.pdcDocketId || "")).filter(id => mongoose.isValidObjectId(id)))];
    const dockets = docketIds.length ? await PDCDocket.find(tenantFilter(req, { _id: { $in: docketIds } })).select("docSeries docVNo status").lean() : [];
    const byDocket = new Map(dockets.map(docket => [String(docket._id), docket]));
    const matches = await BankReconciliationMatch.find(tenantFilter(req, { chequeInstrumentId: { $in: instruments.map(row => row._id) } })).sort({ createdAt: -1 }).lean();
    const lines = await BankStatementLine.find(tenantFilter(req, { _id: { $in: matches.map(row => row.statementLineId) } })).select("statementDate reference").lean();
    const byLine = new Map(lines.map(row => [String(row._id), row]));
    const byInstrument = new Map();
    for (const match of matches) {
      const key = String(match.chequeInstrumentId);
      const history = byInstrument.get(key) || [];
      const statement = byLine.get(String(match.statementLineId));
      history.push({ id: match._id, status: match.status, confirmedBy: match.confirmedBy, createdAt: match.createdAt, voidedBy: match.voidedBy, voidedAt: match.voidedAt, voidReason: match.voidReason, statementDate: statement?.statementDate || "", reference: statement?.reference || "" });
      byInstrument.set(key, history);
    }
    const data = visible.map(({ bankCashGroup, receiptMode, paymentMode, upiId, transactionNo, drawerBankName, ...row }) => {
      const instrument = byReceipt.get(String(row._id));
      const docket = byDocket.get(String(instrument?.currentDocketId || row.pdcDocketId || ""));
      const docketNumber = docket ? `${docket.docSeries || "PDC"}-${docket.docVNo || ""}${docket.status === "REVERSED" ? " (reversed)" : ""}` : "";
      return { ...row, docketNumber, status: instrument?.status || "LEGACY_UNVERIFIED", clearanceDate: instrument?.actualClearanceDate || "", history: instrument ? byInstrument.get(String(instrument._id)) || [] : [] };
    });
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data, truncated: receipts.length > 200 });
  } catch (error) {
    console.error("Bank reconciliation register error:", error);
    res.status(500).json({ success: false, message: "Unable to load the bank reconciliation register." });
  }
});

/* ==========================
   FIND CHEQUE DETAILS REPORT
========================== */

router.get(
  "/find-cheque-details",
  securityRouter.authorizeRequest("REPORTS", "PARTY_WISE_SALES", "view"),
  async (req, res) => {
    try {
      const chequeNo = String(req.query.chequeNo || "").trim();
      if (!chequeNo) {
        return res.status(400).json({ success: false, message: "Cheque number is required." });
      }

      const escapedChequeNo = chequeNo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const exactCheque = new RegExp(`^${escapedChequeNo}$`, "i");
      const tenant = tenantFilter(req);

      const [receipts, bounces, dockets] = await Promise.all([
        Receipt.find({ ...tenant, chequeNo: exactCheque, status: { $ne: "REVERSED" } })
          .sort({ receiptDate: 1, createdAt: 1 })
          .lean(),
        ChequeBounce.find({ ...tenant, chequeNo: exactCheque, status: { $ne: "REVERSED" } })
          .sort({ chqBounceDate: 1, createdAt: 1 })
          .lean(),
        PDCDocket.find({ ...tenant, cheques: { $elemMatch: { chequeNo: exactCheque } }, status: { $ne: "REVERSED" } })
          .sort({ depositDate: 1, createdAt: 1 })
          .lean(),
      ]);

      const docketEntries = dockets.flatMap((docket) =>
        (Array.isArray(docket.cheques) ? docket.cheques : [])
          .filter((entry) => exactCheque.test(String(entry.chequeNo || "").trim()))
          .map((entry) => ({
            docketId: docket._id,
            docketNo: `${docket.docSeries || "PDC"}-${docket.docVNo || ""}`,
            depositDate: docket.depositDate || "",
            addedAt: docket.createdAt || null,
            bankName: docket.houseBankName || docket.bankName || docket.houseBank || "",
            clearingType: docket.clearingType || "",
            clearingDate: entry.clearingDate || docket.clearingDate || "",
            amount: Number(entry.amount || 0),
            receiptSeries: entry.receiptSeries || "",
            receiptNo: entry.receiptNo || "",
            partyCode: entry.partyCode || "",
            partyName: entry.partyName || "",
          }))
      );

      const receiptSummaries = receipts.map((receipt) => {
        const receiptNo = String(receipt.rno || "");
        const partyName = String(receipt.partyName || "").trim().toLowerCase();
        const receivingBank = String(receipt.bankCash || "").trim().toLowerCase();
        const samePartyReceipts = receipts.filter((item) =>
          String(item.partyName || "").trim().toLowerCase() === partyName
        );
        const relatedBounces = bounces.filter((bounce) => {
          const bounceReceiptNo = String(bounce.receiptNo || "").replace(/\D/g, "");
          const bounceBank = String(bounce.bankName || "").trim().toLowerCase();
          const sameParty = String(bounce.partyName || "").trim().toLowerCase() === partyName;
          return (bounceReceiptNo && bounceReceiptNo === receiptNo.replace(/\D/g, "")) ||
            (!bounceReceiptNo && sameParty && (
              (bounceBank && bounceBank === receivingBank) ||
              (!bounceBank && samePartyReceipts.length === 1)
            ));
        });
        const relatedDockets = docketEntries.filter((docket) => {
          const docketReceiptNo = String(docket.receiptNo || "").replace(/\D/g, "");
          const docketBank = String(docket.bankName || "").trim().toLowerCase();
          const sameParty = String(docket.partyName || "").trim().toLowerCase() === partyName;
          return (docketReceiptNo && docketReceiptNo === receiptNo.replace(/\D/g, "")) ||
            (!docketReceiptNo && sameParty && (
              (docketBank && docketBank === receivingBank) ||
              (!docketBank && samePartyReceipts.length === 1)
            ));
        });

        return {
          receiptId: receipt._id,
          receiptNo: receipt.rno || "",
          receiptDate: receipt.receiptDate || "",
          chequeDate: receipt.chequeDate || "",
          amount: Number(receipt.receiptAmount || 0),
          partyId: receipt.partyId || "",
          partyName: receipt.partyName || "",
          bankName: receipt.bankCash || "",
          drawerBankName: receipt.drawerBankName || "",
          micr: receipt.micr || "",
          narration: receipt.narration || "",
          bills: Array.isArray(receipt.receiptBills) ? receipt.receiptBills : [],
          bounces: relatedBounces,
          dockets: relatedDockets,
        };
      });

      res.json({
        success: true,
        data: {
          chequeNo,
          summaries: receiptSummaries,
          unmatchedBounces: bounces.filter((bounce) => !receiptSummaries.some((summary) => summary.bounces.some((item) => String(item._id) === String(bounce._id)))),
          unmatchedDockets: docketEntries.filter((docket) => !receiptSummaries.some((summary) => summary.dockets.some((item) => String(item.docketId) === String(docket.docketId) && String(item.receiptNo) === String(docket.receiptNo)))),
        },
      });
    } catch (error) {
      console.error("Find cheque details report error:", error);
      res.status(500).json({ success: false, message: "Unable to find cheque details." });
    }
  }
);

/* ==========================
   PAYMENT VOUCHER SCHEMA
   Additive model: the existing Receipt/PDC/Contra collections are untouched.
========================== */
const paymentAllocationSchema = new mongoose.Schema({
  openingTransactionId: { type: String, default: '' },
  trn: { type: String, default: "PUR" },
  trnSeries: { type: String, default: "" },
  voucherNo: { type: String, default: "" },
  purchaseId: { type: mongoose.Schema.Types.ObjectId, default: null },
  amount: { type: Number, default: 0 },
  previouslyAdjusted: { type: Number, default: 0 },
  allocatedAmount: { type: Number, default: 0 },
}, { _id: false });

const paymentSchema = new mongoose.Schema({
  distributorId: { type: String, required: true, trim: true },
  firmId: { type: String, required: true, trim: true },
  vDate: { type: String, required: true },
  vNo: { type: Number, required: true },
  vSeries: { type: String, default: "" },
  manualNumber: Boolean,
  financialYear: { type: String },
  partyCode: { type: String, default: "" },
  partyName: { type: String, required: true },
  bankCash: { type: String, required: true },
  bankCashName: { type: String, default: "" },
  bankCashGroup: { type: String, default: "" },
  // amount is the cash/bank paid; settlementAmount is what the party is debited.
  amount: { type: Number, required: true, min: 0.01 },
  settlementAmount: { type: Number },
  adjustments: { type: [new mongoose.Schema({
    accountCode: { type: String, required: true }, accountName: { type: String, default: "" },
    amount: { type: Number, required: true, min: 0.01 }, drCr: { type: String, enum: ["Dr", "Cr"], required: true },
  }, { _id: false })], default: [] },
  narration: { type: String, default: "" },
  reference: { type: String, default: "" },
  chequeNo: { type: String, default: "" },
  chequeDate: { type: String, default: "" },
  clearingDate: { type: String, default: "" },
  partyBankName: { type: String, default: "" },
  bankAccountNo: { type: String, default: "" },
  allocations: { type: [paymentAllocationSchema], default: [] },
  idempotencyKey: { type: String, default: "" },
  payloadFingerprint: { type: String, default: "" },
  status: { type: String, enum: ["POSTED", "REVERSED"], default: "POSTED" },
  reversedAt: { type: Date, default: null },
  reversedBy: { type: String, default: "" },
  reversalReason: { type: String, default: "" },
  editHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
}, { timestamps: true, collection: "T_Payment" });

paymentSchema.index({ distributorId: 1, firmId: 1, idempotencyKey: 1 }, {
  unique: true,
  partialFilterExpression: { idempotencyKey: { $type: "string", $gt: "" } },
});
paymentSchema.index({ distributorId: 1, firmId: 1, status: 1, vDate: -1, vNo: -1 });
paymentSchema.index({ distributorId: 1, firmId: 1, partyCode: 1, status: 1, vDate: -1 });

const Payment = mongoose.models.T_Payment || mongoose.model("T_Payment", paymentSchema);

const getPurchaseModel = () => mongoose.models.T_Pur_Header;

const billKey = (series, number) => `${String(series ?? "").trim()}\u0000${String(number ?? "").trim()}`;

// Same rule as the supplier outstanding report: a live debit note entered
// against a bill reduces what is still payable on it.
const debitNotesByBill = async (req, supplierCode, session) => {
  const DebitNote = mongoose.models.DebitNote;
  const totals = new Map();
  if (!DebitNote || !supplierCode) return totals;
  const notes = await DebitNote.find(tenantFilter(req, {
    SupplierCode: supplierCode, isActive: { $ne: false }, Status: { $ne: "CANCELLED" },
  })).select("BillSeries BillNo NetAmount amount").session(session || null).lean();
  for (const note of notes) {
    const billNo = String(note.BillNo ?? "").trim();
    if (!String(note.BillSeries ?? "").trim() || !billNo || billNo === "0") continue;
    const key = billKey(note.BillSeries, billNo);
    totals.set(key, (totals.get(key) || 0) + Number(note.NetAmount ?? note.amount ?? 0));
  }
  return totals;
};

const reservePaymentAllocations = async (req, allocations, partyName, session, previousAllocations = []) => {
  const reserved = [];
  const imported = req.body._desktopImport === true;
  const partyCode = String(req.body.partyCode || "").trim();
  if (!imported) {
    const bills = allocations.map((item) => item.openingTransactionId || item.purchaseId || billKey(item.trnSeries, item.voucherNo));
    if (new Set(bills).size !== bills.length) {
      throw Object.assign(new Error("The same bill is entered more than once."), { statusCode: 400 });
    }
  }
  const purchaseAllocations = allocations.filter((allocation) => !allocation.openingTransactionId);
  const Purchase = getPurchaseModel();
  if (purchaseAllocations.length && !Purchase) throw new Error("Purchase model is unavailable.");
  const purchaseFilters = purchaseAllocations.map((allocation) => {
    if (allocation.purchaseId) {
      if (!mongoose.isValidObjectId(allocation.purchaseId)) throw Object.assign(new Error("Invalid purchase bill."), { statusCode: 400 });
      return { _id: new mongoose.Types.ObjectId(allocation.purchaseId) };
    }
    const numericVoucher = Number(String(allocation.voucherNo).match(/(\d+)$/)?.[1] || allocation.voucherNo);
    if (!Number.isFinite(numericVoucher) || numericVoucher <= 0) {
      throw Object.assign(new Error(`Invalid purchase voucher ${allocation.voucherNo}.`), { statusCode: 400 });
    }
    const series = String(allocation.trnSeries || "").trim();
    return { vouNo: numericVoucher, ...(series ? { vouSer: series } : {}) };
  });
  const purchases = purchaseFilters.length
    ? await Purchase.find(tenantFilter(req, { isActive: { $ne: false }, $or: purchaseFilters })).session(session)
    : [];
  const debitNotes = imported || !purchases.length ? new Map() : await debitNotesByBill(req, partyCode, session);
  const purchasesByNumber = new Map();
  for (const purchase of purchases) {
    const matches = purchasesByNumber.get(purchase.vouNo) || [];
    matches.push(purchase);
    purchasesByNumber.set(purchase.vouNo, matches);
  }
  for (const allocation of allocations) {
    if (allocation.openingTransactionId) {
      const opening = await allocateOpening(req, allocation.openingTransactionId, allocation.allocatedAmount, 'Cr', req.body.partyCode || partyName, session, req.body.vDate);
      req.body.partyCode = opening.accountCode;
      reserved.push({ ...allocation, amount: opening.balanceAmount, previouslyAdjusted: opening.allocatedAmount });
      continue;
    }
    const filter = purchaseFilters[purchaseAllocations.indexOf(allocation)];
    const matches = filter._id
      ? purchases.filter((item) => filter._id.equals(item._id))
      : (purchasesByNumber.get(filter.vouNo) || []).filter((item) =>
        (!Object.hasOwn(filter, "vouSer") || item.vouSer === filter.vouSer));
    if (matches.length > 1) {
      throw reversalError("The purchase voucher reference is ambiguous. Select the voucher series and retry.");
    }
    const [purchase] = matches;
    if (!purchase) {
      throw Object.assign(new Error(`Purchase ${allocation.trnSeries}-${filter.vouNo ?? allocation.voucherNo} was not found.`), { statusCode: 404 });
    }
    const supplierCode = String(purchase.supplierCode || "").trim();
    const sameSupplier = !imported && partyCode && supplierCode
      ? supplierCode.toLowerCase() === partyCode.toLowerCase()
      : !partyName || String(purchase.supplierName || "").trim().toLowerCase() === partyName.trim().toLowerCase();
    if (!sameSupplier) {
      throw Object.assign(new Error("Every allocated purchase must belong to the selected supplier."), { statusCode: 400 });
    }
    const billAmount = Number(purchase.netAmt || 0);
    const alreadyAllocated = Number(purchase.paymentAllocated || 0);
    // A debit note entered after this payment must not block correcting it.
    const previous = previousAllocations.filter((item) => String(item.purchaseId) === String(purchase._id))
      .reduce((sum, item) => sum + Number(item.allocatedAmount || 0), 0);
    const unpaid = billAmount - alreadyAllocated;
    const pending = Math.min(unpaid, Math.max(unpaid - (debitNotes.get(billKey(purchase.vouSer, purchase.vouNo)) || 0), previous));
    if (allocation.allocatedAmount > pending + 0.01) {
      throw Object.assign(new Error(`Payment exceeds the pending amount for purchase ${purchase.vouSer}-${purchase.vouNo}.`), { statusCode: 409 });
    }
    const result = await purchase.constructor.updateOne(
      { _id: purchase._id, $expr: { $eq: [{ $ifNull: ["$paymentAllocated", 0] }, alreadyAllocated] } },
      { $inc: { paymentAllocated: allocation.allocatedAmount } },
      { session }
    );
    if (result.modifiedCount !== 1) {
      throw Object.assign(new Error("Purchase outstanding changed during payment. Please reload and retry."), { statusCode: 409 });
    }
    purchase.paymentAllocated = alreadyAllocated + allocation.allocatedAmount;
    reserved.push({
      ...allocation, purchaseId: purchase._id, amount: billAmount, previouslyAdjusted: alreadyAllocated,
      ...(allocation.purchaseId ? { trn: "PUR", trnSeries: String(purchase.vouSer || ""), voucherNo: String(purchase.vouNo) } : {}),
    });
  }
  return reserved;
};

const releasePaymentAllocations = async (req, allocations, session) => {
  const Purchase = getPurchaseModel();
  for (const allocation of allocations || []) {
    const amount = Number(allocation.allocatedAmount || 0);
    if (!Number.isFinite(amount) || amount < 0) throw reversalError("Invalid stored payment allocation.");
    if (!amount) continue;
    if (allocation.openingTransactionId) {
      await releaseOpening(allocation.openingTransactionId, amount, session, req.auth);
      continue;
    }
    if (!Purchase || !allocation.purchaseId) throw reversalError("The original purchase allocation requires reconciliation.");
    const result = await Purchase.updateOne(
      tenantFilter(req, { _id: allocation.purchaseId, paymentAllocated: { $gte: amount } }),
      { $inc: { paymentAllocated: -amount } },
      { session },
    );
    if (result.modifiedCount !== 1) throw reversalError("The purchase allocation is missing or insufficient. Reconcile the payment before reversal.");
  }
};
/* ==========================
CONTRA SCHEMA
========================== */

/* ==========================
   CONTRA SCHEMA
========================== */

const contraSchema =
  new mongoose.Schema(
    {
      manualNumber: Boolean,
      requestFingerprint: String,
      distributorId: {
        type: String,
        default: "",
        trim: true,
      },

      firmId: {
        type: String,
        default: "",
        trim: true,
      },

      transactionDate: {
        type: String,
        default: "",
      },

      tranVNo: {
        type: Number,
        default: 0,
      },

      transactionType: {
        type: String,
        default: "",
        trim: true,
      },

      amount: {
        type: Number,
        default: 0,
      },

      // Money moves from the credit account to the debit account.
      debitAccountCode: { type: String, default: "", trim: true },
      debitAccountName: { type: String, default: "", trim: true },
      creditAccountCode: { type: String, default: "", trim: true },
      creditAccountName: { type: String, default: "", trim: true },

      narration: {
        type: String,
        default: "",
        trim: true,
      },

      companyId: {
        type: String,
        default: "",
      },

      companyName: {
        type: String,
        default: "",
      },

      status: {
        type: String,
        default: "ACTIVE",
      },
    },
    {
      timestamps: true,
      collection: "T_Contra",
    }
  );

const Contra =
  mongoose.models.T_Contra ||
  mongoose.model(
    "T_Contra",
    contraSchema
  );
contraSchema.index({ distributorId: 1, firmId: 1, tranVNo: 1 }, { unique: true });
contraSchema.index({ distributorId: 1, firmId: 1, status: 1, transactionDate: -1, tranVNo: -1 });

    /* ==========================
   COLLECTION VOUCHER SCHEMA
========================== */

/* ==========================
   COLLECTION VOUCHER SCHEMA
========================== */

const collectionVoucherSchema =
  new mongoose.Schema(
    {
      manualNumber: Boolean,
      requestFingerprint: String,
      distributorId: {
        type: String,
        default: "",
        trim: true,
      },

      firmId: {
        type: String,
        default: "",
        trim: true,
      },

      collectionDate: {
        type: String,
        default: "",
      },

      colVNo: {
        type: Number,
        default: 0,
      },

      collectionType: {
        type: String,
        default: "",
        trim: true,
      },

      narration: {
        type: String,
        default: "",
        trim: true,
      },

      totalCollectionAmount: {
        type: Number,
        default: 0,
      },

      partyAccountCode: { type: String, default: "", trim: true },
      cashAccountCode: { type: String, default: "", trim: true },
      bankAccountCode: { type: String, default: "", trim: true },

      totalCashCollection: {
        type: Number,
        default: 0,
      },

      totalChequeCollection: {
        type: Number,
        default: 0,
      },

      totalOnlineCollection: { type: Number, default: 0 },

      totalBills: {
        type: Number,
        default: 0,
      },

      bills: [
        {
          billSeries: {
            type: String,
            default: "",
          },

          billNo: {
            type: String,
            default: "",
          },

          billDate: {
            type: String,
            default: "",
          },

          partyCode: {
            type: String,
            default: "",
          },

          partyName: {
            type: String,
            default: "",
          },

          billAmt: {
            type: Number,
            default: 0,
          },

          oldCollection: {
            type: Number,
            default: 0,
          },

          balance: {
            type: Number,
            default: 0,
          },

          collectionAmt: {
            type: Number,
            default: 0,
          },

          discount: {
            type: Number,
            default: 0,
          },

          recSeries: {
            type: String,
            default: "",
          },

          recVNo: {
            type: String,
            default: "",
          },

          receiptId: { type: String, default: "" },
          receiptMode: { type: String, default: "" },
          salesmanCode: { type: String, default: "" },
          salesmanName: { type: String, default: "" },
        },
      ],

      companyId: {
        type: String,
        default: "",
      },

      companyName: {
        type: String,
        default: "",
      },

      status: {
        type: String,
        default: "ACTIVE",
      },
    },
    {
      timestamps: true,
      collection: "T_CollectionVoucher",
    }
  );

const CollectionVoucher =
  mongoose.models.T_CollectionVoucher ||
  mongoose.model(
    "T_CollectionVoucher",
    collectionVoucherSchema
  );
collectionVoucherSchema.index({ distributorId: 1, firmId: 1, colVNo: 1 }, { unique: true });
collectionVoucherSchema.index({ distributorId: 1, firmId: 1, status: 1, collectionDate: -1, colVNo: -1 });



    

//         const SalesInvoice =
//   mongoose.models.T_Sal_Header ||
//   mongoose.model(
//     "T_Sal_Header",
//     new mongoose.Schema({}, {
//       strict: false,
//       collection: "T_Sal_Header"
//     })
//   );

/* ==========================
   PAYMENT VOUCHER API
========================== */
const paymentError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

const paymentFinancialYear = (vDate) => {
  try { return financialYearFor(String(vDate || "")); } catch { throw paymentError("Enter a valid voucher date."); }
};

// Payments saved before this field existed are placed by their voucher date.
const paymentNumberScope = (vDate, vSeries) => {
  const financialYear = paymentFinancialYear(vDate);
  const start = Number(financialYear.slice(0, 4));
  return {
    vSeries: vSeries || { $in: ["", null] },
    $or: [{ financialYear }, { financialYear: null, vDate: { $gte: `${start}-04-01`, $lt: `${start + 1}-04-01` } }],
  };
};

// A named series restarts each financial year. Payments without a series keep
// the numbering they already had, which carries on from the last one saved.
const lastPaymentNumber = async (req, vDate, vSeries, session = null) => {
  const filter = vSeries ? paymentNumberScope(vDate, vSeries) : { vSeries: { $in: ["", null] } };
  const last = await Payment.findOne(tenantFilter(req, { ...filter, manualNumber: { $ne: true } })).sort({ vNo: -1 }).select({ vNo: 1 }).session(session).lean();
  return Number(last?.vNo || 0);
};

const paymentNumbersFrom = (req, vDate, vSeries, session = null) => async (number) =>
  (await Payment.find(tenantFilter(req, { ...paymentNumberScope(vDate, vSeries), vNo: { $gte: number } }))
    .sort({ vNo: 1 }).select("vNo").session(session).lean()).map((row) => row.vNo);

const requireOpenPaymentPeriod = (req, dates, session) => requireOpenVoucherPeriod(req, dates, session, "payment");

// Desktop Import replays vouchers that were already posted elsewhere, so their
// accounts stay exactly as the workbook has them.
const readPaymentRequest = async (req, session) => {
  const { body } = req;
  const amount = paymentAmountFromBody(body);
  if (!String(body.partyName || "").trim() || !String(body.bankCash || "").trim() || !String(body.vDate || "").trim()) {
    throw paymentError("Voucher date, supplier/account and bank/cash account are required.");
  }
  paymentFinancialYear(body.vDate);
  if (body._desktopImport !== true && body.clearingDate && String(body.clearingDate) < String(body.vDate)) {
    throw paymentError("The clearing date cannot be before the voucher date.");
  }
  const incomingAllocations = normalizePaymentAllocations(body);
  const requestedAdjustments = normalizePaymentAdjustments(body);
  const settlementAmount = paymentSettlementAmount(amount, requestedAdjustments);
  const allocated = incomingAllocations.reduce((sum, item) => sum + item.allocatedAmount, 0);
  if (!(allocated <= settlementAmount + 0.001)) throw paymentError(requestedAdjustments.length
    ? "Bill allocations cannot exceed the settlement amount."
    : "Bill allocations cannot exceed the payment amount.");
  return {
    amount, incomingAllocations, settlementAmount,
    resolveAccounts: async () => {
      // An authorized import may hold accounts that no longer exist, so an
      // unmatched one keeps its recorded name instead of being refused.
      if (body._desktopImport === true) return {
        partyCode: String(body.partyCode || body.partyId || ""), partyName: String(body.partyName).trim(),
        bankCash: await postingLedgerCode(req.auth, body.bankCash, session), bankCashName: "", bankCashGroup: "", adjustments: [],
      };
      const party = await resolvePaymentAccount(req.auth, body.partyCode || body.partyId || body.partyName, "beneficiary", session);
      const source = await resolvePaymentAccount(req.auth, body.bankCash, "source", session);
      const adjustments = [];
      for (const row of requestedAdjustments) {
        const account = await resolvePaymentAccount(req.auth, row.accountCode, "adjustment", session);
        if (account.accountCode === party.accountCode) throw paymentError("The party cannot also be an adjustment account.");
        if (adjustments.some((item) => item.accountCode === account.accountCode)) throw paymentError("Select two different adjustment accounts.");
        adjustments.push({ accountCode: account.accountCode, accountName: account.accountName, amount: row.amount, drCr: row.drCr });
      }
      return {
        partyCode: party.accountCode, partyName: party.accountName, bankCash: source.accountCode,
        bankCashName: source.accountName, bankCashGroup: source.accountGroup, adjustments,
      };
    },
  };
};

const paymentDetails = (body) => ({
  narration: String(body.narration || body.narr || ""), reference: String(body.reference || body.chqNo || ""),
  chequeNo: String(body.chequeNo || body.chqNo || ""), chequeDate: String(body.chequeDate || body.chqDate || ""),
  clearingDate: String(body.clearingDate || ""), partyBankName: String(body.partyBankName || ""),
  bankAccountNo: String(body.bankAccountNo || ""),
});

// While the older one-number-per-firm index is still on a database, a series
// number would later block the same number for payments without a series.
let paymentSeriesReady = false;
const requirePaymentSeriesIndex = async (vSeries) => {
  if (!vSeries || paymentSeriesReady) return;
  const uniqueKeys = (await Payment.collection.indexes()).filter((index) => index.unique).map((index) => Object.keys(index.key).join());
  paymentSeriesReady = uniqueKeys.includes(Object.keys(PAYMENT_NUMBER_INDEX).join()) && !uniqueKeys.includes("distributorId,firmId,vNo");
  if (!paymentSeriesReady) throw paymentError("Payment voucher series are not switched on for this database yet. Leave Voucher Series blank.", 409);
};

const paymentNumberTaken = "This payment number is already used in this series and financial year.";

router.get(
  "/payment/next-no",
  securityRouter.authorizeRequest("TRANSACTIONS", "PAYMENT", "view"),
  async (req, res) => {
    try {
      const vDate = String(req.query.vDate || "") || businessDateIST();
      const vSeries = normalizePaymentSeries(req.query.vSeries);
      const nextNo = await previewVoucherNumber(req.auth, {
        counter: { documentType: "PAYMENT", series: vSeries, documentDate: vDate },
        takenFrom: paymentNumbersFrom(req, vDate, vSeries), minimumValue: await lastPaymentNumber(req, vDate, vSeries),
      });
      return res.json({ success: true, nextNo });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "Payment number could not be loaded." });
    }
  }
);

router.get(
  "/payment/accounts",
  securityRouter.authorizeRequest("TRANSACTIONS", "PAYMENT", "view"),
  async (req, res) => {
    try {
      const data = await searchPaymentAccounts(req.auth, { purpose: String(req.query.purpose || ""), search: req.query.search });
      return res.json({ success: true, data });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "Accounts could not be loaded." });
    }
  }
);

router.get(
  "/payment/series",
  securityRouter.authorizeRequest("TRANSACTIONS", "PAYMENT", "view"),
  async (req, res) => {
    try {
      const data = await Payment.distinct("vSeries", tenantFilter(req, { vSeries: { $nin: ["", null] } }));
      return res.json({ success: true, data: data.sort() });
    } catch {
      return res.status(500).json({ success: false, message: "Payment series could not be loaded." });
    }
  }
);

router.get(
  "/payment/pending-bills",
  securityRouter.authorizeRequest("TRANSACTIONS", "PAYMENT", "view"),
  async (req, res) => {
    try {
      const party = await resolvePaymentAccount(req.auth, req.query.partyCode, "beneficiary");
      const sameText = (value) => new RegExp(`^\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i");
      const [purchases, debitNotes, openings] = await Promise.all([
        getPurchaseModel().find(tenantFilter(req, {
          isActive: { $ne: false },
          $or: [{ supplierCode: sameText(party.accountCode) }, { supplierCode: { $in: ["", null] }, supplierName: sameText(party.accountName) }],
        })).select("vouSer vouNo invoiceDate netAmt paymentAllocated").sort({ invoiceDate: 1, vouNo: 1 }).lean(),
        debitNotesByBill(req, party.accountCode),
        openingOutstanding(req, "Cr"),
      ]);
      const data = [
        ...openingBillRows(openings).filter((row) => String(row.partyCode).toLowerCase() === party.accountCode.toLowerCase()).map((row) => ({
          openingTransactionId: row.openingTransactionId, trn: row.transactionType, trnSeries: row.billSeries || "",
          voucherNo: String(row.billNo ?? ""), billDate: row.trnDate || "", amount: row.amount, previouslyAdjusted: row.adjusted, balance: row.balance,
        })),
        ...purchases.map((row) => {
          const adjusted = Number(row.paymentAllocated || 0) + (debitNotes.get(billKey(row.vouSer, row.vouNo)) || 0);
          return {
            purchaseId: String(row._id), trn: "PUR", trnSeries: row.vouSer || "", voucherNo: String(row.vouNo), billDate: row.invoiceDate || "",
            amount: Number(row.netAmt || 0), previouslyAdjusted: Math.round(adjusted * 100) / 100, balance: Math.round((Number(row.netAmt || 0) - adjusted) * 100) / 100,
          };
        }),
      ].filter((row) => row.balance > 0);
      return res.json({ success: true, party, data });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "Pending bills could not be loaded." });
    }
  }
);

router.get(
  "/payment",
  securityRouter.authorizeRequest("TRANSACTIONS", "PAYMENT", "view"),
  async (req, res) => {
    const payments = await Payment.find(tenantFilter(req, { status: { $ne: "REVERSED" } })).sort({ vDate: -1, vNo: -1 }).lean();
    return res.json({ success: true, data: payments });
  }
);

// One page of the Payment list. GET /payment keeps answering with every payment.
router.get(
  "/payment/list",
  securityRouter.authorizeRequest("TRANSACTIONS", "PAYMENT", "view"),
  async (req, res) => {
    try {
      const { query } = req, type = String(query.paymentType || "").trim().toLowerCase();
      const cash = { $regexMatch: { input: { $trim: { input: { $cond: [{ $gt: ["$bankCashGroup", ""] }, "$bankCashGroup", { $ifNull: ["$bankCash", ""] }] } } }, regex: "^cash", options: "i" } };
      const result = await pagedList(Payment, {
        query, sort: { vDate: -1, vNo: -1 },
        match: tenantFilter(req, every(
          listStatusFilter(query.status), dateRange("vDate", query), contains("partyName", query.party),
          type === "cheque" ? { chequeNo: { $nin: ["", null] } } : type === "cash" ? { $expr: cash } : type === "bank" ? { $expr: { $not: [cash] } } : null,
          searchAcross(query.search, ["$vNo", { $concat: [{ $ifNull: ["$vSeries", ""] }, "-", { $toString: { $ifNull: ["$vNo", ""] } }] }, "$vDate", "$partyName", "$partyCode", "$amount", "$settlementAmount", "$bankCashName", "$bankCash", "$chequeNo", "$partyBankName", "$bankAccountNo", "$narration"]),
        )),
        sums: {
          debit: { $sum: { $cond: [{ $eq: ["$status", "REVERSED"] }, 0, { $ifNull: ["$settlementAmount", "$amount"] }] } },
          credit: { $sum: { $cond: [{ $eq: ["$status", "REVERSED"] }, 0, "$amount"] } },
          cash: countWhen(cash), today: countWhen({ $eq: ["$vDate", businessDateIST()] }),
        },
      });
      return res.json({ success: true, ...result });
    } catch (error) {
      console.error("Payment list error:", error);
      return res.status(500).json({ success: false, message: "The payment list could not be loaded." });
    }
  }
);

router.post(
  "/payment",
  securityRouter.authorizeRequest("TRANSACTIONS", "PAYMENT", "add"),
  async (req, res) => {
    const session = await mongoose.startSession();
    const idempotencyKey = String(req.get("Idempotency-Key") || req.body.idempotencyKey || "").trim();
    try {
      let saved;
      let replayed = false;
      requireRequestKey(req);
      await session.withTransaction(async () => {
        const { amount, incomingAllocations, settlementAmount, resolveAccounts } = await readPaymentRequest(req, session);
        const payloadFingerprint = paymentPayloadFingerprint(req.body, amount, incomingAllocations);
        if (idempotencyKey) {
          const duplicate = await Payment.findOne(tenantFilter(req, { idempotencyKey })).lean();
          if (duplicate) {
            if (String(duplicate.payloadFingerprint || "") && duplicate.payloadFingerprint !== payloadFingerprint) {
              throw Object.assign(new Error("The Idempotency-Key was already used with a different payment payload."), { statusCode: 409 });
            }
            if (!duplicate.payloadFingerprint) {
              await Payment.updateOne(tenantFilter(req, { _id: duplicate._id, payloadFingerprint: "" }), { $set: { payloadFingerprint } });
            }
            saved = duplicate;
            replayed = true;
            return;
          }
        }
        const vDate = String(req.body.vDate);
        const vSeries = normalizePaymentSeries(req.body.vSeries);
        await requirePaymentSeriesIndex(vSeries);
        await requireOpenPaymentPeriod(req, [vDate], session);
        const accounts = await resolveAccounts();
        // The opening-bill allocation may fill in the code of an imported party.
        req.body.partyCode = accounts.partyCode;
        const allocations = await reservePaymentAllocations(req, incomingAllocations, accounts.partyName, session);
        const partyCode = String(req.body.partyCode || "");
        const requestedDesktopNo = Number(req.body.vNo || 0);
        const importedNo = req.body._desktopImport === true && requestedDesktopNo > 0;
        if (importedNo && await Payment.exists(tenantFilter(req, { vNo: requestedDesktopNo, ...paymentNumberScope(vDate, vSeries) })).session(session)) {
          throw paymentError(paymentNumberTaken, 409);
        }
        const minimumValue = importedNo ? 0 : await lastPaymentNumber(req, vDate, vSeries, session);
        const { number: vNo, manualNumber } = importedNo ? { number: requestedDesktopNo }
          : req.body._desktopImport === true ? { number: await nextDocumentNumber({
            distributorId: req.auth.distributorId, firmId: req.auth.firmId,
            documentType: "PAYMENT", series: vSeries, documentDate: vDate, session, minimumValue,
          }) }
          : await assignVoucherNumber(req.auth, {
            voucher: "payment", value: req.body.vNo, session, minimumValue,
            counter: { documentType: "PAYMENT", series: vSeries, documentDate: vDate },
            takenFrom: paymentNumbersFrom(req, vDate, vSeries, session),
          });
        [saved] = await Payment.create([{
          distributorId: req.auth.distributorId, firmId: req.auth.firmId,
          vDate, vNo, manualNumber, vSeries, financialYear: paymentFinancialYear(vDate),
          ...accounts, partyCode, amount, settlementAmount, ...paymentDetails(req.body),
          allocations, idempotencyKey, payloadFingerprint,
        }], { session });
        await postBalancedJournal({
          distributorId: req.auth.distributorId, firmId: req.auth.firmId,
          sourceType: "PAYMENT", sourceId: String(saved._id), documentNo: String(vNo),
          documentDate: vDate, createdBy: req.auth.userId,
          lines: paymentJournalLines(saved, saved.narration || "Payment"),
        }, session);
        await writeAuditEvent(req, { entityType: "PAYMENT", entityId: String(saved._id), action: "CREATE", after: saved.toObject() }, session);
      });
      return res.status(replayed ? 200 : 201).json({ success: true, data: saved, ...(replayed ? { duplicate: true } : {}) });
    } catch (error) {
      // A repeated click can lose the race after the first one used up the bill,
      // so a 409 is also answered with the payment that was already saved.
      if ((error?.code === 11000 || error?.statusCode === 409) && idempotencyKey) {
        const duplicate = await Payment.findOne(tenantFilter(req, { idempotencyKey })).lean();
        if (duplicate) {
          let payloadFingerprint;
          try {
            const amount = paymentAmountFromBody(req.body);
            payloadFingerprint = paymentPayloadFingerprint(req.body, amount, normalizePaymentAllocations(req.body));
          } catch {}
          if (payloadFingerprint && String(duplicate.payloadFingerprint || "") && duplicate.payloadFingerprint !== payloadFingerprint) {
            return res.status(409).json({ success: false, message: "The Idempotency-Key was already used with a different payment payload." });
          }
          if (payloadFingerprint && !duplicate.payloadFingerprint) {
            await Payment.updateOne(tenantFilter(req, { _id: duplicate._id, payloadFingerprint: "" }), { $set: { payloadFingerprint } });
          }
          return res.status(200).json({ success: true, data: duplicate, duplicate: true });
        }
      }
      return res.status(error.statusCode || (error?.code === 11000 ? 409 : 500)).json({ success: false, message: error.statusCode ? error.message : error?.code === 11000 ? `${paymentNumberTaken} Please retry.` : "Payment could not be posted." });
    } finally {
      await session.endSession();
    }
  }
);

router.put(
  "/payment/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "PAYMENT", "edit"),
  async (req, res) => {
    const session = await mongoose.startSession();
    try {
      let updated;
      requireVoucherId(req.params.id, "payment");
      await session.withTransaction(async () => {
        const payment = await Payment.findOne(tenantFilter(req, { _id: req.params.id, status: "POSTED" })).session(session);
        if (!payment) throw Object.assign(new Error("Payment not found or already reversed."), { statusCode: 404 });
        requireCurrentVersion(req.body, payment, "payment");
        const before = payment.toObject();
        const vDate = String(req.body.vDate || payment.vDate);
        req.body.vDate = vDate;
        const { amount, incomingAllocations, settlementAmount, resolveAccounts } = await readPaymentRequest(req, session);
        await requireOpenPaymentPeriod(req, [payment.vDate, vDate], session);
        const accounts = await resolveAccounts();
        req.body.partyCode = accounts.partyCode;
        if (await Payment.exists(tenantFilter(req, {
          _id: { $ne: payment._id }, vNo: payment.vNo, ...paymentNumberScope(vDate, payment.vSeries),
        })).session(session)) throw paymentError(paymentNumberTaken, 409);
        await releasePaymentAllocations(req, payment.allocations, session);
        await reverseOpeningAwareJournal({
          distributorId: req.auth.distributorId, firmId: req.auth.firmId, sourceType: "PAYMENT", sourceId: String(payment._id),
          createdBy: req.auth.userId, documentDate: before.vDate, reason: req.body.reason || "Payment edit reversal", requirePostedJournal: true,
        }, payment.allocations, session);
        const allocations = await reservePaymentAllocations(req, incomingAllocations, accounts.partyName, session, before.allocations);
        Object.assign(payment, {
          vDate, financialYear: paymentFinancialYear(vDate), ...accounts, partyCode: String(req.body.partyCode || ""),
          amount, settlementAmount, ...paymentDetails(req.body), allocations,
        });
        payment.editHistory.push({ changedAt: new Date(), changedBy: req.auth.userId, reason: String(req.body.reason || "Payment corrected"), snapshot: before });
        updated = await payment.save({ session });
        await postBalancedJournal({
          distributorId: req.auth.distributorId, firmId: req.auth.firmId, sourceType: "PAYMENT", sourceId: String(payment._id),
          documentNo: String(payment.vNo), documentDate: payment.vDate, createdBy: req.auth.userId,
          lines: paymentJournalLines(payment, payment.narration || "Payment repost"),
        }, session);
        await writeAuditEvent(req, { entityType: "PAYMENT", entityId: String(payment._id), action: "EDIT_REPOST", reason: req.body.reason || "Payment corrected", before, after: updated.toObject() }, session);
      });
      return res.json({ success: true, data: updated });
    } catch (error) {
      return res.status(error.statusCode || (error?.code === 11000 ? 409 : 500)).json({ success: false, message: error.statusCode ? error.message : error?.code === 11000 ? paymentNumberTaken : "Payment edit/repost failed." });
    } finally {
      await session.endSession();
    }
  }
);

router.delete(
  "/payment/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "PAYMENT", "delete"),
  async (req, res) => {
    const session = await mongoose.startSession();
    try {
      let payment;
      requireVoucherId(req.params.id, "payment");
      await session.withTransaction(async () => {
        payment = await Payment.findOne(tenantFilter(req, { _id: req.params.id, status: "POSTED" })).session(session);
        if (!payment) throw Object.assign(new Error("Payment not found or already reversed."), { statusCode: 404 });
        const before = payment.toObject();
        await requireOpenPaymentPeriod(req, [payment.vDate], session);
        await requireUnreconciled(req, { sourceType: "PAYMENT", sourceId: payment._id, label: "payment" }, session);
        await releasePaymentAllocations(req, payment.allocations, session);
        await reverseOpeningAwareJournal({
          distributorId: req.auth.distributorId, firmId: req.auth.firmId, sourceType: "PAYMENT", sourceId: String(payment._id),
          createdBy: req.auth.userId, documentDate: payment.vDate, reason: req.body?.reason || "Payment cancellation", requirePostedJournal: true,
        }, payment.allocations, session);
        payment.status = "REVERSED"; payment.reversedAt = new Date(); payment.reversedBy = req.auth.userId;
        payment.reversalReason = String(req.body?.reason || "Payment cancelled by user");
        await payment.save({ session });
        await writeAuditEvent(req, { entityType: "PAYMENT", entityId: String(payment._id), action: "REVERSE", reason: payment.reversalReason, before, after: payment.toObject() }, session);
      });
      return res.json({ success: true, message: "Payment cancelled and reversed successfully." });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "Payment cancellation failed." });
    } finally {
      await session.endSession();
    }
  }
);

/* ==========================
   SAVE RECEIPT
========================== */

// Older receipts carry no financialYear; their receiptDate decides it. One
// without a readable date could belong to any year, so it always counts.
function receiptYearScope(receiptDate) {
  let financialYear;
  // An imported legacy receipt may have no usable date; compare it with every year, as before.
  try { financialYear = financialYearFor(receiptDate); } catch { return { filter: {} }; }
  const start = Number(financialYear.slice(0, 4));
  return { financialYear, filter: { $or: [
    { financialYear },
    { financialYear: null, receiptDate: { $gte: `${start}-04-01`, $lt: `${start + 1}-04-01` } },
    { financialYear: null, receiptDate: { $not: /^\d{4}-\d{2}-\d{2}/ } },
  ] } };
}

// Uses the counter's number unless Settle Load, an import or an edit already
// took it in this year and series; then moves on to the next free number.
async function firstFreeReceiptNumber(options, number) {
  return firstFreeNumber(number, await receiptNumbersFrom(options, number));
}

// Numbers in use in a receipt series, whichever field holds it: Settle Load
// keeps the sales series in billSeries and its own series in receiptSeries.
async function receiptNumbersFrom(options, number) {
  const series = [...new Set([options.billSeries ?? null, options.series].filter((value) => value !== undefined))];
  return (await Receipt.find({
    distributorId: options.distributorId, firmId: options.firmId, rno: { $gte: number },
    $and: [
      { $or: [{ billSeries: { $in: series } }, ...(options.series ? [{ receiptSeries: options.series }] : [])] },
      receiptYearScope(options.documentDate).filter,
    ],
  }).sort({ rno: 1 }).select("rno").session(options.session || null).lean()).map((row) => row.rno);
}

async function nextFreeReceiptNumber(options) {
  const number = await nextDocumentNumber(options);
  const free = await firstFreeReceiptNumber(options, number);
  return free === number ? number : nextDocumentNumber({ ...options, minimumValue: free - 1 });
}

// The number a direct receipt would get now. Nothing is reserved: the number
// returned by the save is the voucher's number if another user saves first.
async function previewReceiptNumber({ distributorId, firmId }, { receiptDate, series: requested }) {
  const series = requested || DEFAULT_RECEIPT_SERIES;
  const options = { distributorId, firmId, documentType: "RECEIPT", series, billSeries: series, documentDate: receiptDate };
  return firstFreeReceiptNumber(options, await lastIssuedNumber(options) + 1);
}

async function resolveAccountDefaultPaymentMode(req, bankCash) {
  const accountKey = String(bankCash || "").trim();
  if (!accountKey) return "";
  const escaped = accountKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^\\s*${escaped}\\s*$`, "i");
  const account = await mongoose.connection.collection("Mas_OtherAccount").findOne({
    distributorId: req.auth.distributorId,
    firmId: req.auth.firmId,
    isActive: { $ne: false },
    accountGroup: /^\s*bank\s+accounts?\s*$/i,
    $or: [{ accountCode: pattern }, { accountName: pattern }],
  }, { projection: { defaultPaymentMode: 1 } });
  return normalizePaymentMode(account?.defaultPaymentMode);
}

// Receipts were always listed under REC when no other series was recorded.
const DEFAULT_RECEIPT_SERIES = "REC";

const requireReceiptBank = async (req, bankCash, session) => {
  if (/^cash$/i.test(bankCash)) return;
  await resolvePaymentAccount(req.auth, await postingLedgerCode(req.auth, bankCash, session, { strict: true }), "source", session);
};

async function postReceipt(req, res, alternate = false) {
    const session = await mongoose.startSession();
    const input = req.body || {};
    let body = input;
    let payloadFingerprint = "";
    const idempotencyKey = String(req.headers["idempotency-key"] || input.idempotencyKey || "").trim();
    const sendReceipt = (status, receipt) => res.status(status).json({
      success: true,
      ...(status === 200 ? { idempotent: true } : {}),
      ...(alternate ? { message: "Receipt saved successfully", receipt } : { data: receipt }),
    });
    try {
      if (idempotencyKey.length < 16 || idempotencyKey.length > 200) {
        return res.status(400).json({ success: false, message: "A stable Idempotency-Key is required." });
      }

      if (alternate) {
        const billSeries = String(input.billSeries || "").trim();
        const billNo = String(input.billNo || "").trim();
        if (!billSeries || !billNo) {
          throw reversalError("Bill Series and Bill No are required", 400);
        }
        body = {
          billSeries, billNo,
          receiptDate: input.receiptDate || businessDateIST(),
          receiptSeries: input.receiptSeries || "RC",
          receiptSource: "DIRECT",
          bankCash: input.bankCash || input.bankCode,
          bankCode: input.bankCode,
          salesman: input.salesman,
          narration: input.narration,
          loadSeries: input.loadSeries, loadNo: input.loadNo, docketNo: input.docketNo,
          receiptMode: input.receiptMode || input.paymentMode,
          drawerBankName: input.drawerBankName || input.drawerBank,
          upiId: input.upiId, transactionNo: input.transactionNo,
          chequeNo: input.chequeNo, chequeDate: input.chequeDate, micr: input.micr,
          receiptAmount: input.receiptAmount,
          receiptBills: [{ trnSeries: billSeries, trnNo: billNo, nowAdjust: input.receiptAmount, remark: input.narration }],
        };
      }
      if (!alternate && body._desktopImport !== true) {
        // A receipt is numbered in its own series, not in that of the bills it
        // settles; those stay on receiptBills. Both header fields hold the
        // receipt's series, so the unique number index covers it.
        const series = Object.hasOwn(body, "receiptSeries")
          ? normalizePaymentSeries(body.receiptSeries) : String(body.billSeries || "").trim();
        body.receiptSeries = body.billSeries = series || DEFAULT_RECEIPT_SERIES;
      }
      const incoming = Array.isArray(body.receiptBills) ? body.receiptBills : Array.isArray(body.items) ? body.items : [];
      const bills = incoming.map((item) => ({
        ...(item.openingTransactionId ? { openingTransactionId: String(item.openingTransactionId) } : {}),
        trnSeries: String(item.trnSeries ?? item.billSeries ?? item.BillSeries ?? "").trim(),
        trnNo: String(item.trnNo ?? item.billNo ?? item.BillNo ?? "").trim(),
        trnDate: String(item.trnDate ?? item.billDate ?? ""),
        nowAdjust: Number(item.nowAdjust || 0),
        discAmt: Number(item.discAmt ?? item.discAmount ?? 0),
        remark: String(item.remark || "").trim(),
      })).filter((item) => item.nowAdjust > 0 || item.discAmt > 0);

      if (bills.some((item) => !item.trnNo || item.nowAdjust < 0 || item.discAmt < 0)) {
        return res.status(400).json({ success: false, message: "Each bill allocation must have a valid bill number and non-negative values." });
      }
      const receiptAmount = Number(body.receiptAmount || 0);
      const cashAllocated = bills.reduce((sum, item) => sum + item.nowAdjust, 0);
      const discountTotal = bills.reduce((sum, item) => sum + item.discAmt, 0);
      const bankCash = String(body.bankCash || "").trim();
      const isCashReceipt = /^cash$/i.test(bankCash);
      const rawRequestedReceiptMode = String(body.receiptMode || body.paymentMode || "").trim();
      const requestedReceiptMode = normalizePaymentMode(rawRequestedReceiptMode);
      if (rawRequestedReceiptMode && !requestedReceiptMode) {
        return res.status(400).json({ success: false, message: "Unsupported payment mode." });
      }
      const accountDefaultMode = isCashReceipt ? "" : await resolveAccountDefaultPaymentMode(req, bankCash);
      const receiptMode = isCashReceipt
        ? "Cash"
        : requestedReceiptMode || accountDefaultMode || "Cheque";
      if (!bankCash) {
        return res.status(400).json({ success: false, message: "Cash or Bank account is required." });
      }
      if (isChequePaymentMode(receiptMode) && !String(body.chequeNo || "").trim()) {
        return res.status(400).json({ success: false, message: "Cheque number is required for a bank receipt." });
      }
      if (!alternate && !String(body.partyId || body.partyName || "").trim()) {
        return res.status(400).json({ success: false, message: "Party is required for a receipt." });
      }
      if (!Number.isFinite(receiptAmount) || receiptAmount <= 0 || cashAllocated > receiptAmount + 0.01) {
        return res.status(400).json({ success: false, message: "Receipt amount must be positive and at least the cash allocated to bills." });
      }
      const unadjustedAmount = Number(Math.max(receiptAmount - cashAllocated, 0).toFixed(2));
      payloadFingerprint = receiptPayloadFingerprint(body, receiptAmount, receiptMode, bankCash, bills);
      const existing = await Receipt.findOne(tenantFilter(req, { idempotencyKey })).lean();
      if (existing) {
        if (String(existing.payloadFingerprint || "") && existing.payloadFingerprint !== payloadFingerprint) {
          return res.status(409).json({ success: false, message: "The Idempotency-Key was already used with a different receipt payload." });
        }
        if (!existing.payloadFingerprint) {
          await Receipt.updateOne(tenantFilter(req, { _id: existing._id, payloadFingerprint: "" }), { $set: { payloadFingerprint } });
        }
        return sendReceipt(200, existing);
      }

      let savedReceipt;
      let replayed = false;
      await session.withTransaction(async () => {
        if (alternate) {
          savedReceipt = await Receipt.findOne(tenantFilter(req, { idempotencyKey })).session(session);
          if (savedReceipt) {
            replayed = true;
            return;
          }
        }
        if (body._desktopImport !== true) requireVoucherDate(body.receiptDate);
        await requireOpenVoucherPeriod(req, [String(body.receiptDate || "")], session, "receipt");
        const sales = mongoose.connection.collection("T_Sal_Header");
        const salesBills = bills.filter((bill) => !bill.openingTransactionId);
        const salesFilterFor = (bill) => {
          const billFilter = tenantFilter(req, {
            BillNo: Number.isFinite(Number(bill.trnNo)) ? Number(bill.trnNo) : bill.trnNo,
            ...(body._desktopImport === true ? { BillSeries: bill.trnSeries } : {}),
            ...(alternate ? { isActive: true, IsBillCancelled: { $ne: true } } : {}),
          });
          if (body._desktopImport === true && bill.trnDate) billFilter.BillDate = bill.trnDate;
          if (body._desktopImport !== true && bill.trnSeries) billFilter.BillSeries = bill.trnSeries;
          return billFilter;
        };
        const salesFilters = salesBills.map(salesFilterFor);
        // The customer is settled first, by account code, so that every bill can
        // be checked against it before any balance changes.
        if (!alternate && body._desktopImport !== true) {
          body.partyId = await requirePostingAccount(req.auth, body.partyId || body.partyName, session, { label: "party" });
        }
        const checkBill = alternate ? null : await receiptBillCheck(req, body.partyId || body.partyName, session, { imported: body._desktopImport === true });
        const invoices = salesFilters.length
          ? await sales.find({ $or: salesFilters }, { session, projection: { ...receiptBillFields, NetAmount: 1, BillAmount: 1, SalesmanName: 1, receiptAllocated: 1, BillNo: 1, BillSeries: 1 } }).toArray()
          : [];
        const invoicesByNumber = new Map();
        for (const invoice of invoices) {
          const matches = invoicesByNumber.get(invoice.BillNo) || [];
          matches.push(invoice);
          invoicesByNumber.set(invoice.BillNo, matches);
        }
        const priorFilter = tenantFilter(req, { status: { $ne: "REVERSED" }, receiptBills: { $elemMatch: { $or: salesBills.map((bill) => ({ trnSeries: bill.trnSeries, trnNo: bill.trnNo })) } } });
        const returnedCheques = salesBills.length
          ? await bouncedReceiptIds(req.auth, (await Receipt.find(priorFilter).select("_id").session(session).lean()).map((row) => row._id), session) : [];
        const priorAllocations = salesBills.length ? await Receipt.aggregate([
          { $match: { ...priorFilter, ...(returnedCheques.length ? { _id: { $nin: returnedCheques } } : {}) } },
          { $unwind: "$receiptBills" },
          { $match: { $or: salesBills.map((bill) => ({ "receiptBills.trnSeries": bill.trnSeries, "receiptBills.trnNo": bill.trnNo })), "receiptBills.openingTransactionId": { $in: [null, ""] } } },
          { $group: { _id: { series: "$receiptBills.trnSeries", no: "$receiptBills.trnNo" }, total: { $sum: {
            $cond: [
              { $eq: ["$receiptBills.legacyOverAllocation", true] },
              { $ifNull: ["$receiptBills.appliedAmount", 0] },
              { $add: ["$receiptBills.nowAdjust", "$receiptBills.discAmt"] },
            ],
          } } } },
        ]).session(session) : [];
        const priorByBill = new Map(priorAllocations.map((row) => [JSON.stringify([row._id.series, row._id.no]), Number(row.total || 0)]));
        for (const bill of bills) {
          if (bill.openingTransactionId) {
            const opening = await allocateOpening(req, bill.openingTransactionId, bill.nowAdjust + bill.discAmt, 'Dr', body.partyId || body.partyName, session, body.receiptDate);
            body.partyId = opening.accountCode;
            bill.trnSeries = opening.transactionSeries;
            bill.trnNo = opening.transactionNo;
            bill.trnDate = opening.date;
            continue;
          }
          // A blank desktop series is a real legacy series, not a wildcard.
          // Match the same fields as the original lookup, including its date.
          const billFilter = salesFilterFor(bill);
          const matches = (invoicesByNumber.get(billFilter.BillNo) || []).filter((item) =>
            (!Object.hasOwn(billFilter, "BillSeries") || item.BillSeries === billFilter.BillSeries) &&
            (!Object.hasOwn(billFilter, "BillDate") || item.BillDate === billFilter.BillDate));
          if (matches.length > 1) {
            throw reversalError("The sales bill reference is ambiguous. Select the bill series and date and retry.");
          }
          const [invoice] = matches;
          if (!invoice && body._desktopImport === true) {
            // Desktop exports can contain receipts for bills from an older
            // period that is outside the selected Sales export. Retain the
            // allocation for audit/history, but never mutate an unrelated
            // current-period bill balance.
            bill.legacyUnmatched = true;
            continue;
          }
          if (!invoice) throw Object.assign(new Error(`Sales bill ${bill.trnSeries}-${bill.trnNo} was not found in this firm.`), { statusCode: 404 });
          if (checkBill) await checkBill(invoice, bill);

          if (alternate) {
            const partyId = String(invoice.partyCode || invoice.PartyCode || invoice.AccountCode || "").trim();
            if (!partyId) throw reversalError("The sales bill does not identify a customer.");
            if (await Receipt.exists(tenantFilter(req, {
              $or: [{ billSeries: body.billSeries, billNo: body.billNo }, {
                "receiptBills.0.trnSeries": body.billSeries, "receiptBills.0.trnNo": body.billNo,
                "receiptBills.0.openingTransactionId": { $in: [null, ""] },
              }],
            })).session(session)) {
              throw reversalError("Receipt already saved for this bill.");
            }
            body.partyId = partyId;
            body.partyName = invoice.PartyName || "";
            body.billDate = invoice.BillDate || "";
            body.salesman ||= invoice.SalesmanName || "";
            bill.trnDate = body.billDate;
          }
          bill.salesInvoiceId = String(invoice._id);
          const legacyAllocated = priorByBill.get(JSON.stringify([bill.trnSeries, bill.trnNo])) || 0;
          const allocation = bill.nowAdjust + bill.discAmt;
          const amountField = Number(invoice.NetAmount ?? invoice.BillAmount ?? 0);
          // A desktop retry can follow a direct legacy receipt deletion, which
          // leaves this denormalized invoice value stale. Reconcile only the
          // desktop-import path from the active receipt documents; manual
          // receipt posting keeps its existing conservative behavior.
          const currentAllocated = body._desktopImport === true
            ? legacyAllocated
            : Math.max(Number(invoice.receiptAllocated || 0), legacyAllocated);

          await sales.updateOne(
            { _id: invoice._id },
            body._desktopImport === true
              ? { $set: { receiptAllocated: currentAllocated } }
              : { $max: { receiptAllocated: currentAllocated } },
            { session }
          );

          const availableAmount = Math.max(0, amountField - currentAllocated);
          if (body._desktopImport === true && allocation > availableAmount + 0.01) {
            bill.legacyOverAllocation = true;
            bill.appliedAmount = availableAmount;
            await sales.updateOne(
              { _id: invoice._id },
              { $set: { receiptAllocated: Math.min(amountField, currentAllocated + availableAmount) } },
              { session }
            );
            invoice.receiptAllocated = Math.min(amountField, currentAllocated + availableAmount);
            continue;
          }

          const reserved = await sales.updateOne(
  {
    _id: invoice._id,

    $expr: {
      $gte: [
        {
          $subtract: [
            amountField,
            {
              $ifNull: [
                "$receiptAllocated",
                currentAllocated
              ]
            }
          ]
        },
        allocation
      ]
    }
  },

  {
    $inc: {
      receiptAllocated: allocation
    }
  },

  {
    session
  }
);
          if (reserved.modifiedCount !== 1) throw Object.assign(new Error(`Receipt exceeds the pending amount for bill ${bill.trnSeries}-${bill.trnNo}.`), { statusCode: 409 });
          invoice.receiptAllocated = currentAllocated + allocation;
        }

        const importedRno = Number(body.rno || 0);
        // The unique index cannot compare an import with older receipts that
        // carry no financialYear, so check their number here.
        if (body._desktopImport === true && importedRno > 0 && await Receipt.exists(tenantFilter(req, {
          billSeries: body.billSeries ?? null, rno: importedRno, ...receiptYearScope(body.receiptDate).filter,
        })).session(session)) {
          throw reversalError(`Receipt ${body.billSeries || ""} ${importedRno} already exists in this financial year.`);
        }
        if (body._desktopImport !== true) await requireReceiptBank(req, bankCash, session);
        const numbering = {
          distributorId: req.auth.distributorId,
          firmId: req.auth.firmId,
          billSeries: body.billSeries,
          documentType: "RECEIPT",
          series: String((alternate ? body.receiptSeries : body.billSeries) || bills[0]?.trnSeries || ""),
          documentDate: body.receiptDate,
          session,
        };
        const { number: rno, manualNumber } = body._desktopImport === true && importedRno > 0
          ? { number: importedRno }
          : alternate || body._desktopImport === true
            ? { number: await nextFreeReceiptNumber(numbering) }
            : await assignVoucherNumber(req.auth, {
              voucher: "receipt", value: body.rno, session, takenFrom: (number) => receiptNumbersFrom(numbering, number),
              counter: { documentType: "RECEIPT", series: numbering.series, documentDate: numbering.documentDate },
            });
        const receiptData = {
          ...body,
          distributorId: req.auth.distributorId,
          firmId: req.auth.firmId,
          rno,
          manualNumber,
          financialYear: receiptYearScope(body.receiptDate).financialYear,
          bankCash,
          receiptMode,
          paymentMode: "",
          ...(isChequePaymentMode(receiptMode) ? {} : {
            chequeNo: "",
            chequeDate: "",
            drawerBankId: "",
            drawerBankName: "",
            drawerBank: "",
            micr: "",
          }),
          salesman: body.salesmanName || body.salesman || "",
          salesmanId: body.salesmanId || "",
          salesmanName: body.salesmanName || body.salesman || "",
          receiptAmount,
          unadjustedAmount,
          receiptBills: bills,
          idempotencyKey,
          payloadFingerprint,
          status: "POSTED",
          addUser: req.auth.userId,
        };
        [savedReceipt] = await Receipt.create([receiptData], { session });
        await createHeldChequeInstrument(req, savedReceipt, session, body._desktopImport === true
          ? { status: "LEGACY_UNVERIFIED", eventType: "IMPORTED" } : undefined);

        const bankLedger = await postingLedgerCode(req.auth, bankCash, session, { strict: body._desktopImport !== true });
        const lines = [
          { accountCode: bankLedger, debit: receiptAmount, credit: 0, narration: body.narration || "Receipt" },
          ...(discountTotal > 0 ? [{ accountCode: "DISCOUNT_ALLOWED", debit: discountTotal, credit: 0, narration: "Receipt discount" }] : []),
          { accountCode: String(body.partyId || body.partyName || "SUNDRY_DEBTORS"), debit: 0, credit: receiptAmount + discountTotal, narration: body.narration || "Receipt" },
        ];
        await postBalancedJournal({
          distributorId: req.auth.distributorId, firmId: req.auth.firmId,
          sourceType: "RECEIPT", sourceId: String(savedReceipt._id), documentNo: String(rno),
          documentDate: String(body.receiptDate || ""), createdBy: req.auth.userId, lines,
        }, session);
        await writeAuditEvent(req, { entityType: "RECEIPT", entityId: String(savedReceipt._id), action: "CREATE", after: savedReceipt.toObject() }, session);
      });
      return sendReceipt(replayed ? 200 : 201, savedReceipt);
    } catch (error) {
      // A repeated click that lost the race to the first one gets the saved receipt.
      if (error?.code === 11000 || (error?.statusCode === 409 && idempotencyKey)) {
        const existing = await Receipt.findOne(tenantFilter(req, { idempotencyKey })).lean();
        if (existing) {
          if (payloadFingerprint && String(existing.payloadFingerprint || "") && existing.payloadFingerprint !== payloadFingerprint) {
            return res.status(409).json({ success: false, message: "The Idempotency-Key was already used with a different receipt payload." });
          }
          if (payloadFingerprint && !existing.payloadFingerprint) {
            await Receipt.updateOne(tenantFilter(req, { _id: existing._id, payloadFingerprint: "" }), { $set: { payloadFingerprint } });
          }
          return sendReceipt(200, existing);
        }
        if (error.code === 11000 && alternate) return res.status(409).json({ success: false, message: "Receipt already exists" });
        const { keyPattern, keyValue } = error;
        if (keyPattern?.distributorId === 1 && keyPattern?.firmId === 1 &&
            keyPattern?.billSeries === 1 && keyPattern?.rno === 1 && keyValue?.billSeries === null) {
          return res.status(409).json({ success: false, message: "A receipt with this number already exists without a bill series." });
        }
      }
      return res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "Receipt could not be posted." });
    } finally {
      await session.endSession();
    }
}

router.get(
  "/receipt/series",
  securityRouter.authorizeRequest("TRANSACTIONS", "RECEIPT", "view"),
  async (req, res) => {
    try {
      // Receipts entered here carry their own series in both header fields.
      const own = tenantFilter(req, { receiptSeries: { $nin: ["", null] }, $expr: { $eq: ["$receiptSeries", "$billSeries"] } });
      const [series, latest] = await Promise.all([
        Receipt.distinct("receiptSeries", own), Receipt.findOne(own).sort({ createdAt: -1 }).select("receiptSeries").lean(),
      ]);
      const suggested = latest?.receiptSeries || DEFAULT_RECEIPT_SERIES;
      return res.json({ success: true, data: [...new Set([...series, suggested])].sort(), suggested });
    } catch {
      return res.status(500).json({ success: false, message: "Receipt series could not be loaded." });
    }
  }
);

router.post(
  "/receipt",
  securityRouter.authorizeRequest("TRANSACTIONS", "RECEIPT", "add"),
  (req, res) => postReceipt(req, res)
);
router.postAlternateReceipt = (req, res) => postReceipt(req, res, true);
router.previewReceiptNumber = previewReceiptNumber;

/* ==========================
   GET ALL RECEIPTS
========================== */

// AFTER
router.get(
  "/receipt",
  securityRouter.authorizeRequest("TRANSACTIONS", "RECEIPT", "view"),
  async (req, res) => {
    try {
        const receipts = await Receipt.find(tenantFilter(req, { status: { $ne: "REVERSED" } }))
            .sort({ createdAt: -1 });

        res.json({
            success: true,
            data: receipts,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "Receipt details could not be loaded.",
        });
    }
});

/* =========================================================
   RECEIPT LIST - BACKEND PAGINATION

   Existing:
   GET /api/transaction/receipt
   remains unchanged for the current Receipt flow.

   New:
   GET /api/transaction/receipt/list
   is used only by the Receipt List grid.
   ========================================================= */

router.get(
  "/receipt/list",
  securityRouter.authorizeRequest("TRANSACTIONS", "RECEIPT", "view"),
  async (req, res) => {
    try {
      const distributorId = String(
        req.query.distributorId || ""
      ).trim();

      const firmId = String(
        req.query.firmId || ""
      ).trim();

      const search = String(
        req.query.search || ""
      ).trim();

      const fromDate = String(
        req.query.fromDate || ""
      ).trim();

      const toDate = String(
        req.query.toDate || ""
      ).trim();

      const receiptType = String(
        req.query.receiptType || ""
      )
        .trim()
        .toLowerCase();

      const party = String(
        req.query.party || ""
      ).trim();

      const requestedPage =
        Number.parseInt(
          req.query.page,
          10
        );

      const requestedLimit =
        Number.parseInt(
          req.query.limit,
          10
        );

      const page =
        Number.isFinite(
          requestedPage
        ) &&
        requestedPage > 0
          ? requestedPage
          : 1;

      const limit =
        Number.isFinite(
          requestedLimit
        ) &&
        requestedLimit > 0
          ? Math.min(
              requestedLimit,
              500
            )
          : 10;

      if (
        !distributorId ||
        !firmId
      ) {
        return res.status(400).json({
          success: false,
          message:
            "distributorId and firmId are required",
        });
      }

      const escapeRegex = (
        value
      ) =>
        String(value || "").replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&"
        );

      const filter = {
        distributorId,
        firmId,
        status: { $ne: "REVERSED" },
      };

      const andConditions = [];

      /* =====================================================
         DATE FILTER
         Receipt dates are currently stored as YYYY-MM-DD strings.
         ===================================================== */

      if (
        fromDate ||
        toDate
      ) {
        const receiptDateCondition =
          {};

        if (fromDate) {
          receiptDateCondition.$gte =
            fromDate;
        }

        if (toDate) {
          receiptDateCondition.$lte =
            toDate;
        }

        andConditions.push({
          receiptDate:
            receiptDateCondition,
        });
      }

      /* =====================================================
         PARTY FILTER
         ===================================================== */

      if (party) {
        const partyRegex =
          new RegExp(
            escapeRegex(party),
            "i"
          );

        andConditions.push({
          $or: [
            {
              partyName:
                partyRegex,
            },
            {
              partyId:
                partyRegex,
            },
          ],
        });
      }

      /* =====================================================
         RECEIPT TYPE FILTER
         By how the money was received.
         ===================================================== */

      const typeFilter = receiptTypeFilter(receiptType);
      if (typeFilter) andConditions.push(typeFilter);

      /* =====================================================
         MAIN SEARCH
         ===================================================== */

      if (search) {
        const searchRegex =
          new RegExp(
            escapeRegex(search),
            "i"
          );

        const numericSearch =
          Number(search);

        const searchConditions = [
          {
            receiptDate:
              searchRegex,
          },

          {
            billSeries:
              searchRegex,
          },

          {
            receiptSeries:
              searchRegex,
          },

          {
            billNo:
              searchRegex,
          },

          {
            partyId:
              searchRegex,
          },

          {
            partyName:
              searchRegex,
          },

          {
            salesmanId:
              searchRegex,
          },

          {
            salesmanName:
              searchRegex,
          },

          {
            bankCash:
              searchRegex,
          },

          {
            chequeNo:
              searchRegex,
          },

          {
            chequeDate:
              searchRegex,
          },

          {
            drawerBankId:
              searchRegex,
          },

          {
            drawerBankName:
              searchRegex,
          },

          {
            micr:
              searchRegex,
          },

          {
            narration:
              searchRegex,
          },

          {
            "receiptBills.trnSeries":
              searchRegex,
          },

          {
            "receiptBills.trnNo":
              searchRegex,
          },

          {
            "receiptBills.remark":
              searchRegex,
          },
        ];

        /*
         * Add numeric fields only when the
         * search value is a valid number.
         */
        if (
          search !== "" &&
          Number.isFinite(
            numericSearch
          )
        ) {
          searchConditions.push(
            {
              rno:
                numericSearch,
            },
            {
              receiptAmount:
                numericSearch,
            }
          );
        }

        andConditions.push({
          $or:
            searchConditions,
        });
      }

      if (
        andConditions.length > 0
      ) {
        filter.$and =
          andConditions;
      }

      /* =====================================================
         COUNT RECORDS
         ===================================================== */

      // One read of the matching receipts gives the count and the totals.
      const [{ all: [totals = {}], inCash: [{ count: cash = 0 } = {}] }] = await Receipt.aggregate([
        { $match: filter },
        { $project: { receiptAmount: 1, receiptDate: 1, receiptMode: 1, paymentMode: 1, chequeNo: 1, bankCash: 1, bankCashGroup: 1 } },
        { $facet: {
          all: [{ $group: { _id: null, count: { $sum: 1 }, amount: { $sum: "$receiptAmount" }, today: countWhen({ $eq: ["$receiptDate", businessDateIST()] }) } }],
          inCash: [{ $match: receiptIsCash }, { $count: "count" }],
        } },
      ]);
      const totalRecords = totals.count || 0;

      const totalPages =
        Math.max(
          1,
          Math.ceil(
            totalRecords /
              limit
          )
        );

      /*
       * If deletion reduces the available pages,
       * return the final valid page.
       */
      const currentPage =
        Math.min(
          page,
          totalPages
        );

      const skip =
        (
          currentPage -
          1
        ) *
        limit;

      /* =====================================================
         LOAD CURRENT PAGE ONLY
         ===================================================== */

      const receipts =
        await Receipt.find(
          filter
        )
          .sort({
            receiptDate: -1,
            rno: -1,
            createdAt: -1,
            _id: -1,
          })
          .skip(skip)
          .limit(limit)
          .lean();

      return res.json({
        success: true,
        summary: { count: totalRecords, amount: Math.round(Number(totals.amount || 0) * 100) / 100, cash, bank: totalRecords - cash, today: totals.today || 0 },

        /*
         * Both names are returned for safe frontend use.
         */
        receipts,

        data:
          receipts,

        count:
          receipts.length,

        pagination: {
          currentPage,

          page:
            currentPage,

          limit,

          totalRecords,

          totalPages,

          hasPreviousPage:
            currentPage > 1,

          hasNextPage:
            currentPage <
            totalPages,

          startRecord:
            totalRecords === 0
              ? 0
              : skip + 1,

          endRecord:
            totalRecords === 0
              ? 0
              : Math.min(
                  skip +
                    receipts.length,
                  totalRecords
                ),
        },

        appliedFilters: {
          search,
          fromDate,
          toDate,
          receiptType,
          party,
        },
      });
    } catch (error) {
      console.error(
        "Receipt list pagination error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to load Receipt list",
      });
    }
  }
);
/* ==========================
   GET SINGLE RECEIPT
========================== */
/* ==========================
   UPDATE RECEIPT
========================== */
/* ==========================
   UPDATE RECEIPT
========================== */

router.put(
  "/receipt/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "RECEIPT", "edit"),
  async (req, res) => {
    const session = await mongoose.startSession();
    try {
      const receiptId =
        String(
          req.params.id || ""
        ).trim();

      if (
        !mongoose.Types.ObjectId.isValid(
          receiptId
        )
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Invalid Receipt ID."
        });
      }

      const existingReceipt = await Receipt.findOne(tenantFilter(req, { _id: receiptId }));

      if (!existingReceipt) {
        return res.status(404).json({
          success: false,
          message:
            "Receipt not found."
        });
      }
      if (existingReceipt.status === "REVERSED") {
        return res.status(409).json({ success: false, message: "A reversed receipt cannot be edited." });
      }

      const body =
        req.body || {};

      const incomingBills =
        Array.isArray(
          body.receiptBills
        )
          ? body.receiptBills
          : Array.isArray(body.items)
            ? body.items
            : [];

      const adjustedBills =
        incomingBills
          .filter((item) => {
            const nowAdjust =
              Number(
                item.nowAdjust
              ) || 0;

            const discAmt =
              Number(
                item.discAmt ??
                item.discAmount
              ) || 0;

            return (
              nowAdjust > 0 ||
              discAmt > 0
            );
          })
          .map((item) => ({
            ...(item.openingTransactionId ? { openingTransactionId: String(item.openingTransactionId) } : {}),
            trnSeries:
              String(
                item.trnSeries ??
                item.billSeries ??
                ""
              ).trim(),

            trnNo:
              String(
                item.trnNo ??
                item.billNo ??
                ""
              ).trim(),

            trnDate:
              item.trnDate ||
              item.billDate ||
              "",

            amount:
              Number(
                item.amount
              ) || 0,

            adjustAmt:
              Number(
                item.adjustAmt
              ) || 0,

            balanceAmt:
              Number(
                item.balanceAmt
              ) || 0,

            nowAdjust:
              Number(
                item.nowAdjust
              ) || 0,

            discountPercent:
              Number(
                item.discountPercent ??
                item.discount
              ) || 0,

            discAmt:
              Number(
                item.discAmt ??
                item.discAmount
              ) || 0,

            remark:
              String(
                item.remark || ""
              ).trim()
          }));

      const missingBillNumber =
        adjustedBills.find(
          (item) =>
            !item.trnNo
        );

      if (missingBillNumber) {
        return res.status(400).json({
          success: false,
          message:
            "Bill number is missing in one adjusted bill."
        });
      }

      const distributorId = req.auth.distributorId;
      const firmId = req.auth.firmId;

      if (
        !distributorId ||
        !firmId
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Distributor ID and Firm ID are required."
        });
      }

      const receiptNumber =
        Number(body.rno) || 0;

      if (receiptNumber <= 0) {
        return res.status(400).json({
          success: false,
          message:
            "Valid Receipt Number is required."
        });
      }

      // The series is part of the receipt's saved identity. Only an old receipt
      // saved without one takes it from the bill it settles, as before.
      const receiptBillSeries = String(
        existingReceipt.billSeries ?? (body.billSeries || adjustedBills[0]?.trnSeries || "")
      ).trim();

      const duplicateReceipt =
        await Receipt.findOne({
          _id: {
            $ne:
              existingReceipt._id
          },

          distributorId,
          firmId,

          billSeries: receiptBillSeries,

          rno:
            receiptNumber,
          ...receiptYearScope(body.receiptDate || existingReceipt.receiptDate).filter
        }).lean();

      if (duplicateReceipt) {
        return res.status(409).json({
          success: false,
          message:
            `Receipt No. ${receiptNumber} already exists.`
        });
      }

      const receiptAmount = Number(body.receiptAmount || 0);
      const cashAllocated = adjustedBills.reduce((sum, bill) => sum + Number(bill.nowAdjust || 0), 0);
      const discountTotal = adjustedBills.reduce((sum, bill) => sum + Number(bill.discAmt || 0), 0);
      const bankCash = String(body.bankCash || "").trim();
      const isCashReceipt = /^cash$/i.test(bankCash);
      const rawRequestedReceiptMode = String(body.receiptMode || body.paymentMode || "").trim();
      const requestedReceiptMode = normalizePaymentMode(rawRequestedReceiptMode);
      if (rawRequestedReceiptMode && !requestedReceiptMode) {
        return res.status(400).json({ success: false, message: "Unsupported payment mode." });
      }
      const existingReceiptMode = normalizePaymentMode(existingReceipt.receiptMode || existingReceipt.paymentMode);
      const accountDefaultMode = isCashReceipt ? "" : await resolveAccountDefaultPaymentMode(req, bankCash);
      const receiptMode = isCashReceipt
        ? "Cash"
        : requestedReceiptMode || existingReceiptMode || accountDefaultMode || "Cheque";
      if (!bankCash) {
        return res.status(400).json({ success: false, message: "Cash or Bank account is required." });
      }
      if (isChequePaymentMode(receiptMode) && !String(body.chequeNo || "").trim()) {
        return res.status(400).json({ success: false, message: "Cheque number is required for a bank receipt." });
      }
      if (!String(body.partyId || body.partyName || "").trim()) {
        return res.status(400).json({ success: false, message: "Party is required for a receipt." });
      }
      if (!Number.isFinite(receiptAmount) || receiptAmount <= 0 || cashAllocated > receiptAmount + 0.01) {
        return res.status(400).json({ success: false, message: "Receipt amount must be positive and at least the cash allocated to bills." });
      }

      const firstAdjustedBill =
        adjustedBills[0] || {};

      const updateData = {
        receiptDate:
          body.receiptDate || "",

        rno:
          receiptNumber,

        billSeries: receiptBillSeries,
        financialYear: receiptYearScope(body.receiptDate || existingReceipt.receiptDate).financialYear,

        billNo:
          String(
            body.billNo ||
            firstAdjustedBill.trnNo ||
            ""
          ).trim(),

        partyId:
          body.partyId || "",

        partyName:
          body.partyName || "",

        salesmanId:
          body.salesmanId || "",

        salesman:
          body.salesmanName ||
          body.salesman ||
          "",

        salesmanName:
          body.salesmanName ||
          body.salesman ||
          "",

        bankCash:
  String(
    body.bankCash || ""
  ).trim(),
        bankCashName: String(body.bankCashName || "").trim(),
        bankCashGroup: String(body.bankCashGroup || "").trim(),


drawerBankId:
  String(
    body.drawerBankId || ""
  ).trim(),

drawerBankName:
  String(
    body.drawerBank ||
    body.drawerBankName ||
    ""
  ).trim(),

        receiptAmount,
        unadjustedAmount: Number(Math.max(receiptAmount - cashAllocated, 0).toFixed(2)),

        chequeNo:
          body.chequeNo || "",

        chequeDate:
          body.chequeDate || "",

        drawerBankId:
          body.drawerBankId || "",

      drawerBankName:
  String(
    body.drawerBank ||
    body.drawerBankName ||
    ""
  ).trim(),

        micr:
          body.micr || "",

        narration:
          body.narration || "",

        loadNo:
          body.loadNo || "",

        rloadNo:
          body.rloadNo || "",

        docketNo:
          body.docketNo || "",

        addUser:
          body.addUser ||
          existingReceipt.addUser ||
          "",

        editUser:
          body.editUser || "",

        receiptBills:
          adjustedBills,

        companyId:
          body.companyId ||
          existingReceipt.companyId ||
          "",

        firmId,

        distributorId
      };

      let updatedReceipt;
      await session.withTransaction(async () => {
        // Re-read inside the transaction so a concurrent reversal or edit
        // cannot leave invoice allocations and journals out of sync.
        const currentReceipt = await Receipt.findOne(
          tenantFilter(req, { _id: receiptId, status: "POSTED" })
        ).session(session);
        if (!currentReceipt) {
          throw Object.assign(
            new Error("Receipt not found or already reversed."),
            { statusCode: 404 }
          );
        }

        requireCurrentVersion(body, currentReceipt, "receipt");
        requireSameNumber(currentReceipt, "rno", receiptNumber, "Receipt");
        if (body.receiptDate) requireVoucherDate(body.receiptDate);
        await requireOpenVoucherPeriod(req, [currentReceipt.receiptDate, body.receiptDate || currentReceipt.receiptDate], session, "receipt");
        const savedParty = [currentReceipt.partyId, currentReceipt.partyName].filter(Boolean);
        const party = await requirePostingAccount(req.auth, body.partyId || body.partyName, session, { label: "party", saved: savedParty });
        if (currentReceipt.receiptSource !== "SETTLE_LOAD") updateData.partyId = body.partyId || party;
        if (bankCash !== String(currentReceipt.bankCash || "").trim()) await requireReceiptBank(req, bankCash, session);
        const before = currentReceipt.toObject();
        const previousHadCheque = receiptHasCheque(currentReceipt);
        const existingChequeInstrument = previousHadCheque || String(currentReceipt.chequeNo || "").trim()
          ? await ChequeInstrument.findOne(
            tenantFilter(req, { sourceReceiptId: currentReceipt._id })
          ).session(session)
          : null;
        const correctedToNonCheque =
          existingChequeInstrument?.status === "CANCELLED" && !previousHadCheque;
        if (existingChequeInstrument && existingChequeInstrument.status !== "HELD" && !correctedToNonCheque) {
          throw reversalError("This receipt's cheque has progressed beyond receipt. Correct it through the cheque/PDC workflow instead.");
        }
        const chequeInstrument = correctedToNonCheque ? null : existingChequeInstrument;
        if (chequeInstrument?.accountingMode === "PDC_CLEARING") {
          throw reversalError("A clearing-account receipt must be corrected through the cheque workflow.");
        }
        if (previousHadCheque && !chequeInstrument) {
          throw reversalError("This legacy cheque receipt has no lifecycle record and must be reconciled before it can be edited.");
        }
        const isSettlementReceipt =
          currentReceipt.receiptSource === "SETTLE_LOAD";
        const settlementLink = isSettlementReceipt
          ? {
              loadSeries: currentReceipt.loadSeries,
              loadNo: currentReceipt.loadNo,
              salesman: currentReceipt.salesman,
              salesmanId: currentReceipt.salesmanId,
              salesmanName: currentReceipt.salesmanName,
            }
          : {};

        /*
         * A settlement receipt may have its payment details corrected from
         * the Receipt screen (for example, Cash entered instead of Cheque).
         * Its allocation and document identity remain owned by Settle Load,
         * so those cannot be changed here.
         */
        if (isSettlementReceipt) {
          const allocationKey = (bill = {}) => [
            String(bill.openingTransactionId || "").trim(),
            String(bill.trnSeries || "").trim(),
            String(bill.trnNo || "").trim(),
            Number(bill.nowAdjust || 0).toFixed(2),
            Number(bill.discAmt || 0).toFixed(2),
          ].join("|");
          const originalAllocations = (currentReceipt.receiptBills || [])
            .map(allocationKey)
            .sort();
          const submittedAllocations = adjustedBills
            .map(allocationKey)
            .sort();
          const allocationsMatch =
            originalAllocations.length === submittedAllocations.length &&
            originalAllocations.every((value, index) => value === submittedAllocations[index]);
          const partyMatches =
            String(body.partyId || "").trim() === String(currentReceipt.partyId || "").trim() &&
            String(body.partyName || "").trim() === String(currentReceipt.partyName || "").trim();
          const numberMatches =
            receiptNumber === Number(currentReceipt.rno || 0);
          const amountMatches =
            Math.abs(receiptAmount - Number(currentReceipt.receiptAmount || 0)) <= 0.01;

          if (!allocationsMatch || !partyMatches || !numberMatches || !amountMatches) {
            throw Object.assign(
              new Error("A receipt created by Settle Load can only have its payment details corrected. Change its bill allocation, party, amount, or receipt number from Settle Load."),
              { statusCode: 409 }
            );
          }
        }

        const sales = mongoose.connection.collection("T_Sal_Header");

        // First release exactly the allocation recorded by the original
        // receipt. A missing or insufficient bill allocation aborts the edit
        // instead of being clamped to zero or silently skipped.
        if ((currentReceipt.receiptBills || []).length) {
          await releaseReceiptAllocationsForReversal(req, currentReceipt, session);
        }

        const originalDiscountTotal = (currentReceipt.receiptBills || [])
          .reduce((sum, bill) => sum + Number(bill.discAmt || 0), 0);
        const journalPostingUnchanged =
          isSettlementReceipt &&
          String(currentReceipt.bankCash || "").trim() === bankCash &&
          Math.abs(Number(currentReceipt.receiptAmount || 0) - receiptAmount) <= 0.01 &&
          Math.abs(originalDiscountTotal - discountTotal) <= 0.01;

        if (journalPostingUnchanged) {
          const currentJournal = await Journal.findOne({
            distributorId,
            firmId,
            sourceType: "RECEIPT",
            sourceId: String(currentReceipt._id),
          }).sort({ postingVersion: -1 }).session(session).lean();
          if (!currentJournal || currentJournal.status !== "POSTED" || currentJournal.reversalOf) {
            throw Object.assign(
              new Error("The original posted journal is missing or has already been reversed. Reconcile this document before changing it."),
              { statusCode: 409 }
            );
          }
        } else {
          await reverseOpeningAwareJournal(
            {
              distributorId,
              firmId,
              sourceType: "RECEIPT",
              sourceId: String(currentReceipt._id),
              createdBy: req.auth.userId,
              // The old entry is taken out on its own date; only the corrected
              // entry below carries the new one.
              documentDate: currentReceipt.receiptDate,
              reason: body.reason || "Receipt edit reversal",
              requirePostedJournal: true,
            },
            currentReceipt.receiptBills,
            session
          );
        }

        const originalsByReference = new Map((currentReceipt.receiptBills || [])
          .filter((bill) => bill.salesInvoiceId)
          .map((bill) => [JSON.stringify([bill.trnSeries, bill.trnNo, bill.trnDate]), bill.salesInvoiceId]));
        // Settle Load owns the bills of its receipts, so those are not re-checked.
        const checkBill = isSettlementReceipt ? null : await receiptBillCheck(req, party, session);
        // Then reserve the revised bill allocations. A series-free reference
        // is accepted only when it identifies exactly one sales bill.
        for (const bill of adjustedBills) {
          const allocation =
            Number(bill.nowAdjust || 0) +
            Number(bill.discAmt || 0);
          if (bill.openingTransactionId) {
            const opening = await allocateOpening(
              req,
              bill.openingTransactionId,
              allocation,
              "Dr",
              body.partyId || body.partyName,
              session,
              body.receiptDate
            );
            bill.trnSeries = opening.transactionSeries;
            bill.trnNo = opening.transactionNo;
            bill.trnDate = opening.date;
            continue;
          }

          const billNo = Number.isFinite(Number(bill.trnNo))
            ? Number(bill.trnNo)
            : bill.trnNo;
          const originalInvoiceId = originalsByReference.get(JSON.stringify([bill.trnSeries, bill.trnNo, bill.trnDate]));
          const billFilter = tenantFilter(req, {
            ...(originalInvoiceId
              ? receiptInvoiceReference({ salesInvoiceId: originalInvoiceId })
              : { BillNo: billNo, ...(bill.trnSeries ? { BillSeries: bill.trnSeries } : {}), ...(bill.trnDate ? { BillDate: bill.trnDate } : {}) }),
          });
          const salesBills = await sales
            .find(
              billFilter,
              {
                session,
                projection: {
                  ...receiptBillFields,
                  NetAmount: 1,
                  BillAmount: 1,
                  receiptAllocated: 1,
                },
              }
            )
            .limit(2)
            .toArray();
          if (salesBills.length === 0) {
            throw Object.assign(
              new Error(
                `Sales bill ${bill.trnSeries}-${bill.trnNo} was not found in this firm.`
              ),
              { statusCode: 404 }
            );
          }
          if (salesBills.length > 1) {
            throw Object.assign(
              new Error(
                `Sales bill ${bill.trnNo} is ambiguous. Select its bill series and retry.`
              ),
              { statusCode: 409 }
            );
          }

          const salesBill = salesBills[0];
          if (checkBill) await checkBill(salesBill, bill);
          bill.salesInvoiceId = String(salesBill._id);
          const billAmount = Number(
            salesBill.NetAmount ?? salesBill.BillAmount ?? 0
          );
          const reserved = await sales.updateOne(
            {
              _id: salesBill._id,
              distributorId,
              firmId,
              $expr: {
                $gte: [
                  {
                    $subtract: [
                      billAmount,
                      { $ifNull: ["$receiptAllocated", 0] },
                    ],
                  },
                  allocation,
                ],
              },
            },
            { $inc: { receiptAllocated: allocation } },
            { session }
          );
          if (reserved.modifiedCount !== 1) {
            throw Object.assign(
              new Error(
                `Receipt exceeds the pending amount for bill ${bill.trnSeries}-${bill.trnNo}.`
              ),
              { statusCode: 409 }
            );
          }
        }

        Object.assign(currentReceipt, {
          ...updateData,
          receiptDate: String(body.receiptDate || currentReceipt.receiptDate || "").trim(),
          ...settlementLink,
          receiptBills: adjustedBills,
          status: "POSTED",
          reversedAt: null,
          reversedBy: "",
          reversalReason: "",
          editUser: req.auth.userId || updateData.editUser || "",
        });
        currentReceipt.receiptMode = receiptMode;
        currentReceipt.paymentMode = "";
        if (!isChequePaymentMode(receiptMode)) {
          currentReceipt.chequeNo = "";
          currentReceipt.chequeDate = "";
          currentReceipt.drawerBankId = "";
          currentReceipt.drawerBankName = "";
          currentReceipt.drawerBank = "";
          currentReceipt.micr = "";
        }
        if (body.upiId !== undefined) currentReceipt.upiId = String(body.upiId || "").trim();
        if (body.transactionNo !== undefined) currentReceipt.transactionNo = String(body.transactionNo || "").trim();
        updatedReceipt = await currentReceipt.save({ session });

        const revisedHasCheque = receiptHasCheque(updatedReceipt);
        if (chequeInstrument && !revisedHasCheque) {
          const cancelled = await ChequeInstrument.updateOne(
            tenantFilter(req, { _id: chequeInstrument._id, status: "HELD", currentDocketId: null, __v: chequeInstrument.__v }),
            { $set: { status: "CANCELLED" }, $inc: { __v: 1 } },
            { session },
          );
          if (cancelled.modifiedCount !== 1) throw reversalError("The cheque changed. Reload and retry.");
          await appendChequeEvent(req, {
            chequeInstrumentId: chequeInstrument._id, eventType: "RECEIPT_CORRECTED", fromStatus: "HELD", toStatus: "CANCELLED",
            effectiveDate: String(updatedReceipt.receiptDate || ""), reason: "Receipt correction removed the cheque",
          }, session);
        } else if (chequeInstrument) {
          const changed = await ChequeInstrument.updateOne(
            tenantFilter(req, { _id: chequeInstrument._id, status: "HELD", currentDocketId: null, __v: chequeInstrument.__v }),
            { $set: { houseBankAccountId: await resolveChequeHouseBank(req.auth, updatedReceipt, session) }, $inc: { __v: 1 } },
            { session },
          );
          if (changed.modifiedCount !== 1) throw reversalError("The cheque changed. Reload and retry.");
          await appendChequeEvent(req, {
            chequeInstrumentId: chequeInstrument._id, eventType: "RECEIPT_CORRECTED", fromStatus: "HELD", toStatus: "HELD",
            effectiveDate: String(updatedReceipt.receiptDate || ""), reason: "Receipt cheque details corrected",
          }, session);
        } else if (revisedHasCheque) {
          const created = await createHeldChequeInstrument(req, updatedReceipt, session);
          if (created.status !== "HELD") throw reversalError("This receipt already has a historical cheque instrument. Use a new receipt for the replacement cheque.");
        }

        if (isSettlementReceipt) {
          const settlementBill = (currentReceipt.receiptBills || []).find(
            (bill) => !bill.openingTransactionId
          );
          const loadSeries = String(currentReceipt.loadSeries || "").trim();
          const loadNo = String(currentReceipt.loadNo || "").trim();

          if (!settlementBill || !loadSeries || !loadNo) {
            throw Object.assign(
              new Error("The linked Settle Load details are missing for this receipt."),
              { statusCode: 409 }
            );
          }

          const receiptIsCash = /^cash$/i.test(bankCash);
          const settlementCollection = mongoose.connection.collection("T_SettleLoad");
          const settlementFilter = {
            distributorId,
            firmId,
            loadSeries,
            loadNo,
            isActive: true,
            bills: {
              $elemMatch: {
                billSeries: String(settlementBill.trnSeries || "").trim(),
                billNo: String(settlementBill.trnNo || "").trim(),
              },
            },
          };
          const settlementMatches = await settlementCollection.find(settlementFilter, {
            session,
            projection: { _id: 1, "bills.billSeries": 1, "bills.billNo": 1 },
          }).limit(2).toArray();
          if (settlementMatches.length === 0) {
            throw Object.assign(
              new Error("The active Settle Load linked to this receipt was not found."),
              { statusCode: 409 }
            );
          }
          if (settlementMatches.length > 1) {
            throw Object.assign(
              new Error("Multiple active Settle Loads match this receipt. Reconcile the settlement link before editing it."),
              { statusCode: 409 }
            );
          }
          const targetBillSeries = String(settlementBill.trnSeries || "").trim();
          const targetBillNo = String(settlementBill.trnNo || "").trim();
          const matchingSettlementBills = (settlementMatches[0].bills || []).filter(
            bill => String(bill.billSeries || "").trim() === targetBillSeries &&
              String(bill.billNo || "").trim() === targetBillNo
          );
          if (matchingSettlementBills.length !== 1) {
            throw Object.assign(
              new Error("The Settle Load bill reference is ambiguous for this receipt."),
              { statusCode: 409 }
            );
          }

          const settlementUpdate = await settlementCollection.updateOne(
            {
              ...settlementFilter,
              _id: settlementMatches[0]._id,
            },
            {
              $set: {
                "bills.$.receiptDate": currentReceipt.receiptDate || "",
                "bills.$.receiptMode": receiptIsCash ? "Cash" : currentReceipt.receiptMode ||
                  currentReceipt.paymentMode || (revisedHasCheque ? "Cheque" : ""),
                "bills.$.bankCode": receiptIsCash ? "CASH" : bankCash,
                "bills.$.bankCash": bankCash,
                "bills.$.bankName": bankCash,
                "bills.$.drawerBankId": currentReceipt.drawerBankId || "",
                "bills.$.drawerBank": currentReceipt.drawerBankName || "",
                "bills.$.upiId": currentReceipt.upiId || "",
                "bills.$.transactionNo": currentReceipt.transactionNo || "",
                "bills.$.chequeNo": currentReceipt.chequeNo || "",
                "bills.$.chequeDate": currentReceipt.chequeDate || "",
                "bills.$.micr": currentReceipt.micr || "",
                "bills.$.receiptNarration": currentReceipt.narration || "",
              },
            },
            { session }
          );

          if (settlementUpdate.matchedCount !== 1) {
            throw Object.assign(
              new Error("The active Settle Load linked to this receipt was not found."),
              { statusCode: 409 }
            );
          }
        }

        if (!journalPostingUnchanged) {
          await postBalancedJournal(
          {
            distributorId,
            firmId,
            sourceType: "RECEIPT",
            sourceId: String(currentReceipt._id),
            documentNo: String(currentReceipt.rno),
            documentDate: String(currentReceipt.receiptDate || ""),
            createdBy: req.auth.userId,
            lines: [
              {
                accountCode: await postingLedgerCode(req.auth, bankCash, session, {
                  strict: String(before.bankCash || "").trim() !== bankCash,
                }),
                debit: receiptAmount,
                credit: 0,
                narration: currentReceipt.narration || "Receipt repost",
              },
              ...(discountTotal > 0
                ? [
                    {
                      accountCode: "DISCOUNT_ALLOWED",
                      debit: discountTotal,
                      credit: 0,
                      narration: "Receipt discount",
                    },
                  ]
                : []),
              {
                accountCode: String(
                  currentReceipt.partyId ||
                    currentReceipt.partyName ||
                    "SUNDRY_DEBTORS"
                ),
                debit: 0,
                credit: receiptAmount + discountTotal,
                narration: currentReceipt.narration || "Receipt repost",
              },
            ],
          },
          session
          );
        }
        await writeAuditEvent(
          req,
          {
            entityType: "RECEIPT",
            entityId: String(currentReceipt._id),
            action: journalPostingUnchanged ? "EDIT" : "EDIT_REPOST",
            reason: body.reason || "Receipt corrected",
            before,
            after: updatedReceipt.toObject(),
          },
          session
        );
      });

      return res.status(200).json({
        success: true,

        message:
          "Receipt updated successfully.",

        data:
          updatedReceipt
      });
    } catch (error) {
      console.error(
        "UPDATE RECEIPT ERROR =",
        error
      );

      if (error?.code === 11000 && error.keyPattern?.billSeries && error.keyPattern?.rno) {
        return res.status(409).json({ success: false, message: "A receipt with this series and number already exists." });
      }

      return res.status(error.statusCode || 500).json({
        success: false,

        message: error.statusCode ? error.message : "Receipt update failed."
      });
    } finally {
      await session.endSession();
    }
  }
);

router.get(
  "/receipt/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "RECEIPT", "view"),
  async (req, res) => {
    try {
        requireVoucherId(req.params.id, "receipt");
        const receipt = await Receipt.findOne(tenantFilter(req, { _id: req.params.id }));
        if (!receipt) throw reversalError("Receipt not found.", 404);

        res.json({
            success: true,
            data: receipt,
        });
    } catch (error) {
        res.status(error.statusCode || 500).json({
            success: false,
            message: error.statusCode ? error.message : "Receipt details could not be loaded.",
        });
    }
});

/* ==========================
   DELETE RECEIPT
========================== */

router.delete(
  "/receipt/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "RECEIPT", "delete"),
  async (req, res) => {
    const session = await mongoose.startSession();
    try {
        requireVoucherId(req.params.id, "receipt");
        await session.withTransaction(async () => {
          const receipt = await Receipt.findOne(tenantFilter(req, { _id: req.params.id, status: { $ne: "REVERSED" } })).session(session);
          if (!receipt) throw Object.assign(new Error("Receipt not found or already reversed."), { statusCode: 404 });
          await requireOpenVoucherPeriod(req, [receipt.receiptDate], session, "receipt");
          const before = receipt.toObject();
          await requireUnreconciled(req, { sourceType: "RECEIPT", sourceId: receipt._id, label: "receipt" }, session);
          await cancelHeldChequeForReceiptReversal(req, receipt, session);
          await releaseReceiptAllocationsForReversal(req, receipt, session);
          await reverseOpeningAwareJournal({ distributorId: req.auth.distributorId, firmId: req.auth.firmId, sourceType: "RECEIPT", sourceId: String(receipt._id), createdBy: req.auth.userId, documentDate: receipt.receiptDate, reason: req.body?.reason || "Receipt reversal", requirePostedJournal: true }, receipt.receiptBills, session);
          if (receipt.receiptSource === "SETTLE_LOAD") {
            const settlementCollection = mongoose.connection.collection("T_SettleLoad");
            const settlementBill = (receipt.receiptBills || []).find((bill) => !bill.openingTransactionId);
            const loadSeries = String(receipt.loadSeries || "").trim();
            const loadNo = String(receipt.loadNo || "").trim();
            if (!settlementBill || !loadSeries || !loadNo) {
              throw Object.assign(new Error("The settlement link is missing for this receipt. Reconcile the receipt before reversal."), { statusCode: 409 });
            }
            const settlement = await settlementCollection.findOne({
              distributorId: req.auth.distributorId,
              firmId: req.auth.firmId,
              loadSeries,
              loadNo,
              isActive: true,
              bills: {
                $elemMatch: {
                  billSeries: String(settlementBill.trnSeries || "").trim(),
                  billNo: String(settlementBill.trnNo || "").trim(),
                },
              },
            }, { session });
            if (!settlement) {
              throw Object.assign(new Error("The active Settle Load linked to this receipt was not found."), { statusCode: 409 });
            }
            const originalBillAmount = (settlement.bills || []).filter(
              (bill) => String(bill.billSeries || "").trim() === String(settlementBill.trnSeries || "").trim() &&
                String(bill.billNo || "").trim() === String(settlementBill.trnNo || "").trim()
            );
            if (originalBillAmount.length !== 1) {
              throw Object.assign(new Error("The Settle Load bill reference is ambiguous. Reconcile the settlement before reversal."), { statusCode: 409 });
            }
            const linkedBill = originalBillAmount[0];
            const reopenedPendingAmount = Number(linkedBill.originalBillAmount ?? linkedBill.billAmount ?? settlementBill.amount ?? 0);
            const reopened = await settlementCollection.updateOne(
              {
                _id: settlement._id,
                distributorId: req.auth.distributorId,
                firmId: req.auth.firmId,
                isActive: true,
                "bills.billSeries": String(settlementBill.trnSeries || "").trim(),
                "bills.billNo": String(settlementBill.trnNo || "").trim(),
              },
              {
                $set: {
                  "bills.$.receiptAmount": 0,
                  "bills.$.receiptDate": "",
                  "bills.$.receiptMode": "",
                  "bills.$.receiptSeries": "",
                  "bills.$.receiptNo": "",
                  "bills.$.bankCode": "",
                  "bills.$.bankCash": "",
                  "bills.$.bankName": "",
                  "bills.$.chequeNo": "",
                  "bills.$.chequeDate": "",
                  "bills.$.drawerBank": "",
                  "bills.$.drawerBankId": "",
                  "bills.$.micr": "",
                  "bills.$.upiId": "",
                  "bills.$.transactionNo": "",
                  "bills.$.receiptNarration": "",
                  "bills.$.pendingAmount": reopenedPendingAmount,
                  "bills.$.adjust": "N",
                  "bills.$.pending": "N",
                  "bills.$.cancel": "N",
                  "bills.$.transferToNextLoad": false,
                  "bills.$.status": "Pending",
                  "bills.$.hasUnsavedReceipt": false,
                },
              },
              { session }
            );
            if (reopened.matchedCount !== 1) {
              throw Object.assign(new Error("The linked Settle Load changed during reversal. Reload and retry."), { statusCode: 409 });
            }
            await settlementCollection.updateOne(
              { _id: settlement._id, distributorId: req.auth.distributorId, firmId: req.auth.firmId, isActive: true },
              {
                $inc: {
                  totalReceiptAmount: -Number(receipt.receiptAmount || 0),
                  totalPendingAmount: Number(receipt.receiptAmount || 0),
                },
              },
              { session }
            );
          }
          receipt.status = "REVERSED"; receipt.reversedAt = new Date(); receipt.reversedBy = req.auth.userId; receipt.reversalReason = String(req.body?.reason || "User requested reversal");
          await receipt.save({ session });
          await writeAuditEvent(req, { entityType: "RECEIPT", entityId: String(receipt._id), action: "REVERSE", reason: receipt.reversalReason, before, after: receipt.toObject() }, session);
        });

        res.json({
            success: true,
            message: "Receipt reversed successfully",
        });
    } catch (error) {
        res.status(error.statusCode || 500).json({
            success: false,
            message: error.statusCode ? error.message : "Receipt reversal failed.",
        });
    } finally {
        await session.endSession();
    }
});

router.get(
  "/cheque-bounce-next-no/:series",
  securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "view"),
  async (req, res) => {
    try {
      const series = String(
        req.params.series || ""
      )
        .toUpperCase()
        .trim();

      if (!series) {
        return res.status(400).json({
          success: false,
          message:
            "Transaction series is required.",
        });
      }

      const filter = tenantFilter(req, {
        trnSeries: series,
      });

      const numbers = firmVoucherNumbers(ChequeBounce, "trnNo", req.auth, { trnSeries: series });
      const lastNo = await numbers.lastAutomatic();
      const nextNo = await previewVoucherNumber(req.auth, {
        counter: { documentType: "CHEQUE_BOUNCE", series, documentDate: businessDateIST() }, takenFrom: numbers.takenFrom, minimumValue: lastNo,
      });

      return res.json({
        success: true,
        series,
        isNewSeries: !(await ChequeBounce.exists(filter)),
        lastNo,
        nextNo,
      });
    } catch (error) {
      console.error(
        "Cheque Bounce next number error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Unable to generate next Cheque Bounce number.",
      });
    }
  }
);

router.post(
  "/cheque-bounce",
  securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "add"),
  async (req, res) => {
    try {
      // An entered bounce always goes through the cheque lifecycle, so its
      // journal, the bill balances and the cheque status change together.
      // Desktop imports only write a document: they remain distinguishable
      // historical records for a later, explicit reconciliation; they are never
      // silently treated as postings.
      if (req.body?._desktopImport !== true) {
        const refuse = (status, message) => res.status(status).json({ success: false, message });
        const receiptId = String(req.body?.receiptId || "").trim();
        const series = String(req.body?.trnSeries || "").trim().toUpperCase();
        if (!mongoose.isValidObjectId(receiptId)) return refuse(400, "Select the party and the cheque number of a saved cheque receipt.");
        if (!series) return refuse(400, "Transaction Series is required.");
        const instrument = await ChequeInstrument.findOne(tenantFilter(req, { sourceReceiptId: receiptId })).select("_id").lean();
        if (!instrument) return refuse(409, "This cheque cannot be returned: its receipt has no cheque record. Verify the receipt and cheque first.");
        return bounceCheque(req, res, {
          id: instrument._id, returnDate: req.body.chqBounceDate, returnReason: req.body.narration,
          bankCharges: req.body.chqBounceCharges, trnSeries: series, trnNo: req.body.trnNo,
        });
      }
      const trnSeries = String(
        req.body.trnSeries || ""
      )
        .toUpperCase()
        .trim();

      let trnNo =
        Number(req.body.trnNo) || 0;

      if (!trnSeries && req.body._desktopImport !== true) {
        return res.status(400).json({
          success: false,
          message:
            "Transaction Series is required.",
        });
      }

      if (trnNo <= 0) {
        return res.status(400).json({
          success: false,
          message:
            "Transaction Number is required.",
        });
      }

      const distributorId = String(req.auth.distributorId || "").trim();
      const firmId = String(req.auth.firmId || "").trim();
      const lastChequeBounce = await ChequeBounce.findOne({ distributorId, firmId, trnSeries }).sort({ trnNo: -1 }).lean();
      if (req.body._desktopImport !== true) {
        trnNo = await nextDocumentNumber({ distributorId, firmId, documentType: "CHEQUE_BOUNCE", series: trnSeries, documentDate: req.body.chqBounceDate, minimumValue: Number(lastChequeBounce?.trnNo || 0) });
      }

      const exists =
        await ChequeBounce.findOne({
          distributorId,
          firmId,
          trnSeries,
          trnNo,
        });

      if (exists) {
        return res.status(400).json({
          success: false,
          message:
            `${trnSeries}-${trnNo} already exists.`,
        });
      }

      const payload = {
        ...req.body,
        distributorId,
        firmId,
        trnSeries,
        trnNo,
        chqBounceNo:
          String(trnNo),
        status: "LEGACY_REVIEW",
      };

      const data =
        await ChequeBounce.create(
          payload
        );

      return res.status(201).json({
        success: true,
        data,
      });
    } catch (error) {
      console.error(
        "Save Cheque Bounce error:",
        error
      );

      return res.status(500).json({
        success: false,
        message: "Cheque bounce could not be saved.",
      });
    }
  }
);

// INSERT — right after POST /cheque-bounce's closing `);` and before `router.get("/cheque-bounce", ...)`

/* ==========================
   UPDATE CHEQUE BOUNCE
========================== */

router.put(
  "/cheque-bounce/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "edit"),
  async (req, res) => {
    try {
      if (req.body?._desktopImport !== true) {
        return res.status(409).json({
          success: false,
          message: "Cheque-bounce documents cannot be edited independently. Use the cheque workflow or reconcile this legacy record before correction.",
        });
      }
      const chequeBounceId = String(req.params.id || "").trim();

      if (!mongoose.Types.ObjectId.isValid(chequeBounceId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid Cheque Bounce ID.",
        });
      }

      const existingChequeBounce = await ChequeBounce.findOne(tenantFilter(req, { _id: chequeBounceId }));

      if (!existingChequeBounce) {
        return res.status(404).json({
          success: false,
          message: "Cheque Bounce record not found.",
        });
      }
      if (existingChequeBounce.chequeInstrumentId) {
        return res.status(409).json({ success: false, message: "A posted cheque bounce cannot be edited independently." });
      }

      const body = req.body || {};

      const trnSeries = String(body.trnSeries || "").toUpperCase().trim();
      const trnNo = Number(body.trnNo) || 0;

      if (!trnSeries) {
        return res.status(400).json({
          success: false,
          message: "Transaction Series is required.",
        });
      }

      if (trnNo <= 0) {
        return res.status(400).json({
          success: false,
          message: "Transaction Number is required.",
        });
      }

      const distributorId = String(req.auth.distributorId || "").trim();
      const firmId = String(req.auth.firmId || "").trim();

      // If series/number changed, block collision with a DIFFERENT record only
      const duplicate = await ChequeBounce.findOne({
        _id: { $ne: chequeBounceId },
        distributorId,
        firmId,
        trnSeries,
        trnNo,
      });

      if (duplicate) {
        return res.status(400).json({
          success: false,
          message: `${trnSeries}-${trnNo} already exists.`,
        });
      }

      const updatePayload = {
        ...body,
        distributorId,
        firmId,
        trnSeries,
        trnNo,
        chqBounceNo: String(trnNo),
        status: "LEGACY_REVIEW",
      };

      // Never let the client overwrite the Mongo _id
      delete updatePayload._id;
      delete updatePayload.id;

      const updated = await ChequeBounce.findOneAndUpdate(
        tenantFilter(req, { _id: chequeBounceId }),
        updatePayload,
        { new: true }
      );

      return res.json({ success: true, data: updated });
    } catch (error) {
      console.error("Update Cheque Bounce error:", error);
      return res.status(500).json({ success: false, message: "Cheque bounce could not be updated." });
    }
  }
);
router.get(
  "/cheque-bounce",
  securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "view"),
  async (req, res) => {
    try {
        const records = await ChequeBounce.find(tenantFilter(req, { status: { $ne: "REVERSED" } }))
            .sort({ createdAt: -1 });

        res.json({
            success: true,
            data: records
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "Cheque bounce records could not be loaded."
        });
    }
});
/* =========================================================
   CHEQUE BOUNCE LIST - BACKEND PAGINATION

   Existing:
   GET /api/transaction/cheque-bounce
   remains unchanged.

   New:
   GET /api/transaction/cheque-bounce/list
   is used only by the list grid.
   ========================================================= */

router.get(
  "/cheque-bounce/list",
  securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "view"),
  async (req, res) => {
    try {
      const distributorId = String(
        req.query.distributorId || ""
      ).trim();

      const firmId = String(
        req.query.firmId || ""
      ).trim();

      const search = String(
        req.query.search || ""
      ).trim();

      const fromDate = String(
        req.query.fromDate || ""
      ).trim();

      const toDate = String(
        req.query.toDate || ""
      ).trim();

      const party = String(
        req.query.party || ""
      ).trim();

      const bank = String(
        req.query.bank || ""
      ).trim();

      const chequeNo = String(
        req.query.chequeNo || ""
      ).trim();

      const requestedPage =
        Number.parseInt(
          req.query.page,
          10
        );

      const requestedLimit =
        Number.parseInt(
          req.query.limit,
          10
        );

      const page =
        Number.isFinite(requestedPage) &&
        requestedPage > 0
          ? requestedPage
          : 1;

      const limit =
        Number.isFinite(requestedLimit) &&
        requestedLimit > 0
          ? Math.min(
              requestedLimit,
              100
            )
          : 10;

      if (!distributorId || !firmId) {
        return res.status(400).json({
          success: false,
          message:
            "distributorId and firmId are required",
        });
      }

      const escapeRegex = (value) =>
        String(value || "").replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&"
        );

      // Only this firm's own records. An untagged older record has no known
      // owner, so it is not shown to any firm.
      const filter = {
        $and: [tenantFilter(req, listStatusFilter(req.query.status))],
      };

      const andConditions = [];

      /* =========================
         DATE FILTER
         ========================= */

      if (fromDate || toDate) {
        const dateCondition = {};

        if (fromDate) {
          dateCondition.$gte =
            fromDate;
        }

        if (toDate) {
          dateCondition.$lte =
            toDate;
        }

        andConditions.push({
          chqBounceDate:
            dateCondition,
        });
      }

      /* =========================
         PARTY FILTER
         ========================= */

      if (party) {
        const partyRegex =
          new RegExp(
            escapeRegex(party),
            "i"
          );

        andConditions.push({
          $or: [
            {
              partyName:
                partyRegex,
            },
            {
              partyId:
                partyRegex,
            },
          ],
        });
      }

      /* =========================
         BANK FILTER
         ========================= */

      if (bank) {
        const bankRegex =
          new RegExp(
            escapeRegex(bank),
            "i"
          );

        andConditions.push({
          $or: [
            {
              bankName:
                bankRegex,
            },
            {
              bankId:
                bankRegex,
            },
          ],
        });
      }

      /* =========================
         CHEQUE NUMBER FILTER
         ========================= */

      if (chequeNo) {
        andConditions.push({
          chequeNo: {
            $regex:
              escapeRegex(chequeNo),
            $options: "i",
          },
        });
      }

      /* =========================
         MAIN SEARCH
         ========================= */

      if (search) {
        const searchRegex =
          new RegExp(
            escapeRegex(search),
            "i"
          );

        const numericSearch =
          Number(search);

        const searchConditions = [
          {
            chqBounceDate:
              searchRegex,
          },

          {
            trnSeries:
              searchRegex,
          },

          {
            chqBounceNo:
              searchRegex,
          },

          {
            partyId:
              searchRegex,
          },

          {
            partyName:
              searchRegex,
          },

          {
            chequeNo:
              searchRegex,
          },

          {
            chequeDate:
              searchRegex,
          },

          {
            clearingDate:
              searchRegex,
          },

          {
            receiptNo:
              searchRegex,
          },

          {
            bankId:
              searchRegex,
          },

          {
            bankName:
              searchRegex,
          },

          {
            narration:
              searchRegex,
          },

          {
            companyId:
              searchRegex,
          },

          {
            companyName:
              searchRegex,
          },

          {
            status:
              searchRegex,
          },
        ];

        if (
          search !== "" &&
          Number.isFinite(
            numericSearch
          )
        ) {
          searchConditions.push(
            {
              trnNo:
                numericSearch,
            },

            {
              chequeAmt:
                numericSearch,
            },

            {
              chqBounceCharges:
                numericSearch,
            },

            {
              totalAmt:
                numericSearch,
            }
          );
        }

        andConditions.push({
          $or:
            searchConditions,
        });
      }

      if (andConditions.length > 0) {
        filter.$and.push(
          ...andConditions
        );
      }

      const totalRecords =
        await ChequeBounce.countDocuments(
          filter
        );

      const totalPages =
        Math.max(
          1,
          Math.ceil(
            totalRecords /
            limit
          )
        );

      const currentPage =
        Math.min(
          page,
          totalPages
        );

      const skip =
        (
          currentPage -
          1
        ) *
        limit;

      const records =
        await ChequeBounce.find(
          filter
        )
          .sort({
            chqBounceDate: -1,
            trnNo: -1,
            createdAt: -1,
            _id: -1,
          })
          .skip(skip)
          .limit(limit)
          .lean();

      return res.json({
        success: true,

        records,

        data:
          records,

        count:
          records.length,

        pagination: {
          currentPage,

          page:
            currentPage,

          limit,

          totalRecords,

          totalPages,

          hasPreviousPage:
            currentPage > 1,

          hasNextPage:
            currentPage <
            totalPages,

          startRecord:
            totalRecords === 0
              ? 0
              : skip + 1,

          endRecord:
            totalRecords === 0
              ? 0
              : Math.min(
                  skip +
                  records.length,
                  totalRecords
                ),
        },

        appliedFilters: {
          search,
          fromDate,
          toDate,
          party,
          bank,
          chequeNo,
        },
      });
    } catch (error) {
      console.error(
        "Cheque Bounce pagination error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to load Cheque Bounce list",
      });
    }
  }
);

router.get(
  "/cheque-bounce/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "view"),
  async (req, res) => {
    try {
        requireVoucherId(req.params.id, "cheque bounce");
        const record = await ChequeBounce.findOne(tenantFilter(req, { _id: req.params.id }));
        if (!record) throw reversalError("Cheque Bounce record not found.", 404);

        res.json({
            success: true,
            data: record
        });
    } catch (error) {
        res.status(error.statusCode || 500).json({
            success: false,
            message: error.statusCode ? error.message : "Cheque bounce details could not be loaded."
        });
    }
});



router.delete(
  "/cheque-bounce/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "delete"),
  async (req, res) => {
    try {
        if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.status(400).json({ success: false, message: "Invalid Cheque Bounce ID." });
        const record = await ChequeBounce.findOne(tenantFilter(req, { _id: req.params.id })).lean();
        if (!record) return res.status(404).json({ success: false, message: "Cheque Bounce record not found." });
        return res.status(409).json({
          success: false,
          message: record.chequeInstrumentId
            ? "A posted cheque bounce cannot be deleted. Use Reverse Bounce in the Cheque Bounce list and give a reason."
            : "A legacy cheque-bounce document cannot be deleted because its financial effect is unknown. Reconcile it before correction.",
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "Cheque bounce record could not be checked."
        });
    }
});

/* =========================================================
   PDC ELIGIBLE CHEQUES

   This is intentionally separate from GET /receipt.  The PDC form needs a
   small, current set of cheques, not every receipt ever loaded into browser
   state.  Tenant scope always comes from the authenticated request.
   ========================================================= */
const pdcError = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });
const pdcDocketDate = (docket) => normalizePdcChequeDate(docket.depositDate) || businessDateIST();

const validateChequePresentationDate = (receipt, date) => {
  const dueDate = normalizePdcChequeDate(receipt.chequeDate);
  try { validateBusinessDate(dueDate); } catch { throw pdcError(`${receiptChequeLabel(receipt)}: invalid cheque date.`); }
  if (date < dueDate) throw pdcError(`${receiptChequeLabel(receipt)}: presentation cannot precede the cheque date.`);
};

router.post("/pdc-docket/legacy-cheques/verify",
  securityRouter.authorizeRequest("TRANSACTIONS", "BANK_RECONCILIATION", "edit"),
  async (req, res) => {
    const { receiptIds, confirmedHeld, documentCurrentStatus, reason: rawReason } = req.body || {};
    const reason = String(rawReason || "").trim();
    if (!Array.isArray(receiptIds) || !receiptIds.length || receiptIds.length > 50 ||
        receiptIds.some(id => typeof id !== "string" || !mongoose.isValidObjectId(id)) ||
        new Set(receiptIds.map(id => id.toLowerCase())).size !== receiptIds.length ||
        reason.length < 8 || reason.length > 500 || (confirmedHeld !== true && documentCurrentStatus !== true)) {
      return res.status(400).json({ success: false, message: "Select 1–50 distinct receipts, confirm the review and give a reason of 8–500 characters." });
    }
    const session = await mongoose.startSession();
    try {
      let data;
      await session.withTransaction(async () => {
        const receipts = await Receipt.find(tenantFilter(req, { _id: { $in: receiptIds } })).session(session).lean();
        if (receipts.length !== receiptIds.length) throw pdcError("One or more receipts were not found in this firm.", 404);
        data = [];
        for (const receipt of receipts) {
          data.push(documentCurrentStatus === true
            ? await documentExistingCheque(req, receipt, reason, session)
            : await verifyLegacyCheque(req, receipt, reason, session));
        }
      });
      return res.json({ success: true, data });
    } catch (error) {
      const status = error.statusCode || (error.code === 11000 ? 409 : 500);
      return res.status(status).json({ success: false, message: error.statusCode ? error.message :
        status === 409 ? "The cheque was updated. Reload and retry." : "Cheque verification failed." });
    } finally {
      await session.endSession();
    }
  },
);

// Resolve submitted rows against the authenticated firm's receipts. Older
// dockets have no receiptId, so accept their receipt number + cheque number
// only when they identify exactly one receipt.
const resolvePdcReceipts = async (req, rows, session) => {
  const resolved = [];
  for (const row of rows) {
    const id = String(row.receiptId || "").trim();
    let matches;
    if (id) {
      if (!mongoose.isValidObjectId(id)) throw pdcError("Invalid receipt reference in the docket.", 400);
      matches = await Receipt.find(tenantFilter(req, { _id: id, status: { $ne: "REVERSED" } })).session(session).lean();
    } else {
      const number = Number(row.receiptNo);
      const chequeNo = String(row.chequeNo || "").trim();
      if (!number || !chequeNo) throw pdcError("A cheque cannot be linked to a receipt. Review the docket before saving.");
      const escaped = chequeNo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      matches = await Receipt.find(tenantFilter(req, { rno: number, chequeNo: new RegExp(`^\\s*${escaped}\\s*$`, "i"), status: { $ne: "REVERSED" } })).session(session).lean();
    }
    if (matches.length !== 1) throw pdcError("A cheque could not be linked to exactly one active receipt. Review the receipt and docket.");
    if (["CANCELLED", "VOIDED"].includes(matches[0].status) || !String(matches[0].chequeNo || "").trim() || !Number.isFinite(Number(matches[0].receiptAmount)) || Number(matches[0].receiptAmount) <= 0) {
      throw pdcError("The linked receipt must have a cheque number and a positive amount.", 400);
    }
    if (resolved.some((item) => String(item._id) === String(matches[0]._id))) throw pdcError("The same receipt cheque was selected more than once.");
    resolved.push(matches[0]);
  }
  return resolved;
};

const pdcHouseBankKey = (input) => {
  const id = String(input.houseBankId || "").trim();
  return mongoose.isObjectIdOrHexString(id) ? id : String(input.houseBankName || input.bankName || input.houseBank || id).trim();
};

const pdcBankResolver = (req, session) => {
  const accounts = new Map();
  return async (value) => {
    const key = String(value || "").trim().toLowerCase();
    if (!accounts.has(key)) accounts.set(key, await findChequeBankAccount(req.auth, key, session));
    return accounts.get(key);
  };
};

const pdcBanksMatch = async (resolveBank, selected, receipt, instrument) => {
  if (!selected) return false;
  const receiptBank = await resolveBank(receipt.bankCash);
  const instrumentBank = await resolveBank(instrument.houseBankAccountId);
  return Boolean(receiptBank && instrumentBank &&
    String(receiptBank._id) === String(selected._id) && String(instrumentBank._id) === String(selected._id));
};

const reservePdcReceipts = async (req, rows, docketId, session, input) => {
  const fromDate = normalizePdcChequeDate(input.fromDate);
  const toDate = normalizePdcChequeDate(input.toDate);
  const bank = pdcHouseBankKey(input);
  if (!bank || !fromDate || !toDate || fromDate > toDate) throw pdcError("Select a house bank and a valid cheque date range.", 400);
  try {
    validateBusinessDate(fromDate);
    validateBusinessDate(toDate);
  } catch {
    throw pdcError("Select a valid cheque date range.", 400);
  }
  const bankAccount = await findChequeBankAccount(req.auth, bank, session);
  if (!bankAccount) throw pdcError("Select an active house bank for this firm.", 400);
  const resolveBank = pdcBankResolver(req, session);
  const receipts = await resolvePdcReceipts(req, rows, session);
  if (!receipts.length) throw pdcError("Select at least one held cheque for the PDC docket.", 400);
  const docketIdText = String(docketId);
  const instruments = await ChequeInstrument.find(tenantFilter(req, { sourceReceiptId: { $in: receipts.map(receipt => receipt._id) } })).session(session);
  const instrumentByReceipt = new Map(instruments.map(instrument => [String(instrument.sourceReceiptId), instrument]));
  const historicalDockets = await PDCDocket.find(tenantFilter(req, {
    _id: { $ne: docketId }, status: { $ne: "REVERSED" }, documentStatus: { $ne: "CANCELLED" },
    $or: [
      { "cheques.receiptId": { $in: receipts.map(receipt => String(receipt._id)) } },
      { "cheques.receiptNo": { $in: receipts.map(receipt => receipt.rno) } },
    ],
  })).select("cheques.receiptId cheques.receiptNo cheques.chequeNo cheques.chequeDate").session(session).lean();
  for (let index = 0; index < receipts.length; index++) {
    const receipt = receipts[index];
    const instrument = instrumentByReceipt.get(String(receipt._id));
    const label = receiptChequeLabel(receipt);
    if (!receiptHasCheque(receipt)) throw pdcError(`${label}: the receipt is not recorded as a cheque.`);
    if (receiptUsedInDockets(receipt, historicalDockets)) throw pdcError(`${label}: already included in another active docket.`);
    if (!instrument || instrument.status === "LEGACY_UNVERIFIED") throw pdcError(`${label}: verify the original receipt and physical cheque before adding it to a docket.`);
    const chequeDate = normalizePdcChequeDate(receipt.chequeDate);
    try { validateBusinessDate(chequeDate); } catch { throw pdcError(`${label}: invalid cheque date.`); }
    if (chequeDate < fromDate || chequeDate > toDate) throw pdcError(`${label}: cheque date is outside the selected range.`);
    if (rows[index].amount != null && toPaise(rows[index].amount) !== toPaise(receipt.receiptAmount)) {
      throw pdcError(`${label}: the amount has changed. Reload the cheque list.`);
    }
    if (!await pdcBanksMatch(resolveBank, bankAccount, receipt, instrument)) {
      throw pdcError(`${label}: the receipt and instrument must match the selected house bank.`);
    }
    const alreadyInThisDraft = instrument.status === "DRAFT_DOCKET" && String(instrument.currentDocketId) === docketIdText;
    if (!alreadyInThisDraft) {
      if (instrument.status !== "HELD") throw pdcError(`${label}: cheque status is ${instrument.status}.`);
      const reserved = await ChequeInstrument.updateOne(
        tenantFilter(req, { _id: instrument._id, status: "HELD", currentDocketId: null, __v: instrument.__v }),
        { $set: { status: "DRAFT_DOCKET", currentDocketId: docketId, expectedClearingDate: String(rows[index].expectedClearingDate || rows[index].clearingDate || "") }, $inc: { __v: 1 } },
        { session },
      );
      if (reserved.modifiedCount !== 1) throw pdcError(`Cheque ${receipt.chequeNo} is already included in another active PDC docket.`);
      await appendChequeEvent(req, {
        chequeInstrumentId: instrument._id, eventType: "DOCKETED", fromStatus: "HELD", toStatus: "DRAFT_DOCKET",
        effectiveDate: String(rows[index].expectedClearingDate || rows[index].clearingDate || receipt.receiptDate || ""), docketId,
      }, session);
    }
    const locked = await Receipt.updateOne(tenantFilter(req, {
      _id: receipt._id, status: { $ne: "REVERSED" },
      $or: [{ pdcDocketId: { $exists: false } }, { pdcDocketId: "" }, { pdcDocketId: null }, { pdcDocketId: docketIdText }],
    }), { $set: { pdcDocketId: docketIdText } }, { session });
    if (locked.matchedCount !== 1) throw pdcError(`Cheque ${receipt.chequeNo} is already included in another active PDC docket.`);
    Object.assign(rows[index], {
      receiptId: String(receipt._id), receiptNo: receipt.rno,
      chequeInstrumentId: instrument._id,
      receiptSeries: receiptVoucherSeries(receipt) || "REC", chequeNo: receipt.chequeNo,
      chequeDate: receipt.chequeDate, amount: Number(receipt.receiptAmount || 0),
      receiptTrnBank: receipt.drawerBankName || "", partyCode: receipt.partyId || "", partyName: receipt.partyName || "",
      status: "DRAFT_DOCKET", actualClearanceDate: "",
    });
  }
  return receipts;
};

// A save that lost the race to the same request answers with the voucher that
// request saved. Any other failure is reported as it is.
const repeatedVoucher = async (request, Model, error, voucher) => {
  try {
    const saved = request && error?.statusCode !== 400 ? await request.replay(Model) : null;
    if (saved) return { saved };
  } catch (replayError) { return { err: replayError }; }
  return { err: error?.code === 11000 ? pdcError(`This ${voucher} number is already used. Please save again.`) : error };
};

router.get(
  "/pdc-docket-next-no",
  securityRouter.authorizeRequest("TRANSACTIONS", "PDC_DOCKET", "view"),
  async (req, res) => {
    try {
      const series = String(req.query.docSeries || "PDC").trim();
      const numbers = firmVoucherNumbers(PDCDocket, "docVNo", req.auth, { docSeries: series });
      const nextNo = await previewVoucherNumber(req.auth, {
        counter: { documentType: "PDC_DOCKET", series, documentDate: businessDateIST() },
        takenFrom: numbers.takenFrom, minimumValue: await numbers.lastAutomatic(),
      });
      return res.json({ success: true, nextNo });
    } catch {
      return res.status(500).json({ success: false, message: "PDC docket number could not be loaded." });
    }
  }
);

router.get(
  "/pdc-docket/eligible-cheques",
  securityRouter.authorizeRequest("TRANSACTIONS", "PDC_DOCKET", "view"),
  async (req, res) => {
    try {
      const houseBank = pdcHouseBankKey(req.query);
      const fromDate = normalizePdcChequeDate(req.query.fromDate);
      const toDate = normalizePdcChequeDate(req.query.toDate);
      const clearingType = String(req.query.clearingType || "").trim();
      const clearingDate = String(req.query.clearingDate || "").trim();

      if (!houseBank || !fromDate || !toDate) {
        return res.status(400).json({
          success: false,
          message: "House Bank, From Date and To Date are required to load cheques.",
        });
      }

      if (fromDate > toDate) {
        return res.json({ success: true, data: [], count: 0 });
      }

      const editDocketId = String(req.query.docketId || "").trim();
      if (editDocketId && !mongoose.isValidObjectId(editDocketId)) return res.status(400).json({ success: false, message: "Invalid PDC docket." });
      if (editDocketId && !(await PDCDocket.exists(tenantFilter(req, { _id: editDocketId, status: { $ne: "REVERSED" }, documentStatus: "DRAFT" })))) return res.status(409).json({ success: false, message: "Only a draft PDC docket can be edited." });
      const resolveBank = pdcBankResolver(req);
      const account = await resolveBank(houseBank);
      if (!account) throw pdcError("Select an active house bank for this firm.", 400);
      const bankAliases = [account.accountName, account.accountCode, String(account._id)].filter(Boolean);
      const bankPatterns = bankAliases.map(value => new RegExp(`^\\s*${String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i"));
      const receipts = await Receipt.find(tenantFilter(req, {
        status: { $nin: ["REVERSED", "CANCELLED", "VOIDED"] },
        chequeNo: { $exists: true, $nin: ["", null] },
        bankCash: { $in: bankPatterns },
      }))
        .select("_id rno billSeries receiptSeries partyId partyCode partyName bankCash bankCashGroup receiptMode paymentMode upiId transactionNo receiptAmount chequeNo chequeDate drawerBankName drawerBank drawerBankBranch branch pdcDocketId")
        .sort({ chequeDate: 1, rno: 1, _id: 1 })
        .lean();

      const matchingReceipts = buildEligiblePdcChequeRows(receipts, { houseBank: account.accountName || houseBank, bankAliases, fromDate, toDate, clearingType, clearingDate });
      const instruments = matchingReceipts.length ? await ChequeInstrument.find(tenantFilter(req, {
        sourceReceiptId: { $in: matchingReceipts.map(row => row.receiptId) },
      })).select("_id sourceReceiptId status currentDocketId houseBankAccountId").lean() : [];
      const instrumentsByReceipt = new Map(instruments.map(item => [String(item.sourceReceiptId), item]));
      const receiptsById = new Map(receipts.map(item => [String(item._id), item]));

      // Receipt cheque dates from desktop imports can be stored as DD/MM/YYYY
      // or as an ISO timestamp.  A MongoDB string range would compare those
      // raw formats lexicographically and silently omit valid cheques.  The
      // shared eligibility helper normalizes both the receipt and requested
      // dates before applying the inclusive bank/date filters.
      const data = [];
      for (const row of matchingReceipts) {
        const instrument = instrumentsByReceipt.get(row.receiptId);
        const receipt = receiptsById.get(row.receiptId);
        const receiptBank = await resolveBank(receipt.bankCash);
        if (!receiptBank || String(receiptBank._id) !== String(account._id)) continue;
        const available = instrument?.status === "HELD" && !instrument.currentDocketId && !receipt.pdcDocketId;
        const inDraft = editDocketId && instrument?.status === "DRAFT_DOCKET" && String(instrument.currentDocketId) === editDocketId;
        const unverified = (!instrument || instrument.status === "LEGACY_UNVERIFIED") && !receipt.pdcDocketId;
        if (!available && !inDraft && !unverified) continue;
        if ((available || inDraft) && !await pdcBanksMatch(resolveBank, account, receipt, instrument)) continue;
        data.push({ ...row, chequeInstrumentId: instrument ? String(instrument._id) : "", selectable: Boolean(available || inDraft), unverified: Boolean(unverified) });
      }
      data.sort((a, b) => normalizePdcChequeDate(a.chequeDate).localeCompare(normalizePdcChequeDate(b.chequeDate)) || Number(a.receiptNo) - Number(b.receiptNo));
      data.forEach((row, index) => { row.srNo = index + 1; });

      res.set("Cache-Control", "no-store");
      return res.json({ success: true, data, count: data.length });
    } catch (error) {
      console.error("PDC eligible-cheque lookup error:", error);
      return res.status(error.statusCode || 500).json({
        success: false,
        message: error.statusCode ? error.message : "Unable to load PDC cheques.",
      });
    }
  }
);

router.post(
  "/pdc-docket",
  securityRouter.authorizeRequest("TRANSACTIONS", "PDC_DOCKET", "add"),
  async (req, res) => {
    const session = await mongoose.startSession();
    let request;
    try {
        request = voucherRequest(req, { documentType: "PDC_DOCKET", numberField: "docVNo" });
        let replayed = false;
        const distributorId = req.auth.distributorId, firmId = req.auth.firmId, docSeries = String(req.body.docSeries || "PDC").trim();
        const importedDocVNo = Number(req.body.docVNo || 0);
        let data;
        await session.withTransaction(async () => {
          data = await request.replay(PDCDocket, session);
          replayed = Boolean(data);
          if (replayed) return;
          await requireOpenVoucherPeriod(req, [pdcDocketDate(req.body)], session, "PDC docket");
          let docVNo = importedDocVNo, manualNumber;
          if (req.body._desktopImport !== true || !(docVNo > 0)) {
            const numbers = firmVoucherNumbers(PDCDocket, "docVNo", req.auth, { docSeries }, session);
            const counter = { documentType: "PDC_DOCKET", series: docSeries, documentDate: req.body.pdcDate || req.body.docDate };
            const minimumValue = await numbers.lastAutomatic();
            ({ number: docVNo, manualNumber } = req.body._desktopImport === true
              ? { number: await nextDocumentNumber({ distributorId, firmId, ...counter, minimumValue, session }) }
              : await assignVoucherNumber(req.auth, { voucher: "PDC docket", value: req.body.docVNo, counter, takenFrom: numbers.takenFrom, minimumValue, session }));
          }
          const docketId = request.fields._id;
          const rows = Array.isArray(req.body.cheques) ? req.body.cheques.map((row) => ({ ...row })) : [];
          await reservePdcReceipts(req, rows, docketId, session, req.body);
          const totals = { totalCheques: rows.length, totalAmount: Number(rows.reduce((sum, row) => sum + Number(row.amount || 0), 0).toFixed(2)) };
          const input = buildPdcDocketUpdate({ ...req.body, docSeries, docVNo }, { distributorId, firmId });
          [data] = await PDCDocket.create([{
            ...input, ...totals, ...request.fields, manualNumber, cheques: rows, distributorId, firmId, docSeries, docVNo,
            documentStatus: "DRAFT", expectedClearingDate: String(input.expectedClearingDate || input.clearingDate || ""),
          }], { session });
          await writeAuditEvent(req, { entityType: "PDC_DOCKET", entityId: String(data._id), action: "CREATE_DRAFT", after: data.toObject() }, session);
        });

        res.status(replayed ? 200 : 201).json({
            success: true,
            ...(replayed ? { idempotent: true } : {}),
            data
        });

    } catch (error) {
        const { saved, err } = await repeatedVoucher(request, PDCDocket, error, "PDC docket");
        if (saved) return res.json({ success: true, idempotent: true, data: saved });

        res.status(err.statusCode || 500).json({
            success: false,
            message: err.statusCode ? err.message : "The PDC Docket could not be saved."
        });

    } finally { await session.endSession(); }
});
/* ==========================
   UPDATE PDC DOCKET
========================== */

router.put(
  "/pdc-docket/:id",
  securityRouter.authorizeRequest(
    "TRANSACTIONS",
    "PDC_DOCKET",
    "edit"
  ),
  async (req, res) => {
    const session = await mongoose.startSession();
    try {
      const pdcId = String(req.params.id || "").trim();

      if (!mongoose.Types.ObjectId.isValid(pdcId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid PDC Docket ID."
        });
      }

      const existing = await PDCDocket.findOne(tenantFilter(req, { _id: pdcId }));

      if (!existing) {
        return res.status(404).json({
          success: false,
          message: "PDC Docket not found."
        });
      }

      const body = req.body || {};

      const distributorId = String(req.auth.distributorId || "").trim();
      const firmId = String(req.auth.firmId || "").trim();
      if ((body.distributorId && String(body.distributorId).trim() !== distributorId) ||
          (body.firmId && String(body.firmId).trim() !== firmId)) {
        return res.status(403).json({ success: false, message: "The requested firm does not match your session." });
      }

      const docSeries = String(
        body.docSeries || ""
      ).trim();

      const docVNo =
        Number(body.docVNo) || 0;

      const duplicate =
        await PDCDocket.findOne({
          _id: { $ne: pdcId },

          distributorId,
          firmId,

          docSeries,
          docVNo
        });

      if (duplicate) {
        return res.status(400).json({
          success: false,
          message:
            `${docSeries}-${docVNo} already exists.`
        });
      }

      const updateData = buildPdcDocketUpdate({
        ...body,
        docSeries,
        docVNo,
      }, { distributorId, firmId });

      let updated;
      await session.withTransaction(async () => {
        const current = await PDCDocket.findOne(tenantFilter(req, { _id: pdcId, status: { $ne: "REVERSED" } })).session(session);
        if (!current) throw pdcError("PDC docket not found or already reversed.", 404);
        if (current.documentStatus !== "DRAFT") throw pdcError("A presented or closed PDC docket cannot be edited. Cancel it through the cheque workflow instead.");
        if (body.expectedUpdatedAt !== undefined) requireCurrentVersion(body, current, "PDC docket");
        await requireOpenVoucherPeriod(req, [pdcDocketDate(current), pdcDocketDate({ depositDate: updateData.depositDate ?? current.depositDate })], session, "PDC docket");
        const submittedReceiptIds = new Set(updateData.cheques.map(row => String(row.receiptId || "")).filter(Boolean));
        const draftInstruments = await ChequeInstrument.find(tenantFilter(req, { currentDocketId: current._id, status: "DRAFT_DOCKET" })).session(session);
        const released = draftInstruments.filter(instrument => !submittedReceiptIds.has(String(instrument.sourceReceiptId)));
        for (const instrument of released) {
          const releasedResult = await ChequeInstrument.updateOne(tenantFilter(req, { _id: instrument._id, status: "DRAFT_DOCKET", currentDocketId: current._id, __v: instrument.__v }), { $set: { status: "HELD", currentDocketId: null, expectedClearingDate: "" }, $inc: { __v: 1 } }, { session });
          if (releasedResult.modifiedCount !== 1) throw pdcError("A draft cheque changed. Reload and retry.");
          await appendChequeEvent(req, { chequeInstrumentId: instrument._id, eventType: "UNDOCKETED", fromStatus: "DRAFT_DOCKET", toStatus: "HELD", effectiveDate: String(body.depositDate || current.depositDate || ""), docketId: current._id }, session);
        }
        const receipts = await reservePdcReceipts(req, updateData.cheques, current._id, session, updateData);
        updateData.totalCheques = updateData.cheques.length;
        updateData.totalAmount = Number(updateData.cheques.reduce((sum, row) => sum + row.amount, 0).toFixed(2));
        await Receipt.updateMany(tenantFilter(req, { pdcDocketId: pdcId, _id: { $nin: receipts.map((receipt) => receipt._id) } }), { $set: { pdcDocketId: "" } }, { session });
        const expectedClearingDate = String(updateData.expectedClearingDate || updateData.clearingDate || "");
        await ChequeInstrument.updateMany(tenantFilter(req, { currentDocketId: current._id, status: "DRAFT_DOCKET" }), { $set: { expectedClearingDate } }, { session });
        Object.assign(current, updateData, { expectedClearingDate, documentStatus: "DRAFT" });
        updated = await current.save({ session });
        await writeAuditEvent(req, { entityType: "PDC_DOCKET", entityId: String(current._id), action: "EDIT_DRAFT", before: existing.toObject(), after: updated.toObject() }, session);
      });

      res.json({
        success: true,
        message:
          "PDC Docket Updated Successfully",
        data: updated
      });

    } catch (err) {

      console.error(err);

      res.status(err.statusCode || 500).json({
        success: false,
        message: err.statusCode ? err.message : "The PDC Docket could not be saved."
      });

    } finally { await session.endSession(); }
  }
);
router.get(
  "/pdc-docket",
  securityRouter.authorizeRequest("TRANSACTIONS", "PDC_DOCKET", "view"),
  async (req, res) => {
    try {

        const records = await PDCDocket
            .find(tenantFilter(req, { status: { $ne: "REVERSED" } }))
            .sort({ createdAt: -1 });

        res.json({
            success: true,
            data: records
        });

    } catch (err) {

        res.status(500).json({
            success: false,
            message: "The voucher could not be loaded. Please try again."
        });

    }
});

/* =========================================================
   PDC DOCKET LIST - BACKEND PAGINATION

   Existing:
   GET /api/transaction/pdc-docket
   remains unchanged.

   New:
   GET /api/transaction/pdc-docket/list
   is used only by the PDC Docket list grid.
   ========================================================= */

router.get(
    "/pdc-docket/list",
    securityRouter.authorizeRequest("TRANSACTIONS", "PDC_DOCKET", "view"),
    async (req, res) => {
        try {
            const distributorId = String(
                req.query.distributorId || ""
            ).trim();

            const firmId = String(
                req.query.firmId || ""
            ).trim();

            const search = String(
                req.query.search || ""
            ).trim();

            const fromDepositDate = String(
                req.query.fromDepositDate || ""
            ).trim();

            const toDepositDate = String(
                req.query.toDepositDate || ""
            ).trim();

            const houseBank = String(
                req.query.houseBank || ""
            ).trim();

            const pdcType = String(
                req.query.pdcType || ""
            ).trim();

            const docketNo = String(
                req.query.docketNo || ""
            ).trim();

            const requestedPage =
                Number.parseInt(
                    req.query.page,
                    10
                );

            const requestedLimit =
                Number.parseInt(
                    req.query.limit,
                    10
                );

            const page =
                Number.isFinite(requestedPage) &&
                requestedPage > 0
                    ? requestedPage
                    : 1;

            const limit =
                Number.isFinite(requestedLimit) &&
                requestedLimit > 0
                    ? Math.min(
                        requestedLimit,
                        100
                    )
                    : 10;

            if (!distributorId || !firmId) {
                return res.status(400).json({
                    success: false,
                    message:
                        "distributorId and firmId are required"
                });
            }

            const escapeRegex = (value) =>
                String(value || "").replace(
                    /[.*+?^${}()|[\]\\]/g,
                    "\\$&"
                );

            // Only this firm's own records. An untagged older record has no known
            // owner, so it is not shown to any firm.
            const filter = {
              $and: [tenantFilter(req, listStatusFilter(req.query.status))],
            };

            const andConditions = [];

            /* =========================
               DEPOSIT DATE FILTER
               ========================= */

            if (
                fromDepositDate ||
                toDepositDate
            ) {
                const dateCondition = {};

                if (fromDepositDate) {
                    dateCondition.$gte =
                        fromDepositDate;
                }

                if (toDepositDate) {
                    dateCondition.$lte =
                        toDepositDate;
                }

                andConditions.push({
                    depositDate:
                        dateCondition
                });
            }

            /* =========================
               HOUSE BANK FILTER
               ========================= */

            if (houseBank) {
                const bankRegex =
                    new RegExp(
                        escapeRegex(
                            houseBank
                        ),
                        "i"
                    );

                andConditions.push({
                    $or: [
                        {
                            houseBank:
                                bankRegex
                        },
                        {
                            bankName:
                                bankRegex
                        },
                        {
                            houseBankId:
                                bankRegex
                        },
                        {
                            houseBankName:
                                bankRegex
                        }
                    ]
                });
            }

            /* =========================
               PDC / CLEARING TYPE FILTER
               ========================= */

            if (pdcType) {
                andConditions.push({
                    clearingType: {
                        $regex:
                            escapeRegex(
                                pdcType
                            ),
                        $options: "i"
                    }
                });
            }

            /* =========================
               DOCKET NUMBER FILTER
               ========================= */

            if (docketNo) {
                const numericDocketNo =
                    Number(docketNo);

                const docketConditions = [
                    {
                        docSeries: {
                            $regex:
                                escapeRegex(
                                    docketNo
                                ),
                            $options: "i"
                        }
                    }
                ];

                if (
                    Number.isFinite(
                        numericDocketNo
                    )
                ) {
                    docketConditions.push({
                        docVNo:
                            numericDocketNo
                    });
                }

                andConditions.push({
                    $or:
                        docketConditions
                });
            }

            /* =========================
               MAIN SEARCH
               ========================= */

            if (search) {
                const searchRegex =
                    new RegExp(
                        escapeRegex(search),
                        "i"
                    );

                const numericSearch =
                    Number(search);

                const searchConditions = [
                    {
                        depositDate:
                            searchRegex
                    },

                    {
                        docSeries:
                            searchRegex
                    },

                    {
                        houseBank:
                            searchRegex
                    },

                    {
                        bankName:
                            searchRegex
                    },

                    {
                        houseBankId:
                            searchRegex
                    },

                    {
                        houseBankName:
                            searchRegex
                    },

                    {
                        fromDate:
                            searchRegex
                    },

                    {
                        toDate:
                            searchRegex
                    },

                    {
                        clearingType:
                            searchRegex
                    },

                    {
                        clearingDate:
                            searchRegex
                    },

                    {
                        narration:
                            searchRegex
                    },

                    {
                        "cheques.chequeNo":
                            searchRegex
                    },

                    {
                        "cheques.chequeDate":
                            searchRegex
                    },

                    {
                        "cheques.clearingDate":
                            searchRegex
                    },

                    {
                        "cheques.receiptSeries":
                            searchRegex
                    },

                    {
                        "cheques.receiptTrnBank":
                            searchRegex
                    },

                    {
                        "cheques.branch":
                            searchRegex
                    },

                    {
                        "cheques.partyCode":
                            searchRegex
                    },

                    {
                        "cheques.partyName":
                            searchRegex
                    }
                ];

                if (
                    search !== "" &&
                    Number.isFinite(
                        numericSearch
                    )
                ) {
                    searchConditions.push(
                        {
                            docVNo:
                                numericSearch
                        },

                        {
                            totalAmount:
                                numericSearch
                        },

                        {
                            totalCheques:
                                numericSearch
                        },

                        {
                            "cheques.receiptNo":
                                numericSearch
                        },

                        {
                            "cheques.amount":
                                numericSearch
                        }
                    );
                }

                andConditions.push({
                    $or:
                        searchConditions
                });
            }

            if (
                andConditions.length > 0
            ) {
                filter.$and.push(
                    ...andConditions
                );
            }

            /* =========================
               COUNT FILTERED RECORDS
               ========================= */

            const totalRecords =
                await PDCDocket.countDocuments(
                    filter
                );

            const totalPages =
                Math.max(
                    1,
                    Math.ceil(
                        totalRecords /
                        limit
                    )
                );

            /*
             * Prevent an invalid page after deleting
             * the last record from the current page.
             */
            const currentPage =
                Math.min(
                    page,
                    totalPages
                );

            const skip =
                (
                    currentPage -
                    1
                ) *
                limit;

            /* =========================
               LOAD CURRENT PAGE
               ========================= */

            const records =
                await PDCDocket.find(
                    filter
                )
                    .sort({
                        depositDate: -1,
                        docVNo: -1,
                        createdAt: -1,
                        _id: -1
                    })
                    .skip(skip)
                    .limit(limit)
                    .lean();

            return res.json({
                success: true,

                records,

                data:
                    records,

                count:
                    records.length,

                pagination: {
                    currentPage,

                    page:
                        currentPage,

                    limit,

                    totalRecords,

                    totalPages,

                    hasPreviousPage:
                        currentPage > 1,

                    hasNextPage:
                        currentPage <
                        totalPages,

                    startRecord:
                        totalRecords === 0
                            ? 0
                            : skip + 1,

                    endRecord:
                        totalRecords === 0
                            ? 0
                            : Math.min(
                                skip +
                                records.length,
                                totalRecords
                            )
                },

                appliedFilters: {
                    search,
                    fromDepositDate,
                    toDepositDate,
                    houseBank,
                    pdcType,
                    docketNo
                }
            });
        } catch (error) {
            console.error(
                "PDC Docket pagination error:",
                error
            );

            return res.status(500).json({
                success: false,
                message:
                    "Failed to load PDC Docket list",
            });
        }
    }
);

router.get("/pdc-docket/:id/print",
  securityRouter.authorizeRequest("TRANSACTIONS", "PDC_DOCKET", "view"),
  async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: "Invalid PDC docket reference." });
    }
    try {
      const docket = await PDCDocket.findOne(tenantFilter(req, {
        _id: req.params.id, status: { $ne: "REVERSED" },
      })).lean();
      if (!docket) return res.status(404).json({ success: false, message: "PDC docket not found in this firm." });

      const firm = await mongoose.model("Mas_Register").findOne(tenantFilter(req, {
        isActive: { $ne: false },
      })).select("firmCode firmName address1 address2 city state pinCode gstNo phoneNo mobileNo email -_id").lean();
      if (!firm?.firmName) return res.status(404).json({ success: false, message: "Set up this firm's name before printing its PDC docket." });

      const Bank = mongoose.model("Mas_OtherAccount");
      const bankFields = "accountName bankAccountNo ifscCode branchName branch -_id";
      const bankScope = tenantFilter(req, { accountGroup: /^\s*bank\s+accounts?\s*$/i });
      let bank = mongoose.isValidObjectId(docket.houseBankId)
        ? await Bank.findOne({ ...bankScope, _id: docket.houseBankId }).select(bankFields).lean()
        : null;
      const keys = [docket.houseBankId, docket.houseBank, docket.houseBankName, docket.bankName]
        .map(value => String(value || "").trim()).filter(Boolean);
      if (!bank && keys.length) {
        const matches = await Bank.find({
          ...bankScope, $or: [{ accountCode: { $in: keys } }, { accountName: { $in: keys } }],
        }).select(bankFields).limit(2).lean();
        if (matches.length === 1) [bank] = matches;
      }

      res.set("Cache-Control", "no-store");
      return res.json({ success: true, docket, firm, bank: bank || {} });
    } catch (error) {
      console.error("PDC print lookup failed:", error);
      return res.status(500).json({ success: false, message: "Unable to load PDC print details." });
    }
  },
);

router.post("/pdc-docket/:id/present",
  securityRouter.authorizeRequest("TRANSACTIONS", "PDC_DOCKET", "edit"),
  async (req, res) => {
    const id = req.params.id;
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: "Invalid docket reference." });
    let date;
    try {
      date = validateBusinessDate(String(req.body?.presentedDate || ""));
      if (date > businessDateIST()) throw new Error("Future presentation");
    } catch {
      return res.status(400).json({ success: false, message: "Enter a valid presentation date on or before today." });
    }
    const session = await mongoose.startSession();
    try {
      let docket;
      await session.withTransaction(async () => {
        docket = await PDCDocket.findOne(tenantFilter(req, { _id: id, status: { $ne: "REVERSED" } })).session(session);
        if (!docket) throw pdcError("PDC docket not found in this firm.", 404);
        if (["PRESENTED", "PARTIALLY_CLEARED", "CLOSED"].includes(docket.documentStatus) && docket.presentedDate === date) return;
        if (docket.documentStatus !== "DRAFT" || !docket.cheques.length) throw pdcError("Only a populated draft docket can be presented.");
        const depositDate = normalizePdcChequeDate(docket.depositDate);
        if (depositDate && date < depositDate) throw pdcError("Presentation cannot precede the docket deposit date.");
        await requireOpenVoucherPeriod(req, [date], session, "PDC docket");
        const instrumentIds = docket.cheques.map(row => row.chequeInstrumentId).filter(Boolean);
        if (instrumentIds.length !== docket.cheques.length) throw pdcError("The docket has incomplete cheque lifecycle records.");
        const instruments = await ChequeInstrument.find(tenantFilter(req, {
          _id: { $in: instrumentIds }, currentDocketId: docket._id, status: "DRAFT_DOCKET",
        })).session(session);
        const receipts = await Receipt.find(tenantFilter(req, {
          _id: { $in: instruments.map(item => item.sourceReceiptId) }, pdcDocketId: id,
          status: { $nin: ["REVERSED", "CANCELLED", "VOIDED"] },
        })).session(session).lean();
        const byReceipt = new Map(receipts.map(receipt => [String(receipt._id), receipt]));
        const byInstrument = new Map(instruments.map(instrument => [String(instrument._id), instrument]));
        if (instruments.length !== docket.cheques.length || receipts.length !== instruments.length) {
          throw pdcError("The docket, receipts or cheque instruments no longer match.");
        }
        const resolveBank = pdcBankResolver(req, session);
        const selectedBank = await resolveBank(pdcHouseBankKey(docket));
        for (const row of docket.cheques) {
          const instrument = byInstrument.get(String(row.chequeInstrumentId));
          const receipt = byReceipt.get(String(instrument?.sourceReceiptId));
          if (!receipt || !receiptHasCheque(receipt) || String(receipt._id) !== row.receiptId) throw pdcError("The docket and receipt no longer match.");
          if (!await pdcBanksMatch(resolveBank, selectedBank, receipt, instrument)) {
            throw pdcError(`${receiptChequeLabel(receipt)}: review the receipt and instrument bank mapping before presentation.`);
          }
          validateChequePresentationDate(receipt, date);
          const changed = await ChequeInstrument.updateOne(
            tenantFilter(req, { _id: instrument._id, currentDocketId: docket._id, status: "DRAFT_DOCKET", __v: instrument.__v }),
            { $set: { status: "PRESENTED", presentedDate: date }, $inc: { __v: 1 } }, { session },
          );
          if (changed.modifiedCount !== 1) throw pdcError("A cheque changed. Reload and retry.");
          await appendChequeEvent(req, {
            chequeInstrumentId: instrument._id, eventType: "PRESENTED", fromStatus: "DRAFT_DOCKET", toStatus: "PRESENTED",
            effectiveDate: date, docketId: docket._id, reason: "Bank presentation recorded",
          }, session);
          row.status = "PRESENTED";
        }
        docket.documentStatus = "PRESENTED";
        docket.presentedDate = date;
        await docket.save({ session });
        await writeAuditEvent(req, { entityType: "PDC_DOCKET", entityId: id, action: "PRESENT", after: { date } }, session);
      });
      return res.json({ success: true, data: docket });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "The docket could not be presented." });
    } finally {
      await session.endSession();
    }
  },
);

router.delete(
  "/pdc-docket/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "PDC_DOCKET", "delete"),
  async (req, res) => {
    const session = await mongoose.startSession();
    try {
        let docket;
        requireVoucherId(req.params.id, "PDC docket");
        await session.withTransaction(async () => {
        docket = await PDCDocket.findOne(tenantFilter(req, { _id: req.params.id, status: { $ne: "REVERSED" } })).session(session);
        if (!docket) throw pdcError("PDC Docket not found or already reversed.", 404);
        if (docket.documentStatus !== "DRAFT") {
          throw pdcError("Only a draft PDC docket can be cancelled. Presented, cleared, or bounced cheques must be handled through the cheque workflow.");
        }
        await requireOpenVoucherPeriod(req, [pdcDocketDate(docket)], session, "PDC docket");
        const before = docket.toObject();
        const instrumentIds = (docket.cheques || []).map(row => row.chequeInstrumentId).filter(Boolean);
        if (instrumentIds.length !== (docket.cheques || []).length) {
          throw pdcError("This legacy PDC docket has incomplete cheque lifecycle data and must be reconciled before cancellation.");
        }
        const instruments = instrumentIds.length
          ? await ChequeInstrument.find(tenantFilter(req, { _id: { $in: instrumentIds }, currentDocketId: docket._id, status: "DRAFT_DOCKET" })).session(session)
          : [];
        if (instruments.length !== instrumentIds.length) {
          throw pdcError("A cheque has progressed or changed since this draft docket was created. Reload and use the cheque workflow.");
        }
        for (const instrument of instruments) {
          const released = await ChequeInstrument.updateOne(
            tenantFilter(req, { _id: instrument._id, currentDocketId: docket._id, status: "DRAFT_DOCKET", __v: instrument.__v }),
            { $set: { status: "HELD", currentDocketId: null, expectedClearingDate: "" }, $inc: { __v: 1 } },
            { session },
          );
          if (released.modifiedCount !== 1) throw pdcError("A cheque changed while cancelling the draft docket. Reload and retry.");
          await appendChequeEvent(req, {
            chequeInstrumentId: instrument._id, eventType: "UNDOCKETED", fromStatus: "DRAFT_DOCKET", toStatus: "HELD",
            effectiveDate: String(docket.depositDate || ""), docketId: docket._id, reason: "Draft PDC docket cancelled",
          }, session);
        }
        const receipts = await Receipt.updateMany(
          tenantFilter(req, { pdcDocketId: String(docket._id) }),
          { $set: { pdcDocketId: "" } },
          { session },
        );
        if (receipts.matchedCount !== instruments.length) throw pdcError("The PDC docket receipts changed. Reload and retry.");
        docket.status = "REVERSED";
        docket.documentStatus = "CANCELLED";
        await docket.save({ session });
        await writeAuditEvent(req, { entityType: "PDC_DOCKET", entityId: String(docket._id), action: "CANCEL_DRAFT", before, after: docket.toObject() }, session);
        });

        res.json({
            success: true,
            message: "PDC Docket reversed successfully."
        });

    } catch (err) {

        res.status(err.statusCode || 500).json({
            success: false,
            message: err.statusCode ? err.message : "The PDC Docket could not be saved."
        });

    } finally { await session.endSession(); }
});

const voucherError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const pickFields = (body, names) => Object.fromEntries(names.filter((name) => body[name] !== undefined).map((name) => [name, body[name]]));
const contraFields = ["transactionDate", "transactionType", "amount", "narration", "companyId", "companyName"];

const contraAccounts = async (req, session, existing = {}) => {
  const { body } = req;
  const debit = String(body.debitAccountCode || body.toAccountCode || existing.debitAccountCode || "").trim();
  const credit = String(body.creditAccountCode || body.fromAccountCode || existing.creditAccountCode || "").trim();
  if (!debit || !credit) throw voucherError("Debit and credit accounts are required.");
  const ledger = async (value) => {
    const code = await postingLedgerCode(req.auth, value, session, { byCode: true, strict: true });
    // An imported account and one already on the voucher stay as they are.
    if (body._desktopImport === true || [existing.debitAccountCode, existing.creditAccountCode].includes(value)) return code;
    return (await resolvePaymentAccount(req.auth, code, "source", session)).accountCode;
  };
  const debitAccountCode = await ledger(debit);
  const creditAccountCode = await ledger(credit);
  if (debitAccountCode.toLowerCase() === creditAccountCode.toLowerCase()) throw voucherError("Select two different accounts for the transfer.");
  const names = await searchAccountNames(req, [debitAccountCode, creditAccountCode], session);
  return {
    debitAccountCode, debitAccountName: names.get(debitAccountCode) || "",
    creditAccountCode, creditAccountName: names.get(creditAccountCode) || "",
  };
};

const searchAccountNames = async (req, codes, session) => new Map((await mongoose.connection.collection("Mas_OtherAccount")
  .find(tenantFilter(req, { accountCode: { $in: codes } }), { session, projection: { accountCode: 1, accountName: 1 } }).toArray())
  .map((row) => [row.accountCode, row.accountName || ""]));

router.get(
  "/contra/accounts",
  securityRouter.authorizeRequest("TRANSACTIONS", "CONTRA", "view"),
  async (req, res) => {
    try {
      const purpose = ["cash", "bank"].includes(req.query.purpose) ? req.query.purpose : "source";
      return res.json({ success: true, data: await searchPaymentAccounts(req.auth, { purpose, search: req.query.search }) });
    } catch {
      return res.status(500).json({ success: false, message: "Accounts could not be loaded." });
    }
  }
);

router.post(
  "/contra",
  securityRouter.authorizeRequest("TRANSACTIONS", "CONTRA", "add"),
  async (req, res) => {
  const session = await mongoose.startSession();
  let request;
  try {
    requireRequestKey(req);
    request = voucherRequest(req, { documentType: "CONTRA", numberField: "tranVNo" });
    let data, replayed = false;
    await session.withTransaction(async () => {
      const distributorId = req.auth.distributorId, firmId = req.auth.firmId;
      data = await request.replay(Contra, session);
      replayed = Boolean(data);
      if (replayed) return;
      const amount = Number(req.body.amount || 0);
      if (!Number.isFinite(amount) || amount <= 0) throw Object.assign(new Error("Contra amount must be greater than zero."), { statusCode: 400 });
      if (!String(req.body.transactionDate || "").trim()) throw Object.assign(new Error("Contra transaction date is required."), { statusCode: 400 });
      if (!String(req.body.transactionType || "").trim()) throw Object.assign(new Error("Contra transaction type is required."), { statusCode: 400 });
      requireVoucherDate(req.body.transactionDate);
      await requireOpenVoucherPeriod(req, [String(req.body.transactionDate)], session, "contra voucher");
      const accounts = await contraAccounts(req, session);
      if (req.body._desktopImport !== true) await requireContraType(req, req.body.transactionType, accounts, session);
      const numbers = firmVoucherNumbers(Contra, "tranVNo", req.auth, {}, session);
      const counter = { documentType: "CONTRA", documentDate: req.body.transactionDate };
      const minimumValue = await numbers.lastAutomatic();
      const importedTranVNo = Number(req.body.tranVNo || 0);
      const { number: tranVNo, manualNumber } = req.body._desktopImport === true
        ? { number: importedTranVNo > 0 ? importedTranVNo : await nextDocumentNumber({ distributorId, firmId, ...counter, minimumValue, session }) }
        : await assignVoucherNumber(req.auth, { voucher: "contra voucher", value: req.body.tranVNo, counter, takenFrom: numbers.takenFrom, minimumValue, session });
      [data] = await Contra.create([{ ...pickFields(req.body, contraFields), ...accounts, ...request.fields, manualNumber, distributorId, firmId, tranVNo }], { session });
      await postBalancedJournal({
        distributorId, firmId, sourceType: "CONTRA", sourceId: String(data._id),
        documentNo: String(tranVNo), documentDate: String(req.body.transactionDate),
        createdBy: req.auth.userId, lines: [
          { accountCode: accounts.debitAccountCode, debit: amount, credit: 0, narration: req.body.narration || "Contra" },
          { accountCode: accounts.creditAccountCode, debit: 0, credit: amount, narration: req.body.narration || "Contra" },
        ],
      }, session);
      await writeAuditEvent(req, { entityType: "CONTRA", entityId: String(data._id), action: "CREATE", after: data.toObject() }, session);
    });
    return res.status(replayed ? 200 : 201).json({ success: true, ...(replayed ? { idempotent: true } : {}), data });
  } catch (error) {
    const { saved, err } = await repeatedVoucher(request, Contra, error, "contra voucher");
    if (saved) return res.json({ success: true, idempotent: true, data: saved });
    return res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : "Contra Voucher could not be saved." });
  } finally {
    await session.endSession();
  }
});

router.put(
  "/contra/:id",
  securityRouter.authorizeRequest(
    "TRANSACTIONS",
    "CONTRA",
    "edit"
  ),
  async (req, res) => {
    const session = await mongoose.startSession();
    try {
      let updated;
      const contraId = String(req.params.id || "").trim();
      if (!mongoose.Types.ObjectId.isValid(contraId)) {
        return res.status(400).json({ success: false, message: "Invalid Contra ID." });
      }
      const body = req.body || {};
      if (body.distributorId != null && String(body.distributorId) !== req.auth.distributorId ||
          body.firmId != null && String(body.firmId) !== req.auth.firmId) {
        return res.status(403).json({ success: false, message: "Voucher ownership cannot be reassigned." });
      }
      await session.withTransaction(async () => {
      const existing = await Contra.findOne(tenantFilter(req, { _id: contraId, status: { $ne: "REVERSED" } })).session(session).lean();
      if (!existing) throw voucherError("Contra Voucher not found.", 404);
      requireCurrentVersion(body, existing, "contra voucher");
      const { distributorId, firmId } = req.auth;
      const tranVNo = Number(body.tranVNo) || existing.tranVNo;
      requireSameNumber(existing, "tranVNo", tranVNo, "Contra voucher");
      if (await Contra.exists({ _id: { $ne: contraId }, distributorId, firmId, tranVNo }).session(session)) {
        throw voucherError(`Contra Voucher No ${tranVNo} already exists.`);
      }
      const documentDate = String(body.transactionDate || existing.transactionDate);
      if (body.transactionDate) requireVoucherDate(body.transactionDate);
      await requireOpenVoucherPeriod(req, [existing.transactionDate, documentDate], session, "contra voucher");
      const accounts = await contraAccounts(req, session, existing);
      const transactionType = body.transactionType ?? existing.transactionType;
      // An older voucher keeps its type while its type and accounts stay as saved.
      if (["debitAccountCode", "creditAccountCode"].some((field) => accounts[field] !== existing[field]) || transactionType !== existing.transactionType) {
        await requireContraType(req, transactionType, accounts, session);
      }
      const updateData = { ...pickFields(body, contraFields), ...accounts, tranVNo };

      const amount = Number(body.amount ?? existing.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw Object.assign(new Error("Contra amount must be greater than zero."), { statusCode: 400 });
      await reverseSourceJournal({
        distributorId, firmId, sourceType: "CONTRA", sourceId: contraId,
        createdBy: req.auth.userId, documentDate: existing.transactionDate,
        reason: "Contra Voucher edit reversal", requirePostedJournal: true,
      }, session);
      updated =
        await Contra.findOneAndUpdate(
          tenantFilter(req, { _id: contraId }),
          updateData,
          {
            returnDocument: "after",
            runValidators: true,
            session
          }
        );
      await postBalancedJournal({
        distributorId, firmId, sourceType: "CONTRA", sourceId: contraId,
        documentNo: String(tranVNo), documentDate: String(body.transactionDate || existing.transactionDate),
        createdBy: req.auth.userId, lines: [
          { accountCode: accounts.debitAccountCode, debit: amount, credit: 0, narration: body.narration || "Contra edit" },
          { accountCode: accounts.creditAccountCode, debit: 0, credit: amount, narration: body.narration || "Contra edit" },
        ],
      }, session);
      await writeAuditEvent(req, { entityType: "CONTRA", entityId: contraId, action: "EDIT_REPOST", before: existing, after: updated.toObject() }, session);
      });
      return res.json({
        success: true,
        message: "Contra Updated Successfully",
        data: updated
      });

    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        message: error.statusCode ? error.message : "Contra Voucher could not be updated."
      });

    } finally {
      await session.endSession();
    }
  }
);

router.get(
  "/contra",
  securityRouter.authorizeRequest("TRANSACTIONS", "CONTRA", "view"),
  async (req, res) => {
  try {

    const records = await Contra
      .find(tenantFilter(req, { status: { $ne: "REVERSED" } }))
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      data: records
    });

  } catch (err) {

    res.status(500).json({
      success: false,
      message: "The voucher could not be loaded. Please try again."
    });

  }
});

 /* =========================================================
   CONTRA LIST - BACKEND PAGINATION

   Existing:
   GET /api/transaction/contra

   New:
   GET /api/transaction/contra/list
   ========================================================= */

router.get(
  "/contra/list",
  securityRouter.authorizeRequest("TRANSACTIONS", "CONTRA", "view"),
  async (req, res) => {
    try {
      const distributorId =
        String(
          req.query.distributorId ||
          ""
        ).trim();

      const firmId =
        String(
          req.query.firmId ||
          ""
        ).trim();

      const search =
        String(
          req.query.search ||
          ""
        ).trim();

      const fromDate =
        String(
          req.query.fromDate ||
          ""
        ).trim();

      const toDate =
        String(
          req.query.toDate ||
          ""
        ).trim();

      const transactionType =
        String(
          req.query.transactionType ||
          ""
        ).trim();

      const voucherNo =
        String(
          req.query.voucherNo ||
          ""
        ).trim();

      const narration =
        String(
          req.query.narration ||
          ""
        ).trim();

      const requestedPage =
        Number.parseInt(
          req.query.page,
          10
        );

      const requestedLimit =
        Number.parseInt(
          req.query.limit,
          10
        );

      const page =
        Number.isFinite(
          requestedPage
        ) &&
        requestedPage > 0
          ? requestedPage
          : 1;

      const limit =
        Number.isFinite(
          requestedLimit
        ) &&
        requestedLimit > 0
          ? Math.min(
              requestedLimit,
              100
            )
          : 10;

      if (
        !distributorId ||
        !firmId
      ) {
        return res
          .status(400)
          .json({
            success: false,
            message:
              "distributorId and firmId are required",
          });
      }

      const escapeRegex = (
        value
      ) =>
        String(
          value || ""
        ).replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&"
        );

      // Only this firm's own records. An untagged older record has no known
      // owner, so it is not shown to any firm.
      const filter = {
        $and: [tenantFilter(req, listStatusFilter(req.query.status))],
      };

      const andConditions = [];

      /* =========================
         TRANSACTION DATE FILTER
         ========================= */

      if (
        fromDate ||
        toDate
      ) {
        const dateCondition = {};

        if (fromDate) {
          dateCondition.$gte =
            fromDate;
        }

        if (toDate) {
          dateCondition.$lte =
            toDate;
        }

        andConditions.push({
          transactionDate:
            dateCondition,
        });
      }

      /* =========================
         TRANSACTION TYPE FILTER
         ========================= */

      if (transactionType) {
        andConditions.push({
          transactionType: {
            $regex:
              escapeRegex(
                transactionType
              ),
            $options: "i",
          },
        });
      }

      /* =========================
         VOUCHER NUMBER FILTER
         ========================= */

      if (voucherNo) {
        const numericVoucherNo =
          Number(voucherNo);

        if (
          Number.isFinite(
            numericVoucherNo
          )
        ) {
          andConditions.push({
            tranVNo:
              numericVoucherNo,
          });
        } else {
          /*
           * tranVNo is numeric, so a
           * non-numeric voucher filter
           * cannot match any record.
           */
          andConditions.push({
            _id: null,
          });
        }
      }

      /* =========================
         NARRATION FILTER
         ========================= */

      if (narration) {
        andConditions.push({
          narration: {
            $regex:
              escapeRegex(
                narration
              ),
            $options: "i",
          },
        });
      }

      /* =========================
         MAIN SEARCH
         ========================= */

      if (search) {
        const searchRegex =
          new RegExp(
            escapeRegex(search),
            "i"
          );

        const numericSearch =
          Number(search);

        const searchConditions = [
          {
            transactionDate:
              searchRegex,
          },

          {
            transactionType:
              searchRegex,
          },

          {
            narration:
              searchRegex,
          },

          {
            companyId:
              searchRegex,
          },

          {
            companyName:
              searchRegex,
          },

          {
            status:
              searchRegex,
          },
        ];

        if (
          Number.isFinite(
            numericSearch
          )
        ) {
          searchConditions.push(
            {
              tranVNo:
                numericSearch,
            },
            {
              amount:
                numericSearch,
            }
          );
        }

        andConditions.push({
          $or:
            searchConditions,
        });
      }

      if (
        andConditions.length > 0
      ) {
        filter.$and.push(
          ...andConditions
        );
      }

      /* =========================
         COUNT RECORDS
         ========================= */

      const totalRecords =
        await Contra.countDocuments(
          filter
        );

      const totalPages =
        Math.max(
          1,
          Math.ceil(
            totalRecords /
            limit
          )
        );

      const currentPage =
        Math.min(
          page,
          totalPages
        );

      const skip =
        (
          currentPage -
          1
        ) *
        limit;

      /* =========================
         LOAD CURRENT PAGE
         ========================= */

      const records =
        await Contra.find(
          filter
        )
          .sort({
            transactionDate: -1,
            tranVNo: -1,
            createdAt: -1,
            _id: -1,
          })
          .skip(skip)
          .limit(limit)
          .lean();

      return res.json({
        success: true,

        records,

        data: records,

        count:
          records.length,

        pagination: {
          currentPage,

          page:
            currentPage,

          limit,

          totalRecords,

          totalPages,

          hasPreviousPage:
            currentPage > 1,

          hasNextPage:
            currentPage <
            totalPages,

          startRecord:
            totalRecords === 0
              ? 0
              : skip + 1,

          endRecord:
            totalRecords === 0
              ? 0
              : Math.min(
                  skip +
                  records.length,
                  totalRecords
                ),
        },

        appliedFilters: {
          search,
          fromDate,
          toDate,
          transactionType,
          voucherNo,
          narration,
        },
      });
    } catch (error) {
      console.error(
        "Contra pagination error:",
        error
      );

      return res
        .status(500)
        .json({
          success: false,
          message:
            "Failed to load Contra list",
        });
    }
  }
);

router.delete(
  "/contra/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "CONTRA", "delete"),
  async (req, res) => {
  const session = await mongoose.startSession();
  try {
    requireVoucherId(req.params.id, "contra voucher");
    await session.withTransaction(async () => {
      const existing = await Contra.findOne(tenantFilter(req, { _id: req.params.id, status: { $ne: "REVERSED" } })).session(session);
      if (!existing) throw Object.assign(new Error("Contra Voucher not found or already reversed."), { statusCode: 404 });
      await requireOpenVoucherPeriod(req, [existing.transactionDate], session, "contra voucher");
      const before = existing.toObject();
      await reverseSourceJournal({
        distributorId: req.auth.distributorId, firmId: req.auth.firmId,
        sourceType: "CONTRA", sourceId: String(existing._id), createdBy: req.auth.userId,
        documentDate: existing.transactionDate, reason: "Contra cancellation", requirePostedJournal: true,
      }, session);
      existing.status = "REVERSED";
      await existing.save({ session });
      await writeAuditEvent(req, { entityType: "CONTRA", entityId: String(existing._id), action: "REVERSE", before, after: existing.toObject() }, session);
    });
    return res.json({ success: true });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : "Contra could not be reversed." });
  } finally {
    await session.endSession();
  }
});
router.get(
  "/contra-next-no",
  securityRouter.authorizeRequest("TRANSACTIONS", "CONTRA", "view"),
  async (req, res) => {
    try {
      const { distributorId, firmId } = req.auth;

      const numbers = firmVoucherNumbers(Contra, "tranVNo", { distributorId, firmId });
      const nextNo = await previewVoucherNumber({ distributorId, firmId }, {
        counter: { documentType: "CONTRA", documentDate: businessDateIST() },
        takenFrom: numbers.takenFrom, minimumValue: await numbers.lastAutomatic(),
      });

      return res.json({
        success: true,
        nextNo,
      });
    } catch (error) {
      console.error(
        "Contra next number error:",
        error
      );

      return res
        .status(500)
        .json({
          success: false,
          message:
            "The voucher could not be loaded. Please try again.",
        });
    }
  }
);
const collectionFields = [
  "collectionDate", "collectionType", "narration", "totalCollectionAmount", "totalCashCollection",
  "totalChequeCollection", "totalBills", "bills", "companyId", "companyName",
];

router.post(
  "/collection-voucher",
  securityRouter.authorizeRequest("TRANSACTIONS", "COLLECTION_VOUCHER", "add"),
  async (req, res) => {
    const session = await mongoose.startSession();
    let request;
    try {
      requireRequestKey(req);
      request = voucherRequest(req, { documentType: "COLLECTION_VOUCHER", numberField: "colVNo" });
      let data, replayed = false;
      await session.withTransaction(async () => {
        const distributorId = req.auth.distributorId, firmId = req.auth.firmId;
        data = await request.replay(CollectionVoucher, session);
        replayed = Boolean(data);
        if (replayed) return;
        if (!String(req.body.collectionDate || "").trim()) throw Object.assign(new Error("Collection date is required."), { statusCode: 400 });
        requireVoucherDate(req.body.collectionDate);
        await requireOpenVoucherPeriod(req, [String(req.body.collectionDate)], session, "collection voucher");
        // The voucher lists collected bills; their receipts post the money. The
        // Desktop ERP's vouchers are kept as they were exported.
        const entry = req.body._desktopImport === true
          ? { partyAccountCode: String(req.body.partyAccountCode || req.body.partyCode || req.body.bills?.[0]?.partyCode || "").trim() }
          : await collectionEntry(req, req.body.bills, null, session);
        const numbers = firmVoucherNumbers(CollectionVoucher, "colVNo", req.auth, {}, session);
        const counter = { documentType: "COLLECTION_VOUCHER", documentDate: req.body.collectionDate };
        const minimumValue = await numbers.lastAutomatic();
        const importedColVNo = Number(req.body.colVNo || 0);
        const { number: colVNo, manualNumber } = req.body._desktopImport === true
          ? { number: importedColVNo > 0 ? importedColVNo : await nextDocumentNumber({ distributorId, firmId, ...counter, minimumValue, session }) }
          : await assignVoucherNumber(req.auth, { voucher: "collection voucher", value: req.body.colVNo, counter, takenFrom: numbers.takenFrom, minimumValue, session });
        [data] = await CollectionVoucher.create([{
          ...pickFields(req.body, collectionFields), ...entry, ...request.fields, manualNumber, distributorId, firmId, colVNo,
        }], { session });
        await writeAuditEvent(req, { entityType: "COLLECTION_VOUCHER", entityId: String(data._id), action: "CREATE", after: data.toObject() }, session);
      });
      return res.status(replayed ? 200 : 201).json({ success: true, ...(replayed ? { idempotent: true } : {}), data });
    } catch (error) {
      const { saved, err } = await repeatedVoucher(request, CollectionVoucher, error, "collection voucher");
      if (saved) return res.json({ success: true, idempotent: true, data: saved });
      return res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : "Collection Voucher could not be saved." });
    } finally {
      await session.endSession();
    }
});
router.put(
  "/collection-voucher/:id",
  securityRouter.authorizeRequest(
    "TRANSACTIONS",
    "COLLECTION_VOUCHER",
    "edit"
  ),
  async (req, res) => {
    const session = await mongoose.startSession();
    try {
      let updated;
      const voucherId = String(req.params.id || "").trim();
      if (!mongoose.Types.ObjectId.isValid(voucherId)) {
        return res.status(400).json({ success: false, message: "Invalid Collection Voucher ID." });
      }
      const body = req.body || {};
      if (body.distributorId != null && String(body.distributorId) !== req.auth.distributorId ||
          body.firmId != null && String(body.firmId) !== req.auth.firmId) {
        return res.status(403).json({ success: false, message: "Voucher ownership cannot be reassigned." });
      }
      await session.withTransaction(async () => {
      const existing = await CollectionVoucher.findOne(tenantFilter(req, { _id: voucherId, status: { $ne: "REVERSED" } })).session(session).lean();
      if (!existing) throw voucherError("Collection Voucher not found.", 404);
      if (body.expectedUpdatedAt !== undefined) requireCurrentVersion(body, existing, "collection voucher");
      const { distributorId, firmId } = req.auth;
      const colVNo = Number(body.colVNo) || existing.colVNo;
      requireSameNumber(existing, "colVNo", colVNo, "Collection voucher");
      if (await CollectionVoucher.exists({ _id: { $ne: voucherId }, distributorId, firmId, colVNo }).session(session)) {
        throw voucherError(`Collection Voucher No ${colVNo} already exists.`);
      }
      if (body.collectionDate) requireVoucherDate(body.collectionDate);
      await requireOpenVoucherPeriod(req, [existing.collectionDate, String(body.collectionDate || existing.collectionDate)], session, "collection voucher");
      if (await ownPosting(req.auth, voucherId, session)) {
        throw voucherError("This Collection Voucher was posted to the ledger by the earlier method. Cancel it, which removes that posting, and enter it again.", 409);
      }
      await refuseWhileReconciled(req, voucherId, session);
      const entry = await collectionEntry(req, Array.isArray(body.bills) ? body.bills : existing.bills, voucherId, session);
      const updateData = {
        ...pickFields(body, collectionFields), ...entry, colVNo,
      };
      updated =
        await CollectionVoucher.findOneAndUpdate(
          tenantFilter(req, { _id: voucherId }),
          updateData,
          {
            returnDocument: "after",
            runValidators: true,
            session
          }
        );
      await writeAuditEvent(req, { entityType: "COLLECTION_VOUCHER", entityId: voucherId, action: "EDIT", before: existing, after: updated.toObject() }, session);
      });
      return res.json({
        success: true,
        message:
          "Collection Voucher Updated Successfully",
        data: updated
      });

    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        message: error.statusCode ? error.message : "Collection Voucher could not be updated."
      });

    } finally {
      await session.endSession();
    }
  }
);

router.get(
  "/collection-voucher",
  securityRouter.authorizeRequest("TRANSACTIONS", "COLLECTION_VOUCHER", "view"),
  async (req, res) => {

    try {

        const records = await CollectionVoucher
            .find(tenantFilter(req, { status: { $ne: "REVERSED" } }))
            .sort({ createdAt: -1 });

        res.json({
            success: true,
            data: records
        });

    } catch (err) {

        res.status(500).json({
            success: false,
            message: "The voucher could not be loaded. Please try again."
        });

    }

});

/* =========================================================
   COLLECTION VOUCHER LIST - BACKEND PAGINATION
   ========================================================= */

router.get(
  "/collection-voucher/list",
  securityRouter.authorizeRequest("TRANSACTIONS", "COLLECTION_VOUCHER", "view"),
  async (req, res) => {
    try {
      const distributorId =
        String(
          req.query.distributorId ||
          ""
        ).trim();

      const firmId =
        String(
          req.query.firmId ||
          ""
        ).trim();

      const search =
        String(
          req.query.search ||
          ""
        ).trim();

      const fromDate =
        String(
          req.query.fromDate ||
          ""
        ).trim();

      const toDate =
        String(
          req.query.toDate ||
          ""
        ).trim();

      const collectionType =
        String(
          req.query.collectionType ||
          ""
        ).trim();

      const voucherNo =
        String(
          req.query.voucherNo ||
          ""
        ).trim();

      const minimumAmount =
        String(
          req.query.minimumAmount ||
          ""
        ).trim();

      const requestedPage =
        Number.parseInt(
          req.query.page,
          10
        );

      const requestedLimit =
        Number.parseInt(
          req.query.limit,
          10
        );

      const page =
        Number.isFinite(
          requestedPage
        ) &&
        requestedPage > 0
          ? requestedPage
          : 1;

      const limit =
        Number.isFinite(
          requestedLimit
        ) &&
        requestedLimit > 0
          ? Math.min(
              requestedLimit,
              100
            )
          : 10;

      if (
        !distributorId ||
        !firmId
      ) {
        return res
          .status(400)
          .json({
            success: false,
            message:
              "distributorId and firmId are required",
          });
      }

      const escapeRegex = (
        value
      ) =>
        String(
          value || ""
        ).replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&"
        );

      // Only this firm's own records. An untagged older record has no known
      // owner, so it is not shown to any firm.
      const filter = {
        $and: [tenantFilter(req, listStatusFilter(req.query.status))],
      };

      const andConditions = [];

      /* =========================
         COLLECTION DATE FILTER
         ========================= */

      if (
        fromDate ||
        toDate
      ) {
        const dateCondition = {};

        if (fromDate) {
          dateCondition.$gte =
            fromDate;
        }

        if (toDate) {
          dateCondition.$lte =
            toDate;
        }

        andConditions.push({
          collectionDate:
            dateCondition,
        });
      }

      /* =========================
         COLLECTION TYPE FILTER
         ========================= */

      if (collectionType) {
        andConditions.push({
          collectionType: {
            $regex:
              escapeRegex(
                collectionType
              ),
            $options: "i",
          },
        });
      }

      /* =========================
         VOUCHER NUMBER FILTER
         ========================= */

      if (voucherNo) {
        const numericVoucherNo =
          Number(voucherNo);

        if (
          Number.isFinite(
            numericVoucherNo
          )
        ) {
          andConditions.push({
            colVNo:
              numericVoucherNo,
          });
        } else {
          andConditions.push({
            _id: null,
          });
        }
      }

      /* =========================
         MINIMUM AMOUNT FILTER
         ========================= */

      if (minimumAmount) {
        const numericMinimumAmount =
          Number(minimumAmount);

        if (
          Number.isFinite(
            numericMinimumAmount
          )
        ) {
          andConditions.push({
            totalCollectionAmount: {
              $gte:
                numericMinimumAmount,
            },
          });
        }
      }

      /* =========================
         MAIN SEARCH
         ========================= */

      if (search) {
        const searchRegex =
          new RegExp(
            escapeRegex(search),
            "i"
          );

        const numericSearch =
          Number(search);

        const searchConditions = [
          {
            collectionDate:
              searchRegex,
          },

          {
            collectionType:
              searchRegex,
          },

          {
            narration:
              searchRegex,
          },

          {
            companyId:
              searchRegex,
          },

          {
            companyName:
              searchRegex,
          },

          {
            status:
              searchRegex,
          },

          {
            "bills.billSeries":
              searchRegex,
          },

          {
            "bills.billNo":
              searchRegex,
          },

          {
            "bills.partyCode":
              searchRegex,
          },

          {
            "bills.partyName":
              searchRegex,
          },

          {
            "bills.recSeries":
              searchRegex,
          },

          {
            "bills.recVNo":
              searchRegex,
          },
        ];

        if (
          Number.isFinite(
            numericSearch
          )
        ) {
          searchConditions.push(
            {
              colVNo:
                numericSearch,
            },

            {
              totalCollectionAmount:
                numericSearch,
            },

            {
              totalCashCollection:
                numericSearch,
            },

            {
              totalChequeCollection:
                numericSearch,
            },

            {
              totalBills:
                numericSearch,
            }
          );
        }

        andConditions.push({
          $or:
            searchConditions,
        });
      }

      if (
        andConditions.length > 0
      ) {
        filter.$and.push(
          ...andConditions
        );
      }

      const totalRecords =
        await CollectionVoucher
          .countDocuments(
            filter
          );

      const totalPages =
        Math.max(
          1,
          Math.ceil(
            totalRecords /
            limit
          )
        );

      const currentPage =
        Math.min(
          page,
          totalPages
        );

      const skip =
        (
          currentPage -
          1
        ) *
        limit;

      const records =
        await CollectionVoucher
          .find(filter)
          .sort({
            collectionDate: -1,
            colVNo: -1,
            createdAt: -1,
            _id: -1,
          })
          .skip(skip)
          .limit(limit)
          .lean();

      return res.json({
        success: true,

        records,

        data:
          records,

        count:
          records.length,

        pagination: {
          currentPage,

          page:
            currentPage,

          limit,

          totalRecords,

          totalPages,

          hasPreviousPage:
            currentPage > 1,

          hasNextPage:
            currentPage <
            totalPages,

          startRecord:
            totalRecords === 0
              ? 0
              : skip + 1,

          endRecord:
            totalRecords === 0
              ? 0
              : Math.min(
                  skip +
                  records.length,
                  totalRecords
                ),
        },

        appliedFilters: {
          search,
          fromDate,
          toDate,
          collectionType,
          voucherNo,
          minimumAmount,
        },
      });
    } catch (error) {
      console.error(
        "Collection Voucher pagination error:",
        error
      );

      return res
        .status(500)
        .json({
          success: false,
          message:
            "Failed to load Collection Voucher list",
        });
    }
  }
);
router.delete(
  "/collection-voucher/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "COLLECTION_VOUCHER", "delete"),
  async (req, res) => {
    const session = await mongoose.startSession();
    try {
      requireVoucherId(req.params.id, "collection voucher");
      await session.withTransaction(async () => {
        const existing = await CollectionVoucher.findOne(tenantFilter(req, { _id: req.params.id, status: { $ne: "REVERSED" } })).session(session);
        if (!existing) throw Object.assign(new Error("Collection Voucher not found or already reversed."), { statusCode: 404 });
        await requireOpenVoucherPeriod(req, [existing.collectionDate], session, "collection voucher");
        await refuseWhileReconciled(req, existing._id, session);
        const before = existing.toObject();
        // Only vouchers saved by the earlier method have a posting of their own.
        if (await ownPosting(req.auth, existing._id, session)) await reverseSourceJournal({
          distributorId: req.auth.distributorId, firmId: req.auth.firmId,
          sourceType: "COLLECTION_VOUCHER", sourceId: String(existing._id), createdBy: req.auth.userId,
          documentDate: existing.collectionDate, reason: "Collection Voucher cancellation", requirePostedJournal: true,
        }, session);
        existing.status = "REVERSED";
        await existing.save({ session });
        await writeAuditEvent(req, { entityType: "COLLECTION_VOUCHER", entityId: String(existing._id), action: "REVERSE", before, after: existing.toObject() }, session);
      });
      return res.json({ success: true });
    } catch (err) {
      return res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : "Collection Voucher could not be reversed." });
    } finally {
      await session.endSession();
    }
});

router.get(
  "/collection-voucher-next-no",
  securityRouter.authorizeRequest("TRANSACTIONS", "COLLECTION_VOUCHER", "view"),
  async (req, res) => {
    try {
      const { distributorId, firmId } = req.auth;

      const numbers = firmVoucherNumbers(CollectionVoucher, "colVNo", { distributorId, firmId });
      const nextNo = await previewVoucherNumber({ distributorId, firmId }, {
        counter: { documentType: "COLLECTION_VOUCHER", documentDate: businessDateIST() },
        takenFrom: numbers.takenFrom, minimumValue: await numbers.lastAutomatic(),
      });

      return res.json({
        success: true,
        nextNo,
      });
    } catch (error) {
      console.error(
        "Collection Voucher next number error:",
        error
      );

      return res
        .status(500)
        .json({
          success: false,
          message:
            "The voucher could not be loaded. Please try again.",
        });
    }
  }
);


return router;
}     
