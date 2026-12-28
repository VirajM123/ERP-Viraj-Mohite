// Collection Voucher follows the Desktop ERP: each bill's own receipt posts the
// money, the voucher lists the bills. Collection Reconciliation checks the two.
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { earlierCollectionPostings } from "../scripts/voucherReleaseCheck.js";
import { periodControl, startDisposableApi } from "./disposable-api.js";

const a = { distributorId: "D1", firmId: "F1" }, b = { distributorId: "D1", firmId: "F2" };
const day = "2026-12-08";

test("collection voucher and collection reconciliation", { timeout: 240000 }, async (t) => {
  const { db, call, ok, upload } = await startDisposableApi(t, {
    name: "collection_voucher_test",
    users: { a, b, viewer: { ...a, permissions: { transactions: { COLLECTION_VOUCHER: { view: true }, COLLECTION_RECONCILIATION: { view: true } } } }, clerk: { ...a, permissions: { transactions: { RECEIPT: { view: true } } } } },
    seed: async (database) => {
      await database.collection("Mas_OtherAccount").insertMany([a, b].flatMap((scope) => [["CASH1", "Cash", "CASH IN HAND"], ["BNK1", "HDFC BANK", "BANK ACCOUNTS"], ["DISC", "Discount Allowed", "EXPENSES INDIRECT"]].map(([accountCode, accountName, accountGroup]) => ({ ...scope, accountCode, accountName, accountGroup, isActive: true }))));
      await database.collection("Mas_Account").insertMany([1, 2, 3].map((n) => ({ ...a, accountCode: `CUS-${n}`, accountName: `Customer ${n}`, accountGroup: "SUNDRY DEBTORS", isActive: true })));
      await database.collection("Acc_PeriodControl").insertOne(periodControl(a, ["2026-05"]));
      const bill = (scope, BillNo, party, NetAmount) => ({ ...scope, DistributorId: scope.distributorId, FirmId: scope.firmId, BillSeries: "S", BillNo, BillDate: "2026-12-01", PartyCode: party, PartyName: party.replace("CUS-", "Customer "), SalesmanName: BillNo % 2 ? "Ravi" : "Sunil", NetAmount, BillAmount: NetAmount, receiptAllocated: 0, isActive: true, IsBillCancelled: false, items: [] });
      await database.collection("T_Sal_Header").insertMany([...[[1, "CUS-1", 1000], [2, "CUS-1", 500], [3, "CUS-2", 800], [4, "CUS-3", 1200.5], [5, "CUS-2", 300], [6, "CUS-3", 100], [7, "CUS-3", 400], [8, "CUS-1", 250]].map(([no, party, net]) => bill(a, no, party, net)), bill(b, 50, "CUS-1", 900)]);
    },
  });
  const journals = db.collection("Acc_Journal");
  const names = (await db.listCollections().toArray()).map((row) => row.name);
  const table = (name) => db.collection(names.find((entry) => entry.toLowerCase() === name.toLowerCase()) || name);
  const balances = async () => {
    const total = {};
    for await (const row of journals.find(a)) for (const line of row.lines) total[line.accountCode] = Number(((total[line.accountCode] || 0) + Number(line.debit || 0) - Number(line.credit || 0)).toFixed(2));
    return total;
  };
  const allocated = async () => Object.fromEntries((await db.collection("T_Sal_Header").find(a).sort({ BillNo: 1 }).toArray()).map((row) => [row.BillNo, row.receiptAllocated || 0]));
  const state = async () => [await balances(), await allocated(), await table("T_Receipt").countDocuments(), await table("T_CollectionVoucher").countDocuments(), await journals.countDocuments()];
  const unchanged = async (work, status, message) => { const before = await state(); const answer = await work(); assert.equal(answer.status, status, answer.message); if (message) assert.match(answer.message, message); assert.deepEqual(await state(), before); return answer; };
  const receipt = (n, party, now, fields = {}, disc = 0) => ({
    receiptDate: day, partyId: party, partyName: party.replace("CUS-", "Customer "), bankCash: "Cash", receiptMode: "Cash", receiptAmount: now, receiptSeries: "RC", ...(disc ? { discountAmount: disc, discountAccountCode: "DISC", discountAccount: "DISC" } : {}),
    receiptBills: [{ trnSeries: "S", trnNo: String(n), trnDate: "2026-12-01", amount: 1000, balanceAmt: 1000, nowAdjust: now, discAmt: disc }], ...fields,
  });
  const row = (n, party, amount, saved, discount = 0) => ({ billSeries: "S", billNo: String(n), partyCode: party, collectionAmt: amount, discount, ...(saved ? { recSeries: "RC", recVNo: String(saved.data.rno), receiptId: saved.id } : {}) });
  const voucher = (bills, fields) => ({ collectionDate: day, collectionType: "Bill wise", narration: "Route 1", bills, ...fields });
  const list = async (query = "") => (await ok("GET", `/transaction/collection-reconciliation${query}`)).json;
  const paid = {}; let main;

  await t.test("three customers, cash, cheque and online: every customer is credited once, by the receipt", async () => {
    paid.cash = await ok("POST", "/transaction/receipt", receipt(1, "CUS-1", 600));
    paid.cheque = await ok("POST", "/transaction/receipt", receipt(3, "CUS-2", 800, { bankCash: "HDFC BANK", receiptMode: "Cheque", chequeNo: "123456", chequeDate: day }));
    paid.online = await ok("POST", "/transaction/receipt", receipt(4, "CUS-3", 1200.5, { bankCash: "HDFC BANK", receiptMode: "NEFT" }));
    const before = [await balances(), await allocated(), await journals.countDocuments()];
    assert.deepEqual([before[0]["CUS-1"], before[0]["CUS-2"], before[0]["CUS-3"]], [-600, -800, -1200.5]);
    main = await ok("POST", "/transaction/collection-voucher", voucher([row(1, "CUS-1", 600, paid.cash), row(3, "CUS-2", 800, paid.cheque), row(4, "CUS-3", 1200.5, paid.online), row(2, "CUS-1", 100)], { totalCollectionAmount: 9, totalCashCollection: 9 }));
    assert.deepEqual([main.data.totalCollectionAmount, main.data.totalCashCollection, main.data.totalChequeCollection, main.data.totalOnlineCollection, main.data.totalBills], [2700.5, 600, 800, 1200.5, 4]);
    assert.deepEqual([await balances(), await allocated(), await journals.countDocuments()], before);
    const read = await ok("GET", "/transaction/collection-voucher/list?distributorId=D1&firmId=F1");
    assert.equal(read.data.find((entry) => entry._id === main.id).bills.length, 4);
    assert.ok(!((await call("GET", "/transaction/collection-voucher/list?distributorId=D1&firmId=F2", undefined, { user: "b" })).data || []).length);
  });

  await t.test("wrong rows are refused and nothing is saved", async () => {
    const post = (bills, fields, options) => () => call("POST", "/transaction/collection-voucher", voucher(bills, fields), options);
    await unchanged(post([]), 400, /at least one bill/);
    await unchanged(post([row(5, "CUS-2", 10), row(5, "CUS-2", 10)]), 400, /twice/);
    await unchanged(post([row(5, "CUS-1", 10)]), 409, /belongs to Customer 2/);
    await unchanged(post([row(5, "CUS-2", 301)]), 409, /only 300.00 outstanding/);
    await unchanged(post([row(5, "CUS-2", 290, null, 20)]), 409, /outstanding/);
    await unchanged(post([row(2, "CUS-1", 401)]), 409, /waiting for a receipt/);
    for (const amount of [0, -5, "abc", 1.234]) await unchanged(post([row(5, "CUS-2", amount)]), 400, /greater than zero/);
    await unchanged(post([row(5, "CUS-2", 10, null, -1)]), 400, /discount/);
    await unchanged(post([row(50, "CUS-1", 10)]), 404, /not found in this firm/);
    await unchanged(post([row(1, "CUS-1", 600, paid.cash)]), 409, /already on Collection Voucher 1/);
    await unchanged(post([{ ...row(5, "CUS-2", 10), recVNo: "999", recSeries: "RC" }]), 409, /not a saved receipt/);
    await unchanged(post([row(5, "CUS-2", 10)], { collectionDate: "2026-05-10" }), 409, /closed/);
    await unchanged(post([row(5, "CUS-2", 10)], {}, { user: "viewer" }), 403);
    await unchanged(() => call("DELETE", `/transaction/collection-voucher/${main.id}`, undefined, { user: "b" }), 404);
  });

  await t.test("partial and discounted collections; a different amount from the receipt is refused", async () => {
    const saved = await ok("POST", "/transaction/receipt", receipt(5, "CUS-2", 90, {}, 10));
    const [{ discAmt, nowAdjust }] = saved.data.receiptBills; assert.deepEqual([nowAdjust, discAmt], [90, 10]);
    await unchanged(() => call("POST", "/transaction/collection-voucher", voucher([row(5, "CUS-2", 95, saved, 10)])), 409, /Enter the same amounts/);
    const done = await ok("POST", "/transaction/collection-voucher", voucher([row(5, "CUS-2", 90, saved, 10)]));
    assert.deepEqual([done.data.bills[0].oldCollection, done.data.bills[0].balance, done.data.bills[0].discount], [0, 300, 10]);
    await ok("POST", "/transaction/collection-voucher", voucher([row(5, "CUS-2", 200)]));
  });

  await t.test("two users cannot record the same money; a repeated click saves once", async () => {
    const race = await Promise.all([1, 2, 3].map(() => call("POST", "/transaction/collection-voucher", voucher([row(6, "CUS-3", 100)]))));
    assert.deepEqual(race.map((answer) => answer.status).sort(), [201, 409, 409], race.map((answer) => answer.message).join());
    const count = await table("T_CollectionVoucher").countDocuments();
    const clicks = await Promise.all([1, 2, 3].map(() => call("POST", "/transaction/collection-voucher", voucher([row(8, "CUS-1", 50)]), { key: "same-collection-click-0001" })));
    assert.ok(clicks.every((answer) => [200, 201].includes(answer.status)));
    assert.equal(await table("T_CollectionVoucher").countDocuments(), count + 1);
  });

  await t.test("a fault while saving leaves no voucher, number or mark behind", async () => {
    const counter = () => db.collection("Sys_DocumentCounter").find({ ...a, documentType: "COLLECTION_VOUCHER" }).toArray().then((rows) => rows.map((entry) => entry.value));
    const before = await counter();
    await db.command({ collMod: "Sys_AuditEvent", validator: { entityType: { $nin: ["COLLECTION_VOUCHER", "COLLECTION_RECONCILIATION"] } }, validationLevel: "strict" });
    const failed = await unchanged(() => call("POST", "/transaction/collection-voucher", voucher([row(7, "CUS-3", 5)])), 500);
    assert.match(failed.message, /could not be saved/); assert.doesNotMatch(failed.message, /validation|Sys_/i);
    const target = (await list("?status=PENDING&limit=all")).data[0];
    await unchanged(() => call("POST", "/transaction/collection-reconciliation/reconcile", { rows: [{ id: target.id, voucherId: target.voucherId }] }), 500, /could not be completed/);
    assert.equal(await db.collection("T_CollectionReconciliation").countDocuments({}), 0);
    await db.command({ collMod: "Sys_AuditEvent", validator: {} });
    assert.deepEqual(await counter(), before);
  });

  await t.test("a receipt is added on edit; editing never posts", async () => {
    paid.second = await ok("POST", "/transaction/receipt", receipt(2, "CUS-1", 100));
    const before = [await balances(), await allocated(), await journals.countDocuments()];
    const bills = [row(1, "CUS-1", 600, paid.cash), row(3, "CUS-2", 800, paid.cheque), row(4, "CUS-3", 1200.5, paid.online), row(2, "CUS-1", 100, paid.second)];
    const edited = await ok("PUT", `/transaction/collection-voucher/${main.id}`, voucher(bills, { narration: "Route 1 corrected" }));
    assert.equal(edited.data.totalCashCollection, 700);
    assert.deepEqual([await balances(), await allocated(), await journals.countDocuments()], before);
  });

  await t.test("reconciliation list: filters, totals and paging", async () => {
    const all = await list("?limit=all");
    const of = (n, no = 1) => all.data.find((entry) => entry.billNo === String(n) && entry.voucherNo === no);
    assert.deepEqual([of(1).status, of(1).tender, of(3).tender, of(4).tender, of(5, 3).status], ["PENDING", "CASH", "CHEQUE", "ONLINE", "NO_RECEIPT"]);
    assert.deepEqual([all.summary.cash, all.summary.cheque, all.summary.online], [790, 800, 1200.5]);
    assert.ok((await list("?salesman=Sunil&limit=all")).data.every((entry) => entry.salesman === "Sunil"));
    assert.deepEqual((await list("?mode=ONLINE")).data.map((entry) => entry.billNo), ["4"]);
    assert.deepEqual((await list("?search=123456")).data.map((entry) => entry.billNo), ["3"]);
    assert.equal((await list("?from=2027-01-01")).data.length, 0);
    assert.equal((await list("?limit=2&page=2")).data.length, 2);
    assert.equal((await call("GET", "/transaction/collection-reconciliation?from=2026-12-09&to=2026-12-01")).status, 400);
    assert.equal((await call("GET", "/transaction/collection-reconciliation", undefined, { user: "clerk" })).status, 403);
    assert.equal((await call("GET", "/transaction/collection-reconciliation", undefined, { user: "b" })).json.data.length, 0);
  });

  await t.test("reconcile, unreconcile and reconcile again without touching a balance", async () => {
    const pending = (await list("?status=PENDING&limit=all")).data, picked = pending.filter((entry) => entry.voucherNo === 1).map(({ id, voucherId }) => ({ id, voucherId }));
    assert.equal(picked.length, 4);
    const send = (action, body, options) => call("POST", `/transaction/collection-reconciliation/${action}`, body, options);
    const waiting = (await list("?status=ATTENTION&limit=all")).data[0];
    await unchanged(() => send("reconcile", { rows: [...picked, { id: waiting.id, voucherId: waiting.voucherId }] }), 409, /has no receipt yet/);
    assert.equal(await db.collection("T_CollectionReconciliation").countDocuments({ status: "ACTIVE" }), 0);
    await unchanged(() => send("reconcile", { rows: picked }, { user: "viewer" }), 403);
    await unchanged(() => send("reconcile", { rows: picked }, { user: "b" }), 409);
    await unchanged(() => send("reconcile", { rows: [] }), 400);
    await unchanged(() => send("reconcile", { rows: [{ id: "x", voucherId: { $ne: null } }] }), 400);
    const before = await state();
    const race = await Promise.all([1, 2, 3].map(() => send("reconcile", { rows: picked, remark: "Counted" })));
    assert.deepEqual(race.map((answer) => answer.status).sort(), [200, 409, 409], race.map((answer) => answer.message).join());
    assert.equal(race.find((answer) => answer.status === 200).json.amount, 2700.5);
    assert.equal((await list("?status=RECONCILED")).summary.reconciled.count, 4);
    await unchanged(() => call("DELETE", `/transaction/collection-voucher/${main.id}`), 409, /Unreconcile it/);
    await unchanged(() => call("PUT", `/transaction/collection-voucher/${main.id}`, voucher([row(1, "CUS-1", 600, paid.cash)])), 409, /Unreconcile it/);
    await unchanged(() => send("unreconcile", { rows: picked }), 400, /reason/);
    assert.equal((await send("unreconcile", { rows: picked, reason: "Recount" })).status, 200);
    await unchanged(() => send("unreconcile", { rows: picked, reason: "Recount" }), 409, /not reconciled/);
    assert.equal((await send("reconcile", { rows: picked })).status, 200);
    const history = (await ok("GET", `/transaction/collection-reconciliation/${picked[0].id}`)).json.history;
    assert.deepEqual(history.map((entry) => entry.action), ["RECONCILED", "UNRECONCILED", "RECONCILED"]);
    assert.deepEqual(await state(), before);
  });

  await t.test("a receipt cancelled after reconciliation is shown, not hidden", async () => {
    // A reconciled receipt is no longer cancelled in one step (owner policy).
    await unchanged(() => call("DELETE", `/transaction/receipt/${paid.online.id}`, { reason: "Wrong amount" }), 409, /reconciled in Collection Reconciliation/);
    // One cancelled before that rule is still shown.
    const online = { _id: new mongoose.Types.ObjectId(paid.online.id) };
    await table("T_Receipt").updateOne(online, { $set: { status: "REVERSED" } });
    const changed = (await list("?status=ATTENTION&limit=all")).data.find((entry) => entry.billNo === "4");
    assert.deepEqual([changed.status, changed.received], ["CHANGED", 0]);
    const rows = (await list("?limit=all")).data.filter((entry) => entry.voucherNo === 1).map(({ id, voucherId }) => ({ id, voucherId }));
    await ok("POST", "/transaction/collection-reconciliation/unreconcile", { rows, reason: "Receipt cancelled" });
    await table("T_Receipt").updateOne(online, { $set: { status: "POSTED" } });
    await ok("DELETE", `/transaction/receipt/${paid.online.id}`, { reason: "Wrong amount" });
    assert.equal((await list("?limit=all")).data.find((entry) => entry.billNo === "4").status, "RECEIPT_CANCELLED");
  });

  await t.test("cancelling a voucher keeps its receipts, bills and ledgers", async () => {
    const before = [await balances(), await allocated(), await journals.countDocuments()];
    await ok("DELETE", `/transaction/collection-voucher/${main.id}`);
    assert.equal((await call("DELETE", `/transaction/collection-voucher/${main.id}`)).status, 404);
    assert.deepEqual([await balances(), await allocated(), await journals.countDocuments()], before);
    const again = await ok("POST", "/transaction/collection-voucher", voucher([row(1, "CUS-1", 600, paid.cash)]));
    assert.notEqual(again.data.colVNo, 1);
  });

  await t.test("a voucher of the earlier method cannot be edited; cancelling removes only its own posting", async () => {
    const saved = await ok("POST", "/transaction/collection-voucher", voucher([row(7, "CUS-3", 40)]));
    const start = await balances();
    await journals.insertOne({ ...a, sourceType: "COLLECTION_VOUCHER", sourceId: saved.id, documentNo: String(saved.data.colVNo), documentDate: day, status: "POSTED", reversalOf: null, postingVersion: 1, createdBy: "earlier", lines: [{ accountCode: "CASH1", debit: 40, credit: 0 }, { accountCode: "CUS-1", debit: 0, credit: 40 }], createdAt: new Date(), updatedAt: new Date() });
    await unchanged(() => call("PUT", `/transaction/collection-voucher/${saved.id}`, voucher([row(7, "CUS-3", 41)])), 409, /earlier method/);
    assert.equal((await list("?limit=all")).data.find((entry) => entry.voucherId === saved.id).status, "EARLIER_POSTING");
    assert.deepEqual((await earlierCollectionPostings(db)).map((entry) => [entry.voucherId, entry.credited]), [[saved.id, [{ account: "CUS-1", amount: 40 }]]]);
    await ok("DELETE", `/transaction/collection-voucher/${saved.id}`);
    assert.deepEqual(await earlierCollectionPostings(db), []);
    assert.deepEqual(await balances(), start);
  });

  await t.test("imported Desktop collections are kept as exported and can be undone", async () => {
    const before = [await balances(), await allocated(), await journals.countDocuments()], count = await table("T_CollectionVoucher").countDocuments({ status: { $ne: "REVERSED" } });
    const job = await upload("DesktopCollectionVoucher.xlsx", [{ ...a, collectionDate: day, colVNo: 700, collectionType: "Bill wise", totalCollectionAmount: 60, totalCashCollection: 60, totalChequeCollection: 0, partyAccountCode: "CUS-3", bills: [{ billSeries: "S", billNo: "7", partyCode: "CUS-3", collectionAmt: 60 }] }]);
    const ready = await job.preflight(); assert.equal(ready.totals.errors, 0, JSON.stringify(ready).slice(0, 900));
    const done = await job.run();
    assert.equal(done.status, "completed", JSON.stringify(done).slice(0, 600));
    assert.equal(await table("T_CollectionVoucher").countDocuments({ status: { $ne: "REVERSED" } }), count + 1);
    assert.deepEqual([await balances(), await allocated(), await journals.countDocuments()], before);
    await job.undo();
    assert.equal(await table("T_CollectionVoucher").countDocuments({ status: { $ne: "REVERSED" } }), count);
    assert.deepEqual([await balances(), await allocated(), await journals.countDocuments()], before);
  });
});
