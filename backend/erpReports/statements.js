// Trial Balance, Trading and Profit & Loss, and Balance Sheet, in the arrangement of the Desktop reports.
// Everything comes from the posted journals and the stock records; nothing is posted and nothing is
// made to agree. A difference between two sides is shown as a difference.
import { GROUP_ORDER, TYPE_NAMES, classifyAccounts, explainOpen } from "./classify.js";
import { NAME, byText, collection, column, money, paise, refuse, rupees, text, upTo, within } from "./common.js";
import { sums } from "./financial.js";
import { financialYearStart, stockOnTwoDays } from "./stockValue.js";

const shown = (units) => rupees(units).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shownDate = (date) => date.split("-").reverse().join("/");
const total = (rows, key = "net") => rows.reduce((sum, row) => sum + row[key], 0);
const many = (count, one, more = `${one}s`) => `${count} ${count === 1 ? one : more}`;
const place = new Map(GROUP_ORDER.map(([name], index) => [name, index])); const codeOf = new Map(GROUP_ORDER);
const placeOf = (group) => place.get(group) ?? GROUP_ORDER.length;

/** The accounts with a posting in the given lines, each with its type and group. */
async function accountsOf(scope, match, books) {
  const totals = await sums(scope, match, books); const used = [...totals].filter(([, sum]) => sum.debit || sum.credit); const kinds = await classifyAccounts(scope, used.map(([code]) => code), books);
  return used.map(([code, sum]) => ({ code, name: books.name(code), type: "", ...kinds.get(code), ...sum, net: sum.debit - sum.credit })).sort(byText("name", "code"));
}
const differing = (accounts) => {
  const rows = accounts.filter((row) => row.differs);
  return rows.length ? [`Chart of Accounts Setup is followed for ${many(rows.length, "account")} that the masters place elsewhere: ${rows.slice(0, 5).map((row) => `${row.name} (${row.code}) as ${TYPE_NAMES[row.type]}, not ${TYPE_NAMES[row.differs]}`).join("; ")}${rows.length > 5 ? ` and ${rows.length - 5} more` : ""}.`] : [];
};
const mustBePlaced = (accounts) => {
  // An account whose debit and credit cancel out changes neither side, so it does not stop the report.
  const open = accounts.filter((row) => !row.type && row.net); if (!open.length) return;
  throw refuse(`${many(open.length, "account")} could not be placed in this report. ${explainOpen(open)} Correct the account in its master, or choose its type in Chart of Accounts Setup, then generate again.`, 409);
};

export async function trialBalance({ scope, filters, books }) {
  const from = financialYearStart(filters.asOnDate); const opened = { $or: [{ documentDate: { $lt: from } }, { documentDate: from, sourceType: "OPENING_BALANCE" }] };
  const [accounts, opening] = await Promise.all([accountsOf(scope, { documentDate: upTo(filters.asOnDate) }, books), sums(scope, opened, books)]);
  const rows = accounts.map((row) => {
    const start = opening.get(row.code) || { debit: 0, credit: 0 }; const brought = start.debit - start.credit;
    return { code: row.code, name: row.name, groupCode: codeOf.get(row.group) || "", group: row.group, groupLabel: row.group, type: TYPE_NAMES[row.type] || "Not classified", openingDr: rupees(Math.max(brought, 0)), openingCr: rupees(Math.max(-brought, 0)),
      debit: rupees(row.debit - start.debit), credit: rupees(row.credit - start.credit), closingDr: rupees(Math.max(row.net, 0)), closingCr: rupees(Math.max(-row.net, 0)) };
  }).sort((a, b) => placeOf(a.group) - placeOf(b.group) || byText("group", "name", "code")(a, b));
  const difference = total(accounts); const open = accounts.filter((row) => !row.type);
  return { columns: [column("code", "Account Code"), column("name", "Account Name", "text", NAME), column("groupCode", "Group Code", "text", { startHidden: true }), column("group", "Group Name", "text", { medium: true }), money("openingDr", "Opening Debit"), money("openingCr", "Opening Credit"), money("debit", "Period Debit"), money("credit", "Period Credit"), money("closingDr", "Closing Debit"), money("closingCr", "Closing Credit"), column("type", "Classification")],
    rows, groupKey: "group", groupName: "Account group", info: !difference && !open.length, notices: [`Opening is the balance brought into ${shownDate(from)}; the period is ${shownDate(from)} to ${shownDate(filters.asOnDate)}.`,
      ...(difference ? [`Debit and credit differ by ${shown(Math.abs(difference))}${difference > 0 ? " Dr" : " Cr"}.`] : []), ...(open.length ? [`${many(open.length, "account is", "accounts are")} not classified. ${explainOpen(open)}`] : []), ...differing(accounts)] };
}

