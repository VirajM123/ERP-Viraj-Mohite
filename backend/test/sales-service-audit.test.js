import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import createServiceRouter, { Service, SalesService } from "../service.js";
import { AuditEvent } from "../audit.js";

const id = "507f1f77bcf86cd799439012";
const partyId = "507f1f77bcf86cd799439011";
const scope = { distributorId: "D", firmId: "F", userId: "U" };

function setup(t, { failAudit = false } = {}) {
  let stored = { _id: id, ...scope, isActive: true, voucherSeries: "SS", voucherNo: 7, netAmount: 50 };
  let pending, audit, ended = false, auditSession;
  const session = {
    async withTransaction(callback) {
      pending = structuredClone(stored);
      await callback();
      stored = pending;
    },
    async endSession() { ended = true; },
  };
  const document = (row) => ({
    ...structuredClone(row),
    toObject() { const { toObject, save, ...data } = this; return structuredClone(data); },
    async save(options) { assert.equal(options.session, session); pending = this.toObject(); },
  });
  t.mock.method(mongoose, "startSession", async () => session);
  t.mock.method(mongoose.connection, "collection", (name) => ({
    async findOne(filter, options) {
      assert.equal(options.session, session);
      assert.equal(filter.firmId, "F");
      if (name === "Mas_Account") return { _id: partyId, accountCode: "C1", accountName: "Customer", state: "MH" };
      if (name === "Mas_Register") return { state: "MH" };
      throw new Error(`Unexpected collection ${name}`);
    },
  }));
  t.mock.method(Service, "find", () => ({ session(value) { assert.equal(value, session); return this; }, lean: async () => [{ _id: id, serviceCode: "S1", serviceName: "Service", gstPercent: 0 }] }));
  t.mock.method(SalesService, "findOne", (filter) => ({
    sort() { return this; }, session(value) { assert.equal(value, session); return this; },
    async lean() { return stored; },
    then(resolve, reject) { return Promise.resolve(filter._id && stored ? document(stored) : null).then(resolve, reject); },
  }));
  t.mock.method(SalesService, "create", async ([row], options) => {
    assert.equal(options.session, session);
    pending = { ...row, _id: id, isActive: true };
    return [document(pending)];
  });
  t.mock.method(AuditEvent, "create", async ([event], options) => {
    auditSession = options.session;
    if (failAudit) throw new Error("audit unavailable");
    audit = event;
  });
  const router = createServiceRouter({ authorizeRequest: () => (_req, _res, next) => next() });
  const invoke = async (method) => {
    const path = method === "post" ? "/sales-services" : "/sales-services/:id";
    const route = router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]).route;
    const handler = route.stack.at(-1).handle;
    const req = { auth: scope, security: scope, headers: {}, params: { id }, query: {}, body: {
      ...scope, _desktopImport: true, voucherNo: 7, voucherDate: "2026-11-30", partyId,
      items: [{ serviceId: id, amount: 100 }],
    } };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await handler(req, res);
    return res;
  };
  return { invoke, stored: () => stored, audit: () => audit, auditSession: () => auditSession, ended: () => ended, session };
}

for (const [method, action] of [["post", "CREATE"], ["put", "UPDATE"], ["delete", "DELETE"]]) {
  test(`sales service ${method} writes an audit event in the voucher transaction`, async (t) => {
    const h = setup(t);
    const res = await h.invoke(method);
    assert.equal(res.body.success, true);
    assert.equal(h.audit().action, action);
    assert.equal(h.audit().firmId, "F");
    assert.equal(h.auditSession(), h.session);
    assert.equal(h.ended(), true);
    if (method === "delete") assert.equal(h.stored().isActive, false);
    else assert.equal(h.stored().netAmount, 100);
    if (method !== "post") assert.equal(h.audit().before.netAmount, 50);
  });
  test(`sales service ${method} does not commit when audit creation fails`, async (t) => {
    const h = setup(t, { failAudit: true });
    const before = structuredClone(h.stored());
    const res = await h.invoke(method);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(h.stored(), before);
    assert.equal(h.ended(), true);
  });
}
