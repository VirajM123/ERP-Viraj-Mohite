import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import createRouter from "../transaction.js";
import { ChequeInstrument } from "../bankReconciliationModels.js";

const security = { authorizeRequest: () => (_req, _res, next) => next() };
const query = value => ({ select() { return this; }, sort() { return this; }, async lean() { return value; } });

test("PDC lookup includes date boundaries, bank codes and unverified receipts while excluding progressed cheques", async t => {
  const handler = createRouter(security).stack.find(layer => layer.route?.path === "/pdc-docket/eligible-cheques").route.stack.at(-1).handle;
  const Receipt = mongoose.models.T_Receipt;
  const bankId = new mongoose.Types.ObjectId();
  const ids = Array.from({ length: 5 }, () => new mongoose.Types.ObjectId());
  const receipts = [
    { _id: ids[0], bankCash: "BNK1", chequeNo: "1", chequeDate: "01/11/2026", drawerBankName: "Other", rno: 1 },
    { _id: ids[1], bankCash: "Main Bank", chequeNo: "2", chequeDate: "2026-11-30T12:00:00Z", rno: 2 },
    { _id: ids[2], bankCash: "BNK1", chequeNo: "3", chequeDate: "2026-11-12", rno: 3 },
    { _id: ids[3], bankCash: "BNK1", chequeNo: "4", chequeDate: "2026-12-01", rno: 4 },
    { _id: ids[4], bankCash: "BNK1", chequeNo: "5", chequeDate: "2026-11-13", rno: 5 },
  ];
  const filters = [];
  t.mock.method(mongoose.connection, "collection", name => ({
    find(filter) {
      assert.equal(name, "Mas_OtherAccount");
      filters.push(filter);
      return { limit() { return this; }, toArray: async () => [{ _id: bankId, accountName: "Main Bank", accountCode: "BNK1" }] };
    },
  }));
  t.mock.method(Receipt, "find", filter => { filters.push(filter); assert.ok(filter.bankCash.$in.some(pattern => pattern.test("BNK1"))); return query(receipts); });
  t.mock.method(ChequeInstrument, "find", filter => { filters.push(filter); return query([
    { _id: new mongoose.Types.ObjectId(), sourceReceiptId: ids[0], status: "HELD", currentDocketId: null, houseBankAccountId: String(bankId) },
    { _id: new mongoose.Types.ObjectId(), sourceReceiptId: ids[2], status: "PRESENTED" },
    { _id: new mongoose.Types.ObjectId(), sourceReceiptId: ids[4], status: "LEGACY_UNVERIFIED" },
  ]); });
  const res = { statusCode: 200, status(n) { this.statusCode = n; return this; }, set() { return this; }, json(body) { this.body = body; return this; } };
  await handler({ auth: { distributorId: "D", firmId: "F", userId: "operator" }, query: { houseBank: "Main Bank", fromDate: "2026-11-01", toDate: "2026-11-30", clearingType: "ALL" } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.data.map(row => row.chequeNo), ["1", "5", "2"]);
  assert.deepEqual(res.body.data.map(row => row.selectable), [true, false, false]);
  assert.ok(filters.every(filter => filter.distributorId === "D" && filter.firmId === "F"));
});
