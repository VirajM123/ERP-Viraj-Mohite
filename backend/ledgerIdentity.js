import mongoose from "mongoose";

// A cash or bank ledger is identified by its Account Master code. Vouchers may
// still record the account name (cheques and reconciliation compare it), so the
// code is resolved here when a journal is posted, and older journals that hold
// a name are matched here when they are read. Stored journals are never changed.
const text = (value) => String(value ?? "").trim();
const key = (value) => text(value).toLowerCase();
export const exactKey = (value) => new RegExp(`^\\s*${text(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i");
export const cashBankGroup = /^\s*(?:bank\s+accounts?|cash\s+in\s+hand)\s*$/i;
export const cashGroup = /^\s*cash\s+in\s+hand\s*$/i;
const tenant = (auth) => ({ distributorId: auth.distributorId, firmId: auth.firmId });
const projection = { accountCode: 1, accountName: 1, accountGroup: 1, isActive: 1 };
export const GENERIC_CASH = "Cash";
const isGenericCash = (value) => key(value) === "cash";

const findAccounts = async (auth, filter, session) => (await Promise.all(["Mas_OtherAccount", "Mas_Account"].map((name) =>
  mongoose.connection.collection(name).find({ ...tenant(auth), ...filter }, { session, projection }).toArray()))).flat();
const isCashBank = (row) => cashBankGroup.test(text(row.accountGroup)) && Boolean(text(row.accountCode));
// The same account may be present in both masters.
const uniqueByCode = (rows) => [...new Map(rows.map((row) => [key(row.accountCode), row])).values()];
const preferActive = (rows) => {
  const active = rows.filter((row) => row.isActive !== false);
  return active.length ? active : rows;
};

/**
 * Account code to post for a cash/bank key recorded on a voucher.
 * byCode: the caller sends account codes, so an exact code always decides.
 * strict: refuse a name shared by several cash/bank accounts instead of keeping it.
 * A key that is not a cash or bank account is returned unchanged.
 */
export async function postingLedgerCode(auth, value, session, { byCode = false, strict = false } = {}) {
  const recorded = text(value);
  if (!recorded) return recorded;
  const pattern = exactKey(recorded);
  const rows = await findAccounts(auth, { $or: [
    { accountCode: pattern }, { accountName: pattern },
    // Some older receipts recorded the account's own id.
    ...(mongoose.isObjectIdOrHexString(recorded) ? [{ _id: new mongoose.Types.ObjectId(recorded) }] : []),
  ] }, session);
  const sameCode = rows.filter((row) => key(row.accountCode) === key(recorded));
  if (byCode && sameCode.some((row) => !isCashBank(row))) return recorded;
  const matches = uniqueByCode(preferActive(rows.filter(isCashBank)));
  if (matches.length === 1) return text(matches[0].accountCode);
  if (matches.length > 1) {
    const [exact] = sameCode.filter(isCashBank);
    if (byCode && exact) return text(exact.accountCode);
    if (strict) throw Object.assign(
      new Error(`More than one cash or bank account matches "${recorded}". Give each account its own name in Account Master, then save again.`),
      { statusCode: 409 },
    );
    return recorded;
  }
  if (!isGenericCash(recorded)) return recorded;
  const cash = uniqueByCode((await findAccounts(auth, { accountGroup: cashGroup, isActive: { $ne: false } }, session)).filter(isCashBank));
  return cash.length === 1 ? text(cash[0].accountCode) : GENERIC_CASH;
}

/**
 * Read-side view of the firm's cash and bank ledgers. A recorded name is joined
 * to its account only while exactly one master account carries that name.
 */
export async function loadLedgerIdentity(auth, chartAccounts = []) {
  const accounts = uniqueByCode(await findAccounts(auth, { accountGroup: cashBankGroup }).then((rows) => rows.filter(isCashBank)));
  const names = [...new Set(accounts.map((row) => key(row.accountName)).filter(Boolean))];
  const namesakes = names.length ? await findAccounts(auth, {
    $or: names.flatMap((name) => [{ accountName: exactKey(name) }, { accountCode: exactKey(name) }]),
  }) : [];
  const codes = new Map(accounts.map((row) => [key(row.accountCode), text(row.accountCode)]));
  const aliases = new Map(), ambiguous = new Map();
  for (const name of names) {
    const owners = [...new Set(namesakes
      .filter((row) => key(row.accountName) === name || key(row.accountCode) === name).map((row) => key(row.accountCode) || `id:${row._id}`))];
    if (owners.length > 1) ambiguous.set(name, owners.map((code) => codes.get(code) || code));
    else if (!codes.has(name) && codes.has(owners[0])) aliases.set(name, codes.get(owners[0]));
  }
  for (const row of accounts) if (!codes.has(key(row._id))) aliases.set(key(row._id), text(row.accountCode));
  if (!codes.has("cash") && !aliases.has("cash") && !ambiguous.has("cash")) {
    const cash = accounts.filter((row) => cashGroup.test(text(row.accountGroup)));
    if (cash.length === 1) aliases.set("cash", text(cash[0].accountCode));
    else {
      if (cash.length > 1) ambiguous.set("cash", cash.map((row) => text(row.accountCode)));
      // Without one cash account, "CASH" and "Cash" are still the same ledger.
      const mapped = chartAccounts.map((row) => text(row.accountCode)).filter(isGenericCash);
      codes.set("cash", mapped.includes(GENERIC_CASH) ? GENERIC_CASH : mapped[0] || GENERIC_CASH);
    }
  }
  const canonical = (code) => aliases.get(key(code)) || codes.get(key(code)) || text(code);
  const ledgerKeys = (code) => {
    const target = key(canonical(code));
    return [target, ...[...aliases].filter(([, owner]) => key(owner) === target).map(([alias]) => alias)];
  };
  return {
    ambiguous,
    canonical,
    // All keys of every joined ledger that a search text finds by any of its keys.
    keysMatching: (pattern) => [...new Set([...new Set(aliases.values())].map(ledgerKeys)
      .filter((keys) => keys.some((recorded) => pattern.test(recorded))).flat())],
    // Every recorded key that belongs to the same ledger, the code included.
    keysOf: ledgerKeys,
  };
}

/** Chart of Accounts mapping of a ledger, including one saved under its older name. */
export function chartMappingFor(identity, chartAccounts, code) {
  const exact = chartAccounts.find((row) => text(row.accountCode) === text(code));
  if (exact) return exact;
  for (const recorded of identity.keysOf(code)) {
    const found = chartAccounts.find((row) => key(row.accountCode) === recorded);
    if (found) return found;
  }
  return undefined;
}

/** Read-only list of journal keys an owner has to review; nothing is changed. */
export async function reviewLedgerKeys(auth, journalCollection) {
  const identity = await loadLedgerIdentity(auth);
  const known = new Set((await findAccounts(auth, {})).map((row) => key(row.accountCode)).filter(Boolean));
  const used = await journalCollection.distinct("lines.accountCode", tenant(auth));
  return used.map(text).filter(Boolean).sort().flatMap((recorded) => {
    const owners = identity.ambiguous.get(key(recorded));
    if (owners) return [{ recorded, result: "AMBIGUOUS", accounts: owners }];
    const canonical = identity.canonical(recorded);
    if (canonical !== recorded) return [{ recorded, result: "JOINED", accounts: [canonical] }];
    return known.has(key(recorded)) ? [] : [{ recorded, result: "NOT_IN_ACCOUNT_MASTER", accounts: [] }];
  });
}
