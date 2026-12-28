import mongoose from "mongoose";
import { Journal } from "./accounting.js";
import { writeAuditEvent } from "./audit.js";
import { ChequeInstrument } from "./bankReconciliationModels.js";
import { bouncedReceiptIds } from "./chequeBounceAllocation.js";
import { isChequePaymentMode } from "./paymentModes.js";
import { receiptVoucherSeries } from "./receiptIdentity.js";
import {
  inTransaction, pageOf, paise, plainText, reading, reconciliationFields, reconciliationId, refuse, requireReason, saveReconciled, saveUnreconciled,
} from "./reconciliationState.js";
import { validateBusinessDate } from "./businessDate.js";

// Collection Voucher follows the Desktop ERP: it is the salesman's list of
// collected bills. The money itself is posted by a Receipt per bill, which
// credits that bill's own customer; the voucher keeps the receipt's number and
// never posts a journal of its own.
const text = (value) => String(value ?? "").trim();
const same = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();
const scopeOf = (req) => ({ distributorId: req.auth.distributorId, firmId: req.auth.firmId });
const billKey = (series, number) => `${text(series).toLowerCase()}\0${text(number).toLowerCase()}`;
const billLabel = (bill) => [text(bill.billSeries), text(bill.billNo)].filter(Boolean).join("-");
const money = (value) => (value / 100).toFixed(2);
const model = (name) => mongoose.models[name];
const isPosted = (receipt) => Boolean(receipt) && receipt.status !== "REVERSED";
const receiptLabel = (receipt) => [receiptVoucherSeries(receipt), receipt.rno].filter(Boolean).join("-");
const settledRows = (receipt, bill) => (receipt.receiptBills || []).filter((row) => !row.openingTransactionId && same(row.trnNo, bill.billNo) && same(row.trnSeries, bill.billSeries));
const settled = (receipt, bill) => settledRows(receipt, bill).reduce((sum, row) => ({
  amount: sum.amount + paise(row.nowAdjust), discount: sum.discount + paise(row.discAmt),
}), { amount: 0, discount: 0 });

export const ownPosting = (auth, voucherId, session) => Journal.exists({
  distributorId: auth.distributorId, firmId: auth.firmId, sourceType: "COLLECTION_VOUCHER", sourceId: String(voucherId), status: "POSTED", reversalOf: null,
}).session(session);

async function linkedReceipt(scope, bill, label, session) {
  const number = Number(bill.recVNo);
  if (!Number.isSafeInteger(number) || number <= 0) refuse(`Bill ${label}: enter a valid receipt number.`, 400);
  const series = text(bill.recSeries);
  const found = (await model("T_Receipt").find({
    ...scope, status: { $ne: "REVERSED" }, rno: number, receiptBills: { $elemMatch: { trnNo: text(bill.billNo), trnSeries: text(bill.billSeries) } },
  }).session(session).lean()).filter((row) => !series || same(receiptVoucherSeries(row), series));
  const chosen = found.length > 1 ? found.filter((row) => String(row._id) === text(bill.receiptId)) : found;
  if (!chosen.length) refuse(`Bill ${label}: Receipt ${[series, number].filter(Boolean).join("-")} is not a saved receipt for this bill.`);
  const [receipt] = chosen;
  const cheque = await ChequeInstrument.findOne({ ...scope, sourceReceiptId: receipt._id }).select("status").session(session).lean();
  if (cheque?.status === "BOUNCED") refuse(`Bill ${label}: the cheque of Receipt ${receiptLabel(receipt)} was returned by the bank.`);
  return receipt;
}

