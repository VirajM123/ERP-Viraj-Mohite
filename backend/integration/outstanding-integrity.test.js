import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import mongoose from "mongoose";
import createP0FeaturesRouter, { recordStockMovements, StockMovement } from "../p0Features.js";
import { activeSettlementInvoiceReference, resolveLoadedSalesInvoice } from "../settlementAllocation.js";
import { hashPassword } from "../auth.js";
import XLSX from "xlsx";
import { PDFParse } from "pdf-parse";
import { parseReportSelection, registerReportCase } from "./report-verification/report-case-selection.mjs";

const port = Number(process.env.OUTSTANDING_TEST_MONGO_PORT);
const browser = process.env.OUTSTANDING_TEST_BROWSER === "1";
const reportInventory = JSON.parse(await readFile(new URL("./report-verification/inventory.json", import.meta.url), "utf8"));
const selectedReportIds = parseReportSelection(process.env.REPORT_TEST_IDS, new Set(reportInventory.map((item) => item.id)));
const selectedReportKind = process.env.REPORT_TEST_KIND || "all";
const outstandingReportIds = new Set(["SP009", "SP010", "SP011", "SP012", "SP013", "SP014", "SP015", "SP016", "SP017", "SP018", "SP019", "SP020", "SP021", "SP022"]);
const hasOutstandingReportSelection = !selectedReportIds || [...selectedReportIds].some((id) => outstandingReportIds.has(id) || id.startsWith("CAT"));
const windowsProcessEnv = () => Object.fromEntries(["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA"].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));

