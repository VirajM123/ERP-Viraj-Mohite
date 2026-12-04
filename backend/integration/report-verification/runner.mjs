import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const auditDir = path.join(root, "ERP_REPORT_ACCURACY_AUDIT");
const resultsPath = path.join(auditDir, "TEST_EXECUTION_RESULTS.json");
const inventory = JSON.parse(await fs.readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "inventory.json"), "utf8"));
let previousResults = null;
try {
  previousResults = JSON.parse(await fs.readFile(resultsPath, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const args = new Map(process.argv.slice(2).map((value, index, values) => value.startsWith("--") ? [value.slice(2), values[index + 1] && !values[index + 1].startsWith("--") ? values[index + 1] : true] : []));
const category = args.get("category");
const report = args.get("report");
const mode = args.get("mode") || "all";
const selected = inventory.filter((item) => (!category || item.category === category) && (!report || item.id === report));
const results = selected.map((item) => ({ reportId: item.id, reportName: item.name, category: item.category, api: item.api, calculation: "NOT TESTED", filters: "NOT TESTED", browser: "NOT TESTED", exports: "NOT TESTED", overall: "NOT TESTED", testsExecuted: 0, testsPassed: 0, testsFailed: 0, evidence: [] }));
const reportTestCounts = (output) => {
  const counts = new Map();
  for (const match of output.matchAll(/^\s*(ok|not ok) \d+ - (SP\d{3})\b/gm)) {
    const countsForReport = counts.get(match[2]) || { executed: 0, passed: 0, failed: 0 };
    countsForReport.executed += 1;
    countsForReport[match[1] === "ok" ? "passed" : "failed"] += 1;
    counts.set(match[2], countsForReport);
  }
  return counts;
};

const stockSelection = selected.some((item) => ["stock", "outstanding"].includes(item.category));
if (stockSelection && (mode === "all" || mode === "calculation")) {
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "erpOutstandingTest" },
    instanceOpts: [{ launchTimeout: 120000 }],
  });
  try {
    const port = new URL(replica.getUri()).port;
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", "integration/outstanding-integrity.test.js"], { cwd: path.join(root, "backend"), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, OUTSTANDING_TEST_MONGO_PORT: port } });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const [code] = await new Promise((resolve) => child.on("close", (...event) => resolve(event)));
    process.stdout.write(output);
    const reportStatuses = reportTestCounts(output);
    for (const item of results.filter((value) => /^SP0(09|1[0-9])$/.test(value.reportId))) {
      const { executed = 0, passed = 0, failed = 0 } = reportStatuses.get(item.reportId) || {};
      if (!executed) continue;
      item.calculation = failed ? "FAILED" : "PARTIAL";
      item.overall = item.calculation;
      item.testsExecuted = executed;
      item.testsPassed = passed;
      item.testsFailed = failed;
      item.evidence.push("backend/integration/outstanding-integrity.test.js");
    }
    for (const item of results.filter((value) => ["SP020", "SP021", "SP022"].includes(value.reportId))) {
      const { executed = 0, passed = 0, failed = 0 } = reportStatuses.get(item.reportId) || {};
      if (!executed) {
        if (code !== 0) {
          item.calculation = "BLOCKED";
          item.overall = "BLOCKED";
        }
        continue;
      }
      item.calculation = failed ? "FAILED" : "PARTIAL";
      item.overall = item.calculation;
      item.testsExecuted = executed;
      item.testsPassed = passed;
      item.testsFailed = failed;
      item.evidence.push("backend/integration/outstanding-integrity.test.js");
    }
  } finally { await replica.stop(); }
}
if (selected.some((item) => item.category === "sales") && (mode === "all" || mode === "calculation" || mode === "filters")) {
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "erpSalesReportTest" },
    instanceOpts: [{ launchTimeout: 120000 }],
  });
  try {
    const port = new URL(replica.getUri()).port;
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", "integration/report-verification/sales-report-api.test.js"], { cwd: path.join(root, "backend"), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SALES_REPORT_TEST_MONGO_PORT: port } });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const [code] = await new Promise((resolve) => child.on("close", (...event) => resolve(event)));
    process.stdout.write(output);
    const reportStatuses = reportTestCounts(output);
    for (const item of results.filter((value) => ["SP001", "SP002", "SP003", "SP004", "SP005"].includes(value.reportId))) {
      if (!reportStatuses.has(item.reportId)) continue;
      const { executed, passed, failed } = reportStatuses.get(item.reportId);
      item.calculation = failed ? "FAILED" : "PARTIAL";
      item.overall = item.calculation;
      item.testsExecuted = executed;
      item.testsPassed = passed;
      item.testsFailed = failed;
      item.evidence.push("backend/integration/report-verification/sales-report-api.test.js");
    }
    if (code !== 0 && reportStatuses.size === 0) {
      for (const item of results.filter((value) => ["SP001", "SP002", "SP003", "SP004", "SP005"].includes(value.reportId))) {
        item.calculation = "BLOCKED";
        item.overall = "BLOCKED";
        item.evidence.push("Sales test suite failed before report cases ran.");
      }
    }
  } finally { await replica.stop(); }
}
if (selected.some((item) => item.category === "purchase") && (mode === "all" || mode === "calculation" || mode === "filters")) {
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "erpPurchaseReportTest" },
    instanceOpts: [{ launchTimeout: 120000 }],
  });
  try {
    const port = new URL(replica.getUri()).port;
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", "integration/report-verification/purchase-report-api.test.js"], { cwd: path.join(root, "backend"), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PURCHASE_REPORT_TEST_MONGO_PORT: port } });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const [code] = await new Promise((resolve) => child.on("close", (...event) => resolve(event)));
    process.stdout.write(output);
    const reportStatuses = reportTestCounts(output);
    for (const item of results.filter((value) => ["SP006", "SP007", "SP008"].includes(value.reportId))) {
      if (!reportStatuses.has(item.reportId)) continue;
      const { executed, passed, failed } = reportStatuses.get(item.reportId);
      item.calculation = failed ? "FAILED" : "PARTIAL";
      item.overall = item.calculation;
      item.testsExecuted = executed;
      item.testsPassed = passed;
      item.testsFailed = failed;
      item.evidence.push("backend/integration/report-verification/purchase-report-api.test.js");
    }
    if (code !== 0 && reportStatuses.size === 0) {
      for (const item of results.filter((value) => ["SP006", "SP007", "SP008"].includes(value.reportId))) {
        item.calculation = "BLOCKED";
        item.overall = "BLOCKED";
        item.evidence.push("Purchase test suite failed before report cases ran.");
      }
    }
  } finally { await replica.stop(); }
}
await fs.mkdir(auditDir, { recursive: true });
const latestRun = { generatedAt: new Date().toISOString(), mode, category: category || null, report: report || null, inventoryCount: inventory.length, selectedCount: selected.length, results };
const history = Array.isArray(previousResults?.history)
  ? previousResults.history
  : previousResults
    ? [previousResults]
    : [];
await fs.writeFile(resultsPath, JSON.stringify({ latestRun, history: [...history, latestRun] }, null, 2));
console.log(JSON.stringify({ inventoryCount: inventory.length, selectedCount: selected.length, mode, results }, null, 2));
const executed = results.reduce((sum, item) => sum + item.testsExecuted, 0);
if (selected.length === 0) process.exitCode = 2;
else if (results.some((item) => item.testsFailed > 0)) process.exitCode = 1;
else if (executed === 0) process.exitCode = 2;
else process.exitCode = 0;