/** Checked bill rows and totals for a voucher that is about to be saved. */
export async function collectionEntry(req, bills, voucherId, session) {
  const scope = scopeOf(req);
  if (!Array.isArray(bills) || !bills.length) refuse("Select at least one bill.", 400);
  if (bills.length > 500) refuse("A Collection Voucher can hold at most 500 bills.", 400);
  // Collection saves of one firm run one after another, so two users cannot
  // record the same bill or receipt at the same moment.
  await mongoose.connection.collection("Acc_CollectionLock").updateOne(
    { _id: `${scope.distributorId}|${scope.firmId}` }, { $inc: { revision: 1 } }, { upsert: true, session });

  const seen = new Set();
  for (const bill of bills) {
    if (!text(bill?.billNo)) refuse("Every row needs a bill number.", 400);
    const key = billKey(bill.billSeries, bill.billNo);
    if (seen.has(key)) refuse(`Bill ${billLabel(bill)} is selected twice.`, 400);
    seen.add(key);
  }
  const invoices = new Map();
  for (const row of await mongoose.connection.collection("T_Sal_Header").find({
    ...scope, isActive: { $ne: false }, IsBillCancelled: { $ne: true },
    BillNo: { $in: [...new Set(bills.flatMap((bill) => [text(bill.billNo), ...(Number.isFinite(Number(bill.billNo)) ? [Number(bill.billNo)] : [])]))] },
  }, { session, projection: { BillSeries: 1, BillNo: 1, BillDate: 1, NetAmount: 1, BillAmount: 1, partyCode: 1, PartyCode: 1, AccountCode: 1, PartyName: 1, SalesmanCode: 1, SalesmanName: 1, receiptAllocated: 1 } }).toArray()) {
    const key = billKey(row.BillSeries, row.BillNo);
    invoices.set(key, [...(invoices.get(key) || []), row]);
  }
  const elemMatch = { $or: bills.map((bill) => ({ trnSeries: text(bill.billSeries), trnNo: text(bill.billNo) })) };
  const saved = await model("T_Receipt").find({ ...scope, status: { $ne: "REVERSED" }, receiptBills: { $elemMatch: elemMatch } }).select("receiptBills").session(session).lean();
  const returned = new Set((await bouncedReceiptIds(scope, saved.map((row) => row._id), session)).map(String));
  const receipts = saved.filter((row) => !returned.has(String(row._id)));
  const others = await model("T_CollectionVoucher").find({
    ...scope, status: { $ne: "REVERSED" }, ...(voucherId ? { _id: { $ne: voucherId } } : {}),
    bills: { $elemMatch: { $or: bills.map((bill) => ({ billSeries: text(bill.billSeries), billNo: text(bill.billNo) })) } },
  }).select("colVNo bills").session(session).lean();

  const rows = [];
  let total = 0, cash = 0, cheque = 0, online = 0;
  for (const bill of bills) {
    const label = billLabel(bill), key = billKey(bill.billSeries, bill.billNo);
    const matches = invoices.get(key) || [];
    if (matches.length !== 1) refuse(matches.length ? `Bill ${label} exists more than once. Correct it in Sales first.` : `Bill ${label} was not found in this firm or was cancelled.`, matches.length ? 409 : 404);
    const [invoice] = matches;
    const partyCode = text(invoice.partyCode || invoice.PartyCode || invoice.AccountCode);
    if (text(bill.partyCode) && partyCode && !same(bill.partyCode, partyCode)) refuse(`Bill ${label} belongs to ${text(invoice.PartyName) || partyCode}, not to the selected customer.`);
    const amount = Number(bill.collectionAmt ?? bill.collectionAmount), discount = Number(bill.discount || 0);
    if (!Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - paise(amount)) > 1e-6) refuse(`Bill ${label}: enter a collection amount greater than zero.`, 400);
    if (!Number.isFinite(discount) || discount < 0 || Math.abs(discount * 100 - paise(discount)) > 1e-6) refuse(`Bill ${label}: enter a valid discount.`, 400);

    const net = paise(invoice.NetAmount ?? invoice.BillAmount);
    const received = Math.max(paise(invoice.receiptAllocated), receipts.reduce((sum, row) => { const part = settled(row, bill); return sum + part.amount + part.discount; }, 0));
    let receipt = null, oldCollection = received;
    const onOthers = others.flatMap((voucher) => (voucher.bills || []).filter((row) => billKey(row.billSeries, row.billNo) === key).map((row) => ({ colVNo: voucher.colVNo, row })));
    if (text(bill.recVNo)) {
      receipt = await linkedReceipt(scope, bill, label, session);
      const part = settled(receipt, bill);
      if (part.amount !== paise(amount) || part.discount !== paise(discount)) {
        refuse(`Bill ${label}: Receipt ${receiptLabel(receipt)} has amount ${money(part.amount)} and discount ${money(part.discount)} for this bill. Enter the same amounts.`);
      }
      const used = onOthers.find(({ row }) => text(row.recVNo) && (text(row.receiptId) ? text(row.receiptId) === String(receipt._id) : Number(row.recVNo) === receipt.rno));
      if (used) refuse(`Receipt ${receiptLabel(receipt)} is already on Collection Voucher ${used.colVNo}.`);
      oldCollection = Math.max(0, received - part.amount - part.discount);
    } else {
      const waiting = onOthers.filter(({ row }) => !text(row.recVNo));
      const waitingAmount = waiting.reduce((sum, { row }) => sum + paise(row.collectionAmt) + paise(row.discount), 0);
      if (paise(amount) + paise(discount) > net - received - waitingAmount) {
        refuse(waitingAmount
          ? `Bill ${label} already has ${money(waitingAmount)} waiting for a receipt on Collection Voucher ${waiting.map(({ colVNo }) => colVNo).join(", ")}. Only ${money(Math.max(0, net - received - waitingAmount))} can be collected.`
          : `Bill ${label} has only ${money(Math.max(0, net - received))} outstanding.`);
      }
    }
    const mode = receipt ? text(receipt.receiptMode) || (/^cash$/i.test(text(receipt.bankCash)) ? "Cash" : "Cheque") : "";
    total += paise(amount);
    if (/^cash$/i.test(mode)) cash += paise(amount); else if (isChequePaymentMode(mode)) cheque += paise(amount); else if (mode) online += paise(amount);
    rows.push({
      billSeries: text(invoice.BillSeries), billNo: String(invoice.BillNo), billDate: text(invoice.BillDate) || text(bill.billDate), partyCode, partyName: text(invoice.PartyName) || text(bill.partyName),
      billAmt: net / 100, oldCollection: oldCollection / 100, balance: (net - oldCollection) / 100, collectionAmt: paise(amount) / 100, discount: paise(discount) / 100,
      recSeries: receipt ? receiptVoucherSeries(receipt) : "", recVNo: receipt ? String(receipt.rno) : "", receiptId: receipt ? String(receipt._id) : "", receiptMode: mode,
      salesmanCode: text(invoice.SalesmanCode), salesmanName: text(invoice.SalesmanName) || text(bill.salesmanName),
    });
  }
  return {
    bills: rows, totalBills: rows.length, partyAccountCode: rows[0].partyCode,
    totalCollectionAmount: total / 100, totalCashCollection: cash / 100, totalChequeCollection: cheque / 100, totalOnlineCollection: online / 100,
  };
}

