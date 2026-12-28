// Bank Reconciliation marks posted bank entries with their statement date.
import test from "node:test";
import assert from "node:assert/strict";
import { periodControl, startDisposableApi } from "./disposable-api.js";

const a = { distributorId: "D1", firmId: "F1" }, b = { distributorId: "D1", firmId: "F2" };
const day = "2026-12-08";

test("bank reconciliation and unreconciliation", { timeout: 240000 }, async (t) => {
  const rights = (value) => ({ permissions: { transactions: { BANK_RECONCILIATION: value } } });
  const { db, call, ok } = await startDisposableApi(t, {
    name: "bank_reconciliation_test",
    users: { a, b, viewer: { ...a, ...rights({ view: true }) }, marker: { ...a, ...rights({ view: true, edit: true }) }, clerk: { ...a, permissions: { transactions: { RECEIPT: { view: true } } } } },
    seed: async (database) => {
      await database.collection("Mas_OtherAccount").insertMany([a, b].flatMap((scope) => [["CASH1", "Cash", "CASH IN HAND"], ["BNK1", "HDFC BANK", "BANK ACCOUNTS"], ["BNK2", "SBI BANK", "BANK ACCOUNTS"], ["SAL", "Salary", "EXPENSES INDIRECT"]].map(([accountCode, accountName, accountGroup]) => ({ ...scope, accountCode, accountName, accountGroup, isActive: true }))));
      await database.collection("Mas_Account").insertMany([a, b].map((scope) => ({ ...scope, accountCode: "CUS-1", accountName: "Customer One", accountGroup: "SUNDRY DEBTORS", isActive: true })));
      await database.collection("Acc_PeriodControl").insertOne(periodControl(a, ["2026-05"]));
      await database.collection("T_Sal_Header").insertOne({ ...a, DistributorId: "D1", FirmId: "F1", BillSeries: "S", BillNo: 1, BillDate: "2026-12-01", PartyCode: "CUS-1", PartyName: "Customer One", NetAmount: 5000, BillAmount: 5000, receiptAllocated: 0, isActive: true, IsBillCancelled: false, items: [] });
    },
  });
  const journals = db.collection("Acc_Journal"), marks = db.collection("T_BankLedgerReconciliation");
  const names = (await db.listCollections().toArray()).map((row) => row.name);
  const table = (name) => db.collection(names.find((entry) => entry.toLowerCase() === name.toLowerCase()) || name);
  const books = async () => {
    const total = {};
    for await (const row of journals.find({ firmId: "F1" })) for (const line of row.lines) total[line.accountCode] = Number(((total[line.accountCode] || 0) + Number(line.debit || 0) - Number(line.credit || 0)).toFixed(2));
    return [total, await journals.countDocuments(), (await db.collection("T_Sal_Header").findOne({ BillNo: 1 })).receiptAllocated, await table("T_Receipt").countDocuments(), await table("T_Payment").countDocuments()];
  };
  const list = async (query = "", options) => (await ok("GET", `/transaction/bank-reconciliation/entries?bank=BNK1&limit=all${query}`, undefined, options)).json;
  const post = (action, body, options) => call("POST", `/transaction/bank-reconciliation/${action}`, { bank: "BNK1", ...body }, options);
  const mark = (entries, fields, options) => post("reconcile", { entries, clearingDate: "2026-12-10", ...fields }, options);
  const clear = (entries, fields, options) => post("unreconcile", { entries, reason: "Wrong date", ...fields }, options);
  const refused = async (work, status, message) => { const before = [await books(), await marks.countDocuments({ status: "ACTIVE" })]; const answer = await work(); assert.equal(answer.status, status, answer.message); if (message) assert.match(answer.message, message); assert.deepEqual([await books(), await marks.countDocuments({ status: "ACTIVE" })], before); };
  const receipt = (fields) => ({ receiptDate: day, partyId: "CUS-1", partyName: "Customer One", bankCash: "HDFC BANK", receiptMode: "NEFT", receiptAmount: 1000, receiptSeries: "RC", receiptBills: [], ...fields });
  const saved = {}; const id = {};

  await t.test("lists every bank entry with the ledger's own debit and credit", async () => {
    saved.receipt = await ok("POST", "/transaction/receipt", receipt());
    saved.cheque = await ok("POST", "/transaction/receipt", receipt({ receiptMode: "Cheque", chequeNo: "445566", chequeDate: day, receiptAmount: 700, receiptBills: [{ trnSeries: "S", trnNo: "1", trnDate: "2026-12-01", amount: 5000, balanceAmt: 5000, nowAdjust: 700, discAmt: 0 }] }));
    saved.payment = await ok("POST", "/transaction/payment", { vDate: day, partyCode: "SAL", partyName: "Salary", bankCash: "BNK1", amount: 250, chequeNo: "990011", allocations: [] });
    saved.contra = await ok("POST", "/transaction/contra", { transactionDate: day, transactionType: "CASH DEPOSIT", amount: 100, creditAccountCode: "CASH1", debitAccountCode: "BNK1" });
    saved.journal = await ok("POST", "/p0/journal-voucher", { vDate: day, narration: "Charges", isGst: "Y", lines: [{ accountCode: "SAL", debit: 20 }, { accountCode: "BNK1", credit: 20 }] });
    assert.equal(saved.journal.data.isGst, "Y");
    await ok("POST", "/transaction/receipt", receipt({ bankCash: "SBI BANK", receiptAmount: 5 }));
    await ok("POST", "/transaction/receipt", receipt({ receiptMode: "Cash", bankCash: "Cash", receiptAmount: 6 }));
    assert.deepEqual((await ok("GET", "/transaction/bank-reconciliation/accounts")).data.map((row) => row.code), ["BNK1", "BNK2"]);
    const all = await list();
    for (const row of all.data) id[row.type === "RECEIPT" && row.chequeNo ? "cheque" : row.type.toLowerCase()] = row.id;
    assert.deepEqual(all.data.map((row) => [row.type, row.debit, row.credit, row.status]).sort(), [["CONTRA", 100, 0, "UNRECONCILED"], ["JOURNAL_VOUCHER", 0, 20, "UNRECONCILED"], ["PAYMENT", 0, 250, "UNRECONCILED"], ["RECEIPT", 1000, 0, "UNRECONCILED"], ["RECEIPT", 700, 0, "UNRECONCILED"]].sort());
    assert.deepEqual([all.balance.book, all.balance.statement, all.balance.uncleared], [1530, 0, 1530]);
    assert.equal((await list("&type=PAYMENT")).data.length, 1);
    assert.equal((await list("&search=445566")).data[0].id, id.cheque);
    assert.equal((await list("&from=2026-12-09")).data.length, 0);
    for (const query of ["bank=CASH1", "bank=NOPE"]) assert.equal((await call("GET", `/transaction/bank-reconciliation/entries?${query}`)).status, 404);
    assert.equal((await call("GET", "/transaction/bank-reconciliation/entries?bank[$ne]=x")).status >= 400, true);
    assert.equal((await call("GET", "/transaction/bank-reconciliation/entries?bank=BNK1", undefined, { user: "clerk" })).status, 403);
    assert.equal((await list("", { user: "b" })).data.length, 0);
  });

  await t.test("invalid marks are refused and nothing is written", async () => {
    await refused(() => mark([]), 400);
    await refused(() => mark(["abc"]), 400);
    await refused(() => mark([id.receipt], { clearingDate: "" }), 400, /clearing date/);
    await refused(() => mark([id.receipt], { clearingDate: "2026-02-31" }), 400);
    await refused(() => mark([id.receipt], { clearingDate: "2099-01-01" }), 400, /future/);
    await refused(() => mark([id.receipt], { clearingDate: "2026-05-10" }), 409, /closed/);
    await refused(() => mark([id.receipt], { clearingDate: "2026-03-10" }), 400, /earlier financial year/);
    await refused(() => mark([id.receipt], {}, { user: "viewer" }), 403);
    await refused(() => mark([id.receipt], {}, { user: "b" }), 409);
    await refused(() => mark([id.receipt], { bank: "BNK2" }), 409, /another bank/);
    await refused(() => mark([id.receipt, id.cheque]), 409, /not been presented/);
    await refused(() => clear([id.receipt]), 409, /not reconciled/);
  });

  await t.test("multiple entries, two users at once, totals and history; no balance moves", async () => {
    const before = await books(), chosen = [id.receipt, id.payment, id.contra];
    const race = await Promise.all([1, 2, 3].map(() => mark(chosen, { reference: "STMT-12" })));
    assert.deepEqual(race.map((row) => row.status).sort(), [200, 409, 409], race.map((row) => row.message).join());
    assert.equal(await marks.countDocuments({ status: "ACTIVE" }), 3);
    const now = await list();
    assert.deepEqual([now.summary.reconciled.count, now.summary.reconciled.debit, now.summary.reconciled.credit, now.summary.unreconciled.count], [3, 1100, 250, 2]);
    assert.deepEqual([now.balance.book, now.balance.statement, now.balance.uncleared], [1530, 850, 680]);
    await refused(() => mark([id.journal_voucher, id.receipt]), 409, /already reconciled/);
    await refused(() => clear([id.receipt], { reason: "" }), 400, /reason/);
    await refused(() => clear([id.receipt], {}, { user: "marker" }), 403);
    await refused(() => clear([id.receipt], {}, { user: "b" }), 409);
    const undo = await Promise.all([1, 2].map(() => clear([id.receipt, id.contra])));
    assert.deepEqual(undo.map((row) => row.status).sort(), [200, 409]);
    assert.equal((await mark([id.receipt], { clearingDate: "2026-12-11" }, { user: "marker" })).status, 200);
    const detail = (await ok("GET", `/transaction/bank-reconciliation/entries/${id.receipt}?bank=BNK1`)).json;
    assert.deepEqual(detail.history.map((row) => row.action), ["RECONCILED", "UNRECONCILED", "RECONCILED"]);
    assert.equal(detail.lines.length, 2);
    assert.deepEqual(await books(), before);
    assert.ok(await db.collection("Sys_AuditEvent").countDocuments({ entityType: "BANK_RECONCILIATION", action: "UNRECONCILE" }) >= 2);
  });

  await t.test("a presented cheque is cleared with its entry and returns to presented", async () => {
    const docket = await ok("POST", "/transaction/pdc-docket", { docSeries: "PDC", docDate: day, pdcDate: day, depositDate: day, houseBank: "HDFC BANK", fromDate: "2026-12-01", toDate: "2026-12-31", cheques: [{ receiptId: saved.cheque.id, amount: 700 }] });
    await refused(() => mark([id.cheque]), 409, /not been presented/);
    await ok("POST", `/transaction/pdc-docket/${docket.id}/present`, { presentedDate: "2026-12-09" });
    await refused(() => mark([id.cheque], { clearingDate: "2026-12-08" }), 400, /before the cheque/);
    const before = await books(), instruments = db.collection((await db.listCollections().toArray()).map((row) => row.name).find((name) => /chequeinstrument/i.test(name)));
    const status = async () => (await instruments.find(a).toArray()).find((row) => String(row.sourceReceiptId) === saved.cheque.id)?.status;
    assert.equal((await mark([id.cheque])).status, 200); assert.equal(await status(), "CLEARED");
    const bounce = await call("POST", "/transaction/cheque-bounce", { receiptId: saved.cheque.id, trnSeries: "CB", chqBounceDate: "2026-12-12", chqBounceCharges: 0, narration: "x" });
    assert.equal(bounce.status, 409);
    assert.equal((await clear([id.cheque])).status, 200); assert.equal(await status(), "PRESENTED");
    assert.equal((await mark([id.cheque], { clearingDate: "2026-12-12" })).status, 200); assert.equal(await status(), "CLEARED");
    assert.deepEqual(await books(), before);
  });

  await t.test("a voucher changed after reconciliation is shown until its mark is removed", async () => {
    const edited = await call("PUT", `/transaction/payment/${saved.payment.id}`, { vDate: day, vNo: saved.payment.data.vNo, partyCode: "SAL", partyName: "Salary", bankCash: "BNK1", amount: 260, chequeNo: "990011", allocations: [] });
    assert.equal(edited.status, 200, edited.message);
    const now = await list();
    assert.deepEqual([now.summary.changed.count, now.summary.changed.credit], [1, 250]);
    assert.deepEqual(now.data.filter((row) => row.type === "PAYMENT").map((row) => [row.credit, row.status]).sort(), [[250, "CHANGED"], [260, "UNRECONCILED"]]);
    const old = now.data.find((row) => row.status === "CHANGED"), fresh = now.data.find((row) => row.type === "PAYMENT" && row.status === "UNRECONCILED");
    assert.equal((await clear([old.id])).status, 200); assert.equal((await mark([fresh.id])).status, 200);
    const last = await list();
    assert.equal(last.summary.changed.count, 0);
    const ledger = (await ok("GET", `/transaction/bank-reconciliation/entries?bank=HDFC%20BANK`).catch(() => null));
    assert.ok(ledger === null || ledger.status === 200);
    assert.equal(last.balance.book, 1520);
  });

  await t.test("a fault while saving leaves every entry unmarked", async () => {
    const contra = (await list()).data.find((row) => row.type === "CONTRA"), jv = (await list()).data.find((row) => row.type === "JOURNAL_VOUCHER");
    await db.command({ collMod: "Sys_AuditEvent", validator: { entityType: { $ne: "BANK_RECONCILIATION" } }, validationLevel: "strict" });
    await refused(() => mark([contra.id, jv.id]), 500, /could not be completed/);
    await db.command({ collMod: "Sys_AuditEvent", validator: {} });
    assert.equal((await mark([contra.id, jv.id])).status, 200);
  });
});
