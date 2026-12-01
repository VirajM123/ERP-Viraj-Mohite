# ERP Phase 2 completion tracker

| Task | Status | Evidence or next dependency |
|---|---|---|
| 1. General receipts and payments | IN PROGRESS | Receipt ID persistence, historical matching and payment reversal guard verified. Section below lists remaining entry points. |
| 2. Physical stock reversal | IN PROGRESS | Sales movement batch, MRP and free-unit recording verified. Full create/edit/cancel physical stock scenarios remain open. |
| 3. Accounting and journal reversal | IN PROGRESS | Direct receipt edit and cancellation, and consistent/inconsistent payment cancellation, verified on the replica set. Sales/purchase and statutory journals remain open. |
| 4. References and renumbering | IN PROGRESS | Receipt reversal followed the immutable sales ID after a synthetic number change. Actual renumber routes, dependent reports and historical migration remain open. |
| 5. Unit conversion and weight | NOT STARTED | Trace historical conversion factors and bag weight. |
| 6. Serial and IMEI | NOT STARTED | Trace reservation, transfers and concurrent selection. |
| 7. Atomicity and concurrency | IN PROGRESS | Existing settlement replica-set checks cover commit visibility and settlement writes. Other transaction families remain open. |
| 8a. Sales Service accounting | BLOCKED | Intended posting, account mappings and existing equivalent journals require business evidence. |
| 8b. GST and statutory workflows | NOT STARTED | Trace GST, HSN, E-Invoice and E-Way Bill independently. |
| 9. Report retrieval and synchronization | IN PROGRESS | Prior same-tab settlement refresh and dashboard validation are recorded in Section 7. Remaining report dependencies are open. |
| 10. Historical reconciliation | IN PROGRESS | Scoped load READ_ONLY and PREVIEW exist. ERP-wide checks and approved APPLY remain open. |
| 11. DIST-1006 / FIRM-2006 | BLOCKED | A current authorized snapshot is required. |
| 12. Verification | IN PROGRESS | Entry baseline was 353 backend tests. Latest run passed 354 backend tests, both expanded replica-set checks and the frontend build. Browser mutation coverage and comparative performance measurements remain open. |
| 13. Persistent tracking | IMPLEMENTED | This file records the resumption point and evidence. |

## Verified continuation increments

| Module | Status | Root cause and changed source | Regression and database evidence | Browser and outstanding work |
|---|---|---|---|---|
| Direct receipt edit and reversal | VERIFIED | `backend/transaction.js` persists the sales invoice ID. `backend/receiptInvoiceReference.js` resolves that ID or the scoped legacy reference. The bounce path reuses the resolver. | Authenticated replica-set workflow posted ₹5,000, edited to ₹8,000, and reversed after a synthetic invoice number change. Persisted allocation, outstanding, journal history and party net were checked. | Browser mutation coverage, alternate receipt posting, legacy allocation aggregates and wider cheque lifecycle remain open. |
| Payment allocation reversal | VERIFIED | `backend/transaction.js` replaced first-match purchase selection and silent balance clamping with a scoped conditional decrement on the saved purchase ID. | Replica-set test rejected reversal of a deliberately inconsistent allocation with HTTP 409, left the allocation and journal intact, and then verified an exact reversal after restoring the synthetic fixture. | Payment modification, cross-tenant API tests and browser transitions remain open. |
| Opening reversal scope | IMPLEMENTED | `backend/openingBalances.js`, `backend/transaction.js` and `backend/chequeBounceAllocation.js` require tenant scope when releasing an opening allocation. | Scoped regression rejects a different firm and verifies the selected firm's balance. | Real database and browser coverage for opening allocation reversal remain open. |
| Sales movement identity | VERIFIED | `backend/server.js` records resolved stock items for sales create/edit, and `backend/p0Features.js` records their actual batch, MRP and free units. | Regression reproduced batch `.`, MRP 0 and 3 outward units. A replica-set write persisted batch B, MRP 45 and 5 units. | This verifies movement persistence. Physical balance reconciliation, cancellation and historical movement repair remain open. |
| Direct receipt retry | VERIFIED | `backend/transaction.js` made the idempotency key available to the duplicate-key recovery branch. | Concurrent authenticated requests reproduced HTTP 500 before the fix. Both now return the same receipt ID, with the invoice allocated once. | Concurrent payment creation and other mutation families remain open. |
| Bill balance after renumbering | VERIFIED | `backend/server.js` looks up receipt allocations by saved sales invoice ID, with a scoped legacy fallback. | With a stale invoice allocation cache, changing the display number initially returned ₹20,000 pending. The same replica-set check now reads the ₹8,000 receipt and returns ₹12,000 pending. | Verify actual invoice renumber APIs and all receipt/collection reports separately. |

Resume with the separate `POST /api/receipt` path in `backend/server.js`.
It has its own receipt posting path and still needs parity verification for
journal and allocation effects. Then verify and reconcile legacy receipt
aggregates for reused numbers, payment edit, and the physical sales/purchase
inventory lifecycle before changing unrelated transaction families.

## Historical evidence for DIST-1006 and FIRM-2006

Use a current, authorized read-only MongoDB URI that names the ERP database.
Run this from the repository root in PowerShell. It exports only the three
tenant-scoped collections consumed by the load preview.

```powershell
Push-Location backend
try {
  @'
import mongoose from "mongoose";
const uri = process.env.ERP_RECONCILIATION_READONLY_URI;
if (!uri) throw new Error("Set ERP_RECONCILIATION_READONLY_URI to an authorized read-only URI.");
const client = new mongoose.mongo.MongoClient(uri);
const distributorId = "DIST-1006";
const firmId = "FIRM-2006";
try {
  const db = client.db();
  const tenant = { distributorId, firmId };
  const [sales, loads, settlements] = await Promise.all([
    db.collection("T_Sal_Header").find(tenant).toArray(),
    db.collection("T_Load_Header").find({ DistributorId: distributorId, FirmId: firmId }).toArray(),
    db.collection("T_SettleLoad").find(tenant).toArray(),
  ]);
  console.log(JSON.stringify({ T_Sal_Header: sales, T_Load_Header: loads, T_SettleLoad: settlements }));
} finally {
  await client.close();
}
'@ | node --input-type=module - | Set-Content -Encoding utf8 ../load-reconciliation-snapshot.json
} finally {
  Pop-Location
}
node backend/loadIntegrityPreview.js load-reconciliation-snapshot.json DIST-1006 FIRM-2006 PREVIEW
```

Protect the local snapshot as financial data. The preview covers only load
references and the recorded outstanding related to flagged invoices. Receipt,
journal, stock and serial evidence will be needed for full reconciliation.
