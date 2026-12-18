import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronRight, CircleCheck, Eye, FileText, Filter, HelpCircle, List, RotateCcw, Search, Settings, Truck, Upload, X } from "lucide-react";
import { API_URL } from "./api/config";
import { secureFetch } from "./SecuritySetup";
import { businessDateIST } from "./utils/businessDate";
import "./EInvoiceReport.css";
import VisualActivity from "./components/VisualActivity";
import GstOperationDialog from "./components/GstOperationDialog";
import { appAlert } from "./components/dialogService";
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
  const [generatedBatch, setGeneratedBatch] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [showGuide, setShowGuide] = useState(false);
  const [documents, setDocuments] = useState({ einvoice: true, ewayBill: false });
  const [ewayReview, setEwayReview] = useState(null);
  const [ewayDecisions, setEwayDecisions] = useState({});
  const [confirmationAuthorization, setConfirmationAuthorization] = useState("");
  const [transport, setTransport] = useState({ transportMode: "", transporterName: "", transporterId: "", vehicleNumber: "", vehicleType: "", distance: "", transportDocumentNumber: "", transportDocumentDate: "", dispatchAddress: "", deliveryAddress: "", dispatchState: "", deliveryState: "" });
  const [options, setOptions] = useState({ loadSeries: [], loadNumbers: [], billSeries: [] });
  const [registrationStatus, setRegistrationStatus] = useState({ status: "CHECKING", automaticSubmissionEnabled: false });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRows, setHistoryRows] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [documentStatusFilter, setDocumentStatusFilter] = useState("All Invoices");
  const [saveDirectory, setSaveDirectory] = useState(null);
  const [saveDirectoryName, setSaveDirectoryName] = useState("");
  const [gstOperationReport, setGstOperationReport] = useState(null);
  const requestId = useRef(0);
  const importInputRef = useRef(null);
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
        if (active && !response.ok) setRegistrationStatus({ status: "TEMPORARILY_UNAVAILABLE", automaticSubmissionEnabled: false });
        if (active && response.ok) {
          setRegistrationStatus(data);
          setFirm(data.firm || null);
        }
      })
      .catch(() => { if (active) setRegistrationStatus({ status: "TEMPORARILY_UNAVAILABLE", automaticSubmissionEnabled: false }); });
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
  const generate = async (requestedPage = 1, statusFilter = documentStatusFilter) => {
    if (filters.level === "Date Wise" && (!filters.from || !filters.to || filters.from > filters.to)) { setError("Select a valid From Date and To Date."); return; }
    if (filters.level === "Load Wise" && (!filters.series || !number(filters.loadNo))) { setError("Select a Load Series and Load Number."); return; }
    if (filters.level === "Bill Wise" && (!filters.series || (!number(filters.startNo) && !number(filters.endNo)))) { setError("Select a Bill Series and bill number."); return; }
    const current = ++requestId.current;
    setLoading(true); setError(""); setMessage(""); setGenerated(false); setSavedFile("");
    try {
      const params = new URLSearchParams({ distributorId: localStorage.getItem("distributorId") || "", firmId: localStorage.getItem("firmId") || "", minimumAmount: filters.amount || "0", level: filters.level, documentStatus: statusFilter, page: String(requestedPage), pageSize: "50" });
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
  const openDocumentReview = async (selection = documents) => {
    if (saving) return;
    setDocuments(selection);
    setSavedFile("");
    if (!saveDirectory && typeof window.showDirectoryPicker === "function") {
      try { await selectSaveFolder(); } catch { /* Browser download remains available. */ }
    }
    const chosen = records.filter((bill) => selected.includes(bill._id));
    if (!chosen.length) { setError("Select at least one invoice."); return; }
    if (!selection.einvoice && !selection.ewayBill) { setError("Select at least one document type."); return; }
    setSaving(true);
    try {
      const response = await secureFetch(`${API_URL}/sales/einvoice-evaluate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: chosen.map((bill) => bill._id),
          documentSelection: selection,
          transport,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Could not evaluate selected documents.");
      setEwayDecisions(Object.fromEntries((result.invoices || []).map((invoice) => [
        invoice.id,
        invoice.cancelled || invoice.ewayDuplicateBlocked ? "Review"
          : selection.einvoice && selection.ewayBill ? "E-Invoice + E-Way Bill"
            : selection.ewayBill ? "E-Way Bill" : "E-Invoice Only",
      ])));
      const needsReview = selection.ewayBill || result.summary?.aboveOneLakh > 0 ||
        result.summary?.statutoryReview > 0 || result.summary?.existingIrn > 0 ||
        result.summary?.pendingEwayBill > 0;
      if (needsReview) setEwayReview(result);
      else await createJson();
    } catch (cause) { setError(cause.message || "Could not evaluate selected documents."); }
    finally { setSaving(false); }
  };
  const confirmDocumentReview = async () => {
    if (saving) return;
    const chosen = records.filter((bill) => selected.includes(bill._id) &&
      (!documents.einvoice || !String(bill.IRNNo || bill.irnNo || bill.IrnNo || "").trim()));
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
      else if (documents.ewayBill) {
        await createJson(result.confirmationAuthorization);
        await downloadEWayBill(result.confirmationAuthorization);
      }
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
    if (!response.ok || !result.success) {
      if (Array.isArray(result.results) && result.results.length) {
        setGstOperationReport({
          operationId: result.requestId || result.operationId || "",
          operationType: result.operationType || "E-Invoice JSON Generation",
          title: "E-Invoice Generation Failed",
          message: result.message || "E-Invoice validation failed.",
          summary: result.summary || { total: chosen.length, successful: 0, failed: result.results.length, duplicate: 0, skipped: 0, pending: 0 },
          results: result.results,
        });
        setError("");
        return false;
      }
      throw new Error(result.message || "JSON could not be generated.");
    }
    if (Array.isArray(result.payload) && result.payload.length) {
      let written = false;
      if (saveDirectory) {
        try {
          written = await writeGstJsonFile({ directoryHandle: saveDirectory, firmCode: firm?.firmCode || firm?.firmName || "FIRM", date: businessDateIST(), documentFolder: "EInvoice", fileName: result.fileName, payload: result.payload });
        } catch { /* Fall back to a browser download. */ }
      }
      if (!written) {
        const url = URL.createObjectURL(new Blob([`${JSON.stringify(result.payload, null, 2)}\n`], { type: "application/json" }));
        const link = document.createElement("a");
        link.href = url; link.download = result.fileName;
        document.body.appendChild(link); link.click(); link.remove();
        URL.revokeObjectURL(url);
      }
    }
    setSavedFile(result.fileName);
    setGeneratedBatch({ batchId: result.batchId, documentType: "E-Invoice", invoiceIds: chosen.map((bill) => String(bill._id)).sort(), distributorId: localStorage.getItem("distributorId"), firmId: localStorage.getItem("firmId"), sellerGstin: String(firm?.gstNo || "").toUpperCase() });
    setMessage(`JSON generated for ${result.count} invoice${result.count === 1 ? "" : "s"}.`);
    setError("");
    appAlert({
      type: "success",
      title: "E-Invoice JSON Generated",
      message: `${result.count} invoice${result.count === 1 ? "" : "s"} generated into ${result.fileName}. Server-side copy: ${result.folder || "authorized GST folder"}/${result.fileName}. This is JSON generation, not portal registration.`,
    });
    return true;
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
        : `Portal response ${result.summary?.duplicateReview ? "already retained" : "retained"} for review. Authenticity is unverified; no Sales Invoice GST fields were changed.`);
      setError("");
      appAlert({
        type: result.verified ? "success" : "warning",
        title: result.verified ? "GST Response Verified and Saved" : "GST Import Requires Review",
        message: result.verified
          ? "The official response was verified and the supported GST metadata was synchronized."
          : "The response was retained for review. Its authenticity could not be established, so no official GST metadata was synchronized.",
      });
    } catch (cause) {
      appAlert({ type: "error", title: "GST Response Import Failed", message: cause.message || "Portal response could not be imported." });
    }
    finally { setSaving(false); }
  };
  const downloadVerifiedResults = async () => {
    if (!eligibleSelected.length) { setError("Select an invoice before retrieving stored GST results."); return; }
    setSaving(true);
    try {
      const invoiceId = eligibleSelected[0];
      const documentType = documents.ewayBill ? "E-Way Bill" : "E-Invoice";
      const response = await secureFetch(`${API_URL}/sales/gst-response-download?invoiceId=${encodeURIComponent(invoiceId)}&documentType=${encodeURIComponent(documentType)}`);
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Verified GST results could not be retrieved.");
      const blob = new Blob([`${JSON.stringify(result.results, null, 2)}\n`], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `GST_RESULTS_${invoiceId}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMessage("Verified GST result download initiated.");
      setError("");
    } catch (cause) { setError(cause.message || "Verified GST results could not be downloaded."); }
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
      const fileName = `EWB_${safeGstFilename(firm?.firmCode || firm?.firmName || "FIRM")}_${businessDateIST()}_${crypto.randomUUID()}.json`;
      setSavedFile(fileName);
      setGeneratedBatch({ batchId: result.batchId, documentType: "E-Way Bill", invoiceIds: chosen.map((bill) => String(bill._id)).sort(), distributorId: localStorage.getItem("distributorId"), firmId: localStorage.getItem("firmId"), sellerGstin: String(firm?.gstNo || "").toUpperCase() });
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
          setMessage(`E-Way Bill JSON written under ${saveDirectoryName}/TS_Einvoice for ${result.count} invoice${result.count === 1 ? "" : "s"}.`);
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
      if (!response.ok || !result.success) {
        if (Array.isArray(result.results) && result.results.length) {
          setGstOperationReport({
            operationId: result.requestId || result.operationId || "",
            operationType: result.operationType || "E-Invoice JSON Generation",
            title: "E-Invoice Generation Failed",
            message: result.message || "E-Invoice validation failed.",
            summary: result.summary || { total: chosen.length, successful: 0, failed: result.results.length, duplicate: 0, skipped: 0, pending: 0 },
            results: result.results,
          });
          setError("");
          return;
        }
        throw new Error(result.message || "The browser export could not be generated.");
      }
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
  const uploadJson = async (authorizedConfirmation = "") => {
    const chosen = records.filter((bill) => eligibleSelected.includes(bill._id));
    const selectedIds = chosen.map((bill) => String(bill._id)).sort();
    const matchingBatch = generatedBatch?.batchId && generatedBatch.distributorId === localStorage.getItem("distributorId") && generatedBatch.firmId === localStorage.getItem("firmId") && generatedBatch.sellerGstin === String(firm?.gstNo || "").toUpperCase() && generatedBatch.documentType === (documents.einvoice ? "E-Invoice" : "E-Way Bill") && JSON.stringify(generatedBatch.invoiceIds) === JSON.stringify(selectedIds);
    if (!generated || !chosen.length || !savedFile || !matchingBatch) {
      appAlert({ type: "warning", title: "Upload Not Ready", message: "Generate JSON for the current firm and selection before uploading." });
      return;
    }
    if (documents.einvoice && registrationStatus.einvoiceRegistered !== true) {
      appAlert({ type: "warning", title: "Automatic E-Invoicing Not Authorized", message: "You are not registered for automatic E-Invoicing. Please contact your administrator to activate this service. Manual JSON generation remains available." });
      return;
    }
    if (documents.ewayBill && registrationStatus.ewayBillRegistered !== true) {
      appAlert({ type: "warning", title: "Automatic E-Way Bill Not Authorized", message: "You are not registered for automatic E-Way Bill generation. Please contact your administrator. Manual JSON generation remains available." });
      return;
    }
    setSaving(true);
    try {
      const request = {
        ids: chosen.map((bill) => bill._id),
        batchId: generatedBatch.batchId,
        documentSelection: documents,
        decisions: ewayDecisions,
        transport,
      };
      let confirmationAuthorization = authorizedConfirmation;
      if (!confirmationAuthorization) {
        const confirmationResponse = await secureFetch(`${API_URL}/sales/einvoice-confirm`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
        });
        const confirmation = await confirmationResponse.json();
        if (!confirmationResponse.ok || !confirmation.success) {
          throw new Error(confirmation.message || "The GST document confirmation could not be validated.");
        }
        confirmationAuthorization = confirmation.confirmationAuthorization;
      }
      const response = await secureFetch(`${API_URL}/sales/einvoice-upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...request, confirmationAuthorization }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        const structuredResults = Array.isArray(result.results) ? result.results : [];
        const failures = structuredResults.filter((item) =>
          ["FAILED", "PENDING", "UNCONFIRMED"].includes(item.outcome));
        const legacyFailures = failures.length ? [] : (result.invoiceResults || result.results || []).filter((item) =>
          ["Failed", "Outcome Unknown", "In Progress"].includes(item.einvoiceStatus) ||
          ["Failed", "Outcome Unknown", "In Progress"].includes(item.ewayBillStatus));
        const reportedFailures = failures.length ? failures : legacyFailures.map((item) => {
          const bill = records.find((row) => String(row._id) === String(item.invoiceId));
          const outcome = item.einvoiceStatus === "Outcome Unknown" || item.ewayBillStatus === "Outcome Unknown" ? "UNCONFIRMED"
            : item.einvoiceStatus === "In Progress" || item.ewayBillStatus === "In Progress" ? "PENDING" : "FAILED";
          return {
            invoiceId: item.invoiceId,
            invoiceNumber: bill ? `${bill.BillSeries || ""}${bill.BillNo || ""}` : "-",
            invoiceSeries: bill?.BillSeries || "",
            invoiceDate: bill?.BillDate || "",
            customerName: bill?.PartyName || "",
            documentType: item.ewayBillStatus !== "Not Requested" ? "E-Invoice / E-Way Bill" : "E-Invoice",
            outcome,
            processingStage: outcome === "UNCONFIRMED" ? "Provider outcome unconfirmed" : "Provider submission",
            errorCode: item.errorCode || "",
            message: item.errorMessage || "The provider result could not be confirmed.",
            correctiveAction: outcome === "UNCONFIRMED" ? "Reconcile the operation before retrying." : "Correct the affected fields and retry only failed invoices.",
            retryEligible: outcome === "FAILED",
          };
        });
        if (reportedFailures.length) {
          setGstOperationReport({
            operationId: result.operationId || "",
            operationType: "Automatic GST Upload",
            title: "GST Upload Requires Review",
            message: `${reportedFailures.length} document result${reportedFailures.length === 1 ? "" : "s"} require review.`,
            summary: result.summary || { total: chosen.length, successful: 0, failed: reportedFailures.length, duplicate: 0, skipped: 0, pending: 0 },
            results: reportedFailures,
          });
          return;
        }
        throw new Error(result.message || "DSS document upload failed.");
      }
      setSavedFile("");
      await generate(page);
      const reportResults = (result.results || []).map((item) => {
        const bill = records.find((row) => String(row._id) === String(item.invoiceId));
        return {
          invoiceId: item.invoiceId,
          invoiceNumber: bill ? `${bill.BillSeries || ""}${bill.BillNo || ""}` : "-",
          invoiceDate: bill?.BillDate || "",
          customerName: bill?.PartyName || "",
          documentType: item.documentType || (item.ewayBillStatus !== "Not Requested" ? "E-Invoice / E-Way Bill" : "E-Invoice"),
          outcome: item.outcome || "SUCCESS",
          processingStage: item.processingStage || "Verified and refreshed",
          message: item.message || "Provider operation confirmed and invoice statuses refreshed.",
          correctiveAction: item.correctiveAction || "No action required.",
          retryEligible: Boolean(item.retryEligible),
          databasePersistenceConfirmed: item.databasePersistenceConfirmed !== false,
        };
      });
      setGstOperationReport({
        operationId: result.operationId || "",
        operationType: "Automatic GST Upload",
        title: "GST Upload Completed",
        message: "Provider results were confirmed and verified invoice statuses were refreshed.",
        summary: { total: reportResults.length, successful: reportResults.length, failed: 0, duplicate: 0, skipped: 0, pending: 0 },
        results: reportResults,
      });
    } catch (cause) {
      appAlert({ type: "error", title: "GST Upload Failed", message: cause.message || "E-Invoice portal upload failed." });
    }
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
  const uploadBatchMatches = Boolean(generatedBatch?.batchId && savedFile && generatedBatch.distributorId === localStorage.getItem("distributorId") && generatedBatch.firmId === localStorage.getItem("firmId") && generatedBatch.sellerGstin === String(firm?.gstNo || "").toUpperCase() && generatedBatch.documentType === (documents.einvoice ? "E-Invoice" : "E-Way Bill") && JSON.stringify(generatedBatch.invoiceIds) === JSON.stringify(eligibleSelected.map(String).sort()));
  const visibleRecords = records;
  return <div className="einvoice-page">
    <VisualActivity active={loading} variant="invoices" title="Loading invoices..." message="Fetching matching invoices." />
    <div className="einvoice-page-heading"><span className="einvoice-heading-icon"><FileText size={24} /></span><div className="einvoice-heading-copy"><h1>GST Compliance Centre</h1><p>E-Invoice &amp; E-Way Bill Management</p></div><div className="einvoice-firm-identity"><strong>{firm?.firmName || "Firm details unavailable"}</strong><span>GSTIN: {firm?.gstNo || "Unavailable"}</span></div><span className="einvoice-registration-state">Automatic: {({ CHECKING: "Checking registration", ENABLED: "Enabled", NOT_REGISTERED: "Not registered", NOT_CONFIGURED: "Not configured", CONTRACT_UNVERIFIED: "Temporarily unavailable", INVALID_GSTIN: "Not configured" }[registrationStatus.status] || "Temporarily unavailable")}</span><button type="button" className="einvoice-guide-button" onClick={openHistory}><List size={15} />History</button><button type="button" className="einvoice-guide-button" onClick={() => generate(page)} disabled={loading || saving} title="Refresh invoice list"><RotateCcw size={15} />Refresh</button><button type="button" className="einvoice-guide-button" onClick={() => setShowGuide((open) => !open)} aria-expanded={showGuide} aria-controls="einvoice-guide"><HelpCircle size={16} />Guide</button>{onClose && <button type="button" className="einvoice-close" onClick={onClose} aria-label="Close E-Invoice Report"><X size={18} /></button>}</div>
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
      <section className="einvoice-document-choice" aria-label="Document selection"><strong>Documents</strong><label><input type="checkbox" checked={documents.einvoice} onChange={(e) => { const next = { ...documents, einvoice: e.target.checked }; setDocuments(next); setSavedFile(""); setSelected((current) => current.filter((id) => eligibleRecords.some((bill) => String(bill._id) === String(id)))); }} /> E-Invoice</label><label><input type="checkbox" checked={documents.ewayBill} onChange={(e) => { const next = { ...documents, ewayBill: e.target.checked }; setDocuments(next); setSavedFile(""); setSelected((current) => current.filter((id) => records.some((bill) => String(bill._id) === String(id) && !String(bill.EwayBillNo || "").trim()))); }} /> E-Way Bill</label><span>{documents.ewayBill ? "Automatic DSS submission requires active service registration. Manual E-Way Bill JSON remains available." : "Manual JSON uses the E-Invoice format."}</span></section>
      <section className="einvoice-result">
        <div className="einvoice-result-heading"><div><span className="einvoice-small-icon"><List size={20} /></span><h2>Invoice List (Pending for E-Invoice)</h2></div><div className="einvoice-result-heading-actions"><label className="einvoice-status-filter">Document Status<select value={documentStatusFilter} onChange={(e) => { setDocumentStatusFilter(e.target.value); if (generated) generate(1, e.target.value); }}>{["All Invoices", "Pending E-Invoice", "Pending E-Way Bill", "Both Pending", "Completed", "Failed / Review Required"].map((status) => <option key={status} value={status}>{status}</option>)}</select></label><span className="einvoice-count">{loading ? "Loading..." : `Showing ${records.length ? (page - 1) * 50 + 1 : 0} to ${(page - 1) * 50 + records.length} of ${total} invoices`}</span>{generated && !showFilters && <button type="button" onClick={() => setShowFilters(true)}>Change Filters</button>}</div></div>
        {error && <p className="einvoice-error" role="alert"><AlertTriangle className="erp-feedback-icon erp-feedback-icon--error" size={18} aria-hidden="true" />{error}</p>}
        <div className="einvoice-table-wrap"><table><thead><tr><th><input type="checkbox" aria-label="Select all eligible invoices" checked={!!eligibleRecords.length && eligibleSelected.length === eligibleRecords.length} onChange={(e) => { setSelected(e.target.checked ? eligibleRecords.map((bill) => bill._id) : []); setSavedFile(""); }} disabled={!eligibleRecords.length} /></th><th>Sr.</th><th>Invoice No.</th><th>Date</th><th>Customer Name</th><th>GSTIN</th><th className="einvoice-numeric">Taxable (₹)</th><th className="einvoice-numeric">GST (₹)</th><th className="einvoice-numeric">Invoice Value (₹)</th><th>E-Invoice</th><th>E-Way Bill</th><th>IRN Number</th><th>Ack No.</th><th>Status</th><th>Action</th></tr></thead>        <tbody>{generated && visibleRecords.map((bill, index) => <tr key={bill._id} className={selected.includes(bill._id) ? "is-selected" : ""}><td><input type="checkbox" aria-label={`Select invoice ${bill.BillSeries}${bill.BillNo}`} checked={selected.includes(bill._id)} disabled={!eligibleRecords.some((row) => String(row._id) === String(bill._id))} onChange={(e) => { setSelected((current) => e.target.checked ? [...current, bill._id] : current.filter((id) => id !== bill._id)); setSavedFile(""); }} /></td><td>{index + 1}</td><td>{bill.BillSeries}{bill.BillNo}</td><td>{displayDate(bill.BillDate)}</td><td>{bill.PartyName}</td><td>{parties[bill.PartyCode]?.gstNo || "-"}</td><td className="einvoice-numeric">{money(bill.TaxableValue).toFixed(2)}</td><td className="einvoice-numeric">{money(number(bill.CGSTAmount) + number(bill.SGSTAmount) + number(bill.IGSTAmount)).toFixed(2)}</td><td className="einvoice-numeric">{money(bill.NetAmount).toFixed(2)}</td><td><span className={`einvoice-status ${bill.IRNNo ? "is-generated" : ""}`}>{bill.IRNNo ? "Generated" : "Pending"}</span></td><td><span className={`einvoice-status ${bill.EwayBillNo ? "is-generated" : ""}`}>{bill.EwayBillNo ? "Generated" : "Pending"}</span></td><td>{bill.IRNNo || "-"}</td><td>{bill.AckNo || "-"}</td><td><span className="einvoice-status">{String(bill.IRNNo || "").trim() ? "Generated" : "Pending"}</span></td><td><span className="einvoice-row-icon" title={`Invoice ${bill.BillSeries}${bill.BillNo}`}><Eye size={17} /></span></td></tr>)}</tbody></table>{(!generated || !records.length) && <p>{loading ? "Loading matching invoices..." : generated ? <><Search className="erp-feedback-icon" size={18} aria-hidden="true" />No invoices found for these criteria.</> : "Load invoices to view matching invoices."}</p>}</div>
      </section>
      {generated && total > 50 && <div className="einvoice-pagination"><span>Page {page} of {Math.ceil(total / 50)} · Selections apply to this page</span><button type="button" onClick={() => generate(page - 1)} disabled={page <= 1 || loading}>Previous</button><button type="button" onClick={() => generate(page + 1)} disabled={page >= Math.ceil(total / 50) || loading}>Next</button></div>}
    </div>
    </div>
    </div>
    <div className="einvoice-bottom-bar">
      <label className="einvoice-select-all"><input type="checkbox" checked={!!eligibleRecords.length && eligibleSelected.length === eligibleRecords.length} onChange={(e) => { setSelected(e.target.checked ? eligibleRecords.map((bill) => bill._id) : []); setSavedFile(""); }} disabled={!eligibleRecords.length} />Select All Eligible ({eligibleRecords.length})</label>
      <span className="einvoice-selected-total">{eligibleSelected.length} selected · ₹{money(records.filter((bill) => eligibleSelected.includes(bill._id)).reduce((sum, bill) => sum + number(bill.NetAmount), 0)).toFixed(2)}</span>
      <span className="einvoice-spacer" />
      <button type="button" onClick={() => openDocumentReview({ einvoice: true, ewayBill: false })} disabled={!generated || !eligibleSelected.length || saving} title="Generate E-Invoice JSON"><Settings size={20} />Generate E-Invoice</button>
      <button type="button" onClick={() => openDocumentReview({ einvoice: false, ewayBill: true })} disabled={!generated || !eligibleSelected.length || saving} title="Generate E-Way Bill JSON"><FileText size={20} />Generate E-Way Bill</button>
      <button type="button" className="einvoice-upload-action" onClick={() => uploadJson()} disabled={!generated || !eligibleSelected.length || !uploadBatchMatches || saving || !registrationStatus.automaticSubmissionEnabled} title="Submit the generated documents for the current selection"><Upload size={19} />Upload</button>
      <input ref={importInputRef} className="einvoice-import-file" type="file" accept="application/json,.json" disabled={!generated || !eligibleSelected.length || saving} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) importPortalResponse(file); }} />
      <button type="button" className="einvoice-import-action" onClick={() => importInputRef.current?.click()} disabled={!generated || !eligibleSelected.length || saving} title="Import genuine portal response JSON"><Upload size={19} />Import Data</button>
    </div>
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
        {(ewayReview.invoices || []).map((invoice) => <tr key={invoice.id}><td>{invoice.billNumber}</td><td>{displayDate(invoice.billDate)}</td><td>{invoice.customerName}</td><td className="einvoice-numeric">₹{money(invoice.invoiceAmount).toFixed(2)}</td><td>{invoice.einvoiceStatus}</td><td>{invoice.ewayBillStatus}</td><td>{invoice.cancelled ? "Cancelled" : invoice.ewayDuplicateBlocked ? "E-Way Bill Already Generated" : [invoice.businessConfirmationRequired ? "Above ₹1 Lakh — Confirmation Required" : "", invoice.statutoryStatus === "Review Required" ? "E-Way Bill Review Required" : invoice.statutoryStatus === "Required" ? "E-Way Bill Required" : invoice.statutoryStatus === "Not Required" ? "E-Way Bill Not Required" : ""].filter(Boolean).join(" · ")}</td><td><select value={ewayDecisions[invoice.id] || "Review"} onChange={(e) => setEwayDecisions((current) => ({ ...current, [invoice.id]: e.target.value }))}><option value="Review">Review</option><option value="E-Invoice Only">E-Invoice Only</option>{!invoice.ewayDuplicateBlocked && <option value="E-Invoice + E-Way Bill">Generate Both</option>}</select></td></tr>)}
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
      <div className="einvoice-waybill-actions"><button type="button" onClick={() => setEwayReview(null)}>Cancel</button><button type="button" className="einvoice-primary" disabled={saving} onClick={confirmDocumentReview}>Generate JSON</button></div>
    </div></div>}
    {message && <p className="einvoice-message" role="status"><Check size={18} /><span>{message}</span></p>}
    {savedFile && <p className="einvoice-saved-file" title={savedFile}>Saved on the server in TsEinvoiceJSon</p>}
    {gstOperationReport && <GstOperationDialog report={gstOperationReport} onClose={() => setGstOperationReport(null)} />}
    {historyOpen && <div className="einvoice-dialog-backdrop" role="presentation"><div className="einvoice-dialog einvoice-waybill-dialog" role="dialog" aria-modal="true" aria-labelledby="einvoice-history-title"><div className="einvoice-waybill-heading"><h2 id="einvoice-history-title">GST Operation History</h2><p>Persisted manual and GST-specific operations for this firm.</p></div><div className="einvoice-waybill-table-wrap"><table className="einvoice-waybill-table"><thead><tr><th>Time</th><th>Invoice</th><th>Document</th><th>Operation</th><th>Status</th><th>Mode</th><th>Retry</th></tr></thead><tbody>{historyRows.map((row) => <tr key={row.operationId}><td>{row.createdAt ? new Date(row.createdAt).toLocaleString() : "-"}</td><td>{row.invoiceIdentity}</td><td>{row.documentType}</td><td>{row.operationType}</td><td>{row.status}</td><td>{row.manualOrAutomatic}</td><td>{row.retryCount || 0}</td></tr>)}</tbody></table></div><div className="einvoice-waybill-actions"><button type="button" onClick={() => setHistoryOpen(false)}>Close</button></div></div></div>}
  </div>;
}
