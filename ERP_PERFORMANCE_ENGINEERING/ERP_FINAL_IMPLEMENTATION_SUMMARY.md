# ERP implementation summary

Implemented scoped changes in shared authorization, Credit Control and Purchase Register. All 368 isolated tests passed. On 1,000 accounts and 20,000 bills, Credit Control calculation median moved from 240.43 ms to 1.13 ms with equivalent checked rows. The authorization regression verified one scoped permission lookup for a grant on the second alternative.

The ERP-wide save, update, delete, import, browser, and concurrency targets remain open. The earlier report recorded a sales catalog conflict, which the core increment addresses below. No production deployment or data change occurred.

[Audit](ERP_COMPLETE_PERFORMANCE_AUDIT.md) · [Issue tracker](ERP_PERFORMANCE_ISSUE_TRACKER.csv) · [Benchmark](ERP_BEFORE_AFTER_BENCHMARK.csv)

## Core transaction increment

Sales Save now retries bounded transient transaction failures and keeps unknown commit recovery separate. A disposable code 112 injection committed one invoice with the expected stock and ledger effects. Sales deductions and purchase reversals use exact stock keys directly when eligible. The disposable workflow and 371 isolated tests passed. [Core transaction report](ERP_CORE_TRANSACTION_OPTIMIZATION_REPORT.md)

An initialized 1,000-line local Sales Save fell from 2.84 to 1.12 seconds and from 2,018 to 1,018 transaction commands in a single paired comparison. Production P95 and scaled concurrent saves remain unverified.

## Remaining-core increment completion matrix

The current increment adds guarded Sales deductions, exact-key Purchase reversals, and same-scope settlement number ranges. The timings below describe isolated fixtures. A dash marks unavailable or inapplicable measurements.

| Module | Operation | Items | Previous P50 | New P50 | Previous P95 | New P95 | Previous DB commands | New DB commands | Financial integrity | Status |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Sales | Save with two exact stock keys | 1,000 | 1,304 ms | 457 ms | 2,166 ms | 489 ms | 1,018 | 19 | Passed stock, movements and journal | VERIFIED FIXED for tested workload |
| Sales | Save | 10 to 2,000 | — | — | — | — | 28 to 2,018 | 19 | Passed paired fixture reconciliation | VERIFIED FIXED for command scaling |
| Sales | Edit, delete, cancel | Small workflow fixture | — | — | — | — | — | — | Prior and current disposable stock checks | STILL OPEN for scaled latency |
| Purchase | Edit and cancel reversals | 2 | — | — | — | — | — | — | Passed stock and ledger fixture | IMPLEMENTED BUT UNVERIFIED for latency |
| Purchase | Save, 1,000 repeated stock keys | 1,000 | 900 ms | 373 ms | 975 ms | 401 ms | 1,015 total (1,000 stock) | 16 total (1 stock) | Disposable MongoDB snapshot equivalence passed | IMPLEMENTED; partial concurrency and failure evidence added, broader gaps remain |
| Purchase | Save, 1,000 unique stock keys | 1,000 | 962 ms | 467 ms | 1,031 ms | 475 ms | 1,016 total (1,000 stock) | 17 total (1 stock) | Disposable MongoDB snapshot equivalence passed | IMPLEMENTED; partial concurrency and failure evidence added, broader gaps remain |
| Settle Load | Save with same-date and same-series receipts | 100 bills, 97 receipts | — | — | — | — | 218 | 123 | Passed allocations, journals, numbering and replay | VERIFIED FIXED for tested command regression |
| Load creation | Create, edit, delete | — | — | — | — | — | — | — | No scaled comparison | STILL OPEN |
| Receipts and payments | Direct save, allocation and reversal | — | — | — | — | — | — | — | Small integration fixtures only | STILL OPEN for scaled writes and numbering contention |
| Credit and Debit Notes | Save, edit and reversal | Small workflow fixture | — | — | — | — | — | — | Existing reconciliation exercised | STILL OPEN for scaled performance |
| Journal and Contra vouchers | Posting and reversal | — | — | — | — | — | — | — | Transaction variants need isolated comparison | STILL OPEN |
| Cheque and PDC | Holding, docket, clearance and reversal | — | — | — | — | — | — | — | Standalone fixture coverage only | STILL OPEN for scaled and mixed-settlement testing |
| Inventory | Transfer, adjustments, returns and reversals | — | — | — | — | — | — | — | Stock variant comparison pending | STILL OPEN |
| Imports | Historical and large imports | — | — | — | — | — | — | — | Isolated historical regression only | STILL OPEN |
| ERP-wide | Production network and scaled tenant concurrency | — | — | — | — | — | — | — | Representative environmental measurements unavailable | BLOCKED |
| Browser | Dashboard authentication and outstanding refresh | Small fixture | — | — | — | — | — | — | Passed the existing refresh regression | NOT APPLICABLE as an optimization |

