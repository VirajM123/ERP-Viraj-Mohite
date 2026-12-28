// Journal Voucher through the real API on a disposable replica set.
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { periodControl, startDisposableApi } from "./disposable-api.js";

const a = { distributorId: "D1", firmId: "F1" }, b = { distributorId: "D1", firmId: "F2" }, c = { distributorId: "D2", firmId: "F9" };
const all = { view: true, add: true, edit: true, delete: true };
const line = (accountCode, debit, credit = 0) => ({ accountCode, debit, credit });

test("Journal Voucher", { timeout: 180000 }, async (t) => {
  const { db, call, ok } = await startDisposableApi(t, {
    name: "journal_voucher_test",
    users: { a, b, c, clerk: { ...a, permissions: { transactions: { JOURNAL_VOUCHER: all } } }, viewer: { ...a, permissions: { transactions: { JOURNAL_VOUCHER: { view: true } } } }, stranger: { ...a, permissions: { transactions: { RECEIPT: all } } } },
    seed: async (database) => {
      await database.collection("Mas_OtherAccount").insertMany([["HDFC01", "HDFC BANK", "BANK ACCOUNTS"], ["RENT", "Rent", "EXPENSES INDIRECT"], ["SAL", "Salary", "EXPENSES INDIRECT"]].map(([accountCode, accountName, accountGroup]) => ({ ...a, accountCode, accountName, accountGroup, isActive: true })));
      await database.collection("Mas_Account").insertMany([a, b, c].map((scope) => ({ ...scope, accountCode: "CUS-1", accountName: "Customer One", accountGroup: "SUNDRY DEBTORS", isActive: true })));
      await database.collection("Acc_PeriodControl").insertOne(periodControl(a, ["2026-05"]));
    },
  });
  const vouchers = db.collection("T_JournalVoucher"), journals = db.collection("Acc_Journal");
  const voucher = (fields = {}) => ({ vDate: "2026-12-10", narration: "Month end", reference: "REF-1", lines: [line("RENT", 600), line("SAL", 400), line("HDFC BANK", 0, 700), line("CUS-1", 0, 300)], ...fields });
  const posted = (id) => journals.find({ sourceType: "JOURNAL_VOUCHER", sourceId: String(id) }).sort({ _id: 1 }).toArray();
  const net = async (accountCode, scope = a) => (await journals.find(scope).toArray()).flatMap((entry) => entry.lines).filter((row) => row.accountCode === accountCode).reduce((sum, row) => sum + row.debit - row.credit, 0);
  const nets = () => Promise.all(["RENT", "SAL", "HDFC01", "CUS-1"].map((code) => net(code)));
  const counts = async () => [await vouchers.countDocuments({}), await journals.countDocuments({}), await db.collection("Sys_AuditEvent").countDocuments({ entityType: "JOURNAL_VOUCHER" })];
  const refused = async (body, status, message, method = "POST", route = "/p0/journal-voucher", user) => {
    const before = await counts(); const answer = await call(method, route, body, { user });
    assert.equal(answer.status, status, answer.message); if (message) assert.match(answer.message, message);
    assert.deepEqual(await counts(), before);
  };
  let saved;

  await t.test("saves several debit and credit lines, posted to the account codes", async () => {
    saved = await ok("POST", "/p0/journal-voucher", voucher());
    assert.deepEqual([saved.data.vNo, saved.data.status, saved.data.lines.length], [1, "POSTED", 4]);
    const [journal] = await posted(saved.id);
    assert.deepEqual(journal.lines.map((row) => [row.accountCode, row.debit, row.credit]), [["RENT", 600, 0], ["SAL", 400, 0], ["HDFC01", 0, 700], ["CUS-1", 0, 300]]);
    assert.deepEqual(await nets(), [600, 400, -700, -300]);
    const listed = (await call("GET", "/p0/journal-voucher")).data.find((row) => row._id === saved.id);
    assert.deepEqual([listed.narration, listed.reference, listed.vDate], ["Month end", "REF-1", "2026-12-10"]);
    const book = (await call("GET", "/p0/reports/account-ledger?accountCode=HDFC01&fromDate=2026-04-01&toDate=2027-03-31")).json;
    assert.equal(book.summary.closing, -700);
  });

  await t.test("refuses unbalanced, one-sided, empty, negative and undated vouchers and writes nothing", async () => {
    await refused(voucher({ lines: [line("RENT", 600), line("CUS-1", 0, 599)] }), 400);
    await refused(voucher({ lines: [line("RENT", 600)] }), 400);
    await refused(voucher({ lines: [] }), 400);
    await refused(voucher({ lines: [line("RENT", -5), line("CUS-1", 0, -5)] }), 400);
    await refused(voucher({ lines: [line("RENT", 5, 5), line("CUS-1", 5, 5)] }), 400);
    await refused(voucher({ lines: [line("", 5), line("CUS-1", 0, 5)] }), 400);
    await refused(voucher({ vDate: undefined }), 400);
    await refused(voucher({ vDate: "2026-02-31" }), 400);
  });

  await t.test("edit reverses the old entry and posts the new one under the same number", async () => {
    const edited = await ok("PUT", `/p0/journal-voucher/${saved.id}`, voucher({ lines: [line("RENT", 250), line("HDFC01", 0, 250)] }));
    assert.deepEqual([edited.data.vNo, edited.data.editHistory.length, (await posted(saved.id)).length], [1, 1, 3]);
    assert.deepEqual(await nets(), [250, 0, -250, 0]);
    await refused(voucher({ lines: [line("RENT", 1), line("SAL", 0, 2)] }), 400, null, "PUT", `/p0/journal-voucher/${saved.id}`);
    await refused(voucher({ vDate: "2026-02-31" }), 400, null, "PUT", `/p0/journal-voucher/${saved.id}`);
    assert.deepEqual(await nets(), [250, 0, -250, 0]);
  });

  await t.test("cancel reverses once, and a cancelled voucher cannot be edited or cancelled again", async () => {
    await ok("DELETE", `/p0/journal-voucher/${saved.id}`);
    assert.deepEqual(await nets(), [0, 0, 0, 0]);
    const kept = await vouchers.findOne({ _id: new mongoose.Types.ObjectId(saved.id) });
    assert.deepEqual([kept.status, kept.reversalReason], ["REVERSED", "Cancelled"]);
    await refused(undefined, 404, null, "DELETE", `/p0/journal-voucher/${saved.id}`);
    await refused(voucher(), 404, null, "PUT", `/p0/journal-voucher/${saved.id}`);
    const next = await ok("POST", "/p0/journal-voucher", voucher());
    assert.equal(next.data.vNo, 2);
    await ok("DELETE", `/p0/journal-voucher/${next.id}`, { reason: "Wrong month" });
    assert.equal((await vouchers.findOne({ vNo: 2 })).reversalReason, "Wrong month");
  });

  await t.test("a repeated or simultaneous submission creates one voucher; separate ones get their own numbers", async () => {
    const twice = await Promise.all([1, 2].map(() => call("POST", "/p0/journal-voucher", voucher(), { key: "same-journal-submission-1" })));
    const again = await ok("POST", "/p0/journal-voucher", voucher(), { key: "same-journal-submission-1" });
    assert.ok(twice.some((row) => row.status === 201)); assert.ok(twice.every((row) => [200, 201, 409].includes(row.status)), JSON.stringify(twice));
    assert.equal(await vouchers.countDocuments({ idempotencyKey: "same-journal-submission-1" }), 1);
    assert.equal((await posted(again.id)).length, 1);
    const many = await Promise.all(Array.from({ length: 6 }, () => ok("POST", "/p0/journal-voucher", voucher())));
    assert.equal(new Set(many.map((row) => row.data.vNo)).size, 6);
    for (const { id } of [again, ...many]) await ok("DELETE", `/p0/journal-voucher/${id}`);
    assert.deepEqual(await nets(), [0, 0, 0, 0]);
  });

  await t.test("closed periods refuse save, edit into, edit out of and cancel", async () => {
    await refused(voucher({ vDate: "2026-05-10" }), 409, /period is closed/);
    const open = await ok("POST", "/p0/journal-voucher", voucher({ vDate: "2026-06-10" }));
    await refused(voucher({ vDate: "2026-05-10" }), 409, /period is closed/, "PUT", `/p0/journal-voucher/${open.id}`);
    await db.collection("Acc_PeriodControl").updateOne({ ...a, "periods.id": "2026-06" }, { $set: { "periods.$.status": "CLOSED" } });
    await refused(voucher({ vDate: "2026-07-10" }), 409, /period is closed/, "PUT", `/p0/journal-voucher/${open.id}`);
    await refused(undefined, 409, /period is closed/, "DELETE", `/p0/journal-voucher/${open.id}`);
    await db.collection("Acc_PeriodControl").updateOne({ ...a, "periods.id": "2026-06" }, { $set: { "periods.$.status": "OPEN" } });
    await ok("DELETE", `/p0/journal-voucher/${open.id}`);
  });

  await t.test("a failure while posting leaves no voucher, journal, audit or used number", async () => {
    const next = (await call("GET", "/p0/journal-voucher/next-no")).json.nextNo;
    await db.command({ collMod: "Acc_Journal", validator: { sourceType: { $ne: "JOURNAL_VOUCHER" } } });
    try { await refused(voucher(), 500); } finally { await db.command({ collMod: "Acc_Journal", validator: {} }); }
    const after = await ok("POST", "/p0/journal-voucher", voucher());
    assert.equal(after.data.vNo, next);
    await db.command({ collMod: "Acc_Journal", validator: { reversalOf: null } });
    try { await refused(undefined, 500, null, "DELETE", `/p0/journal-voucher/${after.id}`); } finally { await db.command({ collMod: "Acc_Journal", validator: {} }); }
    assert.equal((await vouchers.findOne({ _id: new mongoose.Types.ObjectId(after.id) })).status, "POSTED");
    await ok("DELETE", `/p0/journal-voucher/${after.id}`);
  });

  await t.test("firms, distributors and permissions are kept apart", async () => {
    const mine = await ok("POST", "/p0/journal-voucher", voucher(), { user: "clerk" });
    for (const user of ["b", "c"]) {
      assert.equal((await call("GET", "/p0/journal-voucher", undefined, { user })).data.length, 0);
      await refused(voucher(), 404, null, "PUT", `/p0/journal-voucher/${mine.id}`, user);
      await refused(undefined, 404, null, "DELETE", `/p0/journal-voucher/${mine.id}`, user);
    }
    await refused({ ...voucher(), distributorId: "D1", firmId: "F1" }, 403, null, "POST", "/p0/journal-voucher", "b");
    const theirs = await ok("POST", "/p0/journal-voucher", { vDate: "2026-12-10", lines: [line("SALES", 5), line("CUS-1", 0, 5)] }, { user: "b" });
    assert.deepEqual([theirs.data.vNo, theirs.data.firmId, await net("CUS-1", b)], [1, "F2", -5]);
    await refused(voucher(), 403, null, "POST", "/p0/journal-voucher", "viewer");
    await refused(undefined, 403, null, "DELETE", `/p0/journal-voucher/${mine.id}`, "viewer");
    assert.equal((await call("GET", "/p0/journal-voucher", undefined, { user: "stranger" })).status, 403);
  });
});
