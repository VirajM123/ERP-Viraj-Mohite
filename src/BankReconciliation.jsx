import React, { useEffect, useMemo, useState } from "react";
import { AlertCircle, ArrowDownUp, ArrowRight, Building2, Check, CheckCircle2, ChevronLeft, ChevronRight, CircleHelp, CircleX, Clock3, Eye, FileText, LockKeyhole, Pencil, Printer, Search, Trash2, WalletCards, X } from "lucide-react";
import { API_URL } from "./api/config";
import { secureFetch, usePermission } from "./SecuritySetup";
import "./BankReconciliation.css";

const STATUS_LABELS = {
  LEGACY_UNVERIFIED: "Unverified", HELD: "Held", DRAFT_DOCKET: "Draft docket",
  PRESENTED: "Presented", CLEARED: "Reconciled", BOUNCED: "Bounced",
  CANCELLED: "Cancelled", REPLACED: "Replaced",
};
const STATUSES = [
  ["ALL", "All statuses"], ["LEGACY_UNVERIFIED", "Unverified"], ["PRESENTED", "Presented"],
  ["CLEARED", "Reconciled"], ["UNRECONCILED", "Unreconciled history"], ["BOUNCED", "Bounced"],
];
const displayDate = value => value || "—";
const displayAmount = value => Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const toIsoDate = value => {
  const text = String(value || "").trim();
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const dayFirst = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  return dayFirst ? `${dayFirst[3]}-${dayFirst[2].padStart(2, "0")}-${dayFirst[1].padStart(2, "0")}` : "";
};

