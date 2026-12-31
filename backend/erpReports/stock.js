// Inventory and Stock reports. Today's saved stock is the starting point; an earlier
// date is reached by taking away every document saved after it.
import { buildStockMovementReportRows, isDamageReturnMovement } from "../p0Features.js";
import { ACTIVE, ACTIVE_BILL, NAME, OPTIONAL, Tally, after, byText, collection, column, day, itemsOf, loadMasters, money, numberOf, numbered, qty, readItem, rupees, text, today, upTo, within, worth } from "./common.js";

const batchOf = (value) => text(value) || "."; const keyOf = (godown, product, batch, mrp) => [text(godown), text(product), batchOf(batch).toUpperCase(), Math.round(Number(mrp || 0) * 100)].join("\u0001");
const adjustmentQty = (row) => Number(row.TotalQty) || (Number(row.Qty) || 0) + (Number(row.FreeQty) || 0);
export const ADJUSTMENT = { IN: "Stock In", OUT: "Stock Out", DAMAGE_IN: "Self Damage", DAMAGE_OUT: "Damage Stock Out" };
// Effect on saleable and on damaged stock, as the stock screens post it: self damage moves
// goods from one to the other, and a damage stock out leaves only the damaged stock.
const EFFECT = { IN: [1, 0], OUT: [-1, 0], DAMAGE_IN: [-1, 1], DAMAGE_OUT: [0, -1] };

/** Every line that moved stock on the given dates, from the documents themselves. */
export async function readMoves(scope, dates, { godownCode = "", product = "", only = "" } = {}) {
  const moves = []; const wanted = (code) => !product || code === product;
  const projection = { BillDate: 1, BillSeries: 1, BillNo: 1, PartyCode: 1, PartyName: 1, GDCode: 1, invoiceDate: 1, vouSer: 1, vouNo: 1, supplierCode: 1, supplierName: 1, gdCode: 1, invoiceNumber: 1, VDate: 1, CreditNoteSeries: 1, CreditNoteNo: 1, DebitNoteSeries: 1, DebitNoteNo: 1, SupplierCode: 1, SupplierName: 1, createdAt: 1, items: 1 };
  const sources = [
    ["T_Pur_Header", { ...ACTIVE, invoiceDate: dates, ...(godownCode ? { gdCode: godownCode } : {}) }, "Purchase", 1, (d) => [d.invoiceDate, numbered(d.vouSer, d.vouNo), d.supplierCode, d.supplierName, d.gdCode]],
    ["T_Sal_Header", { ...ACTIVE_BILL, BillDate: dates, ...(godownCode ? { GDCode: godownCode } : {}) }, "Sale", -1, (d) => [d.BillDate, numbered(d.BillSeries, d.BillNo), d.PartyCode, d.PartyName, d.GDCode]],
    ["T_CreditNote_Header", { ...ACTIVE, VDate: dates, ...(godownCode ? { GDCode: godownCode } : {}) }, "Credit Note", 1, (d) => [d.VDate, numbered(d.CreditNoteSeries, d.CreditNoteNo), d.PartyCode, d.PartyName, d.GDCode]],
    ["T_DebitNote_Header", { ...ACTIVE, VDate: dates, ...(godownCode ? { GDCode: godownCode } : {}) }, "Debit Note", -1, (d) => [d.VDate, numbered(d.DebitNoteSeries, d.DebitNoteNo), d.SupplierCode, d.SupplierName, d.GDCode]],
  ];
  const read = async ([name, filter, kind, sign, about]) => {
    for await (const document of collection(name).find({ ...scope, ...filter }, { projection }).batchSize(1000)) {
      const [date, number, partyCode, partyName, godown] = about(document);
      for (const item of itemsOf(document)) {
        const line = readItem(item); const total = line.baseQty + line.baseFree; if (!line.productCode || !wanted(line.productCode) || !total) continue;
        const damaged = line.damaged && (kind === "Credit Note" || kind === "Debit Note"); const stockKey = kind === "Sale" ? item.salesStockKey : null;
        moves.push({ kind, date: day(date), document: number, partyCode: text(partyCode), partyName: text(partyName), godown: text(godown), productCode: line.productCode, productName: line.productName, batch: batchOf(stockKey?.batchNo ?? line.batch), mrp: Number(stockKey?.mrp ?? line.mrp) || 0, saleable: damaged ? 0 : sign * total, damaged: damaged ? sign * total : 0, paid: line.baseQty, free: line.baseFree, rate: kind === "Purchase" ? Number(line.basis?.basicRate) || numberOf(item, "purRate", "purchaseRate", "PRate") : kind === "Sale" ? numberOf(item, "purchaseRate", "PRate") || numberOf(line.batchRow, "PRate", "purchaseRate") : 0, at: document.createdAt, sourceId: String(document._id) });
      }
    }
  };
  const adjustments = async () => {
    for await (const row of collection("T_Stock_Adjustment").find({ ...scope, Status: "COMPLETED", VoucherDate: dates, ...(godownCode ? { GDCode: godownCode } : {}), ...(product ? { ProdCode: product } : {}) })) {
      const [saleable, damaged] = EFFECT[text(row.AdjustmentType).toUpperCase()] || [0, 0]; const total = adjustmentQty(row);
      moves.push({ kind: ADJUSTMENT[text(row.AdjustmentType).toUpperCase()] || text(row.AdjustmentType), date: day(row.VoucherDate), document: text(row.VoucherNo), partyCode: "", partyName: text(row.Narration), godown: text(row.GDCode), productCode: text(row.ProdCode), productName: text(row.ProductName), batch: batchOf(row.Batch), mrp: Number(row.MRP) || 0, saleable: saleable * total, damaged: damaged * total, paid: Number(row.Qty) || total, free: Number(row.FreeQty) || 0, rate: Number(row.PRate) || 0, at: row.createdAt, sourceId: String(row._id) });
    }
  };
  await Promise.all([...sources.filter(([name]) => !only || name === only).map(read), ...(only ? [] : [adjustments()])]);
  return moves;
}

