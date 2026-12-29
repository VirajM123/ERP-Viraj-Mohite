// Ledgers and statements. Everything comes from the posted journals and nothing is posted.
import { ChartAccount } from "../chartOfAccounts.js";
import { cashGroup, exactKey, loadLedgerIdentity } from "../ledgerIdentity.js";
import { receiptVoucherSeries } from "../receiptIdentity.js";
import { TYPE_NAMES, classifyAccounts, explainOpen } from "./classify.js";
import { NAME, byIds, byText, collection, column, day, money, numbered, paise, refuse, rupees, text, upTo, within } from "./common.js";

// A cancelled voucher keeps its first posting and gets a second one that takes it back.
// An edited opening balance has no second one, so only its present posting counts.
const EFFECTIVE = { $or: [{ status: "POSTED" }, { status: "REVERSED", sourceType: { $ne: "OPENING_BALANCE" } }] };
const WORDS = { SALES: "Sales", RECEIPT: "Receipt", PURCHASE: "Purchase", PAYMENT: "Payment", CREDIT_NOTE: "Credit Note", DEBIT_NOTE: "Debit Note", JOURNAL_VOUCHER: "Journal", CONTRA: "Contra", CHEQUE_BOUNCE: "Cheque Bounce", OPENING_BALANCE: "Opening Balance", PHYSICAL_STOCK_RECONCILIATION: "Physical Stock" };
const word = (type) => WORDS[type] || text(type).toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
const side = (units) => `${rupees(Math.abs(units)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${units ? (units > 0 ? " Dr" : " Cr") : ""}`;

/** Names, chart mapping and the one code under which a cash or bank ledger is known. */
export async function loadBooks(scope) {
  const fields = { projection: { accountCode: 1, accountName: 1, accountGroup: 1 } };
  const [chart, customers, others] = await Promise.all([ChartAccount.find(scope).lean(), collection("Mas_Account").find(scope, fields).toArray(), collection("Mas_OtherAccount").find(scope, fields).toArray()]);
  const identity = await loadLedgerIdentity(scope, chart); const names = new Map(); const groups = new Map(); const mapped = new Map();
  for (const row of [...others, ...customers, ...chart]) { const key = text(row.accountCode).toLowerCase(); if (key && text(row.accountName) && !names.has(key)) names.set(key, text(row.accountName)); if (key && text(row.accountGroup) && !groups.has(key)) groups.set(key, text(row.accountGroup)); }
  // The rule of chartMappingFor (exact code first, then any other name of the account) without reading the whole chart for every account.
  const exact = new Map(); const loose = new Map(); for (const row of chart) { const code = text(row.accountCode); if (!exact.has(code)) exact.set(code, row); if (!loose.has(code.toLowerCase())) loose.set(code.toLowerCase(), row); }
  const mapping = (code) => { if (!mapped.has(code)) mapped.set(code, exact.get(text(code)) || identity.keysOf(code).map((recorded) => loose.get(recorded)).find(Boolean)); return mapped.get(code); };
  // The chart decides; an account that is not classified yet follows its group in Account Master.
  const cashBank = (code) => { const chosen = mapping(code)?.cashBankType; if (chosen) return chosen; const group = groups.get(code.toLowerCase()) || ""; return cashGroup.test(group) ? "CASH" : /^\s*bank\s+accounts?\s*$/i.test(group) ? "BANK" : "NONE"; };
  return { chart, customers, others, identity, mapping, cashBank, canonical: identity.canonical, name: (code) => names.get(code.toLowerCase()) || text(mapping(code)?.accountName) || code };
}

