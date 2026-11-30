# ERP Accounting and Security Audit 2026 11 30

## Overall conclusion

The ERP has a sound foundation for balanced journals, transaction-based posting, tenant-aware authentication, and reversal of the main sales, receipt, payment, debit-note, credit-note, and stock-adjustment flows. The main risk is that several active workflows still use older document-only paths. Those paths either do not create a journal entry at all or change stock without completing the inventory movement ledger. Financial reports can therefore be complete for some vouchers and incomplete for others.

Do not rely on the current trial balance, cash/bank position, GST totals, stock-movement report, or audit trail as a fully reconciled accounting record until the Critical and High findings below are corrected and historical data is reconciled.

This is a source-code audit of the current workspace. It does not inspect live MongoDB data, so it cannot say whether past entries are already inconsistent; it identifies where the application permits or creates inconsistency.

## Direct answer on deletion and stock restoration

| Entry type | On delete or cancel | Journal reversal | Current stock balance | Inventory movement ledger | Assessment |
| --- | --- | --- | --- | --- | --- |
| Sales bill | Cancellation is blocked when linked to a load, receipt, settlement, collection, or PDC; stock is restored. | Yes | Restored | A `SALES_CANCEL` movement is recorded. | Generally correct. |
| Receipt | Allocation is released and the receipt journal is reversed. | Yes | Not applicable | Not applicable | Generally correct, with an audit-snapshot defect. |
| Payment | Allocation is released and the payment journal is reversed. | Yes | Not applicable | Not applicable | Generally correct. |
| Debit note | Stock is restored and the journal is reversed. | Yes | Restored | No `Inv_StockMovement` record is written. | Current stock is corrected, but stock-movement history is incomplete. |
| Credit note | Deletion refuses to proceed if removing the returned stock would make the batch negative; the sales-bill adjustment and journal are reversed. | Yes | Protected from negative stock | No `Inv_StockMovement` record is written. | Current stock is protected, but stock-movement history is incomplete. |
| Manual stock adjustment | The opposite stock movement is applied in the same MongoDB transaction. | No | Restored | A cancellation movement is recorded. | Stock is restored correctly; any required inventory gain/loss accounting is missing. |
| Purchase bill | The code subtracts the purchased quantity and reverses the journal. | Yes | Can become negative after later sales or other usage. | Original create and edit do not write inventory-movement rows; cancellation does. | Unsafe. Do not treat this as a safe deletion. |
| Contra voucher | Only the voucher status is changed to `REVERSED`. | No | Not applicable | Not applicable | Financial effect was never posted. |
| Collection voucher | Only the voucher status is changed to `REVERSED`. | No | Not applicable | Not applicable | Financial effect was never posted. |
| Cheque bounce from the current UI | The older endpoint creates, edits, and reverses only a Cheque Bounce document. | No | Not applicable | Not applicable | Unsafe active workflow. |
| Sales Service voucher | Create, edit, and delete only the service document and audit record. | No | Not applicable | Not applicable | Revenue, debtor, and GST are omitted from the ledger. |

"Delete" should remain a cancellation/reversal for posted financial documents. The main document rows should be retained with their original number, cancellation reason, actor, date, and reversal journal. The system mostly follows this rule for the main sales and voucher paths; the legacy transaction paths do not.

## Critical findings

### Financial vouchers that do not post double entry

Contra, Collection Voucher, the legacy Cheque Bounce flow, and Sales Service are active application features but do not call the common journal posting service.

* Contra is created and changed directly in [backend/transaction.js](backend/transaction.js:4856); deletion only changes `status` to `REVERSED` at [backend/transaction.js](backend/transaction.js:5446).
* Collection Voucher has the same document-only implementation at [backend/transaction.js](backend/transaction.js:5532) and [backend/transaction.js](backend/transaction.js:6169).
* The current frontend calls the older `/transaction/cheque-bounce` endpoint in [src/Transaction.jsx](src/Transaction.jsx:5072), whose create, edit, and delete paths are document-only at [backend/transaction.js](backend/transaction.js:3248) and [backend/transaction.js](backend/transaction.js:3948). A newer, safer instrument-based bounce endpoint exists, but the UI is not using it.
* Sales Service calculates taxable amounts and GST but only creates a document and an audit event at [backend/service.js](backend/service.js:234). That module imports no accounting journal service.

