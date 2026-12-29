// An opening balance entered in Other Account is posted to the ledger, follows every edit,
// and is never posted twice. Accounts saved before this are left alone until their opening is changed.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { periodControl, startDisposableApi } from "./disposable-api.js";

const a = { distributorId: "D1", firmId: "F1" }; const b = { distributorId: "D1", firmId: "F2" }; const c = { distributorId: "D2", firmId: "F1" };

test("Other Account opening balances", { timeout: 170000 }, async (t) => {
  const old = new mongoose.Types.ObjectId();
  const api = await startDisposableApi(t, { name: "other_account_opening_test", users: { a, b, c }, seed: async (d) => {
    await d.collection("Mas_OtherAccount").insertMany([
      { ...a, _id: old, accountCode: "OLD", accountName: "Old Supplier", accountGroup: "SUNDRY CREDITORS", openingBal: 700, openingBalType: "Cr", openingDate: "2026-04-01", isActive: true },
      { ...a, accountCode: "HDFC", accountName: "HDFC Bank", accountGroup: "BANK ACCOUNTS", isActive: true }]);
    await d.collection("Mas_Account").insertOne({ ...a, accountCode: "CUST", accountName: "Customer", accountGroup: "SUNDRY DEBTORS", isActive: true });
    await d.collection("Acc_PeriodControl").insertOne(periodControl(a, ["2026-05"]));
  } });
  const { db } = api; const day = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const call = (method, route, body, options) => api.call(method, route, body, { key: crypto.randomUUID(), ...options });
  const ok = async (...args) => { const r = await call(...args); assert.ok([200, 201].includes(r.status), `${args[1]} ${r.status} ${r.message}`); return r; };
  const account = (accountCode, accountGroup, openingBal, openingBalType, fields) => ({ ...a, accountCode, accountName: `Account ${accountCode}`, accountGroup, openingBal: String(openingBal), openingBalType, openingDate: "2026-04-01", ...fields });
  const live = async (code, scope = a) => { const rows = await db.collection("Acc_Journal").find({ ...scope, status: "POSTED", "lines.accountCode": code, sourceType: "OPENING_BALANCE" }).toArray(); for (const { lines } of rows) assert.equal(lines.reduce((sum, line) => sum + line.debit - line.credit, 0), 0); return rows.map((row) => `${row.documentDate} ${row.lines.filter((line) => line.accountCode === code).reduce((sum, line) => sum + line.debit - line.credit, 0)}`); };
  const saved = (id) => db.collection("Mas_OtherAccount").findOne({ _id: new mongoose.Types.ObjectId(String(id)) });
  const report = async (slug, filters) => { const { json } = await ok("POST", `/reports/erp/${slug}/search`, { filters, pageSize: "all" }); return { ...json, rows: json.rows.map((values) => Object.fromEntries(json.keys.map((key, at) => [key, values[at]]))) }; };
  const pending = async (code) => (await ok("GET", `/transaction/payment/pending-bills?partyCode=${code}`)).json.data;

  const made = {};
  await t.test("new accounts of every kind are posted once, on the right side", async () => {
    for (const [code, group, amount, side, posted] of [["SUPC", "SUNDRY CREDITORS", 1000.5, "Cr", -1000.5], ["SUPD", "SUNDRY CREDITORS", 200, "Dr", 200], ["BANK", "BANK ACCOUNTS", 50000, "Dr", 50000], ["CASH", "CASH IN HAND", 3000.25, "Dr", 3000.25], ["ASSET", "FIXED ASSETS", 80000, "Dr", 80000], ["LIAB", "CURRENT LIABILITIES", 9000, "Cr", -9000]]) {
      made[code] = (await ok("POST", "/other-accounts", account(code, group, amount, side))).id; assert.deepEqual(await live(code), [`2026-04-01 ${posted}`], code);
      const row = await saved(made[code]); assert.deepEqual([row.openingBal, row.openingBalType], [amount, side]);
    }
    assert.equal((await call("POST", "/other-accounts", account("SUPC", "SUNDRY CREDITORS", 1000.5, "Cr"))).status, 409); assert.equal((await live("SUPC")).length, 1);
    await ok("POST", "/other-accounts", account("NONE", "EXPENSES", "0.00", "Dr")); assert.deepEqual(await live("NONE"), []);
  });
  await t.test("the opening is in Trial Balance, Balance Sheet and the ledger, and only a supplier's is a bill", async () => {
    const trial = await report("trial-balance", { asOnDate: day }); const text = JSON.stringify(trial.rows); for (const code of ["SUPC", "BANK", "ASSET", "LIAB"]) assert.ok(text.includes(code), `${code} in Trial Balance`);
    const net = 50000 + 3000.25 + 80000 + 200 - 1000.5 - 9000; const equity = (await db.collection("Acc_Journal").find({ ...a, status: "POSTED" }).toArray()).flatMap((row) => row.lines).filter((line) => line.accountCode === "OPENING_BALANCE_EQUITY").reduce((sum, line) => sum + line.credit - line.debit, 0); assert.equal(Math.round(equity * 100), Math.round(net * 100));
    assert.equal((await call("POST", "/reports/erp/balance-sheet/search", { filters: { asOnDate: day }, pageSize: "all" })).status, 200);
    const suppliers = JSON.stringify((await report("supplier-outstanding", { asOnDate: day })).rows); assert.ok(suppliers.includes("SUPC")); for (const code of ["BANK", "CASH", "ASSET", "LIAB"]) assert.ok(!suppliers.includes(`Account ${code}`), `${code} is not a supplier bill`);
    assert.deepEqual((await ok("GET", "/transaction/receipt/opening-bills")).json.data, []);
    const bills = (await ok("GET", "/transaction/payment/opening-bills")).json.data; assert.deepEqual(bills.map((row) => [row.partyCode, row.balance]), [["SUPC", 1000.5]]);
    const dashboard = (await ok("GET", "/p0/dashboard/summary")).json; assert.equal(Number(dashboard.data.outstanding || 0), 0);
  });
  await t.test("edits: other fields, amount, side, date and code", async () => {
    const put = (fields) => ok("PUT", `/other-accounts/${made.SUPC}`, account("SUPC", "SUNDRY CREDITORS", 1000.5, "Cr", fields));
    const count = () => db.collection("Acc_Journal").countDocuments({ ...a, sourceType: "OPENING_BALANCE" });
    const before = await count(); await put({ mobileNo: "9999999999", accountName: "Renamed" }); assert.equal(await count(), before); assert.equal((await saved(made.SUPC)).accountName, "Renamed");
    await put({ openingBal: "1500.75" }); assert.deepEqual(await live("SUPC"), ["2026-04-01 -1500.75"]);
    await put({ openingBal: "400", openingBalType: "Dr" }); assert.deepEqual(await live("SUPC"), ["2026-04-01 400"]);
    await put({ openingBal: "400", openingBalType: "Cr", openingDate: "2026-06-10" }); assert.deepEqual(await live("SUPC"), ["2026-06-10 -400"]);
    await put({ openingBal: "400", accountCode: "SUPN" }); assert.deepEqual([await live("SUPC"), await live("SUPN")], [[], ["2026-04-01 -400"]]); await put({}); assert.deepEqual([await live("SUPC"), await live("SUPN")], [["2026-04-01 -1000.5"], []]);
    // The edit form that does not send the date keeps the saved one.
    await put({ openingBal: "1100", openingDate: undefined }); assert.deepEqual(await live("SUPC"), ["2026-04-01 -1100"]);
  });
  await t.test("an opening set to zero is reversed, and can be entered again", async () => {
    const put = (amount) => ok("PUT", `/other-accounts/${made.LIAB}`, account("LIAB", "CURRENT LIABILITIES", amount, "Cr"));
    await put("0.00"); assert.deepEqual(await live("LIAB"), []); await put("25"); assert.deepEqual(await live("LIAB"), ["2026-04-01 -25"]);
  });
  await t.test("an opening paid in part cannot be changed until the payment is cancelled", async () => {
    const [bill] = await pending("SUPC"); assert.equal(bill.balance, 1100);
    const paid = await ok("POST", "/transaction/payment", { vDate: day, partyCode: "SUPC", partyName: "Account SUPC", bankCash: "HDFC", amount: 300, allocations: [{ openingTransactionId: bill.openingTransactionId, trn: bill.trn, trnSeries: bill.trnSeries, voucherNo: bill.voucherNo, billDate: bill.billDate, allocatedAmount: 300 }] });
    assert.equal((await pending("SUPC"))[0].balance, 800);
    for (const change of [{ openingBal: "900" }, { openingBal: "0" }, { openingBalType: "Dr" }, { openingDate: "2026-06-01" }]) { const r = await call("PUT", `/other-accounts/${made.SUPC}`, account("SUPC", "SUNDRY CREDITORS", 1100, "Cr", { ...change, accountName: "Must not be saved" })); assert.equal(r.status, 409, JSON.stringify(change)); }
    assert.deepEqual(await live("SUPC"), ["2026-04-01 -1100"]); assert.notEqual((await saved(made.SUPC)).accountName, "Must not be saved");
    await ok("PUT", `/other-accounts/${made.SUPC}`, account("SUPC", "SUNDRY CREDITORS", 1100, "Cr", { mobileNo: "8888888888" })); assert.equal((await pending("SUPC"))[0].balance, 800);
    await ok("DELETE", `/transaction/payment/${paid.id}`); await ok("PUT", `/other-accounts/${made.SUPC}`, account("SUPC", "SUNDRY CREDITORS", 900, "Cr")); assert.equal((await pending("SUPC"))[0].balance, 900);
  });
  await t.test("refused entries save nothing", async () => {
    const accounts = await db.collection("Mas_OtherAccount").countDocuments(); const journals = await db.collection("Acc_Journal").countDocuments();
    for (const [fields, status] of [[{ openingDate: "2026-05-10" }, 409], [{ openingDate: "" }, 400], [{ openingDate: "2026-02-31" }, 400], [{ openingDate: "2031-04-01" }, 409], [{ openingBal: "-5" }, 400], [{ openingBal: "10.555" }, 400], [{ openingBal: "abc" }, 400], [{ openingBalType: "X" }, 400]]) {
      const r = await call("POST", "/other-accounts", account("BAD", "SUNDRY CREDITORS", 10, "Cr", fields)); assert.equal(r.status, status, `${JSON.stringify(fields)} ${r.status} ${r.message}`); }
    assert.deepEqual([await db.collection("Mas_OtherAccount").countDocuments(), await db.collection("Acc_Journal").countDocuments()], [accounts, journals]);
  });
  await t.test("an account from before this change is posted only when its opening is changed", async () => {
    const body = account("OLD", "SUNDRY CREDITORS", 700, "Cr", { accountName: "Old Supplier" });
    await ok("PUT", `/other-accounts/${old}`, { ...body, mobileNo: "7777777777" }); assert.deepEqual(await live("OLD"), []); assert.equal((await saved(old)).openingBal, 700);
    await ok("PUT", `/other-accounts/${old}`, { ...body, openingBal: "750" }); assert.deepEqual(await live("OLD"), ["2026-04-01 -750"]);
  });
  await t.test("firms and distributors stay apart", async () => {
    for (const [user, scope] of [["b", b], ["c", c]]) { await ok("POST", "/other-accounts", { ...account("SUPC", "SUNDRY CREDITORS", 5, "Cr"), ...scope }, { user }); assert.deepEqual(await live("SUPC", scope), ["2026-04-01 -5"]);
      assert.equal((await call("PUT", `/other-accounts/${made.SUPC}`, { ...account("SUPC", "SUNDRY CREDITORS", 1, "Cr"), ...scope }, { user })).status, 404); }
    assert.deepEqual(await live("SUPC"), ["2026-04-01 -900"]);
  });
  await t.test("two saves at the same moment leave one posting", async () => {
    const answers = await Promise.all([1, 2, 3, 4].map((amount) => call("PUT", `/other-accounts/${made.ASSET}`, account("ASSET", "FIXED ASSETS", 100 * amount, "Dr"))));
    assert.ok(answers.some((r) => r.status === 200), JSON.stringify(answers.map((r) => r.message))); const rows = await live("ASSET"); assert.equal(rows.length, 1); assert.equal(rows[0], `2026-04-01 ${(await saved(made.ASSET)).openingBal}`);
  });
  await t.test("the customer screen's own openings still work", async () => {
    const id = (await db.collection("Mas_Account").findOne({ ...a, accountCode: "CUST" }))._id;
    const row = { transactionType: "OPB", transactionSeries: "", transactionNo: "1", date: "2026-04-01", originalAmount: 60, balanceAmount: 60, balanceType: "Dr", adjusted: "N", mode: "OPENING" };
    await ok("PUT", `/accounts/${id}`, { ...a, accountCode: "CUST", accountName: "Customer", openingDate: "2026-04-01", openingTransactions: [row] }); assert.deepEqual(await live("CUST"), ["2026-04-01 60"]);
    assert.deepEqual((await ok("GET", "/transaction/receipt/opening-bills")).json.data.map((r) => [r.partyCode, r.balance]), [["CUST", 60]]);
  });
});