/** Debit and credit of every account, in paise, added by the database. */
export async function sums(scope, match, books) {
  const cents = (field) => ({ $sum: { $round: [{ $multiply: [{ $ifNull: [field, 0] }, 100] }, 0] } }); const result = new Map();
  for (const row of await collection("Acc_Journal").aggregate([{ $match: { ...scope, $and: [EFFECTIVE, match] } }, { $project: { "lines.accountCode": 1, "lines.debit": 1, "lines.credit": 1 } }, { $unwind: "$lines" }, { $group: { _id: "$lines.accountCode", debit: cents("$lines.debit"), credit: cents("$lines.credit") } }], { allowDiskUse: true }).toArray()) {
    const code = books.canonical(row._id); const sum = result.get(code) || { debit: 0, credit: 0 }; sum.debit += row.debit; sum.credit += row.credit; result.set(code, sum);
  }
  return result;
}

const lineOf = (code) => ({ "lines.accountCode": { $in: code } });
async function ledgers({ scope, filters, books, wanted, single }) {
  const only = wanted ? lineOf([...new Set([...wanted].flatMap((code) => [code, ...books.identity.keysOf(code)]))].flatMap((key) => [key, exactKey(key)])) : {};
  const opening = await sums(scope, { ...only, $or: [{ documentDate: { $lt: filters.fromDate } }, { documentDate: filters.fromDate, sourceType: "OPENING_BALANCE" }] }, books); const lines = new Map();
  for await (const journal of collection("Acc_Journal").find({ ...scope, $and: [EFFECTIVE, only, { documentDate: within(filters) }, { $nor: [{ documentDate: filters.fromDate, sourceType: "OPENING_BALANCE" }] }] }, { projection: { documentDate: 1, documentNo: 1, sourceType: 1, sourceId: 1, reversalOf: 1, "lines.accountCode": 1, "lines.debit": 1, "lines.credit": 1, "lines.narration": 1 } }).sort({ documentDate: 1, createdAt: 1, _id: 1 }).allowDiskUse(true).batchSize(2000)) {
    const parts = (journal.lines || []).map((line) => ({ code: books.canonical(line.accountCode), debit: paise(line.debit), credit: paise(line.credit), narration: text(line.narration) }));
    for (const part of parts) {
      if (wanted && !wanted.has(part.code)) continue; if (!part.debit && !part.credit) continue;
      const others = [...new Set(parts.filter((other) => other.code !== part.code && (part.debit ? other.credit : other.debit)).map((other) => books.name(other.code)))];
      if (!lines.has(part.code)) lines.set(part.code, []);
      lines.get(part.code).push({ date: day(journal.documentDate), type: word(journal.sourceType), document: text(journal.documentNo), source: `${journal.sourceType}:${journal.sourceId}`, particulars: others.length > 4 ? `${others.slice(0, 4).join(", ")} and ${others.length - 4} more` : others.join(", "), narration: [journal.reversalOf ? "Reversal" : "", part.narration].filter(Boolean).join(": "), debit: part.debit, credit: part.credit });
    }
  }
  await withSeries(scope, [...lines.values()].flat());
  const codes = [...new Set([...lines.keys(), ...[...opening].filter(([, sum]) => sum.debit !== sum.credit).map(([code]) => code), ...(single ? wanted : [])])].filter((code) => !wanted || wanted.has(code)).map((code) => ({ code, name: books.name(code) })).sort(byText("name", "code"));
  return codes.map((account) => { const sum = opening.get(account.code); return { ...account, opening: sum ? sum.debit - sum.credit : 0, lines: lines.get(account.code) || [] }; });
}
/** A receipt or payment is posted by its number alone; its series is on the voucher. */
async function withSeries(scope, lines) {
  for (const [type, name, projection, series] of [["RECEIPT", "T_Receipt", { receiptSeries: 1, billSeries: 1 }, receiptVoucherSeries], ["PAYMENT", "T_Payment", { vSeries: 1 }, (row) => row.vSeries]]) {
    const own = lines.filter((line) => line.source.startsWith(`${type}:`)); if (!own.length) continue; const found = await byIds(name, scope, own.map((line) => line.source.slice(type.length + 1)), projection);
    for (const line of own) { const row = found.get(line.source.slice(type.length + 1)); if (row) line.document = numbered(series(row), line.document); }
  }
}

