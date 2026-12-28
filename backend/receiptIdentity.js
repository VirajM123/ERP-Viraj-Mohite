// The series a receipt number was issued under. Settle Load and imported receipts
// carry their own receipt series; a direct receipt is numbered in the series
// saved as billSeries. A receipt with neither has no recorded series.
export const receiptVoucherSeries = (receipt) => String(receipt?.receiptSeries || receipt?.billSeries || "").trim();
