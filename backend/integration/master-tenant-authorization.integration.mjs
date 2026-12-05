import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import mongoose from "mongoose";
import { writeFile, mkdir } from "node:fs/promises";
import jwt from "jsonwebtoken";
import { MongoMemoryServer } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (url, child) => {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`API process exited with code ${child.exitCode}`);
    try { const response = await fetch(url); if (response.ok) return; } catch {}
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${url}`);
};

let mongod;
let api;
const scenarios = [];

try {
  mongod = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1", port: 27991, dbName: "erp_phase21_disposable" } });
  const uri = "mongodb://127.0.0.1:27991/erp_phase21_disposable";
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;
  const password = "SyntheticMasterPhase21!";
  const passwordHash = await hashPassword(password);
  const now = new Date();

  await db.collection("Mas_Register").deleteMany({ userName: { $regex: "^P21-" } });
  await db.collection("Mas_User").deleteMany({ userName: { $regex: "^P21-" } });
  await db.collection("Mas_SecuritySetup").deleteMany({ userId: { $regex: "^P21-" } });

  await db.collection("Mas_Register").insertOne({
    userName: "P21-ADMIN-A", password: passwordHash, distributorId: "DIST-A", firmId: "FIRM-A1",
    firmCode: "A1", firmName: "Synthetic Firm A1", role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0,
  });
  await db.collection("Mas_Register").insertOne({
    userName: "P21-DISABLED-A", password: passwordHash, distributorId: "DIST-A", firmId: "FIRM-A1",
    firmCode: "A1-DIS", firmName: "Synthetic Disabled Firm", role: "DISTRIBUTOR_ADMIN", isActive: false, sessionVersion: 0,
  });
  await db.collection("Mas_User").insertOne({
    userName: "P21-USER-A", userId: "P21-USER-A", password: passwordHash, distributorId: "DIST-A",
    firmId: "FIRM-A1", firmName: "Synthetic Firm A1", role: "USER", isActive: true, sessionVersion: 0,
  });
  await db.collection("Mas_SecuritySetup").insertOne({
    distributorId: "DIST-A", firmId: "FIRM-A1", userId: "P21-USER-A", userName: "P21-USER-A",
    role: "USER", isActive: true, permissions: {},
  });

  const groups = db.collection("Mas_Group");
  await groups.insertMany([
    { groupCode: "SHARED", groupName: "A1 GROUP SECRET", distributorId: "DIST-A", firmId: "FIRM-A1", isActive: true, createdAt: now },
    { groupCode: "SHARED", groupName: "A2 GROUP SECRET", distributorId: "DIST-A", firmId: "FIRM-A2", isActive: true, createdAt: now },
    { groupCode: "SHARED", groupName: "B1 GROUP SECRET", distributorId: "DIST-B", firmId: "FIRM-B1", isActive: true, createdAt: now },
  ]);

  const groupsA = await groups.find({ distributorId: "DIST-A", firmId: "FIRM-A1" }).toArray();
  const groupsB = await groups.find({ distributorId: "DIST-B", firmId: "FIRM-B1" }).toArray();
  const ownGroupId = groupsA[0]._id;
  const otherGroupId = groupsB[0]._id;

  const insertM = async (name, rows) => {
    await db.collection(name).deleteMany({ distributorId: { $in: ["DIST-A", "DIST-B"] } });
    if (rows?.length) await db.collection(name).insertMany(rows);
  };
  await insertM("Mas_Category", [
    { categoryCode:"SHARED", categoryName:"A1 CATEGORY", distributorId:"DIST-A", firmId:"FIRM-A1", isActive:true },
    { categoryCode:"SHARED", categoryName:"B1 CATEGORY", distributorId:"DIST-B", firmId:"FIRM-B1", isActive:true },
  ]);
  await insertM("Mas_Product", [
    { productCode:"SHARED", productName:"A1 PRODUCT", distributorId:"DIST-A", firmId:"FIRM-A1", isActive:true },
    { productCode:"SHARED", productName:"B1 PRODUCT", distributorId:"DIST-B", firmId:"FIRM-B1", isActive:true },
  ]);
  await insertM("Mas_Account", [
    { accountCode:"SHARED", accountName:"A1 ACCOUNT", distributorId:"DIST-A", firmId:"FIRM-A1", isActive:true },
    { accountCode:"SHARED", accountName:"B1 ACCOUNT", distributorId:"DIST-B", firmId:"FIRM-B1", isActive:true },
  ]);
  await insertM("Mas_Company", [
    { companyCode:"SHARED", companyName:"A1 COMPANY", distributorId:"DIST-A", firmId:"FIRM-A1", isActive:true },
    { companyCode:"SHARED", companyName:"B1 COMPANY", distributorId:"DIST-B", firmId:"FIRM-B1", isActive:true },
  ]);
  await insertM("Mas_Area", [
    { areaCode:"SHARED", areaName:"A1 AREA", distributorId:"DIST-A", firmId:"FIRM-A1", isActive:true },
    { areaCode:"SHARED", areaName:"B1 AREA", distributorId:"DIST-B", firmId:"FIRM-B1", isActive:true },
  ]);
  await insertM("Mas_Godown", [
    { godownCode:"SHARED", godownName:"A1 GODOWN", distributorId:"DIST-A", firmId:"FIRM-A1", isActive:true },
    { godownCode:"SHARED", godownName:"B1 GODOWN", distributorId:"DIST-B", firmId:"FIRM-B1", isActive:true },
  ]);
  await insertM("Mas_Salesman", [
    { salesmanCode:"SHARED", salesmanName:"A1 SALESMAN", distributorId:"DIST-A", firmId:"FIRM-A1", isActive:true },
    { salesmanCode:"SHARED", salesmanName:"B1 SALESMAN", distributorId:"DIST-B", firmId:"FIRM-B1", isActive:true },
  ]);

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

  await waitFor("http://127.0.0.1:5101/health/live", api);

  const login = async (userName) => {
    const response = await fetch("http://127.0.0.1:5101/api/login", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ userName, password, firmId: "FIRM-A1" }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).token;
  };
  const adminToken = await login("P21-ADMIN-A");
  const userToken = await login("P21-USER-A");

  const request = async (method, path, token, body, query = "") => {
    const response = await fetch(`http://127.0.0.1:5101${path}${query}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = { text }; }
    return { status: response.status, body: parsed };
  };

  const recordScenario = (id, route, method, role, type, expected, actual, leaked, dbDelta) => {
    const authorizedMutation = ["authorized-create", "authorized-update"].includes(type);
    const dbExpected = authorizedMutation ? dbDelta >= 1 : dbDelta === 0;
    const mountedTemplate = route.replace(/\/[a-f\d]{24}(?=\/|$)/gi, "/:id");
    const routeId = `M-${method}-${mountedTemplate}`;
    scenarios.push({ scenarioId:id, routeId, method, fullyMountedRoute:mountedTemplate, fixtureRequestPath:route, role, scenarioType:type,
      expectedStatus:expected, actualStatus:actual.status, status:actual.status === expected && !leaked && dbExpected ? "PASS" : "FAIL",
      responseLeakage:leaked, databaseComparison:`delta=${dbDelta}` });
  };

  const aGroups = await request("GET", "/api/groups", adminToken, undefined, "?distributorId=DIST-A&firmId=FIRM-A1");
  const leakedCrossTenant = JSON.stringify(aGroups.body).includes("A2 GROUP SECRET") || JSON.stringify(aGroups.body).includes("B1 GROUP SECRET");
  recordScenario("P21-GROUP-LIST-A", "/api/groups", "GET", "DISTRIBUTOR_ADMIN", "authorized-read", 200, aGroups, leakedCrossTenant, 0);

  const crossQuery = await request("GET", "/api/groups", adminToken, undefined, "?distributorId=DIST-B&firmId=FIRM-B1");
  recordScenario("P21-GROUP-CROSS-TENANT", "/api/groups", "GET", "DISTRIBUTOR_ADMIN", "cross-distributor-read", 403, crossQuery, false, 0);

  const unauth = await request("GET", "/api/groups", null, undefined, "?distributorId=DIST-A&firmId=FIRM-A1");
  recordScenario("P21-GROUP-UNAUTH", "/api/groups", "GET", "UNAUTHENTICATED", "unauthenticated-read", 401, unauth, false, 0);

  const noPermission = await request("GET", "/api/groups", userToken, undefined, "?distributorId=DIST-A&firmId=FIRM-A1");
  recordScenario("P21-GROUP-NOPERM", "/api/groups", "GET", "USER", "no-permission-read", 403, noPermission, false, 0);

  const beforeOther = await groups.findOne({ _id: otherGroupId });
  const crossUpdate = await request("PUT", `/api/groups/${otherGroupId}`, adminToken, { code:"SHARED", name:"TAMPERED", description:"unauthorized" });
  const afterOther = await groups.findOne({ _id: otherGroupId });
  recordScenario("P21-GROUP-CROSS-UPDATE", `/api/groups/${otherGroupId}`, "PUT", "DISTRIBUTOR_ADMIN", "cross-distributor-object-update", 404, crossUpdate,
    false, JSON.stringify(beforeOther) === JSON.stringify(afterOther) ? 0 : 1);

  const countBefore = await groups.countDocuments({ distributorId:"DIST-A", firmId:"FIRM-A1", groupCode:"INJECTED" });
  const propertyCreate = await request("POST", "/api/groups", adminToken, {
    distributorId:"DIST-B", firmId:"FIRM-B1", firmName:"Wrong Firm", code:"INJECTED", name:"Injected"
  });
  const countAfter = await groups.countDocuments({ distributorId:"DIST-A", firmId:"FIRM-A1", groupCode:"INJECTED" });
  recordScenario("P21-GROUP-PROPERTY-CREATE", "/api/groups", "POST", "DISTRIBUTOR_ADMIN", "protected-property-create", 403, propertyCreate,
    false, countAfter - countBefore);

  const ownProductBefore = await db.collection("Mas_Product").findOne({ distributorId:"DIST-A", firmId:"FIRM-A1", productCode:"SHARED" });
  const ownLookup = await request("GET", "/api/products/lookup", adminToken, undefined, "?distributorId=DIST-A&firmId=FIRM-A1&q=SHARED");
  const ownLeak = JSON.stringify(ownLookup.body).includes("B1 PRODUCT");
  recordScenario("P21-PRODUCT-LOOKUP-A", "/api/products/lookup", "GET", "DISTRIBUTOR_ADMIN", "authorized-search", 200, ownLookup, ownLeak, 0);

  const productCrossUpdate = await db.collection("Mas_Product").findOne({ distributorId:"DIST-B", firmId:"FIRM-B1", productCode:"SHARED" });
  const beforeProduct = await db.collection("Mas_Product").findOne({ _id:productCrossUpdate._id });
  const productUpdate = await request("PUT", `/api/products/${productCrossUpdate._id}`, adminToken, { code:"SHARED", name:"TAMPERED", distributorId:"DIST-A", firmId:"FIRM-A1" });
  const afterProduct = await db.collection("Mas_Product").findOne({ _id:productCrossUpdate._id });
  recordScenario("P21-PRODUCT-CROSS-UPDATE", `/api/products/${productCrossUpdate._id}`, "PUT", "DISTRIBUTOR_ADMIN", "cross-distributor-object-update", 404, productUpdate,
    false, JSON.stringify(beforeProduct) === JSON.stringify(afterProduct) ? 0 : 1);

  const accountLookup = await request("GET", "/api/accounts/lookup", adminToken, undefined, "?distributorId=DIST-A&firmId=FIRM-A1&q=SHARED");
  recordScenario("P21-ACCOUNT-LOOKUP-A", "/api/accounts/lookup", "GET", "DISTRIBUTOR_ADMIN", "authorized-search", 200, accountLookup,
    JSON.stringify(accountLookup.body).includes("B1 ACCOUNT"), 0);

  const categoryList = await request("GET", "/api/categories", adminToken, undefined, "?distributorId=DIST-A&firmId=FIRM-A1");
  recordScenario("P21-CATEGORY-LIST-A", "/api/categories", "GET", "DISTRIBUTOR_ADMIN", "authorized-list", 200, categoryList,
    JSON.stringify(categoryList.body).includes("B1 CATEGORY"), 0);

  const companyList = await request("GET", "/api/companies", adminToken, undefined, "?distributorId=DIST-A&firmId=FIRM-A1");
  recordScenario("P21-COMPANY-LIST-A", "/api/companies", "GET", "DISTRIBUTOR_ADMIN", "authorized-list", 200, companyList,
    JSON.stringify(companyList.body).includes("B1 COMPANY"), 0);

  const areaList = await request("GET", "/api/areas-for-account", adminToken, undefined, "?distributorId=DIST-A&firmId=FIRM-A1");
  recordScenario("P21-AREA-READ-A", "/api/areas-for-account", "GET", "DISTRIBUTOR_ADMIN", "authorized-list", 200, areaList,
    JSON.stringify(areaList.body).includes("B1 AREA"), 0);

  const adminAccount = await db.collection("Mas_Register").findOne({ userName: "P21-ADMIN-A" });
  const secret = "synthetic-local-only-secret-at-least-32-characters";
  const expiredToken = jwt.sign({
    sub: String(adminAccount._id), src: "REGISTER", firmId: "FIRM-A1", distributorId: "DIST-A", ver: 0,
  }, secret, { issuer: "fmcg-erp", audience: "fmcg-erp-web", expiresIn: -1 });
  const revokedToken = jwt.sign({
    sub: String(adminAccount._id), src: "REGISTER", firmId: "FIRM-A1", distributorId: "DIST-A", ver: 999,
  }, secret, { issuer: "fmcg-erp", audience: "fmcg-erp-web", expiresIn: "8h" });

  const expiredRead = await request("GET", "/api/groups", expiredToken, undefined, "?distributorId=DIST-A&firmId=FIRM-A1");
  recordScenario("P22-GROUP-EXPIRED", "/api/groups", "GET", "DISTRIBUTOR_ADMIN", "expired-session", 401, expiredRead, false, 0);
  const revokedRead = await request("GET", "/api/groups", revokedToken, undefined, "?distributorId=DIST-A&firmId=FIRM-A1");
  recordScenario("P22-GROUP-REVOKED", "/api/groups", "GET", "DISTRIBUTOR_ADMIN", "revoked-session", 401, revokedRead, false, 0);

  const disabledLogin = await fetch("http://127.0.0.1:5101/api/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ userName: "P21-DISABLED-A", password, firmId: "FIRM-A1" }),
  });
  const disabledBody = await disabledLogin.json();
  recordScenario("P22-GROUP-DISABLED", "/api/groups", "GET", "DISABLED_DISTRIBUTOR_ADMIN", "disabled-account", 401,
    { status: disabledLogin.status, body: disabledBody }, false, 0);

  const ownGroupBefore = await groups.findOne({ _id: ownGroupId });
  const ownCreate = await request("POST", "/api/groups", adminToken, { code:"P22-A1", name:"P22 Own Group", description:"authorized" });
  const ownCreateRecord = await groups.findOne({ distributorId:"DIST-A", firmId:"FIRM-A1", groupCode:"P22-A1" });
  recordScenario("P22-GROUP-A01-AUTH", "/api/groups", "POST", "DISTRIBUTOR_ADMIN", "authorized-create", 201, ownCreate, false,
    ownCreateRecord ? 1 : 0);

  const ownUpdate = await request("PUT", `/api/groups/${ownGroupId}`, adminToken, { code:"SHARED", name:"P22 Updated A1", description:"authorized" });
  const ownUpdateRecord = await groups.findOne({ _id: ownGroupId });
  recordScenario("P22-GROUP-PUT-A01", `/api/groups/${ownGroupId}`, "PUT", "DISTRIBUTOR_ADMIN", "authorized-update", 200, ownUpdate, false,
    ownUpdateRecord?.groupName === "P22 Updated A1" ? 1 : 0);
  await groups.updateOne({ _id: ownGroupId }, { $set: { groupName: ownGroupBefore.groupName } });
  await groups.deleteOne({ _id: ownCreateRecord?._id });

  const ownProduct = await db.collection("Mas_Product").findOne({ distributorId:"DIST-A", firmId:"FIRM-A1", productCode:"SHARED" });
  const ownProductUpdate = await request("PUT", `/api/products/${ownProduct._id}`, adminToken, { code:"SHARED", name:"P22 Updated A1 Product" });
  const ownProductRecord = await db.collection("Mas_Product").findOne({ _id:ownProduct._id });
  recordScenario("P22-PRODUCT-PUT-A01", `/api/products/${ownProduct._id}`, "PUT", "DISTRIBUTOR_ADMIN", "authorized-update", 200, ownProductUpdate, false,
    ownProductRecord?.productName === "P22 Updated A1 Product" ? 1 : 0);
  await db.collection("Mas_Product").updateOne({ _id:ownProduct._id }, { $set: { productName:ownProduct.productName } });

  for (const [id, route, basePath] of [
    ["P22-PRODUCT-CONFLICT-TENANT", "/api/products/lookup", "/api/products/lookup"],
    ["P22-ACCOUNT-CONFLICT-TENANT", "/api/accounts/lookup", "/api/accounts/lookup"],
  ]) {
    const conflict = await request("GET", basePath, adminToken, undefined,
      id.includes("PRODUCT") ? "?distributorId=DIST-B&firmId=FIRM-B1&q=SHARED" : "?distributorId=DIST-B&firmId=FIRM-B1&q=SHARED");
    recordScenario(id, route, "GET", "DISTRIBUTOR_ADMIN", "conflicting-client-tenant", 403, conflict, false, 0);
  }

  for (const [id, route, basePath, tenantLeakMarker] of [
    ["P22-CATEGORY-CROSS-READ", "/api/categories", "/api/categories", "B1 CATEGORY"],
    ["P22-COMPANY-CROSS-READ", "/api/companies", "/api/companies", "B1 COMPANY"],
  ]) {
    const response = await request("GET", basePath, adminToken, undefined, "?distributorId=DIST-B&firmId=FIRM-B1");
    recordScenario(id, route, "GET", "DISTRIBUTOR_ADMIN", "cross-distributor-read", 403, response,
      JSON.stringify(response.body).includes(tenantLeakMarker), 0);
  }

  const areasCross = await request("GET", "/api/areas-for-account", adminToken, undefined, "?distributorId=DIST-B&firmId=FIRM-B1");
  recordScenario("P22-AREAS-CROSS-READ", "/api/areas-for-account", "GET", "DISTRIBUTOR_ADMIN", "cross-distributor-read", 403, areasCross,
    JSON.stringify(areasCross.body).includes("B1 AREA"), 0);

  assert.equal(aGroups.status, 200);
  for (const scenario of scenarios) assert.equal(scenario.status, "PASS", scenario.scenarioId);

  console.log(JSON.stringify({ scenariosExecuted: scenarios.length, passed: scenarios.filter(x => x.status === "PASS").length, failed: scenarios.filter(x => x.status === "FAIL").length, scenarios }, null, 2));
  const auditDir = "D:\\ERP-Viraj-Mohite\\audit\\erp-phase-02-tenant-isolation\\phase-02-1-master-authorization";
  await mkdir(auditDir, { recursive: true });
  await writeFile(`${auditDir}\\04-EXECUTED-SCENARIO-RESULTS.json`, JSON.stringify({
    scenariosExecuted: scenarios.length,
    passed: scenarios.filter((x) => x.status === "PASS").length,
    failed: scenarios.filter((x) => x.status === "FAIL").length,
    scenarios,
  }, null, 2));
  const phase22Dir = "D:\\ERP-Viraj-Mohite\\audit\\erp-phase-02-tenant-isolation\\phase-02-2-master-completion";
  await mkdir(phase22Dir, { recursive: true });
  await writeFile(`${phase22Dir}\\03-EXECUTED-SCENARIO-RESULTS.json`, JSON.stringify({
    scenariosExecuted: scenarios.length,
    passed: scenarios.filter((x) => x.status === "PASS").length,
    failed: scenarios.filter((x) => x.status === "FAIL").length,
    scenarios,
  }, null, 2));
} finally {
  await mongoose.disconnect().catch(() => {});
  if (api && api.exitCode === null) api.kill("SIGTERM");
  if (mongod) await mongod.stop();
}
