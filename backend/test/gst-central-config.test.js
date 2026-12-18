import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import backendConfig, { dssAuth } from "../config.js";
import { gstIntegrationConfig } from "../config/gstIntegration.config.js";
import { dssRegistrationStatus, submitDssDocument } from "../services/gst/dssClient.js";

test("central backend config retains the fixed DSS URL and separate service-key references", () => {
  assert.equal(backendConfig.dssAuth, dssAuth);
  assert.equal(dssAuth.dssAuthUrl, "https://einv.dsserp.in/prod");
  assert.deepEqual(dssAuth.allowedHosts, ["einv.dsserp.in"]);
  assert.equal(gstIntegrationConfig.baseUrl, dssAuth.dssAuthUrl);
  assert.equal(gstIntegrationConfig.automaticSubmissionEnabled, false);
  assert.equal(gstIntegrationConfig.registrationVerificationEnabled, false);
  assert.equal(typeof dssAuth.dssAuthKey1, "string");
  assert.equal(typeof dssAuth.dssAuthKey2, "string");
});

test("DSS service credentials remain separate and provider hosts fail closed", () => {
  const source = fs.readFileSync(new URL("../services/gst/dssClient.js", import.meta.url), "utf8");
  assert.match(source, /parsed\.protocol !== "https:"/);
  assert.match(source, /DSS_ALLOWED_HOSTS\.has/);
  assert.match(source, /NODE_TLS_REJECT_UNAUTHORIZED/);
  assert.match(source, /dss-Subscription-Key/);
  assert.match(source, /redirect: "error"/);
  assert.doesNotMatch(source, /axios|XMLHttpRequest/);
});

test("missing DSS configuration disables automatic submission and external submission", async () => {
  const status = await dssRegistrationStatus({ distributorId: "D-A", firmId: "F-A" }, { gstNo: "27ABCDE1234F1Z5" });
  assert.equal(status.automaticSubmissionEnabled, false);
  await assert.rejects(submitDssDocument({ payload: {} }), (error) => error.code === "DSS_NOT_CONFIGURED");
});

test("DSS adapter source has no independent endpoint or credential authority", () => {
  const source = fs.readFileSync(new URL("../services/gst/dssClient.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /https?:\/\//);
  assert.doesNotMatch(source, /DSS_(?:SANDBOX|PRODUCTION)_BASE_URL|DSS_.*_API_KEY|DSS_.*_ENDPOINT/);
  assert.match(fs.readFileSync(new URL("../config.js", import.meta.url), "utf8"), /process\.env\.DSS_AUTH_KEY_1/);
  assert.match(fs.readFileSync(new URL("../config.js", import.meta.url), "utf8"), /process\.env\.DSS_AUTH_KEY_2/);
  const adapter = fs.readFileSync(new URL("../config/gstIntegration.config.js", import.meta.url), "utf8");
  assert.match(adapter, /backend\/config\.js|from "\.\.\/config\.js"/);
});

test("Windows helper source is loopback-only and authorization restricted", () => {
  const source = fs.readFileSync(new URL("../../tools/gst-windows-helper/Program.cs", import.meta.url), "utf8");
  assert.match(source, /127\.0\.0\.1:17891/);
  assert.match(source, /ORIGIN_NOT_AUTHORIZED/);
  assert.match(source, /DEVICE_NOT_AUTHORIZED/);
  assert.match(source, /UNSAFE_FILENAME/);
  assert.match(source, /NO_WRITABLE_DRIVE/);
});

test("GST operation persistence uses an isolated collection and atomic claim", () => {
  const source = fs.readFileSync(new URL("../services/gst/gstOperationStore.js", import.meta.url), "utf8");
  assert.match(source, /GST_Operations/);
  assert.match(source, /findOneAndUpdate/);
  assert.match(source, /status: "Submitting"/);
  assert.doesNotMatch(source, /createIndex/);
});
