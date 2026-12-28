// Cheque bounce, closed periods, account checks and repeated saves.
import test from "node:test";
import assert from "node:assert/strict";
import { periodControl, startDisposableApi } from "./disposable-api.js";

const a = { distributorId: "D1", firmId: "F1" }, b = { distributorId: "D1", firmId: "F2" };

test("voucher integrity", { timeout: 180000 }, async (t) => {
  const { db, call, ok } = await startDisposableApi(t, {
    name: "voucher_integrity_test", users: { a, b },
    seed: async (database) => {
      await database.collection("Mas_OtherAccount").insertMany([[a, "CASH1", "Cash", "CASH IN HAND"], [a, "BNK1", "HDFC BANK", "BANK ACCOUNTS"], [a, "SAL", "Salary", "EXPENSES INDIRECT"], [a, "BANK_CHARGES", "Bank Charges", "EXPENSES INDIRECT"], [a, "SHUT", "Closed Account", "EXPENSES INDIRECT", false], [a, "BNK9", "Closed Bank", "BANK ACCOUNTS", false], [b, "OTHER", "Other Firm Account", "EXPENSES INDIRECT"], [b, "BNK2", "Other Firm Bank", "BANK ACCOUNTS"]]
        .map(([scope, accountCode, accountName, accountGroup, isActive = true]) => ({ ...scope, accountCode, accountName, accountGroup, isActive })));
      await database.collection("Mas_Account").insertMany(["CUS-1", "CUS-2"].map((accountCode) => ({ ...a, accountCode, accountName: accountCode === "CUS-1" ? "Customer One" : "Customer Two", accountGroup: "SUNDRY DEBTORS", isActive: true })));
      await database.collection("Acc_PeriodControl").insertOne(periodControl(a, ["2026-05", "2026-02"]));
      await database.collection("T_Sal_Header").insertMany([1, 2, 3].map((BillNo) => ({ ...a, DistributorId: "D1", FirmId: "F1", BillSeries: "S", BillNo, BillDate: "2026-01-05", PartyCode: "CUS-1", PartyName: "Customer One", NetAmount: 1000, BillAmount: 1000, receiptAllocated: 0, isActive: true, IsBillCancelled: false, items: [] })));
    },
  });
  const journals = db.collection("Acc_Journal");
  const balances = async (codes = ["CUS-1", "BNK1", "CASH1"]) => {
    const total = Object.fromEntries(codes.map((code) => [code, 0]));
    for await (const row of journals.find(a)) for (const line of row.lines) if (line.accountCode in total) total[line.accountCode] = Number((total[line.accountCode] + Number(line.debit || 0) - Number(line.credit || 0)).toFixed(2));
    return total;
  };
  const names = ["T_Receipt", "T_PDCDocket", "T_Contra", "T_CollectionVoucher", "T_JournalVoucher", "T_ChequeBounce", "Acc_Journal"];
  const real = (await db.listCollections().toArray()).map((row) => row.name);
  const collectionOf = (name) => db.collection(real.find((entry) => entry.toLowerCase() === name.toLowerCase()) || name);
  const counts = () => Promise.all([...names.map((name) => collectionOf(name).countDocuments({})), db.collection("T_Sal_Header").findOne({ BillNo: 1 }).then((row) => row.receiptAllocated)]);
  const unchanged = async (work) => { const before = [await counts(), await balances()]; const answer = await work(); assert.deepEqual([await counts(), await balances()], before, answer?.message); return answer; };
  const receipt = (fields) => ({ receiptDate: "2026-12-07", partyId: "CUS-1", partyName: "Customer One", bankCash: "Cash", receiptMode: "Cash", receiptAmount: 100, receiptSeries: "RC", receiptBills: [], ...fields });
  const cheque = (receiptDate, no, fields) => receipt({ receiptDate, bankCash: "HDFC BANK", receiptMode: "Cheque", chequeNo: String(no), chequeDate: receiptDate, receiptAmount: 400, receiptBills: [{ trnSeries: "S", trnNo: "1", trnDate: "2026-01-05", amount: 1000, balanceAmt: 1000, nowAdjust: 400, discAmt: 0 }], ...fields });
  const docket = (docDate, rows, fields) => ({ docSeries: "PDC", docDate, pdcDate: docDate, depositDate: docDate, houseBank: "HDFC BANK", fromDate: "2026-01-01", toDate: "2026-12-31", cheques: rows.map((row) => ({ receiptId: row.id, amount: 400 })), ...fields });
  const contra = (fields) => ({ transactionDate: "2026-12-08", transactionType: "CASH DEPOSIT", amount: 5, creditAccountCode: "CASH1", debitAccountCode: "BNK1", ...fields });
  const collection = (fields) => ({ collectionDate: "2026-12-08", totalCollectionAmount: 50, totalCashCollection: 50, totalChequeCollection: 0, partyAccountCode: "CUS-1", bills: [{ billSeries: "S", billNo: "3", partyCode: "CUS-1", collectionAmt: 50 }], ...fields });
  const jv = (lines, fields) => ({ vDate: "2026-12-08", narration: "n", lines: lines.map(([accountCode, debit, credit]) => ({ accountCode, debit, credit })), ...fields });

  await t.test("cheque bounce: an earlier year's receipt returned now restores the bill and the ledgers once", async () => {
    const start = await balances();
    const saved = await ok("POST", "/transaction/receipt", cheque("2026-01-10", 700001));
    const held = await balances();
    const draft = await ok("POST", "/transaction/pdc-docket", docket("2026-01-12", [saved]));
    const bounce = { receiptId: saved.id, trnSeries: "CB", chqBounceDate: "2026-12-15", chqBounceCharges: 50, narration: "Funds insufficient" };
    const early = await unchanged(() => call("POST", "/transaction/cheque-bounce", bounce));
    assert.equal(early.status, 409); assert.match(early.message, /presented cheque/);
    await ok("POST", `/transaction/pdc-docket/${draft.id}/present`, { presentedDate: "2026-01-12" });
    assert.equal((await db.collection("T_Sal_Header").findOne({ BillNo: 1 })).receiptAllocated, 400);
    for (const [fields, status, message] of [[{ chqBounceCharges: -5 }, 400, /amount/i], [{ chqBounceCharges: "abc" }, 400, /amount/i], [{ narration: "" }, 400, /return reason/], [{ chqBounceDate: "2026-05-10" }, 409, /period is closed/], [{ chqBounceDate: "2026-01-11" }, 400, /precede/], [{ trnSeries: "" }, 400, /Series/], [{ receiptId: "" }, 400, /cheque/]]) {
      const answer = await unchanged(() => call("POST", "/transaction/cheque-bounce", { ...bounce, ...fields }));
      assert.equal(answer.status, status, answer.message); assert.match(answer.message, message);
    }
    assert.equal((await call("POST", "/transaction/cheque-bounce", bounce, { user: "b" })).status, 409);
    const race = await Promise.all([1, 2, 3].map(() => call("POST", "/transaction/cheque-bounce", bounce)));
    assert.deepEqual(race.map((row) => row.status).sort(), [201, 409, 409], race.map((row) => row.message).join());
    const after = await balances();
    assert.deepEqual([held["CUS-1"], after["CUS-1"], after.BNK1], [start["CUS-1"] - 400, start["CUS-1"], start.BNK1 - 50]);
    assert.equal((await db.collection("T_Sal_Header").findOne({ BillNo: 1 })).receiptAllocated, 0);
    const rows = await collectionOf("T_ChequeBounce").find(a).toArray();
    assert.deepEqual(rows.map((row) => [row.trnSeries, row.trnNo, row.chequeAmt, row.chqBounceCharges, row.status]), [["CB", 1, 400, 50, "ACTIVE"]]);
  });

  await t.test("closed periods refuse Receipt and PDC saves, edits, cancels and presentation without writing", async () => {
    const closed = async (...args) => { const answer = await unchanged(() => call(...args)); assert.equal(answer.status, 409, `${args[0]} ${args[1]}: ${answer.message}`); assert.match(answer.message, /period is closed/); };
    await closed("POST", "/transaction/receipt", receipt({ receiptDate: "2026-05-10" }));
    const open = await ok("POST", "/transaction/receipt", receipt());
    await closed("PUT", `/transaction/receipt/${open.id}`, receipt({ rno: open.data.rno, receiptDate: "2026-05-10" }));
    const inside = await ok("POST", "/transaction/receipt", receipt({ receiptDate: "2026-06-10" }));
    const drafted = await ok("POST", "/transaction/receipt", cheque("2026-06-10", 700002));
    const pdc = await ok("POST", "/transaction/pdc-docket", docket("2026-06-11", [drafted]));
    const later = await ok("POST", "/transaction/receipt", cheque("2026-07-10", 700003, { receiptBills: [] }));
    await db.collection("Acc_PeriodControl").updateOne(a, { $set: { "periods.$[row].status": "CLOSED" } }, { arrayFilters: [{ "row.id": "2026-06" }] });
    await closed("PUT", `/transaction/receipt/${inside.id}`, receipt({ rno: inside.data.rno, receiptDate: "2026-12-10" }));
    await closed("DELETE", `/transaction/receipt/${inside.id}`, { reason: "x" });
    await closed("POST", "/transaction/pdc-docket", docket("2026-06-12", [later]));
    await closed("PUT", `/transaction/pdc-docket/${pdc.id}`, docket("2026-12-11", [drafted], { docVNo: pdc.data.docVNo }));
    await closed("DELETE", `/transaction/pdc-docket/${pdc.id}`, { reason: "x" });
    await closed("POST", `/transaction/pdc-docket/${pdc.id}/present`, { presentedDate: "2026-06-15" });
    // The old month stays readable, and the cheque can still be presented in an open one.
    assert.equal((await call("GET", `/transaction/receipt/${inside.id}`)).status, 200);
    assert.ok((await call("GET", "/transaction/receipt/list?distributorId=D1&firmId=F1&fromDate=2026-06-01&toDate=2026-06-30")).json.pagination.totalRecords >= 2);
    assert.equal((await call("POST", `/transaction/pdc-docket/${pdc.id}/present`, { presentedDate: "2026-12-15" })).status, 200);
  });

  await t.test("vouchers refuse accounts that do not exist, are inactive or belong to another firm", async () => {
    const cases = [["NOPE", /not found/], ["SHUT", /inactive/], ["OTHER", /not found/]];
    for (const [code, message] of cases) for (const [route, body] of [
      ["/p0/journal-voucher", jv([[code, 5, 0], ["CUS-1", 0, 5]])], ["/transaction/receipt", receipt({ partyId: code, partyName: code })],
    ]) {
      const answer = await unchanged(() => call("POST", route, body)); assert.equal(answer.status, 400, `${route} ${code}: ${answer.message}`); assert.match(answer.message, message);
    }
    for (const bankCash of ["Closed Bank", "Other Firm Bank", "Salary", "Nowhere"]) assert.equal((await unchanged(() => call("POST", "/transaction/receipt", receipt({ bankCash, receiptMode: "NEFT" })))).status, 400, bankCash);
    for (const debitAccountCode of ["BNK9", "BNK2", "SAL"]) assert.equal((await unchanged(() => call("POST", "/transaction/contra", contra({ debitAccountCode })))).status, 400, debitAccountCode);
    assert.equal((await call("POST", "/p0/journal-voucher", jv([["SAL", 5, 0], ["SALES", 0, 5]]))).status, 201);
    // An account made inactive later does not block correcting or cancelling what was saved with it.
    const voucher = await ok("POST", "/p0/journal-voucher", jv([["SAL", 7, 0], ["CUS-2", 0, 7]])); const taken = await ok("POST", "/transaction/receipt", receipt({ partyId: "CUS-2", partyName: "Customer Two" }));
    await db.collection("Mas_Account").updateOne({ ...a, accountCode: "CUS-2" }, { $set: { isActive: false } });
    const put = await call("PUT", `/transaction/receipt/${taken.id}`, receipt({ partyId: "CUS-2", partyName: "Customer Two", rno: taken.data.rno, receiptAmount: 90 })); assert.equal(put.status, 200, put.message);
    for (const path of [`/p0/journal-voucher/${voucher.id}`, `/transaction/receipt/${taken.id}`]) { const gone = await call("DELETE", path, { reason: "x" }); assert.equal(gone.status, 200, gone.message); }
    assert.equal((await balances(["CUS-2"]))["CUS-2"], 0);
  });

  await t.test("Contra, Collection and PDC Docket save once per request", async () => {
    const pdcReceipts = []; for (let i = 0; i < 3; i += 1) pdcReceipts.push(await ok("POST", "/transaction/receipt", cheque("2026-12-01", 710000 + i, { receiptBills: [] })));
    let next = 0;
    for (const [route, name, make, change] of [
      ["/transaction/contra", "T_Contra", () => contra(), { amount: 6 }], ["/transaction/collection-voucher", "T_CollectionVoucher", () => collection(), { bills: [{ billSeries: "S", billNo: "3", partyCode: "CUS-1", collectionAmt: 60 }] }],
      ["/transaction/pdc-docket", "T_PDCDocket", () => docket("2026-12-02", [pdcReceipts[next++]]), { fromDate: "2026-02-01" }],
    ]) {
      const rows = () => collectionOf(name).countDocuments({}); const posted = () => journals.countDocuments({});
      const before = [await rows(), await posted()]; const journal = name === "T_Contra" ? 1 : 0; // the bills' receipts post a collection, the voucher does not
      const body = make(), key = `one-request-${name}-000001`;
      const clicks = await Promise.all(Array.from({ length: 5 }, () => call("POST", route, body, { key })));
      assert.ok(clicks.every((row) => [200, 201].includes(row.status)), `${name}: ${clicks.map((row) => row.status + (row.message || "")).join()}`);
      assert.equal(new Set(clicks.map((row) => row.id)).size, 1); assert.equal(clicks.filter((row) => row.status === 201).length, 1);
      assert.equal((await call("POST", route, body, { key })).id, clicks[0].id); // the reply was lost
      assert.deepEqual([await rows(), await posted()], [before[0] + 1, before[1] + journal]);
      const other = await call("POST", route, { ...body, ...change }, { key }); assert.equal(other.status, 409, other.message);
      assert.equal((await call("POST", route, { ...body, distributorId: "D1", firmId: "F1" }, { key, user: "b" })).id === clicks[0].id, false);
      // A refused request can be corrected and sent again with the same key.
      const retryKey = `one-request-${name}-000002`; const good = make(); const dateField = ["transactionDate", "collectionDate", "depositDate"].find((field) => field in good);
      const bad = await unchanged(() => call("POST", route, { ...good, [dateField]: "2026-05-10" }, { key: retryKey })); assert.equal(bad.status, 409, bad.message);
      const again = await call("POST", route, good, { key: retryKey }); assert.equal(again.status, 201, again.message);
      const gone = await call("DELETE", `${route}/${again.id}`, { reason: "x" }); assert.equal(gone.status, 200, gone.message); const settled = await posted();
      assert.ok((await call("DELETE", `${route}/${again.id}`, { reason: "x" })).status >= 400); assert.equal(await posted(), settled);
      assert.equal((await call("POST", route, good, { key: retryKey })).status, 409); assert.equal(await posted(), settled);
    }
  });

  await t.test("PDC Docket and Cheque Bounce keep typed numbers and refuse used ones", async () => {
    const setup = (autoVoucherNo) => db.collection("Mas_GeneralSetup1").updateOne(a, { $set: { ...a, isActive: true, autoVoucherNo } }, { upsert: true });
    const saved = []; for (let i = 0; i < 3; i += 1) saved.push(await ok("POST", "/transaction/receipt", cheque("2026-12-01", 720000 + i, { receiptBills: [] })));
    await setup(false);
    const send = (row, docVNo) => call("POST", "/transaction/pdc-docket", docket("2026-12-02", [row], { docVNo }));
    const dockets = [await send(saved[0], "70"), await send(saved[1], "300")];
    assert.deepEqual(dockets.map((row) => [row.status, row.data?.docVNo]), [[201, 70], [201, 300]], dockets.map((row) => row.message).join());
    for (const [value, status] of [["70", 409], ["", 400], ["0", 400]]) assert.equal((await unchanged(() => send(saved[2], value))).status, status, value);
    for (const row of dockets) await ok("POST", `/transaction/pdc-docket/${row.id}/present`, { presentedDate: "2026-12-02" });
    const bounce = (row, trnNo) => call("POST", "/transaction/cheque-bounce", { receiptId: row.id, trnSeries: "CB", trnNo, chqBounceDate: "2026-12-20", chqBounceCharges: 0, narration: "Refer to drawer" });
    const first = await bounce(saved[0], "45"); assert.deepEqual([first.status, first.data?.trnNo], [201, 45], first.message);
    for (const [value, status] of [["45", 409], ["1", 409], ["", 400], ["-1", 400]]) assert.equal((await unchanged(() => bounce(saved[1], value))).status, status, value);
    await setup(true);
    assert.equal((await bounce(saved[1], "45")).data.trnNo, 2);
    const next = (await call("GET", "/transaction/pdc-docket-next-no?docSeries=PDC")).json.nextNo;
    const automatic = await send(saved[2], ""); assert.equal(automatic.data.docVNo, next); assert.ok(next < 70);
  });
});
