import mongoose from "mongoose";
import { Journal } from "./accounting.js";
import { writeAuditEvent } from "./audit.js";
import { ChequeInstrument, BankReconciliationMatch, BankStatementLine } from "./bankReconciliationModels.js";
import { reconcileCheque, unreconcileCheque } from "./bankReconciliationService.js";
import { businessDateIST, financialYearFor, validateBusinessDate } from "./businessDate.js";
import { requireOpenVoucherPeriod } from "./financialPeriods.js";
import { exactKey, loadLedgerIdentity } from "./ledgerIdentity.js";
import { receiptVoucherSeries } from "./receiptIdentity.js";
import {
  inTransaction, pageOf, paise, plainText, reading, reconciliationFields, reconciliationId, refuse, requireReason, saveReconciled, saveUnreconciled,
} from "./reconciliationState.js";

// Bank Reconciliation follows the Desktop ERP: every posted entry of the chosen
// bank ledger waits for the date it appeared on the bank statement. Giving that
// date reconciles the entry, removing it unreconciles the entry. Neither posts a
// journal nor changes an amount, a bill or an outstanding balance.
const schema = new mongoose.Schema({
  ...reconciliationFields,
  bankCode: { type: String, required: true },
  journalId: { type: mongoose.Schema.Types.ObjectId, required: true },
  sourceType: String, sourceId: String,
  debit: Number, credit: Number,
  clearingDate: { type: String, required: true },
  reference: { type: String, default: "" },
  matchId: { type: mongoose.Schema.Types.ObjectId, default: null },
}, { timestamps: true, collection: "T_BankLedgerReconciliation" });
schema.index({ distributorId: 1, firmId: 1, bankCode: 1, status: 1 });
export const BankLedgerReconciliation = mongoose.models.T_BankLedgerReconciliation || mongoose.model("T_BankLedgerReconciliation", schema);