const LEDGER = (debit, credit) => [column("date", "Date", "date"), column("type", "Voucher Type"), column("document", "Voucher No."), column("particulars", "Particulars", "text", { wide: true }), money("debit", debit), money("credit", credit), money("balance", "Balance (Dr +, Cr -)", { total: false }), column("narration", "Narration", "text", { wide: true })];
const ledgerRows = (accounts, from) => accounts.flatMap(({ code, name, opening, lines }) => {
  let balance = opening; const about = { code, name, groupLabel: `${code} - ${name}` };
  // The opening line carries its own debit or credit, so debit less credit is the closing balance.
  return [{ ...about, date: from, type: "", document: "", particulars: "Opening Balance", narration: "", debit: rupees(Math.max(opening, 0)), credit: rupees(Math.max(-opening, 0)), balance: rupees(opening) },
    ...lines.map(({ source, ...line }) => { balance += line.debit - line.credit; return { ...about, ...line, debit: rupees(line.debit), credit: rupees(line.credit), balance: rupees(balance) }; })];
});
const closingOf = ({ opening, lines }) => lines.reduce((sum, line) => sum + line.debit - line.credit, opening);

export async function financialReport({ slug, scope, filters }) {
  if (slug === "journal-register") return journalRegister({ scope, filters });
  const books = await loadBooks(scope);
  if (["account-ledger", "party-ledger", "customer-statement", "supplier-statement"].includes(slug)) {
    const code = books.canonical(filters.accountCode); const known = [...books.customers, ...books.others, ...books.chart].some((row) => books.canonical(row.accountCode) === code) || (await sums(scope, lineOf([exactKey(code)]), books)).has(code);
    if (!known) throw refuse("The selected account is not available in this firm.");
    const [account] = await ledgers({ scope, filters, books, wanted: new Set([code]), single: true });
    return { columns: LEDGER("Debit", "Credit"), rows: ledgerRows([account], filters.fromDate), notices: [`${account.name} (${code}): opening ${side(account.opening)}, closing ${side(closingOf(account))}.`], info: true };
  }
  if (["general-ledger", "cash-book", "bank-book"].includes(slug)) {
    const type = { "cash-book": "CASH", "bank-book": "BANK" }[slug]; let wanted = filters.accountCodes.length ? new Set(filters.accountCodes.map(books.canonical)) : null;
    if (type) { const all = (await usedCodes(scope, books)).filter((code) => books.cashBank(code) === type); wanted = new Set(wanted ? all.filter((code) => wanted.has(code)) : all); }
    if (wanted && !wanted.size) return { columns: LEDGER("Debit", "Credit"), rows: [], notices: type ? [`No account is classified as ${type.toLowerCase()} in Chart of Accounts Setup or Account Master.`] : [] };
    const accounts = await ledgers({ scope, filters, books, wanted }); const opening = accounts.reduce((sum, account) => sum + account.opening, 0); const closing = accounts.reduce((sum, account) => sum + closingOf(account), 0);
    return { columns: [column("code", "Account Code", "text", { startHidden: true }), ...(type ? LEDGER("Receipts (Dr)", "Payments (Cr)") : LEDGER("Debit", "Credit"))], rows: ledgerRows(accounts, filters.fromDate), groupKey: "code", groupName: "Account", info: true, notices: type ? [`${type === "CASH" ? "Cash" : "Bank"} opening ${side(opening)}, closing ${side(closing)}. The totals include the opening balances.`] : ["The totals include the opening balances."] };
  }
  if (slug === "day-book") return dayBook({ scope, filters, books });
  return statement({ slug, scope, filters, books });
}