Per-receipt creation and cheque ordering are still in use because bulk equivalence has yet to be demonstrated for mixed and historical data. Purchase Save now validates updated schema paths per line and submits ordered stock upserts in one transaction-bound bulk. The outstanding modules above lack differential large-transaction and failure-path evidence for further changes. Deployment remains pending approval.

ERP-012 now uses the existing bounded transient-transaction retry helper. The disposable MongoDB 8.2 replica-set test reproduced a code 112 conflict between two purchases on one existing stock key; both requests then committed, stock included both increments, and the monitor observed a third transaction attempt. Two same-series concurrent purchases received distinct voucher numbers 1 and 2. Two concurrent upserts for a missing shared stock key also created exactly one row with the combined quantity. Concurrent saves with identical stock identities in two tenant scopes changed only each tenant's own stock. A separate disposable workflow ran Sales Save and Purchase Save simultaneously on the same stock record; both financial postings and movements reconciled, and reversing both transactions restored starting stock. A test-only fault injected after the successful stock bulk write verified rollback of the invoice, stock, movements, journal, audit event, and document counter. Repeated-key workloads of 1, 10, 100, 500, and 1,000 lines and 1,000 unique keys still matched the captured original normalized snapshots. Three local samples show the 1,000-line repeated-key median at 373 ms versus 900 ms baseline and the unique-key median at 467 ms versus 962 ms baseline; stock writes remain 1,000 to one per save (16 total commands for repeated keys, 17 for unique keys). ERP-012 remains open for multi-key overlap and lifecycle races, mixed-unit differential checks, multiple API-instance tests, broader commit/failure scenarios, and production-like network/load evidence. These are local disposable-database measurements, not deployment evidence.

All 373 isolated backend tests passed. The frontend build succeeded with the existing dynamic-import and large-chunk warnings. The Purchase Save real-database differential/concurrency/rollback test passed on a disposable MongoDB replica set; `npm run test:workflow-integration` passed four tests, including the concurrent Sales/Purchase shared-stock workflow. The earlier disposable workflow and cheque suite passed five tests. Two simultaneous Sales Save requests competing for the same stock committed one sale, recorded one movement and one journal, and returned the expected insufficient-stock error for the other. Cancellation restored the starting stock.

### ERP-012 verification update

| Gate | Status |
| --- | --- |
| Implementation | Ordered batching implemented. Shared commit retry preserves an ambiguous outcome through a later transient commit error. |
| Local correctness | Partial. Mixed-unit API differential, opposite-order cross-process purchases, duplicate cancellation, cancellation overlapping two saves, rollback, and ambiguous commit checks passed. The wider lifecycle matrix remains open. |
| Local performance | Warm serial verified. All 300 saves committed across the six workload variants. Cold and concurrent performance remain open. |
| Production-representative performance | Pending representative network, workload and topology measurements. |
| Production release | Pending verification. No deployment performed. |

This run passed 381 isolated backend tests, five disposable workflow tests, both differential snapshot runs, and the expanded Purchase Save integration. The frontend build passed with large-chunk warnings. Browser workflows were not executed for this update. [Detailed results](ERP_CORE_TRANSACTION_OPTIMIZATION_REPORT.md)

### Sales lifecycle follow-up