// Imported stock can hold an expiry date in another form.
export const expiryDay = (value) => {
  const whole = text(value); let found = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(whole);
  if (found) return found[3] ? `${found[1]}-${found[2]}-${found[3]}` : new Date(Date.UTC(Number(found[1]), Number(found[2]), 0)).toISOString().slice(0, 10);
  found = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(whole);
  return found ? `${found[3]}-${found[2].padStart(2, "0")}-${found[1].padStart(2, "0")}` : whole;
};

export const loadStock = async (scope, filters, { damaged = false } = {}) => {
  const rows = await collection(damaged ? "Mas_DamStock" : "Mas_Stock").find({ ...scope, ...(damaged ? { isActive: { $ne: false } } : {}), ...(filters.godownCode ? { GDCode: filters.godownCode } : {}), ...(filters.productCodes?.length ? { ProdCode: { $in: filters.productCodes } } : {}) }).toArray();
  return rows.map((row) => ({ godownCode: text(row.GDCode), productCode: text(row.ProdCode), batch: batchOf(row.Batch), mrp: Number(row.MRP) || 0, prate: Number(row.PRate) || 0, srate: Number(row.SRate) || 0, quantity: Number(row.Qty) || 0, expiry: expiryDay(row.ExpDt), made: expiryDay(row.MfgDt), boxPack: Number(row.BoxPack) || 1, locked: /^y/i.test(text(row.IsLocked)) }));
};

