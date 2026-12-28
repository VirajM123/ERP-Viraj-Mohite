// Typed and automatic voucher numbers, and the receipt's own series.
import test from "node:test";
import assert from "node:assert/strict";
import { startDisposableApi } from "./disposable-api.js";

const a = { distributorId: "D1", firmId: "F1" }, b = { distributorId: "D1", firmId: "F2" }, c = { distributorId: "D2", firmId: "F1" };

test("voucher numbering and receipt series", { timeout: 180000 }, async (t) => {
  const { db, call, ok, upload } = await startDisposableApi(t, {
    name: "voucher_numbering_test", users: { a, b, c },
    seed: async (database) => {
      await database.collection("Mas_OtherAccount").insertMany([a, b, c].flatMap((scope) => [["CASH1", "Cash", "CASH IN HAND"], ["BNK1", "HDFC BANK", "BANK ACCOUNTS"], ["SAL", "Salary", "EXPENSES INDIRECT"]].map(([accountCode, accountName, accountGroup]) => ({ ...scope, accountCode, accountName, accountGroup, isActive: true }))));
      await database.collection("Mas_Account").insertMany([a, b, c].map((scope) => ({ ...scope, accountCode: "CUS-1", accountName: "Customer One", accountGroup: "SUNDRY DEBTORS", isActive: true })));
      await database.collection("T_Sal_Header").insertMany([a, b, c].map((scope) => ({ ...scope, DistributorId: scope.distributorId, FirmId: scope.firmId, BillSeries: "COL", BillNo: 900, BillDate: "2026-11-01", PartyCode: "CUS-1", PartyName: "Customer One", NetAmount: 100000, BillAmount: 100000, receiptAllocated: 0, isActive: true, IsBillCancelled: false, items: [] })));
    },
  });
  const automatic = (value) => db.collection("Mas_GeneralSetup1").updateOne(a, { $set: { ...a, isActive: true, autoVoucherNo: value } }, { upsert: true });
  const day = "2026-12-10";
  // Each voucher type: route, number field, collection, body, and the next-number route.
  const types = {
    receipt: ["/transaction/receipt", "rno", "T_Receipt", { receiptDate: day, partyId: "CUS-1", partyName: "Customer One", bankCash: "Cash", receiptMode: "Cash", receiptAmount: 10, receiptSeries: "RC", receiptBills: [] }],
    payment: ["/transaction/payment", "vNo", "T_Payment", { vDate: day, partyCode: "SAL", partyName: "Salary", bankCash: "CASH1", amount: 10, allocations: [] }],
    contra: ["/transaction/contra", "tranVNo", "T_Contra", { transactionDate: day, transactionType: "CASH DEPOSIT", amount: 10, creditAccountCode: "CASH1", debitAccountCode: "BNK1" }],
    collection: ["/transaction/collection-voucher", "colVNo", "T_CollectionVoucher", { collectionDate: day, totalCollectionAmount: 10, totalCashCollection: 10, totalChequeCollection: 0, partyAccountCode: "CUS-1", bills: [{ billSeries: "COL", billNo: "900", partyCode: "CUS-1", collectionAmt: 10 }] }],
    journal: ["/p0/journal-voucher", "vNo", "T_JournalVoucher", { vDate: day, narration: "n", lines: [{ accountCode: "SAL", debit: 10, credit: 0 }, { accountCode: "CUS-1", debit: 0, credit: 10 }] }],
  };
  const collectionNames = (await db.listCollections().toArray()).map((row) => row.name);
  for (const [name, [route, field, wanted, body]] of Object.entries(types)) {
    const collection = db.collection(collectionNames.find((entry) => entry.toLowerCase() === wanted.toLowerCase()) || wanted);
    const send = (value, extra = {}, options) => call("POST", route, { ...body, ...extra, [field]: value }, options);
    const number = async (...args) => { const saved = await send(...args); assert.equal(saved.status, 201, `${name}: ${saved.message}`); return Number(saved.data[field]); };

    await t.test(`${name}: automatic numbers are the server's; typed numbers are kept or refused`, async () => {
      await automatic(true);
      assert.equal(await number(77), 1); assert.equal(await number(""), 2);
      await automatic(false);
      assert.equal(await number("4"), 4); assert.equal(await number("500"), 500);
      const saved = () => Promise.all([collection.countDocuments({}), db.collection("Acc_Journal").countDocuments({})]);
      const before = await saved();
      for (const [value, status] of [["", 400], [undefined, 400], ["0", 400], ["-3", 400], ["2.5", 400], ["abc", 400], ["1e3", 400], ["4", 409], ["1", 409], [500, 409]]) {
        const refused = await send(value);
        assert.equal(refused.status, status, `${name} ${value}: ${refused.message}`); assert.match(refused.message, /number/i);
      }
      assert.deepEqual(await saved(), before);
      // Two people type the same number at the same time.
      const race = await Promise.all(Array.from({ length: 5 }, () => send("30")));
      assert.deepEqual(race.map((row) => row.status).sort(), [201, 409, 409, 409, 409]);
      // Back to automatic: continues after 2, steps over 4, and is not pulled up to 500.
      await automatic(true);
      assert.equal(await number(""), 3); assert.equal(await number(""), 5);
      const many = await Promise.all(Array.from({ length: 10 }, () => number("")));
      assert.deepEqual(many.sort((x, y) => x - y), Array.from({ length: 10 }, (_, i) => i + 6));
      // Another firm and another distributor count separately.
      assert.deepEqual([await number("", {}, { user: "b" }), await number("", {}, { user: "c" })], [1, 1]);
      // A cancelled number stays used.
      const cancelled = await send(""); assert.equal(Number(cancelled.data[field]), 16);
      const removed = await call("DELETE", `${route}/${cancelled.id}`, { reason: "check" }); assert.equal(removed.status, 200, `${name}: ${removed.message}`);
      await automatic(false); assert.equal((await send("16")).status, 409);
      // Editing keeps the number.
      const edited = await send("40"); const put = await call("PUT", `${route}/${edited.id}`, { ...body, narration: "changed", [field]: 40 });
      assert.equal(put.status, 200, `${name}: ${put.message}`); assert.equal(Number((await collection.findOne({ _id: (await collection.find({ [field]: { $in: [40, "40"] }, firmId: "F1", distributorId: "D1" }).toArray())[0]._id }))[field]), 40);
      await automatic(true); assert.equal(await number(""), 17);
    });
  }

  const receipts = db.collection("T_Receipt");
  const bill = (BillSeries, BillNo) => ({ ...a, DistributorId: "D1", FirmId: "F1", BillSeries, BillNo, BillDate: "2026-11-01", PartyCode: "CUS-1", PartyName: "Customer One", NetAmount: 1000, BillAmount: 1000, receiptAllocated: 0, isActive: true, IsBillCancelled: false, items: [] });
  await db.collection("T_Sal_Header").deleteMany({ BillSeries: "COL" });
  await db.collection("T_Sal_Header").insertMany([bill("SAL", 101), bill("SAL", 102), bill("UE", 105), bill("RX", 1)]);
  const settle = (rows) => rows.map(([trnSeries, trnNo, nowAdjust]) => ({ trnSeries, trnNo: String(trnNo), trnDate: "2026-11-01", amount: 1000, balanceAmt: 1000, nowAdjust, discAmt: 0 }));
  const receipt = (fields) => ({ ...types.receipt[3], ...fields });

  await t.test("a receipt settling bills of several series keeps its own series and number", async () => {
    await automatic(true);
    await receipts.insertOne({ ...a, ...receipt({ receiptSeries: "RX", billSeries: "RX", rno: 24 }), financialYear: "2026-27", manualNumber: false, status: "POSTED", createdAt: new Date() });
    const body = receipt({ receiptSeries: "RX", billSeries: "SAL", billNo: "101", receiptAmount: 300, receiptBills: settle([["SAL", 101, 100], ["SAL", 102, 100], ["UE", 105, 100]]) });
    const { data, id } = await ok("POST", "/transaction/receipt", body);
    assert.deepEqual([data.receiptSeries, data.billSeries], ["RX", "RX"]);
    const saved = await receipts.findOne({ rno: data.rno, receiptSeries: "RX", receiptAmount: 300 });
    assert.deepEqual(saved.receiptBills.map((row) => `${row.trnSeries}-${row.trnNo}`), ["SAL-101", "SAL-102", "UE-105"]);
    const allocated = async () => Object.fromEntries((await db.collection("T_Sal_Header").find({ firmId: "F1" }).toArray()).map((row) => [`${row.BillSeries}-${row.BillNo}`, row.receiptAllocated]));
    // The sales bill RX-1 shares the receipt's series name and is not touched.
    assert.deepEqual(await allocated(), { "SAL-101": 100, "SAL-102": 100, "UE-105": 100, "RX-1": 0 });
    const rows = (await call("GET", "/p0/reports/account-ledger?accountCode=CUS-1&fromDate=2026-12-01&toDate=2026-12-31")).json.rows;
    assert.deepEqual(rows.filter((row) => row.credit === 300).map((row) => [row.billSeries, String(row.billNo)]), [["RX", String(data.rno)]]);
    // Editing the bills does not move the receipt to another series.
    const put = await call("PUT", `/transaction/receipt/${id}`, { ...body, rno: data.rno, billSeries: "UE", receiptAmount: 100, receiptBills: settle([["UE", 105, 100]]) });
    assert.equal(put.status, 200, put.message);
    assert.deepEqual([(await receipts.findOne({ _id: saved._id })).billSeries, await allocated()], ["RX", { "SAL-101": 0, "SAL-102": 0, "UE-105": 100, "RX-1": 0 }]);
    const gone = await call("DELETE", `/transaction/receipt/${id}`, { reason: "x" }); assert.equal(gone.status, 200, gone.message);
    assert.equal((await allocated())["UE-105"], 0);
  });

  await t.test("series count separately, restart each year, and offer the last one used", async () => {
    const no = async (fields) => (await ok("POST", "/transaction/receipt", receipt(fields))).data.rno;
    assert.deepEqual([await no({ receiptSeries: "HO" }), await no({ receiptSeries: "HO" }), await no({ receiptSeries: "BR" }), await no({ receiptSeries: "HO", receiptDate: "2027-04-02" }), await no({ receiptSeries: "SAL" })], [1, 2, 1, 1, 1]);
    const { json } = await call("GET", "/transaction/receipt/series");
    assert.equal(json.suggested, "SAL"); for (const series of ["HO", "BR", "SAL"]) assert.ok(json.data.includes(series));
    assert.equal((await call("GET", "/transaction/receipt/series", undefined, { user: "c" })).json.data.includes("HO"), false);
    assert.equal((await call("POST", "/transaction/receipt", receipt({ receiptSeries: "bad series!" }))).status, 400);
    await assert.rejects(receipts.insertOne({ ...a, billSeries: "HO", rno: 1, financialYear: "2026-27" }), { code: 11000 });
  });

  await t.test("an old receipt filed under the sales series stays as it is and its number is not reused there", async () => {
    const old = { ...a, ...receipt({ receiptSeries: "", billSeries: "OLD", rno: 1 }), receiptDate: "2026-06-01", status: "POSTED", createdAt: new Date("2026-06-01") };
    const { insertedId } = await receipts.insertOne({ ...old });
    assert.equal((await ok("POST", "/transaction/receipt", receipt({ receiptSeries: "OLD" }))).data.rno, 2);
    const { _id, ...same } = await receipts.findOne({ _id: insertedId }); assert.deepEqual(same, old); assert.ok(_id);
  });

  await t.test("a workbook receipt keeps its own number and series while numbering is automatic", async () => {
    const file = await upload("DesktopReceipt.xlsx", [{ ...a, ...receipt({ receiptSeries: "IMP", billSeries: "IMP", rno: 812, receiptBills: settle([["SAL", 102, 10]]) }) }]);
    const plan = await file.preflight(); assert.equal(plan.totals?.errors, 0, JSON.stringify(plan).slice(0, 1500)); const state = await file.run(); assert.deepEqual([state.imported, state.failed], [1, 0], JSON.stringify(state.failures));
    assert.equal((await receipts.findOne({ rno: 812 })).billSeries, "IMP");
  });
});
