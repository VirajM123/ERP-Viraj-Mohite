// Starts the real server on a disposable in-memory replica set. It runs outside
// backend/ and is given its own database address, so backend/.env is never read.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import XLSX from "xlsx";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

const backend = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const freePort = async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
};

// Every month open except the listed ones.
export const periodControl = (scope, closed = []) => {
  const periods = [];
  for (let year = 2025, month = 4; !(year === 2028 && month === 4); month === 12 ? (year += 1, month = 1) : month += 1) {
    const id = `${year}-${String(month).padStart(2, "0")}`; const start = month >= 4 ? year : year - 1;
    periods.push({ id, startDate: `${id}-01`, endDate: `${id}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`, financialYear: `${start}-${String(start + 1).slice(-2)}`, status: closed.includes(id) ? "CLOSED" : "OPEN" });
  }
  return { ...scope, requests: [], policyVersion: 1, configurationState: "CONFIGURED", timezone: "Asia/Kolkata", coverageStart: "2025-04-01", coverageEnd: "2028-03-31", revision: 1, periods };
};

/**
 * An edit sends back the version it opened, as the entry screens do. A check of
 * a stale or missing version sets expectedUpdatedAt itself.
 */
const EDITED = { "/transaction/receipt/": "T_Receipt", "/transaction/payment/": "T_Payment", "/transaction/contra/": "T_Contra", "/p0/journal-voucher/": "T_JournalVoucher" };
export async function withOpenedVersion(db, method, route, body) {
  const prefix = method === "PUT" && body && !Object.hasOwn(body, "expectedUpdatedAt") && Object.keys(EDITED).find((start) => route.startsWith(start));
  const id = prefix && route.slice(prefix.length);
  if (!prefix || !mongoose.isObjectIdOrHexString(id)) return body;
  const saved = await db.collection(EDITED[prefix]).findOne({ _id: new mongoose.Types.ObjectId(id) });
  return { ...body, expectedUpdatedAt: saved?.updatedAt?.toISOString() ?? "" };
}

/**
 * users: { key: { distributorId, firmId, role?, permissions? } }. A user with
 * permissions is an ordinary firm user; the others are distributor admins.
 */
export async function startDisposableApi(t, { name, users, seed }) {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, ip: "127.0.0.1", storageEngine: "wiredTiger" } });
  const uri = replica.getUri(name);
  let api; let log = "";
  t.after(async () => { api?.kill(); await mongoose.disconnect(); await replica.stop(); });
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1/);
  await mongoose.connect(uri);
  const { db } = mongoose.connection;
  const password = "SyntheticLedger9!"; const passwordHash = await hashPassword(password);
  for (const [key, { permissions, ...scope }] of Object.entries(users)) {
    const _id = new mongoose.Types.ObjectId();
    const common = { _id, ...scope, userName: `user-${key}`, password: passwordHash, firmName: `Synthetic ${key}`, isActive: true, sessionVersion: 0 };
    if (!permissions) await db.collection("Mas_Register").insertOne({ ...common, firmCode: key, role: "DISTRIBUTOR_ADMIN" });
    else {
      await db.collection("Mas_User").insertOne({ ...common, role: "USER" });
      await db.collection("Mas_SecuritySetup").insertOne({ distributorId: scope.distributorId, firmId: scope.firmId, userId: common.userName, isActive: true, permissions });
    }
  }
  await seed(db);
  const port = await freePort(); const base = `http://127.0.0.1:${port}/api`;
  api = spawn(process.execPath, [path.join(backend, "server.js")], {
    cwd: tmpdir(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, MONGODB_URI: uri, DISPOSABLE_MONGODB_URI: uri, PORT: String(port), DESKTOP_IMPORT_INTERNAL_API_URL: base, JWT_SECRET: "synthetic-ledger-secret-at-least-32-xx", CORS_ORIGINS: "http://127.0.0.1:1", NODE_ENV: "test", BCRYPT_ONLY: "true", AUTH_RATE_LIMIT: "1000", API_RATE_LIMIT: "100000" },
  });
  for (const stream of [api.stdout, api.stderr]) stream.on("data", (chunk) => { log = (log + chunk).slice(-6000); });
  for (let i = 0; i < 400; i += 1) {
    if (await fetch(`http://127.0.0.1:${port}/health/ready`).then((r) => r.ok).catch(() => false)) break;
    await sleep(150);
  }
  const auth = {};
  for (const [key, scope] of Object.entries(users)) {
    const login = await (await fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userName: `user-${key}`, password, firmId: scope.firmId }) })).json();
    assert.ok(login.token, `login ${key} failed: ${JSON.stringify(login)} ${log}`);
    auth[key] = { authorization: `Bearer ${login.token}` };
  }
  const first = Object.keys(users)[0]; let sequence = 0;
  const call = async (method, route, body, { user = first, key = `check-request-${++sequence}-000000`, grant = "" } = {}) => {
    // grant: the import type whose server-issued grant this request carries.
    const granted = grant ? (await call("POST", "/desktop-import/grant", { entryType: grant }, { user })).json.grant : "";
    const response = await fetch(base + route, { method, headers: { ...auth[user], "content-type": "application/json", ...(granted ? { "X-Desktop-Import-Grant": granted } : {}), ...(key && method !== "GET" ? { "Idempotency-Key": key } : {}) }, body: body && JSON.stringify(await withOpenedVersion(db, method, route, body)) });
    const json = await response.json().catch(() => ({}));
    return { status: response.status, data: json.data, id: json.data?._id, message: json.message, json };
  };
  const ok = async (...args) => {
    const result = await call(...args);
    assert.ok([200, 201].includes(result.status), `${args[0]} ${args[1]}: ${result.status} ${result.message} ${log}`);
    return result;
  };
  const upload = async (fileName, payloads, user = first) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(payloads.map((row) => ({ "ERP Payload JSON": JSON.stringify(row) }))), "Data");
    const form = new FormData();
    form.append("excel", new Blob([XLSX.write(book, { type: "buffer", bookType: "xlsx" })]), fileName);
    const response = await fetch(`${base}/desktop-import/upload-excel`, { method: "POST", headers: auth[user], body: form });
    const answer = await response.json();
    if (!answer.job?.id) return { status: response.status, message: answer.message };
    const route = `/desktop-import/jobs/${answer.job.id}`;
    const settled = async () => {
      for (let i = 0; i < 200; i += 1) {
        const state = (await call("GET", route, undefined, { user })).json.job.import;
        if (state && !["queued", "running", "rolling_back"].includes(state.status)) return state;
        await sleep(100);
      }
      throw new Error("Import did not finish");
    };
    const step = (suffix, body) => async () => { assert.equal((await call("POST", route + suffix, body, { user })).status, 202); return settled(); };
    return {
      status: response.status,
      preflight: async () => (await call("POST", `${route}/preflight`, { fileIds: [] }, { user })).json.preflight,
      run: step("/import", { fileIds: [] }), retry: step("/import/retry"), undo: step("/import/rollback"),
    };
  };
  return { db, base, auth, call, ok, upload, log: () => log };
}
