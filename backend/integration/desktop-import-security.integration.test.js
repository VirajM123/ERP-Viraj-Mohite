// The Desktop Import marker on a request is not proof of an import: only a user
// holding the Desktop Import permission in that firm gets the relaxed checks.
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { startDisposableApi } from "./disposable-api.js";

const a = { distributorId: "D1", firmId: "F1" }, b = { distributorId: "D1", firmId: "F2" };
const all = { view: true, add: true, edit: true, delete: true };
const modules = {
  transactions: Object.fromEntries(["RECEIPT", "PAYMENT", "CHEQUE_BOUNCE", "PDC_DOCKET", "CONTRA", "COLLECTION_VOUCHER", "JOURNAL_VOUCHER"].map((name) => [name, all])),
  sales: Object.fromEntries(["SALES_BILLING", "CREATE_LOAD", "SETTLE_LOAD", "SALES_SERVICE"].map((name) => [name, all])),
  vouchers: Object.fromEntries(["PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE", "STOCK_ADJUSTMENT"].map((name) => [name, all])),
};
const routes = ["/transaction/receipt", "/transaction/payment", "/transaction/cheque-bounce", "/transaction/pdc-docket", "/transaction/contra", "/transaction/collection-voucher",
  "/p0/journal-voucher", "/sales", "/sales-services", "/create-load", "/settle-load/save", "/purchase", "/desktop-import/purchase-repair", "/credit-note", "/debit-note", "/stock/adjust"];

