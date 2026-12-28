// One bank or cash account, one ledger: every voucher posts to the Account
// Master code, and older name-based journals are joined when they are read.
// Runs only on a disposable in-memory replica set.
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { periodControl, startDisposableApi } from "./disposable-api.js";
import { reviewLedgerKeys } from "../ledgerIdentity.js";

const a = { distributorId: "D1", firmId: "F1" }, b = { distributorId: "D1", firmId: "F2" }, c = { distributorId: "D2", firmId: "F9" };
const other = (scope, accountCode, accountName, accountGroup, isActive = true) => ({ _id: new mongoose.Types.ObjectId(), ...scope, accountCode, accountName, accountGroup, isActive });
const banks = [
  other(a, "HDFC01", "HDFC BANK", "BANK ACCOUNTS"), other(a, "ICICI01", "ICICI BANK", "BANK ACCOUNTS"),
  other(a, "AXIS-1", "AXIS BANK", "BANK ACCOUNTS"), other(a, "AXIS-2", "AXIS BANK", "BANK ACCOUNTS"),
  other(a, "KTK", "KOTAK BANK", "BANK ACCOUNTS"), other(a, "CASH01", "Main Cash", "CASH IN HAND"),
  other(b, "B-HDFC", "HDFC BANK", "BANK ACCOUNTS"), other(c, "HDFC-X", "HDFC BANK", "BANK ACCOUNTS"),
];

