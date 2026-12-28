// Corrected Transaction Management behaviour: bill ownership, returned cheques,
// bounce reversal, reconciliation locks, stale edits, request keys and lists.
import test from "node:test";
import assert from "node:assert/strict";
import { periodControl, startDisposableApi } from "./disposable-api.js";

const a = { distributorId: "D1", firmId: "F1" }, b = { distributorId: "D1", firmId: "F2" };

test("transaction management corrections", { timeout: 180000 }, async (t) => {
  const { db, call, ok } = await startDisposableApi(t, {
    name: "transaction_remediation_test", users: { a, b },
    seed: async (database) => {
      await database.collection("Mas_OtherAccount").insertMany([a, b].flatMap((scope) => [["CASH1", "Main Cash", "CASH IN HAND"], ["BNK1", "HDFC BANK", "BANK ACCOUNTS"], ["BNK2", "ICICI BANK", "BANK ACCOUNTS"], ["RENT", "Office Rent", "EXPENSES INDIRECT"], ["BANK_CHARGES", "Bank Charges", "EXPENSES INDIRECT"]]
        .map(([accountCode, accountName, accountGroup]) => ({ ...scope, accountCode, accountName, accountGroup, isActive: true }))));
      // G1 and G2 are two customers with the same name.
      await database.collection("Mas_Account").insertMany([["C1", "Customer One"], ["C2", "Customer Two"], ["G1", "Ganesh Stores"], ["G2", "Ganesh Stores"]].map(([accountCode, accountName]) => ({ ...a, accountCode, accountName, accountGroup: "SUNDRY DEBTORS", isActive: true })));
      await database.collection("Acc_PeriodControl").insertMany([periodControl(a), periodControl(b)]);
      const bill = (BillNo, PartyCode, PartyName, extra = {}) => ({ ...a, DistributorId: "D1", FirmId: "F1", BillSeries: "S", BillNo, BillDate: "2026-11-05", PartyCode, PartyName, NetAmount: 1000, BillAmount: 1000, receiptAllocated: 0, isActive: true, IsBillCancelled: false, items: [], ...extra });
      await database.collection("T_Sal_Header").insertMany([bill(1, "C1", "Customer One"), bill(2, "C2", "Customer Two"), bill(3, "C1", "Customer One", { isActive: false, IsBillCancelled: true, BillStatus: "CANCELLED" }), bill(4, "G1", "Ganesh Stores"), bill(5, "G2", "Ganesh Stores"), bill(6, "C1", "Customer One"), bill(7, "C1", "Customer One")]);
    },
  });
  const R = "/transaction/receipt", B = "/transaction/cheque-bounce", D = "/transaction/pdc-docket", C = "/transaction/contra", P = "/transaction/payment", J = "/p0/journal-voucher", V = "/transaction/collection-voucher";
  const line = (no, amount, extra = {}) => ({ trnSeries: "S", trnNo: String(no), trnDate: "2026-11-05", amount: 1000, balanceAmt: 1000, nowAdjust: amount, discAmt: 0, ...extra });
  const receipt = (party, amount, bills, extra = {}) => ({ receiptDate: "2026-12-07", partyId: party, partyName: { C1: "Customer One", C2: "Customer Two" }[party] || "Ganesh Stores", bankCash: "HDFC BANK", receiptMode: "NEFT", transactionNo: "UTR1", receiptAmount: amount, receiptSeries: "RC", receiptBills: bills, ...extra });
  const paid = async (no) => (await db.collection("T_Sal_Header").findOne({ BillNo: no })).receiptAllocated;
  const journals = (filter = {}) => db.collection("Acc_Journal").find({ ...a, ...filter }).sort({ _id: 1 }).toArray();
  const ledger = async () => { const sum = {}; for (const row of await journals()) for (const entry of row.lines) sum[entry.accountCode] = Math.round(((sum[entry.accountCode] || 0) + (entry.debit || 0) - (entry.credit || 0)) * 100) / 100; return sum; };
  const refused = async (status, pattern, ...request) => {
    const before = [await ledger(), await paid(1), await paid(2), (await journals()).length];
    const answer = await call(...request);
    assert.equal(answer.status, status, `${request[0]} ${request[1]}: ${answer.status} ${answer.message}`); assert.match(answer.message, pattern);
    assert.deepEqual([await ledger(), await paid(1), await paid(2), (await journals()).length], before, "a refused request writes nothing");
    return answer;
  };

  await t.test("a receipt settles only active bills of its own customer, on save and on edit", async () => {
    await refused(409, /belongs to Customer Two/, "POST", R, receipt("C1", 100, [line(2, 100)]));
    await refused(409, /belongs to Ganesh Stores/, "POST", R, receipt("G1", 100, [line(5, 100)]));
    await refused(409, /is cancelled/, "POST", R, receipt("C1", 100, [line(3, 100)]));
    await refused(409, /is dated 2026-11-05/, "POST", R, receipt("C1", 100, [line(1, 100, { trnDate: "2026-11-06" })]));
    const own = await ok("POST", R, receipt("G1", 100, [line(4, 100)]));
    await refused(409, /belongs to/, "PUT", `${R}/${own.id}`, receipt("G1", 100, [line(5, 100)], { rno: own.data.rno }));
    await ok("DELETE", `${R}/${own.id}`, { reason: "check" });
    assert.equal(await paid(4), 0);
  });

  await t.test("an edit is reversed on the old date, posted on the new date and refused when stale", async () => {
    const saved = await ok("POST", R, receipt("C1", 300, [line(6, 300)]));
    const opened = (await db.collection("T_Receipt").findOne({ rno: saved.data.rno })).updatedAt.toISOString();
    await ok("PUT", `${R}/${saved.id}`, receipt("C1", 350, [line(6, 350)], { rno: saved.data.rno, receiptDate: "2026-12-20", expectedUpdatedAt: opened }));
    const rows = await journals({ sourceId: saved.id });
    assert.deepEqual(rows.map((row) => [row.documentDate, row.status, Boolean(row.reversalOf)]), [["2026-12-07", "REVERSED", false], ["2026-12-07", "POSTED", true], ["2026-12-20", "POSTED", false]]);
    assert.equal(await paid(6), 350);
    await refused(409, /changed by another user/, "PUT", `${R}/${saved.id}`, receipt("C1", 100, [line(6, 100)], { rno: saved.data.rno, expectedUpdatedAt: opened }));
    await refused(400, /without its version/, "PUT", `${R}/${saved.id}`, receipt("C1", 100, [line(6, 100)], { rno: saved.data.rno, expectedUpdatedAt: undefined }));
    await refused(400, /cannot be changed/, "PUT", `${R}/${saved.id}`, receipt("C1", 350, [line(6, 350)], { rno: 77 }));
  });

  let bounceId, chequeReceipt;
  await t.test("a returned cheque reopens the bill and a wrong bounce can be reversed once", async () => {
    const start = await ledger();
    chequeReceipt = await ok("POST", R, receipt("C1", 400, [line(1, 400)], { receiptMode: "Cheque", chequeNo: "700001", chequeDate: "2026-12-07" }));
    const other = await ok("POST", R, receipt("C2", 250, [line(2, 250)], { receiptMode: "Cheque", chequeNo: "700001", chequeDate: "2026-12-07" }));
    const docket = await ok("POST", D, { docSeries: "PDC", depositDate: "2026-12-08", houseBank: "HDFC BANK", fromDate: "2026-12-01", toDate: "2026-12-31", cheques: [chequeReceipt, other].map((row) => ({ receiptId: row.id })) });
    await ok("POST", `${D}/${docket.id}/present`, { presentedDate: "2026-12-08" });
    const found = (await ok("GET", `${B}/cheques?chequeNo=700001`)).data;
    assert.equal(found.length, 2, "the same number of two customers gives two rows");
    const presented = await ledger();
    const saved = await ok("POST", B, { receiptId: chequeReceipt.id, trnSeries: "CB", chqBounceDate: "2026-12-10", chqBounceCharges: 50, narration: "Funds insufficient" });
    bounceId = saved.data?._id || saved.id;
    const bounced = await ledger();
    assert.deepEqual([bounced.C1 - presented.C1, bounced.BNK1 - presented.BNK1, (bounced.BANK_CHARGES || 0) - (start.BANK_CHARGES || 0)], [400, -450, 50], "charges are the firm's expense");
    assert.equal(await paid(1), 0); assert.equal(await paid(2), 250);
    const bill = (await ok("GET", `${R}/sales-bills?partyCode=C1`)); const list = bill.data || bill.sales || bill.bills || [];
    assert.ok(list.some((row) => String(row.BillNo ?? row.billNo) === "1"), "the bill is offered again");
    await refused(400, /reason/, "POST", `${B}/${bounceId}/reverse`, { reason: "no" });
    assert.equal((await call("POST", `${B}/${bounceId}/reverse`, { reason: "Entered by mistake" }, { user: "b" })).status, 404);
    const race = await Promise.all([1, 2, 3].map(() => call("POST", `${B}/${bounceId}/reverse`, { reason: "Entered by mistake" })));
    assert.deepEqual(race.map((row) => row.status).sort(), [200, 409, 409], race.map((row) => row.message).join());
    assert.deepEqual(await ledger(), { ...presented, BANK_CHARGES: 0 });
    assert.equal(await paid(1), 400);
    const events = (await db.collection("T_ChequeLifecycleEvent").find({ eventType: "BOUNCE_REVERSED" }).toArray());
    assert.deepEqual(events.map((row) => [row.fromStatus, row.toStatus, row.reason]), [["BOUNCED", "PRESENTED", "Entered by mistake"]]);
  });

  await t.test("a bounce is not reversed while its bill is settled by a later receipt", async () => {
    const again = await ok("POST", B, { receiptId: chequeReceipt.id, trnSeries: "CB", chqBounceDate: "2026-12-11", chqBounceCharges: 0, narration: "Returned again" });
    const later = await ok("POST", R, receipt("C1", 1000, [line(1, 1000)], { bankCash: "Cash", receiptMode: "Cash", transactionNo: "" }));
    await refused(409, /S-1/, "POST", `${B}/${again.data?._id || again.id}/reverse`, { reason: "Entered by mistake" });
    await ok("DELETE", `${R}/${later.id}`, { reason: "check" });
    await ok("POST", `${B}/${again.data?._id || again.id}/reverse`, { reason: "Entered by mistake" });
    assert.equal(await paid(1), 400);
  });

  await t.test("a reconciled voucher is unreconciled before it is cancelled; the clearing date is not before the voucher", async () => {
    const payment = await ok("POST", P, { vDate: "2026-12-15", partyCode: "RENT", partyName: "Office Rent", bankCash: "BNK1", amount: 500, narration: "Rent", allocations: [] });
    const entry = (await ok("GET", "/transaction/bank-reconciliation/entries?bank=BNK1&from=2026-12-01&to=2026-12-31&search=Office&status=&page=1&limit=20")).data[0];
    const body = { bank: "BNK1", ids: [entry.id], entries: [entry.id] };
    await refused(400, /before|earlier/i, "POST", "/transaction/bank-reconciliation/reconcile", { ...body, clearingDate: "2026-12-14" });
    await ok("POST", "/transaction/bank-reconciliation/reconcile", { ...body, clearingDate: "2026-12-16" });
    await refused(409, /reconciled in Bank Reconciliation/, "DELETE", `${P}/${payment.id}`, { reason: "Entered twice" });
    await ok("POST", "/transaction/bank-reconciliation/unreconcile", { ...body, reason: "Wrong line" });
    await ok("DELETE", `${P}/${payment.id}`, { reason: "Entered twice" });
  });

  await t.test("money is posted once per request key and never without one", async () => {
    const entries = { vDate: "2026-12-09", narration: "n", lines: [{ accountCode: "RENT", debit: 60, credit: 0 }, { accountCode: "CASH1", debit: 0, credit: 60 }] };
    const contra = { transactionDate: "2026-12-09", transactionType: "CASH DEPOSIT", amount: 70, creditAccountCode: "CASH1", debitAccountCode: "BNK1" };
    const payment = { vDate: "2026-12-09", partyCode: "RENT", partyName: "Office Rent", bankCash: "BNK1", amount: 80, allocations: [] };
    const money = receipt("C1", 90, [line(7, 90)]);
    for (const [route, body, name] of [[J, entries, "JOURNAL_VOUCHER"], [C, contra, "CONTRA"], [P, payment, "PAYMENT"], [R, money, "RECEIPT"]]) {
      await refused(400, /Idempotency-Key/, "POST", route, body, { key: "" });
      const before = (await journals()).length, key = `one-entry-${name}-000001`;
      const first = await call("POST", route, body, { key }), second = await call("POST", route, body, { key });
      assert.ok([200, 201].includes(first.status) && [200, 201].includes(second.status), `${name}: ${first.message} / ${second.message}`);
      assert.equal((await journals()).length, before + 1, `${name} posted once`);
      assert.equal((await call("GET", `${route}/not-an-id`)).status === 500, false);
    }
    await refused(400, /from a cash account to a bank account/, "POST", C, { ...contra, creditAccountCode: "BNK1", debitAccountCode: "BNK2" });
  });

  await t.test("malformed references answer 400 and unknown ones 404", async () => {
    for (const route of [R, P, C, J]) {
      assert.equal((await call("DELETE", `${route}/abc`, { reason: "Entered twice" })).status, 400, route);
      assert.equal((await call("DELETE", `${route}/65a000000000000000000001`, { reason: "Entered twice" })).status, 404, route);
    }
  });

  await t.test("a receipt without a bill is shown as separate customer credit", async () => {
    const report = async () => { const { json } = await ok("GET", "/p0/reports/party-outstanding?account=C2"); return { ...json.summary, rows: (json.data || json.rows).filter((row) => row.accountCode === "C2") }; };
    const before = await report();
    await ok("POST", R, receipt("C2", 125, []));
    const after = await report();
    assert.equal((after.unallocatedCredit || 0) - (before.unallocatedCredit || 0), 125);
    assert.equal(after.debit, before.debit, "bills keep their balance");
    assert.equal(after.netReceivable, after.debit - after.unallocatedCredit);
    assert.equal(after.rows.filter((row) => row.unallocatedCredit).length, before.rows.filter((row) => row.unallocatedCredit).length + 1);
  });

  await t.test("a collection without receipts posts nothing and cannot be reconciled", async () => {
    const before = await ledger();
    const saved = await ok("POST", V, { collectionDate: "2026-12-10", collectionType: "Bill wise", bills: [{ billSeries: "S", billNo: "5", partyCode: "G2", collectionAmt: 100 }] });
    assert.deepEqual(await ledger(), before);
    const row = (await ok("GET", "/transaction/collection-reconciliation?limit=all")).json.data.find((entry) => entry.billNo === "5");
    assert.equal(row.voucherId, String(saved.id));
    const answer = await call("POST", "/transaction/collection-reconciliation/reconcile", { rows: [{ id: row.id, voucherId: row.voucherId }] });
    assert.equal(answer.status, 409); assert.match(answer.message, /receipt/i);
  });

  const rowsOf = (answer) => Object.values(answer.json || {}).find(Array.isArray) || [];
  await t.test("lists are paged and show only the user's firm", async () => {
    for (const route of [`${R}/list`, `${P}/list`, `${J}/list`]) {
      const own = await ok("GET", `${route}?page=1&limit=2&distributorId=D1&firmId=F1`), foreign = await call("GET", `${route}?page=1&limit=50&distributorId=D1&firmId=F1`, undefined, { user: "b" });
      assert.ok(rowsOf(own).length > 0 && rowsOf(own).length <= 2, route);
      assert.equal(rowsOf(foreign).length, 0, `${route}: another firm sees nothing`);
    }
    for (const route of [R, P, J, C, D, B, V]) {
      const answer = await call("GET", `${route}?distributorId=D1&firmId=F1`, undefined, { user: "b" });
      assert.equal(rowsOf(answer).length, 0, `${route}: another firm sees nothing`);
    }
  });

  await t.test("every journal stays balanced", async () => {
    for (const row of await journals()) assert.equal(Math.round(row.lines.reduce((sum, entry) => sum + (entry.debit || 0) - (entry.credit || 0), 0) * 100), 0, row.documentNo);
  });
});