Effects:

* Cash/bank balances omit Contra movements.
* Collection vouchers do not update customer outstanding or create cash/bank and debtor postings.
* Cheque returns recorded through the UI can leave the receipt allocation, bank/clearing balance, and customer balance wrong.
* Sales Service invoices do not create a debtor, revenue, or Output GST entry, and are absent from accounting-ledger source mappings.

Required fix:

1. Decide the business meaning of each voucher. If it is financial, it must post a balanced journal and, where applicable, update the authoritative allocation/instrument record.
2. Route the UI only to the canonical services. Disable or remove the old Cheque Bounce endpoint after migrating its historical records.
3. Use one MongoDB transaction for document status, allocations, journal, audit event, and related bank/PDC state.
4. If a Collection Voucher is informational only, rename it and prevent it from appearing in financial or outstanding reports. Do not allow an informational voucher to be mistaken for a receipt.

### Purchase cancellation and editing can make stock negative

The purchase reversal helper explicitly subtracts old stock "without availability gating" at [backend/server.js](backend/server.js:11066) and [backend/server.js](backend/server.js:11142). Purchase cancellation directly decrements `Stock.Qty` at [backend/server.js](backend/server.js:30337), then reverses the journal at [backend/server.js](backend/server.js:30356).

Example: purchase 100 units, sell 70 units, then cancel the purchase. The code can leave the batch at negative 70. That quantity no longer represents physical inventory and can permit an incorrect valuation or later stock adjustment.

Required fix:

* Block purchase edit/cancellation when later dependent stock movements exist for the same lot, unless an authorized return/reversal workflow first unwinds those later movements.
* Do not infer purchase reversibility from the current aggregate stock balance. Introduce immutable inventory movements or cost layers with source references and test the dependency chain.
* Reject any resulting negative stock unless the firm has explicitly allowed it for a controlled reason; log the override and require elevated approval.

### The inventory movement ledger is incomplete

`Inv_StockMovement` is the source for the Stock Movement report at [backend/p0Features.js](backend/p0Features.js:1180). The recording calls in [backend/server.js](backend/server.js:9215) and [backend/server.js](backend/server.js:13221) cover sales, while the calls at [backend/server.js](backend/server.js:15186) through [backend/server.js](backend/server.js:15458) cover stock adjustments. There is no normal purchase-create or purchase-edit movement call despite stock being increased in the purchase route. Debit Note and Credit Note stock helpers also change stock directly without a corresponding movement row.

This creates report contradictions:

* A purchase increases `Mas_Stock`, but may never appear as stock-in in the movement report.
* A purchase cancellation writes stock-out, even when the original stock-in was never written.
* Returns change current stock but are missing from the stock-movement audit trail.

Required fix:

* Make `Inv_StockMovement` the immutable source of every inventory effect: purchase, sales, credit note, debit note, adjustment, transfer, cancellation, and correction.
* Build current batch stock from a transactional stock projection or maintain it only through the same inventory-posting service.
* Backfill the missing movement records from source vouchers, record the migration batch and reconciliation result, and prevent double backfill.

## High findings

### Financial-period controls do not protect ordinary postings

The system contains a well-designed `validateFinancialOperation` function, but it is called only for bank reconciliation and the newer cheque-return flow. The complete call search shows production calls only in [backend/bankReconciliationService.js](backend/bankReconciliationService.js:45), [backend/bankReconciliationService.js](backend/bankReconciliationService.js:71), and [backend/transaction.js](backend/transaction.js:674). Sales, purchases, receipts, payments, notes, journals, stock adjustments, and service vouchers do not call it.

