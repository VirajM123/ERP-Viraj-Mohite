import { API_URL } from "../../api/config";
import { secureFetch } from "../../SecuritySetup";
import { viewTable } from "../../../shared/salesReportTable.js";

const ask = async (path, { asBytes, ...options } = {}) => {
  let response;
  try { response = await secureFetch(`${API_URL}${path}`, { ...options, callerShowsDenied: true }); } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("The server could not be reached. Check the connection and try again.");
  }
  if (asBytes && response.ok) return response.arrayBuffer();
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.success) throw new Error(body?.message || "The report could not be loaded. Try again.");
  return body;
};

export const loadLookups = async (report, companyCode, signal) => (await ask(`/reports/sales/${report.slug}/lookup?${new URLSearchParams({ companyCode: companyCode || "" })}`, { signal })).lookups;

const text = (key, label, extra) => ({ key, label, type: "text", ...extra });
const qty = (key, label, extra) => ({ key, label, type: "qty", ...extra });
const stockColumns = (filters, rows) => {
  const free = filters.stockWithFreeQty === "yes";
  const columns = [
    { key: "SrNo", label: "Sr No", type: "serial" }, ...(filters.companyCode && filters.reportLevel !== "company" ? [] : [text("CompanyName", "Company", { medium: true, pin: filters.reportLevel === "company" })]),
    ...(filters.reportLevel === "company" ? [] : [text("ProductCode", "Product Code"), text("ProductName", "Product Name", { wide: true, pin: true })]),
    ...(filters.reportWith === "details" ? [text("GodownName", "Godown")] : []), text("Unit", "Unit", { optional: true }),
    { key: "MRP", label: "MRP", type: "money", total: false, optional: true },
    qty("Opening", "Opening"), qty("Purchase", "Purchase"), qty("CreditNote", "Credit Note"), qty("Increase", "Increase"), qty("MFI", "MFI"), qty("FromGDTransfer", "From GD Transfer"),
    qty("Sales", free ? "Sales (incl. Free)" : "Sales"), qty("FreeQty", free ? "of which Free" : "Free Qty"), qty("DebitNote", "Debit Note"), qty("Decrease", "Decrease"), qty("Damage", "Damage"), qty("DamageOut", "Damage Out (from damaged)"), qty("MFO", "MFO"), qty("ToGDTransfer", "To GD Transfer"), qty("Closing", "Closing"),
    { key: "SalesAmount", label: "Sales Amt (incl. GST)", type: "money" },
    qty("BoxPack", "Box Pack", { total: false, optional: true }), { key: "LastPurchaseDate", label: "Last Purchase Date", type: "date", optional: true }, { key: "LastPurchase", label: "Last Purchase", type: "money", total: false, optional: true }, qty("LastQty", "Last Qty", { total: false, optional: true }),
    ...[["ShortCode", "Short Code"], ["LocalProduct", "Local Product"], ["SysProdCode", "Sys Prod Code"], ["Category", "Category"], ["SubCategory", "Sub Category"], ["Group", "Group"], ["SubGroup", "Sub Group"], ["Brand", "Brand"], ["SubBrand", "Sub Brand"]].map(([key, label]) => text(key, label, { optional: true })),
  ];
  return columns.map((column) => (column.optional ? { ...column, unused: !rows.some((row) => row[column.key]) } : column));
};

// Stock And Sales keeps its own source, which returns every row at once.
const loadStock = async (filters, signal) => {
  const { data } = await ask(`/reports/stock-and-sales?${new URLSearchParams({
    distributorId: localStorage.getItem("distributorId") || "", firmId: localStorage.getItem("firmId") || "", ...filters,
    // The end of To Date, so that a bill saved with a time that day is counted.
    toDate: `${filters.toDate}T23:59:59.999Z`,
  })}`, { signal });
  return { rows: data, columns: stockColumns(filters, data), firmName: localStorage.getItem("firmName") || "", generatedAt: new Date().toISOString() };
};

const askSearch = (report, filters, view, previous, options) => ask(`/reports/sales/${report.slug}/search`, {
  ...options, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...view, filters, snapshot: previous?.generatedAt || "" }),
});

/** Every row, for the Excel worker: { bytes } as the server sent them, or { data } when the rows are already here. */
export const loadForExcel = async (report, filters, view, previous) => {
  if (!report.stock) return { bytes: await askSearch(report, filters, { ...view, page: 1, pageSize: "all", purpose: "export" }, previous, { asBytes: true }) };
  const { stock, ...data } = await loadReport(report, filters, { ...view, page: 1, pageSize: "all" }, previous);
  return { data };
};

/** previous: the last answer. Passing it pages the same result instead of making a new one. */
export const loadReport = async (report, filters, view, previous, signal) => {
  if (report.stock) {
    const stock = previous?.stock || await loadStock(filters, signal);
    return { ...stock, stock, ...viewTable({ ...stock, ...view, pageSize: view.pageSize === "all" ? 0 : view.pageSize }) };
  }
  const answer = await askSearch(report, filters, view, previous, { signal });
  return { ...answer, rows: answer.rows.map((values) => Object.fromEntries(answer.keys.map((key, index) => [key, values[index]]))) };
};
