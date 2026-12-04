# Settle Load index optimization

This patch removes a duplicate invoice query by reusing the scoped invoice already resolved in the write transaction. It deploys no index migrations.

The code declares invoice reference and receipt-series numbering indexes and a legacy receipt-line index. The tenant-wide receipt-number sort and current invoice-ID receipt lookup still require representative execution plans before considering compound indexes. Collect returned rows, examined keys and documents, blocking sort stages, and write cost. Compare current and legacy branches separately. Production index coverage is unverified.

## Phase 2 disposable query plans

With 147 scoped synthetic receipts, MongoDB chose the following plans for the individual lookup shapes. The candidates were created only after the timed settlement run.

| Lookup | Existing plan | Candidate plan |
| --- | --- | --- |
| Tenant-wide latest receipt number | Blocking sort and 147 keys examined | Ordered index scan and 1 key examined |
| Current invoice ID within receipt lines | 147 keys and 147 documents examined | 1 key and 1 document examined |
| Legacy bill series and number | 1 key and 1 document examined | Existing legacy index retained with the same counts |

These plans characterize the synthetic data. Confirm live index coverage, actual tenant query shapes and the write cost before scheduling production changes.

## Migration and rollback

The standalone script defaults to read-only preflight. Set `SETTLE_LOAD_INDEX_URI` and `SETTLE_LOAD_INDEX_DATABASE` explicitly and use the standard staging and production approval process for index changes.

```powershell
node backend/scripts/settlementReceiptLookupIndexes.js preflight
node backend/scripts/settlementReceiptLookupIndexes.js apply
```

Keep the names reported as created by the migration. Verify the query plans and monitor write latency and index build load. If rollback is needed, run the command below for each affected index that was created by this rollout.

```powershell
node backend/scripts/settlementReceiptLookupIndexes.js rollback settlement_receipt_number_lookup
node backend/scripts/settlementReceiptLookupIndexes.js rollback settlement_invoice_receipt_lookup
```

The script checks the named index's shape and leaves equivalent indexes with independent names in place. Production index changes remain pending.

The disposable script verification exercised preflight, apply, preflight with both indexes installed, and rollback of each named index.
