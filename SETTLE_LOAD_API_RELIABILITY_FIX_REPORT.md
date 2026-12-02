# Settle Load API reliability fix

## Confirmed findings

- The Settle Load form previously reported “No changes were saved” after a failed fetch or unreadable response. The backend performs the transaction before sending its response. A connection can therefore close after commit, leaving the browser unable to tell whether the save happened. The original flow offered no way to look up the outcome of that exact submission.
- The save handler queried the highest tenant receipt number for every new receipt. It now reads that number once per transaction attempt and advances the in-memory floor after each allocation. The same receipt-series counter and transaction continue to assign voucher numbers.
- The production backend returned HTTP 204 for the credentialed Settle Load preflight from `https://www.totalsolutionmerp.com`, including the new `Idempotency-Key` header alongside `Content-Type` and `X-CSRF-Token`. Request ID `d4a56389-a7ff-4ff4-9a19-e45e9330e2c8`. The apex frontend redirects to `www`. A direct API preflight from the apex origin returned 403, request ID `0264e245-77be-4f4a-82ac-1a2c856576ad`. The origin allowlist remains explicit.
- The exact retrieval URL for `DIST-1006 / FIRM-2006 / UE / 1` returned HTTP 401 with the correct CORS headers in the unauthenticated probe, request ID `e8f9b42a-89be-437b-96e7-12055cc403a2`. The route reads tenant identity from authentication, converts the load number to the numeric schema type, returns 404 for a missing or cancelled original load, and returns 409 for an active existing settlement. Confirming which branch applies to the reported load requires an authenticated check.
- The reported `xlsx.min-B-XgGFrI.js` asset returned HTTP 404. The current production HTML points to a different entry bundle, which returned HTTP 200. The available evidence does not establish why the XLSX request was made or connect it to the Settle Load POST. Automatic reload would risk losing the active form.

## Code changes

- [Settlement API](backend/server.js) records the operation key, request fingerprint and settlement ID in the same transaction as the settlement. MongoDB’s unique `_id` scopes the operation to the authenticated distributor and firm. A replay with the same payload returns the committed settlement ID. The status endpoint checks majority-committed data and requires Settle Load add permission. Keyed transactions request majority write concern and retain the existing driver-managed transaction retry behavior.
- [Dashboard](src/Dashboard.jsx) keeps the existing in-flight click guard and success flow. The [save helper](src/utils/settleLoadSave.js) stores the operation ID and a fingerprint in local storage. It checks for commit after an uncertain response and before a later retry. The form stays open when the result is unconfirmed. An altered payload cannot be submitted under the previous key while that attempt remains unconfirmed.
- [Recovery tests](backend/test/settle-load-save-recovery.test.js) cover a lost response after commit, status verification before a keyed replay, preservation of changed entries and correction after validation failure.
- Settlement diagnostics include request ID, operation ID, tenant, load number, elapsed time, transaction time, transaction attempts, outcome, HTTP status and error category. Request bodies, cookies and credentials are excluded.

## Verification and performance

- All 361 isolated backend tests passed, including fourteen focused tests across settlement recovery, receipt flow, resume and CORS allowlisting. Backend syntax and frontend production build passed.
- Chrome verified browser recovery against a simulated API that closed the socket after recording the operation. Chrome made three HTTP POSTs in that run and all carried one operation ID. The UI confirmed the outcome via the status GET. This exercise checks browser and transport behavior.
- Tenant receipt-number lookups for 100, 200 or 500 new receipts drop from 100, 200 or 500 respectively to one per transaction attempt. These are query counts derived from the code. No production latency measurement was available.
- MongoDB commit, rollback, stock movements, receipt uniqueness, counter conflicts and load tests with 100, 200 and 500 invoices still require an isolated replica-set run. The disposable test replica set was offline and no MongoDB server executable was available. No authenticated production settlement was submitted.

## Deployment and outstanding checks

1. Deploy the backend before the frontend. In the staging replica set, verify that the `settleloadsaveoperations` collection can be created and written within a transaction and that majority reads and writes work. Keep both versions deployed together once keyed saves are in use.
2. Keep `https://www.totalsolutionmerp.com` in Render’s `CORS_ORIGINS`. Add `https://totalsolutionmerp.com` explicitly only if the apex is authorized to serve the app directly. Keep the credential, authentication and CSRF settings in place.
3. Test a normal save and a response dropped immediately after commit using a disposable tenant. Check receipt counts and values, voucher numbers, invoice allocations, stock movements and settlement records. Repeat concurrently and with large loads before relying on first-attempt performance in production.
4. Correlate a failing browser Network entry with Render logs using its request ID, timestamp and operation ID. Check gateway status, process restarts, socket timeouts, memory, connection-pool waits and MongoDB transaction outcomes. The cause of the reported intermittent connection failures remains unconfirmed without those logs. No timeout increase is proposed.
5. Check the current and previous frontend deployments for the XLSX chunk. Verify artifact retention and cache behavior before changing deployment settings. The chart warning has no supplied route or component trace, and the other ERP forms and Excel workflows have not been verified end to end.
