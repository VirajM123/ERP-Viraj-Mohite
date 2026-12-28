import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Phase 2 Stock Management UI remains scoped and preserves live workflows", () => {
  const stock = fs.readFileSync(path.join(root, "src", "StockManagement.jsx"), "utf8");
  const stockCss = fs.readFileSync(path.join(root, "src", "StockManagement.css"), "utf8");
  const preview = fs.readFileSync(path.join(root, "src", "features", "uiPreview", "FeaturePreview.jsx"), "utf8");
  const previewCss = fs.readFileSync(path.join(root, "src", "features", "uiPreview", "FeaturePreview.css"), "utf8");

  assert.match(stock, /stock-adjustment-entry-page/);
  assert.match(stock, /stock-out-entry-page|stock-in-entry-page|damage-adjustment-entry-page/);
  assert.match(stockCss, /\.stock-adjustment-entry-page/);
  assert.match(preview, /stock-reorder-page/);
  assert.match(preview, /stock-reconciliation-entry-page/);
  assert.match(preview, /stock-reconciliation-grid/);
  assert.match(previewCss, /\.stock-reconciliation-grid/);
  assert.doesNotMatch(previewCss, /(?:^|\n)\s*(?:input|select|button|table|th|td)\s*\{/);
});

test("Physical Stock Reconciliation plus and entry state open the entry view", () => {
  const dashboard = fs.readFileSync(path.join(root, "src", "Dashboard.jsx"), "utf8");
  const preview = fs.readFileSync(path.join(root, "src", "features", "uiPreview", "FeaturePreview.jsx"), "utf8");
  assert.match(dashboard, /requestFeaturePreview\(item, "entry"\)/);
  assert.match(preview, /useState\(view==="entry"\|\|view==="form"\?"entry":"list"\)/);
  assert.match(preview, /setCurrentView\(view==="entry"\|\|view==="form"\?"entry":"list"\)/);
});

