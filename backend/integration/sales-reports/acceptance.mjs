// Compares every Sales Report with figures worked out separately: MongoDB adds the
// saved documents with exact decimals, and nothing here uses the report engine.
//   node acceptance.mjs <state.json> [evidence.json]
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import mongoose from "mongoose";
import { SALES_REPORTS, defaultSalesFilters } from "../../../shared/salesReportDefinitions.js";
import { TENANTS, connect, login } from "./seed.mjs";

const db = await connect(process.argv[2]);
const calls = Object.fromEntries(await Promise.all(["main", "sister", "other", "clerk"].map(async (user) => [user, await login(user)])));
const evidence = { checks: 0, failures: [], comparisons: [] };
const check = (name, run) => { evidence.checks += 1; try { run(); } catch (error) { evidence.failures.push(`${name}: ${error.message.slice(0, 500)}`); } };
const same = (name, actual, expected) => check(name, () => assert.deepEqual(actual, expected));

const dec = (value) => ({ $toDecimal: { $ifNull: [value, 0] } });
const total = (field) => ({ $reduce: { input: { $ifNull: ["$items", []] }, initialValue: dec(0), in: { $add: ["$$value", dec(`$$this.${field}`)] } } });
const LINE = { gross: ["grossAmt", "GrossAmount"], tpr: ["tprAmt", "TPRAmount"], scheme: ["schemeAmt", "SchemeAmount"], star: ["starAmt", "StarDiscountAmount"], cd: ["cdAmt", "CashDiscountAmount"], taxable: ["taxable", "TaxableValue"], cgst: ["cgst", "CGSTAmount"], sgst: ["sgst", "SGSTAmount"], igst: ["igst", "IGSTAmount"] };
const noLines = { $eq: [{ $size: { $ifNull: ["$items", []] } }, 0] };
const FACT_KEYS = [...Object.keys(LINE), "roundOff", "net"];

/** One exact fact per document: { sign, dimensions, amounts }. */
async function facts(kind, from, to) {
  const sale = kind === "sale"; const dateField = sale ? "$BillDate" : "$VDate";
  return db.collection(sale ? "T_Sal_Header" : "T_CreditNote_Header").aggregate([
    { $match: { ...TENANTS.main, isActive: true, ...(sale ? { BillStatus: { $ne: "CANCELLED" } } : { Status: { $ne: "Cancelled" } }) } },
    { $set: { day: { $substrBytes: [dateField, 0, 10] } } }, { $match: { day: { $gte: from, $lte: to } } },
    ...(sale ? [] : [{ $lookup: { from: "T_Sal_Header", localField: "salesInvoiceId", foreignField: "_id", as: "bill" } }, { $set: { bill: { $first: "$bill" } } }]),
    { $project: {
      day: 1, party: "$PartyCode", company: "$CompanyCode", area: sale ? "$AreaCode" : "$bill.AreaCode", salesman: "$SalesmanCode", series: sale ? "$BillSeries" : "$CreditNoteSeries", type: sale ? "$BillType" : "Credit Note", entry: sale ? "$SalesEntryType" : "$bill.SalesEntryType",
      ...Object.fromEntries(Object.entries(LINE).map(([key, [line, header]]) => [key, sale ? { $cond: [noLines, dec(`$${header}`), total(line)] } : total(line)])),
      roundOff: dec(sale ? "$RoundingAmount" : "$Rounding"), net: dec(sale ? "$OriginalNetAmount" : "$NetAmount"),
      items: { $map: { input: { $ifNull: ["$items", []] }, as: "l", in: { product: { $ifNull: ["$$l.productCode", { $ifNull: ["$$l.ProductCode", { $first: { $split: ["$$l.product", " - "] } }] }] }, pieces: { $multiply: [dec({ $ifNull: ["$$l.qty", "$$l.Qty"] }), { $cond: [{ $eq: ["$$l.units", "BOX"] }, dec("$$l.boxPack"), dec(1)] }] }, free: dec({ $ifNull: ["$$l.free", "$$l.Free"] }), gross: dec("$$l.grossAmt"), taxable: dec("$$l.taxable"), amount: dec("$$l.amount") } } },
      qty: { $toDecimal: { $ifNull: ["$TotalQty", 0] } },
    } },
  ]).toArray();
}
// Decimal128 arithmetic by hand: strings become whole ten-thousandths.
const units = (value) => { const [whole, part = ""] = String(value ?? 0).replace("-", "").split("."); assert.ok(part.length <= 4 || /^0*$/.test(part.slice(4)), `unexpected precision ${value}`); const n = BigInt(whole + part.padEnd(4, "0").slice(0, 4)); return String(value).startsWith("-") ? -n : n; };
const show = (n) => Number(n) / 10000;
const sumBy = (rows, keyOf, keys) => { const out = {}; for (const { row, sign } of rows) { const target = (out[keyOf(row)] ||= Object.fromEntries(keys.map((key) => [key, 0n]))); for (const key of keys) target[key] += BigInt(sign) * units(row[key]); } return Object.fromEntries(Object.entries(out).sort().map(([key, row]) => [key, Object.fromEntries(keys.map((name) => [name, show(row[name])]))])); };

