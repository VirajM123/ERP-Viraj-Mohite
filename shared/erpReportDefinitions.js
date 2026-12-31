// One description of every report outside Sales Reports, read by both the server
// and the screen, so a filter cannot be offered on one side and ignored on the other.
const option = (value, label) => ({ value, label });
const no = option("no", "No"); const yes = option("yes", "Yes");
const PURCHASE = [["REPORTS", "PURCHASE_REPORT"]]; const STOCK = [["REPORTS", "STOCK_REPORT"]]; const DUES = [["REPORTS", "OUTSTANDING_REPORT"]];
const BOOKS = [["REPORTS", "FINANCIAL_REPORT"]]; const GST = [["REPORTS", "GST_REPORTS"]]; const PARTY = [["REPORTS", "PARTY_WISE_SALES"]];
const period = ["fromDate", "toDate"];
const returns = { withDebitNote: [no, yes] };
const buying = ["companyCode", "supplierCodes", "withDebitNote", ...period];
const stockShow = [option("all", "All"), option("inStock", "With stock"), option("zero", "Zero stock"), option("negative", "Negative stock")];
const registered = [option("all", "All"), option("registered", "Registered"), option("unregistered", "Unregistered")];
const ageBy = [option("due", "Due date"), option("bill", "Bill date")];
const receiptMode = [option("all", "All"), option("cash", "Cash"), option("cheque", "Cheque"), option("online", "Online / bank transfer")];
const adjustmentTypes = [option("all", "All"), option("IN", "Stock In"), option("OUT", "Stock Out"), option("DAMAGE_IN", "Self Damage"), option("DAMAGE_OUT", "Damage Stock Out")];
const master = (slug, title, permissions, filters = ["active"]) => ({ slug, title, category: "Product and Master Data", permissions, filters, options: filters.includes("active") ? { active: [option("all", "All"), option("active", "Active"), option("inactive", "Inactive")] } : {} });

