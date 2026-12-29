// The rights a user is given at sign-in must carry the names the report buttons look for.
import assert from "node:assert/strict"; import { ERP_REPORTS } from "../../../shared/erpReportDefinitions.js"; import { SALES_REPORTS } from "../../../shared/salesReportDefinitions.js";
import { signIn } from "../erp-reports/fixtures.mjs";
const map = (await (await signIn("books"))("GET", "/security-setup/my-permissions")).json.permissions; let pairs = 0; const missing = [];
for (const report of [...ERP_REPORTS, ...SALES_REPORTS]) for (const [module, operation] of report.permissions || [["REPORTS", report.permission]]) for (const action of ["view", "print", "export"]) { pairs += 1; if (!map[module.toLowerCase()]?.[operation.toUpperCase()]?.[action]) missing.push(`${report.slug} ${module}.${operation}.${action}`); }
console.log(`${pairs} rights looked up, ${missing.length} missing`, missing.slice(0, 10)); assert.equal(missing.length, 0); process.exit(0);
