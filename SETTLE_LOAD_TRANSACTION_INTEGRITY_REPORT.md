# Settle Load transaction integrity

Allocation still aggregates historical receipts and conditionally reserves the amount on the scoped invoice. The new fast path checks invoice identity and distributor/firm scope before using the lean invoice from the same transaction. The original read path remains available to existing callers.

The added isolated regressions exercise the scoped fast path, rejection of a different firm, a delayed commit, and temporary status endpoint failure. The extended replica-set case submits a partial cash receipt, replays the settlement operation, and checks the saved allocation and balanced journal.

The replica-set cases with 100, 150 and 200 bills passed reconciliation for 97, 147 and 197 partial cash receipts respectively. The tests checked the operation marker and same-key replay, persisted invoice balances and load assignments, distinct numbers, and one balanced journal per receipt. These checks cover the specific fixture mix. The broader integration suite failed later with a transient catalog write conflict in the separate sales route.

Outstanding release checks include duplicate submission under concurrency, receipt numbering contention, legacy posted-receipt recognition, mixed cheque and PDC cases, cancellation and stock reversals, and lost or rolled-back transactions across a browser refresh. Prior direct-receipt replay and separate sales write-conflict observations require independent reconciliation.

Phase 2 adds a real replica-set history fixture covering legacy applied amounts, discounts, opening allocations, reversed receipts, reference types and cross-firm exclusion. The endpoint fixture also rejects an over-allocation and verifies that its operation marker, invoice allocations and receipts did not survive rollback. Successful replays check sequential receipt numbers, journal version and balance and audit contents. The final isolated suite passed 366 tests.

The existing standalone cheque lifecycle replica-set test also passed, covering rollback and repeat-safe legacy migration. It does not substitute for a mixed-cheque Settle Load fixture.
