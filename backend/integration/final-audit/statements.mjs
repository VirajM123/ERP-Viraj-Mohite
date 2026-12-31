// Profit & Loss, Balance Sheet and Trial Balance for a firm whose owner has classified nothing in
// Chart of Accounts Setup: the case in which both statements were refused. Every expected figure
// is added up here from the posted lines, with the account types written out by hand below.
//   node statements.mjs <state.json> [evidence.json]      needs the API; writes only firms D30 and D31
import { writeFileSync } from "node:fs";
import mongoose from "mongoose";
import { hashPassword } from "../../auth.js";
import { PASSWORD, connect } from "../sales-reports/seed.mjs";
import { twoSided } from "../erp-reports/helpers.mjs";
import { signInAs } from "./workload.mjs";

const [, , statePath, out] = process.argv; const db = await connect(statePath); const checks = []; const evidence = {};
const same = (what, expected, actual) => checks.push({ what, expected, actual, ok: JSON.stringify(expected) === JSON.stringify(actual) });
const holds = (what, ok, seen) => checks.push({ what, expected: true, actual: ok ? true : seen, ok: Boolean(ok) });
const P = (value) => Math.sign(value) * Math.round(Math.abs(Number(value || 0)) * 100 + 1e-6); const id = () => new mongoose.Types.ObjectId();
const A = { distributorId: "D30", firmId: "F30" }; const OTHER = { distributorId: "D30", firmId: "F31" }; const RIVAL = { distributorId: "D31", firmId: "F30" };
for (const { name } of await db.listCollections().toArray()) for (const scope of [A, OTHER, RIVAL]) await db.collection(name).deleteMany(scope);
const password = await hashPassword(PASSWORD);
for (const [userName, scope] of [["user-plain30", A], ["user-plain31", OTHER], ["user-plain32", RIVAL]]) await db.collection("Mas_Register").insertOne({ ...scope, userName, password, firmCode: scope.firmId, firmName: `Synthetic ${userName}`, role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0 });
const put = (name, rows, scope = A) => db.collection(name).insertMany(rows.map((row) => ({ _id: id(), ...scope, isActive: true, ...row })));

const receiptParty = id();
await put("Mas_Account", [
  { accountCode: "1526", accountName: "SHREE STORES" }, { accountCode: "01526", accountName: "SHREE STORES" }, // same name, and a leading zero: two customers
  { accountCode: "1446", accountName: "A 1 P S (KALYANI NAGAR)" }, { accountCode: "1082", accountName: "CLOSED SHOP", isActive: false },
  { _id: receiptParty, accountCode: "1161", accountName: "AAI MATA G S (KHARADI BYPASS)" }, { accountCode: "1450", accountName: "PAID TOO MUCH" }, { accountCode: "77", accountName: "CUSTOMER 77" }, { accountCode: "78", accountName: "CUSTOMER 78" },
]);
await put("Mas_OtherAccount", [
  ["AC001", "FACTORY ONE", "SUNDRY CREDITORS"], ["AC002", "Factory Two", " sundry  creditors "], ["77", "SUPPLIER 77", "SUNDRY CREDITORS"], ["78", "SUPPLIER 78", "SUNDRY CREDITORS"], ["CASH1", "Main Cash", "CASH IN HAND"], ["HDFC01", "HDFC BANK", "BANK ACCOUNTS"], ["RENT", "Shop Rent", "EXPENSES INDIRECT"], ["ROUND_OFF", "Round Off", "EXPENSES INDIRECT"],
  ["FREIGHT", "Freight", "EXPENSES DIRECT"], ["COMM", "Commission", "INCOMES DIRECT"], ["VAN", "Van", "FIXED ASSETS"], ["LOAN", "Bank Loan", "LIABILITIES"], ["TDS", "TDS Payable", "TAXES & DUTIES"], ["OWNER", "Owner", "CAPITAL ACCOUNT"], ["DEPOSIT", "Deposit", "CURRENT ASSETS"],
].map(([accountCode, accountName, accountGroup]) => ({ accountCode, accountName, accountGroup })));
// The same codes mean something else in another firm and for another distributor; that must never matter.
await put("Mas_OtherAccount", [{ accountCode: "1526", accountName: "x", accountGroup: "EXPENSES" }, { accountCode: "LOST", accountName: "x", accountGroup: "ASSETS" }], OTHER); await put("Mas_OtherAccount", [{ accountCode: "1526", accountName: "x", accountGroup: "INCOMES" }, { accountCode: "LOST", accountName: "x", accountGroup: "ASSETS" }], RIVAL);
await put("T_Sal_Header", [{ PartyCode: "DEL9", PartyName: "DELETED CUSTOMER", BillSeries: "OLD", BillNo: 1, BillDate: "2026-05-01" }]); await put("T_Pur_Header", [{ supplierCode: "DELS", supplierName: "DELETED SUPPLIER", vouSer: "OLD", vouNo: 1, invoiceDate: "2026-05-01" }]);

