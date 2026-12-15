import assert from "node:assert/strict";
import test from "node:test";
import { MongoClient } from "mongodb";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hashPassword } from "../../auth.js";
import { parseReportSelection, registerReportCase } from "./report-case-selection.mjs";

const port = Number(process.env.SALES_REPORT_TEST_MONGO_PORT);
const freePort = async () => { const s = net.createServer().listen(0, "127.0.0.1"); await once(s, "listening"); const p = s.address().port; await new Promise((r) => s.close(r)); return p; };

test("authenticated Sales report APIs compare independent fixture totals", { skip: !port, timeout: 180000 }, async (t) => {
  const dbName = `erp_sales_report_${process.pid}_${Date.now()}`;
  const uri = `mongodb://127.0.0.1:${port}/${dbName}?replicaSet=erpSalesReportTest`;
  const client = new MongoClient(uri); await client.connect(); const db = client.db(dbName);
  const scope = { distributorId: "SALES-D1", firmId: "SALES-F1" }; const password = "SalesReport9!";
  await db.collection("Mas_Register").insertOne({ ...scope, userName: "sales-report-fixture", password: await hashPassword(password), firmCode: scope.firmId, firmName: "Sales Fixture", role: "DISTRIBUTOR_ADMIN", isActive: true });
  await db.collection("Mas_Company").insertOne({ ...scope, companyCode: "C1", companyName: "Company 1", isActive: true });
  await db.collection("Mas_Company").insertOne({ ...scope, companyCode: "C2", companyName: "Company 2", isActive: true });
  await db.collection("Mas_Account").insertMany([
    { ...scope, accountCode: "P1", accountName: "Party 1", isActive: true },
    { ...scope, accountCode: "P2", accountName: "Party 2", isActive: true },
  ]);
  await db.collection("Mas_Product").insertMany([
    { ...scope, productCode: "SALE-P1", productName: "Sales Product", basicUnit: "PCS", boxPack: 30, gst: 0, isActive: true },
    { ...scope, productCode: "SALE-P2", productName: "Second Sales Product", basicUnit: "PCS", boxPack: 1, gst: 0, isActive: true },
    { ...scope, productCode: "SALE-P3", productName: "Sales Product", basicUnit: "PCS", boxPack: 1, gst: 0, isActive: true },
  ]);
  await db.collection("T_Sal_Header").insertMany([
    { ...scope, BillSeries: "SR", BillNo: 1, BillDate: "2026-11-01", CompanyCode: "C1", PartyCode: "P1", PartyName: "Party 1", SalesmanCode: "S1", AreaCode: "A1", NetAmount: 9000, BillAmount: 9000, isActive: true, items: [{ productCode: "SALE-P1", productName: "Sales Product", units: "BAG", qty: 10, boxPack: 30, rate: 30, amount: 9000, free: 0, gstPercent: 0, salesUnitBasis: { basicQuantity: 300, factor: 30 } }] },
    { ...scope, BillSeries: "SR", BillNo: 2, BillDate: "2026-11-02", CompanyCode: "C1", PartyCode: "P1", PartyName: "Party 1", SalesmanCode: "S1", AreaCode: "A1", NetAmount: 1800, BillAmount: 1800, isActive: true, items: [{ productCode: "SALE-P1", productName: "Sales Product", units: "PCS", qty: 60, boxPack: 1, rate: 30, amount: 1800, free: 0, gstPercent: 0, salesUnitBasis: { basicQuantity: 60, factor: 1 } }] },
    ...[
      [101, "2026-11-10", "C1", "S1", "P1", "Party 1", "A1", 1000],
      [102, "2026-11-11", "C1", "S2", "P2", "Party 2", "A2", 2000],
      [103, "2026-11-12", "C2", "S1", "P1", "Party 1", "A1", 3000],
      [104, "2026-11-13", "C2", "S2", "P2", "Party 2", "A2", 4000],
    ].map(([BillNo, BillDate, CompanyCode, SalesmanCode, PartyCode, PartyName, AreaCode, amount]) => ({
      ...scope,
      BillSeries: "FL",
      BillNo,
      BillDate,
      CompanyCode,
      PartyCode,
      PartyName,
      SalesmanCode,
      AreaCode,
      NetAmount: amount,
      BillAmount: amount,
      isActive: true,
      items: [{ productCode: PartyCode === "P1" ? "SALE-P1" : "SALE-P2", productName: PartyCode === "P1" ? "Sales Product" : "Second Sales Product", units: "PCS", qty: 1, rate: amount, amount, grossAmount: amount, free: 0, salesUnitBasis: { basicQuantity: 1, factor: 1 } }],
    })),
    ...[["SALE-P1", 105], ["SALE-P3", 106]].map(([productCode, BillNo]) => ({
      ...scope, BillSeries: "TIE", BillNo, BillDate: "2026-11-14", CompanyCode: "C1", PartyCode: "P1",
      PartyName: "Party 1", SalesmanCode: "S1", AreaCode: "A1", NetAmount: 1000, BillAmount: 1000, isActive: true,
      items: [{ productCode, productName: "Sales Product", units: "PCS", qty: 1, rate: 1000, amount: 1000, grossAmount: 1000, free: 0, salesUnitBasis: { basicQuantity: 1, factor: 1 } }],
    })),
  ]);
  const apiPort = await freePort(); let logs = "";
  const testCwd = await mkdtemp(path.join(tmpdir(), "erp-sales-report-server-"));
  const serverEntry = fileURLToPath(new URL("../../server.js", import.meta.url));
  const child = spawn(process.execPath, [serverEntry], { cwd: testCwd, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, MONGODB_URI: uri, DISPOSABLE_MONGODB_URI: uri, PORT: String(apiPort), JWT_SECRET: "sales-report-fixture-secret-0123456789", NODE_ENV: "test", CORS_ORIGINS: "http://127.0.0.1" }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (data) => { logs = (logs + data).slice(-5000); }); child.stderr.on("data", (data) => { logs = (logs + data).slice(-5000); });
  child.on("error", (error) => { logs = `${logs}\n${error.stack || error.message}`; });
  t.after(async () => { if (child.exitCode === null) { child.kill(); await once(child, "exit"); } await db.dropDatabase(); await client.close(); });
  const root = `http://127.0.0.1:${apiPort}`;
  let readyResponse = null;
  for (let i = 0; i < 900 && child.exitCode === null; i++) {
    readyResponse = await fetch(`${root}/health/ready`).catch(() => null);
    if (readyResponse?.ok) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(readyResponse?.status, 200, `MongoDB/API readiness failed; status=${readyResponse?.status ?? "unreachable"}; childExit=${child.exitCode}; logs=${logs}`);
  const loginResponse = await fetch(`${root}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userName: "sales-report-fixture", password, firmId: scope.firmId }) });
  const loginBody = await loginResponse.json();
  assert.ok(loginResponse.ok && loginBody.token, `Authentication failed; status=${loginResponse.status}; body=${JSON.stringify(loginBody)}; logs=${logs}`);
  const query = new URLSearchParams({ ...scope, fromDate: "2026-11-01", toDate: "2026-11-02", reportLevel: "salesSummary" });
  const getReport = async (reportId, route, params = {}, expectedStatus = 200) => {
    const requestParams = new URLSearchParams({ ...scope, fromDate: "2026-11-01", toDate: "2026-11-02", ...params });
    const endpoint = `${route}?${requestParams}`;
    const response = await fetch(`${root}${endpoint}`, { headers: { Authorization: `Bearer ${loginBody.token}` } });
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    assert.equal(response.status, expectedStatus, `${reportId} failed; endpoint=${endpoint}; params=${requestParams}; status=${response.status}; body=${JSON.stringify(body)}; authenticated=true; logs=${logs}`);
    return body;
  };
  const selectedReports = parseReportSelection(process.env.REPORT_TEST_IDS, new Set(["SP001", "SP002", "SP003", "SP004", "SP005"]));
  const selectedKind = process.env.REPORT_TEST_KIND || "all";
  const reportCase = (reportId, name, run, kind = "calculation") => registerReportCase(t, selectedReports, reportId, name, run, kind, selectedKind);
  await reportCase("SP001", "SP001 Party Wise Sales", async () => {
    const body = await getReport("SP001", "/api/reports/party-sales", { reportLevel: "salesSummary" });
    const rows = body.rows || [];
    assert.equal(rows.reduce((sum, row) => sum + Number(row.netAmount ?? row.NetAmount ?? row.billValue ?? 0), 0), 10800, JSON.stringify(body));
    assert.equal(body.success, true);
    assert.equal(body.count, rows.length);
    const filtered = await getReport("SP001", "/api/reports/party-sales", {
      companyCode: "C1",
      reportLevel: "selectedParty",
      selectedPartyCodes: "P1",
      selectedAreaCodes: "A1",
      selectedSalesmanCodes: "S1",
    });
    assert.equal((filtered.rows || []).reduce((sum, row) => sum + Number(row.netAmount ?? row.NetAmount ?? row.billValue ?? 0), 0), 10800, JSON.stringify(filtered));
    const emptyDateRange = await getReport("SP001", "/api/reports/party-sales", {
      fromDate: "2026-12-01",
      toDate: "2026-12-31",
      reportLevel: "salesSummary",
    });
    assert.equal(emptyDateRange.count, 0, JSON.stringify(emptyDateRange));
  });
  await reportCase("SP002", "SP002 All Party Wise Sales", async () => {
    const body = await getReport("SP002", "/api/reports/all-party-sales", { reportLevel: "salesSummary" });
    assert.equal(body.success, true, JSON.stringify(body));
    assert.equal(body.count, (body.rows || []).length, JSON.stringify(body));
    assert.equal((body.rows || []).reduce((sum, row) => sum + Number(row.netAmount ?? row.NetAmount ?? 0), 0), 10800, JSON.stringify(body));
  });
  await reportCase("SP002", "SP002 company filter excludes nonmatching invoices", async () => {
    const filtered = await getReport("SP002 filters", "/api/reports/all-party-sales", {
      fromDate: "2026-11-01", toDate: "2026-11-14", companyCode: "C2",
      reportLevel: "salesSummary",
    });
    assert.equal(filtered.success, true, JSON.stringify(filtered));
    const rows = filtered.rows || [];
    assert.equal(filtered.count, rows.length, JSON.stringify(filtered));
    assert.equal(rows.reduce((sum, row) => sum + Number(row.netAmount ?? row.NetAmount ?? 0), 0), 7000, JSON.stringify(filtered));
    assert.deepEqual(rows.map((row) => row.partyCode).sort(), ["P1", "P2"]);
  }, "filter");
  await reportCase("SP002", "SP002 company, area and salesman filters intersect", async () => {
    const filtered = await getReport("SP002 combined filters", "/api/reports/all-party-sales", {
      fromDate: "2026-11-01", toDate: "2026-11-14", companyCode: "C2",
      selectedAreaCodes: "A2", selectedSalesmanCodes: "S2", reportLevel: "salesSummary",
    });
    assert.equal(filtered.success, true, JSON.stringify(filtered));
    assert.equal(filtered.count, 1, JSON.stringify(filtered));
    assert.equal(filtered.rows?.[0]?.partyCode, "P2", JSON.stringify(filtered));
    assert.equal(Number(filtered.rows?.[0]?.netAmount), 4000, JSON.stringify(filtered));
  }, "filter");
  await reportCase("SP003", "SP003 Product Wise Sales", async () => {
    const body = await getReport("SP003", "/api/reports/product-sales", {
      companyCode: "C1",
      selectedProductCodes: "SALE-P1",
      selectedAreaCodes: "A1",
      selectedSalesmanCodes: "S1",
      reportLevel: "summary",
    });
    assert.equal(body.success, true, JSON.stringify(body));
    assert.equal((body.rows || []).reduce((sum, row) => sum + Number(row.qty || 0), 0), 360, JSON.stringify(body));
    assert.equal((body.rows || []).reduce((sum, row) => sum + Number(row.amt ?? row.amount ?? 0), 0), 10800, JSON.stringify(body));
  });
  await reportCase("SP003", "SP003 Frontend criteria and report routes", async () => {
    const criteria = await getReport("SP003 criteria", "/api/reports/product-sales/criteria");
    assert.deepEqual(criteria.companies.map((company) => company.companyCode), ["C1", "C2"]);
    assert.deepEqual(criteria.products.map((product) => product.productCode).sort(), ["SALE-P1", "SALE-P2", "SALE-P3"]);

    const body = await getReport("SP003 frontend", "/api/reports/product-wise-sales", {
      companyCode: "C1",
      productCodes: "SALE-P1",
      selectedAreaCodes: "A1",
      selectedSalesmanCodes: "S1",
    });
    const rows = body.data || [];
    assert.deepEqual(rows.map((row) => Number(row.BillNo)), [1, 2], JSON.stringify(body));
    assert.equal(rows.reduce((sum, row) => sum + Number(row.AMT || 0), 0), 10800, JSON.stringify(body));
    assert.deepEqual(rows.map((row) => Number(row.Qty)), [10, 60], JSON.stringify(body));
  });
  await reportCase("SP003", "SP003 Pagination is stable across tied sort values", async () => {
    const params = {
      fromDate: "2026-11-10",
      toDate: "2026-11-13",
      selectedProductCodes: "SALE-P1",
      reportLevel: "details",
      orderBy: "qty",
      limit: "1",
    };
    const first = await getReport("SP003 pagination page 1", "/api/reports/product-sales", { ...params, offset: "0" });
    const second = await getReport("SP003 pagination page 2", "/api/reports/product-sales", { ...params, offset: "1" });
    assert.deepEqual((first.rows || []).map((row) => Number(row.billNo)), [101], JSON.stringify(first));
    assert.deepEqual((second.rows || []).map((row) => Number(row.billNo)), [103], JSON.stringify(second));
    assert.equal(first.rows[0].srNo, 1, JSON.stringify(first));
    assert.equal(second.rows[0].srNo, 2, JSON.stringify(second));
    assert.equal(first.nextOffset, 1, JSON.stringify(first));
    assert.equal(second.nextOffset, null, JSON.stringify(second));
  });
  await reportCase("SP003", "SP003 Summary tie ordering is deterministic", async () => {
    const body = await getReport("SP003 summary tie", "/api/reports/product-sales", {
      fromDate: "2026-11-14",
      toDate: "2026-11-14",
      selectedProductCodes: "SALE-P1,SALE-P3",
      reportLevel: "summary",
      orderBy: "productName",
    });
    assert.deepEqual((body.rows || []).map((row) => row.productCode), ["SALE-P1", "SALE-P3"], JSON.stringify(body));
    assert.deepEqual((body.rows || []).map((row) => row.srNo), [1, 2], JSON.stringify(body));
  });
  await reportCase("SP004", "SP004 All Product Wise Sales", async () => {
    const body = await getReport("SP004", "/api/reports/all-product-wise-sales", { reportLevel: "units", showZeroSales: "no" });
    assert.equal(body.success, true, JSON.stringify(body));
    const rows = Array.isArray(body.data) ? body.data : (body.rows || []);
    assert.equal(rows.length, 2, JSON.stringify(body));
    const quantitiesByUnit = Object.fromEntries(rows.map((row) => [row.Unit, Number(row.Qty)]));
    assert.deepEqual(quantitiesByUnit, { BAG: 10, PCS: 60 }, JSON.stringify(body));
    assert.equal(rows.reduce((sum, row) => sum + Number(row.Amount ?? row.amount ?? row.amt ?? 0), 0), 10800, JSON.stringify(body));
  });
  await reportCase("SP004", "SP004 company, area and salesman filters reconcile", async () => {
    const body = await getReport("SP004 filters", "/api/reports/all-product-wise-sales", {
      fromDate: "2026-11-10", toDate: "2026-11-13", companyCode: "C2",
      selectedAreaCodes: "A2", selectedSalesmanCodes: "S2", reportLevel: "amount", showZeroSales: "no",
    });
    assert.equal(body.success, true, JSON.stringify(body));
    const rows = Array.isArray(body.data) ? body.data : (body.rows || []);
    assert.equal(rows.reduce((sum, row) => sum + Number(row.Amount ?? row.amount ?? row.amt ?? 0), 0), 4000, JSON.stringify(body));
  }, "filter");
  await reportCase("SP005", "SP005 Stock and Sales", async () => {
    const body = await getReport("SP005", "/api/reports/stock-and-sales");
    assert.equal(body.success, true, JSON.stringify(body));
    assert.equal(body.summary?.salesQty, 360, JSON.stringify(body));
    assert.equal(body.summary?.salesAmount, 10800, JSON.stringify(body));
  });
  const filterCases = [
    ["all filter-fixture sales", {}, [101, 102, 103, 104], 10000],
    ["company C1", { companyCode: "C1" }, [101, 102], 3000],
    ["company C2", { companyCode: "C2" }, [103, 104], 7000],
    ["salesman S1", { selectedSalesmanCodes: "S1" }, [101, 103], 4000],
    ["salesman S2", { selectedSalesmanCodes: "S2" }, [102, 104], 6000],
    ["area A1", { selectedAreaCodes: "A1" }, [101, 103], 4000],
    ["area A2", { selectedAreaCodes: "A2" }, [102, 104], 6000],
    ["party P1", { selectedPartyCodes: "P1" }, [101, 103], 4000],
    ["party P2", { selectedPartyCodes: "P2" }, [102, 104], 6000],
    ["company C1 and salesman S1", { companyCode: "C1", selectedSalesmanCodes: "S1" }, [101], 1000],
    ["company C2 and salesman S2", { companyCode: "C2", selectedSalesmanCodes: "S2" }, [104], 4000],
    ["company C2 and party P1", { companyCode: "C2", selectedPartyCodes: "P1" }, [103], 3000],
  ];
  for (const [label, params, expectedBills, expectedAmount] of filterCases) {
    await reportCase("SP001", `SP001 Filters: ${label}`, async () => {
      const body = await getReport("SP001", "/api/reports/party-sales", {
        fromDate: "2026-11-10",
        toDate: "2026-11-13",
        reportLevel: "selectedParty",
        selectedPartyCodes: "P1,P2",
        ...params,
      });
      assert.equal(body.success, true, JSON.stringify(body));
      const rows = body.rows || [];
      assert.deepEqual(rows.map((row) => Number(row.billNo)).sort((a, b) => a - b), expectedBills, JSON.stringify(body));
      assert.equal(rows.reduce((sum, row) => sum + Number(row.netAmount || 0), 0), expectedAmount, JSON.stringify(body));
    }, "filter");
  }
  for (const [productCode, expectedAmount] of [["SALE-P1", 4000], ["SALE-P2", 6000]]) {
    await reportCase("SP003", `SP003 Product filter: ${productCode}`, async () => {
      const body = await getReport("SP003", "/api/reports/product-sales", {
        fromDate: "2026-11-10",
        toDate: "2026-11-13",
        selectedProductCodes: productCode,
        reportLevel: "summary",
      });
      assert.equal(body.success, true, JSON.stringify(body));
      assert.deepEqual((body.rows || []).map((row) => row.productCode), [productCode], JSON.stringify(body));
      assert.equal((body.rows || []).reduce((sum, row) => sum + Number(row.amt || 0), 0), expectedAmount, JSON.stringify(body));
    }, "filter");
  }
  await reportCase("SP001", "SP001 Sales report tenant isolation", async () => {
    const body = await getReport("tenant isolation", "/api/reports/party-sales", {
      distributorId: "OTHER-DISTRIBUTOR",
      reportLevel: "salesSummary",
    }, 403);
    assert.equal(body.success, false, JSON.stringify(body));
  }, "tenant");
});