// The first choice of every option is its default. required: single values without which the report has no meaning.
export const ERP_REPORTS = [
  // --- Purchase Reports ---
  { slug: "purchase-bill-wise", title: "Company/Bill Wise Purchase Report", category: "Purchase Reports", permissions: PURCHASE, filters: ["companyCode", "supplierCodes", "productCodes", "godownCode", "withDebitNote", ...period], options: returns },
  { slug: "purchase-company-wise", title: "Company Wise Purchase Report", category: "Purchase Reports", permissions: PURCHASE, filters: ["companyCode", "reportLevel", "supplierCodes", "godownCode", "withDebitNote", ...period],
    options: { reportLevel: [option("company", "Company"), option("supplier", "Company and supplier"), option("product", "Company and product"), option("details", "Details (bill lines)")], ...returns } },
  { slug: "purchase-product-wise", title: "Product Wise Purchase Report", category: "Purchase Reports", permissions: PURCHASE, filters: ["companyCode", "reportLevel", "productCodes", "supplierCodes", "godownCode", "withDebitNote", ...period],
    options: { reportLevel: [option("product", "Product"), option("batch", "Product, batch and rate"), option("details", "Details (bill lines)")], ...returns } },
  { slug: "purchase-register", title: "Purchase Register / Supplier Invoice Register", category: "Purchase Reports", permissions: PURCHASE, filters: ["companyCode", "supplierCodes", "godownCode", "withDebitNote", ...period], options: returns },
  { slug: "purchase-summary", title: "Purchase Summary Report", category: "Purchase Reports", permissions: PURCHASE, filters: ["companyCode", "summaryBy", "supplierCodes", "withDebitNote", ...period], options: { summaryBy: [option("month", "Month"), option("date", "Day")], ...returns } },
  { slug: "purchase-supplier-wise", title: "Supplier Wise Purchase Report", category: "Purchase Reports", permissions: PURCHASE, filters: buying, options: returns },
  { slug: "purchase-company-supplier", title: "Purchase by Company and Supplier Report", category: "Purchase Reports", permissions: PURCHASE, filters: buying, options: returns },
  { slug: "purchase-rate", title: "Purchase Rate / Last Purchase Rate Report", category: "Purchase Reports", permissions: PURCHASE, filters: ["companyCode", "reportLevel", "productCodes", "supplierCodes", "asOnDate"], options: { reportLevel: [option("batch", "Product and batch"), option("product", "Product")] } },
  { slug: "purchase-return-register", title: "Purchase Return / Debit Note Register", category: "Purchase Reports", permissions: PURCHASE, filters: ["companyCode", "supplierCodes", ...period], options: {} },
  { slug: "purchase-return-analysis", title: "Purchase Return Analysis by Product and Supplier", category: "Purchase Reports", permissions: PURCHASE, filters: ["companyCode", "supplierCodes", "productCodes", ...period], options: {} },
  // --- Load Reports ---
  ...[["load-bill-summary", "Load Wise Bill Summary"], ["load-collection", "Loading Wise Collection"], ["load-cancel", "Load Wise Cancel Report"]].map(([slug, title]) => ({ slug, title, category: "Load Reports", permissions: PARTY, filters: ["loadSeries", "loadNo", ...period], options: {} })),
  // --- Inventory and Stock ---
  { slug: "current-stock", title: "Current Stock Report", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "reportLevel", "godownCode", "productCodes", "show"], options: { reportLevel: [option("batch", "Batch wise"), option("product", "Product wise")], show: stockShow } },
  { slug: "stock-as-on", title: "As On Date Stock Report", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "reportLevel", "godownCode", "productCodes", "show", "asOnDate"], options: { reportLevel: [option("batch", "Batch wise"), option("product", "Product wise")], show: stockShow } },
  { slug: "damage-stock", title: "Damage Stock Report", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "godownCode", "productCodes", "show"], options: { show: stockShow } },
  { slug: "product-ledger", title: "Product Ledger", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "productCode", "godownCode", ...period], options: {}, required: ["productCode"] },
  { slug: "stock-movement", title: "Stock Movement Ledger", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "godownCode", "productCodes", "entryType", ...period], options: { entryType: [option("all", "All"), option("IN", "Stock in"), option("OUT", "Stock out")] } },
  { slug: "stock-valuation", title: "Stock Valuation Report", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "reportLevel", "godownCode", "productCodes"], options: { reportLevel: [option("product", "Product wise"), option("company", "Company wise"), option("batch", "Batch wise")] } },
  { slug: "godown-stock", title: "Godown Wise Stock Report", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "godownCode", "productCodes", "show"], options: { show: stockShow } },
  { slug: "batch-stock", title: "Batch Wise Stock Report", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "godownCode", "productCodes", "show"], options: { show: stockShow } },
  { slug: "near-expiry", title: "Near-Expiry Stock Report", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "godownCode", "productCodes", "expiryDays"], options: {} },
  { slug: "expired-stock", title: "Expired Stock Report", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "godownCode", "productCodes"], options: {} },
  { slug: "reorder-stock", title: "Reorder / Minimum Stock Report", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "productCodes", "reorderShow"], options: { reorderShow: [option("below", "At or below the level"), option("all", "All products with a level")] } },
  { slug: "stock-adjustments", title: "Stock Adjustment Register", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "godownCode", "productCodes", "adjustmentType", ...period], options: { adjustmentType: adjustmentTypes } },
  { slug: "batch-expiry", title: "Batch and Expiry Master List", category: "Inventory and Stock", permissions: STOCK, filters: ["companyCode", "godownCode", "productCodes"], options: {} },
  // --- Customers and Receivables ---
  { slug: "party-ledger", title: "Party Ledger", category: "Customers and Receivables", permissions: BOOKS, accounts: "party", filters: ["accountCode", ...period], options: {}, required: ["accountCode"] },
  { slug: "credit-control", title: "Credit Control Report", category: "Customers and Receivables", permissions: [["REPORTS", "CREDIT_CONTROL"]], filters: ["partyCodes", "areaCodes", "creditShow"], options: { creditShow: [option("all", "All customers"), option("problem", "Blocked or over a limit"), option("open", "With an outstanding amount")] } },
  { slug: "party-outstanding", title: "Party Outstanding Report", category: "Customers and Receivables", permissions: DUES, accounts: "party", filters: ["partyKind", "accountCodes", "asOnDate"], options: { partyKind: [option("all", "Customers and suppliers"), option("customer", "Customers"), option("supplier", "Suppliers")] } },
  { slug: "customer-ageing", title: "Customer Ageing Report", category: "Customers and Receivables", permissions: DUES, filters: ["companyCode", "partyCodes", "areaCodes", "salesmanCodes", "ageBy", "asOnDate"], options: { ageBy } },
  { slug: "bill-outstanding", title: "Bill Wise Outstanding Report", category: "Customers and Receivables", permissions: DUES, filters: ["companyCode", "partyCodes", "areaCodes", "salesmanCodes", "ageBy", "asOnDate"], options: { ageBy } },
  { slug: "customer-statement", title: "Customer Statement of Account", category: "Customers and Receivables", permissions: BOOKS, accounts: "customer", filters: ["accountCode", ...period], options: {}, required: ["accountCode"] },
  { slug: "salesman-collection", title: "Collection by Salesman Report", category: "Customers and Receivables", permissions: DUES, filters: ["salesmanCodes", "receiptMode", ...period], options: { receiptMode } },
  { slug: "receipt-allocation", title: "Receipt Allocation and Unallocated Receipt Report", category: "Customers and Receivables", permissions: DUES, filters: ["partyCodes", "salesmanCodes", "allocationShow", ...period], options: { allocationShow: [option("all", "All"), option("allocated", "Allocated"), option("unallocated", "Unallocated")] } },
  { slug: "collection-register", title: "Collection Register", category: "Customers and Receivables", permissions: DUES, filters: ["partyCodes", "salesmanCodes", "receiptMode", ...period], options: { receiptMode } },
  // --- Suppliers and Payables ---
  { slug: "supplier-outstanding", title: "Supplier Outstanding Report", category: "Suppliers and Payables", permissions: DUES, filters: ["companyCode", "supplierCodes", "asOnDate"], options: {} },
  { slug: "bill-payables", title: "Bill Wise Payables Report", category: "Suppliers and Payables", permissions: DUES, filters: ["companyCode", "supplierCodes", "asOnDate"], options: {} },
  { slug: "supplier-debit-notes", title: "Supplier Debit Note Register", category: "Suppliers and Payables", permissions: PURCHASE, filters: ["companyCode", "supplierCodes", ...period], options: {} },
  { slug: "supplier-statement", title: "Supplier Statement of Account", category: "Suppliers and Payables", permissions: BOOKS, accounts: "supplier", filters: ["accountCode", ...period], options: {}, required: ["accountCode"] },
  // --- GST and Tax ---
  { slug: "gst-sales", title: "Sales GST Register", category: "GST and Tax", permissions: GST, filters: ["companyCode", "partyCodes", "registration", "billType", "series", ...period], options: { registration: registered, billType: [option("all", "All"), option("cash", "Cash"), option("credit", "Credit")] } },
  { slug: "gst-purchase", title: "Purchase GST Register", category: "GST and Tax", permissions: GST, filters: ["companyCode", "supplierCodes", "registration", "series", ...period], options: { registration: registered } },
  { slug: "gst-credit-notes", title: "CRN GST Register", category: "GST and Tax", permissions: GST, filters: ["companyCode", "partyCodes", "registration", "series", ...period], options: { registration: registered } },
  { slug: "gst-summary", title: "GST Summary", category: "GST and Tax", permissions: GST, filters: ["companyCode", "registration", ...period], options: { registration: registered } },
  { slug: "gstr1", title: "GSTR1 Report", category: "GST and Tax", permissions: GST, filters: ["section", "withDamage", ...period], options: { section: [["B2B", "B2B"], ["B2CL", "B2C Large"], ["B2CS", "B2C Small"], ["Cdnr", "Credit notes, registered"], ["Cdnur", "Credit notes, unregistered"], ["HSN", "HSN summary"], ["Docs", "Documents issued"], ["HSNR", "HSN, registered"], ["HSNU", "HSN, unregistered"]].map(([value, label]) => option(value, label)), withDamage: [yes, no] } },
  { slug: "e-invoice", title: "E-Invoice Register and IRN Status", category: "GST and Tax", permissions: GST, filters: ["companyCode", "partyCodes", "irnStatus", ...period], options: { irnStatus: [option("all", "All"), option("done", "Generated"), option("pending", "Pending")] } },
  { slug: "eway-bill", title: "E-Way Bill Register and Status", category: "GST and Tax", permissions: GST, filters: ["companyCode", "partyCodes", "ewayStatus", ...period], options: { ewayStatus: [option("all", "All"), option("done", "Generated"), option("pending", "Not generated")] } },
  // --- Financial and Accounting ---
  { slug: "general-ledger", title: "General Ledger", category: "Financial and Accounting", permissions: BOOKS, accounts: "all", filters: ["accountCodes", ...period], options: {} },
  { slug: "account-ledger", title: "Account Ledger", category: "Financial and Accounting", permissions: BOOKS, accounts: "all", filters: ["accountCode", ...period], options: {}, required: ["accountCode"] },
  { slug: "trial-balance", title: "Trial Balance", category: "Financial and Accounting", permissions: BOOKS, filters: ["asOnDate"], options: {} },
  { slug: "cash-book", title: "Cash Book", category: "Financial and Accounting", permissions: BOOKS, accounts: "cash", filters: ["accountCodes", ...period], options: {} },
  { slug: "bank-book", title: "Bank Book", category: "Financial and Accounting", permissions: BOOKS, accounts: "bank", filters: ["accountCodes", ...period], options: {} },
  { slug: "day-book", title: "Day Book", category: "Financial and Accounting", permissions: BOOKS, filters: ["voucherType", ...period], options: { voucherType: [["all", "All"], ["SALES", "Sales"], ["PURCHASE", "Purchase"], ["CREDIT_NOTE", "Credit note"], ["DEBIT_NOTE", "Debit note"], ["RECEIPT", "Receipt"], ["PAYMENT", "Payment"], ["CHEQUE_BOUNCE", "Cheque bounce"], ["JOURNAL_VOUCHER", "Journal"], ["CONTRA", "Contra"], ["PHYSICAL_STOCK_RECONCILIATION", "Physical stock reconciliation"], ["OPENING_BALANCE", "Opening balance"]].map(([value, label]) => option(value, label)) } },
  { slug: "profit-loss", title: "Profit & Loss", category: "Financial and Accounting", permissions: BOOKS, filters: [...period], options: {} },
  { slug: "bill-profit", title: "Bill Wise Profit", category: "Financial and Accounting", permissions: BOOKS, filters: ["companyCode", "reportLevel", "partyCodes", "areaCodes", "salesmanCodes", "withCreditNote", ...period], options: { reportLevel: [option("bill", "Bill"), option("lines", "Bill lines (products)")], withCreditNote: [yes, no] } },
  { slug: "balance-sheet", title: "Balance Sheet", category: "Financial and Accounting", permissions: BOOKS, filters: ["reportLevel", "asOnDate"], options: { reportLevel: [option("groups", "Customers in one line"), option("accounts", "Every account")] } },
  { slug: "journal-register", title: "Journal Voucher Register", category: "Financial and Accounting", permissions: BOOKS, filters: ["reportLevel", ...period], options: { reportLevel: [option("voucher", "Voucher"), option("lines", "Voucher lines")] } },
  // --- Banking and Cheques ---
  { slug: "find-cheque", title: "Find Cheque Details", category: "Banking and Cheques", permissions: PARTY, filters: ["chequeNo"], options: {}, required: ["chequeNo"] },
  // --- Distribution and Delivery ---
  { slug: "load-dispatch", title: "Load / Dispatch Register", category: "Distribution and Delivery", permissions: [["SALES", "CREATE_LOAD"]], filters: ["companyCode", "loadSeries", "loadNo", ...period], options: {} },
  { slug: "load-settlement", title: "Load Settlement Summary", category: "Distribution and Delivery", permissions: [["SALES", "SETTLE_LOAD"]], filters: ["loadSeries", "loadNo", ...period], options: {} },
  { slug: "load-settlement-collection", title: "Load Settlement and Collection Summary", category: "Distribution and Delivery", permissions: [["SALES", "SETTLE_LOAD"]], filters: ["loadSeries", "loadNo", ...period], options: {} },
  // --- Product and Master Data ---
  master("product-list", "Product / Item List", [["MASTER", "PRODUCT"]], ["companyCode", "active"]),
  master("price-list", "Product Price List", [["MASTER", "PRODUCT"]], ["companyCode", "godownCode", "productCodes"]),
  master("inactive-masters", "Inactive / Blocked Master Records", [["MASTER", "PRODUCT"], ["MASTER", "ACCOUNT"], ["MASTER", "OTHER_ACCOUNT"]], []),
  master("customer-list", "Customer / Party List", [["MASTER", "ACCOUNT"]], ["areaCodes", "active"]),
  master("supplier-list", "Supplier List", [["MASTER", "OTHER_ACCOUNT"]]),
  master("company-list", "Company List", [["MASTER", "COMPANY"]]),
  master("area-list", "Area List", [["MASTER", "AREA"]]),
  master("salesman-list", "Salesman List", [["MASTER", "SALESMAN"]]),
  master("godown-list", "Godown List", [["MASTER", "GODOWN"]]),
  // --- Administration ---
  { slug: "permission-audit", title: "Permission Audit Report", category: "Administration", permissions: [["REPORTS", "PERMISSION_AUDIT"]], filters: ["userCodes", "moduleName"], options: {} },
  { slug: "audit-trail", title: "Audit Trail Report", category: "Administration", permissions: [["REPORTS", "AUDIT_TRAIL"]], filters: ["userCodes", "entityType", "auditAction", ...period], options: {} },
  { slug: "dashboard-reconciliation", title: "Dashboard Reconciliation", category: "Administration", permissions: [], filters: ["asOnDate"], options: {} },
];

