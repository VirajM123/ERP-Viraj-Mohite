import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Building2 } from "lucide-react";
import { API_URL } from "./api/config";
import { secureFetch, usePermission } from "./SecuritySetup";
import { businessDateIST } from "./utils/businessDate";
import ReconciliationRegister, { readAnswer, showDate, showMoney } from "./ReconciliationRegister";

// Bank Reconciliation / Unreconciliation: gives each posted entry of a bank
// ledger the date it appeared on the bank statement, or removes that date.
const STATUS = { RECONCILED: ["Reconciled", "cleared"], UNRECONCILED: ["Unreconciled", "legacy_unverified"], CHANGED: ["Voucher changed", "bounced"] };
const WAITING = { HELD: "The cheque is not presented yet. Present it in PDC Docket first.", DRAFT_DOCKET: "The cheque's docket is not presented yet. Present it in PDC Docket first." };
const statusOf = (row) => row.status === "UNRECONCILED" && WAITING[row.chequeStatus] ? "Cheque in hand" : STATUS[row.status]?.[0] || row.status;
const COLUMNS = [
  { label: "Date", width: 12, text: (row) => showDate(row.date) },
  { label: "Voucher Type", width: 18, text: (row) => row.typeLabel },
  { label: "Voucher No", width: 14, text: (row) => row.voucherNo, cell: (row) => <span className="br-receipt">{row.voucherNo || "—"}</span> },
  { label: "Party / Account", width: 32, text: (row) => row.party },
  { label: "Cheque No", width: 12, text: (row) => row.chequeNo },
  { label: "Debit (₹)", width: 15, amount: true, text: (row) => row.debit },
  { label: "Credit (₹)", width: 15, amount: true, text: (row) => row.credit },
  { label: "Status", width: 16, text: statusOf, cell: (row) => <span className={`br-status br-status-${STATUS[row.status]?.[1]}`} title={row.status === "CHANGED" ? "The voucher was edited or cancelled after it was reconciled. Unreconcile this mark." : undefined}>{statusOf(row)}</span> },
  { label: "Clearing Date", width: 14, text: (row) => row.clearingDate ? showDate(row.clearingDate) : "" },
  { label: "Bank Reference", width: 20, text: (row) => row.reference },
];
const sum = (rows, field) => rows.reduce((total, row) => total + (Number(row[field]) || 0), 0);
const part = (total) => `${total.count} (Dr ${showMoney(total.debit)} · Cr ${showMoney(total.credit)})`;

export default function BankReconciliation() {
  const { view } = usePermission("TRANSACTIONS", "BANK_RECONCILIATION");
  const [banks, setBanks] = useState([]);
  const [bank, setBank] = useState("");
  const [type, setType] = useState("");
  const [types, setTypes] = useState([]);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (!view) return undefined;
    const controller = new AbortController();
    secureFetch(`${API_URL}/transaction/bank-reconciliation/accounts`, { signal: controller.signal })
      .then((response) => readAnswer(response, "Bank accounts could not be loaded."))
      .then(({ data }) => { setBanks(data); if (data.length === 1) setBank(data[0].code); })
      .catch((error) => { if (error.name !== "AbortError") setProblem(error instanceof TypeError ? "The server could not be reached. Check the connection and try again." : error.message); });
    return () => controller.abort();
  }, [view]);
  const onAnswer = useCallback((answer) => setTypes(answer.types), []);
  const params = useMemo(() => ({ bank, type }), [bank, type]);

  return <ReconciliationRegister config={{
    operation: "BANK_RECONCILIATION", title: "Bank Reconciliation / Unreconciliation", badge: "Bank Ledger",
    path: "bank-reconciliation/entries", actionPath: "bank-reconciliation", params, ready: Boolean(bank), onAnswer,
    hint: problem || (banks.length || !view ? "Select a bank to get started" : "No bank account found. Add one in Account Master under Bank Accounts."),
    statuses: [["", "All Entries", "all"], ["UNRECONCILED", "Unreconciled", "unreconciled"], ["RECONCILED", "Reconciled", "reconciled"], ["CHANGED", "Voucher Changed", "changed"]],
    doneStatuses: ["RECONCILED", "CHANGED"], columns: COLUMNS, searchHint: "Voucher, cheque, party or amount",
    blocked: (row) => row.status === "UNRECONCILED" ? WAITING[row.chequeStatus] || "" : "",
    lead: <label className="br-field"><span>Bank Account <b>*</b></span><div className="br-input-wrap"><Building2 size={16} /><select value={bank} disabled={!view} onChange={(event) => { setBank(event.target.value); setType(""); }}>
      <option value="">Select bank</option>{banks.map((row) => <option key={row.code} value={row.code}>{row.name}{row.active ? "" : " (inactive)"}</option>)}</select></div></label>,
    filters: <label className="br-field"><span>Voucher Type</span><div className="br-input-wrap"><select value={type} disabled={!view || !bank} onChange={(event) => setType(event.target.value)}>
      <option value="">All types</option>{types.map((row) => <option key={row.value} value={row.value}>{row.label}</option>)}</select></div></label>,
    body: (rows) => ({ bank, entries: rows.map((row) => row.id) }),
    // The bank cannot clear an entry before its voucher date.
    reconcileFields: (rows) => [{ name: "clearingDate", label: "Clearing date on the bank statement", type: "date", required: true, min: rows.map((row) => row.date).filter(Boolean).sort().at(-1), max: businessDateIST(), initial: businessDateIST() }, { name: "reference", label: "Bank reference" }],
    selectionText: (rows) => `Debit ₹${showMoney(sum(rows, "debit"))} · Credit ₹${showMoney(sum(rows, "credit"))}`,
    dialogRows: (rows) => [["Debit", `₹${showMoney(sum(rows, "debit"))}`], ["Credit", `₹${showMoney(sum(rows, "credit"))}`]],
    totals: ({ summary, balance }) => [["Entries", part(summary.all)], ["Reconciled", part(summary.reconciled)], ["Unreconciled", part(summary.unreconciled)],
      [`Book balance on ${showDate(balance.asOf)}`, `₹${showMoney(balance.book)}`], ["Reconciled balance", `₹${showMoney(balance.statement)}`], ["Difference", `₹${showMoney(balance.uncleared)}`]],
    exportName: (answer) => `Bank Reconciliation - ${answer?.bank?.name || ""}`, fileName: "Bank_Reconciliation",
  }} />;
}