const FROM = "2026-04-01"; const TO = "2026-12-25";
const run = async (slug, filters = {}, body = {}, user = "main") => {
  const report = SALES_REPORTS.find((entry) => entry.slug === slug);
  const { status, json } = await calls[user]("POST", `/reports/sales/${slug}/search`, { filters: { ...defaultSalesFilters(report, TO), ...filters }, pageSize: "all", ...body });
  json.status = status; json.rows = (json.rows || []).map((row) => Object.fromEntries(json.keys.map((key, i) => [key, row[i]])));
  return json;
};
const grouped = (rows, keyOf, keys) => sumBy(rows.map((row) => ({ row: Object.fromEntries(keys.map((key) => [key, (row[key] || 0).toFixed(4)])), keyed: row, sign: 1 })).map((entry) => ({ row: { ...entry.row, __k: keyOf(entry.keyed) }, sign: 1 })), (row) => row.__k, keys);

const [sales, notes] = await Promise.all([facts("sale", FROM, TO), facts("note", FROM, TO)]);
const documents = (withCredit) => [...sales.map((row) => ({ row, sign: 1 })), ...(withCredit ? notes.map((row) => ({ row, sign: -1 })) : [])];
const lines = (source) => source.flatMap(({ row, sign }) => row.items.map((item) => ({ sign, row: { ...item, party: row.party, company: row.company, area: row.area, salesman: row.salesman, day: row.day } })));

// Self-test: with DRIFT=1 one saved line moves by a single paisa after the expected
// figures were read, and the run must then fail.
const drift = async (amount) => process.env.DRIFT && db.collection("T_Sal_Header").updateOne({ ...TENANTS.main, BillSeries: "S", BillNo: 3 }, { $inc: { "items.0.taxable": amount } });
await drift(0.01);

