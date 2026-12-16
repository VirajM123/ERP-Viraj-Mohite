import test from "node:test";
import assert from "node:assert/strict";
import { buildEInvoiceCandidateQuery } from "../einvoiceFilters.js";

const scope = { distributorId: "DIST-A", firmId: "FIRM-A" };
const dates = { fromDate: "2026-04-01", toDate: "2026-04-30" };
const build = (query, auth) => buildEInvoiceCandidateQuery({ ...dates, ...query }, scope, auth);

test("Load Wise requires a firm-scoped series and current load assignment", () => {
  const result = build({ level: "Load Wise", series: "LD", loadNo: "12" });
  assert.equal(result.filter.distributorId, "DIST-A");
  assert.equal(result.filter.firmId, "FIRM-A");
  assert.equal(result.filter.LoadSeries, "LD");
  assert.equal(result.filter.LoadNo, 12);
  assert.equal(result.filter.IsLoaded, true);
  assert.deepEqual(result.filter.BillDate, { $gte: "2026-04-01", $lte: "2026-04-30" });
  assert.throws(() => build({ level: "Load Wise", series: "LD" }), /Load Series and Load Number/);
  assert.throws(() => build({ level: "Load Wise", series: "LD", loadNo: "-1" }), /Invalid load number/);
});

test("Bill Wise resolves an individual number or inclusive range within its series", () => {
  const exact = build({ level: "Bill Wise", series: "26/27", startNo: "5" });
  assert.deepEqual(exact.filter.BillNo, { $gte: 5, $lte: 5 });
  assert.equal(exact.filter.BillSeries, "26/27");
  const range = build({ level: "Bill Wise", series: "26/27", startNo: "5", endNo: "8" });
  assert.deepEqual(range.filter.BillNo, { $gte: 5, $lte: 8 });
  assert.throws(() => build({ level: "Bill Wise", series: "26/27", startNo: "8", endNo: "5" }), /valid bill number range/);
});

test("Date Wise uses inclusive date-only bounds and optional bill series", () => {
  const result = build({ level: "Date Wise", fromDate: "2026-03-31", toDate: "2026-04-01", series: "S" }, { role: "SALESMAN", salesmanCode: "M1" });
  assert.deepEqual(result.filter.BillDate, { $gte: "2026-03-31", $lte: "2026-04-01" });
  assert.equal(result.filter.BillSeries, "S");
  assert.equal(result.filter.SalesmanCode, "M1");
  assert.throws(() => build({ level: "Date Wise", fromDate: "2026-04-31" }), /date range/);
  assert.throws(() => build({ level: "Date Wise", fromDate: "2026-05-01" }), /date range/);
  assert.throws(() => build({ level: "Date Wise", pageSize: 1001 }), /Page size/);
});

test("all modes exclude cancelled, inactive, counter-sales and generated IRNs", () => {
  for (const query of [{ level: "Load Wise", series: "L", loadNo: 1 }, { level: "Bill Wise", series: "S", startNo: 1 }, { level: "Date Wise" }]) {
    const { filter } = build(query);
    assert.deepEqual(filter.isActive, { $ne: false });
    assert.deepEqual(filter.IsBillCancelled, { $ne: true });
    assert.deepEqual(filter.SalesEntryType, { $ne: "COUNTER_SALES" });
    assert.ok(filter.$expr);
  }
});
