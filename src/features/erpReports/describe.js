import { ERP_ALL, ERP_DATES, ERP_LABELS } from "../../../shared/erpReportDefinitions.js";
import { showDate } from "../salesReports/format.js";

/** The dates that a file is named after and that its criteria sheet shows. */
export const filePeriod = (report, filters, today) => (report.filters.includes("fromDate") ? filters : { ...filters, fromDate: filters.asOnDate || today, toDate: filters.asOnDate || today });

/** The filters that produced a result, in words: [{ name, label, text, full, items }]. */
export const describeErpFilters = (report, filters, names, today) => {
  const nameOf = (name, code) => names[name]?.[code] || code;
  const shown = report.filters.filter((name) => !ERP_DATES.includes(name)).map((name) => {
    const value = filters[name]; const list = Array.isArray(value); const one = (code) => (nameOf(name, code) === code ? code : `${nameOf(name, code)} (${code})`);
    const full = list ? (value.length ? value.map(one).join(", ") : ERP_ALL[name]) : report.options[name] ? report.options[name].find((choice) => choice.value === value)?.label || "" : value ? (name === "accountCode" || name === "productCode" ? one(value) : nameOf(name, value)) : ERP_ALL[name] || "";
    return { name, label: ERP_LABELS[name], text: list && value.length > 1 ? `${value.length} selected` : list && value.length ? nameOf(name, value[0]) : full, full, items: list ? value.map((code) => ({ code, name: nameOf(name, code) })) : [] };
  });
  const { fromDate, toDate } = filePeriod(report, filters, today); const range = report.filters.includes("fromDate"); const period = range ? `${showDate(fromDate)} to ${showDate(toDate)}` : showDate(toDate);
  return [{ name: "period", label: range ? "Period" : "As On", text: period, full: period }, ...shown];
};
