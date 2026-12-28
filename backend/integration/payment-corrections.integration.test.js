// Payment accounts, adjustments, allocation, numbering and lifecycle. Runs only
// on a disposable in-memory replica set; it never reads backend/.env.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import XLSX from "xlsx";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";
import { withOpenedVersion } from "./disposable-api.js";

const backend = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const freePort = async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
};
const tenants = {
  a: { distributorId: "D1", firmId: "F1" },
  b: { distributorId: "D1", firmId: "F2" },
  c: { distributorId: "D2", firmId: "F9" },
};
const masters = [
  ["SUP-1", "Alpha Traders", "SUNDRY CREDITORS"], ["SUP-2", "Beta Foods", "Sundry  Creditors "], ["SUP-3", "Same Name", "SUNDRY CREDITORS"], ["SUP-4", "Same Name", "SUNDRY CREDITORS"],
  ["SAL", "Salary", "EXPENSES INDIRECT"], ["RENT", "Office Rent", "EXPENSES INDIRECT"], ["ELEC", "Electricity", "EXPENSES"], ["FRT", "Freight", "EXPENSES DIRECT"],
  ["SALPAY", "Salary Payable", "CURRENT LIABILITIES"], ["GST-DUE", "GST Payable", "TAXES & DUTIES"], ["FURN", "Furniture", "FIXED ASSETS"],
  ["DISC", "Discount Received", "INCOMES"], ["CHG", "Bank Charges", "EXPENSES INDIRECT"],
  ["CASH-1", "Main Cash", "CASH IN HAND"], ["HDFC", "HDFC Current", "BANK ACCOUNTS"], ["ICICI", "ICICI Current", "BANK ACCOUNTS"],
  ["DEB", "A Customer", "SUNDRY DEBTORS"], ["OLD", "Closed Supplier", "SUNDRY CREDITORS", false], ["OLDBANK", "Closed Bank", "BANK ACCOUNTS", false],
];

