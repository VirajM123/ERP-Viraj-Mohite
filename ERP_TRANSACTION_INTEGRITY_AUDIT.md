# ERP transaction integrity baseline

The current implementation follow-up and test evidence are in Section 7 of
`ERP_TRANSACTION_INTEGRITY_REPORT_AND_SOLUTIONS.txt`. The entries below
include historical checkout notes, including differences from the current source.

December 1, 2026. This partial audit covers the source paths listed below and the isolated backend test suite. The outstanding report follow-up records the changes made after the baseline.

| Transaction or report | Source dependencies inspected | Current source behavior |
| --- | --- | --- |
| Purchase bill create and edit | Purchase header, stock, accounting journal, `Inv_StockMovement` | Create records a purchase stock-in movement before committing. Edit replaces the recorded purchase movement within the same session. See [create](backend/server.js#L11032) and [edit](backend/server.js#L11572). |
| Purchase cancellation | Active purchase header, stock, accounting reversal, `Inv_StockMovement`, audit | The handler checks the projected stock outcome before decrementing stock. It marks the purchase cancelled, reverses the journal, records the cancellation movement and audit event, and then commits. See [cancellation](backend/server.js#L30385). |
| Stock Movement report | `Inv_StockMovement` | The report reads the movement collection. Source inspection confirms purchase movement writes now exist. Historical movement coverage and report totals still require database verification. See [report source](backend/p0Features.js#L1192). |
| Sales Service create, edit and delete | `T_SalesService` and audit events | The handlers persist or deactivate the voucher and write an audit event in a MongoDB transaction. They contain no journal posting or reversal call. If these vouchers are intended to post revenue, debtor balances or Output GST, the missing integration is at the voucher write paths. See [Sales Service routes](backend/service.js#L234). |
| Desktop historical sales import | Sales stock helper and existing regression assertion | The zero-quantity branch continues after optionally retaining the item for an outward operation. The test requires `continue` immediately after the condition, so its source-pattern assertion fails. The failure alone establishes no stock balance discrepancy. See [stock helper](backend/server.js#L12491) and [assertion](backend/test/desktop-import.test.js#L379). |

The purchase source checks supersede the November 30 audit's claims that purchase create and edit omit stock movements and that cancellation performs an unchecked decrement. They do not establish that older transactions have complete movement histories.

## Verification and open acceptance criteria

`npm.cmd --prefix backend test` ran 348 tests with 347 passes and one failure. The existing preload blocks network and database connections. The failing test was `desktop sales skip stock movement only for zero-quantity historical items`.

The full module and report dependency matrix, MongoDB rollback and concurrency checks, accounting and stock reconciliation, report refresh and cache validation, and performance benchmarks remain open. The historical preview for DIST-1006 and FIRM-2006 was not generated. No deployment or rollback was exercised and no production data was accessed or repaired. No permanent fixes were applied because the instruction for this run was to preserve existing application logic and flow.

## Outstanding report follow-up

| Report | API and data sources | Confirmed source issue and correction |
| --- | --- | --- |
| Party Outstanding | `/api/p0/reports/party-outstanding`, `T_Sal_Header`, `T_Pur_Header`, `T_OpeningTransaction`, `T_SettleLoad` | A sale with only `BillAmount` produced a zero balance and was dropped. The report now uses `NetAmount` with `BillAmount` as the legacy fallback, then subtracts `receiptAllocated`. A settlement cancellation could suppress a bill with the same series and number despite a different date or party. The report now checks those fields when both records provide them and retains existing matching for older records with incomplete references. |
| Bill Wise Outstanding / Customer Ageing | `/api/p0/reports/catalog/customer-ageing`, `T_Sal_Header`, `T_OpeningTransaction` | The same legacy amount omission affected bill rows and ageing totals. Both reports now use the same sale amount selection. |
| Account Ledger | `/api/p0/reports/account-ledger`, accounting journals and source documents | The ledger sums accounting lines. A debit in the ledger and a missing outstanding row can be investigated by comparing the sale header, settlement cancellation references and receipt allocations in the same distributor and firm. |

The application changes are limited to `backend/p0Features.js` and regression tests in `backend/test/p0-features.test.js`. The focused report suite passed all 17 tests. The route tests cover a simulated unpaid ₹4,381 sale, wrong-date and wrong-party settlement references, a matching cancellation, missing legacy reference fields, partial and full receipt allocations, and an explicit zero net amount. The full backend run passed 348 of 349 tests and reproduced the baseline desktop import source-pattern failure.

The actual UE/95 record has not been reconciled. A read-only reconciliation requires the scoped sales header, its active journal, its settlement rows and its active receipt allocations. If those records disagree, the preview should report the conflicting values and affected reports before suggesting a repair. The report-only deployment requires no migration or historical data write. Code rollback consists of reverting the report and its regression changes. Full ERP reconciliation, production validation and benchmark results are open.

### Settle Load follow-up

The production snapshot supplied in the follow-up shows UE/95 as an active ₹4,381 credit invoice with no receipt. Load 7 carried it forward. Load 10 recorded a collection removal in the legacy `cancel` field. The settlement save path zeroes that collection row and does not invoke the sales invoice cancellation function. The Party Outstanding report previously used the settlement flag to suppress the still-active invoice. It now reads the canonical sales header cancellation status, which supersedes the settlement matching change described above. Based on the supplied records, UE/95 remains due at ₹4,381. UE/110 needs its own invoice and receipt verification.

The settlement form labels its existing row action **Remove from Load**. Save and cancellation updates now limit sales-header changes to invoices assigned to the affected load. Cancelling an eligible settlement wraps the unload, settlement status and audit event in one transaction. The sales edit API rejects a header marked cancelled even when a legacy record still has `isActive: true`.

All 27 focused tests passed, including an injected audit-write failure that verifies rollback and load scoping. The frontend production build passed. The full backend suite passed 349 of 350 tests and reproduced the same desktop import source-pattern failure.

The separate action to cancel an invoice from Settle Load and reverse stock and accounting is pending. The automated approval review rejected the proposed reversal path due to the scope of its stock and accounting effects. No production records were modified or independently verified.

### Pending transfer follow-up

The untouched settlement row used the same Pending badge as an explicit transfer. Clicking Pending set both `pending` and `transferToNextLoad`, and the save handler released the sales header assignment when either was set. The badge now starts blank. Delivered records the delivery decision and leaves an unpaid invoice available for receipt. Transfer to Next Load explicitly releases the assignment. Remove from Load releases the collection assignment without changing the invoice, stock, or accounting.

Create Load claims distinct sales invoice IDs inside the existing scoped transaction. If another load already claimed an invoice, the new load cannot commit. Settlement receipt reservations also check the current load before allocating a receipt. Load reports retain historical rows and exclude their balances from operational collection. They distinguish collection removal from a genuinely cancelled invoice when calculating cancellation quantities. The Sales Billing list shows zero effective value for genuinely cancelled invoices while retaining the original document value.

`node backend/loadIntegrityPreview.js snapshot.json DISTRIBUTOR_ID FIRM_ID` reads a local JSON export with `T_Sal_Header`, `T_Load_Header`, and `T_SettleLoad` arrays. It reports multiple load references, transfers, and active invoices removed from collection for the requested tenant. Its balance check uses recorded invoice allocations. The preview does not query MongoDB or apply repairs. Historical cleanup, broader reconciliation and live database verification remain open.

Deploy the backend and frontend together because the settlement payload distinguishes delivery and transfer. No migration is needed for these code changes. To roll back, revert the transfer follow-up source changes and redeploy both components. Retain existing settlement and audit history. Verify the scoped UE/95 and UE/110 balances and cancelled-quantity report before closing the incident.

### Delivery status and invoice cancellation follow-up

Settle Load now defaults to Sign and offers Sign, Bill Missing and Undelivered independently of explicit transfer. An Undelivered row retains its load assignment and remains available for receipt when reopened in Edit. The settlement save endpoint checks edit permission for an explicitly identified saved settlement and verifies that it matches the submitted load.

Cancel Invoice is now a separate action in the settlement form. It requires sales cancellation permission, a reason, confirmation of returned goods, current load ownership and the existing cancellation validations. The settlement path also checks existing receipt allocations, credit notes and evidence of original stock issue for physical items. The invoice status, stock reversal, accounting reversal and settlement changes share one MongoDB transaction. Earlier collection removals remain historical removal records. The focused tests use mocked dependencies. The production workflow has not been exercised against live records.