// ---------------------------------------------------------------- figures
const RETURNS = "SALES RETURN"; const DIRECT = ["EXPENSES DIRECT", "TRADING EXPENSES"];
const inventoryCodes = (books) => new Set(books.chart.filter((row) => row.postingRole === "INVENTORY").map((row) => books.canonical(row.accountCode)));

/** Every figure of the Trading Account and of Profit & Loss for one period, in paise. */
async function tradingFigures({ scope, fromDate, toDate, books }) {
  const inventory = inventoryCodes(books); const inside = { documentDate: within({ fromDate, toDate }) };
  const [posted, stock, stockPostings, services] = await Promise.all([
    accountsOf(scope, inside, books), stockOnTwoDays(scope, fromDate, toDate),
    inventory.size ? sums(scope, { ...inside, sourceType: { $ne: "OPENING_BALANCE" } }, books) : new Map(),
    collection("T_SalesService").find({ ...scope, isActive: { $ne: false }, voucherDate: within({ fromDate, toDate }) }, { projection: { totalAmount: 1 } }).toArray(),
  ]);
  mustBePlaced(posted); const results = posted.filter((row) => ["INCOME", "EXPENSE"].includes(row.type) && row.net); const of = (...groups) => results.filter((row) => groups.includes(row.group));
  const known = ["SALES ACCOUNTS", "PURCHASE RETURN", "INCOMES DIRECT", "PURCHASE ACCOUNTS", RETURNS, ...DIRECT]; const rest = results.filter((row) => !known.includes(row.group));
  const lists = { sales: of("SALES ACCOUNTS"), purchaseReturns: of("PURCHASE RETURN"), directIncome: of("INCOMES DIRECT"), purchases: of("PURCHASE ACCOUNTS"), salesReturns: of(RETURNS), directExpenses: of(...DIRECT), expenses: rest.filter((row) => row.type === "EXPENSE"), incomes: rest.filter((row) => row.type === "INCOME") };
  const f = { sales: -total(lists.sales), purchaseReturns: -total(lists.purchaseReturns), directIncome: -total(lists.directIncome), purchases: total(lists.purchases), salesReturns: total(lists.salesReturns), directExpenses: total(lists.directExpenses), expenses: total(lists.expenses), incomes: -total(lists.incomes), opening: stock.opening.value, closing: stock.closing.value };
  // A stock count posts its gain or loss against the inventory account. The goods themselves are already in
  // the closing stock, so that posting is taken out here once; otherwise the gain would count twice.
  f.stockPosted = [...stockPostings].filter(([code]) => inventory.has(code)).reduce((sum, [, row]) => sum + row.debit - row.credit, 0);
  f.netSales = f.sales - f.salesReturns; f.netPurchases = f.purchases - f.purchaseReturns; f.costOfGoods = f.opening + f.netPurchases + f.directExpenses + f.stockPosted - f.closing;
  f.grossProfit = f.netSales + f.directIncome - f.costOfGoods; f.netProfit = f.grossProfit + f.incomes - f.expenses;
  return { f, lists, posted, results, stock, services, inventory };
}

const stockNotices = ({ stock, services, posted, inventory }, days) => {
  const list = [`Stock is valued at Quantity x Purchase Rate (without GST) from the stock records${days.map((name) => `; ${name} on ${shownDate(stock[name].date)}: ${shown(stock[name].value)}`).join("")}.${days.some((name) => stock[name].damaged) ? ` Damaged stock is not included: ${days.map((name) => `${name} ${shown(stock[name].damaged)}`).join(", ")} at purchase rate.` : ""}`];
  const limits = days.flatMap((name) => { const at = stock[name]; return [...(at.negative ? [`${many(at.negative, "batch has", "batches have")} negative ${name} stock, which lowers it by ${shown(-at.negativeValue)}`] : []), ...(at.noRate ? [`${many(at.noRate, "batch", "batches")} of the ${name} stock ${at.noRate === 1 ? "has" : "have"} no purchase rate and count as zero`] : []), ...(at.unsure ? [`for ${many(at.unsure, "batch", "batches")} of the ${name} stock no older purchase rate is saved, so the present one is used`] : [])]; });
  if (limits.length) list.push(`Check the stock records: ${limits.join("; ")}.`);
  if (services.length) list.push(`${many(services.length, "Sales Service voucher")} of ${shown(services.reduce((sum, row) => sum + paise(row.totalAmount), 0))} (without GST) ${services.length === 1 ? "is" : "are"} not posted to the accounts, so this income is not in the profit.`);
  const twice = posted.filter((row) => row.net && row.type === "ASSET" && !inventory.has(row.code) && /\b(closing|opening) stock\b|\bstock[- ]in[- ](hand|trade)\b|\binventory\b/i.test(row.name));
  if (twice.length) list.push(`${twice.map((row) => `${row.name} (${row.code})`).join(", ")} looks like a stock account. Map it as Inventory in Chart of Accounts Setup, or its balance and the stock value are both counted.`);
  return list;
};

