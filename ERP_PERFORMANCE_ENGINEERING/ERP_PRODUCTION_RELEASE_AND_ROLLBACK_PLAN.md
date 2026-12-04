# Production release and rollback

Production approval remains pending. The changes use current API response contracts and require no database migration. Run representative staging read benchmarks and reconcile the reported balances before rollout. Review the sales endpoint catalog-conflict blocker separately.

If authorization outcomes or report results diverge, roll back the scoped backend changes together, keeping the shared router and its middleware wiring aligned. Keep prior Settle Load changes independently reversible. No production operation was performed.

## Staging and production gates

1. Review the worktree against the approved release commit. Approve an explicit file list, including the executable receipt-save and receipt-edit differences in transaction.js. Preserve a previous immutable application build and its environment configuration.
2. Verify staging uses a separate replica set and sanitized or synthetic tenant data. Check the API root, allowed origins, authentication secrets, tenant identity, database connection and replica-set options, index definitions and readiness. Keep test failure-injection flags absent outside disposable tests.
3. Take a consistent environment-specific backup using the platform's approved snapshot process. Restore it to an isolated replica set and verify document counts, scoped counters, stock value, receipt links, outstanding and journal totals. Record backup identifiers, recovery time and restore results.
4. Deploy the approved build to staging only after the release owner approves it. Run mutation smoke tests, the pending browser and print/report matrix, and mixed operator load at 5, 10, 25 and 50 active users. Record command counts, retries, checkout time, latency, timeouts, CPU, memory, event-loop delay and reconciled totals.
5. Require sign-off on receipt compatibility, transaction results, the agreed 100-bill production-representative P95, backup restoration and rollback before any production rollout. Monitor duplicate-key errors, write conflicts, unknown commit results, operation status, latency and financial exceptions during rollout.
6. If a threshold or financial invariant fails, halt rollout and restore the prior application build and matching configuration. Treat any database restore as a separate, approved recovery operation. Reconcile new invoices, settlements, receipts, journals, stock, cheque events and counters against the pre-rollout checkpoint before reopening writes.

## Disposable restoration drill

Set ERP_TEST_MONGO_TOOLS_DIR to the directory containing mongodump and mongorestore. Run npm --prefix backend run test:workflow-integration in a clean PowerShell session. Add OUTSTANDING_TEST_RECEIPT_MULTI_PROCESS=1 for the two-process receipt checks. The runner creates its own loopback replica set. It writes a compressed temporary archive, restores it under a different database name and compares all documents and index definitions. The test starts a separate API instance and reconciles an authenticated outstanding report with the source API.

The verification run copied 57 collections. Dump time was 2.06 seconds and restore time was 5.25 seconds. The target was an independent database on the same disposable replica set. Production-like recovery time, the staging provider's backup mechanism and application version rollback remain unverified.
