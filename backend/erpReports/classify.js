// Which side of the books an account belongs to, for Trial Balance, Profit & Loss and Balance Sheet.
// Read-only: nothing is written to Chart of Accounts Setup, to a master or to a journal.
// Order: Chart of Accounts Setup, then the firm's own masters, then the accounts the software
// itself posts to, then the party on the firm's saved bills. When two of them disagree, the
// account is reported and not guessed.
import { cashBankGroup } from "../ledgerIdentity.js";
import { collection, text } from "./common.js";

const key = (value) => text(value).toLowerCase();
const groupKey = (value) => text(value).toUpperCase().replace(/\s*&\s*|\s+AND\s+/g, " & ").replace(/\s+/g, " ");

// The groups of the Account Master form, under the heads the Desktop software gives them.
// PROFIT&LOSS TRANSFER is left out on purpose: its head is not recorded anywhere.
const GROUPS = new Map(Object.entries({
  ASSET: ["ASSETS", "FIXED ASSETS", "CURRENT ASSETS", "BANK ACCOUNTS", "BANK ACCOUNT", "CASH IN HAND", "SUNDRY DEBTORS"],
  LIABILITY: ["LIABILITIES", "CURRENT LIABILITIES", "TAXES & DUTIES", "SUNDRY CREDITORS"],
  EQUITY: ["CAPITAL", "CAPITAL ACCOUNT", "CAPITAL ACCOUNTS"],
  INCOME: ["INCOMES", "INCOMES DIRECT", "INCOMES INDIRECT"],
  EXPENSE: ["EXPENSES", "EXPENSES DIRECT", "EXPENSES INDIRECT", "TRADING EXPENSES"],
}).flatMap(([type, names]) => names.map((name) => [name, type])));

// Codes written by the posting of bills, notes, receipts and openings; no master holds them.
// Returns follow the Desktop Trading account. A tax reversal lowers the tax account it belongs to.
const POSTED = new Map(Object.entries({
  SALES: "INCOME", PURCHASE_RETURN: "INCOME", PURCHASE: "EXPENSE", SALES_RETURN: "EXPENSE", CREDIT_NOTE_ALLOWED: "EXPENSE", DISCOUNT_ALLOWED: "EXPENSE",
  INPUT_GST: "ASSET", INPUT_GST_REVERSAL: "ASSET", OUTPUT_GST: "LIABILITY", OUTPUT_GST_REVERSAL: "LIABILITY",
  SUNDRY_DEBTORS: "ASSET", SUNDRY_CREDITORS: "LIABILITY", OPENING_BALANCE_EQUITY: "EQUITY", Cash: "ASSET",
}));

// The groups under which Trial Balance, Trading and Profit & Loss and Balance Sheet list the accounts,
// in the order of the Desktop reports. The code is the Desktop group code, where one is known.
export const GROUP_ORDER = [
  ["CASH IN HAND", "A1A3A1"], ["BANK ACCOUNTS", "A1A3A2"], ["SUNDRY DEBTORS", "A1A3A3"], ["CURRENT ASSETS", "A1A3"], ["INPUT GST", "L1L5L2"], ["FIXED ASSETS", "A1A1"], ["ASSETS", ""],
  ["CAPITAL ACCOUNT", "L1L1"], ["OPENING BALANCES", ""], ["SUNDRY CREDITORS", "L1L5L1"], ["TAXES & DUTIES", "L1L5L2"], ["CURRENT LIABILITIES", "L1L5"], ["LIABILITIES", ""],
  ["SALES ACCOUNTS", "I1I1I1"], ["PURCHASE RETURN", "I1I1"], ["INCOMES DIRECT", "I1I1"], ["INCOMES INDIRECT", "I1I2"], ["INCOMES", ""],
  ["PURCHASE ACCOUNTS", "E1E1E1E1"], ["SALES RETURN", "E1E1E1"], ["TRADING EXPENSES", "E1E1E1"], ["EXPENSES DIRECT", "E1E1"], ["EXPENSES INDIRECT", "E1E2"], ["EXPENSES", ""], ["NOT CLASSIFIED", ""],
];
const SAME_GROUP = { "BANK ACCOUNT": "BANK ACCOUNTS", CAPITAL: "CAPITAL ACCOUNT", "CAPITAL ACCOUNTS": "CAPITAL ACCOUNT" };
const POSTED_GROUP = new Map(Object.entries({
  SALES: "SALES ACCOUNTS", PURCHASE_RETURN: "PURCHASE RETURN", PURCHASE: "PURCHASE ACCOUNTS", SALES_RETURN: "SALES RETURN", CREDIT_NOTE_ALLOWED: "SALES RETURN", DISCOUNT_ALLOWED: "EXPENSES INDIRECT",
  INPUT_GST: "INPUT GST", INPUT_GST_REVERSAL: "INPUT GST", OUTPUT_GST: "TAXES & DUTIES", OUTPUT_GST_REVERSAL: "TAXES & DUTIES", SUNDRY_DEBTORS: "SUNDRY DEBTORS", SUNDRY_CREDITORS: "SUNDRY CREDITORS", OPENING_BALANCE_EQUITY: "OPENING BALANCES", Cash: "CASH IN HAND",
}));
const TYPE_GROUP = { ASSET: "ASSETS", LIABILITY: "LIABILITIES", EQUITY: "CAPITAL ACCOUNT", INCOME: "INCOMES", EXPENSE: "EXPENSES" };

