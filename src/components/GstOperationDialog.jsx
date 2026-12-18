import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, Copy, Download, Info, RotateCcw, X } from "lucide-react";
import "./GstOperationDialog.css";

const FILTERS = ["All", "Successful", "Failed", "Duplicate", "Skipped", "Pending or Unconfirmed"];

export default function GstOperationDialog({ report, onClose, onRetryFailed }) {
  const [filter, setFilter] = useState(report?.issuesDefault ? "All" : "All");
  const dialogRef = useRef(null);
  const rows = report?.results || [];
  const summary = report?.summary || { total: rows.length, successful: 0, failed: 0, duplicate: 0, skipped: 0, pending: 0 };
  const issueCount = summary.failed + summary.duplicate + summary.pending;
  const hasIssues = issueCount > 0;
  const [activeFilter, setActiveFilter] = useState(hasIssues ? "All" : "All");

  useEffect(() => {
    if (hasIssues) setFilter("All");
  }, [hasIssues]);

  useEffect(() => {
    dialogRef.current?.querySelector("button")?.focus();
  }, []);

  const filtered = useMemo(() => rows.filter((row) => {
    if (activeFilter === "All") return true;
    if (activeFilter === "Successful") return row.outcome === "SUCCESS";
    if (activeFilter === "Failed") return row.outcome === "FAILED";
    if (activeFilter === "Duplicate") return row.outcome === "DUPLICATE";
    if (activeFilter === "Skipped") return row.outcome === "SKIPPED";
    return ["PENDING", "UNCONFIRMED"].includes(row.outcome);
  }), [rows, activeFilter]);

  const copyReport = async () => {
    await navigator.clipboard?.writeText(JSON.stringify(report, null, 2));
  };
  const copyErrors = async () => {
    const failures = rows.filter((row) => row.outcome === "FAILED");
    const text = failures.map((row) => [
      `Invoice: ${row.invoiceNumber || "-"}`,
      `Customer: ${row.customerName || "-"}`,
      `Document: ${row.documentType || "-"}`,
      ...(row.errors || []).map((error) => `${error.code}: ${error.message} Field: ${error.field}. Action: ${error.correctiveAction}`),
    ].join("\n")).join("\n\n");
    await navigator.clipboard?.writeText(text);
  };
  const downloadReport = () => {
    const blob = new Blob([`${JSON.stringify(report, null, 2)}\n`], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `GST_OPERATION_RESULT_${report?.operationId || "REPORT"}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };
  if (!report) return null;
  const Icon = hasIssues ? AlertTriangle : CheckCircle2;
  return createPortal(
    <div className="gst-operation-dialog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section
        ref={dialogRef}
        className="gst-operation-dialog"
        role={hasIssues ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby="gst-operation-title"
        aria-describedby="gst-operation-description"
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          if (event.key === "Tab") {
            const controls = Array.from(dialogRef.current?.querySelectorAll("button, select") || []).filter((node) => !node.disabled);
            if (!controls.length) return;
            if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
            else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
          }
        }}
      >
        <div className="gst-operation-heading">
          <div className={`gst-operation-icon ${hasIssues ? "is-warning" : "is-success"}`}><Icon size={20} /></div>
          <div>
            <h2 id="gst-operation-title">{report.title || report.operationType || "GST Operation Results"}</h2>
            <p id="gst-operation-description">{report.message || "Invoice-wise GST operation results."}</p>
          </div>
          <button type="button" className="gst-operation-close" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="gst-operation-summary">
          <span><b>{summary.total}</b>Total selected</span>
          <span className="is-success"><b>{summary.successful}</b>Successful</span>
          <span className="is-failed"><b>{summary.failed}</b>Failed</span>
          <span className="is-warning"><b>{summary.duplicate}</b>Duplicate</span>
          <span><b>{summary.skipped}</b>Skipped</span>
          <span><b>{summary.pending}</b>Pending / Unconfirmed</span>
        </div>
        <div className="gst-operation-toolbar">
          <label>View
            <select value={activeFilter} onChange={(event) => setActiveFilter(event.target.value)}>
              {FILTERS.map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <button type="button" onClick={copyReport}><Copy size={15} />Copy Report</button>
          <button type="button" onClick={downloadReport}><Download size={15} />Download Report</button>
        </div>
        <div className="gst-operation-table-wrap">
          <table className="gst-operation-table">
            <thead><tr><th>Invoice</th><th>Customer</th><th>Document</th><th>Status</th><th>Reason / Result</th><th>Corrective Action</th></tr></thead>
            <tbody>
              {filtered.map((row, index) => (
                <tr key={`${row.invoiceId || row.invoiceNumber}-${row.documentType}-${index}`}>
                  <td><strong>{row.invoiceNumber || "-"}</strong>{row.invoiceDate ? <small>{row.invoiceDate}</small> : null}</td>
                  <td>{row.customerName || "-"}</td>
                  <td>{row.documentType || "-"}</td>
                  <td><span className={`gst-result-status is-${String(row.outcome).toLowerCase()}`}>{row.outcome}</span>{row.errorCode ? <small>{row.errorCode}</small> : null}</td>
                  <td>
                    {row.message || "-"}
                    {row.errors?.length ? (
                      <details className="gst-operation-errors">
                        <summary>{row.errors.length} validation error{row.errors.length === 1 ? "" : "s"}</summary>
                        <ul>
                          {row.errors.map((error, errorIndex) => (
                            <li key={`${error.code}-${errorIndex}`}>
                              <strong>{error.field || error.code}</strong>: {error.message}
                              {error.correctiveAction ? <small>{error.correctiveAction}</small> : null}
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                  </td>
                  <td>{row.correctiveAction || "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="gst-operation-actions">
          {rows.some((row) => row.outcome === "FAILED" && row.errors?.length) &&
            <button type="button" onClick={copyErrors}><Copy size={15} />Copy Errors</button>}
          {summary.failed > 0 && rows.some((row) => row.retryEligible) && onRetryFailed &&
            <button type="button" className="gst-operation-retry" onClick={() => onRetryFailed(rows.filter((row) => row.retryEligible))}><RotateCcw size={16} />Retry Failed</button>}
          <button type="button" className="gst-operation-close-action" onClick={onClose}>Close</button>
        </div>
      </section>
    </div>,
    document.body,
  );
}
