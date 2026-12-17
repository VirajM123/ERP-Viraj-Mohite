import assert from "node:assert/strict";
import mongoose from "mongoose";
import { unlinkSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { MongoMemoryServer } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";
import { buildEInvoiceJson } from "../../shared/einvoiceJson.js";

process.env.ERP_SKIP_SERVER_START = "1";
const { app } = await import("../server.js");
const mongod = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1", dbName: "einvoice_phase2_disposable" } });
let server;
try {
  await mongoose.connect(mongod.getUri(), { serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;
  const password = "SyntheticEInvoicePhase2!";
  await db.collection("Mas_Register").insertOne({ userName: "EINV-P2-ADMIN", password: await hashPassword(password), distributorId: "D-A", firmId: "F-A", firmName: "Synthetic Firm", gstNo: "27ABCDE1234F1Z5", address1: "Synthetic Address", city: "Pune", pinCode: "411001", role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0 });
  await db.collection("T_Load_Header").insertMany([
    { DistributorId: "D-A", FirmId: "F-A", LoadSeries: "LD", LoadNo: 1, IsCancelled: false, Bills: [{ BillNo: 1 }, { BillNo: 3 }, { BillNo: 3 }] },
    { DistributorId: "D-A", FirmId: "F-A", LoadSeries: "LD", LoadNo: 2, IsCancelled: false, Bills: [] },
    { DistributorId: "D-A", FirmId: "F-A", LoadSeries: "LX", LoadNo: 1, IsCancelled: false, Bills: [] },
    { DistributorId: "D-A", FirmId: "F-B", LoadSeries: "LD", LoadNo: 1, IsCancelled: false, Bills: [] },
    { DistributorId: "D-B", FirmId: "F-A", LoadSeries: "SECRET", LoadNo: 1, IsCancelled: false, Bills: [] },
  ]);
  const base = { distributorId: "D-A", firmId: "F-A", BillDate: "2026-04-01", BillSeries: "S", isActive: true, IsBillCancelled: false, SalesEntryType: "BILLING", IRNNo: "", PartyCode: "P", PartyName: "Synthetic Buyer", TaxableValue: 100, CGSTAmount: 9, SGSTAmount: 9, IGSTAmount: 0, NetAmount: 118 };
  await db.collection("T_Sal_Header").insertMany([
    { ...base, BillNo: 1, LoadSeries: "LD", LoadNo: 1, IsLoaded: true, GrossAmount: 100, items: [{ hsn: "1234", qty: 1, taxable: 100, gst: 18, cgst: 9, sgst: 9, igst: 0, productName: "Synthetic Item", rate: 100, amount: 118 }] },
    { ...base, BillNo: 2, LoadSeries: "LD", LoadNo: 1, IsLoaded: true, IsBillCancelled: true },
    { ...base, BillNo: 3, LoadSeries: "LX", LoadNo: 1, IsLoaded: true },
    { ...base, BillNo: 4, LoadSeries: "LD", LoadNo: 1, IsLoaded: false },
    { ...base, BillNo: 5, BillDate: "2026-04-30", LoadSeries: "LD", LoadNo: 1, IsLoaded: true },
    { ...base, BillNo: 6, BillDate: "2026-05-01", LoadSeries: "LD", LoadNo: 1, IsLoaded: true },
    { ...base, BillNo: 7, LoadSeries: "LD", LoadNo: 1, IsLoaded: true, IRNNo: "real-existing-irn" },
    { ...base, BillNo: 8, LoadSeries: "LD", LoadNo: 1, IsLoaded: true, BillStatus: "CANCELLED" },
    { ...base, firmId: "F-B", BillNo: 1, LoadSeries: "LD", LoadNo: 1, IsLoaded: true },
    { ...base, distributorId: "D-B", BillNo: 1, LoadSeries: "LD", LoadNo: 1, IsLoaded: true },
  ]);
  await db.collection("Mas_Account").insertOne({ distributorId: "D-A", firmId: "F-A", accountCode: "P", accountName: "Synthetic Buyer", gstNo: "27ABCDE1234F1Z5", address: "Synthetic Address", town: "Pune", pinCode: "411001" });
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const root = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${root}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userName: "EINV-P2-ADMIN", password, firmId: "F-A" }) });
  assert.equal(login.status, 200);
  const token = (await login.json()).token;
  const get = async (path) => { const response = await fetch(`${root}/api/sales/${path}`, { headers: { authorization: `Bearer ${token}` } }); return { status: response.status, body: await response.json() }; };
  const common = "distributorId=D-A&firmId=F-A&fromDate=2026-04-01&toDate=2026-04-30";
  const options = await get("einvoice-filter-options?distributorId=D-A&firmId=F-A");
  assert.equal(options.status, 200);
  assert.deepEqual(options.body.loadSeries, ["LD", "LX"]);
  assert.deepEqual(options.body.billSeries, ["S"]);
  const numbers = await get("einvoice-filter-options?distributorId=D-A&firmId=F-A&loadSeries=LD");
  assert.deepEqual(numbers.body.loadNumbers, [1, 2]);
  const load = await get(`einvoice-candidates?${common}&level=Load%20Wise&series=LD&loadNo=1`);
  assert.equal(load.status, 200);
  assert.deepEqual(load.body.sales.map((row) => row.BillNo), [1, 7, 5, 6]);
  assert.equal(load.body.sales[0].NetAmount, 118);
  const bill = await get(`einvoice-candidates?${common}&level=Bill%20Wise&series=S&startNo=1`);
  assert.deepEqual(bill.body.sales.map((row) => row.BillNo), [1]);
  const date = await get(`einvoice-candidates?${common}&level=Date%20Wise&series=S`);
  assert.deepEqual(date.body.sales.map((row) => row.BillNo), [1, 3, 4, 7, 5]);
  assert.equal(String(load.body.sales[0]._id), String(bill.body.sales[0]._id));
  assert.equal(String(bill.body.sales[0]._id), String(date.body.sales[0]._id));
  const evaluationResponse = await fetch(`${root}/api/sales/einvoice-evaluate`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      ids: [load.body.sales[0]._id],
      documentSelection: { einvoice: true, ewayBill: false },
      transport: {},
    }),
  });
  assert.equal(evaluationResponse.status, 200);
  const evaluation = await evaluationResponse.json();
  assert.equal(evaluation.invoices[0].invoiceAmount, 118);
  assert.equal(evaluation.invoices[0].businessConfirmationRequired, false);
  assert.equal(evaluation.invoices[0].statutoryStatus, "Review Required");
  const confirmResponse = await fetch(`${root}/api/sales/einvoice-confirm`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      ids: [load.body.sales[0]._id],
      documentSelection: { einvoice: true, ewayBill: false },
      decisions: { [load.body.sales[0]._id]: "E-Invoice Only" },
      transport: {},
    }),
  });
  assert.equal(confirmResponse.status, 200);
  const confirmed = await confirmResponse.json();
  assert.ok(confirmed.confirmationAuthorization);
  const browserExport = await fetch(`${root}/api/sales/einvoice-export`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ ids: [load.body.sales[0]._id], confirmationAuthorization: confirmed.confirmationAuthorization, transport: {} }),
  });
  assert.equal(browserExport.status, 200);
  const browserExportBody = await browserExport.json();
  assert.equal(browserExportBody.count, 1);
  const ewayConfirm = await fetch(`${root}/api/sales/einvoice-confirm`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      ids: [load.body.sales[0]._id],
      documentSelection: { einvoice: false, ewayBill: true },
      decisions: { [load.body.sales[0]._id]: "E-Invoice Only" },
      transport: { supplyType: "O", subSupplyType: 1, docType: "INV", transType: 1, transMode: 1, transDistance: 100, vehicleNo: "MH12AB1234", vehicleType: "R" },
    }),
  });
  assert.equal(ewayConfirm.status, 200);
  const ewayConfirmed = await ewayConfirm.json();
  const ewayExport = await fetch(`${root}/api/sales/ewaybill-export`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      ids: [load.body.sales[0]._id],
      confirmationAuthorization: ewayConfirmed.confirmationAuthorization,
      transport: { supplyType: "O", subSupplyType: 1, docType: "INV", transType: 1, transMode: 1, transDistance: 100, vehicleNo: "MH12AB1234", vehicleType: "R" },
    }),
  });
  assert.equal(ewayExport.status, 422);
  const syntheticResponse = await fetch(`${root}/api/sales/gst-response-import`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      invoiceId: load.body.sales[0]._id,
      sellerGstin: "27ABCDE1234F1Z5",
      documentType: "E-Invoice",
      verified: false,
      response: { IRN: "synthetic-unverified-irn" },
    }),
  });
  assert.equal(syntheticResponse.status, 202);
  const syntheticBody = await syntheticResponse.json();
  assert.equal(syntheticBody.verified, false);
  const verifiedResponse = await fetch(`${root}/api/sales/gst-response-import`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      invoiceId: load.body.sales[0]._id,
      sellerGstin: "27ABCDE1234F1Z5",
      documentType: "E-Invoice",
      verified: true,
      operationId: "synthetic-operation",
      response: { IRN: "synthetic-irn", AckNo: "synthetic-ack", SignedQRCode: "synthetic-qr" },
    }),
  });
  assert.equal(verifiedResponse.status, 200);
  const replaySave = await fetch(`${root}/api/sales/einvoice-json`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ ids: [load.body.sales[0]._id], confirmationAuthorization: confirmed.confirmationAuthorization, transport: {} }),
  });
  const replaySaved = await replaySave.json();
  assert.equal(replaySave.status, 201, JSON.stringify(replaySaved));
  try {
    unlinkSync(path.resolve("backend/TsEinvoiceJSon", replaySaved.fileName));
  } catch {}
  const replaySaveAgain = await fetch(`${root}/api/sales/einvoice-json`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ ids: [load.body.sales[0]._id], confirmationAuthorization: confirmed.confirmationAuthorization, transport: {} }),
  });
  assert.equal(replaySaveAgain.status, 409);
  const forgedSave = await fetch(`${root}/api/sales/einvoice-json`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      invoices: [{ DocDtls: { No: "FORGED", Dt: "01/01/2026" }, SellerDtls: { Gstin: "27ABCDE1234F1Z5" }, BuyerDtls: { Gstin: "27ABCDE1234F1Z5" }, ItemList: [{ HsnCd: "1001", PrdDesc: "Forged" }] }],
    }),
  });
  assert.equal(forgedSave.status, 400);
  const payloads = [];
  for (const result of [load, bill, date]) {
    const detailsResponse = await fetch(`${root}/api/sales/einvoice-details`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ ids: [result.body.sales[0]._id] }) });
    assert.equal(detailsResponse.status, 200);
    const details = await detailsResponse.json();
    payloads.push(JSON.stringify(buildEInvoiceJson(details.sales[0], result.body.firm, details.parties.P)));
  }
  assert.equal(payloads[0], payloads[1]);
  assert.equal(payloads[1], payloads[2]);
  assert.equal((await get(`einvoice-candidates?${common}&level=Load%20Wise&series=LD&loadNo=99`)).status, 400);
  assert.equal((await get(`einvoice-candidates?${common}&level=Bill%20Wise&series=S&startNo=8&endNo=2`)).status, 400);
  assert.equal((await get(`einvoice-candidates?${common}&level=Date%20Wise&fromDate=2026-04-31`)).status, 400);
  assert.equal((await get("einvoice-filter-options?distributorId=D-A&firmId=F-B")).status, 403);
  assert.equal((await get("einvoice-filter-options?distributorId=D-B&firmId=F-A")).status, 403);
  assert.equal((await get(`einvoice-candidates?${common.replace("firmId=F-A", "firmId=F-B")}&level=Date%20Wise`)).status, 403);
  assert.equal((await get(`einvoice-candidates?${common.replace("distributorId=D-A", "distributorId=D-B")}&level=Date%20Wise`)).status, 403);
  const otherFirmBill = await db.collection("T_Sal_Header").findOne({ distributorId: "D-A", firmId: "F-B", BillNo: 1 });
  const otherFirmDetails = await fetch(`${root}/api/sales/einvoice-details`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ ids: [otherFirmBill._id] }) });
  assert.equal(otherFirmDetails.status, 404);
  const generatedBill = await db.collection("T_Sal_Header").findOne({ distributorId: "D-A", firmId: "F-A", BillNo: 7 });
  const generatedDetails = await fetch(`${root}/api/sales/einvoice-details`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ ids: [generatedBill._id] }) });
  assert.equal(generatedDetails.status, 404);
  const perfRows = Array.from({ length: 1000 }, (_, index) => ({ ...base, BillSeries: "PERF", BillNo: index + 1, LoadSeries: "", LoadNo: null, IsLoaded: false }));
  await db.collection("T_Sal_Header").insertMany(perfRows);
  const performanceResults = [];
  let queryCount = 0;
  mongoose.set("debug", () => { queryCount += 1; });
  for (const size of [10, 50, 100, 500, 1000]) {
    const latencies = [];
    let responseBytes = 0;
    const beforeQueries = queryCount;
    for (let sample = 0; sample < 15; sample += 1) {
      const started = performance.now();
      const result = await get(`einvoice-candidates?${common}&level=Bill%20Wise&series=PERF&startNo=1&endNo=${size}&pageSize=50`);
      latencies.push(performance.now() - started);
      assert.equal(result.status, 200);
      assert.equal(result.body.total, size);
      responseBytes = Buffer.byteLength(JSON.stringify(result.body));
    }
    latencies.sort((a, b) => a - b);
    performanceResults.push({ invoices: size, p50Ms: Number(latencies[7].toFixed(1)), p95Ms: Number(latencies[14].toFixed(1)), meanMongoQueries: Number(((queryCount - beforeQueries) / 15).toFixed(1)), responseBytes });
  }
  mongoose.set("debug", false);
  console.log(`PHASE2_PERFORMANCE ${JSON.stringify(performanceResults)}`);
  console.log("PASS: filter options, load/bill/date retrieval, stale mapping, cancelled/generated exclusion, date bounds, identical JSON payload, and cross-firm denial");
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await mongod.stop();
}
