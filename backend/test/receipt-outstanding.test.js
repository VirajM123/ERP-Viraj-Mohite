import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../../src/Transaction.jsx', import.meta.url), 'utf8');
const start = source.indexOf('  const clean = (v) =>');
const end = source.indexOf('  // =========================', start);
const collectionPendingStart = source.indexOf('  const getCollectionPendingBills = () => {');
const collectionPendingEnd = source.indexOf('\n  const getUniqueSalesmen =', collectionPendingStart);

function outstanding(receipts) {
  const context = {
    state: { receipts }, openingReceiptBills: [],
    roundPaymentAmount: (value) => Math.round((Number(value) || 0) * 100) / 100,
    receiptSalesBills: [{ BillSeries: '2627/', BillNo: 11, BillDate: '2026-11-23', NetAmount: 1000, PartyName: 'Supplier' }],
  };
  vm.runInNewContext(source.slice(start, end) + '\nthis.result = pendingBills;', context);
  return context.result;
}

test('invoice remains outstanding until a saved receipt allocates it', () => {
  assert.equal(outstanding([])[0].balance, 1000);
  assert.equal(outstanding([{ items: [{ trnSeries: '2627/', trnNo: '11', nowAdjust: 400, discAmt: 50 }] }])[0].balance, 550);
  assert.equal(outstanding([{ items: [{ trnSeries: '2627/', trnNo: '11', nowAdjust: 950, discAmt: 50 }] }]).length, 0);
});

test('legacy allocations and opening bills do not overstate sales adjustments', () => {
  const receipts = [{ items: [
    { trnSeries: '2627/', trnNo: '11', nowAdjust: 1000, legacyOverAllocation: true, appliedAmount: 200 },
    { trnSeries: '2627/', trnNo: '11', nowAdjust: 500, openingTransactionId: 'opening' },
  ] }];
  assert.equal(outstanding(receipts)[0].balance, 800);
});

test('collection voucher pending amount uses persisted rounded net less receipt allocation', () => {
  const receiptItems = [{ trnSeries: '2627/', trnNo: '11', nowAdjust: 500, discAmt: 0 }];
  const context = {
    collectionSalesInvoices: [{
      BillSeries: '2627/', BillNo: 11, NetAmount: 1250, BillAmount: 1250.49,
      BalanceAmount: 750.49, PartyName: 'Synthetic Customer',
    }],
    salesInvoices: [],
    salesmen: [],
    areas: [],
    pickValue: (...values) => values.find(value => value !== undefined && value !== null && String(value).trim() !== '') ?? '',
    getReceiptAdjustedAmount: (series, no) => receiptItems
      .filter(item => item.trnSeries === series && String(item.trnNo) === String(no))
      .reduce((sum, item) => sum + Number(item.nowAdjust || 0) + Number(item.discAmt || 0), 0),
  };
  vm.runInNewContext(
    source.slice(collectionPendingStart, collectionPendingEnd) + '\nthis.result = getCollectionPendingBills();',
    context,
  );
  assert.deepEqual(
    [context.result[0].billAmt, context.result[0].oldCollection, context.result[0].balance],
    [1250, 500, 750],
  );
});