test("payment corrections", { timeout: 300000 }, async (t) => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, ip: "127.0.0.1", storageEngine: "wiredTiger" } });
  const uri = replica.getUri("payment_corrections_test");
  let api; let log = "";
  t.after(async () => { api?.kill(); await mongoose.disconnect(); await replica.stop(); });
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1/);
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const payments = db.collection("T_Payment"); const purchases = db.collection("T_Pur_Header"); const journals = db.collection("Acc_Journal");
  const password = "SyntheticPayments9!"; const passwordHash = await hashPassword(password);
  const months = [];
  for (let year = 2025, month = 4; !(year === 2028 && month === 4); month === 12 ? (year += 1, month = 1) : month += 1) {
    const id = `${year}-${String(month).padStart(2, "0")}`; const start = month >= 4 ? year : year - 1;
    months.push({ id, startDate: `${id}-01`, endDate: `${id}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`, financialYear: `${start}-${String(start + 1).slice(-2)}`, status: id === "2026-05" ? "CLOSED" : "OPEN" });
  }
  for (const [key, scope] of Object.entries(tenants)) {
    await db.collection("Mas_Register").insertOne({ ...scope, userName: `pay-${key}`, password: passwordHash, firmCode: key, firmName: `Synthetic ${key}`, role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0 });
  }
  const accountRows = masters.map(([accountCode, accountName, accountGroup, isActive = true]) => ({ _id: new mongoose.Types.ObjectId(), ...tenants.a, accountCode, accountName, accountGroup, isActive }));
  await db.collection("Mas_OtherAccount").insertMany([...accountRows,
    { ...tenants.b, accountCode: "F2-SUP", accountName: "Firm Two Supplier", accountGroup: "SUNDRY CREDITORS", isActive: true },
    { ...tenants.b, accountCode: "F2-BANK", accountName: "Firm Two Bank", accountGroup: "BANK ACCOUNTS", isActive: true },
    { ...tenants.c, accountCode: "D2-SUP", accountName: "Other Distributor Supplier", accountGroup: "SUNDRY CREDITORS", isActive: true },
    { ...tenants.c, accountCode: "D2-BANK", accountName: "Other Distributor Bank", accountGroup: "BANK ACCOUNTS", isActive: true }]);
  await db.collection("Acc_PeriodControl").insertOne({ ...tenants.a, policyVersion: 1, configurationState: "CONFIGURED", timezone: "Asia/Kolkata", coverageStart: "2025-04-01", coverageEnd: "2028-03-31", revision: 1, periods: months, requests: [] });
  let billNo = 0;
  // A posted purchase: supplier credited, as the Purchase form does it.
  const bill = async (netAmt, { supplierCode = "SUP-1", supplierName = "Alpha Traders", scope = tenants.a, ...extra } = {}) => {
    const vouNo = ++billNo;
    const { insertedId } = await purchases.insertOne({ ...scope, vouSer: "PUR", vouNo, invoiceDate: "2026-11-01", netAmt, paymentAllocated: 0, supplierCode, supplierName, isActive: true, ...extra });
    await journals.insertOne({ ...scope, sourceType: "PURCHASE", sourceId: String(insertedId), documentNo: String(vouNo), documentDate: "2026-11-01", status: "POSTED", reversalOf: null, lines: [{ accountCode: "PURCHASE", debit: netAmt, credit: 0 }, { accountCode: supplierCode, debit: 0, credit: netAmt }] });
    return { purchaseId: String(insertedId), vouNo };
  };
  const allocated = async (row) => (await purchases.findOne({ _id: new mongoose.Types.ObjectId(row.purchaseId) })).paymentAllocated;
  const use = (row, allocatedAmount) => ({ purchaseId: row.purchaseId, trn: "PUR", trnSeries: "PUR", voucherNo: String(row.vouNo), allocatedAmount });

  // Saved before this change: no series, year, settlement or account identity.
  const historic = await payments.insertOne({ ...tenants.a, vDate: "2026-04-10", vNo: 7, partyCode: "", partyName: "Alpha Traders", bankCash: "Bank", amount: 50, allocations: [], status: "POSTED", editHistory: [], createdAt: new Date("2026-04-10") });
  await payments.insertOne({ ...tenants.a, vDate: "2025-06-10", vNo: 3, partyCode: "SUP-1", partyName: "Alpha Traders", bankCash: "Cash", amount: 10, allocations: [], status: "POSTED", editHistory: [] });
  await journals.insertOne({ ...tenants.a, sourceType: "PAYMENT", sourceId: String(historic.insertedId), documentNo: "7", documentDate: "2026-04-10", postingVersion: 1, createdBy: "fixture", status: "POSTED", reversalOf: null, lines: [{ accountCode: "Alpha Traders", debit: 50, credit: 0 }, { accountCode: "Bank", debit: 0, credit: 50 }] });

  // As on a database that has not been moved to the new numbering rule yet.
  await payments.createIndex({ distributorId: 1, firmId: 1, vNo: 1 }, { unique: true });

  const port = await freePort(); const base = `http://127.0.0.1:${port}/api`;
  // Started outside backend/ so that backend/.env can never be loaded.
  api = spawn(process.execPath, [path.join(backend, "server.js")], {
    cwd: tmpdir(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, MONGODB_URI: uri, DISPOSABLE_MONGODB_URI: uri, PORT: String(port), DESKTOP_IMPORT_INTERNAL_API_URL: `http://127.0.0.1:${port}/api`, JWT_SECRET: "synthetic-payments-secret-at-least-32-xx", CORS_ORIGINS: "http://127.0.0.1", BCRYPT_ONLY: "true", NODE_ENV: "test" },
  });
  for (const stream of [api.stdout, api.stderr]) stream.on("data", (chunk) => { log = (log + chunk).slice(-6000); });
  for (let i = 0; i < 400; i += 1) {
    if (await fetch(`http://127.0.0.1:${port}/health/ready`).then((r) => r.ok).catch(() => false)) break;
    await sleep(150);
  }
  const auth = {};
  for (const [key, scope] of Object.entries(tenants)) {
    const login = await (await fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userName: `pay-${key}`, password, firmId: scope.firmId }) })).json();
    assert.ok(login.token, `login failed: ${log}`);
    auth[key] = { authorization: `Bearer ${login.token}` };
  }
  const call = async (method, route, body, { tenant = "a", key } = {}) => {
    const response = await fetch(base + route, { method, headers: { ...auth[tenant], "content-type": "application/json", ...(key ? { "Idempotency-Key": key } : {}), ...(body?._desktopImport ? { "X-Desktop-Import-Grant": (await call("POST", "/desktop-import/grant", { entryType: "DesktopPayment" })).json.grant } : {}) }, body: body && JSON.stringify(await withOpenedVersion(db, method, route, body)) });
    const json = await response.json().catch(() => ({}));
    return { status: response.status, data: json.data, id: json.data?._id, message: json.message, json };
  };
  let sequence = 0;
  const payment = (fields) => ({ vDate: "2026-12-07", partyCode: "SUP-1", partyName: "Alpha Traders", bankCash: "HDFC", amount: 100, ...fields });
  const add = (fields, options = {}) => call("POST", "/transaction/payment", payment(fields), { key: `payment-check-key-${++sequence}`, ...options });
  const added = async (fields, options) => { const result = await add(fields, options); assert.equal(result.status, 201, `${result.message} ${log}`); return result; };
  const refused = async (fields, message, status = 400) => {
    const before = [await payments.countDocuments({}), await journals.countDocuments({}), await db.collection("Sys_DocumentCounter").find({}).sort({ _id: 1 }).toArray()];
    const result = await add(fields);
    assert.equal(result.status, status, result.message); assert.match(result.message, message);
    assert.deepEqual([await payments.countDocuments({}), await journals.countDocuments({}), await db.collection("Sys_DocumentCounter").find({}).sort({ _id: 1 }).toArray()], before);
  };
  // Dr minus Cr from the account ledger report a user sees.
  const balance = async (accountCode) => {
    const { json } = await call("GET", `/p0/reports/account-ledger?accountCode=${encodeURIComponent(accountCode)}&fromDate=2025-04-01&toDate=2028-03-31`);
    assert.equal(json.success, true);
    const [row] = await journals.aggregate([{ $match: tenants.a }, { $unwind: "$lines" }, { $match: { "lines.accountCode": accountCode } }, { $group: { _id: null, net: { $sum: { $subtract: ["$lines.debit", "$lines.credit"] } } } }]).toArray();
    const net = Number((row?.net || 0).toFixed(2));
    assert.equal(json.rows.at(-1).balance, net, `ledger report of ${accountCode}`);
    return net;
  };
  const outstanding = async (partyCode) => {
    const result = await call("GET", `/transaction/payment/pending-bills?partyCode=${partyCode}`);
    assert.equal(result.status, 200, result.message);
    return Number(result.data.reduce((sum, row) => sum + row.balance, 0).toFixed(2));
  };
  const linesOf = async (id) => (await journals.find({ sourceType: "PAYMENT", sourceId: String(id) }).sort({ createdAt: 1, _id: 1 }).toArray())
    .map((journal) => journal.lines.map((line) => `${line.accountCode} ${line.debit ? `Dr ${line.debit}` : `Cr ${line.credit}`}`).join(", "));
  // Saves, then checks the exact journal and how each ledger moved.
  const posts = async (fields, line, moves) => {
    const before = {}; for (const code of Object.keys(moves)) before[code] = await balance(code);
    const saved = await added(fields);
    assert.deepEqual(await linesOf(saved.id), [line]);
    for (const [code, move] of Object.entries(moves)) assert.equal(Number((await balance(code) - before[code]).toFixed(2)), move, code);
    return saved;
  };
  const search = async (purpose, text = "", tenant) => (await call("GET", `/transaction/payment/accounts?purpose=${purpose}&search=${encodeURIComponent(text)}`, undefined, { tenant })).data.map((row) => row.accountCode).sort();

  await t.test("old number index: payments without a series still save, a series is refused until it is replaced", async () => {
    assert.equal((await added({ partyCode: "SUP-4", partyName: "Same Name" })).data.vNo, 8);
    await refused({ vSeries: "HO" }, /Leave Voucher Series blank/, 409);
    assert.ok((await payments.indexes()).some((index) => index.name === "distributorId_1_firmId_1_vNo_1"));
    await payments.dropIndex("distributorId_1_firmId_1_vNo_1");
  });

  await t.test("account search: groups, name, partial name, code, duplicates, inactive and tenants", async () => {
    assert.deepEqual(await search("beneficiary"), ["CHG", "ELEC", "FRT", "FURN", "GST-DUE", "RENT", "SAL", "SALPAY", "SUP-1", "SUP-2", "SUP-3", "SUP-4"]);
    assert.deepEqual(await search("beneficiary", "salary"), ["SAL", "SALPAY"]);
    assert.deepEqual(await search("beneficiary", "lpha tra"), ["SUP-1"]);
    assert.deepEqual(await search("beneficiary", "gst-d"), ["GST-DUE"]);
    assert.deepEqual(await search("beneficiary", "same name"), ["SUP-3", "SUP-4"]);
    assert.deepEqual(await search("beneficiary", ".*"), []);
    assert.deepEqual(await search("source"), ["CASH-1", "HDFC", "ICICI"]);
    assert.deepEqual(await search("adjustment", "disc"), ["DISC"]);
    assert.deepEqual(await search("adjustment", "alpha"), []);
    assert.deepEqual(await search("beneficiary", "", "b"), ["F2-SUP"]);
    assert.deepEqual(await search("source", "", "b"), ["Cash", "F2-BANK"]);
    assert.deepEqual(await search("beneficiary", "", "c"), ["D2-SUP"]);
    assert.equal((await call("GET", "/transaction/payment/accounts?purpose=all")).status, 400);
  });

  await t.test("supplier payments: full, partial, several bills; outstanding and ledger move together", async () => {
    const one = await bill(1000); const two = await bill(600); const three = await bill(400);
    assert.equal(await outstanding("SUP-1"), 2000);
    await posts({ amount: 1000, allocations: [use(one, 1000)] }, "SUP-1 Dr 1000, HDFC Cr 1000", { "SUP-1": 1000, HDFC: -1000 });
    assert.equal(await outstanding("SUP-1"), 1000);
    await posts({ amount: 250, allocations: [use(two, 250)] }, "SUP-1 Dr 250, HDFC Cr 250", { "SUP-1": 250, HDFC: -250 });
    assert.equal(await outstanding("SUP-1"), 750);
    await posts({ amount: 700, bankCash: "ICICI", allocations: [use(two, 350), use(three, 350)] }, "SUP-1 Dr 700, ICICI Cr 700", { "SUP-1": 700, ICICI: -700, HDFC: 0 });
    assert.equal(await outstanding("SUP-1"), 50);
    assert.deepEqual([await allocated(one), await allocated(two), await allocated(three)], [1000, 600, 350]);
    await purchases.updateOne({ _id: new mongoose.Types.ObjectId(three.purchaseId) }, { $set: { isActive: false } });
    await refused({ amount: 50, allocations: [use(three, 50)] }, /was not found/, 404);
  });

  await t.test("a debit note against a bill reduces what can be paid on it", async () => {
    const row = await bill(500, { supplierCode: "SUP-2", supplierName: "Beta Foods" });
    await db.collection("T_DebitNote_Header").insertOne({ ...tenants.a, DebitNoteSeries: "DN", DebitNoteNo: 1, SupplierCode: "SUP-2", BillSeries: "PUR", BillNo: row.vouNo, NetAmount: 120, isActive: true });
    assert.equal(await outstanding("SUP-2"), 380);
    const party = { partyCode: "SUP-2", partyName: "Beta Foods" };
    await refused({ ...party, amount: 500, allocations: [use(row, 500)] }, /exceeds the pending amount/, 409);
    await added({ ...party, amount: 380, allocations: [use(row, 380)] });
    assert.equal(await outstanding("SUP-2"), 0);
  });

  await t.test("opening outstanding: settled, restored on cancel", async () => {
    const supplier = accountRows.find((row) => row.accountCode === "SUP-3");
    const { insertedId } = await db.collection("T_OpeningTransaction").insertOne({ ...tenants.a, accountId: supplier._id, accountCode: "SUP-3", accountName: "Same Name", referenceKey: "OPB|1", transactionType: "OPB", transactionNo: "1", date: "2026-04-01", postingDate: "2026-04-01", originalAmount: 900, balanceAmount: 900, balanceType: "Cr", mode: "OPENING", allocatedAmount: 0, status: "POSTED" });
    assert.equal(await outstanding("SUP-3"), 900); assert.equal(await outstanding("SUP-4"), 0);
    const opening = { openingTransactionId: String(insertedId), trn: "OPB", voucherNo: "1", allocatedAmount: 300 };
    await refused({ partyCode: "SUP-4", partyName: "Same Name", amount: 300, allocations: [{ ...opening }] }, /does not belong/, 409);
    const saved = await posts({ partyCode: "SUP-3", partyName: "Same Name", amount: 300, allocations: [opening] }, "SUP-3 Dr 300, HDFC Cr 300", { "SUP-3": 300, "SUP-4": 0, HDFC: -300 });
    assert.equal(await outstanding("SUP-3"), 600);
    assert.equal((await call("DELETE", `/transaction/payment/${saved.id}`, { reason: "check" })).status, 200);
    assert.equal(await outstanding("SUP-3"), 900);
  });

  await t.test("expenses and payables post directly, with no bill, stock or tax entry", async () => {
    const stock = await db.collection("Mas_Stock").countDocuments({}); const bills = await purchases.countDocuments({});
    for (const [partyCode, bankCash, amount] of [["SAL", "HDFC", 25000], ["SALPAY", "HDFC", 18000], ["RENT", "ICICI", 12000.5], ["ELEC", "CASH-1", 3210.75], ["FRT", "CASH-1", 800], ["GST-DUE", "HDFC", 999], ["FURN", "HDFC", 4500]]) {
      const saved = await posts({ partyCode, partyName: "ignored text", bankCash, amount }, `${partyCode} Dr ${amount}, ${bankCash} Cr ${amount}`, { [partyCode]: amount, [bankCash]: -amount });
      assert.equal(saved.data.partyName, masters.find(([code]) => code === partyCode)[1]);
    }
    assert.deepEqual([await db.collection("Mas_Stock").countDocuments({}), await purchases.countDocuments({})], [stock, bills]);
  });

  let adjusted;
  await t.test("adjustments: credit, debit and both settle 10,000 as approved", async () => {
    const [a, b, c] = [await bill(10000), await bill(10000), await bill(10000)];
    const credit = { accountCode: "DISC", amount: 500, drCr: "Cr" };
    await posts({ amount: 9500, adjustments: [credit], allocations: [use(a, 10000)] },
      "SUP-1 Dr 10000, HDFC Cr 9500, DISC Cr 500", { "SUP-1": 10000, HDFC: -9500, DISC: -500 });
    await posts({ amount: 10100, adjustments: [{ accountCode: "CHG", amount: 100, drCr: "Dr" }], allocations: [use(b, 10000)] },
      "SUP-1 Dr 10000, CHG Dr 100, HDFC Cr 10100", { "SUP-1": 10000, HDFC: -10100, CHG: 100 });
    adjusted = await posts({ amount: 9700, adjustments: [{ accountCode: "CHG", amount: 200, drCr: "Dr" }, credit], allocations: [use(c, 10000)] },
      "SUP-1 Dr 10000, CHG Dr 200, HDFC Cr 9700, DISC Cr 500", { "SUP-1": 10000, HDFC: -9700, CHG: 200, DISC: -500 });
    adjusted.bill = c;
    assert.equal(adjusted.data.settlementAmount, 10000);
    assert.deepEqual([await allocated(a), await allocated(b), await allocated(c)], [10000, 10000, 10000]);
    await posts({ amount: 0.1, adjustments: [{ accountCode: "DISC", amount: 0.2, drCr: "Cr" }] }, "SUP-1 Dr 0.3, HDFC Cr 0.1, DISC Cr 0.2", { "SUP-1": 0.3 });
  });

  await t.test("invalid accounts, adjustments and bills are refused without a trace", async () => {
    const row = await bill(100); const other = await bill(100, { supplierCode: "SUP-2", supplierName: "Beta Foods" });
    const foreign = await bill(100, { supplierCode: "F2-SUP", supplierName: "Firm Two Supplier", scope: tenants.b });
    await refused({ partyCode: "NOPE", partyName: "Nobody" }, /not found/);
    await refused({ partyCode: "OLD", partyName: "Closed Supplier" }, /inactive/);
    await refused({ bankCash: "OLDBANK" }, /inactive/);
    await refused({ partyCode: "F2-SUP", partyName: "Firm Two Supplier" }, /not found/);
    await refused({ partyCode: "D2-SUP", partyName: "Other Distributor Supplier" }, /not found/);
    await refused({ bankCash: "F2-BANK" }, /not found/); await refused({ bankCash: "D2-BANK" }, /not found/);
    await refused({ bankCash: "Bank" }, /not found/); await refused({ bankCash: "Cash" }, /not found/);
    await refused({ bankCash: "SAL" }, /not a cash or bank account/);
    await refused({ partyCode: "HDFC", partyName: "HDFC Current" }, /cannot be paid/);
    await refused({ partyCode: "DEB", partyName: "A Customer" }, /cannot be paid/);
    await refused({ partyCode: "DISC", partyName: "Discount Received" }, /cannot be paid/);
    await refused({ partyCode: "", partyName: "Same Name" }, /More than one account/);
    await refused({ partyCode: "", partyName: "SURYAJUG CO OP BANK" }, /not found/);
    const adjust = (...adjustments) => ({ adjustments });
    await refused(adjust({ accountCode: "HDFC", amount: 1, drCr: "Dr" }), /cannot be used as an adjustment/);
    await refused(adjust({ accountCode: "SUP-2", amount: 1, drCr: "Dr" }), /cannot be used as an adjustment/);
    await refused(adjust({ accountCode: "CHG", amount: 1, drCr: "Both" }), /Dr or Cr/);
    await refused(adjust({ accountCode: "CHG", amount: -1, drCr: "Dr" }), /greater than zero/);
    await refused(adjust({ accountCode: "CHG", amount: 1.234, drCr: "Dr" }), /two decimals/);
    await refused(adjust({ accountCode: "CHG", amount: 0, drCr: "Dr" }), /greater than zero/);
    await refused(adjust({ accountCode: "", amount: 5, drCr: "Dr" }), /Select adjustment account/);
    await refused(adjust({ accountCode: "CHG", amount: 100, drCr: "Dr" }), /use up the whole/);
    await refused(adjust({ accountCode: "CHG", amount: 1, drCr: "Dr" }, { accountCode: "Bank Charges", amount: 1, drCr: "Cr" }), /two different/);
    await refused({ partyCode: "CHG", partyName: "Bank Charges", ...adjust({ accountCode: "CHG", amount: 1, drCr: "Dr" }) }, /cannot also be/);
    await refused({ amount: 100.005 }, /two decimals/); await refused({ amount: 0 }, /greater than zero/);
    await refused({ vDate: "2026-02-31" }, /valid voucher date/);
    await refused({ allocations: [{ trn: "PUR", trnSeries: "PUR", voucherNo: "PUR-99001", allocatedAmount: 100 }] }, /was not found/, 404);
    await refused({ allocations: [{ ...use(row, 100), purchaseId: "not-an-id" }] }, /Invalid purchase bill/);
    await refused({ allocations: [use(other, 100)] }, /belong to the selected supplier/);
    await refused({ allocations: [use(foreign, 100)] }, /was not found/, 404);
    await refused({ amount: 300, allocations: [use(row, 101)] }, /exceeds the pending/, 409);
    await refused({ amount: 300, allocations: [use(row, 50), use(row, 50)] }, /more than once/);
    await refused({ amount: 90, allocations: [use(row, 91)] }, /cannot exceed the payment amount/);
    await refused({ amount: 100, ...adjust({ accountCode: "CHG", amount: 10, drCr: "Dr" }), allocations: [use(row, 100)] }, /cannot exceed the settlement amount/);
    assert.deepEqual([await allocated(row), await allocated(other), await allocated(foreign)], [0, 0, 0]);
  });

  await t.test("closed or unconfigured periods refuse a new, moved, edited or cancelled payment", async () => {
    await refused({ vDate: "2026-05-10" }, /period is closed/, 409); await refused({ vDate: "2030-01-01" }, /No open financial period/, 409);
    const saved = await added({ vDate: "2026-06-10" });
    assert.match((await call("PUT", `/transaction/payment/${saved.id}`, payment({ vDate: "2026-05-10" }))).message, /period is closed/);
    await db.collection("Acc_PeriodControl").updateOne({ ...tenants.a, "periods.id": "2026-06" }, { $set: { "periods.$.status": "CLOSED" } });
    assert.match((await call("PUT", `/transaction/payment/${saved.id}`, payment({ vDate: "2026-07-10" }))).message, /period is closed/);
    assert.match((await call("DELETE", `/transaction/payment/${saved.id}`, { reason: "x" })).message, /period is closed/);
    assert.equal((await linesOf(saved.id)).length, 1);
    await db.collection("Acc_PeriodControl").updateOne({ ...tenants.a, "periods.id": "2026-06" }, { $set: { "periods.$.status": "OPEN" } });
  });

  await t.test("view, edit, reallocate and cancel an adjusted payment", async () => {
    const fresh = await bill(4000); const start = { sup: await balance("SUP-1"), hdfc: await balance("HDFC"), disc: await balance("DISC"), chg: await balance("CHG") };
    const listed = (await call("GET", "/transaction/payment")).data.find((row) => row._id === adjusted.id);
    assert.deepEqual([listed.partyCode, listed.bankCash, listed.bankCashName, listed.adjustments.length, listed.allocations[0].purchaseId], ["SUP-1", "HDFC", "HDFC Current", 2, adjusted.bill.purchaseId]);
    const edit = await call("PUT", `/transaction/payment/${adjusted.id}`, payment({ bankCash: "ICICI", amount: 6900, vSeries: "ZZ", vNo: 999, adjustments: [{ accountCode: "DISC", amount: 100, drCr: "Cr" }], allocations: [use(adjusted.bill, 3000), use(fresh, 4000)] }));
    assert.equal(edit.status, 200, edit.message);
    assert.deepEqual([edit.data.vNo, edit.data.vSeries, edit.data.settlementAmount], [adjusted.data.vNo, "", 7000]);
    assert.deepEqual(await linesOf(adjusted.id), ["SUP-1 Dr 10000, CHG Dr 200, HDFC Cr 9700, DISC Cr 500", "SUP-1 Cr 10000, CHG Cr 200, HDFC Dr 9700, DISC Dr 500", "SUP-1 Dr 7000, ICICI Cr 6900, DISC Cr 100"]);
    assert.deepEqual([await allocated(adjusted.bill), await allocated(fresh)], [3000, 4000]);
    assert.deepEqual([await balance("SUP-1") - start.sup, Number((await balance("HDFC") - start.hdfc).toFixed(2)), Number((await balance("DISC") - start.disc).toFixed(2)), await balance("CHG") - start.chg].map((n) => Number(n.toFixed(2))), [-3000, 9700, 400, -200]);
    const bad = await call("PUT", `/transaction/payment/${adjusted.id}`, payment({ amount: 100, allocations: [use(fresh, 4000)] }));
    assert.equal(bad.status, 400); assert.deepEqual([await allocated(adjusted.bill), await allocated(fresh)], [3000, 4000]);
    const [first, second] = await Promise.all([1, 2].map(() => call("DELETE", `/transaction/payment/${adjusted.id}`, { reason: "check" })));
    assert.deepEqual([first.status, second.status].sort(), [200, 404]);
    assert.deepEqual([await allocated(adjusted.bill), await allocated(fresh)], [0, 0]);
    assert.equal((await linesOf(adjusted.id)).length, 4);
    assert.equal(Number((await balance("SUP-1") - start.sup).toFixed(2)), -10000);
    const kept = await payments.findOne({ _id: new mongoose.Types.ObjectId(adjusted.id) });
    assert.deepEqual([kept.status, kept.editHistory.length], ["REVERSED", 1]);
  });

  await t.test("a failure after posting starts rolls everything back", async () => {
    const row = await bill(100);
    await db.command({ collMod: "Acc_Journal", validator: { documentNo: { $ne: "force" }, "lines.narration": { $ne: "force rollback" } }, validationLevel: "strict" });
    const before = JSON.stringify([await payments.countDocuments({}), await journals.countDocuments({}), await db.collection("Sys_DocumentCounter").find({}).sort({ _id: 1 }).toArray()]);
    const result = await add({ narration: "force rollback", allocations: [use(row, 100)] });
    await db.command({ collMod: "Acc_Journal", validator: {} });
    assert.equal(result.status, 500); assert.equal(await allocated(row), 0);
    assert.equal(JSON.stringify([await payments.countDocuments({}), await journals.countDocuments({}), await db.collection("Sys_DocumentCounter").find({}).sort({ _id: 1 }).toArray()]), before);
  });

  await t.test("repeated and simultaneous saves", async () => {
    const row = await bill(1000); const body = { amount: 600, allocations: [use(row, 600)] };
    const same = await Promise.all([1, 2, 3].map(() => add(body, { key: "same-click-key-01" })));
    assert.equal(new Set(same.map((result) => result.id)).size, 1); assert.equal(await allocated(row), 600);
    assert.equal((await add({ ...body, amount: 601 }, { key: "same-click-key-01" })).status, 409);
    assert.equal((await add({ ...body, adjustments: [{ accountCode: "DISC", amount: 1, drCr: "Cr" }] }, { key: "same-click-key-01" })).status, 409);
    const race = await Promise.all([1, 2].map(() => add({ amount: 300, allocations: [use(row, 300)] })));
    assert.deepEqual(race.map((result) => result.status).sort(), [201, 409]); assert.equal(await allocated(row), 900);
  });

  await t.test("numbering: series restart each year; no series carries on; firms are separate", async () => {
    const no = async (fields, options) => (await added(fields, options)).data.vNo;
    assert.deepEqual([await no({ vSeries: "ho" }), await no({ vSeries: "HO" }), await no({ vSeries: "HO", vDate: "2027-04-01" }), await no({ vSeries: "BR/1" })], [1, 2, 1, 1]);
    const last = (await payments.find({ ...tenants.a, vSeries: { $in: ["", null] } }).sort({ vNo: -1 }).limit(1).toArray())[0].vNo;
    assert.equal(await no({}), last + 1); assert.equal(await no({ vDate: "2027-04-01" }), last + 2);
    const firmB = { partyCode: "F2-SUP", partyName: "Firm Two Supplier", bankCash: "Cash", vSeries: "HO" };
    assert.equal(await no(firmB, { tenant: "b" }), 1);
    assert.deepEqual([(await payments.findOne({ ...tenants.b })).bankCash], ["Cash"]);
    assert.equal((await call("GET", "/transaction/payment/next-no?vDate=2026-12-07&vSeries=HO")).json.nextNo, 3);
    assert.equal((await call("GET", "/transaction/payment/next-no?vDate=2028-01-01&vSeries=NEW")).json.nextNo, 1);
    assert.deepEqual((await call("GET", "/transaction/payment/series")).data, ["BR/1", "HO"]);
    const many = await Promise.all(Array.from({ length: 12 }, () => add({ vSeries: "MANY" })));
    assert.deepEqual(many.map((result) => result.data?.vNo).sort((x, y) => x - y), Array.from({ length: 12 }, (_, i) => i + 1));
    await refused({ vSeries: "bad series!" }, /Voucher Series/);
    // An imported number that is already used in the same year is refused; another year is a different voucher.
    const imported = { _desktopImport: true, vNo: last, bankCash: "HDFC" };
    await refused(imported, /already used/, 409);
    assert.equal(await no({ ...imported, vDate: "2025-12-01" }), last);
    await assert.rejects(payments.insertOne({ ...tenants.a, financialYear: "2026-27", vSeries: "HO", vNo: 1 }), { code: 11000 });
    // Cancelled numbers are not given out again.
    const top = await added({ vSeries: "CAN" }); await call("DELETE", `/transaction/payment/${top.id}`, { reason: "x" });
    assert.equal(await no({ vSeries: "CAN" }), 2);
  });

  await t.test("historical payment: listed unchanged, needs a real account to edit, can be cancelled", async () => {
    const id = String(historic.insertedId); const listed = (await call("GET", "/transaction/payment")).data.find((row) => row._id === id);
    assert.deepEqual([listed.vNo, listed.bankCash, listed.amount, listed.financialYear], [7, "Bank", 50, undefined]);
    assert.match((await call("PUT", `/transaction/payment/${id}`, payment({ vDate: "2026-04-10", bankCash: "Bank", amount: 50 }))).message, /not found in Account Master/);
    assert.equal((await linesOf(id)).length, 1);
    const cancelled = await call("DELETE", `/transaction/payment/${id}`, { reason: "check" }); assert.equal(cancelled.status, 200, cancelled.message);
    assert.deepEqual(await linesOf(id), ["Alpha Traders Dr 50, Bank Cr 50", "Alpha Traders Cr 50, Bank Dr 50"]);
    assert.deepEqual([await balance("Alpha Traders"), await balance("Bank")], [0, 0]);
  });

  await t.test("Desktop Import: recognises duplicates by year, posts as before and undoes only its own payments", async () => {
    // Import checks parties against the account list it shares with customers.
    await db.collection("Mas_Account").insertOne({ ...tenants.a, accountCode: "SUP-1", accountName: "Alpha Traders", isActive: true });
    const row = await bill(700); const start = [await balance("SUP-1"), await balance("HDFC")];
    await payments.insertOne({ ...tenants.a, vDate: "2025-07-01", vNo: 501, partyCode: "SUP-1", partyName: "Alpha Traders", bankCash: "Cash", amount: 5, allocations: [], status: "POSTED", editHistory: [] });
    const rows = [
      { vNo: 501, vDate: "2026-08-01", allocations: [{ trn: "PUR", trnSeries: "PUR", voucherNo: String(row.vouNo), allocatedAmount: 100 }] }, // number used last year only
      { vNo: 501, vDate: "2025-07-01" }, // the historical payment itself
      { vNo: 502, vDate: "2026-08-02" },
    ];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows.map((fields) => ({ "ERP Payload JSON": JSON.stringify({ ...tenants.a, partyCode: "SUP-1", partyName: "Alpha Traders", bankCash: "HDFC", amount: 100, allocations: [], ...fields }) }))), "Data");
    const upload = async () => {
      const form = new FormData(); form.append("excel", new Blob([XLSX.write(book, { type: "buffer", bookType: "xlsx" })]), "DesktopPayment.xlsx");
      const answer = await (await fetch(`${base}/desktop-import/upload-excel`, { method: "POST", headers: auth.a, body: form })).json();
      assert.ok(answer.job?.id, answer.message); return `/desktop-import/jobs/${answer.job.id}`;
    };
    const counts = async (job) => { const { totals } = (await call("POST", `${job}/preflight`, { fileIds: [] })).json.preflight; return [totals.ready, totals.duplicates, totals.errors]; };
    const settled = async (job) => {
      for (let i = 0; i < 200; i += 1) {
        const state = (await call("GET", job)).json.job.import;
        if (state && !["queued", "running", "rolling_back"].includes(state.status)) return state;
        await sleep(100);
      }
      throw new Error("Import did not finish");
    };
    const job = await upload(); assert.deepEqual(await counts(job), [2, 1, 0]);
    assert.equal((await call("POST", `${job}/import`, { fileIds: [] })).status, 202);
    const state = await settled(job); assert.deepEqual([state.imported, state.failed], [2, 0], JSON.stringify(state.failures));
    const saved = await payments.find({ ...tenants.a, vNo: { $in: [501, 502] }, financialYear: "2026-27" }).sort({ vNo: 1 }).toArray();
    assert.deepEqual(await linesOf(saved[0]._id), ["SUP-1 Dr 100, HDFC Cr 100"]);
    assert.deepEqual([await allocated(row), await balance("SUP-1") - start[0], await balance("HDFC") - start[1]].map((n) => Number(n.toFixed(2))), [100, 200, -200]);
    assert.deepEqual(await counts(await upload()), [0, 3, 0]);
    assert.equal((await call("POST", `${job}/import/rollback`)).status, 202); assert.equal((await settled(job)).status, "rolled_back");
    assert.deepEqual([await allocated(row), await balance("SUP-1") - start[0], await balance("HDFC") - start[1]].map((n) => Number(n.toFixed(2))), [0, 0, 0]);
    assert.equal((await payments.findOne({ ...tenants.a, vNo: 501, vDate: "2025-07-01" })).status, "POSTED");
  });

  await t.test("every payment journal balances and matches its voucher", async () => {
    for (const row of await payments.find({ settlementAmount: { $exists: true } }).toArray()) {
      const lines = (await journals.find({ sourceType: "PAYMENT", sourceId: String(row._id) }).toArray()).flatMap((journal) => journal.lines);
      const net = (code) => Number(lines.filter((line) => line.accountCode === code).reduce((sum, line) => sum + line.debit - line.credit, 0).toFixed(2)) + 0;
      const live = row.status === "POSTED";
      assert.equal(net(row.partyCode), live ? row.settlementAmount : 0); assert.equal(net(row.bankCash), live ? -row.amount : 0);
      assert.equal(Number(lines.reduce((sum, line) => sum + line.debit - line.credit, 0).toFixed(2)) + 0, 0);
    }
  });
});