An already closed period can therefore still be edited, cancelled, or reposted through normal routes. The separate sales-date setup is not a substitute for a closed-period accounting lock.

Required fix: call `validateFinancialOperation` inside the same transaction in every financial write and reversal route. Include both the original date and the reversal/correction date when policy requires it.

### Perpetual inventory and general ledger do not reconcile

Sales journals post debtor, sales, and Output GST at [backend/server.js](backend/server.js:13206), but do not debit Cost of Goods Sold and credit Inventory. Purchases debit `PURCHASE` rather than an inventory asset at [backend/server.js](backend/server.js:10818). Manual stock adjustments have no journal posting at [backend/server.js](backend/server.js:15300).

This can be a valid periodic-inventory policy only if the business deliberately closes inventory through an end-of-period process. The software currently has no demonstrated automated closing/reconciliation between stock valuation and the general ledger. If the intention is perpetual inventory, financial statements are materially incomplete.

Required fix: make a policy decision and implement it consistently.

* For perpetual inventory: post Inventory and COGS for sales and returns, and post inventory gain/loss or damage accounts for adjustments.
* For periodic inventory: lock periods only after an approved stock valuation and closing journal, and clearly label stock reports as sub-ledger reports rather than GL balances.

### Chart-of-accounts validation is not enforced for ordinary postings

The journal service validates only that a line has a nonblank account code and that debits equal credits; it does not verify that the account exists, is active, is mapped, or has an appropriate classification. See [backend/accounting.js](backend/accounting.js:21). Application routes also use hard-coded codes such as `SALES`, `OUTPUT_GST`, `PURCHASE`, and `DISCOUNT_ALLOWED`.

The Chart of Accounts supports only a limited list of posting roles at [backend/chartOfAccounts.js](backend/chartOfAccounts.js:8), and mappings are optional. An accidental or misspelled account code can create a balanced but unusable journal line and impair financial statements.

Required fix: resolve required posting roles from a tenant-specific, mandatory configuration and reject a posting if any account is missing, inactive, improperly classified, or not permitted for that voucher type.

## Security and control findings

### Legacy documents without a tenant can be visible to every firm

The PDC, Cheque Bounce, Contra, and Collection Voucher paginated list routes deliberately include rows where `distributorId` or `firmId` is blank or missing. Examples are documented in [backend/transaction.js](backend/transaction.js:4381) and [backend/transaction.js](backend/transaction.js:5804). Because the fallback is not tied to a migration ownership record, every authenticated firm can receive the same unscoped legacy financial document.

Required fix: backfill and validate tenant ownership before exposing those rows. Until then, hide unscoped records from all normal users and provide a distributor-administrator-only migration queue.

### Operation-level authorization is absent on some sensitive helper routes

Authentication and tenant-mismatch rejection are global safeguards, which is good. However, several routes have `ensureConnection` but no `securityRouter.authorizeRequest(...)`, including stock batch lookup at [backend/server.js](backend/server.js:15501), load-transfer operations at [backend/server.js](backend/server.js:20123), and next-number endpoints for Contra and Collection Voucher at [backend/transaction.js](backend/transaction.js:5467) and [backend/transaction.js](backend/transaction.js:6193).

An authenticated user in the same firm may be able to read sensitive stock/load data or invoke an operational change without the screen permission intended for that function.

Required fix: add explicit least-privilege authorization to every route, including helper and list routes. Add a route-authorization test that fails whenever an authenticated route is registered without an approved policy.

### Receipt reversal audit snapshot is wrong

The Receipt delete route changes receipt status to `REVERSED` and then saves `receipt.toObject()` as the audit event's `before` value at [backend/transaction.js](backend/transaction.js:3151). The event therefore records the reversed state as its before image instead of the posted state.

Required fix: capture an immutable `before` snapshot before changing the receipt, then write both before and after images after the state change.

