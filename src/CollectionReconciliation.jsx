import React, { useCallback, useMemo, useState } from "react";
import ReconciliationRegister, { showDate, showMoney } from "./ReconciliationRegister";

// Collection Reconciliation: each bill of a Collection Voucher beside the
// receipt that posted its money. Reconciling records that the two were checked;
// it never credits a customer or settles a bill.
const STATUS = {
  PENDING: ["Pending", "presented"], RECONCILED: ["Reconciled", "cleared"], CHANGED: ["Receipt changed", "bounced"], DIFFERENT: ["Amount differs", "bounced"],
  NO_RECEIPT: ["No receipt", "legacy_unverified"], RECEIPT_CANCELLED: ["Receipt cancelled", "bounced"], CHEQUE_RETURNED: ["Cheque returned", "bounced"], EARLIER_POSTING: ["Earlier posting", "legacy_unverified"],
};
const REASONS = {
  NO_RECEIPT: "Save a receipt for this bill first.", DIFFERENT: "The receipt has another amount for this bill. Correct one of them first.",
  RECEIPT_CANCELLED: "The receipt was cancelled.", CHEQUE_RETURNED: "The cheque was returned by the bank.",
  EARLIER_POSTING: "This voucher posted to the ledger itself by the earlier method. Cancel it and enter it again.",
};
const COLUMNS = [
  { label: "Date", width: 12, text: (row) => showDate(row.date) },
  { label: "Collection No", width: 12, text: (row) => row.voucherNo, cell: (row) => <span className="br-receipt">{row.voucherNo}</span> },
  { label: "Bill No", width: 14, text: (row) => [row.billSeries, row.billNo].filter(Boolean).join("-") },
  { label: "Customer", width: 30, text: (row) => row.partyName },
  { label: "Salesman", width: 18, text: (row) => row.salesman },
  { label: "Receipt No", width: 14, text: (row) => row.receiptNo },
  { label: "Mode", width: 12, text: (row) => [row.mode, row.chequeNo].filter(Boolean).join(" ") },
  { label: "Collected (₹)", width: 15, amount: true, text: (row) => row.amount },
  { label: "Discount (₹)", width: 14, amount: true, text: (row) => row.discount },
  { label: "Received (₹)", width: 15, amount: true, text: (row) => row.received },
  { label: "Difference (₹)", width: 15, amount: true, text: (row) => row.difference },
  { label: "Status", width: 18, text: (row) => STATUS[row.status]?.[0], cell: (row) => <span className={`br-status br-status-${STATUS[row.status]?.[1]}`} title={REASONS[row.status]}>{STATUS[row.status]?.[0]}</span> },
];
const total = (rows) => showMoney(rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0));

export default function CollectionReconciliation() {
  const [salesman, setSalesman] = useState("");
  const [mode, setMode] = useState("");
  const [salesmen, setSalesmen] = useState([]);
  const onAnswer = useCallback((answer) => setSalesmen(answer.salesmen), []);
  const params = useMemo(() => ({ salesman, mode }), [salesman, mode]);
  // The .transaction-page wrapper gives it the look of the other registers.
  return <div className="transaction-page"><ReconciliationRegister config={{
    operation: "COLLECTION_RECONCILIATION", title: "Collection Reconciliation", badge: "Collection and Receipt",
    path: "collection-reconciliation", actionPath: "collection-reconciliation", params, onAnswer,
    statuses: [["", "All Collections", "all"], ["PENDING", "Pending", "pending"], ["RECONCILED", "Reconciled", "reconciled"], ["ATTENTION", "Needs Attention", "attention"]],
    doneStatuses: ["RECONCILED", "CHANGED"], columns: COLUMNS, searchHint: "Collection, bill, receipt or customer",
    blocked: (row) => REASONS[row.status] || "",
    filters: <>
      <label className="br-field"><span>Salesman</span><div className="br-input-wrap"><select value={salesman} onChange={(event) => setSalesman(event.target.value)}><option value="">All salesmen</option>{salesmen.map((name) => <option key={name}>{name}</option>)}</select></div></label>
      <label className="br-field"><span>Payment Mode</span><div className="br-input-wrap"><select value={mode} onChange={(event) => setMode(event.target.value)}><option value="">All modes</option><option value="CASH">Cash</option><option value="CHEQUE">Cheque</option><option value="ONLINE">Online</option></select></div></label>
    </>,
    body: (rows) => ({ rows: rows.map(({ id, voucherId }) => ({ id, voucherId })) }),
    reconcileFields: [{ name: "remark", label: "Remark", type: "textarea" }],
    selectionText: (rows) => `₹${total(rows)}`, dialogRows: (rows) => [["Collected", `₹${total(rows)}`]],
    totals: ({ summary }) => [["Collected", `₹${showMoney(summary.all.amount)}`], ["Received", `₹${showMoney(summary.all.received)}`], ["Cash", `₹${showMoney(summary.cash)}`], ["Cheque", `₹${showMoney(summary.cheque)}`],
      ["Online", `₹${showMoney(summary.online)}`], ["Discount", `₹${showMoney(summary.discount)}`], ["Difference", `₹${showMoney(summary.difference)}`]],
    exportName: () => "Collection Reconciliation", fileName: "Collection_Reconciliation",
  }} /></div>;
}
