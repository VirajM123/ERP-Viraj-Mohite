import assert from "node:assert/strict";
import test from "node:test";
import { buildSalesReport, readBill, readCreditNote } from "../salesReportEngine.js";
import { SALES_REPORTS, defaultSalesFilters, readSalesFilters, salesReportByTitle } from "../../shared/salesReportDefinitions.js";
import { totalRows, viewTable } from "../../shared/salesReportTable.js";
import { buildCsv, buildPrintHtml, exportLayout } from "../../src/features/salesReports/exporters.js";
import { bridgeLines, describeFilters } from "../../src/features/salesReports/format.js";
import { buildWorkbook } from "../../src/features/salesReports/excelWorkbook.js";
import XLSX from "xlsx";

const line = (productCode, qty, grossAmt, half, extra = {}) => ({ productCode, productName: productCode, units: "PCS", qty, free: 0, rate: grossAmt / qty, boxPack: 12, grossAmt, tprAmt: 0, schemeAmt: 0, cdAmt: 0, taxable: grossAmt, cgst: half, sgst: half, igst: 0, amount: Number((grossAmt + 2 * half).toFixed(2)), ...extra });
const bill = (id, extra) => ({ _id: id, BillDate: "2026-05-01", BillSeries: "S", BillNo: id, BillType: "Credit", CompanyCode: "C", CompanyName: "CO", PartyCode: "P1", PartyName: "SHREE", AreaCode: "A", AreaName: "AREA", SalesmanCode: "M", SalesmanName: "MAN", ...extra });
const products = { find: (code) => ({ productName: `NAME ${code}`, boxPack: 12 }), forZeroSales: () => [] };
// The owner's own example: 6,255.00 + 135.45 + 135.45 = 6,525.90, saved as 6,526.00.
const rounded = bill(1, { OriginalNetAmount: 6526, NetAmount: 6526, RoundingAmount: 0.1, items: [line("X", 5, 5000, 125), line("Y", 5, 1255, 10.45)] });
const run = (slug, filters, documents) => buildSalesReport(slug, { ...defaultSalesFilters(SALES_REPORTS.find((report) => report.slug === slug), "2026-12-25"), ...filters }, documents, products);

test("Round Off is taken once from the invoice, whatever the number of lines", () => {
  const { rows } = run("party-wise", {}, [readBill(rounded)]);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].taxable, rows[0].cgst, rows[0].sgst, rows[0].roundOff, rows[0].net], [6255, 135.45, 135.45, 0.1, 6526]);
});

test("product reports leave Round Off out and show how they tally with the invoice", () => {
  const { rows, bridge } = run("product-wise", {}, [readBill(rounded)]);
  assert.deepEqual(rows.map((row) => row.net), [5250, 1275.9]);
  assert.deepEqual([bridge.lineNet, bridge.roundOff, bridge.net, bridge.unexplained], [6525.9, 0.1, 6526, 0]);
});

test("a credit note is deducted once, even though it also lowered the bill's header", () => {
  const sold = readBill({ ...rounded, NetAmount: 1276, TaxableValue: 1255, CreditNoteAmount: 5250 });
  const note = readCreditNote({ _id: "n", VDate: "2026-06-01", CreditNoteSeries: "CN", CreditNoteNo: 1, PartyCode: "P1", PartyName: "SHREE", CompanyCode: "C", NetAmount: 5250, Rounding: 0, items: [{ ProductCode: "X", Qty: 5, Rate: 1000, BoxPack: 1, grossAmt: 5000, taxable: 5000, cgst: 125, sgst: 125, amount: 5250 }] }, rounded);
  const without = run("sales-register", {}, [sold]).rows; assert.equal(without[0].net, 6526);
  const { rows, bridge } = run("party-wise", { withCreditNote: "yes" }, [sold, note]);
  assert.deepEqual([rows[0].net, rows[0].creditNote, rows[0].taxable, rows[0].invoices, bridge.unexplained], [1276, 5250, 1255, 1, 0]);
  assert.equal(run("product-wise", { withCreditNote: "yes" }, [sold, note]).rows.find((row) => row.kind === "CRN").boxes, "-0/5");
});

test("a saved total that its lines do not explain is reported, not put into Round Off", () => {
  const { rows, bridge } = run("sales-register", {}, [readBill({ ...rounded, OriginalNetAmount: 6530, NetAmount: 6530 })]);
  assert.deepEqual([rows[0].net, rows[0].roundOff, bridge.unexplained, bridge.unexplainedDocuments], [6530, 0.1, 4, ["S-1"]]);
});

test("a hundred thousand paise add up exactly", () => {
  const columns = [{ key: "net", type: "money" }];
  assert.equal(totalRows(Array.from({ length: 100_000 }, () => ({ net: 0.01 })), columns).net, 1000);
  assert.equal(totalRows([{ net: 0.1 }, { net: 0.2 }, { net: -0.3 }], columns).net, 0);
});

test("a page carries the total of the report and of each whole group", () => {
  const columns = [{ key: "name", type: "text" }, { key: "date", type: "date" }, { key: "net", type: "money" }];
  const rows = Array.from({ length: 7 }, (_, index) => ({ name: `R${index}`, date: "2026-04-01", net: 1.01, group: index < 5 ? "a" : "b" }));
  const page = viewTable({ rows, columns, groupKey: "group", page: 2, pageSize: 3 });
  assert.deepEqual([page.count, page.pages, page.start, page.totals.net], [7, 3, 3, 7.07]);
  assert.deepEqual(page.groups.map(({ key, count, totals, startsHere, endsHere }) => [key, count, totals.net, startsHere, endsHere]), [["a", 5, 5.05, false, true], ["b", 2, 2.02, true, false]]);
  assert.equal(viewTable({ rows, columns, search: "01/04/2026" }).count, 7, "a date is found the way it is shown");
  assert.equal(viewTable({ rows, columns, search: "r3" }).totals.net, 1.01);
});

