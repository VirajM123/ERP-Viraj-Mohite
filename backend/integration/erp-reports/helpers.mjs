import { ERP_REPORTS, defaultErpFilters, erpReportBySlug } from "../../../shared/erpReportDefinitions.js";
export { ERP_REPORTS };
export const YEAR = { fromDate: "2026-04-01", toDate: "2027-03-31" };
// The day in India, as the reports use it.
export const TODAY = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
/** Default filters of a report, over the whole test year, with the given changes. */
export const filtersFor = (slug, changes = {}) => { const report = erpReportBySlug(slug); const all = { ...defaultErpFilters(report, TODAY), ...YEAR, ...changes }; return Object.fromEntries(report.filters.map((name) => [name, all[name]])); };
export const lookup = async (call, slug, companyCode = "") => (await call("GET", `/reports/erp/${slug}/lookup?companyCode=${encodeURIComponent(companyCode)}`)).json;
/** Every row of a report as objects: { status, columns, rows, totals, … }. */
export const report = async (call, slug, changes = {}, view = {}) => {
  const { status, json } = await call("POST", `/reports/erp/${slug}/search`, { filters: filtersFor(slug, changes), pageSize: "all", ...view });
  return { status, ...json, rows: (json.rows || []).map((values) => Object.fromEntries(json.keys.map((key, index) => [key, values[index]]))) };
};
export const NEEDED = { "product-ledger": { productCode: "X" }, "party-ledger": { accountCode: "P1" }, "customer-statement": { accountCode: "P1" }, "supplier-statement": { accountCode: "V1" }, "account-ledger": { accountCode: "HDFC01" }, "find-cheque": { chequeNo: "112233" } };
const units = (value) => Math.sign(value) * Math.round(Math.abs(Number(value || 0)) * 100 + 1e-6);
/** A two-sided statement (Profit & Loss or Balance Sheet) as one row for each account, with the headings, in paise. */
export const twoSided = (rows) => {
  const accounts = []; const heads = []; const group = { left: "", right: "" };
  for (const row of rows) for (const side of ["left", "right"]) {
    const name = row[`${side}Name`]; if (!name) continue;
    if (row[`${side}Total`] !== null) { group[side] = name; heads.push({ section: row.section, side, name, amount: units(row[`${side}Total`]) }); } else if (row[`${side}Amount`] !== null) accounts.push({ section: row.section, side, group: group[side], code: row[`${side}Code`], name, amount: units(row[`${side}Amount`]) });
  }
  const head = (name, side) => heads.find((entry) => (name instanceof RegExp ? name.test(entry.name) : entry.name === name) && (!side || entry.side === side))?.amount || 0;
  return { accounts, heads, head, stock: { opening: head("Opening Stock"), closing: head("Closing Stock") }, net: head("To Net Profit") - head("To Net Loss"), gross: head("Gross Profit") - head("Gross Loss") };
};
