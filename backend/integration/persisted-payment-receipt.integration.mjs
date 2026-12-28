import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const freePort = async () => {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
};

let replica;
let api;
let dataDir;
try {
  dataDir = await mkdtemp(path.join(tmpdir(), "erp-payment-receipt-"));
  replica = await MongoMemoryReplSet.create({
    replSet: { count: 1, ip: "127.0.0.1", name: "erpPaymentReceipt" },
    instanceOpts: [{ dbPath: dataDir }],
  });
  const uri = replica.getUri("erp_payment_receipt");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;
  const scope = { distributorId: "P-R-DIST", firmId: "P-R-FIRM" };
  const password = "SyntheticPaymentReceipt9!";

  await db.collection("Mas_Register").insertOne({
    ...scope, userName: "payment-receipt-fixture",
    password: await hashPassword(password), firmCode: "PR", firmName: "Synthetic PR Firm",
    role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0,
  });
  await db.collection("Mas_OtherAccount").insertMany([
    { ...scope, accountCode: "SUP-1", accountName: "Synthetic Supplier", accountGroup: "SUNDRY CREDITORS", isActive: true },
    { ...scope, accountCode: "CASH", accountName: "Synthetic Cash", accountGroup: "CASH IN HAND", isActive: true },
    { ...scope, accountCode: "BANK", accountName: "Synthetic Bank", accountGroup: "BANK ACCOUNTS", isActive: true },
  ]);
  await db.collection("Mas_Account").insertOne({
    ...scope, accountCode: "CUS-1", accountName: "Synthetic Customer", isActive: true,
  });
  await db.collection("Mas_Product").insertOne({
    ...scope, productCode: "ROUNDING-QUOTE-1", productName: "Synthetic Quotation Item",
    gst: 0, basicUnit: "PCS", isActive: true,
  });
  await db.collection("T_Sal_Header").insertOne({
    ...scope, BillSeries: "PR", BillNo: 1, BillDate: "2026-12-01",
    PartyCode: "CUS-1", PartyName: "Synthetic Customer", OriginalNetAmount: 1250.49,
    NetAmount: 1250, BillAmount: 1250.49, BalanceAmount: 1250.49,
    receiptAllocated: 0, isActive: true, IsBillCancelled: false,
  });
  await db.collection("Sys_DocumentCounter").insertMany([
    { ...scope, documentType: "PAYMENT", value: 0 },
    { ...scope, documentType: "RECEIPT", value: 0 },
    { ...scope, documentType: "QUOTATION", value: 0 },
  ]);

  const port = await freePort();
  api = spawn(process.execPath, ["server.js"], {
    cwd: "D:\\ERP-Viraj-Mohite\\backend",
    env: {
      ...process.env, MONGODB_URI: uri, DISPOSABLE_MONGODB_URI: uri,
      JWT_SECRET: "synthetic-payment-receipt-secret-at-least-32",
      CORS_ORIGINS: "http://127.0.0.1", PORT: String(port),
      BCRYPT_ONLY: "true", NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let logs = "";
  api.stdout.on("data", chunk => { logs = (logs + chunk).slice(-6000); });
  api.stderr.on("data", chunk => { logs = (logs + chunk).slice(-6000); });
  const base = `http://127.0.0.1:${port}`;
  let apiReady = false;
  for (let attempt = 0; attempt < 120 && api.exitCode === null; attempt++) {
    if (await fetch(`${base}/health/live`).then(r => r.ok).catch(() => false)) {
      apiReady = true;
      break;
    }
    await sleep(250);
  }
  assert.equal(api.exitCode, null, logs);
  assert.ok(apiReady, logs);

  const login = await fetch(`${base}/api/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "payment-receipt-fixture", password, firmId: "P-R-FIRM" }),
  });
  assert.equal(login.status, 200, logs);
  const token = (await login.json()).token;
  const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };
  const quotationPayload = {
    distributorId: scope.distributorId,
    firmId: scope.firmId,
    firmName: "Synthetic PR Firm",
    BillDate: "2026-12-10",
    BillSeries: "Q",
    BillNo: 1,
    PartyCode: "CUS-1",
    PartyName: "Synthetic Customer",
    items: [{
      productCode: "ROUNDING-QUOTE-1",
      productName: "Synthetic Quotation Item",
      units: "PCS",
      qty: 1,
      free: 0,
      rate: 1000.49,
      gst: 0,
      taxable: 1000.49,
      amount: 1000.49,
    }],
  };
  const quotationResponse = await fetch(`${base}/api/quotation`, {
    method: "POST",
    headers,
    body: JSON.stringify(quotationPayload),
  });
  assert.equal(quotationResponse.status, 201, await quotationResponse.clone().text());
  const quotationResult = await quotationResponse.json();
  assert.equal(quotationResult.data.header.OriginalNetAmount, 1000.49);
  assert.equal(quotationResult.data.header.NetAmount, 1000);
  assert.equal(quotationResult.data.header.RoundingAmount, -0.49);
  assert.equal(quotationResult.data.header.items[0].rate, 1000.49);
  const persistedQuotation = await db.collection("T_Quotation_Header").findOne({
    ...scope,
    BillSeries: "Q",
    BillNo: 1,
  });
  assert.equal(persistedQuotation.NetAmount, 1000);
  assert.equal(persistedQuotation.RoundingAmount, -0.49);

  const quotationEdit = await fetch(`${base}/api/quotation/${quotationResult.data.header._id}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      ...quotationPayload,
      OriginalNetAmount: 1000.75,
      NetAmount: 1000,
      items: [{ ...quotationPayload.items[0], rate: 1000.75, taxable: 1000.75, amount: 1000.75 }],
    }),
  });
  assert.equal(quotationEdit.status, 200, await quotationEdit.clone().text());
  const editedQuotation = await quotationEdit.json();
  assert.equal(editedQuotation.quotation.OriginalNetAmount, 1000.75);
  assert.equal(editedQuotation.quotation.NetAmount, 1001);
  assert.equal(editedQuotation.quotation.RoundingAmount, 0.25);
  assert.equal(editedQuotation.quotation.items[0].rate, 1000.75);

  const accountPayload = {
    distributorId: scope.distributorId,
    firmId: scope.firmId,
    firmName: "Synthetic PR Firm",
    accountCode: "UPI-PAY",
    accountName: "UPI PAYMENTS",
    accountGroup: "BANK ACCOUNTS",
    defaultPaymentMode: "Cheque",
  };
  const accountCreate = await fetch(`${base}/api/other-accounts`, {
    method: "POST", headers, body: JSON.stringify(accountPayload),
  });
  assert.equal(accountCreate.status, 201, await accountCreate.clone().text());
  const createdAccount = await accountCreate.json();
  const accountUpdate = await fetch(`${base}/api/other-accounts/${createdAccount.data._id}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ ...accountPayload, defaultPaymentMode: "UPI" }),
  });
  assert.equal(accountUpdate.status, 200, await accountUpdate.clone().text());
  const updatedAccount = await accountUpdate.json();
  assert.equal(updatedAccount.data.accountGroup, "BANK ACCOUNTS");
  assert.equal(updatedAccount.data.defaultPaymentMode, "UPI");
  const accountListResponse = await fetch(
    `${base}/api/other-accounts/list?distributorId=${scope.distributorId}&firmId=${scope.firmId}`,
    { headers },
  );
  assert.equal(accountListResponse.status, 200);
  const accountList = await accountListResponse.json();
  const reopenedAccount = accountList.otherAccounts.find(account => String(account._id) === String(createdAccount.data._id));
  assert.equal(reopenedAccount.defaultPaymentMode, "UPI");
  assert.equal(reopenedAccount.accountGroup, "BANK ACCOUNTS");
  const legacyBank = accountList.otherAccounts.find(account => account.accountCode === "BANK");
  assert.equal(legacyBank.defaultPaymentMode || "", "");
  const invalidModeResponse = await fetch(`${base}/api/other-accounts/${createdAccount.data._id}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ ...accountPayload, defaultPaymentMode: "UNSUPPORTED" }),
  });
  assert.equal(invalidModeResponse.status, 400);
  assert.equal(
    (await db.collection("Mas_OtherAccount").findOne({ ...scope, accountCode: "UPI-PAY" })).defaultPaymentMode,
    "UPI",
  );
  const legacyUpdate = await fetch(`${base}/api/other-accounts/${createdAccount.data._id}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      accountCode: "UPI-PAY",
      accountName: "UPI PAYMENTS",
      accountGroup: "BANK ACCOUNTS",
    }),
  });
  assert.equal(legacyUpdate.status, 200);
  assert.equal((await legacyUpdate.json()).data.defaultPaymentMode, "UPI");

  const paymentKey = "payment-replay-1";
  const payment = {
    vDate: "2026-12-07", drAmt: 500, crAmt: 500, amount: 500,
    partyCode: "SUP-1", partyName: "Synthetic Supplier", bankCash: "BANK",
    reference: "PR-PAYMENT", items: [],
  };
  const paymentHeaders = { ...headers, "Idempotency-Key": paymentKey };
  const first = await fetch(`${base}/api/transaction/payment`, { method: "POST", headers: paymentHeaders, body: JSON.stringify(payment) });
  assert.equal(first.status, 201, await first.text());
  const replay = await fetch(`${base}/api/transaction/payment`, { method: "POST", headers: paymentHeaders, body: JSON.stringify(payment) });
  assert.equal(replay.status, 200);
  const changed = await fetch(`${base}/api/transaction/payment`, { method: "POST", headers: paymentHeaders, body: JSON.stringify({ ...payment, amount: 501, drAmt: 501, crAmt: 501 }) });
  assert.equal(changed.status, 409);
  assert.equal(await db.collection("T_Payment").countDocuments({ ...scope, idempotencyKey: paymentKey }), 1);
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, sourceType: "PAYMENT" }), 1);

  const receiptKey = "receipt-replay-1";
  const receipt = {
    receiptDate: "2026-12-07", partyId: "CUS-1", partyName: "Synthetic Customer",
    bankCash: "BANK", receiptMode: "Cheque", chequeNo: "CHK-1", chequeDate: "2026-12-07",
    receiptAmount: 300, receiptBills: [{ trnSeries: "PR", trnNo: "1", nowAdjust: 300, discAmt: 0, remark: "" }],
  };
  const receiptHeaders = { ...headers, "Idempotency-Key": receiptKey };
  const receiptFirst = await fetch(`${base}/api/transaction/receipt`, { method: "POST", headers: receiptHeaders, body: JSON.stringify(receipt) });
  assert.equal(receiptFirst.status, 201, await receiptFirst.clone().text());
  const receiptFirstResult = await receiptFirst.json();
  const receiptReplay = await fetch(`${base}/api/transaction/receipt`, { method: "POST", headers: receiptHeaders, body: JSON.stringify(receipt) });
  assert.equal(receiptReplay.status, 200);
  const receiptChanged = await fetch(`${base}/api/transaction/receipt`, { method: "POST", headers: receiptHeaders, body: JSON.stringify({ ...receipt, receiptAmount: 301 }) });
  assert.equal(receiptChanged.status, 409);
  assert.equal(await db.collection("T_Receipt").countDocuments({ ...scope, idempotencyKey: receiptKey }), 1);
  assert.equal(await db.collection("T_Sal_Header").countDocuments({ ...scope, receiptAllocated: 300 }), 1);
  assert.equal(await db.collection("Acc_Journal").countDocuments({ ...scope, sourceType: "RECEIPT" }), 1);

  const pdcCountBeforeUpi = await db.collection("T_PDCDocket").countDocuments(scope);
  const upiReceipt = {
    receiptDate: "2026-12-08", partyId: "CUS-1", partyName: "Synthetic Customer",
    bankCash: "UPI PAYMENTS", receiptAmount: 200,
    receiptBills: [{ trnSeries: "PR", trnNo: "1", nowAdjust: 200, discAmt: 0, remark: "" }],
  };
  const upiReceiptResponse = await fetch(`${base}/api/transaction/receipt`, {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": "receipt-upi-default-1" },
    body: JSON.stringify(upiReceipt),
  });
  assert.equal(upiReceiptResponse.status, 201, await upiReceiptResponse.clone().text());
  const upiReceiptResult = await upiReceiptResponse.json();
  assert.equal(upiReceiptResult.data.receiptMode, "UPI");
  assert.equal(upiReceiptResult.data.chequeNo, "");
  assert.equal(upiReceiptResult.data.chequeDate, "");
  assert.equal(await db.collection("T_PDCDocket").countDocuments(scope), pdcCountBeforeUpi);
  const missingChequeResponse = await fetch(`${base}/api/transaction/receipt`, {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": "receipt-cheque-required-1" },
    body: JSON.stringify({
      ...upiReceipt, receiptDate: "2026-12-09", receiptMode: "Cheque",
      receiptAmount: 50,
      receiptBills: [{ trnSeries: "PR", trnNo: "1", nowAdjust: 50, discAmt: 0, remark: "" }],
    }),
  });
  assert.equal(missingChequeResponse.status, 400);

  const initialBalance = await fetch(`${base}/api/receipt/bill-balance?billSeries=PR&billNo=1`, { headers });
  assert.equal(initialBalance.status, 200);
  assert.deepEqual(await initialBalance.json(), { success: true, paidAmount: 500, pendingAmount: 750 });
  const salesListWithBalances = async () => {
    const response = await fetch(
      `${base}/api/sales/list?distributorId=${scope.distributorId}&firmId=${scope.firmId}&includeReceiptBalances=1`,
      { headers },
    );
    assert.equal(response.status, 200, await response.clone().text());
    const result = await response.json();
    return result.sales.find((sale) => sale.BillSeries === "PR" && sale.BillNo === 1);
  };
  assert.equal((await salesListWithBalances()).pendingAmount, 750);

  const editedUpiReceipt = await fetch(`${base}/api/transaction/receipt/${upiReceiptResult.data._id}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      expectedUpdatedAt: upiReceiptResult.data.updatedAt,
      receiptDate: upiReceipt.receiptDate,
      rno: upiReceiptResult.data.rno,
      billSeries: "PR",
      billNo: "1",
      partyId: "CUS-1",
      partyName: "Synthetic Customer",
      bankCash: "UPI PAYMENTS",
      receiptMode: "UPI",
      receiptAmount: 200,
      receiptBills: [{ trnSeries: "PR", trnNo: "1", nowAdjust: 150, discAmt: 0, remark: "" }],
    }),
  });
  assert.equal(editedUpiReceipt.status, 200, await editedUpiReceipt.clone().text());
  assert.equal(await db.collection("T_Sal_Header").findOne({ ...scope, BillSeries: "PR", BillNo: 1 }).then(bill => bill.receiptAllocated), 450);
  const editedBalance = await fetch(`${base}/api/receipt/bill-balance?billSeries=PR&billNo=1`, { headers });
  assert.equal(editedBalance.status, 200);
  assert.deepEqual(await editedBalance.json(), { success: true, paidAmount: 450, pendingAmount: 800 });
  assert.equal((await salesListWithBalances()).pendingAmount, 800);

  const reversedUpiReceipt = await fetch(`${base}/api/transaction/receipt/${upiReceiptResult.data._id}`, {
    method: "DELETE",
    headers,
  });
  assert.equal(reversedUpiReceipt.status, 200, await reversedUpiReceipt.clone().text());
  assert.equal(
    (await db.collection("T_Receipt").findOne({ ...scope, rno: upiReceiptResult.data.rno })).status,
    "REVERSED",
  );
  assert.equal(
    (await db.collection("T_Sal_Header").findOne({ ...scope, BillSeries: "PR", BillNo: 1 })).receiptAllocated,
    300,
  );
  const reversedBalance = await fetch(`${base}/api/receipt/bill-balance?billSeries=PR&billNo=1`, { headers });
  assert.equal(reversedBalance.status, 200);
  assert.deepEqual(await reversedBalance.json(), { success: true, paidAmount: 300, pendingAmount: 950 });
  assert.equal((await salesListWithBalances()).pendingAmount, 950);

  const fullReceiptResponse = await fetch(`${base}/api/transaction/receipt`, {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": "receipt-full-collection-1" },
    body: JSON.stringify({
      receiptDate: "2026-12-10", partyId: "CUS-1", partyName: "Synthetic Customer",
      bankCash: "UPI PAYMENTS", receiptMode: "UPI", receiptAmount: 950,
      receiptBills: [{ trnSeries: "PR", trnNo: "1", nowAdjust: 950, discAmt: 0, remark: "" }],
    }),
  });
  assert.equal(fullReceiptResponse.status, 201, await fullReceiptResponse.clone().text());
  const fullReceipt = await fullReceiptResponse.json();
  const fullyCollectedBalance = await fetch(`${base}/api/receipt/bill-balance?billSeries=PR&billNo=1`, { headers });
  assert.equal(fullyCollectedBalance.status, 200);
  assert.deepEqual(await fullyCollectedBalance.json(), { success: true, paidAmount: 1250, pendingAmount: 0 });
  assert.equal((await salesListWithBalances()).pendingAmount, 0);

  const reversedFullReceipt = await fetch(`${base}/api/transaction/receipt/${fullReceipt.data._id}`, {
    method: "DELETE",
    headers,
  });
  assert.equal(reversedFullReceipt.status, 200, await reversedFullReceipt.clone().text());
  const pendingAfterFullReceiptReversal = await fetch(`${base}/api/receipt/bill-balance?billSeries=PR&billNo=1`, { headers });
  assert.equal(pendingAfterFullReceiptReversal.status, 200);
  assert.deepEqual(await pendingAfterFullReceiptReversal.json(), { success: true, paidAmount: 300, pendingAmount: 950 });
  assert.equal((await salesListWithBalances()).pendingAmount, 950);

  console.log(JSON.stringify({
    paymentInitial: 201, paymentReplay: replay.status, paymentChanged: changed.status,
    paymentCount: 1, paymentJournalCount: 1,
    receiptInitial: 201, receiptReplay: receiptReplay.status, receiptChanged: receiptChanged.status,
    receiptCount: 3, receiptAllocation: 500, receiptJournalCount: 2,
    otherAccountSavedMode: reopenedAccount.defaultPaymentMode,
    upiReceiptMode: upiReceiptResult.data.receiptMode,
    upiChequeNo: upiReceiptResult.data.chequeNo,
    explicitChequeWithoutNumber: missingChequeResponse.status,
    roundedInvoicePendingAfter500: 750,
    editedReceiptPendingAmount: 800,
    reversedReceiptPendingAmount: 950,
    fullCollectionPending: 0,
    pendingAfterFullReceiptReversal: 950,
    receiptReversed: true,
    quotationCreatedNetAmount: quotationResult.data.header.NetAmount,
    quotationEditedNetAmount: editedQuotation.quotation.NetAmount,
  }));
} finally {
  await mongoose.disconnect().catch(() => {});
  if (api && api.exitCode === null) api.kill("SIGTERM");
  if (replica) await replica.stop({ doCleanup: true, force: true });
  if (dataDir) await rm(dataDir, { recursive: true, force: true }).catch(() => {});
}