/** The stock record that a document line belongs to: by godown, product, batch and MRP, or by batch alone when that is one record. */
export const stockFinder = (stocks) => {
  const byKey = new Map(); const byBatch = new Map();
  for (const stock of stocks) { const key = keyOf(stock.godownCode, stock.productCode, stock.batch, stock.mrp); if (!byKey.has(key)) byKey.set(key, stock); const loose = keyOf(stock.godownCode, stock.productCode, stock.batch, 0); byBatch.set(loose, byBatch.has(loose) ? null : stock); }
  return (move) => {
    const key = keyOf(move.godown, move.productCode, move.batch, move.mrp); const found = byKey.get(key) || byBatch.get(keyOf(move.godown, move.productCode, move.batch, 0)); if (found) return { stock: found, added: false };
    // A document can name a batch that has no stock record; its quantity still has to be taken back.
    const stock = { godownCode: move.godown, productCode: move.productCode, batch: move.batch, mrp: move.mrp, prate: 0, srate: 0, quantity: 0, expiry: "", made: "", boxPack: 1, note: "Not in the stock record" };
    byKey.set(key, stock); stocks.push(stock); return { stock, added: true };
  };
};

const C = {
  productCode: column("productCode", "Product Code"), productName: column("productName", "Product Name", "text", NAME), companyName: column("companyName", "Company", "text", { medium: true }), godownName: column("godownName", "Godown"), batch: column("batch", "Batch"), expiry: column("expiry", "Expiry", "date"),
  mrp: money("mrp", "MRP", { total: false }), prate: column("prate", "Purchase Rate", "rate"), srate: column("srate", "Sales Rate", "rate"), unit: column("unit", "Unit"), quantity: qty("quantity", "Stock Qty"), boxes: column("boxes", "Box/Pcs", "right"), value: money("value", "Stock Value"), weight: qty("weight", "Weight", OPTIONAL), note: column("note", "Note", "text", { ...OPTIONAL, medium: true }),
};
const boxText = (quantity, pack) => { const whole = Math.trunc(quantity / pack); return `${whole}/${Number((quantity - whole * pack).toFixed(3))}`; };