const MAX_SELECTION = 200;
const text = (value) => String(value ?? "").trim();
const scopeOf = (req) => ({ distributorId: req.auth.distributorId, firmId: req.auth.firmId });
const TYPES = {
  RECEIPT: "Receipt", PAYMENT: "Payment", CONTRA: "Contra", JOURNAL_VOUCHER: "Journal Voucher",
  CHEQUE_BOUNCE: "Cheque Bounce", COLLECTION_VOUCHER: "Collection Voucher", CHEQUE_CLEARANCE: "Cheque Clearance",
};
const typeLabel = (type) => TYPES[type] || text(type).toLowerCase().replace(/_/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
const entryId = (scope, bankCode, journalId) => reconciliationId("BANK", scope.distributorId, scope.firmId, bankCode.toLowerCase(), journalId);
const liveJournal = { status: "POSTED", reversalOf: null, sourceType: { $ne: "OPENING_BALANCE" } };

const bankAccounts = async (scope) => {
  const rows = (await Promise.all(["Mas_OtherAccount", "Mas_Account"].map((name) => mongoose.connection.collection(name)
    .find({ ...scope, accountGroup: /^\s*bank\s+accounts?\s*$/i }, { projection: { accountCode: 1, accountName: 1, isActive: 1 } }).toArray()))).flat();
  const banks = new Map();
  for (const row of rows) {
    const code = text(row.accountCode);
    if (code && !banks.has(code.toLowerCase())) banks.set(code.toLowerCase(), { code, name: text(row.accountName) || code, active: row.isActive !== false });
  }
  return [...banks.values()].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
};

const chosenBank = async (req, value) => {
  const code = text(value);
  if (!code) refuse("Select a bank account.", 400);
  const bank = (await bankAccounts(scopeOf(req))).find((row) => row.code.toLowerCase() === code.toLowerCase());
  if (!bank) refuse("This bank account is not in the Account Master of this firm.", 404);
  const keys = [...new Set([bank.code.toLowerCase(), ...(await loadLedgerIdentity(req.auth)).keysOf(bank.code)])];
  return { ...bank, keys: new Set(keys), pattern: { $in: keys.map(exactKey) } };
};

const bankAmount = (journal, bank) => {
  const net = (journal.lines || []).filter((line) => bank.keys.has(text(line.accountCode).toLowerCase()))
    .reduce((sum, line) => sum + paise(line.debit) - paise(line.credit), 0);
  return { debit: Math.max(net, 0) / 100, credit: Math.max(-net, 0) / 100 };
};

const SOURCES = {
  RECEIPT: ["T_Receipt", (row) => ({ series: receiptVoucherSeries(row), number: row.rno, party: row.partyName, chequeNo: row.chequeNo, chequeDate: row.chequeDate, mode: row.receiptMode })],
  PAYMENT: ["T_Payment", (row) => ({ series: row.vSeries, number: row.vNo, party: row.partyName, chequeNo: row.chequeNo, chequeDate: row.chequeDate })],
  CONTRA: ["T_Contra", (row) => ({ number: row.tranVNo })],
  JOURNAL_VOUCHER: ["T_JournalVoucher", (row) => ({ number: row.vNo })],
  COLLECTION_VOUCHER: ["T_CollectionVoucher", (row) => ({ number: row.colVNo, party: row.bills?.[0]?.partyName })],
  CHEQUE_BOUNCE: ["T_ChequeBounce", (row) => ({ series: row.trnSeries, number: row.trnNo, party: row.partyName, chequeNo: row.chequeNo, chequeDate: row.chequeDate }), "chequeInstrumentId"],
};
const documentFields = "receiptSeries billSeries rno partyName chequeNo chequeDate receiptMode vSeries vNo tranVNo colVNo bills.partyName trnSeries trnNo chequeInstrumentId";

async function voucherDetails(scope, journals) {
  const details = new Map();
  await Promise.all(Object.entries(SOURCES).map(async ([type, [name, read, link = "_id"]]) => {
    const ids = [...new Set(journals.filter((row) => row.sourceType === type && mongoose.isValidObjectId(row.sourceId)).map((row) => row.sourceId))];
    if (!ids.length || !mongoose.models[name]) return;
    for (const row of await mongoose.models[name].find({ ...scope, [link]: { $in: ids } }).select(documentFields).lean()) details.set(`${type}:${row[link]}`, read(row));
  }));
  return details;
}

async function accountNames(scope, codes) {
  const names = new Map();
  if (!codes.length) return names;
  const rows = (await Promise.all(["Mas_Account", "Mas_OtherAccount"].map((name) => mongoose.connection.collection(name)
    .find({ ...scope, accountCode: { $in: codes } }, { projection: { accountCode: 1, accountName: 1 } }).toArray()))).flat();
  for (const row of rows) if (row.accountName && !names.has(text(row.accountCode).toLowerCase())) names.set(text(row.accountCode).toLowerCase(), text(row.accountName));
  return names;
}

const readDate = (value, label) => {
  if (!text(value)) return "";
  try { return validateBusinessDate(text(value)); } catch { return refuse(`Enter a valid ${label}.`, 400); }
};

/** Every bank entry of the period with its reconciliation, before status filters. */
async function bankEntries(req, bank, { from, to }) {
  const scope = scopeOf(req);
  const dates = from || to ? { documentDate: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } } : {};
  const [journals, records] = await Promise.all([
    Journal.find({ ...scope, ...liveJournal, ...dates, "lines.accountCode": bank.pattern })
      .select("sourceType sourceId documentNo documentDate lines createdAt").sort({ documentDate: 1, createdAt: 1, _id: 1 }).lean(),
    BankLedgerReconciliation.find({ ...scope, bankCode: bank.code, status: "ACTIVE" }).select("-history").lean(),
  ]);
  const byJournal = new Map(records.map((row) => [String(row.journalId), row]));
  // Cheques cleared against a statement line carry their own reconciliation.
  const receiptIds = journals.filter((row) => row.sourceType === "RECEIPT").map((row) => row.sourceId);
  const [details, instruments, names] = await Promise.all([
    voucherDetails(scope, journals),
    receiptIds.length ? ChequeInstrument.find({ ...scope, sourceReceiptId: { $in: receiptIds } })
      .select("sourceReceiptId status actualClearanceDate currentReconciliationId").lean() : [],
    accountNames(scope, [...new Set(journals.flatMap((row) => row.lines.map((line) => text(line.accountCode))))]),
  ]);
  const cheques = new Map(instruments.map((row) => [String(row.sourceReceiptId), row]));
  const rows = journals.flatMap((journal) => {
    const amounts = bankAmount(journal, bank);
    if (!amounts.debit && !amounts.credit) return [];
    const detail = details.get(`${journal.sourceType}:${journal.sourceId}`) || {};
    const cheque = journal.sourceType === "RECEIPT" ? cheques.get(journal.sourceId) : null;
    const record = byJournal.get(String(journal._id))
      || (cheque?.status === "CLEARED" ? { clearingDate: cheque.actualClearanceDate, reference: "", viaCheque: true } : null);
    const others = journal.lines.filter((line) => !bank.keys.has(text(line.accountCode).toLowerCase()) && (amounts.debit ? Number(line.credit) > 0 : Number(line.debit) > 0));
    return [{
      id: String(journal._id), date: journal.documentDate || "", type: journal.sourceType, typeLabel: typeLabel(journal.sourceType),
      voucherNo: [text(detail.series), text(detail.number || journal.documentNo)].filter(Boolean).join("-"),
      party: text(detail.party) || [...new Set(others.map((line) => names.get(text(line.accountCode).toLowerCase()) || text(line.accountCode)))].join(", "),
      chequeNo: text(detail.chequeNo), chequeDate: text(detail.chequeDate), mode: text(detail.mode), chequeStatus: cheque?.status || "", ...amounts,
      status: record ? "RECONCILED" : "UNRECONCILED", clearingDate: record?.clearingDate || "", reference: record?.reference || "",
      reconciledBy: record?.reconciledBy || "", reconciledAt: record?.reconciledAt || null,
    }];
  });
  return { rows, records };
}