// The right answer, written by hand.
const TYPE = { 1526: "A", "01526": "A", "A 1 P S (KALYANI NAGAR)": "A", 1082: "A", [String(receiptParty)]: "A", 1450: "A", 77: "A", DEL9: "A", CASH1: "A", HDFC01: "A", VAN: "A", DEPOSIT: "A", INPUT_GST: "A", INPUT_GST_REVERSAL: "A",
  AC001: "L", AC002: "L", DELS: "L", LOAN: "L", TDS: "L", OUTPUT_GST: "L", OUTPUT_GST_REVERSAL: "L", OWNER: "E", OPENING_BALANCE_EQUITY: "E", SALES: "I", PURCHASE_RETURN: "I", COMM: "I", PURCHASE: "X", SALES_RETURN: "X", RENT: "X", FREIGHT: "X", ROUND_OFF: "X", DISCOUNT_ALLOWED: "X", CREDIT_NOTE_ALLOWED: "X" };
const posted = []; let number = 0;
const post = async (documentDate, sourceType, lines, more = {}) => { number += 1; const row = { _id: id(), sourceType, sourceId: String(id()), postingVersion: 1, documentNo: String(number), documentDate, status: "POSTED", reversalOf: null, createdBy: "t", createdAt: new Date(Date.parse("2026-04-01") + number * 1000), lines: lines.map(([accountCode, debit, credit]) => ({ accountCode, debit, credit, narration: "" })), ...more }; await put("Acc_Journal", [row]); posted.push(row); return row; };
await post("2026-03-20", "SALES", [["1526", 1050.75, 0], ["SALES", 0, 1000.75], ["OUTPUT_GST", 0, 50]]); // the year before
await post("2026-04-01", "OPENING_BALANCE", [["1526", 500.25, 0], ["OPENING_BALANCE_EQUITY", 0, 500.25]]);
await post("2026-04-01", "OPENING_BALANCE", [["01526", 99.99, 0], ["OPENING_BALANCE_EQUITY", 0, 99.99]], { status: "REVERSED" }); posted.pop(); // replaced opening: not counted
await post("2026-04-02", "JOURNAL_VOUCHER", [["HDFC01", 90000, 0], ["OWNER", 0, 50000], ["LOAN", 0, 40000]]);
await post("2026-05-01", "SALES", [["01526", 236, 0], ["SALES", 0, 200], ["OUTPUT_GST", 0, 36]]);
await post("2026-05-02", "SALES", [["A 1 P S (KALYANI NAGAR)", 1180.01, 0], ["SALES", 0, 1000.01], ["OUTPUT_GST", 0, 180]]);
await post("2026-05-03", "SALES", [["1082", 105, 0], ["SALES", 0, 100.4], ["OUTPUT_GST", 0, 5.02], ["ROUND_OFF", 0.42, 0]]);
await post("2026-05-04", "SALES", [["DEL9", 350, 0], ["SALES", 0, 350]]); await post("2026-05-04", "SALES", [["77", 70.7, 0], ["SALES", 0, 70.7]]);
await post("2026-05-05", "PURCHASE", [["PURCHASE", 5000.55, 0], ["INPUT_GST", 900.1, 0], ["AC001", 0, 5901], ["ROUND_OFF", 0.35, 0]]); await post("2026-05-05", "PURCHASE", [["PURCHASE", 60.6, 0], ["DELS", 0, 60.6]]);
await post("2026-05-06", "DEBIT_NOTE", [["AC001", 118, 0], ["PURCHASE_RETURN", 0, 100], ["INPUT_GST_REVERSAL", 0, 18]]);
await post("2026-05-07", "CREDIT_NOTE", [["SALES_RETURN", 20, 0], ["OUTPUT_GST_REVERSAL", 3.6, 0], ["01526", 0, 23.6]]); await post("2026-05-07", "SALES", [["1526", 90, 0], ["CREDIT_NOTE_ALLOWED", 10, 0], ["SALES", 0, 100]]);
await post("2026-05-08", "RECEIPT", [["CASH1", 700, 0], ["DISCOUNT_ALLOWED", 5.25, 0], ["1526", 0, 705.25]]); await post("2026-05-08", "RECEIPT", [["HDFC01", 45.5, 0], [String(receiptParty), 0, 45.5]]); await post("2026-05-08", "RECEIPT", [["CASH1", 1000, 0], ["1450", 0, 1000]]);
await post("2026-05-09", "PAYMENT", [["AC002", 2500, 0], ["HDFC01", 0, 2500]]); await post("2026-05-10", "PAYMENT", [["RENT", 3000.33, 0], ["CASH1", 0, 3000.33]]); await post("2026-05-10", "PAYMENT", [["FREIGHT", 150, 0], ["CASH1", 0, 150]]); await post("2026-05-11", "CONTRA", [["CASH1", 5000, 0], ["HDFC01", 0, 5000]]);
await post("2026-05-12", "JOURNAL_VOUCHER", [["VAN", 25000, 0], ["DEPOSIT", 1000, 0], ["TDS", 0, 25], ["COMM", 0, 75.05], ["HDFC01", 0, 25899.95]]);
const cancelled = await post("2026-05-13", "SALES", [["1526", 999, 0], ["SALES", 0, 999]], { status: "REVERSED" }); await post("2026-05-14", "SALES", [["1526", 0, 999], ["SALES", 999, 0]], { sourceId: cancelled.sourceId, postingVersion: 2, reversalOf: cancelled._id });
await post("2027-01-10", "SALES", [["1526", 11.11, 0], ["SALES", 0, 11.11]]); // later than the chosen day

