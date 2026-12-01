import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import createRouter from "../transaction.js";
import { renderPdcDocketPrint } from "../../src/utils/pdcDocketPrint.js";

test("PDC print loads the docket, firm and selected bank in the authenticated scope", async t => {
  const permissions = [];
  const router = createRouter({ authorizeRequest: (...args) => {
    permissions.push(args);
    return (_req, _res, next) => next();
  } });
  const route = router.stack.find(layer => layer.route?.path === "/pdc-docket/:id/print").route;
  const Firm = mongoose.models.Mas_Register || mongoose.model("Mas_Register", new mongoose.Schema({}));
  const Bank = mongoose.models.Mas_OtherAccount || mongoose.model("Mas_OtherAccount", new mongoose.Schema({}));
  const Docket = mongoose.models.T_PDCDocket;
  const id = new mongoose.Types.ObjectId().toString();
  const bankId = new mongoose.Types.ObjectId().toString();
  const auth = { distributorId: "D1", firmId: "F1" };
  const query = value => ({ select() { return this; }, lean: async () => value });
  const docketLookup = t.mock.method(Docket, "findOne", filter => {
    assert.deepEqual(filter, { ...auth, _id: id, status: { $ne: "REVERSED" } });
    return query({ _id: id, houseBankId: bankId });
  });
  const firmLookup = t.mock.method(Firm, "findOne", filter => {
    assert.deepEqual(filter, { ...auth, isActive: { $ne: false } });
    return query({ firmName: "Actual Firm", city: "Mumbai" });
  });
  t.mock.method(Bank, "findOne", filter => {
    assert.equal(filter._id, bankId);
    assert.equal(filter.distributorId, auth.distributorId);
    assert.equal(filter.firmId, auth.firmId);
    return query({ bankAccountNo: "001234" });
  });
  const response = () => ({ code: 200, status(code) { this.code = code; return this; }, set() {},
    json(value) { this.body = value; return this; } });
  const request = { auth, params: { id }, query: { firmId: "OTHER" } };
  const res = response();
  assert.ok(permissions.some(args => args.join("/") === "TRANSACTIONS/PDC_DOCKET/view"));
  await route.stack.at(-1).handle(request, res);
  assert.equal(res.code, 200);
  assert.equal(res.body.firm.firmName, "Actual Firm");
  assert.equal(res.body.bank.bankAccountNo, "001234");

  docketLookup.mock.mockImplementation(() => query(null));
  const denied = response();
  await route.stack.at(-1).handle(request, denied);
  assert.equal(denied.code, 404);
  assert.equal(firmLookup.mock.callCount(), 1);
});

test("PDC print repeats the actual firm and splits cheque rows at 50", () => {
  const cheques = Array.from({ length: 51 }, (_, index) => ({
    chequeNo: String(index).padStart(6, "0"), receiptTrnBank: "Drawee Bank", partyName: "Party > Name", amount: 100,
  }));
  const html = renderPdcDocketPrint({
    docket: { docSeries: "PDC", docVNo: 5, totalAmount: 5100, cheques },
    firm: { firmCode: "F1", firmName: "Firm & Co", city: "Mumbai", gstNo: "GST123" },
    bank: { bankAccountNo: "001234", ifscCode: "TEST0000123" },
  });
  const pages = html.split('<section class="sheet">').slice(1);
  assert.deepEqual(pages.map(page => (page.match(/class="cheque-row"/g) || []).length), [50, 1]);
  assert.match(pages[0], /class="compact-table"/);
  assert.match(pages[1], /class="spacious-table"/);
  assert.ok(pages.every(page => page.includes("F1 - Firm &amp; Co") && page.includes("GST123")));
  assert.match(html, /A4 portrait/);
  assert.match(html, /000001/);
  assert.match(html, /Drawee Bank/);
  assert.match(html, /Party &gt; Name/);
  assert.match(html, /001234/);
  assert.equal((html.match(/Docket Total/g) || []).length, 1);
});
