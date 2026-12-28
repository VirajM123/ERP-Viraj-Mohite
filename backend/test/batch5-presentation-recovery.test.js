import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Batch 5 action styling is scoped and uses ERP tokens", async () => {
  const source = await readFile(path.join(root, "src/ERPTheme.css"), "utf8");
  assert.match(source, /Batch 5: scoped ERP action and spacing consistency/);
  assert.match(source, /:is\(\.dashboard-container, \.transaction-page\)/);
  assert.match(source, /--erp-primary/);
  assert.match(source, /--erp-control-height/);
  assert.match(source, /Rendered ERP consistency pass/);
  assert.match(source, /family=Inter:wght@400;500;600;700/);
  assert.match(source, /--erp-font-family: "Inter", sans-serif/);
  assert.match(source, /background: #24549a !important/);
  assert.doesNotMatch(source, /Plus Jakarta Sans/);
  assert.doesNotMatch(source, /body\s+button\s*\{/);
  assert.doesNotMatch(source, /Login\.css/);
});

test("disposable backup utility is loopback-only and verifies integrity", async () => {
  const source = await readFile(path.join(root, "backend/scripts/disposable-backup-restore.mjs"), "utf8");
  assert.match(source, /127\.0\.0\.1/);
  assert.match(source, /loopbackUri/);
  assert.match(source, /manifest\.sha256/);
  assert.match(source, /corruptedRejected/);
  assert.match(source, /sourceDbName/);
  assert.match(source, /targetDbName/);
  assert.doesNotMatch(source, /mongodb\+srv:/);
  assert.doesNotMatch(source, /process\.env\.MONGODB_URI/);
});

