// One description of every Sales Report, read by both the server and the screen,
// so a filter cannot be offered on one side and ignored on the other.
const option = (value, label) => ({ value, label });
const yesNo = [option("no", "No"), option("yes", "Yes")];
const PARTY = "PARTY_WISE_SALES";
const PRODUCT = "PRODUCT_WISE_SALES";

const period = ["fromDate", "toDate"];
const invoiceFilters = ["companyCode", "areaCodes", "salesmanCodes", "partyCodes", "withCreditNote", ...period];
const byParty = [option("partyName", "Party name"), option("partyCode", "Party code"), option("netDesc", "Net amount (high to low)")];
const byProduct = [option("productName", "Product name"), option("productCode", "Product code"), option("grossDesc", "Gross amount (high to low)"), option("netDesc", "Net amount (high to low)"), option("qtyDesc", "Quantity (high to low)")];

// netOfReturns: these reports have always shown sales after returns, so With Credit Note starts as Yes.
// The first choice of every option is its default.
export const SALES_REPORTS = [
  { slug: "party-wise", title: "Party Wise Sales Report", permission: PARTY,
    filters: ["companyCode", "reportLevel", "partyCodes", "areaCodes", "salesmanCodes", "productWise", "orderBy", "withCreditNote", ...period],
    options: { reportLevel: [option("salesSummary", "Sales summary"), option("salesDetails", "Sales details"), option("selectedParty", "Selected party wise")], productWise: yesNo, orderBy: [...byParty, option("billDate", "Bill date"), option("productName", "Product name")] } },
  { slug: "all-party", title: "All Party Wise Sales Report", permission: PARTY,
    filters: ["companyCode", "reportLevel", "areaCodes", "salesmanCodes", "productWise", "billWiseSalesman", "freeValueOn", "orderBy", "withCreditNote", ...period],
    options: { reportLevel: [option("salesSummary", "Sales summary"), option("salesDetails", "Sales details")], productWise: yesNo, billWiseSalesman: yesNo, freeValueOn: [option("PRate", "Purchase rate"), option("SRate", "Sales rate"), option("MRP", "MRP")], orderBy: [...byParty, option("billDate", "Bill date"), option("productName", "Product name")] } },
  { slug: "product-wise", title: "Product Wise Sales Report", permission: PRODUCT,
    filters: ["companyCode", "productCodes", "areaCodes", "salesmanCodes", "orderBy", "withCreditNote", "showZeroSales", ...period],
    options: { orderBy: byProduct, showZeroSales: yesNo } },
  { slug: "all-product", title: "All Product Wise Sales Report", permission: PRODUCT,
    filters: ["companyCode", "productGroup", "category", "brand", "areaCodes", "salesmanCodes", "reportLevel", "billWiseSalesman", "orderBy", "withCreditNote", "showZeroSales", ...period],
    options: { reportLevel: [option("units", "Units (product, batch and rate)"), option("amount", "Amount (product)"), option("details", "Details (invoice lines)")], billWiseSalesman: yesNo, orderBy: [...byProduct, option("rateDesc", "Rate (high to low)")], showZeroSales: yesNo } },
  { slug: "stock-and-sales", title: "Stock And Sales Report", permission: PRODUCT, stock: true,
    filters: ["companyCode", "reportLevel", "godownCode", "reportWith", "filter", "orderBy", "stockWithFreeQty", ...period],
    options: { reportLevel: [option("unit", "Unit wise"), option("product", "Product wise"), option("company", "Company wise")], reportWith: [option("summary", "Summary"), option("details", "Detailed (godown wise)")], filter: [option("all", "All"), option("stock", "With stock"), option("sales", "With sales"), option("zeroStock", "Zero stock"), option("noSales", "No sales")], stockWithFreeQty: yesNo, orderBy: [option("productName", "Product name"), option("productCode", "Product code"), option("companyName", "Company name"), option("stockQty", "Stock quantity"), option("salesQty", "Sales quantity")] } },
  { slug: "sales-register", netOfReturns: true, title: "Sales Register / Invoice Register", permission: PARTY, filters: invoiceFilters, options: {} },
  { slug: "sales-summary", netOfReturns: true, title: "Sales Summary Report", permission: PARTY, filters: invoiceFilters, options: {} },
  { slug: "daily-sales", netOfReturns: true, title: "Daily Sales Report", permission: PARTY, filters: invoiceFilters, options: {} },
  { slug: "monthly-sales", netOfReturns: true, title: "Monthly Sales Comparison Report", permission: PARTY, filters: invoiceFilters, options: {} },
  { slug: "salesman-sales", netOfReturns: true, title: "Salesman Wise Sales Report", permission: PARTY, filters: invoiceFilters, options: {} },
  { slug: "area-sales", netOfReturns: true, title: "Area / Route Wise Sales Report", permission: PARTY, filters: invoiceFilters, options: {} },
  { slug: "company-sales", netOfReturns: true, title: "Company Wise Sales Report", permission: PARTY, filters: invoiceFilters, options: {} },
  { slug: "counter-sales", netOfReturns: true, title: "Counter Sales Summary", permission: PARTY, filters: ["companyCode", "partyCodes", "withCreditNote", ...period], options: {} },
  { slug: "return-register", title: "Sales Return / Credit Note Register", permission: PARTY, filters: ["companyCode", "areaCodes", "salesmanCodes", "partyCodes", ...period], options: {} },
  { slug: "return-analysis", title: "Sales Return Analysis by Product and Customer", permission: PARTY, filters: ["companyCode", "areaCodes", "salesmanCodes", "partyCodes", "productCodes", ...period], options: {} },
  { slug: "top-products", title: "Top Selling Products Report", permission: PRODUCT, filters: ["companyCode", "areaCodes", "salesmanCodes", "productCodes", ...period], options: {} },
].map((report) => ({ ...report, options: { ...report.options, ...(report.filters.includes("withCreditNote") ? { withCreditNote: report.netOfReturns ? [...yesNo].reverse() : yesNo } : {}) } }));