// Marks whose voucher was edited or cancelled afterwards. The replacement entry
// is listed as unreconciled; the old mark is shown until it is removed.
async function changedMarks(req, records) {
  if (!records.length) return [];
  const live = new Set((await Journal.find({ ...scopeOf(req), ...liveJournal, _id: { $in: records.map((row) => row.journalId) } }).select("_id").lean()).map((row) => String(row._id)));
  const stale = records.filter((row) => !live.has(String(row.journalId)));
  if (!stale.length) return [];
  const journals = await Journal.find({ ...scopeOf(req), _id: { $in: stale.map((row) => row.journalId) } }).lean();
  const details = await voucherDetails(scopeOf(req), journals);
  const byId = new Map(journals.map((row) => [String(row._id), row]));
  return stale.map((record) => {
    const journal = byId.get(String(record.journalId)) || {};
    const detail = details.get(`${journal.sourceType}:${journal.sourceId}`) || {};
    return {
      id: String(record.journalId), date: journal.documentDate || "", type: record.sourceType, typeLabel: typeLabel(record.sourceType),
      voucherNo: [text(detail.series), text(detail.number || journal.documentNo)].filter(Boolean).join("-"), party: text(detail.party),
      chequeNo: text(detail.chequeNo), chequeDate: text(detail.chequeDate), mode: text(detail.mode), chequeStatus: "",
      debit: record.debit, credit: record.credit, status: "CHANGED", clearingDate: record.clearingDate, reference: record.reference,
      reconciledBy: record.reconciledBy, reconciledAt: record.reconciledAt,
    };
  });
}

const totals = (rows) => ({
  count: rows.length, debit: rows.reduce((sum, row) => sum + paise(row.debit), 0) / 100, credit: rows.reduce((sum, row) => sum + paise(row.credit), 0) / 100,
});

