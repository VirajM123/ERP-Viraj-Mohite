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

const port = Number(process.env.PURCHASE_REPORT_TEST_MONGO_PORT);
const freePort = async () => {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const availablePort = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return availablePort;
};

test("authenticated Purchase report APIs compare independent fixture totals", { skip: !port, timeout: 180000 }, async (t) => {
  const dbName = `erp_purchase_report_${process.pid}_${Date.now()}`;
  const uri = `mongodb://127.0.0.1:${port}/${dbName}?replicaSet=erpPurchaseReportTest`;
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(dbName);
  const scope = { distributorId: "PURCHASE-D1", firmId: "PURCHASE-F1" };
  const password = "PurchaseReport9!";
  await db.collection("Mas_Register").insertOne({
    ...scope,
    userName: "purchase-report-fixture",
    password: await hashPassword(password),
    firmCode: scope.firmId,
    firmName: "Purchase Fixture",
    role: "DISTRIBUTOR_ADMIN",
    isActive: true,
  });
  await db.collection("Mas_Company").insertOne({
    ...scope, companyCode: "C1", companyName: "Company 1", isActive: true,
  });
  await db.collection("Mas_Account").insertOne({
    ...scope, accountCode: "SUP1", accountName: "Supplier 1", accountType: "SUPPLIER", isActive: true,
  });
  await db.collection("Mas_Product").insertOne({
    ...scope, productCode: "PUR-P1", productName: "Purchase Product", basicUnit: "PCS", boxPack: 30, isActive: true,
  });
  await db.collection("T_Pur_Header").insertMany([
    {
      ...scope, vouSer: "PR", vouNo: 1, invoiceDate: "2026-11-03", company: "C1", companyCode: "C1",
      supplierCode: "SUP1", supplierName: "Supplier 1", gdCode: "G1", isActive: true,
      items: [{ productCode: "PUR-P1", productName: "Purchase Product", quantity: 300, unit: "PCS", boxPack: 30, purRate: 20, grossAmount: 6000, amount: 6000, purchaseUnitBasis: { basicQuantity: 300, factor: 30 } }],
    },
    {
      ...scope, vouSer: "PR", vouNo: 2, invoiceDate: "2026-11-04", company: "C1", companyCode: "C1",
      supplierCode: "SUP1", supplierName: "Supplier 1", gdCode: "G1", isActive: true,
      items: [{ productCode: "PUR-P1", productName: "Purchase Product", quantity: 60, unit: "PCS", boxPack: 1, purRate: 20, grossAmount: 1200, amount: 1200, purchaseUnitBasis: { basicQuantity: 60, factor: 1 } }],
    },
  ]);
  const apiPort = await freePort();
  let logs = "";
  const testCwd = await mkdtemp(path.join(tmpdir(), "erp-purchase-report-server-"));
  const serverEntry = fileURLToPath(new URL("../../server.js", import.meta.url));
  const child = spawn(process.execPath, [serverEntry], {
    cwd: testCwd,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      MONGODB_URI: uri,
      DISPOSABLE_MONGODB_URI: uri,
      PORT: String(apiPort),
      JWT_SECRET: "purchase-report-fixture-secret-0123456789",
      NODE_ENV: "test",
      CORS_ORIGINS: "http://127.0.0.1",
    },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => { logs = (logs + chunk).slice(-5000); });
  child.stderr.on("data", (chunk) => { logs = (logs + chunk).slice(-5000); });
  child.on("error", (error) => { logs = `${logs}\n${error.stack || error.message}`; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
    await db.dropDatabase();
    await client.close();
  });

  const root = `http://127.0.0.1:${apiPort}`;
  let readyResponse = null;
  for (let attempt = 0; attempt < 900 && child.exitCode === null; attempt++) {
    readyResponse = await fetch(`${root}/health/ready`).catch(() => null);
    if (readyResponse?.ok) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(readyResponse?.status, 200, `MongoDB/API readiness failed; status=${readyResponse?.status ?? "unreachable"}; childExit=${child.exitCode}; logs=${logs}`);
  const loginResponse = await fetch(`${root}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "purchase-report-fixture", password, firmId: scope.firmId }),
  });
  const loginBody = await loginResponse.json();
  assert.ok(loginResponse.ok && loginBody.token, `Authentication failed; status=${loginResponse.status}; body=${JSON.stringify(loginBody)}; logs=${logs}`);
  const token = loginBody.token;
  const request = async (reportId, path, params = {}) => {
    const requestParams = new URLSearchParams({
      ...scope,
      fromDate: "2026-11-01",
      toDate: "2026-11-30",
      companyCode: "C1",
      ...params,
    });
    const endpoint = `${path}?${requestParams}`;
    const response = await fetch(`${root}${endpoint}`, { headers: { Authorization: `Bearer ${token}` } });
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    assert.equal(response.status, 200, `${reportId} failed; endpoint=${endpoint}; params=${requestParams}; status=${response.status}; body=${JSON.stringify(body)}; authenticated=true; logs=${logs}`);
    return body;
  };

  const selectedReports = parseReportSelection(process.env.REPORT_TEST_IDS, new Set(["SP006", "SP007", "SP008"]));
  const reportCase = (reportId, name, run) => registerReportCase(t, selectedReports, reportId, name, run, "calculation", process.env.REPORT_TEST_KIND || "all");
  await reportCase("SP006", "SP006 Company Wise Purchase", async () => {
    const body = await request("SP006", "/api/reports/company-wise-purchase", {
      reportLevel: "details",
      selectedSupplierCodes: "SUP1",
      productWise: "no",
      withCreditNote: "no",
      includeTax: "yes",
      includeDiscount: "yes",
      actualInvoice: "no",
      discountDetails: "no",
    });
    assert.equal(body.success, true, JSON.stringify(body));
    assert.equal((body.data || []).reduce((sum, row) => sum + Number(row.Qty || 0), 0), 360, JSON.stringify(body));
    assert.equal((body.data || []).reduce((sum, row) => sum + Number(row.NetAmount || 0), 0), 7200, JSON.stringify(body));
  });
  await reportCase("SP007", "SP007 Company and Bill Wise Purchase", async () => {
    const body = await request("SP007", "/api/reports/purchase-analysis", {
      actualInvoice: "no",
      reportLevel: "all",
      reportWith: "category",
      orderBy: "voucher",
      discountDetails: "no",
    });
    assert.equal(body.success, true, JSON.stringify(body));
    assert.deepEqual((body.data || []).map((row) => row.VouNo), [1, 2]);
    assert.equal((body.data || []).reduce((sum, row) => sum + Number(row.Qty || 0), 0), 360, JSON.stringify(body));
    assert.equal((body.data || []).reduce((sum, row) => sum + Number(row.Amount || 0), 0), 7200, JSON.stringify(body));
  });
  await reportCase("SP008", "SP008 Product Wise Purchase", async () => {
    const body = await request("SP008", "/api/reports/purchase-analysis", {
      actualInvoice: "no",
      reportLevel: "all",
      reportWith: "company",
      orderBy: "productName",
      discountDetails: "no",
    });
    assert.equal(body.success, true, JSON.stringify(body));
    assert.equal((body.data || []).length, 2, JSON.stringify(body));
    assert.equal((body.data || []).reduce((sum, row) => sum + Number(row.Qty || 0), 0), 360, JSON.stringify(body));
    assert.equal((body.data || []).reduce((sum, row) => sum + Number(row.Amount || 0), 0), 7200, JSON.stringify(body));
  });
});
