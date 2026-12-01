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

export async function resolveLoadedSalesInvoice({ sales, scope, load, snapshot, session, allowMissing = false }) {
  const invoiceId = snapshot.SalesBillId || snapshot.salesBillId;
  const reference = invoiceId ? { _id: invoiceId } : {
    BillSeries: String(snapshot.BillSeries ?? snapshot.billSeries ?? snapshot.Series ?? "").trim(),
    BillNo: Number(snapshot.BillNo ?? snapshot.billNo),
    ...((snapshot.BillDate || snapshot.billDate) ? { BillDate: snapshot.BillDate || snapshot.billDate } : {}),
    ...((snapshot.PartyCode || snapshot.partyCode) ? { PartyCode: snapshot.PartyCode || snapshot.partyCode } : {}),
  };
  const results = await sales.find({
    ...scope, ...reference, LoadSeries: load.LoadSeries, LoadNo: Number(load.LoadNo),
    isActive: { $ne: false }, IsBillCancelled: { $ne: true }, BillStatus: { $not: /^cancelled$/i },
  }).limit(2).session(session);
  if (!results.length && allowMissing) return null;
  if (results.length !== 1) {
    throw Object.assign(new Error("The original active invoice could not be uniquely resolved on this load."), { statusCode: 409 });
  }
  return results[0];
}

// Reserve against the same sales balance used by normal receipt posting.
export async function reserveSettlementAllocation({ sales, Receipt, scope, item, session, invoiceId }) {
  const amount = Number(item.receiptAmount);
  if (!Number.isFinite(amount) || amount <= 0 || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-7) {
    throw Object.assign(new Error("Receipt amount must be positive and have at most two decimal places."), { statusCode: 400 });
  }
  const series = String(item.billSeries || "").trim();
  const number = Number(item.billNo);
  const reference = invoiceId ? { _id: invoiceId } : { BillSeries: series, BillNo: number };
  const invoice = await sales.findOne({
    ...scope, ...reference, isActive: { $ne: false }, IsBillCancelled: { $ne: true }, BillStatus: { $not: /^cancelled$/i },
  }, { session });
  if (!invoice) throw Object.assign(new Error(`Active sales bill ${series}-${item.billNo} was not found.`), { statusCode: 404 });
  if (invoiceId && (invoice.BillSeries !== series || Number(invoice.BillNo) !== number)) {
    throw Object.assign(new Error("The settlement bill reference is out of date."), { statusCode: 409 });
  }
  const rows = await Receipt.aggregate([
    { $match: { ...scope, status: { $ne: "REVERSED" }, receiptBills: { $elemMatch: { trnSeries: series, trnNo: String(item.billNo) } } } },
    { $unwind: "$receiptBills" },
    { $match: { "receiptBills.trnSeries": series, "receiptBills.trnNo": String(item.billNo), "receiptBills.openingTransactionId": { $in: [null, ""] } } },
    { $group: { _id: null, total: { $sum: { $cond: [ { $eq: ["$receiptBills.legacyOverAllocation", true] }, { $ifNull: ["$receiptBills.appliedAmount", 0] }, { $add: [{ $ifNull: ["$receiptBills.nowAdjust", 0] }, { $ifNull: ["$receiptBills.discAmt", 0] }] } ] } } } },
  ]).session(session);
  if (invoiceId && Number(rows[0]?.total || 0) > 0 && await sales.findOne({
    ...scope, BillSeries: series, BillNo: number, _id: { $ne: invoiceId },
  }, { session, projection: { _id: 1 } })) {
    throw Object.assign(new Error("Historical receipts cannot be uniquely attributed to this invoice."), { statusCode: 409 });
  }
  const allocated = Math.max(Number(invoice.receiptAllocated || 0), Number(rows[0]?.total || 0));
  const total = Number(invoice.NetAmount ?? invoice.BillAmount ?? 0);
  const invoiceScope = { ...scope, _id: invoice._id };
  await sales.updateOne(invoiceScope, { $max: { receiptAllocated: allocated } }, { session });
  const reserved = await sales.updateOne({ ...invoiceScope, $expr: { $gte: [{ $subtract: [total, { $ifNull: ["$receiptAllocated", 0] }] }, amount] } }, { $inc: { receiptAllocated: amount } }, { session });
  if (reserved.modifiedCount !== 1) throw Object.assign(new Error(`Receipt exceeds the pending amount for bill ${series}-${item.billNo}.`), { statusCode: 409 });
  return { invoice, pending: Math.max(0, total - allocated - amount) };
}