export async function stockReport({ slug, scope, filters }) {
  const masters = await loadMasters(scope); const now = today();
  if (slug === "product-ledger") return productLedger({ scope, filters, masters });
  if (slug === "stock-movement") return movementLedger({ scope, filters, masters });
  if (slug === "stock-adjustments") return adjustmentRegister({ scope, filters, masters });
  const damaged = slug === "damage-stock"; const stocks = await loadStock(scope, filters, { damaged }); const notices = [];
  const same = new Map(); stocks.forEach((stock) => { const key = `${keyOf(stock.godownCode, stock.productCode, stock.batch, stock.mrp)}`; same.set(key, (same.get(key) || 0) + 1); });
  const repeated = [...same.values()].filter((count) => count > 1).length;
  if (repeated) notices.push(`${repeated} stock ${repeated === 1 ? "record is" : "records are"} saved more than once for the same godown, product, batch and MRP. All of them are listed and counted.`);
  if (slug === "stock-as-on") { // Today as well: a document can carry a later date.
    const wanted = new Set(filters.productCodes); const stockOf = stockFinder(stocks); let unmatched = 0;
    for (const move of await readMoves(scope, after(filters.asOnDate), { godownCode: filters.godownCode })) {
      if (!move.saleable || (wanted.size && !wanted.has(move.productCode))) continue;
      const { stock, added } = stockOf(move); if (added) unmatched += 1;
      stock.quantity -= move.saleable;
    }
    if (unmatched) notices.push(`${unmatched} batch ${unmatched === 1 ? "line" : "lines"} moved after this date without a stock record. They are listed with the note "Not in the stock record" and have no purchase rate.`);
  }
  const rows = stocks.map((stock) => {
    const product = masters.find(stock.productCode) || {}; const quantity = Number(stock.quantity.toFixed(4));
    return { ...stock, quantity, productName: product.productName || stock.productCode, companyCode: product.companyCode || "", companyName: product.companyName || "Unassigned", godownName: masters.godown(stock.godownCode), unit: text(product.basicUnit, product.unit), boxes: boxText(quantity, stock.boxPack > 1 ? stock.boxPack : Number(product.boxPack) || 1), value: rupees(worth(quantity, stock.prate)), weight: quantity * (Number(product.weight) || 0), note: stock.note || (stock.locked ? "Locked batch" : ""), product };
  }).filter((row) => !filters.companyCode || row.companyCode === filters.companyCode);
  const shown = (row) => ({ inStock: row.quantity > 0, zero: row.quantity === 0, negative: row.quantity < 0 })[filters.show] ?? true;
  const sorted = (list, ...keys) => list.sort(byText(...keys)); const done = (columns, list, extra = {}) => ({ columns, rows: list.map(({ product, ...row }) => row), notices, ...extra });
  const BATCH = [C.productCode, C.productName, C.batch, C.expiry, C.mrp, C.godownName, C.unit, C.quantity, C.boxes, C.prate, C.srate, C.value, C.weight, C.companyName, C.note];
  const total = (list, keyFor, columns, about) => { const tally = new Tally(columns); for (const row of list) tally.add(tally.at(keyFor(row), () => about(row)), { quantity: row.quantity, value: row.value, weight: row.weight, batches: 1 }); return tally.rows(); };
  const PRODUCT = [C.productCode, C.productName, C.unit, column("batches", "Batches", "int", { total: false }), C.quantity, C.boxes, C.value, C.weight, C.companyName]; const productAbout = (row) => ({ productCode: row.productCode, productName: row.productName, unit: row.unit, companyName: row.companyName, companyCode: row.companyCode, godownCode: row.godownCode, godownName: row.godownName, pack: Number(row.product.boxPack) || 1 });
  const withBoxes = (list) => list.map(({ pack, ...row }) => ({ ...row, boxes: boxText(row.quantity, pack) }));

  if (slug === "reorder-stock") {
    const stockOf = new Map(); rows.forEach((row) => stockOf.set(row.productCode, (stockOf.get(row.productCode) || 0) + row.quantity)); const wanted = new Set(filters.productCodes);
    // Products are the starting point, so that one without any stock record is reported as well.
    const list = masters.products.filter((product) => product.productCode && product.isActive !== false && (!filters.companyCode || product.companyCode === filters.companyCode) && (!wanted.size || wanted.has(product.productCode))).map((product) => {
      const quantity = Number((stockOf.get(product.productCode) || 0).toFixed(4)); const reorder = numberOf(product, "Reorder_Level", "reorderLevel"); const minimum = numberOf(product, "Min_Stock_Holding", "minStockHolding"); const level = Math.max(reorder, minimum);
      return { productCode: product.productCode, productName: product.productName, companyName: product.companyName, unit: text(product.basicUnit), quantity, reorder, minimum, shortage: Math.max(0, level - quantity), state: level > 0 && quantity <= 0 ? "Out of stock" : minimum > 0 && quantity <= minimum ? "At or below minimum" : reorder > 0 && quantity <= reorder ? "At or below reorder level" : "Enough stock", level };
    }).filter((row) => row.level > 0 && (filters.reorderShow === "all" || row.quantity <= row.level));
    return { columns: [C.productCode, C.productName, C.unit, C.quantity, qty("reorder", "Reorder Level", { total: false }), qty("minimum", "Minimum Stock", { total: false }), qty("shortage", "Short By"), column("state", "Status"), C.companyName], rows: list.sort(byText("productName", "productCode")), notices };
  }
  if (slug === "near-expiry" || slug === "expired-stock") {
    const limit = new Date(Date.parse(`${now}T00:00:00Z`) + Number(filters.expiryDays || 0) * 86_400_000).toISOString().slice(0, 10); const isDay = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value);
    const list = rows.filter((row) => row.quantity > 0 && isDay(row.expiry) && (slug === "near-expiry" ? row.expiry >= now && row.expiry <= limit : row.expiry < now)).map((row) => ({ ...row, days: Math.abs(Math.round((Date.parse(row.expiry) - Date.parse(now)) / 86_400_000)) }));
    const unread = rows.filter((row) => row.quantity > 0 && row.expiry && !isDay(row.expiry)).length;
    if (unread) notices.push(`${unread} batches have an expiry that is not a complete date, so they cannot be checked here. See the Batch and Expiry Master List.`);
    return done([C.productCode, C.productName, C.batch, C.expiry, column("days", slug === "near-expiry" ? "Days Left" : "Days Expired", "int", { total: false }), C.mrp, C.godownName, C.unit, C.quantity, C.boxes, C.prate, C.value, C.companyName], sorted(list, "expiry", "productName", "batch"));
  }
  if (slug === "batch-expiry") return done([C.productCode, C.productName, C.batch, column("made", "Mfg Date", "date"), C.expiry, C.mrp, C.godownName, C.unit, C.quantity, C.companyName, C.note], sorted(rows, "productName", "productCode", "batch", "mrp", "godownName"));
  if (slug === "damage-stock") {
    // The latest document that touched each damaged batch.
    const last = new Map();
    for (const move of await readMoves(scope, { $gt: "" }, { godownCode: filters.godownCode })) { if (!move.damaged) continue; const key = keyOf(move.godown, move.productCode, move.batch, move.mrp); const before = last.get(key); if (!before || move.date >= before.date) last.set(key, move); }
    const list = rows.filter(shown).map((row) => { const move = last.get(keyOf(row.godownCode, row.productCode, row.batch, row.mrp)); return { ...row, date: move?.date || "", document: move?.document || "", kind: move?.kind || "" }; });
    return done([C.productCode, C.productName, C.batch, C.mrp, C.godownName, C.unit, { ...C.quantity, label: "Damaged Qty" }, C.boxes, C.prate, { ...C.value, label: "Damaged Value" }, C.weight, column("date", "Last Date", "date"), column("kind", "Last Trn"), column("document", "Last Voucher"), C.companyName], sorted(list, "productName", "productCode", "batch", "mrp", "godownName"));
  }
  if (slug === "godown-stock") return done([C.productCode, C.productName, ...PRODUCT.slice(2)], sorted(withBoxes(total(rows, (row) => `${row.godownCode}\u0001${row.productCode}`, PRODUCT, productAbout)).filter(shown), "godownName", "godownCode", "productName", "productCode").map((row) => ({ ...row, groupLabel: row.godownName })), { groupKey: "godownCode", groupName: "Godown" });
  if (slug === "stock-valuation" && filters.reportLevel === "company") { const columns = [column("companyCode", "Company Code"), { ...C.companyName, ...NAME, medium: false }, column("batches", "Batches", "int"), C.quantity, C.value]; return done(columns, sorted(total(rows, (row) => row.companyCode, columns, (row) => ({ companyCode: row.companyCode, companyName: row.companyName })), "companyName")); }
  if (filters.reportLevel === "product") return done(PRODUCT, sorted(withBoxes(total(rows, (row) => row.productCode, PRODUCT, productAbout)).filter(shown), "productName", "productCode"));
  return done(BATCH, sorted(rows.filter(shown), "productName", "productCode", "batch", "mrp", "godownName"));
}