async function usedCodes(scope, books) { const used = await collection("Acc_Journal").distinct("lines.accountCode", scope); return [...new Set([...used, ...books.others.filter((row) => /cash|bank/i.test(text(row.accountGroup))).map((row) => row.accountCode)].map((code) => books.canonical(code)).filter(Boolean))]; }

async function dayBook({ scope, filters, books }) {
  const rows = [];
  for await (const journal of collection("Acc_Journal").find({ ...scope, $and: [EFFECTIVE, { documentDate: within(filters) }], ...(filters.voucherType && filters.voucherType !== "all" ? { sourceType: filters.voucherType } : {}) }, { projection: { documentDate: 1, documentNo: 1, sourceType: 1, sourceId: 1, reversalOf: 1, lines: 1 } }).sort({ documentDate: 1, createdAt: 1, _id: 1 }).allowDiskUse(true).batchSize(2000)) for (const line of journal.lines || []) {
    const code = books.canonical(line.accountCode); rows.push({ date: day(journal.documentDate), type: word(journal.sourceType), document: text(journal.documentNo), source: `${journal.sourceType}:${journal.sourceId}`, code, name: books.name(code), debit: rupees(paise(line.debit)), credit: rupees(paise(line.credit)), narration: [journal.reversalOf ? "Reversal" : "", text(line.narration)].filter(Boolean).join(": ") });
  }
  await withSeries(scope, rows);
  return { columns: [column("date", "Date", "date"), column("type", "Voucher Type"), column("document", "Voucher No."), column("code", "Account Code"), column("name", "Account Name", "text", { wide: true }), money("debit", "Debit"), money("credit", "Credit"), column("narration", "Narration", "text", { wide: true })], rows: rows.map(({ source, ...row }) => row) };
}

