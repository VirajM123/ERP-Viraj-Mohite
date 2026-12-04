# Large-workload scalability

The 1,000-account and 20,000-bill Credit Control benchmark verified identical rows in the tested fields. Its median calculation was 1.13 ms and sample P95 2.05 ms after the change. This fixture is report processing.

An initialized local Sales Save fixture with 1,000 one-unit lines on one stock key committed in 1.12 seconds, compared with 2.84 seconds for the baseline. The test verified stored line count, stock quantity, stock movement and journal balance. Driver commands fell from 2,018 to 1,018.

Each variant has one initialized sample. Startup retry samples, multi-key invoices, remote latency, 2,000-item imports and 1,000-row browser interactions have different evidence or remain open. [Core benchmark details](ERP_CORE_TRANSACTION_OPTIMIZATION_REPORT.md)

A subsequent comparison sent 1,000 lines across two stock keys. The median of three saves fell from 1.30 seconds to 0.46 seconds and the driver command count fell from 1,018 to 19. One 2,000-line sample also reconciled at 1.32 seconds after the batch optimization. These are local Sales Save results. Mixed tax, large imports and concurrent multi-tenant scenarios remain open.

## Purchase Save

The disposable MongoDB 8.2 replica-set API test compared the original per-line update loop with the ordered stock batch. For 1,000 repeated-key lines, the three-sample median was 900 ms before and 373 ms after; stock update commands fell from 1,000 to one (1,015 total transaction commands to 16). For 1,000 unique keys, the median was 962 ms before and 467 ms after; stock update commands likewise fell from 1,000 to one (1,016 total commands to 17). P95 is the maximum of three samples, so this is not reliable production-tail evidence.

The 50-sample warm local run at 1,000 lines measured 349.86 ms P50, 494.68 ms P95, and 556.51 ms maximum for repeated keys. Unique keys measured 439.38 ms P50, 633.13 ms P95, and 722.96 ms maximum. Both workloads committed all 50 requests without a transaction retry. The six 100-, 500-, and 1,000-line results are in the benchmark CSV. [Benchmark measurements](ERP_BEFORE_AFTER_BENCHMARK.csv)

Two API processes also committed concurrent purchases against an existing and a missing stock key in reverse order. Cold-start, concurrent latency, and representative network/load measurements remain pending. [Core transaction report](ERP_CORE_TRANSACTION_OPTIMIZATION_REPORT.md)

## Sales Edit and Cancellation

At 1,000 lines on one stock key, Sales Edit went from 3,022 to 2,023 commands and 2,564 ms to 1,672 ms. Sales Cancellation went from 2,016 to 1,017 commands and 2,064 ms to 912 ms. These are paired single observations. Each operation removed 999 stock reads and retained its stock writes. Distinct-key command counts were unchanged. The stock and financial snapshots matched across all six workload shapes. [Benchmark measurements](ERP_BEFORE_AFTER_BENCHMARK.csv)

For the Create Load candidate list, 50 isolated calculations over 1,000 bills and 1,000 products measured P50 96.54 ms before and 2.94 ms after, and P95 132.22 ms before and 6.38 ms after. Every bill retained its weight. These are CPU measurements for the weight calculation.

## Follow-up scope

ERP-009 evidence currently covers one reposted line with complete metadata. Large Purchase Edit and Cancellation measurements remain pending. The latest ERP-005 command comparison is for 100 bills and 97 receipts with 96 cheques. [Benchmark results](ERP_BEFORE_AFTER_BENCHMARK.csv)

### Current 1,000-line verification

Purchase Edit used 21 commands for each 1,000-line key distribution, including two stock commands and no stock reads in the disposable fixture. Sales Edit recorded 2,023 commands for repeated keys and 3,022 for distinct keys. Sales Cancellation recorded 1,023 and 2,022 respectively in the browser-enabled run, with 1,000 stock writes in each case. These are local endpoint observations.

The repeat browser-enabled run recorded 2,023 / 3,028 commands for repeated / distinct Sales Edit and 1,017 / 2,022 for Sales Cancellation. The distinct Edit variation came from additional transaction commands. The stock read and write counts were identical to the first run for each variant.

### ERP-007 batched 1,000-line lifecycle

| Operation | Repeated commands before / after | Distinct commands before / after | Stock writes before / after |
| --- | ---: | ---: | ---: |
| Sales Edit | 2,023 / 25 | 3,022 / 26 | 2,000 / 2 |
| Sales Cancellation | 1,017 / 18 | 2,016 / 19 | 1,000 / 1 |

Purchase Edit revalidated at 21 commands per case, with two stock write commands and no stock reads, across six 100/500/1,000-line repeated and distinct fixtures.

### Final repeated local measurements

Sales Save used one stock write in 50 successful 1,000-line serial runs. The complete monitored request window recorded 23 total commands, versus the historical 19-command reference from a prior measurement. Purchase Save used 16 commands for repeated and 17 for distinct keys at 1,000 lines, with one stock write in every measured run. Purchase Edit again used 21 commands and two stock writes at all six size/key variants. Sales Edit and Cancellation retained 25/26 and 18/19 commands respectively in the final lifecycle run.

The release-blocker rerun retained the stock command budgets and exercised failure injection in Sales Edit and Cancellation. Purchase Edit was re-exercised with its existing repost rollback fixture. Prior serial percentiles remain the comparison record.
