import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { evaluateAcceptance } from "./acceptance.mjs";
import { parseReportSelection } from "./report-case-selection.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const auditDir = path.join(root, "ERP_REPORT_ACCURACY_AUDIT");
const resultsPath = path.join(auditDir, "TEST_EXECUTION_RESULTS.json");
const caseManifestPath = path.join(auditDir, "CASE_EXECUTION_MANIFEST.json");
const inventory = JSON.parse(await fs.readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "inventory.json"), "utf8"));
let executionQueue = null;
try {
  executionQueue = JSON.parse(await fs.readFile(path.join(auditDir, "BATCH3_EXECUTION_QUEUE.json"), "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
let previousResults = null;
try {
  previousResults = JSON.parse(await fs.readFile(resultsPath, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const args = new Map(process.argv.slice(2).map((value, index, values) => value.startsWith("--") ? [value.slice(2), values[index + 1] && !values[index + 1].startsWith("--") ? values[index + 1] : true] : []));
const category = args.get("category");
const reportArgument = args.get("report") || args.get("reports") || args.get("group");
let reportIds;
try { reportIds = parseReportSelection(reportArgument, new Set(inventory.map((item) => item.id))); } catch (error) {
  console.error(error.message);
  process.exit(1);
}
const report = reportIds?.size === 1 ? [...reportIds][0] : reportArgument || null;
const mode = args.get("mode") || "all";
const testKind = mode === "all" ? "all" : mode === "filters" ? "filter" : mode === "exports" ? "export" : mode;
const selectedReport = report;
const resume = args.has("resume");
const resumePath = path.join(auditDir, "REPORT_EXECUTION_STATE.json");
let resumeState = {};
try { resumeState = JSON.parse(await fs.readFile(resumePath, "utf8")); } catch (error) {
  if (error.code !== "ENOENT") throw error;
}
let selected = inventory.filter((item) => (!category || item.category === category) && (!reportIds || reportIds.has(item.id)));
const executionContract = "report-case-selection-v1";
const testFileFor = (item, verificationCategory = "calculation") => {
  if (verificationCategory === "browser" || item.category === "stock" || item.category === "outstanding" || item.category === "catalog") {
    return "backend/integration/outstanding-integrity.test.js";
  }
  return item.category === "purchase"
    ? "backend/integration/report-verification/purchase-report-api.test.js"
    : "backend/integration/report-verification/sales-report-api.test.js";
};
const applicationFilesFor = (item, verificationCategory = "calculation") => {
  const files = ["backend/server.js"];
  if (item.api.startsWith("/api/p0/")) files.push("backend/p0Features.js");
  if (["filter", "browser", "export", "print", "tenant"].includes(verificationCategory)) files.push("src/Report.jsx");
  if (["browser", "export", "print"].includes(verificationCategory) && item.id.startsWith("SP0")) files.push("src/Dashboard.jsx");
  return [...new Set(files)];
};
const fingerprintFiles = async (files) => Object.fromEntries(await Promise.all(files.map(async (file) => {
  const data = await fs.readFile(path.join(root, file));
  return [file, createHash("sha256").update(data).digest("hex")];
})));
const caseFingerprint = async (item) => JSON.stringify({
  executionContract,
  reportId: item.id || item.reportId,
  application: await fingerprintFiles([...new Set([
    ...applicationFilesFor(item.id ? item : inventory.find((entry) => entry.id === item.reportId), "calculation"),
    ...applicationFilesFor(item.id ? item : inventory.find((entry) => entry.id === item.reportId), "filter"),
    ...applicationFilesFor(item.id ? item : inventory.find((entry) => entry.id === item.reportId), "export"),
  ])]),
  test: await fingerprintFiles([...new Set([testFileFor(item.id ? item : inventory.find((entry) => entry.id === item.reportId)), testFileFor(item.id ? item : inventory.find((entry) => entry.id === item.reportId), "browser")])]),
  selectionHelper: (await fingerprintFiles(["backend/integration/report-verification/report-case-selection.mjs"]))["backend/integration/report-verification/report-case-selection.mjs"],
});
if (resume && !reportIds && resumeState.reports) {
  const pending = [];
  for (const item of selected) {
    const prior = resumeState.reports[item.id];
    if (prior?.status === "PASS" && prior.caseFingerprint === await caseFingerprint(item)) continue;
    pending.push(item);
  }
  selected = pending;
}
if (resume && reportIds && resumeState.reports) {
  const pending = [];
  for (const item of selected) {
    const prior = resumeState.reports[item.id];
    if (prior?.status === "PASS" && prior.caseFingerprint === await caseFingerprint(item)) continue;
    pending.push(item);
  }
  selected = pending;
}
const reportLimit = Number(args.get("limit") || (args.has("next-pending") ? 1 : 0));
if (reportLimit > 0) selected = selected.slice(0, reportLimit);
let checkpointed = false;
const checkpointHistory = Array.isArray(previousResults?.history) ? [...previousResults.history] : previousResults ? [previousResults] : [];
const checkpointResults = new Map(
  [...checkpointHistory.flatMap((run) => run.results || []), ...(previousResults?.latestRun?.results || [])]
    .map((item) => [item.reportId, item]),
);
const writeJsonAtomically = async (filePath, value) => {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(temporaryPath, JSON.stringify(value, null, 2));
  await fs.rename(temporaryPath, filePath);
};
const persistCheckpoint = async (runResults, runMode) => {
  const timestamp = new Date().toISOString();
  for (const item of runResults) checkpointResults.set(item.reportId, item);
  const nextRun = { generatedAt: timestamp, mode: runMode, inventoryCount: inventory.length, selectedCount: checkpointResults.size, results: [...checkpointResults.values()] };
  checkpointHistory.push({ generatedAt: timestamp, mode: runMode, selectedCount: runResults.length, results: runResults });
  await fs.mkdir(auditDir, { recursive: true });
  await writeJsonAtomically(resultsPath, { latestRun: nextRun, history: checkpointHistory });
  const state = resumeState.reports || {};
  for (const item of runResults) {
    state[item.reportId] = {
      status: item.overall,
      testsPassed: item.testsPassed,
      testsFailed: item.testsFailed,
      caseFingerprint: await caseFingerprint(item),
      updatedAt: timestamp,
    };
  }
  resumeState = { updatedAt: timestamp, mode: runMode, reports: state };
  await writeJsonAtomically(resumePath, resumeState);
  checkpointed = true;
};
const results = selected.map((item) => ({ reportId: item.id, reportName: item.name, category: item.category, api: item.api, calculation: "NOT TESTED", filters: "NOT TESTED", browser: "NOT TESTED", exports: "NOT TESTED", overall: "NOT TESTED", testsExecuted: 0, testsPassed: 0, testsFailed: 0, evidence: [] }));
if (["final", "acceptance", "closure"].includes(mode) && previousResults?.latestRun?.results) {
  const priorById = new Map(
    [...checkpointHistory.flatMap((run) => run.results || []), ...previousResults.latestRun.results]
      .map((item) => [item.reportId, item]),
  );
  for (const item of results) {
    const prior = priorById.get(item.reportId);
    if (prior) Object.assign(item, prior);
  }
}
const reportTestCounts = (output) => {
  const counts = new Map();
  for (const match of output.matchAll(/^\s*(ok|not ok) \d+ - ((?:SP|CAT)\d{3})\b(.*)$/gm)) {
    if (/\s# SKIP\b/.test(match[3])) continue;
    const countsForReport = counts.get(match[2]) || { executed: 0, passed: 0, failed: 0 };
    countsForReport.executed += 1;
    countsForReport[match[1] === "ok" ? "passed" : "failed"] += 1;
    counts.set(match[2], countsForReport);
  }
  return counts;
};
let caseManifest = { updatedAt: null, cases: {} };
try { caseManifest = JSON.parse(await fs.readFile(caseManifestPath, "utf8")); } catch (error) {
  if (error.code !== "ENOENT") throw error;
}
caseManifest.cases ||= {};
let checkpointWrites = Promise.resolve();
const makeOutputRecorder = (testFile) => {
  let output = "";
  let remainder = "";
  const startedAt = Date.now();
  return {
    add(chunk) {
      const data = chunk.toString();
      output += data;
      const lines = (remainder + data).split(/\r?\n/);
      remainder = lines.pop() || "";
      for (const line of lines) {
        const match = line.match(/^\s*(ok|not ok)\s+\d+\s+-\s+((?:SP|CAT)\d{3})\b(.*)$/);
        if (!match) continue;
        const [, tapStatus, reportId, detail] = match;
        const skipped = /\s# SKIP\b/.test(detail);
        const caseId = `${reportId}:${detail.trim() || "unnamed"}`;
        const item = inventory.find((entry) => entry.id === reportId);
        if (!item) continue;
        const categoryForCase = /filter/i.test(detail) ? "filter" : /browser/i.test(detail) ? "browser" : /export/i.test(detail) ? "export" : /tenant/i.test(detail) ? "tenant" : "calculation";
        const timestamp = new Date().toISOString();
        checkpointWrites = checkpointWrites.then(async () => {
          caseManifest.cases[caseId] = {
            reportId,
            caseId,
            category: categoryForCase,
            expected: "The named TAP assertion completes successfully.",
            actual: `${tapStatus}: ${detail.trim()}`,
            status: skipped ? "PENDING" : tapStatus === "ok" ? "PASS" : "FAIL",
            durationMs: null,
            processElapsedMs: Date.now() - startedAt,
            evidenceLocation: testFile,
            sourceFingerprint: JSON.stringify({ contract: executionContract, files: await fingerprintFiles(applicationFilesFor(item, categoryForCase)) }),
            testFingerprint: createHash("sha256").update(await fs.readFile(path.join(root, "backend", testFile))).digest("hex"),
            orchestrationFingerprint: (await fingerprintFiles(["backend/integration/report-verification/report-case-selection.mjs"]))["backend/integration/report-verification/report-case-selection.mjs"],
            executedAt: timestamp,
          };
          caseManifest.updatedAt = timestamp;
          await writeJsonAtomically(caseManifestPath, caseManifest);
        });
      }
    },
    get output() { return output + remainder; },
    async flush() { await checkpointWrites; },
  };
};

const stockSelection = selected.some((item) => ["stock", "outstanding", "catalog"].includes(item.category));
const partySalesBrowserSelection = ["browser", "all"].includes(mode) && selected.some((item) => item.id === "SP001");
if ((stockSelection || partySalesBrowserSelection) && (mode === "all" || mode === "calculation" || mode === "browser")) {
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "erpOutstandingTest" },
    instanceOpts: [{ launchTimeout: 120000 }],
  });
  try {
    const port = new URL(replica.getUri()).port;
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", "integration/outstanding-integrity.test.js"], { cwd: path.join(root, "backend"), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, OUTSTANDING_TEST_MONGO_PORT: port, OUTSTANDING_TEST_BROWSER: mode === "browser" || mode === "all" ? "1" : "0", OUTSTANDING_TEST_SP001_BROWSER_ONLY: mode === "browser" && selected.some((item) => item.id === "SP001") ? "1" : "0", REPORT_TEST_IDS: selected.map((item) => item.id).join(","), REPORT_TEST_KIND: testKind } });
    const recorder = makeOutputRecorder("integration/outstanding-integrity.test.js");
    child.stdout.on("data", (chunk) => recorder.add(chunk));
    child.stderr.on("data", (chunk) => recorder.add(chunk));
    const [code] = await new Promise((resolve) => child.on("close", (...event) => resolve(event)));
    await recorder.flush();
    const output = recorder.output;
    process.stdout.write(output);
    const reportStatuses = reportTestCounts(output);
    for (const item of results.filter((value) => /^SP0(09|1[0-9])$/.test(value.reportId))) {
      const { executed = 0, passed = 0, failed = 0 } = reportStatuses.get(item.reportId) || {};
      if (!executed) continue;
      item.calculation = failed ? "FAILED" : "PASS";
      item.overall = item.calculation === "FAILED" ? "FAILED" : "PARTIAL";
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
      item.calculation = failed ? "FAILED" : "PASS";
      item.overall = item.calculation === "FAILED" ? "FAILED" : "PARTIAL";
      item.testsExecuted = executed;
      item.testsPassed = passed;
      item.testsFailed = failed;
      item.evidence.push("backend/integration/outstanding-integrity.test.js");
    }
    if (mode === "browser" || mode === "all") {
      const browserItem = results.find((value) => value.reportId === "SP020");
      if (browserItem && code === 0) {
        browserItem.browser = "PASS";
        browserItem.overall = browserItem.overall === "PARTIAL" ? "PARTIAL" : browserItem.overall;
        browserItem.evidence.push("Representative browser/CDP outstanding workflow");
      }
      if (browserItem && /ok \d+ - SP020 Browser and export parity/.test(output)) {
        browserItem.exports = "PASS";
        browserItem.evidence.push("SP020 browser/export parity subtest");
      }
    }
    if (partySalesBrowserSelection) {
      const browserItem = results.find((value) => value.reportId === "SP001");
      const { executed = 0, passed = 0, failed = 0 } = reportStatuses.get("SP001") || {};
      if (browserItem && executed > 0) {
        browserItem.browser = failed ? "FAILED" : "PASS";
        browserItem.exports = failed ? "FAILED" : "PASS";
        browserItem.overall = failed ? "FAILED" : "PARTIAL";
        browserItem.testsExecuted = executed;
        browserItem.testsPassed = passed;
        browserItem.testsFailed = failed;
        browserItem.evidence.push("backend/integration/outstanding-integrity.test.js: SP001 Browser report and all exports");
      } else if (browserItem && code !== 0) {
        browserItem.browser = "BLOCKED";
        browserItem.exports = "BLOCKED";
        browserItem.overall = "BLOCKED";
        browserItem.evidence.push("SP001 browser test did not run; see browser fixture output.");
      }
    }
    await persistCheckpoint(results, mode);
  } finally { await replica.stop(); }
}
if (selected.some((item) => item.category === "sales") && (mode === "all" || mode === "calculation" || mode === "filters")) {
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "erpSalesReportTest" },
    instanceOpts: [{ launchTimeout: 120000 }],
  });
  try {
    const port = new URL(replica.getUri()).port;
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", "integration/report-verification/sales-report-api.test.js"], { cwd: path.join(root, "backend"), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SALES_REPORT_TEST_MONGO_PORT: port, REPORT_TEST_IDS: selected.filter((item) => item.category === "sales").map((item) => item.id).join(","), REPORT_TEST_KIND: testKind } });
    const recorder = makeOutputRecorder("integration/report-verification/sales-report-api.test.js");
    child.stdout.on("data", (chunk) => recorder.add(chunk));
    child.stderr.on("data", (chunk) => recorder.add(chunk));
    const [code] = await new Promise((resolve) => child.on("close", (...event) => resolve(event)));
    await recorder.flush();
    const output = recorder.output;
    process.stdout.write(output);
    const reportStatuses = reportTestCounts(output);
    for (const item of results.filter((value) => ["SP001", "SP002", "SP003", "SP004", "SP005"].includes(value.reportId))) {
      if (!reportStatuses.has(item.reportId)) continue;
      const { executed, passed, failed } = reportStatuses.get(item.reportId);
      if (mode === "filters") {
        item.filters = failed ? "FAILED" : "PASS";
      } else {
        item.calculation = failed ? "FAILED" : "PASS";
        item.filters = mode === "all" && (output.includes(`${item.reportId} Filters`) || output.includes(`${item.reportId} Product filter`)) ? "PARTIAL" : "NOT TESTED";
      }
      item.overall = item.calculation === "FAILED" || item.filters === "FAILED" ? "FAILED" : "PARTIAL";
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
    await persistCheckpoint(results, mode);
  } finally { await replica.stop(); }
}
if (selected.some((item) => item.category === "purchase") && (mode === "all" || mode === "calculation" || mode === "filters")) {
  const replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: "erpPurchaseReportTest" },
    instanceOpts: [{ launchTimeout: 120000 }],
  });
  try {
    const port = new URL(replica.getUri()).port;
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", "integration/report-verification/purchase-report-api.test.js"], { cwd: path.join(root, "backend"), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PURCHASE_REPORT_TEST_MONGO_PORT: port, REPORT_TEST_IDS: selected.filter((item) => item.category === "purchase").map((item) => item.id).join(","), REPORT_TEST_KIND: testKind } });
    const recorder = makeOutputRecorder("integration/report-verification/purchase-report-api.test.js");
    child.stdout.on("data", (chunk) => recorder.add(chunk));
    child.stderr.on("data", (chunk) => recorder.add(chunk));
    const [code] = await new Promise((resolve) => child.on("close", (...event) => resolve(event)));
    await recorder.flush();
    const output = recorder.output;
    process.stdout.write(output);
    const reportStatuses = reportTestCounts(output);
    for (const item of results.filter((value) => ["SP006", "SP007", "SP008"].includes(value.reportId))) {
      if (!reportStatuses.has(item.reportId)) continue;
      const { executed, passed, failed } = reportStatuses.get(item.reportId);
      item.calculation = failed ? "FAILED" : "PASS";
      item.overall = item.calculation === "FAILED" ? "FAILED" : "PARTIAL";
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
    await persistCheckpoint(results, mode);
  } finally { await replica.stop(); }
}
await fs.mkdir(auditDir, { recursive: true });
const latestRun = { generatedAt: new Date().toISOString(), mode, category: category || null, report: report || null, inventoryCount: inventory.length, selectedCount: selected.length, results };
const validationOnly = ["final", "acceptance", "closure"].includes(mode);
if (!validationOnly && !checkpointed) await persistCheckpoint(results, mode);
console.log(JSON.stringify({ inventoryCount: inventory.length, selectedCount: selected.length, mode, results }, null, 2));
const acceptance = evaluateAcceptance({
  inventoryCount: inventory.length,
  selectedCount: selected.length,
  results,
  mode,
  selectedReport,
  manifestComplete: Boolean(
    executionQueue
    && executionQueue.status === "COMPLETE"
    && inventory.length >= 22
    && inventory.every((item) => item.id && item.name && item.api)
  ),
});
console.log(JSON.stringify({ acceptance }, null, 2));
process.exitCode = acceptance.exitCode;