async function productLedger({ scope, filters, masters }) {
  const code = filters.productCode; const product = masters.find(code); const options = { godownCode: filters.godownCode, product: code };
  const [stocks, moves] = await Promise.all([loadStock(scope, { godownCode: filters.godownCode, productCodes: [code] }), readMoves(scope, { $gte: filters.fromDate }, options)]);
  // Opening = today's stock without everything since From Date, so it includes stock that has no document of its own.
  const current = stocks.reduce((sum, stock) => sum + stock.quantity, 0); let balance = current - moves.reduce((sum, move) => sum + move.saleable, 0);
  const round = (value) => Number(value.toFixed(4)); const opening = round(balance); const limit = filters.toDate;
  const rows = [{ date: filters.fromDate, kind: "Opening", particulars: "Opening stock", balance: opening }];
  const list = moves.filter((move) => move.saleable && move.date <= limit).sort((a, b) => a.date.localeCompare(b.date) || new Date(a.at || 0) - new Date(b.at || 0) || byText("document")(a, b));
  for (const move of list) { balance += move.saleable; rows.push({ date: move.date, kind: move.kind, document: move.document, particulars: move.partyName, godownName: masters.godown(move.godown), batch: move.batch, mrp: move.mrp, inward: move.saleable > 0 ? move.saleable : 0, outward: move.saleable < 0 ? -move.saleable : 0, balance: round(balance) }); }
  return {
    columns: [column("date", "Date", "date"), column("kind", "Trn"), column("document", "Voucher No."), column("particulars", "Party / Narration", "text", { ...NAME }), C.godownName, C.batch, C.mrp, qty("inward", "Inward"), qty("outward", "Outward"), qty("balance", "Balance", { total: false })],
    rows, notices: [`${code} - ${product?.productName || code}: opening ${opening}, closing ${round(balance)} saleable units. Damaged stock is not part of this ledger.`], info: true,
  };
}

