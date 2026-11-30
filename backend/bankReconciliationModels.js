import mongoose from "mongoose";

// These records are separate from the receipt and docket snapshots.  Tenant
// identifiers are always supplied by authenticated server-side code.
const tenant = {
  distributorId: { type: String, required: true, trim: true },
  firmId: { type: String, required: true, trim: true },
};

const instrumentSchema = new mongoose.Schema({
  ...tenant,
  sourceReceiptId: { type: mongoose.Schema.Types.ObjectId, required: true },
  houseBankAccountId: { type: String, required: true, trim: true },
  status: {
    type: String,
    enum: ["HELD", "DRAFT_DOCKET", "PRESENTED", "CLEARED", "BOUNCED", "CANCELLED", "REPLACED", "LEGACY_UNVERIFIED"],
    required: true,
  },
  currentDocketId: { type: mongoose.Schema.Types.ObjectId, default: null },
  expectedClearingDate: { type: String, default: "" },
  presentedDate: { type: String, default: "" },
  actualClearanceDate: { type: String, default: "" },
  returnDate: { type: String, default: "" },
  returnReasonCode: { type: String, default: "" },
  returnReason: { type: String, default: "" },
  bankReference: { type: String, default: "" },
  currentReconciliationId: { type: mongoose.Schema.Types.ObjectId, default: null },
  accountingMode: { type: String, enum: ["LEGACY_BANK_POSTED", "PDC_CLEARING"], required: true },
  clearingAccountCode: { type: String, default: "" },
}, { timestamps: true, optimisticConcurrency: true, collection: "T_ChequeInstrument" });
instrumentSchema.index({ distributorId: 1, firmId: 1, sourceReceiptId: 1 }, { unique: true });
instrumentSchema.index({ distributorId: 1, firmId: 1, houseBankAccountId: 1, status: 1 });

const eventSchema = new mongoose.Schema({
  ...tenant,
  chequeInstrumentId: { type: mongoose.Schema.Types.ObjectId, required: true },
  eventType: { type: String, required: true },
  fromStatus: { type: String, default: "" },
  toStatus: { type: String, required: true },
  effectiveDate: { type: String, required: true },
  docketId: { type: mongoose.Schema.Types.ObjectId, default: null },
  reconciliationMatchId: { type: mongoose.Schema.Types.ObjectId, default: null },
  statementLineId: { type: mongoose.Schema.Types.ObjectId, default: null },
  journalSourceType: { type: String, default: "" },
  journalSourceId: { type: String, default: "" },
  reason: { type: String, default: "" },
  userId: { type: String, required: true },
}, { timestamps: { createdAt: true, updatedAt: false }, collection: "T_ChequeLifecycleEvent" });
eventSchema.index({ distributorId: 1, firmId: 1, chequeInstrumentId: 1, createdAt: 1 });

const statementImportSchema = new mongoose.Schema({
  ...tenant,
  houseBankAccountId: { type: String, required: true, trim: true },
  sourceFileName: { type: String, default: "" },
  sourceHash: { type: String, required: true, trim: true },
  fromDate: { type: String, default: "" },
  toDate: { type: String, default: "" },
  importedBy: { type: String, required: true },
  status: { type: String, enum: ["IMPORTED", "REVERSED"], default: "IMPORTED" },
}, { timestamps: true, collection: "T_BankStatementImport" });
statementImportSchema.index({ distributorId: 1, firmId: 1, houseBankAccountId: 1, sourceHash: 1 }, { unique: true });

const statementLineSchema = new mongoose.Schema({
  ...tenant,
  houseBankAccountId: { type: String, required: true, trim: true },
  statementDate: { type: String, required: true },
  reference: { type: String, required: true, trim: true },
  amount: { type: mongoose.Schema.Types.Decimal128, required: true },
  direction: { type: String, enum: ["CREDIT", "DEBIT"], required: true },
  narration: { type: String, default: "" },
  importId: { type: mongoose.Schema.Types.ObjectId, default: null },
  sourceLineNumber: { type: Number, default: null },
  allocationRevision: { type: Number, default: 0 },
}, { timestamps: true, collection: "T_BankStatementLine" });
statementLineSchema.index({ distributorId: 1, firmId: 1, importId: 1, sourceLineNumber: 1 }, {
  unique: true, partialFilterExpression: { importId: { $type: "objectId" }, sourceLineNumber: { $type: "number" } },
});

const matchSchema = new mongoose.Schema({
  ...tenant,
  chequeInstrumentId: { type: mongoose.Schema.Types.ObjectId, required: true },
  statementLineId: { type: mongoose.Schema.Types.ObjectId, required: true },
  amount: { type: mongoose.Schema.Types.Decimal128, required: true },
  status: { type: String, enum: ["ACTIVE", "VOIDED"], default: "ACTIVE", required: true },
  confirmedBy: { type: String, required: true },
  voidedBy: { type: String, default: "" },
  voidReason: { type: String, default: "" },
  voidedAt: { type: Date, default: null },
}, { timestamps: true, collection: "T_BankReconciliationMatch" });
matchSchema.index({ distributorId: 1, firmId: 1, chequeInstrumentId: 1 }, {
  unique: true, partialFilterExpression: { status: "ACTIVE" },
});
matchSchema.index({ distributorId: 1, firmId: 1, statementLineId: 1, status: 1 });

export const ChequeInstrument = mongoose.models.T_ChequeInstrument || mongoose.model("T_ChequeInstrument", instrumentSchema);
export const ChequeLifecycleEvent = mongoose.models.T_ChequeLifecycleEvent || mongoose.model("T_ChequeLifecycleEvent", eventSchema);
export const BankStatementImport = mongoose.models.T_BankStatementImport || mongoose.model("T_BankStatementImport", statementImportSchema);
export const BankStatementLine = mongoose.models.T_BankStatementLine || mongoose.model("T_BankStatementLine", statementLineSchema);
export const BankReconciliationMatch = mongoose.models.T_BankReconciliationMatch || mongoose.model("T_BankReconciliationMatch", matchSchema);
