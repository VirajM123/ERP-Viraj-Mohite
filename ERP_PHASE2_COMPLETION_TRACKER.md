# ERP Phase 2 completion tracker

| Task | Status | Evidence or next dependency |
|---|---|---|
| 1. General receipts and payments | IN PROGRESS | Receipt ID persistence, historical matching and payment reversal guard verified. Section below lists remaining entry points. |
| 2. Physical stock reversal | IN PROGRESS | Sales and purchase create/edit/cancel and sampled stock reports verified on physical balances. Returns, packing and broader inventory routes remain open. |
| 3. Accounting and journal reversal | IN PROGRESS | Direct receipt edit and cancellation, and consistent/inconsistent payment cancellation, verified on the replica set. Sales and purchase journal reversal verified for the disposable fixtures. Statutory journals and other transaction families remain open. |
| 4. References and renumbering | IN PROGRESS | Receipt reversal followed the immutable sales ID after a synthetic number change. Actual renumber routes, dependent reports and historical migration remain open. |
| 5. Unit conversion and weight | IN PROGRESS | Saved load weight basis verified by regression. Physical packing reversals and legacy ambiguity remain open. |
| 6. Serial Number and IMEI | NOT APPLICABLE | DESKTOP ERP FEATURE ONLY. |
| 7. Atomicity and concurrency | IN PROGRESS | Existing settlement replica-set checks cover commit visibility and settlement writes. Other transaction families remain open. |
| 8a. Sales Service accounting | BLOCKED | Active Cloud ERP voucher. The Sales Service form in `src/ServiceManagement.jsx` uses the routes and `T_SalesService` model in `backend/service.js`. Approved accounting mappings still require business evidence. |
| 8b. GST and statutory workflows | NOT STARTED | Trace GST, HSN, E-Invoice and E-Way Bill independently. |
| 9. Report retrieval and synchronization | IN PROGRESS | Prior same-tab settlement refresh and dashboard validation are recorded in Section 7. Remaining report dependencies are open. |
| 10. Historical reconciliation | IN PROGRESS | Scoped load READ_ONLY and PREVIEW exist. ERP-wide checks and approved APPLY remain open. |
| 11. DIST-1006 / FIRM-2006 | BLOCKED | A current authorized snapshot is required. |
| 12. Verification | IN PROGRESS | Entry baseline was 353 backend tests. Latest run passed 357 backend tests and both expanded replica-set checks. The frontend build passed in the previous increment. Browser mutation coverage and comparative performance measurements remain open. |
| 13. Persistent tracking | VERIFIED | This file records the resumption point and evidence. |

## Verified continuation increments

| Module | Status | Root cause and changed source | Regression and database evidence | Browser and outstanding work |
|---|---|---|---|---|
| Direct receipt edit and reversal | VERIFIED | `backend/transaction.js` persists the sales invoice ID. `backend/receiptInvoiceReference.js` resolves that ID or the scoped legacy reference. The bounce path reuses the resolver. | Authenticated replica-set workflow posted ₹5,000, edited to ₹8,000, and reversed after a synthetic invoice number change. Persisted allocation, outstanding, journal history and party net were checked. | Browser mutation coverage, legacy allocation aggregates and wider cheque lifecycle remain open. |
| Payment allocation reversal | VERIFIED | `backend/transaction.js` replaced first-match purchase selection and silent balance clamping with a scoped conditional decrement on the saved purchase ID. | Replica-set test rejected reversal of a deliberately inconsistent allocation with HTTP 409, left the allocation and journal intact, and then verified an exact reversal after restoring the synthetic fixture. | Payment modification, cross-tenant API tests and browser transitions remain open. |
| Opening reversal scope | IMPLEMENTED | `backend/openingBalances.js`, `backend/transaction.js` and `backend/chequeBounceAllocation.js` require tenant scope when releasing an opening allocation. | Scoped regression rejects a different firm and verifies the selected firm's balance. | Real database and browser coverage for opening allocation reversal remain open. |
| Sales movement identity | VERIFIED | `backend/server.js` records resolved stock items for sales create/edit, and `backend/p0Features.js` records their actual batch, MRP and free units. | Regression reproduced batch `.`, MRP 0 and 3 outward units. A replica-set write persisted batch B, MRP 45 and 5 units. | This verifies movement persistence. Physical balance reconciliation, cancellation and historical movement repair remain open. |
| Direct receipt retry | VERIFIED | `backend/transaction.js` made the idempotency key available to the duplicate-key recovery branch. | Concurrent authenticated requests reproduced HTTP 500 before the fix. Both now return the same receipt ID, with the invoice allocated once. | Concurrent payment creation and other mutation families remain open. |
| Bill balance after renumbering | VERIFIED | `backend/server.js` looks up receipt allocations by saved sales invoice ID, with a scoped legacy fallback. | With a stale invoice allocation cache, changing the display number initially returned ₹20,000 pending. The same replica-set check now reads the ₹8,000 receipt and returns ₹12,000 pending. | Verify actual invoice renumber APIs and all receipt/collection reports separately. |

