import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Eye, Package, Pencil, Plus, RefreshCw, Save, Search, Trash2, X } from "lucide-react";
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
const saveFailureAlert = (message) => appAlert({
  type: "error",
  title: "Unable to save record",
  message: String(message || "Record could not be saved."),
  confirmText: "OK",
});
const requestId = () => globalThis.crypto?.randomUUID?.() || `stock-${Date.now()}-${Math.random()}`;
const num = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const text = (value) => String(value ?? "").trim();
const productCode = (row) => text(row?.code || row?.productCode || row?.ProdCode);
const productName = (row) => text(row?.name || row?.productName || row?.ProdName);
const batchCacheKey = (distributorId, firmId, companyCode, godownCode, code, stockType) =>
  JSON.stringify([distributorId, firmId, companyCode, godownCode, stockType, code]);
const companyValues = (row) => [row?._id, row?.id, row?.code, row?.companyCode, row?.name, row?.companyName].map((value) => text(value).toLowerCase()).filter(Boolean);
const productCompanyValues = (row) => [row?.companyId, row?.companyCode, row?.CompanyCode, row?.companyName, row?.CompanyName, row?.company].map((value) => text(value).toLowerCase()).filter(Boolean);
const firstValue = (row, ...keys) => keys.map((key) => row?.[key]).find((value) => value !== undefined && value !== null);
const normalizeProduct = (product) => ({
  ...product,
  id: product._id || product.id,
  code: product.productCode || product.ProdCode || product.code || "",
  name: product.productName || product.ProdName || product.name || "",
  productCode: product.productCode || product.ProdCode || product.code || "",
  productName: product.productName || product.ProdName || product.name || "",
  basicUnit: product.basicUnit || product.BasicUnit || product.unit || "",
});
const stockSelectionScope = (distributorId, firmId, companyCode, godownCode) =>
  JSON.stringify([distributorId, firmId, companyCode, godownCode]);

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
const paginationItems = (currentPage, pageCount) => {
  const pages = pageCount <= 7
    ? Array.from({ length: pageCount }, (_, index) => index + 1)
    : [1, currentPage - 1, currentPage, currentPage + 1, pageCount]
      .filter((page) => page >= 1 && page <= pageCount)
      .sort((left, right) => left - right)
      .filter((page, index, sorted) => index === 0 || page !== sorted[index - 1]);
  return pages.flatMap((page, index) => index > 0 && page - pages[index - 1] > 1 ? [null, page] : [page]);
};