test("filters that a report does not have, or that are not valid, are not accepted", () => {
  const party = salesReportByTitle("Party Wise Sales Report"); const dates = { fromDate: "2026-04-01", toDate: "2026-04-30" };
  assert.deepEqual(readSalesFilters(party, { ...dates, partyCodes: [" P1", "P1", ""], firmId: "OTHER" }).filters.partyCodes, ["P1"]);
  assert.equal("firmId" in readSalesFilters(party, { ...dates, firmId: "OTHER" }).filters, false);
  for (const wrong of [{ toDate: "2026-02-30" }, { toDate: "2026-03-01" }, { partyCodes: { $ne: "" } }, { orderBy: "x" }, { reportLevel: "selectedParty" }]) assert.ok(readSalesFilters(party, { ...dates, ...wrong }).error);
  assert.equal(defaultSalesFilters(party, "2027-03-31").fromDate, "2026-04-01");
});

test("CSV and Print carry the screen's figures and cannot run what a name contains", () => {
  const report = salesReportByTitle("Party Wise Sales Report"); const filters = defaultSalesFilters(report, "2026-12-25");
  const built = run("party-wise", {}, [readBill({ ...rounded, PartyName: "=1+1, \"A\" <b>" })]); const columns = built.columns.filter((column) => !column.unused && !column.startHidden);
  const data = { ...built, ...viewTable({ ...built, pageSize: 0 }), firmName: "FIRM", generatedAt: "2026-12-25T00:00:00Z" };
  const layout = exportLayout({ report, data, columns, summary: describeFilters(report, filters), search: "" });
  const csv = buildCsv(layout); assert.ok(csv.includes('"\'=1+1, ""A"" <b>"')); assert.match(csv, /6526\.00/); assert.match(csv, /"TOTAL"/);
  const html = buildPrintHtml(layout); assert.ok(html.includes("=1+1, &quot;A&quot; &lt;b&gt;")); assert.ok(html.includes("6,526.00")); assert.match(html, /thead\{display:table-header-group\}/);
  assert.equal(bridgeLines(data).at(-1)[1], 6526);
});

test("closed groups take one place on a page and change no total", () => {
  const columns = [{ key: "name", type: "text" }, { key: "net", type: "money" }];
  const rows = ["a", "b", "c", "d"].flatMap((group, at) => Array.from({ length: at + 2 }, (_, index) => ({ name: `${group}${index}`, net: 1.01, group })));
  const view = (extra) => viewTable({ rows, columns, groupKey: "group", pageSize: 3, ...extra });
  const open = view({}); const closed = view({ collapseAll: true });
  assert.deepEqual([open.pages, closed.pages, closed.rows.length, closed.groups.map((group) => [group.key, group.totals.net])], [5, 2, 0, [["a", 2.02], ["b", 3.03], ["c", 4.04]]]);
  assert.deepEqual([closed.totals, closed.count], [open.totals, 14]); assert.deepEqual(viewTable({ rows, columns }).totals, open.totals);
  const one = view({ collapseAll: true, toggled: ["d"], focusGroup: "d" });
  assert.deepEqual([one.page, one.rows.map((row) => row.name), one.groups.map((group) => [group.key, group.collapsed, group.endsHere])], [2, ["d0", "d1", "d2"], [["d", false, false]]]);
  assert.deepEqual(view({ collapseAll: true, toggled: ["d"], page: 3 }).rows.map((row) => row.name), ["d3", "d4"]);
});

test("Excel holds numbers as numbers, names as text, every row and the criteria sheet", async () => {
  const report = salesReportByTitle("Party Wise Sales Report"); const filters = { ...defaultSalesFilters(report, "2026-12-25"), reportLevel: "salesDetails" };
  const built = run("party-wise", filters, [readBill({ ...rounded, PartyName: "=1+1" })]); const data = { ...built, ...viewTable({ ...built, pageSize: 0 }), firmName: "FIRM", generatedAt: "2026-12-25T00:00:00Z" };
  const columns = built.columns.filter((column) => !column.unused && !column.startHidden); const summary = describeFilters(report, { ...filters, partyCodes: ["P1", "P2"] });
  const book = XLSX.read(Buffer.concat(buildWorkbook({ report, data, columns, summary, search: "", filters, groupBy: "Customer" }))); const rows = XLSX.utils.sheet_to_json(book.Sheets.Report, { header: 1 });
  assert.deepEqual([book.SheetNames, rows[0][0], rows[1][0], rows[4], rows[5][0]], [["Report", "Report Criteria"], report.title, "FIRM", columns.map((column) => column.label), "P1 - =1+1  (2 rows)"]);
  const net = columns.findIndex((column) => column.key === "net"); assert.deepEqual(rows.slice(6).map((row) => row[net]), [5250, 1275.9, 6525.9, 6525.9]); assert.equal(rows[6][2], "=1+1"); assert.equal(book.Sheets.Report.C7.f, undefined);
  const criteria = XLSX.utils.sheet_to_json(book.Sheets["Report Criteria"], { header: 1 }); assert.ok(criteria.some((row) => row[0] === "Selected Parties (2)" && row[2] === "P1")); assert.ok(criteria.some((row) => row[2] === "P2"));
});