const TYPES = TYPE_NAMES;
const STOCK_NOTE = "Closing stock is not worked out by this report. Its value is included only where it has been posted to an account.";
async function statement({ slug, scope, filters, books }) {
  const period = slug === "profit-loss"; const totals = await sums(scope, { documentDate: period ? within(filters) : upTo(filters.asOnDate) }, books);
  const used = [...totals].filter(([, sum]) => sum.debit || sum.credit); const kinds = await classifyAccounts(scope, used.map(([code]) => code), books);
  const accounts = used.map(([code, sum]) => ({ code, name: books.name(code), type: "", ...kinds.get(code), ...sum, net: sum.debit - sum.credit })).sort(byText("name", "code"));
  const open = accounts.filter((row) => !row.type); const differs = accounts.filter((row) => row.differs);
  const differing = differs.length ? [`Chart of Accounts Setup is followed for ${differs.length} ${differs.length === 1 ? "account" : "accounts"} that the masters place elsewhere: ${differs.slice(0, 5).map((row) => `${row.name} (${row.code}) as ${TYPES[row.type]}, not ${TYPES[row.differs]}`).join("; ")}${differs.length > 5 ? ` and ${differs.length - 5} more` : ""}.`] : [];
  if (slug === "trial-balance") {
    const difference = accounts.reduce((sum, row) => sum + row.net, 0);
    return { columns: [column("code", "Account Code"), column("name", "Account Name", "text", NAME), column("type", "Classification"), money("debit", "Total Debit"), money("credit", "Total Credit"), money("closingDr", "Closing Debit"), money("closingCr", "Closing Credit")],
      rows: accounts.map((row) => ({ code: row.code, name: row.name, type: TYPES[row.type] || "Not classified", debit: rupees(row.debit), credit: rupees(row.credit), closingDr: rupees(Math.max(row.net, 0)), closingCr: rupees(Math.max(-row.net, 0)) })),
      notices: [...(difference ? [`Debit and credit differ by ${side(difference)}.`] : []), ...(open.length ? [`${open.length} ${open.length === 1 ? "account is" : "accounts are"} not classified. ${explainOpen(open)}`] : []), ...differing] };
  }
  // An account whose debit and credit cancel out changes neither side, so it does not stop the report.
  const blocking = open.filter((row) => row.net);
  if (blocking.length) throw refuse(`${blocking.length} ${blocking.length === 1 ? "account" : "accounts"} could not be placed in this report. ${explainOpen(blocking)} Correct the account in its master, or choose its type in Chart of Accounts Setup, then generate again.`, 409);
  const profit = -accounts.filter((row) => ["INCOME", "EXPENSE"].includes(row.type)).reduce((sum, row) => sum + row.net, 0);
  const left = period ? ["EXPENSE"] : ["LIABILITY", "EQUITY"]; const right = period ? ["INCOME"] : ["ASSET"];
  const rows = [...left, ...right].flatMap((type) => accounts.filter((row) => row.type === type && row.net).map((row) => { const onLeft = left.includes(type); const debitSide = ["EXPENSE", "ASSET"].includes(type) ? row.net : -row.net; return { section: TYPES[type], code: row.code, name: row.name, left: onLeft ? rupees(debitSide) : 0, right: onLeft ? 0 : rupees(debitSide) }; }));
  // Shown only, never posted: the result that makes the two sides equal.
  if (profit) rows.push(period ? { section: "Result", code: "", name: profit > 0 ? "Net Profit" : "Net Loss", left: rupees(Math.max(profit, 0)), right: rupees(Math.max(-profit, 0)) } : { section: "Capital", code: "", name: profit > 0 ? "Profit to date" : "Loss to date", left: rupees(profit), right: 0 });
  const gap = rows.reduce((sum, row) => sum + paise(row.left) - paise(row.right), 0);
  return { columns: [column("section", "Section"), column("code", "Account Code"), column("name", "Account Name", "text", NAME), money("left", period ? "Expenses" : "Liabilities and Capital"), money("right", period ? "Income" : "Assets")], rows, info: !gap,
    notices: [...(gap ? [`The two sides differ by ${rupees(Math.abs(gap)).toFixed(2)}.`] : []), period ? `${profit < 0 ? "Net loss" : "Net profit"} of the period: ${rupees(Math.abs(profit)).toLocaleString("en-IN", { minimumFractionDigits: 2 })}.` : "Profit or loss to date is worked out from the posted income and expenses; it is not a posted entry.", STOCK_NOTE, ...differing] };
}

async function journalRegister({ scope, filters }) {
  const vouchers = await collection("T_JournalVoucher").find({ ...scope, vDate: within(filters), isActive: { $ne: false }, status: { $ne: "REVERSED" } }).sort({ vDate: 1, vNo: 1 }).toArray(); const books = await loadBooks(scope);
  const about = (voucher) => ({ date: day(voucher.vDate), document: text(voucher.vNo), reference: text(voucher.reference) }); const head = [column("date", "Date", "date"), column("document", "Voucher No.", "text", { pin: true }), column("reference", "Reference")]; const narration = column("narration", "Narration", "text", { wide: true });
  if (filters.reportLevel === "lines") return { columns: [...head, column("code", "Account Code"), column("name", "Account Name", "text", { wide: true }), money("debit", "Debit"), money("credit", "Credit"), narration], rows: vouchers.flatMap((voucher) => (voucher.lines || []).map((line) => { const code = books.canonical(line.accountCode); return { ...about(voucher), code, name: books.name(code), debit: rupees(paise(line.debit)), credit: rupees(paise(line.credit)), narration: text(line.narration, voucher.narration) }; })) };
  const total = (voucher, key) => rupees((voucher.lines || []).reduce((sum, line) => sum + paise(line[key]), 0));
  return { columns: [...head, column("lines", "Lines", "int"), money("debit", "Debit"), money("credit", "Credit"), narration], rows: vouchers.map((voucher) => ({ ...about(voucher), lines: (voucher.lines || []).length, debit: total(voucher, "debit"), credit: total(voucher, "credit"), narration: text(voucher.narration) })) };
}
