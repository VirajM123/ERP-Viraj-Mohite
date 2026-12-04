# Historical Purchase unit audit

Run `node backend/scripts/auditPurchaseUnitBasis.js <purchase-export.ndjson>` with an approved offline export. Each line contains an `invoice` object and may include `movementQuantity` and `supplierJournalCredit`. Use original posting quantities and credits for cancelled invoices, before cancellation reversals. The script reads only the supplied file and emits JSON findings. It does not connect to MongoDB.

Only a stored explicit quantity and rate basis supports confirming a discrepancy. A historical packed line without that basis is potential, because a valid selected-unit rate can produce the lower gross. Missing stock or journal evidence is insufficient to certify a transaction as valid. This audit covers Purchase quantity, gross, GST, net, stock movement and supplier posting. It does not classify historical weight or verify other transaction modules.

Synthetic input verified that an unmarked BOX line is potential, a valid selected-unit BOX rate is valid, and a marked line with incorrect quantity, amount, movement and journal is confirmed. No production export was reviewed. Any proposed historical repair requires confirmation of rate and packing evidence and review of affected stock, journals, tax reports, linked returns, and the financial period before separate authorization.

## Sales scope

The offline executable still classifies Purchase exports. Do not pass historical Sales data through the Purchase calculator. A dedicated Sales audit needs entered and stored quantities, saved factor and rate basis, movement totals, and journal revisions. Those details may be missing from legacy Sales and Credit Notes.