const call = await signInAs("user-plain30", A); let turn = 0;
const ask = async (slug, filters, who = call) => { turn += 1; const { status, json } = await who("POST", `/reports/erp/${slug}/search`, { filters, pageSize: "all" }); return { status, message: json.message, notices: json.notices || [], totals: json.totals || {}, rows: (json.rows || []).map((values) => Object.fromEntries(json.keys.map((name, at) => [name, values[at]]))) }; };
const net = (from, to, types) => posted.filter((row) => row.documentDate >= from && row.documentDate <= to).flatMap((row) => row.lines).filter((line) => types.includes(TYPE[line.accountCode])).reduce((sum, line) => sum + P(line.debit) - P(line.credit), 0);

// The statements print two sides. Here every account becomes one row again; the results of the year are the rows without a code.
const plain = (page, slug) => { if (page.status !== 200) return page; const { accounts, heads, head, net: result } = twoSided(page.rows); const sheet = slug === "balance-sheet"; const printed = heads.filter((entry) => (sheet ? entry.name === "Total" : entry.name === "Final Net Total"));
  const section = (entry) => (!sheet ? (entry.side === "left" ? "Expenses" : "Income") : entry.side === "right" ? "Assets" : /^(CAPITAL ACCOUNT|OPENING BALANCES|PROFIT & LOSS)$/.test(entry.group) ? "Capital" : "Liabilities");
  const rows = accounts.map((entry) => ({ section: section(entry), code: entry.code, name: entry.name, left: entry.side === "left" ? entry.amount / 100 : 0, right: entry.side === "right" ? entry.amount / 100 : 0 })); if (!sheet && result) rows.push({ section: "Result", code: "", name: "Net", left: Math.max(result, 0) / 100, right: Math.max(-result, 0) / 100 });
  return { ...page, rows, stock: head("Opening Stock") || head("Closing Stock") || head("CLOSING STOCK"), totals: Object.fromEntries(["left", "right"].map((side) => [side, (printed.find((entry) => entry.side === side)?.amount || 0) / 100])) }; };
