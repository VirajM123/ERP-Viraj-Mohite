# Cheque receipt, PDC docket and bank reconciliation fix

## Root cause

The transactional Settle Load endpoint saved the receipt, reserved the sales bill allocation and posted the bank journal, but skipped creation of the cheque instrument and lifecycle event. The PDC eligibility API could consequently return an unselectable historical row, and the save API rejected the same receipt because it could not find an instrument by tenant and source receipt ObjectId. The standalone single-bill receipt endpoint had the same missing write. The transactional Receipt Entry endpoint already created both records. Its classification treated most bank references as cheques, and a second, unreachable POST handler contained a receipt-only implementation.

The reported case was DIST-1006 / FIRM-2006, receipt RC-122, cheque 082981, ₹4,450 against UE-166. The supplied incident notes report 60 corrected instruments totaling ₹6,00,087. Those production counts and records have yet to be independently checked on an authorized snapshot.

## Receipt paths reviewed

| Path | Behavior after this change |
| --- | --- |
| Receipt Entry via POST /api/transaction/receipt | Creates the instrument and event alongside the existing receipt, journal and allocation operations. Reuses the receipt route's idempotency key. |
| Settle Load via POST /api/settle-load/save | Adds the instrument and event to the same transaction as the load, receipt, allocation and journal. Keeps the existing settlement retry logic. |
| Single-bill receipt via POST /api/receipt | Adds the instrument and event to the receipt and audit transaction. Retains the endpoint's existing accounting behavior. |
| Desktop Receipt import and Desktop Settle Load import | Use the above routes and create imported cheques as LEGACY_UNVERIFIED. An authorized person must confirm their physical and deposit history before use in a new docket. |
| Receipt corrections and reversal | Reuse the existing edit and reversal transactions. Corrections validate the resulting bank mapping and protect progressed, historical and clearing-account instruments. |
| Return Load, collection vouchers and secondary Settle Load snapshot routes | No additional T_Receipt creation path was found in this checkout. The client code for an independent mobile sync endpoint was unavailable. The shared single-bill receipt endpoint is covered at its server-side write point. |

## Changes and workflow

- `backend/chequeReceiptLifecycle.js` centralizes classification, authenticated scope, active house bank lookup, source receipt ObjectId mapping, duplicate lookup and lifecycle event creation. Recognized transfer modes and references are excluded even when the reference is numeric. Cheque numbers remain strings. An ambiguous legacy numeric reference without cheque evidence requires review. The house bank key keeps the existing ledger and reconciliation representation after validation against the firm's bank master.
- `backend/server.js` adds the lifecycle writes within the standalone receipt and settlement transactions.
- `backend/transaction.js` removes the shadowed receipt handler, uses the shared service, adds permission-checked legacy verification and validates PDC drafts against the source record, date range, selected bank, active dockets, statuses and amounts. The existing conditional reservation guards the receipt and instrument against concurrent docketing.
- `backend/legacyChequeVerification.js` checks the authenticated receipt, historical dockets and bounces, possible duplicates, bank master and active receipt journal before verification. It can document the current state of an existing instrument with no lifecycle events. Its dated event records the operator's current assessment.
- `backend/bankReconciliationRules.js` and `backend/bankReconciliationService.js` validate the presentation date and normalize bank key whitespace during matching. `backend/pdcEligibleCheques.js` excludes recognized non-cheque payments. `src/Transaction.jsx` shows pending verification, supports single or authorized bulk verification of up to 50 receipts, blocks selection of pending rows and guards repeated save clicks.
- PDC save creates a draft and reserves its document number in the same transaction. **Present** records actual presentation on or after the cheque date and advances the draft and its instruments together. Bank Reconciliation handles clearance or bounce. It rejects clearance before presentation and explains when the statement date requires an open financial period. Presentation itself does not post a journal or mark a cheque cleared.
- `backend/scripts/chequeLifecycleMigration.js` previews classifications and diagnoses source, docket, bank key, event and potential duplicate journal discrepancies. Its apply path creates only eligible missing instruments and a current migration event. It leaves existing instruments and journals out of the write set. New ambiguous receipt references emit a structured CHEQUE_PAYMENT_MODE_REVIEW_REQUIRED warning for follow-up.
- `backend/test/cheque-receipt-lifecycle.test.js` covers classification, tenant and transaction checks, legacy verification, missing-bank and event failures, reservation checks and future-dated presentation. `backend/integration/cheque-lifecycle.test.js` provides the disposable replica-set test for rollback, concurrency and repeatable migration.

Receipt Entry and Settle Load already debit the bank account. Their instruments therefore use LEGACY_BANK_POSTED. Existing reconciliation service tests verify that this mode does not post another bank debit on clearance and that PDC_CLEARING transfers funds from the clearing account. The reviewed receipt entry paths do not currently post into PDC clearing. A future decision to change their posting basis requires an aligned change to receipt posting and reversal. No change was made to journal lines, stock, taxes, outstanding arithmetic or the 60 reported manual corrections.

## Preview, migration and authorization

Use a read-only credential for preview. Set `CHEQUE_MIGRATION_MONGO_URI` through the approved secret store for the selected database. Omit the tenant flags to scan all firms, use `--distributor` alone for its firms or use both tenant flags and `--receipt <ObjectId>` for one receipt. `--batch` controls the database cursor batch size between 1 and 500.

