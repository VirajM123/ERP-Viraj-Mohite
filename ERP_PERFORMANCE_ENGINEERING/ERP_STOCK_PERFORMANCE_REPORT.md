# Stock performance

Existing stock movement logging already consolidates rows before its ordered session-bound insert. The sales and purchase stock paths still contain guards around quantity, batch, and MRP. This increment preserves those writes. The prior catalog conflict on a sales write is a release blocker for that workflow.

Measure stock-row resolution, guarded writes and movement posting separately for sale, purchase, transfer and reversal fixtures. Compare the complete stock key and quantities before replacing individual operations.

Ordered Sales Save deductions now preserve the guard per stock line. The regression suite verified rollback when a repeated key exhausted stock and when two saves competed for one stock row. The valid sale produced one movement and journal, and cancelling it restored the original quantity. Exact-key Purchase reversals also batch with match-count validation. [Measured command results](ERP_CORE_TRANSACTION_OPTIMIZATION_REPORT.md)
