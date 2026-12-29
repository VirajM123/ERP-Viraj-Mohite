// What a credit note took off its sales bill, and so what the bill gets back when the
// note is cancelled or edited.
//
// Credit amount: never more than the bill still shows as deducted. A note imported from
// the Desktop software was never deducted here, so it has nothing to give back.
//
// Gross, taxable value and GST: never more than the bill's header is short of its own
// lines, because saving the bill again already puts the full values back. The note record
// has no header fields for taxable value and GST, so they are added up from its lines.
const GROSS = ["GrossAmount", "grossAmt", "grossAmount"];
const FIELDS = [
  ["TaxableValue", ["TaxableValue", "taxableValue"], ["TaxableValue", "taxable"]],
  ["CGSTAmount", ["CGSTAmount", "cgstAmount"], ["CGST", "cgst"]],
  ["SGSTAmount", ["SGSTAmount", "sgstAmount"], ["SGST", "sgst"]],
  ["IGSTAmount", ["IGSTAmount", "igstAmount"], ["IGST", "igst"]],
];
const paise = (value) => { const amount = Number(value); return Number.isFinite(amount) ? Math.round(amount * 100) : 0; };
const first = (source, names) => names.map((name) => source?.[name]).find((value) => value !== undefined && value !== null && value !== "");
const lineTotal = (lines, names) => (Array.isArray(lines) ? lines : []).reduce((sum, line) => sum + paise(first(line, names)), 0);
const lowest = (...values) => Math.max(0, Math.min(...values)) / 100;

// otherNotesAmount: what the bill's other active notes are known to have deducted from it.
export const creditNoteAmountsToRestore = (note = {}, bill = {}, otherNotesAmount = 0) => {
  const CreditAmount = lowest(paise(note?.NetAmount ?? note?.amount), paise(bill?.CreditNoteAmount) - paise(otherNotesAmount));
  if (!CreditAmount) return { CreditAmount: 0, GrossAmount: 0, ...Object.fromEntries(FIELDS.map(([field]) => [field, 0])) };

  const tax = Object.fromEntries(FIELDS.map(([field, header, line]) => {
    const saved = first(note, header);
    const taken = saved === undefined ? lineTotal(note?.items, line) : paise(saved);
    return [field, lowest(taken, lineTotal(bill?.items, line) - paise(bill?.[field]))];
  }));
  // Old bills may have no gross on their lines; the note's own gross is all there is to go by.
  const billGross = lineTotal(bill?.items, GROSS);
  const noteGross = paise(note?.GrossAmount);
  return { CreditAmount, GrossAmount: billGross ? lowest(noteGross, billGross - paise(bill?.GrossAmount)) : lowest(noteGross), ...tax };
};
