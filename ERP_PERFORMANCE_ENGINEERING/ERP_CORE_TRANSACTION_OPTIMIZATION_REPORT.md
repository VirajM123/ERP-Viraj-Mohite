# Core transaction optimization

## Sales and purchase changes

Sales Save retries a labeled transient transaction failure from the beginning, with a maximum of five attempts and bounded backoff. Each attempt uses a clean copy of the submitted body because validation mutates invoice lines. Unknown commit outcomes use the existing three-attempt commit retry and never trigger a second execution of the transaction body. A successful response is sent after commitment.

Sales stock deductions and purchase reversal checks can use the existing exact stock key directly when the line specifies a positive finite MRP and a normalized batch. The old product-level resolution remains for legacy lines that need a fallback. Quantity and lock guards still execute at the database. Purchase stock additions use a validated upsert that returns an update result. Reversals use the match count to reject a missing row.

The prior disposable integration reproduced MongoDB code 112 during catalog changes on sales and audit writes. The old Sales Save path retried ambiguous commit acknowledgements but returned a failure when a transient error interrupted the transaction body. The new bounded retry addresses that execution defect. This does not change index creation or stock business rules.

## Verification and remaining scope

The broader disposable replica-set run passed the settlement and sales/purchase workflow fixture after the initial changes. The fixture checks persisted stock, balanced journals, sales and purchase edits, cancellations, reversals and downstream reports. Separate tests distinguish retryable transaction work from a commit acknowledgement failure.

The same four-test suite passed again with a MongoDB failpoint configured to inject one labeled code 112 error on an application insert during Sales Save. The test observed failpoint consumption, one persisted invoice for the series, one stock deduction, and balanced journals. All 371 network-isolated backend tests passed, including the bounded retry budget and the unknown-commit no-replay regression.

## Startup benchmark observations

The local replica-set benchmark sent actual Sales Save requests, checked invoice line count, exact stock quantity, stock movement, and the balanced journal, and counted commands through temporary driver monitoring. Both variants retained the same new transient-retry behavior. The baseline re-enabled the old stock-resolution lookup.

| Sales lines | Variant | Save response | Stock reads | Stock writes | Aborted attempts |
| ---: | --- | ---: | ---: | ---: | ---: |
| 100 | Baseline | 6.152 s | 304 | 300 | 3 |
| 100 | Current | 5.818 s | 4 | 400 | 3 |
| 1,000 | Baseline | 6.897 s | 2,002 | 2,000 | 1 |
| 1,000 | Current | 7.527 s | 3 | 3,000 | 3 |

The startup samples include different numbers of completed stock-write passes. The 1,000-line current run spent more time retrying despite eliminating the per-line reads. This is startup evidence, with index initialization and retry activity present. It does not establish a steady-state latency comparison.

## Initialized 1,000-line comparison

The temporary benchmark preload waited for Mongoose model initialization before the API accepted requests in both variants. Each run used 1,000 one-unit lines against the same exact stock key. Both variants committed without a transaction abort and reconciled stock quantity, movement and journal values.

| Measure | Baseline | Current |
| --- | ---: | ---: |
| Save response | 2,838.49 ms | 1,119.90 ms |
| Transaction commands including commit | 2,018 | 1,018 |
| Stock lookup commands | 1,001 | 1 |
| Guarded stock writes | 1,000 | 1,000 |

The initialized local sample took 60.5% less time and issued 1,000 fewer commands. One sample per variant establishes the command savings for this fixture. It cannot establish a production P95. The remaining round trips are primarily guarded per-line stock writes. Multi-key invoices, network latency, concurrent sales, and comparable purchase timings remain unmeasured in this increment.

The production concurrency, remote-network, browser and ERP-wide transaction targets still require representative tests. This increment preserves the existing settlement, reports and frontend changes and adds no index migration. It leaves cross-module idempotency rollout, other transaction endpoints and historical stock batching for separate verification.

## Ordered stock batches

The Sales Save fast path groups exact-key deductions in the original order. Every operation keeps its own quantity and lock predicate. A mismatched modification count aborts the financial transaction. The sequential fallback then produces the original missing, locked or insufficient-stock error. The disposable suite checked a repeated key where the second line exceeded the quantity left by the first. The route reported the correct remaining quantity and preserved the original stock and invoice count.

