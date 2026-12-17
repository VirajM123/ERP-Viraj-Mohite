export function settlementInvoiceAction(item) {
  if (item.cancel !== "Y") return null;
  return item.cancelInvoice === true ? "CANCEL_INVOICE" : "REMOVE_FROM_LOAD";
}

export function activeSettlementInvoiceReference(bill) {
  return {
    $elemMatch: {
      cancel: { $ne: "Y" },
      invoiceAction: { $ne: "REMOVE_FROM_LOAD" },
      transferToNextLoad: { $ne: true },
      $or: [
        { SalesBillId: String(bill._id) },
        { SalesBillId: { $in: [null, ""] }, billSeries: bill.BillSeries, billNo: String(bill.BillNo) },
        { SalesBillId: { $in: [null, ""] }, BillSeries: bill.BillSeries, BillNo: bill.BillNo },
      ],
    },
  };
}

const activeLoadedInvoiceFilter = (scope, load) => ({
  ...scope, LoadSeries: load.LoadSeries, LoadNo: Number(load.LoadNo),
  isActive: { $ne: false }, IsBillCancelled: { $ne: true }, BillStatus: { $not: /^cancelled$/i },
});

export async function readLoadedSalesInvoices({ sales, scope, load, ids, session }) {
  const invoices = new Map();
  for (let start = 0; start < ids.length; start += 100) {
    const batch = await sales.find({
      ...activeLoadedInvoiceFilter(scope, load), _id: { $in: ids.slice(start, start + 100) },
    }).session(session).lean();
    for (const invoice of batch) invoices.set(String(invoice._id), invoice);
  }
  return invoices;
}

export async function resolveLoadedSalesInvoice({ sales, scope, load, snapshot, session, allowMissing = false, lean = false }) {
  const invoiceId = snapshot.SalesBillId || snapshot.salesBillId;
  const reference = invoiceId ? { _id: invoiceId } : {
    BillSeries: String(snapshot.BillSeries ?? snapshot.billSeries ?? snapshot.Series ?? "").trim(),
    BillNo: Number(snapshot.BillNo ?? snapshot.billNo),
    ...((snapshot.BillDate || snapshot.billDate) ? { BillDate: snapshot.BillDate || snapshot.billDate } : {}),
    ...((snapshot.PartyCode || snapshot.partyCode) ? { PartyCode: snapshot.PartyCode || snapshot.partyCode } : {}),
  };
  const query = sales.find({
    ...activeLoadedInvoiceFilter(scope, load), ...reference,
  }).limit(2).session(session);
  const results = await (lean ? query.lean() : query);
  if (!results.length && allowMissing) return null;
  if (results.length !== 1) {
    throw Object.assign(new Error("The original active invoice could not be uniquely resolved on this load."), { statusCode: 409 });
  }
  return results[0];
}

const receiptReference = (item) => ({
  trnSeries: String(item.billSeries || "").trim(),
  trnNo: String(item.billNo),
});

const receiptTotalStages = (reference) => [
  { $match: { "receiptBills.trnSeries": reference.trnSeries, "receiptBills.trnNo": reference.trnNo, "receiptBills.openingTransactionId": { $in: [null, ""] } } },
  { $group: { _id: null, total: { $sum: { $cond: [
    { $eq: ["$receiptBills.legacyOverAllocation", true] },
    { $ifNull: ["$receiptBills.appliedAmount", 0] },
    { $add: [{ $ifNull: ["$receiptBills.nowAdjust", 0] }, { $ifNull: ["$receiptBills.discAmt", 0] }] },
  ] } } } },
];

export async function readSettlementReceiptTotals({ Receipt, scope, items, session }) {
  const totals = new Map();
  for (let start = 0; start < items.length; start += 100) {
    const batch = items.slice(start, start + 100);
    const references = batch.map(receiptReference);
    const facets = Object.fromEntries(references.map((reference, index) => [`bill${index}`, receiptTotalStages(reference)]));
    const [result] = await Receipt.aggregate([
      { $match: { ...scope, status: { $ne: "REVERSED" }, receiptBills: { $elemMatch: { $or: references } } } },
      { $unwind: "$receiptBills" },
      { $facet: facets },
    ]).session(session);
    batch.forEach((item, index) => totals.set(item, Number(result?.[`bill${index}`]?.[0]?.total || 0)));
  }
  return totals;
}

