import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowDownUp, Check, CheckCircle2, ChevronLeft, ChevronRight, Eye, FileSpreadsheet, FileText, LockKeyhole, RotateCcw, Search, WalletCards, X } from "lucide-react";
import { API_URL } from "./api/config";
import { secureFetch, usePermission } from "./SecuritySetup";
import { businessDateIST, financialYearFor } from "./utils/businessDate";
import { writeListExcel, writeListPdf } from "./utils/paymentListExport";
import "./BankReconciliation.css";

// The register shared by Bank Reconciliation and Collection Reconciliation:
// filters, server pages, selection, reconcile / unreconcile, history, export.
const MAX_SELECTION = 200;
export const showMoney = (value) => Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const showDate = (value) => /^\d{4}-\d{2}-\d{2}/.test(String(value || "")) ? String(value).slice(0, 10).split("-").reverse().join("-") : value || "—";
const showTime = (value) => value ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "";
const financialYear = (start) => ({ from: `${start}-04-01`, to: `${start + 1}-03-31` });
const currentYear = () => { const [year, month] = businessDateIST().split("-").map(Number); return month >= 4 ? year : year - 1; };

export const readAnswer = async (response, fallback) => {
  const answer = await response.json().catch(() => ({}));
  if (!response.ok || answer.success === false) throw new Error(answer.message || fallback);
  return answer;
};

// The browser reports a lost connection as a TypeError with a technical text.
const problemText = (problem, saving) => !(problem instanceof TypeError) ? problem.message
  : saving ? "The server did not answer, so it is not known whether this was saved. Close this window, check the connection and look at the status in the list before trying again."
    : "The server could not be reached. Check the connection and try again.";

function ActionDialog({ kind, count, rows, fields, onClose, onSubmit }) {
  const [values, setValues] = useState(() => Object.fromEntries(fields.map((field) => [field.name, field.initial || ""])));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const box = useRef(null);
  useEffect(() => { box.current?.querySelector("input,textarea")?.focus(); }, []);
  const submit = async (event) => {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError("");
    try { await onSubmit(values); } catch (problem) { setError(problemText(problem, true)); } finally { inFlight.current = false; setBusy(false); }
  };
  const onKeyDown = (event) => {
    if (event.key === "Escape" && !busy) { event.stopPropagation(); onClose(); return; }
    if (event.key !== "Tab") return;
    const stops = [...box.current.querySelectorAll("input,textarea,button")].filter((element) => !element.disabled);
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
    if (document.activeElement === edge) { event.preventDefault(); (event.shiftKey ? stops[stops.length - 1] : stops[0])?.focus(); }
  };
  return <div className="br-dialog-backdrop" onKeyDown={onKeyDown}>
    <form ref={box} className="br-dialog" role="dialog" aria-modal="true" aria-labelledby="br-dialog-title" onSubmit={submit}>
      <header><h2 id="br-dialog-title">{kind} {count} {count === 1 ? "entry" : "entries"}</h2><button type="button" aria-label="Close" onClick={onClose} disabled={busy}><X size={16} /></button></header>
      <div className="br-dialog-summary">{rows.map(([label, value]) => <span key={label}>{label}: <strong>{value}</strong></span>)}</div>
      {fields.map((field) => <label key={field.name}><span>{field.label}{field.required && <b> *</b>}</span>
        {field.type === "textarea"
          ? <textarea rows={3} maxLength={500} required={field.required} value={values[field.name]} onChange={(event) => setValues({ ...values, [field.name]: event.target.value })} />
          : <input type={field.type || "text"} min={field.min} max={field.max} maxLength={field.type === "date" ? undefined : 200} required={field.required} value={values[field.name]} onChange={(event) => setValues({ ...values, [field.name]: event.target.value })} />}
      </label>)}
      {error && <div className="br-error" role="alert"><AlertCircle size={16} /> {error}</div>}
      <footer><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button type="submit" className="br-dialog-primary" disabled={busy}>{busy ? "Saving..." : kind}</button></footer>
    </form>
  </div>;
}

/**
 * config: operation, title, badge, path, statuses [[value, label, summaryKey]],
 * columns [{ label, width, amount, text(row), cell(row) }], lead (extra filters
 * drawn first), params, ready, hint, body(rows) for both actions, reconcileFields,
 * totals(answer), exportName, canSelect(row), doneStatuses.
 */
