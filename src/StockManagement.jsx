import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Eye, Package, Pencil, Plus, RefreshCw, Save, Search, Trash2, X } from "lucide-react";
import { API_URL } from "./api/config";
import { secureFetch } from "./SecuritySetup";
import "./SalesInvoiceListModern.css";
import "./StockManagement.css";
import VisualActivity from "./components/VisualActivity";
import { useFormExitGuard } from "./components/UnsavedChangesDialog";
import { appAlert, appConfirm } from "./components/dialogService";
import { isBusinessSuccessMessage } from "./components/successFeedback";

const today = () => new Date().toISOString().slice(0, 10);
const alert = (message) => appAlert({
  type: isBusinessSuccessMessage(message) ? "success" : "information",
  title: isBusinessSuccessMessage(message) ? "Successfully completed" : "Information",
  message: String(message || ""),
  confirmText: "OK",
});
const requestId = () => globalThis.crypto?.randomUUID?.() || `stock-${Date.now()}-${Math.random()}`;
const num = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const text = (value) => String(value ?? "").trim();
const productCode = (row) => text(row?.code || row?.productCode || row?.ProdCode);
const productName = (row) => text(row?.name || row?.productName || row?.ProdName);
const batchCacheKey = (distributorId, firmId, godownCode, code, stockType) =>
  JSON.stringify([distributorId, firmId, godownCode, stockType, code]);
const companyValues = (row) => [row?._id, row?.id, row?.code, row?.companyCode, row?.name, row?.companyName].map((value) => text(value).toLowerCase()).filter(Boolean);
const productCompanyValues = (row) => [row?.companyId, row?.companyCode, row?.CompanyCode, row?.companyName, row?.CompanyName, row?.company].map((value) => text(value).toLowerCase()).filter(Boolean);

const createForm = () => ({
  requestId: requestId(), voucherDate: today(), voucherNo: "", godownCode: "", companyCode: "", narration: "",
  productCode: "", productName: "", unit: "PCS", batch: ".", manufacturingDate: "",
  expiryDate: "", mrp: "", purchaseRate: "", salesRate: "", quantity: "", freeQuantity: "",
  boxPack: "1", inBoxPack: "1",
});

