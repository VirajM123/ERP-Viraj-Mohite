import process from "node:process";
import { writeFile, mkdir } from "node:fs/promises";

process.env.NODE_ENV = "test";
process.env.ERP_SKIP_SERVER_START = "1";
process.env.JWT_SECRET = "synthetic-local-only-secret-at-least-32-characters";
process.env.CORS_ORIGINS = "http://127.0.0.1:5187";
process.env.MONGODB_URI = "mongodb://127.0.0.1:27991/erp_phase2_disposable";

const { app } = await import("../server.js");

const routes = [];

const addLayer = (layer, prefix = "") => {
  if (layer.route) {
    const methods = Object.keys(layer.route.methods).filter((method) => method !== "_all").map((method) => method.toUpperCase());
    for (const method of methods) routes.push({ method, path: prefix + (layer.route.path || "") });
  } else if (layer.name === "router" && layer.handle?.stack) {
    let mount = "";
    if (typeof layer.regexp?.toString === "function") {
      const source = layer.regexp.toString();
      const match = source.match(/^\/\^\\?\/([^?]*)/);
      if (match) mount = "/" + match[1].replaceAll("\\/", "/").replaceAll("\\", "");
    }
    for (const child of layer.handle.stack) addLayer(child, prefix + mount);
  }
};

const root = app.router?.stack || app._router?.stack || [];
for (const layer of root) addLayer(layer);

const unique = new Map();
for (const route of routes) unique.set(`${route.method} ${route.path}`, route);
const list = [...unique.values()].sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`));
const auditDir = "D:\\ERP-Viraj-Mohite\\audit\\erp-phase-02-tenant-isolation";
await mkdir(auditDir, { recursive: true });
await writeFile(`${auditDir}\\04-RUNTIME-AUTHORIZATION-RESULTS.json`, JSON.stringify({
  uniqueActiveRoutes: list.length,
  routes: list,
}, null, 2));
await writeFile(`${auditDir}\\01-RUNTIME-ROUTE-INVENTORY.csv`,
  "method,path\\n" + list.map((route) => `"${route.method}","${route.path.replaceAll('"', '""')}"`).join("\n") + "\n");
console.log(JSON.stringify({ uniqueActiveRoutes: list.length, auditDir }));
