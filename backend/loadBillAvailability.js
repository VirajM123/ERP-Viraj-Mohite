const key = (bill) => `${String(bill.BillSeries ?? bill.Series ?? bill.billSeries ?? '').trim().toUpperCase()}|${String(bill.BillNo ?? bill.billNo ?? '').trim()}`;
const loadKey = (series, number) => JSON.stringify([String(series ?? ''), String(number ?? '')]);

// Load membership also protects against stale IsLoaded flags on legacy bills.
export function excludeBillsInOtherLoads(bills, loads, editingLoadId = '', settlements = []) {
  const ids = new Set();
  const keys = new Set();
  const unassignedIds = new Set(bills
    .filter((bill) => bill.IsLoaded !== true && (bill.LoadNo == null || bill.LoadNo === 0))
    .map((bill) => String(bill._id)));
  const pendingByLoad = new Map(settlements.map((settlement) => [
    loadKey(settlement.loadSeries, settlement.loadNo),
    new Set((settlement.bills || [])
      .filter((bill) => bill.pending === 'Y' && bill.cancel !== 'Y' && Number(bill.receiptAmount || 0) === 0)
      .map((bill) => String(bill.SalesBillId || '').trim()).filter(Boolean)),
  ]));
  for (const load of loads) {
    if (editingLoadId && String(load._id) === String(editingLoadId)) continue;
    const pendingIds = load.Status === 'SETTLED' ? pendingByLoad.get(loadKey(load.LoadSeries, load.LoadNo)) : undefined;
    for (const bill of load.Bills || []) {
      const id = String(bill.SalesBillId || bill.salesBillId || '').trim();
      if (id) {
        // A settled snapshot can retain an invoice already released as Pending.
        if (!(pendingIds?.has(id) && unassignedIds.has(id))) ids.add(id);
        continue;
      }
      const billKey = key(bill);
      if (!billKey.endsWith('|')) keys.add(billKey);
    }
  }
  return bills.filter((bill) => !ids.has(String(bill._id || '')) && !keys.has(key(bill)));
}
