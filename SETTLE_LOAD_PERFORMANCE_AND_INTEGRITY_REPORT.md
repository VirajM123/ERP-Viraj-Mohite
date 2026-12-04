# Settle Load performance and integrity report

## Implementation status

A scoped optimization is implemented. Release readiness and the 40-bill P95 target remain **unverified**. Baseline Git revision was `9d5ec2d09f18e3d897a3d778084228c1441f0979` with existing working-tree edits. The regression baseline used that working tree before these changes.

## Source findings and changes

- `backend/server.js`, `saveLoadSettlement`. Source inspection found one awaited invoice write per eligible bill to save its bill type. The handler now submits those same updates as a single ordered Mongoose bulk call using its existing transaction session. Every update still uses distributor, firm, active status, load series, load number and invoice ID. Cancelled and transferred bills are excluded, and the default remains `Credit`. Updates retain their position after receipt posting and invoice load-status updates and before the load and operation-marker writes. An update that matches no rows retains its existing behavior, which matters for historical settlement rows. Bulk write errors propagate to the existing transaction handler.
- `backend/server.js`, `GET /api/receipt/next-no`. The latest-receipt query projects only the receipt number. The scope, sort, and displayed-number calculation are identical. Query latency and plan impact are unmeasured.
- `backend/server.js`, `saveLoadSettlement`. Set `SETTLE_LOAD_TIMINGS=1` to include completed receipt-loop and bill-type batch timings and the number of submitted bill-type updates in the existing operation-correlated save log. Values accumulate over completed phases across transaction attempts. The existing log already captures total duration, transaction duration, and attempt count. Added fields contain timing and counts only. The fields do not provide command counts, pool waits, individual posting timings, or isolated commit latency.
- `backend/integration/outstanding-integrity.test.js` exercises the save and status routes, replays the same operation ID, and checks bill types and load assignments for completed, transferred, and removed invoices. The test harness allows additional startup time for the isolated Express process under local index creation load.

## Performance evidence

The following benchmark isolates the bill-type writes and transaction commit. It ran on Windows with Node.js 26.13.1, MongoDB 8.2.3, a loopback single-node replica set and a four-core Intel Core i5-4570 workstation. Each run seeded a fresh set of eligible bills with alternating Cash and Credit targets. It used the original sequential writes and the revised handler's batch block. Timings exclude fixture setup and cleanup. There was one warm-up run and 10 measured runs for each implementation and size. The driver counted actual MongoDB update commands. Each run committed and persisted the expected bill types. There were zero receipts in these fixtures.

| Bills | Old update commands | New update commands | Old min / median / P95 / max (ms) | New min / median / P95 / max (ms) |
| ---: | ---: | ---: | --- | --- |
| 10 | 10 | 1 | 45.1 / 67.4 / 105.3 / 105.3 | 44.8 / 56.1 / 281.3 / 281.3 |
| 20 | 20 | 1 | 45.1 / 67.0 / 594.6 / 594.6 | 44.8 / 45.4 / 64.0 / 64.0 |
| 40 | 40 | 1 | 67.0 / 104.8 / 317.4 / 317.4 | 44.8 / 61.3 / 73.1 / 73.1 |
| 80 | 80 | 1 | 83.9 / 116.4 / 339.5 / 339.5 | 56.0 / 77.3 / 122.6 / 122.6 |
| 100 | 100 | 1 | 127.4 / 149.5 / 393.4 / 393.4 | 51.5 / 88.8 / 149.8 / 149.8 |

For 40 bills, the isolated phase used 97.5% fewer update commands and its median was 41.5% lower, or 1.71 times as fast. At 10 bills the observed maximum was higher with the batch. With 10 samples the nearest-rank P95 equals the sample maximum. Full 10-, 20-, 40-, 80- and 100-bill settlement benchmarks and financial reconciliation are pending.

Receipt creation still performs sequential invoice resolution, allocation validation and reservation, counter updates, receipt writes, cheque handling, journal posting and audit writes. Their relative contribution to the production delays is unknown. No production metrics, command traces or representative fixtures were available.

## Regression, reconciliation, and reliability

The isolated backend suite had 360 passes and one failure both before and after the patch. The adjustment test's extracted frontend function calls an undefined `getSettlePostedReceipt` inside its test fixture. The production frontend build and JavaScript syntax checks passed.

On a disposable MongoDB 8.2.3 single-node replica set, the outstanding-state test and new Settle Load save, bill-type, and operation replay subtest passed. The broader integration test failed on a catalog write conflict in the separate `POST /sales` path during index creation. An earlier run failed at the existing concurrent direct-receipt replay assertion, with distinct receipt IDs. The subsequent run passed that assertion, so the intermittent result needs independent investigation.

Full before-and-after receipt and allocation reconciliation, balanced journals, cheque and PDC behavior, stock moves, audit records, rollback, tenant isolation, concurrent settlement saves, network failure recovery, and the actual React settlement workflow remain unverified.

## Indexes and release gate

The source declares a unique tenant-and-bill-reference index on sales invoices and a unique tenant, receipt-series, and receipt-number index on receipts. Live index state and query execution plans remain unverified. An isolated explain run should check the tenant-wide receipt-number sort and both historical and current receipt allocation lookups before choosing index changes.

Before release, run the before-and-after fixtures against an isolated replica set with the same data and topology. Capture end-to-end distributions and reconcile receipts, journals, allocations, cheque and stock records, load state, audit events, and operation markers. Include duplicate, concurrent, rollback and lost-response scenarios and a browser run through the existing settlement screen. Require financial reconciliation and verify the 40-bill P95 before approving rollout.

After staging passes, confirm the normal backup and restore procedure, then deploy the backend through the standard rollout. The patch needs no frontend deployment or index rollout. Monitor save duration, attempt counts, unconfirmed responses, and reconciled transaction totals. Revert the scoped backend patch if financial results diverge or errors or latency regress. Any data repair requires separate review.
