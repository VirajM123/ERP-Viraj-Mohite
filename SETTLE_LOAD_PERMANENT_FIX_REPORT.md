# Settle Load implementation report

The current patch addresses the Receipt opening path, overlapping refreshes, recovery after an ambiguous save and a redundant transaction read. The full 2–3 second acceptance target is pending.

- The Receipt dialog opens with the selected invoice and a loading message. The amount comes from a fresh balance request. The Save Receipt button is enabled only after the balance and lookup requests succeed. The preview-number request was removed from this form because the server assigns the committed number.
- The Adjust editor cancels older requests and checks the active scope before applying the response. It shows progress while the existing invoice and mapping calls run.
- Posted-receipt refresh allows one request in flight and coalesces overlapping triggers into one follow-up. Periodic, focus and event refreshes retain their existing entry points.
- An ambiguous save checks its operation marker automatically with bounded backoff and jitter. The normal success path makes no extra status request. Confirmation polling never issues a new POST. If the window expires, the existing same-key retry remains available.
- Save completion leaves a newer on-screen draft open and ignores responses after navigation or a firm switch.
- The receipt loop passes its immediately preceding, scoped lean invoice result into allocation. This removes one redundant invoice read per new receipt. Historical allocation, ambiguity checks, conditional balance reservation, receipt numbering and transaction commit still use their existing paths.

Baseline revision was `9d5ec2d09f18e3d897a3d778084228c1441f0979` with existing working-tree changes. Prior measurements in `SETTLE_LOAD_PERFORMANCE_AND_INTEGRITY_REPORT.md` cover an isolated bill-type phase. Its timings are not a baseline for a full settlement.

The isolated backend suite passed all 363 tests, and the production frontend build passed. Fresh runtime checks used a disposable local MongoDB 8.2.3 replica set. The 100-bill fixture posted 97 partial cash receipts and confirmed the operation in 2.976 seconds. The 150-bill fixture posted 147 and confirmed in 3.055 seconds. The 200-bill fixture posted 197 and confirmed in 3.020 seconds. Each fixture had one additional eligible bill without a receipt, one transferred bill and one invoice removed from the load. These are single loopback client samples with an additional commit-marker read, so they provide neither browser timing nor a P95. The broader integration run failed later on a catalog write conflict in the separate sales endpoint.

Remaining work includes production-representative timings, browser interaction, refresh recovery, measured historical allocation and numbering changes, and complete financial reconciliation.

A comparable single 100-bill baseline sample confirmed in 2.305 seconds. It used the prior redundant invoice lookup with the rest of the current save handler held constant. The current sample was slower by about 0.67 seconds despite eliminating one lookup per receipt. These samples alone cannot establish a latency improvement or regression.

The prior isolated suite had one failure because the extracted Adjust test lacked its posted-receipt helper. The test fixture now supplies the helper and the new receipt request context. This harness change leaves the production Adjust and Receipt validations in place.

Phase 2 batches invoice and history reads, guarded allocation writes, journal posting and receipt audit insertion in the existing financial transaction. It also skips redundant counter-floor updates. The new command and timing comparison is recorded in the Phase 2 report. [Advanced backend optimization report](SETTLE_LOAD_ADVANCED_BACKEND_OPTIMIZATION_REPORT.md)
