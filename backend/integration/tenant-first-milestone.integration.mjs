import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (url, child, timeoutMs = 30_000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`API process exited with code ${child.exitCode}`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${url}`);
};

let mongod;
let api;

try {
  mongod = await MongoMemoryServer.create({
    instance: { ip: "127.0.0.1", port: 27991, dbName: "erp_phase2_disposable" },
  });

  const uri = "mongodb://127.0.0.1:27991/erp_phase2_disposable";
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5_000 });
  const db = mongoose.connection.db;
  const password = "SyntheticPhase2Tenant1!";
  const now = new Date();

  await db.collection("Mas_Register").deleteMany({ userName: { $regex: "^PHASE2-" } });
  await db.collection("T_Sal_Header").deleteMany({ BillSeries: { $regex: "^PHASE2-" } });
  await db.collection("Mas_User").deleteMany({ userName: { $regex: "^PHASE2-" } });
  await db.collection("Mas_Register").insertOne({
    userName: "PHASE2-ADMIN-A",
    password: await hashPassword(password),
    distributorId: "DIST-A",
    firmId: "FIRM-A1",
    firmCode: "A1",
    firmName: "Synthetic Firm A1",
    role: "DISTRIBUTOR_ADMIN",
    isActive: true,
    sessionVersion: 0,
    createdAt: now,
    updatedAt: now,
  });
  await db.collection("Mas_Register").insertOne({
    userName: "PHASE2-DISABLED-A",
    password: await hashPassword(password),
    distributorId: "DIST-A",
    firmId: "FIRM-A1",
    firmCode: "A1-DIS",
    firmName: "Synthetic Disabled Firm",
    role: "DISTRIBUTOR_ADMIN",
    isActive: false,
    sessionVersion: 0,
  });
  await db.collection("Mas_User").insertOne({
    userName: "PHASE2-USER-A1",
    userId: "PHASE2-USER-A1",
    password: await hashPassword(password),
    distributorId: "DIST-A",
    firmId: "FIRM-A1",
    firmName: "Synthetic Firm A1",
    role: "USER",
    isActive: true,
    sessionVersion: 0,
  });
  await db.collection("Mas_SecuritySetup").insertOne({
    distributorId: "DIST-A",
    firmId: "FIRM-A1",
    userId: "PHASE2-USER-A1",
    isActive: true,
    permissions: {},
  });

  await db.collection("T_Sal_Header").insertMany([
    {
      _id: new mongoose.Types.ObjectId(),
      distributorId: "DIST-A",
      firmId: "FIRM-A2",
      BillSeries: "PHASE2-A2",
      BillNo: 1001,
      isActive: true,
      items: [],
    },
    {
      _id: new mongoose.Types.ObjectId(),
      distributorId: "DIST-A",
      firmId: "FIRM-A1",
      BillSeries: "PHASE2-A",
      BillNo: 1001,
      BillDate: "2026-12-05",
      isActive: true,
      items: [],
    },
    {
      _id: new mongoose.Types.ObjectId(),
      distributorId: "DIST-B",
      firmId: "FIRM-B1",
      BillSeries: "PHASE2-B",
      BillNo: 1001,
      BillDate: "2026-12-05",
      isActive: true,
      items: [],
    },
  ]);

  const ownBill = await db.collection("T_Sal_Header").findOne({ distributorId: "DIST-A", firmId: "FIRM-A1" });
  const crossFirmBill = await db.collection("T_Sal_Header").findOne({ distributorId: "DIST-A", firmId: "FIRM-A2" });
  const otherBill = await db.collection("T_Sal_Header").findOne({ distributorId: "DIST-B", firmId: "FIRM-B1" });

  api = spawn(process.execPath, ["server.js"], {
    cwd: "D:\\ERP-Viraj-Mohite\\backend",
    env: {
      ...process.env,
      MONGODB_URI: uri,
      DISPOSABLE_MONGODB_URI: uri,
      JWT_SECRET: "synthetic-local-only-secret-at-least-32-characters",
      CORS_ORIGINS: "http://127.0.0.1:5187",
      PORT: "5101",
      BCRYPT_ONLY: "true",
      NODE_ENV: "development",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  api.stderr?.on("data", (chunk) => process.stderr.write(chunk));
  api.stdout?.on("data", (chunk) => process.stdout.write(chunk));

  await waitFor("http://127.0.0.1:5101/health/live", api);

  const loginResponse = await fetch("http://127.0.0.1:5101/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      userName: "PHASE2-ADMIN-A",
      password,
      firmId: "FIRM-A1",
    }),
  });
  assert.equal(loginResponse.status, 200);
  const login = await loginResponse.json();
  assert.ok(login.token);
  const userLoginResponse = await fetch("http://127.0.0.1:5101/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "PHASE2-USER-A1", password, firmId: "FIRM-A1" }),
  });
  assert.equal(userLoginResponse.status, 200);
  const userLogin = await userLoginResponse.json();
  assert.ok(userLogin.token);

  const unauthenticatedResponse = await fetch(`http://127.0.0.1:5101/api/sales/bill?billId=${ownBill._id}`);
  assert.equal(unauthenticatedResponse.status, 401);

  const ownResponse = await fetch(`http://127.0.0.1:5101/api/sales/bill?billId=${ownBill._id}`, {
    headers: { authorization: `Bearer ${login.token}` },
  });
  assert.equal(ownResponse.status, 200);

  const crossResponse = await fetch(`http://127.0.0.1:5101/api/sales/bill?billId=${otherBill._id}`, {
    headers: { authorization: `Bearer ${login.token}` },
  });
  assert.ok([403, 404].includes(crossResponse.status));
  const crossFirmResponse = await fetch(`http://127.0.0.1:5101/api/sales/bill?billId=${crossFirmBill._id}`, {
    headers: { authorization: `Bearer ${login.token}` },
  });
  assert.ok([403, 404].includes(crossFirmResponse.status));
  const deniedUserResponse = await fetch(`http://127.0.0.1:5101/api/sales/bill?billId=${ownBill._id}`, {
    headers: { authorization: `Bearer ${userLogin.token}` },
  });
  assert.equal(deniedUserResponse.status, 403);
  const disabledLoginResponse = await fetch("http://127.0.0.1:5101/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "PHASE2-DISABLED-A", password, firmId: "FIRM-A1" }),
  });
  assert.equal(disabledLoginResponse.status, 401);

  const firmCountBefore = await db.collection("Mas_Register").countDocuments({ firmCode: "PHASE2-INJECTION" });
  const propertyResponse = await fetch("http://127.0.0.1:5101/api/firms", {
    method: "POST",
    headers: { authorization: `Bearer ${login.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      firmCode: "PHASE2-INJECTION",
      firmName: "Synthetic Cross-Tenant Injection",
      distributorId: "DIST-B",
      firmId: "FIRM-B1",
    }),
  });
  assert.equal(propertyResponse.status, 403);
  const firmCountAfter = await db.collection("Mas_Register").countDocuments({ firmCode: "PHASE2-INJECTION" });
  assert.equal(firmCountAfter, firmCountBefore);
  assert.equal((await ownResponse.json()).bill?._id, String(ownBill._id));

  console.log(JSON.stringify({
    authorizedOwnBillStatus: 200,
    unauthorizedCrossDistributorStatus: crossResponse.status,
    unauthorizedCrossFirmStatus: crossFirmResponse.status,
    unauthenticatedStatus: unauthenticatedResponse.status,
    permissionDeniedUserStatus: deniedUserResponse.status,
    disabledUserStatus: disabledLoginResponse.status,
    propertyManipulationStatus: propertyResponse.status,
    propertyWriteCountDelta: firmCountAfter - firmCountBefore,
    ownObjectReturned: true,
    crossDistributorObjectReturned: false,
  }));
} finally {
  await mongoose.disconnect().catch(() => {});
  if (api && api.exitCode === null) api.kill("SIGTERM");
  if (mongod) await mongod.stop();
}