| Alternate receipt posting | VERIFIED | `backend/server.js` delegates `POST /api/receipt` to the posting transaction in `backend/transaction.js`. The alternate endpoint retains its receipt response envelope and now requires the same stable idempotency key and cash/bank validation as the primary endpoint. | Concurrent retries returned one receipt, one allocation and one original journal. The fixture verified immutable invoice identity, cross-firm and over-allocation rejection, INR 7,000 outstanding after an INR 3,000 receipt on an INR 10,000 invoice, and reversal through the normal Receipt API. | Browser mutations, legacy allocation aggregation for reused bill numbers and wider cheque lifecycle remain open. |
| Sales physical stock and journals | VERIFIED FOR TESTED SCENARIOS | Sales cancellation in `backend/server.js` checks linked receipts by invoice ID with a legacy fallback. The existing sales stock and journal transactions were exercised through the authenticated sales API. | Stock moved from 500 to 400 to 430 to 380 PCS. A rejected replacement edit left stock and journals intact. Switching product, batch, MRP and godown restored the original row and deducted 117 paid plus 3 free PCS from the replacement row. Cancellation restored 500 PCS and a repeat created no movement. Party journal debit moved from INR 10,000 to INR 7,000 after the first edit and to zero after cancellation. Batch, godown, valuation and movement reports matched the persisted balances at the sampled steps. | Historical packing, concurrent sales and injected database-write failures remain open. |
| Purchase stock and linked payment | VERIFIED FOR TESTED SCENARIOS | Purchase cancellation in `backend/server.js` checks for a linked active payment using the immutable purchase ID and the stored allocation balance. | Actual purchase create and edit moved stock from 500 to 550 to 530 PCS. An active payment blocked cancellation with HTTP 409. Reversing the payment permitted purchase cancellation, restored 500 PCS and reduced the net supplier journal effect from INR 2,400 to zero. Movement and stock reports agreed. | Purchase return, debit note and historical payment dependency coverage remain open. |

Latest run passed 356 backend regression tests, both disposable MongoDB
replica-set checks and the frontend build. The expanded authenticated
regression is in `backend/integration/outstanding-integrity.test.js`.

| Receipt caller compatibility | IMPLEMENTED BUT NOT FULLY VERIFIED | The React Receipt form keeps a key in a ref and resets it with the form. Workbook imports use a document-derived key. Managed import retries reuse the job and row key. Settle Load writes receipts inside its own transaction. No in-repository writer calls the alternate endpoint. | Both posting APIs passed the existing concurrent retry checks. | Actual React receipt submission and external consumers remain unverified. |
| Credit Note and Debit Note returns | VERIFIED | Existing Cloud ERP forms in `src/Dashboard.jsx` use the Credit Note and Debit Note routes in `backend/server.js`. Quantity limits now include repeated product/batch rows and prior active notes on both creation and editing. Credit Note create and edit use the normalized form rate for accounting. | Disposable fixtures verified sales returns of 20 then 30 PCS, multiple partial returns of 40 and 30 PCS, rejection of a further 40 PCS, and rollback of a debit-note edit requesting 31 against a 30 PCS purchase. Eligible debit-note edits and repeated cancellation preserved stock and balanced journals. A damaged sales return increased only `Mas_DamStock` and cancellation reversed it. | See the return reference increment for saved invoice IDs. Historical MRP, packing, GST and legacy damage movements remain open. |

| Damage return reporting | VERIFIED | Credit Note and Debit Note movements now retain damage classification. The Stock Movement Ledger calculates separate balances, As On Date Stock excludes damaged return movements, and Damage Stock uses return documents for transaction dates. | Disposable fixture verified saleable stock stayed at 400 PCS while damage stock went from 20 to 30 to zero. The date-filtered report, stock ledger, valuation and net customer journal matched. | Historical movement rows without classification, supplier damage returns, and React report refresh remain open. |
| Historical load weight | IMPLEMENTED BUT NOT FULLY VERIFIED | Sales create/edit capture Product Master weight and basic unit on saved items. Print Load and Create Load weight use that basis and the saved line pack when available. | Regression verified one historical bag at 30 kg after changing the current master to a 25 kg bag. | Legacy records still use the existing master fallback. Physical packing reversal, other weight reports and legacy ambiguity review remain open. |
| Return invoice references | IMPLEMENTED BUT NOT FULLY VERIFIED | Linked Credit and Debit Notes now persist the scoped sales or purchase ID and use it in eligibility and existing note operations. Bill-number fallback rejects multiple invoice matches. | A synthetic renumber on disposable MongoDB preserved the Credit Note reversal and the Debit Note quantity check and edit. | Actual renumber forms, original item/MRP and financial period validation, historical link reconciliation, concurrent requests and report display references remain open. |

Latest verification passed 357 backend tests and both disposable MongoDB
replica-set checks. Resume with the legacy damage movement preview: compare
unclassified Credit Note and Debit Note movements with their saved note rows
and flag mixed or ambiguous sources. Then verify physical packing reversals
and concurrent return allocation before extending report refresh.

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
