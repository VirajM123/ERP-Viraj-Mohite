import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import backendConfig from "../config.js";
import { gstIntegrationConfig } from "../config/gstIntegration.config.js";
import { dssRegistrationStatus, submitDssDocument } from "../services/gst/dssClient.js";

test("central backend config retains DSS-specific isolated configuration", () => {
  assert.ok(backendConfig.dss);
  assert.equal(Array.isArray(backendConfig.dss.firms), true);
  assert.equal(gstIntegrationConfig.automaticSubmissionEnabled, backendConfig.dss.enabled);
  assert.equal(gstIntegrationConfig.environment, backendConfig.dss.environment);
});

test("missing DSS configuration disables automatic submission and external submission", async () => {
  const status = await dssRegistrationStatus({ distributorId: "D-A", firmId: "F-A" }, { gstNo: "27ABCDE1234F1Z5" });
  assert.equal(status.automaticSubmissionEnabled, false);
  await assert.rejects(submitDssDocument(), (error) => error.code === "DSS_NOT_CONFIGURED");
});

test("DSS adapter source has no independent endpoint or credential authority", () => {
  const source = fs.readFileSync(new URL("../services/gst/dssClient.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /https?:\/\//);
  assert.doesNotMatch(source, /DSS_(?:SANDBOX|PRODUCTION)_BASE_URL|DSS_.*_ENDPOINT/);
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
