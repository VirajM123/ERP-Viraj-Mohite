// Receipt numbers, series and references across financial years, next-number
// permissions, closed periods, and the index transition on a disposable copy.
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { periodControl, startDisposableApi } from "./disposable-api.js";
import { backfillVoucherYears, checkVouchers } from "../scripts/voucherReleaseCheck.js";

const a = { distributorId: "D1", firmId: "F1" }, b = { distributorId: "D1", firmId: "F2" };
const all = { view: true, add: true, edit: true, delete: true };

test("voucher references", { timeout: 180000 }, async (t) => {
  const { db, call, ok } = await startDisposableApi(t, {
    name: "voucher_references_test",
    users: { a, b, clerk: { ...a, permissions: { transactions: { RECEIPT: all } } } },
    seed: async (database) => {
      await database.collection("Mas_OtherAccount").insertMany([a, b].flatMap((scope) => [["CASH1", "Cash", "CASH IN HAND"], ["BNK1", "HDFC BANK", "BANK ACCOUNTS"], ["SAL", "Salary", "EXPENSES INDIRECT"]].map(([accountCode, accountName, accountGroup]) => ({ ...scope, accountCode, accountName, accountGroup, isActive: true }))));
      await database.collection("Mas_Account").insertMany([a, b].map((scope) => ({ ...scope, accountCode: "CUS-1", accountName: "Customer One", accountGroup: "SUNDRY DEBTORS", isActive: true })));
      await database.collection("Acc_PeriodControl").insertOne(periodControl(a, ["2026-05"]));
    },
  });
  const receipts = db.collection("T_Receipt"), payments = db.collection("T_Payment");
  const receipt = (fields) => ({ receiptDate: "2026-12-07", partyId: "CUS-1", partyName: "Customer One", bankCash: "Cash", receiptMode: "Cash", receiptAmount: 100, billSeries: "R", receiptBills: [], ...fields });
  const legacy = (fields) => ({ ...a, ...receipt(fields), status: "POSTED", createdAt: new Date("2026-04-01") });

  await t.test("the number shown is the number saved, with occupied numbers, series and years", async () => {
    await receipts.insertMany([["R", 1, "2026-06-01"], ["R", 2, "2026-06-02"], ["R", 5, "2026-06-03"], ["R", 1, "2025-06-01"], ["Q", 1, "2026-06-01"], ["", 1, "2026-06-01"]].map(([billSeries, rno, receiptDate]) => legacy({ billSeries, rno, receiptDate, ...(receiptDate < "2026" ? { financialYear: "2025-26" } : {}) })));
    const shown = async (series, date) => (await call("GET", `/receipt/next-no?receiptDate=${date}&series=${series}`)).json.nextReceiptNo;
    const got = [];
    for (const [series, date] of [["R", "2026-12-07"], ["R", "2026-12-07"], ["R", "2026-12-07"], ["R", "2025-12-07"], ["R", "2027-04-01"], ["Q", "2026-12-07"], ["", "2026-12-07"], ["NEW", "2026-12-07"]]) {
      const preview = await shown(series, date);
      const saved = (await ok("POST", "/transaction/receipt", receipt({ billSeries: series, receiptDate: date }))).data.rno;
      assert.equal(saved, preview, `${series} ${date}`); got.push(saved);
    }
    // A receipt without a series is numbered in REC, not with the old unnamed ones.
    assert.deepEqual(got, [3, 4, 6, 2, 1, 2, 1, 1]);
    const plain = (await call("GET", "/receipt/next-no")).json.nextReceiptNo;
    assert.equal(plain, 7); // Settle Load's own preview is unchanged.
  });

  await t.test("the ledger shows the receipt's own series, not the bill's", async () => {
    const saved = await ok("POST", "/transaction/receipt", receipt({ billSeries: "SALE", receiptSeries: "RC", receiptAmount: 77 }));
    const rows = (await call("GET", "/p0/reports/account-ledger?accountCode=CUS-1&fromDate=2026-12-01&toDate=2026-12-31")).json.rows;
    const row = rows.find((entry) => entry.credit === 77);
    assert.deepEqual([row.billType, row.billSeries, String(row.billNo)], ["REC", "RC", String(saved.data.rno)]);
  });

  await t.test("an opening reference to a number used in two years asks for the date instead of guessing", async () => {
    const look = (query) => call("GET", `/opening-transactions/lookup?${new URLSearchParams({ accountCode: "CUS-1", accountName: "Customer One", transactionType: "REC", transactionSeries: "R", transactionNo: "1", ...query })}`);
    const vague = await look({});
    assert.equal(vague.status, 409); assert.match(vague.message, /2025-06-01.*2026-06-01/);
    const dated = await look({ date: "2025-06-01" });
    assert.equal(dated.status, 200, dated.message); assert.match(JSON.stringify(dated.json), /2025-06-01/);
  });

  await t.test("next numbers need the voucher permission and stay in the user's firm", async () => {
    const routes = ["contra-next-no", "collection-voucher-next-no", "cheque-bounce-next-no/CB"];
    await ok("POST", "/transaction/contra", { transactionDate: "2026-12-08", transactionType: "CASH DEPOSIT", amount: 5, creditAccountCode: "CASH1", debitAccountCode: "BNK1" });
    for (const route of routes) {
      assert.equal((await call("GET", `/transaction/${route}`, undefined, { user: "clerk" })).status, 403, route);
      assert.equal((await call("GET", `/transaction/${route}`)).status, 200, route);
      assert.equal((await call("GET", `/transaction/${route}?distributorId=D1&firmId=F1`, undefined, { user: "b" })).status, 403, route);
    }
    assert.deepEqual([(await call("GET", "/transaction/contra-next-no")).json.nextNo, (await call("GET", "/transaction/contra-next-no", undefined, { user: "b" })).json.nextNo], [2, 1]);
  });

  await t.test("Contra and Collection respect closed periods and real dates", async () => {
    const contra = (transactionDate) => ({ transactionDate, transactionType: "CASH DEPOSIT", amount: 5, creditAccountCode: "CASH1", debitAccountCode: "BNK1" });
    const collection = (collectionDate) => ({ collectionDate, collectionType: "Bill wise", totalCollectionAmount: 50, totalCashCollection: 50, totalChequeCollection: 0, partyAccountCode: "CUS-1", bills: [{ billSeries: "S", billNo: "1", partyCode: "CUS-1", collectionAmt: 50 }] });
    const before = await db.collection("Acc_Journal").countDocuments({});
    for (const [route, body] of [["contra", contra], ["collection-voucher", collection]]) {
      for (const [date, status, message] of [["2026-05-10", 409, /period is closed/], ["2026-02-31", 400, /valid voucher date/]]) {
        const answer = await call("POST", `/transaction/${route}`, body(date));
        assert.equal(answer.status, status, answer.message); assert.match(answer.message, message);
      }
      const other = await call("POST", `/transaction/${route}`, body("2026-02-31"), { user: "b" });
      assert.equal(other.status, 400, "firm without financial periods");
    }
    assert.equal(await db.collection("Acc_Journal").countDocuments({}), before);
  });

  await t.test("index transition: older records are protected by the database only after the backfill", async () => {
    const receiptKey = { distributorId: 1, firmId: 1, financialYear: 1, billSeries: 1, rno: 1 }, paymentKey = { distributorId: 1, firmId: 1, financialYear: 1, vSeries: 1, vNo: 1 };
    await receipts.createIndex(receiptKey, { unique: true }); await payments.createIndex(paymentKey, { unique: true });
    const twin = async (collection, row) => {
      try { const { insertedId } = await collection.insertOne(row); await collection.deleteOne({ _id: insertedId }); return "accepted"; }
      catch (error) { assert.equal(error.code, 11000); return "refused"; }
    };
    const oldPayment = { ...a, vDate: "2026-04-10", vNo: 900, partyName: "Salary", bankCash: "Cash", amount: 5, status: "POSTED" };
    await payments.insertOne({ ...oldPayment });
    await receipts.insertOne(legacy({ billSeries: "NODATE", rno: 1, receiptDate: "" }));
    const newReceipt = legacy({ billSeries: "R", rno: 5, financialYear: "2026-27" }), newPayment = { ...oldPayment, financialYear: "2026-27", vSeries: "" };
    // Written straight to the database, as an old running copy would.
    assert.deepEqual([await twin(receipts, newReceipt), await twin(payments, newPayment)], ["accepted", "accepted"]);
    // The application itself never hands out or accepts that number.
    assert.equal((await receipts.countDocuments({ ...a, billSeries: "R", rno: 5 })), 1);

    const plain = (rows) => rows.map(({ financialYear, vSeries, ...row }) => row);
    const snapshot = async () => [plain(await receipts.find({}).sort({ _id: 1 }).toArray()), plain(await payments.find({}).sort({ _id: 1 }).toArray()), await db.collection("Acc_Journal").find({}).sort({ _id: 1 }).toArray()];
    const before = await snapshot();
    const [checked] = await checkVouchers(db);
    assert.deepEqual([checked.withoutYear, checked.withoutReadableDate, checked.duplicates], [6, 1, []]);
    const filled = await backfillVoucherYears(db);
    assert.equal(filled.length, 6); // Five dated receipts and one payment; the undated receipt is left alone.
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual([await twin(receipts, newReceipt), await twin(payments, newPayment)], ["refused", "refused"]);
    assert.deepEqual((await receipts.find({ ...a, billSeries: "R", rno: 1 }).sort({ financialYear: 1 }).toArray()).map((row) => row.financialYear), ["2025-26", "2026-27", "2027-28"]);
    assert.equal((await backfillVoucherYears(db)).length, 0);
    // A number already used twice in a year is reported, never changed.
    await receipts.dropIndex(Object.entries(receiptKey).flat().join("_"));
    await receipts.insertOne({ ...newReceipt, _id: new mongoose.Types.ObjectId() });
    const [found] = await checkVouchers(db);
    assert.deepEqual(found.duplicates.map(({ key, ids }) => [key.slice(2), ids.length]), [[["2026-27", "R", 5], 2]]);
    // Two old receipts that print the same reference under different bills are reported too.
    await receipts.insertMany([["S1", 900], ["S2", 900]].map(([billSeries, rno]) => legacy({ billSeries, receiptSeries: "RC9", rno, financialYear: "2026-27" })));
    const [shown] = await checkVouchers(db);
    assert.equal(shown.withoutSeries, await receipts.countDocuments({ billSeries: { $in: ["", null] }, receiptSeries: { $in: ["", null] } }));
    assert.deepEqual(shown.repeatedReferences.filter(({ key }) => key[3] === "RC9").map(({ key, ids }) => [key.slice(2), ids.length]), [[["2026-27", "RC9", 900], 2]]);
  });
});
