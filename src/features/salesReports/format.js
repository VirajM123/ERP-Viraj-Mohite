const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const rupees = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rates = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const quantities = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });

export const NUMERIC = new Set(["money", "rate", "qty", "int", "percent", "serial"]);
export const isRight = (column) => NUMERIC.has(column.type) || column.type === "right";
export const showDate = (value) => (/^\d{4}-\d{2}-\d{2}/.test(value || "") ? value.slice(0, 10).split("-").reverse().join("/") : String(value ?? ""));
/** In a statement: the cells of a heading or total. row.bold names the side of a two-sided statement that is one. */
export const isStrong = (row, column) => Boolean(row.kind) || (row.bold ? !column.side || row.bold.includes(column.side) : false);
export const showNumber = (value) => quantities.format(value);

export const showCell = (column, value) => {
  if (value === null || value === undefined || value === "") return "";
  if (column.type === "date") return showDate(value);
  if (column.type === "month") { const [year, month] = String(value).split("-"); return MONTHS[Number(month) - 1] ? `${MONTHS[Number(month) - 1]} ${year}` : String(value); }
  if (typeof value !== "number") return String(value);
  if (column.type === "money") return rupees.format(value);
  if (column.type === "rate") return rates.format(value);
  if (column.type === "percent") return `${rupees.format(value)}%`;
  return quantities.format(value);
};

export const FILTER_LABELS = {
  companyCode: "Company", reportLevel: "Report Level", partyCodes: "Selected Parties", areaCodes: "Area", salesmanCodes: "Salesman", productCodes: "Products", productGroup: "Product Group", category: "Category", brand: "Brand",
  productWise: "Product Wise", billWiseSalesman: "Bill Wise Salesman", freeValueOn: "Free Value On", orderBy: "Order By", withCreditNote: "With Credit Note", showZeroSales: "Show Zero Sales", godownCode: "Godown", reportWith: "Report With", filter: "Show", stockWithFreeQty: "Sales Include Free Qty", fromDate: "From Date", toDate: "To Date",
};
export const ALL_LABELS = { companyCode: "All Companies", partyCodes: "All Parties", areaCodes: "All Areas", salesmanCodes: "All Salesmen", productCodes: "All Products", productGroup: "All Groups", category: "All Categories", brand: "All Brands", godownCode: "All Godowns" };

/** The filters that produced a result, in words: [{ name, label, text, full, items }]. */
export const describeFilters = (report, filters, lookups = {}) => {
  const nameOf = (name, code) => (lookups[name] || []).find((entry) => entry.code === code)?.name || code;
  const shown = report.filters.filter((name) => name !== "fromDate" && name !== "toDate").map((name) => {
    const value = filters[name];
    let full;
    if (Array.isArray(value)) full = value.length ? value.map((code) => `${nameOf(name, code)} (${code})`).join(", ") : ALL_LABELS[name];
    else if (report.options[name]) full = report.options[name].find((choice) => choice.value === value)?.label || "";
    else full = value ? nameOf(name, value) : ALL_LABELS[name];
    const text = Array.isArray(value) && value.length > 1 ? `${value.length} selected` : Array.isArray(value) && value.length ? nameOf(name, value[0]) : full;
    const items = Array.isArray(value) ? value.map((code) => ({ code, name: nameOf(name, code) })) : [];
    return { name, label: FILTER_LABELS[name], text, full, items };
  });
  const period = `${showDate(filters.fromDate)} to ${showDate(filters.toDate)}`;
  return [{ name: "period", label: "Period", text: period, full: period }, ...shown];
};

const signed = (value) => `${value < 0 ? "−" : "+"} ${rupees.format(Math.abs(value))}`;
/** From the product lines to the invoice total: [label, amount] pairs. */
export const bridgeLines = (data) => {
  const { bridge } = data;
  if (!bridge || data.partialBills) return [];
  return [
    ["Total of product lines (incl. GST)", bridge.lineNet], ["Less: Display", -bridge.display || 0], ["Less: Coupon", -bridge.coupon || 0], ["Add/Less", bridge.addLess], ["Round Off", bridge.roundOff],
    ...(bridge.unexplained ? [["Difference saved in the bills themselves", bridge.unexplained]] : []),
    ["Net amount of the invoices", bridge.net],
  ].filter(([, amount], index, list) => amount || index === 0 || index === list.length - 1);
};
export const bridgeText = (lines) => lines.map(([label, amount], index) => (index === 0 ? `${label} ${rupees.format(amount)}` : index === lines.length - 1 ? `= ${label} ${rupees.format(amount)}` : `${label.replace("Less: ", "")} ${signed(amount)}`)).join("  ");
