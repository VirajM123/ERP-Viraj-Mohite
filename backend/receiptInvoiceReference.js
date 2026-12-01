import mongoose from "mongoose";

export function receiptInvoiceReference(item) {
  if (item.salesInvoiceId) {
    const value = String(item.salesInvoiceId);
    if (!mongoose.isObjectIdOrHexString(value)) {
      throw Object.assign(new Error("Invalid stored sales invoice reference."), { statusCode: 409 });
    }
    return { _id: new mongoose.Types.ObjectId(value) };
  }
  const number = String(item.trnNo ?? "").trim();
  if (!number) throw Object.assign(new Error("A receipt bill reference is missing."), { statusCode: 409 });
  const date = String(item.trnDate ?? "").trim();
  return {
    BillSeries: String(item.trnSeries ?? "").trim(),
    BillNo: Number.isFinite(Number(number)) ? Number(number) : number,
    ...(date ? { BillDate: date } : {}),
  };
}
