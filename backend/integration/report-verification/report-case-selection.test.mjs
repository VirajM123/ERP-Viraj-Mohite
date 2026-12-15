import assert from "node:assert/strict";
import test from "node:test";
import { parseReportSelection, registerReportCase, reportCaseIsSelected } from "./report-case-selection.mjs";

const salesIds = new Set(["SP001", "SP002", "SP003", "SP004", "SP005"]);

test("selecting SP002 selects only SP002 report cases", () => {
  const selected = parseReportSelection("SP002", salesIds);
  assert.deepEqual([...salesIds].filter((id) => reportCaseIsSelected(id, selected)), ["SP002"]);
  const registrations = [];
  const testContext = { test(name, options, run) { registrations.push({ name, options, run }); } };
  for (const id of salesIds) registerReportCase(testContext, selected, id, `${id} report`, () => {});
  assert.deepEqual(registrations.filter((item) => !item.options.skip).map((item) => item.name), ["SP002 report"]);
});

test("selecting multiple report IDs selects exactly those IDs", () => {
  const selected = parseReportSelection("SP002, SP004", salesIds);
  assert.deepEqual([...salesIds].filter((id) => reportCaseIsSelected(id, selected)), ["SP002", "SP004"]);
  const registrations = [];
  const testContext = { test(name, options, run) { registrations.push({ name, options, run }); } };
  for (const id of salesIds) registerReportCase(testContext, selected, id, `${id} report`, () => {});
  assert.deepEqual(registrations.filter((item) => !item.options.skip).map((item) => item.name), ["SP002 report", "SP004 report"]);
});

test("invalid report IDs fail with the requested ID", () => {
  assert.throws(() => parseReportSelection("SP999", salesIds), /Unknown report ID\(s\): SP999/);
});

test("no selection leaves all report cases enabled", () => {
  assert.equal(parseReportSelection(undefined, salesIds), null);
  assert.ok([...salesIds].every((id) => reportCaseIsSelected(id, null)));
});

test("a pending case kind can run without completed sibling kinds", () => {
  assert.equal(reportCaseIsSelected("SP002", new Set(["SP002"]), "filter", "filter"), true);
  assert.equal(reportCaseIsSelected("SP002", new Set(["SP002"]), "calculation", "filter"), false);
});