### Secrets and sensitive setup values need stronger handling

The firm schema stores an `apiKey` as ordinary plaintext profile data at [backend/server.js](backend/server.js:350), and the administration UI renders it in normal firm-edit flows. If this field is used for an external service, treat it as a secret: encrypt at rest or store it in a managed secret store, never return it after save, show only a rotated/masked value, and keep rotation audit records.

## Controls that are working well

* `postBalancedJournal` rejects unbalanced, negative-side, dual-sided, and sub-paise journal lines.
* Main sales, purchase, receipt, payment, credit-note, debit-note, and stock-adjustment operations are largely wrapped in MongoDB transactions.
* Main sales cancellation retains the document and blocks cancellation when dependent financial/load records exist.
* Sales and stock-adjustment processing use atomic quantity predicates to protect normal non-negative stock paths.
* JWT sessions are database-validated, password hashing is bcrypt-based, tenant conflicts are rejected recursively, browser sessions use CSRF checks, and production CORS configuration is validated.
* Audit values redact common credential and identity-document fields.

## Remediation order

### Before relying on accounting reports

1. Disable or remove the legacy Cheque Bounce, Contra, and Collection Voucher save/edit/delete actions until they post correctly. Redirect the UI to canonical endpoints.
2. Stop purchase cancellation/editing where later stock movement exists. Provide a controlled reversal workflow instead.
3. Add inventory movements for all stock-affecting documents, then reconcile `Inv_StockMovement`, batch stock, and source vouchers.
4. Decide and implement the inventory accounting policy so stock valuation has a defined relationship to the ledger.
5. Apply financial-period validation to every financial posting and cancellation.

### Next release

1. Enforce valid chart-of-accounts mappings and posting roles at journal-post time.
2. Backfill tenant IDs and remove unscoped-record fallback reads.
3. Add explicit permission middleware to all helper routes.
4. Correct receipt audit snapshots and require a nonempty reason for every cancellation/reversal.
5. Move any external API key to secret storage, mask it in the UI, and add a rotation process.

### Historical reconciliation before go-live

1. Identify all Contra, Collection Voucher, legacy Cheque Bounce, and Sales Service documents and determine whether each should have posted accounting.
2. Reconstruct missing journal entries through a controlled migration that creates a dedicated migration source type, preserves original dates, and produces a reviewer-approved reconciliation report.
3. Rebuild missing inventory movements from source documents, comparing each product/batch/godown balance with `Mas_Stock` and physical count.
4. Reconcile customer outstanding, supplier outstanding, cash/bank balances, output/input GST, stock valuation, and trial balance by firm and period.
5. Lock migrated periods only after the reconciliation differences are zero or formally approved with documented adjustments.

## Essential regression tests

Add integration tests, not only unit tests, for these cases:

* Purchase 100, sell 70, then attempt purchase cancellation: the cancellation must be blocked or guided through a valid reversal chain; stock must never become negative unintentionally.
* Every create, edit, and cancel of Purchase, Sales, Debit Note, Credit Note, Stock Adjustment, Contra, Collection Voucher, Cheque Bounce, and Sales Service: assert document status, journal balance, inventory movement, current stock, allocation, and audit event in one transaction.
* Credit/debit-note and purchase flows: assert Stock Movement report totals reconcile exactly to current batch stock.
* Closed financial period: assert every posting, edit, and cancellation route fails.
* A user with no permission for a route's feature: assert every primary, helper, next-number, list, and transfer endpoint returns 403.
* Legacy tenantless record: assert it is invisible until an administrator assigns it to a firm.

## Verification completed

`npm.cmd test` in `backend` completed successfully: 317 tests passed, 0 failed. Offline production dependency audits for both the frontend and backend reported 0 known vulnerabilities in the locally available advisory data. Those checks do not test production data consistency, third-party configuration, or vulnerabilities not present in the local advisory cache.
