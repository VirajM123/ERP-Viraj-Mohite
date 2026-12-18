export function buildDssEWayBillRequest(manualPayload, gstin) {
  if (!manualPayload || typeof manualPayload !== "object") {
    throw new Error("Invalid E-Way Bill request payload.");
  }
  const sellerGstin = String(gstin || "").trim().toUpperCase();
  if (!/^\d{2}[A-Z0-9]{13}$/.test(sellerGstin)) {
    throw new Error("Valid seller GSTIN is required.");
  }
  const billList = Array.isArray(manualPayload.billLists) ? manualPayload.billLists : [];
  if (!billList.length) throw new Error("E-Way Bill billLists is required.");
  return {
    ...manualPayload,
    billLists: billList.map((bill) => {
      const fromStateCode = Number(bill.actFromStateCode ?? bill.actualFromStateCode ?? bill.fromStateCode ?? Number(sellerGstin.slice(0, 2)));
      const toGstin = String(bill.toGstin || "").trim().toUpperCase();
      const toStateCode = Number(
        bill.actToStateCode
        ?? bill.actualToStateCode
        ?? bill.toStateCode
        ?? (toGstin !== "URP" && /^\d{2}/.test(toGstin) ? Number(toGstin.slice(0, 2)) : 0)
      );
      const transactionType = Number(bill.transactionType ?? bill.transType ?? 1);
      if (!Number.isInteger(fromStateCode) || fromStateCode <= 0) throw new Error(`Document ${bill.docNo || ""}: Invalid dispatch state code.`);
      if (!Number.isInteger(toStateCode) || toStateCode <= 0) throw new Error(`Document ${bill.docNo || ""}: Invalid destination state code.`);
      if (!Number.isInteger(transactionType) || transactionType <= 0) throw new Error(`Document ${bill.docNo || ""}: Invalid transaction type.`);
      return {
        ...bill,
        userGstin: sellerGstin,
        transactionType,
        transType: transactionType,
        actFromStateCode: fromStateCode,
        actualFromStateCode: fromStateCode,
        dispatchFromStateCode: fromStateCode,
        actToStateCode: toStateCode,
        actualToStateCode: toStateCode,
        shipToStateCode: toStateCode,
        fromStateCode: fromStateCode,
        toStateCode: toStateCode,
      };
    }),
  };
}