export const salesReportBySlug = (slug) => SALES_REPORTS.find((report) => report.slug === slug);
export const salesReportByTitle = (title) => SALES_REPORTS.find((report) => report.title === title);
export const LIST_FILTERS = ["partyCodes", "areaCodes", "salesmanCodes", "productCodes"];

export const defaultSalesFilters = (report, today) => {
  const [year, month] = today.split("-").map(Number);
  const values = { fromDate: `${month < 4 ? year - 1 : year}-04-01`, toDate: today };
  for (const name of report.filters) {
    if (LIST_FILTERS.includes(name)) values[name] = [];
    else if (report.options[name]) values[name] = report.options[name][0].value;
    else if (!values[name]) values[name] = "";
  }
  return values;
};

const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

/** Keeps only the filters this report has. Returns { filters } or { error }. */
export const readSalesFilters = (report, input = {}) => {
  const filters = {};
  for (const name of report.filters) {
    if (LIST_FILTERS.includes(name)) {
      if (input[name] !== undefined && !Array.isArray(input[name])) return { error: "The selected list is not valid." };
      filters[name] = [...new Set((input[name] || []).map((code) => String(code).trim()).filter(Boolean))];
    } else {
      const value = String(input[name] ?? "").trim();
      const choices = report.options[name];
      if (choices && value && !choices.some((choice) => choice.value === value)) return { error: `Choose a valid value for ${name}.` };
      filters[name] = choices ? value || choices[0].value : value;
    }
  }
  if (!filters.fromDate || !filters.toDate) return { error: "From Date and To Date are required." };
  if (!isDate(filters.fromDate) || !isDate(filters.toDate)) return { error: "Enter a valid date range." };
  if (filters.fromDate > filters.toDate) return { error: "From Date cannot be later than To Date." };
  if (filters.reportLevel === "selectedParty" && !filters.partyCodes.length) return { error: "Select at least one party for this report level." };
  return { filters };
};