async function balances(req, bank, asOf, records, cleared) {
  const scope = scopeOf(req);
  // Same entries as the Account Ledger, so the book balance agrees with it.
  const [books] = await Journal.aggregate([
    { $match: { ...scope, documentDate: { $lte: asOf }, "lines.accountCode": bank.pattern,
      $or: [{ status: "POSTED" }, { status: "REVERSED", sourceType: { $ne: "OPENING_BALANCE" } }] } },
    { $unwind: "$lines" }, { $match: { "lines.accountCode": bank.pattern } },
    { $group: { _id: null, net: { $sum: { $subtract: ["$lines.debit", "$lines.credit"] } },
      opening: { $sum: { $cond: [{ $eq: ["$sourceType", "OPENING_BALANCE"] }, { $subtract: ["$lines.debit", "$lines.credit"] }, 0] } } } },
  ]);
  const marked = records.filter((row) => row.clearingDate <= asOf).reduce((sum, row) => sum + paise(row.debit) - paise(row.credit), 0);
  const book = paise(books?.net), statement = paise(books?.opening) + marked + cleared;
  return { asOf, book: book / 100, statement: statement / 100, uncleared: (book - statement) / 100 };
}

async function listEntries(req) {
  const from = readDate(req.query.from, "From Date"), to = readDate(req.query.to, "To Date");
  if (from && to && from > to) refuse("From Date must be on or before To Date.", 400);
  const bank = await chosenBank(req, req.query.bank);
  const { rows, records } = await bankEntries(req, bank, { from, to });
  const stale = await changedMarks(req, records);
  const staleIds = new Set(stale.map((row) => row.id));
  const type = text(req.query.type), search = text(req.query.search).slice(0, 100).toLowerCase();
  const wanted = (row) => (!type || type === "ALL" || row.type === type)
    && (!search || [row.voucherNo, row.party, row.chequeNo, row.reference, row.typeLabel, row.debit || row.credit].some((value) => text(value).toLowerCase().includes(search)));
  const matching = rows.filter(wanted), changed = stale.filter(wanted);
  const reconciled = matching.filter((row) => row.status === "RECONCILED"), pending = matching.filter((row) => row.status === "UNRECONCILED");
  const asOf = to || businessDateIST();
  const chequeOnly = await clearedCheques(req, bank, records, asOf);
  const status = text(req.query.status).toUpperCase();
  const selected = status === "RECONCILED" ? reconciled : status === "UNRECONCILED" ? pending : status === "CHANGED" ? changed : [...matching, ...changed];
  const { rows: page, pagination } = pageOf(selected, req.query);
  return {
    bank: { code: bank.code, name: bank.name }, data: page, pagination,
    types: [...new Set(rows.map((row) => row.type))].sort().map((value) => ({ value, label: typeLabel(value) })),
    summary: { all: totals(matching), reconciled: totals(reconciled), unreconciled: totals(pending), changed: totals(changed) },
    balance: await balances(req, bank, asOf, records.filter((row) => !staleIds.has(String(row.journalId))), chequeOnly),
  };
}

// Net amount of cheques cleared through a statement line without a mark here.
async function clearedCheques(req, bank, records, asOf) {
  const scope = scopeOf(req);
  const cleared = await ChequeInstrument.find({ ...scope, status: "CLEARED", actualClearanceDate: { $lte: asOf } }).select("sourceReceiptId").lean();
  if (!cleared.length) return 0;
  const marked = new Set(records.map((row) => String(row.journalId)));
  const journals = await Journal.find({ ...scope, ...liveJournal, sourceType: "RECEIPT", sourceId: { $in: cleared.map((row) => String(row.sourceReceiptId)) }, "lines.accountCode": bank.pattern }).select("lines").lean();
  return journals.filter((row) => !marked.has(String(row._id))).reduce((sum, row) => { const { debit, credit } = bankAmount(row, bank); return sum + paise(debit) - paise(credit); }, 0);
}

const selection = (body) => {
  const ids = [...new Set((Array.isArray(body?.entries) ? body.entries : []).map(text))];
  if (!ids.length) refuse("Select at least one entry.", 400);
  if (ids.length > MAX_SELECTION) refuse(`Select at most ${MAX_SELECTION} entries at a time.`, 400);
  if (!ids.every((id) => mongoose.isObjectIdOrHexString(id))) refuse("The selected entries are not valid. Refresh the list.", 400);
  return ids;
};