// ---------------------------------------------------------------------------
// Collection Reconciliation: every collected bill beside the receipt that
// actually posted its money. Marking a row only records that it was checked.
const schema = new mongoose.Schema({
  ...reconciliationFields,
  voucherId: { type: mongoose.Schema.Types.ObjectId, required: true },
  billSeries: { type: String, default: "" }, billNo: { type: String, required: true },
  receiptId: { type: String, required: true }, amount: Number, discount: Number, mode: String,
}, { timestamps: true, collection: "T_CollectionReconciliation" });
schema.index({ distributorId: 1, firmId: 1, voucherId: 1, status: 1 });
export const CollectionReconciliation = mongoose.models.T_CollectionReconciliation || mongoose.model("T_CollectionReconciliation", schema);

const rowId = (scope, row) => reconciliationId("COLLECTION", scope.distributorId, scope.firmId, row.voucherId, text(row.billSeries).toLowerCase(), text(row.billNo).toLowerCase());
const tender = (mode) => (/^cash$/i.test(mode) ? "CASH" : isChequePaymentMode(mode) ? "CHEQUE" : mode ? "ONLINE" : "");
const readDate = (value, label) => {
  if (!text(value)) return "";
  try { return validateBusinessDate(text(value)); } catch { return refuse(`Enter a valid ${label}.`, 400); }
};

export const refuseWhileReconciled = async (req, voucherId, session) => {
  if (await CollectionReconciliation.exists({ ...scopeOf(req), voucherId, status: "ACTIVE" }).session(session)) {
    refuse("This Collection Voucher is reconciled. Unreconcile it in Collection Reconciliation first.");
  }
};