async function movementLedger({ scope, filters, masters }) {
  const wanted = new Set(filters.productCodes); const limit = upTo(filters.toDate); const godown = filters.godownCode;
  const [movements, adjustments] = await Promise.all([
    collection("Inv_StockMovement").find({ ...scope, movementDate: limit, ...(godown ? { godown } : {}), ...(wanted.size ? { productCode: { $in: [...wanted] } } : {}) }).toArray(),
    collection("T_Stock_Adjustment").find({ ...scope, Status: "COMPLETED", VoucherDate: limit, ...(godown ? { GDCode: godown } : {}), ...(wanted.size ? { ProdCode: { $in: [...wanted] } } : {}) }).toArray(),
  ]);
  // Older adjustments were saved before the movement ledger existed.
  const tracked = new Set(movements.filter((row) => text(row.sourceType).startsWith("STOCK_ADJUSTMENT")).map((row) => text(row.sourceId)));
  const older = adjustments.filter((row) => !tracked.has(String(row._id))).map((row) => { const type = text(row.AdjustmentType).toUpperCase(); const inward = type === "IN" || type === "DAMAGE_IN"; const total = adjustmentQty(row); return { _id: row._id, movementDate: row.VoucherDate, sourceType: "STOCK_ADJUSTMENT", sourceId: String(row._id), documentNo: row.VoucherNo, godown: row.GDCode, productCode: row.ProdCode, productName: row.ProductName, batch: row.Batch, mrp: row.MRP, quantityIn: inward ? total : 0, quantityOut: inward ? 0 : total, createdAt: row.createdAt }; });
  // Damage vouchers saved before 29 December 2026 are recorded as if they moved saleable stock, and are put
  // right here. Later ones carry the damage marker already. Self damage really takes goods out of the saleable
  // stock and into the damaged stock.
  const marked = new Set(movements.filter((row) => isDamageReturnMovement(row.sourceType)).map((row) => `${row.sourceType}|${row.sourceId}`));
  const damage = await collection("T_Stock_Adjustment").find({ ...scope, AdjustmentType: { $in: ["DAMAGE_IN", "DAMAGE_OUT"] } }, { projection: { AdjustmentType: 1, VoucherNo: 1 } }).toArray();
  const typeOf = new Map(damage.flatMap((row) => [[String(row._id), row.AdjustmentType], ...(text(row.VoucherNo) ? [[`no:${text(row.VoucherNo)}`, row.AdjustmentType]] : [])]));
  const both = [...movements, ...older].flatMap((row) => {
    if (isDamageReturnMovement(row.sourceType) || marked.has(`${row.sourceType}_DAMAGE_RETURN|${row.sourceId}`)) return [row];
    const type = text(row.sourceType).startsWith("STOCK_ADJUSTMENT") ? typeOf.get(text(row.sourceId)) || typeOf.get(`no:${text(row.documentNo)}`) : ""; if (!type) return [row];
    const damaged = { ...row, sourceType: `${row.sourceType}_DAMAGE_RETURN` };
    return type === "DAMAGE_IN" ? [{ ...row, quantityIn: row.quantityOut, quantityOut: row.quantityIn }, damaged] : [damaged];
  });
  const label = (value) => value.toLowerCase().replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
  const rows = buildStockMovementReportRows(both, { fromDate: filters.fromDate, toDate: filters.toDate, entryType: filters.entryType === "all" ? "" : filters.entryType }).map((row) => {
    const product = masters.find(row.ProductCode) || {};
    return { date: day(row.Date), kind: label(row.TrnSeries), document: /^[0-9a-f]{24}$/.test(row.TrnNo) ? "" : row.TrnNo, productCode: row.ProductCode, productName: product.productName || row.ProductName || row.ProductCode, companyCode: product.companyCode || "", companyName: product.companyName || "Unassigned", batch: row.Batch, mrp: row.MRP, godownName: masters.godown(row.Godown), stock: row.Movement.startsWith("Damaged") ? "Damaged" : "Saleable", inward: row.StockIn, outward: row.StockOut, balance: Number(row.BalanceQty.toFixed(4)) };
  }).filter((row) => !filters.companyCode || row.companyCode === filters.companyCode);
  return { columns: [column("date", "Date", "date"), column("kind", "Trn", "text", { medium: true }), column("document", "Voucher No."), C.productCode, { ...C.productName }, C.batch, C.mrp, C.godownName, column("stock", "Stock"), qty("inward", "Inward"), qty("outward", "Outward"), qty("balance", "Batch Balance", { total: false }), C.companyName], rows, notices: ["Batch Balance adds up only the recorded movements. Stock brought in without a movement record is not in it; Current Stock Report has the saved balance."], info: true };
}