const formatDate = (value) => {
  const match = text(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : text(value) || "-";
};

export default function StockManagement({ mode, view = "list", products = [], godowns = [], companies = [], onOpenForm, onCloseForm }) {
  const isDamageStock = mode === "DAMAGE_IN" || mode === "DAMAGE_OUT";
  const isStockIn = mode === "IN" || mode === "DAMAGE_IN";
  const title = ({
    IN: "Stock In",
    OUT: "Stock Out",
    DAMAGE_IN: "Self Damage (Godown Damage)",
    DAMAGE_OUT: "Damage Stock Out",
  })[mode] || "Stock";
  const stockDescription = isDamageStock ? "damaged stock" : "saleable stock";
  const productInputRef = useRef(null);
  const internalOpenRef = useRef(false);
  const [form, setForm] = useState(createForm);
  const [searchText, setSearchText] = useState("");
  const [showProducts, setShowProducts] = useState(false);
  const [dropdownPosition, setDropdownPosition] = useState({ top: 0, left: 0 });
  const [batchCache, setBatchCache] = useState({});
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [batchLoadError, setBatchLoadError] = useState("");
  const [batchRetry, setBatchRetry] = useState(0);
  const savingRef = useRef(false);
  const batchSelectionRef = useRef(null);
  const [dropdownIndex, setDropdownIndex] = useState(0);
  const [selectedBatch, setSelectedBatch] = useState(null);
  const [queuedRows, setQueuedRows] = useState([]);
  const [newBatch, setNewBatch] = useState(false);
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [batchProduct, setBatchProduct] = useState(null);
  const [batchMode, setBatchMode] = useState("existing");
  const [saving, setSaving] = useState(false);
  const [adjustments, setAdjustments] = useState([]);
  const [listLoading, setListLoading] = useState(false);
  const [listSearch, setListSearch] = useState("");
  const [entryMode, setEntryMode] = useState("create");
  const [editingAdjustment, setEditingAdjustment] = useState(null);
  const { markDirty, resetDirty, requestCancel, dialog } = useFormExitGuard();
  useEffect(() => {
    resetDirty();
  }, [mode, view, entryMode, editingAdjustment?._id, resetDirty]);
  const [deletingId, setDeletingId] = useState("");
  const tenantDistributorId = localStorage.getItem("distributorId") || "";
  const tenantFirmId = localStorage.getItem("firmId") || "";

  const selectedGodown = godowns.find((row) => text(row.code || row.godownCode) === form.godownCode);
  const selectedCompany = companies.find((row) => text(row.code || row.companyCode) === form.companyCode);
  const selectedCompanyKeys = companyValues(selectedCompany);

  const companyProducts = useMemo(() => products.filter((product) => {
    if (!form.companyCode || selectedCompanyKeys.length === 0) return true;
    return productCompanyValues(product).some((value) => selectedCompanyKeys.includes(value));
  }), [products, form.companyCode, selectedCompanyKeys.join("|")]);

  const matchedProducts = useMemo(() => {
    const query = searchText.toLowerCase().trim();
    return companyProducts.filter((product) => !query || productCode(product).toLowerCase().includes(query) || productName(product).toLowerCase().includes(query)).slice(0, 40);
  }, [companyProducts, searchText]);

  useEffect(() => {
    setForm((previous) => ({ ...createForm(), godownCode: previous.godownCode || text(godowns[0]?.code || godowns[0]?.godownCode) }));
    setSearchText("");
    setBatchCache({});
    setBatchLoadError("");
    setSelectedBatch(null);
    setQueuedRows([]);
    setNewBatch(false);
    setEntryMode("create");
    setEditingAdjustment(null);
  }, [mode, tenantDistributorId, tenantFirmId]);

  useEffect(() => {
    if (view !== "form") return;
    if (internalOpenRef.current) {
      internalOpenRef.current = false;
      return;
    }

    setForm((previous) => ({ ...createForm(), godownCode: previous.godownCode, companyCode: previous.companyCode }));
    setSearchText("");
    setSelectedBatch(null);
    setQueuedRows([]);
    setNewBatch(false);
    setEntryMode("create");
    setEditingAdjustment(null);
  }, [view]);

  useEffect(() => {
    if (form.godownCode || godowns.length === 0) return;
    setForm((previous) => ({ ...previous, godownCode: text(godowns[0]?.code || godowns[0]?.godownCode) }));
  }, [godowns, form.godownCode]);

  useEffect(() => {
    const invalidate = () => {
      batchSelectionRef.current?.abort();
      setBatchCache({});
    };
    window.addEventListener("erp:stock-committed", invalidate);
    return () => window.removeEventListener("erp:stock-committed", invalidate);
  }, []);

  useEffect(() => () => batchSelectionRef.current?.abort(), [tenantDistributorId, tenantFirmId, form.godownCode, mode, view]);

  const loadAdjustmentList = async () => {
    setListLoading(true);
    try {
      const query = new URLSearchParams({ distributorId: localStorage.getItem("distributorId") || "", firmId: localStorage.getItem("firmId") || "", adjustmentType: mode });
      const response = await secureFetch(`${API_URL}/stock/adjustments?${query}`);
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Unable to load stock entries.");
      setAdjustments(Array.isArray(result.adjustments) ? result.adjustments : []);
    } catch (error) {
      setAdjustments([]);
      alert(error.message);
    } finally {
      setListLoading(false);
    }
  };

  useEffect(() => {
    if (view === "list") loadAdjustmentList();
  }, [view, mode]);

  useEffect(() => {
    if (!showProducts) return;
    const closeDropdown = () => setShowProducts(false);
    const closeOnEscape = (event) => {
      if (event.key === "Escape") closeDropdown();
    };
    document.addEventListener("mousedown", closeDropdown);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeDropdown);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [showProducts]);

  useEffect(() => {
    if (!showProducts || !form.godownCode || matchedProducts.length === 0) return;
    const controller = new AbortController();
    const stockType = isDamageStock ? "DAMAGE" : "SALEABLE";
    const missing = matchedProducts.filter((product) => !batchCache[batchCacheKey(tenantDistributorId, tenantFirmId, form.godownCode, productCode(product), stockType)]);
    if (missing.length === 0) {
      setLoadingProducts(false);
      return () => controller.abort();
    }

    const load = async () => {
      setLoadingProducts(true);
      setBatchLoadError("");
      const loaded = [];
      let failure = "";
      try {
        const query = new URLSearchParams({ distributorId: tenantDistributorId, firmId: tenantFirmId, gdCode: form.godownCode, stockType });
        missing.forEach((product) => query.append("prodCodes", productCode(product)));
        const response = await secureFetch(`${API_URL}/stock/batches?${query}`, { signal: controller.signal });
        const result = await response.json();
        if (!response.ok || !result.success || !result.batchesByProduct || typeof result.batchesByProduct !== "object") {
          throw new Error(result.message || "Unable to load stock batches.");
        }
        missing.forEach((product) => {
          const code = productCode(product);
          if (!Array.isArray(result.batchesByProduct[code])) throw new Error("Invalid stock batch response.");
          loaded.push([batchCacheKey(tenantDistributorId, tenantFirmId, form.godownCode, code, stockType), result.batchesByProduct[code]]);
        });
      } catch (error) {
        if (error.name === "AbortError") return;
        failure = error.message || "Unable to load stock batches.";
      }
      if (!controller.signal.aborted) {
        if (!failure) setBatchCache((previous) => ({ ...previous, ...Object.fromEntries(loaded) }));
        setBatchLoadError(failure);
        setLoadingProducts(false);
      }
    };
    load();
    return () => controller.abort();
  }, [showProducts, form.godownCode, matchedProducts, batchCache, isDamageStock, tenantDistributorId, tenantFirmId, batchRetry]);

  const dropdownRows = useMemo(() => matchedProducts.flatMap((product) => {
    const batches = batchCache[batchCacheKey(tenantDistributorId, tenantFirmId, form.godownCode, productCode(product), isDamageStock ? "DAMAGE" : "SALEABLE")] || [];
    const existing = batches.map((batch) => ({ product, batch, isNew: false }))
    return isStockIn ? [{ product, batch: null, isNew: true }, ...existing] : existing;
  }), [matchedProducts, batchCache, tenantDistributorId, tenantFirmId, form.godownCode, isStockIn, isDamageStock]);

  const openProductSearch = () => {
    if (!form.godownCode) {
      alert("Please select a godown first.");
      return;
    }
    const rect = productInputRef.current?.getBoundingClientRect();
    if (rect) setDropdownPosition({ top: rect.bottom + 4, left: rect.left });
    setDropdownIndex(0);
    setShowProducts(true);
  };

  const chooseProduct = (product, batch, isNew) => {
    if (!isReadOnly) markDirty();
    const code = productCode(product);
    const name = productName(product);
    setSelectedBatch(batch);
    setNewBatch(isNew);
    setSearchText(code);
    setForm((previous) => ({
      ...previous, productCode: code, productName: name,
      unit: text(product.basicUnit || product.BasicUnit || "PCS"),
      batch: text(batch?.batch || batch?.batchNo) || ".",
      manufacturingDate: text(batch?.mfgDate).slice(0, 10), expiryDate: text(batch?.expDate).slice(0, 10),
      mrp: String(batch?.mrp ?? product.mrp ?? product.MRP ?? ""),
      purchaseRate: String(batch?.purchaseRate ?? product.purchaseRate ?? product.PRate ?? product.Rate_Per_Unit ?? ""),
      salesRate: String(batch?.salesRate ?? batch?.sRate ?? product.salesRate ?? product.SRate ?? product.Rate_Per_Unit ?? ""),
      boxPack: String(batch?.boxPack ?? product.boxPack ?? product.BoxPack ?? 1),
      inBoxPack: String(batch?.inboxPack ?? product.inboxPack ?? product.InBoxPack ?? 1),
    }));
    setShowProducts(false);
    setShowBatchModal(false);
    setDropdownIndex(0);
  };

  const openBatchModalForProduct = async (product, requestedMode = "") => {
    batchSelectionRef.current?.abort();
    const controller = new AbortController();
    batchSelectionRef.current = controller;
    const stockType = isDamageStock ? "DAMAGE" : "SALEABLE";
    const key = batchCacheKey(tenantDistributorId, tenantFirmId, form.godownCode, productCode(product), stockType);
    let batches = batchCache[key];
    if (!batches) {
      try {
        const query = new URLSearchParams({ distributorId: tenantDistributorId, firmId: tenantFirmId, gdCode: form.godownCode, prodCode: productCode(product), stockType });
        const response = await secureFetch(`${API_URL}/stock/batches?${query}`, { signal: controller.signal });
        const result = await response.json();
        if (!response.ok || !result.success || !Array.isArray(result.batches)) {
          throw new Error(result.message || "Unable to load stock batches.");
        }
        if (controller.signal.aborted) return;
        batches = result.batches;
        setBatchCache((previous) => ({ ...previous, [key]: batches }));
      } catch (error) {
        if (!controller.signal.aborted) setBatchLoadError(error.message || "Unable to load stock batches.");
        return;
      }
    }
    const initialMode = requestedMode || ((batches?.length || !isStockIn) ? "existing" : "new");
    setBatchProduct(product);
    setBatchMode(initialMode);
    chooseProduct(product, null, initialMode === "new");
    setShowBatchModal(true);
  };

  const batchModalRows = batchProduct
    ? batchCache[batchCacheKey(tenantDistributorId, tenantFirmId, form.godownCode, productCode(batchProduct), isDamageStock ? "DAMAGE" : "SALEABLE")] || []
    : [];

  const handleProductKeyDown = (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setShowProducts(true);
      setDropdownIndex((previous) => Math.min(previous + 1, Math.max(dropdownRows.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setDropdownIndex((previous) => Math.max(previous - 1, 0));
    } else if (event.key === "Enter" && showProducts && dropdownRows[dropdownIndex]) {
      event.preventDefault();
      const row = dropdownRows[dropdownIndex];
      openBatchModalForProduct(row.product, row.isNew && isStockIn ? "new" : "existing");
    } else if (event.key === "Escape") {
      setShowProducts(false);
    }
  };

  const update = (field, value) => {
    if (!isReadOnly) markDirty();
    setForm((previous) => ({ ...previous, [field]: value }));
  };
  const quantity = num(form.quantity);
  const freeQuantity = num(form.freeQuantity);
  const totalQuantity = quantity + freeQuantity;
  const currentStock = num(selectedBatch?.stockQty ?? selectedBatch?.qty);
  const editingSameStockKey = Boolean(
    editingAdjustment &&
    text(editingAdjustment.GDCode) === form.godownCode &&
    text(editingAdjustment.ProdCode) === form.productCode &&
    (text(editingAdjustment.Batch) || ".") === (text(form.batch) || ".") &&
    num(editingAdjustment.MRP) === num(form.mrp)
  );
  const availableStock = currentStock + (
    !isStockIn && editingSameStockKey ? num(editingAdjustment?.TotalQty) : 0
  );
  const grossAmount = quantity * num(form.purchaseRate);

  const clearCurrentRow = () => {
    if (!isReadOnly) markDirty();
    setForm((previous) => ({ ...previous, requestId: requestId(), productCode: "", productName: "", unit: "PCS", batch: ".", manufacturingDate: "", expiryDate: "", mrp: "", purchaseRate: "", salesRate: "", quantity: "", freeQuantity: "", boxPack: "1", inBoxPack: "1" }));
    setSearchText("");
    setSelectedBatch(null);
    setNewBatch(false);
    setShowProducts(false);
    setShowBatchModal(false);
  };

  const addRow = () => {
    if (!form.productCode || totalQuantity <= 0) return alert("Select a product and enter Qty or Free Qty before adding a row.");
    if (!isStockIn && !selectedBatch) return alert("Select an existing batch before adding a row.");
    markDirty();
    setQueuedRows((previous) => [...previous, { ...form, selectedBatch }]);
    clearCurrentRow();
  };

  const resetForm = () => {
    setQueuedRows([]);
    setForm((previous) => ({ ...createForm(), godownCode: previous.godownCode, companyCode: previous.companyCode }));
    setSearchText("");
    setSelectedBatch(null);
    setNewBatch(false);
  };

  const openCreateForm = () => {
    resetForm();
    setEntryMode("create");
    setEditingAdjustment(null);
    internalOpenRef.current = true;
    onOpenForm?.();
  };

  const openAdjustment = (row, nextMode) => {
    setQueuedRows([]);
    setForm({
      ...createForm(),
      requestId: text(row.RequestId) || requestId(),
      voucherDate: text(row.VoucherDate).slice(0, 10) || today(),
      voucherNo: text(row.VoucherNo),
      godownCode: text(row.GDCode),
      companyCode: text(row.CompanyCode),
      narration: text(row.Narration),
      productCode: text(row.ProdCode),
      productName: text(row.ProductName),
      unit: text(row.Unit) || "PCS",
      batch: text(row.Batch) || ".",
      manufacturingDate: text(row.MfgDate),
      expiryDate: text(row.ExpiryDate),
      mrp: String(row.MRP ?? ""),
      purchaseRate: String(row.PRate ?? ""),
      salesRate: String(row.SRate ?? ""),
      quantity: String(row.Qty ?? ""),
      freeQuantity: String(row.FreeQty ?? ""),
      boxPack: String(row.BoxPack ?? 1),
      inBoxPack: String(row.InBoxPack ?? 1),
    });
    setSearchText(text(row.ProdCode));
    setSelectedBatch({
      batch: text(row.Batch) || ".",
      mrp: num(row.MRP),
      purchaseRate: num(row.PRate),
      salesRate: num(row.SRate),
      stockQty: num(row.BalanceAfter),
    });
    setNewBatch(isStockIn);
    setEditingAdjustment(row);
    setEntryMode(nextMode);
    setShowProducts(false);
    setShowBatchModal(false);
    internalOpenRef.current = true;
    onOpenForm?.();
  };

  const save = async () => {
    if (savingRef.current) return;
    const rows = [...queuedRows, ...(form.productCode ? [{ ...form, selectedBatch }] : [])];
    if (!form.godownCode || rows.length === 0) return alert("Select a godown and product, then enter Qty or Free Qty.");
    for (const row of rows) {
      if (num(row.quantity) + num(row.freeQuantity) <= 0) return alert(`Enter Qty or Free Qty for ${row.productCode}.`);
      if (!isStockIn && !row.selectedBatch) return alert(`Select an existing batch for ${row.productCode}.`);
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const isEditing = entryMode === "edit" && editingAdjustment?._id;
      const payloads = rows.map((row) => ({ ...row, adjustmentType: mode, distributorId: localStorage.getItem("distributorId") || "", firmId: localStorage.getItem("firmId") || "", firmName: localStorage.getItem("firmName") || "", gdCode: form.godownCode, prodCode: row.productCode, godownName: text(selectedGodown?.name || selectedGodown?.godownName || editingAdjustment?.GodownName), quantity: num(row.quantity), freeQuantity: num(row.freeQuantity), mrp: num(row.mrp), purchaseRate: num(row.purchaseRate), salesRate: num(row.salesRate) }));
      const response = await secureFetch(isEditing ? `${API_URL}/stock/adjustments/${editingAdjustment._id}` : `${API_URL}/stock/adjust`, {
        method: isEditing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isEditing ? payloads[0] : { rows: payloads }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Stock could not be saved.");
      setBatchCache({});
      window.dispatchEvent(new Event("erp:stock-committed"));
      await loadAdjustmentList();
      alert(`${rows.length} stock row(s) saved.`);
      resetForm();
      setEntryMode("create");
      setEditingAdjustment(null);
      onCloseForm?.();
    } catch (error) {
      alert(error.message || "Stock could not be saved.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const deleteAdjustment = async (row) => {
    const entryId = text(row?._id);
    if (!entryId) return;
    const confirmed = await appConfirm({
      type: "danger",
      title: "Delete stock entry?",
      message: `Delete ${row.VoucherNo || "this stock entry"}? The stock balance will be reversed.`,
      confirmText: "Delete Entry",
      cancelText: "Cancel",
    });
    if (!confirmed) return;

    setDeletingId(entryId);
    try {
      const response = await secureFetch(`${API_URL}/stock/adjustments/${entryId}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          distributorId: localStorage.getItem("distributorId") || "",
          firmId: localStorage.getItem("firmId") || "",
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Stock adjustment could not be deleted.");
      alert(result.message);
      setBatchCache({});
      window.dispatchEvent(new Event("erp:stock-committed"));
      await loadAdjustmentList();
    } catch (error) {
      alert(error.message || "Stock adjustment could not be deleted.");
    } finally {
      setDeletingId("");
    }
  };

  const filteredAdjustments = adjustments.filter((row) => {
    const query = listSearch.toLowerCase().trim();
    return !query || [row.VoucherNo, row.ProdCode, row.ProductName, row.Batch, row.GodownName, row.Narration].some((value) => text(value).toLowerCase().includes(query));
  });

  if (view === "list") {
    return (
      <div className="erp-transaction-list-page ts-sales-list-page sales-invoice-modern is-sales stock-adjustment-list-page">
        <div className="ts-sales-page-header">
          <div>
            <span className="sales-invoice-heading-icon" aria-hidden="true"><Package size={18} /></span><h1>{title} List</h1>
            <p>Manage all {stockDescription} {isStockIn ? "inward" : "outward"} entries</p>
          </div>

          <div className="ts-sales-page-actions">
            <button type="button" className="ts-btn" onClick={loadAdjustmentList} disabled={listLoading}>
              <RefreshCw size={15} />
              Refresh
            </button>
            <button type="button" className="ts-btn primary" onClick={openCreateForm}>
              <Plus size={16} />
              New {title}
            </button>
          </div>
        </div>

        <div className="ts-filter-launch-row ts-reference-list-toolbar stock-list-toolbar">
          <div className="ts-reference-list-search stock-list-search">
            <Search size={15} />
            <input
              type="text"
              value={listSearch}
              onChange={(event) => setListSearch(event.target.value)}
              placeholder="Search voucher, product, batch..."
            />
          </div>
          <span className="stock-list-count">{filteredAdjustments.length} entries</span>
        </div>

        <div className="ts-grid-card">
          <div className="ts-grid-scroll">
            <table className="ts-sales-grid stock-list-table">
              <thead>
                <tr>
                  <th className="ts-sr-column">SrNo</th>
                  <th className="ts-date-column">Date</th>
                  <th>Voucher No.</th>
                  <th>Godown</th>
                  <th>Item Code</th>
                  <th className="stock-item-name-column">Item Name</th>
                  <th>Batch</th>
                  <th className="number-col">Qty</th>
                  <th className="number-col">Free</th>
                  <th className="number-col">Total</th>
                  <th className="number-col">Balance</th>
                  <th className="stock-narration-column">Narration</th>
                  <th className="actions-col">Action</th>
                </tr>
              </thead>
              <tbody>
                {listLoading ? (
                  <tr><td colSpan="13" className="ts-empty-row stock-list-empty"><RefreshCw className="erp-sync-icon" size={24} aria-hidden="true" /><strong>Loading {title} entries...</strong></td></tr>
                ) : filteredAdjustments.length === 0 ? (
                  <tr><td colSpan="13" className="ts-empty-row stock-list-empty"><Search className="erp-empty-search-icon" size={28} aria-hidden="true" /><strong>No {title} entries found</strong><span>Change the search or create a new record.</span></td></tr>
                ) : filteredAdjustments.map((row, index) => (
                  <tr key={row._id || row.RequestId}>
                    <td className="ts-sr-column">{index + 1}</td>
                    <td className="nowrap ts-date-column">{formatDate(row.VoucherDate)}</td>
                    <td><strong className="ts-invoice-link">{row.VoucherNo}</strong></td>
                    <td>{row.GodownName || row.GDCode}</td>
                    <td>{row.ProdCode}</td>
                    <td title={row.ProductName}>{row.ProductName}</td>
                    <td>{row.Batch || "."}</td>
                    <td className="number-col">{num(row.Qty).toFixed(2)}</td>
                    <td className="number-col">{num(row.FreeQty).toFixed(2)}</td>
                    <td className="number-col">{num(row.TotalQty).toFixed(2)}</td>
                    <td className="number-col">{num(row.BalanceAfter).toFixed(2)}</td>
                    <td title={row.Narration || "-"}>{row.Narration || "-"}</td>
                    <td className="actions-col">
                      <div className="ts-row-actions">
                        <button type="button" className="view" title={`View ${title}`} onClick={() => openAdjustment(row, "view")}><Eye size={15} /></button>
                        <button type="button" className="edit" title={`Edit ${title}`} onClick={() => openAdjustment(row, "edit")}><Pencil size={15} /></button>
                        <button type="button" className="delete" title={`Delete ${title}`} disabled={deletingId === text(row._id)} onClick={() => deleteAdjustment(row)}><Trash2 size={15} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ts-grid-footer">
            <div>Showing <strong>{filteredAdjustments.length}</strong> of <strong>{adjustments.length}</strong> entries</div>
          </div>
        </div>
      </div>
    );
  }

  const isReadOnly = entryMode === "view";
  const entryTitle = entryMode === "view" ? `View ${title}` : entryMode === "edit" ? `Edit ${title}` : `Add ${title}`;
  const entryBadge = entryMode === "view" ? "View Only" : entryMode === "edit" ? "Edit Entry" : "New Entry";

  return (
    <div className="sales-billing-page stock-adjustment-page stock-in-entry-page" onChangeCapture={() => { if (!isReadOnly) markDirty(); }} onClickCapture={(event) => {
      if (isReadOnly) return;
      const button = event.target.closest("button");
      if (button && /\b(add row|add product|remove|delete|clear all)\b/i.test(`${button.textContent || ""} ${button.title || ""} ${button.getAttribute("aria-label") || ""}`)) markDirty();
    }}><div className="sales-billing-card">
      <div className="sales-billing-page-header"><div className="sales-billing-title-wrapper"><div><h2 className="sales-billing-title">{entryMode === "create" ? title : entryTitle}</h2></div><span className="sales-billing-status-badge">{entryBadge}</span></div><div className="sales-billing-header-actions">{!isReadOnly && <button type="button" className="billing-action-button billing-save-button" onClick={save} disabled={saving}><Save size={15} />{saving ? <><span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> Saving...</> : entryMode === "edit" ? "Update" : "Save"}</button>}<button type="button" className="erp-form-cancel-button" onClick={() => requestCancel(() => {
        resetDirty();
        resetForm();
        setEntryMode("create");
        setEditingAdjustment(null);
        onCloseForm?.();
      }, { saving: saving || savingRef.current })} disabled={saving || savingRef.current} aria-label="Cancel stock entry"><X size={14} />Cancel</button></div></div>

      <section className="billing-form-section billing-header-section"><div className="billing-section-heading"><div className="billing-section-title"><h3>Stock Header</h3></div><div className="billing-header-information"><span>Type: <strong>{title}</strong></span></div></div><div className="billing-header-fields stock-header-fields">
        <div className="billing-field"><label>Voucher Date <span>*</span></label><input className="billing-control" type="date" value={form.voucherDate} readOnly={isReadOnly} onChange={(event) => update("voucherDate", event.target.value)} /></div>
        <div className="billing-field"><label>Voucher No.</label><input className="billing-control billing-readonly-control" value={form.voucherNo || "Auto"} readOnly /></div>
        <div className="billing-field"><label>Godown <span>*</span></label><select className="billing-control" value={form.godownCode} disabled={isReadOnly} onChange={(event) => { update("godownCode", event.target.value); setBatchCache({}); setSelectedBatch(null); }}><option value="">Select</option>{godowns.map((row) => <option key={row.id || row._id || row.code} value={row.code || row.godownCode}>{row.name || row.godownName}</option>)}</select></div>
        <div className="billing-field"><label>Company</label><select className="billing-control" value={form.companyCode} disabled={isReadOnly} onChange={(event) => { update("companyCode", event.target.value); setSearchText(""); setSelectedBatch(null); }}><option value="">All Companies</option>{companies.map((row) => <option key={row.id || row._id || row.code} value={row.code || row.companyCode}>{row.name || row.companyName}</option>)}</select></div>
        <div className="billing-field stock-narration-field"><label>Narration</label><input className="billing-control" value={form.narration} readOnly={isReadOnly} onChange={(event) => update("narration", event.target.value)} placeholder="Reason for adjustment" /></div>
      </div></section>

      <section className="billing-form-section billing-product-section"><div className="billing-product-heading"><div className="billing-section-title"><span className="billing-section-number"></span><h3>Product Entry</h3></div></div>{!isReadOnly && <div className="stock-in-toolbar"><button type="button" onClick={() => productInputRef.current?.focus()}><Plus size={14} /> Add Product</button><button type="button" className="stock-in-batch-button" disabled={!form.productCode} onClick={() => { const product = products.find((item) => productCode(item) === form.productCode); if (product) openBatchModalForProduct(product, "existing"); }}>Batch Details</button></div>}<div className="billing-product-table-shell"><div className="billing-product-table-scroll stock-entry-scroll"><table className="billing-product-table stock-entry-table"><thead><tr><th>#</th><th>Product</th><th>Item Name</th><th>Units</th><th>Qty</th><th>Free</th><th>Rate</th><th>Gross Amt</th><th>Action</th></tr></thead><tbody>
        {queuedRows.map((row, index) => <tr key={row.requestId + index}><td>{index + 1}</td><td>{row.productCode}<small className="stock-row-batch">Batch: {row.batch}</small></td><td>{row.productName}</td><td>{row.unit}</td><td>{row.quantity}</td><td>{row.freeQuantity}</td><td>{num(row.purchaseRate).toFixed(2)}</td><td>{(num(row.quantity) * num(row.purchaseRate)).toFixed(2)}</td><td><button type="button" className="billing-delete-row-button" title="Remove product" onClick={() => setQueuedRows((previous) => previous.filter((_, rowIndex) => rowIndex !== index))}><Trash2 size={14} /></button></td></tr>)}
        <tr><td>{queuedRows.length + 1}</td><td className="billing-product-search-cell"><input ref={productInputRef} className="billing-table-control billing-product-search" value={searchText} placeholder="Type code/name" readOnly={isReadOnly} onFocus={() => { if (!isReadOnly) openProductSearch(); }} onKeyDown={(event) => { if (!isReadOnly) handleProductKeyDown(event); }} onChange={(event) => { setSearchText(event.target.value); update("productCode", ""); setSelectedBatch(null); setDropdownIndex(0); openProductSearch(); }} /></td>
        <td><input className="billing-table-control billing-calculated-control" value={form.productName} readOnly /></td><td><input className="billing-table-control billing-calculated-control" value={form.unit} readOnly /></td>
        <td><input className="billing-table-control billing-numeric-control" type="number" min="0" step="any" value={form.quantity} readOnly={isReadOnly} onChange={(event) => update("quantity", event.target.value)} /></td><td><input className="billing-table-control billing-numeric-control" type="number" min="0" step="any" value={form.freeQuantity} readOnly={isReadOnly} onChange={(event) => update("freeQuantity", event.target.value)} /></td>
        <td><input className="billing-table-control billing-numeric-control" type="number" min="0" step="any" value={form.purchaseRate} readOnly={isReadOnly || !newBatch} onChange={(event) => update("purchaseRate", event.target.value)} /></td><td><input className="billing-table-control billing-numeric-control billing-calculated-control billing-row-amount" value={grossAmount.toFixed(2)} readOnly /></td>
      <td>{!isReadOnly && <button type="button" className="billing-delete-row-button" title="Clear selected product" disabled={!form.productCode} onClick={clearCurrentRow}><Trash2 size={14} /></button>}</td></tr></tbody></table></div><div className="billing-grid-footer"><div className="billing-grid-footer-actions">{!isReadOnly && entryMode === "create" && <><button type="button" className="billing-grid-small-button" onClick={addRow}><Plus size={14} /> Add Row</button><button type="button" className="billing-grid-small-button" onClick={() => { setQueuedRows([]); clearCurrentRow(); }}>Clear All</button></>}</div><div className="stock-selected-batch"><span>Batch: <strong>{form.productCode ? form.batch || "." : "-"}</strong></span><span>MRP: <strong>{form.productCode ? num(form.mrp).toFixed(2) : "-"}</strong></span><span>Current Stock: <strong>{form.productCode ? currentStock.toFixed(2) : "-"}</strong></span></div><div className="billing-grid-totals"><span>Total Qty: <strong>{(queuedRows.reduce((sum, row) => sum + num(row.quantity) + num(row.freeQuantity), 0) + totalQuantity).toFixed(2)}</strong></span></div></div></div>
      </section>
      <section className="stock-value-footer"><h3 className="stock-summary-heading">Stock Summary</h3><div><span>Stock Value as per MRP</span><strong>{(queuedRows.reduce((sum, row) => sum + (num(row.quantity) + num(row.freeQuantity)) * num(row.mrp), 0) + totalQuantity * num(form.mrp)).toFixed(2)}</strong></div><div><span>Stock Value as per Purchase Rate</span><strong>{(queuedRows.reduce((sum, row) => sum + (num(row.quantity) + num(row.freeQuantity)) * num(row.purchaseRate), 0) + totalQuantity * num(form.purchaseRate)).toFixed(2)}</strong></div><div><span>Stock Value as per Sales Rate</span><strong>{(queuedRows.reduce((sum, row) => sum + (num(row.quantity) + num(row.freeQuantity)) * num(row.salesRate), 0) + totalQuantity * num(form.salesRate)).toFixed(2)}</strong></div></section>
    </div>

    {showProducts && createPortal(<div className="billing-product-dropdown stock-product-dropdown" style={{ top: dropdownPosition.top, left: dropdownPosition.left }} onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }}><VisualActivity active={loadingProducts && dropdownRows.length === 0} variant="batches" title="Checking batches..." message="Finding available stock." /><div className="billing-product-dropdown-header"><span>Code</span><span>Product</span><span>Batch</span><span>MRP</span><span>Rate</span><span>Stock</span></div>{batchLoadError && <div className="stock-dropdown-empty" role="alert">{batchLoadError} <button type="button" onClick={() => setBatchRetry((retry) => retry + 1)}>Retry</button></div>}{loadingProducts && dropdownRows.length === 0 ? <div className="stock-dropdown-empty" role="status"><span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> Loading products and batches...</div> : dropdownRows.length === 0 && !batchLoadError ? <div className="stock-dropdown-empty"><Search className="erp-feedback-icon" size={16} aria-hidden="true" />No matching stock batch found.</div> : dropdownRows.map(({ product, batch, isNew }, index) => <div key={`${productCode(product)}-${batch?.batch || "new"}-${batch?.mrp || 0}-${index}`} className={`billing-product-dropdown-row ${dropdownIndex === index ? "is-active" : ""}`} onMouseEnter={() => setDropdownIndex(index)} onMouseDown={(event) => { event.preventDefault(); openBatchModalForProduct(product, isNew && isStockIn ? "new" : "existing"); }}><span className="billing-product-code">{productCode(product)}</span><span>{productName(product)}</span><span>{isNew ? "+ New Batch" : batch?.batch || batch?.batchNo || "."}</span><span>{num(batch?.mrp ?? product.mrp).toFixed(2)}</span><span>{num(batch?.purchaseRate ?? product.purchaseRate ?? product.Rate_Per_Unit).toFixed(2)}</span><span>{isNew ? "-" : num(batch?.stockQty).toFixed(2)}</span></div>)}</div>, document.body)}

    {showBatchModal && batchProduct && createPortal(
      <div className="stock-batch-modal-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowBatchModal(false); }}>
        <div className={`stock-batch-modal stock-in-batch-modal${batchMode === "existing" ? " stock-in-existing-batch-modal" : ""}`} role="dialog" aria-modal="true">
          <div className="stock-batch-modal-header"><div><h2>Batch Details</h2><p>{productCode(batchProduct)} - {productName(batchProduct)}</p></div><button type="button" onClick={() => setShowBatchModal(false)}><X size={18} /></button></div>
          <div className="stock-batch-tabs">
            <button type="button" className={batchMode === "existing" ? "active" : ""} onClick={() => { setBatchMode("existing"); chooseProduct(batchProduct, null, false); setShowBatchModal(true); }}>Existing Batch</button>
            {isStockIn && <button type="button" className={batchMode === "new" ? "active" : ""} onClick={() => { setBatchMode("new"); chooseProduct(batchProduct, null, true); setShowBatchModal(true); }}>New Batch</button>}
          </div>

          {batchMode === "existing" ? (
            <div className="stock-batch-table-wrap"><table className="stock-batch-table"><thead><tr><th>Batch</th><th>MRP</th><th>Expiry Date</th><th>Mfg Date</th><th>Stock</th><th>Sales Rate</th><th>Purchase Rate</th></tr></thead><tbody>
              {batchModalRows.length === 0 ? <tr><td colSpan="7" className="stock-batch-empty">No existing batch found.</td></tr> : batchModalRows.map((batch, index) => <tr key={`${batch.batch || batch.batchNo}-${batch.mrp}-${index}`} onClick={() => chooseProduct(batchProduct, batch, false)}><td><button type="button" className="stock-batch-select" onClick={() => chooseProduct(batchProduct, batch, false)}>{batch.batch || batch.batchNo || "."}</button></td><td>{num(batch.mrp).toFixed(2)}</td><td>{formatDate(batch.expDate)}</td><td>{formatDate(batch.mfgDate)}</td><td className="stock-number">{num(batch.stockQty).toFixed(2)}</td><td className="stock-number">{num(batch.salesRate ?? batch.sRate).toFixed(2)}</td><td className="stock-number">{num(batch.purchaseRate).toFixed(2)}</td></tr>)}
            </tbody></table></div>
          ) : (
            <div className="stock-modal-new-batch"><div className="billing-field"><label>Batch No. <span>*</span></label><input className="billing-control" value={form.batch} onChange={(event) => update("batch", event.target.value || ".")} /></div><div className="billing-field"><label>MRP</label><input className="billing-control" type="number" min="0" value={form.mrp} onChange={(event) => update("mrp", event.target.value)} /></div><div className="billing-field"><label>Purchase Rate</label><input className="billing-control" type="number" min="0" value={form.purchaseRate} onChange={(event) => update("purchaseRate", event.target.value)} /></div><div className="billing-field"><label>Sales Rate</label><input className="billing-control" type="number" min="0" value={form.salesRate} onChange={(event) => update("salesRate", event.target.value)} /></div><div className="billing-field"><label>Mfg. Date</label><input className="billing-control" type="date" value={form.manufacturingDate} onChange={(event) => update("manufacturingDate", event.target.value)} /></div><div className="billing-field"><label>Expiry Date</label><input className="billing-control" type="date" value={form.expiryDate} onChange={(event) => update("expiryDate", event.target.value)} /></div></div>
          )}

          <div className="stock-batch-modal-footer"><span>{batchMode === "existing" ? `${batchModalRows.length} batch(es) available` : "Enter the new batch information"}</span>{batchMode === "new" && <button type="button" className="billing-action-button billing-save-button" onClick={() => { setNewBatch(true); setSelectedBatch(null); setShowBatchModal(false); }}>OK</button>}<button type="button" className="billing-action-button billing-preview-button" onClick={() => setShowBatchModal(false)}>Cancel</button></div>
        </div>
      </div>, document.body
    )}
    {dialog}
    </div>
  );
}
