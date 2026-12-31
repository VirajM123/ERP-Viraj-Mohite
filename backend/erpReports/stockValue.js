// The value of the goods in hand on two days, for Trading and Profit & Loss and for the Balance Sheet.
// The quantities are those of the As On Date Stock Report: the saved stock without every document of a
// later date. Each is valued at Quantity x Purchase Rate.
import { worth } from "./common.js";
import { loadStock, readMoves, stockFinder } from "./stock.js";

const RATE_BY = new Set(["Purchase", "Stock In"]);
const order = (a, b) => a.date.localeCompare(b.date) || new Date(a.at || 0) - new Date(b.at || 0);
const previousDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Opening is the stock before fromDate; closing is the stock at the end of toDate. Values are in paise. */
export async function stockOnTwoDays(scope, fromDate, toDate) {
  const [stocks, damagedStocks, moves] = await Promise.all([loadStock(scope, {}), loadStock(scope, {}, { damaged: true }), readMoves(scope, { $gte: fromDate })]);
  const stockOf = stockFinder(stocks); const damagedOf = stockFinder(damagedStocks); const before = previousDay(fromDate); const history = new Map();
  const back = (list, stock, date, quantity) => { const at = list.get(stock) || { closing: 0, opening: 0, moves: [] }; list.set(stock, at); if (date > toDate) at.closing += quantity; at.opening += quantity; return at; };
  const damagedHistory = new Map();
  for (const move of moves) {
    if (move.saleable) back(history, stockOf(move).stock, move.date, move.saleable).moves.push(move);
    if (move.damaged) back(damagedHistory, damagedOf(move).stock, move.date, move.damaged);
  }
  // A purchase or a stock-in replaces the purchase rate of the batch. For a day before such a change the
  // earlier rate is used: of the last purchase until then, or the one saved on the first sale after it.
  const rateOn = (stock, date) => {
    const at = history.get(stock); if (!at) return { rate: stock.prate, known: true }; at.setters ||= at.moves.filter((move) => RATE_BY.has(move.kind) && move.rate > 0).sort(order);
    const later = at.setters.find((move) => move.date > date); if (!later) return { rate: stock.prate || at.setters.at(-1)?.rate || 0, known: true };
    const last = at.setters.filter((move) => move.date <= date).at(-1) || at.earlier; if (last) return { rate: last.rate, known: true };
    const sold = at.moves.filter((move) => move.kind === "Sale" && move.rate > 0 && move.date > date && order(move, later) < 0).sort(order)[0]; if (sold) return { rate: sold.rate, known: true };
    return { rate: stock.prate || later.rate, known: false };
  };
  const quantityOn = (stock, name) => Number((stock.quantity - (history.get(stock)?.[name] || 0)).toFixed(4));
  // Purchases from before the period are read only when a later one has changed a rate that is still needed.
  const unsure = stocks.filter((stock) => history.has(stock) && ((quantityOn(stock, "opening") && !rateOn(stock, before).known) || (quantityOn(stock, "closing") && !rateOn(stock, toDate).known)));
  if (unsure.length) for (const move of await readMoves(scope, { $lt: fromDate }, { only: "T_Pur_Header" })) {
    if (!move.rate) continue; const at = history.get(stockOf(move).stock); if (at && (!at.earlier || order(at.earlier, move) <= 0)) at.earlier = move;
  }
  const valueOn = (name, date) => {
    const sum = { value: 0, quantity: 0, negative: 0, negativeValue: 0, noRate: 0, unsure: 0, damaged: 0 };
    for (const stock of stocks) {
      const quantity = quantityOn(stock, name); if (!quantity) continue; const { rate, known } = rateOn(stock, date); const value = worth(quantity, rate);
      sum.value += value; sum.quantity += quantity; if (quantity < 0) { sum.negative += 1; sum.negativeValue += value; } if (!rate) sum.noRate += 1; if (!known) sum.unsure += 1;
    }
    for (const stock of damagedStocks) sum.damaged += worth(Number((stock.quantity - (damagedHistory.get(stock)?.[name] || 0)).toFixed(4)), stock.prate);
    return sum;
  };
  return { opening: { date: before, ...valueOn("opening", before) }, closing: { date: toDate, ...valueOn("closing", toDate) } };
}
export const financialYearStart = (date) => { const [year, month] = date.split("-").map(Number); return `${month < 4 ? year - 1 : year}-04-01`; };