export default function ReconciliationRegister({ config }) {
  const { operation, title, badge, path, statuses, columns, lead, filters, params, ready = true, hint, onAnswer } = config;
  const permission = usePermission("TRANSACTIONS", operation);
  const canView = Boolean(permission.view);
  const thisYear = currentYear();
  const [dates, setDates] = useState(() => financialYear(thisYear));
  const [status, setStatus] = useState("");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [answer, setAnswer] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [chosen, setChosen] = useState(new Map());
  const [dialog, setDialog] = useState("");
  const [details, setDetails] = useState(null);
  const [exporting, setExporting] = useState(false);
  const wrongDates = Boolean(dates.from && dates.to && dates.from > dates.to);

  useEffect(() => { const timer = setTimeout(() => setSearch(typed.trim()), 350); return () => clearTimeout(timer); }, [typed]);
  const query = new URLSearchParams({ ...params, from: dates.from, to: dates.to, search }).toString();
  // Another filter shows other rows, so what was ticked before is let go.
  useEffect(() => { setPage(1); setChosen(new Map()); setDetails(null); }, [query, status, limit]);

  const fetchPage = useCallback((extra, signal) => secureFetch(`${API_URL}/transaction/${path}?${query}&status=${status}&${extra}`, { signal })
    .then((response) => readAnswer(response, "The list could not be loaded.")), [path, query, status]);
  useEffect(() => {
    if (!canView || !ready || wrongDates) { setAnswer(null); setLoading(false); return undefined; }
    const controller = new AbortController();
    setLoading(true); setError("");
    fetchPage(`page=${page}&limit=${limit}`, controller.signal)
      .then((result) => { setAnswer(result); onAnswer?.(result); })
      .catch((problem) => { if (problem.name !== "AbortError") { setAnswer(null); setError(problemText(problem)); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [canView, ready, wrongDates, fetchPage, page, limit, reload, onAnswer]);

  const rows = answer?.data || [], pagination = answer?.pagination || { page: 1, totalPages: 1, total: 0 };
  const isDone = (row) => config.doneStatuses.includes(row.status);
  const blocked = (row) => config.blocked(row);
  const selectable = rows.filter((row) => !blocked(row));
  const allChosen = selectable.length > 0 && selectable.every((row) => chosen.has(row.id));
  const toggle = (list, on) => setChosen((previous) => {
    const next = new Map(previous);
    for (const row of list) if (!on) next.delete(row.id); else if (next.size < MAX_SELECTION) next.set(row.id, row);
    return next;
  });
  const picked = [...chosen.values()];
  const canReconcile = Boolean(permission.edit) && picked.length > 0 && picked.every((row) => !isDone(row));
  const canUnreconcile = Boolean(permission.delete) && picked.length > 0 && picked.every(isDone);
  const mixed = picked.length > 0 && picked.some(isDone) && !picked.every(isDone);

  const act = async (values) => {
    const action = dialog === "Reconcile" ? "reconcile" : "unreconcile";
    const result = await readAnswer(await secureFetch(`${API_URL}/transaction/${config.actionPath}/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...config.body(picked), ...values }),
    }), "The entries could not be saved.");
    setDialog(""); setChosen(new Map()); setDetails(null);
    setNotice(`${result.count} ${result.count === 1 ? "entry" : "entries"} ${action}d.`);
    setReload((value) => value + 1);
  };
  const openDetails = async (row) => {
    if (details?.id === row.id) { setDetails(null); return; }
    setDetails({ id: row.id, loading: true });
    try {
      const result = await readAnswer(await secureFetch(`${API_URL}/transaction/${path}/${row.id}?${new URLSearchParams(params)}`), "The history could not be loaded.");
      setDetails((current) => current?.id === row.id ? { id: row.id, ...result } : current);
    } catch (problem) { setDetails((current) => current?.id === row.id ? { id: row.id, error: problemText(problem) } : current); }
  };
  const exportList = async (write) => {
    if (exporting) return;
    setExporting(true); setError("");
    try {
      const all = (await fetchPage("limit=all")).data;
      if (!all.length) throw new Error("There is nothing to export for these filters.");
      const listed = [{ label: "SrNo", width: 6 }, ...columns];
      const lines = all.map((row, index) => [index + 1, ...columns.map((column) => column.amount ? Number(column.text(row)) || 0 : String(column.text(row) ?? ""))]);
      const firstAmount = listed.findIndex((column) => column.amount);
      const total = listed.map((column, index) => column.amount ? Math.round(lines.reduce((sum, line) => sum + line[index], 0) * 100) / 100 : index === firstAmount - 1 ? "Total" : "");
      await write({ columns: listed, labels: listed.map((column) => column.label), rows: lines, total }, config.exportName(answer), `${config.fileName}_${businessDateIST()}`, localStorage.getItem("firmName") || "");
    } catch (problem) { setError(problemText(problem)); } finally { setExporting(false); }
  };
  const chooseYear = (value) => setDates(value ? financialYear(Number(value)) : { from: "", to: "" });
  const year = Array.from({ length: 6 }, (_, index) => thisYear - index).find((start) => dates.from === `${start}-04-01` && dates.to === `${start + 1}-03-31`);
  const width = columns.length + 3;

  return <section className="bank-reconciliation" aria-labelledby="bank-reconciliation-title">
    <header className="br-heading">
      <div className="br-heading-main"><span className="br-heading-icon"><ArrowDownUp size={16} /></span><h1 id="bank-reconciliation-title">{title}</h1><span className="br-heading-badge">{badge}</span></div>
      <div className="br-heading-actions">
        <button type="button" className="br-tool br-excel" onClick={() => exportList((table, name, file) => writeListExcel(table, name.slice(0, 31).replace(/[\\/?*[\]:]/g, " "), file))} disabled={!rows.length || exporting}><FileSpreadsheet size={14} /> Export Excel</button>
        <button type="button" className="br-tool br-pdf" onClick={() => exportList(writeListPdf)} disabled={!rows.length || exporting}><FileText size={14} /> Export PDF</button>
      </div>
    </header>

    {!canView && <div className="br-message br-message-lock" role="status"><LockKeyhole size={19} /><div><strong>Access required</strong><p>Ask your administrator to allow {title} for you in Security Setup.</p></div></div>}

    <nav className="br-tabs" aria-label="Filter by status">
      {statuses.map(([value, label, key]) => <button type="button" key={value} disabled={!canView} aria-pressed={status === value} className={`br-tab${status === value ? " is-active" : ""}`} onClick={() => setStatus(value)}>{label} {answer ? answer.summary[key]?.count ?? "" : ""}</button>)}
    </nav>

    <div className="br-filter-panel"><div className="br-filters br-filters-wide">
      {lead}
      <label className="br-field"><span>Financial Year</span><div className="br-input-wrap"><select value={year ?? (dates.from || dates.to ? "custom" : "")} onChange={(event) => event.target.value !== "custom" && chooseYear(event.target.value)} disabled={!canView}>
        <option value="">All years</option>{year === undefined && (dates.from || dates.to) && <option value="custom">Selected dates</option>}
        {Array.from({ length: 6 }, (_, index) => thisYear - index).map((start) => <option key={start} value={start}>{financialYearFor(`${start}-04-01`)}</option>)}</select></div></label>
      <label className="br-field"><span>From Date</span><div className="br-input-wrap"><input type="date" value={dates.from} onChange={(event) => setDates({ ...dates, from: event.target.value })} disabled={!canView} /></div></label>
      <label className="br-field"><span>To Date</span><div className="br-input-wrap"><input type="date" value={dates.to} min={dates.from || undefined} onChange={(event) => setDates({ ...dates, to: event.target.value })} disabled={!canView} /></div></label>
      {filters}
      <label className="br-field br-search"><span>Search</span><div className="br-input-wrap"><Search size={14} /><input className="br-search-input" type="search" value={typed} onChange={(event) => setTyped(event.target.value)} disabled={!canView} placeholder={config.searchHint} /></div></label>
    </div></div>

    {error && <div className="br-error" role="alert"><AlertCircle size={17} /> {error}</div>}
    {wrongDates && <div className="br-warning" role="alert">From Date must be on or before To Date.</div>}
    {notice && <div className="br-done" role="status"><CheckCircle2 size={16} /> {notice}<button type="button" aria-label="Dismiss" onClick={() => setNotice("")}><X size={14} /></button></div>}

    <div className="br-actions br-actions-live">
      <button type="button" disabled={!canReconcile} onClick={() => { setNotice(""); setDialog("Reconcile"); }}><Check size={14} /> Reconcile</button>
      <button type="button" disabled={!canUnreconcile} onClick={() => { setNotice(""); setDialog("Unreconcile"); }}><RotateCcw size={14} /> Unreconcile</button>
      <span>{picked.length ? `${picked.length} selected · ${config.selectionText(picked)}${mixed ? " · Select only reconciled or only pending entries" : picked.length >= MAX_SELECTION ? ` · ${MAX_SELECTION} is the most at one time` : ""}` : "Tick entries to reconcile or unreconcile them"}</span>
    </div>

    <div className="br-table-card"><div className="bank-reconciliation-scroll"><table><thead><tr>
      <th><input type="checkbox" aria-label="Select all entries on this page" checked={allChosen} disabled={!selectable.length} onChange={(event) => toggle(selectable, event.target.checked)} /></th><th>#</th>
      {columns.map((column) => <th key={column.label} className={column.amount ? "br-amount" : undefined}>{column.label}</th>)}<th>Actions</th></tr></thead>
      <tbody aria-busy={loading}>
        {rows.map((row, index) => <React.Fragment key={row.id}><tr className={chosen.has(row.id) ? "br-chosen" : undefined}>
          <td><input type="checkbox" aria-label={`Select ${row.typeLabel || "collection"} ${row.voucherNo}${row.billNo ? ` bill ${row.billNo}` : ""}`} title={blocked(row) || undefined} disabled={Boolean(blocked(row))} checked={chosen.has(row.id)} onChange={(event) => toggle([row], event.target.checked)} /></td>
          <td>{(pagination.page - 1) * limit + index + 1}</td>
          {columns.map((column) => <td key={column.label} className={column.amount ? "br-amount" : undefined}>{column.cell ? column.cell(row) : column.amount ? showMoney(column.text(row)) : column.text(row) || "—"}</td>)}
          <td><div className="br-row-actions"><button type="button" aria-label={`View history for ${row.voucherNo}`} title="View details" aria-expanded={details?.id === row.id} onClick={() => openDetails(row)}><Eye size={14} /></button></div></td>
        </tr>{details?.id === row.id && <tr><td colSpan={width}><div className="br-history-list">
          {details.loading && <span>Loading…</span>}{details.error && <span role="alert">{details.error}</span>}
          {(details.lines || []).map((line, at) => <div className="br-history" key={`line-${at}`}><strong>{line.account}</strong><span>{Number(line.debit) ? `Dr ${showMoney(line.debit)}` : `Cr ${showMoney(line.credit)}`}</span></div>)}
          {(details.history || []).map((event, at) => <div className="br-history" key={at}><strong>{event.action === "RECONCILED" ? "Reconciled" : "Unreconciled"}{event.clearingDate ? ` on ${showDate(event.clearingDate)}` : ""}</strong><span>{showTime(event.at)} · {event.by}</span>{(event.reason || event.reference || event.remark) && <span>{event.reason || event.reference || event.remark}</span>}</div>)}
          {details.history && !details.history.length && <span>No reconciliation history.</span>}
        </div></td></tr>}</React.Fragment>)}
        {!rows.length && <tr><td colSpan={width}><div className="br-empty"><span><WalletCards size={25} /></span><strong>{!canView ? "Register unavailable" : loading ? "Loading entries…" : !ready ? hint : "No entries found"}</strong><p>{!canView || loading || !ready ? "" : "Change the dates, the status or the search."}</p></div></td></tr>}
      </tbody></table></div>
      <footer className="br-table-footer"><span>{pagination.total ? `Showing ${(pagination.page - 1) * limit + 1}–${Math.min(pagination.page * limit, pagination.total)} of ${pagination.total} entries` : "0 entries"}</span><div className="br-pages">
        <label className="br-page-size"><span className="br-visually-hidden">Rows per page</span><select value={limit} onChange={(event) => setLimit(Number(event.target.value))}>{[10, 20, 50, 100, 200].map((size) => <option key={size}>{size}</option>)}</select></label>
        <button type="button" aria-label="Previous page" disabled={pagination.page <= 1 || loading} onClick={() => setPage(pagination.page - 1)}><ChevronLeft size={14} /></button><span className="br-page-current">{pagination.page}</span><span>of {pagination.totalPages}</span>
        <button type="button" aria-label="Next page" disabled={pagination.page >= pagination.totalPages || loading} onClick={() => setPage(pagination.page + 1)}><ChevronRight size={14} /></button></div></footer>
    </div>
    {answer && <div className="br-total-strip br-total-live">{config.totals(answer).map(([label, value]) => <span key={label}>{label}: <strong>{value}</strong></span>)}</div>}

    {dialog && <ActionDialog kind={dialog} count={picked.length} rows={config.dialogRows(picked)} onClose={() => setDialog("")} onSubmit={act}
      fields={dialog === "Reconcile" ? (typeof config.reconcileFields === "function" ? config.reconcileFields(picked) : config.reconcileFields) : [{ name: "reason", label: "Reason", type: "textarea", required: true }]} />}
  </section>;
}
