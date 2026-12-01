import test from 'node:test';
import assert from 'node:assert/strict';
import { excludeBillsInOtherLoads } from '../loadBillAvailability.js';

test('active load membership excludes assigned bills despite stale sales flags', () => {
  const bills = [{ _id: 'a', BillSeries: 'S', BillNo: 1 }, { _id: 'b', BillSeries: 'S', BillNo: 2 }, { _id: 'c', BillSeries: 'S', BillNo: 3 }];
  const loads = [{ _id: 'load1', Bills: [{ SalesBillId: 'a', BillSeries: 'S', BillNo: 1 }] }, { _id: 'load2', Bills: [{ Series: 'S', BillNo: 2 }] }];
  assert.deepEqual(excludeBillsInOtherLoads(bills, loads).map((bill) => bill._id), ['c']);
  assert.deepEqual(excludeBillsInOtherLoads(bills, loads, 'load1').map((bill) => bill._id), ['a', 'c']);
  // A bill removed from the active load (for example, pending transfer) is available again.
  assert.deepEqual(excludeBillsInOtherLoads(bills, [{ _id: 'load1', Bills: [] }]).map((bill) => bill._id), ['a', 'b', 'c']);
});

test('another invoice with the same visible number does not block a released bill', () => {
  const bills = [{ _id: 'pending', BillSeries: 'S', BillNo: 3, BillDate: '2026-10-01' }];
  const loads = [{ Bills: [{ SalesBillId: 'older', BillSeries: 'S', BillNo: 3 }] }];
  assert.deepEqual(excludeBillsInOtherLoads(bills, loads), bills);
});

test('only a released pending invoice can bypass its settled load snapshot', () => {
  const invoice = { _id: 'pending', BillNo: 3, IsLoaded: false, LoadNo: null };
  const load = { LoadSeries: 'A', LoadNo: 11, Status: 'SETTLED', Bills: [{ SalesBillId: 'pending' }] };
  const settlements = [{ loadSeries: 'A', loadNo: '11', bills: [{ SalesBillId: 'pending', pending: 'Y', cancel: 'N' }] }];
  assert.deepEqual(excludeBillsInOtherLoads([invoice], [load], '', settlements), [invoice]);
  assert.deepEqual(excludeBillsInOtherLoads([invoice], [{ ...load, Status: 'ACTIVE' }], '', settlements), []);
  assert.deepEqual(excludeBillsInOtherLoads([{ ...invoice, IsLoaded: true, LoadNo: 12 }], [load], '', settlements), []);
  assert.deepEqual(excludeBillsInOtherLoads([invoice], [load], '', []), []);
});