// 1. Invoice-level reports: every group and every amount, with and without returns.
const INVOICE = { "party-wise": ["party", "partyCode"], "all-party": ["party", "partyCode"], "daily-sales": ["day", "date"], "salesman-sales": ["salesman", "salesmanCode"], "area-sales": ["area", "areaCode"], "company-sales": ["company", "companyCode"], "monthly-sales": ["month", "month"], "sales-register": ["day", "date"], "sales-summary": ["day", "date"], "counter-sales": ["day", "date"] };
await Promise.all(Object.entries(INVOICE).flatMap(([slug, [fact, field]]) => ["no", "yes"].map(async (withCreditNote) => {
  const source = documents(withCreditNote === "yes").filter(({ row }) => slug !== "counter-sales" || row.entry === "COUNTER_SALES");
  const expected = sumBy(source, (row) => (fact === "month" ? row.day.slice(0, 7) : row[fact] || ""), FACT_KEYS);
  const answer = await run(slug, { withCreditNote });
  const actual = grouped(answer.rows, (row) => row[field] || "", FACT_KEYS);
  same(`${slug} groups, credit note ${withCreditNote}`, actual, expected);
  const grand = sumBy(source, () => "all", FACT_KEYS).all;
  const totals = Object.fromEntries(FACT_KEYS.map((key) => [key, answer.totals[key]]));
  same(`${slug} grand total, credit note ${withCreditNote}`, totals, grand);
  same(`${slug} nothing unexplained`, answer.bridge.unexplained, 0);
  evidence.comparisons.push({ report: slug, withCreditNote, rows: answer.count, expected: grand, actual: totals });
})));
const invoices = await run("sales-register", { withCreditNote: "no" }); same("invoice count", invoices.count, sales.length);
// With nothing chosen, each report keeps the credit note treatment it had before the redesign.
for (const report of SALES_REPORTS.filter((entry) => entry.filters.includes("withCreditNote"))) {
  const [untouched, stated] = [await run(report.slug), await run(report.slug, { withCreditNote: report.netOfReturns ? "yes" : "no" })];
  same(`${report.slug} default credit note treatment`, [untouched.status, untouched.count, untouched.totals], [200, stated.count, stated.totals]);
}
same("invoice count with notes", (await run("sales-register", { withCreditNote: "yes" })).count, sales.length + notes.length);

// 2. Line-level reports: value and pieces for every product.
const LINE_KEYS = ["pieces", "free", "gross", "taxable", "amount"];
const asLines = (rows) => rows.map((row) => ({ ...row, pieces: row.baseQty, free: row.baseFree, amount: row.net }));
const lineCases = [["product-wise", {}], ["all-product", {}], ["all-product", { reportLevel: "amount" }], ["all-product", { reportLevel: "details" }], ["party-wise", { reportLevel: "salesDetails" }], ["party-wise", { productWise: "yes" }], ["all-party", { reportLevel: "salesDetails" }], ["all-party", { productWise: "yes" }], ["top-products", {}]];
await Promise.all(lineCases.flatMap(([slug, filters]) => (slug === "top-products" ? ["no"] : ["no", "yes"]).map(async (withCreditNote) => {
  const expected = sumBy(lines(documents(withCreditNote === "yes")), (row) => row.product, LINE_KEYS);
  const answer = await run(slug, { ...filters, ...(slug === "top-products" ? {} : { withCreditNote }) });
  // The bill without lines is reported on its own row, not under a product.
  const actual = grouped(asLines(answer.rows.filter((row) => row.productCode)), (row) => row.productCode, LINE_KEYS);
  const name = `${slug} ${JSON.stringify(filters)} credit note ${withCreditNote}`;
  same(`${name}: products`, actual, expected);
  const without = answer.rows.filter((row) => !row.productCode); same(`${name}: bill without lines`, [without.length, without[0]?.net, without[0]?.baseQty], [1, 73.5, 7]);
  same(`${name}: lines to invoice total`, Math.round((answer.bridge.lineNet - answer.bridge.display - answer.bridge.coupon + answer.bridge.addLess + answer.bridge.roundOff) * 100) / 100, answer.bridge.net);
  same(`${name}: total equals bridge`, answer.totals.net, answer.bridge.lineNet);
  evidence.comparisons.push({ report: slug, filters, withCreditNote, rows: answer.count, expected, actual });
  if (answer.groupKey) for (const group of answer.groups) {
    const members = answer.rows.filter((row) => row.groupKey === group.key);
    same(`${name}: subtotal ${group.key}`, [group.count, group.totals.net, group.totals.taxable], [members.length, ...["net", "taxable"].map((key) => grouped(members, () => "g", [key]).g[key])]);
  }
})));