| Gate | Status |
| --- | --- |
| Implementation | ERP-007 repeated exact-key restoration lookup eliminated in Sales Edit and Cancellation. ERP-009 purchase reposting and ERP-005 settlement were investigated. |
| Local correctness | Paired Sales API snapshots matched at 100, 500 and 1,000 lines on repeated and distinct keys. |
| Local performance | Driver traces verified 999 fewer stock reads per 1,000-line repeated-key operation. Response times are paired single observations. |
| Concurrency | The shared workflow and Purchase Save integration passed. The wider ERP-012 lifecycle race matrix remains open. |
| Browser | Existing Chrome dashboard outstanding and Receipt Entry workflows passed. Sales and Purchase lifecycle forms and Create Load were outside the browser run. |
| Production-representative performance | Pending. No sustained concurrency or controlled network-latency measurements. |
| Production deployment readiness | Pending. No deployment performed. |

The follow-up passed 381 isolated tests, five browser-enabled workflow tests, five workflow tests per differential variant, and the Purchase Save integration. The frontend build passed with existing dynamic-import and large chunk warnings. [Detailed results](ERP_CORE_TRANSACTION_OPTIMIZATION_REPORT.md)

### Unit basis and Create Load follow-up

The explicit Purchase quantity and rate basis is implemented for the tested Save, Edit and Cancellation workflows. Broader unit conversion remains open for unit hierarchies, returns, reports, printing, browser purchase workflows and large corrected mixed-unit transactions. The read-only audit operates on an offline export. [Unit correction report](ERP_UNIT_CALCULATION_CORRECTION_REPORT.md)

Create Load candidate weights now reuse one product map. The CPU differential passed with one independent lookup per product set. The observed improvement concerns the weight calculation. Candidate-list endpoint latency under representative load remains pending. [Benchmark results](ERP_BEFORE_AFTER_BENCHMARK.csv)

This run passed 384 isolated tests, the expanded Purchase integration, five browser-enabled workflow tests and the frontend build. Chrome coverage was dashboard outstanding and Receipt Entry. Production verification and deployment remain pending.

The compatibility follow-up hardened versioned Purchase creates and fully converted invoice edits, validated create packing against the scoped Product Master, and covered converted mixed-unit purchases up to 1,000 lines. Historical factors can be reused on the same stock identity during edit. Full Purchase and Sales browser lifecycles, desktop/mobile rollout, and the remaining ERP performance work remain open.

## Sales basis and transaction follow-up

In the strict preservation pass, Settle Load reduced 419 to 323 commands by skipping cheque-instrument reads for receipts confirmed newly inserted. Independent Purchase Edit fixtures extended verification of the existing metadata optimization to 100, 500 and 1,000 lines on repeated and distinct stock keys. The same-invoice Sales cancellation race committed one reversal. Browser and release gaps remain tracked separately. [Differential and preservation results](ERP_DIFFERENTIAL_TEST_REPORT.md)

The browser now submits versioned Sales creates with an explicit quantity and rate basis. Browser verification reached the Counter Sales entry form. Disposable API verification rejected a versioned request missing its basis and verified linked PCS Debit Note posting and reversal. The existing ERP-009 and ERP-005 measurements remain the latest comparative performance evidence.

The explicit Sales API and linked basic-unit Credit Note scenarios passed locally. The browser-enabled workflow covered dashboard outstanding and Receipt Entry. The Sales and Purchase forms, print and reports retain pending end-to-end verification. ERP-009 removed a stock read on a qualifying reposted line. ERP-005 removed 95 repeated bank reads from the cheque-heavy 100-bill fixture. Broad concurrency and production timing remain pending. No deployment was performed.

### Current release position

The attached historical measurements predate batching present in the worktree. Disposable verification measured 133 commands for the standard 100-bill Settle Load fixture and 21 for 1,000-line Purchase Edit. This follow-up adds integration profiling and race coverage. Financial calculations were untouched.

Release still requires the remaining lifecycle races, full operator-driven browser coverage, print/report reconciliation against committed records, and production-representative sampling. To reproduce the settlement profile, use `OUTSTANDING_TEST_SETTLEMENT_BILLS=100` with `npm --prefix backend run test:workflow-integration` against its disposable replica set. Repeat comparable fixtures at controlled network latencies and record save-to-confirmation separately from API response time.

Current regression results were 385/385 isolated backend tests, 6/6 disposable API workflow results, 6/6 browser-enabled workflow results, 5/5 Settle Load profiling and rollback workflow results, 1/1 Purchase integration, and 1/1 receipt-settlement integration. The frontend build passed with the large-chunk warning. The browser run covered the existing Dashboard, Counter Sales navigation and Receipt Entry checks. The separate full print and report matrix was not executed.