Exact-key Purchase Edit and cancellation reversals use an ordered, session-bound bulk with verified match counts. Their prior net-quantity gate and restored-row diagnostics stay in place. Purchase Save additions now use ordered bulk writes after per-line schema-path validation; historical reversal resolution retains its existing individual operations. The two-line repeated-key fixture passed the purchase edit, cancellation, stock and ledger checks. See ERP-012 below for Purchase Save evidence and remaining gates.

### Two-key Sales endpoint comparison

Both variants ran after model initialization on a disposable MongoDB replica set. Each invoice alternated between two products, batches and MRPs in one godown. Each unit had the same tax treatment. The test reconciled persisted invoice lines, quantity, movements and one balanced journal per sale.

| Lines | Baseline save | Batch save | Baseline commands | Batch commands | Samples per variant |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 183.61 ms | 152.52 ms | 28 | 19 | 1 |
| 100 | 294.68 ms | 193.97 ms | 118 | 19 | 1 |
| 500 | 623.46 ms | 359.24 ms | 518 | 19 | 1 |
| 1,000 | 1,303.63 ms median | 457.18 ms median | 1,018 | 19 | 3 |
| 2,000 | 2,402.16 ms | 1,318.28 ms | 2,018 | 19 | 1 |

The 1,000-line nearest-rank sample P95 was 2,166.20 ms before and 488.85 ms after. With three runs this statistic equals the maximum. The median summed duration of stock update driver events fell from 518 to 176 ms. Individual document updates still run in MongoDB. The batch removes intermediate driver round trips.

The following breakdown uses the first 1,000-line observation pair and includes application-to-MongoDB driver duration. It excludes browser rendering and nontransactional session establishment.

| Transaction command and purpose | Count before → after | Driver ms before → after |
| --- | ---: | ---: |
| Mas_Account customer and credit lookups | 2 → 2 | 1 → 2 |
| Mas_Company selected company read | 1 → 1 | 7 → 1 |
| Mas_Godown selected godown read | 1 → 1 | 28 → 1 |
| Mas_GeneralSetup1 firm sales rules | 1 → 1 | 1 → 1 |
| Mas_Product tax, pricing and historical metadata | 3 → 3 | 4 → 3 |
| Mas_Stock trusted pricing read | 1 → 1 | 8 → 0 |
| T_Sal_Header credit aggregation | 1 → 1 | 1 → 2 |
| T_OpeningTransaction opening balance read | 1 → 1 | 1 → 1 |
| T_Sal_Header sales lookup | 1 → 1 | 1 → 1 |
| Mas_Stock guarded deductions | 1,000 → 1 | 810 → 191 |
| T_Sal_Header invoice insert | 1 → 1 | 11 → 12 |
| Acc_Journal posting version read | 1 → 1 | 1 → 1 |
| Acc_Journal balanced posting insert | 1 → 1 | 0 → 0 |
| Sys_AuditEvent audit insert | 1 → 1 | 11 → 11 |
| Inv_StockMovement consolidated movement insert | 1 → 1 | 1 → 1 |
| commitTransaction | 1 → 1 | 70 → 40 |

Zero means below the millisecond resolution of driver timing. Fixture coverage excludes multiple godowns on a single invoice, which uses a common godown field. Multi-tenant scaling, mixed tax and scheme workflows, and representative network timings remain open.

## Same-scope settlement numbering

New receipts sharing an explicit date and series can consume a contiguous range inside the same settlement transaction. The first number uses the existing floor and increment rules. The remaining increment targets the same counter at the known first value. Mixed date or series requests and legacy numeric representations keep their individual increments. All receipt validation and existing per-receipt inserts remain in place.

The local 100-bill and 97-receipt pair reduced counter commands from 98 to 3 and whole transaction commands from 218 to 123. Confirmation was 1,164.69 ms before and 1,158.10 ms after. The two runs each had one attempt, and commit duration was 535 and 529 ms respectively. Single samples demonstrate command savings for this fixture. They provide little evidence of local wall-clock improvement. Both reconciled unique sequential numbers, allocations, journal balance, audit rows and replay. Concurrent direct-receipt numbering across mixed years and series remains open.

The existing headless Chrome scenario passed against the disposable API and database. It signed in, displayed the scoped outstanding amount of ₹300 and refreshed it to ₹301 after a fixture update and a settlement event. This exercised browser sign-in, report retrieval and refresh. Transaction forms were exercised through API fixtures.

A separate real MongoDB test exposed an older-counter compatibility issue. Reusing the upsert filter as its insert defaults let Mongoose add `__v: 0` to the next increment's query. A historical counter without that field then failed to match. The service now gives Mongoose separate objects. The rerun verified an intentional range rollback restored the original value, a concurrent ordinary increment and range reservation produced exactly the next five numbers, and the other firm's counter stayed at its original value.