// Round-offs are only ever posted to an Expenses Indirect account with one of these codes (or that name);
// the code still says what it was when the account has since left Account Master.
const ROUND_OFF = new Set(["ROUND_OFF", "ROUNDING", "ROUNDOFF"]);

export const TYPE_NAMES = { ASSET: "Assets", LIABILITY: "Liabilities", EQUITY: "Capital", INCOME: "Income", EXPENSE: "Expenses" };
const CUSTOMER_VOUCHERS = new Set(["SALES", "CREDIT_NOTE", "RECEIPT", "CHEQUE_BOUNCE"]);
const SUPPLIER_VOUCHERS = new Set(["PURCHASE", "DEBIT_NOTE", "PAYMENT"]);

/** codes: ledger codes as the report shows them. Returns code -> { type, group } or { reason }; `differs` is the type the masters give when the setup says otherwise. */
export async function classifyAccounts(scope, codes, books) {
  const byCode = new Map(); const byName = new Map();
  const put = (map, value, row) => { const at = key(value); if (!at) return; if (!map.has(at)) map.set(at, []); map.get(at).push(row); };
  const add = (rows, customer) => { for (const row of rows) { const entry = { id: text(row._id), code: text(row.accountCode), customer, group: text(row.accountGroup) }; put(byCode, entry.code, entry); put(byName, row.accountName, entry); put(byName, entry.id, entry); } };
  add(books.customers, true); add(books.others, false);
  // Customer Master is the list of debtors; every other account carries its group.
  const typeOf = (row) => (row.customer && !row.group ? "ASSET" : GROUPS.get(groupKey(row.group)) || "");
  const agreed = (types) => (new Set(types).size === 1 ? types[0] : "");

  const result = new Map(); const shared = new Map(); const unknown = [];
  for (const code of codes) {
    const chosen = books.mapping(code)?.accountType; const posted = POSTED.get(code) || (key(code) === "cash" ? "ASSET" : ""); let owners = byCode.get(key(code)) || []; let named = false;
    // Without a party code, older vouchers were posted under the party's name.
    if (!owners.length && !posted) { owners = byName.get(key(code)) || []; named = owners.length > 0; }
    const types = owners.map((row) => (named && books.mapping(row.code)?.accountType) || typeOf(row)); const all = posted ? [...types.filter(Boolean), posted] : types; const master = all.length && all.every(Boolean) ? agreed(all) : "";
    if (chosen) result.set(code, { type: chosen, ...(master && master !== chosen ? { differs: master } : {}) });
    else if (master) result.set(code, { type: master });
    else if (!all.length && ROUND_OFF.has(code)) result.set(code, { type: "EXPENSE" });
    else if (!all.length) unknown.push(code);
    else if (all.some((type) => !type)) result.set(code, { reason: "group", detail: owners.find((row) => !typeOf(row))?.group || "no group" });
    else {
      result.set(code, { reason: named ? "name" : "conflict" });
      const [customer] = owners.filter((row) => row.customer); const others = owners.filter((row) => !row.customer);
      if (!named && !posted && customer && others.length && others.every((row) => typeOf(row) === "LIABILITY" && !cashBankGroup.test(row.group))) shared.set(code, new Set(owners.filter((row) => row.customer).map((row) => row.id)));
    }
  }
  await Promise.all([settleShared(scope, shared, books, result), findOnBills(scope, unknown, result)]);
  // The group never decides the side of an account: one that the setup places elsewhere takes the general group of its type.
  for (const code of codes) {
    const entry = result.get(code); if (!entry?.type) { entry.group = "NOT CLASSIFIED"; continue; } const posted = POSTED_GROUP.get(code); const owners = byCode.get(key(code)) || byName.get(key(code)) || []; const chart = books.mapping(code);
    if (posted && !entry.differs && POSTED.get(code) === entry.type) { entry.group = posted; continue; }
    const owner = owners.find((row) => typeOf(row) === entry.type); const own = owner && groupKey(owner.group);
    entry.group = owner ? SAME_GROUP[own] || own || "SUNDRY DEBTORS" : chart?.cashBankType === "CASH" ? "CASH IN HAND" : chart?.cashBankType === "BANK" ? "BANK ACCOUNTS" : chart?.taxControlType === "GST_INPUT" ? "INPUT GST" : chart?.taxControlType === "GST_OUTPUT" ? "TAXES & DUTIES"
      : ROUND_OFF.has(code) ? "EXPENSES INDIRECT" : unknown.includes(code) ? (entry.type === "ASSET" ? "SUNDRY DEBTORS" : "SUNDRY CREDITORS") : TYPE_GROUP[entry.type];
  }
  return result;
}

