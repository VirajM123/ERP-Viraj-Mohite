// Checks a database before the Receipt and Payment number indexes are changed.
//
//   VOUCHER_CHECK_URI="mongodb://..." node scripts/voucherReleaseCheck.js
//       Read-only. Prints current indexes, records without a financial year,
//       numbers used twice in a year, receipts whose printed series and number
//       repeat or have no series, cash/bank names needing owner review, and
//       Collection Vouchers that posted to the ledger by the earlier method.
//   ... node scripts/voucherReleaseCheck.js --backfill
//       Fills only the missing financialYear (and blank Payment series). Works
//       only on a database on this computer; production needs its own approval.
//
// The address must be given explicitly: backend/.env is never read.
import mongoose from "mongoose";
import { pathToFileURL } from "node:url";
import { financialYearFor } from "../businessDate.js";
import { reviewLedgerKeys } from "../ledgerIdentity.js";
import { receiptVoucherSeries } from "../receiptIdentity.js";

const vouchers = [
  { collection: "T_Receipt", date: "receiptDate", number: "rno", series: "billSeries", shownSeries: receiptVoucherSeries },
  { collection: "T_Payment", date: "vDate", number: "vNo", series: "vSeries", blankSeries: "" },
];
const yearOf = (value) => { try { return financialYearFor(String(value).slice(0, 10)); } catch { return null; } };

const repeated = (groups) => [...groups].filter(([, ids]) => ids.length > 1).map(([key, ids]) => ({ key: JSON.parse(key), ids }));

export async function checkVouchers(db) {
  const report = [];
  for (const voucher of vouchers) {
    const { collection, date, number, series, blankSeries, shownSeries } = voucher;
    const indexes = await db.collection(collection).indexes().catch(() => []);
    const seen = new Map(), shown = new Map(); let withoutSeries = 0; const counts = { records: 0, withoutYear: 0, withoutReadableDate: 0, yearDiffersFromDate: 0 };
    for await (const row of db.collection(collection).find({}, { projection: { distributorId: 1, firmId: 1, financialYear: 1, status: 1, [date]: 1, [number]: 1, [series]: 1, receiptSeries: 1 } })) {
      const dated = yearOf(row[date]); const year = row.financialYear || dated;
      counts.records += 1;
      if (!row.financialYear) counts.withoutYear += 1;
      if (!dated) counts.withoutReadableDate += 1;
      if (row.financialYear && dated && row.financialYear !== dated) counts.yearDiffersFromDate += 1;
      const key = JSON.stringify([row.distributorId, row.firmId, year, row[series] ?? blankSeries ?? null, row[number] ?? null]);
      seen.set(key, [...(seen.get(key) || []), String(row._id)]);
      if (!shownSeries) continue;
      // What people read on the receipt; older receipts may repeat it. Reported only.
      if (!shownSeries(row)) withoutSeries += 1;
      const reference = JSON.stringify([row.distributorId, row.firmId, year, shownSeries(row), row[number] ?? null]);
      shown.set(reference, [...(shown.get(reference) || []), String(row._id)]);
    }
    report.push({
      collection, ...counts,
      uniqueIndexes: indexes.filter((index) => index.unique).map((index) => index.name),
      duplicates: repeated(seen),
      ...(shownSeries ? { withoutSeries, repeatedReferences: repeated(shown) } : {}),
    });
  }
  return report;
}

export async function reviewLedgers(db) {
  const firms = await db.collection("Acc_Journal").aggregate([{ $group: { _id: { distributorId: "$distributorId", firmId: "$firmId" } } }]).toArray();
  const report = [];
  for (const { _id } of firms) report.push({ ..._id, keys: await reviewLedgerKeys(_id, db.collection("Acc_Journal")) });
  return report;
}

/**
 * Collection Vouchers whose own ledger posting is still active. The earlier
 * method credited the whole amount to the first bill's customer, on top of the
 * bills' receipts. Read-only: the owner decides which ones to cancel.
 */
export async function earlierCollectionPostings(db) {
  const rows = await db.collection("Acc_Journal").find(
    { sourceType: "COLLECTION_VOUCHER", status: "POSTED", reversalOf: null },
    { projection: { distributorId: 1, firmId: 1, documentNo: 1, documentDate: 1, sourceId: 1, lines: 1 } },
  ).sort({ distributorId: 1, firmId: 1, documentDate: 1 }).toArray();
  return rows.map(({ distributorId, firmId, documentNo, documentDate, sourceId, lines }) => ({
    distributorId, firmId, voucherNo: documentNo, date: documentDate, voucherId: sourceId,
    credited: (lines || []).filter((line) => Number(line.credit) > 0).map((line) => ({ account: line.accountCode, amount: line.credit })),
  }));
}

/** Returns what was filled, so that exactly those fields can be removed again. */
export async function backfillVoucherYears(db) {
  const filled = [];
  for (const { collection, date, series, blankSeries } of vouchers) {
    const missing = [{ financialYear: null }, ...(blankSeries === undefined ? [] : [{ [series]: null }])];
    for await (const row of db.collection(collection).find({ $or: missing }, { projection: { financialYear: 1, [date]: 1, [series]: 1 } })) {
      const year = row.financialYear ? null : yearOf(row[date]);
      const set = { ...(year ? { financialYear: year } : {}), ...(blankSeries !== undefined && row[series] == null ? { [series]: blankSeries } : {}) };
      if (!Object.keys(set).length) continue; // No readable date: left for the owner.
      await db.collection(collection).updateOne({ _id: row._id }, { $set: set });
      filled.push({ collection, id: String(row._id), fields: Object.keys(set) });
    }
  }
  return filled;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const uri = process.env.VOUCHER_CHECK_URI;
  if (!uri) { console.error("Set VOUCHER_CHECK_URI to the database to check."); process.exit(1); }
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  try {
    const { db, host } = mongoose.connection;
    if (process.argv.includes("--backfill")) {
      if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("Backfill runs only on a database on this computer.");
      console.log(JSON.stringify(await backfillVoucherYears(db), null, 2));
    } else {
      console.log(JSON.stringify({ vouchers: await checkVouchers(db), ledgers: await reviewLedgers(db), earlierCollections: await earlierCollectionPostings(db) }, null, 2));
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; } finally { await mongoose.disconnect(); }
}