// A cheque receipt moves through its own stages; a bank date is only possible
// once the cheque was presented. Imported and older cheques have no stage yet.
const chequeOf = async (scope, journal, session) => journal.sourceType === "RECEIPT" && mongoose.isValidObjectId(journal.sourceId)
  ? ChequeInstrument.findOne({ ...scope, sourceReceiptId: journal.sourceId }).session(session).lean() : null;

async function reconcile(req, session, updateDocket) {
  const scope = scopeOf(req), ids = selection(req.body);
  const bank = await chosenBank(req, req.body.bank);
  const clearingDate = readDate(req.body.clearingDate, "clearing date") || refuse("Enter the clearing date from the bank statement.", 400);
  if (clearingDate > businessDateIST()) refuse("The clearing date cannot be in the future.", 400);
  const reference = plainText(req.body.reference, "bank reference");
  await requireOpenVoucherPeriod(req, [clearingDate], session, "reconciliation");
  const journals = await Journal.find({ ...scope, ...liveJournal, _id: { $in: ids }, "lines.accountCode": bank.pattern }).session(session).lean();
  if (journals.length !== ids.length) refuse("A selected entry was cancelled or changed, or belongs to another bank. Refresh the list and try again.");
  const existing = new Set((await BankLedgerReconciliation.find({ ...scope, bankCode: bank.code, journalId: { $in: ids }, status: "ACTIVE" }).select("journalId").session(session).lean()).map((row) => String(row.journalId)));
  const details = await voucherDetails(scope, journals);
  let debit = 0, credit = 0;
  for (const journal of journals) {
    const detail = details.get(`${journal.sourceType}:${journal.sourceId}`) || {};
    const label = `${typeLabel(journal.sourceType)} ${[text(detail.series), text(detail.number || journal.documentNo)].filter(Boolean).join("-")}`.trim();
    if (existing.has(String(journal._id))) refuse(`${label} is already reconciled.`);
    if (journal.documentDate && financialYearFor(clearingDate) < financialYearFor(journal.documentDate)) refuse(`The clearing date is in an earlier financial year than ${label}.`, 400);
    if (journal.documentDate && clearingDate < journal.documentDate) refuse(`The clearing date is before the date of ${label} (${journal.documentDate}).`, 400);
    const amounts = bankAmount(journal, bank);
    const cheque = await chequeOf(scope, journal, session);
    let matchId = null;
    if (cheque?.status === "CLEARED") refuse(`${label} is already reconciled.`);
    if (["HELD", "DRAFT_DOCKET"].includes(cheque?.status)) refuse(`The cheque of ${label} has not been presented to the bank. Present it in PDC Docket first.`);
    if (cheque?.status === "PRESENTED") {
      if (cheque.presentedDate && clearingDate < cheque.presentedDate) refuse(`The clearing date is before the cheque of ${label} was presented (${cheque.presentedDate}).`, 400);
      const [line] = await BankStatementLine.create([{
        ...scope, houseBankAccountId: cheque.houseBankAccountId, statementDate: clearingDate, reference: reference || text(detail.chequeNo) || label,
        amount: mongoose.Types.Decimal128.fromString(amounts.debit.toFixed(2)), direction: "CREDIT", narration: "Entered in Bank Reconciliation",
      }], { session });
      matchId = await reconcileCheque(req, { instrumentId: cheque._id, statementLineId: line._id }, session, { allowUnconfigured: true });
      await updateDocket(req, cheque.currentDocketId, session);
    }
    const _id = entryId(scope, bank.code, journal._id);
    await saveReconciled(req, BankLedgerReconciliation, _id, {
      bankCode: bank.code, journalId: journal._id, sourceType: journal.sourceType, sourceId: journal.sourceId, ...amounts, clearingDate, reference, matchId,
    }, { clearingDate, reference, ...amounts }, session);
    await writeAuditEvent(req, { entityType: "BANK_RECONCILIATION", entityId: String(_id), action: "RECONCILE", after: { bankCode: bank.code, voucher: label, journalId: String(journal._id), clearingDate, reference, ...amounts } }, session);
    debit += paise(amounts.debit); credit += paise(amounts.credit);
  }
  return { count: journals.length, debit: debit / 100, credit: credit / 100, clearingDate };
}

