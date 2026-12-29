// Long-running disposable database (and optionally the API) for Sales Report checks.
//   node environment.mjs db  <state.json>   starts an in-memory replica set
//   node environment.mjs api <state.json>   starts the real server against it
// Both stay up until stopped, so checks do not pay the start-up cost each time.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const [mode, statePath] = process.argv[1]?.endsWith("environment.mjs") ? process.argv.slice(2) : [];
const backend = fileURLToPath(new URL("../..", import.meta.url));
export const API_PORT = 5055;
export const WEB_PORT = 5199;

// Fails closed: anything except a loopback database is refused.
export const requireDisposable = (uri) => {
  assert.match(String(uri), /^mongodb:\/\/127\.0\.0\.1:\d+\/sales_reports_check\?/, "Refusing a database that is not the disposable one");
  return uri;
};

if (mode === "db") {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, ip: "127.0.0.1", storageEngine: "wiredTiger" } });
  const uri = requireDisposable(replica.getUri("sales_reports_check"));
  writeFileSync(statePath, JSON.stringify({ uri }));
  console.log("disposable database ready");
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, async () => { await replica.stop(); process.exit(0); });
  setInterval(() => {}, 1 << 30);
} else if (mode === "api") {
  const uri = requireDisposable(JSON.parse(readFileSync(statePath, "utf8")).uri);
  // cwd is outside backend/, so backend/.env (the live database) is never read.
  const child = spawn(process.execPath, [path.join(backend, "server.js")], {
    cwd: tmpdir(), stdio: "inherit", windowsHide: true,
    env: { ...process.env, MONGODB_URI: uri, DISPOSABLE_MONGODB_URI: uri, PORT: String(API_PORT), JWT_SECRET: "synthetic-sales-report-secret-at-least-32", CORS_ORIGINS: `http://127.0.0.1:${WEB_PORT}`, NODE_ENV: "test", BCRYPT_ONLY: "true", AUTH_RATE_LIMIT: "100000", API_RATE_LIMIT: "1000000" },
  });
  child.on("exit", (code) => process.exit(code ?? 0));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill());
}