async function reconciliationRows(req, vouchers, session = null) {
  const scope = scopeOf(req);
  const ids = vouchers.map((row) => row._id);
  const receiptIds = [...new Set(vouchers.flatMap((voucher) => (voucher.bills || []).map((bill) => text(bill.receiptId))).filter((id) => mongoose.isObjectIdOrHexString(id)))];
  // One after another: a database transaction runs a single query at a time.
  const receiptRows = receiptIds.length ? await model("T_Receipt").find({ ...scope, _id: { $in: receiptIds } }).select("rno receiptSeries billSeries receiptDate receiptMode bankCash chequeNo status receiptBills").session(session).lean() : [];
  const cheques = receiptIds.length ? await ChequeInstrument.find({ ...scope, sourceReceiptId: { $in: receiptIds }, status: "BOUNCED" }).select("sourceReceiptId").session(session).lean() : [];
  const marks = await CollectionReconciliation.find({ ...scope, voucherId: { $in: ids }, status: "ACTIVE" }).select("-history").session(session).lean();
  const posted = await Journal.find({ ...scope, sourceType: "COLLECTION_VOUCHER", sourceId: { $in: ids.map(String) }, status: "POSTED", reversalOf: null }).select("sourceId").session(session).lean();
  const receipts = new Map(receiptRows.map((row) => [String(row._id), row]));
  const bounced = new Set(cheques.map((row) => String(row.sourceReceiptId)));
  const reconciled = new Map(marks.map((row) => [String(row._id), row]));
  const earlier = new Set(posted.map((row) => row.sourceId));
  return vouchers.flatMap((voucher) => (voucher.bills || []).map((bill) => {
    const row = { voucherId: String(voucher._id), billSeries: text(bill.billSeries), billNo: text(bill.billNo) };
    const id = String(rowId(scope, row)), receipt = receipts.get(text(bill.receiptId)), mark = reconciled.get(id);
    const recorded = paise(bill.collectionAmt) + paise(bill.discount);
    const live = isPosted(receipt) && !bounced.has(String(receipt._id));
    const part = live ? settled(receipt, bill) : { amount: 0, discount: 0 };
    const mode = live ? text(receipt.receiptMode) || (/^cash$/i.test(text(receipt.bankCash)) ? "Cash" : "Cheque") : "";
    const matches = live && part.amount === paise(bill.collectionAmt) && part.discount === paise(bill.discount);
    const state = earlier.has(row.voucherId) ? "EARLIER_POSTING"
      : mark ? (matches && mark.receiptId === String(receipt._id) && paise(mark.amount) === part.amount && paise(mark.discount) === part.discount ? "RECONCILED" : "CHANGED")
      : matches ? "PENDING" : receipt ? (live ? "DIFFERENT" : bounced.has(String(receipt._id)) ? "CHEQUE_RETURNED" : "RECEIPT_CANCELLED") : "NO_RECEIPT";
    return {
      id, ...row, date: text(voucher.collectionDate), voucherNo: voucher.colVNo, billDate: text(bill.billDate), partyCode: text(bill.partyCode), partyName: text(bill.partyName),
      salesman: text(bill.salesmanName) || text(bill.salesmanCode), amount: paise(bill.collectionAmt) / 100, discount: paise(bill.discount) / 100,
      receiptId: receipt ? String(receipt._id) : "", receiptNo: receipt ? receiptLabel(receipt) : [text(bill.recSeries), text(bill.recVNo)].filter(Boolean).join("-"), receiptDate: text(receipt?.receiptDate),
      mode, tender: tender(mode), chequeNo: text(receipt?.chequeNo), received: part.amount / 100, receivedDiscount: part.discount / 100,
      difference: (part.amount + part.discount - recorded) / 100, status: state,
      remark: mark?.remark || "", reconciledBy: mark?.reconciledBy || "", reconciledAt: mark?.reconciledAt || null,
    };
  }));
}

const sum = (rows, field) => rows.reduce((total, row) => total + paise(row[field]), 0) / 100;

