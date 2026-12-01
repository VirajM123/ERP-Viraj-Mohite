import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const id = (value) => String(value?.$oid ?? value ?? "").trim();
const text = (value) => String(value ?? "").trim();

export function previewLoadIntegrity(snapshot, { distributorId, firmId, mode = "READ_ONLY" }) {
  if (!distributorId || !firmId) throw new Error("Distributor and firm are required.");
  if (!["READ_ONLY", "PREVIEW"].includes(mode)) throw new Error("Mode must be READ_ONLY or PREVIEW.");
  const scoped = (name) => {
    if (!Array.isArray(snapshot[name])) throw new Error(`Expected an array for ${name}.`);
    return snapshot[name].filter((row) =>
      (row.distributorId ?? row.DistributorId) === distributorId && (row.firmId ?? row.FirmId) === firmId);
  };
  const sales = scoped("T_Sal_Header");
  const loads = scoped("T_Load_Header");
  const settlements = scoped("T_SettleLoad");
  const invoicesById = new Map(sales.map((invoice) => [id(invoice._id), invoice]));
  const invoicesByReference = new Map();
  const issues = [];
  for (const invoice of sales) {
    const key = JSON.stringify([text(invoice.BillSeries), text(invoice.BillNo)]);
    const matches = invoicesByReference.get(key) ?? [];
    matches.push(invoice);
    invoicesByReference.set(key, matches);
  }

  const inspect = (row, parent, kind) => {
    const invoiceId = id(row.SalesBillId ?? row.salesBillId);
    const series = text(row.BillSeries ?? row.billSeries ?? row.Series);
    const number = text(row.BillNo ?? row.billNo);
    const date = text(row.BillDate ?? row.billDate);
    const party = text(row.PartyCode ?? row.partyCode);
    const matches = invoiceId
      ? [invoicesById.get(invoiceId)].filter(Boolean)
      : (invoicesByReference.get(JSON.stringify([series, number])) ?? []).filter(
        (invoice) => (!date || text(invoice.BillDate) === date) && (!party || text(invoice.PartyCode) === party),
      );
    const reference = { kind, sourceId: id(parent._id), invoiceId, series, number, date, party };
    if (matches.length !== 1) {
      issues.push({ ...reference, finding: matches.length ? "AMBIGUOUS_INVOICE" : "MISSING_INVOICE", candidates: matches.map((invoice) => id(invoice._id)) });
      return;
    }
    const [invoice] = matches;
    const active = invoice.isActive !== false && invoice.IsBillCancelled !== true && !/^cancelled$/i.test(text(invoice.BillStatus));
    if (kind === "settlement" && row.cancel === "Y" && active) {
      const amount = Number(invoice.NetAmount ?? invoice.BillAmount);
      const allocated = Number(invoice.receiptAllocated ?? 0);
      const recordedOutstanding = Number.isFinite(amount) && Number.isFinite(allocated) ? Math.max(0, amount - allocated) : null;
      issues.push({
        ...reference, invoiceId: id(invoice._id), finding: "SETTLEMENT_FLAG_ON_ACTIVE_INVOICE",
        recordedOutstanding,
        ...(mode === "PREVIEW" ? {
          expectedPartyOutstanding: recordedOutstanding,
          disposition: "REVIEW_SETTLEMENT_HISTORY",
        } : {}),
      });
    }
  };
  for (const load of loads) for (const row of load.Bills ?? []) inspect(row, load, "load");
  for (const settlement of settlements) for (const row of settlement.bills ?? []) inspect(row, settlement, "settlement");
  return { mode, distributorId, firmId, counts: { sales: sales.length, loads: loads.length, settlements: settlements.length }, issues };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [file, distributorId, firmId, mode] = process.argv.slice(2);
    if (!file || !distributorId || !firmId) throw new Error("Usage: node backend/loadIntegrityPreview.js snapshot.json DISTRIBUTOR_ID FIRM_ID [READ_ONLY|PREVIEW]");
    const snapshot = JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
    console.log(JSON.stringify(previewLoadIntegrity(snapshot, { distributorId, firmId, mode }), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
