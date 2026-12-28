import mongoose from "mongoose";
import { lastIssuedNumber, lockDocumentCounter, nextDocumentNumber } from "./counters.js";

// General Setup > Automatic Voucher Number decides who gives the number: the
// system when it is on (the default), the person entering the voucher when off.
const failure = (message, statusCode) => Object.assign(new Error(message), { statusCode });
const tenant = (auth) => ({ distributorId: auth.distributorId, firmId: auth.firmId });

export async function isManualNumbering(auth, session = null) {
  const setup = await mongoose.connection.collection("Mas_GeneralSetup1").findOne(
    { ...tenant(auth), isActive: { $ne: false } }, { session: session || undefined, projection: { autoVoucherNo: 1 } },
  );
  return setup?.autoVoucherNo === false;
}

export function typedVoucherNumber(value, voucher) {
  const typed = String(value ?? "").trim();
  if (!typed) throw failure(`Enter the ${voucher} number. Automatic numbering is switched off in General Setup.`, 400);
  if (!/^[1-9]\d*$/.test(typed) || !Number.isSafeInteger(Number(typed))) {
    throw failure(`The ${voucher} number must be a whole number greater than zero, without leading zeros.`, 400);
  }
  return Number(typed);
}

export function firstFreeNumber(number, takenAscending) {
  let free = number;
  for (const taken of takenAscending) {
    if (taken > free) break;
    if (taken === free) free += 1;
  }
  return free;
}

/**
 * Number of a new voucher. A typed number is used exactly as typed or refused,
 * never replaced. Automatic numbers continue the counter and step over numbers
 * already in use; a high typed number does not move the counter.
 * takenFrom(n): numbers in use from n upwards, ascending, cancelled ones included.
 */
export async function assignVoucherNumber(auth, { voucher, value, counter, takenFrom, minimumValue = 0, session }) {
  const options = { ...tenant(auth), ...counter, session };
  if (await isManualNumbering(auth, session)) {
    const number = typedVoucherNumber(value, voucher);
    // Two people saving the same number wait for each other here.
    await lockDocumentCounter({ ...options, minimumValue });
    if ((await takenFrom(number))[0] === number) {
      throw failure(`The ${voucher} number ${number} is already used. Enter another number.`, 409);
    }
    return { number, manualNumber: true };
  }
  const number = await nextDocumentNumber({ ...options, minimumValue });
  const free = firstFreeNumber(number, await takenFrom(number));
  return { number: free === number ? number : await nextDocumentNumber({ ...options, minimumValue: free - 1 }) };
}

/** Numbering rules of a voucher whose numbers are unique in the firm (and series). */
export function firmVoucherNumbers(Model, field, auth, scope = {}, session = null) {
  const filter = { ...scope, ...tenant(auth) };
  return {
    takenFrom: async (number) => (await Model.find({ ...filter, [field]: { $gte: number } })
      .sort({ [field]: 1 }).select(field).session(session).lean()).map((row) => Number(row[field])),
    lastAutomatic: async () => Number((await Model.findOne({ ...filter, manualNumber: { $ne: true } })
      .sort({ [field]: -1 }).select(field).session(session).lean())?.[field] || 0),
  };
}

/** The number an automatic voucher would get now; nothing is reserved. */
export async function previewVoucherNumber(auth, { counter, takenFrom, minimumValue = 0 }) {
  const next = Math.max(minimumValue, await lastIssuedNumber({ ...tenant(auth), ...counter })) + 1;
  return firstFreeNumber(next, await takenFrom(next));
}