const patterns = (codes, books) => [...new Set(codes.flatMap((code) => [code, ...books.identity.keysOf(code)]))];

/** One code in both masters: the vouchers show whose it is, if only one of the two was ever used. */
async function settleShared(scope, shared, books, result) {
  if (!shared.size) return;
  const used = new Map([...shared.keys()].map((code) => [code, new Set()])); const wanted = patterns([...shared.keys()], books);
  const rows = await collection("Acc_Journal").aggregate([{ $match: { ...scope, "lines.accountCode": { $in: wanted } } }, { $unwind: "$lines" }, { $match: { "lines.accountCode": { $in: wanted } } }, { $group: { _id: { code: "$lines.accountCode", source: "$sourceType" } } }]).toArray();
  const openings = await collection("T_OpeningTransaction").find({ ...scope, accountCode: { $in: wanted } }, { projection: { accountCode: 1, accountId: 1 } }).toArray();
  for (const { _id } of rows) if (_id.source !== "OPENING_BALANCE") used.get(books.canonical(_id.code))?.add(CUSTOMER_VOUCHERS.has(_id.source) ? "ASSET" : SUPPLIER_VOUCHERS.has(_id.source) ? "LIABILITY" : "");
  for (const row of openings) { const code = books.canonical(row.accountCode); used.get(code)?.add(shared.get(code).has(text(row.accountId)) ? "ASSET" : "LIABILITY"); }
  for (const [code, types] of used) if (types.size === 1 && !types.has("")) result.set(code, { type: [...types][0] });
}

/** An account that has left its master is still the customer or the supplier of the firm's own bills. */
async function findOnBills(scope, codes, result) {
  if (!codes.length) return;
  const party = async (name, codeField, nameField) => {
    const [byCode, byName] = await Promise.all([collection(name).distinct(codeField, { ...scope, [codeField]: { $in: codes } }), collection(name).distinct(nameField, { ...scope, [codeField]: { $in: ["", null] }, [nameField]: { $in: codes } })]);
    return [...byCode, ...byName].map((value) => text(value));
  };
  const [sold, returned, bought, sentBack] = await Promise.all([party("T_Sal_Header", "PartyCode", "PartyName"), party("T_CreditNote_Header", "PartyCode", "PartyName"), party("T_Pur_Header", "supplierCode", "supplierName"), party("T_DebitNote_Header", "SupplierCode", "SupplierName")]);
  const customers = new Set([...sold, ...returned]); const suppliers = new Set([...bought, ...sentBack]);
  for (const code of codes) {
    const customer = customers.has(code); const supplier = suppliers.has(code);
    result.set(code, customer !== supplier ? { type: customer ? "ASSET" : "LIABILITY" } : { reason: customer ? "conflict" : "missing" });
  }
}

const REASONS = [
  ["missing", "Not in Customer Master or Account Master"],
  ["group", "Account Group is empty or not known"],
  ["conflict", "The same code is used by different kinds of account"],
  ["name", "The same name is used by different kinds of account"],
];
/** What the user has to correct, with the accounts named. */
export const explainOpen = (rows) => REASONS.map(([reason, words]) => {
  const found = rows.filter((row) => row.reason === reason); if (!found.length) return "";
  const shown = found.slice(0, 15).map((row) => `${row.code}${row.name && row.name !== row.code ? ` ${row.name}` : ""}${row.detail ? ` (${row.detail})` : ""}`).join(", ");
  return `${words}: ${shown}${found.length > 15 ? ` and ${found.length - 15} more` : ""}.`;
}).filter(Boolean).join(" ");
