import { spawn } from "node:child_process";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { hashPassword } from "../auth.js";

const root = new URL("../../", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1");
const backend = `${root}backend`;
const port = async () => {
  const net = await import("node:net").then(module => module.default);
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return value;
};
const waitFor = async (probe, label) => {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    try { if (await probe()) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, name: "stockLookupVerification", storageEngine: "wiredTiger" } });
const mongoUri = replica.getUri("stock_lookup_verification");
const apiPort = await port();
const vitePort = await port();
const api = `http://127.0.0.1:${apiPort}`;
const frontend = `http://127.0.0.1:${vitePort}`;
let apiProcess;
let viteProcess;
let stopping = false;
const stop = async child => {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([new Promise(resolve => child.once("exit", resolve)), new Promise(resolve => setTimeout(resolve, 4000))]);
};
const cleanup = async () => {
  if (stopping) return;
  stopping = true;
  await stop(viteProcess);
  await stop(apiProcess);
  await mongoose.disconnect().catch(() => {});
  await replica.stop();
};

try {
  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  const pass = await hashPassword("SyntheticLookup1!");
  const firms = [
    { distributorId: "LOOKUP-DIST-A", firmId: "LOOKUP-FIRM-A", firmCode: "LOOKUP-A", firmName: "Lookup Firm A", userName: "lookup-admin-a", company: "A COMPANY SECRET", godown: "A GODOWN SECRET", product: "A PRODUCT SECRET", batch: "A-BATCH", mrp: 111, qty: 17 },
    { distributorId: "LOOKUP-DIST-B", firmId: "LOOKUP-FIRM-B", firmCode: "LOOKUP-B", firmName: "Lookup Firm B", userName: "lookup-admin-b", company: "B COMPANY SECRET", godown: "B GODOWN SECRET", product: "B PRODUCT SECRET", batch: "B-BATCH", mrp: 222, qty: 29 },
  ];
  for (const [index, firm] of firms.entries()) {
    const scope = { distributorId: firm.distributorId, firmId: firm.firmId };
    await db.collection("Mas_Register").insertOne({ ...scope, userName: firm.userName, password: pass, firmCode: firm.firmCode, firmName: firm.firmName, role: "DISTRIBUTOR_ADMIN", isActive: true, sessionVersion: 0 });
    await db.collection("Mas_Company").insertOne({ ...scope, companyCode: `C${index + 1}`, code: `C${index + 1}`, companyName: firm.company, name: firm.company, isActive: true });
    await db.collection("Mas_Godown").insertOne({ ...scope, godownCode: `G${index + 1}`, gdCode: `G${index + 1}`, code: `G${index + 1}`, godownName: firm.godown, name: firm.godown, isActive: true });
    await db.collection("Mas_Product").insertOne({ ...scope, productCode: `P${index + 1}`, ProdCode: `P${index + 1}`, productName: firm.product, ProdName: firm.product, companyCode: `C${index + 1}`, companyName: firm.company, basicUnit: "PCS", defaultUnit: "PCS", boxPack: 1, inboxPack: 1, mrp: firm.mrp, MRP: firm.mrp, purchaseRate: firm.mrp / 2, salesRate: firm.mrp / 1.5, isActive: true, active: true });
    await db.collection("Mas_Stock").insertOne({ ...scope, GDCode: `G${index + 1}`, ProdCode: `P${index + 1}`, Batch: firm.batch, MRP: firm.mrp, PRate: firm.mrp / 2, SRate: firm.mrp / 1.5, Qty: firm.qty, BoxPack: 1, InBoxPack: 1, IsLocked: "N" });
    await db.collection("Mas_OtherAccount").insertOne({ ...scope, accountCode: `SUP${index + 1}`, accountName: `${firm.firmName} Supplier`, accountGroup: "SUNDRY CREDITORS", isActive: true });
    await db.collection("Mas_OtherAccount").insertOne({ ...scope, accountCode: `CUS${index + 1}`, accountName: `${firm.firmName} Customer`, accountGroup: "SUNDRY DEBTORS", isActive: true });
  }
  await mongoose.disconnect();
  apiProcess = spawn(process.execPath, ["server.js"], { cwd: backend, env: { ...process.env, MONGODB_URI: mongoUri, JWT_SECRET: "synthetic-lookup-secret-at-least-32-characters", CORS_ORIGINS: frontend, PORT: String(apiPort), BCRYPT_ONLY: "true", NODE_ENV: "test" }, stdio: "inherit", windowsHide: true });
  viteProcess = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(vitePort), "--strictPort"], { cwd: root, env: { ...process.env, VITE_API_ROOT: api }, stdio: "ignore", windowsHide: true });
  await waitFor(async () => (await fetch(`${api}/health/ready`).catch(() => null))?.ok, "isolated API");
  await waitFor(async () => (await fetch(frontend).catch(() => null))?.ok, "Vite");
  console.log(`LOOKUP_TEST_READY ${JSON.stringify({ api, frontend })}`);
  process.on("SIGINT", () => void cleanup());
  process.on("SIGTERM", () => void cleanup());
  await new Promise(resolve => {
    apiProcess.once("exit", resolve);
    viteProcess.once("exit", resolve);
  });
} finally {
  await cleanup();
}