export const erpReportBySlug = (slug) => ERP_REPORTS.find((report) => report.slug === slug);
export const erpReportByTitle = (title) => ERP_REPORTS.find((report) => report.title === title);
export const ERP_LISTS = ["supplierCodes", "partyCodes", "productCodes", "salesmanCodes", "areaCodes", "accountCodes", "userCodes"];
export const ERP_DATES = ["fromDate", "toDate", "asOnDate"];
/** Single values chosen from a list that the server sends. */
export const ERP_CHOICES = ["companyCode", "godownCode", "loadSeries", "series", "entityType", "auditAction", "moduleName"];
export const ERP_LABELS = {
  companyCode: "Company", reportLevel: "Report Level", supplierCodes: "Suppliers", partyCodes: "Selected Parties", productCodes: "Products", productCode: "Product", salesmanCodes: "Salesman", areaCodes: "Area", accountCode: "Account", accountCodes: "Accounts", godownCode: "Godown",
  withDebitNote: "With Debit Note", withCreditNote: "With Credit Note", summaryBy: "Summary By", fromDate: "From Date", toDate: "To Date", asOnDate: "As On Date", loadSeries: "Load Series", loadNo: "Load No.", show: "Show", entryType: "Entry Type", expiryDays: "Expiring Within (days)", reorderShow: "Show", adjustmentType: "Adjustment Type",
  creditShow: "Show", partyKind: "Party Type", ageBy: "Age By", receiptMode: "Received By", allocationShow: "Show", registration: "GST Registration", billType: "Bill Type", series: "Series", section: "GSTR1 Section", withDamage: "With Damage", irnStatus: "IRN Status", ewayStatus: "E-Way Status",
  voucherType: "Voucher Type", chequeNo: "Cheque No.", active: "Status", userCodes: "Users", moduleName: "Module", entityType: "Record Type", auditAction: "Action",
};
export const ERP_ALL = {
  companyCode: "All Companies", supplierCodes: "All Suppliers", partyCodes: "All Parties", productCodes: "All Products", salesmanCodes: "All Salesmen", areaCodes: "All Areas", accountCodes: "All Accounts", godownCode: "All Godowns", loadSeries: "All Series", series: "All Series",
  userCodes: "All Users", moduleName: "All Modules", entityType: "All Types", auditAction: "All Actions", loadNo: "All", productCode: "Choose a product", accountCode: "Choose an account",
};

