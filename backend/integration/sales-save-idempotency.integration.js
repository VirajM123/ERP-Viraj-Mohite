for (const [key, value] of Object.entries({
  ERP_AUDIT_SCALE: "1",
  ERP_AUDIT_PROFILE: "sales-idempotency",
  ERP_AUDIT_LOAD_ONLY: "1",
  ERP_AUDIT_SALES_IDEMPOTENCY: "1",
  ERP_AUDIT_DROP_SALES_RESPONSE: "1",
})) {
  process.env[key] = value;
}

await import("../../ERP_PRODUCTION_PERFORMANCE_AUDIT/EVIDENCE/run-fixture.mjs");