export default function BankReconciliation() {
  const permission = usePermission("TRANSACTIONS", "BANK_RECONCILIATION");
  const canView = Boolean(permission.view);
  const [banks, setBanks] = useState([]);
  const [bank, setBank] = useState("");
  const [rows, setRows] = useState([]);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [expandedRow, setExpandedRow] = useState(null);

  useEffect(() => {
    if (!canView) return undefined;
    const controller = new AbortController();
    secureFetch(`${API_URL}/transaction/bank-reconciliation/banks`, { signal: controller.signal })
      .then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.message || "Unable to load banks."); return body; })
      .then(body => setBanks(body.banks || []))
      .catch(err => { if (err.name !== "AbortError") setError(err.message); });
    return () => controller.abort();
  }, [canView]);

  useEffect(() => {
    setRows([]); setTruncated(false);
    if (!canView || !bank) { setLoading(false); return undefined; }
    const controller = new AbortController();
    setLoading(true); setError("");
    secureFetch(`${API_URL}/transaction/bank-reconciliation/register?bank=${encodeURIComponent(bank)}`, { signal: controller.signal })
      .then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.message || "Unable to load register."); return body; })
      .then(body => { setRows(body.data || []); setTruncated(Boolean(body.truncated)); })
      .catch(err => { if (err.name !== "AbortError") setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [bank, canView]);

  const counts = useMemo(() => ({
    total: rows.length,
    presented: rows.filter(row => row.status === "PRESENTED").length,
    reconciled: rows.filter(row => row.status === "CLEARED").length,
    unreconciled: rows.filter(row => (row.history || []).some(event => event.status === "VOIDED")).length,
    bounced: rows.filter(row => row.status === "BOUNCED").length,
  }), [rows]);
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter(row => {
      const history = row.history || [];
      const matchesStatus = filter === "ALL" || row.status === filter || (filter === "UNRECONCILED" && history.some(event => event.status === "VOIDED"));
      const matchesSearch = !term || [row.billSeries, row.rno, row.partyName, row.chequeNo, row.docketNumber, ...history.map(event => event.reference)].some(value => String(value || "").toLowerCase().includes(term));
      const chequeDate = toIsoDate(row.chequeDate);
      const matchesDate = (!fromDate && !toDate) || (chequeDate && (!fromDate || chequeDate >= fromDate) && (!toDate || chequeDate <= toDate));
      return matchesStatus && matchesSearch && matchesDate;
    });
  }, [rows, filter, search, fromDate, toDate]);
  useEffect(() => { setPage(1); setExpandedRow(null); }, [bank, filter, search, fromDate, toDate, pageSize]);
  const showCounts = canView && bank && !loading && !error;
  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const totalAmount = rows.reduce((sum, row) => sum + (Number(row.receiptAmount) || 0), 0);
  const amountFor = predicate => rows.filter(predicate).reduce((sum, row) => sum + (Number(row.receiptAmount) || 0), 0);

  return <section className="bank-reconciliation" aria-labelledby="bank-reconciliation-title">
    <header className="br-heading">
      <div className="br-heading-main"><span className="br-heading-icon"><ArrowDownUp size={16} /></span><h1 id="bank-reconciliation-title">Bank Reconciliation / Unreconciliation</h1><span className="br-heading-badge">Cheque Register</span></div>
      <button type="button" className="br-print" onClick={() => window.print()} disabled={!canView || !bank || !rows.length}><Printer size={14} /> Print List</button>
    </header>

    {!canView ? <div className="br-message br-message-lock" role="status"><LockKeyhole size={19} /><div><strong>Access required</strong><p>You do not have permission to view this register. Ask your administrator to enable Bank Reconciliation in Security Setup.</p></div></div> :
      <div className="br-message br-message-info" role="status"><CircleHelp size={19} /><div><strong>Register preview</strong><p>Reconcile, unreconcile and bounce actions are not available yet. An unverified cheque is not confirmed as cleared.</p></div></div>}

    <nav className="br-tabs" aria-label="Filter cheques by status">
      {[["ALL", "All Cheques", counts.total, FileText], ["PRESENTED", "Presented", counts.presented, ArrowRight], ["CLEARED", "Reconciled", counts.reconciled, CheckCircle2], ["UNRECONCILED", "Unreconciled history", counts.unreconciled, Clock3], ["BOUNCED", "Bounced", counts.bounced, CircleX]].map(([value, label, count, Icon]) => <button type="button" key={value} disabled={!canView} aria-pressed={filter === value} className={`br-tab ${filter === value ? "is-active" : ""}`} onClick={() => setFilter(value)}><Icon size={14} />{label}{showCounts ? ` (${count})` : ""}</button>)}
    </nav>

    <div className="br-filter-panel">
      <div className="br-filters">
        <label className="br-field"><span>House Bank <b>*</b></span><div className="br-input-wrap"><Building2 size={16} /><select value={bank} onChange={event => setBank(event.target.value)} disabled={!canView}><option value="">Select bank</option>{banks.map(name => <option key={name} value={name}>{name}</option>)}</select></div></label>
        <label className="br-field"><span>Cheque Date From</span><div className="br-input-wrap"><input type="date" value={fromDate} onChange={event => setFromDate(event.target.value)} disabled={!canView} /></div></label>
        <label className="br-field"><span>Cheque Date To</span><div className="br-input-wrap"><input type="date" value={toDate} min={fromDate || undefined} onChange={event => setToDate(event.target.value)} disabled={!canView} /></div></label>
        <label className="br-field"><span>Status</span><div className="br-input-wrap"><select value={filter} onChange={event => setFilter(event.target.value)} disabled={!canView}>{STATUSES.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></div></label>
        <label className="br-field br-search"><span>Search</span><div className="br-input-wrap" style={{ position: "relative" }}><Search size={14} style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", pointerEvents: "none", zIndex: 1 }} /><input className="br-search-input" style={{ height: 32, minHeight: 32, padding: "0 12px 0 34px", fontFamily: "Inter, sans-serif", fontSize: 12 }} value={search} onChange={event => setSearch(event.target.value)} placeholder="Receipt, party, cheque or reference" disabled={!canView} /></div></label>
      </div>
    </div>

    {error && <div className="br-error" role="alert"><AlertCircle size={17} /> {error}</div>}
    {fromDate && toDate && fromDate > toDate && <div className="br-warning" role="alert">Cheque Date From must be on or before Cheque Date To.</div>}
    {truncated && <div className="br-warning" role="status">Showing the latest 200 receipts. Summary counts apply only to these receipts, not the complete bank statement.</div>}
    <div className="br-actions"><button type="button" disabled title="Reconciliation is not yet available"><Check size={14} /> Reconcile</button><button type="button" disabled title="Unreconciliation is not yet available"><X size={14} /> Unreconcile</button></div>
    <div className="br-table-card"><div className="bank-reconciliation-scroll"><table><thead><tr><th>#</th><th>Receipt No</th><th>Party</th><th>Cheque No</th><th>Cheque Date</th><th>Docket No</th><th className="br-amount">Amount (₹)</th><th>Status</th><th>Cleared Date</th><th>Bank Reference</th><th>Actions</th></tr></thead><tbody>
      {canView && bank && !loading && visible.map((row, index) => {
        const hidden = index < (safePage - 1) * pageSize || index >= safePage * pageSize;
        const history = row.history || [];
        const active = history.find(event => event.status === "ACTIVE");
        return <React.Fragment key={row._id}><tr className={hidden ? "br-hidden-page" : undefined}>
          <td>{index + 1}</td><td className="br-receipt">{row.billSeries} {row.rno}</td><td>{row.partyName || "—"}</td><td>{row.chequeNo}</td><td>{displayDate(row.chequeDate)}</td><td>{row.docketNumber || "—"}</td><td className="br-amount">{displayAmount(row.receiptAmount)}</td><td><span className={`br-status br-status-${String(row.status || "").toLowerCase()}`}>{STATUS_LABELS[row.status] || row.status}</span></td><td>{displayDate(row.clearanceDate)}</td><td>{active?.reference || "—"}</td>
          <td><div className="br-row-actions"><button type="button" aria-label={`View history for cheque ${row.chequeNo}`} aria-expanded={expandedRow === row._id} disabled={!history.length} onClick={() => setExpandedRow(expandedRow === row._id ? null : row._id)} title={history.length ? "View reconciliation history" : "No reconciliation history"}><Eye size={14} /></button><button type="button" disabled aria-label="Edit unavailable" title="Editing is not yet available"><Pencil size={14} /></button><button type="button" disabled aria-label="Print cheque unavailable" title="Individual cheque printing is not yet available"><Printer size={14} /></button><button type="button" disabled aria-label="Delete unavailable" title="Deletion is not available"><Trash2 size={14} /></button></div></td>
        </tr>{expandedRow === row._id && <tr className={hidden ? "br-hidden-page" : undefined}><td colSpan="11"><div className="br-history-list">{history.map(event => <div className="br-history" key={event.id}><strong>{event.status === "VOIDED" ? "Unreconciled" : "Reconciled"}</strong><span>{displayDate(event.statementDate)} · {event.reference || "—"}</span>{event.status === "VOIDED" && <span>{event.voidReason} · {event.voidedBy}</span>}</div>)}</div></td></tr>}</React.Fragment>;
      })}
      {(!canView || !bank || loading || visible.length === 0) && <tr><td colSpan="11"><div className="br-empty"><span><WalletCards size={25} /></span><strong>{!canView ? "Register unavailable" : loading ? "Loading cheques…" : !bank ? "Select a bank to get started" : "No cheques found"}</strong><p>{!canView ? "Once access is enabled, select a bank to view its cheque register." : loading ? "Please wait while the register loads." : !bank ? "Your cheque receipts will appear here after you choose a house bank." : "Try another status or search term."}</p></div></td></tr>}
    </tbody></table></div><footer className="br-table-footer"><span>{showCounts ? `Showing ${visible.length ? (safePage - 1) * pageSize + 1 : 0}–${Math.min(safePage * pageSize, visible.length)} of ${visible.length} matching cheques` : "Cheque register"}</span><div className="br-pages"><label className="br-page-size"><span className="br-visually-hidden">Rows per page</span><select value={pageSize} onChange={event => setPageSize(Number(event.target.value))} disabled={!canView}><option value="10">10</option><option value="20">20</option><option value="50">50</option></select></label><button type="button" aria-label="Previous page" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}><ChevronLeft size={14} /></button><span className="br-page-current">{safePage}</span><span> / {totalPages}</span><button type="button" aria-label="Next page" disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)}><ChevronRight size={14} /></button></div></footer></div>
    <div className="br-total-strip"><span>Total cheques: <strong>{showCounts ? counts.total : "—"}</strong></span><span>Amount: <strong>{showCounts ? `₹ ${displayAmount(totalAmount)}` : "—"}</strong></span><span>Reconciled: <strong>{showCounts ? `${counts.reconciled} (₹ ${displayAmount(amountFor(row => row.status === "CLEARED"))})` : "—"}</strong></span><span>Presented: <strong>{showCounts ? `${counts.presented} (₹ ${displayAmount(amountFor(row => row.status === "PRESENTED"))})` : "—"}</strong></span><span>Unreconciled history: <strong>{showCounts ? `${counts.unreconciled} (₹ ${displayAmount(amountFor(row => (row.history || []).some(event => event.status === "VOIDED")))})` : "—"}</strong></span><span>Bounced: <strong>{showCounts ? `${counts.bounced} (₹ ${displayAmount(amountFor(row => row.status === "BOUNCED"))})` : "—"}</strong></span></div>
    {showCounts && <p className="br-total-caption">Summary and tab counts refer to all loaded receipts for the selected bank; unreconciled history can overlap current statuses.</p>}
  </section>;
}