export const defaultErpFilters = (report, today) => {
  const [year, month] = today.split("-").map(Number); const values = {};
  for (const name of report.filters) {
    if (ERP_LISTS.includes(name)) values[name] = [];
    else if (report.options[name]) values[name] = report.options[name][0].value;
    else if (name === "fromDate") values[name] = `${month < 4 ? year - 1 : year}-04-01`;
    else if (name === "toDate" || name === "asOnDate") values[name] = today;
    else values[name] = name === "expiryDays" ? "90" : "";
  }
  return values;
};

const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

/** What stops this report from being generated, in words; "" when nothing does. */
export const erpFilterProblem = (report, filters) => {
  for (const name of report.required || []) if (!filters[name]) return `${name === "chequeNo" ? "Enter" : "Choose"} ${{ productCode: "a product", accountCode: "an account", chequeNo: "the cheque number" }[name]}.`;
  if (report.filters.includes("fromDate")) {
    if (!filters.fromDate || !filters.toDate) return "Enter From Date and To Date.";
    if (!isDate(filters.fromDate) || !isDate(filters.toDate)) return "Enter a valid date range.";
    if (filters.fromDate > filters.toDate) return "From Date cannot be later than To Date.";
  }
  if (report.filters.includes("asOnDate") && !isDate(filters.asOnDate || "")) return "Enter As On Date.";
  if (filters.loadNo && !/^\d{1,9}$/.test(filters.loadNo)) return "Load No. must be a number.";
  if (report.filters.includes("expiryDays") && !/^\d{1,4}$/.test(filters.expiryDays)) return "Enter the number of days, up to 9999.";
  return "";
};

/** Keeps only the filters this report has. Returns { filters } or { error }. */
export const readErpFilters = (report, input = {}) => {
  const filters = {};
  for (const name of report.filters) {
    if (ERP_LISTS.includes(name)) {
      if (input[name] !== undefined && !Array.isArray(input[name])) return { error: "The selected list is not valid." };
      if (input[name]?.length > 20_000) return { error: "Too many values are selected. Choose All instead." };
      filters[name] = [...new Set((input[name] || []).map((code) => String(code).trim()).filter(Boolean))];
      continue;
    }
    if (input[name] !== undefined && input[name] !== null && typeof input[name] === "object") return { error: `${ERP_LABELS[name]} is not valid.` };
    const value = String(input[name] ?? "").trim().slice(0, 200); const choices = report.options[name];
    if (choices && value && !choices.some((choice) => choice.value === value)) return { error: `Choose a valid value for ${ERP_LABELS[name]}.` };
    filters[name] = choices ? value || choices[0].value : value;
  }
  const error = erpFilterProblem(report, filters);
  return error ? { error } : { filters };
};