### Stock batching and release status

The HEAD-to-worktree transaction.js diff predates this pass. It contains receipt mode and salesman metadata in postReceipt and the receipt PUT handler, and journal and Settle Load linkage changes in the PUT handler. These are executable changes. The prior pass temporarily edited and restored the per-attempt idempotency guard and left no change to that guard. This pass preserved the existing transaction.js diff.

The omitted top-level bill series failure is a receipt counter versus uniqueness scope mismatch. The counter can fall back to the first allocation series while the receipt's top-level series stays absent. Independently numbered receipts can therefore both claim the same tenant/null-series/rno index key. Receipt Entry sends the top-level series from the first adjusted bill. External legacy client requirements are unconfirmed. The API and index are unchanged.

Two API processes shared one disposable database for the full-balance Receipt/Settle Load race and the existing Sales cancellation race. Failure injection after restoration in Sales Edit and Sales Cancellation verified rollback. The browser-enabled run still covers the existing Dashboard, Counter Sales navigation and Receipt Entry checks. Wider ERP-012 races, full browser lifecycles, printing and report reconciliation, compatibility fixtures and production-representative benchmark runs remain open.

Regression results were 385/385 isolated backend tests, 6/6 paired Sales lifecycle results per run, 6/6 with two API processes and rollback injection, 6/6 browser-enabled workflow results, 5/5 settlement profile and rollback results, 1/1 Purchase integration, and 1/1 receipt-settlement integration. The frontend built with its large-chunk warning. The optimized Sales samples are three local serial observations per fixture. Their nearest-rank P95 equals the maximum.

For release measurement, seed a staging replica set with the agreed synthetic 100-bill fixture and use the same API build, indexes and connection-pool settings as the intended deployment. Run at least 50 comparable saves per primary workload with fresh invoices and distinct operation identities. Run warm serial, cold-start, independent concurrent and contended groups separately. Where a staging network emulator is available, repeat warm serial and contended groups at controlled API-to-database delays of 5, 10, 20, 30 and 50 ms. Record the driver command profile, attempts, commit and checkout times, click-to-confirmed-save timing and committed-state reconciliation. This worktree session used a loopback disposable replica set and had no production-like database network measurements.

### Final verification pass and release decision

No application business rule, financial calculation or production source file was modified. The test-only changes add command budgets, cross-process receipt/settlement cases, omitted-series reproduction and counter test enrollment. This pass recommends holding production release.

| Dimension | Status |
| --- | --- |
| Financial and stock correctness | Passed for the exercised fixtures and previously captured component-level differentials. A complete pre-program baseline is unavailable. |
| Local performance | Budgets passed for the exercised optimized fixtures. Fifty Sales Save samples and six sets of fifty Purchase Save samples completed. Sales Edit/Cancellation and Settle Load retain limited local percentile samples. |
| Concurrency and atomicity | Full-balance receipt conflict, same-operation settlement replay, two partial direct payments, Sales cancellation, stock deduction conflict, counter serialization and targeted injected rollbacks passed. The remaining ERP-012 and settlement races await verification. |
| Browser | Existing Dashboard, Counter Sales navigation and Receipt Entry passed. Full Sales and Purchase, notes, load, accounting and recovery workflows unexecuted. |
| Printing and reporting | Targeted outstanding and stock valuation/movement report assertions and isolated print checks passed. Actual browser/PDF print reconciliation and broader report coverage unexecuted. |
| External clients | Omitted-series failure reproduced and rollback verified. Legacy/mobile support contract and rollout strategy remain open. |
| Production performance and rollout | No representative staging/remote latency, concurrent operator load or backup restoration evidence. The 3-second P95 is unverified. |

Regression results by run were 385/385 isolated tests, 9/9 final two-process workflows including the newly enrolled counter range, 8/8 lifecycle and injected-rollback results, 6/6 omitted-series reproducer results, 6/6 browser-enabled results, 6/6 Sales Save benchmark results, 5/5 settlement profiling/rollback results and 1/1 Purchase integration. Standalone receipt-edit passed. Its combined counter test initially skipped because the disposable port was absent and subsequently passed in the runner. Frontend build passed with the existing large-chunk warning.
