# Settle Load advanced backend optimization

## Implementation

- Bulk invoice reads apply the same active, non-cancelled, tenant, firm and load predicates. The fast path requires distinct ObjectIds from the load snapshot. Missing or legacy references retain the original resolver.
- Historical receipts are read in groups of at most 100 same-series canonical bill references. Each aggregation facet retains the existing receipt-line match and sum, including the legacy applied amount and exclusion of reversed receipts and opening allocations. The historical duplicate-invoice check is still applied. Other reference formats use the individual reads.
- Modern distinct invoices can reserve balances with two ordered native MongoDB bulks in the existing financial transaction. The first establishes required historical floors. The second uses the original database balance expression and increment for each invoice. An unexpected match or modification count aborts the settlement. The individual fallback remains available.
- Receipt numbering skips a floor write only when a value already incremented in that transaction satisfies the current floor for the same exact counter scope. Increments, series and financial-year rules remain in use. The value map is recreated on transaction callback retry.
- Receipt journals share one scoped version lookup and one ordered insert. Existing balance validation, source links, version assignment, and the independent reversal path are preserved. Receipt audit records are prepared with the existing identity and redaction logic and inserted in order before the transaction commits.

Receipt writes and cheque creation retain their original per-receipt ordering. Number ranges, stock and cheque batching, index changes, and sales-route changes were deferred pending equivalence and targeted tests. No frontend edits are part of Phase 2.

## Measurement method

The loopback benchmark uses the existing synthetic endpoint fixture on a disposable single-node MongoDB 8.2.3 replica set. In the 100-bill scenario, 97 bills post partial cash receipts, one remains eligible without a receipt, one is transferred and one is removed from the load. The client measures the first successful save POST and a separate commit-marker GET. It then verifies same-key replay and reconciles invoice allocations, receipt numbers, journal lines and audit documents.

For command profiling, a temporary local preload used the driver's command-monitor events and tracked the transaction session. It collected command names, model collection names, counts and durations only. The paired baseline restores the pre-Phase-2 per-item reads, floor writes, journal writes and audit writes in memory. Both variants use the existing operation marker, invoice reuse and earlier bill-type bulk change. The final paired runs wait for local Mongoose initialization before admitting requests. Network time reflects loopback and excludes browser rendering.

Two initial baseline runs confirmed in 22.30 and 27.80 seconds with five and seven transaction callback attempts. An initial optimized run confirmed in 2.13 seconds with two attempts. These runs occurred during startup and are excluded from the stabilized comparison. They show that startup and retries can materially distort a single comparison. The earlier 2.31-second and 2.98-second observations still lack enough trace detail to explain that specific difference.

## Integrity and release boundary

The uninstrumented broader replica-set suite reproduced a separate POST /sales HTTP 500, MongoDB code 112, on T_Sal_Header during a catalog change. Three tests, including the settlement subtest, passed. A previous run reported the same error on Sys_AuditEvent. The sales handler uses an explicit transaction and aborts it on errors. Its commit retry does not rerun a transaction body interrupted by a catalog conflict. No dedicated post-failure reconciliation or concurrent-sales load test was completed. The settlement patch leaves that handler in place.

Production-representative network tests, live query execution plans, multi-user tests, mixed cheque and stock reconciliation, and a production P95 remain pending. These local fixtures cannot establish production readiness.

## Stabilized comparison

Both 100-bill variants committed and reconciled twice with one transaction attempt per save. Values below use the save-to-status-confirmed boundary. The nearest-rank P95 with two runs is simply the larger observed value.

| 100 bills and 97 partial cash receipts | Baseline | Phase 2 |
| --- | ---: | ---: |
| Minimum confirmed time | 1,543 ms | 715 ms |
| Mean and median confirmed time | 1,800 ms | 775 ms |
| Maximum and sample P95 | 2,057 ms | 835 ms |
| Sample standard deviation | 364 ms | 85 ms |
| Median transaction time, including commit | 1,787 ms | 752 ms |
| Median receipt phase | 1,142 ms | 525 ms |
| Observed commit times | 80 and 886 ms | 103 and 77 ms |
| MongoDB transaction commands, including commit | 986 | 218 |

The command count fell by 77.9%. The observed median fell by 56.9%. Commit variance contributed to the timing difference. These samples establish the command reduction for this fixture. They do not establish a reliable tail-latency distribution.

| Command group | Baseline | Phase 2 |
| --- | ---: | ---: |
| Sales invoice reads | 99 | 3 |
| Sales invoice updates including load status | 198 | 6 |
| Receipt history aggregations | 97 | 1 |
| Counter floor updates | 97 | 1 |
| Counter increments | 97 | 97 |
| Receipt writes | 97 | 97 |
| Journal version lookups | 97 | 1 |
| Journal inserts | 97 | 1 |
| Receipt audit inserts | 97 | 1 |

The median of the summed driver durations per pair of runs was 97 to 16 ms for history, 143 to 64 ms for invoice updates (including status), 128 to 98 ms for numbering, 116 to 8 ms for journals and 50 to 4 ms for receipt audit writes. Driver event durations are reported at millisecond resolution. The phase timer also includes application work between commands.

Additional optimized samples reconciled after the same rollback and replay checks.

| Bills | Partial cash receipts | Save and status confirmation | Transaction commands | Commit |
| ---: | ---: | ---: | ---: | ---: |
| 50 | 47 | 1,042 ms | 118 | 628 ms |
| 150 | 147 | 1,786 ms | 321 | 525 ms |
| 200 | 197 | 1,185 ms | 421 | 106 ms |

Each additional size has one sample. Commit varied enough that these timings should not be used to infer linear scaling.

Each batch still writes its individual documents under the single financial transaction. For an illustrative latency budget, 218 sequential commands at 5, 10, 20, 30 or 50 ms of added round-trip time would add approximately 1.09, 2.18, 4.36, 6.54 or 10.90 seconds respectively. This is arithmetic based on the measured command count. It does not simulate the network or measure production latency. Counter increments and receipt writes alone account for 194 of the remaining commands, so production network conditions still matter.

A separate TCP relay delayed traffic between the API and MongoDB. The client-to-API connection remained loopback. The same 100-bill fixture reconciled with one transaction attempt in both runs.

| Configured added relay delay | Mean measured counter and receipt command time | Save and status confirmation |
| ---: | ---: | ---: |
| Direct loopback | 1.10 ms | 775 ms median |
| 10 ms | 28.84 ms | 7,215 ms |
| 30 ms | 58.01 ms | 13,711 ms |

The measured command durations exceeded the relay configuration. Use the observed durations to interpret these samples. Neither run establishes the timing for an exact 10 ms or 30 ms production round trip. The remaining 5, 20 and 50 ms values above are estimates. Actual deployment latency is still unavailable.

The isolated backend suite passed 366 tests. A real MongoDB test verified legacy history totals and firm isolation. The sampled saves checked rollback of an over-allocation, absence of a rejected operation marker, one audit record and balanced journal per committed receipt, sequential receipt numbers, and same-key replay. The standalone cheque lifecycle test passed, including rollback and repeat-safe legacy migration.

On 147 synthetic receipts, the latest-number index candidate removed a blocking sort and reduced examined keys from 147 to one. The current invoice-ID index candidate reduced examined documents and keys from 147 to one each. The existing legacy lookup already examined one key and one document. The candidate plans were measured after the timed save. [Index evidence and migration](SETTLE_LOAD_INDEX_OPTIMIZATION_REPORT.md)
