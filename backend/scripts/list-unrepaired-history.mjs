// Lists saved records that the corrections of 29 December 2026 do not reach, because old records are never rewritten.
// READS ONLY: it runs find queries and prints. It does not start the server and does not change anything.
//   node scripts/list-unrepaired-history.mjs <mongodb address> <distributorId> <firmId> [output.json]
// The address must be given; backend/.env is never read. A database that is not on this computer is refused unless
// the word --owner-approved is added, which needs the owner's approval first.
import { writeFileSync } from "node:fs";
import { MongoClient } from "mongodb";

const args = process.argv.slice(2).filter((value) => value !== "--owner-approved"); const [uri, distributorId, firmId, out] = args;
if (!uri || !distributorId || !firmId) throw new Error("Give the database address, the distributor id and the firm id.");
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri) && !process.argv.includes("--owner-approved")) throw new Error("Refused: this database is not on this computer. The owner has to approve the look first.");
const scope = { distributorId, firmId }; const text = (value) => String(value ?? "").trim(); const day = (value) => text(value).slice(0, 10);
const paise = (value) => { const amount = Number(value); return Number.isFinite(amount) ? Math.round(amount * 100) : 0; };
const TAX = [["TaxableValue", ["taxable", "TaxableValue"]], ["CGSTAmount", ["cgst", "CGST"]], ["SGSTAmount", ["sgst", "SGST"]], ["IGSTAmount", ["igst", "IGST"]]];
const lines = (record, names) => (Array.isArray(record.items) ? record.items : []).reduce((sum, item) => sum + paise(names.map((name) => item?.[name]).find((value) => value !== undefined && value !== null && value !== "")), 0);

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15_000, readPreference: "secondaryPreferred", retryWrites: false });
try {
  await client.connect(); const db = client.db();

  // 1. Openings kept in Other Account that no ledger entry holds.
  const accounts = await db.collection("Mas_OtherAccount").find({ ...scope, openingBal: { $nin: [0, null, "", "0"] } }).toArray();
  const posted = new Set((await db.collection("T_OpeningTransaction").distinct("accountId", scope)).map(String)); const openings = [];
  for (const account of accounts.filter((row) => paise(row.openingBal) && !posted.has(String(row._id)))) {
    // Someone may have entered the opening by a voucher already. Posting it again would count it twice.
    const vouchers = await db.collection("Acc_Journal").find({ ...scope, status: "POSTED", reversalOf: null, "lines.accountCode": account.accountCode, sourceType: { $in: ["JOURNAL_VOUCHER", "OPENING_BALANCE", "CONTRA"] } }).project({ documentNo: 1, documentDate: 1, sourceType: 1, lines: 1 }).toArray();
    const same = vouchers.filter((row) => row.lines.some((line) => line.accountCode === account.accountCode && Math.abs(paise(line.debit) - paise(line.credit)) === Math.abs(paise(account.openingBal))));
    const problems = [!/^\d{4}-\d{2}-\d{2}$/.test(text(account.openingDate)) && "no valid opening date", paise(account.openingBal) < 0 && "negative amount", account.isActive === false && "account is deleted", same.length && `a voucher of the same amount exists: ${same.map((row) => `${row.sourceType} ${row.documentNo} ${row.documentDate}`).join(", ")}`].filter(Boolean);
    openings.push({ accountCode: account.accountCode, accountName: account.accountName, group: account.accountGroup, date: text(account.openingDate), amount: paise(account.openingBal) / 100, side: account.openingBalType || "Dr", decide: problems.join("; ") || "ready to post" });
  }

  // 2. Bills whose header is short of tax after a credit note was cancelled or edited.
  const notes = await db.collection("T_CreditNote_Header").find(scope).toArray(); const ofBill = new Map(); const byNumber = new Map();
  const add = (map, key, note) => map.set(key, [...(map.get(key) || []), note]);
  for (const note of notes) if (note.salesInvoiceId) add(ofBill, String(note.salesInvoiceId), note); else if (Number(note.BillNo)) add(byNumber, `${text(note.BillSeries)}|${Number(note.BillNo)}`, note);
  const bills = []; const raised = [];
  // Cancelling or editing an imported note gave its bill an amount that was never taken off, and saving a bill
  // again before cancelling its note gave the gross back twice.
  const GROSS = ["grossAmt", "GrossAmount", "grossAmount"];
  for await (const bill of db.collection("T_Sal_Header").find({ ...scope, isActive: { $ne: false }, IsBillCancelled: { $ne: true } })) {
    const own = [...(ofBill.get(String(bill._id)) || []), ...(byNumber.get(`${text(bill.BillSeries)}|${Number(bill.BillNo)}`) || [])]; if (!own.length) continue;
    const gross = lines(bill, GROSS); const above = { net: Math.max(0, -paise(bill.CreditNoteAmount)) / 100, gross: gross ? Math.max(0, paise(bill.GrossAmount) - gross) / 100 : 0 };
    if (above.net || above.gross) raised.push({ bill: `${text(bill.BillSeries)}-${bill.BillNo}`, date: day(bill.BillDate), netTooHigh: above.net, grossTooHigh: above.gross });
    const active = own.filter((note) => note.isActive !== false && !/^cancelled$/i.test(text(note.Status)));
    const short = Object.fromEntries(TAX.map(([field, names]) => [field, (lines(bill, names) - paise(bill[field]) - active.reduce((sum, note) => sum + lines(note, names), 0)) / 100]).filter(([, value]) => value > 0));
    if (Object.keys(short).length) bills.push({ bill: `${text(bill.BillSeries)}-${bill.BillNo}`, date: day(bill.BillDate), activeNotes: active.length, otherNotes: own.length - active.length, short });
  }

  // 3. Stock vouchers the movement ledger does not hold correctly.
  const vouchers = await db.collection("T_Stock_Adjustment").find({ ...scope }).project({ AdjustmentType: 1, VoucherNo: 1, VoucherDate: 1, Status: 1, CancellationReason: 1 }).toArray();
  const moves = await db.collection("Inv_StockMovement").find({ ...scope, sourceType: /^STOCK_ADJUSTMENT/ }).project({ sourceType: 1, sourceId: 1 }).toArray();
  const marked = new Set(moves.filter((row) => /_DAMAGE_RETURN$/.test(row.sourceType)).map((row) => row.sourceId)); const any = new Set(moves.map((row) => row.sourceId));
  const damage = vouchers.filter((row) => /^DAMAGE_/.test(text(row.AdjustmentType)) && any.has(String(row._id)) && !marked.has(String(row._id))).map((row) => ({ voucher: row.VoucherNo, date: day(row.VoucherDate), type: row.AdjustmentType, status: row.Status }));
  const edited = [...new Map(vouchers.filter((row) => row.CancellationReason === "Replaced by voucher edit" && any.has(String(row._id)) && !moves.some((move) => move.sourceId === String(row._id) && /EDIT_REVERSE/.test(move.sourceType))).map((row) => [row.VoucherNo, { voucher: row.VoucherNo, date: day(row.VoucherDate), type: row.AdjustmentType }])).values()];

  const result = { openingsNotInLedger: openings, billsShortOfTax: bills, billsRaisedByCreditNote: raised, damageVouchersNotMarked: damage, editedVouchersCountedTwice: edited };
  for (const [name, rows] of Object.entries(result)) { console.log(`\n${name}: ${rows.length}`); if (rows.length) console.table(rows.slice(0, 50).map((row) => ({ ...row, ...(row.short ? { short: JSON.stringify(row.short) } : {}) }))); }
  if (out) writeFileSync(out, JSON.stringify(result, null, 1));
} finally { await client.close(); }