### Purchase Save: measured ordered stock batch (ERP-012)

Purchase Save now prevalidates each stock update's `$set` paths, then sends the original per-line upserts as an ordered `Stock.bulkWrite` inside the existing transaction. Keeping each operation (rather than aggregating by stock key) preserves sequential quantity increments and last-line rate/metadata behavior. An unmatched operation aborts the transaction. The route now uses the existing bounded `runRetryableTransaction` helper for labeled transient conflicts; unknown commit results still use the helper's commit-only retry path and are never replayed as transaction work.

The real API ran against a disposable MongoDB 8.2 replica set. A captured normalized baseline from the original per-item update implementation was compared with the ordered bulk candidate. The integration fixture covered repeated stock keys at 1, 10, 100, 500, and 1,000 lines and 1,000 distinct keys; it checked stock quantities/rates, invoice totals, movements, balanced journals, audit rows, counters, and rollback. Baseline and candidate snapshots matched. Driver command monitoring showed one stock write command per original line versus one stock bulk command per save (16 total commands for repeated keys, 17 for unique keys).

The initial matched comparison and a later rerun after adding transaction retries produced these 1,000-line measurements. Both use three local samples per variant; the rerun is the current-route measurement:

| Key pattern | Baseline P50 / P95 | Batched P50 / P95 | Baseline total / stock commands | Batched total / stock commands |
| --- | ---: | ---: | ---: | ---: |
| Repeated key | 900 / 975 ms | 373 / 401 ms | 1,015 / 1,000 | 16 / 1 |
| 1,000 unique keys | 962 / 1,031 ms | 467 / 475 ms | 1,016 / 1,000 | 17 / 1 |

Two concurrent saves against one existing stock key initially reproduced a MongoDB code 112 `TransientTransactionError`; without a route retry one request returned 500. With the bounded retry helper both committed, stock included both increments, and command monitoring observed three transaction attempts for the two requests. Two concurrent purchases in the same voucher series received distinct numbers 1 and 2. Concurrent upserts against one missing stock key also committed with one stock row and the combined quantity. Concurrent saves with the same stock identity in two distributor/firm scopes updated only each tenant's stock. A separate disposable workflow raced Sales Save with Purchase Save on the same stock key; both journal/movement records reconciled and reversing both returned stock to its starting quantity. A test-only hook threw immediately after the successful stock bulk write; the failed request left no invoice, stock change, movement, journal, audit row, or document counter.

The warm local follow-up measured 50 saves each at 100, 500 and 1,000 lines for repeated and unique keys. All 300 committed with zero transaction retries in these serial workloads. At 1,000 lines the P95 was 494.68 ms repeated and 633.13 ms unique. Use `$env:PURCHASE_SAVE_BENCHMARK='1'; npm --prefix backend run test:purchase-save-integration` to rerun against the disposable replica set. [Benchmark measurements](ERP_BEFORE_AFTER_BENCHMARK.csv)

The cross-process test committed two invoices in the same series with opposite stock-key order against one existing and one missing row. It verified stock quantities, committed-order rates, voucher sequencing, supplier journal entries, movements, and audit records. The commit fault test allowed MongoDB to commit and then injected a lost acknowledgement followed by a transient commit retry error. The API surfaced the ambiguous result and the database contained exactly one committed invoice with its complete effects. The shared helper now retains the uncertain commit error through that sequence.

The mixed PCS, BOX and BAG invoices matched the normalized snapshot from a disposable server using the pre-batch per-line stock writer. The comparison included stock and packing metadata across two godowns, invoice values with discounts and GST, journals, movements, counters and audit records. The API checks also reconciled supplier credit and verified tax splits and combined movement quantities. Counter, journal, audit and post-bulk fault tests independently verified rollback. Two simultaneous cancellations of the same purchase produced one reversal, zero residual stock from that purchase, zero net supplier journal balance, and one cancellation audit record.

Pre-existing BOX calculation discrepancy. The purchase UI multiplies the entered quantity by the pack size for displayed gross calculations. The UI sends the entered quantity to standard Purchase Save, where the server computes stock and financial totals from that quantity. The fixture confirms the stored behavior for both stock writers. This discrepancy needs its own business-rule decision.