// 3. Return reports.
const returned = await run("return-register");
same("return register", Object.fromEntries(FACT_KEYS.map((key) => [key, returned.totals[key]])), sumBy(notes.map((row) => ({ row, sign: 1 })), () => "all", FACT_KEYS).all);
const analysis = await run("return-analysis");
same("return analysis", grouped(asLines(analysis.rows), (row) => `${row.productCode}|${row.partyCode}`, LINE_KEYS), sumBy(lines(notes.map((row) => ({ row, sign: 1 }))), (row) => `${row.product}|${row.party}`, LINE_KEYS));
evidence.comparisons.push({ report: "return-register", rows: returned.count, actual: returned.totals }, { report: "return-analysis", rows: analysis.count, actual: analysis.totals });

// 3b. Stock And Sales, asked for the way the screen asks: sales against the bills,
// closing against the stock balance, and each row must balance by itself.
const stockRows = (await calls.main("GET", `/reports/stock-and-sales?${new URLSearchParams({ distributorId: "D1", firmId: "F1", fromDate: FROM, toDate: `${TO}T23:59:59.999Z`, reportLevel: "product" })}`)).json.data;
const soldLines = lines(documents(false));
const soldBy = sumBy(soldLines, (row) => row.product, ["pieces", "free", "amount"]);
const stockBy = grouped(stockRows.map((row) => ({ ...row, pieces: row.Sales, free: row.FreeQty, amount: row.SalesAmount })), (row) => row.ProductCode || "Z", ["pieces", "free", "amount"]);
same("stock and sales: quantities and value sold", stockBy, soldBy);
const balance = await db.collection("Mas_Stock").aggregate([{ $match: TENANTS.main }, { $group: { _id: "$ProdCode", qty: { $sum: "$Qty" } } }, { $sort: { _id: 1 } }]).toArray();
same("stock and sales: closing is the stock balance", grouped(stockRows.filter((row) => row.ProductCode).map((row) => ({ ...row, qty: row.Closing })), (row) => row.ProductCode, ["qty"]), Object.fromEntries(balance.map((row) => [row._id, { qty: row.qty }])));
for (const row of stockRows) same(`stock and sales: ${row.CompanyCode} ${row.ProductCode} balances`, Math.round((row.Opening + row.Purchase + row.CreditNote + row.Increase + row.MFI + row.FromGDTransfer - row.Sales - row.FreeQty - row.DebitNote - row.Decrease - row.Damage - row.MFO - row.ToGDTransfer) * 1000) / 1000, row.Closing);
same("stock and sales: clerk refused", (await calls.clerk("GET", "/reports/stock-and-sales?distributorId=D1&firmId=F1&fromDate=2026-04-01&toDate=2026-12-25")).status, 403);
same("stock and sales: other firm refused", (await calls.other("GET", "/reports/stock-and-sales?distributorId=D1&firmId=F1&fromDate=2026-04-01&toDate=2026-12-25")).status, 403);
const stock = async (filters) => (await calls.main("GET", `/reports/stock-and-sales?${new URLSearchParams({ distributorId: "D1", firmId: "F1", fromDate: FROM, toDate: `${TO}T23:59:59.999Z`, ...filters })}`)).json.data;
const soldWhere = (test) => sumBy(soldLines.filter(({ row }) => test(row)), () => "all", ["pieces"]).all.pieces; const add = (rows, key) => rows.reduce((sum, row) => sum + row[key], 0);
same("stock and sales: company", [...new Set((await stock({ companyCode: "NES" })).map((row) => row.CompanyCode)), add(await stock({ companyCode: "NES" }), "Sales")], ["NES", soldWhere((row) => row.product === "Z")]); // Stock belongs to the product's own company: Z is the only NES product.
same("stock and sales: godown", [add(await stock({ godownCode: "G2" }), "Sales"), add(await stock({ godownCode: "G2" }), "Closing")], [33, await db.collection("Mas_Stock").aggregate([{ $match: { ...TENANTS.main, GDCode: "G2" } }, { $group: { _id: 0, qty: { $sum: "$Qty" } } }]).next().then((row) => row.qty)]);
for (const [filter, test] of [["stock", (row) => row.Closing !== 0], ["sales", (row) => row.Sales !== 0], ["zeroStock", (row) => row.Closing === 0], ["noSales", (row) => row.Sales === 0]]) { const every = await stock({ reportLevel: "product" }); same(`stock and sales: show ${filter}`, (await stock({ reportLevel: "product", filter })).map((row) => `${row.CompanyCode}${row.ProductCode}`), every.filter(test).map((row) => `${row.CompanyCode}${row.ProductCode}`)); }
for (const reportLevel of ["unit", "product", "company"]) for (const reportWith of ["summary", "details"]) { const rows = await stock({ reportLevel, reportWith }); same(`stock and sales: ${reportLevel} ${reportWith} totals`, [add(rows, "Sales"), add(rows, "FreeQty"), add(rows, "Closing")], [add(stockRows, "Sales"), add(stockRows, "FreeQty"), add(stockRows, "Closing")]); }
same("stock and sales: include free", add(await stock({ stockWithFreeQty: "yes" }), "Sales"), add(stockRows, "Sales") + 3);
for (const [orderBy, key] of [["stockQty", "Closing"], ["salesQty", "Sales"]]) { const list = (await stock({ orderBy })).map((row) => row[key]); same(`stock and sales: order ${orderBy}`, list, list.toSorted((x, y) => y - x)); }
evidence.comparisons.push({ report: "stock-and-sales", rows: stockRows.length, expected: soldBy, actual: stockBy });

