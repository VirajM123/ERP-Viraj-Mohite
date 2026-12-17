import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronRight, CircleCheck, Download, Eye, FileJson, FileText, Filter, HelpCircle, List, RotateCcw, Search, Settings, Truck, Upload, X } from "lucide-react";
import { API_URL } from "./api/config";
import { secureFetch } from "./SecuritySetup";
import { businessDateIST } from "./utils/businessDate";
import "./EInvoiceReport.css";
import VisualActivity from "./components/VisualActivity";
import { buildEInvoiceJson, dateKey, displayDate, money, number } from "../shared/einvoiceJson.js";
import {
  restoreGstSaveFolder,
  safeGstFilename,
  selectGstSaveFolder,
  writeGstJsonFile,
} from "./utils/gstBrowserFile";
export { buildEInvoiceJson };

export default function EInvoiceReport({ onClose }) {
  const today = businessDateIST();
  const year = Number(today.slice(5, 7)) < 4 ? Number(today.slice(0, 4)) - 1 : Number(today.slice(0, 4));
  const [filters, setFilters] = useState({ from: `${year}-04-01`, to: today, level: "Load Wise", series: "", loadNo: "0", startNo: "0", endNo: "0", amount: "0" });
  const [records, setRecords] = useState([]);
  const [firm, setFirm] = useState(null);
  const [parties, setParties] = useState({});
  const [selected, setSelected] = useState([]);
  const [loading, setLoading] = useState(false);
  const [generated, setGenerated] = useState(false);
  const [showFilters, setShowFilters] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedFile, setSavedFile] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [showGuide, setShowGuide] = useState(false);
  const [documents, setDocuments] = useState({ einvoice: true, ewayBill: false });
  const [confirmJson, setConfirmJson] = useState(false);
  const [ewayReview, setEwayReview] = useState(null);
  const [ewayDecisions, setEwayDecisions] = useState({});
  const [confirmationAuthorization, setConfirmationAuthorization] = useState("");
  const [transport, setTransport] = useState({ transportMode: "", transporterName: "", transporterId: "", vehicleNumber: "", vehicleType: "", distance: "", transportDocumentNumber: "", transportDocumentDate: "", dispatchAddress: "", deliveryAddress: "", dispatchState: "", deliveryState: "" });
  const [options, setOptions] = useState({ loadSeries: [], loadNumbers: [], billSeries: [] });
  const [registrationStatus, setRegistrationStatus] = useState({ status: "NOT_CONFIGURED", automaticSubmissionEnabled: false });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRows, setHistoryRows] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [saveDirectory, setSaveDirectory] = useState(null);
  const [saveDirectoryName, setSaveDirectoryName] = useState("");
  const requestId = useRef(0);
  const optionsRequestId = useRef(0);
  const selectSaveFolder = async () => {
    try {
      const handle = await selectGstSaveFolder({
        distributorId: localStorage.getItem("distributorId") || "",
        firmId: localStorage.getItem("firmId") || "",
        userId: localStorage.getItem("userId") || localStorage.getItem("userCode") || "",
      });
      setSaveDirectory(handle);
      setSaveDirectoryName(handle.name || "Selected folder");
      setMessage("GST save folder selected and remembered for this ERP user and firm.");
      setError("");
    } catch (cause) {
      setError(cause.message || "A save folder could not be selected.");
    }
  };
  const fetchOptions = useCallback(async (loadSeries = "") => {
    const current = ++optionsRequestId.current;
    const params = new URLSearchParams({ distributorId: localStorage.getItem("distributorId") || "", firmId: localStorage.getItem("firmId") || "" });
    if (loadSeries) params.set("loadSeries", loadSeries);
    try {
      const response = await secureFetch(`${API_URL}/sales/einvoice-filter-options?${params}`);
      const data = await response.json();
      if (current !== optionsRequestId.current) return;
      if (!response.ok || !data.success) throw new Error(data.message || "Could not load filter options.");
      setOptions((previous) => ({ loadSeries: loadSeries ? previous.loadSeries : data.loadSeries || [], loadNumbers: data.loadNumbers || [], billSeries: data.billSeries || [] }));
    } catch (cause) { if (current === optionsRequestId.current) setError(cause.message || "Could not load filter options."); }
  }, []);
  useEffect(() => { fetchOptions(); return () => { optionsRequestId.current += 1; requestId.current += 1; }; }, [fetchOptions]);
  useEffect(() => {
    let active = true;
    secureFetch(`${API_URL}/sales/einvoice-registration-status`)
      .then(async (response) => ({ response, data: await response.json() }))
      .then(({ response, data }) => {
        if (active && response.ok) setRegistrationStatus(data);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    restoreGstSaveFolder({
      distributorId: localStorage.getItem("distributorId") || "",
      firmId: localStorage.getItem("firmId") || "",
      userId: localStorage.getItem("userId") || localStorage.getItem("userCode") || "",
    }).then((handle) => {
      if (active && handle) {
        setSaveDirectory(handle);
        setSaveDirectoryName(handle.name || "Remembered folder");
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  const set = (key, value) => {
    requestId.current += 1;
    setLoading(false);
    setRecords([]); setSelected([]); setGenerated(false); setSavedFile(""); setPage(1); setTotal(0);
    setFilters((previous) => key === "level" ? { ...previous, level: value, series: "", loadNo: "0", startNo: "0", endNo: "0" } : key === "series" && previous.level === "Load Wise" ? { ...previous, series: value, loadNo: "0" } : { ...previous, [key]: value });
    if (key === "level") { optionsRequestId.current += 1; setOptions((previous) => ({ ...previous, loadNumbers: [] })); }
    if (key === "series" && filters.level === "Load Wise") { optionsRequestId.current += 1; setOptions((previous) => ({ ...previous, loadNumbers: [] })); if (value) fetchOptions(value); }
  };
  const generate = async (requestedPage = 1) => {
    if (filters.level === "Date Wise" && (!filters.from || !filters.to || filters.from > filters.to)) { setError("Select a valid From Date and To Date."); return; }
    if (filters.level === "Load Wise" && (!filters.series || !number(filters.loadNo))) { setError("Select a Load Series and Load Number."); return; }
    if (filters.level === "Bill Wise" && (!filters.series || (!number(filters.startNo) && !number(filters.endNo)))) { setError("Select a Bill Series and bill number."); return; }
    const current = ++requestId.current;
    setLoading(true); setError(""); setMessage(""); setGenerated(false); setSavedFile("");
    try {
      const params = new URLSearchParams({ distributorId: localStorage.getItem("distributorId") || "", firmId: localStorage.getItem("firmId") || "", minimumAmount: filters.amount || "0", level: filters.level, page: String(requestedPage), pageSize: "50" });
      if (filters.level === "Date Wise") {
        params.set("fromDate", filters.from);
        params.set("toDate", filters.to);
      }
      if (filters.series) params.set("series", filters.series);
      if (filters.level === "Load Wise" && number(filters.loadNo)) params.set("loadNo", filters.loadNo);
      if (filters.level === "Bill Wise") {
        if (number(filters.startNo)) params.set("startNo", filters.startNo);
        if (number(filters.endNo)) params.set("endNo", filters.endNo);
      }
      const response = await secureFetch(`${API_URL}/sales/einvoice-candidates?${params}`);
      const data = await response.json();
      if (current !== requestId.current) return;
      if (!response.ok || !data.success) throw new Error(data.message || "Could not load sales bills.");
      const rows = (data.sales || []).filter((bill) => {
        const date = dateKey(bill.BillDate);
        if (filters.level === "Date Wise" && (date < filters.from || date > filters.to)) return false;
        if (number(bill.NetAmount) < number(filters.amount)) return false;
        if (filters.level === "Load Wise" && (filters.series && bill.LoadSeries !== filters.series || number(filters.loadNo) && number(bill.LoadNo) !== number(filters.loadNo))) return false;
        if (filters.level === "Bill Wise" && (filters.series && bill.BillSeries !== filters.series || number(filters.startNo) && number(bill.BillNo) < number(filters.startNo) || number(filters.endNo) && number(bill.BillNo) > number(filters.endNo))) return false;
        return true;
      });
      const eligibleRows = rows.filter((bill) => !String(bill.IRNNo || "").trim());
      setRecords(rows); setFirm(data.firm); setParties(data.parties || {}); setSelected(eligibleRows.map((bill) => bill._id)); setPage(data.page || requestedPage); setTotal(data.total ?? rows.length); setGenerated(true); setShowFilters(false);
      setMessage(data.firm
        ? `${data.total ?? rows.length} invoice${(data.total ?? rows.length) === 1 ? "" : "s"} found.`
        : `${data.total ?? rows.length} invoice${(data.total ?? rows.length) === 1 ? "" : "s"} found. Firm master details are required before creating JSON.`);
    } catch (cause) { if (current === requestId.current) setError(cause.message || "Could not generate report."); }
    finally { if (current === requestId.current) setLoading(false); }
  };
  const openDocumentReview = async () => {
    if (saving) return;
    const chosen = records.filter((bill) => selected.includes(bill._id));
    if (!chosen.length) { setError("Select at least one invoice."); return; }
    if (!documents.einvoice && !documents.ewayBill) { setError("Select at least one document type."); return; }
    setSaving(true);
    try {
      const response = await secureFetch(`${API_URL}/sales/einvoice-evaluate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: chosen.map((bill) => bill._id),
          documentSelection: documents,
          transport,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Could not evaluate selected documents.");
      setEwayDecisions(Object.fromEntries((result.invoices || []).map((invoice) => [
        invoice.id,
        invoice.cancelled || invoice.ewayDuplicateBlocked ? "Review"
          : documents.ewayBill ? "Both" : "E-Invoice Only",
      ])));
      const needsReview = documents.ewayBill || result.summary?.aboveOneLakh > 0 ||
        result.summary?.statutoryReview > 0 || result.summary?.existingIrn > 0 ||
        result.summary?.pendingEwayBill > 0;
      if (needsReview) setEwayReview(result);
      else setConfirmJson(true);
    } catch (cause) { setError(cause.message || "Could not evaluate selected documents."); }
    finally { setSaving(false); }
  };
  const confirmDocumentReview = async () => {
    if (saving) return;
    const chosen = records.filter((bill) => selected.includes(bill._id) && !String(bill.IRNNo || bill.irnNo || bill.IrnNo || "").trim());
    setSaving(true);
    try {
      const response = await secureFetch(`${API_URL}/sales/einvoice-confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: chosen.map((bill) => bill._id),
          documentSelection: documents,
          decisions: ewayDecisions,
          transport,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "The confirmation could not be validated.");
      setConfirmationAuthorization(result.confirmationAuthorization);
      setEwayReview(null);
      if (documents.ewayBill && !documents.einvoice) await downloadEWayBill(result.confirmationAuthorization);
      else await createJson(result.confirmationAuthorization);
    } catch (cause) { setError(cause.message || "The confirmation could not be completed."); }
    finally { setSaving(false); }
  };
  const saveJson = async (authorization = "") => {
    const chosen = records.filter((bill) => selected.includes(bill._id) && !String(bill.IRNNo || bill.irnNo || bill.IrnNo || "").trim());
    const response = await secureFetch(`${API_URL}/sales/einvoice-json`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ids: chosen.map((bill) => bill._id),
        confirmationAuthorization: authorization,
        transport,
      }),
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.message || "JSON could not be saved.");
    setSavedFile(result.fileName);
    setMessage(`JSON file generated for ${result.count} invoice${result.count === 1 ? "" : "s"}. Saved in ${result.folder}/${result.fileName}.`);
    setError("");
  };
  const createJson = async (authorization = "") => {
    setSaving(true);
    try {
      const chosen = records.filter((bill) => selected.includes(bill._id) && !String(bill.IRNNo || bill.irnNo || bill.IrnNo || "").trim());
      if (!chosen.length) throw new Error("Select at least one invoice.");
      await saveJson(authorization);
    } catch (cause) { setError(cause.message || "JSON could not be generated."); }
    finally { setSaving(false); }
  };
  const openHistory = async () => {
    setHistoryOpen(true);
    try {
      const response = await secureFetch(`${API_URL}/sales/einvoice-history?limit=100`);
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.message || "GST history could not be loaded.");
      setHistoryRows(data.operations || []);
    } catch (cause) { setError(cause.message || "GST history could not be loaded."); }
  };
  const importPortalResponse = async (file) => {
    if (!file || !eligibleSelected.length) { setError("Select an invoice and choose a portal response JSON file."); return; }
    setSaving(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const invoiceId = eligibleSelected[0];
      const response = await secureFetch(`${API_URL}/sales/gst-response-import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoiceId,
          sellerGstin: firm?.gstNo || "",
          documentType: documents.ewayBill ? "E-Way Bill" : "E-Invoice",
          verified: false,
          response: parsed,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Portal response could not be imported.");
      setMessage(result.verified
        ? "Official GST response imported and synchronized."
        : "Portal response imported but authenticity is pending verification. Official status was not synchronized.");
      setError("");
    } catch (cause) { setError(cause.message || "Portal response could not be imported."); }
    finally { setSaving(false); }
  };
  const downloadEWayBill = async (authorization = "") => {
    if (!eligibleSelected.length) { setError("Select at least one eligible invoice."); return; }
    setSaving(true);
    try {
      const chosen = records.filter((bill) => eligibleSelected.includes(bill._id));
      const response = await secureFetch(`${API_URL}/sales/ewaybill-export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: chosen.map((bill) => bill._id),
          confirmationAuthorization: authorization,
          transport,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "E-Way Bill export could not be generated.");
      const fileName = `EWB_${safeGstFilename(firm?.firmCode || firm?.firmName || "FIRM")}_${businessDateIST()}.json`;
      if (saveDirectory) {
        const written = await writeGstJsonFile({
          directoryHandle: saveDirectory,
          firmCode: firm?.firmCode || firm?.firmName || "FIRM",
          date: businessDateIST(),
          documentFolder: "EWayBill",
          fileName,
          payload: result.payload,
        });
        if (written) {
          setMessage(`E-Way Bill JSON written to the authorized folder ${saveDirectoryName}/${String(firm?.firmCode || firm?.firmName || "FIRM")}/${businessDateIST()}/EWayBill/${fileName}.`);
          setError("");
          return;
        }
      }
      const blob = new Blob([`${JSON.stringify(result.payload, null, 2)}\n`], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMessage(`E-Way Bill bulk JSON download initiated for ${result.count} invoice${result.count === 1 ? "" : "s"}.`);
      setError("");
    } catch (cause) { setError(cause.message || "E-Way Bill export could not start."); }
    finally { setSaving(false); }
  };
  const downloadJson = async () => {
    if (!eligibleSelected.length) { setError("Select at least one eligible invoice."); return; }
    setSaving(true);
    try {
      const chosen = records.filter((bill) => eligibleSelected.includes(bill._id));
      const response = await secureFetch(`${API_URL}/sales/einvoice-export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: chosen.map((bill) => bill._id),
          confirmationAuthorization,
          transport,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "The browser export could not be generated.");
      const date = businessDateIST();
      const fileName = `GST_BATCH_${safeGstFilename(firm?.firmCode || firm?.firmName || "FIRM")}_${date}.json`;
      if (saveDirectory) {
        const written = await writeGstJsonFile({
          directoryHandle: saveDirectory,
          firmCode: firm?.firmCode || firm?.firmName || "FIRM",
          date,
          documentFolder: "EInvoice",
          fileName,
          payload: result.payload,
        });
        if (written) {
          setMessage(`E-Invoice JSON written to the authorized folder ${saveDirectoryName}/${String(firm?.firmCode || firm?.firmName || "FIRM")}/${date}/EInvoice/${fileName}.`);
          setError("");
          return;
        }
      }
      const blob = new Blob([`${JSON.stringify(result.payload, null, 2)}\n`], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMessage(`Browser download initiated for ${result.count} invoice${result.count === 1 ? "" : "s"}.`);
      setError("");
    } catch (cause) { setError(cause.message || "The browser download could not start."); }
    finally { setSaving(false); }
  };
  const uploadJson = async () => {
    if (!savedFile) { setError("Create JSON before uploading it to the E-Invoice portal."); return; }
    setSaving(true);
    try {
      const response = await secureFetch(`${API_URL}/sales/einvoice-upload`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fileName: savedFile }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "E-Invoice portal upload failed.");
      setMessage(`Uploaded ${savedFile} to the E-Invoice portal.`); setError("");
    } catch (cause) { setError(cause.message || "E-Invoice portal upload failed."); }
    finally { setSaving(false); }
  };
  const reset = () => {
    requestId.current += 1;
    setFilters({ from: `${year}-04-01`, to: today, level: "Load Wise", series: "", loadNo: "0", startNo: "0", endNo: "0", amount: "0" });
    setRecords([]); setSelected([]); setPage(1); setTotal(0); setGenerated(false); setShowFilters(true); setSavedFile(""); setError(""); setMessage("");
  };
  const hasExistingEway = (bill) => Boolean(String(bill.EwayBillNo || bill.ewayBillNo || "").trim());
  const eligibleRecords = records.filter((bill) => {
    const cancelled = bill.IsBillCancelled === true || bill.IsCancelled === true || /cancel/i.test(String(bill.BillStatus || ""));
    if (cancelled) return false;
    if (documents.einvoice && !documents.ewayBill) return !String(bill.IRNNo || bill.irnNo || bill.IrnNo || "").trim();
    if (documents.ewayBill) return !hasExistingEway(bill);
    return false;
  });
  const eligibleSelected = selected.filter((id) => eligibleRecords.some((bill) => String(bill._id) === String(id)));
  return <div className="einvoice-page">
    <VisualActivity active={loading} variant="invoices" title="Loading invoices..." message="Fetching matching invoices." />
    <div className="einvoice-page-heading"><span className="einvoice-heading-icon"><FileText size={24} /></span><div className="einvoice-heading-copy"><h1>GST Compliance Centre</h1><p>E-Invoice &amp; E-Way Bill Management</p></div><div className="einvoice-firm-identity"><strong>{firm?.firmName || "Firm details unavailable"}</strong><span>GSTIN: {firm?.gstNo || "Unavailable"}</span></div><span className="einvoice-registration-state">Automatic: {String(registrationStatus.status || "NOT_CONFIGURED").replace(/_/g, " ")}</span><button type="button" className="einvoice-guide-button" onClick={openHistory}><List size={15} />History</button><button type="button" className="einvoice-guide-button" onClick={() => generate(page)} disabled={loading || saving} title="Refresh invoice list"><RotateCcw size={15} />Refresh</button><button type="button" className="einvoice-guide-button" onClick={() => setShowGuide((open) => !open)} aria-expanded={showGuide} aria-controls="einvoice-guide"><HelpCircle size={16} />Guide</button>{onClose && <button type="button" className="einvoice-close" onClick={onClose} aria-label="Close E-Invoice Report"><X size={18} /></button>}</div>
    {showGuide && <aside id="einvoice-guide" className="einvoice-guide-panel" aria-label="GST portal guide">
      <div className="einvoice-guide-title"><h2>Generate / Upload to GST Portal</h2><button type="button" onClick={() => setShowGuide(false)} aria-label="Close guide"><X size={15} /></button></div>
      <div className="einvoice-side-section"><h3>1. Select Documents</h3><p>E-Invoice (Generate IRN)</p><p>E-Way Bill (Generate EWB)</p></div>
      <div className="einvoice-side-section"><h3>2. Generation Method</h3><p><CircleCheck size={15} /> Manual: Create JSON for selected invoices</p><p className="einvoice-unavailable"><AlertTriangle size={15} /> Automated portal upload is not configured</p></div>
      <div className="einvoice-side-section"><h3>3. Current Actions</h3><p>Use the action bar below to create JSON. Portal generation and result download become available after API integration.</p></div>
    </aside>}
    <div className="einvoice-dashboard">
      <div className="einvoice-main-column">
        <div className="einvoice-summary" aria-label="Invoice summary">
          <div className="einvoice-summary-card"><FileText /><span>Loaded Pending Invoices<strong>{generated ? records.length : "—"}</strong></span></div>
          <div className="einvoice-summary-card is-green"><CircleCheck /><span>IRN Generated<strong>—</strong></span></div>
          <div className="einvoice-summary-card is-blue"><Truck /><span>E-Way Bills Generated<strong>—</strong></span></div>
          <div className="einvoice-summary-card is-red"><AlertTriangle /><span>Failed Submissions<strong>—</strong></span></div>
        </div>
    <div className="einvoice-workspace">
      {showFilters && <section className="einvoice-panel">
        <div className="einvoice-section-heading"><span className="einvoice-small-icon"><Filter size={21} /></span><h2>Generation Scope</h2><span className="einvoice-scope-note">Choose how to find sales invoices</span></div>
        <div className="einvoice-fields">
          <label>Report Type<select value={filters.level} onChange={(e) => set("level", e.target.value)}><option value="Load Wise">Load Wise</option><option value="Bill Wise">Bill Wise</option><option value="Date Wise">Date Wise</option></select></label>
          {filters.level === "Load Wise" && <><label>Load Series<select value={filters.series} onChange={(e) => set("series", e.target.value)}><option value="">Select series</option>{options.loadSeries.map((series) => <option key={series} value={series}>{series}</option>)}</select></label><label>Load Number<select value={filters.loadNo} onChange={(e) => set("loadNo", e.target.value)} disabled={!filters.series}><option value="0">Select load</option>{options.loadNumbers.map((loadNo) => <option key={loadNo} value={loadNo}>{loadNo}</option>)}</select></label></>}
          {filters.level === "Bill Wise" && <><label>Bill Series<select value={filters.series} onChange={(e) => set("series", e.target.value)}><option value="">Select series</option>{options.billSeries.map((series) => <option key={series} value={series}>{series}</option>)}</select></label><label>From Bill No.<input type="number" min="0" value={filters.startNo} onChange={(e) => set("startNo", e.target.value)} /></label><label>To Bill No.<input type="number" min="0" value={filters.endNo} onChange={(e) => set("endNo", e.target.value)} /></label></>}
          {filters.level === "Date Wise" && <><label>From Date <b>*</b><input type="date" value={filters.from} onChange={(e) => set("from", e.target.value)} /></label><label>To Date <b>*</b><input type="date" value={filters.to} onChange={(e) => set("to", e.target.value)} /></label><label>Bill Series (optional)<select value={filters.series} onChange={(e) => set("series", e.target.value)}><option value="">All series</option>{options.billSeries.map((series) => <option key={series} value={series}>{series}</option>)}</select></label></>}
          <div className="einvoice-actions"><button type="button" className="einvoice-primary" onClick={() => generate(1)} disabled={loading || saving}><Search size={19} />{loading ? "Loading..." : "Load Invoices"}</button><button type="button" onClick={reset} disabled={loading || saving}><RotateCcw size={18} />Reset</button></div>
        </div>
        <details className="einvoice-extra-filters"><summary>Additional filters</summary><div className="einvoice-extra-fields">
          {filters.level !== "Date Wise" && <><label>From Date <b>*</b><input type="date" value={filters.from} onChange={(e) => set("from", e.target.value)} /></label><label>To Date <b>*</b><input type="date" value={filters.to} onChange={(e) => set("to", e.target.value)} /></label></>}
          <label>Amount Above<input type="number" min="0" value={filters.amount} onChange={(e) => set("amount", e.target.value)} /></label>
        </div></details>
      </section>}
      <section className="einvoice-document-choice" aria-label="Document selection"><strong>Documents</strong><label><input type="checkbox" checked={documents.einvoice} onChange={(e) => { const next = { ...documents, einvoice: e.target.checked }; setDocuments(next); setSavedFile(""); setSelected((current) => current.filter((id) => eligibleRecords.some((bill) => String(bill._id) === String(id)))); }} /> E-Invoice</label><label><input type="checkbox" checked={documents.ewayBill} onChange={(e) => { const next = { ...documents, ewayBill: e.target.checked }; setDocuments(next); setSavedFile(""); setSelected((current) => current.filter((id) => records.some((bill) => String(bill._id) === String(id) && !String(bill.EwayBillNo || "").trim()))); }} /> E-Way Bill</label><span>{documents.ewayBill ? "E-Way Bill generation requires the future portal integration. Manual JSON currently contains E-Invoice data only." : "Manual JSON uses the E-Invoice format."}</span></section>
      <section className="einvoice-result">
        <div className="einvoice-result-heading"><div><span className="einvoice-small-icon"><List size={20} /></span><h2>Invoice List (Pending for E-Invoice)</h2></div><div className="einvoice-result-heading-actions"><span className="einvoice-count">{loading ? "Loading..." : `Showing ${records.length ? (page - 1) * 50 + 1 : 0} to ${(page - 1) * 50 + records.length} of ${total} invoices`}</span>{generated && !showFilters && <button type="button" onClick={() => setShowFilters(true)}>Change Filters</button>}</div></div>
        {error && <p className="einvoice-error" role="alert"><AlertTriangle className="erp-feedback-icon erp-feedback-icon--error" size={18} aria-hidden="true" />{error}</p>}
        <div className="einvoice-table-wrap"><table><thead><tr><th><input type="checkbox" aria-label="Select all eligible invoices" checked={!!eligibleRecords.length && eligibleSelected.length === eligibleRecords.length} onChange={(e) => { setSelected(e.target.checked ? eligibleRecords.map((bill) => bill._id) : []); setSavedFile(""); }} disabled={!eligibleRecords.length} /></th><th>Sr.</th><th>Invoice No.</th><th>Date</th><th>Customer Name</th><th>GSTIN</th><th className="einvoice-numeric">Taxable (₹)</th><th className="einvoice-numeric">GST (₹)</th><th className="einvoice-numeric">Invoice Value (₹)</th><th>E-Invoice</th><th>E-Way Bill</th><th>IRN Number</th><th>Ack No.</th><th>Status</th><th>Action</th></tr></thead>        <tbody>{generated && records.map((bill, index) => <tr key={bill._id} className={selected.includes(bill._id) ? "is-selected" : ""}><td><input type="checkbox" aria-label={`Select invoice ${bill.BillSeries}${bill.BillNo}`} checked={selected.includes(bill._id)} disabled={!eligibleRecords.some((row) => String(row._id) === String(bill._id))} onChange={(e) => { setSelected((current) => e.target.checked ? [...current, bill._id] : current.filter((id) => id !== bill._id)); setSavedFile(""); }} /></td><td>{index + 1}</td><td>{bill.BillSeries}{bill.BillNo}</td><td>{displayDate(bill.BillDate)}</td><td>{bill.PartyName}</td><td>{parties[bill.PartyCode]?.gstNo || "-"}</td><td className="einvoice-numeric">{money(bill.TaxableValue).toFixed(2)}</td><td className="einvoice-numeric">{money(number(bill.CGSTAmount) + number(bill.SGSTAmount) + number(bill.IGSTAmount)).toFixed(2)}</td><td className="einvoice-numeric">{money(bill.NetAmount).toFixed(2)}</td><td><span className={`einvoice-status ${bill.IRNNo ? "is-generated" : ""}`}>{bill.IRNNo ? "Generated" : "Pending"}</span></td><td><span className={`einvoice-status ${bill.EwayBillNo ? "is-generated" : ""}`}>{bill.EwayBillNo ? "Generated" : "Pending"}</span></td><td>{bill.IRNNo || "-"}</td><td>{bill.AckNo || "-"}</td><td><span className="einvoice-status">{String(bill.IRNNo || "").trim() ? "Generated" : "Pending"}</span></td><td><span className="einvoice-row-icon" title={`Invoice ${bill.BillSeries}${bill.BillNo}`}><Eye size={17} /></span></td></tr>)}</tbody></table>{(!generated || !records.length) && <p>{loading ? "Loading matching invoices..." : generated ? <><Search className="erp-feedback-icon" size={18} aria-hidden="true" />No invoices found for these criteria.</> : "Load invoices to view matching invoices."}</p>}</div>
      </section>
      {generated && total > 50 && <div className="einvoice-pagination"><span>Page {page} of {Math.ceil(total / 50)} · Selections apply to this page</span><button type="button" onClick={() => generate(page - 1)} disabled={page <= 1 || loading}>Previous</button><button type="button" onClick={() => generate(page + 1)} disabled={page >= Math.ceil(total / 50) || loading}>Next</button></div>}
    </div>
    </div>
    </div>
    <div className="einvoice-bottom-bar"><label className="einvoice-select-all"><input type="checkbox" checked={!!eligibleRecords.length && eligibleSelected.length === eligibleRecords.length} onChange={(e) => { setSelected(e.target.checked ? eligibleRecords.map((bill) => bill._id) : []); setSavedFile(""); }} disabled={!eligibleRecords.length} />Select All Eligible ({eligibleRecords.length})</label><span className="einvoice-selected-total">{eligibleSelected.length} selected · ₹{money(records.filter((bill) => eligibleSelected.includes(bill._id)).reduce((sum, bill) => sum + number(bill.NetAmount), 0)).toFixed(2)}</span><span className="einvoice-divider" /><button type="button" onClick={openDocumentReview} disabled={!generated || !eligibleSelected.length || !documents.einvoice || saving} title="Review and generate E-Invoice JSON"><Settings size={20} />Generate E-Invoice</button><button type="button" onClick={() => { if (!documents.ewayBill) { setError("Select the E-Way Bill document checkbox first."); return; } openDocumentReview(); }} disabled={!generated || !eligibleSelected.length || saving} title="Generate official manual E-Way Bill bulk JSON"><FileText size={20} />Generate E-Way Bill</button><span className="einvoice-spacer" /><span className="einvoice-divider" /><button type="button" className="einvoice-json-action" onClick={openDocumentReview} disabled={!generated || !eligibleSelected.length || (!documents.einvoice && !documents.ewayBill) || saving} title={!documents.einvoice && !documents.ewayBill ? "Select at least one document type" : "Review and create GST documents"}><FileJson size={19} />{saving ? <><span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> Saving...</> : "Create JSON"}</button><button type="button" className="einvoice-upload-action" onClick={uploadJson} disabled={!savedFile || saving} title={!savedFile ? "Create JSON first" : "Upload the saved JSON to the E-Invoice portal"}><Upload size={19} />Upload JSON</button>    <button type="button" onClick={selectSaveFolder} title={saveDirectoryName ? `Selected folder: ${saveDirectoryName}` : "Select an authorized browser save folder"}><Download size={19} />{saveDirectory ? "Save Folder Selected" : "Select Save Folder"}</button><button type="button" onClick={downloadJson} disabled={!generated || !eligibleSelected.length || saving} title="Download authoritative JSON in the browser"><Download size={19} />Download JSON</button><label className="einvoice-import-action" title="Import genuine portal response JSON"><input type="file" accept="application/json,.json" disabled={!generated || !eligibleSelected.length || saving} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) importPortalResponse(file); }} /><Upload size={19} />Import Response</label></div>
    {confirmJson && <div className="einvoice-dialog-backdrop" role="presentation"><div className="einvoice-dialog" role="dialog" aria-modal="true" aria-labelledby="einvoice-confirm-title"><h2 id="einvoice-confirm-title">Create E-Invoice JSON?</h2><p>Create the existing manual E-Invoice JSON for {eligibleSelected.length} selected invoice{eligibleSelected.length === 1 ? "" : "s"}. The file will be saved on the server.</p>{documents.ewayBill && <p className="einvoice-dialog-note">E-Way Bill JSON is not included in this action.</p>}<div><button type="button" onClick={() => setConfirmJson(false)}>Cancel</button><button type="button" className="einvoice-primary" onClick={() => { setConfirmJson(false); createJson(); }}>Create JSON</button></div></div></div>}
    {ewayReview && <div className="einvoice-dialog-backdrop" role="presentation"><div className="einvoice-dialog einvoice-waybill-dialog" role="dialog" aria-modal="true" aria-labelledby="eway-confirm-title">
      <div className="einvoice-waybill-heading"><h2 id="eway-confirm-title">E-Way Bill Confirmation</h2><p>Review E-Way Bill requirements before generating GST documents.</p></div>
      <div className="einvoice-waybill-summary">
        <span><b>{ewayReview.summary?.selectedInvoices || 0}</b>Total selected invoices</span>
        <span><b>₹{money(ewayReview.summary?.selectedInvoiceValue).toFixed(2)}</b>Total selected invoice value</span>
        <span><b>{ewayReview.summary?.aboveOneLakh || 0}</b>Invoices above ₹1 lakh</span>
        <span><b>{ewayReview.summary?.statutoryReview || 0}</b>Statutory review required</span>
        <span><b>{ewayReview.summary?.existingIrn || 0}</b>Existing IRNs</span>
        <span><b>{ewayReview.summary?.pendingEwayBill || 0}</b>Pending E-Way Bills</span>
      </div>
      <div className="einvoice-waybill-table-wrap"><table className="einvoice-waybill-table"><thead><tr><th>Bill Number</th><th>Date</th><th>Customer</th><th className="einvoice-numeric">Amount</th><th>E-Invoice</th><th>E-Way Bill</th><th>Requirement</th><th>Selected Action</th></tr></thead><tbody>
        {(ewayReview.invoices || []).map((invoice) => <tr key={invoice.id}><td>{invoice.billNumber}</td><td>{displayDate(invoice.billDate)}</td><td>{invoice.customerName}</td><td className="einvoice-numeric">₹{money(invoice.invoiceAmount).toFixed(2)}</td><td>{invoice.einvoiceStatus}</td><td>{invoice.ewayBillStatus}</td><td>{invoice.cancelled ? "Cancelled" : invoice.ewayDuplicateBlocked ? "E-Way Bill Already Generated" : [invoice.businessConfirmationRequired ? "Above ₹1 Lakh — Confirmation Required" : "", invoice.statutoryStatus === "Review Required" ? "E-Way Bill Review Required" : invoice.statutoryStatus === "Required" ? "E-Way Bill Required" : invoice.statutoryStatus === "Not Required" ? "E-Way Bill Not Required" : ""].filter(Boolean).join(" · ")}</td><td><select value={ewayDecisions[invoice.id] || "Review"} onChange={(e) => setEwayDecisions((current) => ({ ...current, [invoice.id]: e.target.value }))}><option value="Review">Review</option><option value="E-Invoice Only">E-Invoice Only</option>{!invoice.ewayDuplicateBlocked && <option value="Both">Generate Both</option>}</select></td></tr>)}
      </tbody></table></div>
      {documents.ewayBill && <div className="einvoice-transport-fields">
        <strong>Temporary transport details</strong>
        <label>Transport Mode<select value={transport.transportMode} onChange={(e) => setTransport((current) => ({ ...current, transportMode: e.target.value }))}><option value="">Select mode</option><option value="Road">Road</option><option value="Rail">Rail</option><option value="Air">Air</option><option value="Ship">Ship</option></select></label>
        <label>Transporter Name<input value={transport.transporterName} onChange={(e) => setTransport((current) => ({ ...current, transporterName: e.target.value }))} /></label>
        <label>Transporter ID / GSTIN<input value={transport.transporterId} onChange={(e) => setTransport((current) => ({ ...current, transporterId: e.target.value }))} /></label>
        <label>Vehicle Number<input value={transport.vehicleNumber} onChange={(e) => setTransport((current) => ({ ...current, vehicleNumber: e.target.value.toUpperCase() }))} placeholder="Not required for every mode" /></label>
        <label>Vehicle Type<select value={transport.vehicleType} onChange={(e) => setTransport((current) => ({ ...current, vehicleType: e.target.value }))}><option value="">Select type</option><option value="Regular">Regular</option><option value="ODC">ODC</option></select></label>
        <label>Distance (km)<input type="number" min="0" value={transport.distance} onChange={(e) => setTransport((current) => ({ ...current, distance: e.target.value }))} /></label>
        <label>Transport Document No.<input value={transport.transportDocumentNumber} onChange={(e) => setTransport((current) => ({ ...current, transportDocumentNumber: e.target.value }))} /></label>
        <label>Transport Document Date<input type="date" value={transport.transportDocumentDate} onChange={(e) => setTransport((current) => ({ ...current, transportDocumentDate: e.target.value }))} /></label>
        <label>Dispatch State<input value={transport.dispatchState} onChange={(e) => setTransport((current) => ({ ...current, dispatchState: e.target.value }))} /></label>
        <label>Delivery State<input value={transport.deliveryState} onChange={(e) => setTransport((current) => ({ ...current, deliveryState: e.target.value }))} /></label>
        <label className="einvoice-transport-wide">Dispatch Address<textarea value={transport.dispatchAddress} onChange={(e) => setTransport((current) => ({ ...current, dispatchAddress: e.target.value }))} /></label>
        <label className="einvoice-transport-wide">Delivery Address<textarea value={transport.deliveryAddress} onChange={(e) => setTransport((current) => ({ ...current, deliveryAddress: e.target.value }))} /></label>
      </div>}
      {ewayReview.unsupportedEwayBill && <p className="einvoice-dialog-note">{ewayReview.unsupportedEwayBill}</p>}
      <div className="einvoice-waybill-actions"><button type="button" onClick={() => setEwayReview(null)}>Cancel</button><button type="button" className="einvoice-primary" disabled={saving} onClick={confirmDocumentReview}>Generate E-Invoice Only</button><button type="button" disabled title="E-Way Bill portal JSON generation is not implemented in this phase">Generate E-Invoice + E-Way Bill</button></div>
    </div></div>}
    {message && <p className="einvoice-message" role="status"><Check size={18} /><span>{message}</span></p>}
    {savedFile && <p className="einvoice-saved-file" title={savedFile}>Saved on the server in TsEinvoiceJSon</p>}
    {historyOpen && <div className="einvoice-dialog-backdrop" role="presentation"><div className="einvoice-dialog einvoice-waybill-dialog" role="dialog" aria-modal="true" aria-labelledby="einvoice-history-title"><div className="einvoice-waybill-heading"><h2 id="einvoice-history-title">GST Operation History</h2><p>Persisted manual and GST-specific operations for this firm.</p></div><div className="einvoice-waybill-table-wrap"><table className="einvoice-waybill-table"><thead><tr><th>Time</th><th>Invoice</th><th>Document</th><th>Operation</th><th>Status</th><th>Mode</th><th>Retry</th></tr></thead><tbody>{historyRows.map((row) => <tr key={row.operationId}><td>{row.createdAt ? new Date(row.createdAt).toLocaleString() : "-"}</td><td>{row.invoiceIdentity}</td><td>{row.documentType}</td><td>{row.operationType}</td><td>{row.status}</td><td>{row.manualOrAutomatic}</td><td>{row.retryCount || 0}</td></tr>)}</tbody></table></div><div className="einvoice-waybill-actions"><button type="button" onClick={() => setHistoryOpen(false)}>Close</button></div></div></div>}
  </div>;
}
