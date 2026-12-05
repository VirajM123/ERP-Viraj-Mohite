import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("backend security-sensitive dependencies use audited fixed versions", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(packageJson.dependencies.mongoose, "9.13.2");

  const lockJson = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"));
  assert.equal(lockJson.packages["node_modules/mongoose"]?.version, "9.13.2");
});

test("frontend security-sensitive dependencies use audited fixed versions", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(packageJson.dependencies.mongoose, "9.13.2");
  assert.equal(packageJson.dependencies.dompurify, "3.5.1");

  const lockJson = JSON.parse(await readFile(new URL("../../package-lock.json", import.meta.url), "utf8"));
  assert.equal(lockJson.packages["node_modules/mongoose"]?.version, "9.13.2");
  assert.equal(lockJson.packages["node_modules/dompurify"]?.version, "3.5.1");
});
