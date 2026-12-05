for (const [key, value] of Object.entries({
  ERP_AUDIT_SCALE: "1",
  ERP_AUDIT_PROFILE: "concurrency",
  ERP_AUDIT_SALES_KEYS: "1",
})) {
  process.env[key] = value;
}

await import("../../ERP_PRODUCTION_PERFORMANCE_AUDIT/EVIDENCE/run-fixture.mjs");
