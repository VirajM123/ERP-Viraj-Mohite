import { allocateOpening, releaseOpening } from "./openingBalances.js";
import { ChequeInstrument } from "./bankReconciliationModels.js";
import { toPaise } from "./bankReconciliationRules.js";
import { receiptInvoiceReference } from "./receiptInvoiceReference.js";

const conflict = message => Object.assign(new Error(message), { statusCode: 409 });

// A returned cheque no longer settles its bills: the bounce released them. Every
// place that adds up receipts per bill leaves these receipts out.
export async function bouncedReceiptIds({ distributorId, firmId }, receiptIds, session = null) {
  if (!receiptIds.length) return [];
  return (await ChequeInstrument.find({ distributorId, firmId, sourceReceiptId: { $in: receiptIds }, status: "BOUNCED" })
    .select("sourceReceiptId").session(session).lean()).map((row) => row.sourceReceiptId);
}

// The receipt journal credits the party for both cash received and discount.
// A bounce therefore has to reverse the discount as well as reopen the bill.
export function bouncedReceiptDiscountTotal(receipt) {
  const items = receipt?.receiptBills || [];
  if (items.some(item => item.legacyUnmatched || item.legacyOverAllocation)) throw conflict("This imported receipt needs manual allocation review before it can be bounced.");
  let discountPaise = 0;
  for (const item of items) {
    const cash = Number(item.nowAdjust || 0), discount = Number(item.discAmt || 0);
    if (!Number.isFinite(cash) || !Number.isFinite(discount) || cash < 0 || discount < 0) throw conflict("Receipt has an invalid bill allocation.");
    if (!discount) continue;
    const paise = toPaise(discount);
    if (Math.abs(discount * 100 - paise) > 1e-7) throw conflict("Receipt allocation has more than two decimal places.");
    discountPaise += paise;
  }
  return discountPaise / 100;
}

// Called inside the same database transaction as the bounce and its journal.
// Refuse ambiguous imported allocations rather than reopening the wrong bill.
export async function releaseBouncedReceiptAllocations({ receipt, distributorId, firmId, session, salesCollection, releaseOpeningAllocation = releaseOpening }) {
  if (!session?.inTransaction()) throw conflict("Cheque bounce requires a database transaction.");
  if (!receipt || !distributorId || !firmId || receipt.distributorId !== distributorId || receipt.firmId !== firmId) throw conflict("Receipt does not belong to this firm.");
  const items = receipt.receiptBills || [];
  if (items.some(item => item.legacyUnmatched || item.legacyOverAllocation)) throw conflict("This imported receipt needs manual allocation review before it can be bounced.");
  for (const item of items) {
    const cash = Number(item.nowAdjust || 0), discount = Number(item.discAmt || 0);
    if (!Number.isFinite(cash) || !Number.isFinite(discount) || cash < 0 || discount < 0) throw conflict("Receipt has an invalid bill allocation.");
    const total = cash + discount;
    if (!total) continue;
    const paise = toPaise(total.toFixed(2));
    if (Math.abs(total * 100 - paise) > 1e-7) throw conflict("Receipt allocation has more than two decimal places.");
    if (item.openingTransactionId) {
      await releaseOpeningAllocation(item.openingTransactionId, paise / 100, session, { distributorId, firmId });
      continue;
    }
    const filter = { distributorId, firmId, ...receiptInvoiceReference(item) };
    const invoices = await salesCollection.find(filter, { session, projection: { receiptAllocated: 1 } }).limit(2).toArray();
    if (invoices.length !== 1) throw conflict("A receipt bill cannot be identified uniquely. Review it before recording a bounce.");
    const result = await salesCollection.updateOne({ ...filter, _id: invoices[0]._id, receiptAllocated: { $gte: paise / 100 } }, { $inc: { receiptAllocated: -(paise / 100) } }, { session });
    if (result.modifiedCount !== 1) throw conflict("The bill allocation changed or is insufficient. Reload and retry.");
  }
}

// Reversing a wrong bounce puts the same amounts back on the same bills. When a
// bill was settled again meanwhile there is no room left, so the caller is told
// what has to be cancelled first; nothing is moved to another bill.
export async function restoreBouncedReceiptAllocations({ req, receipt, session, salesCollection, receipts }) {
  if (!session?.inTransaction()) throw conflict("Cheque bounce reversal requires a database transaction.");
  const { distributorId, firmId } = req.auth;
  for (const item of receipt.receiptBills || []) {
    const paise = Math.round((Number(item.nowAdjust || 0) + Number(item.discAmt || 0)) * 100);
    if (!paise) continue;
    const label = [item.trnSeries, item.trnNo].filter(Boolean).join("-");
    if (item.openingTransactionId) {
      await allocateOpening(req, item.openingTransactionId, paise / 100, "Dr", receipt.partyId || receipt.partyName, session, receipt.receiptDate).catch((error) => {
        if (!error.statusCode) throw error;
        throw conflict(`Opening bill ${label} was settled again after this cheque was returned. Cancel the later receipt first, then reverse this bounce.`);
      });
      continue;
    }
    const filter = { distributorId, firmId, ...receiptInvoiceReference(item) };
    const invoices = await salesCollection.find(filter, { session, projection: { NetAmount: 1, BillAmount: 1, isActive: 1, IsBillCancelled: 1, BillStatus: 1 } }).limit(2).toArray();
    if (invoices.length !== 1) throw conflict(`Bill ${label} cannot be identified uniquely. Review it before reversing this bounce.`);
    const [invoice] = invoices;
    if (invoice.isActive === false || invoice.IsBillCancelled === true || /^cancelled$/i.test(invoice.BillStatus || "")) {
      throw conflict(`Bill ${label} was cancelled after this cheque was returned, so this bounce cannot be reversed.`);
    }
    const result = await salesCollection.updateOne({
      ...filter, _id: invoice._id,
      $expr: { $gte: [{ $subtract: [Number(invoice.NetAmount ?? invoice.BillAmount ?? 0), { $ifNull: ["$receiptAllocated", 0] }] }, paise / 100 - 0.001] },
    }, { $inc: { receiptAllocated: paise / 100 } }, { session });
    if (result.modifiedCount === 1) continue;
    const later = await receipts.find({
      distributorId, firmId, _id: { $ne: receipt._id }, status: { $ne: "REVERSED" },
      receiptBills: { $elemMatch: { $or: [{ salesInvoiceId: String(invoice._id) }, { trnSeries: item.trnSeries, trnNo: item.trnNo }] } },
    }).select("rno receiptSeries billSeries").sort({ createdAt: -1 }).session(session).lean();
    const returned = new Set((await bouncedReceiptIds({ distributorId, firmId }, later.map((row) => row._id), session)).map(String));
    const names = later.filter((row) => !returned.has(String(row._id))).slice(0, 3).map((row) => [row.receiptSeries || row.billSeries, row.rno].filter(Boolean).join("-"));
    throw conflict(`Bill ${label} was settled again after this cheque was returned${names.length ? ` by Receipt ${names.join(", ")}` : ""}. Cancel that receipt first, then reverse this bounce.`);
  }
}