const reportCase = (context, reportId, name, run, kind = "calculation") =>
  registerReportCase(context, selectedReportIds, reportId, name, run, kind, selectedReportKind);

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitFor(check, description, attempts = 100) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const result = await Promise.resolve().then(check).catch(() => false);
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function waitForDownload(downloadDir, extension, attempts = 300) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const names = await readdir(downloadDir).catch(() => []);
    const fileName = names.find((name) => name.toLowerCase().endsWith(extension));
    if (fileName) {
      const filePath = path.join(downloadDir, fileName);
      const info = await stat(filePath).catch(() => null);
      if (info?.size > 0) return filePath;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${extension} download`);
}

function stopAfter(t, child) {
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill();
      await exit;
    }
  });
}

async function verifyDashboardInBrowser(t, { root, frontend, userName = "settlement-fixture", password, firmId, partySalesScope = { distributorId: "SYNTHETIC", firmId: "TEST" }, updateFixture, setupPartySalesFixture, runPartySalesReport = Boolean(setupPartySalesFixture), expectedOutstandingBefore, expectedOutstandingAfter, expectedExport, expectedUnauthorizedText }) {
  let viteLogs = "";
  const vite = spawn(process.execPath, ["--input-type=module", "-e",
    "const {createServer}=await import('vite'); await (await createServer({server:{host:'127.0.0.1',port:Number(process.env.ERP_TEST_VITE_PORT),strictPort:true,open:false}})).listen();",
  ], {
    cwd: new URL("../../", import.meta.url), env: { ...windowsProcessEnv(), NODE_ENV: "test", VITE_API_ROOT: root, ERP_TEST_VITE_PORT: new URL(frontend).port }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  vite.stdout.on("data", (chunk) => { viteLogs = (viteLogs + chunk).slice(-6000); });
  vite.stderr.on("data", (chunk) => { viteLogs = (viteLogs + chunk).slice(-6000); });
  stopAfter(t, vite);
  await waitFor(() => fetch(frontend).then((response) => response.ok), "React development server", 600);
  const profile = await mkdtemp(path.join(tmpdir(), "erp-outstanding-browser-"));
  const reportEvidenceDir = process.env.ERP_REPORT_BROWSER_EVIDENCE || profile;
  await mkdir(reportEvidenceDir, { recursive: true });
  let chromeLogs = "";
  const chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe", [
    "--headless=new", "--disable-gpu", "--no-sandbox", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: windowsProcessEnv() });
  chrome.stdout.on("data", (chunk) => { chromeLogs = (chromeLogs + chunk).slice(-6000); });
  chrome.stderr.on("data", (chunk) => { chromeLogs = (chromeLogs + chunk).slice(-6000); });
  stopAfter(t, chrome);
  const debugPort = await waitFor(async () => (await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0], "Chrome debugging port");
  const targets = await fetch(`http://127.0.0.1:${debugPort}/json`).then((response) => response.json());
  const socket = new WebSocket(targets.find(({ type }) => type === "page").webSocketDebuggerUrl);
  t.after(() => socket.close());
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const replies = new Map();
  const runtimeExceptions = [];
  const failedRequests = [];
  const consoleErrors = [];
  const networkResponses = [];
  const networkRequests = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") {
      runtimeExceptions.push(message.params?.exceptionDetails?.text || "unknown runtime exception");
    }
    if (message.method === "Network.loadingFailed") {
      failedRequests.push(`${message.params?.errorText || "failed"} ${message.params?.type || ""}`);
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
      consoleErrors.push((message.params?.args || []).map((argument) => argument.value || argument.description || "").join(" "));
    }
    if (message.method === "Network.requestWillBeSent") {
      networkRequests.push(message.params?.request?.url || "");
    }
    if (message.method === "Network.responseReceived") {
      networkResponses.push(`${message.params?.response?.status || 0} ${message.params?.response?.url || ""}`);
    }
    const reply = replies.get(message.id);
    if (!reply) return;
    replies.delete(message.id);
    if (message.error) reply.reject(new Error(message.error.message));
    else reply.resolve(message.result);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    replies.set(requestId, { resolve, reject });
    socket.send(JSON.stringify({ id: requestId, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    assert.equal(result.exceptionDetails, undefined);
    return result.result.value;
  };
  await call("Page.enable");
  await call("Runtime.enable");
  await call("Network.enable");
  await call("Page.navigate", { url: frontend });
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const rootHasMounted = await evaluate('document.querySelector("#root")?.childElementCount > 0');
  if (!rootHasMounted) {
    await call("Page.reload", { ignoreCache: true });
  }
  try {
    await waitFor(() => evaluate("!!document.querySelector(\"button.landing-login\")"), "ERP landing page", 300);
  } catch (error) {
    const pageState = await evaluate(`JSON.stringify({ href: location.href, title: document.title, body: document.body?.innerText?.slice(0, 1200), html: document.documentElement?.outerHTML?.slice(0, 1200) })`);
    throw new Error(`${error.message}
Page=${pageState}
Vite=${viteLogs}
Chrome=${chromeLogs}
RuntimeExceptions=${runtimeExceptions.join(" | ")}
ConsoleErrors=${consoleErrors.join(" | ")}
FailedRequests=${failedRequests.join(" | ")}`);
  }
  await evaluate('document.querySelector("button.landing-login").click()');
  await waitFor(() => evaluate('!!document.querySelector("input[name=userName]")'), "ERP login form");
  await evaluate('document.querySelector("input[name=userName]").focus()');
  await call("Input.insertText", { text: userName });
  await evaluate('document.querySelector("input[name=password]").focus()');
  await call("Input.insertText", { text: password });
  await evaluate('document.querySelector("input[name=password]").blur()');
  try {
    await waitFor(() => evaluate(`[...document.querySelectorAll("select[name=firmId] option")].some((option) => option.value === ${JSON.stringify(firmId)})`), "firm selection");
  } catch (error) {
    const state = await evaluate(`JSON.stringify({
      body: document.body?.innerText?.slice(0, 1600),
      firms: [...document.querySelectorAll("select[name=firmId] option")].map((option) => ({ value: option.value, text: option.textContent })),
      inputs: [...document.querySelectorAll("input")].map((input) => ({ name: input.name, type: input.type, value: input.type === "password" ? "REDACTED" : input.value })),
    })`);
    throw new Error(`${error.message}\nLoginDOM=${state}\nNetworkResponses=${networkResponses.slice(-20).join(" | ")}\nRuntimeExceptions=${runtimeExceptions.join(" | ")}`);
  }
  await evaluate(`(() => {
    const firm = document.querySelector("select[name=firmId]");
    firm.value = ${JSON.stringify(firmId)};
    firm.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector("form").requestSubmit();
  })()`);
  const displayedOutstanding = () => evaluate('document.querySelector(".flash-dashboard-metric.outstanding strong")?.textContent');
  try {
    await waitFor(async () => (await displayedOutstanding()) === `₹ ${expectedOutstandingBefore}`, `rendered ERP outstanding balance of INR ${expectedOutstandingBefore}`, 600);
  } catch (error) {
    const state = await evaluate(`JSON.stringify({
      href: location.href,
      title: document.title,
      body: document.body?.innerText?.slice(0, 3000),
      outstandingCards: [...document.querySelectorAll(".flash-dashboard-metric.outstanding")].map((card) => ({
        text: card.innerText,
        html: card.outerHTML,
      })),
      allMetrics: [...document.querySelectorAll(".flash-dashboard-metric")].map((card) => card.innerText),
    })`);
    const shot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    const evidenceDir = process.env.ERP_BATCH3_BROWSER_EVIDENCE || "C:/tmp";
    await mkdir(evidenceDir, { recursive: true });
    const screenshotPath = path.join(evidenceDir, `outstanding-before-${process.pid}-${Date.now()}.png`);
    await writeFile(screenshotPath, Buffer.from(shot.data, "base64"));
    throw new Error(`${error.message}
BrowserDOM=${state}
Screenshot=${screenshotPath}
RuntimeExceptions=${runtimeExceptions.join(" | ")}
ConsoleErrors=${consoleErrors.join(" | ")}
NetworkResponses=${networkResponses.slice(-40).join(" | ")}
FailedRequests=${failedRequests.join(" | ")}`);
  }
  await updateFixture();
  await evaluate('window.dispatchEvent(new Event("erp:settlement-committed"))');
  await waitFor(async () => (await displayedOutstanding()) === `₹ ${expectedOutstandingAfter}`, `refreshed ERP outstanding balance of INR ${expectedOutstandingAfter}`, 600);
  if (expectedExport) {
    await call("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: path.join(profile, "sp020-downloads"), eventsEnabled: true });
    await evaluate(`(() => {
      const reports = [...document.querySelectorAll(".nav-title")].find((element) => element.textContent.trim() === "Reports");
      reports?.click();
    })()`);
    await waitFor(() => evaluate(`[...document.querySelectorAll(".report-category-row")].some((element) => element.textContent.includes("Customers and Receivables"))`), "Customers and Receivables report category");
    await evaluate(`(() => {
      const category = [...document.querySelectorAll(".report-category-row")].find((element) => element.textContent.includes("Customers and Receivables"));
      category?.click();
    })()`);
    await waitFor(() => evaluate(`[...document.querySelectorAll(".report-subreport-item")].some((element) => element.textContent.includes("Party Outstanding Report"))`), "Party Outstanding report menu");
    await evaluate(`(() => {
      const report = [...document.querySelectorAll(".report-subreport-item")].find((element) => element.textContent.includes("Party Outstanding Report"));
      report?.click();
    })()`);
    try {
      await waitFor(() => evaluate(`!document.body.innerText.includes("Loading module...") && document.body.innerText.includes("Party Outstanding Report") && !![...document.querySelectorAll("button")].find((button) => /generate report/i.test(button.textContent))`), "SP020 report workspace", 1200);
    } catch (error) {
      const state = await evaluate(`JSON.stringify({
        href: location.href,
        body: document.body?.innerText?.slice(0, 5000),
        reportItems: [...document.querySelectorAll(".report-subreport-item")].map((item) => item.innerText),
        navTitles: [...document.querySelectorAll(".nav-title")].map((item) => item.innerText),
      })`);
      const shot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      const evidenceDir = process.env.ERP_BATCH3_BROWSER_EVIDENCE || "C:/tmp";
      await mkdir(evidenceDir, { recursive: true });
      const screenshotPath = path.join(evidenceDir, `sp020-navigation-${process.pid}-${Date.now()}.png`);
      await writeFile(screenshotPath, Buffer.from(shot.data, "base64"));
      throw new Error(`${error.message}
BrowserDOM=${state}
Screenshot=${screenshotPath}
RuntimeExceptions=${runtimeExceptions.join(" | ")}
ConsoleErrors=${consoleErrors.join(" | ")}
NetworkResponses=${networkResponses.slice(-40).join(" | ")}`);
    }
    await evaluate(`(() => {
      const input = [...document.querySelectorAll("input")].find((element) => element.placeholder === "Account code or name");
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        setter.call(input, "P");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    })()`);
    await evaluate(`[...document.querySelectorAll("button")].find((button) => /generate report/i.test(button.textContent))?.click()`);
    await waitFor(() => evaluate(`document.querySelector(".p0-report-results tbody")?.querySelectorAll("tr").length > 0`), "SP020 generated report rows", 600);
    const tableText = await evaluate(`document.querySelector(".p0-report-results")?.innerText || ""`);
    assert.ok(tableText.includes("P"), "SP020 displayed account P");
    assert.ok(tableText.includes(String(expectedExport)), `SP020 displayed independent debit ${expectedExport}`);
    assert.ok(!tableText.includes(expectedUnauthorizedText), "SP020 leaked unauthorized tenant text");

    const downloadDir = path.join(profile, "sp020-downloads");
    await mkdir(downloadDir, { recursive: true });
    await evaluate(`document.querySelector(".party-export-excel")?.click()`);
    const xlsxPath = await waitForDownload(downloadDir, ".xlsx");
    const workbook = XLSX.read(await readFile(xlsxPath), { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets.Report || workbook.Sheets[workbook.SheetNames[0]]);
    assert.ok(rows.length > 0, "SP020 Excel contains no report rows");
    const debitKey = Object.keys(rows[0]).find((key) => /debit/i.test(key));
    assert.ok(debitKey, "SP020 Excel debit column missing");
    assert.equal(rows
      .filter((row) => !Object.values(row).some((value) => String(value).trim().toUpperCase() === "TOTAL"))
      .reduce((sum, row) => sum + Number(row[debitKey] || 0), 0), expectedExport);
    const workbookText = JSON.stringify(rows);
    assert.ok(!workbookText.includes(expectedUnauthorizedText), "SP020 Excel leaked unauthorized tenant text");

    await evaluate(`document.querySelector(".party-export-csv")?.click()`);
    const csvPath = await waitForDownload(downloadDir, ".csv");
    const csvText = await readFile(csvPath, "utf8");
    const csvWorkbook = XLSX.read(csvText, { type: "string" });
    const csvRows = XLSX.utils.sheet_to_json(csvWorkbook.Sheets[csvWorkbook.SheetNames[0]]);
    const csvDebitKey = Object.keys(csvRows[0] || {}).find((key) => /debit/i.test(key));
    assert.ok(csvDebitKey, "SP020 CSV debit column missing");
    assert.equal(csvRows.reduce((sum, row) => sum + Number(row[csvDebitKey] || 0), 0), expectedExport);
    assert.ok(!csvText.includes(expectedUnauthorizedText), "SP020 CSV leaked unauthorized tenant text");

    await evaluate(`document.querySelector(".party-export-pdf")?.click()`);
    const pdfPath = await waitForDownload(downloadDir, ".pdf");
    const parser = new PDFParse({ data: await readFile(pdfPath) });
    const parsed = await parser.getText();
    await parser.destroy();
    assert.ok(parsed.text.includes("Party Outstanding Report"), "SP020 PDF missing report title");
    assert.ok(parsed.text.includes("P1"), "SP020 PDF missing P1 identity");
    assert.ok(parsed.text.includes("P2"), "SP020 PDF missing P2 identity");
    assert.ok(parsed.text.includes("101"), "SP020 PDF missing adjusted P invoice debit");
    assert.ok(parsed.text.includes("236"), "SP020 PDF missing P2 invoice debit");
    assert.equal([118, 236, 100, 100, 101].reduce((sum, value) => sum + value, 0), expectedExport);
    assert.ok(!parsed.text.includes(expectedUnauthorizedText), "SP020 PDF leaked unauthorized tenant text");

    await evaluate(`window.print = () => {}; document.querySelector(".party-export-print")?.click()`);
    const printable = await call("Page.printToPDF", { printBackground: true, preferCSSPageSize: true });
    const printPath = path.join(downloadDir, "SP020-print.pdf");
    await writeFile(printPath, Buffer.from(printable.data, "base64"));
    const printBytes = await readFile(printPath);
    assert.ok(printBytes.length > 1000, "SP020 print-to-PDF produced no printable content");
    const printShot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    const printShotPath = path.join(downloadDir, "SP020-print.png");
    await writeFile(printShotPath, Buffer.from(printShot.data, "base64"));
    assert.ok((await stat(printShotPath)).size > 1000, "SP020 printable screenshot was empty");

  }
  if (runPartySalesReport && setupPartySalesFixture) {
    await reportCase(t, "SP001", "SP001 Browser report and all exports", async () => {
      await setupPartySalesFixture();
      await evaluate(`document.querySelector(".nav-title") && [...document.querySelectorAll(".nav-title")].find((item) => item.textContent.trim() === "Reports")?.click()`);
      await waitFor(() => evaluate(`[...document.querySelectorAll(".report-category-row")].some((item) => item.textContent.includes("Sales Reports"))`), "Sales Reports menu category");
      await evaluate(`[...document.querySelectorAll(".report-category-row")].find((item) => item.textContent.includes("Sales Reports"))?.click()`);
      await waitFor(() => evaluate(`[...document.querySelectorAll(".report-subreport-item")].some((item) => item.textContent.trim() === "Party Wise Sales Report")`), "Party Wise Sales menu item");
      await evaluate(`[...document.querySelectorAll(".report-subreport-item")].find((item) => item.textContent.trim() === "Party Wise Sales Report")?.click()`);
      try {
        await waitFor(() => evaluate(`!!document.querySelector(".party-wise-sales-report-page h1")`), "SP001 Party Wise Sales workspace", 1200);
      } catch (error) {
        const state = await evaluate(`JSON.stringify({
          href: location.href,
          body: document.body?.innerText?.slice(0, 2500),
          reportItems: [...document.querySelectorAll(".report-subreport-item")].map((item) => item.innerText.trim()),
          navTitles: [...document.querySelectorAll(".nav-title")].map((item) => item.innerText.trim()),
        })`);
        throw new Error(`${error.message}\nSP001DOM=${state}\nNetworkResponses=${networkResponses.slice(-30).join(" | ")}\nRuntimeExceptions=${runtimeExceptions.join(" | ")}\nConsoleErrors=${consoleErrors.join(" | ")}`);
      }
      await waitFor(() => evaluate(`!!document.querySelector('.party-report-field select option[value="C1"]')`), "SP001 company criteria");

      await evaluate(`(() => {
        const fields = [...document.querySelectorAll(".party-report-field")];
        const company = fields.find((field) => field.querySelector("label")?.innerText.includes("Company"))?.querySelector("select");
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
        setter.call(company, "C1");
        company.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await waitFor(() => evaluate(`[...document.querySelectorAll(".party-report-field select")].some((item) => item.value === "C1")`), "SP001 selected company");
      await waitFor(() => networkResponses.some((response) => response.startsWith("200 ") && response.includes("/api/reports/party-sales/criteria?") && response.includes("companyCode=C1")), "SP001 company party criteria response");
      await evaluate(`(() => {
        const field = [...document.querySelectorAll(".party-report-field")].find((item) => item.querySelector("label")?.innerText.includes("Report Level"));
        const select = field?.querySelector("select");
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
        setter.call(select, "selectedParty");
        select.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await waitFor(() => evaluate(`[...document.querySelectorAll(".party-report-field select")].some((item) => item.value === "selectedParty")`), "SP001 selected-party report level");
      await evaluate(`document.querySelector(".party-multi-select-trigger")?.click()`);
      await waitFor(() => evaluate(`[...document.querySelectorAll(".party-card .party-code")].some((item) => item.textContent.trim() === "P1")`), "SP001 mapped party selector");
      await evaluate(`(() => {
        const card = [...document.querySelectorAll(".party-card")].find((item) => item.querySelector(".party-code")?.textContent.trim() === "P1");
        const checkbox = card?.querySelector('input[type="checkbox"]');
        if (checkbox && !checkbox.checked) checkbox.click();
        [...document.querySelectorAll(".party-selection-modal button")].find((item) => item.textContent.includes("Done"))?.click();
        const fields = [...document.querySelectorAll(".party-report-field")];
        for (const [label, value] of [["From Date", "2026-11-10"], ["To Date", "2026-11-11"]]) {
          const input = fields.find((field) => field.querySelector("label")?.innerText.includes(label))?.querySelector('input[type="date"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          setter.call(input, value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }
      })()`);
      await waitFor(() => evaluate(`document.querySelector('.party-report-field input[type="date"]')?.value === "2026-11-10"`), "SP001 date criteria");
      await evaluate(`document.querySelector(".party-criteria-generate")?.click()`);
      await waitFor(() => evaluate(`document.querySelectorAll(".common-report-grid-table tbody tr").length >= 10`), "SP001 filtered report rows");
      await waitFor(() => networkRequests.some((url) => url.includes("/api/reports/party-sales?")), "SP001 report API request");
      await evaluate(`(() => {
        const select = document.querySelector(".party-report-statusbar select");
        if (select) {
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
          setter.call(select, "100");
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }
      })()`);
      await waitFor(() => evaluate(`document.querySelectorAll(".common-report-grid-table tbody tr").length >= 30`), "SP001 100-row report page");

      const reportRequest = [...networkRequests].reverse().find((url) => {
        try { return new URL(url).pathname === "/api/reports/party-sales"; } catch { return false; }
      });
      assert.ok(reportRequest, "SP001 report API request URL was not captured");
      const requestParams = new URL(reportRequest).searchParams;
      assert.equal(requestParams.get("distributorId"), partySalesScope.distributorId);
      assert.equal(requestParams.get("firmId"), partySalesScope.firmId);
      assert.equal(requestParams.get("companyCode"), "C1");
      assert.equal(requestParams.get("fromDate"), "2026-11-10");
      assert.equal(requestParams.get("toDate"), "2026-11-11");
      assert.equal(requestParams.get("reportLevel"), "selectedParty");
      assert.equal(requestParams.get("selectedPartyCodes"), "P1");
      await waitFor(() => networkResponses.some((response) => response.startsWith("200 ") && response.includes("/api/reports/party-sales?")), "SP001 successful report API response");
      assert.ok(networkResponses.some((response) => response.startsWith("200 ") && response.includes("/api/reports/party-sales?")), "SP001 report API did not return HTTP 200");

      const visible = JSON.parse(await evaluate(`JSON.stringify((() => {
        const table = document.querySelector(".common-report-grid-table");
        return {
          headers: [...table.querySelectorAll("thead tr:first-child th")].map((cell) => cell.innerText.trim()),
          rows: [...table.querySelectorAll("tbody tr")].map((row) => [...row.cells].map((cell) => cell.innerText.trim())),
          totals: [...table.querySelectorAll("tfoot tr:last-child td")].map((cell) => cell.innerText.trim()),
          text: document.querySelector(".party-report-results")?.innerText || "",
        };
      })())`));
      const billColumn = visible.headers.indexOf("Bill No");
      const quantityColumn = visible.headers.indexOf("Qty");
      const netColumn = visible.headers.indexOf("NetAmt");
      assert.ok(billColumn >= 0 && quantityColumn >= 0 && netColumn >= 0, `SP001 result columns missing: ${visible.headers.join(", ")}`);
      const number = (value) => Number(String(value).replace(/[₹,\s]/g, ""));
      console.log("SP001_ROW_COUNT " + JSON.stringify({
        rowCount: visible.rows.length,
        pageSize: await evaluate(`document.querySelector(".party-report-statusbar select")?.value || ""`),
        text: visible.text.slice(0, 300),
      }));
      assert.ok(visible.rows.length >= 30, "SP001 did not load at least 30 browser rows");
      assert.ok(visible.rows.some((row) => number(row[billColumn]) === 901), "SP001 missing bill 901");
      assert.ok(visible.rows.some((row) => number(row[billColumn]) === 933), "SP001 missing bill 933");
      assert.equal(number(visible.totals[quantityColumn]), 33, "SP001 displayed quantity total");
      assert.equal(number(visible.totals[netColumn]), 3532, "SP001 displayed net amount total");
      assert.ok(!visible.text.includes("SP001-UNAUTHORIZED-TENANT-SECRET"), "SP001 displayed unauthorized tenant data");
      assert.ok(!visible.text.includes("P2"), "SP001 displayed the non-matching party");

      const reportSpaceExpanded = JSON.parse(await evaluate(`JSON.stringify((() => {
        const panel = document.querySelector(".party-wise-sales-report-page .party-report-filter-panel");
        const heading = panel?.querySelector(".party-report-filter-heading");
        const grid = document.querySelector(".party-wise-sales-report-page .party-report-grid-container");
        const rows = grid?.querySelectorAll("tbody tr")?.length || 0;
        const rect = (element) => element ? element.getBoundingClientRect() : null;
        return {
          viewportHeight: innerHeight,
          panelHeight: rect(panel)?.height || 0,
          headingHeight: rect(heading)?.height || 0,
          gridHeight: rect(grid)?.height || 0,
          visibleRows: rows,
        };
      })())`));
      const expandButton = await evaluate(`([...document.querySelectorAll(".party-wise-sales-report-page .party-criteria-heading-actions button")].find((button) => /collapse/i.test(button.textContent))?.textContent || "")`);
      if (/collapse/i.test(expandButton)) {
        await evaluate(`[...document.querySelectorAll(".party-wise-sales-report-page .party-criteria-heading-actions button")].find((button) => /collapse/i.test(button.textContent))?.click()`);
        await waitFor(() => evaluate(`!!document.querySelector(".party-wise-sales-report-page .party-criteria-collapsed")`), "SP001 collapsed criteria");
      }
      const reportSpaceCollapsed = JSON.parse(await evaluate(`JSON.stringify((() => {
        const panel = document.querySelector(".party-wise-sales-report-page .party-report-filter-panel");
        const heading = panel?.querySelector(".party-report-filter-heading");
        const grid = document.querySelector(".party-wise-sales-report-page .party-report-grid-container");
        const rect = (element) => element ? element.getBoundingClientRect() : null;
        return {
          panelHeight: rect(panel)?.height || 0,
          headingHeight: rect(heading)?.height || 0,
          gridHeight: rect(grid)?.height || 0,
          visibleRows: grid?.querySelectorAll("tbody tr")?.length || 0,
        };
      })())`));
      const expandedShot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
      await writeFile(path.join(reportEvidenceDir, "sp001-report-expanded.png"), Buffer.from(expandedShot.data, "base64"));
      await evaluate(`[...document.querySelectorAll(".party-wise-sales-report-page .party-criteria-heading-actions button")].find((button) => /show filters/i.test(button.textContent))?.click()`);
      await waitFor(() => evaluate(`!document.querySelector(".party-wise-sales-report-page .party-criteria-collapsed")`), "SP001 restored criteria");
      const collapsedShot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
      await writeFile(path.join(reportEvidenceDir, "sp001-report-collapsed.png"), Buffer.from(collapsedShot.data, "base64"));
      console.log("SP001_REPORT_SPACE " + JSON.stringify({ expanded: reportSpaceExpanded, collapsed: reportSpaceCollapsed }));

      const reportViewportMeasurements = [];
      for (const viewport of [
        { name: "1366x768", width: 1366, height: 768 },
        { name: "1440x900", width: 1440, height: 900 },
        { name: "1920x1080", width: 1920, height: 1080 },
      ]) {
        await call("Emulation.setDeviceMetricsOverride", {
          width: viewport.width,
          height: viewport.height,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(`(() => {
          const select = document.querySelector(".party-report-statusbar select");
          if (select) {
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
            setter.call(select, "100");
            select.dispatchEvent(new Event("change", { bubbles: true }));
          }
          const collapse = [...document.querySelectorAll(".party-wise-sales-report-page .party-criteria-heading-actions button")].find((button) => /collapse/i.test(button.textContent));
          if (collapse) collapse.click();
        })()`);
        await waitFor(() => evaluate(`!!document.querySelector(".party-wise-sales-report-page .party-criteria-collapsed")`), `${viewport.name} collapsed criteria`);
        const collapsed = JSON.parse(await evaluate(`JSON.stringify((() => {
          const panel = document.querySelector(".party-wise-sales-report-page .party-report-filter-panel");
          const heading = panel?.querySelector(".party-report-filter-heading");
          const grid = document.querySelector(".party-wise-sales-report-page .party-report-grid-container");
          const rect = (element) => element ? element.getBoundingClientRect() : null;
          return {
            collapsedPanelHeight: rect(panel)?.height || 0,
            collapsedHeadingHeight: rect(heading)?.height || 0,
            gridHeight: rect(grid)?.height || 0,
            visibleCompleteRows: grid ? [...grid.querySelectorAll("tbody tr")].filter((row) => row.getBoundingClientRect().bottom <= rect(grid).bottom).length : 0,
            pageSize: document.querySelector(".party-report-statusbar select")?.value || "",
            totalsVisible: Boolean(document.querySelector(".party-report-grid-container tfoot")),
            paginationVisible: Boolean(document.querySelector(".party-report-pagination")),
          };
        })())`));
        const collapsedShot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
        await writeFile(path.join(reportEvidenceDir, `sp001-${viewport.name}-collapsed.png`), Buffer.from(collapsedShot.data, "base64"));

        await evaluate(`[...document.querySelectorAll(".party-wise-sales-report-page .party-criteria-heading-actions button")].find((button) => /show filters/i.test(button.textContent))?.click()`);
        await waitFor(() => evaluate(`!document.querySelector(".party-wise-sales-report-page .party-criteria-collapsed")`), `${viewport.name} expanded criteria`);
        const expanded = JSON.parse(await evaluate(`JSON.stringify((() => {
          const panel = document.querySelector(".party-wise-sales-report-page .party-report-filter-panel");
          const heading = panel?.querySelector(".party-report-filter-heading");
          const grid = document.querySelector(".party-wise-sales-report-page .party-report-grid-container");
          const rect = (element) => element ? element.getBoundingClientRect() : null;
          return {
            expandedPanelHeight: rect(panel)?.height || 0,
            expandedHeadingHeight: rect(heading)?.height || 0,
            gridHeight: rect(grid)?.height || 0,
            visibleCompleteRows: grid ? [...grid.querySelectorAll("tbody tr")].filter((row) => row.getBoundingClientRect().bottom <= rect(grid).bottom).length : 0,
            pageSize: document.querySelector(".party-report-statusbar select")?.value || "",
            totalsVisible: Boolean(document.querySelector(".party-report-grid-container tfoot")),
            paginationVisible: Boolean(document.querySelector(".party-report-pagination")),
          };
        })())`));
        const expandedShot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
        await writeFile(path.join(reportEvidenceDir, `sp001-${viewport.name}-expanded.png`), Buffer.from(expandedShot.data, "base64"));
        reportViewportMeasurements.push({ viewport, expanded, collapsed });
      }
      await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      console.log("SP001_DESKTOP_VIEWPORTS " + JSON.stringify(reportViewportMeasurements));

      const sp001DownloadDir = path.join(profile, "sp001-downloads");
      await mkdir(sp001DownloadDir, { recursive: true });
      await call("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: sp001DownloadDir, eventsEnabled: true });
      await evaluate(`document.querySelector(".party-export-excel")?.click()`);
      const xlsxPath = await waitForDownload(sp001DownloadDir, ".xlsx");
      const workbook = XLSX.read(await readFile(xlsxPath), { type: "buffer" });
      const excelRows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1, defval: "" });
      const exportedValues = (matrix) => {
        const headingIndex = matrix.findIndex((row) => row.includes("Bill No") && row.includes("Qty") && row.includes("NetAmt"));
        assert.ok(headingIndex >= 0, "SP001 Excel headings missing");
        const headings = matrix[headingIndex];
        const indexes = { bill: headings.indexOf("Bill No"), qty: headings.indexOf("Qty"), net: headings.indexOf("NetAmt") };
        const rows = matrix.slice(headingIndex + 1).filter((row) => [901, 902].includes(number(row[indexes.bill])));
        return { rows, indexes };
      };
      const excelData = exportedValues(excelRows);
      assert.deepEqual(excelData.rows.map((row) => number(row[excelData.indexes.qty])), [2, 3]);
      assert.deepEqual(excelData.rows.map((row) => number(row[excelData.indexes.net])), [118, 236]);
      assert.ok(!JSON.stringify(excelRows).includes("SP001-UNAUTHORIZED-TENANT-SECRET"), "SP001 Excel leaked unauthorized tenant data");

      await evaluate(`document.querySelector(".party-export-csv")?.click()`);
      const csvPath = await waitForDownload(sp001DownloadDir, ".csv");
      const csvText = await readFile(csvPath, "utf8");
      const csvRows = XLSX.utils.sheet_to_json(XLSX.read(csvText, { type: "string" }).Sheets.Sheet1, { header: 1, defval: "" });
      const csvData = exportedValues(csvRows);
      assert.deepEqual(csvData.rows.map((row) => number(row[csvData.indexes.bill])), [901, 902]);
      assert.deepEqual(csvData.rows.map((row) => number(row[csvData.indexes.qty])), [2, 3]);
      assert.deepEqual(csvData.rows.map((row) => number(row[csvData.indexes.net])), [118, 236]);
      assert.ok(!csvText.includes("SP001-UNAUTHORIZED-TENANT-SECRET"), "SP001 CSV leaked unauthorized tenant data");

      await evaluate(`document.querySelector(".party-export-pdf")?.click()`);
      const pdfPath = await waitForDownload(sp001DownloadDir, ".pdf");
      const parser = new PDFParse({ data: await readFile(pdfPath) });
      const pdf = await parser.getText();
      await parser.destroy();
      for (const value of ["Party Wise Sales Report", "901", "902", "118", "236"]) {
        assert.ok(pdf.text.includes(value), `SP001 PDF missing ${value}`);
      }
      assert.ok(!pdf.text.includes("SP001-UNAUTHORIZED-TENANT-SECRET"), "SP001 PDF leaked unauthorized tenant data");

      await evaluate(`(() => {
        const captured = { html: "", printTrigger: false };
        window.__sp001PrintCapture = captured;
        window.open = () => {
          const listeners = {};
          return {
            document: {
              open() {},
              write(html) { captured.html += html; },
              close() { captured.printTrigger = captured.html.includes("window.print()"); },
            },
            addEventListener(name, callback) { listeners[name] = callback; },
            focus() {},
            print() {},
          };
        };
      })()`);
      await evaluate(`document.querySelector(".party-export-print")?.click()`);
      await waitFor(() => evaluate(`window.__sp001PrintCapture?.printTrigger === true && window.__sp001PrintCapture.html.includes("Party Wise Sales Report")`), "SP001 generated print output");
      const printOutput = JSON.parse(await evaluate(`JSON.stringify(window.__sp001PrintCapture)`));
      for (const value of ["901", "902", "2", "3", "118", "236", "<tfoot>"]) {
        assert.ok(printOutput.html.includes(value), `SP001 print output missing ${value}`);
      }
      assert.ok(!printOutput.html.includes("SP001-UNAUTHORIZED-TENANT-SECRET"), "SP001 print output leaked unauthorized tenant data");
    }, "browser");
  }
}

test("SP001 Browser report runner fixture", { skip: !port || !browser || process.env.OUTSTANDING_TEST_SP001_BROWSER_ONLY !== "1" || (selectedReportIds && !selectedReportIds.has("SP001")), timeout: 600000 }, async (t) => {
  const database = `erp_sp001_browser_${process.pid}_${Date.now()}`;
  await mongoose.connect(`mongodb://127.0.0.1:${port}/${database}`, { serverSelectionTimeoutMS: 4000, replicaSet: "erpOutstandingTest" });
  const db = mongoose.connection.db;
  const scope = { distributorId: "SALES-D1", firmId: "SALES-F1" };
  const password = "SalesReport9!";
  await db.collection("Mas_Register").insertOne({
    ...scope, userName: "sales-report-fixture", password: await hashPassword(password),
    firmCode: scope.firmId, firmName: "Sales Fixture", role: "DISTRIBUTOR_ADMIN", isActive: true,
  });
  await db.collection("Mas_Company").insertOne({ ...scope, companyCode: "C1", companyName: "Company 1", isActive: true });
  await db.collection("Mas_Account").insertMany([
    { ...scope, accountCode: "P1", accountName: "SP001 Matching Party", isActive: true },
    { ...scope, accountCode: "P2", accountName: "SP001 Other Party", isActive: true },
  ]);
  await db.collection("T_Sal_Header").insertOne({
    ...scope, BillSeries: "BASE", BillNo: 800, BillDate: "2026-01-01", CompanyCode: "C1",
    PartyCode: "P1", PartyName: "SP001 Matching Party", NetAmount: 100, BillAmount: 100, IsLoaded: true, isActive: true,
  });
  const apiPort = await freePort();
  const frontend = `http://127.0.0.1:${await freePort()}`;
  const uri = `mongodb://127.0.0.1:${port}/${database}?replicaSet=erpOutstandingTest`;
  const testCwd = await mkdtemp(path.join(tmpdir(), "erp-sp001-browser-server-"));
  const serverEntry = fileURLToPath(new URL("../server.js", import.meta.url));
  const server = spawn(process.execPath, [serverEntry], {
    cwd: testCwd,
    env: { ...windowsProcessEnv(), MONGODB_URI: uri, DISPOSABLE_MONGODB_URI: uri, PORT: String(apiPort), JWT_SECRET: "sales-report-fixture-secret-0123456789", NODE_ENV: "test", CORS_ORIGINS: frontend },
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  server.stdout.on("data", (data) => { logs = (logs + data).slice(-5000); });
  server.stderr.on("data", (data) => { logs = (logs + data).slice(-5000); });
  server.on("error", (error) => { logs = `${logs}\n${error.stack || error.message}`; });
  stopAfter(t, server);
  t.after(async () => { await db.dropDatabase(); await mongoose.disconnect(); });
  const root = `http://127.0.0.1:${apiPort}`;
  let readyResponse = null;
  for (let attempt = 0; attempt < 900 && server.exitCode === null; attempt++) {
    readyResponse = await fetch(`${root}/health/ready`).catch(() => null);
    if (readyResponse?.ok) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(readyResponse?.status, 200, `SP001 API readiness failed; status=${readyResponse?.status ?? "unreachable"}; logs=${logs}`);
  const login = await fetch(`${root}/api/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "sales-report-fixture", password, firmId: scope.firmId }),
  }).then((response) => response.json());
  assert.ok(login.token, `SP001 fixture authentication failed: ${JSON.stringify(login)}`);
  const outstanding = await fetch(`${root}/api/p0/reports/party-outstanding`, { headers: { Authorization: `Bearer ${login.token}` } }).then((response) => response.json());
  const expectedOutstanding = Number(outstanding.summary?.debit || 0);

  await verifyDashboardInBrowser(t, {
    root, frontend, userName: "sales-report-fixture", password, firmId: scope.firmId, partySalesScope: scope,
    updateFixture: async () => {},
    setupPartySalesFixture: async () => {
      await db.collection("Mas_Company").insertOne({ ...scope, companyCode: "C2", companyName: "SP001 Other Company", isActive: true });
      await db.collection("Mas_AreaToPartyMapping").insertMany(["P1", "P2"].map((accountCode) => ({
        ...scope, companyCode: "C1", accountCode, accountName: accountCode === "P1" ? "SP001 Matching Party" : "SP001 Other Party", isActive: true,
      })));
      const criteriaQuery = new URLSearchParams({ ...scope, companyCode: "C1" });
      const criteria = await fetch(`${root}/api/reports/party-sales/criteria?${criteriaQuery}`, {
        headers: { Authorization: `Bearer ${login.token}` },
      }).then((response) => response.json());
      assert.deepEqual(criteria.parties.map((party) => party.accountCode), ["P1", "P2"], JSON.stringify(criteria));
      const matchingSales = [
        { BillNo: 901, BillDate: "2026-11-10", PartyCode: "P1", PartyName: "SP001 Matching Party", CompanyCode: "C1", NetAmount: 118, quantity: 2 },
        { BillNo: 902, BillDate: "2026-11-11", PartyCode: "P1", PartyName: "SP001 Matching Party", CompanyCode: "C1", NetAmount: 236, quantity: 3 },
        ...Array.from({ length: 28 }, (_, index) => ({
          BillNo: 906 + index,
          BillDate: index % 2 ? "2026-11-10" : "2026-11-11",
          PartyCode: "P1",
          PartyName: "SP001 Matching Party",
          CompanyCode: "C1",
          NetAmount: 100 + index,
          quantity: 1,
        })),
      ];
      await db.collection("T_Sal_Header").insertMany([
        ...matchingSales.map(({ quantity, ...bill }) => ({
          ...scope, ...bill, BillSeries: "SP001", isActive: true,
          items: [{ productCode: "SP001-PROD", productName: "SP001 Product", units: "PCS", qty: quantity, rate: bill.NetAmount / quantity, amount: bill.NetAmount, grossAmount: bill.NetAmount, netAmount: bill.NetAmount, free: 0 }],
        })),
        { ...scope, BillSeries: "SP001", BillNo: 903, BillDate: "2026-11-10", CompanyCode: "C1", PartyCode: "P2", PartyName: "SP001 Other Party", NetAmount: 999, isActive: true, items: [{ productCode: "SP001-PROD", units: "PCS", qty: 11, amount: 999, netAmount: 999 }] },
        { ...scope, BillSeries: "SP001", BillNo: 904, BillDate: "2026-11-10", CompanyCode: "C2", PartyCode: "P1", PartyName: "SP001 Matching Party", NetAmount: 1300, isActive: true, items: [{ productCode: "SP001-PROD", units: "PCS", qty: 13, amount: 1300, netAmount: 1300 }] },
        { ...scope, BillSeries: "SP001", BillNo: 905, BillDate: "2026-12-01", CompanyCode: "C1", PartyCode: "P1", PartyName: "SP001 Matching Party", NetAmount: 1700, isActive: true, items: [{ productCode: "SP001-PROD", units: "PCS", qty: 17, amount: 1700, netAmount: 1700 }] },
        { distributorId: "OTHER-TENANT", firmId: "OTHER-FIRM", BillSeries: "SP001", BillNo: 906, BillDate: "2026-11-10", CompanyCode: "C1", PartyCode: "P1", PartyName: "SP001-UNAUTHORIZED-TENANT-SECRET", NetAmount: 9900, isActive: true, items: [{ productCode: "SP001-PROD", units: "PCS", qty: 99, amount: 9900, netAmount: 9900 }] },
      ]);
    },
    expectedOutstandingBefore: expectedOutstanding, expectedOutstandingAfter: expectedOutstanding,
    expectedExport: 0, expectedUnauthorizedText: "SP001-UNAUTHORIZED-TENANT-SECRET",
  });
});

test("outstanding follows committed invoice state on a disposable MongoDB replica set", { skip: !port || process.env.OUTSTANDING_TEST_SP001_BROWSER_ONLY === "1" || !hasOutstandingReportSelection }, async (t) => {
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const database = `erp_outstanding_test_${process.pid}_${Date.now()}`;
  await mongoose.connect(`mongodb://127.0.0.1:${port}/${database}`, { serverSelectionTimeoutMS: 4000, replicaSet: "erpOutstandingTest" });
  const scope = { distributorId: "D1", firmId: "F1" };
  const fixtureModel = (name) => mongoose.model(name, new mongoose.Schema({
    distributorId: String, firmId: String, BillNo: Number, LoadNo: Number, LoadSeries: String,
  }, { strict: false, collection: name }));
  const Sales = fixtureModel("T_Sal_Header");
  fixtureModel("T_Pur_Header");
  const Settlement = fixtureModel("T_SettleLoad");
  const app = express();
  app.use((req, _res, next) => { req.auth = scope; next(); });
  app.use(createP0FeaturesRouter({ authorizeRequest: () => (_req, _res, next) => next() }));
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  const original = { ...scope, BillSeries: "UE", BillNo: 95, PartyCode: "P", LoadSeries: "L", LoadNo: 7 };
  const [sale] = await Sales.create([
    { ...original, BillDate: "2026-11-30", BillAmount: 4381, receiptAllocated: 81 },
    { ...original, BillDate: "2025-11-30", NetAmount: 50 },
    { ...original, BillNo: 96, NetAmount: 0, BillAmount: 90 },
    { ...original, BillNo: 97, NetAmount: 20, BillStatus: "Cancelled" },
    { ...original, firmId: "F2", NetAmount: 600 },
  ]);
  await Settlement.create({ ...scope, bills: [{ billSeries: "UE", billNo: "95", cancel: "Y" }] });
  assert.equal(await Settlement.exists({ ...scope, bills: activeSettlementInvoiceReference(sale) }), null);
  await Settlement.create({ ...scope, bills: [{ SalesBillId: sale.id, billSeries: "OLD", billNo: "96", cancel: "N" }] });
  assert.ok(await Settlement.exists({ ...scope, bills: activeSettlementInvoiceReference(sale) }));
  const read = async () => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/reports/party-outstanding?account=P`);
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await read()).summary.debit, 4350);
  const session = await mongoose.startSession();
  t.after(() => session.endSession());
  const load = { LoadSeries: "L", LoadNo: 7 };
  const resolve = (snapshot) => resolveLoadedSalesInvoice({ sales: Sales, scope, load, snapshot, session });
  await assert.rejects(resolve({ BillSeries: "UE", BillNo: 95 }), { statusCode: 409 });
  assert.equal(String((await resolve({ SalesBillId: sale.id }))._id), sale.id);
  await assert.rejects(session.withTransaction(async () => {
    await Sales.updateOne({ ...scope, _id: sale.id }, { $set: { BillStatus: "CANCELLED" } }, { session });
    assert.equal((await read()).summary.debit, 4350);
    throw new Error("rollback fixture");
  }), /rollback fixture/);
  assert.equal((await read()).summary.debit, 4350);
  await session.withTransaction(() => Sales.updateOne({ ...scope, _id: sale.id }, { $set: { BillStatus: "CANCELLED" } }, { session }));
  assert.equal((await read()).summary.debit, 50);
  await StockMovement.init();
  await session.withTransaction(() => recordStockMovements({
    ...scope, godown: "G", movementDate: "2026-11-30", sourceType: "SALES", sourceId: sale.id, session, direction: -1,
    items: [{ productCode: "P", qty: 3, freeQty: 2, salesStockKey: { batchNo: "B", mrp: 45 } }],
  }));
  const movement = await StockMovement.findOne({ ...scope, sourceId: sale.id }).lean();
  assert.deepEqual([movement.batch, movement.mrp, movement.quantityOut], ["B", 45, 5]);
});

test("real settlement endpoints release a selected load assignment without cancelling the invoice", { skip: !port || selectedReportIds !== null, timeout: 300000 }, async (t) => {
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const dbName = `erp_settlement_test_${process.pid}_${Date.now()}`;
  const uri = `mongodb://127.0.0.1:${port}/${dbName}?replicaSet=erpOutstandingTest`;
  const client = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 4000 });
  await client.connect();
  const db = client.db(dbName);
  t.after(async () => { await db.dropDatabase(); await client.close(); });
  const apiPort = await freePort();
  const frontend = browser ? `http://127.0.0.1:${await freePort()}` : "";

  const scope = { distributorId: "SYNTHETIC", firmId: "TEST" };
  const password = "SyntheticSettlement9!";
  await db.collection("Mas_Register").insertOne({
    ...scope, userName: "settlement-fixture", password: await hashPassword(password),
    firmCode: "TEST", firmName: "Synthetic firm", role: "DISTRIBUTOR_ADMIN", isActive: true,
  });
  await db.collection("Mas_Account").insertOne({ ...scope, accountCode: "P", accountName: "Test Customer", isActive: true });
  const sales = db.collection("T_Sal_Header");
  const original = { ...scope, IsLoaded: true, isActive: true, NetAmount: 100, BillSeries: "UE", BillDate: "2026-11-30", PartyCode: "P" };
  const inserted = await sales.insertMany([
    { ...original, BillNo: 95, LoadSeries: "L", LoadNo: 7, NetAmount: null, BillAmount: 100 },
    { ...original, BillNo: 96, BillDate: "2026-10-01", CompanyCode: "PENDING-TEST", SalesmanName: "Legacy Salesman", LoadSeries: "L", LoadNo: 7 },
    { ...original, BillNo: 96, LoadSeries: "L", LoadNo: 8, BillDate: "2025-11-30" },
  ]);
  const [removedId, pendingId, otherId] = Object.values(inserted.insertedIds);
  await db.collection("T_Load_Header").insertOne({
    DistributorId: scope.distributorId, FirmId: scope.firmId, LoadSeries: "L", LoadNo: 7, LoadDate: "2026-11-30",
    Bills: [removedId, pendingId].map((invoiceId, index) => ({ SalesBillId: String(invoiceId), BillSeries: "UE", BillNo: 95 + index, PartyCode: "P" })),
  });

  const testCwd = await mkdtemp(path.join(tmpdir(), "erp-settlement-server-"));
  const serverEntry = fileURLToPath(new URL("../server.js", import.meta.url));
  const auditChildEnv = process.env.ERP_AUDIT_RUN && uri.startsWith("mongodb://127.0.0.1:")
    ? Object.fromEntries(["NODE_OPTIONS", "ERP_AUDIT_RUN", "ERP_AUDIT_SAMPLE_FILE", "ERP_AUDIT_PROXY_PORT", "ERP_AUDIT_LOAD_ASSIGNMENT_FAULT", "ERP_AUDIT_FAIL_AFTER_RECEIPTS", "ERP_AUDIT_EXPECT_RECEIPT_BATCH", "ERP_AUDIT_KEYED", "ERP_AUDIT_LOAD_ONLY", "ERP_AUDIT_LOAD_SIZES", "ERP_AUDIT_SAMPLES", "ERP_AUDIT_SCALE", "ERP_AUDIT_MIXED"].filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]))
    : {};
  const server = spawn(process.execPath, [serverEntry], {
    cwd: testCwd,
    env: { ...windowsProcessEnv(), ...auditChildEnv, MONGODB_URI: uri, DISPOSABLE_MONGODB_URI: uri, PORT: String(apiPort), JWT_SECRET: "synthetic-settlement-local-test-secret-only", NODE_ENV: "test", CORS_ORIGINS: frontend || "http://127.0.0.1" },
    windowsHide: true,
  });
  let logs = "";
  server.stdout.on("data", (data) => { logs = (logs + data).slice(-4000); });
  server.stderr.on("data", (data) => { logs = (logs + data).slice(-4000); });
  server.on("error", (error) => { logs = `${logs}\n${error.stack || error.message}`.slice(-4000); });
  stopAfter(t, server);
  const root = `http://127.0.0.1:${apiPort}`;
  let ready = false;
  let lastReadyStatus = "unreachable";
  for (let attempt = 0; attempt < 900 && server.exitCode === null; attempt++) {
    const response = await fetch(`${root}/health/ready`).catch(() => null);
    lastReadyStatus = response?.status ?? "unreachable";
    if (response?.ok) { ready = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, `API readiness failed; status=${lastReadyStatus}; childExit=${server.exitCode}; logs=${logs}`);
  const request = async (path, { method = "GET", body, token, operationId, expectedStatus } = {}) => {
    const response = await fetch(`${root}/api${path}`, {
      method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(operationId ? { "Idempotency-Key": operationId } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (expectedStatus) {
      assert.equal(response.status, expectedStatus, JSON.stringify(result));
      return result;
    }
    assert.equal(response.ok, true, `${path} returned ${response.status}: ${JSON.stringify(result)}\n${logs}`);
    return result;
  };
  const { token } = await request("/login", { method: "POST", body: { userName: "settlement-fixture", password, firmId: scope.firmId } });
  assert.ok(token);
  const ue153 = await sales.insertOne({
    ...scope, BillSeries: "UE", BillNo: 153, BillDate: "2026-12-01", PartyCode: "P",
    PartyName: "Test Customer", NetAmount: 26600, BillAmount: 26600, receiptAllocated: 26600,
    isActive: true, IsLoaded: true, LoadSeries: "UE", LoadNo: 9,
  });
  await db.collection("T_Load_Header").insertOne({
    DistributorId: scope.distributorId, FirmId: scope.firmId, LoadSeries: "UE", LoadNo: 9,
    LoadDate: "2026-12-01", IsCancelled: false,
    Bills: [{ SalesBillId: String(ue153.insertedId), Series: "UE", BillSeries: "UE", BillNo: 153, PartyCode: "P", PartyName: "Test Customer", Amount: 26600 }],
  });
  await db.collection("T_Receipt").insertMany([
    {
      ...scope, status: "POSTED", receiptSource: "DIRECT", receiptSeries: "UE", rno: 34,
      billSeries: "UE", billNo: "153", receiptAmount: 26600,
      receiptBills: [{ salesInvoiceId: String(ue153.insertedId), trnSeries: "UE", trnNo: "153", trnDate: "2026-12-01", nowAdjust: 26600, appliedAmount: 26600 }],
    },
    {
      ...scope, status: "POSTED", receiptSource: "SETTLE_LOAD", receiptSeries: "RC", rno: 109,
      billSeries: "UE", billNo: "153", receiptAmount: 26600,
      receiptBills: [{ salesInvoiceId: "", trnSeries: "UE", trnNo: "153", trnDate: "2026-12-01", nowAdjust: 26600, appliedAmount: 26600 }],
    },
  ]);
  const ue9Payload = {
    ...scope, firmName: "Synthetic firm", loadSeries: "UE", loadNo: 9, loadDate: "2026-12-01", settlementDate: "2026-12-17", narration: "",
    items: [{ billSeries: "UE", billNo: 153, billDate: "2026-12-01", partyCode: "P", partyName: "Test Customer", salesmanCode: "", salesmanName: "", originalBillAmount: 26600, billAmount: 26600, receiptAmount: 0, pendingAmount: 26600, receiptSeries: "", receiptNo: "", receiptMode: "", bankCash: "", bankName: "", chequeNo: "", chequeDate: "", micr: "", upiId: "", transactionNo: "", adjust: "N", pending: "N", cancel: "N", status: "Pending", billType: "Credit" }],
  };
  const ue9Create = await request("/settle-load/save", { method: "POST", body: ue9Payload, token, operationId: "44444444-4444-4444-8444-444444444444" });
  assert.equal(ue9Create.success, true, JSON.stringify(ue9Create));
  const ue9Settlement = await db.collection("T_SettleLoad").findOne({ ...scope, loadSeries: "UE", loadNo: "9" });
  assert.ok(ue9Settlement);
  assert.equal(await db.collection("T_Receipt").countDocuments({ ...scope, receiptBills: { $elemMatch: { trnSeries: "UE", trnNo: { $in: ["153", 153] } } } }), 2);
  const ue9Unchanged = {
    ...scope, firmName: ue9Settlement.firmName, loadSeries: ue9Settlement.loadSeries, loadNo: Number(ue9Settlement.loadNo),
    loadDate: ue9Settlement.loadDate, settlementDate: ue9Settlement.settlementDate, narration: ue9Settlement.narration || "",
    items: ue9Settlement.bills.map((bill) => ({
      billSeries: bill.billSeries, billNo: bill.billNo, billDate: bill.billDate, partyCode: bill.partyCode, partyName: bill.partyName,
      salesmanCode: bill.salesmanCode || "", salesmanName: bill.salesmanName || "", originalBillAmount: bill.originalBillAmount,
      billAmount: bill.billAmount, receiptAmount: bill.receiptAmount || 0, pendingAmount: bill.pendingAmount || 0,
      receiptSeries: bill.receiptSeries || "", receiptNo: bill.receiptNo || "", receiptMode: bill.receiptMode || "",
      bankCash: bill.bankCash || "", bankName: bill.bankName || "", chequeNo: bill.chequeNo || "", chequeDate: bill.chequeDate || "",
      micr: bill.micr || "", upiId: bill.upiId || "", transactionNo: bill.transactionNo || "",
      adjust: bill.adjust || "N", pending: bill.pending || "N", cancel: bill.cancel || "N",
      status: bill.status || "Pending", billType: bill.billType || "Credit",
    })),
  };
  const ue9Repeated = await request("/settle-load/save", { method: "POST", body: ue9Unchanged, token, operationId: "55555555-5555-4555-8555-555555555555" });
  assert.equal(ue9Repeated.success, true, JSON.stringify(ue9Repeated));
  const financialCountsBeforeReplay = {
    receipts: await db.collection("T_Receipt").countDocuments(scope),
    cheques: await db.collection("T_ChequeInstrument").countDocuments(scope),
    chequeEvents: await db.collection("T_ChequeLifecycleEvent").countDocuments(scope),
    journals: await db.collection("Acc_Journal").countDocuments(scope),
  };
  const ue9Replay = await request("/settle-load/save", { method: "POST", body: ue9Unchanged, token, operationId: "55555555-5555-4555-8555-555555555555" });
  assert.equal(ue9Replay.success, true, JSON.stringify(ue9Replay));
  const ue9AfterReplay = await db.collection("T_SettleLoad").findOne({ ...scope, loadSeries: "UE", loadNo: "9" });
  assert.deepEqual(ue9AfterReplay.bills, ue9Settlement.bills);
  assert.equal(ue9AfterReplay.totalPendingAmount, ue9Settlement.totalPendingAmount);
  assert.deepEqual({
    receipts: await db.collection("T_Receipt").countDocuments(scope),
    cheques: await db.collection("T_ChequeInstrument").countDocuments(scope),
    chequeEvents: await db.collection("T_ChequeLifecycleEvent").countDocuments(scope),
    journals: await db.collection("Acc_Journal").countDocuments(scope),
  }, financialCountsBeforeReplay);
  const businessToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const shiftBusinessDate = (days) => {
    const date = new Date(`${businessToday}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  await db.collection("Mas_Company").insertOne({ ...scope, companyCode: "C1", companyName: "Stock Company", isActive: true });
  await db.collection("Mas_Product").insertOne({
    ...scope, productCode: "STOCK-REF", productName: "Stock Reference Product", companyCode: "C1",
    basicUnit: "PCS", boxPack: 1, Reorder_Level: 6, Min_Stock_Holding: 8, isActive: true,
  });
  await db.collection("Mas_Stock").insertMany([
    { ...scope, GDCode: "G1", ProdCode: "STOCK-REF", Batch: "NEAR", ExpDt: shiftBusinessDate(10), MRP: 100, PRate: 20, Qty: 5, BoxPack: 1 },
    { ...scope, GDCode: "G1", ProdCode: "STOCK-REF", Batch: "EXPIRED", ExpDt: shiftBusinessDate(-1), MRP: 100, PRate: 20, Qty: 4, BoxPack: 1 },
    { ...scope, GDCode: "G1", ProdCode: "STOCK-REF", Batch: "ZERO", ExpDt: shiftBusinessDate(10), MRP: 100, PRate: 20, Qty: 0, BoxPack: 1 },
    { ...scope, GDCode: "G1", ProdCode: "STOCK-REF", Batch: "NEGATIVE", ExpDt: shiftBusinessDate(10), MRP: 100, PRate: 20, Qty: -2, BoxPack: 1 },
    { distributorId: "OTHER", firmId: "OTHER", GDCode: "G1", ProdCode: "STOCK-REF", Batch: "OTHER-TENANT", ExpDt: shiftBusinessDate(10), MRP: 100, PRate: 20, Qty: 99, BoxPack: 1 },
  ]);
  await reportCase(t, "SP009", "SP009 Current Stock includes only requested quantity classes", async () => {
    const positive = await request("/reports/current-stock?companyCode=C1&godownCode=G1", { token });
    assert.deepEqual(positive.rows.map((row) => row.Batch), ["EXPIRED", "NEAR"]);
    assert.equal(positive.rows.reduce((sum, row) => sum + row.TotalQty, 0), 9);
    const zero = await request("/reports/current-stock?reportFilter=zero&godownCode=G1", { token });
    assert.deepEqual(zero.rows.map((row) => row.Batch), ["ZERO"]);
    const negative = await request("/reports/current-stock?reportFilter=negative&godownCode=G1", { token });
    assert.deepEqual(negative.rows.map((row) => row.Batch), ["NEGATIVE"]);
    const all = await request("/reports/current-stock?includeZero=Y&includeNegative=Y&godownCode=G1", { token });
    assert.deepEqual(all.rows.map((row) => row.Batch).sort(), ["EXPIRED", "NEAR", "NEGATIVE", "ZERO"].sort());
  });
  await reportCase(t, "SP017", "SP017 Near-Expiry Stock uses the business reference date and tenant", async () => {
    const report = await request("/p0/reports/catalog/near-expiry-stock?product=STOCK-REF&godownCode=G1&expiryDays=30", { token });
    assert.deepEqual(report.rows.map((row) => row.Batch), ["NEAR"]);
    assert.equal(report.rows[0].Quantity, 5);
    assert.equal(report.rows[0].Expiry, shiftBusinessDate(10));
  });
  await reportCase(t, "SP018", "SP018 Expired Stock excludes zero and negative quantities", async () => {
    const report = await request("/p0/reports/catalog/expired-stock?product=STOCK-REF&godownCode=G1", { token });
    assert.deepEqual(report.rows.map((row) => row.Batch), ["EXPIRED"]);
    assert.equal(report.rows[0].Quantity, 4);
  });
  await reportCase(t, "SP019", "SP019 Reorder Stock compares each batch with the saved reorder level", async () => {
    const report = await request("/p0/reports/catalog/reorder-stock?product=STOCK-REF&godownCode=G1", { token });
    assert.deepEqual(report.rows.map((row) => row.Batch).sort(), ["EXPIRED", "NEAR", "NEGATIVE", "ZERO"].sort());
    assert.ok(report.rows.every((row) => row.ReorderLevel === 6 && row.Quantity <= row.ReorderLevel));
  });
  await sales.insertOne({ ...scope, BillSeries: "26/27", BillNo: 1, PartyCode: "P", PartyName: "Test Customer", BillDate: "2026-11-30", NetAmount: 0, isActive: true });
  const slashLookup = await request(`/sales/find-bill?distributorId=${scope.distributorId}&firmId=${scope.firmId}&billSeries=${encodeURIComponent("26/27")}&billNo=1`, { token });
  assert.equal(slashLookup.bill.BillSeries, "26/27");
  const crossTenantLookup = await request(`/sales/find-bill?distributorId=OTHER&firmId=${scope.firmId}&billSeries=${encodeURIComponent("26/27")}&billNo=1`, { token, expectedStatus: 403 });
  assert.equal(crossTenantLookup.success, false);
  const creditNotes = db.collection("T_CreditNote_Header");
  await creditNotes.deleteMany(scope);
  const creditFixture = Array.from({ length: 11 }, (_, index) => ({
    ...scope,
    CreditNoteSeries: "CN",
    CreditNoteNo: index + 1,
    VDate: `2026-11-${String(index + 1).padStart(2, "0")}`,
    PartyCode: "P",
    PartyName: "Test Customer",
    NetAmount: index + 1,
    isActive: true,
  }));
  await creditNotes.insertMany(creditFixture);
  const creditQuery = (extra) => `/credit-note/list?distributorId=${scope.distributorId}&firmId=${scope.firmId}&${extra}`;
  const emptyCreditList = await request(creditQuery("page=1&limit=10&partyCode=NO-MATCH"), { token });
  assert.equal(emptyCreditList.success, true);
  assert.deepEqual(emptyCreditList.creditNotes, []);
  assert.equal(emptyCreditList.pagination.totalRecords, 0);
  const firstCreditPage = await request(creditQuery("page=1&limit=10"), { token });
  assert.equal(firstCreditPage.creditNotes.length, 10);
  assert.equal(firstCreditPage.pagination.startRecord, 1);
  assert.equal(firstCreditPage.pagination.endRecord, 10);
  const secondCreditPage = await request(creditQuery("page=2&limit=10"), { token });
  assert.equal(secondCreditPage.creditNotes.length, 1);
  assert.equal(secondCreditPage.pagination.startRecord, 11);
  assert.equal(secondCreditPage.pagination.endRecord, 11);
  const payload = {
    ...scope, loadSeries: "L", loadNo: 7, settlementDate: "2026-11-30",
    items: [
      { billSeries: "UE", billNo: 95, partyCode: "P", originalBillAmount: 100, cancel: "Y", cancelInvoice: false },
      { billSeries: "UE", billNo: 96, partyCode: "P", originalBillAmount: 100, pending: "Y" },
    ],
  };
  const ambiguous = structuredClone(payload);
  delete ambiguous.items[0].cancelInvoice;
  const rejected = await fetch(`${root}/api/settle-load`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(ambiguous),
  });
  assert.equal(rejected.status, 400);
  assert.equal((await sales.findOne({ _id: removedId })).LoadNo, 7);
  assert.equal(await db.collection("T_SettleLoad").countDocuments({ ...scope, loadSeries: "L", loadNo: "7" }), 0);
  const createOperationId = "11111111-1111-4111-8111-111111111111";
  const saved = await request("/settle-load/save", { method: "POST", body: payload, token, operationId: createOperationId });
  assert.equal((await sales.findOne({ _id: removedId })).LoadNo, null);
  assert.notEqual((await sales.findOne({ _id: removedId })).IsBillCancelled, true);
  assert.equal((await sales.findOne({ _id: pendingId })).LoadNo, 7);
  assert.equal((await sales.findOne({ _id: otherId })).LoadNo, 8);
  const persisted = await db.collection("T_SettleLoad").findOne({ _id: new mongoose.Types.ObjectId(saved.data._id) });
  assert.equal(persisted.bills[0].invoiceAction, "REMOVE_FROM_LOAD");
  assert.equal(persisted.bills[0].SalesBillId, String(removedId));
  const unchangedPayload = {
    ...scope,
    loadSeries: persisted.loadSeries,
    loadNo: Number(persisted.loadNo),
    loadDate: persisted.loadDate,
    settlementDate: persisted.settlementDate,
    narration: persisted.narration || "",
    items: persisted.bills.map((bill) => ({
      billSeries: bill.billSeries,
      billNo: bill.billNo,
      billDate: bill.billDate,
      partyCode: bill.partyCode,
      partyName: bill.partyName,
      salesmanCode: bill.salesmanCode || "",
      salesmanName: bill.salesmanName || "",
      originalBillAmount: bill.originalBillAmount,
      billAmount: bill.billAmount,
      receiptAmount: bill.receiptAmount || 0,
      receiptSeries: bill.receiptSeries || "",
      receiptMode: bill.receiptMode || "",
      bankCash: bill.bankCash || "",
      bankName: bill.bankName || "",
      chequeNo: bill.chequeNo || "",
      chequeDate: bill.chequeDate || "",
      micr: bill.micr || "",
      adjust: bill.adjust || "N",
      pending: bill.pending || "N",
      transferToNextLoad: bill.transferToNextLoad === true,
      cancel: bill.cancel || "N",
      status: bill.status || "Pending",
      billType: bill.billType || "Credit",
    })),
  };
  await request("/settle-load/save", {
    method: "POST", body: unchangedPayload, token,
    operationId: "22222222-2222-4222-8222-222222222222",
  });
  const editedPayload = structuredClone(unchangedPayload);
  editedPayload.narration = "Edited through save";
  await request("/settle-load/save", {
    method: "POST", body: editedPayload, token,
    operationId: "33333333-3333-4333-8333-333333333333",
  });
  const edited = await db.collection("T_SettleLoad").findOne({ _id: persisted._id });
  assert.equal(edited.narration, "Edited through save");
  assert.equal(edited.bills[0].SalesBillId, String(removedId));
  if (process.env.SETTLE_LOAD_SAVE_ONLY === "1") return;
  const createLoadPath = `/create-load/sales-bills?distributorId=${scope.distributorId}&firmId=${scope.firmId}&company=Pending%20Company&companyCode=PENDING-TEST&salesmen=SM&salesmanNames=Legacy%20Salesman&fromDate=2026-09-10`;
  // Historical settled load still lists the invoice, although the sales header is unassigned.
  await sales.updateOne({ _id: pendingId }, { $set: { LoadSeries: "", LoadNo: null, IsLoaded: false } });
  const historicalPending = await request(`${createLoadPath}&toDate=2026-10-01`, { token });
  assert.deepEqual(historicalPending.bills.map((bill) => bill._id), [String(pendingId)]);
  await sales.updateOne({ _id: pendingId }, { $set: { LoadSeries: "L", LoadNo: 7, IsLoaded: true } });
  await request(`/settle-load/${saved.data._id}`, {
    method: "PUT", token, body: {
      items: [payload.items[0], { ...payload.items[1], billDate: "2026-10-01", transferToNextLoad: true }],
    },
  });
  const eligible = await request(`${createLoadPath}&toDate=2026-10-01`, { token });
  assert.deepEqual(eligible.bills.map((bill) => bill._id), [String(pendingId)]);
  const outsideRange = await request(`${createLoadPath}&toDate=2026-09-30`, { token });
  assert.deepEqual(outsideRange.bills, []);
  const differentSalesman = await request(`${createLoadPath.replace("salesmen=SM&salesmanNames=Legacy%20Salesman", "salesmen=OTHER")}&toDate=2026-10-01`, { token });
  assert.deepEqual(differentSalesman.bills, []);
  const differentCompany = await request(`${createLoadPath.replace("company=Pending%20Company&companyCode=PENDING-TEST", "company=OTHER")}&toDate=2026-10-01`, { token });
  assert.deepEqual(differentCompany.bills, []);
  await reportCase(t, "SP020", "SP020 Party Outstanding", async () => {
    const report = await request("/p0/reports/party-outstanding", { token });
    assert.equal(report.summary.debit, 300);
  });
  await reportCase(t, "SP021", "SP021 Customer Ageing", async () => {
    const report = await request("/p0/reports/catalog/customer-ageing", { token });
    assert.equal(report.rows.reduce((sum, row) => sum + row.Outstanding, 0), 300);
  });
  await reportCase(t, "SP022", "SP022 Credit Control", async () => {
    const report = await request("/p0/reports/credit-control?account=P", { token });
    assert.equal(report.rows[0].outstanding, 300);
  });
  for (const item of reportInventory.filter((entry) => entry.category === "catalog")) {
    const slug = item.api.split("/").at(-1);
    await reportCase(t, item.id, `${item.id} ${item.name} tenant scope`, async () => {
      const response = await request(`/p0/reports/catalog/${slug}?godownCode=G1&fromDate=2026-01-01&toDate=2026-12-31&account=P&product=STOCK-REF&expiryDays=90`, { token });
      assert.equal(response.success, true, slug);
      assert.ok(Array.isArray(response.rows), slug);
    });
  }
  await t.test("Catalog sales and purchase filter combinations reconcile independently", { skip: selectedReportIds !== null }, async () => {
    await sales.insertMany([
      { ...scope, BillDate: "2026-06-01", BillSeries: "FILT", BillNo: 501, CompanyCode: "C1", PartyCode: "P1", PartyName: "Alpha",
        SalesmanCode: "SM1", AreaCode: "A1", TaxableValue: 100, CGSTAmount: 9, SGSTAmount: 9, IGSTAmount: 0, NetAmount: 118, isActive: true,
        items: [{ productCode: "PROD-A", qty: 2, free: 1, taxable: 100, gstPercent: 18 }] },
      { ...scope, BillDate: "2026-06-02", BillSeries: "FILT", BillNo: 502, CompanyCode: "C2", PartyCode: "P2", PartyName: "Beta",
        SalesmanCode: "SM2", AreaCode: "A2", TaxableValue: 200, CGSTAmount: 18, SGSTAmount: 18, IGSTAmount: 0, NetAmount: 236, isActive: true,
        items: [{ productCode: "PROD-B", qty: 5, free: 0, taxable: 200, gstPercent: 18 }] },
      { ...scope, firmId: "OTHER", BillDate: "2026-06-01", BillSeries: "FILT", BillNo: 503, CompanyCode: "C1", PartyCode: "P1",
        TaxableValue: 999, NetAmount: 999, isActive: true },
    ]);
    await db.collection("T_Pur_Header").insertMany([
      { ...scope, invoiceDate: "2026-06-01", vouSer: "PF", vouNo: 601, company: "C1", supplierCode: "S1", supplierName: "Supplier One",
        grossAmount: 300, cgstAmt: 27, sgstAmt: 27, igstAmt: 0, netAmt: 354, isActive: true,
        items: [{ productCode: "PROD-A", quantity: 3, purchaseRate: 100 }] },
      { ...scope, invoiceDate: "2026-06-02", vouSer: "PF", vouNo: 602, company: "C2", supplierCode: "S2", supplierName: "Supplier Two",
        grossAmount: 400, cgstAmt: 36, sgstAmt: 36, igstAmt: 0, netAmt: 472, isActive: true,
        items: [{ productCode: "PROD-B", quantity: 4, purchaseRate: 100 }] },
      { ...scope, firmId: "OTHER", invoiceDate: "2026-06-01", vouSer: "PF", vouNo: 603, company: "C1", supplierCode: "S1",
        grossAmount: 9999, netAmt: 9999, isActive: true },
    ]);

    const daily = await request("/p0/reports/catalog/daily-sales?fromDate=2026-06-01&toDate=2026-06-02", { token });
    assert.equal(daily.rows.reduce((sum, row) => sum + row.Sales, 0), 354);
    assert.deepEqual(daily.rows.map((row) => row.Period), ["2026-06-01", "2026-06-02"]);

    const c1 = await request("/p0/reports/catalog/company-sales?companyCode=C1&fromDate=2026-06-01&toDate=2026-06-02", { token });
    assert.equal(c1.rows.length, 1);
    assert.equal(c1.rows[0].Company, "C1");
    assert.equal(c1.rows[0].Sales, 118);

    const salesman = await request("/p0/reports/catalog/salesman-sales?companyCode=C1&fromDate=2026-06-01&toDate=2026-06-02", { token });
    assert.equal(salesman.rows.length, 1);
    assert.equal(salesman.rows[0].Salesman, "SM1");
    assert.equal(salesman.rows[0].Sales, 118);
    const top = await request("/p0/reports/catalog/top-selling-products?product=PROD-A&fromDate=2026-06-01&toDate=2026-06-02", { token });
    assert.equal(top.rows.length, 1);
    assert.equal(top.rows[0].Quantity, 3);

    const purchaseRegister = await request("/p0/reports/catalog/purchase-register?companyCode=C1&fromDate=2026-06-01&toDate=2026-06-02&account=S1", { token });
    assert.equal(purchaseRegister.rows.length, 1);
    assert.equal(purchaseRegister.rows[0].GrossAmount, 300);
    assert.equal(purchaseRegister.rows[0].Tax, 54);
    assert.equal(purchaseRegister.rows[0].Total, 354);

    const purchaseSummary = await request("/p0/reports/catalog/purchase-summary?fromDate=2026-06-01&toDate=2026-06-02", { token });
    assert.equal(purchaseSummary.rows[0].Purchases, 826);
  });
  const billing = await request("/p0/sales/customer-details?accountCode=P", { token });
  assert.equal(billing.outstanding, 300);
  await request(`/settle-load/${saved.data._id}`, { method: "DELETE", body: scope, token });
  assert.equal((await sales.findOne({ _id: pendingId })).LoadNo, null);
  assert.equal((await sales.findOne({ _id: otherId })).LoadNo, 8);
  if (browser) {
    const expectedOutstandingBefore = (await request("/p0/reports/party-outstanding", { token })).summary.debit;
    const authorizedReport = await request("/p0/reports/party-outstanding?account=P", { token });
    const expectedExport = Number(authorizedReport.summary?.debit || 0) + 1;
    await reportCase(t, "SP020", "SP020 Browser and export parity", async () => {
      await verifyDashboardInBrowser(t, {
        root, frontend, password, firmId: scope.firmId,
        runPartySalesReport: false,
        updateFixture: () => sales.updateOne({ ...scope, _id: removedId }, { $set: { BillAmount: 101 } }),
        setupPartySalesFixture: async () => {
          await db.collection("Mas_Company").insertOne({ ...scope, companyCode: "C2", companyName: "SP001 Other Company", isActive: true });
          await db.collection("Mas_Account").insertMany([
            { ...scope, accountCode: "P1", accountName: "SP001 Matching Party", isActive: true },
            { ...scope, accountCode: "P2", accountName: "SP001 Other Party", isActive: true },
          ]);
          await db.collection("Mas_AreaToPartyMapping").insertMany(["P1", "P2"].map((accountCode) => ({
            ...scope, companyCode: "C1", accountCode, accountName: accountCode === "P1" ? "SP001 Matching Party" : "SP001 Other Party", isActive: true,
          })));
          const matchingSales = [
            { BillNo: 901, BillDate: "2026-11-10", PartyCode: "P1", PartyName: "SP001 Matching Party", CompanyCode: "C1", NetAmount: 118, quantity: 2 },
            { BillNo: 902, BillDate: "2026-11-11", PartyCode: "P1", PartyName: "SP001 Matching Party", CompanyCode: "C1", NetAmount: 236, quantity: 3 },
          ];
          await sales.insertMany([
            ...matchingSales.map(({ quantity, ...bill }) => ({
              ...scope, ...bill, BillSeries: "SP001", isActive: true,
              items: [{ productCode: "SP001-PROD", productName: "SP001 Product", units: "PCS", qty: quantity, rate: bill.NetAmount / quantity, amount: bill.NetAmount, grossAmount: bill.NetAmount, netAmount: bill.NetAmount, free: 0 }],
            })),
            { ...scope, BillSeries: "SP001", BillNo: 903, BillDate: "2026-11-10", CompanyCode: "C1", PartyCode: "P2", PartyName: "SP001 Other Party", NetAmount: 999, isActive: true, items: [{ productCode: "SP001-PROD", units: "PCS", qty: 11, amount: 999, netAmount: 999 }] },
            { ...scope, BillSeries: "SP001", BillNo: 904, BillDate: "2026-11-10", CompanyCode: "C2", PartyCode: "P1", PartyName: "SP001 Matching Party", NetAmount: 1300, isActive: true, items: [{ productCode: "SP001-PROD", units: "PCS", qty: 13, amount: 1300, netAmount: 1300 }] },
            { ...scope, BillSeries: "SP001", BillNo: 905, BillDate: "2026-12-01", CompanyCode: "C1", PartyCode: "P1", PartyName: "SP001 Matching Party", NetAmount: 1700, isActive: true, items: [{ productCode: "SP001-PROD", units: "PCS", qty: 17, amount: 1700, netAmount: 1700 }] },
            { distributorId: "OTHER-TENANT", firmId: "OTHER-FIRM", BillSeries: "SP001", BillNo: 906, BillDate: "2026-11-10", CompanyCode: "C1", PartyCode: "P1", PartyName: "SP001-UNAUTHORIZED-TENANT-SECRET", NetAmount: 9900, isActive: true, items: [{ productCode: "SP001-PROD", units: "PCS", qty: 99, amount: 9900, netAmount: 9900 }] },
          ]);
        },
        expectedOutstandingBefore,
        expectedOutstandingAfter: expectedOutstandingBefore + 1,
        expectedExport,
        expectedUnauthorizedText: "OTHER-TENANT",
      });
    }, "browser");
  }
  const { insertedId: invoiceId } = await sales.insertOne({
    ...original, BillNo: 100, BillSeries: "DIRECT", NetAmount: 20000, IsLoaded: false,
  });
  const receiptPath = "/transaction/receipt";
  const receiptBody = {
    ...scope, idempotencyKey: "synthetic-direct-receipt-001", partyId: "P", partyName: "Test Customer",
    receiptDate: "2026-11-30", receiptSeries: "RC", bankCash: "Cash", receiptAmount: 5000,
    receiptBills: [{ trnSeries: "DIRECT", trnNo: "100", trnDate: "2026-11-30", nowAdjust: 5000 }],
  };
  const duplicates = await Promise.all([1, 2].map(() =>
    request(receiptPath, { method: "POST", body: receiptBody, token })));
  const receiptData = duplicates[0].data;
  assert.equal(duplicates[1].data._id, receiptData._id);
  assert.equal(receiptData.receiptBills[0].salesInvoiceId, String(invoiceId));
  assert.equal((await sales.findOne({ _id: invoiceId })).receiptAllocated, 5000);
  const directOutstanding = async () => (await request("/p0/reports/party-outstanding", { token }))
    .rows.find((row) => row.series === "DIRECT").debit;
  assert.equal(await directOutstanding(), 15000);
  const receiptEdit = {
    ...receiptBody, rno: receiptData.rno, receiptAmount: 8000,
    receiptBills: [{ ...receiptBody.receiptBills[0], nowAdjust: 8000 }],
  };
  // An edit names the version it opened; without it nothing changes.
  await request(`${receiptPath}/${receiptData._id}`, { method: "PUT", token, expectedStatus: 400, body: receiptEdit });
  assert.equal((await sales.findOne({ _id: invoiceId })).receiptAllocated, 5000);
  await request(`${receiptPath}/${receiptData._id}`, {
    method: "PUT", token, body: { ...receiptEdit, expectedUpdatedAt: receiptData.updatedAt },
  });
  assert.equal((await sales.findOne({ _id: invoiceId })).receiptAllocated, 8000);
  assert.equal(await directOutstanding(), 12000);
  const journals = db.collection("Acc_Journal");
  // The financial reports include both the original event and its reversal.
  const journalFilter = { ...scope, sourceType: "RECEIPT", sourceId: receiptData._id };
  const partyCredit = async () => (await journals.find(journalFilter).toArray())
    .flatMap(({ lines }) => lines).filter(({ accountCode }) => accountCode === "P")
    .reduce((sum, { credit, debit }) => sum + credit - debit, 0);
  assert.equal(await partyCredit(), 8000);
  assert.equal(await journals.countDocuments(journalFilter), 3);
  await sales.updateOne({ _id: invoiceId }, { $set: { BillNo: 101, receiptAllocated: 0 } });
  assert.deepEqual(await request("/receipt/bill-balance?billSeries=DIRECT&billNo=101", { token }),
    { success: true, paidAmount: 8000, pendingAmount: 12000 });
  await sales.updateOne({ _id: invoiceId }, { $set: { receiptAllocated: 8000 } });
  await request(`${receiptPath}/${receiptData._id}`, { method: "DELETE", body: scope, token });
  assert.equal((await sales.findOne({ _id: invoiceId })).receiptAllocated, 0);
  assert.equal(await directOutstanding(), 20000);
  assert.equal(await partyCredit(), 0);
  assert.equal(await journals.countDocuments(journalFilter), 4);

  const { insertedId: alternateInvoiceId } = await sales.insertOne({
    ...original, BillNo: 102, BillSeries: "ALT", NetAmount: 10000, IsLoaded: false,
  });
  const alternateBody = {
    billSeries: "ALT", billNo: "102", receiptAmount: 3000, bankCode: "Cash",
    receiptDate: receiptBody.receiptDate, idempotencyKey: "synthetic-alternate-receipt-001",
    partyId: "OTHER", receiptSource: "SETTLE_LOAD",
  };
  await sales.insertOne({ ...original, firmId: "OTHER", BillSeries: "ALT", BillNo: 103 });
  await request("/receipt", { method: "POST", token, expectedStatus: 404, body: { ...alternateBody, billNo: "103" } });
  await request("/receipt", { method: "POST", token, expectedStatus: 409, body: { ...alternateBody, receiptAmount: 10001 } });
  assert.equal(Number((await sales.findOne({ _id: alternateInvoiceId })).receiptAllocated || 0), 0);
  const alternateResults = await Promise.all([1, 2].map(() =>
    request("/receipt", { method: "POST", body: alternateBody, token })));
  const alternateReceipt = alternateResults[0].receipt;
  assert.equal(alternateResults[1].receipt._id, alternateReceipt._id);
  assert.equal(alternateReceipt.partyId, "P");
  assert.equal(alternateReceipt.receiptSource, "DIRECT");
  assert.equal(alternateReceipt.receiptBills[0].salesInvoiceId, String(alternateInvoiceId));
  assert.equal((await sales.findOne({ _id: alternateInvoiceId })).receiptAllocated, 3000);
  assert.deepEqual(await request("/receipt/bill-balance?billSeries=ALT&billNo=102", { token }),
    { success: true, paidAmount: 3000, pendingAmount: 7000 });
  const alternateJournalFilter = { ...scope, sourceType: "RECEIPT", sourceId: alternateReceipt._id };
  const alternateJournals = await journals.find(alternateJournalFilter).toArray();
  assert.equal(alternateJournals.length, 1);
  assert.equal(alternateJournals[0].lines.find(({ accountCode }) => accountCode === "P").credit, 3000);
  await request(`${receiptPath}/${alternateReceipt._id}`, { method: "DELETE", token, body: scope });
  assert.equal((await sales.findOne({ _id: alternateInvoiceId })).receiptAllocated, 0);
  assert.equal(await journals.countDocuments(alternateJournalFilter), 2);

  await db.collection("Mas_Company").insertOne({ ...scope, companyCode: "STOCK", companyName: "Stock test" });
  await db.collection("Mas_Godown").insertMany([
    { ...scope, godownCode: "G1", godownName: "Stock test godown" },
    { ...scope, godownCode: "G2", godownName: "Replacement godown" },
  ]);
  await db.collection("Mas_Product").insertMany(["ST1", "ST2"].map((productCode) => ({
    ...scope, productCode, productName: productCode, companyCode: "STOCK", basicUnit: "PCS",
    gst: 0, isActive: true,
  })));
  const stock = db.collection("Mas_Stock");
  const originalKey = { ...scope, GDCode: "G1", ProdCode: "ST1", Batch: "B1", MRP: 110 };
  const replacementKey = { ...scope, GDCode: "G2", ProdCode: "ST2", Batch: "B2", MRP: 120 };
  await stock.insertMany([originalKey, replacementKey].map((key) => ({
    ...key, Qty: 500, SRate: 100, PRate: 80, IsLocked: "N", BoxPack: 1, InBoxPack: 1, isActive: true,
  })));
  const stockMovements = db.collection("Inv_StockMovement");
  await stockMovements.insertMany([originalKey, replacementKey].map((key) => ({
    ...scope, sourceType: "OPENING_STOCK", sourceId: key.ProdCode, godown: key.GDCode,
    productCode: key.ProdCode, batch: key.Batch, mrp: key.MRP, quantityIn: 500, quantityOut: 0,
    movementDate: "2026-01-01",
  })));
  const assertStockReports = async (key, expectedQty) => {
    const filter = `product=${key.ProdCode}&godownCode=${key.GDCode}`;
    for (const report of ["batch-stock", "godown-stock", "stock-valuation"]) {
      const { rows } = await request(`/p0/reports/catalog/${report}?${filter}`, { token });
      assert.equal(rows[0].Quantity, expectedQty, report);
      assert.equal(rows[0].StockValueAtPurchaseRate, expectedQty * 80, report);
    }
    const { rows } = await request(`/p0/reports/stock-movement?${filter}`, { token });
    assert.equal(rows.at(-1).BalanceQty, expectedQty);
  };
  const salePayload = (key, qty, free = 0) => ({
    ...scope, BillDate: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
    BillSeries: "STOCK", BillNo: 1, SalesEntryType: "COUNTER_SALES",
    CompanyCode: "STOCK", PartyCode: "P", PartyName: "Test Customer", GDCode: key.GDCode,
    items: [{ productCode: key.ProdCode, batchNo: key.Batch, mrp: key.MRP, units: "PCS", qty, free, rate: 100 }],
  });
  const stockQty = async (key) => (await stock.findOne(key)).Qty;
  const { bill: stockSale } = await request("/sales", { method: "POST", body: salePayload(originalKey, 100), token });
  const salePath = `/sales/${stockSale._id}`;
  const movement = (sourceType) => stockMovements.findOne({ ...scope, sourceId: stockSale._id, sourceType });
  const saleJournals = { ...scope, sourceType: "SALES", sourceId: stockSale._id };
  const netPartyDebit = async () => (await journals.find(saleJournals).toArray())
    .flatMap(({ lines }) => lines).filter(({ accountCode }) => accountCode === "P")
    .reduce((sum, { debit, credit }) => sum + debit - credit, 0);
  assert.equal(await stockQty(originalKey), 400);
  assert.equal((await movement("SALES")).quantityOut, 100);
  assert.equal(await netPartyDebit(), 10000);
  await request(salePath, { method: "PUT", body: salePayload(originalKey, 70), token });
  assert.equal(await stockQty(originalKey), 430);
  assert.equal((await movement("SALES")).quantityOut, 70);
  assert.equal(await netPartyDebit(), 7000);
  await assertStockReports(originalKey, 430);
  if (process.env.SETTLE_LOAD_ROOT_CAUSE_ONLY === "1") {
    await runSettlementRootCauseFixtures();
    return;
  }
  await reportCase(t, "SP014", "SP014 Stock Valuation", async () => {
    const { rows } = await request("/p0/reports/catalog/stock-valuation?product=ST1&godownCode=G1", { token });
    assert.equal(rows[0].Quantity, 430);
    assert.equal(rows[0].StockValueAtPurchaseRate, 430 * 80);
  });
  await reportCase(t, "SP015", "SP015 Godown Stock", async () => {
    const { rows } = await request("/p0/reports/catalog/godown-stock?product=ST1&godownCode=G1", { token });
    assert.equal(rows[0].Quantity, 430);
  });
  await reportCase(t, "SP016", "SP016 Batch Stock", async () => {
    const { rows } = await request("/p0/reports/catalog/batch-stock?product=ST1&godownCode=G1&batch=B1", { token });
    assert.equal(rows[0].Quantity, 430);
  });
  await request(salePath, { method: "PUT", body: salePayload(originalKey, 120), token });
  assert.equal(await stockQty(originalKey), 380);
  assert.equal(await netPartyDebit(), 12000);
  await request(salePath, { method: "PUT", body: salePayload(replacementKey, 501), token, expectedStatus: 500 });
  assert.equal(await stockQty(originalKey), 380);
  assert.equal(await stockQty(replacementKey), 500);
  assert.equal(await netPartyDebit(), 12000);
  await request(salePath, { method: "PUT", body: salePayload(replacementKey, 117, 3), token });
  assert.equal(await stockQty(originalKey), 500);
  assert.equal(await stockQty(replacementKey), 380);
  const outgoing = await movement("SALES");
  assert.deepEqual([outgoing.productCode, outgoing.batch, outgoing.mrp, outgoing.quantityOut], ["ST2", "B2", 120, 120]);
  await request(salePath, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(replacementKey), 500);
  assert.equal(await netPartyDebit(), 0);
  assert.equal((await movement("SALES_CANCEL")).quantityIn, 120);
  await assertStockReports(replacementKey, 500);
  await request(salePath, { method: "DELETE", body: scope, token, expectedStatus: 404 });
  assert.equal(await stockQty(replacementKey), 500);
  assert.equal(await stockMovements.countDocuments({ ...scope, sourceId: stockSale._id, sourceType: "SALES_CANCEL" }), 1);

  await db.collection("Mas_Product").updateOne({ ...scope, productCode: originalKey.ProdCode }, { $set: { boxPack: 30 } });
  await stock.updateOne(originalKey, { $set: { BoxPack: 30, Qty: 1000 } });
  const originalOpening = { ...scope, sourceType: "OPENING_STOCK", sourceId: originalKey.ProdCode };
  await stockMovements.updateOne(originalOpening, { $set: { quantityIn: 1000 } });
  const packedSale = (qty, units = "BAG", free = 0) => {
    const payload = salePayload(originalKey, qty, free);
    return {
      ...payload, BillSeries: "PACK", salesUnitVersion: 1,
      items: [{ ...payload.items[0], units, boxPack: 30, salesUnitBasis: { basicUnit: "PCS", rateBasis: "BASIC" } }],
    };
  };
  const { bill: packedBill } = await request("/sales", { method: "POST", body: packedSale(10), token });
  const packedPath = `/sales/${packedBill._id}`;
  const verifyPackedSale = async (closing, outgoing) => {
    assert.equal(await stockQty(originalKey), closing);
    assert.equal((await stockMovements.findOne({ ...scope, sourceId: packedBill._id, sourceType: "SALES" })).quantityOut, outgoing);
    await assertStockReports(originalKey, closing);
  };
  await verifyPackedSale(700, 300);
  const { rows: packedProductLedger } = await request(`/reports/product-ledger?product=${originalKey.ProdCode}&godownCode=G1`, { token });
  const packedLedgerEntry = packedProductLedger.find((row) => row.TrnSeries === "PACK");
  assert.equal(packedLedgerEntry.LessQty, 300);
  assert.equal(packedLedgerEntry.BalanceQty, 700);
  await reportCase(t, "SP012", "SP012 Product Ledger", async () => {
    assert.equal(packedLedgerEntry.LessQty, 300);
    assert.equal(packedLedgerEntry.BalanceQty, 700);
  });
  await reportCase(t, "SP013", "SP013 Stock Movement Ledger", async () => {
    const { rows: movementRows } = await request("/p0/reports/stock-movement?product=ST1&godownCode=G1", { token });
    assert.equal(movementRows.at(-1).BalanceQty, 700);
  });
  const previousDate = new Date(`${packedBill.BillDate}T00:00:00Z`);
  previousDate.setUTCDate(previousDate.getUTCDate() - 1);
  const toDate = previousDate.toISOString().slice(0, 10);
  const reportQuery = new URLSearchParams({ ...scope, fromDate: toDate, toDate, godownCode: "G1" });
  const { data: packedHistoricalStock } = await request(`/reports/stock-and-sales?${reportQuery}`, { token });
  assert.equal(packedHistoricalStock.find((row) => row.ProductCode === originalKey.ProdCode).StockQty, 1000);
  for (const [payload, closing, outgoing] of [
    [packedSale(15), 550, 450],
    [packedSale(5), 850, 150],
    [packedSale(150, "PCS"), 850, 150],
    [packedSale(5, "BAG", 2), 790, 210],
    [packedSale(5, "BAG", 4), 730, 270],
    [packedSale(5), 850, 150],
    [packedSale(5, "BAG", 2), 790, 210],
    [{ ...packedSale(5, "BAG", 2), Narration: "Stock-neutral edit" }, 790, 210],
    [{ ...packedSale(5, "BAG", 2), Narration: "Stock-neutral edit" }, 790, 210],
  ]) {
    await request(packedPath, { method: "PUT", body: payload, token });
    await verifyPackedSale(closing, outgoing);
  }
  await request(packedPath, { method: "DELETE", body: scope, token });
  await request(packedPath, { method: "DELETE", body: scope, token, expectedStatus: 404 });
  assert.equal(await stockQty(originalKey), 1000);
  assert.equal((await stockMovements.findOne({ ...scope, sourceId: packedBill._id, sourceType: "SALES_CANCEL" })).quantityIn, 210);
  const saleA = (qty) => ({ ...packedSale(qty, "PCS"), BillSeries: "PACKA" });
  const { bill: firstSale } = await request("/sales", { method: "POST", body: saleA(100), token });
  assert.equal(await stockQty(originalKey), 900);
  const { bill: secondSale } = await request("/sales", { method: "POST", body: { ...saleA(50), BillSeries: "PACKB" }, token });
  assert.equal(await stockQty(originalKey), 850);
  await request(`/sales/${firstSale._id}`, { method: "PUT", body: saleA(150), token });
  await assertStockReports(originalKey, 800);
  await request(`/sales/${firstSale._id}`, { method: "DELETE", body: scope, token });
  await assertStockReports(originalKey, 950);
  await request(`/sales/${secondSale._id}`, { method: "DELETE", body: scope, token });
  await assertStockReports(originalKey, 1000);
  await db.collection("Mas_Product").updateOne({ ...scope, productCode: originalKey.ProdCode }, { $unset: { boxPack: "" } });
  await stock.updateOne(originalKey, { $set: { BoxPack: 1, Qty: 500 } });
  await stockMovements.updateOne(originalOpening, { $set: { quantityIn: 500 } });

  const { bill: returnSale } = await request("/sales", { method: "POST", body: salePayload(originalKey, 100), token });
  const returnItem = (qty) => ({
    ProductCode: "ST1", Batch: "B1", MRP: 110, Qty: qty, PRate: 80, Rate: 100, TRN: "GDR",
  });
  const salesReturn = (quantities) => ({
    ...scope, CreditNoteSeries: "STCR", CreditNoteNo: 1, VDate: returnSale.BillDate,
    BillSeries: returnSale.BillSeries, BillNo: returnSale.BillNo,
    PartyCode: "P", PartyName: "Test Customer", GDCode: "G1", CompanyCode: "STOCK",
    items: quantities.map(returnItem),
  });
  const { data: credit } = await request("/credit-note", { method: "POST", body: salesReturn([20]), token });
  assert.equal(await stockQty(originalKey), 420);
  const netNoteAmount = async (sourceType, sourceId, accountCode) => {
    const entries = await journals.find({ ...scope, sourceType, sourceId }).toArray();
    for (const entry of entries) {
      assert.equal(entry.lines.reduce((net, line) => net + line.debit - line.credit, 0), 0);
    }
    return entries.flatMap(({ lines }) => lines).filter((line) => line.accountCode === accountCode)
      .reduce((sum, line) => sum + line.debit - line.credit, 0);
  };
  assert.equal(await netNoteAmount("CREDIT_NOTE", credit._id, "P"), -2000);
  const creditPath = `/credit-note/${credit._id}`;
  await request(creditPath, { method: "PUT", body: salesReturn([30]), token });
  assert.equal(await stockQty(originalKey), 430);
  assert.equal(await netNoteAmount("CREDIT_NOTE", credit._id, "P"), -3000);
  const salesOverReturn = await request("/credit-note", { method: "POST", body: salesReturn([40, 40]), token, expectedStatus: 400 });
  assert.match(salesOverReturn.message, /exceeds the remaining quantity/);
  assert.equal(await stockQty(originalKey), 430);
  await request(creditPath, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 400);
  assert.equal(await netNoteAmount("CREDIT_NOTE", credit._id, "P"), 0);
  await request(creditPath, { method: "DELETE", body: scope, token, expectedStatus: 404 });
  assert.equal(await stockQty(originalKey), 400);
  const { data: firstPartial } = await request("/credit-note", { method: "POST", body: salesReturn([40]), token });
  const { data: secondPartial } = await request("/credit-note", { method: "POST", body: salesReturn([30]), token });
  const thirdPartial = await request("/credit-note", { method: "POST", body: salesReturn([40]), token, expectedStatus: 400 });
  assert.match(thirdPartial.message, /exceeds the remaining quantity/);
  assert.equal(await stockQty(originalKey), 470);
  for (const note of [firstPartial, secondPartial]) {
    await request(`/credit-note/${note._id}`, { method: "DELETE", body: scope, token });
  }
  const damageReturn = salesReturn([20]);
  damageReturn.items[0].TRN = "DGR";
  const { data: damaged } = await request("/credit-note", { method: "POST", body: damageReturn, token });
  const damagedStock = db.collection("Mas_DamStock");
  const damageReportPath = `/reports/damage-stock?godownCode=G1&fromDate=${returnSale.BillDate}&toDate=${returnSale.BillDate}`;
  const assertDamageReturn = async (qty) => {
    assert.equal(await stockQty(originalKey), 400);
    assert.equal((await damagedStock.findOne(originalKey)).Qty, qty);
    const { rows } = await request(damageReportPath, { token });
    const damageRow = rows.find((row) => row.ProductCode === "ST1");
    assert.equal(damageRow.Qty, qty);
    assert.equal(damageRow.Amount, qty * 80);
    const { rows: ledger } = await request("/p0/reports/stock-movement?product=ST1&godownCode=G1", { token });
    assert.equal(ledger.filter((row) => row.Movement === "Damaged Stock In").at(-1).BalanceQty, qty);
    assert.equal(ledger.filter((row) => !row.Movement.startsWith("Damaged")).at(-1).BalanceQty, 400);
    assert.equal(await netNoteAmount("CREDIT_NOTE", damaged._id, "P"), -qty * 100);
  };
  await assertDamageReturn(20);
  damageReturn.CreditNoteNo = damaged.CreditNoteNo;
  damageReturn.items[0].Qty = 30;
  await request(`/credit-note/${damaged._id}`, { method: "PUT", body: damageReturn, token });
  await assertDamageReturn(30);
  const { rows: historicalStock } = await request("/reports/as-on-date-stock?godownCode=G1&asOnDate=2026-01-01", { token });
  assert.equal(historicalStock.find((row) => row.ProdCode === "ST1").TotalQty, 500);
  await reportCase(t, "SP010", "SP010 As On Date Stock", async () => {
    const { rows } = await request("/reports/as-on-date-stock?godownCode=G1&asOnDate=2026-01-01", { token });
    assert.equal(rows.find((row) => row.ProdCode === "ST1").TotalQty, 500);
  });
  await reportCase(t, "SP011", "SP011 Damage Stock", async () => {
    const { rows } = await request(damageReportPath, { token });
    assert.equal(rows.find((row) => row.ProductCode === "ST1").Qty, 30);
    assert.equal(rows.find((row) => row.ProductCode === "ST1").Amount, 2400);
    assert.equal(damaged.salesInvoiceId, returnSale._id);
  });
  assert.equal(damaged.salesInvoiceId, returnSale._id);
  await sales.updateOne({ ...scope, BillSeries: returnSale.BillSeries, BillNo: returnSale.BillNo }, { $set: { BillNo: 800 } });
  await request(`/credit-note/${damaged._id}`, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 400);
  assert.equal((await damagedStock.findOne(originalKey)).Qty, 0);
  assert.equal(await netNoteAmount("CREDIT_NOTE", damaged._id, "P"), 0);
  assert.equal((await sales.findOne({ ...scope, BillSeries: returnSale.BillSeries, BillNo: 800 })).NetAmount, 10000);
  assert.equal((await request(damageReportPath, { token })).rows.length, 0);
  await request(`/sales/${returnSale._id}`, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 500);

  await db.collection("Mas_OtherAccount").insertOne({
    ...scope, accountCode: "STSUP", accountName: "Stock supplier", accountGroup: "SUNDRY CREDITORS", isActive: true,
  });
  const purchasePayload = (quantity) => ({
    ...scope, invoiceDate: salePayload(originalKey, 1).BillDate,
    company: "STOCK", gdCode: originalKey.GDCode,
    supplierCode: "STSUP", supplierName: "Stock supplier", vouSer: "STPUR", vouNo: 1,
    items: [{ productCode: originalKey.ProdCode, batchNo: originalKey.Batch, mrp: originalKey.MRP, quantity, purRate: 80, salesRate: 100 }],
  });
  await db.collection("Mas_Product").updateOne({ ...scope, productCode: originalKey.ProdCode }, { $set: { boxPack: 30 } });
  await stock.updateOne(originalKey, { $set: { BoxPack: 30, Qty: 1000 } });
  await stockMovements.updateOne(originalOpening, { $set: { quantityIn: 1000 } });
  const packedPurchase = (quantity, unitId = "BAG", free = 0, { purRate = 80, salesRate = 100, disc1 = 0 } = {}) => {
    const payload = purchasePayload(quantity);
    return {
      ...payload, vouSer: "PACKPUR", purchaseUnitVersion: 1,
      items: [{ ...payload.items[0], unitId, boxPack: 30, free, purRate, salesRate, disc1,
        purchaseUnitBasis: { basicUnit: "PCS", rateBasis: "BASIC", enteredQuantity: quantity, enteredFreeQuantity: free, enteredRate: purRate } }],
    };
  };
  const { data: { header: packedPurchaseBill } } = await request("/purchase", { method: "POST", body: packedPurchase(10), token });
  const packedPurchasePath = `/purchase/${packedPurchaseBill._id}`;
  const verifyPackedPurchase = async (closing, incoming) => {
    assert.equal(await stockQty(originalKey), closing);
    assert.equal((await stockMovements.findOne({ ...scope, sourceId: packedPurchaseBill._id, sourceType: "PURCHASE" })).quantityIn, incoming);
    const { rows: ledger } = await request(`/p0/reports/stock-movement?product=${originalKey.ProdCode}&godownCode=G1`, { token });
    assert.equal(ledger.at(-1).BalanceQty, closing);
  };
  await verifyPackedPurchase(1300, 300);
  for (const [payload, closing, incoming] of [
    [packedPurchase(15), 1450, 450],
    [packedPurchase(5), 1150, 150],
    [packedPurchase(150, "PCS"), 1150, 150],
    [packedPurchase(5, "BAG", 2), 1210, 210],
    [packedPurchase(5, "BAG", 4), 1270, 270],
    [packedPurchase(5), 1150, 150],
    [packedPurchase(5, "BAG", 0, { purRate: 81 }), 1150, 150],
    [packedPurchase(5, "BAG", 0, { purRate: 81, salesRate: 101 }), 1150, 150],
    [packedPurchase(5, "BAG", 0, { purRate: 81, salesRate: 101, disc1: 5 }), 1150, 150],
    [packedPurchase(5, "BAG", 2), 1210, 210],
    [{ ...packedPurchase(5, "BAG", 2), narration: "Stock-neutral edit" }, 1210, 210],
    [{ ...packedPurchase(5, "BAG", 2), narration: "Stock-neutral edit" }, 1210, 210],
  ]) {
    await request(packedPurchasePath, { method: "PUT", body: payload, token });
    await verifyPackedPurchase(closing, incoming);
  }
  await request(packedPurchasePath, { method: "DELETE", body: scope, token });
  await request(packedPurchasePath, { method: "DELETE", body: scope, token, expectedStatus: 404 });
  assert.equal(await stockQty(originalKey), 1000);
  assert.equal((await stockMovements.findOne({ ...scope, sourceId: packedPurchaseBill._id, sourceType: "PURCHASE_CANCEL" })).quantityOut, 210);
  const interveningPurchase = (quantity) => ({ ...packedPurchase(quantity, "PCS"), vouSer: "PACKP2" });
  const { data: { header: purchasedFirst } } = await request("/purchase", { method: "POST", body: interveningPurchase(100), token });
  assert.equal(await stockQty(originalKey), 1100);
  const { bill: soldAfterPurchase } = await request("/sales", { method: "POST", body: { ...saleA(50), BillSeries: "PACKC" }, token });
  assert.equal(await stockQty(originalKey), 1050);
  await request(`/purchase/${purchasedFirst._id}`, { method: "PUT", body: interveningPurchase(150), token });
  assert.equal(await stockQty(originalKey), 1100);
  await request(`/purchase/${purchasedFirst._id}`, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 950);
  await request(`/sales/${soldAfterPurchase._id}`, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 1000);
  await db.collection("Mas_Product").updateOne({ ...scope, productCode: originalKey.ProdCode }, { $unset: { boxPack: "" } });
  await stock.updateOne(originalKey, { $set: { BoxPack: 1, Qty: 500 } });
  await stockMovements.updateOne(originalOpening, { $set: { quantityIn: 500 } });

  const productKeys = ["A", "B", "C"].map((code) => ({ ...originalKey, ProdCode: `EDIT-${code}` }));
  const openingQuantities = [1000, 500, 300];
  await db.collection("Mas_Product").insertMany(productKeys.map(({ ProdCode }) => ({
    ...scope, productCode: ProdCode, productName: ProdCode, companyCode: "STOCK", basicUnit: "PCS", gst: 0, isActive: true,
  })));
  await stock.insertMany(productKeys.map((key, index) => ({
    ...key, Qty: openingQuantities[index], SRate: 100, PRate: 80, IsLocked: "N", BoxPack: 1, InBoxPack: 1,
  })));
  const initialLines = [[0, 40], [1, 50], [0, 60]];
  const editedLines = [[2, 30], [0, 150]];
  const verifyProductQuantities = async (expected) => assert.deepEqual(await Promise.all(productKeys.map(stockQty)), expected);
  const productSale = (lines) => ({
    ...salePayload(originalKey, 1), BillSeries: "GRIDSALE",
    items: lines.map(([index, qty]) => salePayload(productKeys[index], qty).items[0]),
  });
  const { bill: productSaleBill } = await request("/sales", { method: "POST", body: productSale(initialLines), token });
  await verifyProductQuantities([900, 450, 300]);
  await request(`/sales/${productSaleBill._id}`, { method: "PUT", body: productSale(editedLines), token });
  await verifyProductQuantities([850, 500, 270]);
  await request(`/sales/${productSaleBill._id}`, { method: "DELETE", body: scope, token });
  await verifyProductQuantities(openingQuantities);

  const productPurchase = (lines) => ({
    ...purchasePayload(1), vouSer: "GRIDPUR",
    items: lines.map(([index, quantity]) => ({ ...purchasePayload(quantity).items[0], productCode: productKeys[index].ProdCode })),
  });
  const { data: { header: productPurchaseBill } } = await request("/purchase", { method: "POST", body: productPurchase(initialLines), token });
  await verifyProductQuantities([1100, 550, 300]);
  await request(`/purchase/${productPurchaseBill._id}`, { method: "PUT", body: productPurchase(editedLines), token });
  await verifyProductQuantities([1150, 500, 330]);
  await request(`/purchase/${productPurchaseBill._id}`, { method: "DELETE", body: scope, token });
  await verifyProductQuantities(openingQuantities);

  const concurrentSales = await Promise.all([
    request("/sales", { method: "POST", body: { ...saleA(50), BillSeries: "CONCS1" }, token }),
    request("/sales", { method: "POST", body: { ...saleA(50), BillSeries: "CONCS2" }, token }),
  ]);
  assert.equal(concurrentSales.filter((result) => result.bill).length, 2);
  assert.equal(await stockQty(originalKey), 400);
  await Promise.all(concurrentSales.map((result) => request(`/sales/${result.bill._id}`, { method: "DELETE", body: scope, token })));
  assert.equal(await stockQty(originalKey), 500);
  const concurrentPurchases = await Promise.all([
    request("/purchase", { method: "POST", body: { ...purchasePayload(50), vouSer: "CONCP1" }, token }),
    request("/purchase", { method: "POST", body: { ...purchasePayload(50), vouSer: "CONCP2" }, token }),
  ]);
  assert.equal(concurrentPurchases.filter((result) => result.data?.header).length, 2);
  assert.equal(await stockQty(originalKey), 600);
  await Promise.all(concurrentPurchases.map((result) => request(`/purchase/${result.data.header._id}`, { method: "DELETE", body: scope, token })));
  assert.equal(await stockQty(originalKey), 500);

  const { data: { header: stockPurchase } } = await request("/purchase", { method: "POST", body: purchasePayload(50), token });
  const purchaseStockPath = `/purchase/${stockPurchase._id}`;
  assert.equal(await stockQty(originalKey), 550);
  await request(purchaseStockPath, { method: "PUT", body: purchasePayload(30), token });
  assert.equal(await stockQty(originalKey), 530);
  const purchaseReturn = (quantities) => ({
    ...scope, DebitNoteSeries: "STDN", DebitNoteNo: 1, VDate: stockPurchase.invoiceDate,
    BillSeries: stockPurchase.vouSer, BillNo: stockPurchase.vouNo,
    SupplierCode: "STSUP", SupplierName: "Stock supplier", GDCode: "G1", CompanyCode: "STOCK",
    items: quantities.map(returnItem),
  });
  const { data: debit } = await request("/debit-note", { method: "POST", body: purchaseReturn([20]), token });
  assert.equal(await stockQty(originalKey), 510);
  const debitPath = `/debit-note/${debit._id}`;
  assert.equal(debit.purchaseInvoiceId, stockPurchase._id);
  const purchaseDocuments = db.collection("T_Pur_Header");
  const purchaseFilter = { ...scope, vouSer: stockPurchase.vouSer };
  await purchaseDocuments.updateOne({ ...purchaseFilter, vouNo: stockPurchase.vouNo }, { $set: { vouNo: 800 } });
  assert.equal(await netNoteAmount("DEBIT_NOTE", debit._id, "STSUP"), 1600);
  const purchaseOverReturn = await request(debitPath, { method: "PUT", body: purchaseReturn([15, 16]), token, expectedStatus: 400 });
  assert.match(purchaseOverReturn.message, /exceeds the remaining quantity/);
  assert.equal(await stockQty(originalKey), 510);
  await request(debitPath, { method: "PUT", body: purchaseReturn([30]), token });
  assert.equal(await stockQty(originalKey), 500);
  assert.equal(await netNoteAmount("DEBIT_NOTE", debit._id, "STSUP"), 2400);
  await request(debitPath, { method: "DELETE", body: scope, token });
  assert.equal(await netNoteAmount("DEBIT_NOTE", debit._id, "STSUP"), 0);
  // Cancelling again finds no active note (404, as for other vouchers) and changes nothing.
  const debitTrail = () => Promise.all([
    journals.countDocuments({ ...scope, sourceType: "DEBIT_NOTE", sourceId: debit._id }),
    db.collection("Inv_StockMovement").countDocuments({ ...scope, sourceId: debit._id }),
    db.collection("Sys_AuditEvent").countDocuments({ entityType: "DEBIT_NOTE", entityId: debit._id }),
  ]);
  const debitTrailBefore = await debitTrail();
  assert.ok(debitTrailBefore.every((count) => count > 0), JSON.stringify(debitTrailBefore));
  await Promise.all([1, 2].map(() => request(debitPath, { method: "DELETE", body: scope, token, expectedStatus: 404 })));
  assert.deepEqual(await debitTrail(), debitTrailBefore);
  assert.equal(await netNoteAmount("DEBIT_NOTE", debit._id, "STSUP"), 0);
  assert.equal(await stockQty(originalKey), 530);
  await purchaseDocuments.updateOne({ ...purchaseFilter, vouNo: 800 }, { $set: { vouNo: stockPurchase.vouNo } });

  const purchaseJournals = { ...scope, sourceType: "PURCHASE", sourceId: stockPurchase._id };
  const netSupplierCredit = async () => (await journals.find(purchaseJournals).toArray())
    .flatMap(({ lines }) => lines).filter(({ accountCode }) => accountCode === "STSUP")
    .reduce((sum, { debit, credit }) => sum + credit - debit, 0);
  assert.equal(await netSupplierCredit(), 2400);
  const { data: purchasePayment } = await request("/transaction/payment", { method: "POST", token, operationId: "synthetic-stock-payment-0001", body: {
    ...scope, vDate: purchasePayload(30).invoiceDate, partyCode: "STSUP", partyName: "Stock supplier", bankCash: "Cash",
    amount: 100, allocations: [{ voucherNo: String(stockPurchase.vouNo), trnSeries: "STPUR", allocatedAmount: 100 }],
  } });
  await request(purchaseStockPath, { method: "DELETE", body: scope, token, expectedStatus: 409 });
  assert.equal(await stockQty(originalKey), 530);
  assert.equal(await netSupplierCredit(), 2400);
  await request(`/transaction/payment/${purchasePayment._id}`, { method: "DELETE", body: scope, token });
  await request(purchaseStockPath, { method: "DELETE", body: scope, token });
  assert.equal(await stockQty(originalKey), 500);
  assert.equal(await netSupplierCredit(), 0);
  const purchaseCancellation = await stockMovements.findOne({ ...scope, sourceId: stockPurchase._id, sourceType: "PURCHASE_CANCEL" });
  assert.equal(purchaseCancellation.quantityOut, 30);
  await assertStockReports(originalKey, 500);

  const purchases = db.collection("T_Pur_Header");
  const { insertedId: purchaseId } = await purchases.insertOne({
    ...scope, supplierName: "Synthetic Supplier", supplierCode: "S", vouSer: "PUR", vouNo: 1,
    invoiceDate: "2026-11-30", netAmt: 20000, paymentAllocated: 0, isActive: true,
  });
  await db.collection("Mas_OtherAccount").insertOne({
    ...scope, accountCode: "S", accountName: "Synthetic Supplier", accountGroup: "SUNDRY CREDITORS", isActive: true,
  });
  const paymentPath = "/transaction/payment";
  const payment = {
    ...scope, vDate: "2026-11-30", partyName: "Synthetic Supplier", partyCode: "S",
    bankCash: "Cash", amount: 5000, allocations: [{ voucherNo: "1", trnSeries: "PUR", allocatedAmount: 5000 }],
  };
  const { data: savedPayment } = await request(paymentPath, { method: "POST", body: payment, token, operationId: "synthetic-direct-payment-001" });
  assert.equal(savedPayment.allocations[0].purchaseId, String(purchaseId));
  assert.equal((await purchases.findOne({ _id: purchaseId })).paymentAllocated, 5000);
  await purchases.updateOne({ _id: purchaseId }, { $set: { paymentAllocated: 4000 } });
  const rejectedPayment = await fetch(`${root}/api${paymentPath}/${savedPayment._id}`, {
    method: "DELETE", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(scope),
  });
  assert.equal(rejectedPayment.status, 409);
  assert.equal((await purchases.findOne({ _id: purchaseId })).paymentAllocated, 4000);
  assert.equal(await journals.countDocuments({ ...scope, sourceType: "PAYMENT", sourceId: savedPayment._id }), 1);
  await purchases.updateOne({ _id: purchaseId }, { $set: { paymentAllocated: 5000 } });
  await request(`${paymentPath}/${savedPayment._id}`, { method: "DELETE", body: scope, token });
  assert.equal((await purchases.findOne({ _id: purchaseId })).paymentAllocated, 0);
  assert.equal(await journals.countDocuments({ ...scope, sourceType: "PAYMENT", sourceId: savedPayment._id }), 2);

  async function runSettlementRootCauseFixtures() {
    const settlementRegressionStockKey = {
      ...scope, GDCode: "G1", ProdCode: "SETTLE-REGRESSION", Batch: "SETTLE-REGRESSION-BATCH", MRP: 100,
    };
    await db.collection("Mas_Product").insertOne({
      ...scope, productCode: settlementRegressionStockKey.ProdCode, productName: "Settlement regression product",
      companyCode: "STOCK", basicUnit: "PCS", boxPack: 1, gst: 0, isActive: true,
    });
    await stock.insertOne({
      ...settlementRegressionStockKey, Qty: 5000, SRate: 100, PRate: 80, IsLocked: "N", BoxPack: 1, InBoxPack: 1, isActive: true,
    });
    await stockMovements.insertOne({
      ...scope, sourceType: "OPENING_STOCK", sourceId: "SETTLE-REGRESSION",
      godown: settlementRegressionStockKey.GDCode, productCode: settlementRegressionStockKey.ProdCode,
      batch: settlementRegressionStockKey.Batch, mrp: settlementRegressionStockKey.MRP,
      quantityIn: 5000, quantityOut: 0, movementDate: businessToday,
    });
    await db.collection("Mas_OtherAccount").updateOne(
      { ...scope, accountCode: "SETTLE-REGRESSION-BANK" },
      { $setOnInsert: { accountName: "Settlement regression bank", accountGroup: "Bank Accounts", isActive: true } },
      { upsert: true },
    );

    const settlementRegressionCreatedAt = new Date("2020-01-02T03:04:05.000Z");
    const settlementRegressionUpdatedAt = new Date("2021-02-03T04:05:06.000Z");
    let settlementRegressionSequence = 0;
    const createSettlementRegressionFixture = async ({
      size,
      label,
      cancelCount = 0,
      malformedTimestamps = [],
    }) => {
      const series = `SETTLE-REG-${label}`;
      const loadNo = 9000 + ++settlementRegressionSequence;
      const invoices = [];
      for (let index = 0; index < cancelCount; index++) {
        const { bill } = await request("/sales", {
          method: "POST",
          token,
          body: {
            ...salePayload(settlementRegressionStockKey, 2),
            BillSeries: series,
            BillNo: index + 1,
          },
        });
        const invoiceId = new mongoose.Types.ObjectId(bill._id);
        await sales.updateOne(
          { ...scope, _id: invoiceId },
          { $set: { IsLoaded: true, LoadSeries: series, LoadNo: loadNo } },
        );
        invoices.push(await sales.findOne({ _id: invoiceId }));
      }

      const remainingInvoices = Array.from({ length: size - cancelCount }, (_, offset) => ({
        _id: new mongoose.Types.ObjectId(),
        ...scope,
        isActive: true,
        IsLoaded: true,
        LoadSeries: series,
        LoadNo: loadNo,
        BillSeries: series,
        BillNo: cancelCount + offset + 1,
        BillDate: businessToday,
        CompanyCode: "STOCK",
        GDCode: settlementRegressionStockKey.GDCode,
        PartyCode: "P",
        PartyName: "Test Customer",
        NetAmount: 100,
        BillAmount: 100,
        receiptAllocated: 0,
        items: [],
      }));
      if (remainingInvoices.length) await sales.insertMany(remainingInvoices);
      invoices.push(...remainingInvoices);

      const loadId = new mongoose.Types.ObjectId();
      await db.collection("T_Load_Header").insertOne({
        _id: loadId,
        DistributorId: scope.distributorId,
        FirmId: scope.firmId,
        LoadSeries: series,
        LoadNo: loadNo,
        LoadDate: businessToday,
        CompanyCode: "STOCK",
        VehicleNo: "SETTLE-REGRESSION",
        DriverMobile: "5550100",
        Status: "ACTIVE",
        IsCancelled: false,
        IsSettled: false,
        Bills: invoices.map((invoice) => ({
          SalesBillId: String(invoice._id),
          Series: series,
          BillSeries: series,
          BillNo: invoice.BillNo,
          PartyCode: "P",
          PartyName: "Test Customer",
          Amount: Number(invoice.NetAmount ?? invoice.BillAmount ?? 100),
        })),
        CreatedAt: settlementRegressionCreatedAt,
        UpdatedAt: settlementRegressionUpdatedAt,
      });
      if (malformedTimestamps.length) {
        await db.collection("T_Load_Header").updateOne(
          { _id: loadId, DistributorId: scope.distributorId, FirmId: scope.firmId },
          { $set: Object.fromEntries(malformedTimestamps.map((field) => [field, {}])) },
        );
      }

      const body = {
        ...scope,
        firmName: "Synthetic firm",
        loadSeries: series,
        loadNo,
        loadDate: businessToday,
        settlementDate: businessToday,
        narration: "",
        items: invoices.map((invoice, index) => {
          const cancel = index < cancelCount;
          const pending = !cancel && index % 17 === 0;
          const signed = !cancel && !pending && index % 19 === 0;
          const cash = !cancel && !pending && !signed && index % 2 === 0;
          const cheque = !cancel && !pending && !signed && !cash;
          const originalBillAmount = Number(invoice.NetAmount ?? invoice.BillAmount ?? 100);
          const receiptAmount = cash ? originalBillAmount : cheque ? Math.min(60, originalBillAmount) : 0;
          const pendingAmount = cancel ? 0 : pending ? originalBillAmount : originalBillAmount - receiptAmount;
          return {
            billSeries: series,
            billNo: String(invoice.BillNo),
            billDate: invoice.BillDate || businessToday,
            partyCode: "P",
            partyName: "Test Customer",
            originalBillAmount,
            billAmount: cancel ? 0 : originalBillAmount,
            receiptAmount,
            pendingAmount,
            receiptDate: businessToday,
            receiptSeries: "RC",
            receiptNo: "",
            receiptMode: cash ? "Cash" : cheque ? "Cheque" : "",
            bankCash: cash ? "Cash" : cheque ? "SETTLE-REGRESSION-BANK" : "",
            bankName: cash ? "Cash" : cheque ? "SETTLE-REGRESSION-BANK" : "",
            chequeNo: cheque ? `${series}-${invoice.BillNo}` : "",
            chequeDate: cheque ? businessToday : "",
            micr: "",
            upiId: "",
            transactionNo: "",
            adjust: "N",
            pending: pending ? "Y" : "N",
            cancel: cancel ? "Y" : "N",
            cancelInvoice: cancel,
            transferToNextLoad: pending,
            status: cancel ? "Cancelled" : pending ? "Pending" : cash ? "Received" : cheque ? "Partial" : "Sign",
            billType: "Credit",
          };
        }),
      };
      return { body, invoices, loadId, series, loadNo, cancelCount, malformedTimestamps };
    };

    const settlementFormFromSaved = (settlement) => ({
      ...scope,
      firmName: "Synthetic firm",
      loadSeries: settlement.loadSeries,
      loadNo: Number(settlement.loadNo),
      loadDate: settlement.loadDate,
      settlementDate: settlement.settlementDate,
      narration: settlement.narration || "",
      items: settlement.bills.map((bill) => ({
        billSeries: bill.billSeries,
        billNo: bill.billNo,
        billDate: bill.billDate,
        partyCode: bill.partyCode,
        partyName: bill.partyName,
        salesmanCode: bill.salesmanCode || "",
        salesmanName: bill.salesmanName || "",
        originalBillAmount: bill.originalBillAmount,
        billAmount: bill.billAmount,
        receiptAmount: bill.receiptAmount || 0,
        pendingAmount: bill.pendingAmount || 0,
        receiptDate: bill.receiptDate || businessToday,
        receiptSeries: bill.receiptSeries || "",
        receiptNo: bill.receiptNo || "",
        receiptMode: bill.receiptMode || "",
        bankCash: bill.bankCash || "",
        bankName: bill.bankName || "",
        chequeNo: bill.chequeNo || "",
        chequeDate: bill.chequeDate || "",
        micr: bill.micr || "",
        upiId: bill.upiId || "",
        transactionNo: bill.transactionNo || "",
        adjust: bill.adjust || "N",
        pending: bill.pending || "N",
        cancel: bill.cancel || "N",
        transferToNextLoad: bill.transferToNextLoad === true,
        status: bill.status || "Pending",
        billType: bill.billType || "Credit",
      })),
    });

    const captureSettlementEffects = async (fixture) => {
      const invoiceIds = fixture.invoices.map((invoice) => String(invoice._id));
      const receipts = await db.collection("T_Receipt").find({
        ...scope,
        "receiptBills.salesInvoiceId": { $in: invoiceIds },
      }).toArray();
      const receiptIds = receipts.map((receipt) => receipt._id);
      return {
        receiptIds: receiptIds.map(String).sort(),
        chequeCount: await db.collection("T_ChequeInstrument").countDocuments({
          ...scope, sourceReceiptId: { $in: receiptIds }, status: "HELD",
        }),
        receiptJournalCount: await journals.countDocuments({
          ...scope, sourceType: "RECEIPT", sourceId: { $in: receiptIds.map(String) },
        }),
        cancellationJournalCount: await journals.countDocuments({
          ...scope,
          sourceType: "SALES",
          sourceId: { $in: fixture.invoices.slice(0, fixture.cancelCount).map((invoice) => String(invoice._id)) },
        }),
        stockQty: await stockQty(settlementRegressionStockKey),
      };
    };

    const runSettlementRegressionFixture = async (fixture, { injectedFailure = false } = {}) => {
      const operationId = crypto.randomUUID();
      const expectedReceiptItems = fixture.body.items.filter((item) => item.receiptAmount > 0);
      const expectedCheques = expectedReceiptItems.filter((item) => item.receiptMode === "Cheque").length;
      const effectsBeforeSave = await captureSettlementEffects(fixture);
      const startedAt = performance.now();
      const saved = await request("/settle-load/save", {
        method: "POST",
        token,
        operationId,
        body: injectedFailure ? { ...fixture.body, _auditFailAfterReceiptPosting: true } : fixture.body,
        ...(injectedFailure ? { expectedStatus: 500 } : {}),
      });
      const saveMs = performance.now() - startedAt;
      if (injectedFailure) {
        const rawLoad = await db.collection("T_Load_Header").findOne({ _id: fixture.loadId });
        assert.equal(rawLoad.CreatedAt && Object.keys(rawLoad.CreatedAt).length, 0);
        assert.equal(rawLoad.UpdatedAt && Object.keys(rawLoad.UpdatedAt).length, 0);
        assert.equal(await db.collection("T_SettleLoad").countDocuments({
          ...scope, loadSeries: fixture.series, loadNo: String(fixture.loadNo),
        }), 0);
        assert.deepEqual(await captureSettlementEffects(fixture), effectsBeforeSave);
        const uncommitted = await request(`/settle-load/save-status/${operationId}`, { token });
        assert.equal(uncommitted.committed, false);
        for (const invoice of fixture.invoices.slice(0, fixture.cancelCount)) {
          const current = await sales.findOne({ _id: invoice._id });
          assert.equal(current.IsBillCancelled, false);
          assert.equal(current.IsLoaded, true);
        }
        console.log("SETTLE_ROOT_CAUSE_ROLLBACK " + JSON.stringify({ billCount: fixture.body.items.length, saveMs }));
        return { operationId, saveMs };
      }

      assert.ok(saved.data?._id);
      const settlement = await db.collection("T_SettleLoad").findOne({
        _id: new mongoose.Types.ObjectId(saved.data._id), ...scope,
      });
      assert.equal(settlement.bills.length, fixture.body.items.length);
      assert.equal(settlement.bills.filter((item) => item.cancel === "Y").length, fixture.cancelCount);
      const effects = await captureSettlementEffects(fixture);
      assert.equal(effects.receiptIds.length, expectedReceiptItems.length);
      assert.equal(effects.chequeCount, expectedCheques);
      assert.equal(effects.receiptJournalCount, expectedReceiptItems.length);
      assert.equal(effects.cancellationJournalCount, fixture.cancelCount * 2);
      assert.equal(effects.stockQty, 5000);
      const cancelledIds = fixture.invoices.slice(0, fixture.cancelCount).map((invoice) => String(invoice._id));
      const cancelledRows = await sales.find({
        _id: { $in: cancelledIds.map((id) => new mongoose.Types.ObjectId(id)) },
      }).toArray();
      assert.equal(cancelledRows.length, fixture.cancelCount);
      assert.ok(cancelledRows.every((invoice) => invoice.IsBillCancelled === true && invoice.isActive === false));
      const cancellationJournals = await journals.find({
        ...scope, sourceType: "SALES", sourceId: { $in: cancelledIds },
      }).toArray();
      for (const invoiceId of cancelledIds) {
        const entries = cancellationJournals.filter((journal) => journal.sourceId === invoiceId);
        const original = entries.find((journal) => !journal.reversalOf);
        const reversal = entries.find((journal) => journal.reversalOf);
        assert.equal(original.status, "REVERSED");
        assert.equal(String(reversal.reversalOf), String(original._id));
      }
      const cancellationMovements = await stockMovements.find({
        ...scope, sourceType: "SALES_CANCEL", sourceId: { $in: cancelledIds },
      }).toArray();
      assert.equal(cancellationMovements.length, fixture.cancelCount);
      const pendingIds = fixture.body.items
        .filter((item) => item.transferToNextLoad)
        .map((item) => fixture.invoices[Number(item.billNo) - 1]._id);
      const pendingRows = pendingIds.length
        ? await sales.find({ _id: { $in: pendingIds } }).toArray()
        : [];
      assert.ok(pendingRows.every((invoice) => invoice.IsLoaded === false));
      const receiptRecords = expectedReceiptItems.length
        ? await db.collection("T_Receipt").find({
            _id: { $in: effects.receiptIds.map((id) => new mongoose.Types.ObjectId(id)) },
          }).toArray()
        : [];
      assert.equal(
        receiptRecords.reduce((sum, receipt) => sum + Number(receipt.receiptAmount || 0), 0),
        expectedReceiptItems.reduce((sum, item) => sum + item.receiptAmount, 0),
      );
      for (const journal of await journals.find({
        ...scope, sourceType: "RECEIPT", sourceId: { $in: effects.receiptIds },
      }).toArray()) {
        assert.equal(
          journal.lines.reduce((sum, line) => sum + Number(line.debit || 0), 0),
          journal.lines.reduce((sum, line) => sum + Number(line.credit || 0), 0),
        );
      }
      const loadAfterSave = await db.collection("T_Load_Header").findOne({ _id: fixture.loadId });
      assert.equal(loadAfterSave.CompanyCode, "STOCK");
      assert.equal(loadAfterSave.VehicleNo, "SETTLE-REGRESSION");
      assert.equal(loadAfterSave.DriverMobile, "5550100");
      assert.equal(loadAfterSave.Bills.length, fixture.body.items.filter((item) => item.cancel !== "Y" && !item.transferToNextLoad).length);
      assert.equal(loadAfterSave.UpdatedAt instanceof Date, true);
      if (fixture.malformedTimestamps.includes("CreatedAt")) {
        assert.equal(Object.hasOwn(loadAfterSave, "CreatedAt"), false);
      } else {
        assert.equal(loadAfterSave.CreatedAt.getTime(), settlementRegressionCreatedAt.getTime());
        assert.ok(loadAfterSave.UpdatedAt.getTime() > settlementRegressionUpdatedAt.getTime());
      }

      const duplicateStartedAt = performance.now();
      const duplicate = await request("/settle-load/save", { method: "POST", token, operationId, body: fixture.body });
      const duplicateMs = performance.now() - duplicateStartedAt;
      assert.equal(String(duplicate.data._id), String(saved.data._id));
      assert.deepEqual(await captureSettlementEffects(fixture), effects);

      const editBody = { ...settlementFormFromSaved(settlement), narration: `Edited ${fixture.series}` };
      const editStartedAt = performance.now();
      const edited = await request("/settle-load/save", {
        method: "POST", token, operationId: crypto.randomUUID(), body: editBody,
      });
      const editMs = performance.now() - editStartedAt;
      assert.equal(edited.data.narration, editBody.narration);
      assert.deepEqual(await captureSettlementEffects(fixture), effects);

      const unchangedBody = settlementFormFromSaved(
        await db.collection("T_SettleLoad").findOne({ _id: settlement._id, ...scope }),
      );
      const unchangedStartedAt = performance.now();
      const unchanged = await request("/settle-load/save", {
        method: "POST", token, operationId: crypto.randomUUID(), body: unchangedBody,
      });
      const unchangedMs = performance.now() - unchangedStartedAt;
      assert.equal(String(unchanged.data._id), String(saved.data._id));
      assert.deepEqual(await captureSettlementEffects(fixture), effects);
      console.log("SETTLE_ROOT_CAUSE_FIXTURE " + JSON.stringify({
        billCount: fixture.body.items.length,
        cancelInvoice: fixture.cancelCount,
        receipts: expectedReceiptItems.length,
        cheques: expectedCheques,
        malformedTimestamps: fixture.malformedTimestamps,
        saveMs,
        duplicateSaveMs: duplicateMs,
        editMs,
        unchangedSaveMs: unchangedMs,
      }));
      return { operationId, saveMs };
    };

    for (const size of [1, 33, 50, 51, 100, 200]) {
      const cancelCount = size === 1 ? 1 : Math.max(2, Math.floor(size / 25));
      const fixture = await createSettlementRegressionFixture({
        size,
        label: `MATRIX-${size}`,
        cancelCount,
        malformedTimestamps: ["CreatedAt", "UpdatedAt"],
      });
      await runSettlementRegressionFixture(fixture);
    }

    for (const [label, malformedTimestamps] of [
      ["CREATED-ONLY", ["CreatedAt"]],
      ["UPDATED-ONLY", ["UpdatedAt"]],
      ["BOTH-TIMESTAMPS", ["CreatedAt", "UpdatedAt"]],
      ["VALID-TIMESTAMPS", []],
    ]) {
      const fixture = await createSettlementRegressionFixture({ size: 1, label, malformedTimestamps });
      await runSettlementRegressionFixture(fixture);
    }

    if (process.env.ERP_AUDIT_FAIL_AFTER_RECEIPTS === "1") {
      const rollbackFixture = await createSettlementRegressionFixture({
        size: 100,
        label: "ROLLBACK",
        cancelCount: 4,
        malformedTimestamps: ["CreatedAt", "UpdatedAt"],
      });
      const rollback = await runSettlementRegressionFixture(rollbackFixture, { injectedFailure: true });
      const retry = await request("/settle-load/save", {
        method: "POST",
        token,
        operationId: rollback.operationId,
        body: rollbackFixture.body,
      });
      assert.ok(retry.data?._id);
    }
  }
});