An overlapping two-key Purchase Save, Purchase Cancellation and independent new-key Purchase Save also reconciled. The test allows the existing cancellation endpoint to return a write conflict and verifies that the original invoice remains active before reissuing cancellation in that case.

ERP-012 remains open for wider lifecycle races, multi-key Sales/Purchase overlap, and production-representative load. Sales Edit uses separate stock restoration and reposting passes and Sales Cancellation uses the restoration pass. These call sites share the stock helper covered by ERP-007. ERP-009 tracks Purchase Edit and Cancellation reversals and ERP-005 tracks Settle Load Save. No new optimization was verified for those paths.

### ERP-007 Sales restoration

Sales Edit and Sales Cancellation now reuse the most recent MongoDB post-update stock document for repeated exact keys within a restoration pass. Each line still writes in its original order. An ambiguous or legacy key retains the existing lookup and invalidates the cached rows before the next line. The subsequent Sales Edit deduction pass remains separate.

Paired disposable replicas exercised the actual edit and cancellation APIs at 100, 500, and 1,000 lines on one stock key and on distinct keys. Snapshots matched for the tested invoice detail and totals, stock quantity and rates, journal versions and entries, movements, and audit actions. Separate assertions verified customer ledger balance and cancelled status. The 1,000-line repeated-key cases each removed 999 stock reads. Distinct-key workloads retained their original stock-read and write counts. [Benchmark results](ERP_BEFORE_AFTER_BENCHMARK.csv)

### ERP-009 and ERP-005 investigation

Purchase Cancellation already batches exact-key reversals. Purchase Edit reposting still resolves the latest product stock row per line and uses it for rate, packing and lock fallbacks. Replacing that lookup requires a differential fixture that changes which row supplies the fallback during the repost.

One 100-bill settlement with 97 receipts, including 96 cheques, used 514 MongoDB commands, took 999 ms through the save response and 1,004 ms through status confirmation. The internal receipt stage took 832 ms of a 991 ms transaction. Command monitoring observed 96 each for cheque identity reads, bank account reads, cheque instrument inserts and cheque lifecycle event inserts. Commit took 6 ms and driver checkout events totalled 8 ms. This is a different payment mix from the earlier 123-command result. No settlement optimization or production P95 was verified.

Two cash-heavy runs with 97 receipts and two cheques took 1,667 ms and 860 ms. The observation windows contained 433 and 171 commands, including 17 and seven startup index commands, with four and three transaction attempts respectively. These runs show how startup and retries affect elapsed time and command counts. They do not establish the cause of each transient failure. For staging, run the same fixture against isolated synthetic data with the intended indexes in place, measure cold startup separately, and collect at least 50 samples per payment mix and contention level. Capture commit confirmation and report the actual network profile with the results.

### Shared transaction helper

`runRetryableTransaction` is used by Purchase Save and Sales Save. The 19 direct commit-helper call sites cover Sales Edit and both sales cancellation routes, desktop purchase reconciliation, Purchase Edit and Cancellation, stock adjustment create/edit/delete, load create/edit/delete and load transfer, and Credit Note and Debit Note lifecycle operations. The isolated helper suite and the disposable Purchase Save lost-acknowledgement scenario passed. The per-caller fault-injection matrix remains pending.

### Open business-integrity issue for Purchase BOX quantity

The Purchase UI multiplies entered BOX quantity by box pack for the displayed gross. Standard Purchase Save computes gross from submitted quantity and purchase rate, then applies sequential discounts and GST. It increments stock by submitted quantity plus free quantity. In the verified BOX line, quantity 12 and pack 6 at rate 60 give a display basis of 72 and gross of 4,320 at that rate. The server stored gross 720, taxable 648 after the 10% discount, and a stock increment of 13 including one free unit. The invoice journal and supplier balance reflect the persisted invoice total. The intended rate unit and expected Purchase Register amount require business confirmation.

Sales and Credit Note use the sales validator, which applies BOX/BAG conversion to billed quantity. Debit Note uses the purchase validator. Those code paths alone establish neither the form-level discrepancy nor its absence. The desktop purchase import has an explicit BOX calculation branch.

Proposed correction after approval is to define the entered unit, rate unit, base-unit conversion and free-quantity semantics in one contract for each affected form. Reconcile displayed gross, discounts and GST against the persisted invoice, stock movements and valuation, supplier/customer ledgers, and reports. Cover PCS, BOX, BAG, historical records, imports, mixed lines and create/edit/cancel. Keep existing historical records intact.

### Create Load candidate weight calculation

