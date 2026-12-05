for (const [key, value] of Object.entries({
  ERP_AUDIT_SCALE: "1",
  ERP_AUDIT_MIXED: "1",
  ERP_AUDIT_LOAD_ONLY: "1",
  ERP_AUDIT_LOAD_SIZES: "10",
  ERP_AUDIT_SAMPLES: "1",
  ERP_AUDIT_LOAD_ASSIGNMENT_FAULT: "1",
  ERP_AUDIT_FAIL_AFTER_RECEIPTS: "1",
  ERP_AUDIT_EXPECT_RECEIPT_BATCH: "1",
  ERP_AUDIT_KEYED: "1",
})) {
  process.env[key] = value;
}

await import("../../ERP_PRODUCTION_PERFORMANCE_AUDIT/EVIDENCE/run-fixture.mjs");
