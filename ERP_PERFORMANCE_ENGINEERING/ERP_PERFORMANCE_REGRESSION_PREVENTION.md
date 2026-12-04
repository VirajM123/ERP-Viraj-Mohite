# Performance regression prevention

The authorization regression asserts one permission lookup for multiple alternatives. The Credit Control regression verifies output equivalence for representative account and bill edge conditions. The inventory is reproducible with `node performance-audit/scripts/build-inventory.mjs --erp-inventory`.

Use deterministic lookup-count assertions alongside staging latency budgets. Record fixtures and sample counts, monitor P95 and P99, and tie release decisions to financial reconciliation and error rates. Avoid hard-coded millisecond assertions in general unit tests on variable hardware.

From the repository root, run the budget checks through the disposable workflows. Each environment assignment below is for a separate run in a clean PowerShell process.

- Sales Edit and Cancellation use OUTSTANDING_TEST_SALES_LIFECYCLE=1 with npm --prefix backend run test:workflow-integration.
- Sales Save uses OUTSTANDING_TEST_SALES_LINES=1000 with the same command.
- Settle Load uses OUTSTANDING_TEST_SETTLEMENT_BILLS=100 with the same command.
- Purchase uses PURCHASE_EDIT_BENCHMARK=1 with npm --prefix backend run test:purchase-save-integration. Add PURCHASE_SAVE_BENCHMARK=1 for the 50-sample series.
- Cross-process receipt races use OUTSTANDING_TEST_RECEIPT_MULTI_PROCESS=1 with the workflow runner. The omitted-series rollback reproducer uses OUTSTANDING_TEST_OMITTED_SERIES=1.

Run the Chrome Counter Sales fixture with OUTSTANDING_TEST_BROWSER=1 and OUTSTANDING_TEST_BROWSER_SALES=1. It uses actual form input and captures the browser-generated Sales transaction request. OUTSTANDING_TEST_OMITTED_SERIES=1 exercises the null-series conflict response and the explicit-series recovery against disposable MongoDB.
