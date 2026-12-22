import { receiptInvoiceReference } from "./receiptInvoiceReference.js";
import express from "express";
import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { nextDocumentNumber } from "./counters.js";
import { Journal, postBalancedJournal, reverseSourceJournal } from "./accounting.js";
import { writeAuditEvent } from "./audit.js";
import { openingOutstanding, openingBillRows, allocateOpening, releaseOpening, reverseOpeningAwareJournal } from './openingBalances.js';
import { buildPdcDocketUpdate } from "./pdcDocketUpdate.js";
import { buildEligiblePdcChequeRows, normalizePdcChequeDate, receiptUsedInDockets } from "./pdcEligibleCheques.js";
import { ChequeInstrument, ChequeLifecycleEvent, BankStatementImport, BankReconciliationMatch, BankStatementLine } from "./bankReconciliationModels.js";
import { appendChequeEvent, createHeldChequeInstrument, findChequeBankAccount, isNonChequePayment, receiptChequeLabel, receiptHasCheque, resolveChequeHouseBank } from "./chequeReceiptLifecycle.js";
import { reconcileCheque, unreconcileCheque } from "./bankReconciliationService.js";
import { toPaise } from "./bankReconciliationRules.js";
import { releaseBouncedReceiptAllocations, bouncedReceiptDiscountTotal } from "./chequeBounceAllocation.js";
import { ensureReconciliationAccount } from "./reconciliationAccounts.js";
import { documentExistingCheque, verifyLegacyCheque } from "./legacyChequeVerification.js";
import { businessDateIST, validateBusinessDate } from "./businessDate.js";
import { validateFinancialOperation } from "./financialPeriods.js";
import { normalizePaymentMode, isChequePaymentMode } from "./paymentModes.js";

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
    allocations: allocations.map((item) => ({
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

export default function createTransactionRouter(securityRouter) {

const router = express.Router();

router.get('/receipt/opening-bills', securityRouter.authorizeRequest('TRANSACTIONS', 'RECEIPT', 'view'), async (req, res) => {
  res.json({ success: true, data: openingBillRows(await openingOutstanding(req, 'Dr')) });
});
router.get('/receipt/sales-bills', securityRouter.authorizeRequest('TRANSACTIONS', 'RECEIPT', 'view'), async (req, res) => {
  try {
    const filter = {
      distributorId: req.auth.distributorId, firmId: req.auth.firmId,
      isActive: { $ne: false }, IsBillCancelled: { $ne: true },
      ...(req.auth.role === 'SALESMAN' ? { SalesmanCode: req.auth.salesmanCode || '__UNASSIGNED__' } : {}),
    };
    const data = await mongoose.connection.collection('T_Sal_Header').find(filter, {
      projection: { BillSeries: 1, billSeries: 1, BillNo: 1, billNo: 1, BillDate: 1, billDate: 1, NetAmount: 1, netAmount: 1, BillAmount: 1, billAmount: 1, PartyName: 1, partyName: 1, AccountName: 1, accountName: 1, SalesmanCode: 1, salesmanCode: 1, SalesmanName: 1, salesmanName: 1, AreaCode: 1, areaCode: 1, AreaName: 1, areaName: 1 },
    }).toArray();
    res.json({ success: true, data });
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


/* ==========================
   RECEIPT SCHEMA
========================== */


const receiptSchema = new mongoose.Schema(
    {
        receiptDate: String,
        rno: Number,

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
receiptSchema.index({ distributorId: 1, firmId: 1, billSeries: 1, rno: 1 }, { unique: true });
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
      .select("rno billSeries partyId partyName chequeNo chequeDate receiptAmount drawerBankName bankCash").lean() : [];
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
      return { instrumentId: String(instrument._id), receiptId: String(receipt._id), receiptNo: receipt.rno, receiptSeries: receipt.billSeries || "REC", partyId: receipt.partyId || "", partyName: receipt.partyName || "", chequeNo: receipt.chequeNo || "", chequeDate: receipt.chequeDate || "", amount: Number(receipt.receiptAmount || 0).toFixed(2), presentedDate: instrument.presentedDate || "", suggested: Boolean(statement && exactAmount && (chequeNumberFound || score >= 75)), score };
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

router.post("/cheques/:id/bounce", securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "add"), async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let bounced;
    await session.withTransaction(async () => {
      if (!mongoose.isValidObjectId(req.params.id)) throw reconciliationError("Invalid cheque reference.", 400);
      const returnDate = validateBusinessDate(String(req.body?.returnDate || ""));
      const returnReason = String(req.body?.returnReason || "").trim();
      const returnReasonCode = String(req.body?.returnReasonCode || "").trim();
      const bankReference = String(req.body?.bankReference || "").trim();
      if (!returnReason || returnReason.length > 1000) throw reconciliationError("A bank return reason is required.", 400);
      if (bankReference.length > 200) throw reconciliationError("Bank reference is too long.", 400);
      const chargeText = String(req.body?.bankCharges ?? "").trim();
      const chargePaise = chargeText ? toPaise(chargeText) : 0;
      const instrument = await ChequeInstrument.findOne(tenantFilter(req, { _id: req.params.id })).session(session);
      if (!instrument) throw reconciliationError("Cheque was not found.", 404);
      if (instrument.status !== "PRESENTED") throw reconciliationError("Only a presented cheque can be marked returned. Cancel a draft docket instead.");
      const receipt = await Receipt.findOne(tenantFilter(req, { _id: instrument.sourceReceiptId, status: { $ne: "REVERSED" } })).session(session);
      if (!receipt) throw reconciliationError("The linked receipt is unavailable.", 404);
      if (returnDate < String(instrument.presentedDate || "")) throw reconciliationError("Return date cannot precede the presented date.", 400);
      await validateFinancialOperation(req, { distributorId: req.auth.distributorId, firmId: req.auth.firmId, dates: [returnDate] }, session);
      await releaseBouncedReceiptAllocations({
        receipt, distributorId: req.auth.distributorId, firmId: req.auth.firmId, session,
        salesCollection: mongoose.connection.collection("T_Sal_Header"),
      });
      const amount = toPaise(receipt.receiptAmount) / 100;
      const discountTotal = bouncedReceiptDiscountTotal(receipt);
      const clearingAccount = instrument.accountingMode === "PDC_CLEARING" ? instrument.clearingAccountCode : instrument.houseBankAccountId;
      if (!clearingAccount || !["PDC_CLEARING", "LEGACY_BANK_POSTED"].includes(instrument.accountingMode)) throw reconciliationError("The cheque accounting setup is incomplete.");
      const lines = [
        { accountCode: String(receipt.partyId || receipt.partyName || "SUNDRY_DEBTORS"), debit: amount + discountTotal, credit: 0, narration: "Cheque returned" },
        { accountCode: clearingAccount, debit: 0, credit: amount, narration: "Cheque returned" },
        ...(discountTotal > 0 ? [{ accountCode: "DISCOUNT_ALLOWED", debit: 0, credit: discountTotal, narration: "Reverse receipt discount on cheque return" }] : []),
      ];
      if (chargePaise) {
        const bankChargesAccount = await ensureReconciliationAccount({ distributorId: req.auth.distributorId, firmId: req.auth.firmId, role: "BANK_CHARGES" }, session);
        const charges = chargePaise / 100;
        lines.push(
          { accountCode: bankChargesAccount, debit: charges, credit: 0, narration: "Cheque return charges" },
          { accountCode: instrument.houseBankAccountId, debit: 0, credit: charges, narration: "Cheque return charges" },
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
      const bounceNo = await nextDocumentNumber({ distributorId: req.auth.distributorId, firmId: req.auth.firmId, documentType: "CHEQUE_BOUNCE", series: "AUTO", documentDate: returnDate, session });
      [bounced] = await ChequeBounce.create([{
        distributorId: req.auth.distributorId, firmId: req.auth.firmId, trnSeries: "AUTO", trnNo: bounceNo, chqBounceNo: String(bounceNo),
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
  partyCode: { type: String, default: "" },
  partyName: { type: String, required: true },
  bankCash: { type: String, required: true },
  amount: { type: Number, required: true, min: 0.01 },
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

paymentSchema.index({ distributorId: 1, firmId: 1, vNo: 1 }, { unique: true });
paymentSchema.index({ distributorId: 1, firmId: 1, idempotencyKey: 1 }, {
  unique: true,
  partialFilterExpression: { idempotencyKey: { $type: "string", $gt: "" } },
});
paymentSchema.index({ distributorId: 1, firmId: 1, status: 1, vDate: -1, vNo: -1 });
paymentSchema.index({ distributorId: 1, firmId: 1, partyCode: 1, status: 1, vDate: -1 });

const Payment = mongoose.models.T_Payment || mongoose.model("T_Payment", paymentSchema);

const getPurchaseModel = () => mongoose.models.T_Pur_Header;

const reservePaymentAllocations = async (req, allocations, partyName, session) => {
  const reserved = [];
  const purchaseAllocations = allocations.filter((allocation) => !allocation.openingTransactionId);
  const Purchase = getPurchaseModel();
  if (purchaseAllocations.length && !Purchase) throw new Error("Purchase model is unavailable.");
  const purchaseFilters = purchaseAllocations.map((allocation) => {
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
    const matches = (purchasesByNumber.get(filter.vouNo) || []).filter((item) =>
      (!Object.hasOwn(filter, "vouSer") || item.vouSer === filter.vouSer));
    if (matches.length > 1) {
      throw reversalError("The purchase voucher reference is ambiguous. Select the voucher series and retry.");
    }
    const [purchase] = matches;
    if (!purchase) {
      throw Object.assign(new Error(`Purchase ${allocation.trnSeries}-${filter.vouNo} was not found.`), { statusCode: 404 });
    }
    if (partyName && String(purchase.supplierName || "").trim().toLowerCase() !== partyName.trim().toLowerCase()) {
      throw Object.assign(new Error("Every allocated purchase must belong to the selected supplier."), { statusCode: 400 });
    }
    const billAmount = Number(purchase.netAmt || 0);
    const alreadyAllocated = Number(purchase.paymentAllocated || 0);
    if (allocation.allocatedAmount > billAmount - alreadyAllocated + 0.01) {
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
    reserved.push({ ...allocation, purchaseId: purchase._id, amount: billAmount, previouslyAdjusted: alreadyAllocated });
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

      totalCashCollection: {
        type: Number,
        default: 0,
      },

      totalChequeCollection: {
        type: Number,
        default: 0,
      },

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
router.get(
  "/payment/next-no",
  securityRouter.authorizeRequest("TRANSACTIONS", "PAYMENT", "view"),
  async (req, res) => {
    const last = await Payment.findOne(tenantFilter(req)).sort({ vNo: -1 }).select({ vNo: 1 }).lean();
    return res.json({ success: true, nextNo: Number(last?.vNo || 0) + 1 });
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

router.post(
  "/payment",
  securityRouter.authorizeRequest("TRANSACTIONS", "PAYMENT", "add"),
  async (req, res) => {
    const session = await mongoose.startSession();
    const idempotencyKey = String(req.get("Idempotency-Key") || req.body.idempotencyKey || "").trim();
    try {
      let saved;
      let replayed = false;
      await session.withTransaction(async () => {
        const amount = paymentAmountFromBody(req.body);
        const partyName = String(req.body.partyName || "").trim();
        const bankCash = String(req.body.bankCash || "").trim();
        if (!partyName || !bankCash || !String(req.body.vDate || "").trim()) {
          throw Object.assign(new Error("Voucher date, supplier/account and bank/cash account are required."), { statusCode: 400 });
        }
        const incomingAllocations = normalizePaymentAllocations(req.body);
        const allocationTotal = incomingAllocations.reduce((sum, item) => sum + item.allocatedAmount, 0);
        if (allocationTotal > amount + 0.01) {
          throw Object.assign(new Error("Bill allocations cannot exceed the payment amount."), { statusCode: 400 });
        }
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
        const allocations = await reservePaymentAllocations(req, incomingAllocations, partyName, session);
        const last = await Payment.findOne(tenantFilter(req)).sort({ vNo: -1 }).session(session).lean();
        const requestedDesktopNo = Number(req.body.vNo || 0);
        const vNo = req.body._desktopImport === true && requestedDesktopNo > 0
          ? requestedDesktopNo
          : await nextDocumentNumber({
          distributorId: req.auth.distributorId, firmId: req.auth.firmId,
          documentType: "PAYMENT", documentDate: req.body.vDate,
          session, minimumValue: Number(last?.vNo || 0),
        });
        [saved] = await Payment.create([{
          distributorId: req.auth.distributorId, firmId: req.auth.firmId,
          vDate: String(req.body.vDate), vNo,
          partyCode: String(req.body.partyCode || req.body.partyId || ""), partyName,
          bankCash, amount, narration: String(req.body.narration || req.body.narr || ""),
          reference: String(req.body.reference || req.body.chqNo || ""),
          chequeNo: String(req.body.chequeNo || req.body.chqNo || ""), chequeDate: String(req.body.chequeDate || req.body.chqDate || ""),
          clearingDate: String(req.body.clearingDate || ""), partyBankName: String(req.body.partyBankName || ""),
          bankAccountNo: String(req.body.bankAccountNo || ""), allocations, idempotencyKey, payloadFingerprint,
        }], { session });
        await postBalancedJournal({
          distributorId: req.auth.distributorId, firmId: req.auth.firmId,
          sourceType: "PAYMENT", sourceId: String(saved._id), documentNo: String(vNo),
          documentDate: String(req.body.vDate), createdBy: req.auth.userId,
          lines: [
            { accountCode: String(req.body.partyCode || req.body.partyId || partyName), debit: amount, credit: 0, narration: saved.narration || "Payment" },
            { accountCode: bankCash, debit: 0, credit: amount, narration: saved.narration || "Payment" },
          ],
        }, session);
        await writeAuditEvent(req, { entityType: "PAYMENT", entityId: String(saved._id), action: "CREATE", after: saved.toObject() }, session);
      });
      return res.status(replayed ? 200 : 201).json({ success: true, data: saved, ...(replayed ? { duplicate: true } : {}) });
    } catch (error) {
      if (error?.code === 11000 && idempotencyKey) {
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
      return res.status(error.statusCode || (error?.code === 11000 ? 409 : 500)).json({ success: false, message: error.statusCode || error?.code === 11000 ? error.message : "Payment could not be posted." });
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
      await session.withTransaction(async () => {
        const payment = await Payment.findOne(tenantFilter(req, { _id: req.params.id, status: "POSTED" })).session(session);
        if (!payment) throw Object.assign(new Error("Payment not found or already reversed."), { statusCode: 404 });
        const before = payment.toObject();
        await releasePaymentAllocations(req, payment.allocations, session);
        await reverseOpeningAwareJournal({
          distributorId: req.auth.distributorId, firmId: req.auth.firmId, sourceType: "PAYMENT", sourceId: String(payment._id),
          createdBy: req.auth.userId, documentDate: req.body.vDate || payment.vDate, reason: req.body.reason || "Payment edit reversal", requirePostedJournal: true,
        }, payment.allocations, session);
        const amount = paymentAmountFromBody(req.body);
        const partyName = String(req.body.partyName || "").trim();
        const bankCash = String(req.body.bankCash || "").trim();
        if (!partyName || !bankCash) throw Object.assign(new Error("Supplier/account and bank/cash account are required."), { statusCode: 400 });
        const allocations = await reservePaymentAllocations(req, normalizePaymentAllocations(req.body), partyName, session);
        Object.assign(payment, {
          vDate: String(req.body.vDate || payment.vDate), partyCode: String(req.body.partyCode || req.body.partyId || ""),
          partyName, bankCash, amount, narration: String(req.body.narration || req.body.narr || ""),
          reference: String(req.body.reference || req.body.chqNo || ""), chequeNo: String(req.body.chequeNo || req.body.chqNo || ""),
          chequeDate: String(req.body.chequeDate || req.body.chqDate || ""), clearingDate: String(req.body.clearingDate || ""),
          partyBankName: String(req.body.partyBankName || ""), bankAccountNo: String(req.body.bankAccountNo || ""), allocations,
        });
        payment.editHistory.push({ changedAt: new Date(), changedBy: req.auth.userId, reason: String(req.body.reason || "Payment corrected"), snapshot: before });
        updated = await payment.save({ session });
        await postBalancedJournal({
          distributorId: req.auth.distributorId, firmId: req.auth.firmId, sourceType: "PAYMENT", sourceId: String(payment._id),
          documentNo: String(payment.vNo), documentDate: payment.vDate, createdBy: req.auth.userId,
          lines: [
            { accountCode: String(payment.partyCode || payment.partyName), debit: amount, credit: 0, narration: payment.narration || "Payment repost" },
            { accountCode: bankCash, debit: 0, credit: amount, narration: payment.narration || "Payment repost" },
          ],
        }, session);
        await writeAuditEvent(req, { entityType: "PAYMENT", entityId: String(payment._id), action: "EDIT_REPOST", reason: req.body.reason || "Payment corrected", before, after: updated.toObject() }, session);
      });
      return res.json({ success: true, data: updated });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : "Payment edit/repost failed." });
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
      await session.withTransaction(async () => {
        payment = await Payment.findOne(tenantFilter(req, { _id: req.params.id, status: "POSTED" })).session(session);
        if (!payment) throw Object.assign(new Error("Payment not found or already reversed."), { statusCode: 404 });
        const before = payment.toObject();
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
        const invoices = salesFilters.length
          ? await sales.find({ $or: salesFilters }, { session, projection: { NetAmount: 1, BillAmount: 1, partyCode: 1, AccountCode: 1, PartyCode: 1, PartyName: 1, SalesmanName: 1, receiptAllocated: 1, BillNo: 1, BillSeries: 1, BillDate: 1 } }).toArray()
          : [];
        const invoicesByNumber = new Map();
        for (const invoice of invoices) {
          const matches = invoicesByNumber.get(invoice.BillNo) || [];
          matches.push(invoice);
          invoicesByNumber.set(invoice.BillNo, matches);
        }
        const priorAllocations = salesBills.length ? await Receipt.aggregate([
          { $match: tenantFilter(req, { status: { $ne: "REVERSED" }, receiptBills: { $elemMatch: { $or: salesBills.map((bill) => ({ trnSeries: bill.trnSeries, trnNo: bill.trnNo })) } } }) },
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

          if (alternate) {
            const partyId = String(invoice.partyCode || invoice.PartyCode || invoice.AccountCode || "").trim();
            if (!partyId) throw reversalError("The sales bill does not identify a customer.");
            if (await Receipt.exists(tenantFilter(req, {
              billSeries: body.billSeries, billNo: body.billNo,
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
        const rno = body._desktopImport === true && importedRno > 0
          ? importedRno
          : await nextDocumentNumber({
            distributorId: req.auth.distributorId,
            firmId: req.auth.firmId,
            documentType: "RECEIPT",
            series: String((alternate ? body.receiptSeries : body.billSeries) || bills[0]?.trnSeries || ""),
            documentDate: body.receiptDate,
            session,
          });
        const receiptData = {
          ...body,
          distributorId: req.auth.distributorId,
          firmId: req.auth.firmId,
          rno,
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

        const lines = [
          { accountCode: bankCash, debit: receiptAmount, credit: 0, narration: body.narration || "Receipt" },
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
      if (error?.code === 11000) {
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
        if (alternate) return res.status(409).json({ success: false, message: "Receipt already exists" });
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

router.post(
  "/receipt",
  securityRouter.authorizeRequest("TRANSACTIONS", "RECEIPT", "add"),
  (req, res) => postReceipt(req, res)
);
router.postAlternateReceipt = (req, res) => postReceipt(req, res, true);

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
              100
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
         Supports the existing Cash/Cheque filter.
         ===================================================== */

      if (
        receiptType === "cash"
      ) {
        andConditions.push({
          $or: [
            {
              bankCash: {
                $regex:
                  /^cash$/i,
              },
            },
            {
              bankCash: {
                $regex:
                  /cash/i,
              },
            },
          ],
        });
      }

      if (
        receiptType ===
          "cheque" ||
        receiptType ===
          "bank"
      ) {
        andConditions.push({
          $or: [
            {
              bankCash: {
                $regex:
                  /bank|cheque/i,
              },
            },
            {
              chequeNo: {
                $exists:
                  true,
                $nin: [
                  "",
                  null,
                  "-",
                  "0",
                ],
              },
            },
          ],
        });
      }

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

      const totalRecords =
        await Receipt.countDocuments(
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
        error:
          error.message,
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

      const receiptBillSeries = String(
        body.billSeries || adjustedBills[0]?.trnSeries || ""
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
            receiptNumber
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
              documentDate: body.receiptDate || currentReceipt.receiptDate,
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
                accountCode: bankCash,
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

        message:
          error.message ||
          "Receipt update failed."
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
        const receipt = await Receipt.findOne(tenantFilter(req, { _id: req.params.id }));

        res.json({
            success: true,
            data: receipt,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "Receipt details could not be loaded.",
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
        await session.withTransaction(async () => {
          const receipt = await Receipt.findOne(tenantFilter(req, { _id: req.params.id, status: { $ne: "REVERSED" } })).session(session);
          if (!receipt) throw Object.assign(new Error("Receipt not found or already reversed."), { statusCode: 404 });
          const before = receipt.toObject();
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
  async (req, res) => {
    try {
      const series = String(
        req.params.series || ""
      )
        .toUpperCase()
        .trim();

      const distributorId = String(
        req.query.distributorId || ""
      ).trim();

      const firmId = String(
        req.query.firmId || ""
      ).trim();

      if (!series) {
        return res.status(400).json({
          success: false,
          message:
            "Transaction series is required.",
        });
      }

      const filter = {
        trnSeries: series,
      };

      if (distributorId) {
        filter.distributorId =
          distributorId;
      }

      if (firmId) {
        filter.firmId =
          firmId;
      }

      const lastRecord =
        await ChequeBounce.findOne(
          filter
        )
          .sort({
            trnNo: -1,
            createdAt: -1,
          })
          .lean();

      const nextNo = lastRecord
        ? Number(lastRecord.trnNo || 0) +
          1
        : 1;

      return res.json({
        success: true,
        series,
        isNewSeries: !lastRecord,
        lastNo: lastRecord
          ? Number(lastRecord.trnNo) || 0
          : 0,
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
        error: error.message,
      });
    }
  }
);

router.post(
  "/cheque-bounce",
  securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "add"),
  async (req, res) => {
    try {
      // This route predates the instrument ledger and only writes a document.
      // Keeping it available for manual entry would make a bounce look saved
      // while neither its receipt allocation nor its journal was changed.
      // Desktop imports remain distinguishable historical records for a later,
      // explicit reconciliation; they are never silently treated as postings.
      if (req.body?._desktopImport !== true) {
        return res.status(409).json({
          success: false,
          message: "Manual cheque-bounce entry is retired. Record a returned presented cheque through Bank Reconciliation so the journal and invoice allocation are updated together.",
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

      /*
       * New records are filtered by distributor and firm.
       *
       * The empty-field conditions temporarily keep old
       * Cheque Bounce records visible because older records
       * were saved before these fields were added.
       */
      const filter = {
        $and: [
          {
            status: {
              $ne: "REVERSED"
            }
          },
          {
            $or: [
              {
                distributorId,
              },
              {
                distributorId: "",
              },
              {
                distributorId: {
                  $exists: false,
                },
              },
            ],
          },

          {
            $or: [
              {
                firmId,
              },
              {
                firmId: "",
              },
              {
                firmId: {
                  $exists: false,
                },
              },
            ],
          },
        ],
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
        error:
          error.message,
      });
    }
  }
);

router.get(
  "/cheque-bounce/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "view"),
  async (req, res) => {
    try {
        const record = await ChequeBounce.findOne(tenantFilter(req, { _id: req.params.id }));

        res.json({
            success: true,
            data: record
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "Cheque bounce details could not be loaded."
        });
    }
});



router.delete(
  "/cheque-bounce/:id",
  securityRouter.authorizeRequest("TRANSACTIONS", "CHEQUE_BOUNCE", "delete"),
  async (req, res) => {
    try {
        const record = await ChequeBounce.findOne(tenantFilter(req, { _id: req.params.id })).lean();
        if (!record) return res.status(404).json({ success: false, message: "Cheque Bounce record not found." });
        return res.status(409).json({
          success: false,
          message: record.chequeInstrumentId
            ? "A posted cheque bounce cannot be deleted. It requires an authorized cheque reversal after dependent payments and reconciliation are reviewed."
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
  })).select("cheques.receiptId cheques.receiptNo cheques.chequeNo").session(session).lean();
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
      receiptSeries: receipt.billSeries || "REC", chequeNo: receipt.chequeNo,
      chequeDate: receipt.chequeDate, amount: Number(receipt.receiptAmount || 0),
      receiptTrnBank: receipt.drawerBankName || "", partyCode: receipt.partyId || "", partyName: receipt.partyName || "",
      status: "DRAFT_DOCKET", actualClearanceDate: "",
    });
  }
  return receipts;
};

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
        .select("_id rno billSeries partyId partyCode partyName bankCash bankCashGroup receiptMode paymentMode upiId transactionNo receiptAmount chequeNo chequeDate drawerBankName drawerBank drawerBankBranch branch pdcDocketId")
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
    try {
        const distributorId = req.auth.distributorId, firmId = req.auth.firmId, docSeries = String(req.body.docSeries || "PDC").trim();
        const importedDocVNo = Number(req.body.docVNo || 0);
        let data;
        await session.withTransaction(async () => {
          let docVNo = importedDocVNo;
          if (req.body._desktopImport !== true || !(docVNo > 0)) {
            const last = await PDCDocket.findOne({ distributorId, firmId, docSeries }).sort({ docVNo: -1 }).session(session).lean();
            docVNo = await nextDocumentNumber({ distributorId, firmId, documentType: "PDC_DOCKET", series: docSeries,
              documentDate: req.body.pdcDate || req.body.docDate, minimumValue: Number(last?.docVNo || 0), session });
          }
          const docketId = new mongoose.Types.ObjectId();
          const rows = Array.isArray(req.body.cheques) ? req.body.cheques.map((row) => ({ ...row })) : [];
          await reservePdcReceipts(req, rows, docketId, session, req.body);
          const totals = { totalCheques: rows.length, totalAmount: Number(rows.reduce((sum, row) => sum + Number(row.amount || 0), 0).toFixed(2)) };
          const input = buildPdcDocketUpdate({ ...req.body, docSeries, docVNo }, { distributorId, firmId });
          [data] = await PDCDocket.create([{
            ...input, ...totals, _id: docketId, cheques: rows, distributorId, firmId, docSeries, docVNo,
            documentStatus: "DRAFT", expectedClearingDate: String(input.expectedClearingDate || input.clearingDate || ""),
          }], { session });
          await writeAuditEvent(req, { entityType: "PDC_DOCKET", entityId: String(data._id), action: "CREATE_DRAFT", after: data.toObject() }, session);
        });

        res.status(201).json({
            success: true,
            data
        });

    } catch (err) {

        res.status(err.statusCode || 500).json({
            success: false,
            message: err.message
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
        message: err.message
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
            message: err.message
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

            /*
             * New records use distributorId and firmId.
             *
             * Blank or missing values are temporarily allowed
             * so older PDC records remain visible.
             */
            const filter = {
                $and: [
                    {
                        status: {
                            $ne: "REVERSED"
                        }
                    },
                    {
                        $or: [
                            {
                                distributorId
                            },
                            {
                                distributorId: ""
                            },
                            {
                                distributorId: {
                                    $exists: false
                                }
                            }
                        ]
                    },

                    {
                        $or: [
                            {
                                firmId
                            },
                            {
                                firmId: ""
                            },
                            {
                                firmId: {
                                    $exists: false
                                }
                            }
                        ]
                    }
                ]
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
                error:
                    error.message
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
        await session.withTransaction(async () => {
        docket = await PDCDocket.findOne(tenantFilter(req, { _id: req.params.id, status: { $ne: "REVERSED" } })).session(session);
        if (!docket) throw pdcError("PDC Docket not found or already reversed.", 404);
        if (docket.documentStatus !== "DRAFT") {
          throw pdcError("Only a draft PDC docket can be cancelled. Presented, cleared, or bounced cheques must be handled through the cheque workflow.");
        }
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
            message: err.message
        });

    } finally { await session.endSession(); }
});

router.post(
  "/contra",
  securityRouter.authorizeRequest("TRANSACTIONS", "CONTRA", "add"),
  async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let data;
    await session.withTransaction(async () => {
      const distributorId = req.auth.distributorId, firmId = req.auth.firmId;
      const amount = Number(req.body.amount || 0);
      if (!Number.isFinite(amount) || amount <= 0) throw Object.assign(new Error("Contra amount must be greater than zero."), { statusCode: 400 });
      if (!String(req.body.transactionDate || "").trim()) throw Object.assign(new Error("Contra transaction date is required."), { statusCode: 400 });
      if (!String(req.body.transactionType || "").trim()) throw Object.assign(new Error("Contra transaction type is required."), { statusCode: 400 });
      const last = await Contra.findOne({ distributorId, firmId }).sort({ tranVNo: -1 }).session(session).lean();
      const importedTranVNo = Number(req.body.tranVNo || 0);
      const tranVNo = req.body._desktopImport === true && importedTranVNo > 0
        ? importedTranVNo
        : await nextDocumentNumber({ distributorId, firmId, documentType: "CONTRA", documentDate: req.body.transactionDate, minimumValue: Number(last?.tranVNo || 0), session });
      [data] = await Contra.create([{ ...req.body, distributorId, firmId, tranVNo }], { session });
      const debitAccount = String(req.body.debitAccountCode || req.body.fromAccountCode || "").trim();
      const creditAccount = String(req.body.creditAccountCode || req.body.toAccountCode || "").trim();
      if (!debitAccount || !creditAccount) throw Object.assign(new Error("Debit and credit accounts are required."), { statusCode: 400 });
      await postBalancedJournal({
        distributorId, firmId, sourceType: "CONTRA", sourceId: String(data._id),
        documentNo: String(tranVNo), documentDate: String(req.body.transactionDate),
        createdBy: req.auth.userId, lines: [
          { accountCode: debitAccount, debit: amount, credit: 0, narration: req.body.narration || "Contra" },
          { accountCode: creditAccount, debit: 0, credit: amount, narration: req.body.narration || "Contra" },
        ],
      }, session);
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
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
      const existing = await Contra.findOne(tenantFilter(req, { _id: contraId }));

      if (!existing) {
        return res.status(404).json({
          success: false,
          message: "Contra Voucher not found."
        });
      }

      const distributorId = req.auth.distributorId;
      const firmId = req.auth.firmId;

      const tranVNo =
        Number(body.tranVNo) || 0;

      const duplicate =
        await Contra.findOne({
          _id: { $ne: contraId },
          distributorId,
          firmId,
          tranVNo
        });

      if (duplicate) {
        return res.status(400).json({
          success: false,
          message: `Contra Voucher No ${tranVNo} already exists.`
        });
      }

      const updateData = {
        ...body,
        distributorId,
        firmId,
        tranVNo
      };

      delete updateData._id;
      delete updateData.id;

      const amount = Number(body.amount ?? existing.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw Object.assign(new Error("Contra amount must be greater than zero."), { statusCode: 400 });
      await reverseSourceJournal({
        distributorId, firmId, sourceType: "CONTRA", sourceId: contraId,
        createdBy: req.auth.userId, documentDate: String(body.transactionDate || existing.transactionDate),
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
      const debitAccount = String(body.debitAccountCode || body.fromAccountCode || existing.debitAccountCode || "").trim();
      const creditAccount = String(body.creditAccountCode || body.toAccountCode || existing.creditAccountCode || "").trim();
      if (!debitAccount || !creditAccount) throw Object.assign(new Error("Debit and credit accounts are required."), { statusCode: 400 });
      await postBalancedJournal({
        distributorId, firmId, sourceType: "CONTRA", sourceId: contraId,
        documentNo: String(tranVNo), documentDate: String(body.transactionDate || existing.transactionDate),
        createdBy: req.auth.userId, lines: [
          { accountCode: debitAccount, debit: amount, credit: 0, narration: body.narration || "Contra edit" },
          { accountCode: creditAccount, debit: 0, credit: amount, narration: body.narration || "Contra edit" },
        ],
      }, session);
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
      message: err.message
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

      /*
       * Blank tenant values are temporarily
       * allowed so old Contra records remain
       * visible after adding these new fields.
       */
      const filter = {
        $and: [
          {
            $or: [
              {
                distributorId,
              },
              {
                distributorId: "",
              },
              {
                distributorId: {
                  $exists: false,
                },
              },
            ],
          },

          {
            $or: [
              {
                firmId,
              },
              {
                firmId: "",
              },
              {
                firmId: {
                  $exists: false,
                },
              },
            ],
          },
        ],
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
          error:
            error.message,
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
    await session.withTransaction(async () => {
      const existing = await Contra.findOne(tenantFilter(req, { _id: req.params.id, status: { $ne: "REVERSED" } })).session(session);
      if (!existing) throw Object.assign(new Error("Contra Voucher not found or already reversed."), { statusCode: 404 });
      await reverseSourceJournal({
        distributorId: req.auth.distributorId, firmId: req.auth.firmId,
        sourceType: "CONTRA", sourceId: String(existing._id), createdBy: req.auth.userId,
        documentDate: existing.transactionDate, reason: "Contra cancellation", requirePostedJournal: true,
      }, session);
      existing.status = "REVERSED";
      await existing.save({ session });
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

      const lastRecord =
        await Contra.findOne({
          distributorId,
          firmId,
        }).sort({
          tranVNo: -1,
          createdAt: -1,
        });

      const nextNo =
        lastRecord
          ? Number(
              lastRecord.tranVNo
            ) + 1
          : 1;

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
            error.message,
        });
    }
  }
);
router.post(
  "/collection-voucher",
  securityRouter.authorizeRequest("TRANSACTIONS", "COLLECTION_VOUCHER", "add"),
  async (req, res) => {
    const session = await mongoose.startSession();
    try {
      let data;
      await session.withTransaction(async () => {
        const distributorId = req.auth.distributorId, firmId = req.auth.firmId;
        const total = Number(req.body.totalCollectionAmount || 0);
        if (!Number.isFinite(total) || total <= 0) throw Object.assign(new Error("Collection amount must be greater than zero."), { statusCode: 400 });
        if (!String(req.body.collectionDate || "").trim()) throw Object.assign(new Error("Collection date is required."), { statusCode: 400 });
        const cash = Number(req.body.totalCashCollection || 0);
        const cheque = Number(req.body.totalChequeCollection || 0);
        if (cash + cheque > total + 0.01) throw Object.assign(new Error("Cash and cheque totals cannot exceed collection amount."), { statusCode: 400 });
        const last = await CollectionVoucher.findOne({ distributorId, firmId }).sort({ colVNo: -1 }).session(session).lean();
        const importedColVNo = Number(req.body.colVNo || 0);
        const colVNo = req.body._desktopImport === true && importedColVNo > 0
          ? importedColVNo
          : await nextDocumentNumber({ distributorId, firmId, documentType: "COLLECTION_VOUCHER", documentDate: req.body.collectionDate, minimumValue: Number(last?.colVNo || 0), session });
        [data] = await CollectionVoucher.create([{ ...req.body, distributorId, firmId, colVNo }], { session });
        const partyAccount = String(req.body.partyAccountCode || req.body.partyCode || req.body.bills?.[0]?.partyCode || "").trim();
        const cashAccount = String(req.body.cashAccountCode || "CASH").trim();
        const bankAccount = String(req.body.bankAccountCode || "BANK").trim();
        if (!partyAccount) throw Object.assign(new Error("Collection party account is required."), { statusCode: 400 });
        const lines = [];
        if (cash > 0) lines.push({ accountCode: cashAccount, debit: cash, credit: 0, narration: req.body.narration || "Collection" });
        if (cheque > 0) lines.push({ accountCode: bankAccount, debit: cheque, credit: 0, narration: req.body.narration || "Collection" });
        const other = Math.max(0, total - cash - cheque);
        if (other > 0.01) lines.push({ accountCode: bankAccount, debit: other, credit: 0, narration: req.body.narration || "Collection" });
        lines.push({ accountCode: partyAccount, debit: 0, credit: total, narration: req.body.narration || "Collection" });
        await postBalancedJournal({
          distributorId, firmId, sourceType: "COLLECTION_VOUCHER", sourceId: String(data._id),
          documentNo: String(colVNo), documentDate: String(req.body.collectionDate),
          createdBy: req.auth.userId, lines,
        }, session);
      });
      return res.status(201).json({ success: true, data });
    } catch (err) {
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
      const existing =
        await CollectionVoucher.findOne(tenantFilter(req, { _id: voucherId }));

      if (!existing) {
        return res.status(404).json({
          success: false,
          message: "Collection Voucher not found."
        });
      }

      const distributorId = req.auth.distributorId;
      const firmId = req.auth.firmId;

      const colVNo =
        Number(body.colVNo) || 0;

      const duplicate =
        await CollectionVoucher.findOne({
          _id: { $ne: voucherId },

          distributorId,
          firmId,

          colVNo
        });

      if (duplicate) {
        return res.status(400).json({
          success: false,
          message:
            `Collection Voucher No ${colVNo} already exists.`
        });
      }

      const updateData = {
        ...body,

        distributorId,
        firmId,

        colVNo,

        bills:
          Array.isArray(body.bills)
            ? body.bills
            : []
      };

      delete updateData._id;
      delete updateData.id;
      await reverseSourceJournal({
        distributorId, firmId, sourceType: "COLLECTION_VOUCHER", sourceId: voucherId,
        createdBy: req.auth.userId, documentDate: String(body.collectionDate || existing.collectionDate),
        reason: "Collection Voucher edit reversal", requirePostedJournal: true,
      }, session);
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
      const total = Number(body.totalCollectionAmount ?? existing.totalCollectionAmount);
      const cash = Number(body.totalCashCollection ?? existing.totalCashCollection);
      const cheque = Number(body.totalChequeCollection ?? existing.totalChequeCollection);
      if (!Number.isFinite(total) || total <= 0) throw Object.assign(new Error("Collection amount must be greater than zero."), { statusCode: 400 });
      const partyAccount = String(body.partyAccountCode || body.partyCode || body.bills?.[0]?.partyCode || existing.partyAccountCode || existing.partyCode || existing.bills?.[0]?.partyCode || "").trim();
      if (!partyAccount) throw Object.assign(new Error("Collection party account is required."), { statusCode: 400 });
      const cashAccount = String(body.cashAccountCode || "CASH").trim();
      const bankAccount = String(body.bankAccountCode || "BANK").trim();
      const lines = [];
      if (cash > 0) lines.push({ accountCode: cashAccount, debit: cash, credit: 0, narration: body.narration || "Collection edit" });
      if (cheque > 0) lines.push({ accountCode: bankAccount, debit: cheque, credit: 0, narration: body.narration || "Collection edit" });
      const other = Math.max(0, total - cash - cheque);
      if (other > 0.01) lines.push({ accountCode: bankAccount, debit: other, credit: 0, narration: body.narration || "Collection edit" });
      lines.push({ accountCode: partyAccount, debit: 0, credit: total, narration: body.narration || "Collection edit" });
      await postBalancedJournal({
        distributorId, firmId, sourceType: "COLLECTION_VOUCHER", sourceId: voucherId,
        documentNo: String(colVNo), documentDate: String(body.collectionDate || existing.collectionDate),
        createdBy: req.auth.userId, lines,
      }, session);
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
            message: err.message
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

      /*
       * Old records with blank tenant fields
       * remain visible during migration.
       */
      const filter = {
        $and: [
          {
            $or: [
              {
                distributorId,
              },
              {
                distributorId: "",
              },
              {
                distributorId: {
                  $exists: false,
                },
              },
            ],
          },

          {
            $or: [
              {
                firmId,
              },
              {
                firmId: "",
              },
              {
                firmId: {
                  $exists: false,
                },
              },
            ],
          },
        ],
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
          error:
            error.message,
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
      await session.withTransaction(async () => {
        const existing = await CollectionVoucher.findOne(tenantFilter(req, { _id: req.params.id, status: { $ne: "REVERSED" } })).session(session);
        if (!existing) throw Object.assign(new Error("Collection Voucher not found or already reversed."), { statusCode: 404 });
        await reverseSourceJournal({
          distributorId: req.auth.distributorId, firmId: req.auth.firmId,
          sourceType: "COLLECTION_VOUCHER", sourceId: String(existing._id), createdBy: req.auth.userId,
          documentDate: existing.collectionDate, reason: "Collection Voucher cancellation", requirePostedJournal: true,
        }, session);
        existing.status = "REVERSED";
        await existing.save({ session });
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

      const lastRecord =
        await CollectionVoucher
          .findOne({
            distributorId,
            firmId,
          })
          .sort({
            colVNo: -1,
            createdAt: -1,
          });

      const nextNo =
        lastRecord
          ? Number(
              lastRecord.colVNo
            ) + 1
          : 1;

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
            error.message,
        });
    }
  }
);


return router;
}     