export default function StockManagement({ mode, view = "list", onOpenForm, onCloseForm }) {
  const isDamageStock = mode === "DAMAGE_IN" || mode === "DAMAGE_OUT";
  const isStockIn = mode === "IN" || mode === "DAMAGE_IN";
  const isProductLevelList = false;
  const title = ({
    IN: "Stock In",
    OUT: "Stock Out",
    DAMAGE_IN: "Self Damage (Godown Damage)",
    DAMAGE_OUT: "Damage Stock Out",
  })[mode] || "Stock";
  const stockDescription = isDamageStock ? "damaged stock" : "saleable stock";
  const productInputRef = useRef(null);
  const batchModalRef = useRef(null);
  const batchModalReturnFocusRef = useRef(null);
  const suppressProductSearchFocusRef = useRef(false);
  const internalOpenRef = useRef(false);
  const [form, setForm] = useState(createForm);
  const [searchText, setSearchText] = useState("");
  const [showProducts, setShowProducts] = useState(false);
  const [dropdownPosition, setDropdownPosition] = useState({ top: 0, left: 0 });
  const [batchCache, setBatchCache] = useState({});
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [batchLoadError, setBatchLoadError] = useState("");
  const [batchRetry, setBatchRetry] = useState(0);
  const [stockLookups, setStockLookups] = useState({ scope: "", status: "idle", loaded: false, error: "", companies: [], godowns: [], products: [] });
  const [masterRetry, setMasterRetry] = useState(0);
  const masterRequestRef = useRef(0);
  const [productLookupLoading, setProductLookupLoading] = useState(false);
  const [productLookupError, setProductLookupError] = useState("");
  const [productLookupRetry, setProductLookupRetry] = useState(0);
  const productLookupRequestRef = useRef(0);
  const [selectedStockScope, setSelectedStockScope] = useState("");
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
  const [listPage, setListPage] = useState(1);
  const [listPageSize, setListPageSize] = useState(10);
  const [listTotal, setListTotal] = useState(0);
  const [entryMode, setEntryMode] = useState("create");
  const [editingAdjustment, setEditingAdjustment] = useState(null);
  const { markDirty, resetDirty, requestCancel, dialog } = useFormExitGuard();
  useEffect(() => {
    resetDirty();
  }, [mode, view, entryMode, editingAdjustment?._id, resetDirty]);
  const [deletingId, setDeletingId] = useState("");
  const tenantDistributorId = localStorage.getItem("distributorId") || "";
  const tenantFirmId = localStorage.getItem("firmId") || "";
  const currentLookupScope = JSON.stringify([tenantDistributorId, tenantFirmId]);
  const hasCurrentLookups = stockLookups.scope === currentLookupScope && stockLookups.loaded;
  const currentLookupError = stockLookups.scope === currentLookupScope ? stockLookups.error : "";
  const currentLookupStatus = stockLookups.scope === currentLookupScope ? stockLookups.status : "idle";
  const stockCompanies = hasCurrentLookups ? stockLookups.companies : [];
  const stockGodowns = hasCurrentLookups ? stockLookups.godowns : [];
  const stockProducts = hasCurrentLookups ? stockLookups.products : [];

  useEffect(() => {
    if (view !== "form") return undefined;

    const request = ++masterRequestRef.current;
    const scope = JSON.stringify([tenantDistributorId, tenantFirmId]);
    setStockLookups((previous) => ({
      scope,
      status: "loading",
      loaded: previous.scope === scope && previous.loaded,
      error: "",
      companies: previous.scope === scope && previous.loaded ? previous.companies : [],
      godowns: previous.scope === scope && previous.loaded ? previous.godowns : [],
      products: previous.scope === scope && previous.loaded ? previous.products : [],
    }));

    if (!tenantDistributorId || !tenantFirmId) {
      setStockLookups((previous) => ({
        ...previous,
        scope,
        status: "error",
        error: "Firm session is not ready. Please sign in again before loading stock masters.",
      }));
      return () => {
        if (masterRequestRef.current === request) masterRequestRef.current += 1;
      };
    }

    const isCurrentRequest = () => (
      masterRequestRef.current === request &&
      localStorage.getItem("distributorId") === tenantDistributorId &&
      localStorage.getItem("firmId") === tenantFirmId
    );
    const load = async () => {
      try {
        const query = new URLSearchParams({ distributorId: tenantDistributorId, firmId: tenantFirmId });
        const productQuery = new URLSearchParams({ distributorId: tenantDistributorId, firmId: tenantFirmId, q: "", limit: "50" });
        const [companySettled, godownSettled, productSettled] = await Promise.all([
          secureFetch(`${API_URL}/companies?${query}`).then(async (response) => ({ response, result: await response.json() })).catch((error) => ({ error })),
          secureFetch(`${API_URL}/godowns?${query}`).then(async (response) => ({ response, result: await response.json() })).catch((error) => ({ error })),
          secureFetch(`${API_URL}/products/lookup?${productQuery}`).then(async (response) => ({ response, result: await response.json() })).catch((error) => ({ error })),
        ]);

        if (!isCurrentRequest()) return;

        const readLookup = (settled, responseKey, resultKey, fallbackMessage) => {
          if (settled.error) throw new Error(fallbackMessage);
          const { response, result } = settled;
          if (!response.ok || !result.success || !Array.isArray(result[responseKey])) {
            throw new Error(result.message || fallbackMessage);
          }
          return result[resultKey];
        };

        let companies = [];
        let godowns = [];
        let products = [];
        const failures = [];
        try { companies = readLookup(companySettled, "companies", "companies", "Unable to load Company masters."); }
        catch (error) { failures.push(error.message); }
        try { godowns = readLookup(godownSettled, "godowns", "godowns", "Unable to load Godown masters."); }
        catch (error) { failures.push(error.message); }
        try { products = readLookup(productSettled, "products", "products", "Unable to load Product masters."); }
        catch (error) { failures.push(error.message); }

        if (failures.length > 0) {
          setStockLookups({
            scope,
            status: "error",
            loaded: false,
            error: failures.join(" "),
            companies: [],
            godowns: [],
            products: [],
          });
          return;
        }

        setStockLookups({
          scope,
          status: "loaded",
          loaded: true,
          error: "",
          companies: companies.map((row) => ({
            ...row,
            id: row._id || row.id,
            code: row.companyCode || row.code || "",
            name: row.companyName || row.name || "",
            companyCode: row.companyCode || row.code || "",
            companyName: row.companyName || row.name || "",
          })),
          godowns: godowns.map((row) => ({
            ...row,
            id: row._id || row.id,
            code: row.godownCode || row.gdCode || row.code || "",
            name: row.godownName || row.name || "",
            godownCode: row.godownCode || row.gdCode || row.code || "",
            godownName: row.godownName || row.name || "",
          })),
          products: products.map(normalizeProduct),
        });
      } catch (error) {
        if (!isCurrentRequest()) return;
        setStockLookups((previous) => ({
          ...previous,
          scope,
          status: "error",
          error: error.message || "Unable to load stock masters.",
          loaded: previous.scope === scope && previous.loaded,
          companies: previous.scope === scope && previous.loaded ? previous.companies : [],
          godowns: previous.scope === scope && previous.loaded ? previous.godowns : [],
          products: previous.scope === scope && previous.loaded ? previous.products : [],
        }));
      }
    };
    void load();

    return () => {
      if (masterRequestRef.current === request) masterRequestRef.current += 1;
    };
  }, [view, tenantDistributorId, tenantFirmId, masterRetry]);

  const selectedGodown = stockGodowns.find((row) => text(row.code || row.godownCode) === form.godownCode);
  const selectedCompany = stockCompanies.find((row) => text(row.code || row.companyCode) === form.companyCode);
  const selectedCompanyKeys = companyValues(selectedCompany);

  const companyProducts = useMemo(() => stockProducts.filter((product) => {
    if (!form.companyCode || selectedCompanyKeys.length === 0) return true;
    return productCompanyValues(product).some((value) => selectedCompanyKeys.includes(value));
  }), [stockProducts, form.companyCode, selectedCompanyKeys.join("|")]);

  const matchedProducts = useMemo(() => {
    const query = searchText.toLowerCase().trim();
    return companyProducts.filter((product) => !query || productCode(product).toLowerCase().includes(query) || productName(product).toLowerCase().includes(query)).slice(0, 40);
  }, [companyProducts, searchText]);

  useEffect(() => {
    if (!hasCurrentLookups || !showProducts || !form.godownCode) return undefined;

    const queryText = text(searchText);
    if (!queryText) {
      setProductLookupLoading(false);
      setProductLookupError("");
      return undefined;
    }

    const request = ++productLookupRequestRef.current;
    setProductLookupLoading(true);
    setProductLookupError("");
    const timeout = window.setTimeout(async () => {
      try {
        const query = new URLSearchParams({
          distributorId: tenantDistributorId,
          firmId: tenantFirmId,
          q: queryText,
          limit: "50",
        });
        const response = await secureFetch(`${API_URL}/products/lookup?${query}`);
        const result = await response.json();
        if (!response.ok || !result.success || !Array.isArray(result.products)) {
          throw new Error(result.message || "Unable to search Product masters.");
        }
        if (
          request !== productLookupRequestRef.current ||
          localStorage.getItem("distributorId") !== tenantDistributorId ||
          localStorage.getItem("firmId") !== tenantFirmId
        ) return;

        const found = result.products.map(normalizeProduct);
        setStockLookups((previous) => {
          if (previous.scope !== currentLookupScope || !previous.loaded) return previous;
          const byCode = new Map(previous.products.map((product) => [productCode(product), product]));
          found.forEach((product) => byCode.set(productCode(product), product));
          return { ...previous, products: [...byCode.values()] };
        });
      } catch (error) {
        if (request === productLookupRequestRef.current) {
          setProductLookupError(error.message || "Unable to search Product masters.");
        }
      } finally {
        if (request === productLookupRequestRef.current) setProductLookupLoading(false);
      }
    }, 250);

    return () => {
      window.clearTimeout(timeout);
      if (productLookupRequestRef.current === request) productLookupRequestRef.current += 1;
    };
  }, [
    hasCurrentLookups,
    showProducts,
    searchText,
    form.companyCode,
    form.godownCode,
    tenantDistributorId,
    tenantFirmId,
    productLookupRetry,
  ]);

  useEffect(() => {
    setForm((previous) => ({ ...createForm(), godownCode: previous.godownCode || text(stockGodowns[0]?.code || stockGodowns[0]?.godownCode) }));
    setSearchText("");
    setBatchCache({});
    setBatchLoadError("");
    setSelectedBatch(null);
    setSelectedStockScope("");
    setProductLookupError("");
    setProductLookupLoading(false);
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
    if (form.godownCode || stockGodowns.length === 0) return;
    setForm((previous) => ({ ...previous, godownCode: text(stockGodowns[0]?.code || stockGodowns[0]?.godownCode) }));
  }, [stockGodowns, form.godownCode]);

  useEffect(() => {
    const invalidate = () => {
      batchSelectionRef.current?.abort();
      setBatchCache({});
    };
    window.addEventListener("erp:stock-committed", invalidate);
    return () => window.removeEventListener("erp:stock-committed", invalidate);
  }, []);

  useEffect(() => () => batchSelectionRef.current?.abort(), [tenantDistributorId, tenantFirmId, form.companyCode, form.godownCode, mode, view]);

  const loadAdjustmentList = async (overrides = {}) => {
    setListLoading(true);
    try {
      const query = new URLSearchParams({
        distributorId: localStorage.getItem("distributorId") || "",
        firmId: localStorage.getItem("firmId") || "",
        adjustmentType: mode,
        q: overrides.q ?? listSearch,
        page: String(overrides.page ?? listPage),
        pageSize: String(overrides.pageSize ?? listPageSize),
      });
      const response = await secureFetch(`${API_URL}/stock/adjustments?${query}`);
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Unable to load stock entries.");
      setAdjustments(Array.isArray(result.adjustments) ? result.adjustments : []);
      setListTotal(Number(result.pagination?.total || (Array.isArray(result.adjustments) ? result.adjustments.length : 0)));
    } catch (error) {
      setAdjustments([]);
      setListTotal(0);
      alert(error.message);
    } finally {
      setListLoading(false);
    }
  };

  useEffect(() => {
    if (view === "list") loadAdjustmentList();
  }, [view, mode]);

  useEffect(() => {
    if (view !== "list") return undefined;
    const timeout = window.setTimeout(() => { void loadAdjustmentList(); }, 50);
    return () => window.clearTimeout(timeout);
  }, [listSearch, listPage, listPageSize]);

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
    if (!showBatchModal) return undefined;
    const firstFocusable = batchModalRef.current?.querySelector(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
    );
    firstFocusable?.focus({ preventScroll: true });
    return () => {
      const returnFocus = batchModalReturnFocusRef.current;
      const target = returnFocus?.isConnected && !returnFocus.disabled ? returnFocus : productInputRef.current;
      if (target === productInputRef.current) suppressProductSearchFocusRef.current = true;
      target?.focus({ preventScroll: true });
    };
  }, [showBatchModal]);

  useEffect(() => {
    if (!showProducts || !form.godownCode) return;
    if (productLookupLoading || productLookupError || matchedProducts.length === 0) {
      setLoadingProducts(false);
      return;
    }
    const controller = new AbortController();
    const stockType = isDamageStock ? "DAMAGE" : "SALEABLE";
    const missing = matchedProducts.filter((product) => !batchCache[batchCacheKey(tenantDistributorId, tenantFirmId, form.companyCode, form.godownCode, productCode(product), stockType)]);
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
          loaded.push([batchCacheKey(tenantDistributorId, tenantFirmId, form.companyCode, form.godownCode, code, stockType), result.batchesByProduct[code]]);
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
  }, [showProducts, form.companyCode, form.godownCode, matchedProducts, batchCache, isDamageStock, tenantDistributorId, tenantFirmId, batchRetry, productLookupLoading, productLookupError]);

  const dropdownRows = useMemo(() => matchedProducts.flatMap((product) => {
    const batches = batchCache[batchCacheKey(tenantDistributorId, tenantFirmId, form.companyCode, form.godownCode, productCode(product), isDamageStock ? "DAMAGE" : "SALEABLE")] || [];
    const existing = batches.map((batch) => ({ product, batch, isNew: false }))
    return isStockIn ? [{ product, batch: null, isNew: true }, ...existing] : existing;
  }), [matchedProducts, batchCache, tenantDistributorId, tenantFirmId, form.companyCode, form.godownCode, isStockIn, isDamageStock]);

  const openProductSearch = () => {
    if (!hasCurrentLookups) {
      if (currentLookupError) alert(currentLookupError);
      return;
    }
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
    setSelectedStockScope(stockSelectionScope(tenantDistributorId, tenantFirmId, form.companyCode, form.godownCode));
    setProductLookupLoading(false);
    setProductLookupError("");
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
    const activeElement = document.activeElement;
    batchModalReturnFocusRef.current = activeElement instanceof HTMLElement ? activeElement : productInputRef.current;
    batchSelectionRef.current?.abort();
    const controller = new AbortController();
    batchSelectionRef.current = controller;
    const stockType = isDamageStock ? "DAMAGE" : "SALEABLE";
    const key = batchCacheKey(tenantDistributorId, tenantFirmId, form.companyCode, form.godownCode, productCode(product), stockType);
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

  const handleBatchModalKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setShowBatchModal(false);
      return;
    }
    if (event.key !== "Tab") return;

    const focusable = batchModalRef.current?.querySelectorAll(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable?.length) {
      event.preventDefault();
      batchModalRef.current?.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const batchModalRows = batchProduct
    ? batchCache[batchCacheKey(tenantDistributorId, tenantFirmId, form.companyCode, form.godownCode, productCode(batchProduct), isDamageStock ? "DAMAGE" : "SALEABLE")] || []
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
    setSelectedStockScope("");
    setProductLookupLoading(false);
    setProductLookupError("");
    setNewBatch(false);
    setShowProducts(false);
    setShowBatchModal(false);
  };

  const updateQueuedRow = (rowIndex, field, value) => {
    if (!isReadOnly) markDirty();
    setQueuedRows((previous) => previous.map((row, index) => index === rowIndex ? { ...row, [field]: value } : row));
  };

  const addRow = () => {
    if (!form.productCode || totalQuantity <= 0) return alert("Select a product and enter Qty or Free Qty before adding a row.");
    if (!isStockIn && !selectedBatch) return alert("Select an existing batch before adding a row.");
    markDirty();
    setQueuedRows((previous) => [...previous, { ...form, selectedBatch, selectedStockScope }]);
    clearCurrentRow();
  };

  const resetForm = () => {
    setQueuedRows([]);
    setForm((previous) => ({ ...createForm(), godownCode: previous.godownCode, companyCode: previous.companyCode }));
    setSearchText("");
    setSelectedBatch(null);
    setSelectedStockScope("");
    setProductLookupLoading(false);
    setProductLookupError("");
    setNewBatch(false);
  };

  const openCreateForm = () => {
    resetForm();
    setEntryMode("create");
    setEditingAdjustment(null);
    internalOpenRef.current = true;
    onOpenForm?.();
  };

  const openAdjustment = async (row, nextMode) => {
    let detail = row;
    let lines = [];
    try {
      const response = await secureFetch(`${API_URL}/stock/adjustments/${row._id || row.VoucherId}`);
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Unable to load stock voucher details.");
      detail = result.adjustment || row;
      lines = [result.lines, detail.Lines, row.Lines].find((candidate) => Array.isArray(candidate) && candidate.length > 0) || [];
    } catch (error) {
      if (nextMode === "edit" || !Array.isArray(row.Lines) || row.Lines.length === 0) {
        alert(error.message || "Unable to load stock voucher details.");
        return;
      }
      alert("Voucher details could not be refreshed. The list snapshot is shown; refresh before editing.");
      lines = row.Lines;
    }
    if (!lines.length) {
      alert("This stock voucher has no active product lines. Refresh the list before opening it.");
      return;
    }
    const godownCode = text(firstValue(detail, "GDCode", "gdCode") || row.GDCode);
    const companyCode = text(firstValue(detail, "CompanyCode", "companyCode") || row.CompanyCode);
    const activeScope = stockSelectionScope(tenantDistributorId, tenantFirmId, companyCode, godownCode);
    const queued = lines.map((line) => ({
      ...createForm(),
      requestId: text(firstValue(line, "RequestId", "requestId")) || requestId(),
      voucherDate: text(firstValue(detail, "VoucherDate", "voucherDate")).slice(0, 10) || today(),
      voucherNo: text(firstValue(detail, "VoucherNo", "voucherNo")),
      godownCode,
      companyCode,
      narration: text(firstValue(detail, "Narration", "narration")),
      productCode: text(firstValue(line, "ProdCode", "productCode", "prodCode")),
      productName: text(firstValue(line, "ProductName", "productName", "ProdName")),
      unit: text(firstValue(line, "Unit", "unit")) || "PCS",
      batch: text(firstValue(line, "Batch", "batch", "batchNo")) || ".",
      manufacturingDate: text(firstValue(line, "MfgDate", "manufacturingDate", "mfgDate")),
      expiryDate: text(firstValue(line, "ExpiryDate", "expiryDate", "expDate")),
      mrp: String(firstValue(line, "MRP", "mrp") ?? ""),
      purchaseRate: String(firstValue(line, "PRate", "purchaseRate") ?? ""),
      salesRate: String(firstValue(line, "SRate", "salesRate", "sRate") ?? ""),
      quantity: String(firstValue(line, "Qty", "quantity") ?? ""),
      freeQuantity: String(firstValue(line, "FreeQty", "freeQuantity") ?? ""),
      boxPack: String(firstValue(line, "BoxPack", "boxPack") ?? 1),
      inBoxPack: String(firstValue(line, "InBoxPack", "inBoxPack", "inboxPack") ?? 1),
      selectedStockScope: activeScope,
      selectedBatch: {
        batch: text(firstValue(line, "Batch", "batch", "batchNo")) || ".",
        mrp: num(firstValue(line, "MRP", "mrp")),
        purchaseRate: num(firstValue(line, "PRate", "purchaseRate")),
        salesRate: num(firstValue(line, "SRate", "salesRate", "sRate")),
        stockQty: num(firstValue(line, "BalanceAfter", "stockQty", "Qty", "quantity")),
        boxPack: num(firstValue(line, "BoxPack", "boxPack")) || 1,
        inboxPack: num(firstValue(line, "InBoxPack", "inBoxPack", "inboxPack")) || 1,
      },
    }));
    if (queued.some((line) => !line.productCode)) {
      alert("The stock voucher returned incomplete product details. Refresh the list before editing.");
      return;
    }
    setQueuedRows(queued);
    setForm({
      ...createForm(),
      requestId: text(firstValue(detail, "RequestId", "requestId")) || requestId(),
      voucherDate: text(firstValue(detail, "VoucherDate", "voucherDate")).slice(0, 10) || today(),
      voucherNo: text(firstValue(detail, "VoucherNo", "voucherNo")),
      godownCode,
      companyCode,
      narration: text(firstValue(detail, "Narration", "narration")),
    });
    setSearchText("");
    setSelectedStockScope(activeScope);
    setSelectedBatch(queued[0]?.selectedBatch || null);
    setNewBatch(false);
    setEditingAdjustment(row);
    setEntryMode(nextMode);
    setShowProducts(false);
    setShowBatchModal(false);
    internalOpenRef.current = true;
    onOpenForm?.();
  };

  const save = async () => {
    if (savingRef.current) return;
    if (currentLookupStatus === "loading" || !hasCurrentLookups) {
      return alert(currentLookupError || "Stock masters are still loading. Please wait and retry.");
    }
    if (currentLookupStatus === "error") {
      return alert(currentLookupError || "Stock masters could not be refreshed. Retry before saving.");
    }
    if (!stockGodowns.some((row) => text(row.code || row.godownCode) === form.godownCode)) {
      return alert("Select a current Godown master before saving.");
    }
    if (form.companyCode && !stockCompanies.some((row) => text(row.code || row.companyCode) === form.companyCode)) {
      return alert("Select a current Company master before saving.");
    }
    const rows = [...queuedRows, ...(form.productCode ? [{ ...form, selectedBatch, selectedStockScope }] : [])];
    if (!form.godownCode || rows.length === 0) return alert("Select a godown and product, then enter Qty or Free Qty.");
    for (const row of rows) {
      if (row.selectedStockScope !== stockSelectionScope(tenantDistributorId, tenantFirmId, form.companyCode, form.godownCode)) {
        return alert(`The company or godown changed after selecting ${row.productCode}. Re-select the product and batch before saving.`);
      }
      if (num(row.quantity) + num(row.freeQuantity) <= 0) return alert(`Enter Qty or Free Qty for ${row.productCode}.`);
      if (!isStockIn && !row.selectedBatch) return alert(`Select an existing batch for ${row.productCode}.`);
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const isEditing = entryMode === "edit" && editingAdjustment?._id;
      const payloads = rows.map((row) => {
        const payload = { ...row, adjustmentType: mode, distributorId: tenantDistributorId, firmId: tenantFirmId, firmName: localStorage.getItem("firmName") || "", gdCode: form.godownCode, prodCode: row.productCode, godownName: text(selectedGodown?.name || selectedGodown?.godownName || editingAdjustment?.GodownName), narration: form.narration, quantity: num(row.quantity), freeQuantity: num(row.freeQuantity), mrp: num(row.mrp), purchaseRate: num(row.purchaseRate), salesRate: num(row.salesRate) };
        delete payload.selectedStockScope;
        return payload;
      });
      const voucherRequestId = isEditing ? "" : (crypto?.randomUUID?.() || `stock-voucher-${Date.now()}-${Math.random()}`);
      const response = await secureFetch(isEditing ? `${API_URL}/stock/adjustments/${editingAdjustment._id}` : `${API_URL}/stock/adjust`, {
        method: isEditing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isEditing ? { rows: payloads, narration: form.narration } : { rows: payloads, voucherRequestId }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Stock could not be saved.");
      setBatchCache({});
      window.dispatchEvent(new Event("erp:stock-committed"));
      await loadAdjustmentList();
      await alert("Record saved successfully.");
      resetForm();
      setEntryMode("create");
      setEditingAdjustment(null);
      onCloseForm?.();
    } catch (error) {
      await saveFailureAlert(error.message || "Record could not be saved.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const deleteAdjustment = async (row) => {
    const entryId = text(row?._id);
    if (!entryId) return;
    const lineCount = num(row.LineCount || row.Lines?.length || 1);
    const confirmed = await appConfirm({
      type: "danger",
      title: "Cancel entire stock voucher?",
      message: `Cancel the entire ${title} voucher ${row.VoucherNo || ""}? All ${lineCount} product line(s) and their stock movements will be reversed.`,
      confirmText: "Cancel Voucher",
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

  const adjustmentListRows = adjustments.map((voucher, voucherIndex) => {
    const voucherId = voucher._id || voucher.VoucherId || voucher.RequestId || `${voucher.VoucherNo || "stock-voucher"}:${voucherIndex}`;
    return {
      voucher,
      line: null,
      key: voucherId,
    };
  });
  const filteredAdjustments = adjustmentListRows;
  const listCountLabel = isProductLevelList
    ? (filteredAdjustments.length === 1 ? "product row" : "product rows")
    : (filteredAdjustments.length === 1 ? "entry" : "entries");
  const listPageCount = Math.max(1, Math.ceil(listTotal / listPageSize));
  const currentListPage = Math.min(listPage, listPageCount);
  const listStartIndex = filteredAdjustments.length === 0 ? 0 : (currentListPage - 1) * listPageSize;
  const listEndIndex = filteredAdjustments.length === 0 ? 0 : listStartIndex + filteredAdjustments.length;
  const visibleAdjustments = filteredAdjustments;
  const visibleListPages = paginationItems(currentListPage, listPageCount);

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
              onChange={(event) => {
                const nextSearch = event.target.value;
                setListSearch(nextSearch);
                setListPage(1);
                if (!nextSearch.trim()) void loadAdjustmentList({ q: "", page: 1 });
              }}
              placeholder="Search voucher, product, batch..."
            />
          </div>
          <span className="stock-list-count">
            {listTotal} {listCountLabel}
          </span>
        </div>

        <div className="ts-grid-card">
          <div className="ts-grid-scroll">
            <table className={`ts-sales-grid stock-list-table ${isProductLevelList ? "stock-product-list-table" : ""}`}>
              <thead>
                <tr>
                  <th className="ts-sr-column">SrNo</th>
                  <th className="ts-date-column">Date</th>
                  <th>Voucher No.</th>
                  <th>Godown</th>
                  <th>Company</th>
                  {isProductLevelList ? (
                    <>
                      <th>Product</th>
                      <th>Batch</th>
                      <th className="number-col">MRP</th>
                      <th>Unit</th>
                    </>
                  ) : <th>Products</th>}
                  <th className="number-col">Qty</th>
                  <th className="number-col">Free</th>
                  <th className="number-col">Total</th>
                  {isProductLevelList && <><th className="number-col">Rate</th><th className="number-col">Amount</th></>}
                  <th className="number-col">Balance</th>
                  {isProductLevelList && <th>Status</th>}
                  <th className="stock-narration-column">Narration</th>
                  <th className="actions-col">Voucher actions (all lines)</th>
                </tr>
              </thead>
              <tbody>
                {listLoading ? (
                  <tr><td colSpan={isProductLevelList ? 18 : 12} className="ts-empty-row stock-list-empty"><RefreshCw className="erp-sync-icon" size={24} aria-hidden="true" /><strong>Loading {title} entries...</strong></td></tr>
                ) : filteredAdjustments.length === 0 ? (
                  <tr><td colSpan={isProductLevelList ? 18 : 12} className="ts-empty-row stock-list-empty"><Search className="erp-empty-search-icon" size={28} aria-hidden="true" /><strong>No {title} entries found</strong><span>Change the search or create a new record.</span></td></tr>
                ) : visibleAdjustments.map(({ voucher: row, line, key }, index) => {
                  const product = line || row;
                  const lines = Array.isArray(row.Lines) && row.Lines.length > 0 ? row.Lines : [row];
                  const lineCount = num(row.LineCount || lines.length || 1);
                  const quantity = num(firstValue(product, "Qty", "quantity"));
                  const freeQuantity = num(firstValue(product, "FreeQty", "freeQuantity"));
                  const totalQuantity = firstValue(product, "TotalQty", "totalQuantity") ?? quantity + freeQuantity;
                  const rate = firstValue(product, "PRate", "purchaseRate");
                  const balanceAfter = isProductLevelList
                    ? firstValue(product, "BalanceAfter", "balanceAfter")
                    : lineCount === 1
                      ? firstValue(lines[0], "BalanceAfter", "balanceAfter") ?? firstValue(row, "BalanceAfter", "balanceAfter")
                      : null;
                  const productSummary = lines.slice(0, 5).map((line) => [
                    text(firstValue(line, "ProdCode", "productCode")),
                    text(firstValue(line, "ProductName", "productName")),
                    text(firstValue(line, "Batch", "batch")),
                  ].filter(Boolean).join(" · ")).filter(Boolean).join("\n");
                  const productTitle = lineCount > 5 ? `${productSummary}\n+ ${lineCount - 5} more` : productSummary;
                  return (
                  <tr
                    key={key}
                    data-voucher-id={row._id || row.VoucherId}
                    data-voucher-no={row.VoucherNo}
                    data-line-id={line?._id || line?.RequestId}
                    data-product-code={isProductLevelList ? firstValue(product, "ProdCode", "productCode") : undefined}
                  >
                    <td className="ts-sr-column">{listStartIndex + index + 1}</td>
                    <td className="nowrap ts-date-column">{formatDate(row.VoucherDate)}</td>
                    <td><strong className="ts-invoice-link">{row.VoucherNo}</strong></td>
                    <td>{row.GodownName || row.GDCode}</td>
                    <td>{row.CompanyCode || "-"}</td>
                    {isProductLevelList ? (
                      <>
                        <td>{`${text(firstValue(product, "ProdCode", "productCode"))} · ${text(firstValue(product, "ProductName", "productName"))}`}</td>
                        <td>{text(firstValue(product, "Batch", "batch")) || "-"}</td>
                        <td className="number-col">{firstValue(product, "MRP", "mrp") ?? "-"}</td>
                        <td>{text(firstValue(product, "Unit", "unit")) || "-"}</td>
                      </>
                    ) : <td title={productTitle}>{`${lineCount} ${lineCount === 1 ? "product" : "products"}`}</td>}
                    <td className="number-col">{(isProductLevelList ? quantity : num(row.Qty)).toFixed(2)}</td>
                    <td className="number-col">{(isProductLevelList ? freeQuantity : num(row.FreeQty)).toFixed(2)}</td>
                    <td className="number-col">{num(isProductLevelList ? totalQuantity : row.TotalQty).toFixed(2)}</td>
                    {isProductLevelList && <><td className="number-col">{rate === undefined || rate === null ? "-" : num(rate).toFixed(2)}</td><td className="number-col">{rate === undefined || rate === null ? "-" : (quantity * num(rate)).toFixed(2)}</td></>}
                    <td className="number-col">{balanceAfter === null || balanceAfter === undefined ? (isProductLevelList ? "-" : "Multiple") : num(balanceAfter).toFixed(2)}</td>
                    {isProductLevelList && <td>{text(firstValue(product, "Status", "status") || row.Status) || "-"}</td>}
                    <td title={row.Narration || "-"}>{row.Narration || "-"}</td>
                    <td className="actions-col">
                      <div className="ts-row-actions">
                        <button type="button" className="view" title={`View ${title}`} aria-label={`View full ${title} voucher ${row.VoucherNo}`} onClick={() => openAdjustment(row, "view")}><Eye size={15} /></button>
                        <button type="button" className="edit" title={`Edit ${title}`} aria-label={`Edit full ${title} voucher ${row.VoucherNo}`} onClick={() => openAdjustment(row, "edit")}><Pencil size={15} /></button>
                        <button type="button" className="delete" title={`Cancel ${title}`} aria-label={`Cancel full ${title} voucher ${row.VoucherNo}`} disabled={deletingId === text(row._id)} onClick={() => deleteAdjustment(row)}><Trash2 size={15} /></button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="ts-grid-footer stock-list-footer">
            <div>
              Showing <strong>{filteredAdjustments.length === 0 ? 0 : listStartIndex + 1}</strong> to <strong>{listEndIndex}</strong> of <strong>{listTotal}</strong> {listCountLabel}
            </div>
            <div className="ts-pagination-wrap">
              <label className="stock-list-page-size">Rows per page
                <select aria-label="Rows per page" value={listPageSize} onChange={(event) => { setListPageSize(Number(event.target.value)); setListPage(1); }}>
                  {[10, 25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
                </select>
              </label>
              <nav className="ts-pagination stock-list-pagination" aria-label="Stock list pagination">
                <button type="button" aria-label="Previous page" title="Previous page" disabled={currentListPage <= 1} onClick={() => setListPage((page) => Math.max(1, page - 1))}><ChevronLeft size={15} /></button>
                {visibleListPages.map((page, index) => page === null
                  ? <span className="stock-list-page-ellipsis" key={`ellipsis-${index}`} aria-hidden="true">…</span>
                  : <button type="button" key={page} className={page === currentListPage ? "active" : ""} aria-label={`Page ${page}`} aria-current={page === currentListPage ? "page" : undefined} onClick={() => setListPage(page)}>{page}</button>)}
                <button type="button" aria-label="Next page" title="Next page" disabled={currentListPage >= listPageCount} onClick={() => setListPage((page) => Math.min(listPageCount, page + 1))}><ChevronRight size={15} /></button>
              </nav>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const isReadOnly = entryMode === "view";
  const entryTitle = entryMode === "view" ? `View ${title}` : entryMode === "edit" ? `Edit ${title}` : `Add ${title}`;
  const entryBadge = entryMode === "view" ? "View Only" : entryMode === "edit" ? "Edit Entry" : "New Entry";

  return (
    <div className={`sales-billing-page stock-adjustment-page stock-adjustment-entry-page ${isDamageStock ? "damage-adjustment-entry-page" : isStockIn ? "stock-in-entry-page" : "stock-out-entry-page"}`} onChangeCapture={() => { if (!isReadOnly) markDirty(); }} onClickCapture={(event) => {
      if (isReadOnly) return;
      const button = event.target.closest("button");
      if (button && /\b(add row|add product|remove|delete|clear all)\b/i.test(`${button.textContent || ""} ${button.title || ""} ${button.getAttribute("aria-label") || ""}`)) markDirty();
    }}><div className="sales-billing-card">
      <div className="sales-billing-page-header"><div className="sales-billing-title-wrapper"><div><h2 className="sales-billing-title">{entryMode === "create" ? title : entryTitle}</h2></div><span className="sales-billing-status-badge">{entryBadge}</span></div><div className="sales-billing-header-actions">{!isReadOnly && <button type="button" className="billing-action-button billing-save-button purchase-header-btn purchase-header-save-invoice" onClick={save} disabled={saving}><Save size={14} />{saving ? <><span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> Saving...</> : entryMode === "edit" ? "Update" : "Save"}</button>}<button type="button" className="erp-form-cancel-button" onClick={() => requestCancel(() => {
        resetDirty();
        resetForm();
        setEntryMode("create");
        setEditingAdjustment(null);
        onCloseForm?.();
      }, { saving: saving || savingRef.current })} disabled={saving || savingRef.current} aria-label="Cancel stock entry"><X size={14} />Cancel</button></div></div>

      <section className="billing-form-section billing-header-section purchase-billing-section purchase-header-section"><div className="purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"></span><h3>Stock Header</h3></div><div className="billing-header-information"><span>Type: <strong>{title}</strong></span></div></div>
        {currentLookupStatus === "loading" && <div role="status">{hasCurrentLookups ? "Refreshing stock masters..." : "Loading Company, Godown and Product masters..."}</div>}
        {currentLookupError && <div role="alert">{currentLookupError} <button type="button" onClick={() => setMasterRetry((retry) => retry + 1)}>Retry</button></div>}
        <div className="billing-header-fields stock-header-fields">
        <div className="billing-field"><label>Voucher Date <span>*</span></label><input className="billing-control" type="date" value={form.voucherDate} readOnly={isReadOnly} onChange={(event) => update("voucherDate", event.target.value)} /></div>
        <div className="billing-field"><label>Voucher No.</label><input className="billing-control billing-readonly-control" value={form.voucherNo || "Auto"} readOnly /></div>
        <div className="billing-field"><label>Godown <span>*</span></label><select className="billing-control" value={form.godownCode} disabled={isReadOnly || !hasCurrentLookups} onChange={(event) => { update("godownCode", event.target.value); setBatchCache({}); setBatchLoadError(""); setSelectedBatch(null); }}><option value="">{currentLookupStatus === "loading" ? "Loading godowns..." : currentLookupError && !hasCurrentLookups ? "Godowns unavailable" : stockGodowns.length === 0 && hasCurrentLookups ? "No godowns available" : "Select"}</option>{stockGodowns.map((row) => <option key={row.id || row._id || row.code} value={row.code || row.godownCode}>{row.name || row.godownName}</option>)}</select></div>
        <div className="billing-field"><label>Company</label><select className="billing-control" value={form.companyCode} disabled={isReadOnly || !hasCurrentLookups} onChange={(event) => { update("companyCode", event.target.value); setSearchText(""); setProductLookupError(""); setBatchCache({}); setBatchLoadError(""); setSelectedBatch(null); }}><option value="">{currentLookupStatus === "loading" ? "Loading companies..." : currentLookupError && !hasCurrentLookups ? "Companies unavailable" : stockCompanies.length === 0 && hasCurrentLookups ? "No companies available" : "All Companies"}</option>{stockCompanies.map((row) => <option key={row.id || row._id || row.code} value={row.code || row.companyCode}>{row.name || row.companyName}</option>)}</select></div>
        <div className="billing-field stock-narration-field"><label>Narration</label><input className="billing-control" value={form.narration} readOnly={isReadOnly} onChange={(event) => update("narration", event.target.value)} placeholder="Reason for adjustment" /></div>
      </div></section>

      <section className="billing-form-section billing-product-section purchase-billing-section purchase-product-section"><div className="billing-product-heading purchase-section-heading"><div className="purchase-section-title"><span className="purchase-section-dot"></span><h3>Product Entry</h3></div></div>{!isReadOnly && <div className="stock-in-toolbar"><button type="button" className="billing-toolbar-button" onClick={() => productInputRef.current?.focus()}><Plus size={14} /> Add Product</button><button type="button" className="billing-toolbar-button" disabled={!form.productCode} onClick={() => { const product = stockProducts.find((item) => productCode(item) === form.productCode); if (product) openBatchModalForProduct(product, "existing"); }}>Batch Details</button></div>}<div className="billing-product-table-shell"><div className="billing-product-table-scroll stock-entry-scroll"><table className="billing-product-table stock-entry-table"><thead><tr><th>#</th><th>Product</th><th>Item Name</th><th>Units</th><th>Qty</th><th>Free</th><th>Rate</th><th>Gross Amt</th><th>Action</th></tr></thead><tbody>
        {queuedRows.map((row, index) => <tr key={row.requestId + index}>
          <td>{index + 1}</td>
          <td>{row.productCode}<small className="stock-row-batch">Batch: {row.batch}</small></td>
          <td>{row.productName}</td>
          <td>{row.unit}</td>
          <td>{entryMode === "edit" ? <input aria-label={`Quantity ${row.productCode}`} className="billing-table-control billing-numeric-control" type="number" min="0" step="any" value={row.quantity} onChange={(event) => updateQueuedRow(index, "quantity", event.target.value)} /> : row.quantity}</td>
          <td>{entryMode === "edit" ? <input aria-label={`Free quantity ${row.productCode}`} className="billing-table-control billing-numeric-control" type="number" min="0" step="any" value={row.freeQuantity} onChange={(event) => updateQueuedRow(index, "freeQuantity", event.target.value)} /> : row.freeQuantity}</td>
          <td>{num(row.purchaseRate).toFixed(2)}</td>
          <td>{(num(row.quantity) * num(row.purchaseRate)).toFixed(2)}</td>
          <td><button type="button" className="billing-delete-row-button" title="Remove product" onClick={() => setQueuedRows((previous) => previous.filter((_, rowIndex) => rowIndex !== index))}><Trash2 size={14} /></button></td>
        </tr>)}
        <tr><td>{queuedRows.length + 1}</td><td className="billing-product-search-cell"><input ref={productInputRef} className="billing-table-control billing-product-search" value={searchText} placeholder="Type code/name" readOnly={isReadOnly} onFocus={() => { if (suppressProductSearchFocusRef.current) { suppressProductSearchFocusRef.current = false; return; } if (!isReadOnly) openProductSearch(); }} onKeyDown={(event) => { if (!isReadOnly) handleProductKeyDown(event); }} onChange={(event) => { setSearchText(event.target.value); update("productCode", ""); setSelectedBatch(null); setDropdownIndex(0); openProductSearch(); }} /></td>
        <td><input className="billing-table-control billing-calculated-control" value={form.productName} readOnly /></td><td><input className="billing-table-control billing-calculated-control" value={form.unit} readOnly /></td>
        <td><input className="billing-table-control billing-numeric-control" type="number" min="0" step="any" value={form.quantity} readOnly={isReadOnly} onChange={(event) => update("quantity", event.target.value)} /></td><td><input className="billing-table-control billing-numeric-control" type="number" min="0" step="any" value={form.freeQuantity} readOnly={isReadOnly} onChange={(event) => update("freeQuantity", event.target.value)} /></td>
        <td><input className="billing-table-control billing-numeric-control" type="number" min="0" step="any" value={form.purchaseRate} readOnly={isReadOnly || !newBatch} onChange={(event) => update("purchaseRate", event.target.value)} /></td><td><input className="billing-table-control billing-numeric-control billing-calculated-control billing-row-amount" value={grossAmount.toFixed(2)} readOnly /></td>
      <td>{!isReadOnly && <button type="button" className="billing-delete-row-button" title="Clear selected product" disabled={!form.productCode} onClick={clearCurrentRow}><Trash2 size={14} /></button>}</td></tr></tbody></table></div><div className="billing-grid-footer"><div className="billing-grid-footer-actions">{!isReadOnly && (entryMode === "create" || entryMode === "edit") && <><button type="button" className="billing-grid-small-button" onClick={addRow}><Plus size={14} /> Add Row</button>{entryMode === "create" && <button type="button" className="billing-grid-small-button" onClick={() => { setQueuedRows([]); clearCurrentRow(); }}>Clear All</button>}</>}</div><div className="stock-selected-batch"><span>Batch: <strong>{form.productCode ? form.batch || "." : "-"}</strong></span><span>MRP: <strong>{form.productCode ? num(form.mrp).toFixed(2) : "-"}</strong></span><span>Current Stock: <strong>{form.productCode ? currentStock.toFixed(2) : "-"}</strong></span></div><div className="billing-grid-totals"><span>Total Qty: <strong>{(queuedRows.reduce((sum, row) => sum + num(row.quantity) + num(row.freeQuantity), 0) + totalQuantity).toFixed(2)}</strong></span></div></div></div>
      </section>
      <section className="stock-value-footer purchase-billing-section purchase-summary-section"><div className="stock-summary-heading purchase-summary-heading"><div className="purchase-section-title"><span className="purchase-section-dot"></span><h3>Stock Summary</h3></div></div><div><span>Stock Value as per MRP</span><strong>{(queuedRows.reduce((sum, row) => sum + (num(row.quantity) + num(row.freeQuantity)) * num(row.mrp), 0) + totalQuantity * num(form.mrp)).toFixed(2)}</strong></div><div><span>Stock Value as per Purchase Rate</span><strong>{(queuedRows.reduce((sum, row) => sum + (num(row.quantity) + num(row.freeQuantity)) * num(row.purchaseRate), 0) + totalQuantity * num(form.purchaseRate)).toFixed(2)}</strong></div><div><span>Stock Value as per Sales Rate</span><strong>{(queuedRows.reduce((sum, row) => sum + (num(row.quantity) + num(row.freeQuantity)) * num(row.salesRate), 0) + totalQuantity * num(form.salesRate)).toFixed(2)}</strong></div></section>
    </div>

    {showProducts && createPortal(
      <div className="billing-product-dropdown stock-product-dropdown" style={{ top: dropdownPosition.top, left: dropdownPosition.left }} onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }}>
        <VisualActivity active={(productLookupLoading || loadingProducts) && dropdownRows.length === 0} variant="batches" title="Checking stock..." message="Finding eligible products and batches." />
        <div className="billing-product-dropdown-header"><span>Code</span><span>Product</span><span>Batch</span><span>MRP</span><span>Rate</span><span>Stock</span></div>
        {productLookupError && <div className="stock-dropdown-empty" role="alert">{productLookupError} <button type="button" onClick={() => setProductLookupRetry((retry) => retry + 1)}>Retry</button></div>}
        {batchLoadError && <div className="stock-dropdown-empty" role="alert">{batchLoadError} <button type="button" onClick={() => setBatchRetry((retry) => retry + 1)}>Retry</button></div>}
        {(productLookupLoading || loadingProducts) && dropdownRows.length === 0
          ? <div className="stock-dropdown-empty" role="status"><span className="erp-loading-bar erp-loading-bar--inline" aria-hidden="true" /> {productLookupLoading ? "Searching products..." : "Loading batches..."}</div>
          : dropdownRows.length === 0 && !batchLoadError && !productLookupError
            ? <div className="stock-dropdown-empty"><Search className="erp-feedback-icon" size={16} aria-hidden="true" />{matchedProducts.length === 0 ? stockProducts.length === 0 ? "No products available." : "No matching products found." : "No eligible stock batches for this godown."}</div>
            : dropdownRows.map(({ product, batch, isNew }, index) => <div key={`${productCode(product)}-${batch?.batch || "new"}-${batch?.mrp || 0}-${index}`} className={`billing-product-dropdown-row ${dropdownIndex === index ? "is-active" : ""}`} onMouseEnter={() => setDropdownIndex(index)} onMouseDown={(event) => { event.preventDefault(); openBatchModalForProduct(product, isNew && isStockIn ? "new" : "existing"); }}><span className="billing-product-code">{productCode(product)}</span><span>{productName(product)}</span><span>{isNew ? "+ New Batch" : batch?.batch || batch?.batchNo || "."}</span><span>{num(batch?.mrp ?? product.mrp).toFixed(2)}</span><span>{num(batch?.purchaseRate ?? product.purchaseRate ?? product.Rate_Per_Unit).toFixed(2)}</span><span>{isNew ? "-" : num(batch?.stockQty).toFixed(2)}</span></div>)}
      </div>,
      document.body
    )}

    {showBatchModal && batchProduct && createPortal(
      <div className="stock-batch-modal-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowBatchModal(false); }}>
        <div ref={batchModalRef} className={`stock-batch-modal stock-in-batch-modal${batchMode === "existing" ? " stock-in-existing-batch-modal" : ""}`} role="dialog" aria-modal="true" aria-labelledby="stock-batch-modal-title" tabIndex={-1} onKeyDown={handleBatchModalKeyDown}>
          <div className="stock-batch-modal-header"><div><h2 id="stock-batch-modal-title">Batch Details</h2><p>{productCode(batchProduct)} - {productName(batchProduct)}</p></div><button type="button" aria-label="Close batch details" onClick={() => setShowBatchModal(false)}><X size={18} /></button></div>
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
