// Bill Wise Profit. The Desktop report compares Qty x Rate with Qty x Purchase Rate of the bill, before
// discounts, and shows free goods beside it. Those columns are kept; the discount, the cost of the free
// goods and returns are then taken off, which gives the gross profit of the bill. GST is never part of it,
// and no salary, rent or other expense is spread over bills.
import { readBill, readCreditNote } from "../salesReportEngine.js";
import { ACTIVE, ACTIVE_BILL, LEAN, NAME, OPTIONAL, byText, collection, column, itemsOf, loadMasters, money, numbered, pick, qty, rupees, text, within, worth } from "./common.js";
import { loadStock } from "./stock.js";

const upper = (value) => text(value).toUpperCase();
/** The purchase rate of the stock record: the rule that also fills a missing rate when a bill is opened for editing. */
const rateFinder = (stocks) => {
  const byProduct = new Map(); for (const stock of stocks) { const key = `${stock.godownCode}\u0001${upper(stock.productCode)}`; if (!byProduct.has(key)) byProduct.set(key, []); byProduct.get(key).push(stock); }
  return (godown, line) => {
    const rows = byProduct.get(`${text(godown)}\u0001${upper(line.productCode)}`) || []; const batch = upper(line.batch) || "."; const sameBatch = (row) => upper(row.batch) === batch; const sameMrp = (row) => Math.abs(row.mrp - line.mrp) < 0.001;
    return (rows.find((row) => sameBatch(row) && sameMrp(row)) || (rows.length === 1 ? rows[0] : batch !== "." ? rows.find(sameBatch) : rows.find(sameMrp)))?.prate || 0;
  };
};
const UNITS = ["salesValue", "purchaseValue", "profitBefore", "freeSales", "freePurchase", "discount", "netSales", "cost", "profit"];
const share = (part, whole) => (whole ? Number(((part / whole) * 100).toFixed(2)) : null);

