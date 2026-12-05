process.env.NODE_ENV = "test";
process.env.ERP_SKIP_SERVER_START = "1";
process.env.JWT_SECRET = "synthetic-local-only-secret-at-least-32-characters";
process.env.CORS_ORIGINS = "http://127.0.0.1:5187";
process.env.MONGODB_URI = "mongodb://127.0.0.1:27991/erp_phase22_disposable";

const { app } = await import("../server.js");

const root = app.router?.stack || app._router?.stack || [];
const mountNames = [];
for (const layer of root) {
  if (layer.route) continue;
  mountNames.push({
    name: layer.name,
    regexp: String(layer.regexp),
    routePrefix: typeof layer.routePath === "string" ? layer.routePath : null,
  });
}
console.log(JSON.stringify({ mountCount: mountNames.length, mounts: mountNames.filter((item) => item.name !== "query" && item.name !== "expressInit").slice(0, 120) }, null, 2));
