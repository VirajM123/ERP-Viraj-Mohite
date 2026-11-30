import { releaseOpening } from "./openingBalances.js";
import { toPaise } from "./bankReconciliationRules.js";

const conflict = message => Object.assign(new Error(message), { statusCode: 409 });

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
      await releaseOpeningAllocation(item.openingTransactionId, paise / 100, session);
      continue;
    }
    const numberText = String(item.trnNo || "").trim();
    if (!numberText) throw conflict("A receipt bill reference is missing.");
    const number = Number.isFinite(Number(numberText)) ? Number(numberText) : numberText;
    const filter = { distributorId, firmId, BillSeries: String(item.trnSeries || ""), BillNo: number };
    const invoices = await salesCollection.find(filter, { session, projection: { receiptAllocated: 1 } }).limit(2).toArray();
    if (invoices.length !== 1) throw conflict("A receipt bill cannot be identified uniquely. Review it before recording a bounce.");
    const result = await salesCollection.updateOne({ ...filter, _id: invoices[0]._id, receiptAllocated: { $gte: paise / 100 } }, { $inc: { receiptAllocated: -(paise / 100) } }, { session });
    if (result.modifiedCount !== 1) throw conflict("The bill allocation changed or is insufficient. Reload and retry.");
  }
}
