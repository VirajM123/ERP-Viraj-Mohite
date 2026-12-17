const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (value) => dateOnly.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

export function buildEInvoiceCandidateQuery(query, scope, auth = {}) {
  const level = String(query.level || "Load Wise");
  if (!["Load Wise", "Bill Wise", "Date Wise"].includes(level)) throw new Error("Invalid report type.");
  const fromDate = String(query.fromDate || "").trim();
  const toDate = String(query.toDate || "").trim();
  if (level === "Date Wise" && (!validDate(fromDate) || !validDate(toDate) || fromDate > toDate)) throw new Error("Invalid invoice date range.");
  if (level !== "Date Wise" && ((fromDate && !validDate(fromDate)) || (toDate && !validDate(toDate)) || (fromDate && toDate && fromDate > toDate))) throw new Error("Invalid invoice date range.");
  const series = String(query.series || "").trim();
  if (series.length > 40) throw new Error("Invalid series.");
  const parseNonnegative = (value, label) => {
    const parsed = Number(value || 0);
    if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`Invalid ${label}.`);
    return parsed;
  };
  const loadNo = parseNonnegative(query.loadNo, "load number");
  const startNo = parseNonnegative(query.startNo, "bill number");
  const endNo = parseNonnegative(query.endNo, "bill number");
  const minimumAmount = Number(query.minimumAmount || 0);
  if (!Number.isFinite(minimumAmount) || minimumAmount < 0) throw new Error("Invalid minimum amount.");
  if (level === "Load Wise" && (!series || !loadNo)) throw new Error("Select a Load Series and Load Number.");
  if (level === "Bill Wise" && (!series || (!startNo && !endNo) || (startNo && endNo && startNo > endNo))) throw new Error("Select a Bill Series and valid bill number range.");
  const page = parseNonnegative(query.page || 1, "page");
  const pageSize = parseNonnegative(query.pageSize || 50, "page size");
  if (page < 1 || pageSize < 1 || pageSize > 100) throw new Error("Page size must be between 1 and 100.");
  const filter = { ...scope, isActive: { $ne: false }, IsBillCancelled: { $ne: true }, IsCancelled: { $ne: true }, BillStatus: { $not: /^cancelled$/i }, SalesEntryType: { $ne: "COUNTER_SALES" }, ...(auth.role === "SALESMAN" ? { SalesmanCode: auth.salesmanCode || "__UNASSIGNED__" } : {}) };
  if (level === "Date Wise") filter.BillDate = { $gte: fromDate, $lte: toDate };
  if (minimumAmount) filter.NetAmount = { $gte: minimumAmount };
  if (level === "Load Wise") { filter.LoadSeries = series; filter.LoadNo = loadNo; filter.IsLoaded = true; }
  if (level === "Bill Wise") { filter.BillSeries = series; filter.BillNo = { $gte: startNo || endNo, $lte: endNo || startNo }; }
  if (level === "Date Wise" && series) filter.BillSeries = series;
  return { level, filter, series, loadNo, page, pageSize };
}