```powershell
node backend/scripts/chequeLifecycleMigration.js --distributor DIST-1006 --firm FIRM-2006 --batch 100 > cheque-preview.ndjson
```

The preview records outcomes and tenant summaries in NDJSON. A production-data preview was not run. The preview on the disposable replica set returned two HELD, one NON_CHEQUE and one MISSING_INSTRUMENT for the fixture tenant. Apply created one LEGACY_UNVERIFIED instrument and the second apply created none. Other test fixtures covered additional outcomes.

| Fixture | Expected preview outcome |
| --- | --- |
| Active posted cheque with one matching bank journal | MISSING_INSTRUMENT |
| Known bank key without a matching posted journal | ACCOUNTING_REVIEW |
| Source already linked to a docket or bounce | ALREADY_DOCKETED or POSSIBLE_BOUNCE |
| Existing held instrument without events | HELD and MISSING_LIFECYCLE_EVENTS |
| Cash or numeric UPI reference | NON_CHEQUE |
| Bank reference with insufficient payment evidence | PAYMENT_MODE_REVIEW |

Use the reviewed preview for an approved apply by an authorized database operator. Use the operator's actual identifier and a restricted credential that can read the scoped evidence and write the instrument and event collections. The unique instrument index must already exist. Apply inserts only LEGACY_UNVERIFIED records. It does not approve physical custody.

```powershell
node backend/scripts/chequeLifecycleMigration.js --distributor DIST-1006 --firm FIRM-2006 --batch 100 --apply --operator "<authorized-user-id>" > cheque-apply.ndjson
```

Run preview again after apply. Confirm mapped instruments were created once and the manually corrected rows kept their existing status and accounting mode. Reports can be collected by a scheduled read-only diagnostic and alerted on categories such as missing instruments, missing lifecycle events and possible duplicate posting.

Users with Bank Reconciliation edit permission can verify a pending cheque from the PDC screen after reviewing custody, deposit and return history. The protected endpoint is `POST /api/transaction/pdc-docket/legacy-cheques/verify`. For current-state documentation of an existing instrument, submit `receiptIds`, `documentCurrentStatus: true` and a documented reason through that endpoint. A creation or verification date is recorded when the operation actually runs.

## Verification and performance

- The backend suite passed **345 of 345 tests**, including the existing settlement, receipt allocation, party ledger, outstanding and both reconciliation accounting-mode tests.
- The Vite production build succeeded. Vite reported dynamic import and bundle size warnings. The frontend has no separate test script configured.
- The standalone integration test passed against a disposable local MongoDB replica set. It verified rollback after an injected failure, concurrent instrument creation, migration preview and repeat apply, tenant rejection, legacy verification, draft reservation, duplicate rejection, cancellation, presentation, financial-period validation and legacy clearance without a second journal. Run it with `CHEQUE_TEST_MONGO_PORT` and `node --test backend/integration/cheque-lifecycle.test.js`. It creates a uniquely named synthetic database.
- Cheque saves perform an indexed instrument lookup, one bank lookup and two lifecycle writes. Recognized non-cheques skip these operations. PDC reservation batches the instrument and historical docket queries. Preview performs bounded cursor batches and scoped per-record evidence checks off the request path. Measure on a staging dataset before enabling any frequent all-tenant scan.
- Retain the unique index on `{ distributorId: 1, firmId: 1, sourceReceiptId: 1 }`. Examine the historical docket query plan at production scale. If tenant-prefix scans dominate, evaluate multikey indexes ending in `cheques.receiptId` and `cheques.receiptNo` before adding them.
- Verification and presentation use existing permissions and authenticated tenant fields. Tests check cross-distributor and cross-firm isolation at the service boundary and cross-firm batch rejection. Production role configuration, load-settlement endpoint testing with staging data and performance under representative load remain to be checked.

## Deployment and rollback

1. Deploy to a staging replica set and confirm the instrument, lifecycle event and journal indexes. Run the replica-set test and compare a staging repair preview with known cheque records.
2. Reproduce one Settle Load cheque and a numeric UPI payment. Confirm the cheque can be drafted and presented, then reconcile or bounce from test bank statement data. Compare the receipt amount, bill outstanding, party ledger and bank journal before and after each action.
3. Preview the affected firm using approved production read access. Save the report and capture a scoped backup and a deployment rollback reference. Obtain approval before deploying or applying a migration.
4. Deploy the backend and frontend together. Run the read-only preview again, confirm the known 60 instruments and apply only after review. Verify pending physical cheques using the authorized workflow.
5. If the deployment must be rolled back, redeploy the previous application artifacts and pause new migration or verification actions. Preserve all lifecycle records created by a successful receipt or authorized action. Use the apply output and audit trail to review any migration additions individually. A scoped database recovery or corrective accounting entry requires its own approval. Reverting artifacts alone cannot reverse physical presentation, clearance or journal activity.

The independent mobile client and a replacement-cheque-specific flow were unavailable in this checkout. Existing replacement statuses are guarded from docket re-entry. Replacement linkage, unusual legacy bank aliases, production role configuration and actual migration counts remain staging or operational verification items. The deployed mobile client was unavailable. Backend lifecycle coverage used the shared receipt service and route inspection. No production connection, migration or deployment was performed.
