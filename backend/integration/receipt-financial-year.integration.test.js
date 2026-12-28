// Receipt numbers restart every financial year. Runs only on a disposable
// in-memory replica set; it never reads backend/.env.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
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
const oldIndexKey = { distributorId: 1, firmId: 1, billSeries: 1, rno: 1 };

test("receipt numbering by financial year", { timeout: 300000 }, async (t) => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, ip: "127.0.0.1", storageEngine: "wiredTiger" } });
  const uri = replica.getUri("receipt_financial_year_test");
  let api; let proxy; let log = "";
  t.after(async () => {
    api?.kill(); proxy?.close();
    await mongoose.disconnect();
    await replica.stop();
  });
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1/);
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const receipts = db.collection("T_Receipt");
  const sales = db.collection("T_Sal_Header");
  const password = "SyntheticNumbering9!";
  const passwordHash = await hashPassword(password);
  const months = [];
  for (let year = 2025, month = 4; !(year === 2028 && month === 4); month === 12 ? (year += 1, month = 1) : month += 1) {
    const id = `${year}-${String(month).padStart(2, "0")}`;
    const start = month >= 4 ? year : year - 1;
    months.push({ id, startDate: `${id}-01`, endDate: `${id}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`, financialYear: `${start}-${String(start + 1).slice(-2)}`, status: "OPEN" });
  }
  for (const [key, scope] of Object.entries(tenants)) {
    await db.collection("Mas_Register").insertOne({ ...scope, userName: `num-${key}`, password: passwordHash, firmCode: key, firmName: `Synthetic ${key}`, role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0 });
    await db.collection("Mas_OtherAccount").insertMany([
      { ...scope, accountCode: "CASH", accountName: "Cash", accountGroup: "CASH IN HAND", isActive: true },
      { ...scope, accountCode: "BANK", accountName: "Synthetic Bank", accountGroup: "BANK ACCOUNTS", isActive: true },
      { ...scope, accountCode: "BANK_CHARGES", accountName: "Bank Charges", accountGroup: "EXPENSES INDIRECT", isActive: true },
    ]);
    await db.collection("Mas_Account").insertMany(["CUS-1", "CUS-2", "CUS-3", "CUS-4"].map((accountCode) => ({ ...scope, accountCode, accountName: `Customer ${accountCode}`, isActive: true })));
    await db.collection("Acc_PeriodControl").insertOne({ ...scope, policyVersion: 1, configurationState: "CONFIGURED", timezone: "Asia/Kolkata", coverageStart: "2025-04-01", coverageEnd: "2028-03-31", revision: 1, periods: months, requests: [] });
  }
  const invoice = async (BillSeries, BillNo, PartyCode, NetAmount, extra = {}) => String((await sales.insertOne({
    ...tenants.a, BillSeries, BillNo, BillDate: "2026-05-01", PartyCode, PartyName: `Customer ${PartyCode}`,
    NetAmount, BillAmount: NetAmount, receiptAllocated: 0, isActive: true, IsBillCancelled: false, ...extra,
  })).insertedId);
  const allocated = async (BillSeries, BillNo) => (await sales.findOne({ BillSeries, BillNo })).receiptAllocated;

  // Receipts saved before this change: no financialYear, and the old index.
  const legacy = (fields) => ({ ...tenants.a, partyId: "CUS-3", partyName: "Customer CUS-3", bankCash: "Cash", receiptMode: "Cash", receiptAmount: 10, receiptBills: [], status: "POSTED", createdAt: new Date("2026-03-01"), ...fields });
  await receipts.insertMany([
    legacy({ billSeries: "H", rno: 1, receiptDate: "2025-06-01" }),
    legacy({ billSeries: "H", rno: 2, receiptDate: "2026-03-31" }),
    legacy({ billSeries: "H", rno: 3, receiptDate: "2026-06-01" }),
    legacy({ billSeries: "H", rno: 4, receiptDate: "2026-06-02", status: "REVERSED" }),
    legacy({ billSeries: "H", rno: 5, receiptDate: "2026-07-01T10:00:00.000Z" }),
    legacy({ billSeries: "H", rno: 6 }),
    legacy({ billSeries: "K", rno: 1, receiptDate: "2026-06-01" }),
    { ...legacy({ billSeries: "H", rno: 1, receiptDate: "2026-06-01" }), ...tenants.b },
    { ...legacy({ billSeries: "H", rno: 1, receiptDate: "2026-06-01" }), ...tenants.c },
    ...[5, 6, 7].map((rno) => legacy({ billSeries: "IM", rno, receiptDate: "2026-02-10", ...(rno === 7 ? { status: "REVERSED" } : {}) })),
  ]);
  const legacyIds = (await receipts.find({}).project({ _id: 1 }).toArray()).map((row) => row._id);
  const legacySnapshot = async () => JSON.stringify(await receipts.find({ _id: { $in: legacyIds } }).sort({ _id: 1 }).toArray());
  const legacyBefore = await legacySnapshot();
  await receipts.createIndex(oldIndexKey, { unique: true });

  const port = await freePort(); const proxyPort = await freePort();
  const base = `http://127.0.0.1:${port}/api`;
  // Import requests pass through here so one answer can be lost on purpose.
  let fault = () => "";
  proxy = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk)).on("end", async () => {
      const body = Buffer.concat(chunks);
      const action = req.url.endsWith("/receipt") ? await fault(JSON.parse(body.toString() || "{}")) : "";
      if (action === "never-sent") return req.socket.destroy();
      const answer = await fetch(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers: { authorization: req.headers.authorization || "", "content-type": "application/json", ...Object.fromEntries(["idempotency-key", "x-desktop-import-grant"].filter((name) => req.headers[name]).map((name) => [name, req.headers[name]])) }, body: body.length ? body : undefined });
      const text = await answer.text();
      if (action === "answer-lost") return req.socket.destroy();
      if (action === "answer-500") { res.writeHead(500, { "content-type": "application/json" }); return res.end("{}"); }
      res.writeHead(answer.status, { "content-type": "application/json" }); return res.end(text);
    });
  });
  await new Promise((resolve) => proxy.listen(proxyPort, "127.0.0.1", resolve));
  // Started outside backend/ so that backend/.env can never be loaded.
  api = spawn(process.execPath, [path.join(backend, "server.js")], {
    cwd: tmpdir(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, MONGODB_URI: uri, DISPOSABLE_MONGODB_URI: uri, PORT: String(port), DESKTOP_IMPORT_INTERNAL_API_URL: `http://127.0.0.1:${proxyPort}/api`, JWT_SECRET: "synthetic-numbering-secret-at-least-32-x", CORS_ORIGINS: "http://127.0.0.1", BCRYPT_ONLY: "true", NODE_ENV: "test" },
  });
  for (const stream of [api.stdout, api.stderr]) stream.on("data", (chunk) => { log = (log + chunk).slice(-6000); });
  for (let i = 0; i < 300; i += 1) {
    if (await fetch(`http://127.0.0.1:${port}/health/ready`).then((r) => r.ok).catch(() => false)) break;
    await sleep(150);
  }
  const auth = {};
  for (const [key, scope] of Object.entries(tenants)) {
    const login = await (await fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userName: `num-${key}`, password, firmId: scope.firmId }) })).json();
    assert.ok(login.token, `login failed: ${log}`);
    auth[key] = { authorization: `Bearer ${login.token}` };
  }
  const call = async (method, path, body, { tenant = "a", key } = {}) => {
    const response = await fetch(base + path, { method, headers: { ...auth[tenant], "content-type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }, body: body && JSON.stringify(await withOpenedVersion(db, method, path, body)) });
    const json = await response.json().catch(() => ({}));
    return { status: response.status, rno: json.data?.rno, id: json.data?._id, message: json.message, json };
  };
  let sequence = 0;
  const receipt = (fields) => ({ receiptDate: "2026-12-07", partyId: "CUS-2", partyName: "Customer CUS-2", bankCash: "Cash", receiptAmount: 100, receiptBills: [], ...fields });
  const add = (fields, tenant) => call("POST", "/transaction/receipt", receipt(fields), { tenant, key: `numbering-check-key-${++sequence}` });
  const added = async (fields, tenant) => { const result = await add(fields, tenant); assert.equal(result.status, 201, `${result.message} ${log}`); return result; };
  // Dr minus Cr from the posted journals, checked against the ledger report.
  const balance = async (accountCode) => {
    const [row] = await db.collection("Acc_Journal").aggregate([{ $match: tenants.a }, { $unwind: "$lines" }, { $match: { "lines.accountCode": accountCode } }, { $group: { _id: null, net: { $sum: { $subtract: [{ $ifNull: ["$lines.debit", 0] }, { $ifNull: ["$lines.credit", 0] }] } } } }]).toArray();
    return Number((row?.net || 0).toFixed(2));
  };
  const ledger = async (accountCode) => (await call("GET", `/p0/reports/account-ledger?accountCode=${accountCode}&fromDate=2025-04-01&toDate=2028-03-31`)).json;
  const journalOf = async (id) => (await db.collection("Acc_Journal").find({ sourceType: "RECEIPT", sourceId: String(id) }).sort({ createdAt: 1 }).toArray())
    .map((journal) => journal.lines.map((line) => `${line.accountCode} ${line.debit ? `Dr ${line.debit}` : `Cr ${line.credit}`}`).sort().join(", "));

  await t.test("index transition: starting adds the new rule and leaves the old one", async () => {
    let keys = [];
    for (let i = 0; i < 40; i += 1) {
      keys = (await receipts.indexes()).filter((index) => index.unique && index.key.rno).map((index) => Object.keys(index.key).slice(2).join("+")).sort();
      if (keys.length === 2) break;
      await sleep(150);
    }
    assert.deepEqual(keys, ["billSeries+rno", "financialYear+billSeries+rno"]);
    await added({ billSeries: "T", receiptDate: "2027-03-31" });
    assert.notEqual((await add({ billSeries: "T", receiptDate: "2027-04-01" })).status, 201);
    await receipts.dropIndex("distributorId_1_firmId_1_billSeries_1_rno_1");
    assert.equal((await added({ billSeries: "T", receiptDate: "2027-04-01" })).rno, 1);
  });

  await t.test("31 March continues, 1 April restarts at 1, within each series, firm and distributor", async () => {
    assert.deepEqual([(await added({ billSeries: "Y" })).rno, (await added({ billSeries: "Y", receiptDate: "2027-03-31" })).rno, (await added({ billSeries: "Y", receiptDate: "2027-04-01" })).rno], [1, 2, 1]);
    assert.equal((await added({ billSeries: "Z", receiptDate: "2027-04-01" })).rno, 1);
    assert.equal((await added({ billSeries: "Y", receiptDate: "2027-04-01" }, "b")).rno, 1);
    assert.equal((await added({ billSeries: "Y", receiptDate: "2027-04-01" }, "c")).rno, 1);
    const saved = await receipts.find({ ...tenants.a, billSeries: "Y" }).sort({ receiptDate: 1 }).toArray();
    assert.deepEqual(saved.map((row) => `${row.financialYear}/${row.rno}`), ["2026-27/1", "2026-27/2", "2027-28/1"]);
    await assert.rejects(receipts.insertOne({ ...tenants.a, financialYear: "2027-28", billSeries: "Y", rno: 1 }), { code: 11000 });
  });

  await t.test("automatic numbers skip numbers held by historical receipts of the same year", async () => {
    // 2026-27 holds 3, reversed 4, 5 (timestamp) and undated 6; 1 and 2 belong to 2025-26.
    const numbers = [];
    for (let i = 0; i < 4; i += 1) numbers.push((await added({ billSeries: "H", receiptDate: "2026-08-01" })).rno);
    assert.deepEqual(numbers, [1, 2, 7, 8]);
    assert.equal((await added({ billSeries: "K", receiptDate: "2026-08-01" })).rno, 2);
    assert.equal((await added({ billSeries: "H", receiptDate: "2026-08-01" }, "b")).rno, 2);
    assert.equal((await added({ billSeries: "H", receiptDate: "2026-08-01" }, "c")).rno, 2);
  });

  await t.test("fifteen receipts saved at once get fifteen different numbers", async () => {
    const saved = await Promise.all(Array.from({ length: 15 }, () => add({ billSeries: "P", receiptDate: "2027-04-01" })));
    assert.deepEqual(saved.map((row) => row.status), Array(15).fill(201));
    assert.deepEqual(saved.map((row) => row.rno).sort((x, y) => x - y), Array.from({ length: 15 }, (_, i) => i + 1));
  });

  await t.test("edit and cancel keep the number, journals and outstanding right", async () => {
    await invoice("EB", 1, "CUS-4", 1000);
    const bill = (nowAdjust) => ({ partyId: "CUS-4", partyName: "Customer CUS-4", billSeries: "E", receiptAmount: nowAdjust, receiptBills: [{ trnSeries: "EB", trnNo: "1", trnDate: "2026-05-01", nowAdjust, discAmt: 0 }] });
    const first = await added(bill(300)); const second = await added({ billSeries: "E" });
    // The receipt records "Cash"; its journal uses that account's master code, CASH.
    assert.deepEqual(await journalOf(first.id), ["CASH Dr 300, CUS-4 Cr 300"]);
    assert.equal(await allocated("EB", 1), 300);
    const edited = await call("PUT", `/transaction/receipt/${first.id}`, receipt({ ...bill(450), rno: 1 }));
    assert.equal(edited.status, 200, edited.message);
    assert.equal(await allocated("EB", 1), 450); assert.equal(await balance("CUS-4"), -450);
    assert.equal((await call("PUT", `/transaction/receipt/${second.id}`, receipt({ billSeries: "E", rno: 1 }))).status, 409);
    const nextYear = await added({ billSeries: "E", receiptDate: "2027-04-02" });
    assert.equal(nextYear.rno, 1);
    assert.equal((await call("PUT", `/transaction/receipt/${nextYear.id}`, receipt({ billSeries: "E", rno: 1, receiptDate: "2027-03-30" }))).status, 409);
    assert.equal((await call("DELETE", `/transaction/receipt/${first.id}`, { reason: "synthetic" })).status, 200);
    assert.equal(await allocated("EB", 1), 0); assert.equal(await balance("CUS-4"), 0);
    assert.equal((await added({ billSeries: "E" })).rno, 3);
  });

  await t.test("Settle Load posts one receipt and one journal, and direct receipts step over its number", async () => {
    await invoice("SL", 1, "CUS-1", 700, { BillDate: "2026-12-01", IsLoaded: true, LoadSeries: "L", LoadNo: 7 });
    const id = await invoice("SL", 2, "CUS-1", 500, { BillDate: "2026-12-01", IsLoaded: true, LoadSeries: "L", LoadNo: 7 });
    const one = String((await sales.findOne({ BillSeries: "SL", BillNo: 1 }))._id);
    const line = (SalesBillId, BillNo, Amount) => ({ SalesBillId, Series: "SL", BillSeries: "SL", BillNo, PartyCode: "CUS-1", PartyName: "Customer CUS-1", Amount });
    await db.collection("T_Load_Header").insertOne({ DistributorId: "D1", FirmId: "F1", LoadSeries: "L", LoadNo: 7, LoadDate: "2026-12-01", IsCancelled: false, Bills: [line(one, 1, 700), line(id, 2, 500)] });
    const item = (billNo, amount, receiptAmount) => ({ billSeries: "SL", billNo, billDate: "2026-12-01", partyCode: "CUS-1", partyName: "Customer CUS-1", salesmanCode: "", salesmanName: "", originalBillAmount: amount, billAmount: amount, receiptAmount, pendingAmount: amount - receiptAmount, receiptSeries: receiptAmount ? "RC" : "", receiptNo: "", receiptDate: receiptAmount ? "2026-12-17" : "", receiptMode: receiptAmount ? "Cash" : "", bankCash: receiptAmount ? "Cash" : "", adjust: "N", pending: "N", cancel: "N", status: "Pending", billType: "Credit" });
    const payload = { ...tenants.a, firmName: "Synthetic a", loadSeries: "L", loadNo: 7, loadDate: "2026-12-01", settlementDate: "2026-12-17", narration: "", items: [item(1, 700, 400), item(2, 500, 0)] };
    const highest = (await receipts.find(tenants.a).sort({ rno: -1 }).limit(1).toArray())[0].rno;
    const operation = { key: "11111111-1111-4111-8111-111111111111" };
    const saved = await call("POST", "/settle-load/save", payload, operation);
    assert.ok([200, 201].includes(saved.status), `${saved.message} ${log}`);
    assert.ok([200, 201].includes((await call("POST", "/settle-load/save", payload, operation)).status));
    const posted = await receipts.find({ ...tenants.a, receiptSource: "SETTLE_LOAD" }).toArray();
    assert.equal(posted.length, 1);
    assert.deepEqual([posted[0].rno, posted[0].receiptSeries, posted[0].billSeries, posted[0].financialYear], [highest + 1, "RC", "SL", "2026-27"]);
    assert.deepEqual(await journalOf(posted[0]._id), ["CASH Dr 400, CUS-1 Cr 400"]);
    assert.deepEqual([await allocated("SL", 1), await allocated("SL", 2), await balance("CUS-1")], [400, 0, -400]);
    const outstanding = (await call("GET", "/p0/reports/party-outstanding?account=CUS-1")).json;
    assert.equal(outstanding.summary?.debit, 800, JSON.stringify(outstanding));
    await receipts.updateOne({ _id: posted[0]._id }, { $set: { rno: 1 } });
    assert.equal((await added({ billSeries: "SL" })).rno, 2);
    await receipts.updateOne({ _id: posted[0]._id }, { $set: { rno: highest + 1 } });
  });

  await t.test("cheque deposit and bounce on a receipt sharing its number with last year", async () => {
    await invoice("CB", 1, "CUS-3", 900, { BillDate: "2026-04-01" });
    await added({ billSeries: "CQ", receiptDate: "2026-03-30" });
    const cheque = await added({ billSeries: "CQ", receiptDate: "2026-04-03", partyId: "CUS-3", partyName: "Customer CUS-3", bankCash: "BANK", receiptMode: "Cheque", chequeNo: "C-1", chequeDate: "2026-04-03", receiptAmount: 600, receiptBills: [{ trnSeries: "CB", trnNo: "1", trnDate: "2026-04-01", nowAdjust: 600, discAmt: 0 }] });
    assert.equal(cheque.rno, 1);
    const customer = await balance("CUS-3"); const bankStart = await balance("BANK");
    const bank = await db.collection("Mas_OtherAccount").findOne({ ...tenants.a, accountCode: "BANK" });
    const docket = await call("POST", "/transaction/pdc-docket", { docSeries: "PDC", docVNo: 1, houseBank: "Synthetic Bank", houseBankName: "Synthetic Bank", houseBankId: String(bank._id), clearingType: "SAME BANK", fromDate: "2026-04-01", toDate: "2026-04-30", depositDate: "2026-04-04", cheques: [{ receiptId: cheque.id, amount: 600 }] });
    assert.ok([200, 201].includes(docket.status), docket.message);
    const presented = await call("POST", `/transaction/pdc-docket/${docket.id}/present`, { presentedDate: "2026-04-04" });
    assert.equal(presented.status, 200, presented.message);
    const instrument = await db.collection("T_ChequeInstrument").findOne({ ...tenants.a, sourceReceiptId: { $in: [cheque.id, new mongoose.Types.ObjectId(cheque.id)] } });
    const bounced = await call("POST", `/transaction/cheques/${instrument._id}/bounce`, { returnDate: "2026-04-05", returnReason: "Synthetic funds insufficient", bankCharges: "50" });
    assert.ok([200, 201].includes(bounced.status), bounced.message);
    assert.equal(await allocated("CB", 1), 0);
    assert.equal(await balance("CUS-3"), customer + 600);
    assert.equal(await balance("BANK"), bankStart - 650);
  });

  // --- Desktop Import through the same HTTP steps the screen uses ---
  const upload = async (rows) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows.map((row) => ({ "ERP Payload JSON": JSON.stringify({ ...tenants.a, partyId: "CUS-2", partyName: "Customer CUS-2", bankCash: "BANK", bankCashName: "Synthetic Bank", receiptMode: "NEFT", receiptAmount: 100, ...row, receiptBills: row.receiptBills || [{ trnSeries: "IB", trnNo: "1", trnDate: "2026-05-01", nowAdjust: 100, discAmt: 0, remark: "" }] }) }))), "Data");
    const form = new FormData();
    form.append("excel", new Blob([XLSX.write(book, { type: "buffer", bookType: "xlsx" })]), "DesktopReceipt.xlsx");
    const answer = await (await fetch(`${base}/desktop-import/upload-excel`, { method: "POST", headers: auth.a, body: form })).json();
    assert.ok(answer.job?.id, `${answer.message} ${log}`);
    const path = `/desktop-import/jobs/${answer.job.id}`;
    const settled = async () => {
      for (let i = 0; i < 200; i += 1) {
        const state = (await call("GET", path)).json.job.import;
        if (state && !["queued", "running", "rolling_back"].includes(state.status)) return state;
        await sleep(100);
      }
      throw new Error("Import did not finish");
    };
    return {
      preflight: async () => (await call("POST", `${path}/preflight`, { fileIds: [] })).json.preflight,
      run: async () => { const started = await call("POST", `${path}/import`, { fileIds: [] }); assert.equal(started.status, 202, started.message); return settled(); },
      retry: async () => { assert.equal((await call("POST", `${path}/import/retry`)).status, 202); return settled(); },
      undo: async () => { const started = await call("POST", `${path}/import/rollback`); assert.equal(started.status, 202, started.message); return settled(); },
    };
  };
  await invoice("IB", 1, "CUS-2", 5000);
  const imported = (rno, date) => receipts.findOne({ ...tenants.a, billSeries: "IM", rno, receiptDate: date });
  const counts = ({ totals }) => [totals.ready, totals.duplicates, totals.errors];

  await t.test("Desktop Import: creates, recognises duplicates by year, recovers and undoes only its own receipts", async () => {
    const bankStart = await balance("BANK"); const customerStart = await balance("CUS-2");
    const rows = [
      { billSeries: "IM", rno: 5, receiptDate: "2026-05-10" }, // number used last year only
      { billSeries: "IM", rno: 6, receiptDate: "2026-02-10" }, // the historical receipt itself
      { billSeries: "IM", rno: 7, receiptDate: "2026-02-10" }, // historical, reversed
      { billSeries: "IM", rno: 8, receiptDate: "2026-05-11" },
      { billSeries: "IM", rno: 9, receiptDate: "2026-05-12" },
    ];
    const job = await upload(rows);
    assert.deepEqual(counts(await job.preflight()), [3, 2, 0]);
    // 8: saved but the answer is lost. 9: saved but the answer says 500 once.
    const failedOnce = new Set();
    fault = ({ rno }) => {
      if (failedOnce.has(rno) || ![8, 9].includes(rno)) return "";
      failedOnce.add(rno); return rno === 8 ? "answer-lost" : "answer-500";
    };
    const state = await job.run(); fault = () => "";
    assert.deepEqual([state.status, state.imported, state.failed], ["completed", 3, 0], JSON.stringify(state.failures));
    assert.equal(await receipts.countDocuments({ ...tenants.a, billSeries: "IM" }), 6);
    assert.deepEqual(await journalOf((await imported(8, "2026-05-11"))._id), ["BANK Dr 100, CUS-2 Cr 100"]);
    assert.deepEqual([await allocated("IB", 1), await balance("BANK") - bankStart, await balance("CUS-2") - customerStart], [300, 300, -300]);

    const again = await upload(rows);
    assert.deepEqual(counts(await again.preflight()), [0, 5, 0]);
    assert.equal(await receipts.countDocuments({ ...tenants.a, billSeries: "IM" }), 6);
    assert.equal((await added({ billSeries: "IM", receiptDate: "2026-08-01", partyId: "CUS-4" })).rno, 1);

    const undone = await job.undo();
    assert.equal(undone.status, "rolled_back", JSON.stringify(undone.rollbackErrors));
    for (const [rno, date] of [[5, "2026-05-10"], [8, "2026-05-11"], [9, "2026-05-12"]]) assert.equal((await imported(rno, date)).status, "REVERSED");
    assert.deepEqual([await allocated("IB", 1), await balance("BANK") - bankStart, await balance("CUS-2") - customerStart], [0, 0, 0]);
    assert.equal(await legacySnapshot(), legacyBefore);
  });

  await t.test("Desktop Import: a failed row never adopts another receipt with the same number", async () => {
    const job = await upload([
      { billSeries: "IM", rno: 6, receiptDate: "2026-06-10", bankCash: "" }, // refused by the server
      { billSeries: "IM", rno: 20, receiptDate: "2026-06-11" },              // number taken after the check
      { billSeries: "IM", rno: 21, receiptDate: "2026-06-12" },
      { billSeries: "IM", rno: 22, receiptDate: "2026-06-13" },              // never reaches the server first time
    ]);
    assert.deepEqual(counts(await job.preflight()), [4, 0, 0]);
    // An older receipt without a financial year, which the index cannot compare.
    const other = (await receipts.insertOne(legacy({ billSeries: "IM", rno: 20, receiptDate: "2026-06-01" }))).insertedId;
    fault = ({ rno }) => (rno === 22 ? "never-sent" : "");
    const state = await job.run(); fault = () => "";
    assert.deepEqual([state.imported, state.failed], [1, 3], JSON.stringify(state.failures));
    assert.match(state.failures.find((row) => row.row === 3).message, /already exists in this financial year/);
    const retried = await job.retry();
    assert.deepEqual([retried.imported, retried.failed], [1, 2], JSON.stringify(retried.failures));
    assert.equal(await receipts.countDocuments({ ...tenants.a, billSeries: "IM", rno: 20 }), 1);
    const undone = await job.undo();
    assert.equal(undone.status, "rolled_back", JSON.stringify(undone.rollbackErrors));
    assert.equal((await receipts.findOne({ _id: other })).status, "POSTED");
    assert.equal((await imported(22, "2026-06-13")).status, "REVERSED");
    assert.equal(await legacySnapshot(), legacyBefore);
  });

  await t.test("list and account ledger show each year's receipt separately", async () => {
    const list = (await call("GET", `/transaction/receipt/list?distributorId=D1&firmId=F1&fromDate=2027-04-01&toDate=2028-03-31&limit=100`)).json;
    const rows = list.data || list.receipts || [];
    assert.equal(rows.filter((row) => row.billSeries === "Y" && row.rno === 1).length, 1);
    const years = (await ledger("CUS-2")).rows.filter((row) => row.billType === "REC" && row.billNo === "1" && ["2027-03-31", "2027-04-01"].includes(row.date));
    assert.ok(years.some((row) => row.date === "2027-04-01"));
    for (const code of ["CUS-1", "CUS-2", "CUS-3", "CUS-4", "BANK"]) {
      const report = await ledger(code);
      assert.equal(report.success, true, `${code}: ${report.message}`);
      assert.equal(report.summary.closing, await balance(code), code);
    }
  });

  await t.test("nothing duplicated, unbalanced or altered", async () => {
    const all = await receipts.find({}).toArray();
    const keys = all.filter((row) => row.financialYear).map((row) => [row.distributorId, row.firmId, row.financialYear, row.billSeries, row.rno].join("|"));
    assert.equal(new Set(keys).size, keys.length);
    const journals = await db.collection("Acc_Journal").find({}).toArray();
    assert.deepEqual(journals.filter((journal) => Math.abs(journal.lines.reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0)) > 0.001), []);
    assert.equal(await legacySnapshot(), legacyBefore);
    t.diagnostic(`${all.length} receipts, ${journals.length} journals`);
  });
});