export async function billProfitReport({ scope, filters }) {
  const [masters, stocks] = await Promise.all([loadMasters(scope), loadStock(scope, {})]); const rateOf = rateFinder(stocks); const details = filters.reportLevel === "lines"; const rows = []; const count = { stock: 0, none: 0, damaged: 0, noLines: 0 };
  const chosen = (document) => [["partyCodes", "partyCode"], ["salesmanCodes", "salesmanCode"], ["areaCodes", "areaCode"]].every(([name, key]) => !filters[name].length || filters[name].includes(document[key])) && (!filters.companyCode || document.companyCode === filters.companyCode);
  const add = (raw, document) => {
    const company = masters.company(document.companyCode, document.companyName); document.companyCode = company.code; document.companyName = company.name; if (!chosen(document)) return;
    const { sign } = document; const credit = document.kind === "CREDIT_NOTE"; const hasLines = itemsOf(raw).length > 0;
    const about = { date: document.date, series: document.series, number: document.number, document: numbered(document.series, document.number), kind: credit ? "Credit Note" : "Bill", partyCode: document.partyCode, partyName: document.partyName, salesmanName: document.salesmanName, companyName: document.companyName };
    const lines = document.lines.map((line) => {
      const saved = line.purchaseRate; const found = saved || rateOf(raw.GDCode, line); const goods = line.baseQty + line.baseFree; const damaged = credit && /^dgr$/i.test(text(pick(itemsOf(raw)[document.lines.indexOf(line)], "TRN", "trn")));
      if (goods && hasLines) { if (!found) count.none += 1; else if (!saved) count.stock += 1; } if (damaged) count.damaged += 1;
      // Damaged goods that come back do not return to the saleable stock, so their cost stays with the sale.
      const rate = damaged ? 0 : found; const salesValue = line.money.gross; const purchaseValue = worth(line.baseQty, rate); const freePurchase = worth(line.baseFree, rate); const cost = purchaseValue + freePurchase;
      return { productCode: line.productCode, productName: masters.find(line.productCode, document.companyCode)?.productName || line.productName, batch: line.batch, qty: sign * line.baseQty, free: sign * line.baseFree, rate: line.baseRate, prate: rate, source: !goods ? "" : damaged ? "Damaged, not taken back into stock" : saved ? "Saved on the bill" : found ? "Stock record" : "Not known",
        units: { salesValue, purchaseValue, profitBefore: salesValue - purchaseValue, freeSales: worth(line.baseFree, line.baseRate), freePurchase, netSales: line.money.taxable, discount: salesValue - line.money.taxable, cost, profit: line.money.taxable - cost } };
    });
    if (!hasLines) count.noLines += document.bill.net ? 1 : 0;
    // What the bill adds or takes off as a whole (display, coupon, add/less), without GST and round off.
    const rest = document.bill.net - document.bill.roundOff - document.money.gst - lines.reduce((sum, line) => sum + line.units.netSales, 0);
    if (rest) lines.push({ productCode: "", productName: "(Whole bill: display, coupon, add/less)", batch: "", qty: 0, free: 0, source: "", units: { ...Object.fromEntries(UNITS.map((key) => [key, 0])), netSales: rest, discount: -rest, profit: rest } });
    const write = (units, more) => rows.push({ ...about, ...more, ...Object.fromEntries(UNITS.map((key) => [key, rupees(sign * units[key])])), margin: share(sign * units.profit, sign * units.netSales), markup: share(sign * units.profit, sign * units.cost) });
    if (details) { lines.forEach(({ units, ...line }) => write(units, line)); return; }
    const units = Object.fromEntries(UNITS.map((key) => [key, lines.reduce((sum, line) => sum + line.units[key], 0)])); const sources = [...new Set(lines.map((line) => line.source).filter(Boolean))];
    write(units, { source: sources.join("; "), qty: lines.reduce((sum, line) => sum + line.qty, 0), free: lines.reduce((sum, line) => sum + line.free, 0) });
  };
  const parties = filters.partyCodes.length ? { PartyCode: { $in: filters.partyCodes } } : {};
  for await (const bill of collection("T_Sal_Header").find({ ...scope, ...ACTIVE_BILL, ...parties, BillDate: within(filters) }, LEAN).batchSize(1000)) add(bill, readBill(bill));
  if (filters.withCreditNote === "yes") for await (const note of collection("T_CreditNote_Header").find({ ...scope, ...ACTIVE, ...parties, VDate: within(filters) }, LEAN).batchSize(1000)) add(note, readCreditNote(note));
  // A sort by date, series and number keeps the lines of a bill in the order in which they were entered.
  rows.sort(byText("date", "kind", "series", "number"));
  const sum = (key) => rows.reduce((all, row) => all + Math.round(row[key] * 100), 0); const net = sum("netSales"); const profit = sum("profit"); const shown = (units) => rupees(units).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const doubts = [...(count.none ? [`${count.none} product lines have no purchase rate on the bill or in the stock record: their cost is counted as zero, so their profit is too high`] : []), ...(count.stock ? [`${count.stock} lines have no purchase rate saved on the bill: the present rate of the stock record is used`] : []), ...(count.noLines ? [`${count.noLines} bills are saved without product lines, so their cost is not known`] : []), ...(count.damaged ? [`${count.damaged} credit note lines are damaged goods, whose cost is not taken back`] : [])];
  return {
    columns: [column("date", "Date", "date"), column("series", "TrnSeries"), column("number", "TrnNo", "right"), column("kind", "Trn"), column("partyCode", "Account Code"), column("partyName", "Account Name", "text", NAME), ...(details ? [column("productCode", "Product Code"), column("productName", "Product Name", "text", { wide: true }), column("batch", "Batch", "text", { startHidden: true }), column("rate", "S.Rate", "rate"), column("prate", "P.Rate", "rate")] : []),
      qty("qty", "Qty", { startHidden: !details }), qty("free", "Free Qty", { startHidden: !details }), money("salesValue", "Sales Rate Value"), money("purchaseValue", "Purchase Rate Value"), money("profitBefore", "Profit before Discount"), money("freeSales", "Free Sales Rate"), money("freePurchase", "Free Purchase Rate"),
      money("discount", "Discount"), money("netSales", "Net Sales (without GST)"), money("cost", "Cost with Free Goods"), money("profit", "Gross Profit"), column("margin", "Margin % on Sales", "percent"), column("markup", "Markup % on Cost", "percent", { startHidden: true }), column("source", "Cost From", "text", { medium: true }), column("salesmanName", "Salesman", "text", { medium: true, startHidden: true }), column("companyName", "Company", "text", { medium: true }), column("document", "Bill No.", "text", { ...OPTIONAL, startHidden: true })],
    rows, info: !doubts.length, notices: [`Gross profit ${shown(profit)} on net sales ${shown(net)}${net > 0 ? `: ${share(profit, net).toFixed(2)}% of sales` : ""}. This is before salary, rent and other expenses; Profit & Loss has the net profit.`, ...(doubts.length ? [`${doubts.join("; ")}.`] : [])],
  };
}