async function unreconcile(req, session, updateDocket) {
  const scope = scopeOf(req), ids = selection(req.body), reason = requireReason(req.body.reason);
  const bank = await chosenBank(req, req.body.bank);
  const records = new Map((await BankLedgerReconciliation.find({ ...scope, bankCode: bank.code, journalId: { $in: ids }, status: "ACTIVE" }).session(session).lean()).map((row) => [String(row.journalId), row]));
  const today = businessDateIST();
  const dates = new Set();
  for (const id of ids) {
    const record = records.get(id);
    let clearingDate = record?.clearingDate, matchId = record?.matchId;
    if (!record) {
      const journal = await Journal.findOne({ ...scope, ...liveJournal, _id: id, "lines.accountCode": bank.pattern }).session(session).lean();
      const cheque = journal && await chequeOf(scope, journal, session);
      if (cheque?.status !== "CLEARED") refuse("A selected entry is not reconciled any more. Refresh the list and try again.");
      clearingDate = cheque.actualClearanceDate; matchId = cheque.currentReconciliationId;
    }
    if (!dates.has(clearingDate)) { await requireOpenVoucherPeriod(req, [clearingDate], session, "reconciliation"); dates.add(clearingDate); }
    if (matchId) {
      const match = await BankReconciliationMatch.findOne({ ...scope, _id: matchId }).session(session).lean();
      if (match?.status === "ACTIVE") {
        await unreconcileCheque(req, { matchId, date: today, reason }, session, { allowUnconfigured: true });
        const cheque = await ChequeInstrument.findOne({ ...scope, _id: match.chequeInstrumentId }).session(session).lean();
        await updateDocket(req, cheque?.currentDocketId, session);
      }
    }
    if (record) await saveUnreconciled(req, BankLedgerReconciliation, record, reason, session);
    await writeAuditEvent(req, { entityType: "BANK_RECONCILIATION", entityId: String(entryId(scope, bank.code, id)), action: "UNRECONCILE", reason, before: { bankCode: bank.code, journalId: id, clearingDate } }, session);
  }
  return { count: ids.length };
}

async function history(req) {
  const id = text(req.params.id);
  if (!mongoose.isObjectIdOrHexString(id)) refuse("The entry is not valid.", 400);
  const scope = scopeOf(req), bank = await chosenBank(req, req.query.bank);
  const [record, journal] = await Promise.all([
    BankLedgerReconciliation.findOne({ ...scope, _id: entryId(scope, bank.code, id) }).lean(),
    Journal.findOne({ ...scope, _id: id, "lines.accountCode": bank.pattern }).lean(),
  ]);
  if (!journal) refuse("The entry was not found.", 404);
  const names = await accountNames(scope, journal.lines.map((line) => text(line.accountCode)));
  return {
    history: record?.history || [],
    lines: journal.lines.map((line) => ({ account: names.get(text(line.accountCode).toLowerCase()) || text(line.accountCode), debit: line.debit, credit: line.credit, narration: line.narration })),
  };
}

export function registerBankLedgerReconciliationRoutes(router, securityRouter, { updateDocket }) {
  const allow = (action) => securityRouter.authorizeRequest("TRANSACTIONS", "BANK_RECONCILIATION", action);
  router.get("/bank-reconciliation/accounts", allow("view"), reading("Bank accounts", async (req) => ({ data: await bankAccounts(scopeOf(req)) })));
  router.get("/bank-reconciliation/entries", allow("view"), reading("Bank entries", listEntries));
  router.get("/bank-reconciliation/entries/:id", allow("view"), reading("Entry details", history));
  router.post("/bank-reconciliation/reconcile", allow("edit"), inTransaction("Reconciliation", (req, session) => reconcile(req, session, updateDocket)));
  router.post("/bank-reconciliation/unreconcile", allow("delete"), inTransaction("Unreconciliation", (req, session) => unreconcile(req, session, updateDocket)));
}