// ---------------------------------------------------------------- two sides
/** One heading with its total, and the accounts under it. */
const block = (name, amount, accounts = [], sign = 1) => [{ name, total: amount, head: true }, ...accounts.map((row) => ({ code: row.code, name: row.name, amount: sign * row.net }))];
const line = (name, amount) => ({ name, total: amount, head: true });
const cell = (side, entry) => ({ [`${side}Code`]: entry?.code || "", [`${side}Name`]: entry?.name || "", [`${side}Amount`]: entry?.amount === undefined ? null : rupees(entry.amount), [`${side}Total`]: entry?.total === undefined ? null : rupees(entry.total) });
const pair = (section, left, right, kind = "") => ({ section, kind, bold: [left?.head && "left", right?.head && "right"].filter(Boolean).join(" "), ...cell("left", left), ...cell("right", right) });
const beside = (section, left, right) => Array.from({ length: Math.max(left.length, right.length) }, (_, index) => pair(section, left[index], right[index]));
const title = (section, left, right = "") => pair(section, { name: left, head: true }, right ? { name: right, head: true } : undefined, "title");
const layout = (left, right) => ["left", "right"].flatMap((side) => [column(`${side}Code`, "Code", "text", { side }), column(`${side}Name`, side === "left" ? left : right, "text", { wide: true, side }), money(`${side}Amount`, "Amount", { total: false, side }), money(`${side}Total`, "Total", { total: false, side })]);

export async function profitAndLoss({ scope, filters, books }) {
  const found = await tradingFigures({ scope, ...filters, books }); const { f, lists } = found; const T = "Trading"; const P = "Profit & Loss"; const gain = f.grossProfit >= 0; const profit = f.netProfit >= 0;
  const leftTotal = f.opening + f.purchases + f.salesReturns + f.directExpenses + f.stockPosted; const rightTotal = f.sales + f.purchaseReturns + f.directIncome + f.closing;
  const byGroup = (accounts, sign) => [...new Set(accounts.map((row) => row.group))].sort((a, b) => placeOf(a) - placeOf(b) || byText("name")({ name: a }, { name: b })).flatMap((group) => { const own = accounts.filter((row) => row.group === group); return block(group, sign * total(own), own, sign); });
  const costs = f.expenses + Math.max(-f.grossProfit, 0); const income = f.incomes + Math.max(f.grossProfit, 0);
  const rows = [
    title(T, "TRADING ACCOUNT"),
    ...beside(T, block("Opening Stock", f.opening), block("Sales Account", f.sales, lists.sales, -1)),
    ...beside(T, block("Purchase Account", f.purchases, lists.purchases), block("Purchase Return", f.purchaseReturns, lists.purchaseReturns, -1)),
    ...beside(T, block("Sales Return", f.salesReturns, lists.salesReturns), block("Income Direct", f.directIncome, lists.directIncome, -1)),
    ...beside(T, block("Expenses Direct", f.directExpenses, lists.directExpenses), block("Closing Stock", f.closing)),
    ...(f.stockPosted ? [pair(T, line("Stock count differences posted", f.stockPosted))] : []),
    pair(T, line("Total", leftTotal), line("Total", rightTotal), "subtotal"),
    pair(T, gain ? line("To Gross Profit", f.grossProfit) : undefined, gain ? undefined : line("To Gross Loss", -f.grossProfit)),
    pair(T, line("Net Amount", Math.max(leftTotal, rightTotal)), line("Net Amount", Math.max(leftTotal, rightTotal)), "total"),
    title(P, "PROFIT & LOSS ACCOUNT"),
    pair(P, gain ? undefined : line("To Gross Loss", -f.grossProfit), gain ? line("By Gross Profit", f.grossProfit) : undefined),
    ...beside(P, byGroup(lists.expenses, 1), byGroup(lists.incomes, -1)),
    pair(P, line("Total", costs), line("Total", income), "subtotal"),
    pair(P, profit ? line("To Net Profit", f.netProfit) : undefined, profit ? undefined : line("To Net Loss", -f.netProfit)),
    pair(P, line("Final Net Total", Math.max(costs, income)), line("Final Net Total", Math.max(costs, income)), "total"),
    title("Workings", "WORKINGS"),
    pair("Workings", line("Net Purchases", f.netPurchases), line("Net Sales", f.netSales)),
    pair("Workings", line("Cost of Goods Sold", f.costOfGoods), line(gain ? "Gross Profit" : "Gross Loss", Math.abs(f.grossProfit))),
  ];
  const share = (amount) => (f.netSales > 0 ? ` (${((amount / f.netSales) * 100).toFixed(2)}% of net sales)` : "");
  return { columns: layout("Expenses", "Income"), rows, statement: true, info: true, notices: [`${gain ? "Gross profit" : "Gross loss"} ${shown(Math.abs(f.grossProfit))}${share(Math.abs(f.grossProfit))}; ${profit ? "net profit" : "net loss"} ${shown(Math.abs(f.netProfit))}${share(Math.abs(f.netProfit))}.`, ...stockNotices(found, ["opening", "closing"]), ...differing(found.results)] };
}