test("one ledger per cash and bank account", { timeout: 240000 }, async (t) => {
  const journal = (scope, sourceType, sourceId, documentDate, lines) => ({ ...scope, sourceType, sourceId, documentNo: "H", documentDate, postingVersion: 1, status: "POSTED", reversalOf: null, createdBy: "old", createdAt: new Date(documentDate), lines: lines.map(([accountCode, debit, credit]) => ({ accountCode, debit, credit, narration: "" })) });
  const { db, call, ok, log } = await startDisposableApi(t, {
    name: "ledger_identity_test", users: { a, b, c },
    seed: async (database) => {
      await database.collection("Acc_PeriodControl").insertOne(periodControl(a));
      await database.collection("Mas_OtherAccount").insertMany([...banks,
        other(a, "SAL", "Salary", "EXPENSES INDIRECT"), other(a, "BANK_CHARGES", "Bank Charges", "EXPENSES INDIRECT"), other(b, "SAL", "Salary", "EXPENSES INDIRECT")]);
      await database.collection("Mas_Account").insertMany([a, b, c].flatMap((scope) => [
        { ...scope, accountCode: "CUS-1", accountName: "Customer One", accountGroup: "SUNDRY DEBTORS", isActive: true }]).concat([
        { ...a, accountCode: "CUS-K", accountName: "Kotak Bank", accountGroup: "SUNDRY DEBTORS", isActive: true }]));
      const chart = (accountCode, accountType, normalSide, cashBankType = "NONE") => ({ ...a, accountCode, accountName: "", accountType, normalSide, cashBankType, taxControlType: "NONE", postingRole: null });
      await database.collection("Acc_ChartOfAccounts").insertMany([
        // Classified while receipts still posted the bank under its name.
        chart("HDFC BANK", "ASSET", "DEBIT", "BANK"), chart("Cash", "ASSET", "DEBIT", "CASH"),
        ...["ICICI01", "AXIS-1", "AXIS-2", "AXIS BANK", "KOTAK BANK", "KTK"].map((code) => chart(code, "ASSET", "DEBIT", "BANK")),
        chart("CUS-1", "ASSET", "DEBIT"), chart("CUS-K", "ASSET", "DEBIT"), chart("SAL", "EXPENSE", "DEBIT"), chart("BANK_CHARGES", "EXPENSE", "DEBIT"),
      ].map(({ postingRole, ...row }) => row));
      // Posted before this change: by name, by code, in another case, and ambiguous.
      await database.collection("Acc_Journal").insertMany([
        journal(a, "RECEIPT", "old-name", "2026-04-02", [["HDFC BANK", 1000, 0], ["CUS-1", 0, 1000]]),
        journal(a, "PAYMENT", "old-code", "2026-04-03", [["SAL", 300, 0], ["HDFC01", 0, 300]]),
        journal(a, "RECEIPT", "old-cash", "2026-04-04", [["Cash", 200, 0], ["CUS-1", 0, 200]]),
        journal(a, "COLLECTION_VOUCHER", "old-cash-2", "2026-04-04", [["CASH", 50, 0], ["CUS-1", 0, 50]]),
        journal(a, "RECEIPT", "old-axis", "2026-04-05", [["AXIS BANK", 70, 0], ["CUS-1", 0, 70]]),
        journal(a, "RECEIPT", "old-kotak", "2026-04-06", [["KOTAK BANK", 80, 0], ["CUS-1", 0, 80]]),
        journal(b, "RECEIPT", "other-firm", "2026-04-02", [["HDFC BANK", 9000, 0], ["CUS-1", 0, 9000]]),
        journal(c, "RECEIPT", "other-distributor", "2026-04-02", [["HDFC BANK", 7000, 0], ["CUS-1", 0, 7000]]),
      ]);
    },
  });
  const journals = db.collection("Acc_Journal");
  const historical = await journals.find({}).sort({ _id: 1 }).toArray();
  const range = "fromDate=2026-04-01&toDate=2027-03-31";
  const ledger = async (code, user = "a") => (await call("GET", `/p0/reports/account-ledger?accountCode=${encodeURIComponent(code)}&${range}`, undefined, { user })).json;
  const closing = async (code, user) => (await ledger(code, user)).summary.closing;
  const financial = async (name) => {
    const { json } = await call("GET", `/p0/reports/financial/${name}?${range}`);
    assert.equal(json.success, true, JSON.stringify(json)); return json.rows;
  };
  const inBook = async (book, code) => Number((await financial(book)).filter((row) => row.accountCode === code).reduce((sum, row) => sum + row.debit - row.credit, 0).toFixed(2));
  const inTrial = async (code) => Number(((await financial("trial-balance")).find((row) => row.accountCode === code)?.closing || 0).toFixed(2));
  // Account Ledger, Trial Balance and Bank/Cash Book must all give one figure.
  const agrees = async (code, amount, book = "bank-book") => {
    assert.deepEqual([await closing(code), await inTrial(code), await inBook(book, code)], [amount, amount, amount], code);
  };
  const lines = async (sourceType, id) => (await journals.find({ sourceType, sourceId: String(id) }).sort({ postingVersion: 1 }).toArray())
    .map((entry) => entry.lines.map((line) => `${line.accountCode} ${line.debit ? `Dr ${line.debit}` : `Cr ${line.credit}`}`).join(", "));
  const receipt = (fields) => ({ receiptDate: "2026-12-07", partyId: "CUS-1", partyName: "Customer One", bankCash: "HDFC BANK", receiptMode: "NEFT", receiptAmount: 50000, billSeries: "R", receiptBills: [], ...fields });
  const payment = (fields) => ({ vDate: "2026-12-07", partyCode: "SAL", partyName: "Salary", bankCash: "HDFC01", amount: 20000, ...fields });

  await t.test("history: a name with one account joins its code; ambiguous names stay separate", async () => {
    await agrees("HDFC01", 700);
    assert.deepEqual([await closing("HDFC BANK"), await closing("hdfc01")], [700, 700]);
    assert.equal((await ledger("HDFC BANK")).account.code, "HDFC01");
    await agrees("CASH01", 250, "cash-book");
    assert.equal(await closing("Cash"), 250);
    // Two accounts called AXIS BANK, and a customer called Kotak Bank: nothing is merged.
    assert.deepEqual([await closing("AXIS BANK"), await closing("AXIS-1"), await closing("AXIS-2")], [70, 0, 0]);
    assert.deepEqual([await closing("KOTAK BANK"), await closing("KTK"), await closing("CUS-K")], [80, 0, 0]);
    const review = await reviewLedgerKeys(a, journals);
    assert.deepEqual(review.map(({ recorded, result, accounts }) => [recorded, result, accounts.length]), [
      ["AXIS BANK", "AMBIGUOUS", 2], ["CASH", "JOINED", 1], ["Cash", "JOINED", 1], ["HDFC BANK", "JOINED", 1], ["KOTAK BANK", "AMBIGUOUS", 2]]);
  });

  let received, paid;
  await t.test("Receipt 50,000 and Payment 20,000 leave one bank ledger with Dr 30,000", async () => {
    received = await ok("POST", "/transaction/receipt", receipt());
    paid = await ok("POST", "/transaction/payment", payment());
    assert.deepEqual([await lines("RECEIPT", received.id), await lines("PAYMENT", paid.id)], [["HDFC01 Dr 50000, CUS-1 Cr 50000"], ["SAL Dr 20000, HDFC01 Cr 20000"]]);
    assert.equal((await db.collection("T_Receipt").findOne({ _id: new mongoose.Types.ObjectId(received.id) })).bankCash, "HDFC BANK");
    const view = await ledger("HDFC01");
    assert.deepEqual(view.rows.filter((row) => row.date === "2026-12-07").map((row) => [row.billType, row.billSeries, row.debit, row.credit]), [["REC", "R", 50000, 0], ["PAY", "", 0, 20000]]);
    await agrees("HDFC01", 700 + 30000);
    // Searching a report by the name or by the code shows the same whole ledger.
    for (const search of ["HDFC BANK", "HDFC01"]) {
      const { json } = await call("GET", `/p0/reports/financial/general-ledger?${range}&account=${encodeURIComponent(search)}`);
      assert.deepEqual([[...new Set(json.rows.map((row) => row.accountCode))], json.summary.debit - json.summary.credit], [["HDFC01"], 30700]);
    }
  });

  await t.test("a repeated click on Save gets the one saved receipt, not a pending-amount error", async () => {
    const before = [await inTrial("HDFC01"), await inTrial("CUS-1")];
    for (let round = 1; round <= 5; round += 1) {
      await db.collection("T_Sal_Header").insertOne({ ...a, BillSeries: "Z", BillNo: round, BillDate: "2026-12-01", PartyCode: "CUS-1", PartyName: "Customer One", NetAmount: 1000, BillAmount: 1000, receiptAllocated: 0, isActive: true, IsBillCancelled: false, items: [] });
      const body = receipt({ receiptAmount: 600, billSeries: "Z", receiptBills: [{ trnSeries: "Z", trnNo: String(round), trnDate: "2026-12-01", nowAdjust: 600, discAmt: 0 }] });
      const answers = await Promise.all([1, 2, 3, 4].map(() => call("POST", "/transaction/receipt", body, { key: `repeated-click-receipt-${round}` })));
      assert.deepEqual(answers.map((row) => row.status).sort(), [200, 200, 200, 201], JSON.stringify(answers.map((row) => row.message)));
      assert.equal(new Set(answers.map((row) => row.id)).size, 1);
      // A different save is still refused once the bill is used up.
      assert.equal((await call("POST", "/transaction/receipt", body)).status, 409);
      await ok("DELETE", `/transaction/receipt/${answers[0].id}`);
    }
    assert.deepEqual([await inTrial("HDFC01"), await inTrial("CUS-1")], before);
  });

  await t.test("cash Receipt and Payment share one cash ledger", async () => {
    const cash = await ok("POST", "/transaction/receipt", receipt({ bankCash: "Cash", receiptMode: "Cash", receiptAmount: 900 }));
    assert.deepEqual(await lines("RECEIPT", cash.id), ["CASH01 Dr 900, CUS-1 Cr 900"]);
    await ok("POST", "/transaction/payment", payment({ bankCash: "CASH01", amount: 400 }));
    await agrees("CASH01", 750, "cash-book");
  });

  await t.test("edit and cancel of Receipt and Payment keep the ledger exact", async () => {
    await ok("PUT", `/transaction/receipt/${received.id}`, receipt({ rno: received.data.rno, receiptAmount: 45000 }));
    await agrees("HDFC01", 25700);
    await ok("PUT", `/transaction/receipt/${received.id}`, receipt({ rno: received.data.rno, bankCash: "ICICI BANK" }));
    await agrees("HDFC01", -19300); await agrees("ICICI01", 50000);
    await ok("PUT", `/transaction/receipt/${received.id}`, receipt({ rno: received.data.rno }));
    await agrees("HDFC01", 30700); await agrees("ICICI01", 0);
    const extra = await ok("POST", "/transaction/payment", payment({ amount: 1000 }));
    await agrees("HDFC01", 29700);
    await ok("DELETE", `/transaction/payment/${extra.id}`); await agrees("HDFC01", 30700);
    const cancelled = await ok("POST", "/transaction/receipt", receipt({ receiptAmount: 10 }));
    await ok("DELETE", `/transaction/receipt/${cancelled.id}`); await agrees("HDFC01", 30700);
  });

  await t.test("Contra between two real banks and cash: save, edit, cancel", async () => {
    const contra = (fields) => ({ transactionDate: "2026-12-08", transactionType: "BANK TRANSFER", amount: 5000, narration: "", creditAccountCode: "HDFC01", debitAccountCode: "ICICI01", ...fields });
    const saved = await ok("POST", "/transaction/contra", contra());
    assert.deepEqual([saved.data.creditAccountName, saved.data.debitAccountName], ["HDFC BANK", "ICICI BANK"]);
    assert.deepEqual(await lines("CONTRA", saved.id), ["ICICI01 Dr 5000, HDFC01 Cr 5000"]);
    await agrees("HDFC01", 25700); await agrees("ICICI01", 5000);
    // An edit that sends no accounts keeps the saved ones and the voucher number.
    const edited = await ok("PUT", `/transaction/contra/${saved.id}`, { transactionDate: "2026-12-08", transactionType: "BANK TRANSFER", amount: 6000 });
    assert.equal(edited.data.tranVNo, saved.data.tranVNo);
    await agrees("HDFC01", 24700); await agrees("ICICI01", 6000);
    await ok("DELETE", `/transaction/contra/${saved.id}`);
    await agrees("HDFC01", 30700); await agrees("ICICI01", 0);
    const deposit = await ok("POST", "/transaction/contra", contra({ transactionType: "CASH DEPOSIT", amount: 100, creditAccountCode: "Cash", debitAccountCode: "HDFC BANK" }));
    assert.deepEqual(await lines("CONTRA", deposit.id), ["HDFC01 Dr 100, CASH01 Cr 100"]);
    await agrees("HDFC01", 30800); await agrees("CASH01", 650, "cash-book");
    for (const [fields, message] of [[{ debitAccountCode: "HDFC BANK" }, /two different/], [{ debitAccountCode: "" }, /are required/]]) {
      const refused = await call("POST", "/transaction/contra", contra(fields));
      assert.equal(refused.status, 400); assert.match(refused.message, message);
    }
    const injected = await ok("POST", "/transaction/contra", contra({ amount: 1, status: "REVERSED" }));
    assert.equal(injected.data.status, "ACTIVE");
    await ok("DELETE", `/transaction/contra/${injected.id}`);
    assert.deepEqual(await db.collection("Sys_AuditEvent").distinct("action", { entityType: "CONTRA" }).then((rows) => rows.sort()), ["CREATE", "EDIT_REPOST", "REVERSE"]);
  });

  await t.test("Collection Voucher lists collected bills and leaves every ledger to their receipts", async () => {
    await db.collection("T_Sal_Header").insertOne({ ...a, DistributorId: a.distributorId, FirmId: a.firmId, BillSeries: "S", BillNo: 10, BillDate: "2026-12-01", PartyCode: "CUS-1", PartyName: "Customer One", NetAmount: 900, BillAmount: 900, receiptAllocated: 0, isActive: true, IsBillCancelled: false, items: [] });
    const body = { collectionDate: "2026-12-09", collectionType: "Bill wise", bills: [{ billSeries: "S", billNo: "10", partyCode: "CUS-1", collectionAmt: 800 }] };
    const unchanged = async () => { await agrees("HDFC01", 30800); await agrees("CASH01", 650, "cash-book"); };
    const saved = await ok("POST", "/transaction/collection-voucher", body);
    assert.deepEqual(await lines("COLLECTION_VOUCHER", saved.id), []); await unchanged();
    const edited = await ok("PUT", `/transaction/collection-voucher/${saved.id}`, { ...body, bills: [{ ...body.bills[0], collectionAmt: 900 }] });
    assert.equal(edited.data.totalCollectionAmount, 900); await unchanged();
    await ok("DELETE", `/transaction/collection-voucher/${saved.id}`); await unchanged();
  });

  await t.test("Journal Voucher on the same bank, by code or by name", async () => {
    const jv = (accountCode) => ({ vDate: "2026-12-10", lines: [{ accountCode, debit: 25 }, { accountCode: "CUS-1", credit: 25 }] });
    const byCode = await ok("POST", "/p0/journal-voucher", jv("HDFC01")), byName = await ok("POST", "/p0/journal-voucher", jv("HDFC BANK"));
    await agrees("HDFC01", 30850);
    for (const { id } of [byCode, byName]) { assert.deepEqual(await lines("JOURNAL_VOUCHER", id), ["HDFC01 Dr 25, CUS-1 Cr 25"]); await ok("DELETE", `/p0/journal-voucher/${id}`); }
    await agrees("HDFC01", 30800);
  });

  await t.test("Settle Load posts to the same bank without changing amounts or outstanding", async () => {
    const ids = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const invoices = [["SL", 1, 700], ["SL", 2, 500]];
    await db.collection("T_Sal_Header").insertMany(invoices.map(([BillSeries, BillNo, amount], index) => ({ _id: ids[index], ...a, BillSeries, BillNo, BillDate: "2026-12-01", PartyCode: "CUS-1", PartyName: "Customer One", NetAmount: amount, BillAmount: amount, receiptAllocated: 0, isActive: true, IsBillCancelled: false, IsLoaded: true, LoadSeries: "L", LoadNo: 7, items: [] })));
    await db.collection("T_Load_Header").insertOne({ DistributorId: "D1", FirmId: "F1", LoadSeries: "L", LoadNo: 7, LoadDate: "2026-12-01", IsCancelled: false, Bills: invoices.map(([Series, BillNo, Amount], index) => ({ SalesBillId: String(ids[index]), Series, BillSeries: Series, BillNo, PartyCode: "CUS-1", PartyName: "Customer One", Amount })) });
    const item = (billNo, amount, receiptAmount, bankCash) => ({ billSeries: "SL", billNo, billDate: "2026-12-01", partyCode: "CUS-1", partyName: "Customer One", originalBillAmount: amount, billAmount: amount, receiptAmount, pendingAmount: amount - receiptAmount, receiptSeries: "RC", receiptDate: "2026-12-17", receiptMode: bankCash === "Cash" ? "Cash" : "NEFT", bankCash, transactionNo: "", adjust: "N", pending: "N", cancel: "N" });
    await ok("POST", "/settle-load/save", { ...a, loadSeries: "L", loadNo: 7, loadDate: "2026-12-01", settlementDate: "2026-12-17", items: [item(1, 700, 400, "HDFC BANK"), item(2, 500, 500, "Cash")] }, { key: "11111111-1111-4111-8111-111111111111" });
    const posted = await db.collection("T_Receipt").find({ ...a, receiptSource: "SETTLE_LOAD" }).sort({ billNo: 1 }).toArray();
    assert.deepEqual(await Promise.all(posted.map((row) => lines("RECEIPT", row._id))), [["HDFC01 Dr 400, CUS-1 Cr 400"], ["CASH01 Dr 500, CUS-1 Cr 500"]]);
    assert.deepEqual((await db.collection("T_Sal_Header").find({ ...a, BillSeries: "SL" }).sort({ BillNo: 1 }).toArray()).map((row) => row.receiptAllocated), [400, 500]);
    await agrees("HDFC01", 31200); await agrees("CASH01", 1150, "cash-book");
    // Settle Load took the next numbers firm-wide; the ordinary counter still moves on.
    const next = await ok("POST", "/transaction/receipt", receipt({ receiptAmount: 5 })); await ok("DELETE", `/transaction/receipt/${next.id}`);
  });

  await t.test("cheque receipt, PDC docket, deposit and bounce stay on the bank it was posted to", async () => {
    const cheque = await ok("POST", "/transaction/receipt", receipt({ receiptMode: "Cheque", chequeNo: "C-1", chequeDate: "2026-12-10", receiptAmount: 600 }));
    await agrees("HDFC01", 31800);
    const [bank] = banks;
    const docket = await ok("POST", "/transaction/pdc-docket", { docSeries: "PDC", houseBank: "HDFC BANK", houseBankName: "HDFC BANK", houseBankId: String(bank._id), clearingType: "SAME BANK", fromDate: "2026-12-01", toDate: "2026-12-31", depositDate: "2026-12-11", cheques: [{ receiptId: cheque.id, amount: 600 }] });
    await ok("POST", `/transaction/pdc-docket/${docket.id}/present`, { presentedDate: "2026-12-11" });
    await agrees("HDFC01", 31800);
    // Another account taking the same name later must not split or redirect the bounce.
    const { insertedId } = await db.collection("Mas_OtherAccount").insertOne(other(a, "HDFC02", "HDFC BANK", "BANK ACCOUNTS"));
    const instrument = await db.collection("T_ChequeInstrument").findOne({ ...a, sourceReceiptId: new mongoose.Types.ObjectId(cheque.id) });
    await ok("POST", `/transaction/cheques/${instrument._id}/bounce`, { returnDate: "2026-12-12", returnReason: "Funds insufficient", bankCharges: "50" });
    const [posted] = await lines("CHEQUE_BOUNCE", instrument._id);
    assert.match(posted, /^CUS-1 Dr 600, HDFC01 Cr 600, .* Dr 50, HDFC01 Cr 50$/);
    await db.collection("Mas_OtherAccount").deleteOne({ _id: insertedId });
    await agrees("HDFC01", 31150);
  });

  await t.test("a shared name is refused for new receipts, and other firms stay separate", async () => {
    const before = await journals.countDocuments({});
    const refused = await call("POST", "/transaction/receipt", receipt({ bankCash: "AXIS BANK" }));
    assert.equal(refused.status, 409); assert.match(refused.message, /More than one cash or bank account/);
    assert.equal(await journals.countDocuments({}), before);
    const firmB = await ok("POST", "/transaction/receipt", receipt({ receiptAmount: 11 }), { user: "b" });
    const distributorC = await ok("POST", "/transaction/receipt", receipt({ receiptAmount: 12 }), { user: "c" });
    assert.deepEqual([await lines("RECEIPT", firmB.id), await lines("RECEIPT", distributorC.id)], [["B-HDFC Dr 11, CUS-1 Cr 11"], ["HDFC-X Dr 12, CUS-1 Cr 12"]]);
    assert.deepEqual([await closing("HDFC BANK", "b"), await closing("HDFC BANK", "c"), await closing("HDFC01", "b")], [9011, 7012, 0]);
    const cashB = await ok("POST", "/transaction/receipt", receipt({ bankCash: "Cash", receiptMode: "Cash", receiptAmount: 13 }), { user: "b" });
    assert.deepEqual(await lines("RECEIPT", cashB.id), ["Cash Dr 13, CUS-1 Cr 13"]);
    await agrees("HDFC01", 31150);
  });

  await t.test("historical journals are unchanged", async () => {
    assert.deepEqual(await journals.find({ _id: { $in: historical.map((row) => row._id) } }).sort({ _id: 1 }).toArray(), historical, log());
  });
});