// 4. Worked by hand from the bill entry: 3 X at 157.33 (TPR 2%, scheme 3%, CD 1.5%) and
// 2 boxes of 10 Y at 41.37. Gross 471.99 + 827.40; TPR 9.44; scheme 14.16; CD 7.08.
const bill = (await run("sales-register")).rows.find((row) => row.document === "S-1");
same("hand-worked bill S-1", [bill.gross, bill.tpr, bill.scheme, bill.cd, bill.gst, bill.roundOff, bill.net], [1299.39, 9.44, 14.16, 7.08, 126.33, -0.04, 1395]);
const box = (await run("product-wise")).rows.find((row) => row.document === "S-1" && row.unit === "BOX");
same("box line", [box.qty, box.baseQty, box.rate, box.baseRate], [2, 20, 413.7, 41.37]);

// 5. Every filter must narrow the bills to exactly the matching ones.
const filterCases = [["companyCode", "NES", (r) => r.company === "NES"], ["areaCodes", ["A1"], (r) => r.area === "A1"], ["salesmanCodes", ["S2"], (r) => r.salesman === "S2"], ["salesmanCodes", ["S1", "S9"], (r) => ["S1", "S9"].includes(r.salesman)], ["partyCodes", ["P1"], (r) => r.party === "P1"], ["partyCodes", ["P2"], (r) => r.party === "P2"], ["partyCodes", ["NOBODY"], () => false]];
const combos = [...filterCases.map(([name, value, test]) => [{ [name]: value }, test]), [{ companyCode: "GPI", areaCodes: ["A2"], salesmanCodes: ["S2"] }, (r) => r.company === "GPI" && r.area === "A2" && r.salesman === "S2"], [{ fromDate: "2026-05-11", toDate: "2026-05-11" }, (r) => r.day === "2026-05-11"], [{ fromDate: "2026-12-25" }, (r) => r.day === "2026-12-25"]];
evidence.filters = [];
await Promise.all(SALES_REPORTS.filter((report) => !report.stock).flatMap((report) => combos.filter(([filters]) => Object.keys(filters).every((name) => report.filters.includes(name))).flatMap(([filters, test]) => (report.filters.includes("withCreditNote") ? ["no", "yes"] : [undefined]).map(async (withCreditNote) => {
  const returns = report.slug.startsWith("return-"); const lineLevel = ["product-wise", "all-product", "top-products", "return-analysis"].includes(report.slug);
  const source = (returns ? notes.map((row) => ({ row, sign: 1 })) : documents(withCreditNote === "yes")).filter(({ row }) => test(row) && (report.slug !== "counter-sales" || row.entry === "COUNTER_SALES"));
  let expected = sumBy(lineLevel ? lines(source) : source, () => "all", [lineLevel ? "amount" : "net"]).all?.[lineLevel ? "amount" : "net"] || 0;
  if (lineLevel && source.some(({ row }) => row.items.length === 0)) expected = Math.round((expected + 73.5) * 100) / 100;
  const answer = await run(report.slug, { ...filters, withCreditNote });
  same(`${report.slug} ${JSON.stringify(filters)} ${withCreditNote || ""}`, [answer.status, answer.totals?.net], [200, expected]);
  evidence.filters.push({ report: report.slug, filters, withCreditNote, rows: answer.count, expectedNet: expected, actualNet: answer.totals?.net });
}))));
// Product filters.
for (const [slug, filters, wanted] of [["product-wise", { productCodes: ["Y"] }, ["Y"]], ["top-products", { productCodes: ["X", "Z"] }, ["X", "Z"]], ["return-analysis", { productCodes: ["Y"] }, ["Y"]], ["all-product", { productGroup: "FOOD" }, ["Y", "Z"]], ["all-product", { category: "HOME" }, ["X"]], ["all-product", { brand: "NONE" }, []]]) {
  const answer = await run(slug, filters); same(`${slug} ${JSON.stringify(filters)}`, [...new Set(answer.rows.map((row) => row.productCode))].sort(), wanted);
}
const zero = await run("product-wise", { showZeroSales: "yes" }); same("zero sales", zero.rows.filter((row) => row.kind === "NO SALE").map((row) => row.productCode), ["W"]);
same("zero sales, NES only", (await run("all-product", { showZeroSales: "yes", companyCode: "NES" })).rows.filter((row) => row.kind === "NO SALE").map((row) => row.productCode), []);
same("free value on MRP", (await run("all-party", { freeValueOn: "MRP" })).totals.freeValue, 600);
same("free value on sales rate", (await run("all-party", { freeValueOn: "SRate" })).totals.freeValue, 471.99);
const split = await run("all-party", { billWiseSalesman: "yes" }); same("split by salesman", [new Set(split.rows.map((row) => `${row.partyCode}|${row.salesmanName}`)).size, split.totals.net], [split.count, 12997.62]);