// Reserve against the same sales balance used by normal receipt posting.
async function prepareSettlementAllocation({ sales, Receipt, scope, item, session, invoiceId, loadedInvoice, historicalTotal }) {
  const amount = Number(item.receiptAmount);
  if (!Number.isFinite(amount) || amount <= 0 || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-7) {
    throw Object.assign(new Error("Receipt amount must be positive and have at most two decimal places."), { statusCode: 400 });
  }
  const series = String(item.billSeries || "").trim();
  const number = Number(item.billNo);
  const reference = invoiceId ? { _id: invoiceId } : { BillSeries: series, BillNo: number };
  // The caller can reuse the active invoice just resolved in this transaction.
  const invoice = loadedInvoice ?? await sales.findOne({
    ...scope, ...reference, isActive: { $ne: false }, IsBillCancelled: { $ne: true }, BillStatus: { $not: /^cancelled$/i },
  }, { session });
  if (!invoice) throw Object.assign(new Error(`Active sales bill ${series}-${item.billNo} was not found.`), { statusCode: 404 });
  if (loadedInvoice && (String(invoice._id) !== String(invoiceId) || invoice.distributorId !== scope.distributorId || invoice.firmId !== scope.firmId)) {
    throw Object.assign(new Error("The settlement invoice is outside the resolved scope."), { statusCode: 409 });
  }
  if (invoiceId && (invoice.BillSeries !== series || Number(invoice.BillNo) !== number)) {
    throw Object.assign(new Error("The settlement bill reference is out of date."), { statusCode: 409 });
  }
  if (historicalTotal === undefined) {
    const reference = receiptReference(item);
    const [row] = await Receipt.aggregate([
      { $match: { ...scope, status: { $ne: "REVERSED" }, receiptBills: { $elemMatch: reference } } },
      { $unwind: "$receiptBills" },
      ...receiptTotalStages(reference),
    ]).session(session);
    historicalTotal = Number(row?.total || 0);
  }
  if (invoiceId && historicalTotal > 0 && await sales.findOne({
    ...scope, BillSeries: series, BillNo: number, _id: { $ne: invoiceId },
  }, { session, projection: { _id: 1 } })) {
    throw Object.assign(new Error("Historical receipts cannot be uniquely attributed to this invoice."), { statusCode: 409 });
  }
  const allocated = Math.max(Number(invoice.receiptAllocated || 0), historicalTotal);
  const total = Number(invoice.NetAmount ?? invoice.BillAmount ?? 0);
  const invoiceScope = { ...scope, _id: invoice._id };
  const allocation = { invoice, pending: Math.max(0, total - allocated - amount) };
  const floor = { filter: invoiceScope, update: { $max: { receiptAllocated: allocated } } };
  const reservation = {
    filter: { ...invoiceScope, $expr: { $gte: [{ $subtract: [total, { $ifNull: ["$receiptAllocated", 0] }] }, amount] } },
    update: { $inc: { receiptAllocated: amount } },
  };
  const requiresFloor = !loadedInvoice || !Number.isFinite(invoice.receiptAllocated) || invoice.receiptAllocated !== allocated;
  return { allocation, floor: requiresFloor ? floor : null, reservation };
}

export async function reserveSettlementAllocation(args) {
  const { sales, session, item } = args;
  const { allocation, floor, reservation } = await prepareSettlementAllocation(args);
  if (floor) await sales.updateOne(floor.filter, floor.update, { session });
  const reserved = await sales.updateOne(reservation.filter, reservation.update, { session });
  if (reserved.modifiedCount !== 1) throw Object.assign(new Error(`Receipt exceeds the pending amount for bill ${receiptReference(item).trnSeries}-${item.billNo}.`), { statusCode: 409 });
  return allocation;
}

export function normalizeSettlementWriteResult(result) {
  if (result?.value && result.value._id) return result.value;
  if (result && result._id) return result;
  return null;
}