const askPlain = async (slug, filters, who) => plain(await ask(slug, slug === "balance-sheet" ? { ...filters, reportLevel: "accounts" } : filters, who), slug);
// ---- 1. nothing classified by hand
for (const [from, to] of [["2026-04-01", "2026-12-31"], ["2026-05-01", "2026-05-06"], ["2026-01-01", "2026-03-31"], ["2026-04-01", "2027-03-31"]]) {
  const page = await askPlain("profit-loss", { fromDate: from, toDate: to }); same(`P&L ${from} to ${to} is made`, 200, page.status); if (page.status !== 200) { evidence.refusal ??= page.message; continue; }
  const income = -net(from, to, "I"); const expense = net(from, to, "X"); const result = page.rows.find((row) => !row.code);
  same(`P&L ${from} to ${to} income`, income, page.rows.filter((row) => row.section === "Income").reduce((sum, row) => sum + P(row.right), 0)); same(`P&L ${from} to ${to} expenses`, expense, page.rows.filter((row) => row.section === "Expenses").reduce((sum, row) => sum + P(row.left), 0));
  same(`P&L ${from} to ${to} result`, income - expense, result ? P(result.left) - P(result.right) : 0); same(`P&L ${from} to ${to} both sides`, P(page.totals.left), P(page.totals.right)); same(`P&L ${from} to ${to}: a firm without stock records has no stock value`, 0, page.stock); holds(`P&L ${from} to ${to} has no party, cash or tax account`, page.rows.every((row) => !row.code || "IX".includes(TYPE[row.code])), page.rows.map((row) => row.code));
  (evidence.profitLoss ||= []).push({ from, to, expected: { income: income / 100, expense: expense / 100, profit: (income - expense) / 100 }, actual: result && { profit: result.left - result.right }, totals: page.totals });
}
for (const day of ["2026-03-31", "2026-04-01", "2026-05-08", "2026-12-31", "2027-03-31"]) {
  const page = await askPlain("balance-sheet", { asOnDate: day }); same(`Balance Sheet ${day} is made`, 200, page.status); if (page.status !== 200) { evidence.refusal ??= page.message; continue; }
  const assets = net("", day, "A"); const owed = -net("", day, "L"); const capital = -net("", day, "E"); const profit = -net("", day, "IX"); const of = (name) => page.rows.filter((row) => row.section === name);
  same(`Balance Sheet ${day} assets`, assets, of("Assets").reduce((sum, row) => sum + P(row.right), 0)); same(`Balance Sheet ${day} liabilities`, owed, of("Liabilities").reduce((sum, row) => sum + P(row.left), 0)); same(`Balance Sheet ${day} capital and profit`, capital + profit, of("Capital").reduce((sum, row) => sum + P(row.left), 0));
  same(`Balance Sheet ${day} assets = liabilities + capital`, P(page.totals.right), P(page.totals.left)); same(`Balance Sheet ${day} footer`, assets, P(page.totals.right));
  const trial = await ask("trial-balance", { asOnDate: day }); same(`Trial Balance ${day} debit = credit`, P(trial.totals.closingDr), P(trial.totals.closingCr)); same(`Trial Balance ${day} nothing left unclassified`, [], trial.rows.filter((row) => row.type === "Not classified").map((row) => row.code));
  const wide = await ask("general-ledger", { fromDate: "2026-01-01", toDate: day, accountCodes: [] }); same(`Trial Balance ${day} agrees with General Ledger, account by account`, {}, Object.fromEntries(trial.rows.map((row) => [row.code, P(row.closingDr) - P(row.closingCr) - wide.rows.filter((line) => line.code === row.code).reduce((sum, line) => sum + P(line.debit) - P(line.credit), 0)]).filter(([, gap]) => gap)));
  same(`Balance Sheet ${day} agrees with Trial Balance`, {}, Object.fromEntries(page.rows.filter((row) => row.code).map((row) => { const t = trial.rows.find((x) => x.code === row.code); return [row.code, (row.section === "Assets" ? P(row.right) : -P(row.left)) - (P(t?.closingDr) - P(t?.closingCr))]; }).filter(([, gap]) => gap)));
  (evidence.balanceSheet ||= []).push({ day, expected: { assets: assets / 100, liabilities: owed / 100, capital: capital / 100, profit: profit / 100 }, totals: page.totals });
}
{
  const day = "2026-12-31"; const page = await askPlain("balance-sheet", { asOnDate: day }); const at = (code) => page.rows.find((row) => row.code === code);
  same("customers with one name stay apart, leading zero kept", [P(1050.75 + 500.25 + 90 - 705.25), P(236 - 23.6)], [P(at("1526")?.right), P(at("01526")?.right)]); same("a customer in credit stays with the customers, as a minus", -100000, P(at("1450")?.right)); same("a supplier paid in advance stays with the suppliers, as a minus", -250000, P(at("AC002")?.left));
  same("a withdrawn customer is counted", 10500, P(at("1082")?.right)); same("a deleted customer and supplier are known from their bills", ["Assets", "Liabilities"], [at("DEL9")?.section, at("DELS")?.section]); same("a code in both masters used only for sales is the customer", "Assets", at("77")?.section);
}
{ // 1526 and 01526 have one name: the same order every time, and no row lost or repeated between pages
  const body = (page, pageSize) => ({ filters: { asOnDate: "2026-12-31" }, page, pageSize }); const codes = async (page, pageSize) => { const { json } = await call("POST", "/reports/erp/trial-balance/search", body(page, pageSize)); return json.rows.map((row) => row[json.keys.indexOf("code")]); };
  const whole = await codes(1, "all"); for (let run = 0; run < 5; run += 1) same(`Trial Balance order, run ${run + 1}`, whole, await codes(1, "all")); same("pages joined are the whole report", whole, [...await codes(1, 25), ...await codes(2, 25)]); same("both codes, exact text first", ["01526", "1526"], whole.filter((code) => /^0?1526$/.test(code)));
}
// ---- 2. the setup decides when it is filled in, and a difference is told
await db.collection("Acc_ChartOfAccounts").insertOne({ ...A, accountCode: "DEPOSIT", accountName: "Deposit", accountType: "EXPENSE", normalSide: "DEBIT", cashBankType: "NONE", taxControlType: "NONE" }); TYPE.DEPOSIT = "X";
{ const page = await askPlain("profit-loss", { fromDate: "2026-04-01", toDate: "2026-12-30" }); same("an account classified by hand follows the setup", 100000, P(page.rows.find((row) => row.code === "DEPOSIT")?.left)); holds("and the difference is told", page.notices.some((text) => /Deposit \(DEPOSIT\) as Expenses, not Assets/.test(text)), page.notices); const sheet = await askPlain("balance-sheet", { asOnDate: "2026-12-30" }); same("the sheet still balances", P(sheet.totals.left), P(sheet.totals.right)); }
await db.collection("Acc_ChartOfAccounts").deleteMany(A); TYPE.DEPOSIT = "A";
// ---- 3. what cannot be known is still refused, by name
const refused = async (what, code, words, setUp) => { const row = await post("2026-06-01", "JOURNAL_VOUCHER", [[code, 12.34, 0], ["CASH1", 0, 12.34]]); await setUp?.(); const page = await askPlain("balance-sheet", { asOnDate: `2026-11-${String(10 + (turn % 18)).padStart(2, "0")}` }); same(`${what}: refused`, 409, page.status); holds(`${what}: told why`, words.test(page.message || ""), page.message); (evidence.refusals ||= {})[what] = page.message; const trial = await ask("trial-balance", { asOnDate: `2026-10-${String(1 + (turn % 28)).padStart(2, "0")}` }); same(`${what}: Trial Balance shows it`, "Not classified", trial.rows.find((x) => x.code === code)?.type); await db.collection("Acc_Journal").deleteOne({ _id: row._id }); posted.pop(); };
await refused("unknown account", "LOST", /Not in Customer Master or Account Master: LOST/); await refused("group empty", "NOGRP", /Account Group is empty or not known: NOGRP No Group \(no group\)/, () => put("Mas_OtherAccount", [{ accountCode: "NOGRP", accountName: "No Group", accountGroup: "" }]));
await refused("group without a head", "PLT", /PLT .*PROFIT&LOSS TRANSFER/, () => put("Mas_OtherAccount", [{ accountCode: "PLT", accountName: "Transfer", accountGroup: "PROFIT&LOSS TRANSFER" }])); await refused("a journal on a code of two masters", "78", /same code is used by different kinds of account: 78/);
await refused("one name, a customer and a supplier", "TWIN NAME", /same name is used by different kinds of account: TWIN NAME/, async () => { await put("Mas_Account", [{ accountCode: "T1", accountName: "TWIN NAME" }]); await put("Mas_OtherAccount", [{ accountCode: "T2", accountName: "Twin Name", accountGroup: "SUNDRY CREDITORS" }]); });
{ const both = await post("2026-06-01", "JOURNAL_VOUCHER", [["LOST", 12.34, 0], ["CASH1", 0, 12.34]]); const back = await post("2026-06-02", "JOURNAL_VOUCHER", [["LOST", 0, 12.34], ["CASH1", 12.34, 0]]); same("an unknown account that comes to zero does not stop the sheet", 200, (await askPlain("balance-sheet", { asOnDate: "2026-07-01" })).status); await db.collection("Acc_Journal").deleteMany({ _id: { $in: [both._id, back._id] } }); posted.splice(-2); }
{ await db.collection("Mas_OtherAccount").deleteMany({ ...A, accountCode: "ROUND_OFF" }); const page = await askPlain("profit-loss", { fromDate: "2026-04-01", toDate: "2026-12-29" }); same("a round-off account that left Account Master is still an expense", [200, "Expenses"], [page.status, page.rows.find((row) => row.code === "ROUND_OFF")?.section]); }
// ---- 4. nothing was written, and no other firm is read
same("Chart of Accounts Setup is still empty", 0, await db.collection("Acc_ChartOfAccounts").countDocuments(A)); for (const [user, scope] of [["user-plain31", OTHER], ["user-plain32", RIVAL]]) { const page = await askPlain("balance-sheet", { asOnDate: "2026-12-31" }, await signInAs(user, scope)); same(`${user}: sees nothing of the first firm`, [200, 0], [page.status, page.rows.length]); }

const bad = checks.filter((row) => !row.ok); for (const row of bad.slice(0, 25)) console.log("FAILED", row.what, "\n   expected", JSON.stringify(row.expected), "\n   actual  ", JSON.stringify(row.actual)?.slice(0, 400));
console.log(`${checks.length} checks, ${bad.length} failed`); if (evidence.refusal) console.log("refusal:", evidence.refusal); if (out) writeFileSync(out, JSON.stringify({ checks: checks.length, failed: bad.length, evidence, results: checks }, null, 1)); process.exit(0);
