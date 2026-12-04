# Accounting performance

Credit Control now totals sale and opening balances in a single pass. Invoice amount fallback, subtraction of allocated amounts, positive-only outstanding, exact account-code matching and due-date comparison remain in use. The report preserves input account order and duplicate accounts.

The benchmark compares calculation time outside HTTP and MongoDB. Prior settlement journals and audit batches remain inside the transaction. Full company ledger, taxation and opening-balance reconciliation is pending. [Prior journal evidence](../SETTLE_LOAD_TRANSACTION_INTEGRITY_REPORT.md)