test("Stock Management entry forms reuse ERP transaction shell dimensions", () => {
  const stock = fs.readFileSync(path.join(root, "src", "StockManagement.jsx"), "utf8");
  const stockCss = fs.readFileSync(path.join(root, "src", "StockManagement.css"), "utf8");
  const reconciliation = fs.readFileSync(path.join(root, "src", "features", "uiPreview", "FeaturePreview.jsx"), "utf8");
  assert.match(stock, /sales-billing-page stock-adjustment-page stock-adjustment-entry-page/);
  assert.match(stock, /purchase-billing-section purchase-header-section/);
  assert.match(stock, /purchase-billing-section purchase-product-section/);
  assert.match(stockCss, /\.stock-adjustment-entry-page\s*\{/);
  assert.match(stockCss, /sales-billing-page-header[\s\S]*?min-height:\s*44px/);
  assert.match(stockCss, /\.stock-adjustment-entry-page \.billing-product-table th/);
  assert.match(reconciliation, /purchase-billing-page purchase-invoice-compact native-feature-preview stock-reconciliation-entry-page/);
  assert.match(reconciliation, /Reconciliation Header/);
  assert.match(reconciliation, /Physical Stock Entry/);
  assert.match(reconciliation, /Reconciliation Summary/);
});

test("Stock entry lookups initialize independently for the authenticated firm", () => {
  const stock = fs.readFileSync(path.join(root, "src", "StockManagement.jsx"), "utf8");
  assert.match(stock, /if \(view !== "form"\) return undefined/);
  assert.match(stock, /secureFetch\(`\$\{API_URL\}\/companies\?/);
  assert.match(stock, /secureFetch\(`\$\{API_URL\}\/godowns\?/);
  assert.match(stock, /secureFetch\(`\$\{API_URL\}\/products\/lookup\?/);
  assert.match(stock, /localStorage\.getItem\("firmId"\) === tenantFirmId/);
  assert.match(stock, /Promise\.all\(\[/);
  assert.match(stock, /Unable to load Company masters/);
  assert.match(stock, /Unable to load Godown masters/);
  assert.match(stock, /Unable to load Product masters/);
  assert.match(stock, /setMasterRetry/);
});

test("Stock adjustments preserve one voucher row with all linked product lines", () => {
  const stock = fs.readFileSync(path.join(root, "src", "StockManagement.jsx"), "utf8");
  const server = fs.readFileSync(path.join(root, "backend", "server.js"), "utf8");
  assert.match(stock, /voucherRequestId/);
  assert.match(stock, /result\.lines/);
  assert.match(stock, /LineCount/);
  assert.match(server, /T_StockAdjustmentVoucher/);
  assert.match(server, /VoucherId/);
  assert.match(server, /LineCount/);
  assert.doesNotMatch(server, /\{\ \$unwind: \{ path: "\$Lines"/);
  assert.match(server, /Stock voucher cancelled and all product balances restored/);
  assert.match(stock, /const isProductLevelList = false/);
  assert.match(stock, /const adjustmentListRows = adjustments\.map/);
  assert.match(stock, /key: voucherId/);
  assert.match(stock, /data-voucher-id=\{row\._id \|\| row\.VoucherId\}/);
  assert.match(stock, /Voucher actions \(all lines\)/);
  assert.match(stock, /Cancel the entire \$\{title\} voucher/);
  assert.match(stock, /confirmText: "Cancel Voucher"/);
  assert.match(stock, /Record saved successfully\./);
  assert.match(stock, /saveFailureAlert/);
});

test("Lookup cache is namespaced by the active distributor and firm", () => {
  const client = fs.readFileSync(path.join(root, "src", "api", "client.js"), "utf8");
  assert.match(client, /const distributorId = window\.localStorage\?\.getItem\("distributorId"\)/);
  assert.match(client, /const firmId = window\.localStorage\?\.getItem\("firmId"\)/);
  assert.match(client, /JSON\.stringify\(\[distributorId, firmId, url\.toString\(\)\]\)/);
});

test("Reorder and reconciliation suppress duplicate loads and reject stale firm responses", () => {
  const preview = fs.readFileSync(path.join(root, "src", "features", "uiPreview", "FeaturePreview.jsx"), "utf8");
  assert.match(preview, /function ReorderPlanning\(\{ view, distributorId, firmId \}\)/);
  assert.match(preview, /function PhysicalStockReconciliation\(\{ view, distributorId, firmId \}\)/);
  assert.equal((preview.match(/loadRequestRef\.current\?\.scope===scope/g) || []).length, 1);
  assert.equal((preview.match(/lookupRequestRef\.current\?\.scope===scope/g) || []).length, 1);
  assert.equal((preview.match(/localStorage\.getItem\("firmId"\)!==firmId/g) || []).length, 2);
  assert.match(preview, /ReorderPlanning key=\{`\$\{feature\}-\$\{view\}`\} view=\{view\} distributorId=\{distributorId\} firmId=\{firmId\}/);
  assert.match(preview, /PhysicalStockReconciliation key=\{`\$\{feature\}-\$\{view\}`\} view=\{view\} distributorId=\{distributorId\} firmId=\{firmId\}/);
  assert.match(preview, /saveInFlightRef=useRef\(false\)/);
  assert.match(preview, /Record saved successfully\./);
});

test("Physical reconciliation invalidates snapshots when stock identity changes", () => {
  const preview = fs.readFileSync(path.join(root, "src", "features", "uiPreview", "FeaturePreview.jsx"), "utf8");
  assert.match(preview, /const snapshotRequestRef=useRef\(0\)/);
  assert.match(preview, /request===snapshotRequestRef\.current&&scope===snapshotScopeRef\.current/);
  assert.match(preview, /requestStockIdentityChange\(event\.target\.value,godownCode\)/);
  assert.match(preview, /requestStockIdentityChange\(companyCode,event\.target\.value\)/);
  assert.match(preview, /snapshotScopeRef\.current=JSON\.stringify\(\[distributorId,firmId,"",""\]\)/);
});

test("Physical reconciliation collapses selectors and defaults to a full-height 50-row grid", () => {
  const preview = fs.readFileSync(path.join(root, "src", "features", "uiPreview", "FeaturePreview.jsx"), "utf8");
  const previewCss = fs.readFileSync(path.join(root, "src", "features", "uiPreview", "FeaturePreview.css"), "utf8");
  assert.match(preview, /const \[gridPageSize,setGridPageSize\]=useState\(50\)/);
  assert.match(preview, /setSelectionExpanded\(false\);setGridPage\(1\)/);
  assert.match(preview, /data-testid="reconciliation-selection-summary"/);
  assert.match(preview, /filteredGridLines\.slice\(\(currentGridPage-1\)\*gridPageSize,currentGridPage\*gridPageSize\)/);
  assert.match(preview, /aria-label="Filter reconciliation products"/);
  assert.match(preview, /aria-label="Sort reconciliation products"/);
  assert.match(preview, /aria-label="Toggle sort direction"/);
  assert.match(preview, /Save Draft/);
  assert.match(preview, /"Save"\}/);
  assert.match(previewCss, /\.stock-reconciliation-entry-section \.stock-reconciliation-grid-scroll\s*\{[^}]*flex:\s*1 1 auto/s);
});

test("Credit Note bill loads its original salesman without clearing lines on salesman changes", () => {
  const dashboard = fs.readFileSync(path.join(root, "src", "Dashboard.jsx"), "utf8");
  const billLoaderStart = dashboard.indexOf("const loadSalesBillForCreditNote = useCallback");
  const salesmanHandlerStart = dashboard.indexOf("const handleCreditNoteInputChange");
  const addCreditItemStart = dashboard.indexOf("const addCreditNoteItem", salesmanHandlerStart);
  const billLoaderEnd = dashboard.indexOf("const creditNoteSaveInFlight", billLoaderStart);
  const billLoader = dashboard.slice(billLoaderStart, billLoaderEnd);
  const salesmanHandler = dashboard.slice(salesmanHandlerStart, addCreditItemStart);
  assert.ok(billLoaderStart >= 0 && billLoaderEnd > billLoaderStart && addCreditItemStart > salesmanHandlerStart);
  assert.match(billLoader, /salesman:\s*resolvedSalesmanValue/);
  assert.match(billLoader, /salesmanCode:\s*resolvedSalesmanCode/);
  assert.match(billLoader, /originalSalesmanCode/);
  assert.match(billLoader, /originalSalesmanName/);
  assert.match(salesmanHandler, /if \(name === "salesman"\)/);
  assert.match(salesmanHandler, /salesmanCode:\s*selectedSalesman\?\.salesmanCode/);
  const conditionalClearIndex = salesmanHandler.indexOf('name === "billSeries"');
  const clearRowsIndex = salesmanHandler.indexOf("setCreditNoteItems([])");
  assert.ok(conditionalClearIndex >= 0 && clearRowsIndex > conditionalClearIndex);
  assert.doesNotMatch(salesmanHandler.slice(0, conditionalClearIndex), /setCreditNoteItems\(\[\]\)/);
});