test("ordinary transaction headers use compact Save and Cancel actions", async () => {
  const transactionSource = await readFile(path.join(root, "src/Transaction.jsx"), "utf8");
  const themeSource = await readFile(path.join(root, "src/ERPTheme.css"), "utf8");

  assert.match(transactionSource, /<Save size=\{14\} \/> \{editReceiptId \? "Update" : "Save"\}/);
  assert.match(transactionSource, /<Save size=\{14\} \/> \{editJournalId \? "Update" : "Save"\}/);
  assert.match(transactionSource, /<Save size=\{14\} \/> \{editCollectionVoucherId \? "Update" : "Save"\}/);
  assert.match(transactionSource, /<X size=\{14\} \/> Cancel/);
  assert.doesNotMatch(transactionSource, /💾|&#10003;/);
  assert.match(themeSource, /\.voucher-primary-button, \.contra-save-header-btn, \.payment-compact-save/);
});

test("Sales header does not hide the functional Save action", async () => {
  const css = await readFile(path.join(root, "src/Dashboard.css"), "utf8");
  const dashboard = await readFile(path.join(root, "src/Dashboard.jsx"), "utf8");
  assert.doesNotMatch(css, /\.sales-billing-header-actions\s*>\s*\.billing-save-button\s*\{[\s\S]*?display:\s*none\s*!important/);
  assert.match(dashboard, /className="billing-action-button billing-save-button"/);
  assert.match(dashboard, /onClick=\{saveInvoice\}/);
  assert.match(dashboard, /\{invoiceSaving\s*\?[\s\S]*editingInvoiceId\s*\?\s*"Update"\s*:\s*"Save"/);
});

test("Create Load keeps a disabled settled settlement action", async () => {
  const dashboard = await readFile(path.join(root, "src/Dashboard.jsx"), "utf8");
  const css = await readFile(path.join(root, "src/Dashboard.css"), "utf8");
  assert.match(dashboard, /settleLoadPermission\.add/);
  assert.match(dashboard, /loadStatus === "settled"/);
  assert.match(dashboard, /disabled=\{settlementDisabled\}/);
  assert.match(dashboard, /"Load already settled"/);
  assert.match(css, /\.ts-load-action-buttons \.settle:disabled/);
});

test("transaction paginated lists ignore obsolete responses", async () => {
  const source = await readFile(path.join(root, "src/Transaction.jsx"), "utf8");
  assert.match(source, /const paginatedListRequestRef = useRef/);
  assert.match(source, /activeTransactionRef\.current !== "Receipt"/);
  assert.match(source, /activeTransactionRef\.current !== "Cheque Bounce"/);
  assert.match(source, /activeTransactionRef\.current !== "PDC Docket"/);
  assert.match(source, /activeTransactionRef\.current !== "Contra"/);
  assert.match(source, /activeTransactionRef\.current !== "Collection Voucher"/);
});

test("transaction search controls reserve icon text space", async () => {
  const theme = await readFile(path.join(root, "src/ERPTheme.css"), "utf8");
  assert.match(theme, /padding:\s*0 12px 0 34px\s*!important/);
  assert.match(theme, /width:\s*14px\s*!important/);
  assert.match(theme, /pointer-events:\s*none/);
  assert.match(theme, /pdc-docket-search-box/);
  assert.match(theme, /receipt-premium-search-box/);
});

test("editable grid row Delete controls use the shared 28px red style", async () => {
  const theme = await readFile(path.join(root, "src/ERPTheme.css"), "utf8");
  const dashboard = await readFile(path.join(root, "src/Dashboard.jsx"), "utf8");
  const stock = await readFile(path.join(root, "src/StockManagement.jsx"), "utf8");
  const service = await readFile(path.join(root, "src/ServiceManagement.jsx"), "utf8");
  const account = await readFile(path.join(root, "src/AccountOpeningTransactions.jsx"), "utf8");
  assert.match(theme, /Standard compact red outlined Delete/);
  assert.match(theme, /width:\s*28px\s*!important/);
  assert.match(theme, /border:\s*1px solid #dc2626\s*!important/);
  assert.match(theme, /hover:not\(:disabled\)/);
  assert.match(dashboard, /billing-delete-row-button/);
  assert.match(stock, /billing-delete-row-button/);
  assert.match(service, /billing-delete-row-button/);
  assert.match(account, /grid-row-delete-button/);
});

test("Purchase Delete is icon-only and collapsed party reports shrink criteria", async () => {
  const dashboard = await readFile(path.join(root, "src/Dashboard.jsx"), "utf8");
  const reportCss = await readFile(path.join(root, "src/Report.css"), "utf8");
  assert.match(dashboard, /className="billing-row-delete-button grid-row-delete-button"/);
  assert.match(dashboard, /<Trash2 size=\{14\} \/>/);
  assert.doesNotMatch(dashboard.slice(dashboard.indexOf("deletePurchaseItem(index)") - 500, dashboard.indexOf("deletePurchaseItem(index)") + 500), />\s*Delete\s*</);
  assert.match(reportCss, /party-criteria-collapsed/);
  assert.match(reportCss, /min-height:\s*32px\s*!important/);
  assert.doesNotMatch(reportCss, /party-criteria-collapsed[\s\S]*calc\(100dvh - 330px\)/);
});

test("Party Wise report grid uses dynamic available-height flex", async () => {
  const dashboardCss = await readFile(path.join(root, "src/Dashboard.css"), "utf8");
  const reportCss = await readFile(path.join(root, "src/Report.css"), "utf8");
  assert.match(dashboardCss, /height:\s*calc\(100dvh - 88px\)\s*!important/);
  assert.match(dashboardCss, /\.party-report-grid-container[\s\S]*height:\s*auto\s*!important/);
  assert.match(dashboardCss, /flex:\s*1 1 auto\s*!important/);
  assert.match(reportCss, /\.party-report-grid-container[\s\S]*flex:\s*1 1 auto\s*!important/);
  assert.doesNotMatch(reportCss, /party-criteria-collapsed[\s\S]*calc\(100dvh - 330px\)/);
});

test("critical transaction master lookups retain safe sequential reads", async () => {
  const server = await readFile(path.join(root, "backend/server.js"), "utf8");
  assert.match(server, /const salesParty = await Account\.findOne/);
  assert.match(server, /const purchaseSetup = await loadFirmGeneralSetup/);
  assert.match(server, /const oldPurchase = await PurchaseHeader\.findOne/);
  assert.match(server, /const noteParty = await Account\.findOne/);
  assert.match(server, /resolvedLoadedInvoices = referencedInvoiceIds\.size/);
});

test("Batch 5 dashboard navigation preserves unsaved exit protection", async () => {
  const dashboard = await readFile(path.join(root, "src/Dashboard.jsx"), "utf8");
  assert.match(dashboard, /dashboard-header-logo[\s\S]*?restoreDashboard/);
  assert.match(dashboard, /if \(openFormFor && \(dashboardFormDirty \|\| saving\)\)/);
  assert.match(dashboard, /requestDashboardFormExit\(async \(\) =>/);
  assert.ok(
    dashboard.indexOf("const returnToDashboard")
      > dashboard.indexOf("const [invoiceSaving, setInvoiceSaving] = useState(false);"),
    "Escape navigation effect must be declared after the state it reads"
  );
});

test("Batch 5 preview source retains working GRN edit and reorder summaries", async () => {
  const preview = await readFile(path.join(root, "src/features/uiPreview/FeaturePreview.jsx"), "utf8");
  assert.match(preview, /const openRecord = async \(record, edit = false\) =>/);
  assert.match(preview, /canEditRow=\{\(index\) => visibleRecords\[index\]\?\.status === "Draft"\}/);
  assert.match(preview, /\/stock\/reorder/);
  assert.match(preview, /reorderLevel/);
  assert.doesNotMatch(preview, /All quantities and rates are illustrative/);
});