test("starting the app against a database that is not local never creates the index", { timeout: 60000 }, async (t) => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, ip: "127.0.0.1", storageEngine: "wiredTiger" } });
  let api; let log = "";
  t.after(async () => { api?.kill(); await mongoose.disconnect(); await replica.stop(); });
  const uri = replica.getUri("receipt_index_guard_test");
  await mongoose.connect(uri);
  const receipts = mongoose.connection.db.collection("T_Receipt");
  await receipts.createIndex(oldIndexKey, { unique: true });
  const port = await freePort();
  // The same disposable server written as a two-host address, as production
  // clusters are; the app does not recognise that form as local.
  const env = { ...process.env, MONGODB_URI: uri.replace(/\/\/([^/]+)\//, "//$1,$1/"), PORT: String(port), JWT_SECRET: "synthetic-numbering-secret-at-least-32-x", CORS_ORIGINS: "http://127.0.0.1", NODE_ENV: "development" };
  delete env.DISPOSABLE_MONGODB_URI;
  api = spawn(process.execPath, [path.join(backend, "server.js")], { cwd: tmpdir(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env });
  for (const stream of [api.stdout, api.stderr]) stream.on("data", (chunk) => { log = (log + chunk).slice(-6000); });
  let ready = false;
  for (let i = 0; i < 200 && !ready; i += 1) {
    ready = await fetch(`http://127.0.0.1:${port}/health/ready`).then((r) => r.ok).catch(() => false);
    await sleep(150);
  }
  assert.ok(ready, log); assert.match(log, /Connecting to configured MongoDB/);
  await sleep(3000);
  const indexes = await receipts.indexes();
  // The list index proves automatic creation did run against this database.
  assert.ok(indexes.some((index) => index.key.receiptDate));
  assert.deepEqual(indexes.filter((index) => index.unique && index.key.rno).map((index) => index.name), ["distributorId_1_firmId_1_billSeries_1_rno_1"]);
});
