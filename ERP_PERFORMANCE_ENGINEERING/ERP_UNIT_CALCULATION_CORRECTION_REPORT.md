# Unit calculation correction

A standard purchase of 2 BOX with 12 PCS per BOX at 10 per PCS previously committed gross 20 and billed stock quantity 2. An explicitly marked purchase now commits gross 240 and billed stock quantity 24. With one basic-unit free item, 10% discount and 5% GST, the disposable API test verified stock and movement quantity 25, net 226.80 and supplier journal credit 226.80. Editing the same invoice to 110 per BOX verified gross 220, net 207.90 and valuation rate 110/12. Cancellation restored stock and supplier journal effects to zero. The invalid zero-pack API case exercises validation before writes.

The Purchase form supplies entered quantity and base-rate intent and restores those values during edit. Standard taxable previews use the same existing calculator as the server for complete lines with an explicit basis. Special supplier pricing modes and incomplete drafts retain their existing preview behavior. The expanded Purchase integration covers legacy unmarked mixed units, transaction retries and rollback. The targeted payload test exercises the form's save function. It does not replace browser verification.

No conversion hierarchy was established for OUTER, CARTON and CASE. Cross-unit BAG, GM and ML pricing, rate-master scope, returns and printed invoice/report reconciliation require separate evidence. No ERP-wide acceptance is claimed. [Test matrix](ERP_UNIT_CONVERSION_TEST_MATRIX.csv)

The follow-up rejects a versioned create without a basis, a create with packing that disagrees with Product Master, and an edit that strips the basis from a fully converted invoice. An edit can retain the recorded factor for the same product, batch, MRP, unit and godown even after master packing changes. The disposable fixture verified PCS, BOX and INBOX on 100-, 500- and 1,000-line invoices against expected gross, GST-inclusive net, stock, movements and supplier journals.

## Sales and linked returns

The Sales form now shares the billing and stock quantity calculation with the API for explicit lines. The printer prefers stored gross, taxable, GST, and net amounts for these lines. Chrome verified navigation into Counter Sales entry. The complete browser sale, edit, cancellation and print sequence remains unverified.

An expanded disposable Purchase fixture returns three PCS through a linked Debit Note against a converted BOX purchase. The note debits the supplier 31.50, reduces stock by three PCS, and restores stock when cancelled. A BOX-submitted Debit Note on the same purchase is rejected by the existing basic-unit return guard.

Disposable Sales APIs verified two BOX with 12 PCS per BOX at 10 per PCS and at 120 per BOX. Both posted gross and customer debit 240 and moved 25 PCS including one free PCS. A changed stock pack did not invalidate the saved factor for the same stock identity. Sale cancellation reversed the posting and restored 25 PCS. A linked Credit Note returned three PCS and credited 30. A BOX-submitted return was rejected on that linked line. The golden calculator separately verified commercial BOX price 110 and net 207.90 after 10% discount and 5% GST on the net taxable basis. Full return conversion, Debit Note end-to-end verification, and branch-specific browser totals remain open.