async function adjustmentRegister({ scope, filters, masters }) {
  const wanted = new Set(filters.productCodes);
  const rows = (await collection("T_Stock_Adjustment").find({ ...scope, Status: "COMPLETED", VoucherDate: within(filters), ...(filters.godownCode ? { GDCode: filters.godownCode } : {}), ...(filters.adjustmentType === "all" ? {} : { AdjustmentType: filters.adjustmentType }) }).sort({ VoucherDate: 1, VoucherNo: 1, _id: 1 }).toArray()).map((row) => {
    const product = masters.find(text(row.ProdCode)) || {}; const type = text(row.AdjustmentType).toUpperCase(); const quantity = adjustmentQty(row); const [saleable, damaged] = EFFECT[type] || [0, 0]; const rate = Number(row.PRate) || 0;
    return { date: day(row.VoucherDate), document: text(row.VoucherNo), kind: ADJUSTMENT[type] || type, productCode: text(row.ProdCode), productName: product.productName || text(row.ProductName), companyCode: product.companyCode || text(row.CompanyCode), companyName: product.companyName || masters.company(row.CompanyCode).name, godownName: masters.godown(row.GDCode, row.GodownName), batch: batchOf(row.Batch), mrp: Number(row.MRP) || 0, prate: rate, quantity, saleable: saleable * quantity, damaged: damaged * quantity, value: rupees(worth(quantity, rate)), reason: row.SourceReconciliationId ? "Physical stock reconciliation" : text(row.Narration) };
  }).filter((row) => (!filters.companyCode || row.companyCode === filters.companyCode) && (!wanted.size || wanted.has(row.productCode)));
  return { columns: [column("date", "Date", "date"), column("document", "Voucher No."), column("kind", "Type"), C.productCode, C.productName, C.batch, C.mrp, C.godownName, qty("quantity", "Adjusted Qty", { total: false }), qty("saleable", "Saleable +/-"), qty("damaged", "Damaged +/-"), C.prate, money("value", "Value at Purchase Rate", { total: false }), column("reason", "Narration", "text", { medium: true }), C.companyName], rows };
}