export async function balanceSheet({ scope, filters, books }) {
  const from = financialYearStart(filters.asOnDate); const [accounts, year] = await Promise.all([accountsOf(scope, { documentDate: upTo(filters.asOnDate) }, books), tradingFigures({ scope, fromDate: from, toDate: filters.asOnDate, books })]);
  mustBePlaced(accounts); const { f, inventory, stock } = year; const isResult = (row) => ["INCOME", "EXPENSE"].includes(row.type);
  // The counted stock takes the place of the inventory account, so the goods are an asset once.
  const inventoryNet = total(accounts.filter((row) => inventory.has(row.code))); const list = accounts.filter((row) => row.net && !inventory.has(row.code));
  const earlier = -total(accounts.filter(isResult)) + total(year.posted.filter(isResult)); const stockBefore = f.opening - (inventoryNet - f.stockPosted); const start = shownDate(from);
  const side = (types, sign) => {
    const own = list.filter((row) => types.includes(row.type)); const groups = [...new Set(own.map((row) => row.group))].sort((a, b) => placeOf(a) - placeOf(b) || byText("name")({ name: a }, { name: b }));
    return groups.flatMap((group) => { const rows = own.filter((row) => row.group === group); return block(group, sign * total(rows), group === "SUNDRY DEBTORS" && filters.reportLevel !== "accounts" ? [] : rows, sign); });
  };
  const result = [["Posted profit or loss before " + start, earlier], [`Stock in hand on ${start}, not posted in the accounts`, stockBefore], [`${f.netProfit < 0 ? "Net Loss" : "Net Profit"} ${start} to ${shownDate(filters.asOnDate)}`, f.netProfit]].filter(([, amount]) => amount);
  const left = [...side(["EQUITY"], -1), ...side(["LIABILITY"], -1), ...(result.length ? [line("PROFIT & LOSS", total(result, 1)), ...result.map(([name, amount]) => ({ name, amount }))] : [])];
  const right = [...side(["ASSET"], 1), ...(f.closing ? [line("CLOSING STOCK", f.closing)] : [])];
  const owed = -total(list.filter((row) => ["EQUITY", "LIABILITY"].includes(row.type))) + total(result, 1); const owned = total(list.filter((row) => row.type === "ASSET")) + f.closing; const difference = owned - owed;
  if (!left.length && !right.length) return { columns: layout("Liabilities and Capital", "Assets"), rows: [], statement: true, info: true, notices: [] };
  const rows = [...beside("Balance Sheet", left, right), pair("Balance Sheet", line("Total", owed), line("Total", owned), "total"), ...(difference ? [pair("Balance Sheet", difference > 0 ? line("Difference", difference) : undefined, difference < 0 ? line("Difference", -difference) : undefined, "subtotal")] : [])];
  return { columns: layout("Liabilities and Capital", "Assets"), rows, statement: true, info: !difference, notices: [difference ? `The two sides differ by ${shown(Math.abs(difference))}. The posted entries themselves do not balance; see Trial Balance.` : `Both sides agree at ${shown(owned)}.`,
    ...(stockBefore ? [`The accounts hold no entry for the stock in hand on ${start} (${shown(stockBefore)}). It is shown as its own line, so that it is not taken for profit of this year.`] : []), ...stockNotices({ stock, services: year.services, posted: accounts, inventory }, ["closing"]), ...differing(accounts)] };
}