export function settlementReceiptAuditSnapshot(receipt) {
  if (!receipt || typeof receipt !== "object" || !receipt._id) {
    throw new TypeError("Persisted settlement receipt is required for audit.");
  }
  const snapshot = typeof receipt.toObject === "function" ? receipt.toObject() : { ...receipt };
  if (!snapshot || typeof snapshot !== "object" || !snapshot._id) {
    throw new TypeError("Settlement receipt audit snapshot is invalid.");
  }
  return snapshot;
}

const normalizedText = (value) => String(value ?? "").trim();
const normalizedNumber = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;

export function isUnchangedSettlementPayload(existingSettlement, body = {}) {
  if (!existingSettlement) return false;
  const existingItems = Array.from(existingSettlement.bills || []);
  const submittedItems = Array.from(body.items || []);
  if (existingItems.length !== submittedItems.length) return false;
  if (normalizedText(existingSettlement.loadSeries) !== normalizedText(body.loadSeries)) return false;
  if (normalizedText(existingSettlement.loadNo) !== normalizedText(body.loadNo)) return false;
  if (normalizedText(existingSettlement.settlementDate) !== normalizedText(body.settlementDate)) return false;
  if (normalizedText(existingSettlement.narration) !== normalizedText(body.narration)) return false;

  const itemKey = (item) =>
    `${normalizedText(item.billSeries ?? item.BillSeries).toUpperCase()}|${normalizedText(item.billNo ?? item.BillNo)}`;
  const existingByKey = new Map(existingItems.map((item) => [itemKey(item), item]));
  if (existingByKey.size !== existingItems.length) return false;

  for (const submitted of submittedItems) {
    const existing = existingByKey.get(itemKey(submitted));
    if (!existing) return false;
    const fields = [
      ["originalBillAmount", "originalBillAmount"],
      ["billAmount", "billAmount"],
      ["receiptAmount", "receiptAmount"],
      ["pendingAmount", "pendingAmount"],
      ["receiptSeries", "receiptSeries"],
      ["receiptNo", "receiptNo"],
      ["receiptMode", "receiptMode"],
      ["bankCash", "bankCash"],
      ["bankName", "bankName"],
      ["chequeNo", "chequeNo"],
      ["chequeDate", "chequeDate"],
      ["micr", "micr"],
      ["upiId", "upiId"],
      ["transactionNo", "transactionNo"],
      ["adjust", "adjust"],
      ["pending", "pending"],
      ["cancel", "cancel"],
      ["status", "status"],
      ["billType", "billType"],
    ];
    for (const [existingField, submittedField] of fields) {
      const numeric = ["originalBillAmount", "billAmount", "receiptAmount", "pendingAmount"].includes(existingField);
      if (numeric) {
        if (normalizedNumber(existing[existingField]) !== normalizedNumber(submitted[submittedField])) return false;
      } else if (normalizedText(existing[existingField]).toUpperCase() !== normalizedText(submitted[submittedField]).toUpperCase()) {
        return false;
      }
    }
  }
  return true;
}

export async function reserveSettlementAllocations({ sales, Receipt, scope, entries, session, historicalTotals }) {
  const allocations = new Map();
  const floors = [];
  const reservations = [];
  for (const { item, invoice } of entries) {
    const { allocation, floor, reservation } = await prepareSettlementAllocation({
      sales, Receipt, scope, item, session, invoiceId: invoice._id, loadedInvoice: invoice,
      historicalTotal: historicalTotals.get(item),
    });
    allocations.set(item, allocation);
    if (floor) floors.push({ updateOne: floor });
    reservations.push({ updateOne: reservation });
  }
  if (floors.length) {
    const result = await sales.bulkWrite(floors, { ordered: true, session });
    if (result.matchedCount !== floors.length) {
      throw Object.assign(new Error("An invoice changed while reserving settlement allocations."), { statusCode: 409 });
    }
  }
  const result = await sales.bulkWrite(reservations, { ordered: true, session });
  if (result.modifiedCount !== reservations.length) {
    throw Object.assign(new Error("A receipt exceeds a bill's pending amount. Review the settlement and try again."), { statusCode: 409 });
  }
  return allocations;
}