async function list(req) {
  const from = readDate(req.query.from, "From Date"), to = readDate(req.query.to, "To Date");
  if (from && to && from > to) refuse("From Date must be on or before To Date.", 400);
  const vouchers = await model("T_CollectionVoucher").find({
    ...scopeOf(req), status: { $ne: "REVERSED" },
    ...(from || to ? { collectionDate: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } } : {}),
  }).select("collectionDate colVNo bills").sort({ collectionDate: -1, colVNo: -1 }).lean();
  const rows = await reconciliationRows(req, vouchers);
  const salesman = text(req.query.salesman), mode = text(req.query.mode).toUpperCase(), status = text(req.query.status).toUpperCase(), search = text(req.query.search).slice(0, 100).toLowerCase();
  const matching = rows.filter((row) => (!salesman || same(row.salesman, salesman)) && (!mode || mode === "ALL" || row.tender === mode)
    && (!search || [row.voucherNo, billLabel(row), row.partyName, row.partyCode, row.receiptNo, row.chequeNo].some((value) => text(value).toLowerCase().includes(search))));
  const done = matching.filter((row) => row.status === "RECONCILED"), pending = matching.filter((row) => row.status === "PENDING");
  const attention = matching.filter((row) => !["RECONCILED", "PENDING"].includes(row.status));
  const selected = status === "RECONCILED" ? done : status === "PENDING" ? pending : status === "ATTENTION" ? attention : matching;
  const { rows: data, pagination } = pageOf(selected, req.query);
  const total = (part) => ({ count: part.length, amount: sum(part, "amount"), received: sum(part, "received") });
  return {
    data, pagination, salesmen: [...new Set(rows.map((row) => row.salesman).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    summary: {
      all: total(matching), reconciled: total(done), pending: total(pending), attention: total(attention),
      cash: sum(matching.filter((row) => row.tender === "CASH"), "received"), cheque: sum(matching.filter((row) => row.tender === "CHEQUE"), "received"), online: sum(matching.filter((row) => row.tender === "ONLINE"), "received"),
      discount: sum(matching, "discount"), difference: sum(matching, "difference"),
    },
  };
}

const chosenRows = async (req, session) => {
  const wanted = [...new Map((Array.isArray(req.body?.rows) ? req.body.rows : []).map((row) => [text(row?.id), row])).values()];
  if (!wanted.length) refuse("Select at least one collection.", 400);
  if (wanted.length > 200) refuse("Select at most 200 collections at a time.", 400);
  if (!wanted.every((row) => mongoose.isObjectIdOrHexString(text(row?.voucherId)))) refuse("The selected collections are not valid. Refresh the list.", 400);
  const vouchers = await model("T_CollectionVoucher").find({ ...scopeOf(req), status: { $ne: "REVERSED" }, _id: { $in: wanted.map((row) => row.voucherId) } }).session(session).lean();
  const rows = new Map((await reconciliationRows(req, vouchers, session)).map((row) => [row.id, row]));
  return wanted.map((row) => rows.get(text(row.id)) || refuse("A selected collection was changed or cancelled. Refresh the list and try again."));
};

async function reconcile(req, session) {
  const remark = plainText(req.body?.remark, "remark", 500), rows = await chosenRows(req, session);
  const problems = {
    RECONCILED: "is already reconciled", CHANGED: "changed after it was reconciled; unreconcile it first", NO_RECEIPT: "has no receipt yet", DIFFERENT: "does not agree with its receipt",
    RECEIPT_CANCELLED: "has a cancelled receipt", CHEQUE_RETURNED: "has a returned cheque", EARLIER_POSTING: "was posted by the earlier method; cancel it and enter it again",
  };
  for (const row of rows) {
    const label = `Collection ${row.voucherNo}, bill ${billLabel(row)}`;
    if (problems[row.status]) refuse(`${label} ${problems[row.status]}.`);
    const fields = { voucherId: row.voucherId, billSeries: row.billSeries, billNo: row.billNo, receiptId: row.receiptId, amount: row.received, discount: row.receivedDiscount, mode: row.mode, remark };
    await saveReconciled(req, CollectionReconciliation, rowId(scopeOf(req), row), fields, { remark, receiptNo: row.receiptNo, amount: row.received, discount: row.receivedDiscount }, session);
    await writeAuditEvent(req, { entityType: "COLLECTION_RECONCILIATION", entityId: row.id, action: "RECONCILE", after: { ...fields, collectionNo: row.voucherNo, receiptNo: row.receiptNo } }, session);
  }
  return { count: rows.length, amount: sum(rows, "received") };
}

async function unreconcile(req, session) {
  const reason = requireReason(req.body?.reason), rows = await chosenRows(req, session);
  for (const row of rows) {
    const record = await CollectionReconciliation.findOne({ ...scopeOf(req), _id: row.id, status: "ACTIVE" }).session(session).lean();
    if (!record) refuse(`Collection ${row.voucherNo}, bill ${billLabel(row)} is not reconciled.`);
    await saveUnreconciled(req, CollectionReconciliation, record, reason, session);
    await writeAuditEvent(req, { entityType: "COLLECTION_RECONCILIATION", entityId: row.id, action: "UNRECONCILE", reason, before: { voucherId: row.voucherId, receiptId: record.receiptId, amount: record.amount } }, session);
  }
  return { count: rows.length };
}

export function registerCollectionReconciliationRoutes(router, securityRouter) {
  const allow = (action) => securityRouter.authorizeRequest("TRANSACTIONS", "COLLECTION_RECONCILIATION", action);
  router.get("/collection-reconciliation", allow("view"), reading("Collections", list));
  router.get("/collection-reconciliation/:id", allow("view"), reading("Collection history", async (req) => {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) refuse("The collection is not valid.", 400);
    const record = await CollectionReconciliation.findOne({ ...scopeOf(req), _id: req.params.id }).lean();
    return { history: record?.history || [] };
  }));
  router.post("/collection-reconciliation/reconcile", allow("edit"), inTransaction("Collection reconciliation", reconcile));
  router.post("/collection-reconciliation/unreconcile", allow("delete"), inTransaction("Collection unreconciliation", unreconcile));
}