// 6. Sorting, paging and search over the complete result.
for (const [orderBy, value] of [["partyName", (r) => r.partyName], ["partyCode", (r) => r.partyCode]]) { const { rows } = await run("party-wise", { orderBy }); same(`order ${orderBy}`, rows.map(value), rows.map(value).toSorted((a, b) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" }))); }
for (const orderBy of ["netDesc", "grossDesc", "qtyDesc", "rateDesc"]) { const key = { netDesc: "net", grossDesc: "gross", qtyDesc: "baseQty", rateDesc: "rate" }[orderBy]; const list = (await run("all-product", { orderBy })).rows.map((row) => row[key]); same(`order ${orderBy}`, list, list.toSorted((a, b) => b - a)); }
for (const [slug, filters] of [["party-wise", { reportLevel: "salesDetails" }], ["product-wise", {}], ["sales-register", {}]]) {
  const whole = await run(slug, filters); const paged = [];
  for (let page = 1; page <= Math.ceil(whole.count / 3); page += 1) { const part = await run(slug, filters, { page, pageSize: 3 }); paged.push(...part.rows); same(`${slug} page ${page} totals`, part.totals, whole.totals); }
  same(`${slug} pages join`, paged, whole.rows);
}
const found = await run("sales-register", { withCreditNote: "no" }, { search: "1,395" }); same("search total", [found.count, found.unfilteredCount, found.totals.net], [1, sales.length, 1395]);
same("sort", (await run("sales-register", {}, { sortKey: "net", sortDirection: -1, pageSize: 1 })).rows[0].net, 2132);

// 7. Lookups, permission and tenants.
evidence.lookups = {};
for (const report of SALES_REPORTS) {
  const { status, json } = await calls.main("GET", `/reports/sales/${report.slug}/lookup`); evidence.lookups[report.slug] = Object.fromEntries(Object.entries(json.lookups || {}).map(([key, list]) => [key, list.length]));
  same(`${report.slug} lookup`, [status, json.lookups?.companyCode.length], [200, 2]);
  for (const [name, count] of [["areaCodes", 3], ["salesmanCodes", 4], ["partyCodes", 5], ["productCodes", 4], ["godownCode", 2]]) if (report.filters.includes(name)) same(`${report.slug} ${name} options`, json.lookups[name].length, count);
  same(`${report.slug} clerk lookup refused`, (await calls.clerk("GET", `/reports/sales/${report.slug}/lookup`)).status, 403);
  same(`${report.slug} no sign-in`, (await fetch(`http://127.0.0.1:5055/api/reports/sales/${report.slug}/lookup`)).status, 401);
  for (const user of ["sister", "other"]) { const firm = TENANTS[user].firmId; const other = JSON.stringify((await calls[user]("GET", `/reports/sales/${report.slug}/lookup?companyCode=GPI`)).json); check(`${user} ${report.slug} lookup`, () => { assert.match(other, new RegExp(`SECRET COMPANY ${firm}`)); assert.doesNotMatch(other, /GODFREY|SHREE|RAVI|DHBADI/); assert.doesNotMatch(other, new RegExp(`(SECRET|HIDDEN)[A-Z ]* ${firm === "F2" ? "F9" : "F2"}`)); }); }
  check(`${report.slug} main sees no other firm`, () => assert.doesNotMatch(JSON.stringify(json), /SECRET|HIDDEN/));
  if (report.stock) continue;
  same(`${report.slug} clerk refused`, (await run(report.slug, {}, {}, "clerk")).status, 403);
  same(`${report.slug} forged tenant refused`, (await calls.main("POST", `/reports/sales/${report.slug}/search`, { distributorId: "D2", firmId: "F9", filters: { fromDate: FROM, toDate: TO } })).status, 403);
  same(`${report.slug} another firm's company refused`, (await run(report.slug, { companyCode: "HID" })).status, 400);
  if (report.slug.startsWith("return-") || report.slug === "counter-sales") continue;
  const secret = await run(report.slug, {}, {}, "sister"); same(`${report.slug} sister firm only`, [secret.count, secret.totals.net], [1, 777777]);
}
const products = async (companyCode) => (await calls.main("GET", `/reports/sales/product-wise/lookup?companyCode=${companyCode}`)).json.lookups.productCodes.map((row) => row.code).sort();
same("products of GPI", await products("GPI"), ["W", "X", "Y"]); same("products of NES", await products("NES"), ["Z"]);
for (const [name, body] of [["reversed dates", { fromDate: "2026-06-02", toDate: "2026-06-01" }], ["impossible date", { fromDate: "2026-02-30" }], ["unknown level", { reportLevel: "x" }], ["operator injection", { partyCodes: { $ne: "" } }], ["no party", { reportLevel: "selectedParty" }]]) same(name, (await run("party-wise", body)).status, 400);
same("bad page size", (await run("party-wise", {}, { pageSize: 0 })).status, 400);

await drift(-0.01);
console.log(`${evidence.checks} checks, ${evidence.failures.length} failed`); evidence.failures.slice(0, 25).forEach((line) => console.log(" -", line));
if (process.argv[3]) writeFileSync(process.argv[3], `${JSON.stringify(evidence, null, 1)}\n`);
await mongoose.disconnect();
process.exit(evidence.failures.length ? 1 : 0);
