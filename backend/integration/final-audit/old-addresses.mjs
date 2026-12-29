// The report addresses that existed before the new reports: refused without signing in, without
// the right, and for another firm; and open to a user who has exactly the right they need.
//   node old-addresses.mjs <state.json> [evidence.json]
import { writeFileSync } from "node:fs";
import { hashPassword } from "../../auth.js";
import { FIRMS, connect, signIn } from "../erp-reports/fixtures.mjs";
import { API_PORT } from "../sales-reports/environment.mjs";
import { PASSWORD } from "../sales-reports/seed.mjs";

const [, , statePath, out] = process.argv; const db = await connect(statePath); const a = FIRMS.books; const password = await hashPassword(PASSWORD); const range = "fromDate=2026-04-01&toDate=2026-12-31&startDate=2026-04-01&endDate=2026-12-31&date=2026-12-01&asOnDate=2026-12-01&companyCode=C1&productCode=X&prodCode=X&reportLevel=unit";
const NEED = {
  "/reports/party-sales": "PARTY_WISE_SALES", "/reports/all-party-sales": "PARTY_WISE_SALES", "/reports/load-wise/bill-summary": "PARTY_WISE_SALES", "/reports/product-sales/criteria": "PRODUCT_WISE_SALES", "/reports/product-wise-sales": "PRODUCT_WISE_SALES", "/reports/all-product-wise-sales": "PRODUCT_WISE_SALES", "/reports/product-sales": "PRODUCT_WISE_SALES",
  "/reports/stock-and-sales/criteria": "PRODUCT_WISE_SALES", "/reports/stock-and-sales": "PRODUCT_WISE_SALES", "/stock/reorder": "STOCK_REPORT", "/reports/current-stock": "STOCK_REPORT", "/reports/as-on-date-stock": "STOCK_REPORT", "/reports/damage-stock": "STOCK_REPORT", "/reports/product-ledger": "STOCK_REPORT",
  "/reports/company-wise-purchase": "PURCHASE_REPORT", "/reports/company-purchase/criteria": "PURCHASE_REPORT", "/reports/purchase-analysis/criteria": "PURCHASE_REPORT", "/reports/purchase-analysis": "PURCHASE_REPORT", "/p0/reports/party-outstanding": "OUTSTANDING_REPORT", "/p0/reports/financial/trial-balance": "FINANCIAL_REPORT", "/p0/reports/stock-movement": "STOCK_REPORT", "/p0/reports/audit-trail": "AUDIT_TRAIL", "/p0/reports/permission-audit": "PERMISSION_AUDIT", "/p0/reports/credit-control": "CREDIT_CONTROL", "/p0/reports/account-ledger/accounts": "FINANCIAL_REPORT", "/reports/party-sales/criteria": "",
};
const rights = [...new Set(Object.values(NEED).filter(Boolean))];
for (const right of rights) { const userName = `user-only-${right.toLowerCase().replaceAll("_", "-")}`; await db.collection("Mas_User").deleteMany({ userName }); await db.collection("Mas_SecuritySetup").deleteMany({ userName }); await db.collection("Mas_User").insertOne({ ...a, userName, password, firmName: "Synthetic books", role: "USER", isActive: true, sessionVersion: 0 }); await db.collection("Mas_SecuritySetup").insertOne({ ...a, userId: userName, userName, role: "USER", isActive: true, permissions: { reports: { [right]: { view: true } } } }); }
const only = {}; for (const right of rights) only[right] = await signIn(`only-${right.toLowerCase().replaceAll("_", "-")}`); const nobody = await signIn("nobody"); const admin = await signIn("books"); const rows = [];
for (const [route, right] of Object.entries(NEED)) {
  const url = (scope) => `${route}?distributorId=${scope.distributorId}&firmId=${scope.firmId}&${range}`; const row = { route, right };
  row.noToken = (await fetch(`http://127.0.0.1:${API_PORT}/api${url(a)}`)).status; row.nobody = (await nobody("GET", url(a))).status; row.otherDistributor = (await admin("GET", url(FIRMS.rival))).status; row.otherFirm = (await admin("GET", url(FIRMS.twin))).status; row.admin = (await admin("GET", url(a))).status; if (right) row.exactRight = (await only[right]("GET", url(a))).status;
  row.problems = [row.noToken !== 401 && "open without signing in", row.nobody !== 403 && "open without the right", row.otherDistributor < 400 && "another distributor", row.otherFirm < 400 && "another firm", right && row.exactRight === 403 && "refused to a user who has the right"].filter(Boolean); rows.push(row);
}
for (const row of rows) console.log(row.route.padEnd(42), row.noToken, row.nobody, row.otherDistributor, row.otherFirm, row.admin, row.exactRight ?? "-", row.problems.join("; ")); const bad = rows.filter((row) => row.problems.length); console.log(`${rows.length} addresses, ${rows.length * 5} requests, ${bad.length} with a finding`); if (out) writeFileSync(out, JSON.stringify(rows, null, 1)); process.exit(0);
