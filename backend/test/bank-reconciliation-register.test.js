import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import createRouter from "../transaction.js";
import { ChequeInstrument, BankReconciliationMatch, BankStatementLine } from "../bankReconciliationModels.js";

const security = { authorizeRequest: () => (_req, _res, next) => next() };
const handler = path => createRouter(security).stack.find(layer => layer.route?.path === path).route.stack.at(-1).handle;
const query = value => ({ select() { return this; }, sort() { return this; }, limit() { return this; }, async lean() { return value; } });
const response = () => ({ statusCode: 200, status(n) { this.statusCode = n; return this; }, set() { return this; }, json(body) { this.body = body; return this; } });

test("bank register scopes every lookup to the authenticated firm and marks unlinked receipts unverified", async t => {
  const register = handler("/bank-reconciliation/register");
  const Receipt = mongoose.models.T_Receipt;
  const receiptId = new mongoose.Types.ObjectId();
  const filters = [];
  t.mock.method(Receipt, "find", filter => { filters.push(filter); return query([{ _id: receiptId, chequeNo: "123", receiptAmount: 10 }]); });
  t.mock.method(ChequeInstrument, "find", filter => { filters.push(filter); return query([]); });
  t.mock.method(BankReconciliationMatch, "find", filter => { filters.push(filter); return query([]); });
  t.mock.method(BankStatementLine, "find", filter => { filters.push(filter); return query([]); });
  const res = response();
  await register({ auth: { distributorId: "D1", firmId: "F1" }, query: { bank: "Bank A" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data[0].status, "LEGACY_UNVERIFIED");
  assert.equal(res.body.data[0].history.length, 0);
  assert.ok(filters.every(filter => filter.distributorId === "D1" && filter.firmId === "F1"));
  assert.equal(filters[0].bankCash, "Bank A");
});

test("bank register requires an explicit bank", async () => {
  const res = response();
  await handler("/bank-reconciliation/register")({ auth: { distributorId: "D1", firmId: "F1" }, query: {} }, res);
  assert.equal(res.statusCode, 400);
});

test("bank register resolves docket numbers only from the authenticated firm's linked docket", async t => {
  const register = handler("/bank-reconciliation/register");
  const Receipt = mongoose.models.T_Receipt;
  const Docket = mongoose.models.T_PDCDocket;
  const receiptId = new mongoose.Types.ObjectId(), docketId = new mongoose.Types.ObjectId();
  let docketFilter;
  t.mock.method(Receipt, "find", () => query([{ _id: receiptId, chequeNo: "123", receiptAmount: 10, pdcDocketId: String(docketId) }]));
  t.mock.method(ChequeInstrument, "find", () => query([]));
  t.mock.method(BankReconciliationMatch, "find", () => query([]));
  t.mock.method(BankStatementLine, "find", () => query([]));
  t.mock.method(Docket, "find", filter => { docketFilter = filter; return query([{ _id: docketId, docSeries: "PDC", docVNo: 45, status: "ACTIVE" }]); });
  const res = response();
  await register({ auth: { distributorId: "D1", firmId: "F1" }, query: { bank: "Bank A" } }, res);
  assert.equal(res.body.data[0].docketNumber, "PDC-45");
  assert.equal(docketFilter.distributorId, "D1");
  assert.equal(docketFilter.firmId, "F1");
});
