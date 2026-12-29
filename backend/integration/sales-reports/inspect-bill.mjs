// Shows why a bill's saved total differs from its own lines. Reads only: two finds, no writes, no start-up of the server.
//   node inspect-bill.mjs <series> <number> <state.json>   disposable test database
//   node inspect-bill.mjs <series> <number> --live         database in backend/.env; only with the owner's approval
// Prints amounts, dates and field names. No party names, firm names or connection details.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { MongoClient } from "mongodb";
import { requireDisposable } from "./environment.mjs";
import { readBill } from "../../salesReportEngine.js";

const [series, number, source] = process.argv.slice(2);
if (!series || !Number(number) || !source) throw new Error("Give the bill series, the bill number and the database.");
const uri = source === "--live" ? dotenv.parse(readFileSync(fileURLToPath(new URL("../../.env", import.meta.url)))).MONGODB_URI : requireDisposable(JSON.parse(readFileSync(source, "utf8")).uri);
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15_000, readPreference: "secondaryPreferred", retryWrites: false });
const MONEY = /amt$|amount$|net|taxable|gst|cess|round|display|coupon|gross|^rate$|^(qty|free|quantity)$|pct$|percent$/i;
const figures = (record) => Object.fromEntries(Object.entries(record).filter(([key, value]) => MONEY.test(key) && (typeof value === "number" || (typeof value === "string" && value.trim() && Number.isFinite(Number(value))))));
try {
  await client.connect(); const db = client.db();
  const bills = await db.collection("T_Sal_Header").find({ BillSeries: series, BillNo: Number(number) }, { projection: { QRCode: 0, SignedQRCode: 0, SignedInvoice: 0 } }).limit(20).toArray();
  for (const [index, bill] of bills.entries()) {
    const read = readBill(bill); if (!read.unexplained && bills.length > 1) continue;
    console.log(`\nBill ${series}-${number}, match ${index + 1} of ${bills.length}: date ${String(bill.BillDate).slice(0, 10)}, created ${bill.createdAt?.toISOString?.() || "?"}, updated ${bill.updatedAt?.toISOString?.() || "?"}, active ${bill.isActive}, cancelled ${bill.IsBillCancelled ?? false}, imported ${Boolean(bill._desktopImport || bill.importBatchId || bill.ImportBatchId || bill.historicalSnapshot)}`);
    console.log("Saved on the bill:", figures(bill));
    console.table((bill.items || []).map(figures));
    console.log("Report reads:", { linesTotal: read.money.lineNet / 100, display: read.bill.display / 100, coupon: read.bill.coupon / 100, addLess: read.bill.addLess / 100, roundOff: read.bill.roundOff / 100, savedTotal: read.bill.net / 100, difference: read.unexplained / 100 });
    const notes = await db.collection("T_CreditNote_Header").find({ distributorId: bill.distributorId, firmId: bill.firmId, $or: [{ salesInvoiceId: { $in: [bill._id, String(bill._id)] } }, { BillSeries: series, BillNo: { $in: [Number(number), String(number)] } }] }).limit(20).toArray();
    console.log(`Credit notes of this bill: ${notes.length}`); notes.forEach((note) => console.log({ number: `${note.CreditNoteSeries}-${note.CreditNoteNo ?? note.VNo}`, date: String(note.VDate).slice(0, 10), status: note.Status, active: note.isActive, ...figures(note) }));
  }
  if (!bills.length) console.log("No such bill.");
} finally { await client.close(); }