The candidate-list endpoint already retrieves the required product masters in one query. It now builds one keyed lookup for all candidate bills instead of rebuilding the complete map on every bill. Tests check saved weight snapshots, free quantities, rounding, and unknown results. A 50-sample CPU differential verified identical weights at 100, 500 and 1,000 bills. Database commands and weight semantics are unchanged by this path. Create Load and Edit Load mutation concurrency and production latency remain open. [Benchmark results](ERP_BEFORE_AFTER_BENCHMARK.csv)

The separately authorized Purchase conversion correction is now implemented for the explicit rate-basis path. [Unit correction report](ERP_UNIT_CALCULATION_CORRECTION_REPORT.md)

## Transaction follow-up

The next ERP-005 change reduced the 96 cheque-instrument existence reads to zero for MongoDB-confirmed new receipts in the 100-bill workload. The paired test kept 97 receipts, 96 cheque instruments, 96 receive events, and one bank lookup. Total commands fell from 419 to 323. The single local save observations were 1,106 ms and 958 ms. The separate cash-heavy run with two cheques recorded 135 commands and 479 ms. Timing percentiles and concurrent direct Receipt versus Settle Load remain open.

ERP-009 matched independent expected state at 100, 500 and 1,000 qualifying reposted lines. Total commands at those sizes fell from 220 to 120, 1,020 to 520, and 2,020 to 1,020 on both repeated and distinct keys. Purchase Edit retains one write per reposted line and its ordered reversal. [Benchmark results](ERP_BEFORE_AFTER_BENCHMARK.csv)

ERP-009 Purchase Edit can skip the stock metadata read when the line resolves an exact key and already supplies positive sales rate and packing values plus lock status. The single-line disposable comparison observed one stock read on the fallback path and zero on the explicit path, with identical resulting quantity, rates, packs, lock and supplier net. Larger differential and latency measurements are pending.

ERP-005 Settle Load reuses validated house-bank keys within each transaction attempt. A 100-bill fixture with 97 receipts and 96 cheques on one bank observed bank reads 96 → 1 and total commands 514 → 419. Local save time was 999.44 ms in the earlier comparison run and 698.48 ms in the updated run. Allocation, receipt numbering, postings, cheque events, and commit confirmation remained covered by workflow assertions. These are single observations. Production P95 remains unverified.

### Current worktree verification

The 100-bill fixture recorded 133 commands in five ordinary runs and 134 in one earlier failure-injection run, compared with the previously reported 323. The supplied worktree already contained ordered cheque/event inserts, batched receipt journals and audits, guarded allocation batching and ordered Purchase Edit reposts. One 133-command profile comprised 97 receipt upserts and 36 other commands. The per-receipt upserts return the authoritative receipt and MongoDB insertion metadata used for existing receipts and cheque handling. Replacing them with bulk writes needs a differential proof for both outcomes and retry behavior.

Cheque batching retained one bank lookup, one instrument insert command and one event insert command. Journal work used one lookup and one insert. Receipt upserts were the largest group by elapsed driver time in the failure-injection profile (97 calls, 128 ms total, 1 ms median). Six sales-header updates were the next largest group (70 ms total, 13 ms median). The monitor reports count, total and median by collection/command and records background index commands separately.

Five fresh-process local observations yielded endpoint P50 1,047 ms and nearest-rank P95/max 1,269 ms. They do not establish production-representative P95. The fixture also ran at 50/100/200 bills with same-bank cheque-heavy and cash-heavy mixes. The 50-bill cheque-heavy observation overlapped index initialization and retried, so it is unsuitable as a comparable serial latency sample.

#### Measured 133-command profile

The successful request following the injected rollback took 726.5 ms. It used one attempt, with 7 ms for commit and 4 ms for connection checkout. Driver durations are recorded in whole milliseconds.