test("Desktop Import authorization", { timeout: 180000 }, async (t) => {
  const { db, base, auth, call, ok, upload: uploadFile } = await startDisposableApi(t, {
    name: "desktop_import_security_test",
    users: { a, b, clerk: { ...a, permissions: modules }, importer: { ...a, permissions: { ...modules, tools: { DESKTOP_IMPORT: all } } }, importOnly: { ...a, permissions: { tools: { DESKTOP_IMPORT: all } } } },
    seed: async (database) => {
      await database.collection("Mas_OtherAccount").insertMany([a, b].flatMap((scope) => [["BNK1", "HDFC BANK", "BANK ACCOUNTS"], ["SAL", "Salary", "EXPENSES INDIRECT"]].map(([accountCode, accountName, accountGroup]) => ({ ...scope, accountCode, accountName, accountGroup, isActive: true }))));
      await database.collection("Mas_Account").insertMany([a, b].map((scope) => ({ ...scope, accountCode: "CUS-1", accountName: "Customer One", accountGroup: "SUNDRY DEBTORS", isActive: true })));
      await database.collection("T_Sal_Header").insertOne({ ...a, BillSeries: "S", BillNo: 1, BillDate: "2026-12-01", PartyCode: "CUS-1", PartyName: "Customer One", NetAmount: 5000, BillAmount: 5000, receiptAllocated: 0, isActive: true, IsBillCancelled: false, items: [] });
    },
  });
  const upload = (file, rows, user) => uploadFile(file, rows.map((row) => ({ ...a, ...row })), user);
  const journals = db.collection("Acc_Journal"), receipts = db.collection("T_Receipt");
  const watched = ["T_Receipt", "T_Payment", "T_ChequeBounce", "T_PDCDocket", "T_Contra", "T_CollectionVoucher", "T_JournalVoucher", "T_Sal_Header", "T_SalesService", "T_Load_Header", "T_SettleLoad", "T_Pur_Header", "T_CreditNote_Header", "T_DebitNote_Header", "T_Stock_Adjustment", "Acc_Journal", "Mas_DocumentCounter"];
  const totals = () => Promise.all(watched.map((name) => db.collection(name).countDocuments({})));
  const receipt = (fields) => ({ receiptDate: "2026-12-07", partyId: "CUS-1", partyName: "Customer One", bankCash: "HDFC BANK", receiptMode: "NEFT", receiptAmount: 100, billSeries: "R", receiptBills: [], ...fields });
  const contra = (fields) => ({ transactionDate: "2026-12-08", transactionType: "CASH DEPOSIT", amount: 10, creditAccountCode: "Cash", debitAccountCode: "BNK1", ...fields });
  const jv = (vNo) => ({ vDate: "2026-12-10", vNo, lines: [{ accountCode: "SAL", debit: 40 }, { accountCode: "HDFC BANK", credit: 40 }] });

  await t.test("a forged marker is refused on every module and writes nothing", async () => {
    const before = await totals();
    for (const route of routes) {
      const plain = await call("POST", route, {}, { user: "clerk" });
      const forged = await call("POST", route, { _desktopImport: true }, { user: "clerk" });
      if (route !== "/desktop-import/purchase-repair") assert.notEqual(plain.status, 403, `${route} control: ${plain.message}`);
      assert.equal(forged.status, 403, `${route}: ${forged.status} ${forged.message}`);
    }
    for (const [route, body] of [["/transaction/receipt", receipt({ rno: 900 })], ["/transaction/contra", contra({ tranVNo: 900 })], ["/p0/journal-voucher", jv(900)]]) {
      assert.equal((await call("POST", route, { ...body, _desktopImport: true }, { user: "clerk" })).status, 403, route);
    }
    assert.deepEqual(await totals(), before);
    const anonymous = await call("POST", "/transaction/receipt", { ...receipt(), _desktopImport: true }, { user: "nobody" });
    assert.equal(anonymous.status, 401);
  });

  await t.test("near-miss markers are ignored: the ordinary rules and numbers apply", async () => {
    for (const marker of ["true", 1, "1", {}, [true], null]) {
      const saved = await ok("POST", "/p0/journal-voucher", { ...jv(500), _desktopImport: marker }, { user: "clerk" });
      assert.ok(saved.data.vNo < 100, `${JSON.stringify(marker)} used number ${saved.data.vNo}`);
      await ok("DELETE", `/p0/journal-voucher/${saved.id}`);
    }
    const saved = await ok("POST", "/transaction/receipt", receipt(), { user: "clerk" });
    assert.equal(saved.data.rno, 1);
    assert.equal((await db.collection("T_ChequeInstrument").countDocuments({ status: "LEGACY_UNVERIFIED" })), 0);
  });

  await t.test("the import permission does not replace the module permission or the firm", async () => {
    const before = await totals();
    assert.equal((await call("POST", "/transaction/receipt", { ...receipt(), _desktopImport: true }, { user: "importOnly" })).status, 403);
    assert.equal((await call("POST", "/transaction/receipt", { ...receipt(), ...b, _desktopImport: true }, { user: "importer", grant: "DesktopReceipt" })).status, 403);
    assert.deepEqual(await totals(), before);
    assert.equal((await upload("DesktopReceipt.xlsx", [receipt({ rno: 1 })], "clerk")).status, 403);
  });

  await t.test("the import permission alone does not open import mode: a grant for that voucher is needed", async () => {
    const before = await totals();
    const body = { ...jv(710), _desktopImport: true };
    assert.equal((await call("POST", "/p0/journal-voucher", body, { user: "importer" })).status, 403);
    assert.equal((await call("POST", "/p0/journal-voucher", body, { user: "importer", grant: "DesktopReceipt" })).status, 403);
    assert.equal((await call("POST", "/desktop-import/grant", { entryType: "DesktopReceipt" }, { user: "clerk" })).status, 403);
    assert.equal((await call("POST", "/desktop-import/grant", { entryType: "constructor" }, { user: "importer" })).status, 400);
    const { json } = await call("POST", "/desktop-import/grant", { entryType: "DesktopJournalVoucher" });
    const borrowed = await fetch(`${base}/p0/journal-voucher`, { method: "POST", body: JSON.stringify(body),
      headers: { ...auth.importer, "content-type": "application/json", "X-Desktop-Import-Grant": json.grant } });
    assert.equal(borrowed.status, 403);
    assert.deepEqual(await totals(), before);
  });

  await t.test("an authorized direct import keeps the old number and still balances", async () => {
    const saved = await ok("POST", "/p0/journal-voucher", { ...jv(700), _desktopImport: true }, { user: "importer", grant: "DesktopJournalVoucher" });
    assert.equal(saved.data.vNo, 700);
    const unbalanced = await call("POST", "/p0/journal-voucher", { ...jv(701), lines: [{ accountCode: "SAL", debit: 5 }], _desktopImport: true }, { user: "importer", grant: "DesktopJournalVoucher" });
    assert.equal(unbalanced.status, 400);
  });

  await t.test("Excel import: import, duplicate file, and undo for receipts, journals and contra", async () => {
    const sheets = [
      ["DesktopReceipt.xlsx", [41, 42].map((rno) => receipt({ billSeries: "IM", rno, receiptBills: [{ trnSeries: "S", trnNo: "1", trnDate: "2026-12-01", nowAdjust: 100, discAmt: 0, remark: "" }] })), "T_Receipt", { billSeries: "IM" }],
      ["DesktopJournalVoucher.xlsx", [jv(801), jv(802)], "T_JournalVoucher", { vNo: { $in: [801, 802] } }],
      ["DesktopContra.xlsx", [contra({ tranVNo: 61 }), contra({ tranVNo: 62 })], "T_Contra", { tranVNo: { $in: [61, 62] } }],
    ];
    for (const [file, rows, collection, filter] of sheets) {
      const job = await upload(file, rows, "importer");
      const { totals: ready } = await job.preflight();
      assert.deepEqual([ready.ready, ready.duplicates, ready.errors], [2, 0, 0], file);
      const state = await job.run();
      assert.deepEqual([state.status, state.imported, state.failed], ["completed", 2, 0], JSON.stringify(state.failures));
      const saved = await db.collection(collection).find({ ...a, ...filter }).toArray();
      assert.equal(saved.length, 2);
      const posted = await journals.find({ ...a, sourceId: { $in: saved.map((row) => String(row._id)) } }).toArray();
      assert.equal(posted.length, 2);
      assert.ok(posted.every((entry) => entry.lines.some((row) => row.accountCode === "BNK1")), JSON.stringify(posted[0].lines));
      const { totals: repeated } = await (await upload(file, rows, "importer")).preflight();
      assert.deepEqual([repeated.ready, repeated.duplicates], [0, 2], file);
      const undone = await job.undo();
      assert.equal(undone.status, "rolled_back", JSON.stringify(undone.rollbackErrors));
      const lines = (await journals.find({ ...a, sourceId: { $in: saved.map((row) => String(row._id)) } }).toArray()).flatMap((entry) => entry.lines);
      assert.equal(lines.reduce((sum, row) => sum + (row.accountCode === "BNK1" ? row.debit - row.credit : 0), 0), 0, file);
    }
    assert.equal(await db.collection("Mas_OtherAccount").countDocuments({ ...a, accountName: "HDFC BANK" }), 1);
    assert.equal(await receipts.countDocuments({ ...b }), 0);
  });
});