| Command and collection | Calls | Total ms | Median ms |
| --- | ---: | ---: | ---: |
| find Mas_Register | 1 | 1 | 1 |
| find settleloadsaveoperations | 1 | 1 | 1 |
| find T_Load_Header | 1 | 2 | 2 |
| find T_SettleLoad | 1 | 1 | 1 |
| find T_Sal_Header | 3 | 9 | 2 |
| find T_Receipt | 2 | 22 | 11 |
| update T_Sal_Header | 6 | 64 | 11 |
| findAndModify T_SettleLoad | 1 | 5 | 5 |
| aggregate T_Receipt | 1 | 18 | 18 |
| find Mas_Salesman | 3 | 3 | 1 |
| update T_SettleLoad | 4 | 7 | 1.5 |
| update Sys_DocumentCounter | 2 | 2 | 1 |
| findAndModify Sys_DocumentCounter | 1 | 1 | 1 |
| findAndModify T_Receipt | 97 | 171 | 2 |
| find Mas_OtherAccount | 1 | 1 | 1 |
| insert T_ChequeInstrument | 1 | 12 | 12 |
| insert T_ChequeLifecycleEvent | 1 | 58 | 58 |
| find Acc_Journal | 1 | 32 | 32 |
| insert Acc_Journal | 1 | 14 | 14 |
| insert Sys_AuditEvent | 1 | 13 | 13 |
| update T_Load_Header | 1 | 2 | 2 |
| insert settleloadsaveoperations | 1 | 1 | 1 |
| commitTransaction | 1 | 7 | 7 |

### ERP-007 ordered Sales stock writes

The 1,000-line Type A change reduced Sales Edit from 2,000 to two stock write commands and Sales Cancellation from 1,000 to one. The captured pre-change run used 2,023 / 3,022 total commands for Edit and 1,017 / 2,016 for Cancellation, repeated / distinct. The checked optimized run used 25 / 26 and 18 / 19 respectively. Restoration completes before deduction. The existing stock-availability and lock filters still guard deductions.

### Settle Load receipt-write investigation

The installed driver BulkWriteResult exposes upsertedIds keyed by operation index and aggregate matchedCount. It supplies no matched receipt post-image. The existing findOneAndUpdate uses both the authoritative post-image and matching MongoDB upsert metadata. A bulk design would need reliable follow-up retrieval and an authoritative operation-to-receipt mapping for every match, including duplicate references and retry attempts. The 97 receipt upserts remain in place. The new local verification took 952 ms and used 133 commands with one transaction attempt. The previous five-sample P50 / P95 remains 1,047 / 1,269 ms.

### Final command regression coverage

Guarded targets use a small allowance for validation and wire-count measurement overhead. The exact stock-write assertions catch a return to per-line writes. Sales Save permits 27 total commands and one stock write for the 1,000-line fixture. Purchase Save permits 25 and one. Purchase Edit permits 29 and two. Sales Edit permits 34 and two. Sales Cancellation permits 27 and one. The one-attempt 100-bill cheque-heavy Settle Load fixture permits 141 against its 133 reference. The checks run through the opted-in disposable fixtures and preserve historical differential runs where applicable.

| Mutation family | Current verification classification and evidence |
| --- | --- |
| Sales Save, Edit and Cancellation | Verified correct and optimized for tested fixtures. Local API counts, stock and accounting checks and cancellation conflict coverage passed. Full browser lifecycle remains pending. |
| Purchase Save and Edit | Verified correct and optimized for tested fixtures. Local performance, ledger and stock evidence passed. Purchase cancellation has targeted API/rollback coverage and wider verification pending. |
| Credit Note and Debit Note | Targeted API return, reversal and excess guards exercised. Browser return matrix and broader concurrent returns remain pending. |
| Receipt and receipt edit | Verified for scoped allocations, duplicate identity, existing settlement linkage and tested cheque behavior. Omitted series is a confirmed functional failure with external compatibility pending. |
| Payment | Targeted deposit, allocation, accounting and reversal assertions passed. Full browser and print verification pending. |
| Create Load, Edit Load and Settle Load | Targeted load assignment and settlement API verification passed. Production performance, browser workflows, broader races and report reconciliation pending. |
| Stock Transfer, Adjustment, Damage and Opening Stock | Stock reports and selected integration paths have coverage. Full mutation-specific concurrency and browser verification pending. |
| Cheque and PDC Docket | Targeted cheque lifecycle, rollback and PDC eligibility passed. Full docket lifecycle and printing verification pending. |
| Bank Reconciliation, Journal Voucher and Contra Voucher | Verification pending for this release gate. |
| Import workflows | Isolated desktop import coverage passed. External clients and full end-to-end workflows pending. |

The existing module and API inventory lists discovered mutation routes individually. Other significant mutations without dedicated evidence remain verification pending. Passing a targeted fixture does not establish every variant of its mutation family.

A subsequent receipt conflict fix was limited to the HTTP response for the specific null-series unique-key collision. Settle Load stayed at 133 commands in the 100-bill cheque-heavy profile. Its latest concurrent-verification observation was 1,779 ms with one attempt. This is a single local sample.
